import { auditModelStorage } from "./model-storage";
import { modelDownloadProgress } from "./model-download";
import { execFile } from "node:child_process";
import { existsSync, promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { app, dialog, ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from "electron";
import { workspaceTools, type ActiveInventory, type LocalModel, type ModelNotes, type RuntimeAction,
  type RuntimeInfo, type SetupChoice, type SetupPreferences, type SetupSnapshot } from "../shared/setup";
import { CELLPOSE_DOWNLOADS, CELLPOSE_MODELS } from "./cellpose-models";
import type { ResearchBridge } from "./research-bridge";
import { readRuntimeRelease } from "./runtime-catalog";
import { PackError, readRecord, replaceRecord, RuntimeStore } from "./runtime-pack";
import { EngineWorkerClient, selectPackagedWorker } from "./worker-client";

const actions: RuntimeAction[] = ["offline", "download", "enable", "disable", "repair", "pin", "unpin", "clear-cache", "remove"];
const profiles = ["cells", "histology", "neuroscience", "facility", "spatial"];
const invalid = () => new Error("Check the setup selection and try again.");
function selection<T extends string>(data: unknown, allowed: readonly T[]): T[] {
  if (!Array.isArray(data) || data.length > allowed.length || new Set(data).size !== data.length ||
      [...data].some(item => !allowed.includes(item))) throw invalid();
  return [...data];
}
export function validateChoice(value: unknown): SetupChoice {
  const v = value as SetupChoice;
  if (v?.schema !== "loci.setup/v1" || Object.keys(v).length !== 5 ||
      !["guided", "custom", "skip"].includes(v.mode) || !["local", "remote", "both"].includes(v.execution)) throw invalid();
  const chosen = selection(v.profiles, profiles) as SetupChoice["profiles"];
  const tools = selection(v.tools, workspaceTools);
  if (v.mode === "skip" && (chosen.length || tools.length || v.execution !== "local")) throw invalid();
  return { schema: v.schema, mode: v.mode, profiles: chosen, tools, execution: v.execution };
}

function modelSummary(model: LocalModel): LocalModel {
  const { package_sha256, model_sha256, id, version, status, source_format, description,
    creator, rights, license, thumbnail_data_url } = model;
  if (typeof package_sha256 !== "string" || !/^[0-9a-f]{64}$/.test(package_sha256) ||
      (model_sha256 !== null && (typeof model_sha256 !== "string" || !/^[0-9a-f]{64}$/.test(model_sha256))) ||
      (status === "compatible" && (!model_sha256 || !id || !version || !["loci", "bioimage.io-0.5"].includes(source_format ?? ""))) ||
      typeof license !== "string" || license.length > 8192 ||
      !["compatible", "awaiting-validation", "needs-attention"].includes(status) ||
      [description, creator, rights].some(text => typeof text !== "string" || text.length > 2048) ||
      [id, version, source_format].some(text => text !== null && (typeof text !== "string" || text.length > 512)) ||
      (thumbnail_data_url !== null && (typeof thumbnail_data_url !== "string" ||
        thumbnail_data_url.length > 175000 || !/^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/]*={0,2}$/.test(thumbnail_data_url)))) throw invalid();
  return { package_sha256, model_sha256, id, version, status, source_format, description,
    creator, rights, license, thumbnail_data_url };
}

async function resource(name: string, max: number) {
  const file = path.join(process.resourcesPath, name);
  const stat = await fs.lstat(file);
  if (!stat.isFile() || stat.size > max) throw invalid();
  return fs.readFile(file, "utf8");
}

async function probe(exe: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const { stdout } = await promisify(execFile)(exe, ["--loci", "capabilities", "--json"], {
    timeout: 30_000, signal, maxBuffer: 256 * 1024, encoding: "utf8",
    env: { ...process.env, ORT_DISABLE_TELEMETRY: "1", LOCI_MODEL_HOME: path.join(app.getPath("userData"), "models") },
  });
  const result = JSON.parse(stdout) as ActiveInventory;
  if (result.schema !== "loci.capability-inventory/v1" || result.variant !== "full" ||
      !result.capabilities.some(c => c.id === "local-torch" && c.installed === true)) throw invalid();
}

function withoutCatalog(bundled: boolean, issue: string | null): RuntimeInfo {
  return { version: null, installed: bundled, enabled: bundled, running: bundled, bundled,
    downloadBytes: null, installedBytes: null, requiredBytes: null, availableBytes: null,
    cached: false, online: false, pinned: false, licenses: [], issue };
}

export async function registerSetupBridge(getWindow: () => BrowserWindow | null,
  assertSender: (event: IpcMainInvokeEvent) => void, build: number | null, research: ResearchBridge) {
  const data = await fs.realpath(app.getPath("userData"));
  const pref = path.join(data, "setup-choice.json");
  const library_root = path.join(data, "model-library-v1");
  const existing = existsSync(path.join(data, "working-results")) || existsSync(path.join(data, "batch-runs-v1"));
  const installer = process.argv.some(a => a === "--loci-setup" || a === "--squirrel-firstrun");
  const skip = process.env.LOCI_QA_SKIP_SETUP === "1" && process.argv.some(a => a === "--user-data-dir" || a.startsWith("--user-data-dir="));
  let store: RuntimeStore | undefined;
  let issue: string | null = null;
  if (app.isPackaged && build !== null &&
      ["runtime-trust.json", "runtime-catalog.json"].some(n => existsSync(path.join(process.resourcesPath, n)))) {
    try {
      const catalog = readRuntimeRelease(await resource("runtime-trust.json", 16384),
        await resource("runtime-catalog.json", 12 * 1024 ** 2),
        { build, platform: process.platform, arch: process.arch });
      const verified = new RuntimeStore(path.join(data, "components-v1"), catalog, probe);
      const exe = await verified.open();
      if (exe) selectPackagedWorker(exe);
      store = verified;
    } catch {
      issue = "Cannot verify the optional runtime selection for this build. The bundled worker is active.";
    }
  }
  // A separate client prevents library validation and its timeout from interrupting analysis.
  const clients = new Set<EngineWorkerClient>();
  const worker = {
    async request<T>(method: string, params: Record<string, unknown>, timeout?: number) {
      const client = new EngineWorkerClient();
      clients.add(client);
      try { return await client.request<T>(method, params, timeout); }
      finally { clients.delete(client); await client.dispose(); }
    },
  };
  app.once("before-quit", () => { store?.cancel(); for (const client of clients) void client.dispose(); });
  let inventory: Promise<ActiveInventory | null> | undefined;
  let writing = false;
  const noInput = new Set(["preferences", "read", "models", "cancel", "storage", "downloads"]);
  function handle(name: string, handler: (event: IpcMainInvokeEvent, input: unknown) => Promise<unknown>) {
    ipcMain.handle("loci:setup:" + name, async (event, ...args: unknown[]) => {
      assertSender(event);
      if (args.length !== (noInput.has(name) ? 0 : 1)) throw invalid();
      const [input] = args;
      const exclusive = !noInput.has(name);
      if (exclusive && writing) throw new Error("Finish the active setup task first.");
      if (exclusive) writing = true;
      try { return await handler(event, input); }
      catch (error) {
        if (error instanceof PackError) throw error;
        if ((error as Error)?.name === "AbortError") throw new Error("Setup cancelled. Check the current selection before retrying.");
        throw new Error(name === "check" || name === "import" || name === "use"
          ? "Could not verify the package for this operation. Check the selected model and study."
          : "Could not complete setup. Check your selection, available storage and permissions.");
      } finally { if (exclusive) writing = false; }
    });
  }
  let audit: ReturnType<typeof auditModelStorage> | undefined;
  handle("storage", () => audit ??= auditModelStorage(data).finally(() => { audit = undefined; }));
  handle("downloads", async () => modelDownloadProgress());
  // Starting a worker to decide whether to show setup can interrupt a
  // researcher who has already opened an image. The decision is local.
  async function preferences(): Promise<SetupPreferences> {
    let saved: SetupChoice | null = null;
    try {
      const value = await readRecord(pref);
      if (value) saved = validateChoice(value);
    } catch { /* Ignore a damaged preference file. Only an explicit save replaces it. */ }
    return { entry: saved ? "configured" : skip ? "existing" : installer ? "installer" : existing ? "existing" : "first", saved };
  }
  handle("preferences", preferences);
  handle("read", async (): Promise<SetupSnapshot> => {
    const setup = await preferences();
    inventory ??= worker.request<ActiveInventory>("capability_inventory", {}).catch(() => { inventory = undefined; return null; });
    const active = await inventory;
    const size = (profile: keyof typeof CELLPOSE_MODELS) =>
      CELLPOSE_DOWNLOADS.find(d => d.id === CELLPOSE_MODELS[profile].artifactId)!.sizeBytes;
    return { ...setup,
      inventory: active, runtime: store ? await store.info() : withoutCatalog(active?.variant === "full", issue),
      device: [process.platform === "darwin" ? "macOS" : process.platform === "win32" ? "Windows" : "Linux",
        process.arch, Math.round(os.totalmem() / 1024 ** 3) + " GiB RAM"].join("  "),
      modelBytes: { "cellpose-sam": size("cellpose-sam"), "cellpose-sam-v2": size("cellpose-sam-v2") } };
  });
  handle("save", async (_, value) => {
    const choice = validateChoice(value);
    await replaceRecord(pref, choice);
    return choice;
  });
  async function pick(event: IpcMainInvokeEvent, title: string, dir = false, extensions?: string[]) {
    const parent = getWindow();
    if (!parent || parent.isDestroyed()) throw invalid();
    const result = await dialog.showOpenDialog(parent, { title, properties: [dir ? "openDirectory" : "openFile"],
      ...(extensions ? { filters: [{ name: title, extensions }] } : {}) });
    assertSender(event);
    if (getWindow() !== parent || parent.isDestroyed()) throw invalid();
    if (result.canceled) return null;
    if (result.filePaths.length !== 1) throw invalid();
    const file = result.filePaths[0];
    const stat = await fs.lstat(file);
    if (!(dir ? stat.isDirectory() : stat.isFile())) throw invalid();
    return path.join(await fs.realpath(path.dirname(file)), path.basename(file));
  }
  handle("runtime", async (event, action) => {
    if (!store || !actions.includes(action as RuntimeAction)) throw invalid();
    const local = action === "offline" ? await pick(event, "Choose a Loci runtime pack", false, ["locipack"]) : null;
    if (action === "offline" && !local) return null;
    assertSender(event);
    return store.apply(action as RuntimeAction, local, progress => {
      if (!event.sender.isDestroyed()) event.sender.send("loci:setup:progress", progress);
    });
  });
  handle("cancel", async () => { store?.cancel(); });
  let listing: Promise<LocalModel[]> | undefined;
  handle("models", () => listing ??= worker.request<{models: LocalModel[]}>("setup_model_list", { library_root })
    .then(({ models }) => models.map(modelSummary)).finally(() => { listing = undefined; }));
  handle("import", async (event, value) => {
    const notes = value as ModelNotes;
    if (!notes || Object.keys(notes).length !== 4 || typeof notes.chooseThumbnail !== "boolean" ||
        typeof notes.description !== "string" || notes.description.length > 500 ||
        typeof notes.creator !== "string" || notes.creator.length > 160 ||
        typeof notes.rights !== "string" || notes.rights.length > 500) throw invalid();
    const file = await pick(event, "Import a local model package", true);
    if (!file) return null;
    const thumb = notes.chooseThumbnail ? await pick(event, "Choose a model thumbnail", false, ["png", "jpg", "jpeg"]) : null;
    if (notes.chooseThumbnail && !thumb) return null;
    assertSender(event);
    return modelSummary((await worker.request<{model: LocalModel}>("setup_model_import", {
      library_root, path: file, description: notes.description, creator: notes.creator, rights: notes.rights,
      ...(thumb ? { thumbnail_path: thumb } : {}),
    }, 180_000)).model);
  });
  async function check(value: unknown) {
    if (typeof value !== "string" || !/^[0-9a-f]{64}$/.test(value)) throw invalid();
    const { model } = await worker.request<{model: LocalModel}>("setup_model_check", { library_root, package_sha256: value }, 180_000);
    if (model.package_sha256 !== value) throw invalid();
    return modelSummary(model);
  }
  handle("check", async (_, value) => check(value));
  handle("use", async (event, value) => {
    const project = research.getViewDocumentIdentity();
    if (!project) throw invalid();
    let changed = false;
    const unsubscribe = research.onViewDocumentChanged(() => { changed = true; });
    try {
      const model = await check(value);
      assertSender(event);
      if (changed || model.status !== "compatible" || project !== research.getViewDocumentIdentity()) throw invalid();
      await research.adoptSetupModel(path.join(library_root, model.package_sha256, "package"), model.package_sha256);
    } finally { unsubscribe(); }
  });
}
