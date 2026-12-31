import { EventEmitter } from "node:events";
import path from "node:path";
import type { BrowserWindow, IpcMainInvokeEvent } from "electron";
import { afterEach, expect, it, vi } from "vitest";
import type { InstrumentSession, SavedRun } from "../shared/instrument";
import { InstrumentWindow } from "./instrument-window";

const { handlers, picker, savePicker, consent } = vi.hoisted(() => ({
  handlers: new Map<string, (e: IpcMainInvokeEvent, ...args: unknown[]) => unknown>(), picker: vi.fn(), savePicker: vi.fn(), consent: vi.fn(),
}));
vi.mock("electron", () => ({
  ipcMain: { handle: (channel: string, handle: never) => handlers.set(channel, handle) },
  dialog: { showOpenDialog: picker, showSaveDialog: savePicker, showMessageBox: consent },
}));
vi.mock("./worker-client", () => ({ sanitizedWorkerErrorMessage: (value: string) => value }));

class WindowStub extends EventEmitter {
  destroyed = false;
  webContents = Object.assign(new EventEmitter(), {
    mainFrame: {}, isDestroyed: () => this.destroyed, send: vi.fn(),
  });
  show = vi.fn();
  focus = vi.fn();
  isFocused = vi.fn(() => true);
  isMinimized = vi.fn(() => false);
  restore = vi.fn();
  isDestroyed() { return this.destroyed; }
  destroy() { this.destroyed = true; this.emit("closed"); }
  async call(name: string, ...args: unknown[]) {
    return handlers.get("loci-instrument:" + name)!({
      sender: this.webContents, senderFrame: this.webContents.mainFrame,
    } as unknown as IpcMainInvokeEvent, ...args);
  }
}
const key = { sha256: "a".repeat(64), revision: 0 };
const view = { reading: 0, compare: null, cursor: 0, window: null };
const file = path.resolve("user", "data.tsv");
const project = { project_id: "b".repeat(32), saved: false, title: "Run" };
let manager: InstrumentWindow;
async function setup(catalog: Omit<InstrumentSession, "binding"> = { project: null, runs: [] }) {
  const owner = new WindowStub(), child = new WindowStub();
  let change!: (reason?: "copy" | "instrument") => void;
  const bridge = {
    instrumentCatalog: vi.fn(async () => catalog),
    shareInstrument: vi.fn(),
    readInstrument: vi.fn().mockResolvedValue({ sha256: key.sha256 }),
    instrumentComparison: vi.fn(),
    saveInstrument: vi.fn().mockImplementation(async () => {
      change("instrument");
      return { receipt: { ...key, view, revision: 1, linked: true, view_sha256: "e".repeat(64),
        members: { spectra: { sha256: "f".repeat(64), bytes: 170, encoding: "utf-8" } } }, created: project };
    }),
    onViewDocumentChanged: (listener: typeof change) => { change = listener; return () => {}; },
  };
  const create = vi.fn(() => ({ window: child as unknown as BrowserWindow, load: async () => {} }));
  manager = new InstrumentWindow(bridge, create);
  manager.registerMain(owner as unknown as BrowserWindow);
  manager.registerIpc();
  await owner.call("open");
  const { binding } = await child.call("session") as InstrumentSession;
  return { owner, child, bridge, create, change, binding };
}

afterEach(() => { manager?.dispose(); handlers.clear(); picker.mockReset(); savePicker.mockReset(); consent.mockReset(); });

it("restricts picker and study actions to the sandbox's current main frame", async () => {
  const { owner, child, binding, create } = await setup();
  child.isMinimized.mockReturnValue(true);
  await owner.call("open");
  expect(child.restore).toHaveBeenCalledOnce();
  expect(create).toHaveBeenCalledOnce();
  await expect(child.call("open")).rejects.toThrow();
  await expect(owner.call("choose", binding)).rejects.toThrow();
  await expect(child.call("choose", binding, file)).rejects.toThrow();
  await expect(handlers.get("loci-instrument:choose")!({ sender: child.webContents, senderFrame: {} } as never, binding)).rejects.toThrow();
  await expect(child.call("read", binding, key, view)).rejects.toThrow();
  await expect(child.call("drop", binding, ["relative.tsv"])).rejects.toThrow();
  expect(picker).not.toHaveBeenCalled();
  picker.mockResolvedValueOnce({ canceled: true });
  expect(await child.call("choose", binding)).toBeNull();
});

it("keeps the verified picker result once and drops the preview grant across Save As", async () => {
  const { owner, child, binding, bridge, change } = await setup();
  picker.mockResolvedValueOnce({ canceled: false, filePaths: [file] });
  await child.call("choose", binding);
  expect(bridge.readInstrument).toHaveBeenCalledWith({ paths: [file], expected: null, view: null });
  for (const malformed of [{ ...key, paths: [file] }, { ...key, sha256: "d".repeat(64) }, { ...key, revision: 1 }])
    await expect(child.call("keep", binding, malformed, view)).rejects.toThrow();
  for (const malformed of [{ ...view, path: file }, { ...view, cursor: false }, { ...view, window: [1, 1] }])
    await expect(child.call("keep", binding, key, malformed)).rejects.toThrow();
  const updated = await child.call("keep", binding, key, view) as InstrumentSession;
  expect(child.destroyed).toBe(false);
  expect(bridge.saveInstrument).toHaveBeenCalledExactlyOnceWith(null,
    { action: "add", sha256: key.sha256, paths: [file], view }, expect.any(Function));
  expect(JSON.stringify(updated)).not.toContain("data.tsv");
  expect(owner.webContents.send).toHaveBeenCalledWith("loci-instrument:study-changed", project.project_id);
  await expect(child.call("read", binding, key, null)).rejects.toThrow();
  await expect(child.call("read", updated.binding, key, null)).rejects.toThrow();
  await child.call("read", updated.binding, { ...key, revision: 1 }, null);
  expect(bridge.readInstrument).toHaveBeenLastCalledWith({ ...key, revision: 1, project_id: project.project_id, view: null });
  await child.call("save-as", updated.binding);
  expect(owner.webContents.send).toHaveBeenCalledWith("loci:save-project-requested");
  change("copy");
  expect(child.webContents.send).toHaveBeenCalledWith("loci-instrument:copy");
  await expect(child.call("read", updated.binding, { ...key, revision: 1 }, null)).rejects.toThrow();
  change();
  expect(child.destroyed).toBe(true);
});

it("revokes the picker before a new study can receive its delayed result", async () => {
  const { child, binding, bridge, change } = await setup();
  let finish!: (value: unknown) => void;
  picker.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const choose = child.call("choose", binding);
  change();
  finish({ canceled: false, filePaths: [file] });
  await expect(choose).rejects.toThrow();
  expect(bridge.readInstrument).not.toHaveBeenCalled();
  expect(bridge.saveInstrument).not.toHaveBeenCalled();
});

it("waits for an active publication before allowing a normal close", async () => {
  const { child, binding, bridge } = await setup();
  await child.call("drop", binding, [file]);
  let finish!: (value: unknown) => void;
  bridge.saveInstrument.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const keep = child.call("keep", binding, key, view);
  const preventDefault = vi.fn();
  child.emit("close", { preventDefault });
  expect(preventDefault).toHaveBeenCalledOnce();
  await expect(child.call("choose", binding)).rejects.toThrow("Wait");
  finish({ receipt: { ...key, view, revision: 1 }, created: project });
  await keep;
  expect(manager.confirmLeave()).toBe(true);
});

it("allows only a current owner to drop a file or choose an existing record", async () => {
  const { owner, child, binding, bridge } = await setup();
  await expect(child.call("drop-from-study", [file])).rejects.toThrow();
  await expect(owner.call("open", { ...key, revision: 2, path: file })).rejects.toThrow();
  await expect(child.call("list", "fake")).rejects.toThrow();
  await expect(owner.call("list", "fake")).rejects.toThrow();
  await owner.call("drop-from-study", [file]);
  expect(child.webContents.send).toHaveBeenCalledWith("loci-instrument:command", "dropped");
  await child.call("choose", binding);
  expect(bridge.readInstrument).toHaveBeenCalledWith({ paths: [file], expected: null, view: null });
  expect(picker).not.toHaveBeenCalled();
  await owner.call("open", { ...key, revision: 2 });
  expect(child.webContents.send).toHaveBeenCalledWith("loci-instrument:command", { ...key, revision: 2 });
});

it("exports only the selected saved view and revokes a delayed file choice on study change", async () => {
  const { child, binding, bridge, change } = await setup();
  picker.mockResolvedValueOnce({ canceled: false, filePaths: [file] });
  await child.call("choose", binding);
  const hash = "e".repeat(64), archive = path.resolve("user", "comparison.zip");
  await expect(child.call("export", binding, key, hash)).rejects.toThrow();
  const updated = await child.call("keep", binding, key, view) as InstrumentSession;
  const saved = { ...key, revision: 1 };
  await expect(child.call("export", binding, saved, hash)).rejects.toThrow();
  await expect(child.call("export", updated.binding, saved, "b".repeat(64))).rejects.toThrow();
  await expect(child.call("export", updated.binding, saved, hash, archive)).rejects.toThrow();
  expect(savePicker).not.toHaveBeenCalled();
  savePicker.mockResolvedValueOnce({ canceled: true });
  expect(await child.call("export", updated.binding, saved, hash)).toBeNull();
  expect(bridge.instrumentComparison).not.toHaveBeenCalled();
  const receipt = { ...saved, view, action: "export", view_sha256: hash };
  bridge.instrumentComparison.mockResolvedValueOnce(receipt);
  savePicker.mockResolvedValueOnce({ canceled: false, filePath: archive });
  expect(await child.call("export", updated.binding, saved, hash)).toEqual(receipt);
  expect(bridge.instrumentComparison).toHaveBeenCalledWith(project.project_id, saved, { destination: archive, view_sha256: hash });
  await expect(child.call("verify", updated.binding, saved, archive)).rejects.toThrow();
  picker.mockResolvedValueOnce({ canceled: false, filePaths: [archive] });
  bridge.instrumentComparison.mockResolvedValueOnce({ ...receipt, action: "verify", current_revision: 1 });
  expect(await child.call("verify", updated.binding, saved)).toMatchObject({ action: "verify" });
  expect(bridge.instrumentComparison).toHaveBeenLastCalledWith(project.project_id, saved, { source: archive });
  savePicker.mockImplementationOnce(async () => { change("copy"); return { canceled: false, filePath: archive }; });
  await expect(child.call("export", updated.binding, saved, hash)).rejects.toThrow();
  expect(bridge.instrumentComparison).toHaveBeenCalledTimes(2);
});

const digest = "e".repeat(64);
const saved = { ...key, revision: 3 };
const run = { ...saved, view: { ...view, reading: 383, compare: 0 }, view_sha256: digest, count: 384, linked: true,
  reader: "test", members: { plate: { sha256: digest, bytes: 712, encoding: "utf-8" } }, file_labels: {} };
const catalog = { project: { ...project, saved: true }, runs: [run] };
const destination = path.resolve("sensitive", "Access");
const granted = { schema: "loci.agent-policy/v12", project_id: project.project_id, policy_sha256: "2".repeat(64),
  instrument_view: { ...saved, view_sha256: digest }, operations: ["inspect_action", "validate_action"], disclosures: ["measurements"] };

it("requires an exact saved view and private native consent before granting access", async () => {
  const { owner, child, binding, bridge } = await setup(catalog);
  const request = () => child.call("grant", binding, saved, digest);
  await expect(owner.call("grant", binding, saved, digest)).rejects.toThrow();
  await expect(child.call("grant", binding, saved, digest, destination)).rejects.toThrow();
  await expect(child.call("grant", binding, saved, key.sha256)).rejects.toThrow();
  await expect(child.call("grant", binding, { ...saved, revision: 1 }, digest)).rejects.toThrow();
  expect(consent).not.toHaveBeenCalled();
  consent.mockResolvedValueOnce({ response: 0 });
  await expect(request()).resolves.toBeNull();
  expect(consent).toHaveBeenCalledExactlyOnceWith(child, expect.objectContaining({
    message: "Let an assistant read P24 and A1 for one hour?", defaultId: 0, cancelId: 0,
  }));
  expect(savePicker).not.toHaveBeenCalled();
  consent.mockResolvedValue({ response: 1 });
  savePicker.mockResolvedValueOnce({ canceled: true }).mockResolvedValue({ canceled: false, filePath: destination });
  await expect(request()).resolves.toBeNull();
  expect(bridge.shareInstrument).not.toHaveBeenCalled();
  bridge.shareInstrument.mockImplementation(async (_id, _pin, expires_at) => ({ ...granted, expires_at,
    destination, config: "private", instrument_view: { ...granted.instrument_view } }));
  const start = Date.now();
  const result = await request();
  const end = Date.now();
  const expiry = bridge.shareInstrument.mock.calls[0][2];
  expect(Date.parse(expiry)).toBeGreaterThanOrEqual(start + 3_600_000);
  expect(Date.parse(expiry)).toBeLessThanOrEqual(end + 3_600_000);
  expect(bridge.shareInstrument).toHaveBeenCalledExactlyOnceWith(project.project_id, granted.instrument_view, expiry, destination);
  expect(result).toEqual({ name: "Access", expires_at: expiry, policy_sha256: granted.policy_sha256 });
  expect(owner.webContents.send).toHaveBeenCalledWith("loci-instrument:study-changed", project.project_id);
  bridge.shareInstrument.mockImplementationOnce(async (_id, _pin, expires_at) =>
    ({ ...granted, expires_at, instrument_view: { ...granted.instrument_view, revision: 5 } }));
  await expect(request()).rejects.toThrow();
  expect(owner.webContents.send).toHaveBeenCalledTimes(2);
});

it.each([false, true])("invalidates pending consent on a study switch (after confirmation = %s)", async after => {
  const { child, binding, bridge, change } = await setup(catalog);
  consent.mockImplementationOnce(async () => { if (!after) change("copy"); return { response: 1 }; });
  savePicker.mockImplementationOnce(async () => { change(); return { canceled: false, filePath: destination }; });
  await expect(child.call("grant", binding, saved, digest)).rejects.toThrow();
  expect(savePicker).toHaveBeenCalledTimes(Number(after));
  expect(bridge.shareInstrument).not.toHaveBeenCalled();
});

it.each([{ ...catalog, project }, { ...catalog, runs: [{ ...run, linked: false }] }])(
  "requires a saved study and linked originals for a connection", async input => {
    const { child, binding } = await setup(input);
    await expect(child.call("grant", binding, saved, digest)).rejects.toThrow();
    expect(consent).not.toHaveBeenCalled();
  });

it("bounds the signal choice and names the saved optics in the grant", async () => {
  const view = { reading: 0, compare: 1, signal: 2, cursor: null, window: null };
  const signals = [{wavelength_nm: 600}, {gain: 70, excitation_nm: 488, emission_nm: 530, direction: "TOP" as const}];
  const { child, bridge, binding } = await setup({ ...catalog, runs: [{ ...run, count: 96, view, signals }] });
  await child.call("read", binding, saved, { ...view, signal: 1 });
  for (const signal of [0, 33, false, 1.5, "1", null, {}, []])
    await expect(child.call("read", binding, saved, { ...view, signal })).rejects.toThrow();
  await expect(child.call("read", binding, saved, { ...view, cursor: 0 })).rejects.toThrow();
  expect(bridge.readInstrument).toHaveBeenCalledTimes(1);
  consent.mockResolvedValueOnce({ response: 0 });
  await child.call("grant", binding, saved, digest);
  expect(consent).toHaveBeenCalledWith(child, expect.objectContaining({
    message: "Let an assistant read A1 and A2, signal 2 (Gain 70, Ex 488 nm, Em 530 nm) for one hour?",
    detail: expect.stringContaining("Other signals stay private."),
  }));
});

it("checks interval bounds without treating them as a zoom or a single-round disclosure", async () => {
  const choice = { ...run.view, interval: [1, 4] as [number, number] };
  const { child, bridge, binding } = await setup({ ...catalog, runs: [{ ...run, view: choice }] });
  await child.call("read", binding, saved, choice);
  expect(bridge.readInstrument.mock.lastCall?.[0].view).toEqual(choice);
  for (const interval of [null, [], "0-1", [0], [0, 1, 2], [-1, 1], [1, 1], [1, 0], [true, 1], [0, 1.2]])
    await expect(child.call("read", binding, saved, { ...choice, interval })).rejects.toThrow();
  for (const field of [{ signal: 1 }, { trace: "melting" }])
    await expect(child.call("read", binding, saved, { ...choice, ...field })).rejects.toThrow();
});

it("passes only bounded, disjoint groups and leaves them out of assistant access", async () => {
  const groups = { "1": { wells: [0, 1, 3], omit: [1] }, "2": { wells: [383], omit: [] } };
  const grouped = { ...run.view, groups };
  const { child, bridge, binding } = await setup({ ...catalog, runs: [{ ...run, view: grouped }] });
  await child.call("read", binding, saved, grouped);
  expect(bridge.readInstrument.mock.lastCall?.[0].view).toEqual(grouped);
  const compared = { ...grouped, reference_group: "2" };
  await child.call("read", binding, saved, compared);
  expect(bridge.readInstrument.mock.lastCall?.[0].view).toEqual(compared);
  for (const bad of [null, "3", 1, false, {}])
    await expect(child.call("read", binding, saved, { ...grouped, reference_group: bad })).rejects.toThrow();
  await expect(child.call("read", binding, saved, { ...compared, groups: { "1": groups["1"] } })).rejects.toThrow();
  for (const malformed of [null, {}, { "1": null }, { "1": { wells: [1], omit: [0] } },
    { "1": { wells: [true], omit: [] } }, { "1": { wells: [0, 0], omit: [] } },
    { "1": { wells: [0, 384], omit: [] } }, { "1": { wells: [0], omit: [0] } },
    { ...groups, "2": { ...groups["2"], label: file } }, { ...groups, "2": groups["1"] }])
    await expect(child.call("read", binding, saved, { ...grouped, groups: malformed })).rejects.toThrow();
  expect(bridge.readInstrument).toHaveBeenCalledTimes(2);
  consent.mockResolvedValueOnce({ response: 0 });
  await child.call("grant", binding, saved, digest);
  expect(consent).toHaveBeenCalledWith(child, expect.objectContaining({
    message: "Let an assistant read P24 and A1 for one hour?",
    detail: expect.stringContaining("Well groups, omissions and group summaries stay private."),
  }));
});

it("only grants group readings after the native choice, at the saved round", async () => {
  const groups = { "1": { wells: [2, 26, 50], omit: [50] }, "2": { wells: [3, 27], omit: [] } };
  const choice = { ...run.view, cursor: null, window: [1, 2] as [number, number], groups, reference_group: "2" as const };
  const { child, bridge, binding } = await setup({ ...catalog, runs: [{ ...run, view: choice }] });
  const request = () => child.call("grant", binding, saved, digest);
  const result = { ...run, plate: { rows: 16, columns: 24, times: [0, 150, 480] } };
  bridge.readInstrument.mockResolvedValueOnce({ ...result, view_sha256: "a".repeat(64) });
  await expect(request()).rejects.toThrow();
  expect(consent).not.toHaveBeenCalled();
  bridge.readInstrument.mockResolvedValue(result);
  consent.mockResolvedValueOnce({ response: 0 }).mockResolvedValue({ response: 2 });
  await expect(request()).resolves.toBeNull();
  expect(bridge.shareInstrument).not.toHaveBeenCalled();
  expect(consent).toHaveBeenCalledWith(child, expect.objectContaining({
    buttons: ["Keep private", "Selected wells…", "Group comparison…"], defaultId: 0, cancelId: 0,
    detail: expect.stringContaining("Group 1 − Group 2 at 150 s (round 2)"),
  }));
  expect(consent.mock.calls[0][1].detail).toContain("Group 1 includes A3, B3, C3. Kept leaves out C3.");
  savePicker.mockResolvedValue({ canceled: false, filePath: destination });
  bridge.shareInstrument.mockImplementationOnce(async (_id, _pin, expires_at) => ({ ...granted, expires_at }));
  await expect(request()).rejects.toThrow();
  const pin = { ...granted.instrument_view, scope: "plate-groups" };
  bridge.shareInstrument.mockImplementationOnce(async (_id, _pin, expires_at) =>
    ({ ...granted, expires_at, schema: "loci.agent-policy/v13", instrument_view: pin }));
  await expect(request()).resolves.toMatchObject({ name: "Access" });
  expect(bridge.shareInstrument.mock.lastCall?.[1]).toEqual(pin);
  consent.mockResolvedValueOnce({ response: 1 });
  bridge.shareInstrument.mockImplementationOnce(async (_id, _pin, expires_at) =>
    ({ ...granted, expires_at, instrument_view: pin }));
  await expect(request()).rejects.toThrow();
  expect(bridge.shareInstrument.mock.lastCall?.[1]).toEqual(granted.instrument_view);
});

it("names the authorized trace and rejects mixed instrument fields at the window boundary", async () => {
  const view = { reading: 2, compare: 7, trace: "melting" as const, cursor: 10, window: null };
  const members = { melting: run.members.plate, amplification: { ...run.members.plate, sha256: "b".repeat(64) } };
  const { child, bridge, binding } = await setup({ ...catalog, runs: [{ ...run, members, count: 90, view }] });
  await child.call("read", binding, saved, { ...view, trace: "amplification" });
  for (const trace of ["plate", false, 1, null, {}, []])
    await expect(child.call("read", binding, saved, { ...view, trace })).rejects.toThrow();
  await expect(child.call("read", binding, saved, { ...view, cursor: null, signal: 1 })).rejects.toThrow();
  await expect(child.call("read", binding, saved, { ...view, groups: { "1": { wells: [0], omit: [] } } })).rejects.toThrow();
  expect(bridge.readInstrument).toHaveBeenCalledTimes(1);
  consent.mockResolvedValueOnce({ response: 0 });
  await child.call("grant", binding, saved, digest);
  expect(consent).toHaveBeenCalledWith(child, expect.objectContaining({
    message: "Let an assistant read reactions 3 and 8, melting only for one hour?",
    detail: expect.stringContaining("Sample names, targets, dyes and other traces stay private."),
  }));
});

it.each([false, true])("names RDML flags in both dialogs and withholds comparison calls from assistants (paired %s)", async paired => {
  const trace = { ...view, trace: "amplification" as const };
  const members = { rdml: { ...run.members.plate, encoding: "zip-utf8" }, ...(paired ? { amplification: run.members.plate } : {}) };
  const { child, binding } = await setup({ ...catalog, runs: [{ ...run, reader: "rdml-v1.3/1", members, count: 90, view: trace }] });
  consent.mockResolvedValueOnce({ response: 0 });
  await child.call("grant", binding, saved, digest);
  expect(consent).toHaveBeenCalledWith(child, expect.objectContaining({
    message: "Let an assistant read reaction 1, amplification only for one hour?",
    detail: expect.stringMatching(/RDML wells.*exclusion flags.*RDES calls stay private/),
  }));
  savePicker.mockResolvedValueOnce({ canceled: true });
  await child.call("export", binding, saved, digest);
  expect(savePicker).toHaveBeenLastCalledWith(child, expect.objectContaining({
    defaultPath: "RDML amplification 1.zip",
    message: expect.stringContaining("exclusion markers, reported calls" + (paired ? " from both files" : "") + " and available figures"),
  }));
});

it("uses the amplification file as the primary name in either picker order", async () => {
  const { child, binding, bridge } = await setup();
  const melting = path.resolve("user", "melting.tsv");
  picker.mockResolvedValueOnce({ canceled: false, filePaths: [melting, file] });
  bridge.readInstrument.mockResolvedValueOnce({ ...key, file_labels: { amplification: "data.tsv", melting: "melting.tsv" } });
  await child.call("choose", binding);
  const selection = { ...view, trace: "amplification" };
  await child.call("keep", binding, key, selection);
  expect(bridge.saveInstrument).toHaveBeenCalledExactlyOnceWith(null,
    { action: "add", sha256: key.sha256, paths: [file, melting], view: selection }, expect.any(Function));
});

it("allows only a bounded assay for the chosen signal and discloses assigned codes before export", async () => {
  const assay = { version: 1 as const, signal: 1, unit: "layout units" as const,
    background: "none" as const, weighting: "well" as const,
    wells: [{ index: 0, role: "specimen" as const, name: "Sample 1", level: null, omit: false }] };
  const selection = { ...view, cursor: null, signal: 1, assay };
  const hash = "d".repeat(64), saved = { ...key, revision: 1 };
  const { child, binding, bridge } = await setup({ project: { ...project, saved: true }, runs: [{
    ...saved, count: 96, linked: true, view: selection, view_sha256: hash, file_labels: {}, reader: "spark-endpoint/1",
    members: { plate: { sha256: "e".repeat(64), bytes: 100, encoding: "utf-8" } }, signals: [{ wavelength_nm: 600 }],
  }] });
  for (const change of [{ signal: 2 }, { path: file }, { wells: [assay.wells[0], assay.wells[0]] },
    { wells: [{ ...assay.wells[0], index: 96 }] }, { wells: [{ ...assay.wells[0], name: "@bad" }] }]) {
    await expect(child.call("read", binding, saved, { ...selection, assay: { ...assay, ...change } })).rejects.toThrow();
  }
  expect(bridge.readInstrument).not.toHaveBeenCalled();
  await child.call("read", binding, saved, selection);
  expect(bridge.readInstrument).toHaveBeenCalledOnce();
  savePicker.mockResolvedValueOnce({ canceled: true });
  await child.call("export", binding, saved, hash);
  expect(savePicker.mock.calls[0].at(-1).message).toContain("assigned assay codes");
  consent.mockResolvedValueOnce({ response: 0 });
  await child.call("grant", binding, saved, hash);
  expect(consent.mock.calls[0].at(-1).detail).toContain("calibration results stay private");
  expect(consent.mock.calls[0].at(-1)).toMatchObject({
    buttons: ["Keep private", "Selected wells…", "Assay results…"], defaultId: 0, cancelId: 0,
    detail: expect.stringContaining("Plate assay, signal 1 (Absorbance 600 nm), 1 assigned well (0 omitted)"),
  });
  expect(consent.mock.calls[0].at(-1).detail).not.toContain("Sample 1");
  expect(bridge.shareInstrument).not.toHaveBeenCalled();
  const pin = { ...saved, view_sha256: hash, scope: "plate-assay" };
  consent.mockResolvedValue({ response: 2 });
  savePicker.mockResolvedValue({ canceled: false, filePath: destination });
  bridge.shareInstrument.mockImplementationOnce(async (_id, _pin, expires_at) =>
    ({ ...granted, expires_at, instrument_view: pin }));
  await expect(child.call("grant", binding, saved, hash)).rejects.toThrow();
  bridge.shareInstrument.mockImplementationOnce(async (_id, _pin, expires_at) =>
    ({ ...granted, expires_at, schema: "loci.agent-policy/v14", instrument_view: pin }));
  await expect(child.call("grant", binding, saved, hash)).resolves.toMatchObject({ name: "Access" });
  expect(bridge.shareInstrument.mock.lastCall?.[1]).toEqual(pin);
});

it("keeps three choices distinct when the same plate has groups and an assay", async () => {
  const choice = { ...run.view, cursor: null, groups: { "1": { wells: [0], omit: [] }, "2": { wells: [1], omit: [] } },
    reference_group: "2" as const, assay: { version: 1 as const, signal: 1, unit: "nM" as const,
      background: "mean" as const, weighting: "level" as const,
      wells: [{ index: 55, role: "blank" as const, name: "Secret", level: null, omit: true }] } };
  const { child, binding, bridge } = await setup({ ...catalog, runs: [{ ...run, view: choice }] });
  bridge.readInstrument.mockResolvedValue({ ...run, view: choice, plate: { rows: 16, columns: 24, times: [] } });
  savePicker.mockResolvedValue({ canceled: false, filePath: destination });
  for (const [i, scope] of [undefined, "plate-groups", "plate-assay"].entries()) {
    const pin = { ...granted.instrument_view, ...(scope ? { scope } : {}) };
    consent.mockResolvedValueOnce({ response: i + 1 });
    bridge.shareInstrument.mockImplementationOnce(async (_id, _pin, expires_at) =>
      ({ ...granted, expires_at, schema: "loci.agent-policy/v" + (12 + i), instrument_view: pin }));
    await expect(child.call("grant", binding, saved, digest)).resolves.toMatchObject({ name: "Access" });
    expect(bridge.shareInstrument.mock.lastCall?.[1]).toEqual(pin);
  }
  const box = consent.mock.calls[0][1];
  expect(box.buttons).toEqual(["Keep private", "Selected wells…", "Group comparison…", "Assay results…"]);
  expect(box.detail).toContain("1 assigned well (1 omitted)");
  expect(box.detail).toContain("even omitted ones");
  expect(box.detail).not.toContain("Secret");
});

const specimen = { index: 383, name: "Check 4", role: "specimen", level: null, omit: true } as const;
const assayRun: SavedRun = { ...run, reader: "kaleido-endpoint/1", view: { ...view, cursor: null, assay: {
  version: 1, signal: 1, unit: "layout units", background: "none", weighting: "well", wells: [specimen],
} } };
const assayPage = {
  ...assayRun, readings: { 383: { sample: "P24", endpoint: { state: "overflow", raw: "OVER", row: 24, column: 26 } } },
  plate: { rows: 16, columns: 24, times: [], warnings: ["Check orientation."], assay: { signal: 1,
    rows: [{ ...specimen, well: "P24", source_line: 24, source_column: 26, raw: "OVER", state: "overflow", status: "excluded" }] } },
};
async function assaySetup() {
  const context = await setup({ project, runs: [assayRun] });
  context.bridge.readInstrument.mockResolvedValue(assayPage);
  return context;
}

it("sends only the requested saved specimen to the owner and rechecks the original once per lookup", async () => {
  const { child, owner, binding, bridge } = await assaySetup();
  await expect(owner.call("find-images", binding, saved, digest, 383)).rejects.toThrow();
  for (const request of [
    ["old", saved, digest, 383], [binding, { ...saved, revision: 1 }, digest, 383],
    [binding, saved, "1".repeat(64), 383], [binding, saved, digest, 384], [binding, saved, digest, 383, file],
    [binding, saved, digest, "383"], [binding, saved, digest, 0],
  ]) await expect(child.call("find-images", ...request)).rejects.toThrow();
  expect(owner.webContents.send).not.toHaveBeenCalled();
  bridge.readInstrument.mockClear();
  expect(await child.call("find-images", binding, saved, digest, 383)).toBeUndefined();
  const [channel, request] = owner.webContents.send.mock.lastCall!;
  expect(channel).toBe("loci-instrument:assay-images");
  expect(request).toEqual({ id: expect.any(String), projectId: project.project_id, ...saved, view_sha256: digest,
    signal: 1, rows: 16, columns: 24, warnings: ["Check orientation."], well: "P24",
    specimen: "Check 4", state: "overflow", status: "excluded" });
  expect(owner.focus).toHaveBeenCalledOnce();
  await expect(child.call("check-images", request.id)).rejects.toThrow();
  await expect(owner.call("check-images", "other")).rejects.toThrow();
  await expect(owner.call("check-images", request.id)).resolves.toBeUndefined();
  await expect(owner.call("check-images", request.id)).rejects.toThrow();
  expect(bridge.readInstrument.mock.calls).toEqual(Array(2).fill([{ ...saved, project_id: project.project_id, view: null }]));
  expect(bridge.shareInstrument).not.toHaveBeenCalled();
  expect(bridge.saveInstrument).not.toHaveBeenCalled();
});

it("revokes stale assay requests after the run, selection, session or project changes", async () => {
  const { child, owner, binding, bridge, change } = await assaySetup();
  const find = async () => {
    await child.call("find-images", binding, saved, digest, 383);
    return owner.webContents.send.mock.lastCall![1].id;
  };
  const id = await find();
  bridge.readInstrument.mockResolvedValueOnce({ ...assayPage, view_sha256: "7".repeat(64) });
  await expect(owner.call("check-images", id)).rejects.toThrow();
  const next = await find();
  await child.call("read", binding, saved, null);
  expect(owner.webContents.send).toHaveBeenLastCalledWith("loci-instrument:assay-images", null);
  await expect(owner.call("check-images", next)).rejects.toThrow();
  const delayed = await find();
  let finish!: (value: unknown) => void;
  bridge.readInstrument.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const pending = owner.call("check-images", delayed);
  change("copy");
  finish(assayPage);
  await expect(pending).rejects.toThrow();
  await expect(child.call("find-images", binding, saved, digest, 383)).rejects.toThrow();
});
