import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPresentationOwnerApi } from "./presentation-bridge";
import {
  checkedPresentationFrame, PRESENTATION_IPC as prefix,
  type PresentationApi, type PresentationFrame, type PresentationOwnerApi,
} from "./shared/presentation-api";

const electron = vi.hoisted(() => ({
  expose: vi.fn(), invoke: vi.fn(), send: vi.fn(), on: vi.fn(), removeListener: vi.fn(),
}));
vi.mock("electron", () => ({
  contextBridge: { exposeInMainWorld: electron.expose },
  ipcRenderer: electron,
  webUtils: {},
}));

const pane = { label: "A", width: 1, height: 1, rgba: Uint8Array.of(0, 1, 2, 255) };
const frame = { title: "Field", detail: "Z 3/4 · 20 µm", panes: [pane] };

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
});
afterEach(() => vi.unstubAllGlobals());

describe("isolated presentation preload", () => {
  it("exposes only frame subscription, ready, acknowledgement and close in the child", async () => {
    vi.stubGlobal("process", { ...process, isMainFrame: true });
    await import("./presentation-preload");
    expect(electron.expose).toHaveBeenCalledExactlyOnceWith("lociPresentation", expect.any(Object));
    const api = electron.expose.mock.calls[0][1] as PresentationApi;
    expect(Object.keys(api).sort()).toEqual(["ack", "close", "onFrame", "ready"]);
    const listener = vi.fn();
    const unsubscribe = api.onFrame(listener);
    const [channel, receive] = electron.on.mock.calls[0];
    expect(channel).toBe(prefix + "frame");
    await api.ready();
    receive({ sender: "native event" }, 1, frame, "extra");
    receive({}, 2, { ...frame, path: "secret" });
    receive({}, 3, null);
    expect(listener.mock.calls).toEqual([[1, frame], [3, null]]);
    api.ack(NaN);
    api.ack(3);
    expect(electron.send).toHaveBeenCalledExactlyOnceWith(prefix + "ack", 3);
    await api.close();
    expect(electron.invoke.mock.calls).toEqual([[prefix + "ready"], [prefix + "dismiss"]]);
    unsubscribe();
    expect(electron.removeListener).toHaveBeenCalledExactlyOnceWith(channel, receive);
  });

  it.each([[false, false], [false, true], [true, false], [true, true]])(
    "limits owner methods to the workspace main frame (workspace=%s, main=%s)", async (workspace, isMainFrame) => {
      vi.stubGlobal("process", { ...process, isMainFrame, argv: workspace ? ["--loci-main-workspace"] : [] });
      await import("./preload");
      const exposed = new Map(electron.expose.mock.calls.map(([key, value]) => [key, value]));
      expect(exposed.has("lociPresentation")).toBe(false);
      expect(exposed.has("lociPresentationOwner")).toBe(workspace && isMainFrame);
      if (!isMainFrame) {
        await import("./presentation-preload");
        expect(electron.expose.mock.calls.some(([key]) => key === "lociPresentation")).toBe(false);
      }
      if (!workspace || !isMainFrame) return;
      const owner = exposed.get("lociPresentationOwner") as PresentationOwnerApi;
      expect(Object.keys(owner).sort()).toEqual(["close", "onState", "open", "publish", "state"]);
      const listener = vi.fn();
      const unsubscribe = owner.onState(listener);
      const [channel, receive] = electron.on.mock.calls.at(-1)!;
      const state = { open: true, generation: 1 };
      receive({ sender: "native" }, { ...state, extra: true }, "extra");
      receive({}, { ...state, generation: 1.5 });
      expect(listener).toHaveBeenCalledExactlyOnceWith(state);
      unsubscribe();
      expect(electron.removeListener).toHaveBeenLastCalledWith(channel, receive);
      await owner.open();
      await owner.state();
      await owner.close(1);
      expect(electron.invoke.mock.calls).toEqual([[prefix + "open"], [prefix + "state"], [prefix + "close", 1]]);
    },
  );

  it("applies backpressure before IPC and allows a clear to overtake a pending publication", async () => {
    const owner = createPresentationOwnerApi(electron);
    const invalid = { ...frame, grant: "unexpected" } as PresentationFrame;
    expect(await owner.publish(1, 0, invalid)).toBe(false);
    expect(await owner.publish(Infinity, 1, frame)).toBe(false);
    expect(await owner.publish(1, -1, null)).toBe(false);
    expect(electron.invoke).not.toHaveBeenCalled();
    let supersede!: (ok: boolean) => void;
    let acknowledge!: (ok: boolean) => void;
    electron.invoke.mockReturnValueOnce(new Promise(resolve => { supersede = resolve; }))
      .mockReturnValueOnce(new Promise(resolve => { acknowledge = resolve; }));
    const sent = owner.publish(1, 0, frame);
    expect(await owner.publish(1, 0, null)).toBe(false);
    expect(await owner.publish(1, 1, frame)).toBe(false);
    const clear = owner.publish(1, 2, null);
    supersede(false);
    expect(await sent).toBe(false);
    expect(await owner.publish(1, 3, frame)).toBe(false);
    acknowledge(true);
    expect(await clear).toBe(true);
    expect(electron.invoke.mock.calls).toEqual([
      [prefix + "publish", 1, 0, frame], [prefix + "publish", 1, 2, null],
    ]);
  });
});

describe("presentation frame validation", () => {
  it("allows the exact single and paired pixel limits without copying the raster or forwarding extra properties", () => {
    const rgba = new Uint8Array(4096 * 1024 * 4);
    const single = checkedPresentationFrame({ ...frame, title: "µ".repeat(256), detail: "A/B · Z 2/4 · 0.2 µm/px",
      panes: [{ ...pane, width: 4096, height: 1024, rgba }] });
    // Give matchers scalars only. A failed equality comparison can enumerate every byte.
    expect(single?.panes[0].rgba.buffer === rgba.buffer).toBe(true);
    const a = { ...pane, width: 2048, height: 1024, rgba: new Uint8Array(2048 * 1024 * 4) };
    const b = { ...a, label: "B" };
    const extra = Object.assign(a.rgba, { secret: "extra" });
    const pair = checkedPresentationFrame({ ...frame, panes: [a, b] });
    expect(pair?.panes.length).toBe(2);
    expect(pair!.panes[0].rgba === extra).toBe(false);
    expect(Object.hasOwn(pair!.panes[0].rgba, "secret")).toBe(false);
    expect(checkedPresentationFrame({ ...frame, panes: [single!.panes[0], single!.panes[0]] }) === undefined).toBe(true);
  });

  it("rejects mismatched geometry, shape, type, byte counts and overlarge backing stores", () => {
    const oversized = { ...pane, width: 4097, rgba: new Uint8Array(4097 * 4) };
    for (const panes of [
      [], [pane, pane, pane], [pane, { ...pane, width: 2, rgba: new Uint8Array(8) }],
      [null], new Array(1), [pane.rgba], [{ ...pane, sourceId: "extra" }],
      [oversized], [{ ...oversized, width: 1, height: 4097 }],
      [{ ...pane, width: 0, rgba: new Uint8Array(0) }], [{ ...pane, height: 0.5, rgba: new Uint8Array(2) }],
    ]) expect(checkedPresentationFrame({ ...frame, panes })).toBeUndefined();
    for (const rgba of [
      [0, 0, 0, 0], new Uint8ClampedArray(4), new Uint32Array(1), new Uint8Array(3), new Uint8Array(5),
      new Uint8Array(new SharedArrayBuffer(4)), new Uint8Array(100).subarray(0, 4), new Uint8Array(8).subarray(4),
    ]) expect(checkedPresentationFrame({ ...frame, panes: [{ ...pane, rgba }] })).toBeUndefined();
  });

  it("rejects paths, controls, non-strings and excess text in every visible field", () => {
    for (const value of ["x".repeat(257), {}, null, "x\ny", "\u202e", "file:///a", "C:\\a", "x /private/a",
      "relative/name.tiff", "\\\\host\\share", "../a", "https://example.org"]) {
      expect(checkedPresentationFrame({ ...frame, title: value })).toBeUndefined();
      expect(checkedPresentationFrame({ ...frame, detail: value })).toBeUndefined();
      expect(checkedPresentationFrame({ ...frame, panes: [{ ...pane, label: value }] })).toBeUndefined();
    }
  });
});
