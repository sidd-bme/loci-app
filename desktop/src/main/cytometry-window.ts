import { dialog, ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from "electron";
import { CytometrySession } from "./cytometry-session";
import { EngineWorkerClient, sanitizedWorkerErrorMessage } from "./worker-client";

type Factory = (owner: BrowserWindow) => { window: BrowserWindow; load(): Promise<void> };
type Worker = Pick<EngineWorkerClient, "request" | "cancelCurrent" | "dispose" | "forceDispose">;
type Entry = {
  window: BrowserWindow; session: CytometrySession; ready: boolean; dirty: boolean;
  pending?: { name: string };
};

function current(ok: unknown): asserts ok {
  if (!ok) throw new Error("Reopen Cytometry from the main workspace.");
}

function from(window: BrowserWindow | undefined, event: IpcMainInvokeEvent) {
  current(window && !window.isDestroyed() && !event.sender.isDestroyed() && window.webContents === event.sender &&
    event.senderFrame && event.senderFrame === event.sender.mainFrame);
}

function focus(window: BrowserWindow) {
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}

/** One independent local FCS session, isolated from the study and its analysis queue. */
export class CytometryWindow {
  private owner?: BrowserWindow;
  private entry?: Entry;
  private suspended = false;

  constructor(private readonly create: Factory,
    private readonly worker: Worker = new EngineWorkerClient(2 * 1024 * 1024, { idleTimeoutMs: 60_000 })) {}

  registerMain(owner: BrowserWindow) {
    this.owner = owner;
    const revoke = () => { if (this.owner === owner) this.close(); };
    owner.on("closed", () => { revoke(); if (this.owner === owner) this.owner = undefined; });
    owner.webContents.on("render-process-gone", revoke);
    owner.webContents.on("did-start-navigation", (details, _url, same, top) => {
      if ((details.isMainFrame ?? top) !== false && !(details.isSameDocument ?? same)) revoke();
    });
  }

  private close() {
    const entry = this.entry;
    this.entry = undefined;
    if (entry?.pending) this.worker.cancelCurrent();
    if (entry && !entry.window.isDestroyed()) entry.window.destroy();
  }

  confirmLeave() {
    const entry = this.entry;
    if (!entry || entry.window.isDestroyed()) return true;
    if (entry.pending?.name === "export") { focus(entry.window); return false; }
    return !entry.dirty || dialog.showMessageBoxSync(entry.window, {
      type: "warning", title: "Unsaved gates", message: "Discard unsaved gates?",
      detail: "Finish editing and export JSON to keep the gating strategy. Original FCS files stay unchanged.",
      buttons: ["Keep editing", "Discard gates"], defaultId: 0, cancelId: 0, noLink: true,
    }) === 1;
  }

  suspend() { this.suspended = true; }
  resume() { this.suspended = false; }
  dispose() { this.suspend(); this.close(); return this.worker.dispose(); }
  forceDispose() { this.worker.forceDispose(); }

  menu() {
    if (!this.suspended && this.owner && !this.owner.isDestroyed()) {
      void this.open(this.owner).catch(() => dialog.showErrorBox("Cytometry", "Could not open the FCS window."));
    }
  }

  private async open(owner: BrowserWindow) {
    if (this.entry) {
      if (this.entry.ready) focus(this.entry.window);
      return;
    }
    const { window, load } = this.create(owner);
    const session = new CytometrySession(window, this.worker, () =>
      current(this.entry === entry && !this.suspended && !window.isDestroyed()));
    const entry: Entry = { window, session, ready: false, dirty: false };
    this.entry = entry;
    const revoke = () => { if (this.entry === entry) this.close(); };
    window.on("close", event => {
      if (this.entry === entry && !this.suspended && !this.confirmLeave()) event.preventDefault();
    });
    window.on("closed", revoke);
    window.webContents.on("render-process-gone", revoke);
    window.webContents.on("did-start-navigation", (details, _url, same, top) => {
      if (entry.ready && (details.isMainFrame ?? top) !== false && !(details.isSameDocument ?? same)) revoke();
    });
    try {
      await load();
      if (this.entry === entry) {
        entry.ready = true;
        if (!this.suspended) focus(window);
      }
    } catch {
      revoke();
      throw new Error("Could not open Cytometry. Try again.");
    }
  }

  registerIpc() {
    ipcMain.handle("loci-cytometry:open", async (event, ...args) => {
      const owner = this.owner;
      from(owner, event);
      current(owner && !this.suspended && !args.length);
      await this.open(owner);
    });
    const handle = (name: string, count: number, action: (s: CytometrySession, ...args: unknown[]) => Promise<unknown>) => {
      ipcMain.handle("loci-cytometry:" + name, async (event, ...args) => {
        const entry = this.entry;
        from(entry?.window, event);
        current(entry && !this.suspended && args.length === count && !entry.pending);
        const task = { name };
        entry.pending = task;
        try {
          const result = await action(entry.session, ...args);
          current(this.entry === entry && entry.pending === task && !this.suspended);
          return result;
        } catch (error) {
          throw new Error(sanitizedWorkerErrorMessage(error instanceof Error ? error.message : error));
        } finally {
          if (entry.pending === task) entry.pending = undefined;
        }
      });
    };
    handle("choose", 0, session => session.open());
    handle("analyze", 2, (session, token, request) => session.analyze(token, request));
    handle("strategy", 1, (session, token) => session.strategy(token));
    handle("export", 3, (session, tokens, request, format) => session.export(tokens, request, format));
    ipcMain.handle("loci-cytometry:dirty", (event, ...args) => {
      const entry = this.entry;
      from(entry?.window, event);
      current(entry && !this.suspended && args.length === 1 && typeof args[0] === "boolean");
      entry.dirty = args[0];
    });
    ipcMain.handle("loci-cytometry:cancel", (event, ...args) => {
      const entry = this.entry;
      from(entry?.window, event);
      current(entry && !this.suspended && !args.length);
      if (entry.pending?.name === "analyze" && this.worker.cancelCurrent()) entry.pending = undefined;
    });
  }
}
