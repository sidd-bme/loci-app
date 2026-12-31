// @vitest-environment node
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { BrowserWindow } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { LocalModel, ModelNotes, SetupChoice } from "../shared/setup";
import { ResearchBridge } from "./research-bridge";
import { registerSetupBridge, validateChoice } from "./setup-bridge";

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  path: vi.fn(), open: vi.fn(), save: vi.fn(), request: vi.fn(), sender: vi.fn(),
}));
vi.mock("electron", () => ({
  app: { getPath: mocks.path, getVersion: () => "0.2.0", isPackaged: false, once: vi.fn() },
  ipcMain: { handle: (name: string, handler: (...args: unknown[]) => unknown) => mocks.handlers.set(name, handler) },
  dialog: { showOpenDialog: mocks.open, showSaveDialog: mocks.save },
  shell: {}, clipboard: {},
}));
vi.mock("./worker-client", async importOriginal => ({
  ...(await importOriginal<typeof import("./worker-client")>()),
  EngineWorkerClient: class {
    request = mocks.request;
    dispose = vi.fn(async () => undefined);
    forceDispose = vi.fn();
    cancelCurrent = vi.fn();
  },
}));

const choice: SetupChoice = {
  schema: "loci.setup/v1", mode: "guided", profiles: ["cells", "facility"],
  tools: ["cell-analysis", "remote-compute"], execution: "both",
};
const notes: ModelNotes = {
  description: "Synthetic example", creator: "Test lab", rights: "Under review", chooseThumbnail: false,
};
const digest = "a".repeat(64);
const model: LocalModel = {
  package_sha256: digest, model_sha256: "b".repeat(64), id: "fixture", version: "1.0",
  source_format: "loci", status: "compatible", license: "MIT", thumbnail_data_url: null,
  description: notes.description, creator: notes.creator, rights: notes.rights,
};
const channels = ["storage", "downloads", "preferences", "read", "save", "runtime", "cancel", "models", "import", "check", "use"];
const event = { sender: { send: vi.fn(), isDestroyed: () => false } };
const owner = { webContents: event.sender, isDestroyed: () => false } as unknown as BrowserWindow;
let currentWindow: BrowserWindow | null;
const call = async (name: string, ...args: unknown[]) => mocks.handlers.get("loci:setup:" + name)!(event, ...args);
const picked = (file: string) => ({ canceled: false, filePaths: [file] });
const cancelled = { canceled: true, filePaths: [] };
const requests = (name: string) => mocks.request.mock.calls.filter(([method]) => method === name);
let root: string, profile: string, source: string, thumbnail: string;
let research: ResearchBridge;

async function createStudy() {
  const project = path.join(root, "Synthetic.loci-study");
  mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
  await mocks.handlers.get("loci-research:create")!(event);
  expect(research.getViewDocumentIdentity()).toBe(project);
  return project;
}

describe("setup preference validation", () => {
  it("keeps only supported choices and refuses extensions, duplicates and coercion", () => {
    expect(validateChoice(choice)).toEqual(choice);
    const skip = { ...choice, mode: "skip", execution: "local", profiles: [], tools: [] };
    expect(validateChoice(skip)).toEqual(skip);
    for (const invalid of [
      null, [], {}, { ...choice, schema: "loci.setup/v0" }, { ...choice, mode: "install" },
      { ...choice, profiles: ["cells", "cells"] }, { ...choice, profiles: ["unknown"] },
      { ...choice, profiles: "cells" }, { ...choice, tools: ["local-torch"] },
      { ...choice, tools: ["spatial", "spatial"] }, { ...choice, tools: [false] },
      { ...choice, execution: "automatic" }, { ...choice, grant: true }, { ...choice, path: "x" },
      { ...skip, profiles: ["cells"] }, { ...skip, tools: ["spatial"] }, { ...skip, execution: "remote" },
    ]) expect(() => validateChoice(invalid)).toThrow();
  });

  it("refuses sparse selections instead of saving an undefined profile", () => {
    expect(() => validateChoice({ ...choice, profiles: Array(1) })).toThrow();
    expect(() => validateChoice({ ...choice, tools: Array(1) })).toThrow();
  });
});

describe("setup IPC", () => {
  beforeEach(async () => {
    vi.resetAllMocks();
    mocks.handlers.clear();
    root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "loci-setup-ipc-")));
    profile = path.join(root, "profile");
    source = path.join(root, "selected package");
    thumbnail = path.join(root, "thumbnail.png");
    await fs.mkdir(profile, { mode: 0o700 });
    await fs.mkdir(source);
    await fs.writeFile(thumbnail, "synthetic picker selection");
    mocks.path.mockImplementation((key: string) => key === "userData" ? profile : root);
    mocks.open.mockResolvedValue(cancelled);
    mocks.request.mockImplementation(async (method: string, params: Record<string, unknown>) => {
      if (method === "research_create") {
        await fs.mkdir(String(params.path));
        await fs.writeFile(path.join(String(params.path), "study.sqlite3"), "mock study");
      }
      if (method === "research_import_model") return { private_path: params.path };
      if (method === "capability_inventory") return {
        schema: "loci.capability-inventory/v1", variant: "core", engine_version: "0.2.0", capabilities: [],
      };
      if (method === "setup_model_list") return { models: [model] };
      if (method === "setup_model_import" || method === "setup_model_check") return { model };
      return {};
    });
    research = new ResearchBridge();
    research.register(() => {});
    currentWindow = owner;
    await registerSetupBridge(() => currentWindow, mocks.sender, 107, research);
  });
  afterEach(async () => {
    await research?.dispose();
    await fs.rm(root, { recursive: true, force: true });
  });

  it("keeps full supplier licence text while refusing incomplete model identities", async () => {
    const license = "🧬".repeat(4096);
    mocks.request.mockResolvedValueOnce({ models: [{ ...model, license }] });
    expect(await call("models")).toMatchObject([{ license }]);
    for (const bad of [{ id: null }, { version: "" }, { model_sha256: null }, { package_sha256: [digest] },
      { model_sha256: [digest] }, { source_format: "unknown" }]) {
      mocks.request.mockResolvedValueOnce({ models: [{ ...model, ...bad }] });
      await expect(call("models")).rejects.toThrow();
    }
  });

  it("checks the sender before parsing any setup channel or opening a native picker", async () => {
    mocks.sender.mockImplementation(() => { throw new Error("untrusted sender"); });
    for (const channel of channels) {
      await expect(call(channel, null, root)).rejects.toThrow("untrusted sender");
    }
    expect(mocks.sender).toHaveBeenCalledTimes(channels.length);
    expect(mocks.sender).toHaveBeenCalledWith(event);
    expect(mocks.open).not.toHaveBeenCalled();
    expect(requests("setup_model_import")).toHaveLength(0);
    expect(requests("research_import_model")).toHaveLength(0);
  });

  it("decides whether to show setup and reads shortcuts without starting an inventory worker", async () => {
    expect(await call("preferences")).toEqual({ entry: "first", saved: null });
    expect(await call("save", choice)).toEqual(choice);
    expect(await call("preferences")).toEqual({ entry: "configured", saved: choice });
    expect(mocks.request).not.toHaveBeenCalled();
    expect(mocks.open).not.toHaveBeenCalled();
    await call("read");
    expect(requests("capability_inventory")).toHaveLength(1);
  });

  it("saves the choice without acquiring a runtime, downloading weights or granting study access", async () => {
    expect(await call("read")).toMatchObject({ entry: "first", saved: null });
    expect(await call("save", choice)).toEqual(choice);
    await expect(call("save", { ...choice, agent_granted: true })).rejects.toThrow();
    const configured = await call("read");
    expect(configured).toMatchObject({ entry: "configured", saved: choice });
    expect(JSON.stringify(configured)).not.toContain(root);
    expect(mocks.open).not.toHaveBeenCalled();
    expect(mocks.request.mock.calls.every(([method]) => method === "capability_inventory")).toBe(true);
  });

  it("keeps setup available after a failed inventory probe and retries on the next read", async () => {
    mocks.request.mockRejectedValueOnce(new Error("Missing worker at " + root));
    expect(await call("read")).toMatchObject({ inventory: null, saved: null });
    expect(await call("read")).toMatchObject({ inventory: { variant: "core" } });
    expect(requests("capability_inventory")).toHaveLength(2);
    await expect(call("runtime", "offline")).rejects.toThrow();
    await expect(call("cancel")).resolves.toBeUndefined();
    expect(mocks.open).not.toHaveBeenCalled();
  });

  it("preserves a damaged preference file until an explicit save and detects an existing profile", async () => {
    const file = path.join(profile, "setup-choice.json");
    const stale = JSON.stringify({ ...choice, exportRoot: root });
    await fs.writeFile(file, stale);
    await fs.mkdir(path.join(profile, "batch-runs-v1"));
    await registerSetupBridge(() => currentWindow, mocks.sender, 107, research);
    expect(await call("preferences")).toEqual({ entry: "existing", saved: null });
    expect(mocks.request).not.toHaveBeenCalled();
    expect(await call("read")).toMatchObject({ entry: "existing", saved: null });
    expect(await fs.readFile(file, "utf8")).toBe(stale);
    await call("save", choice);
    expect(JSON.parse(await fs.readFile(file, "utf8"))).toEqual(choice);
    await registerSetupBridge(() => currentWindow, mocks.sender, 107, research);
    expect(await call("read")).toMatchObject({ entry: "configured", saved: choice });
  });

  it("rejects renderer paths, privilege overrides, unknown actions and malformed digests", async () => {
    await createStudy();
    mocks.request.mockClear();
    for (const [channel, ...args] of [
      ["preferences", profile], ["read", profile], ["save", choice, profile], ["runtime", "download", root],
      ["runtime", "arbitrary"], ["cancel", "other"], ["models", root], ["storage", root], ["downloads", root],
      ["import", { ...notes, path: source }], ["import", { ...notes, library_root: root }],
      ["import", { ...notes, thumbnail_path: thumbnail }], ["import", { ...notes, chooseThumbnail: 1 }],
      ["import", { ...notes, creator: "x".repeat(161) }], ["import", { ...notes, rights: false }],
      ["check", digest, profile], ["use", digest, root], ["use", { digest, project: root }],
    ] as [string, ...unknown[]][]) await expect(call(channel, ...args)).rejects.toThrow();
    for (const channel of ["use", "check"]) {
      for (const value of [digest.toUpperCase(), digest.slice(1), "../" + digest, "z".repeat(64)])
        await expect(call(channel, value)).rejects.toThrow();
    }
    expect(mocks.open).not.toHaveBeenCalled();
    expect(mocks.request.mock.calls.every(([method]) => method === "capability_inventory")).toBe(true);
  });

  it("cancels the whole import if either picker is dismissed", async () => {
    expect(await call("import", notes)).toBeNull();
    mocks.open.mockResolvedValueOnce(picked(source)).mockResolvedValueOnce(cancelled);
    expect(await call("import", { ...notes, chooseThumbnail: true })).toBeNull();
    expect(mocks.open).toHaveBeenCalledTimes(3);
    expect(requests("setup_model_import")).toHaveLength(0);
    expect(requests("research_import_model")).toHaveLength(0);
  });

  it("refuses ambiguous selections and a picker returning after its owner closes", async () => {
    mocks.open.mockResolvedValueOnce({ canceled: false, filePaths: [source, root] });
    await expect(call("import", notes)).rejects.toThrow();
    mocks.open.mockImplementationOnce(async () => { currentWindow = null; return picked(source); });
    await expect(call("import", notes)).rejects.toThrow();
    expect(requests("setup_model_import")).toHaveLength(0);
  });

  it("redacts native IO and worker errors", async () => {
    mocks.open.mockResolvedValueOnce(picked(path.join(root, "missing")));
    await expect(call("import", notes)).rejects.not.toThrow(root);
    mocks.request.mockRejectedValueOnce(new Error("Unable to open " + source));
    await expect(call("check", digest)).rejects.not.toThrow(root);
    mocks.request.mockRejectedValueOnce(new Error("Unable to read " + profile));
    await expect(call("models")).rejects.not.toThrow(root);
  });

  it("returns only the public model fields across import, check and list", async () => {
    const internal = {
      ...model, private_path: source, library_root: profile, agent_granted: true,
      study: { root, permissions: ["publish"] },
    };
    mocks.open.mockResolvedValueOnce(picked(source));
    mocks.request.mockResolvedValueOnce({ model: internal }).mockResolvedValueOnce({ model: internal })
      .mockResolvedValueOnce({ models: [internal] });
    expect(await call("import", notes)).toStrictEqual(model);
    expect(await call("check", digest)).toStrictEqual(model);
    expect(await call("models")).toStrictEqual([model]);
  });

  it("blocks non-PNG or oversized thumbnails from worker results", async () => {
    for (const url of ["https://example.invalid/image.png", "file://" + source,
      "data:image/svg+xml;base64,AAAA", "data:image/png;base64,iVBORw0KGgo" + "A".repeat(175000)]) {
      mocks.request.mockResolvedValueOnce({ models: [{ ...model, thumbnail_data_url: url }] });
      await expect(call("models")).rejects.toThrow();
    }
  });

  it("uses native selections and a profile-owned library without implicitly adopting the model", async () => {
    await createStudy();
    mocks.open.mockResolvedValueOnce(picked(source)).mockResolvedValueOnce(picked(thumbnail));
    expect(await call("import", { ...notes, chooseThumbnail: true })).toEqual(model);
    expect(mocks.open.mock.calls.map(args => args.at(-1).properties)).toEqual([
      expect.arrayContaining(["openDirectory"]), expect.arrayContaining(["openFile"]),
    ]);
    const { library_root } = requests("setup_model_import")[0][1];
    expect(path.dirname(library_root)).toBe(profile);
    expect(requests("setup_model_import")[0][1]).toEqual({
      library_root, path: source, thumbnail_path: thumbnail,
      creator: notes.creator, description: notes.description, rights: notes.rights,
    });
    expect(await call("models")).toEqual([model]);
    expect(await call("check", digest)).toEqual(model);
    expect(requests("setup_model_list")[0][1]).toEqual({ library_root });
    expect(requests("setup_model_check")[0][1]).toEqual({ library_root, package_sha256: digest });
    expect(requests("research_import_model")).toHaveLength(0);
  });

  it("requires a current study and a fresh compatible result for the exact digest", async () => {
    await expect(call("use", digest)).rejects.toThrow();
    expect(requests("setup_model_check")).toHaveLength(0);
    await createStudy();
    for (const rejected of [
      { ...model, package_sha256: "c".repeat(64) },
      { ...model, status: "awaiting-validation" },
      { ...model, status: "needs-attention" },
    ]) {
      mocks.request.mockResolvedValueOnce({ model: rejected });
      await expect(call("use", digest)).rejects.toThrow();
    }
    expect(requests("setup_model_check")).toHaveLength(3);
    expect(requests("research_import_model")).toHaveLength(0);
  });

  it("copies only the rechecked content-addressed package, returning no private study record", async () => {
    const project = await createStudy();
    await expect(call("use", digest)).resolves.toBeUndefined();
    const library_root = path.join(profile, "model-library-v1");
    expect(requests("setup_model_check")[0][1]).toEqual({ library_root, package_sha256: digest });
    expect(requests("research_import_model")).toEqual([["research_import_model", {
      project, path: path.join(library_root, digest, "package"),
      working_bytes: 2 * 1024 ** 3, expected_package_sha256: digest,
    }, 0]]);
  });

  it("rechecks the invoking frame after validation before copying into the study", async () => {
    await createStudy();
    mocks.request.mockImplementationOnce(async () => {
      mocks.sender.mockImplementation(() => { throw new Error("window changed"); });
      return { model };
    });
    await expect(call("use", digest)).rejects.toThrow();
    expect(requests("setup_model_check")).toHaveLength(1);
    expect(requests("research_import_model")).toHaveLength(0);
  });

  it("invalidates a pending check if the same study is closed and reopened", async () => {
    const project = await createStudy();
    let finish!: (result: { model: LocalModel }) => void;
    mocks.request.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const adding = call("use", digest);
    await expect(call("use", digest)).rejects.toThrow();
    await mocks.handlers.get("loci-research:new-session")!(event);
    mocks.open.mockResolvedValueOnce(picked(project));
    await mocks.handlers.get("loci-research:open")!(event);
    expect(research.getViewDocumentIdentity()).toBe(project);
    finish({ model });
    await expect(adding).rejects.toThrow();
    expect(requests("setup_model_check")).toHaveLength(1);
    expect(requests("research_import_model")).toHaveLength(0);
  });
});
