import { ipcMain, type BrowserWindow, type Display, type IpcMainEvent, type IpcMainInvokeEvent } from "electron";
import {
  checkedPresentationFrame, presentationIndex, PRESENTATION_IPC as prefix, type PresentationState,
} from "../shared/presentation-api";

type DisplayArea = Pick<Display, "id" | "workArea">;
export const PRESENTATION_MINIMUM = { minWidth: 480, minHeight: 320 };

/** Use the workspace's display as home, including when it isn't the primary display. */
export function presentationBounds(home: DisplayArea, displays: DisplayArea[]) {
  const area = home.workArea;
  const { minWidth, minHeight } = PRESENTATION_MINIMUM;
  const [other] = displays.filter(({ id, workArea }) => id !== home.id &&
    (workArea.x !== area.x || workArea.y !== area.y) &&
    workArea.width >= minWidth && workArea.height >= minHeight)
    .sort((a, b) => b.workArea.width * b.workArea.height - a.workArea.width * a.workArea.height);
  if (other) return { ...other.workArea };
  const width = Math.min(840, area.width, Math.max(minWidth, Math.round(area.width * 0.6)));
  const height = Math.min(560, area.height, Math.max(minHeight, Math.round(area.height * 0.65)));
  return {
    x: area.x + Math.max(0, area.width - width - 24),
    y: area.y + Math.min(24, area.height - height),
    width, height,
  };
}

type Factory = (owner: BrowserWindow) => { window: BrowserWindow; load(): Promise<void> };
type Entry = {
  window: BrowserWindow;
  ready: boolean;
  opening: Promise<PresentationState>;
  finishOpening(state: PresentationState): void;
  deadline: NodeJS.Timeout;
  lastSeq: number;
  pending?: { seq: number; resolve(delivered: boolean): void };
};

const invalid = () => new Error("The presentation request is invalid or stale.");
const READY_TIMEOUT_MS = 15_000;
const ACK_TIMEOUT_MS = 5_000;

function from(event: IpcMainInvokeEvent | IpcMainEvent, window?: BrowserWindow): boolean {
  return Boolean(window && !window.isDestroyed() && event.sender === window.webContents &&
    !event.sender.isDestroyed() && event.senderFrame && event.senderFrame === event.sender.mainFrame);
}

export class PresentationCoordinator {
  private main?: BrowserWindow;
  private entry?: Entry;
  private generation = 0;
  private suspended = false;
  private readonly unsubscribe: () => void;

  constructor(study: { onViewDocumentChanged(listener: () => void): () => void }, private readonly factory: Factory) {
    this.unsubscribe = study.onViewDocumentChanged(() => this.close());
  }

  registerMain(window: BrowserWindow): void {
    this.close();
    this.main = window;
    window.once("closed", () => {
      if (this.main !== window) return;
      this.main = undefined;
      this.close();
    });
    window.webContents.on("render-process-gone", () => { if (this.main === window) this.close(); });
    window.webContents.on("did-start-navigation", (details, _url, inPlace, mainFrame) => {
      if (this.main === window && (details.isMainFrame ?? mainFrame) !== false &&
          !(details.isSameDocument ?? inPlace)) this.close();
    });
  }

  private state(): PresentationState {
    return { open: this.entry?.ready ?? false, generation: this.generation };
  }

  private notify(): void {
    if (!this.main || this.main.isDestroyed() || this.main.webContents.isDestroyed()) return;
    try { this.main.webContents.send(prefix + "state-changed", this.state()); }
    catch { /* The workspace may already be navigating or shutting down. */ }
  }

  private close(entry = this.entry): void {
    if (!entry || entry !== this.entry) return;
    this.entry = undefined;
    clearTimeout(entry.deadline);
    entry.pending?.resolve(false);
    entry.finishOpening(this.state());
    if (!entry.window.isDestroyed()) entry.window.destroy();
    this.notify();
  }

  private open(): Promise<PresentationState> {
    if (this.suspended || !this.main) throw invalid();
    if (this.entry) return this.entry.opening;
    const { window, load } = this.factory(this.main);
    let finishOpening!: (state: PresentationState) => void;
    const opening = new Promise<PresentationState>(resolve => { finishOpening = resolve; });
    const entry: Entry = {
      window, ready: false, opening, finishOpening, lastSeq: -1,
      deadline: setTimeout(() => this.close(entry), READY_TIMEOUT_MS),
    };
    this.generation++;
    this.entry = entry;
    window.once("closed", () => this.close(entry));
    window.webContents.once("render-process-gone", () => this.close(entry));
    let started = false;
    window.webContents.on("did-start-navigation", (details, _url, inPlace, mainFrame) => {
      if ((details.isMainFrame ?? mainFrame) === false || (details.isSameDocument ?? inPlace)) return;
      if (started || entry.ready) this.close(entry);
      started = true;
    });
    void Promise.resolve().then(() => {
      if (this.entry === entry) return load();
    }).catch(() => this.close(entry));
    return opening;
  }

  private ready(entry: Entry): void {
    if (entry.ready) return; // StrictMode can subscribe and signal twice.
    clearTimeout(entry.deadline);
    try { entry.window.showInactive(); }
    catch { this.close(entry); return; }
    entry.ready = true;
    entry.finishOpening(this.state());
    this.notify();
  }

  private publish(generation: unknown, seq: unknown, frame: unknown): boolean | Promise<boolean> {
    const entry = this.entry;
    if (!entry?.ready || generation !== this.generation || !presentationIndex(seq) ||
        seq <= entry.lastSeq || (frame !== null && entry.pending)) return false;
    const checked = frame === null ? null : checkedPresentationFrame(frame);
    if (checked === undefined) return false;
    // A clear overtakes the outstanding frame. Wait for its own acknowledgement before
    // sending more pixels, so a stalled window cannot accumulate a queue of buffers.
    entry.pending?.resolve(false);
    clearTimeout(entry.deadline);
    entry.lastSeq = seq;
    return new Promise<boolean>(resolve => {
      entry.pending = { seq, resolve };
      entry.deadline = setTimeout(() => this.close(entry), ACK_TIMEOUT_MS);
      try { entry.window.webContents.send(prefix + "frame", seq, checked); }
      catch { this.close(entry); }
    });
  }

  private readonly ack = (event: IpcMainEvent, seq: unknown) => {
    const entry = this.entry;
    if (!entry?.pending || !from(event, entry.window) || entry.pending.seq !== seq) return;
    clearTimeout(entry.deadline);
    entry.pending.resolve(true);
    entry.pending = undefined;
  };

  registerIpc(): void {
    const owner = (event: IpcMainInvokeEvent) => {
      if (!from(event, this.main)) throw invalid();
    };
    const presentation = (event: IpcMainInvokeEvent) => {
      if (!this.entry || !from(event, this.entry.window)) throw invalid();
      return this.entry;
    };
    ipcMain.handle(prefix + "open", event => { owner(event); return this.open(); });
    ipcMain.handle(prefix + "state", event => { owner(event); return this.state(); });
    ipcMain.handle(prefix + "close", (event, generation) => {
      owner(event);
      if (generation === this.generation) this.close();
    });
    ipcMain.handle(prefix + "publish", (event, generation, seq, frame) => {
      owner(event);
      return this.publish(generation, seq, frame);
    });
    ipcMain.handle(prefix + "ready", event => this.ready(presentation(event)));
    ipcMain.handle(prefix + "dismiss", event => this.close(presentation(event)));
    ipcMain.on(prefix + "ack", this.ack);
  }

  suspend(): void {
    this.suspended = true;
    this.close();
  }

  resume(): void { this.suspended = false; }

  dispose(): void {
    this.suspend();
    this.unsubscribe();
    this.main = undefined;
    ipcMain.removeListener(prefix + "ack", this.ack);
    for (const name of ["open", "state", "close", "publish", "ready", "dismiss"]) {
      ipcMain.removeHandler(prefix + name);
    }
  }
}
