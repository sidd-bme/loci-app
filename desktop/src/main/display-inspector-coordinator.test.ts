import { EventEmitter } from "node:events";
import type { BrowserWindow, IpcMainInvokeEvent } from "electron";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DISPLAY_INSPECTOR_IPC as prefix, type DisplayInspectorBinding, type DisplayInspectorSnapshot, type DisplayInspectorState,
} from "../shared/display-inspector-api";
import type { PreprocessInspectorSnapshot } from "../shared/preprocess-inspector-api";
import type { ResearchSnapshot } from "../shared/research-contracts";
import { specialist } from "../shared/specialists";

const electron = vi.hoisted(() => ({ handlers: new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown>() }));
vi.mock("electron", async () => {
  const { EventEmitter } = await import("node:events");
  return { ipcMain: { handle: (name: string, handler: never) => electron.handlers.set(name, handler) },
    screen: Object.assign(new EventEmitter(), {
      getCursorScreenPoint: () => ({ x: -350, y: 210 }),
      getDisplayNearestPoint: () => ({ workArea: { x: -1200, y: 0, width: 1200, height: 800 } }),
    }) };
});
import { screen } from "electron";
import { DisplayInspectorCoordinator } from "./display-inspector-coordinator";

class TestWindow extends EventEmitter {
  destroyed = false;
  focused = false;
  minimized = false;
  webContents = Object.assign(new EventEmitter(), {
    mainFrame: {},
    isDestroyed: () => this.destroyed,
    send: vi.fn(),
  });
  show = vi.fn();
  getBounds = () => ({ x: 30, y: 20, width: 368, height: 600 });
  setBounds = vi.fn();
  focus = vi.fn(() => { this.focused = true; });
  isFocused() { return this.focused; }
  isMinimized() { return this.minimized; }
  restore() { this.minimized = false; }
  isDestroyed() { return this.destroyed; }
  destroy() { this.destroyed = true; this.emit("closed"); }
}

const target = { sourceId: "a".repeat(32), sourceSha256: "b".repeat(64), studyGeneration: 3, documentGeneration: 4 };
const snapshot: DisplayInspectorSnapshot = {
  source: { id: target.sourceId, sha256: target.sourceSha256, name: "Stack", metadata: {} },
  channels: [{ channel: 0, gamma: 1, low: 0, high: 255, color: "#ffffff", visible: true }],
  selection: { x: 0, y: 0, width: 16, height: 16, z: 0, c: 0, t: 0, level: 0 },
  projection: "plane", interpretation: "auto", rgbMapping: null, viewReady: true,
};
const coordinators: DisplayInspectorCoordinator[] = [];
afterEach(() => { for (const item of coordinators.splice(0)) item.dispose(); });

function setup(getViewSnapshot?: () => Promise<Pick<ResearchSnapshot, "sources" | "results">>) {
  electron.handlers.clear();
  const main = new TestWindow();
  const windows: TestWindow[] = [];
  const load = vi.fn(async () => {});
  const requestedKinds: unknown[] = [];
  let changeStudy!: () => void;
  const coordinator = new DisplayInspectorCoordinator({
    getViewSnapshot,
    onViewDocumentChanged: (listener) => { changeStudy = listener; return () => {}; },
  }, (_owner, kind) => {
    requestedKinds.push(kind);
    const child = new TestWindow();
    windows.push(child);
    return { window: child as unknown as BrowserWindow, load };
  });
  coordinators.push(coordinator);
  coordinator.registerMain(main as unknown as BrowserWindow);
  coordinator.registerIpc();
  const invoke = <T,>(sender: TestWindow, frame: unknown, method: string, ...args: unknown[]) =>
    electron.handlers.get(prefix + method)!({ sender: sender.webContents, senderFrame: frame } as unknown as IpcMainInvokeEvent, ...args) as T;
  const call = <T,>(sender: TestWindow, method: string, ...args: unknown[]) => invoke<T>(sender, sender.webContents.mainFrame, method, ...args);
  const open = (nextTarget = target, nextSnapshot = snapshot) => call<DisplayInspectorBinding>(main, "open", nextTarget, nextSnapshot);
  const ownerEdits = () => main.webContents.send.mock.calls.filter(([channel]) => channel === prefix + "owner-edit").map(([, edit]) => edit);
  return { main, windows, coordinator, open, invoke, call, changeStudy, load, ownerEdits, requestedKinds };
}

describe("native Display inspector", () => {
  it("positions only a newly opened inspector from the owner drag request", async () => {
    const h = setup();
    expect(() => h.call(h.main, "open", target, snapshot, { atPointer: true, x: 10 })).toThrow("placement");
    expect(h.windows).toHaveLength(0);
    const first = h.open();
    expect(h.windows[0].setBounds).not.toHaveBeenCalled();
    h.call(h.main, "dock", first);
    const second = h.call<DisplayInspectorBinding>(h.main, "open", target, snapshot, { atPointer: true, dropPoint: { x: -1400, y: -5 } });
    const child = h.windows[1];
    expect(child.setBounds).toHaveBeenCalledExactlyOnceWith({ x: -1200, y: 0, width: 368, height: 600 });
    expect(child.show).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(child.show).toHaveBeenCalledOnce());
    expect(h.call(h.main, "open", target, snapshot, { atPointer: true })).toEqual(second);
    expect(child.setBounds).toHaveBeenCalledOnce();
  });

  it("restricts each role and relays only a bound display intent", async () => {
    const h = setup();
    const binding = h.open();
    const child = h.windows[0];
    expect(binding).toEqual({ ...target, generation: 1 });
    expect(h.call<DisplayInspectorState>(child, "state")).toEqual({ binding, snapshot, sequence: 0 });
    expect(() => h.call(h.main, "state")).toThrow("stale");
    expect(() => h.call(child, "open", target, snapshot)).toThrow("stale");
    expect(() => h.call(child, "publish", binding, snapshot)).toThrow("stale");
    expect(() => h.call(new TestWindow(), "state")).toThrow("stale");
    expect(() => h.invoke(child, {}, "state")).toThrow("stale");
    expect(() => h.invoke(child, null, "state")).toThrow("stale");
    const edit = { kind: "channel", channel: 0, edit: { field: "opacity", value: 0.5 } };
    await vi.waitFor(() => expect(child.show).toHaveBeenCalledOnce());
    expect(() => h.call(child, "edit", binding, { kind: "viewer_tile" })).toThrow("invalid");
    expect(() => h.call(child, "edit", binding, { kind: "channel", channel: 0, edit: { field: "low", value: Infinity } })).toThrow("invalid");
    expect(() => h.call(child, "edit", { ...binding, studyGeneration: 2 }, edit)).toThrow("stale");
    expect(() => h.call(h.main, "edit", binding, edit)).toThrow("stale");
    h.call(child, "edit", binding, edit);
    expect(h.ownerEdits()).toEqual([{ binding, action: edit }]);
    const changed = { ...snapshot, channels: [{ ...snapshot.channels[0], opacity: 0.5 }] };
    h.call(h.main, "publish", binding, changed);
    expect(child.webContents.send).toHaveBeenLastCalledWith(prefix + "state-changed", { binding, snapshot: changed, sequence: 1 });
    expect(() => h.call(h.main, "publish", binding, { ...changed, source: { ...changed.source, sha256: "c".repeat(64) } })).toThrow("stale");
  });

  it("bounds the expanded sections and requires an ordered, plane-specific pair of levels", async () => {
    const h = setup();
    const binding = h.open();
    const child = h.windows[0];
    await vi.waitFor(() => expect(child.show).toHaveBeenCalledOnce());
    const edit = { field: "range", value: [0, 20], plane: { t: 0, z: 0, c: 0 } };
    const apply = (change: unknown) => h.call(child, "edit", binding, { kind: "channel", channel: 0, edit: change });
    for (const patch of [{ value: [3, 2] }, { value: [0, Infinity] }, { value: [0] }, { plane: { z: -1 } }]) {
      expect(() => apply({ ...edit, ...patch })).toThrow("invalid");
    }
    for (const levels of [[1, 1], [0, -1], Array.from({ length: 17 }, (_, i) => i)]) {
      expect(() => h.call(child, "edit", binding, { kind: "sections", sections: { channels: [], levels }, sampling: true })).toThrow("invalid");
    }
    apply(edit);
    expect(h.ownerEdits()).toEqual([{ binding, action: { kind: "channel", channel: 0, edit } }]);
  });

  it("lets a detached inspector undo only the Auto operation it can see", async () => {
    const h = setup();
    const binding = h.open();
    const child = h.windows[0];
    await vi.waitFor(() => expect(child.show).toHaveBeenCalledOnce());
    const undo = { kind: "undo-auto", serial: 3 };
    expect(() => h.call(child, "edit", binding, undo)).toThrow("stale");
    h.call(h.main, "publish", binding, { ...snapshot, autoStatus: { serial: 3, changed: true } });
    expect(() => h.call(child, "edit", binding, { ...undo, serial: 1 })).toThrow("stale");
    h.call(child, "edit", binding, undo);
    h.call(h.main, "publish", binding, { ...snapshot, autoStatus: { serial: 4, changed: false } });
    expect(() => h.call(child, "edit", binding, undo)).toThrow("stale");
    expect(h.ownerEdits()).toEqual([{ binding, action: undo }]);
  });

  it.each(["dock", "native-close", "unavailable", "display-removed"])("releases comparison and returns focus after %s", async (reason) => {
    const h = setup();
    const binding = h.open();
    const child = h.windows[0];
    await vi.waitFor(() => expect(child.show).toHaveBeenCalledOnce());
    h.call(child, "edit", binding, { kind: "compare", active: true });
    child.focused = false;
    child.emit("blur");
    h.call(child, "edit", binding, { kind: "compare", active: true });
    expect(h.ownerEdits().map((item) => item.action.active)).toEqual([true, false]);
    child.focused = true;
    h.call(child, "edit", binding, { kind: "compare", active: true });
    h.main.minimized = true;
    if (reason === "dock") h.call(child, "dock", binding);
    if (reason === "native-close") child.destroy();
    if (reason === "unavailable") child.webContents.emit("render-process-gone");
    if (reason === "display-removed") screen.emit("display-removed");
    expect(h.ownerEdits().map((item) => item.action.active)).toEqual([true, false, true, false]);
    expect(h.main.webContents.send).toHaveBeenLastCalledWith(prefix + "lifecycle", { binding, status: "closed", reason });
    expect(h.main.focus).toHaveBeenCalledOnce();
    expect(h.main.isMinimized()).toBe(false);
    expect(child.isDestroyed()).toBe(true);
  });

  it("drops a pending load on study change and fences shutdown, source replacement and renderer reload", async () => {
    const h = setup();
    let completeLoad!: () => void;
    h.load.mockImplementationOnce(() => new Promise<void>((resolve) => { completeLoad = resolve; }));
    const old = h.open();
    const retired = h.windows[0];
    await vi.waitFor(() => expect(h.load).toHaveBeenCalledOnce());
    h.changeStudy();
    completeLoad();
    expect(retired.isDestroyed()).toBe(true);
    expect(retired.show).not.toHaveBeenCalled();
    h.coordinator.suspend();
    expect(() => h.open()).toThrow("stale");
    h.coordinator.resume();
    const next = h.open({ ...target, studyGeneration: 4 });
    expect(() => h.call(h.main, "focus", old)).toThrow("stale");
    const child = h.windows[1];
    await vi.waitFor(() => expect(child.show).toHaveBeenCalledOnce());
    child.webContents.emit("did-start-navigation", { isMainFrame: true, isSameDocument: true });
    expect(child.isDestroyed()).toBe(false);
    child.webContents.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false });
    expect(child.isDestroyed()).toBe(true);
    const nextSource = { ...target, sourceId: "c".repeat(32), sourceSha256: "d".repeat(64), studyGeneration: 4 };
    const newBinding = h.open(nextSource, { ...snapshot, source: { ...snapshot.source, id: nextSource.sourceId, sha256: nextSource.sourceSha256 } });
    h.call(h.main, "revoke", next);
    expect(h.call<DisplayInspectorState>(h.windows[2], "state").binding).toEqual(newBinding);
    h.main.webContents.emit("did-start-navigation", { isMainFrame: true }, "app://renderer", false, true);
    expect(h.windows[2].isDestroyed()).toBe(true);
  });
});

const scoresTarget = { ...target, kind: "scores" as const, resultId: "c".repeat(32), resultRevisionHash: "d".repeat(64),
  modelId: "nimbus-v1", modelSha256: specialist("nimbus-v1").sha256, channel: 0 };
const field = { id: target.sourceId, sha256: target.sourceSha256, name: "Field" };
const scoresStudy = {
  sources: [{ ...field, metadata: { levels: [{ index: 0, dimensions: { t: 1, z: 1, c: 1, x: 96, y: 64 } }],
    channel_dtypes: ["uint16"] } }],
  results: [{ id: scoresTarget.resultId, revision_hash: scoresTarget.resultRevisionHash, kind: "external-labels",
    source_id: field.id, source_sha256: field.sha256, object_count: 2, created_at: "2026-12-27",
    selection: { ...snapshot.selection, width: 96, height: 64 }, arrays: { labels: { shape: [64, 96] } } }],
};
const scoresSnapshot = {
  kind: "scores", source: field, busy: false, selected: 11, initialSort: { by: "score", direction: -1 },
  data: { schema: "loci.nimbus-scores/v1", result_id: scoresTarget.resultId, revision_hash: scoresTarget.resultRevisionHash,
    source_id: field.id, source_sha256: field.sha256, channel: 0, marker: "Channel 1", single_field_dataset: true,
    model_id: scoresTarget.modelId, model_sha256: scoresTarget.modelSha256, normalization_value: 1.5, quantile: .999, total: 2,
    rows: [{ label: 11, score: .41, mean_intensity: .7, area_px: 44 }, { label: 31, score: .61025, mean_intensity: .2, area_px: 48 }] },
};

it("grants a score window only the exact field and mask, and forwards only an available label", async () => {
  const h = setup(async () => scoresStudy);
  const open = (s: unknown) => h.call<DisplayInspectorBinding>(h.main, "open", scoresTarget, s);
  const { data } = scoresSnapshot;
  for (const change of [{ result_id: "e".repeat(32) }, { revision_hash: "e".repeat(64) },
    { model_sha256: "e".repeat(64) }, { channel: 1 }, { source_sha256: "e".repeat(64) }, { rows: Array(1025).fill(data.rows[0]) }])
    expect(() => open({ ...scoresSnapshot, data: { ...data, ...change } })).toThrow("stale");
  expect(h.windows).toHaveLength(0);
  const binding = open({ ...scoresSnapshot, source: { ...field, derivation: { note: "owner only" } },
    data: { ...data, extra: "unused", rows: data.rows.map(row => ({ ...row, extra: "unused" })) } });
  const child = h.windows[0];
  expect(h.requestedKinds).toEqual(["scores"]);
  expect(() => h.call(child, "state")).toThrow("stale");
  await vi.waitFor(() => expect(child.show).toHaveBeenCalledOnce());
  expect(h.call<DisplayInspectorState>(child, "state").snapshot).toEqual(scoresSnapshot);
  const locate = { kind: "locate-label", label: 31 };
  const edit = (action: unknown) => h.call(child, "edit", binding, action);
  for (const label of [0, 1, -1, 31.1, NaN, "31", 32]) expect(() => edit({ ...locate, label })).toThrow("stale");
  for (const patch of [{ resultId: "e".repeat(32) }, { resultRevisionHash: "e".repeat(64) }, { channel: 1 },
    { modelId: "other" }, { generation: 2 }, { documentGeneration: 5 }])
    expect(() => h.call(child, "edit", { ...binding, ...patch }, locate)).toThrow("stale");
  expect(() => edit({ kind: "reset" })).toThrow("stale");
  expect(() => h.call(h.main, "edit", binding, locate)).toThrow("stale");
  expect(() => h.call(child, "publish", binding, scoresSnapshot)).toThrow("stale");
  const publish = (patch: object) => h.call(h.main, "publish", binding, { ...scoresSnapshot, ...patch });
  expect(() => publish({ selected: 77 })).toThrow("stale");
  expect(() => publish({ data: { ...data, rows: [{ ...data.rows[0], score: .22 }, data.rows[1]] } })).toThrow("stale");
  publish({ busy: true });
  expect(() => edit(locate)).toThrow("stale");
  publish({ selected: null });
  edit({ ...locate, resultId: "never forwarded" });
  expect(h.ownerEdits()).toEqual([{ binding, action: locate }]);
  expect(h.main.focus).not.toHaveBeenCalled();
  publish({ selected: 31 });
  expect(child.webContents.send).toHaveBeenLastCalledWith(prefix + "state-changed", {
    binding, snapshot: { ...scoresSnapshot, selected: 31 }, sequence: 3,
  });
  h.call(h.main, "focus", binding);
  expect(child.focus).toHaveBeenCalledTimes(2);
  h.call(child, "dock", binding);
  expect(h.main.focus).toHaveBeenCalledOnce();
  expect(() => edit(locate)).toThrow("stale");
});

it("withholds scores on missing study access, relink, different revision or invalid score data", async () => {
  for (const [access, value] of [
    [undefined, scoresSnapshot],
    [async () => ({ ...scoresStudy, sources: [{ ...scoresStudy.sources[0], locator_state: "relink-required" as const }] }), scoresSnapshot],
    [async () => ({ ...scoresStudy, results: [{ ...scoresStudy.results[0], revision_hash: "f".repeat(64) }] }), scoresSnapshot],
    [async () => scoresStudy, { ...scoresSnapshot, data: { ...scoresSnapshot.data, normalization_value: Infinity } }],
  ] as const) {
    const h = setup(access);
    h.call(h.main, "open", scoresTarget, value);
    const child = h.windows[0];
    await vi.waitFor(() => expect(child.isDestroyed()).toBe(true));
    expect(h.load).not.toHaveBeenCalled();
    expect(child.webContents.send).not.toHaveBeenCalled();
    expect(() => h.call(child, "state")).toThrow("stale");
  }
});

it("revokes a pending table even if the next study contains identical source and result IDs", async () => {
  let release!: (value: typeof scoresStudy) => void;
  const access = new Promise<typeof scoresStudy>(resolve => { release = resolve; });
  const read = vi.fn(() => access);
  const h = setup(read);
  const binding = h.call(h.main, "open", scoresTarget, scoresSnapshot);
  await vi.waitFor(() => expect(read).toHaveBeenCalledOnce());
  h.call(h.main, "publish", binding, { ...scoresSnapshot, selected: 31 });
  h.changeStudy();
  release(scoresStudy);
  await access;
  expect(h.windows[0].isDestroyed()).toBe(true);
  expect(h.windows[0].webContents.send).not.toHaveBeenCalled();
  expect(h.load).not.toHaveBeenCalled();
});

const preprocessTarget = { ...target, kind: "preprocess" as const };
const preprocess: PreprocessInspectorSnapshot = {
  kind: "preprocess", source: { id: target.sourceId, sha256: target.sourceSha256, name: "Stack" },
  selection: snapshot.selection, dimensions: { x: 16, y: 16, z: 1, t: 1, c: 1 }, spatialUnit: "px",
  input: { kind: "scalar", names: ["Channel 1"], hidden: false }, inputDisabled: false,
  drawing: false, revision: 7, editor: { rows: [], selected: null, focus: null }, previewDisabled: false,
};

it.each([true, false])("reports whether a retired Preprocess edit was acknowledged (%s)", async (acknowledged) => {
  const h = setup();
  const binding = h.call<DisplayInspectorBinding>(h.main, "open", preprocessTarget, preprocess);
  const child = h.windows[0];
  await vi.waitFor(() => expect(child.show).toHaveBeenCalledOnce());
  h.call(child, "edit", binding, { kind: "preprocess", request: 1, edit: { kind: "draft", id: 1, text: "-" } });
  if (acknowledged) h.call(h.main, "publish", binding, preprocess, false, 1);
  expect(h.call(h.main, "revoke", binding)).toBe(acknowledged ? undefined : "unavailable");
  expect(h.main.webContents.send).toHaveBeenLastCalledWith(prefix + "lifecycle", {
    binding, status: "closed", reason: acknowledged ? "revoked" : "unavailable",
  });
  expect(child.isDestroyed()).toBe(true);
  expect(h.main.focus).not.toHaveBeenCalled();
});

it("hosts one inspector, binds Preprocess to the native source, and waits for owner acknowledgement before docking", async () => {
  const h = setup();
  expect(() => h.call(h.main, "open", preprocessTarget, snapshot)).toThrow("stale");
  const binding = h.call<DisplayInspectorBinding>(h.main, "open", preprocessTarget, preprocess);
  const child = h.windows[0];
  expect(h.requestedKinds).toEqual(["preprocess"]);
  expect(() => h.open()).toThrow("stale");
  expect(h.windows).toHaveLength(1);
  await vi.waitFor(() => expect(child.show).toHaveBeenCalledOnce());
  expect(() => h.call(child, "edit", binding, { kind: "reset" })).toThrow("invalid");
  expect(() => h.call(child, "edit", binding, { kind: "preprocess", request: 1, edit: { kind: "run_recipe" } })).toThrow("invalid");
  expect(() => h.call(child, "edit", binding, { kind: "preprocess", request: 1, edit: { kind: "draft", id: 1, text: "0".repeat(129) } })).toThrow("invalid");
  expect(() => h.call(child, "edit", binding, { kind: "preprocess", request: 1, edit: { kind: "restore-numbers", revision: -1 } })).toThrow("invalid");
  for (const edit of [
    { kind: "channel", channel: 1.5, revision: 7 },
    { kind: "channel", channel: 0 },
    { kind: "rgb-intensity", enabled: "yes", revision: 7 },
    { kind: "rgb-intensity", enabled: true, revision: -1 },
  ]) expect(() => h.call(child, "edit", binding, { kind: "preprocess", request: 1, edit })).toThrow("invalid");
  const action = { kind: "preprocess", request: 1, edit: { kind: "draft", id: 1, text: "-" } };
  expect(() => h.call(child, "edit", { ...binding, sourceSha256: "c".repeat(64) }, action)).toThrow("stale");
  expect(() => h.call(h.main, "edit", binding, action)).toThrow("stale");
  h.call(child, "edit", binding, action);
  expect(() => h.call(child, "edit", binding, action)).toThrow("stale");
  expect(h.ownerEdits()).toEqual([{ binding, action }]);
  const restore = { kind: "preprocess", request: 2, edit: { kind: "restore-numbers", revision: 7 } };
  h.call(child, "edit", binding, restore);
  expect(h.ownerEdits()).toEqual([{ binding, action }, { binding, action: restore }]);
  expect(() => h.call(child, "dock", binding)).toThrow("stale");
  const preventDefault = vi.fn();
  child.emit("close", { preventDefault });
  expect(preventDefault).toHaveBeenCalledOnce();
  expect(h.call<DisplayInspectorState>(child, "state").dockRequested).toBe(true);
  expect(() => h.call(h.main, "publish", binding, { ...preprocess, source: { ...preprocess.source, id: "other" } }, false, 1)).toThrow("stale");
  expect(() => h.call(h.main, "publish", binding, { ...preprocess, restoreNumbers: "blocked" }, false, 1)).toThrow("stale");
  expect(() => h.call(h.main, "publish", binding, preprocess, false, 2)).toThrow("stale");
  h.call(h.main, "publish", binding, { ...preprocess, previewDisabled: true, restoreNumbers: true }, false, 1);
  expect(h.call<DisplayInspectorState>(child, "state")).toMatchObject({ acknowledgedRequest: 1, snapshot: { previewDisabled: true, restoreNumbers: true } });
  expect(() => h.call(child, "dock", binding)).toThrow("stale");
  h.call(h.main, "publish", binding, preprocess, false, 2);
  h.call(child, "dock", binding);
  expect(child.isDestroyed()).toBe(true);
  expect(h.main.webContents.send).toHaveBeenLastCalledWith(prefix + "lifecycle", { binding, status: "closed", reason: "dock" });
  const display = h.open();
  expect(display.generation).toBe(binding.generation + 1);
  expect(() => h.call(child, "edit", binding, action)).toThrow("stale");
});
