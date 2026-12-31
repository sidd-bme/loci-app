import { EventEmitter } from "node:events";
import type { BrowserWindow, IpcMainInvokeEvent } from "electron";
import { afterEach, expect, it, vi } from "vitest";
import type { AnnData, MolecularStudy } from "../shared/molecular";
import type { ResearchBridge } from "./research-bridge";
import { molecularLocation, MolecularWindow } from "./molecular-window";

const handlers = vi.hoisted(() => new Map<string, (e: IpcMainInvokeEvent, ...args: unknown[]) => Promise<unknown>>());
vi.mock("electron", async () => {
  const { EventEmitter } = await import("node:events");
  return {
    ipcMain: { handle: (channel: string, handler: never) => handlers.set(channel, handler) },
    screen: new EventEmitter(),
    dialog: { showMessageBoxSync: () => 0 },
  };
});
vi.mock("./worker-client", () => ({ sanitizedWorkerErrorMessage: (message: string) => message }));

const data: AnnData = {
  name: "sections.h5ad", sha256: "a".repeat(64), token: "token", kind: "anndata", matrices: ["X"],
  raw_features: [], embeddings: {}, features: [{ id: "gene", label: "Gene" }],
  observations: ["one", "two"].map(id => ({ id, library: "library", sample: null, section: id, barcode: "shared" })),
};
const study = {
  project: { project_id: "study", title: "Sections" },
  sources: ["one", "two"].map(id => ({ id, sha256: data.sha256 })),
  sections: ["one", "two"].map(id => ({
    id, section_id: id, library_id: "library", source_id: id, source_sha256: data.sha256,
  })),
} as unknown as MolecularStudy;
const request = { matrix: "X", token: "token", observation: "two", section: "two", feature: "gene" };

class WindowStub extends EventEmitter {
  destroyed = false;
  webContents = Object.assign(new EventEmitter(), {
    mainFrame: {}, isDestroyed: () => this.destroyed, send: vi.fn(),
  });
  show = vi.fn();
  focus = vi.fn();
  isMinimized = vi.fn(() => false);
  restore = vi.fn();
  setTitle = vi.fn();
  isDestroyed() { return this.destroyed; }
  destroy() { this.destroyed = true; this.emit("closed"); }
  call(name: string, ...args: unknown[]) {
    return handlers.get("loci-molecular:" + name)!({
      sender: this.webContents, senderFrame: this.webContents.mainFrame,
    } as unknown as IpcMainInvokeEvent, ...args);
  }
}

let coordinator: MolecularWindow;
afterEach(() => { coordinator?.dispose(); handlers.clear(); });
async function setup(find?: import("../shared/molecular").MolecularLocation) {
  const owner = new WindowStub(), child = new WindowStub();
  const changed = new EventEmitter();
  const bridge = {
    onViewDocumentChanged: (listener: () => void) => {
      changed.on("change", listener);
      return () => { changed.off("change", listener); };
    },
    cancelImageView: vi.fn(), clearMolecular: vi.fn(), chooseMolecular: vi.fn(async () => data),
    savedComparisons: vi.fn(), openComparison: vi.fn(), visiumAccess: vi.fn(), boundaryAccess: vi.fn(),
    withBoundaryStudy: vi.fn(async run => run("/study")),
    readMarker: vi.fn(), molecularStudy: vi.fn(async () => structuredClone(study)),
    executeImageView: vi.fn().mockResolvedValue({}), molecularGene: vi.fn().mockResolvedValue({}),
  };
  const create = vi.fn(() => ({ window: child as unknown as BrowserWindow, load: async () => {} }));
  coordinator = new MolecularWindow(bridge as unknown as ResearchBridge, create);
  coordinator.registerMain(owner as unknown as BrowserWindow);
  coordinator.registerIpc();
  await (find ? owner.call("open", find) : owner.call("open"));
  return { owner, child, bridge, changed, create };
}

it("reuses a minimized native window and gives only that child registered read operations", async () => {
  const { owner, child, bridge, create } = await setup();
  child.isMinimized.mockReturnValue(true);
  await owner.call("open");
  expect(create).toHaveBeenCalledOnce();
  expect(child.restore).toHaveBeenCalledOnce();
  await expect(child.call("open")).rejects.toThrow();
  await expect(owner.call("choose")).rejects.toThrow();
  await expect(new WindowStub().call("choose")).rejects.toThrow();
  await expect(child.call("choose", "/a/file")).rejects.toThrow();
  await expect(handlers.get("loci-molecular:choose")!({ sender: child.webContents, senderFrame: {} } as never))
    .rejects.toThrow();
  await child.call("choose");
  await expect(child.call("image", "viewer_tile", { source_id: "two" })).rejects.toThrow();
  await child.call("study");
  await expect(child.call("image", "viewer_tile", { source_id: "alien" })).rejects.toThrow();
  await expect(child.call("image", "submit", { source_id: "two" })).rejects.toThrow();
  expect(bridge.executeImageView).not.toHaveBeenCalled();
  await child.call("image", "viewer_tile", { source_id: "two" });
  expect(bridge.executeImageView).toHaveBeenCalledWith(expect.objectContaining({
    sourceId: "two", sourceSha256: data.sha256, sessionEpoch: "token",
  }), "viewer_tile", { source_id: "two" }, undefined, "read", expect.any(Function));
  await expect(child.call("gene", { id: "two", feature_id: "alien" })).rejects.toThrow();
  await child.call("reveal", request);
  expect(owner.webContents.send).toHaveBeenCalledWith("loci-molecular:location",
    { projectId: "study", section: study.sections[1], barcode: "shared", feature: "gene" });
});

it("limits image and gene access to explicit sections, keeping unspecified shared libraries ambiguous", async () => {
  const { child, bridge } = await setup();
  bridge.chooseMolecular.mockResolvedValueOnce({ ...data, observations: [data.observations[0]] });
  await child.call("choose");
  expect(await child.call("study")).toEqual({ ...study, sections: [study.sections[0]], sources: [study.sources[0]] });
  await expect(child.call("gene", { id: "two", feature_id: "gene" })).rejects.toThrow();
  await expect(child.call("image", "viewer_tile", { source_id: "two" })).rejects.toThrow();
  expect(bridge.executeImageView).not.toHaveBeenCalled();
  bridge.chooseMolecular.mockResolvedValueOnce({ ...data, observations: [{ ...data.observations[1], section: null }] });
  await child.call("choose");
  expect(await child.call("study")).toEqual(study);
  await expect(child.call("reveal", request)).rejects.toThrow();
});

it("rechecks a sectionless link if the library became ambiguous after opening", async () => {
  const { child, bridge, owner } = await setup();
  bridge.chooseMolecular.mockResolvedValueOnce({ ...data, observations: [{ ...data.observations[1], section: null }] });
  bridge.molecularStudy.mockResolvedValueOnce({ ...study, sections: [study.sections[1]] });
  await child.call("choose");
  await child.call("study");
  await expect(child.call("reveal", request)).rejects.toThrow();
  expect(owner.webContents.send).not.toHaveBeenCalled();
});

it("resolves a repeated barcode only against its confirmed section, feature and source", () => {
  for (const edit of [{ section: "one" }, { token: "expired" }, { feature: "unlisted" },
    { observation: "alien" }, { matrix: "raw/X" }, { barcode: "forged" }]) {
    expect(() => molecularLocation(data, study, { ...request, ...edit })).toThrow();
  }
  const noSection = { ...data, observations: data.observations.map(o => ({ ...o, section: null })) };
  expect(() => molecularLocation(noSection, study, request)).toThrow();
  expect(() => molecularLocation(data, { ...study, sources: [] }, request)).toThrow();
});

it("revokes an outstanding picker on study replacement and drops late replies", async () => {
  const { child, bridge, changed } = await setup();
  let finish!: (result: AnnData) => void;
  bridge.chooseMolecular.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const picker = child.call("choose");
  await expect(child.call("choose")).rejects.toThrow();
  changed.emit("change");
  finish(data);
  await expect(picker).rejects.toThrow();
  expect(child.destroyed).toBe(true);
  expect(bridge.clearMolecular).toHaveBeenCalledOnce();
  expect(bridge.cancelImageView).toHaveBeenCalledOnce();
  await expect(child.call("study")).rejects.toThrow();
});

it("rejects stale marker data after native close and blocks a suspended opener", async () => {
  const { owner, child, bridge } = await setup();
  await child.call("choose");
  const marker = child.call("marker", {});
  child.destroy();
  await expect(marker).rejects.toThrow();
  expect(bridge.clearMolecular).toHaveBeenCalledOnce();
  coordinator.suspend();
  await expect(owner.call("open")).rejects.toThrow();
});

const spot = { projectId: "study", section: study.sections[1], barcode: "shared", feature: "gene" };

it("resolves the same barcode in each section on first open and reuse, once per request", async () => {
  const { owner, child, bridge, create } = await setup(spot);
  await child.call("choose");
  expect(bridge.chooseMolecular).toHaveBeenCalledWith(true, expect.any(Function));
  await expect(child.call("study")).resolves.toMatchObject({
    find: { section: "two", feature: "gene", observation: "two" },
  });
  await expect(child.call("study")).resolves.toEqual(study);
  await owner.call("open", { ...spot, section: study.sections[0] });
  expect(create).toHaveBeenCalledOnce();
  expect(child.webContents.send).toHaveBeenCalledWith("loci-molecular:find");
  await expect(child.call("study")).resolves.toMatchObject({
    find: { section: "one", feature: "gene", observation: "one" },
  });
  await expect(child.call("open", spot)).rejects.toThrow();
  await expect(owner.call("open", { ...spot, x: 1 })).rejects.toThrow();
});

it("rejects drift, duplicate observations and ambiguous library links without guessing a row", async () => {
  const { owner, child, bridge } = await setup();
  await child.call("choose");
  for (const change of [{ projectId: "other" }, { feature: "old" }, { barcode: "absent" },
    { section: { ...spot.section, source_sha256: "d".repeat(64) } }]) {
    await owner.call("open", { ...spot, ...change });
    await expect(child.call("study")).resolves.toMatchObject({ find: { error: expect.any(String) } });
  }
  for (const observations of [
    [{ ...data.observations[1], section: null }],
    [data.observations[1], { ...data.observations[1], id: "duplicate" }],
    [{ ...data.observations[1], sample: "different" }],
  ]) {
    bridge.chooseMolecular.mockResolvedValueOnce({ ...data, observations });
    await child.call("choose");
    await owner.call("open", spot);
    await expect(child.call("study")).resolves.toMatchObject({ find: { error: expect.any(String) } });
  }
});

it("preserves a local proposal on study replacement and withdraws every study grant", async () => {
  const { owner, child, bridge, changed } = await setup();
  bridge.savedComparisons.mockResolvedValue({ project_id: "old", title: "Old", items: [] });
  await expect(owner.call("comparisons")).rejects.toThrow();
  await expect(child.call("comparisons", "path")).rejects.toThrow();
  await child.call("comparisons");
  bridge.chooseMolecular.mockResolvedValueOnce({ kind: "section", token: "local", name: "brain" } as never);
  await child.call("choose");
  await child.call("draft", "local", true);
  expect(coordinator.confirmLeave()).toBe(false);
  changed.emit("change");
  expect(child.isDestroyed()).toBe(false);
  expect(child.webContents.send).toHaveBeenCalledWith("loci-molecular:detached");
  bridge.boundaryAccess.mockReturnValue({ session: { data: { token: "local" } } });
  expect(await child.call("comparisons")).toBeNull();
  await expect(child.call("retain", {})).rejects.toThrow();
  await expect(child.call("from-study", "anything")).rejects.toThrow();
  expect(bridge.withBoundaryStudy).not.toHaveBeenCalled();
  expect(coordinator.confirmLeave()).toBe(false);
});

it("refreshes permissions on the owner only after a confirmed field grant", async () => {
  const { child, owner, bridge } = await setup();
  const sha = "4".repeat(64);
  bridge.savedComparisons.mockResolvedValue({ project_id: "active", title: "Study", items: [{ content_sha256: sha }] });
  bridge.openComparison.mockResolvedValue({ token: "stored", edit: { target: "one" } });
  const grantCounts = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce({ policy_sha256: "private" });
  bridge.boundaryAccess.mockReturnValue({ session: { data: { token: "stored" }, grantCounts }, current: () => true });
  await child.call("comparisons");
  await child.call("from-study",sha);
  await child.call("grant-counts","stored");
  expect(owner.webContents.send).not.toHaveBeenCalled();
  await child.call("grant-counts","stored");
  expect(owner.webContents.send).toHaveBeenCalledExactlyOnceWith("loci-molecular:study-changed", "active");
});

it("opens only indexed study records and closes them on study replacement", async () => {
  const { child, bridge, changed } = await setup();
  const sha = "4".repeat(64);
  const catalog = { project_id: "old", title: "Old", items: [{ content_sha256: sha }] };
  bridge.savedComparisons.mockResolvedValue(catalog);
  bridge.openComparison.mockResolvedValue({ token: "stored", edit: { target: "one" } });
  await expect(child.call("from-study",sha)).rejects.toThrow();
  await child.call("comparisons");
  await expect(child.call("from-study","3".repeat(64))).rejects.toThrow();
  await child.call("from-study",sha);
  expect(bridge.openComparison).toHaveBeenCalledOnce();
  expect(bridge.openComparison).toHaveBeenCalledWith(catalog,sha);
  // The reader holds the study while loading. A second lock would reject its own read.
  expect(bridge.withBoundaryStudy).not.toHaveBeenCalled();
  changed.emit("change");
  expect(child.isDestroyed()).toBe(true);
});
