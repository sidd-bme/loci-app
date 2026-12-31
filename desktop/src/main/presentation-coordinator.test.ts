import { EventEmitter } from "node:events";
import { ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from "electron";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PRESENTATION_IPC as prefix, type PresentationState } from "../shared/presentation-api";
import { PresentationCoordinator, presentationBounds } from "./presentation-coordinator";

const handlers = vi.hoisted(() =>
  new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown>());
vi.mock("electron", async () => ({
  ipcMain: Object.assign(new (await import("node:events")).EventEmitter(), {
    handle: (name: string, handler: never) => handlers.set(name, handler),
    removeHandler: (name: string) => handlers.delete(name),
  }),
}));

class TestWindow extends EventEmitter {
  destroyed = false;
  isDestroyed = () => this.destroyed;
  showInactive = vi.fn();
  focus = vi.fn();
  webContents = Object.assign(new EventEmitter(), {
    mainFrame: {}, send: vi.fn(), isDestroyed: this.isDestroyed,
  });
  destroy() {
    this.destroyed = true;
    this.emit("closed");
  }
}

const frame = {
  title: "Field 1", detail: "Z 1/3", panes: [{ label: "A", width: 1, height: 1, rgba: Uint8Array.of(1, 2, 3, 255) }],
};

function event(window: TestWindow, senderFrame: unknown = window.webContents.mainFrame) {
  return { sender: window.webContents, senderFrame } as unknown as IpcMainInvokeEvent;
}

function call(window: TestWindow, command: string, ...args: unknown[]) {
  return handlers.get(prefix + command)!(event(window), ...args);
}

const disposables: PresentationCoordinator[] = [];
afterEach(() => {
  for (const coordinator of disposables.splice(0)) coordinator.dispose();
  vi.useRealTimers();
  expect(handlers.size).toBe(0);
  expect(ipcMain.listenerCount(prefix + "ack")).toBe(0);
});

function setup() {
  const main = new TestWindow();
  const windows: TestWindow[] = [];
  const load = vi.fn(async () => {});
  const unsubscribe = vi.fn();
  let changeStudy!: () => void;
  const coordinator = new PresentationCoordinator({
    onViewDocumentChanged(listener) { changeStudy = listener; return unsubscribe; },
  }, () => {
    const child = new TestWindow();
    windows.push(child);
    return { window: child as unknown as BrowserWindow, load };
  });
  disposables.push(coordinator);
  coordinator.registerMain(main as unknown as BrowserWindow);
  coordinator.registerIpc();
  function open() {
    const opening = call(main, "open") as Promise<PresentationState>;
    const child = windows.at(-1)!;
    return { child, opening };
  }
  function ready() {
    const { child } = open();
    call(child, "ready");
    return child;
  }
  const publish = (seq: number, payload: unknown = frame, generation = 1) =>
    call(main, "publish", generation, seq, payload);
  return { main, windows, load, open, ready, publish, changeStudy, unsubscribe, coordinator };
}

describe("presentation placement", () => {
  it("fills the largest independent work area and otherwise fits a modest window on the home display", () => {
    const home = { id: 1, workArea: { x: 0, y: 25, width: 1440, height: 855 } };
    const other = { id: 2, workArea: { x: -1920, y: -120, width: 1920, height: 1030 } };
    const mirror = { ...home, id: 3 };
    const small = { id: 4, workArea: { x: 1440, y: 0, width: 640, height: 480 } };
    expect(presentationBounds(home, [home, small, other])).toEqual(other.workArea);
    expect(presentationBounds(other, [home, other])).toEqual(home.workArea);
    expect(presentationBounds(home, [home, small])).toEqual(small.workArea);
    expect(presentationBounds(home, [home, mirror])).toEqual({ x: 576, y: 49, width: 840, height: 556 });
    expect(presentationBounds(small, [small])).toEqual({ x: 1576, y: 24, width: 480, height: 320 });
  });
});

describe("presentation IPC", () => {
  it("creates one inactive window on demand and waits for the first ready, including StrictMode remount", async () => {
    const h = setup();
    expect(call(h.main, "state")).toEqual({ open: false, generation: 0 });
    expect(h.windows).toHaveLength(0);
    const { child, opening } = h.open();
    const again = h.open();
    child.webContents.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false });
    await Promise.resolve();
    expect(h.load).toHaveBeenCalledOnce();
    expect(child.showInactive).not.toHaveBeenCalled();
    expect(h.publish(1)).toBe(false);
    expect(call(h.main, "state")).toEqual({ open: false, generation: 1 });
    call(child, "ready");
    call(child, "ready");
    const state = { open: true, generation: 1 };
    expect(await opening).toEqual(state);
    expect(await again.opening).toEqual(state);
    expect(await h.open().opening).toEqual(state);
    expect(h.windows).toHaveLength(1);
    expect(child.showInactive).toHaveBeenCalledOnce();
    expect(h.main.webContents.send).toHaveBeenCalledExactlyOnceWith(prefix + "state-changed", state);
    call(child, "dismiss");
    expect(child.destroyed).toBe(true);
    expect(h.main.webContents.send).toHaveBeenLastCalledWith(prefix + "state-changed", { ...state, open: false });
    expect(child.focus).not.toHaveBeenCalled();
    expect(h.main.focus).not.toHaveBeenCalled();
  });

  it("checks exact sender and main frame for every command and ignores forged acknowledgements", async () => {
    const h = setup();
    const child = h.ready();
    for (const command of ["open", "state", "publish", "close", "ready", "dismiss"]) {
      const childOnly = command === "ready" || command === "dismiss";
      const allowed = childOnly ? child : h.main;
      for (const invalid of [event(childOnly ? h.main : child), event(new TestWindow()),
        event(allowed, {}), event(allowed, null)]) {
        expect(() => handlers.get(prefix + command)!(invalid)).toThrow("stale");
      }
    }
    const sent = h.publish(0);
    for (const invalid of [event(h.main), event(child, {}), event(child, null), event(new TestWindow())]) {
      ipcMain.emit(prefix + "ack", invalid, 0);
    }
    ipcMain.emit(prefix + "ack", event(child), 1);
    expect(h.publish(1)).toBe(false);
    ipcMain.emit(prefix + "ack", event(child), 0);
    expect(await sent).toBe(true);
    expect(h.publish(0)).toBe(false);
    expect(child.webContents.send).toHaveBeenCalledExactlyOnceWith(prefix + "frame", 0, frame);
  });

  it("supersedes pending pixels with a clear, ignores stale acks, and pins delivery to the open generation", async () => {
    const h = setup();
    const child = h.ready();
    const sent = h.publish(1);
    expect(h.publish(1, null)).toBe(false);
    const clear = h.publish(2, null);
    expect(await sent).toBe(false);
    expect(child.webContents.send).toHaveBeenLastCalledWith(prefix + "frame", 2, null);
    ipcMain.emit(prefix + "ack", event(child), 1);
    expect(h.publish(3)).toBe(false);
    ipcMain.emit(prefix + "ack", event(child), 2);
    expect(await clear).toBe(true);
    expect(h.publish(1)).toBe(false);
    h.changeStudy();
    const next = h.ready();
    expect(h.publish(3, null)).toBe(false);
    call(h.main, "close", 1);
    expect(next.destroyed).toBe(false);
    const current = h.publish(1, frame, 2);
    ipcMain.emit(prefix + "ack", event(child), 1);
    expect(h.publish(2, frame, 2)).toBe(false);
    ipcMain.emit(prefix + "ack", event(next), 1);
    expect(await current).toBe(true);
    call(h.main, "close", 2);
    expect(next.destroyed).toBe(true);
  });

  it("refuses malformed frames before sending or consuming a sequence number", async () => {
    const h = setup();
    const child = h.ready();
    for (const seq of [-1, 1.1, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) expect(h.publish(seq)).toBe(false);
    for (const payload of [{ ...frame, path: "/tmp/test" }, { ...frame, title: "/private/file" }, frame.panes[0].rgba]) {
      expect(h.publish(1, payload)).toBe(false);
    }
    expect(child.webContents.send).not.toHaveBeenCalled();
    child.webContents.send.mockImplementationOnce(() => { throw new Error("closed"); });
    expect(await h.publish(1)).toBe(false);
    expect(child.destroyed).toBe(true);
  });

  it.each(["study", "native", "main close", "main crash", "child crash", "main reload", "child reload", "quit"])(
    "revokes the child and settles outstanding delivery on %s", async reason => {
      const h = setup();
      const child = h.ready();
      const sent = h.publish(1);
      for (const window of [h.main, child]) {
        window.webContents.emit("did-start-navigation", { isMainFrame: false, isSameDocument: false });
        window.webContents.emit("did-start-navigation", {}, "", true, true);
      }
      expect(child.destroyed).toBe(false);
      switch (reason) {
        case "study": h.changeStudy(); break;
        case "native": child.destroy(); break;
        case "main close": h.main.destroy(); break;
        case "main crash": h.main.webContents.emit("render-process-gone"); break;
        case "child crash": child.webContents.emit("render-process-gone"); break;
        case "main reload": h.main.webContents.emit("did-start-navigation", {}, "", false, true); break;
        case "child reload": child.webContents.emit("did-start-navigation", { isMainFrame: true }); break;
        case "quit": h.coordinator.suspend(); break;
      }
      expect(child.destroyed).toBe(true);
      expect(await sent).toBe(false);
      expect(() => call(child, "ready")).toThrow("stale");
      if (reason === "quit") {
        expect(() => h.open()).toThrow("stale");
        h.coordinator.resume();
        expect(h.ready().destroyed).toBe(false);
      }
    },
  );

  it("bounds startup and acknowledgement waits, even when the loader fails or never resolves", async () => {
    vi.useFakeTimers();
    const h = setup();
    h.load.mockRejectedValueOnce(new Error("load failed"));
    expect(await h.open().opening).toEqual({ open: false, generation: 1 });
    h.load.mockImplementationOnce(() => new Promise(() => {}));
    const waiting = h.open();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(await waiting.opening).toEqual({ open: false, generation: 2 });
    expect(waiting.child.destroyed).toBe(true);
    const child = h.ready();
    const sent = h.publish(1, frame, 3);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await sent).toBe(false);
    expect(child.destroyed).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("cancels a pending open and ignores a late load failure from a retired window", async () => {
    const h = setup();
    let fail!: () => void;
    h.load.mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject; }));
    const first = h.open();
    await Promise.resolve();
    h.changeStudy();
    expect(await first.opening).toEqual({ open: false, generation: 1 });
    const current = h.ready();
    fail();
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(current.destroyed).toBe(false);
    h.coordinator.dispose();
    expect(h.unsubscribe).toHaveBeenCalledOnce();
    expect(current.destroyed).toBe(true);
  });
});
