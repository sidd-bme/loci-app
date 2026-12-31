import { INSTANSEG_MODEL_ID, INSTANSEG_ARTIFACT_ID, INSTANSEG_MODEL_VERSION, INSTANSEG_ARCHIVE,
  INSTANSEG_ARCHIVE_BYTES, INSTANSEG_ARCHIVE_SHA256, INSTANSEG_WEIGHTS_SHA256 } from "../shared/instanseg";
// @vitest-environment node

import { promises as fs } from "node:fs";
import { EventEmitter } from "node:events";
import { createHash } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { crc32, deflateSync } from "node:zlib";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { STARDIST2D_DEFAULT_ID, starDist2DIdentity } from "../shared/stardist2d";
import { SPOTIFLOW_3D } from "../shared/spotiflow3d";
import { SPOTIFLOW_DEFAULT_ID, SPOTIFLOW_MODELS, spotiflowArchive, spotiflowIdentity } from "../shared/spotiflow";

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => Promise<unknown>>(),
  request: vi.fn(),
  open: vi.fn(),
  save: vi.fn(),
  message: vi.fn(),
  openExternal: vi.fn(),
  showItemInFolder: vi.fn(),
  writeClipboard: vi.fn(),
  findCodexDesktop: vi.fn(),
  openCodexDesktop: vi.fn(),
  prepareLegacy: vi.fn(),
  prepareNuclei: vi.fn(),
  clients: [] as Array<{
    request: ReturnType<typeof vi.fn>;
    cancelCurrent: ReturnType<typeof vi.fn>;
    dispose: ReturnType<typeof vi.fn>;
    forceDispose: ReturnType<typeof vi.fn>;
    activeGeneration: ReturnType<typeof vi.fn>;
    holdIdleUntil: ReturnType<typeof vi.fn>;
    clearIdleHold: ReturnType<typeof vi.fn>;
    retireIfIdle: ReturnType<typeof vi.fn>;
    onInvalidated: ReturnType<typeof vi.fn>;
  }>,
}));

vi.mock("electron", () => ({
  app: {
    getPath: () => process.env.LOCI_RESEARCH_BRIDGE_TEST_ROOT,
    getVersion: () => "0.1.0",
  },
  dialog: { showOpenDialog: mocks.open, showSaveDialog: mocks.save, showMessageBox: mocks.message },
  shell: { openExternal: mocks.openExternal, showItemInFolder: mocks.showItemInFolder },
  clipboard: { writeText: mocks.writeClipboard },
  ipcMain: {
    handle: (name: string, operation: (...args: unknown[]) => Promise<unknown>) =>
      mocks.handlers.set(name, operation),
  },
}));
vi.mock("./worker-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./worker-client")>()),
  EngineWorkerClient: class {
    request = vi.fn((...args: unknown[]) => mocks.request(...args));
    computeSetupServer = (config: string) => ["/Applications/Loci's engine", "--compute-setup-mcp", config];
    cancelCurrent = vi.fn(() => true);
    dispose = vi.fn(async () => undefined);
    forceDispose = vi.fn();
    activeGeneration = vi.fn(() => 1);
    holdIdleUntil = vi.fn(() => true);
    clearIdleHold = vi.fn();
    retireIfIdle = vi.fn(() => true);
    onInvalidated = vi.fn(() => () => undefined);
    constructor() { mocks.clients.push(this); }
  },
  sanitizedWorkerErrorMessage: (message: string) => message.replace(/\/[^\s]+/g, "<local path>"),
}));
vi.mock("./legacy-project-adapter", () => ({
  prepareLegacyProjectImport: (...args: unknown[]) => mocks.prepareLegacy(...args),
}));
vi.mock("./nuclei-model-download", () => ({
  withNucleiModelPackage: (...args: unknown[]) => mocks.prepareNuclei(...args),
}));
vi.mock("./agent-host-handoff", () => ({
  findCodexDesktop: mocks.findCodexDesktop,
  openCodexDesktop: mocks.openCodexDesktop,
}));

import type { StatisticsFigureExportRequest } from "../shared/statistics-figure-contracts";
import { DEFAULT_ANNOTATION_DRAFT_FIELDS, type AnnotationDraftList } from "../shared/annotation-drafts";
import { computeSetupCommand, ResearchBridge } from "./research-bridge";
import { expectPrivatePath, linkTestFile } from "./filesystem.test-utils";
import { EngineWorkerInterruptedError } from "./worker-client";
import { ManagedResearchSessionStore } from "./managed-research-session";
import { NUCLEI_MODEL_INSTALL } from "../shared/nuclei-model-install";
import { MICROSAM_ID, MICROSAM_VARIANTS } from "../shared/microsam";
import { PUMA_PUBLISHER_ARCHIVE } from "../shared/puma-archive";
import * as modelDownloads from "./model-download";
import { DYNACELL_NUCLEUS } from "../shared/dynacell";
import type {
  ResearchJob,
  ResearchSnapshot,
  VolumeFigureExportRequest,
} from "../shared/research-contracts";
import type { VolumeOpeningPreviewPayload } from "../shared/volume-opening-preview";
import {
  ORGANOID_POSITIONS_CHECKPOINT_SHA256, ORGANOID_POSITIONS_MODEL_ID, ORGANOID_POSITIONS_OPERATION,
} from "../shared/organoid-positions";

const call = (name: string, ...args: unknown[]) =>
  mocks.handlers.get(`loci-research:${name}`)!({}, ...args);
const sha = "a".repeat(64);
const spotiflowIds = [SPOTIFLOW_DEFAULT_ID, "spotiflow-general", "spotiflow-hybiss", "spotiflow-synth-complex"] as const;
let root: string;
let bridge: ResearchBridge;

async function pendingDownloadPath(filename: string) {
  const directory = await fs.realpath(root);
  const stages = (await fs.readdir(directory)).filter(name => name.startsWith(".model-download-"));
  expect(stages).toHaveLength(1);
  expect(stages[0]).toMatch(/^\.model-download-.+$/u);
  return path.join(directory, stages[0], filename);
}

function pausedPublisherTransfer() {
  let resume!: () => void, started!: (target: string) => void;
  const released = new Promise<void>(resolve => { resume = resolve; });
  const target = new Promise<string>(resolve => { started = resolve; });
  const transfer = vi.spyOn(modelDownloads, "downloadModelArtifact").mockImplementation(async (id, registry, file) => {
    await fs.writeFile(file, "transport fixture", { mode: 0o600 });
    started(file);
    await released;
    return { artifactId: id, path: file, sha256: registry[0].sha256, sizeBytes: registry[0].sizeBytes };
  });
  return { target, resume, restore: () => transfer.mockRestore() };
}

function figurePngChunk(kind: string, data = Buffer.alloc(0)): Buffer {
  const output = Buffer.alloc(12 + data.byteLength);
  output.writeUInt32BE(data.byteLength, 0);
  output.write(kind, 4, 4, "ascii");
  data.copy(output, 8);
  output.writeUInt32BE(crc32(output.subarray(4, 8 + data.byteLength)), 8 + data.byteLength);
  return output;
}

function figurePng(width: number, height: number): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    figurePngChunk("IHDR", header),
    figurePngChunk("IDAT", deflateSync(Buffer.alloc(height * (1 + width * 4)))),
    figurePngChunk("IEND"),
  ]);
}

function volumeFigureRequest(): VolumeFigureExportRequest {
  const sourceId = "b".repeat(32);
  const payload = {
    role: "whole-volume-context" as const,
    data_sha256: "c".repeat(64),
    t: 0,
    level: 0,
    dimensions_xyz: [1, 1, 2] as [number, number, number],
    native_level_dimensions_xyz: [1, 1, 2] as [number, number, number],
    source_dimensions_xyz: [1, 1, 2] as [number, number, number],
    source_extent_xyzxyz: [0, 0, 0, 0, 0, 1] as [number, number, number, number, number, number],
    origin_xyz: [0, 0, 0] as [number, number, number],
    spacing_xyz: [1, 1, 1] as [number, number, number],
    direction_3x3: [1, 0, 0, 0, 1, 0, 0, 0, 1] as [number, number, number, number, number, number, number, number, number],
    affine_4x4: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]],
    unit: "pixel" as const,
    frame: "image" as const,
    scalar_type: "uint8",
    source_dtypes: ["uint8"],
    component_indices: [0],
    encoding_basis: "native-common-dtype",
    byte_length: 2,
    sampling: {
      method: "nearest-whole-extent",
      source_indices_xyz: [[0], [0], [0, 1]] as [number[], number[], number[]],
      level_zero_indices_xyz: [[0], [0], [0, 1]] as [number[], number[], number[]],
    },
  };
  return {
    schema_version: "loci.volume-figure-request/v1",
    source_id: sourceId,
    source_sha256: sha,
    width_px: 2,
    height_px: 2,
    png_base64: figurePng(2, 2).toString("base64"),
    manifest: {
      schema_version: "loci.volume-figure/v1",
      figure: {
        kind: "screen-resolution-rendered-figure",
        format: "png",
        width_px: 2,
        height_px: 2,
        device_pixel_ratio: 2,
        capture_scale: 1,
      },
      source: { source_id: sourceId, source_sha256: sha, t: 0 },
      payloads: { context: payload, focus: null },
      representation: {
        mode: "volume",
        extent: "context",
        interpolation: "linear",
        shading: false,
        orientation_axes: true,
      },
      camera: {
        projection: "perspective",
        position_xyz: [1, 2, 3],
        focal_point_xyz: [0, 0, 0],
        view_up_xyz: [0, 1, 0],
        clipping_range: [0.1, 100],
        view_angle_degrees: 30,
        parallel_scale: null,
      },
      transfers: [{
        channel_index: 0,
        name: "C1",
        color_rgb: [1, 1, 1],
        color_mode: "constant",
        window: { low: 0, high: 255, gamma: 1 },
        opacity: 1,
        visible: true,
        source_opacity_points: [[0, 0], [255, 1]],
        resolved_points: [0, 0.25, 0.5, 0.75, 1].map((value) => ({
          scalar: value * 255,
          opacity: value,
          color_rgb: [1, 1, 1] as [number, number, number],
        })),
        opacity_unit_distance: 0.5,
        provenance: { range: "native-dtype-range" },
      }],
      clipping: { enabled: false },
      mpr: null,
      background: { rgb: [0.082, 0.082, 0.082] },
      software: {
        renderer: "vtk.js",
        renderer_version: "36.12.0",
        capture_method: "captureNextImage",
      },
      provenance: {
        artifact_semantics: "Rendered display RGB at native canvas resolution; not original-value scientific data.",
        screen_resolution_only: true,
        scale_bar_included: false,
        high_resolution_claim: false,
        biological_or_clinical_validation_claim: false,
        metadata_contains_source_pixel_data: false,
      },
    },
  };
}

function nativeSnapshot(
  sources: ResearchSnapshot["sources"],
  jobs: ResearchJob[] = [],
): ResearchSnapshot {
  return {
    project: { title: "Study" },
    sources,
    results: [],
    samples: [],
    recipes: [],
    displays: [],
    selections: [],
    comparisons: [],
    jobs,
    operations: {},
  };
}

function volumeImportReceipt(name: string) {
  const binding = { id: "b".repeat(32), sha256: sha };
  const source_kind = name.endsWith(".zarr") ? "ome_zarr" : "native";
  return {
    snapshot: nativeSnapshot([{ ...binding, source_kind, name, metadata: {} }]),
    imported_sources: [binding],
  };
}

const openingId = "11111111-1111-4111-8111-111111111111";
const previewChannel = "loci-research:volume-opening-preview";

function previewFrame() {
  const frame = { detached: false, isDestroyed: vi.fn(() => false), send: vi.fn() };
  const sender = Object.assign(new EventEmitter(), { mainFrame: frame, isDestroyed: vi.fn(() => false), send: vi.fn() });
  const event = { sender, senderFrame: frame };
  return { frame, sender, event, invoke: (...args: unknown[]) => mocks.handlers.get("loci-research:open-volume-image")!(event, ...args) };
}

function openingPreview(id = openingId): VolumeOpeningPreviewPayload {
  return {
    schema_version: "loci.volume-opening-preview/v1", opening_id: id, source_inventory_sha256: "e".repeat(64),
    context: {
      dimensions_xyz: [2, 2, 2], native_level_dimensions_xyz: [2, 2, 2], source_dimensions_xyz: [4, 4, 4],
      origin_xyz: [0, 0, 0], spacing_xyz: [2, 2, 2], direction_3x3: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      affine_4x4: [[2, 0, 0, 0], [0, 2, 0, 0], [0, 0, 2, 0], [0, 0, 0, 1]],
      unit: "pixel", frame: "image", t: 0, level: 1, scalar_type: "uint8", source_dtypes: ["|u1"],
      encoding_basis: "native-common-dtype", interleave: "voxel-major", data_base64: Buffer.alloc(8).toString("base64"),
      data_sha256: "f".repeat(64), byte_length: 8,
      components: [{ channel_index: 0, name: "Channel 1", color_rgb: [1, 1, 1], window: { low: 0, high: 255, gamma: 1 },
        opacity: 1, visible: true, opacity_points: [[0, 0], [255, 1]],
        provenance: { color: "default", gamma: "default", opacity: "default", range: "native-dtype-range", visibility: "default" } }],
    },
  };
}

async function openingFixture(name = "stack.ome.zarr") {
  const selected = path.join(root, name);
  if (name.endsWith(".zarr")) await fs.mkdir(selected);
  else await fs.writeFile(selected, "image fixture");
  mocks.open.mockResolvedValueOnce({ canceled: false, filePaths: [selected] });
  return { ...previewFrame(), selected, receipt: volumeImportReceipt(name), viewer: mocks.clients[2] };
}

function durableJob({
  id,
  requestKey,
  requestHash,
  state = "queued",
  operation = "run_recipe",
  request,
}: {
  id: string;
  requestKey: string;
  requestHash: string;
  state?: ResearchJob["state"];
  operation?: string;
  request: Record<string, unknown>;
}): ResearchJob {
  return {
    id,
    operation,
    request,
    request_key: requestKey,
    request_hash: requestHash,
    state,
    created_at: "2026-09-08T00:00:00Z",
    updated_at: "2026-09-08T00:00:00Z",
    progress: state === "succeeded" ? 1 : 0,
    cancel_requested: state === "cancelled",
    result_ids: state === "succeeded" ? ["f".repeat(32)] : [],
    error: state === "failed" || state === "interrupted" ? "Execution stopped." : null,
  };
}

function batchReceipt(params: Record<string, unknown>,
  create?: (request: Record<string, unknown>, key: string) => ResearchJob) {
  const tasks = params.tasks as { operation: string; request: Record<string, unknown> }[];
  const jobs = tasks.map(({operation, request}, index) => {
    const requestKey = `loci-batch:${params.batch_id}:initial:${String(index).padStart(5, "0")}`;
    const job = create?.(request, requestKey) ?? durableJob({
      id: (101 + index).toString(16).padStart(32, "0"), operation, requestKey,
      requestHash: (201 + index).toString(16).padStart(64, "0"), request,
    });
    job.batch_field = { schema: "loci.batch-field/v1", field_sha256: job.request_hash, plan_sha256: "f".repeat(64), count: tasks.length, index };
    return job;
  });
  return {batch_id: params.batch_id, jobs};
}

async function createEngineStudy(project: string): Promise<void> {
  await fs.mkdir(project, { mode: 0o700 });
  await fs.writeFile(path.join(project, "study.sqlite3"), "engine-study");
}

async function createAndInspect() {
  const project = path.join(root, "Study.loci-study");
  mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
  await call("create");
  for (const file of ["sample.nd2", "reader.jar", "java"])
    mocks.open.mockResolvedValueOnce({ canceled: false, filePaths: [path.join(root, file)] });
  return await call("vendor-inspect") as { grant_id: string; source_sha256: string };
}

async function createAgentSetup(client: "codex" | "antigravity", overrides: Record<string, unknown> = {}) {
  const project = path.join(root, "Agent setup.loci-study");
  mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
  await call("create");
  const parent = await fs.realpath(root);
  const folder = path.join(parent, "Researcher's setup #1");
  const policyFile = path.join(folder, "agent-policy.json");
  const projectId = "a".repeat(32);
  const policyBytes = JSON.stringify({ project_id: projectId });
  const workspaceName = `${client}-workspace`;
  const workspace = path.join(folder, workspaceName);
  const configFilename = `${workspaceName}/${client === "codex" ? ".codex/config.toml" : ".agents/mcp_config.json"}`;
  const configFile = path.join(folder, configFilename);
  const configBytes = "test workspace config bytes\n";
  await fs.mkdir(path.dirname(configFile), { recursive: true });
  await fs.writeFile(policyFile, policyBytes, { mode: 0o600 });
  await fs.writeFile(configFile, configBytes, { mode: 0o600 });
  const policy = createHash("sha256").update(policyBytes).digest("hex");
  mocks.save.mockResolvedValueOnce({ canceled: false, filePath: folder });
  mocks.request.mockResolvedValueOnce({
    project_id: projectId, policy_sha256: policy,
    [`${client}_workspace`]: workspaceName, [`${client}_config_filename`]: configFilename,
    workspace_config_sha256: createHash("sha256").update(configBytes).digest("hex"), ...overrides,
  });
  const receipt = await call("agent-access", { client });
  const journal = (changes = {}) => ({ agent_sessions: { policies: [
    { project_id: projectId, policy_sha256: policy, revoked: false, ...changes },
  ] } });
  return { folder, project, policyFile, policy, workspace, configFile, journal, receipt };
}

describe("native research bridge", () => {
  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "loci-research-bridge-"));
    process.env.LOCI_RESEARCH_BRIDGE_TEST_ROOT = root;
    vi.clearAllMocks();
    mocks.findCodexDesktop.mockReset().mockResolvedValue(null);
    mocks.openCodexDesktop.mockReset().mockResolvedValue(undefined);
    mocks.handlers.clear();
    mocks.clients.length = 0;
    mocks.request.mockImplementation(async (method: string, params: Record<string, unknown>) => {
      if (method === "research_create") await createEngineStudy(params.path as string);
      if (method === "research_vendor_inspect") return { source_sha256: sha, runtime: { java_sha256: sha }, series: [] };
      if (method === "research_vendor_convert")
        return { snapshot: {}, conversion: { source_sha256: sha } };
      if (method === "research_project_clone") {
        if (await fs.lstat(params.destination as string).then(() => true, () => false))
          throw new Error("Choose an absent study destination");
        await fs.cp(params.project as string, params.destination as string, {
          recursive: true, errorOnExist: true, force: false,
        });
      }
      return {};
    });
    bridge = new ResearchBridge();
    bridge.register(() => {});
  });

  afterEach(async () => {
    delete process.env.LOCI_RESEARCH_BRIDGE_TEST_ROOT;
    await fs.rm(root, { recursive: true, force: true });
  });

  it("keeps local file picks, generic execution, model grants and result adoption study-bound at home", async () => {
    const invocations: [string, ...unknown[]][] = [
      ["dynacell-install", "local"], ["import-original-tissue-model", "puma-tissue-cpu"],
      ["import-tissue-model", "puma-tissue-cpu"], ["install-nuclei-model", NUCLEI_MODEL_INSTALL.workingBytes],
      ["execute", "tissue_model_profiles", {}], ["execute", "tissue_model_import", {}],
      ["execute", "stardist2d_segment", {}], ["method-import"],
      ["spotiflow-adopt", { source_id: "b".repeat(32), source_sha256: sha, series: 0,
        t: 0, c: 0, z: 0, width: 32, height: 32 }, "e".repeat(32), sha],
    ];
    for (const model of ["stardist2d", "tapenade", "plantseg", "spotiflow", "microsam", "instanseg",
      "livecell", "embryo", "care-planaria", "organoid-positions"]) {
      invocations.push([model + "-setup", "weights"]);
    }
    for (const [channel, ...args] of invocations) {
      await expect(call(channel, ...args), channel).rejects.toThrow(/open a study/i);
    }
    await expect(call("tissue-model-profiles", { path: "/injected" })).rejects.toThrow(/invalid/i);
    await expect(call("dynacell-install", "publisher", "/injected")).rejects.toThrow(/source/i);
    await expect(call("microsam-setup", "download", "unknown")).rejects.toThrow(/supported/i);
    expect(mocks.request).not.toHaveBeenCalled();
    expect(mocks.open).not.toHaveBeenCalled();
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it("plans and runs managed Zoo runtime setup from home without creating a study", async () => {
    for (const [family, model, model_id] of [
      ["plantseg", "plantseg", "plantseg-ovules-ds1x"],
      ["spotiflow", "spotiflow", "spotiflow-fluo-live"],
      ["stardist", "tapenade", "stardist-tapenade-3d"],
    ]) {
      const plan = { platform_supported: true, download_bytes: 25, available_bytes: 200, required_free_bytes: 100 };
      const status = { ...(family === "spotiflow" ? spotiflowIdentity() : { model_id }),
        platform_supported: true, runtime_ready: true, model_ready: false, ready: false };
      mocks.request.mockResolvedValueOnce(status).mockResolvedValueOnce({ ...plan, model_id }).mockResolvedValueOnce(status);
      await expect(call(model + "-status")).resolves.toMatchObject({ runtime_ready: true, model_ready: false });
      expect(mocks.request).toHaveBeenLastCalledWith(`research_${model}_status`, {}, 0);
      await expect(call(family + "-install-plan")).resolves.toEqual(plan);
      expect(mocks.request).toHaveBeenLastCalledWith(`research_${family}_provision_plan`, {});
      await expect(call(family + "-install-runtime")).resolves.toMatchObject({ runtime_ready: true });
      expect(mocks.request).toHaveBeenLastCalledWith(`research_${family}_provision`, {
        install_id: expect.stringMatching(/^[a-f0-9]{32}$/),
      }, 0);
      await expect(call(family + "-install-progress")).resolves.toBeNull();
      await expect(call(family + "-install-cancel")).resolves.toBe(false);
    }
    expect(mocks.request).toHaveBeenCalledTimes(9);
    expect(mocks.open).not.toHaveBeenCalled();
  });

  it("checks and downloads registered Zoo checkpoints from home through only the selected publisher route", async () => {
    const ready = { runtime_ready: true, model_ready: true, ready: true };
    const supported = { ...ready, platform_supported: true };
    const checkpoints: [string, object, string?, string?][] = [
      ["livecell", { ...supported, model_id: "livecell-phase-contrast" }],
      ["embryo", { ...supported, model_id: "mouse-embryo-live-3d" }],
      ["care-planaria", { ...supported, model_id: "care-planaria-3d" }],
      ["organoid-positions", { code: "ready", ready: true,
        model: { artifact_id: ORGANOID_POSITIONS_MODEL_ID, expected_sha256: ORGANOID_POSITIONS_CHECKPOINT_SHA256,
          expected_size_bytes: 96_113_303, present: true, verified: true },
        runtime: { ready: true, required_version: "2.13.0", installed_version: "2.13.0" } }],
      ["instanseg", { ...ready, model_present: true, model_id: INSTANSEG_MODEL_ID, artifact_id: INSTANSEG_ARTIFACT_ID,
        model_version: INSTANSEG_MODEL_VERSION, archive_name: INSTANSEG_ARCHIVE, archive_bytes: INSTANSEG_ARCHIVE_BYTES,
        archive_sha256: INSTANSEG_ARCHIVE_SHA256, weights_sha256: INSTANSEG_WEIGHTS_SHA256 }],
      ["plantseg", { ...supported, model_id: "plantseg-ovules-ds1x" }, "plantseg-install-weights"],
      ["spotiflow", { ...supported, ...spotiflowIdentity() }, "spotiflow-install-weights"],
      ["tapenade", { ...supported, model_id: "stardist-tapenade-3d" }, "stardist-install-tapenade-weights"],
    ];
    for (const id of Object.keys(MICROSAM_VARIANTS)) checkpoints.push(["microsam", { ...ready, model_id: id }, undefined, id]);
    for (const [id, model] of Object.entries(SPOTIFLOW_3D)) {
      checkpoints.push(["spotiflow3d", { ...ready, platform_supported: true, model_id: id,
        sha256: model.sha256, size_bytes: model.sizeBytes }, "spotiflow3d-install", id]);
    }
    for (const id of spotiflowIds) {
      checkpoints.push(["spotiflow", { ...supported, ...spotiflowIdentity(id) }, "spotiflow-install-weights", id]);
    }
    for (const id of [STARDIST2D_DEFAULT_ID, "stardist-2d-paper-dsb2018"] as const) {
      checkpoints.push(["stardist2d", { ...supported, ...starDist2DIdentity(id) }, "stardist-install-stardist2d-weights", id]);
    }
    const transfer = vi.spyOn(modelDownloads, "downloadModelArtifact").mockImplementation(async (id, registry, target) => {
      expect(registry).toEqual([expect.objectContaining({ id, url: expect.stringMatching(/^https:\/\//) })]);
      await fs.writeFile(target, "transport fixture", { mode: 0o600 });
      return { artifactId: id, path: target, sha256: registry[0].sha256, sizeBytes: registry[0].sizeBytes };
    });
    try {
      // Installers capture their transport at construction.
      bridge = new ResearchBridge();
      bridge.register(() => {});
      for (const [key, status, managed, id] of checkpoints) {
        const args = id ? [id] : [];
        const rpc = "research_" + key.replaceAll("-", "_");
        const selector = id && id !== MICROSAM_ID ? { model_id: id } : {};
        mocks.request.mockResolvedValueOnce(status).mockResolvedValueOnce(status);
        await expect(call(key + "-status", ...args)).resolves.toMatchObject({ model_ready: true });
        expect(mocks.request).toHaveBeenLastCalledWith(rpc + "_status", selector, 0);
        const installed = managed ? call(managed, ...args) : call(key + "-setup", "download", ...args);
        await expect(installed, key).resolves.toMatchObject({ model_ready: true });
        expect(mocks.request).toHaveBeenLastCalledWith(rpc + "_install", expect.objectContaining(selector), 0);
        if (key === "spotiflow3d") {
          const target = transfer.mock.calls.at(-1)![2];
          const { url, sha256, sizeBytes } = SPOTIFLOW_3D[id as keyof typeof SPOTIFLOW_3D];
          expect(transfer).toHaveBeenLastCalledWith(id, [{ id, url, sha256, sizeBytes,
            redirectOrigins: ["https://release-assets.githubusercontent.com"] }], target, { signal: expect.any(AbortSignal) });
          expect(mocks.request).toHaveBeenLastCalledWith(rpc + "_install", { ...selector, checkpoint_path: target }, 0);
          await expect(call("spotiflow3d-install", id, "/tmp/picked.zip")).rejects.toThrow(/Invalid/);
          await expect(call("spotiflow3d-status", "spotiflow-general")).rejects.toThrow(/registered/);
        }
        if (key === "spotiflow") {
          const detector = spotiflowIds.find(value => value === id) ?? SPOTIFLOW_DEFAULT_ID;
          const target = transfer.mock.calls.at(-1)![2];
          expect(path.basename(target)).toEqual(SPOTIFLOW_MODELS[detector].filename);
          expect(transfer).toHaveBeenLastCalledWith(detector, [spotiflowArchive(detector)], target, {
            signal: expect.any(AbortSignal), onProgress: expect.any(Function),
          });
          expect(mocks.request).toHaveBeenLastCalledWith(rpc + "_install", { ...selector, path: target }, 0);
        }
      }
      expect(transfer).toHaveBeenCalledTimes(checkpoints.length);
      if (await call("dynacell-status") !== "unsupported") {
        await expect(call("dynacell-install", "publisher")).resolves.toBe(true);
        expect(transfer).toHaveBeenLastCalledWith(DYNACELL_NUCLEUS.id, [DYNACELL_NUCLEUS], expect.any(String),
          expect.objectContaining({ transport: undefined }));
      }
      if ((process.platform === "darwin" && process.arch === "arm64") || (process.platform === "win32" && process.arch === "x64")) {
        await expect(call("mindgrab-runtime-status")).resolves.toBe("missing");
        await expect(call("mindgrab-install-runtime")).resolves.toBeUndefined();
      }
      expect(mocks.request).toHaveBeenCalledTimes(checkpoints.length * 2);
      expect(mocks.open).not.toHaveBeenCalled();
      expect(mocks.save).not.toHaveBeenCalled();
    } finally { transfer.mockRestore(); }
  });

  it.each([
    { model: "livecell", selector: [], identity: { model_id: "livecell-phase-contrast" }, field: "path" },
    { model: "microsam", selector: ["micro-sam-vit-t-lm"], identity: { model_id: "micro-sam-vit-t-lm" }, field: "checkpoint_path" },
    { model: "stardist2d", selector: ["stardist-2d-paper-dsb2018"], identity: starDist2DIdentity("stardist-2d-paper-dsb2018"), field: "path" },
  ])("keeps the profile-wide $model checkpoint when a study opens during transfer", async ({ model, selector, identity, field }) => {
    const transfer = pausedPublisherTransfer();
    try {
      bridge = new ResearchBridge();
      bridge.register(() => {});
      const installing = call(model + "-setup", "download", ...selector);
      const file = await transfer.target;
      mocks.save.mockResolvedValueOnce({ canceled: false, filePath: path.join(root, "New.loci-study") });
      await call("create");
      mocks.request.mockClear().mockResolvedValueOnce({
        ...identity, ...(model === "microsam" ? {} : { platform_supported: true }),
        model_ready: true, runtime_ready: true, ready: true,
      });
      transfer.resume();
      await expect(installing).resolves.toMatchObject({ ...identity, model_ready: true });
      expect(mocks.request.mock.calls).toEqual([["research_" + model + "_install",
        { [field]: file, ...(selector.length ? { model_id: selector[0] } : {}) }, 0]]);
    } finally { transfer.restore(); }
  });

  it("binds annotation draft IPC to the active study and rejects a previous document owner", async () => {
    const projectId = "1".repeat(32);
    const sourceId = "2".repeat(32), sourceSha256 = "3".repeat(64);
    const firstFolder = path.join(root, "First.loci-study");
    const secondFolder = path.join(root, "Second.loci-study");
    mocks.request.mockImplementation(async (method: string, params: Record<string, unknown>) => {
      if (method === "research_create") await createEngineStudy(params.path as string);
      if (method === "research_navigation_snapshot") return { project: { project_id: projectId },
        sources: [{ id: sourceId, sha256: sourceSha256, metadata: { dimensions: { x: 16, y: 24, z: 3, t: 2 } } }] };
      if (method === "research_execute" && params.operation === "source_annotations")
        return { source_id: sourceId, source_sha256: sourceSha256, revision: 2 };
      return {};
    });
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: firstFolder });
    await call("create");
    const binding = { projectId, sourceId, sourceSha256 };
    const listed = await call("annotation-drafts", { ...binding, action: "list" }) as AnnotationDraftList;
    const keep = { ...binding, action: "keep", owner: listed.owner, revision: 2, replaces: null,
      draft: { sourceId, sourceSha256, mode: "general", tool: "point", z: 2, t: 1, points: [],
        fields: { ...DEFAULT_ANNOTATION_DRAFT_FIELDS, label: "Local draft" } } };
    expect(await call("annotation-drafts", keep)).toMatchObject({ drafts: [{ draft: keep.draft }] });
    expect(mocks.request.mock.calls.some(([, params]) => params.operation === "annotate_source")).toBe(false);

    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: secondFolder });
    await call("create");
    await expect(call("annotation-drafts", keep)).rejects.toThrow(/active study changed/);
    expect(await call("annotation-drafts", { ...binding, action: "list" })).toMatchObject({ drafts: [] });
  });

  it("keeps a spot comparison on a bound pair and returns only the picked export receipt", async () => {
    const project = path.join(root, "Spots.loci-study"), destination = path.join(root, "comparison.zip");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create");
    const a = { result_id: "b".repeat(32), revision_hash: sha };
    const b = { result_id: "c".repeat(32), revision_hash: "d".repeat(64) };
    const request = { a, b, radius: 0.25, unit: "um" };
    const read = (input: object) => call("execute", "stack_spots_compare", input);
    mocks.request.mockClear();
    for (const extra of [{ radius: -1 }, { radius: Infinity }, { unit: "inch" }, { a: b },
      { b: { ...b, path: destination } }, { a: { result_id: a.result_id } }, { destination }])
      await expect(read({ ...request, ...extra })).rejects.toThrow("saved spot detections");
    expect(mocks.request).not.toHaveBeenCalled();
    mocks.request.mockResolvedValueOnce({ comparison_sha256: sha });
    await expect(read(request)).resolves.toEqual({ comparison_sha256: sha });
    const pinned = { ...request, comparison_sha256: sha };
    const save = (input: object) => call("execute", "stack_spots_export", input);
    await expect(save(request)).rejects.toThrow("saved spot detections");
    await expect(save({ ...pinned, destination })).rejects.toThrow("saved spot detections");
    mocks.save.mockResolvedValueOnce({ canceled: true });
    await expect(save(pinned)).resolves.toBeNull();
    const receipt = { comparison_sha256: sha, sha256: sha, rows: 0 };
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: destination });
    mocks.request.mockResolvedValueOnce({ ...receipt, comparison_sha256: b.revision_hash });
    await expect(save(pinned)).rejects.toThrow("does not match");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: destination });
    mocks.request.mockResolvedValueOnce({ ...receipt, private_path: destination });
    await expect(save(pinned)).resolves.toEqual(receipt);
    expect(mocks.request).toHaveBeenLastCalledWith("research_stack_spots_export", { project, request: pinned, destination }, 0);
  });

  it("binds spot counts to one grid and lets the OS choose the only export path", async () => {
    const project = path.join(root, "Peak study.loci-study"), destination = path.join(root, "counts.zip");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create");
    const spots = { result_id: "b".repeat(32), revision_hash: sha };
    const labels = { result_id: "c".repeat(32), revision_hash: "d".repeat(64) };
    const request = { spots, labels, mode: "footprint" };
    const outline = { labels, label_sha256: sha, object_id: 7, z_index: null };
    const read = (input: object) => call("execute", "stack_spots_count", input);
    const save = (input: object) => call("execute", "stack_spots_counts_export", input);
    mocks.request.mockClear();
    const pinned = { ...request, counts_sha256: sha };
    for (const extra of [{ mode: "project" }, { mode: null }, { labels: spots }, { spots: { ...spots, file: destination } }, { destination }])
      await expect(read({ ...request, ...extra })).rejects.toThrow("matching object grid");
    for (const extra of [{ object_id: 0 }, { z_index: -1 }, { destination }, { label_sha256: "" }])
      await expect(call("execute", "stack_spots_outline", { ...outline, ...extra })).rejects.toThrow("counted object");
    await expect(save(request)).rejects.toThrow("matching object grid");
    await expect(save({ ...pinned, destination })).rejects.toThrow("matching object grid");
    expect(mocks.request).not.toHaveBeenCalled();
    mocks.request.mockResolvedValueOnce({ counts_sha256: sha });
    await expect(read(request)).resolves.toEqual({ counts_sha256: sha });
    mocks.request.mockResolvedValueOnce({ ...outline, edges: [] });
    await expect(call("execute", "stack_spots_outline", outline)).resolves.toEqual({ ...outline, edges: [] });
    mocks.save.mockResolvedValueOnce({ canceled: true });
    await expect(save(pinned)).resolves.toBeNull();
    const receipt = { counts_sha256: sha, sha256: sha, objects: 12, peaks: 11 };
    for (const extra of [{ peaks: 4097 }, { objects: -1 }, { counts_sha256: labels.revision_hash }]) {
      mocks.save.mockResolvedValueOnce({ canceled: false, filePath: destination });
      mocks.request.mockResolvedValueOnce({ ...receipt, ...extra });
      await expect(save(pinned)).rejects.toThrow("does not match");
    }
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: destination });
    mocks.request.mockResolvedValueOnce({ ...receipt, private_path: destination });
    await expect(save(pinned)).resolves.toEqual(receipt);
    expect(mocks.request).toHaveBeenLastCalledWith("research_stack_spots_counts_export", { project, request: pinned, destination }, 0);
  });

  it("exports a pinned radial profile only to the picked destination and checks the returned rows", async () => {
    const project = path.join(root, "Moving.loci-study"), destination = path.join(root, "rings.zip");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create");
    const settings = { start_frame_id: "d".repeat(32), start_label: 30, unit: "um", width: 0.75, rings: 5, channel: 0 };
    const request = { result_id: "b".repeat(32), revision_hash: sha, radial_profile: settings, profile_sha256: sha };
    const save = (input: object) => call("execute", "radial_profile_export", input);
    mocks.request.mockClear();
    mocks.save.mockClear();
    await expect(save({ ...request, destination })).rejects.toThrow("exact radial profile");
    await expect(save({ ...request, profile_sha256: "" })).rejects.toThrow("exact radial profile");
    for (const invalid of [{ channel: -1 }, { unit: "px" }, { width: NaN }, { rings: 0 }, { destination }]) {
      await expect(save({ ...request, radial_profile: { ...settings, ...invalid } })).rejects.toThrow("exact radial profile");
    }
    expect(mocks.save).not.toHaveBeenCalled();
    mocks.save.mockResolvedValueOnce({ canceled: true });
    await expect(save(request)).resolves.toBeNull();
    mocks.save.mockResolvedValueOnce({ canceled: true });
    await expect(save({ ...request, radial_profile: { ...settings, unit: "pixel" } })).resolves.toBeNull();
    expect(mocks.request).not.toHaveBeenCalled();
    const receipt = { profile_sha256: sha, sha256: sha, rows: 45 };
    for (const wrong of [{ rows: 44 }, { rows: 5005 }, { profile_sha256: "1".repeat(64) }, { sha256: "" }]) {
      mocks.save.mockResolvedValueOnce({ canceled: false, filePath: destination });
      mocks.request.mockResolvedValueOnce({ ...receipt, ...wrong });
      await expect(save(request)).rejects.toThrow("does not match");
    }
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: destination });
    mocks.request.mockResolvedValueOnce({ ...receipt, private_path: destination });
    await expect(save(request)).resolves.toEqual(receipt);
    expect(mocks.request).toHaveBeenLastCalledWith("research_radial_profile_export", { project, request, destination }, 0);
  });

  it("limits motion export to a pinned track and checks the bounded receipt before reporting success", async () => {
    const project = path.join(root, "Moving.loci-study"), destination = path.join(root, "motion.zip");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create");
    const settings = { start_frame_id: "d".repeat(32), start_label: 30, unit: "pixel", lag_by: "seconds" };
    const request = { result_id: "b".repeat(32), revision_hash: sha, particle_motion: settings, motion_sha256: sha };
    const save = (input: object) => call("execute", "particle_motion_export", input);
    mocks.request.mockClear();
    mocks.save.mockClear();
    for (const invalid of [{ destination }, { motion_sha256: "" }, { revision_hash: null }, { result_id: 1 }])
      await expect(save({ ...request, ...invalid })).rejects.toThrow("Measure particle motion");
    for (const invalid of [{ start_label: 0 }, { start_frame_id: "x" }, { unit: "px" }, { lag_by: "fps" }, { destination }])
      await expect(save({ ...request, particle_motion: { ...settings, ...invalid } })).rejects.toThrow("Measure particle motion");
    expect(mocks.save).not.toHaveBeenCalled();
    mocks.save.mockResolvedValueOnce({ canceled: true });
    await expect(save(request)).resolves.toBeNull();
    expect(mocks.request).not.toHaveBeenCalled();
    const receipt = { motion_sha256: sha, sha256: sha, frames: 9, lags: 34 };
    for (const wrong of [{ lags: 37 }, { frames: 1001 }, { lags: 0 }, { motion_sha256: "1".repeat(64) }, { sha256: "" }]) {
      mocks.save.mockResolvedValueOnce({ canceled: false, filePath: destination });
      mocks.request.mockResolvedValueOnce({ ...receipt, ...wrong });
      await expect(save(request)).rejects.toThrow("does not match");
    }
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: destination });
    mocks.request.mockResolvedValueOnce(receipt);
    await expect(save({ ...request, particle_motion: { ...settings, lag_by: "schedule" } })).rejects.toThrow("does not match");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: destination });
    mocks.request.mockResolvedValueOnce({ ...receipt, private_path: destination });
    await expect(save(request)).resolves.toEqual(receipt);
    expect(mocks.request).toHaveBeenLastCalledWith("research_particle_motion_export", { project, request, destination }, 0);
  });

  it("exports only the chosen contact revision, with no path returned to the renderer", async () => {
    const project = path.join(root, "Contact.loci-study"), destination = path.join(root, "chosen.csv");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create");
    const request = { source_id: "b".repeat(32), result_id: "d".repeat(32), source_sha256: sha,
      revision_hash: sha, label_sha256: sha, t: 1 };
    const run = (input: object) => call("execute", "volume_contacts_export", input);
    await expect(run({ ...request, destination })).rejects.toThrow("exact volume");
    mocks.save.mockResolvedValueOnce({ canceled: true });
    await expect(run(request)).resolves.toEqual({ cancelled: true });
    const receipt = { schema: "loci.volume-contacts/v1", sha256: sha, rows: 2, private_path: destination };
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: destination });
    mocks.request.mockResolvedValueOnce({ ...receipt, binding: { ...request, t: 2 } });
    await expect(run(request)).rejects.toThrow("receipt");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: destination });
    mocks.request.mockResolvedValueOnce({ ...receipt, binding: request });
    await expect(run(request)).resolves.toEqual({ cancelled: false, filename: "chosen.csv" });
    expect(mocks.request).toHaveBeenLastCalledWith("research_volume_contacts_export", { project, request, destination }, 0);
  });

  it("publishes saved volume membership only to the native picker destination", async () => {
    const project = path.join(root, "Region.loci-study"), destination = path.join(root, "selected.json");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create");
    const request = { source_id: "b".repeat(32), result_id: "d".repeat(32), source_sha256: sha,
      revision_hash: sha, label_sha256: sha, saved_region_sha256: sha, expected_revision: 1, t: 0,
      box: {name: "Corner", rule: "full", start_xyz: [0,0,0], stop_xyz:[1,2,3]} };
    const run = (input: object) => call("execute", "volume_region_export", input);
    await expect(run({...request, destination})).rejects.toThrow("exact saved");
    mocks.save.mockResolvedValueOnce({canceled: true});
    await expect(run(request)).resolves.toBeNull();
    expect(mocks.request.mock.calls.some(([method]) => method === "research_volume_region_export")).toBe(false);
    mocks.save.mockResolvedValueOnce({canceled: false, filePath: destination});
    mocks.request.mockResolvedValueOnce({schema:"loci.volume-region-membership/v1", sha256:sha,
      saved_region_sha256:sha, rows:2, private_path:destination});
    await expect(run(request)).resolves.toEqual({sha256:sha, rows:2});
    expect(mocks.request).toHaveBeenLastCalledWith("research_volume_region_export", {project, request, destination}, 0);
  });

  it("opens the exact worker creation receipt once the new study has been remembered", async () => {
    const project = path.join(root, "First.loci-study");
    const created = { project: { schema: "loci.study/v2", title: "First" }, sources: [], results: [] };
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    mocks.request.mockImplementationOnce(async (method, params) => {
      expect(method).toBe("research_create");
      await createEngineStudy(params.path as string);
      return created;
    });
    await expect(call("create")).resolves.toEqual(created);
    expect(mocks.request).toHaveBeenCalledTimes(1);
    expect(bridge.getViewDocumentIdentity()).toBe(project);
  });

  it("binds storage inspection to the active native study without accepting a renderer path", async () => {
    const project = path.join(root, "Storage.loci-study");
    const projectId = "c".repeat(32);
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create");
    await expect(call("study-storage", project)).rejects.toThrow("active study");
    await expect(call("study-storage", projectId, project)).rejects.toThrow("active study");
    mocks.request.mockResolvedValueOnce({ project_id: projectId, study_bytes: 512 });
    await expect(call("study-storage", projectId)).resolves.toEqual({
      project_id: projectId, study_bytes: 512,
    });
    expect(mocks.request).toHaveBeenLastCalledWith(
      "research_study_storage", { project, project_id: projectId },
    );
    mocks.request.mockResolvedValueOnce({ project_id: "d".repeat(32) });
    await expect(call("study-storage", projectId)).rejects.toThrow("study changed");
  });

  it("keeps the committed study recoverable when recording Recent work fails", async () => {
    const project = path.join(root, "Recoverable.loci-study");
    const remember = vi.spyOn(ManagedResearchSessionStore.prototype, "rememberOpened")
      .mockRejectedValueOnce(new Error("Test storage failure"));
    try {
      mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
      await expect(call("create")).rejects.toThrow("Choose Open study");
      expect(bridge.getViewDocumentIdentity()).toBeNull();
      expect(await fs.readFile(path.join(project, "study.sqlite3"), "utf8")).toBe("engine-study");
      mocks.open.mockResolvedValueOnce({ canceled: false, filePaths: [project] });
      await call("open");
      expect(bridge.getViewDocumentIdentity()).toBe(project);
    } finally {
      remember.mockRestore();
    }
  });

  it("uses only the main-picked µSAM checkpoint and accepts only an exact keyed box job", async () => {
    const project = path.join(root, "Prompt.loci-study");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create");
    const ready = { model_id: "micro-sam-vit-b-lm", runtime_ready: true, model_ready: true, ready: true };
    mocks.request.mockResolvedValue(ready);
    await expect(call("microsam-status")).resolves.toEqual(ready);
    expect(mocks.request).toHaveBeenLastCalledWith("research_microsam_status", {}, 0);
    await expect(call("microsam-setup", "weights", "/renderer/vit_b.pt")).rejects.toThrow(/setup method/);
    mocks.open.mockResolvedValueOnce({ canceled: false, filePaths: ["/picked/vit_b.pt"] });
    await expect(call("microsam-setup", "weights")).resolves.toEqual(ready);
    expect(mocks.request).toHaveBeenLastCalledWith("research_microsam_install", { checkpoint_path: "/picked/vit_b.pt" }, 0);
    await expect(call("microsam-cancel-download")).resolves.toBe(false);
    const request = {
      source_id: "a".repeat(32), source_sha256: "b".repeat(64),
      selection: { x: 0, y: 0, width: 110, height: 95, level: 0, t: 2, c: 1, z: 4 },
      box_xyxy: [15, 19, 42, 58],
    };
    const uuid = "12345678-1234-1234-1234-123456789abc";
    await expect(call("execute", "microsam_segment", request, { request_key: `instanseg-run:${uuid}` })).rejects.toThrow(/task key/);
    await expect(call("execute", "microsam_segment", { ...request, box_xyxy: [15, 19, 110, 58] })).rejects.toThrow(/complete native/);
    const cancelled = { job: { state: "cancelled" } };
    mocks.request.mockResolvedValueOnce({ id: "c".repeat(32) }).mockResolvedValueOnce(cancelled);
    await expect(call("execute", "microsam_segment", request, { request_key: `microsam-run:${uuid}` })).resolves.toEqual(cancelled);
    expect(mocks.request).toHaveBeenCalledWith("research_submit", {
      project, operation: "microsam_segment", request, request_key: `microsam-run:${uuid}`,
    });
  });

  it("supports opt-in µSAM variants without falling back to B and rejects malformed or cross-variant IPC", async () => {
    const project = path.join(root, "MicrosamVariants.loci-study");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create");
    const readyB = { model_id: MICROSAM_ID, runtime_ready: true, model_ready: true, ready: true };
    const readyT = { model_id: "micro-sam-vit-t-lm", runtime_ready: true, model_ready: true, ready: true };
    const readyL = { model_id: "micro-sam-vit-l-lm", runtime_ready: true, model_ready: true, ready: true };

    mocks.request.mockResolvedValueOnce(readyB);
    await expect(call("microsam-status", MICROSAM_ID)).resolves.toEqual(readyB);
    expect(mocks.request).toHaveBeenLastCalledWith("research_microsam_status", {}, 0);

    mocks.request.mockResolvedValueOnce(readyT);
    await expect(call("microsam-status", "micro-sam-vit-t-lm")).resolves.toEqual(readyT);
    expect(mocks.request).toHaveBeenLastCalledWith("research_microsam_status", { model_id: "micro-sam-vit-t-lm" }, 0);

    mocks.request.mockResolvedValueOnce(readyB);
    await expect(call("microsam-status", "micro-sam-vit-t-lm")).rejects.toThrow(/Invalid µSAM setup status/);
    mocks.request.mockResolvedValueOnce(readyT);
    await expect(call("microsam-status")).rejects.toThrow(/Invalid µSAM setup status/);

    await expect(call("microsam-status", "micro-sam-vit-h-lm")).rejects.toThrow(/Invalid µSAM setup query/);
    await expect(call("microsam-status", undefined)).rejects.toThrow(/Invalid µSAM setup query/);
    await expect(call("microsam-status", MICROSAM_ID, "extra")).rejects.toThrow(/Invalid µSAM setup query/);
    await expect(call("microsam-cancel-download", "micro-sam-vit-h-lm")).rejects.toThrow(/Invalid µSAM download cancellation/);
    await expect(call("microsam-cancel-download", undefined)).rejects.toThrow(/Invalid µSAM download cancellation/);
    await expect(call("microsam-cancel-download", MICROSAM_ID, "extra")).rejects.toThrow(/Invalid µSAM download cancellation/);
    await expect(call("microsam-setup", "weights", "micro-sam-vit-h-lm")).rejects.toThrow(/setup method/);
    await expect(call("microsam-setup", "weights", undefined)).rejects.toThrow(/setup method/);
    await expect(call("microsam-setup", "weights", "micro-sam-vit-t-lm", "/renderer/vit_t.pt")).rejects.toThrow(/setup method/);

    mocks.open.mockResolvedValueOnce({ canceled: false, filePaths: ["/picked/vit_b.pt"] });
    mocks.request.mockResolvedValueOnce(readyB);
    await expect(call("microsam-setup", "weights", MICROSAM_ID)).resolves.toEqual(readyB);
    expect(mocks.request).toHaveBeenLastCalledWith("research_microsam_install", { checkpoint_path: "/picked/vit_b.pt" }, 0);

    mocks.open.mockResolvedValueOnce({ canceled: false, filePaths: ["/picked/vit_l.pt"] });
    mocks.request.mockResolvedValueOnce(readyL);
    await expect(call("microsam-setup", "weights", "micro-sam-vit-l-lm")).resolves.toEqual(readyL);
    expect(mocks.request).toHaveBeenLastCalledWith("research_microsam_install", {
      checkpoint_path: "/picked/vit_l.pt", model_id: "micro-sam-vit-l-lm",
    }, 0);

    mocks.open.mockResolvedValueOnce({ canceled: false, filePaths: ["/picked/vit_t.pt"] });
    mocks.request.mockResolvedValueOnce(readyB);
    await expect(call("microsam-setup", "weights", "micro-sam-vit-t-lm")).rejects.toThrow(/Invalid µSAM setup status/);

    const baseRequest = {
      source_id: "a".repeat(32), source_sha256: "b".repeat(64),
      selection: { x: 0, y: 0, width: 110, height: 95, level: 0, t: 2, c: 1, z: 4 },
      box_xyxy: [15, 19, 42, 58],
    };
    const uuid = "12345678-1234-1234-1234-123456789abc";
    await expect(call("execute", "microsam_segment", { ...baseRequest, model_id: "micro-sam-vit-h-lm" })).rejects.toThrow(/supported µSAM model/);
    await expect(call("execute", "microsam_preview", { ...baseRequest, model_id: undefined })).rejects.toThrow(/supported µSAM model/);
    await expect(call("execute", "microsam_segment", { ...baseRequest, model_id: "micro-sam-vit-t-lm", checkpoint_path: "/tmp/vit_t.pt" })).rejects.toThrow(/complete native/);
    const variantRequest = { ...baseRequest, model_id: "micro-sam-vit-l-lm" as const };
    mocks.request.mockResolvedValueOnce({ id: "d".repeat(32) }).mockResolvedValueOnce({ job: { state: "succeeded" } });
    await expect(call("execute", "microsam_segment", variantRequest, { request_key: `microsam-run:${uuid}` }))
      .resolves.toEqual({ job: { state: "succeeded" } });
    expect(mocks.request).toHaveBeenCalledWith("research_submit", {
      project, operation: "microsam_segment", request: variantRequest, request_key: `microsam-run:${uuid}`,
    });
  });

  it("scopes µSAM variant downloads, cancellation, crossover guards, serialization and shutdown cleanup", async () => {
    const project = path.join(root, "MicrosamDownloads.loci-study");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create");
    const readyT = { model_id: "micro-sam-vit-t-lm", runtime_ready: true, model_ready: true, ready: true };
    const readyB = { model_id: MICROSAM_ID, runtime_ready: true, model_ready: true, ready: true };
    let abortL: AbortSignal | undefined;
    let finishImportT!: () => void;
    let abortShutdown: AbortSignal | undefined;
    const transfer = vi.spyOn(modelDownloads, "downloadModelArtifact")
      .mockImplementationOnce(async (_id, _registry, _file, options) => {
        abortL = options?.signal;
        await new Promise<void>(resolve => abortL?.addEventListener("abort", () => resolve(), { once: true }));
        throw new Error("aborted");
      })
      .mockImplementationOnce(async (id, _registry, target) => {
        await fs.writeFile(target, "vit-t-fixture", { mode: 0o600 });
        return { artifactId: id, path: target, sha256: MICROSAM_VARIANTS["micro-sam-vit-t-lm"].sha256, sizeBytes: MICROSAM_VARIANTS["micro-sam-vit-t-lm"].sizeBytes };
      })
      .mockImplementationOnce(async (id, _registry, target) => {
        await fs.writeFile(target, "vit-t-crossover", { mode: 0o600 });
        return { artifactId: id, path: target, sha256: MICROSAM_VARIANTS["micro-sam-vit-t-lm"].sha256, sizeBytes: MICROSAM_VARIANTS["micro-sam-vit-t-lm"].sizeBytes };
      })
      .mockImplementationOnce(async (_id, _registry, _file, options) => {
        abortShutdown = options?.signal;
        await new Promise<void>(resolve => abortShutdown?.addEventListener("abort", () => resolve(), { once: true }));
        throw new Error("aborted");
      });
    try {
      const downloadingL = call("microsam-setup", "download", "micro-sam-vit-l-lm");
      await vi.waitFor(() => expect(abortL).toBeDefined());
      expect(transfer).toHaveBeenNthCalledWith(
        1,
        "micro-sam-vit-l-lm",
        [MICROSAM_VARIANTS["micro-sam-vit-l-lm"]],
        await pendingDownloadPath("micro-sam-vit-l-lm"),
        { signal: expect.any(AbortSignal) },
      );
      await expect(call("microsam-setup", "download", "micro-sam-vit-t-lm")).rejects.toThrow(/Finish the active/);
      await expect(call("microsam-setup", "weights", "micro-sam-vit-t-lm")).rejects.toThrow(/Finish the active/);
      await expect(call("instanseg-setup", "download")).rejects.toThrow(/Finish the active/);
      await expect(call("microsam-cancel-download")).resolves.toBe(false);
      await expect(call("microsam-cancel-download", "micro-sam-vit-t-lm")).resolves.toBe(false);
      expect(abortL?.aborted).toBe(false);
      await expect(call("microsam-cancel-download", "micro-sam-vit-l-lm")).resolves.toBe(true);
      expect(abortL?.aborted).toBe(true);
      await expect(downloadingL).rejects.toThrow(/µSAM ViT-L checkpoint download cancelled/);
      expect(mocks.request).not.toHaveBeenCalledWith("research_microsam_install", expect.anything(), expect.anything());
      expect((await fs.readdir(root)).filter(name => name.startsWith(".model-download-"))).toEqual([]);

      mocks.request.mockImplementationOnce(async () => {
        await new Promise<void>(resolve => { finishImportT = resolve; });
        return readyT;
      });
      const downloadingT = call("microsam-setup", "download", "micro-sam-vit-t-lm");
      await vi.waitFor(() => expect(finishImportT).toBeDefined());
      expect(mocks.request).toHaveBeenLastCalledWith("research_microsam_install", {
        checkpoint_path: await pendingDownloadPath("micro-sam-vit-t-lm"),
        model_id: "micro-sam-vit-t-lm",
      }, 0);
      await expect(call("microsam-cancel-download", "micro-sam-vit-t-lm")).resolves.toBe(false);
      finishImportT();
      await expect(downloadingT).resolves.toEqual(readyT);
      expect((await fs.readdir(root)).filter(name => name.startsWith(".model-download-"))).toEqual([]);

      mocks.request.mockResolvedValueOnce(readyB);
      await expect(call("microsam-setup", "download", "micro-sam-vit-t-lm")).rejects.toThrow(/could not be downloaded and verified/);
      expect((await fs.readdir(root)).filter(name => name.startsWith(".model-download-"))).toEqual([]);

      const shutdownPending = call("microsam-setup", "download", "micro-sam-vit-l-lm");
      await vi.waitFor(() => expect(abortShutdown).toBeDefined());
      await bridge.dispose();
      expect(abortShutdown?.aborted).toBe(true);
      await expect(shutdownPending).rejects.toThrow(/cancelled/);
      expect((await fs.readdir(root)).filter(name => name.startsWith(".model-download-"))).toEqual([]);
    } finally {
      transfer.mockRestore();
    }
  });

  it("restricts PlantSeg setup to its pinned installer and explicit native pickers", async () => {
    const project = path.join(root, "Ovule.loci-study");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create");
    const model_id = "plantseg-ovules-ds1x", status = { model_id, platform_supported: true, model_ready: true, runtime_ready: true, ready: true };
    mocks.request.mockResolvedValue(status);
    expect(await call("plantseg-status")).toEqual(status);
    expect(mocks.request).toHaveBeenLastCalledWith("research_plantseg_status", {}, 0);
    mocks.request.mockResolvedValueOnce({ ...status, path: "/private/worker" });
    await expect(call("plantseg-status")).rejects.toThrow(/invalid/i);
    await expect(call("plantseg-setup", "runtime", "/unpicked")).rejects.toThrow(/setup component/);
    await expect(call("plantseg-install-weights", "/unpicked")).rejects.toThrow(/invalid/i);
    mocks.open.mockResolvedValueOnce({ canceled: false, filePaths: ["/picked/decoder"] });
    expect(await call("plantseg-setup", "runtime")).toEqual(status);
    expect(mocks.request).toHaveBeenLastCalledWith("research_plantseg_register", {path: "/picked/decoder"}, 0);
    mocks.open.mockResolvedValueOnce({ canceled: false, filePaths: ["/picked/ovule.pytorch"] });
    expect(await call("plantseg-setup", "weights")).toEqual(status);
    expect(mocks.request).toHaveBeenLastCalledWith("research_plantseg_install", {path: "/picked/ovule.pytorch"}, 0);
    mocks.request.mockResolvedValueOnce({ model_id, platform_supported: true, download_bytes: 171476687, required_free_bytes: 2**30, available_bytes: 2**31 });
    expect(await call("plantseg-install-plan")).toMatchObject({ download_bytes: 171476687 });
    expect(mocks.request).not.toHaveBeenCalledWith("research_plantseg_provision", expect.anything(), expect.anything());
    const request = {
      source_id: "a".repeat(32), source_sha256: "b".repeat(64), series: 0,
      selection: { level: 0, t: 0, c: 0, z: 8, z_stop: 56, x: 8, y: 8, width: 96, height: 96 },
    };
    const uuid = "12345678-1234-1234-1234-123456789abc";
    await expect(call("execute", "plantseg_segment", request, { request_key: `instanseg-run:${uuid}` })).rejects.toThrow(/task key/);
    mocks.request.mockResolvedValueOnce({ id: "c".repeat(32) }).mockResolvedValueOnce({ result: {} });
    await call("execute", "plantseg_segment", request, { request_key: `plantseg-run:${uuid}` });
    expect(mocks.request).toHaveBeenCalledWith("research_submit", {
      project, operation: "plantseg_segment", request, request_key: `plantseg-run:${uuid}`,
    });
  });

  it("gates the pinned Windows CUDA runtime setup and uses one install ID", async () => {
    const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
    const arch = Object.getOwnPropertyDescriptor(process, "arch")!;
    const setHost = (hostPlatform: string, hostArch: string) => {
      Object.defineProperty(process, "platform", { ...platform, value: hostPlatform });
      Object.defineProperty(process, "arch", { ...arch, value: hostArch });
    };
    const status = {
      model_id: "windows-cuda-13",
      platform_supported: true,
      driver_supported: false,
      runtime_ready: false,
      site_sha256: "edb810e740b7b9a5e9a27634a3be82d446eb1bfdecafd496ac34c557724b4aa2",
    };
    try {
      await expect(call("windows-cuda-status")).rejects.toThrow(/open a study/i);
      mocks.save.mockResolvedValueOnce({ canceled: false, filePath: path.join(root, "CUDA.loci-study") });
      await call("create");
      mocks.request.mockClear();
      setHost("win32", "arm64");
      await expect(call("windows-cuda-status")).resolves.toEqual({ ...status, platform_supported: false });
      await expect(call("windows-cuda-plan")).resolves.toEqual({
        platform_supported: false, download_bytes: 0, required_free_bytes: 0, available_bytes: 0,
      });
      await expect(call("windows-cuda-install")).rejects.toThrow(/requires Windows x64/i);
      setHost("linux", "x64");
      await expect(call("windows-cuda-install")).rejects.toThrow(/requires Windows x64/i);
      expect(mocks.request).not.toHaveBeenCalled();

      setHost("win32", "x64");
      for (const step of ["status", "plan", "install", "progress", "cancel"]) {
        await expect(call("windows-cuda-" + step, "/private/path")).rejects.toThrow(/invalid/i);
      }
      expect(mocks.request).not.toHaveBeenCalled();
      mocks.request.mockResolvedValueOnce(status);
      await expect(call("windows-cuda-status")).resolves.toEqual(status);
      expect(mocks.request).toHaveBeenLastCalledWith("research_cuda_status", {}, 0);
      for (const invalid of [
        { ...status, path: "/private/path" },
        { ...status, site_sha256: "0".repeat(64) },
        { ...status, runtime_ready: true },
        { ...status, platform_supported: false, driver_supported: true, runtime_ready: true },
      ]) {
        mocks.request.mockResolvedValueOnce(invalid);
        await expect(call("windows-cuda-status")).rejects.toThrow(/invalid/i);
      }
      const plan = { platform_supported: true, download_bytes: 100, available_bytes: 300, required_free_bytes: 200 };
      mocks.request.mockResolvedValueOnce({ ...plan, model_id: status.model_id });
      await expect(call("windows-cuda-plan")).resolves.toEqual(plan);
      expect(mocks.request).toHaveBeenLastCalledWith("research_cuda_provision_plan", {});
      await expect(call("windows-cuda-progress")).resolves.toBeNull();
      await expect(call("windows-cuda-cancel")).resolves.toBe(false);
      expect(mocks.request).not.toHaveBeenCalledWith("research_cuda_provision", expect.anything(), expect.anything());

      let rejectProvision!: (error: Error) => void;
      const provision = new Promise<unknown>((_resolve, reject) => { rejectProvision = reject; });
      mocks.request.mockReturnValueOnce(provision);
      const pending = call("windows-cuda-install");
      const cancelled = expect(pending).rejects.toThrow(/cancelled/i);
      const duplicate = expect(call("windows-cuda-install")).rejects.toThrow(/already running/i);
      await duplicate;
      const [rpc, request, timeout] = mocks.request.mock.lastCall!;
      expect([rpc, request, timeout]).toEqual([
        "research_cuda_provision", { install_id: expect.stringMatching(/^[0-9a-f]{32}$/) }, 0,
      ]);
      const progress = { state: "running", phase: "download", completed_bytes: 25, total_bytes: 100 };
      mocks.request.mockResolvedValueOnce(progress);
      await expect(call("windows-cuda-progress")).resolves.toEqual(progress);
      expect(mocks.request).toHaveBeenLastCalledWith("research_cuda_provision_progress", request);
      mocks.request.mockResolvedValueOnce({ cancel_requested: true });
      await expect(call("windows-cuda-cancel")).resolves.toBe(true);
      expect(mocks.request).toHaveBeenLastCalledWith("research_cuda_provision_cancel", request);
      rejectProvision(new Error("CUDA setup cancelled."));
      await cancelled;
      await expect(call("windows-cuda-progress")).resolves.toBeNull();
      const ready = { ...status, driver_supported: true, runtime_ready: true };
      mocks.request.mockResolvedValueOnce(ready);
      await expect(call("windows-cuda-install")).resolves.toEqual(ready);
      await bridge.dispose();
      expect(mocks.clients.at(-1)?.dispose).toHaveBeenCalledOnce();
      await expect(call("windows-cuda-install")).rejects.toThrow(/invalid/i);
    } finally {
      Object.defineProperty(process, "platform", platform);
      Object.defineProperty(process, "arch", arch);
    }
  });

  it("uses native pickers for Tapenade setup and submits inference as a durable local task", async () => {
    const project = path.join(root, "Tapenade.loci-study");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project }); await call("create");
    const ready = { platform_supported: true, ready: true, model_ready: true, runtime_ready: true };
    mocks.request.mockImplementation(async (op: string) => op === "research_submit" ? { id: "c".repeat(32) } : ready);
    await expect(call("tapenade-setup", "runtime", "/external/bin")).rejects.toThrow(/setup component/);
    mocks.open.mockResolvedValueOnce({ canceled: true }); expect(await call("tapenade-setup", "runtime")).toBeNull();
    mocks.open.mockResolvedValueOnce({ canceled: false, filePaths: ["/picked/venv"] }); await call("tapenade-setup", "runtime");
    expect(mocks.request).toHaveBeenLastCalledWith("research_tapenade_register", { path: "/picked/venv" }, 0);
    mocks.open.mockResolvedValueOnce({ canceled: false, filePaths: ["/picked/model.zip"] }); await call("tapenade-setup", "weights");
    expect(mocks.request).toHaveBeenLastCalledWith("research_tapenade_install", { path: "/picked/model.zip" }, 0);
    const request = { source_id: "a".repeat(32), source_sha256: sha, series: 0, selection: { x:0,y:0,z:0,z_stop:40,t:0,c:0,width:416,height:384,level:0 } };
    await expect(call("execute", "tapenade_segment", { ...request, path: "/fake/model.zip" })).rejects.toThrow(/exact native volume/);
    await call("execute", "tapenade_segment", request);
    expect(mocks.request).toHaveBeenCalledWith("research_submit", { project, request, operation:"tapenade_segment", request_key: expect.any(String) });
    expect(mocks.request).toHaveBeenLastCalledWith("research_run", { project, job_id:"c".repeat(32) }, 0);
  });

  it.each([undefined, ...spotiflowIds] as const)("binds Spotiflow preview and adoption to the submitted plane and model %s", async modelId => {
    const project = path.join(root, "Detector.loci-study");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create");
    const binding = { source_id: "a".repeat(32), source_sha256: sha, series: 0, t: 0, c: 0, z: 1, width: 128, height: 64 };
    const id = "c".repeat(32), content = "d".repeat(64);
    const selector = modelId === undefined ? {} : { model_id: modelId };
    const args = modelId === undefined ? [] : [modelId];
    const request = { ...binding, ...selector };
    const selected = modelId ?? SPOTIFLOW_DEFAULT_ID;
    const model = SPOTIFLOW_MODELS[selected];
    const native_receipt = {
      schema: "loci.spotiflow-native/v1", model_id: selected, model_version: model.version, archive_sha256: model.sha256,
      model_files_sha256: { "best.pt": model.weightsSha256 }, parameters: { prob_thresh: model.prob_thresh },
      shape_yx: [64, 128], output_sha256: sha, point_count: 1,
    };
    const preview = { adopted: false, job: { id, state: "succeeded" }, preview_id: id, preview_sha256: content,
      binding, native_receipt, point_count: 1, rows: [{ point_id: 1, y: 12.5, x: 7.25, intensity: 0, probability: 0.68 }] };
    const table = { ...binding, id: sha.slice(0, 32), document_sha256: sha, file_sha256: sha, model: model.version,
      software_version: "0.6.5", point_count: 1, preview_id: id, preview_sha256: content, native_receipt };
    mocks.request.mockImplementation(async (op: string) => op === "research_submit" ? { id } : op === "research_run" ? preview : table);
    await expect(call("execute", "spotiflow_preview", { ...request, csv: "y,x" })).rejects.toThrow(/source plane/);
    await expect(call("execute", "spotiflow_preview", request)).resolves.toEqual({
      preview_id: id, preview_sha256: content, rows: preview.rows, binding, point_count: 1,
      ...(modelId === undefined ? {} : { native_receipt: { model_id: modelId } }),
    });
    expect(mocks.request).toHaveBeenCalledWith("research_submit", { project, operation: "spotiflow_preview", request, request_key: expect.any(String) });
    await expect(call("spotiflow-adopt", binding, id, content, { model: "other" })).rejects.toThrow(/preview/i);
    await expect(call("spotiflow-adopt", binding, id, content, ...args)).resolves.toEqual(table);
    expect(mocks.request).toHaveBeenLastCalledWith("research_spotiflow_adopt",
      { project, binding, preview_id: id, preview_sha256: content, ...selector }, 0);
    await expect(call("spotiflow-adopt", { ...binding, z: 0 }, id, content, ...args)).rejects.toThrow(/reviewed preview/);
    const otherId = selected === SPOTIFLOW_DEFAULT_ID ? "spotiflow-general" : SPOTIFLOW_DEFAULT_ID;
    for (const change of [
      { model_id: otherId }, { model_version: "wrong" }, { archive_sha256: sha }, { shape_yx: [128, 64] },
      { model_files_sha256: { "best.pt": sha } }, { parameters: { prob_thresh: SPOTIFLOW_MODELS[otherId].prob_thresh } },
      { point_count: 2 }, { output_sha256: "invalid" },
    ]) {
      const receipt = { ...native_receipt, ...change };
      mocks.request.mockResolvedValueOnce({ id }).mockResolvedValueOnce({ ...preview, native_receipt: receipt })
        .mockResolvedValueOnce({ ...table, native_receipt: receipt });
      await expect(call("execute", "spotiflow_preview", request)).rejects.toThrow(/preview/);
      await expect(call("spotiflow-adopt", binding, id, content, ...args)).rejects.toThrow(/reviewed preview/);
    }
    mocks.request.mockResolvedValueOnce({ id }).mockResolvedValueOnce({ ...preview, job: { id, state: "cancelled" } });
    await expect(call("execute", "spotiflow_preview", request)).rejects.toThrow(/cancelled/);
    mocks.request.mockResolvedValueOnce({ id: "b".repeat(32) }).mockResolvedValueOnce(preview);
    await expect(call("execute", "spotiflow_preview", request)).rejects.toThrow(/preview/);
  });

  it("rejects unknown Spotiflow selectors and keeps the native runtime picker shared", async () => {
    const modelId = "spotiflow-hybiss";
    const project = path.join(root, "Detector.loci-study");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create");
    mocks.request.mockClear();
    const binding = { source_id: "a".repeat(32), source_sha256: sha, series: 0, t: 0, c: 0, z: 1, width: 64, height: 64 };
    for (const bad of [null, undefined, "__proto__", "constructor", ["spotiflow-general"], { model_id: modelId }, "https://example.org"]) {
      await expect(call("spotiflow-status", bad)).rejects.toThrow(/invalid/i);
      await expect(call("spotiflow-install-weights", bad)).rejects.toThrow(/invalid/i);
      await expect(call("spotiflow-setup", "runtime", bad)).rejects.toThrow(/invalid/i);
      await expect(call("execute", "spotiflow_preview", { ...binding, model_id: bad })).rejects.toThrow(/invalid/i);
      await expect(call("spotiflow-adopt", binding, "a".repeat(32), sha, bad)).rejects.toThrow(/invalid/i);
    }
    for (const step of ["plan", "runtime", "progress", "cancel"]) {
      await expect(call("spotiflow-install-" + step, modelId)).rejects.toThrow(/invalid/i);
    }
    await expect(call("spotiflow-setup", "weights", modelId, "/injected")).rejects.toThrow(/invalid/i);
    await expect(call("spotiflow-install-weights", modelId, "/injected")).rejects.toThrow(/invalid/i);
    await expect(call("plantseg-status", modelId)).rejects.toThrow(/invalid/i);
    await expect(call("tapenade-setup", "weights", modelId)).rejects.toThrow(/setup component/i);
    expect(mocks.open).not.toHaveBeenCalled();
    expect(mocks.request).not.toHaveBeenCalled();

    const flags = { platform_supported: true, runtime_ready: true, model_ready: true, ready: true };
    const shared = { ...flags, ...spotiflowIdentity(), model_ready: false, ready: false };
    const status = { ...flags, ...spotiflowIdentity(modelId) };
    for (const mismatch of [shared, { ...status, archive_sha256: sha }, { ...status, archive_bytes: 0 }, { ...status, model_version: "" }]) {
      mocks.request.mockResolvedValueOnce(mismatch);
      await expect(call("spotiflow-status", modelId)).rejects.toThrow(/setup status/);
    }
    mocks.open.mockResolvedValueOnce({ canceled: false, filePaths: ["/picked/cpu"] })
      .mockResolvedValueOnce({ canceled: false, filePaths: ["/picked/model.zip"] });
    mocks.request.mockResolvedValueOnce(shared).mockResolvedValue({ ...status, path: "/hidden" });
    expect(await call("spotiflow-setup", "runtime", modelId)).toEqual(status);
    expect(mocks.request.mock.calls.slice(-2)).toEqual([
      ["research_spotiflow_register", { path: "/picked/cpu" }, 0],
      ["research_spotiflow_status", { model_id: modelId }, 0],
    ]);
    expect(await call("spotiflow-setup", "weights", modelId)).toEqual(status);
    expect(mocks.request).toHaveBeenLastCalledWith("research_spotiflow_install", {
      path: "/picked/model.zip", model_id: modelId,
    }, 0);
  });

  it("estimates Spotiflow setup without downloading and keeps installation paths and IDs in main", async () => {
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: path.join(root, "Setup.loci-study") }); await call("create");
    const plan = { model_id: "spotiflow-fluo-live", platform_supported: true, download_bytes: 27, required_free_bytes: 95, available_bytes: 104 };
    const status = { ...spotiflowIdentity(), platform_supported: true, runtime_ready: true, model_ready: false, ready: false };
    let finish!: (value: unknown) => void;
    mocks.request.mockImplementation(async (method: string) => {
      if (method === "research_spotiflow_provision_plan") return plan;
      if (method === "research_spotiflow_provision") return new Promise(resolve => { finish = resolve; });
      if (method === "research_spotiflow_provision_cancel") return { cancel_requested: true };
      return status;
    });
    await expect(call("spotiflow-install-plan")).resolves.toMatchObject({ download_bytes: 27 });
    expect(mocks.request).not.toHaveBeenCalledWith("research_spotiflow_provision", expect.anything(), expect.anything());
    await expect(call("spotiflow-install-runtime", "/forged/env")).rejects.toThrow(/invalid/i);
    const active = call("spotiflow-install-runtime");
    await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
    const params = mocks.request.mock.calls.find(([method]) => method === "research_spotiflow_provision")![1];
    expect(params).toEqual({ install_id: expect.stringMatching(/^[a-f0-9]{32}$/) });
    await expect(call("spotiflow-install-weights")).rejects.toThrow(/already running/);
    await expect(call("spotiflow-install-cancel")).resolves.toBe(true);
    expect(mocks.request).toHaveBeenLastCalledWith("research_spotiflow_provision_cancel", params);
    finish(status);
    await expect(active).resolves.toMatchObject({ runtime_ready: true, ready: false });
    await expect(call("spotiflow-install-progress")).resolves.toBeNull();
    await expect(call("spotiflow-setup", "weights", "/forged.zip")).rejects.toThrow(/setup component/);
    mocks.open.mockResolvedValueOnce({ canceled: false, filePaths: ["/picked/official.zip"] });
    await call("spotiflow-setup", "weights");
    expect(mocks.request).toHaveBeenLastCalledWith("research_spotiflow_install", { path: "/picked/official.zip" }, 0);
  });

  it("plans and coordinates shared StarDist runtime installation without accepting renderer paths or IDs", async () => {
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: path.join(root, "StarDistSetup.loci-study") });
    await call("create");
    const plan = {
      model_id: "stardist-tapenade-3d",
      platform_supported: true,
      download_bytes: 432_214_228,
      required_free_bytes: 4_294_967_296,
      available_bytes: 12_000_000_000,
    };
    const runtimeReady = {
      model_id: "stardist-tapenade-3d",
      platform_supported: true,
      runtime_ready: true,
      model_ready: false,
      ready: false,
    };
    let finish!: (value: unknown) => void;
    mocks.request.mockImplementation(async (method: string) => {
      if (method === "research_stardist_provision_plan") return plan;
      if (method === "research_stardist_provision") return new Promise(resolve => { finish = resolve; });
      if (method === "research_stardist_provision_progress") {
        return { state: "running", phase: "download", completed_bytes: 64_000_000, total_bytes: 432_214_228 };
      }
      if (method === "research_stardist_provision_cancel") return { cancel_requested: true };
      return runtimeReady;
    });

    await expect(call("stardist-install-plan")).resolves.toEqual({
      platform_supported: true,
      download_bytes: 432_214_228,
      required_free_bytes: 4_294_967_296,
      available_bytes: 12_000_000_000,
    });
    expect(mocks.request).not.toHaveBeenCalledWith("research_stardist_provision", expect.anything(), expect.anything());
    await expect(call("stardist-install-runtime", "/forged/env")).rejects.toThrow(/invalid/i);
    await expect(call("stardist-install-progress", "a".repeat(32))).rejects.toThrow(/invalid/i);
    await expect(call("stardist-install-cancel", "a".repeat(32))).rejects.toThrow(/invalid/i);

    const active = call("stardist-install-runtime");
    await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
    const params = mocks.request.mock.calls.find(([method]) => method === "research_stardist_provision")![1];
    expect(params).toEqual({ install_id: expect.stringMatching(/^[a-f0-9]{32}$/) });

    // Concurrent managed and offline 2D/3D setup clicks are blocked while the shared runtime is installing.
    await expect(call("stardist-install-runtime")).rejects.toThrow(/already running/);
    await expect(call("stardist-install-tapenade-weights")).rejects.toThrow(/already running/);
    await expect(call("stardist-install-stardist2d-weights")).rejects.toThrow(/already running/);
    await expect(call("tapenade-setup", "runtime")).rejects.toThrow(/active study operation/);
    await expect(call("stardist2d-setup", "runtime")).rejects.toThrow(/active study operation/);
    await expect(call("stardist2d-setup", "download")).rejects.toThrow(/active study operation/);

    await expect(call("stardist-install-progress")).resolves.toEqual({
      state: "running",
      phase: "download",
      completed_bytes: 64_000_000,
      total_bytes: 432_214_228,
    });
    expect(mocks.request).toHaveBeenLastCalledWith("research_stardist_provision_progress", params);

    await expect(call("stardist-install-cancel")).resolves.toBe(true);
    expect(mocks.request).toHaveBeenLastCalledWith("research_stardist_provision_cancel", params);

    finish(runtimeReady);
    await expect(active).resolves.toEqual({
      platform_supported: true,
      runtime_ready: true,
      model_ready: false,
      ready: false,
    });
    await expect(call("stardist-install-progress")).resolves.toBeNull();
  });

  it("installs the pinned InstanSeg archive through the picker and submits both layers as one job", async () => {
    const project = path.join(root, "InstanSeg.loci-study");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create");
    const ready = { runtime_ready: true, model_ready: true, model_present: true, ready: true };
    const identity = { model_id: INSTANSEG_MODEL_ID, artifact_id: INSTANSEG_ARTIFACT_ID, model_version: INSTANSEG_MODEL_VERSION,
      archive_name: INSTANSEG_ARCHIVE, archive_bytes: INSTANSEG_ARCHIVE_BYTES, archive_sha256: INSTANSEG_ARCHIVE_SHA256,
      weights_sha256: INSTANSEG_WEIGHTS_SHA256 };
    mocks.request.mockImplementation(async (op: string) => op === "research_submit" ? { id: "e".repeat(32) } : { ...ready, ...identity });
    expect(await call("instanseg-status")).toEqual(ready);
    await expect(call("instanseg-setup", "weights", "/supplied/by/renderer")).rejects.toThrow(/setup method/);
    mocks.open.mockResolvedValueOnce({ canceled: true });
    expect(await call("instanseg-setup", "weights")).toBeNull();
    mocks.open.mockResolvedValueOnce({ canceled: false, filePaths: ["/picked/fluorescence.zip"] });
    expect(await call("instanseg-setup", "weights")).toEqual(ready);
    expect(mocks.request).toHaveBeenLastCalledWith("research_instanseg_install", { path: "/picked/fluorescence.zip" }, 0);
    const request = { source_id: "a".repeat(32), source_sha256: sha, series: 0, input_channels: [1, 0],
      selection: { x: 3, y: 4, z: 0, t: 0, c: 1, width: 256, height: 256, level: 0 } };
    await expect(call("execute", "instanseg_segment", { ...request, input_channels: [0, 1] })).rejects.toThrow();
    const key = "instanseg-run:12345678-1234-1234-1234-123456789abc";
    await expect(call("execute", "instanseg_segment", request, { request_key: key.replace("instanseg-run", "exploration") })).rejects.toThrow(/task key/);
    await call("execute", "instanseg_segment", request, { request_key: key });
    expect(mocks.request).toHaveBeenCalledWith("research_submit", {
      project, request, operation: "instanseg_segment", request_key: key,
    });
  });

  it("uses native pickers for StarDist 2D setup and submits preview and inference as local tasks", async () => {
    const project = path.join(root, "StarDist2D.loci-study");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create");
    const ready = {
      platform_supported: true,
      ready: true,
      model_ready: true,
      runtime_ready: true,
      runtime_shared: true,
    };
    mocks.request.mockImplementation(async (op: string) =>
      op === "research_submit" ? { id: "e".repeat(32) } : { ...ready, ...starDist2DIdentity(STARDIST2D_DEFAULT_ID) },
    );
    await expect(call("stardist2d-setup", "runtime", "/external/bin")).rejects.toThrow(
      /setup component/,
    );
    mocks.open.mockResolvedValueOnce({ canceled: true });
    expect(await call("stardist2d-setup", "runtime")).toBeNull();
    mocks.open.mockResolvedValueOnce({ canceled: false, filePaths: ["/picked/venv"] });
    await call("stardist2d-setup", "runtime");
    expect(mocks.request).toHaveBeenLastCalledWith(
      "research_stardist2d_register",
      { path: "/picked/venv" },
      0,
    );
    mocks.open.mockResolvedValueOnce({ canceled: false, filePaths: ["/picked/model2d.zip"] });
    await call("stardist2d-setup", "weights");
    expect(mocks.request).toHaveBeenLastCalledWith(
      "research_stardist2d_install",
      { path: "/picked/model2d.zip" },
      0,
    );
    expect(await call("stardist2d-status")).toEqual(ready);
    expect(mocks.request).toHaveBeenLastCalledWith("research_stardist2d_status", {}, 0);
    const request = {
      source_id: "a".repeat(32),
      source_sha256: sha,
      series: 0,
      selection: { x: 0, y: 0, z: 0, t: 0, c: 0, width: 640, height: 512, level: 0 },
      prob_thresh: 0.479071463157368,
      nms_thresh: 0.3,
    };
    await expect(
      call("execute", "stardist2d_segment", { ...request, path: "/fake/model.zip" }),
    ).rejects.toThrow(/exact native 2D plane/);
    const uuid = "12345678-1234-1234-1234-123456789abc";
    const previewKey = `stardist2d-preview:${uuid}`;
    const runKey = `stardist2d-run:${uuid}`;
    await expect(call("execute", "stardist2d_segment", request, { request_key: previewKey })).rejects.toThrow(/task key/);
    for (const [operation, key] of [["stardist2d_preview", previewKey], ["stardist2d_segment", runKey]]) {
      await call("execute", operation, request, { request_key: key });
      expect(mocks.request).toHaveBeenCalledWith("research_submit", { project, request, operation, request_key: key });
      const dsb = { ...request, model_id: "stardist-2d-paper-dsb2018" };
      await call("execute", operation, dsb, { request_key: key });
      expect(mocks.request).toHaveBeenCalledWith("research_submit", { project, request: dsb, operation, request_key: key });
      await expect(call("execute", operation, { ...request, model_id: "constructor" }, { request_key: key }))
        .rejects.toThrow(/exact native 2D plane/);
    }
    expect(mocks.request).toHaveBeenLastCalledWith(
      "research_run",
      { project, job_id: "e".repeat(32) },
      0,
    );
  });

  it("routes the DSB checkpoint independently and refreshes its status after shared runtime registration", async () => {
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: path.join(root, "DSB.loci-study") });
    await call("create");
    const dsb = "stardist-2d-paper-dsb2018";
    const ready = {
      platform_supported: true, runtime_ready: true, runtime_shared: false, model_ready: true, ready: true,
    };
    const status = { ...ready, ...starDist2DIdentity(dsb) };
    const legacy = { ...ready, ...starDist2DIdentity(STARDIST2D_DEFAULT_ID), model_ready: false, ready: false };
    mocks.request.mockClear();
    for (const args of [[null], ["__proto__"], ["https://example.org/model.zip"], [dsb, "extra"]]) {
      await expect(call("stardist2d-status", ...args)).rejects.toThrow(/invalid/i);
      await expect(call("stardist2d-setup", "download", ...args)).rejects.toThrow(/invalid/i);
      await expect(call("stardist2d-setup", "weights", ...args)).rejects.toThrow(/invalid/i);
      await expect(call("stardist-install-stardist2d-weights", ...args)).rejects.toThrow(/invalid/i);
    }
    await expect(call("stardist-install-runtime", dsb)).rejects.toThrow(/invalid/i);
    await expect(call("stardist-install-tapenade-weights", dsb)).rejects.toThrow(/invalid/i);
    expect(mocks.open).not.toHaveBeenCalled();
    expect(mocks.request).not.toHaveBeenCalled();
    mocks.request.mockResolvedValueOnce(legacy).mockResolvedValueOnce(ready);
    await expect(call("stardist2d-status", dsb)).rejects.toThrow(/setup status/);
    await expect(call("stardist2d-status")).rejects.toThrow(/setup identity/);
    mocks.request.mockResolvedValue({ ...status, private_path: "/hidden" });
    expect(await call("stardist2d-status", dsb)).toEqual(status);
    expect(mocks.request).toHaveBeenLastCalledWith("research_stardist2d_status", { model_id: dsb }, 0);
    mocks.open.mockResolvedValueOnce({ canceled: false, filePaths: ["/picked/venv"] });
    mocks.request.mockResolvedValueOnce(legacy);
    expect(await call("stardist2d-setup", "runtime", dsb)).toEqual(status);
    expect(mocks.request.mock.calls.slice(-2)).toEqual([
      ["research_stardist2d_register", { path: "/picked/venv" }, 0],
      ["research_stardist2d_status", { model_id: dsb }, 0],
    ]);
    mocks.open.mockResolvedValueOnce({ canceled: false, filePaths: ["/picked/dsb.zip"] });
    expect(await call("stardist2d-setup", "weights", dsb)).toEqual(status);
    expect(mocks.request).toHaveBeenLastCalledWith("research_stardist2d_install", {
      path: "/picked/dsb.zip", model_id: dsb,
    }, 0);
  });

  it("reserves the active study and passes only the native picker's path for Spotiflow points", async () => {
    const project = path.join(root, "Points.loci-study");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create");
    const binding = { source_id: "a".repeat(32), source_sha256: sha, series: 0, t: 0, c: 1, z: 2, width: 40, height: 30 };
    await expect(call("spotiflow-import", { ...binding, path: "/forged.csv" }, "fluo_live")).rejects.toThrow(/source plane/i);
    await expect(call("spotiflow-import", binding, "fluo_live", "/forged.csv")).rejects.toThrow(/model name/);
    expect(mocks.open).not.toHaveBeenCalled();
    mocks.open.mockResolvedValueOnce({ canceled: true });
    expect(await call("spotiflow-import", binding, "fluo_live")).toBeNull();
    let finish!: (choice: unknown) => void;
    mocks.open.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const pending = call("spotiflow-import", binding, "fluo_live");
    await expect(call("spotiflow-import", binding, "fluo_live")).rejects.toThrow(/active study operation/);
    finish({ canceled: false, filePaths: ["/chosen/actual.csv"] });
    await pending;
    expect(mocks.request).toHaveBeenLastCalledWith("research_spotiflow_import", { project, binding, model: "fluo_live", path: "/chosen/actual.csv" }, 0);
    await expect(call("spotiflow-points", binding, "c".repeat(32), 0, 1001)).rejects.toThrow(/bounded page/);
    await expect(call("spotiflow-counts", binding, "c".repeat(32), "bad", sha, 0, 25)).rejects.toThrow(/mask revision/);
    await call("spotiflow-counts", binding, "c".repeat(32), "d".repeat(32), sha, 25, 25);
    expect(mocks.request).toHaveBeenLastCalledWith("research_spotiflow_counts", { project, binding, id: "c".repeat(32),
      result_id: "d".repeat(32), revision_hash: sha, offset: 25, limit: 25 }, 0);
  });

  it("submits only an explicit pinned Spotiflow 3D job with a bounded selection", async () => {
    const project = path.join(root, "Stack.loci-study");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create");
    const operation = "spotiflow3d_run", id = "3".repeat(32);
    const request_key = "spotiflow3d-run:12345678-1234-1234-1234-123456789abc";
    const request = { source_id: "a".repeat(32), source_sha256: sha, series: 0,
      model_id: "spotiflow-synth-3d", working_bytes: 536870912,
      selection: { z: 2, z_stop: 12, y: 10, x: 5, height: 40, width: 60, t: 1, c: 0, level: 0 } };
    mocks.request.mockImplementation(async method => method === "research_submit" ? { id } : { job: { id } });
    await expect(call("execute", operation, request)).rejects.toThrow(/explicit/);
    for (const extra of [{ path: "/untrusted" }, { model_id: "spotiflow-general" }, { working_bytes: 0 },
      { threshold: 0 }, { selection: { ...request.selection, z_stop: 35, height: 256, width: 256 } }]) {
      await expect(call("execute", operation, { ...request, ...extra }, { request_key })).rejects.toThrow();
    }
    expect(mocks.request.mock.calls.filter(([method]) => method === "research_submit")).toHaveLength(0);
    await expect(call("execute", operation, request, { request_key })).resolves.toEqual({ job: { id } });
    expect(mocks.request).toHaveBeenCalledWith("research_submit", { project, request, operation, request_key });
    expect(mocks.request).toHaveBeenCalledWith("research_run", { project, job_id: id }, 0);
  });

  it("runs a manual OrganoidTracker preview and adopts only the current exact source and crop", async () => {
    const project = path.join(root, "Positions.loci-study");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create");
    const binding = { source_id: "a".repeat(32), source_sha256: sha };
    const selection = { z: 2, z_stop: 12, y: 10, x: 5, height: 40, width: 60, t: 1, c: 0, level: 0 };
    const request = { ...binding, series: 0, selection };
    const source = { id: binding.source_id, sha256: sha, source_kind: "native", metadata: {
      format: "OME-TIFF", axes: "TZYX", selected_series: 0, sample_semantics: "none", channel_dtypes: ["uint16"],
      dimensions: { t: 2, c: 1, z: 16, y: 80, x: 90, s: 1 },
      physical_calibration: { axes: "ZYX", unit: "µm", spacing: [2, 0.32, 0.32] },
      timing: { source: "ome-time-increment", interval_unit: "s", uniform_interval: 60 },
    }};
    const id = "c".repeat(32), content = "d".repeat(64), resultSha = "e".repeat(64);
    const key = "organoid-positions-preview:12345678-1234-1234-1234-123456789abc";
    const data = { ...request, model_id: ORGANOID_POSITIONS_MODEL_ID, checkpoint_sha256: ORGANOID_POSITIONS_CHECKPOINT_SHA256,
      interval_s: 60, spacing_zyx_um: [2, 0.32, 0.32], context_frames: [1, 1], points: [{ x: 6, y: 11, z: 3, raw_value: 0 }] };
    const good = { ...data, image: "data:image/png;base64," + figurePng(60, 40).toString("base64"),
      index: 3, adopted: false, preview_id: id, preview_sha256: content,
      job: { id, operation: ORGANOID_POSITIONS_OPERATION, request_key: key, request: { ...binding, task_request: request },
        owner: null, state: "succeeded", result_ids: [] } };
    const receipt = { ...data, id: resultSha.slice(0, 32), positions_sha256: resultSha };
    mocks.request.mockImplementation(async method => {
      if (method === "research_navigation_snapshot") return { sources: [source] };
      if (method === "research_submit") return { id };
      if (method === "research_run") return good;
      if (method === "research_organoid_positions_adopt" || method === "research_organoid_positions_load") return { positions: receipt };
      if (method === "research_organoid_positions_list") return { sets: [
        { id: receipt.id, positions_sha256: receipt.positions_sha256, selection, point_count: 1 },
      ] };
      return {};
    });
    const run = () => call("execute", ORGANOID_POSITIONS_OPERATION, request, { request_key: key });
    const adopt = (target = request) => call("organoid-positions-adopt", target, id, content);
    await expect(call("execute", ORGANOID_POSITIONS_OPERATION, request)).rejects.toThrow(/explicit/);
    await expect(call("execute", ORGANOID_POSITIONS_OPERATION, { ...request, path: "/untrusted" }, { request_key: key }))
      .rejects.toThrow(/exact OrganoidTracker request/);
    await expect(adopt()).rejects.toThrow(/before saving/);
    await expect(run()).resolves.toMatchObject({ preview_id: id, preview_sha256: content, points: data.points });
    expect(mocks.request).toHaveBeenCalledWith("research_submit", { project, request, operation: ORGANOID_POSITIONS_OPERATION, request_key: key });
    await expect(adopt({ ...request, selection: { ...selection, z: 3 } })).rejects.toThrow(/before saving/);
    await call("organoid-positions-revoke", key);
    await expect(adopt()).rejects.toThrow(/before saving/);
    await run();
    await expect(adopt()).resolves.toEqual(receipt);
    expect(mocks.request).toHaveBeenCalledWith("research_organoid_positions_adopt", {
      project, request, preview_id: id, preview_sha256: content,
    }, 0);
    await expect(adopt()).rejects.toThrow(/before saving/);
    await expect(call("organoid-positions-list", { ...binding, path: "/untrusted" })).rejects.toThrow(/exact/);
    await expect(call("organoid-positions-list", binding)).resolves.toMatchObject([{ id: receipt.id, point_count: 1 }]);
    await expect(call("organoid-positions-load", binding, receipt.id)).resolves.toEqual(receipt);
  });

  it("uses a native file picker for an offline OrganoidTracker install and strips private setup fields", async () => {
    const project = path.join(root, "Positions setup.loci-study");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create");
    const archive = path.join(root, "models_all.zip");
    const result = { code: "ready", ready: true, summary: "Verified",
      model: { artifact_id: ORGANOID_POSITIONS_MODEL_ID, expected_sha256: ORGANOID_POSITIONS_CHECKPOINT_SHA256,
        expected_size_bytes: 96_113_303, present: true, verified: true, managed_path: "/private/no-renderer" },
      runtime: { ready: true, required_version: "2.13.0", installed_version: "2.13.0" } };
    mocks.request.mockResolvedValue(result);
    await expect(call("organoid-positions-setup", "weights", "/invented")).rejects.toThrow(/setup method/);
    expect(mocks.open).not.toHaveBeenCalled();
    mocks.open.mockResolvedValueOnce({ canceled: false, filePaths: [archive] });
    await expect(call("organoid-positions-setup", "weights")).resolves.toMatchObject({ model_ready: true, runtime_ready: true });
    expect(mocks.request).toHaveBeenLastCalledWith("research_organoid_positions_install", { path: archive }, 0);
    const status = await call("organoid-positions-status");
    expect(mocks.request).toHaveBeenLastCalledWith("research_organoid_positions_status", {}, 0);
    expect(JSON.stringify(status)).not.toContain("/private/");
    expect(mocks.message).not.toHaveBeenCalled();
  });

  it("imports OrganoidTracker data only through the native picker for the selected study", async () => {
    const project = path.join(root, "Lineage.loci-study");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create");
    const binding = { id: "a".repeat(32), sha256: sha };
    await expect(call("organoidtracker-import", { ...binding, path: "/forged.aut" }, 0, "synthetic"))
      .rejects.toThrow(/exact study image/);
    await expect(call("organoidtracker-import", binding, 0, "synthetic", "/forged.aut"))
      .rejects.toThrow(/time origin/);
    mocks.open.mockResolvedValueOnce({ canceled: true });
    expect(await call("organoidtracker-import", binding, 0, "synthetic")).toBeNull();
    const chosen = path.join(root, "external.aut");
    mocks.open.mockResolvedValueOnce({ canceled: false, filePaths: [chosen] });
    await call("organoidtracker-import", binding, 7, "unspecified");
    expect(mocks.request).toHaveBeenLastCalledWith("research_organoidtracker_import", {
      project, path: chosen, binding: { source_id: binding.id, source_sha256: sha }, first: 7, origin: "unspecified",
    }, 0);
  });

  it("keeps Zarr grouping on the queued image lane and binds every tile before returning pixels", async () => {
    const project = path.join(root, "Large.loci-study");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create");
    const selections = [0, 512].map(x => ({ x, y: 0, level: 0, z: 0, c: 0, t: 0, width: 512, height: 11 }));
    const group = { source_id: "a".repeat(32), source_sha256: sha, selections,
      channels: [{ channel: 0, low: 0, high: 42, visible: true, gamma: 1, color: "#fefefe" }] };
    const tiles = selections.map((selection, i) => ({
      source_sha256: sha, selection, projection: null, image: "data:image/png;base64," + i,
    }));
    const before = mocks.request.mock.calls.length;
    for (const update of [{ path: "/unsupported" }, { selections: Array(9).fill(selections[0]) },
      { selections: [selections[0], { ...selections[1], t: 1 }] }, { source_sha256: "old" }]) {
      await expect(call("zarr-display-tiles", { ...group, ...update }, "main")).rejects.toThrow(/tiles/);
    }
    await expect(call("zarr-display-tiles", group, " / ")).rejects.toThrow(/lane/);
    expect(mocks.request.mock.calls.length).toBe(before);
    mocks.request.mockResolvedValueOnce({ tiles });
    await expect(call("zarr-display-tiles", group, "main")).resolves.toEqual(tiles.map(tile => tile.image));
    expect(mocks.request).toHaveBeenLastCalledWith("research_zarr_display_tiles", { project, request: group }, 0);
    for (const bad of [[...tiles].reverse(), tiles.slice(0, 1),
      [tiles[0], { ...tiles[1], source_sha256: "changed" }],
      [tiles[0], { ...tiles[1], image: "file:///unexpected" }],
      [tiles[0], { ...tiles[1], projection: "mean" }]]) {
      mocks.request.mockResolvedValueOnce({ tiles: bad });
      await expect(call("zarr-display-tiles", group, "main")).rejects.toThrow(/coordinates/);
    }
  });

  it("reads one exact result page on a separate worker and cancels only its own lease", async () => {
    const project = path.join(root, "Catalog.loci-study");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create");
    const originalWorkers = mocks.clients.length;
    const id = "a".repeat(32), other = "b".repeat(32);
    const q = {
      project_id: id, source_id: null, visibility: "visible", disposition: "all", query: "", limit: 2, cursor: null,
    };
    const empty = { project_id: id, workspace_revision: 0, window: sha, items: [], next_cursor: null };
    const hit = { id: other, revision_hash: sha, source_id: id, source_sha256: sha, kind: "segmentation",
      method_label: "Threshold segmentation", parent_id: null, created_at: "2026-11-17T00:00:00+00:00", disposition: "pending" };
    const full = { ...empty, items: [hit] };
    await expect(call("result-search", id, { ...q, path: "/wrong" })).rejects.toThrow(/valid result search/);
    await expect(call("result-search", id, { ...q, limit: 51 })).rejects.toThrow(/valid result search/);
    await expect(call("result-search", id, q, 1)).rejects.toThrow(/arguments/);
    expect(mocks.clients).toHaveLength(originalWorkers);
    let finish!: (value: unknown) => void;
    let marker = "";
    mocks.request.mockImplementationOnce((method: string, params: Record<string, unknown>) => {
      expect(method).toBe("research_result_search");
      marker = String(params._cancel_marker);
      expect(params).toEqual({ project, request:q, _cancel_marker:marker });
      return new Promise(resolve => { finish = resolve; });
    });
    const pending = call("result-search", id, q);
    await vi.waitFor(() => expect(marker).toBeTruthy());
    expect(mocks.clients).toHaveLength(originalWorkers + 1);
    expect(mocks.clients.at(-1)?.request).toHaveBeenCalledTimes(1);
    await call("result-search-cancel", other);
    expect((await fs.stat(marker)).isDirectory()).toBe(true);
    await call("result-search-cancel", id);
    await expect(fs.stat(marker)).rejects.toMatchObject({ code: "ENOENT" });
    finish(full);
    await expect(pending).rejects.toThrow(/canceled/);
    mocks.request.mockResolvedValueOnce(full);
    await expect(call("result-search", other, q)).resolves.toEqual(full);
    for (const invalid of [
      { ...full, project_id: other }, { ...full, items: [{ ...hit, path: "/wrong" }] },
      { ...full, items: [hit, hit] }, { ...full, items: [{ ...hit, revision_hash: "bad" }] },
      { ...full, next_cursor: { before: other, scope:sha, window:sha } },
    ]) {
      mocks.request.mockResolvedValueOnce(invalid);
      await expect(call("result-search", other, q)).rejects.toThrow(/incomplete page/);
    }
  });

  it("binds manual lineage review to the active graph and confirms exact edits and audit receipts", async () => {
    const project = path.join(root, "History.loci-study");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create");
    const source = { id: "b".repeat(32), sha256: sha, name: "cells.ome.tif", metadata: {} };
    const binding = { source_id: source.id, source_sha256: source.sha256,
      graph_id: "c".repeat(32), graph_sha256: "c".repeat(64) };
    const tip = { revision: 0, history_sha256: "d".repeat(64) };
    const action = { request_id: "e".repeat(32), review_ms: 0, edit: { op: "accept", from: 0, to: 1 } };
    const initial = { ...binding, ...tip, schema: "loci.lineage-review/v1", events: [],
      active: [], redo: [], edges: [[0,1,0,null]], accepted: [], gaps: [], divisions: [] };
    const next = { ...initial, revision: 1, history_sha256: "f".repeat(64),
      events: [{ ...action, before: tip.history_sha256, recorded_at: "2026-12-14T07:50:42+00:00" }],
      active: [0], accepted: [[0,1]] };
    const receipt = { sha256: sha, bytes: 2048, history_sha256: tip.history_sha256 };
    let read: unknown = initial, updated: unknown = next, audit: unknown = receipt;
    let linked = true;
    mocks.request.mockImplementation(async (method: string) => {
      if (method === "research_navigation_snapshot") return nativeSnapshot(linked ? [source] : []);
      if (method === "research_lineage_review") return read;
      if (method === "research_lineage_append") return updated;
      if (method === "research_execute") return {};
      if (method === "research_lineage_export") return audit;
      throw new Error("Unexpected request " + method);
    });
    await expect(call("lineage-review", binding)).resolves.toEqual(initial);
    await expect(call("lineage-review", { ...binding, graph_id: source.id })).rejects.toThrow(/exact saved graph/);
    await expect(call("lineage-review", binding, "extra")).rejects.toThrow(/arguments/);
    read = { ...initial, private_path: "/private/image.tif" };
    await expect(call("lineage-review", binding)).rejects.toThrow(/invalid or mismatched/);
    read = { ...initial, edges: [[0, 1, null, Number.POSITIVE_INFINITY]] };
    await expect(call("lineage-review", binding)).rejects.toThrow(/invalid or mismatched/);
    read = { ...initial, graph_sha256: sha };
    await expect(call("lineage-review", binding)).rejects.toThrow(/invalid or mismatched/);
    await expect(call("lineage-append", binding, { ...tip, revision: -1 }, action)).rejects.toThrow(/revision/);
    await expect(call("lineage-append", binding, tip, { ...action, review_ms: false })).rejects.toThrow(/valid lineage/);
    for (const edit of [
      { op: "link", from: true, to: 3 }, { op: "break", from: 2, to: 2 },
      { op: "division", parent: 0, daughters: [2,2] }, { op: "division", parent: 0, daughters: [0,1] },
      { op: "reroute", from: 1, to: 2, new_from: 1, new_to: 50000 },
      { op: "redo", hidden: true }, { op: "arbitrary" },
    ]) {
      await expect(call("lineage-append", binding, tip, { ...action, edit })).rejects.toThrow(/valid lineage/);
    }
    expect(mocks.request.mock.calls.filter(([m]) => m === "research_lineage_append")).toHaveLength(0);
    // A keyboard jump may still be painting the selected plane and autosaving
    // its exact view when the reviewer immediately accepts the link.
    let finishAppend!: (reply: unknown) => void;
    updated = new Promise(resolve => { finishAppend = resolve; });
    const publishing = call("lineage-append", binding, tip, action);
    await vi.waitFor(() => expect(mocks.request).toHaveBeenCalledWith(
      "research_lineage_append", { project, binding, expected: tip, action }, 0,
    ));
    try {
      const exactView = { source_id: source.id, source_sha256: source.sha256 };
      await call("execute", "viewer_tile", { source_id: source.id });
      await call("execute", "save_source_view", exactView);
      await expect(call("execute", "save_source_view", { ...exactView, source_sha256: "1".repeat(64) }))
        .rejects.toThrow("finish opening");
      await expect(call("execute", "viewer_tile", { source_id: "1".repeat(32) })).rejects.toThrow("finish opening");
      await expect(call("execute", "classical_run", exactView)).rejects.toThrow("finish opening");
      await expect(call("open")).rejects.toThrow("active study operation");
    } finally {
      finishAppend(next);
    }
    await expect(publishing).resolves.toEqual(next);
    expect(mocks.request).toHaveBeenCalledWith("research_lineage_append", { project, binding, expected: tip, action }, 0);
    updated = { ...next, events: [{ ...next.events[0], request_id: "9".repeat(32) }] };
    await expect(call("lineage-append", binding, tip, action)).rejects.toThrow(/whether the lineage action/);
    updated = { ...next, events: [{ ...next.events[0], edit: { ...action.edit, op: "break" } }] };
    await expect(call("lineage-append", binding, tip, action)).rejects.toThrow(/whether the lineage action/);
    await expect(call("lineage-export", binding, tip, "/forged.json")).rejects.toThrow(/arguments/);
    mocks.save.mockResolvedValueOnce({ canceled:true });
    await expect(call("lineage-export", binding, tip)).resolves.toBeNull();
    const destination = path.join(root,"private-audit.json");
    mocks.save.mockResolvedValueOnce({ canceled:false, filePath:destination });
    await expect(call("lineage-export", binding, tip)).resolves.toEqual(receipt);
    expect(mocks.request).toHaveBeenCalledWith("research_lineage_export", { project, binding, expected:tip, destination }, 0);
    mocks.save.mockResolvedValueOnce({ canceled:false, filePath:destination });
    audit = { ...receipt, history_sha256: sha };
    await expect(call("lineage-export", binding, tip)).rejects.toThrow(/export receipt/);
    mocks.save.mockImplementationOnce(async () => {
      linked = false;
      return { canceled:false, filePath:destination };
    });
    await expect(call("lineage-export", binding, tip)).rejects.toThrow(/no longer open and linked/);
    expect(mocks.request.mock.calls.filter(([m]) => m === "research_lineage_export")).toHaveLength(2);
    await expect(call("lineage-append", binding, tip, action)).rejects.toThrow(/no longer open and linked/);
  });

  it("binds the spatial relink folder to a private, single-use plan and study epoch", async () => {
    const project = path.join(root, "Recovery.loci-study");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create");
    const id = "b".repeat(32);
    const source_id = "c".repeat(32);
    const folder = path.join(root, "private-acquisition");
    const roles = { histology: "matched", matrix: "matched", scalefactors: "matched", positions: "matched" };

    await expect(call("cytassist-relink-preview", { id, root: folder })).rejects.toThrow(/registered spatial section/);
    await expect(call("cytassist-relink-preview", id, folder)).rejects.toThrow(/only the spatial relink selection/);
    await expect(call("cytassist-relink-apply", sha)).rejects.toThrow(/preview the acquisition folder again/i);
    expect(mocks.open).not.toHaveBeenCalled();

    const select = () => mocks.open.mockResolvedValueOnce({ canceled: false, filePaths: [folder] });
    mocks.open.mockResolvedValueOnce({ canceled: true, filePaths: [] });
    await expect(call("cytassist-relink-preview", id)).resolves.toBeNull();
    select();
    mocks.request.mockResolvedValueOnce({ id, roles: { ...roles, matrix: "changed" }, plan: null });
    await expect(call("cytassist-relink-preview", id)).resolves.toEqual({
      id, roles: { ...roles, matrix: "changed" }, token: null,
    });
    const preview = async () => {
      select();
      mocks.request.mockResolvedValueOnce({ id, roles: { ...roles, path: folder }, plan: sha, root: folder });
      const result = await call("cytassist-relink-preview", id) as { token: string };
      expect(mocks.request).toHaveBeenLastCalledWith("research_cytassist_relink_preview", { project, id, root: folder }, 0);
      expect(result).toEqual({ id, roles, token: expect.any(String) });
      expect(result.token).not.toBe(sha);
      return result.token;
    };
    const first = await preview();
    await expect(call("cytassist-relink-apply", first, folder)).rejects.toThrow(/only the spatial relink selection/);
    mocks.request.mockResolvedValueOnce({ id, source_id, path: folder });
    await expect(call("cytassist-relink-apply", first)).resolves.toEqual({ id, source_id });
    expect(mocks.request).toHaveBeenLastCalledWith("research_cytassist_relink_apply", {
      project, id, root: folder, plan: sha,
    }, 0);
    await expect(call("cytassist-relink-apply", first)).rejects.toThrow(/preview the acquisition folder again/i);

    const stale = await preview();
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: path.join(root, "Other.loci-study") });
    await call("create");
    await expect(call("cytassist-relink-apply", stale)).rejects.toThrow(/preview the acquisition folder again/i);
  });

  it("imports and queries 10x CytAssist Space Ranger 2 sections strictly through trusted main dialogs and validates study/source identity", async () => {
    const project = path.join(root, "CytAssist.loci-study");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create");

    const sourceId = "a".repeat(32);
    const pngSnapshot = {
      project: { title: "CytAssist" },
      sources: [
        {
          id: sourceId,
          name: "tissue_hires_image.png",
          sha256: sha,
          source_kind: "native",
          metadata: { format: "PNG", dimensions: { x: 2000, y: 1920, z: 1, t: 1, c: 3 } },
        },
      ],
      results: [], samples: [], recipes: [], displays: [], selections: [], jobs: [], operations: {},
    };
    const validRequest = {
      source_id: sourceId,
      source_sha256: sha,
      library_id: "CytAssist_FFPE_Mouse_Brain_Rep1",
      section_id: "A1",
      sample_id: "Mouse_Brain_1",
      space_ranger_version: "2.0.0",
    };

    // Forged paths or extra arguments from renderer are rejected before dialogs.
    await expect(
      call("cytassist-import", { ...validRequest, matrix_path: "/forged.h5" }),
    ).rejects.toThrow(/only the image identity/i);
    await expect(
      call("cytassist-import", validRequest, "/forged.h5"),
    ).rejects.toThrow(/only the image identity/i);
    expect(mocks.open).not.toHaveBeenCalled();

    // Non-PNG source is refused before opening native dialogs.
    mocks.request.mockResolvedValueOnce({
      ...pngSnapshot,
      sources: [{ ...pngSnapshot.sources[0], metadata: { format: "OME-TIFF" } }],
    });
    await expect(call("cytassist-import", validRequest)).rejects.toThrow(/native hires H&E PNG/i);
    expect(mocks.open).not.toHaveBeenCalled();

    // Prepare real minimal spatial folder + HDF5 matrix on disk.
    const spatialDir = path.join(root, "section-1", "spatial");
    await fs.mkdir(spatialDir, { recursive: true });
    const positionsFile = path.join(spatialDir, "tissue_positions.csv");
    const scalefactorsFile = path.join(spatialDir, "scalefactors_json.json");
    const matrixFile = path.join(root, "section-1", "filtered_feature_bc_matrix.h5");
    await fs.writeFile(positionsFile, "barcode,in_tissue,array_row,array_col,pxl_row_in_fullres,pxl_col_in_fullres\nBC-1,1,0,0,100,200\n");
    await fs.writeFile(scalefactorsFile, JSON.stringify({ tissue_hires_scalef: 0.1, spot_diameter_fullres: 150 }));
    await fs.writeFile(matrixFile, Buffer.from([0x89, 0x48, 0x44, 0x46, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]));

    // A camera autosave or tile that arrives during the native picker must
    // still complete for this image. The picker keeps its study reservation.
    mocks.request.mockResolvedValueOnce(pngSnapshot);
    let closeFolder!: (result: unknown) => void;
    const pickerOpened = new Promise<void>(opened => {
      mocks.open.mockImplementationOnce(() => new Promise(resolve => {
        closeFolder = resolve;
        opened();
      }));
    });
    const picking = call("cytassist-import", validRequest);
    await pickerOpened;
    const viewRequest = { source_id: sourceId, source_sha256: sha, expected_revision: 0, state: {} };
    const read = { source_id: sourceId };
    await call("execute", "source_view", read);
    expect(mocks.request).toHaveBeenCalledWith("research_execute", { project, operation: "source_view", request: read });
    await call("execute", "viewer_tile", read);
    expect(mocks.request).toHaveBeenCalledWith("research_execute", { project, operation: "viewer_tile", request: read }, 0);
    await call("execute", "save_source_view", viewRequest);
    expect(mocks.request).toHaveBeenCalledWith("research_execute", { project, operation: "save_source_view", request: viewRequest });
    await expect(call("execute", "save_source_view", { ...viewRequest, source_sha256: "b".repeat(64) })).rejects.toThrow("finish opening");
    await expect(call("execute", "viewer_tile", { source_id: "c".repeat(32) })).rejects.toThrow("finish opening");
    await expect(call("execute", "classical_run", { source_id: sourceId })).rejects.toThrow("finish opening");
    await expect(call("open")).rejects.toThrow("active study operation");
    closeFolder({ canceled: true });
    expect(await picking).toBeNull();

    // Exporting immediately after reopening can overlap the first tile and view save.
    mocks.request.mockResolvedValueOnce(pngSnapshot);
    let closeExport!: (result: unknown) => void;
    const exportOpened = new Promise<void>(opened => {
      mocks.save.mockImplementationOnce(() => new Promise(resolve => {
        closeExport = resolve;
        opened();
      }));
    });
    const exporting = call("cytassist-region-export", {
      id: "sec-1", source_id: sourceId, source_sha256: sha, feature_id: "Gad1",
      annotation_id: "f".repeat(32), annotation_revision: 1,
      region_sha256: "c".repeat(64), count_sha256: "d".repeat(64),
    });
    await exportOpened;
    await call("execute", "viewer_tile", read);
    expect(mocks.request).toHaveBeenLastCalledWith("research_execute", { project, operation: "viewer_tile", request: read }, 0);
    await call("execute", "save_source_view", viewRequest);
    await expect(call("execute", "save_source_view", { ...viewRequest, source_sha256: "b".repeat(64) })).rejects.toThrow("finish opening");
    await expect(call("execute", "viewer_tile", { source_id: "c".repeat(32) })).rejects.toThrow("finish opening");
    await expect(call("execute", "classical_run", read)).rejects.toThrow("finish opening");
    await expect(call("open")).rejects.toThrow("active study operation");
    closeExport({ canceled: true });
    expect(await exporting).toBeNull();

    // Cancel at H5 matrix dialog returns null cleanly.
    mocks.request.mockResolvedValueOnce(pngSnapshot);
    mocks.open
      .mockResolvedValueOnce({ canceled: false, filePaths: [spatialDir] })
      .mockResolvedValueOnce({ canceled: true });
    expect(await call("cytassist-import", validRequest)).toBeNull();

    // Happy import passes resolved canonical paths to engine and strips any path fields from renderer result.
    const engineSection = {
      id: "sec-1",
      library_id: "CytAssist_FFPE_Mouse_Brain_Rep1",
      section_id: "A1",
      sample_id: "Mouse_Brain_1",
      space_ranger_version: "2.0.0",
      source_id: sourceId,
      source_sha256: sha,
      in_tissue_count: 2310,
      position_count: 4992,
      feature_count: 19465,
      hires_scale: 0.1,
      spot_diameter_hires_px: 15,
      width: 2000,
      height: 1920,
      matrix_path: matrixFile,
    };
    mocks.request
      .mockResolvedValueOnce(pngSnapshot)
      .mockResolvedValueOnce(pngSnapshot)
      .mockResolvedValueOnce({ section: engineSection });
    mocks.open
      .mockResolvedValueOnce({ canceled: false, filePaths: [spatialDir] })
      .mockResolvedValueOnce({ canceled: false, filePaths: [matrixFile] });

    const imported = await call("cytassist-import", validRequest) as Record<string, unknown>;
    expect(imported.id).toBe("sec-1");
    expect("matrix_path" in imported).toBe(false);
    expect(mocks.request).toHaveBeenLastCalledWith("research_cytassist_import", {
      project,
      source_id: sourceId,
      library_id: "CytAssist_FFPE_Mouse_Brain_Rep1",
      section_id: "A1",
      sample_id: "Mouse_Brain_1",
      space_ranger_version: "2.0.0",
      matrix_path: await fs.realpath(matrixFile),
      positions_path: await fs.realpath(positionsFile),
      scalefactors_path: await fs.realpath(scalefactorsFile),
      _cancel_marker: expect.any(String),
    }, 0);

    let recordLease!: (marker: string) => void;
    let cancelInWorker!: (reason: Error) => void;
    const importLease = new Promise<string>(resolve => { recordLease = resolve; });
    mocks.request.mockResolvedValueOnce(pngSnapshot).mockResolvedValueOnce(pngSnapshot)
      .mockImplementationOnce((_method, params) => {
        recordLease(params._cancel_marker);
        return new Promise((_resolve, reject) => { cancelInWorker = reject; });
      });
    mocks.open
      .mockResolvedValueOnce({ canceled: false, filePaths: [spatialDir] })
      .mockResolvedValueOnce({ canceled: false, filePaths: [matrixFile] });
    const cancellingImport = call("cytassist-import", validRequest);
    const marker = await importLease;
    expect((await fs.stat(marker)).isDirectory()).toBe(true);
    await call("cytassist-cancel-import");
    await expect(fs.stat(marker)).rejects.toMatchObject({ code: "ENOENT" });
    cancelInWorker(new Error("CytAssist operation canceled."));
    await expect(cancellingImport).resolves.toBeNull();

    // Stale study change during an async read rejects rather than returning another study's data.
    let resolveList!: (value: unknown) => void;
    mocks.request.mockImplementationOnce(() => new Promise((resolve) => { resolveList = resolve; }));
    const staleList = call("cytassist-list");
    const otherProject = path.join(root, "Other.loci-study");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: otherProject });
    await call("create");
    resolveList({ sections: [engineSection] });
    await expect(staleList).rejects.toThrow(/active study changed/i);

    // Search, gene page, and lookup forward exact parameters and reject invalid limits.
    await expect(
      call("cytassist-gene", { id: "sec-1", feature_id: "ENSMUSG00000070570", offset: 0, limit: 1001 }),
    ).rejects.toThrow(/1 and 1000/);

    mocks.request.mockResolvedValueOnce({ features: [{ feature_id: "ENSMUSG00000070570", symbol: "Hpca" }] });
    expect(await call("cytassist-search", { id: "sec-1", query: "Hpca", limit: 25 })).toEqual([
      { feature_id: "ENSMUSG00000070570", symbol: "Hpca" },
    ]);

    const lookup = { id: "sec-1", feature_id: "ENSMUSG00000070570", state: "measured", umi: 0, barcode: "BC-1" };
    mocks.request.mockResolvedValueOnce(lookup);
    expect(await call("cytassist-lookup", { id: "sec-1", feature_id: "ENSMUSG00000070570", barcode: "BC-1" })).toEqual({
      state: "measured",
      umi: 0,
      barcode: "BC-1",
      feature_id: lookup.feature_id,
    });
    for (const other of [{ id: "sec-2" }, { feature_id: "other" }, { barcode: "BC-2" }]) {
      mocks.request.mockResolvedValueOnce({ ...lookup, ...other });
      await expect(call("cytassist-lookup", { id: "sec-1", feature_id: lookup.feature_id, barcode: "BC-1" }))
        .rejects.toThrow(/different section, feature or spot/i);
    }
    mocks.request.mockResolvedValueOnce({ id: "sec-2", feature_id: lookup.feature_id });
    await expect(call("cytassist-gene", { id: "sec-1", feature_id: lookup.feature_id, offset: 0, limit: 3 }))
      .rejects.toThrow(/different section/i);
  });

  it("revokes a running CytAssist gene lease and drops intermediate queued pages", async () => {
    const project = path.join(root, "Spatial switches.loci-study");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create");
    const firstScope = { lane: "active", id: "a".repeat(36) };
    let startRead!: (marker: string) => void;
    let finishRead!: (value: unknown) => void;
    const started = new Promise<string>(resolve => { startRead = resolve; });
    mocks.request.mockImplementationOnce((_method, params) => {
      startRead(params._cancel_marker);
      return new Promise(resolve => { finishRead = resolve; });
    });
    const request = { id: "sec-1", offset: 0, limit: 1000 };
    const first = expect(call("cytassist-gene", { ...request, feature_id: "initial" }, firstScope))
      .rejects.toThrow(/canceled/i);
    const marker = await started;
    expect((await fs.stat(marker)).isDirectory()).toBe(true);
    const second = expect(call("cytassist-gene", { ...request, feature_id: "intermediate" }, {
      lane: "active", id: "b".repeat(36),
    })).rejects.toThrow(/superseded/i);
    const latestScope = { lane: "active", id: "c".repeat(36) };
    const latest = call("cytassist-gene", { ...request, feature_id: "latest" }, latestScope);
    await call("cytassist-cancel-gene", firstScope);
    await expect(fs.stat(marker)).rejects.toMatchObject({ code: "ENOENT" });
    // The stale result arrives after cancellation. It must not be forwarded.
    mocks.request.mockResolvedValueOnce({
      id: request.id, feature_id: "latest", state: "missing_feature", rows: [], total: 0,
    });
    finishRead({ id: request.id, feature_id: "initial", state: "missing_feature", rows: [], total: 0 });
    await Promise.all([first, second]);
    await expect(latest).resolves.toMatchObject({ feature_id: "latest", state: "missing_feature" });
    const reads = mocks.request.mock.calls.filter(([method]) => method === "research_cytassist_gene");
    expect(reads.map(([, params]) => params.feature_id)).toEqual(["initial", "latest"]);
  });

  it("binds a saved CytAssist view to the current study and exact acknowledged revision", async () => {
    const project = path.join(root, "Spatial view.loci-study");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create");
    const view = {
      active: { id: "a".repeat(32), source_id: "b".repeat(32), source_sha256: sha },
      comparison: null, feature_id: "Slc17a7", barcode: "BC-1", opacity: 0,
      color_transform: "linear", scale_scope: "section", show_excluded: true, show_overlay: false,
    };
    const request = { view, expected_revision: 0 };
    mocks.request.mockResolvedValueOnce({ revision: 0, view: null });
    await expect(call("cytassist-get-view")).resolves.toEqual({ revision: 0, view: null });
    mocks.request.mockResolvedValueOnce({ revision: 1, view });
    await expect(call("cytassist-save-view", request)).resolves.toEqual({ revision: 1, view });
    expect(mocks.request).toHaveBeenLastCalledWith("research_cytassist_save_view", { project, ...request }, 0);
    for (const changed of [{ revision: 2, view }, { revision: 1, view: { ...view, barcode: "BC-2" } }]) {
      mocks.request.mockResolvedValueOnce(changed);
      await expect(call("cytassist-save-view", request)).rejects.toThrow(/does not match/i);
    }
    await expect(call("cytassist-save-view", { ...request, project })).rejects.toThrow(/invalid/i);
    await expect(call("cytassist-save-view", { ...request, view: { ...view, raw_counts: [42] } })).rejects.toThrow(/invalid/i);
  });

  it("binds virtual staining to the native output picker and rejects renderer path arguments", async () => {
    const project = path.join(root, "Phase.loci-study");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create");
    const request = { source_id: "a".repeat(32), source_sha256: sha, timepoint: 0, channel: 1, phase_confirmed: true };
    await expect(call("virtual-stain", { ...request, checkpoint: "/from-renderer" })).rejects.toThrow(/Confirm/);
    await expect(call("virtual-stain", { ...request, phase_confirmed: false })).rejects.toThrow(/Confirm/);
    if (process.platform === "win32" && process.arch !== "x64") {
      expect(await call("dynacell-status")).toBe("unsupported");
      await expect(call("virtual-stain", request)).rejects.toThrow(/atomic directory publication/);
      expect(mocks.request.mock.calls.some(([method]) => method === "research_virtual_stain")).toBe(false);
      return;
    }
    expect(await call("dynacell-status")).toBe("missing");
    const directory = path.join(await fs.realpath(root), "dynacell-ipsc-nucleus");
    await fs.mkdir(directory, { mode: 0o700 });
    const checkpoint = path.join(directory, "nucleus.ckpt");
    await fs.writeFile(checkpoint, "");
    await fs.truncate(checkpoint, DYNACELL_NUCLEUS.sizeBytes);
    mocks.save.mockResolvedValueOnce({ canceled: true });
    expect(await call("virtual-stain", request)).toBeNull();
    expect(mocks.request.mock.calls.some(([method]) => method === "research_virtual_stain")).toBe(false);
    const destination = path.join(root, "Derived");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: destination });
    await call("virtual-stain", request);
    expect(mocks.request).toHaveBeenCalledWith("research_virtual_stain", { project, checkpoint, request, destination }, 0);
  });

  it("binds MindGrab to a registered study source and both native choices", async () => {
    const project = path.join(root, "structural.loci-study");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create");
    const source = { id: "c".repeat(32), sha256: sha, name: "Head MRI", source_kind: "medical",
      metadata: { format: "nifti", shape: [8, 9, 10], geometry: { axes: "ZYX", unit: "mm", frame: "LPS",
      affine: [[-1,0,0,4],[0,1,0,5],[0,0,2,6],[0,0,0,1]] } } };
    const selection = { project_id: "d".repeat(32), source_id: source.id, source_sha256: sha, confirmed_structural_head_mri: true };
    const snapshot = { project: { project_id: selection.project_id }, sources: [source] };
    const result = { source_id: source.id, source_sha256: sha, mask_sha256: "e".repeat(64), stripped_sha256: "f".repeat(64),
      voxel_count: 720, brain_voxels: 123, volume_mm3: 246, shape_zyx: [8, 9, 10], model: "MindGrab", version: "1.1.3" };
    await expect(call("mindgrab-extract", { ...selection, runtime_archive: "/renderer/choice" })).rejects.toThrow(/Confirm/);
    await expect(call("mindgrab-extract", { ...selection, confirmed_structural_head_mri: false })).rejects.toThrow(/Confirm/);
    if (!(process.platform === "darwin" && process.arch === "arm64") &&
        !(process.platform === "win32" && process.arch === "x64")) {
      await expect(call("mindgrab-extract", selection)).rejects.toThrow(/Apple silicon/);
      return;
    }
    mocks.request.mockResolvedValueOnce(snapshot);
    await expect(call("mindgrab-extract", { ...selection, project_id: "1".repeat(32) })).rejects.toThrow(/current study/);
    expect(mocks.open).not.toHaveBeenCalled();
    mocks.request.mockResolvedValueOnce(snapshot);
    mocks.open.mockResolvedValueOnce({ canceled: true, filePaths: [] });
    expect(await call("mindgrab-extract", selection)).toBeNull();
    const windows = process.platform === "win32";
    expect(mocks.open).toHaveBeenLastCalledWith(expect.objectContaining({
      title: `Choose the BrainChop Core 1.1.3 ${windows ? "Windows x64" : "Apple silicon"} archive`,
      filters: [expect.objectContaining({ extensions: [windows ? "zip" : "gz"] })],
    }));
    const archive = path.join(root, windows ? "release.zip" : "release.tar.gz"), destination = path.join(root, "result");
    mocks.open.mockResolvedValue({ canceled: false, filePaths: [archive] });
    mocks.save.mockResolvedValueOnce({ canceled: true });
    mocks.request.mockResolvedValueOnce(snapshot);
    expect(await call("mindgrab-extract", selection)).toBeNull();
    const choose = () => mocks.save.mockResolvedValueOnce({ canceled: false, filePath: destination });
    choose();
    mocks.request.mockResolvedValueOnce(snapshot).mockResolvedValueOnce(result);
    expect(await call("mindgrab-extract", selection)).toEqual(result);
    expect(mocks.request).toHaveBeenCalledWith("research_mindgrab_extract", { project, source_id: source.id,
      source_sha256: sha, runtime_archive: archive, destination }, 0);
    choose();
    mocks.request.mockResolvedValueOnce(snapshot).mockResolvedValueOnce({ ...result, private_path: archive });
    await expect(call("mindgrab-extract", selection)).rejects.toThrow(/receipt/);
    choose();
    let finish!: (v: unknown) => void;
    const inFlight = new Promise(resolve => { finish = resolve; });
    let started!: () => void;
    const dispatched = new Promise<void>(resolve => { started = resolve; });
    mocks.request.mockResolvedValueOnce(snapshot).mockImplementationOnce(() => { started(); return inFlight; });
    const run = call("mindgrab-extract", selection);
    await dispatched;
    await expect(call("new-session")).rejects.toThrow(/active study operation/);
    const quit = bridge.dispose();
    expect(mocks.clients[0].dispose).not.toHaveBeenCalled();
    finish(result);
    expect(await run).toBeNull();
    await quit;
    expect(mocks.clients[0].dispose).toHaveBeenCalledOnce();
    mocks.open.mockReset();
  });

  it("uses the fixed nuclei package, reserves the current study through qualification, and drains on quit", async () => {
    const project = path.join(root, "Fluorescence.loci-study");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create");
    const directory = path.join(root, "private-model");
    mocks.prepareNuclei.mockImplementationOnce((_root, _signal, adopt) => adopt(directory));
    let finish!: (value: unknown) => void;
    const qualification = new Promise((resolve) => { finish = resolve; });
    mocks.clients[0].request.mockImplementationOnce(() => qualification);
    const install = call("install-nuclei-model", NUCLEI_MODEL_INSTALL.workingBytes);
    expect(mocks.clients[0].request).toHaveBeenCalledWith("research_import_model", {
      project, path: directory, working_bytes: NUCLEI_MODEL_INSTALL.workingBytes,
      expected_package_sha256: NUCLEI_MODEL_INSTALL.packageSha256,
    }, 0);
    expect(await call("cancel-nuclei-model-install")).toBe(false);
    await expect(call("new-session")).rejects.toThrow("active study operation");
    const quit = bridge.dispose();
    expect(mocks.clients[0].dispose).not.toHaveBeenCalled();
    finish({ model_id: "qualified" });
    await expect(install).resolves.toEqual({ model_id: "qualified" });
    await quit;
    expect(mocks.clients[0].dispose).toHaveBeenCalledOnce();
  });

  it.each(["cancel", "change study"])("does not adopt a late package after %s", async (action) => {
    const project = path.join(root, "Original.loci-study");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create");
    let release!: () => void;
    const network = new Promise<void>((resolve) => { release = resolve; });
    let activeSignal: AbortSignal | undefined;
    mocks.prepareNuclei.mockImplementationOnce(async (_root, signal, adopt) => {
      activeSignal = signal;
      await network;
      return adopt(path.join(root, "late-package"));
    });
    const install = call("install-nuclei-model", NUCLEI_MODEL_INSTALL.workingBytes);
    await expect(call("install-nuclei-model", NUCLEI_MODEL_INSTALL.workingBytes)).rejects.toThrow("active");
    if (action === "cancel") expect(await call("cancel-nuclei-model-install")).toBe(true);
    else await call("new-session");
    expect(activeSignal?.aborted).toBe(true);
    release();
    await expect(install).rejects.toThrow("cancelled");
    expect(mocks.request.mock.calls.some(([method]) => method === "research_import_model")).toBe(false);
  });

  it("rejects renderer-supplied model paths, identities and invalid budgets before networking", async () => {
    for (const args of [[NaN], [1], [2 ** 35], [NUCLEI_MODEL_INSTALL.workingBytes, "another-package"]]) {
      await expect(call("install-nuclei-model", ...args)).rejects.toThrow("budget");
    }
    await expect(call("cancel-nuclei-model-install", "another-project")).rejects.toThrow("override");
    expect(mocks.prepareNuclei).not.toHaveBeenCalled();
  });

  it("imports tissue files only from the two native pickers and exposes no file paths", async () => {
    const project = path.join(root, "Tissue.loci-study");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project }); await call("create");
    const weights = path.join(root, "weights.pth"), receipt = path.join(root, "receipt.json");
    mocks.open.mockResolvedValueOnce({ canceled: false, filePaths: [weights] }).mockResolvedValueOnce({ canceled: false, filePaths: [receipt] });
    const catalogue = { profiles: [{ profile: { id: "puma-tissue-cpu" }, store: { profile_id: "puma-tissue-cpu", provisioned: true } }] };
    mocks.request.mockImplementation(async (_method, params) => params.operation === "tissue_model_profiles" ? catalogue : {});
    expect(await call("import-tissue-model", "puma-tissue-cpu")).toEqual(catalogue);
    expect(mocks.clients[0].request).toHaveBeenCalledWith("research_execute", { project, operation: "tissue_model_import",
      request: { profile_id: "puma-tissue-cpu", weights_path: weights, receipt_path: receipt } }, 0);
    expect(await call("tissue-model-import-status", "puma-tissue-cpu")).toEqual({ profile_id: "puma-tissue-cpu", phase: "idle", operation_id: null, cancel_requested: false });
    await expect(call("import-tissue-model", { profile_id: "puma-tissue-cpu", weights_path: weights })).rejects.toThrow("registered PUMA");
    await expect(call("import-tissue-model", "puma-tissue-cpu", receipt)).rejects.toThrow("only a registered profile");
    await expect(call("execute", "tissue_model_import", { profile_id: "puma-tissue-cpu", weights_path: weights, receipt_path: receipt })).rejects.toThrow("native file pickers");
    await expect(call("execute", "tissue_model_profiles", { path: weights })).rejects.toThrow("do not accept paths");
  });

  it("imports the original PUMA archive from one native picker with no renderer-supplied path", async () => {
    const project = path.join(root, "Tissue.loci-study");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project }); await call("create");
    const archive = path.join(root, "checkpoints.zip");
    await expect(call("import-original-tissue-model", "puma-tissue-cpu", archive)).rejects.toThrow("only a registered profile");
    await expect(call("execute", "tissue_model_import", { profile_id: "puma-tissue-cpu", archive_path: archive })).rejects.toThrow("native file pickers");
    mocks.open.mockResolvedValueOnce({ canceled: false, filePaths: [archive] });
    const catalogue = { profiles: [{ profile: { id: "puma-tissue-cpu" }, store: { profile_id: "puma-tissue-cpu", provisioned: true } }] };
    mocks.request.mockImplementation(async (_method, params) => params.operation === "tissue_model_profiles" ? catalogue : {});
    expect(await call("import-original-tissue-model", "puma-tissue-cpu")).toEqual(catalogue);
    expect(mocks.open).toHaveBeenCalledWith(expect.objectContaining({ title: "Choose original PUMA checkpoints archive" }));
    expect(mocks.clients[0].request).toHaveBeenCalledWith("research_execute", { project, operation: "tissue_model_import",
      request: { profile_id: "puma-tissue-cpu", archive_path: archive } }, 0);
  });

  it.each(["home", "study"])("downloads the pinned PUMA archive from %s or cancels before extraction", async (context) => {
    const project = path.join(root, "Tissue.loci-study");
    if (context === "study") {
      mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
      await call("create");
    }
    const catalogue = { profiles: [{ profile: { id: "puma-tissue-cpu" },
      store: { profile_id: "puma-tissue-cpu", provisioned: true } }] };
    let finishImport!: () => void;
    mocks.request.mockImplementation(async (method, params) => {
      const operation = context === "study" ? params.operation : method;
      if (operation === "tissue_model_import") await new Promise<void>(resolve => { finishImport = resolve; });
      return operation === "tissue_model_profiles" ? catalogue : {};
    });
    if (context === "home") {
      mocks.request.mockResolvedValueOnce({ profiles: [] });
      await expect(call("tissue-model-profiles")).rejects.toThrow(/managed tissue-model profile/);
      await expect(call("tissue-model-profiles")).resolves.toEqual(catalogue);
      expect(mocks.request).toHaveBeenLastCalledWith("tissue_model_profiles", {});
    }
    let cancelSignal: AbortSignal | undefined;
    let file: string | undefined;
    const transfer = vi.spyOn(modelDownloads, "downloadModelArtifact")
      .mockImplementationOnce(async (_id, _registry, _file, options) => {
        cancelSignal = options?.signal;
        await new Promise<void>(resolve => cancelSignal?.addEventListener("abort", () => resolve(), { once: true }));
        throw new Error("transfer aborted");
      })
      .mockImplementationOnce(async (id, _registry, target) => {
        file = target;
        await fs.writeFile(target, "transport fixture", { mode: 0o600 });
        return { artifactId: id, path: target, sha256: PUMA_PUBLISHER_ARCHIVE.sha256, sizeBytes: PUMA_PUBLISHER_ARCHIVE.sizeBytes };
      });
    try {
      await expect(call("download-original-tissue-model", "puma-tissue-cpu", "https://example.test")).rejects.toThrow("only a registered profile");
      await expect(call("download-original-tissue-model", "other-model")).rejects.toThrow("registered PUMA");
      const cancelled = call("download-original-tissue-model", "puma-tissue-cpu");
      await vi.waitFor(() => expect(cancelSignal).toBeDefined());
      expect(await call("tissue-model-import-status", "puma-tissue-cpu")).toMatchObject({ phase: "downloading" });
      await expect(call("import-original-tissue-model", "puma-tissue-cpu")).rejects.toThrow("Finish the active");
      expect(await call("cancel-tissue-model-import", "puma-tissue-cpu")).toEqual({ cancelled: true, phase: "downloading" });
      expect(cancelSignal?.aborted).toBe(true);
      expect(await cancelled).toBeNull();
      expect(mocks.request.mock.calls.some(([method, params]) =>
        method === "tissue_model_import" || params.operation === "tissue_model_import")).toBe(false);

      const pending = call("download-original-tissue-model", "puma-tissue-cpu");
      await vi.waitFor(() => expect(finishImport).toBeDefined());
      expect(transfer).toHaveBeenLastCalledWith("checkpoints.zip", [PUMA_PUBLISHER_ARCHIVE],
        await pendingDownloadPath("checkpoints.zip"), { signal: expect.any(AbortSignal) });
      expect(mocks.open).not.toHaveBeenCalled();
      const request = { profile_id: "puma-tissue-cpu", archive_path: file };
      if (context === "home") {
        expect(mocks.clients[0].request).toHaveBeenCalledWith("tissue_model_import", request, 0);
        expect(mocks.request.mock.calls.some(([method]) => method.startsWith("research_"))).toBe(false);
      } else {
        expect(mocks.clients[0].request).toHaveBeenCalledWith("research_execute", { project, operation: "tissue_model_import", request }, 0);
      }
      expect(await call("cancel-tissue-model-import", "puma-tissue-cpu")).toEqual({ cancelled: false, phase: "importing" });
      await expectPrivatePath(path.dirname(file!), "directory");
      finishImport();
      expect(await pending).toEqual(catalogue);
      expect((await fs.readdir(root)).filter(name => name.startsWith(".model-download-"))).toEqual([]);
    } finally {
      transfer.mockRestore();
    }
  });

  it.each(["home", "study", "reopened", "unverified"])("checks the profile-wide PUMA import across a study transition · %s", async context => {
    const first = path.join(root, "First.loci-study");
    if (context === "study" || context === "reopened") {
      mocks.save.mockResolvedValueOnce({ canceled: false, filePath: first });
      await call("create");
    }
    const transfer = pausedPublisherTransfer();
    try {
      const pending = call("download-original-tissue-model", "puma-tissue-cpu");
      const file = await transfer.target;
      if (context === "reopened") {
        mocks.open.mockResolvedValueOnce({ canceled: false, filePaths: [first] });
        await call("open");
      } else {
        mocks.save.mockResolvedValueOnce({ canceled: false, filePath: path.join(root, "Other.loci-study") });
        await call("create");
      }
      const catalogue = { profiles: [{ profile: { id: "puma-tissue-cpu" },
        store: { profile_id: "puma-tissue-cpu", provisioned: context !== "unverified" } }] };
      mocks.request.mockClear().mockResolvedValueOnce({ provisioned: true }).mockResolvedValueOnce(catalogue);
      transfer.resume();
      if (context === "unverified") await expect(pending).rejects.toThrow(/could not be downloaded and verified/);
      else await expect(pending).resolves.toEqual(catalogue);
      expect(mocks.request.mock.calls).toEqual([
        ["tissue_model_import", { profile_id: "puma-tissue-cpu", archive_path: file }, 0],
        ["tissue_model_profiles", {}],
      ]);
      expect(await call("tissue-model-import-status", "puma-tissue-cpu")).toMatchObject({ phase: "idle" });
    } finally { transfer.restore(); }
  });

  it.each(["finish", "cancel"])("keeps a staged PUMA transfer serialized during study opening · %s", async action => {
    const transfer = pausedPublisherTransfer();
    try {
      const pending = call("download-original-tissue-model", "puma-tissue-cpu");
      const file = await transfer.target;
      let choose!: (selection: unknown) => void;
      mocks.save.mockImplementationOnce(() => new Promise(resolve => { choose = resolve; }));
      const opening = call("create");
      transfer.resume();
      await vi.waitFor(() => expect(bridge["tissueSetup"]?.resumeAfterSwitch).toBeTypeOf("function"));
      expect(mocks.request).not.toHaveBeenCalled();
      if (action === "cancel") {
        await expect(call("cancel-tissue-model-import", "puma-tissue-cpu")).resolves.toEqual({ cancelled: true, phase: "downloading" });
        await expect(pending).resolves.toBeNull();
      }
      const catalogue = { profiles: [{ profile: { id: "puma-tissue-cpu" }, store: { profile_id: "puma-tissue-cpu", provisioned: true } }] };
      mocks.request.mockImplementation(async (method, params) => {
        if (method === "research_create") await createEngineStudy(params.path);
        return method === "tissue_model_profiles" ? catalogue : {};
      });
      choose({ canceled: false, filePath: path.join(root, "Opening.loci-study") });
      await opening;
      if (action === "finish") await expect(pending).resolves.toEqual(catalogue);
      expect(mocks.request.mock.calls.slice(1)).toEqual(action === "cancel" ? [] : [
        ["tissue_model_import", { profile_id: "puma-tissue-cpu", archive_path: file }, 0],
        ["tissue_model_profiles", {}],
      ]);
      await expect(fs.lstat(file)).rejects.toMatchObject({ code: "ENOENT" });
    } finally { transfer.restore(); }
  });

  it.each(["archive", "receipt"])("rejects a stale local PUMA %s picker after leaving the study", async stage => {
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: path.join(root, "Tissue.loci-study") });
    await call("create");
    if (stage === "receipt") mocks.open.mockResolvedValueOnce({ canceled: false, filePaths: [path.join(root, "weights.pth")] });
    let choose!: (selection: unknown) => void;
    mocks.open.mockImplementationOnce(() => new Promise(resolve => { choose = resolve; }));
    const pending = call(stage === "archive" ? "import-original-tissue-model" : "import-tissue-model", "puma-tissue-cpu");
    await vi.waitFor(() => expect(choose).toBeDefined());
    await call("new-session");
    mocks.request.mockClear();
    choose({ canceled: false, filePaths: [path.join(root, stage === "archive" ? "weights.zip" : "receipt.json")] });
    await expect(pending).rejects.toThrow(/study changed while choosing/);
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it.each(["weights", "receipt"])("cancels tissue selection at the %s picker without importing", async (stage) => {
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: path.join(root, "Tissue.loci-study") }); await call("create");
    let finish!: (value: unknown) => void;
    if (stage === "receipt") mocks.open.mockResolvedValueOnce({ canceled: false, filePaths: [path.join(root, "weights.pth")] });
    mocks.open.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const pending = call("import-tissue-model", "puma-tissue-cpu");
    await vi.waitFor(() => expect(finish).toBeDefined());
    expect(await call("tissue-model-import-status", "puma-tissue-cpu")).toMatchObject({ phase: `choosing-${stage}`, operation_id: expect.any(String) });
    await expect(call("import-tissue-model", "puma-tissue-cpu")).rejects.toThrow("Finish the active");
    expect(await call("cancel-tissue-model-import", "puma-tissue-cpu")).toEqual({ cancelled: true, phase: `choosing-${stage}` });
    finish({ canceled: false, filePaths: [path.join(root, stage === "receipt" ? "receipt.json" : "weights.pth")] });
    expect(await pending).toBeNull();
    expect(mocks.request.mock.calls.some(([, params]) => params.operation === "tissue_model_import")).toBe(false);
  });

  it("drains a tissue import on shutdown and does not misreport cancellation as rollback", async () => {
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: path.join(root, "Tissue.loci-study") }); await call("create");
    mocks.open.mockResolvedValueOnce({ canceled: false, filePaths: [path.join(root, "weights.pth")] }).mockResolvedValueOnce({ canceled: false, filePaths: [path.join(root, "receipt.json")] });
    let finish!: (value: unknown) => void;
    mocks.request.mockImplementation(async (_method, params) => params.operation === "tissue_model_import"
      ? new Promise(resolve => { finish = resolve; }) : { profiles: [{ profile: { id: "puma-tissue-cpu" }, store: { profile_id: "puma-tissue-cpu", provisioned: true } }] });
    const pending = call("import-tissue-model", "puma-tissue-cpu"); await vi.waitFor(() => expect(finish).toBeDefined());
    expect(await call("cancel-tissue-model-import", "puma-tissue-cpu")).toEqual({ cancelled: false, phase: "importing" });
    const closing = bridge.dispose(); await Promise.resolve();
    expect(mocks.clients[0].dispose).not.toHaveBeenCalled(); expect(mocks.clients[0].cancelCurrent).not.toHaveBeenCalled();
    finish({}); await pending; await closing;
    expect(mocks.clients[0].dispose).toHaveBeenCalledOnce(); expect(mocks.clients[0].cancelCurrent).not.toHaveBeenCalled();
  });

  const labelBinding = () => ({ source_id: "b".repeat(32), source_sha256: sha,
    selection: { x: 0, y: 0, width: 8, height: 4, t: 0, c: 1, z: 0, level: 0 }, working_bytes: 64 * 1024 ** 2 });

  it("binds plan creation to a native directory without accepting a supplied path", async () => {
    const plan = { bundle_sha256: "a".repeat(64) };
    await expect(call("compute-targets", "plan_setup", { ...plan, bundle_directory: "/private" }))
      .rejects.toThrow("Choose a worker bundle");
    mocks.open.mockResolvedValueOnce({ canceled: true, filePaths: [] });
    expect(await call("compute-targets", "plan_setup", plan)).toBeNull();
    expect(mocks.request).not.toHaveBeenCalled();
    mocks.open.mockResolvedValueOnce({ canceled: false, filePaths: ["/picked"] });
    await call("compute-targets", "plan_setup", plan);
    expect(mocks.request).toHaveBeenCalledWith("research_compute_targets", {
      directory: path.join(root, "compute-targets-v1.loci-study"), operation: "plan_setup",
      request: { ...plan, bundle_directory: "/picked" }, project: null,
    }, 0);
  });

  it("copies a quoted server command only for the displayed active setup grant", async () => {
    const request = { id: "a".repeat(32), plan_sha256: "b".repeat(64), grant_id: "c".repeat(32) };
    const grant = { ...request, expires_at: new Date(Date.now() + 60000).toISOString() };
    const copy = () => call("compute-targets", "copy_setup_command", request);
    mocks.request.mockResolvedValueOnce({ setup_plans: [request], setup_grants: [{ ...grant, state: "paused" }] });
    await expect(copy()).rejects.toThrow(/no longer active|current setup permission/);
    expect(mocks.writeClipboard).not.toHaveBeenCalled();
    mocks.request.mockResolvedValueOnce({ setup_plans: [request], setup_grants: [{ ...grant, state: "active" }] });
    expect(await copy()).toEqual({ copied: true });
    expect(mocks.writeClipboard).toHaveBeenCalledWith(
      (process.platform === "win32"
        ? "& '/Applications/Loci''s engine' '--compute-setup-mcp' '"
        : "'/Applications/Loci'\\''s engine' '--compute-setup-mcp' '") +
        path.join(root, "compute-targets-v1.loci-study", "setup-agent-" + request.grant_id + ".json") + "'",
    );
  });

  it("copies Windows setup paths literally for PowerShell and rejects control characters", () => {
    expect(computeSetupCommand(["C:\\Apps\\Loci's Space\\loci-engine.exe", "--compute-setup-mcp",
      "C:\\Éva 改\\A&B\\$Env\\user’s grant.json"], "win32")).toBe(
      "& 'C:\\Apps\\Loci''s Space\\loci-engine.exe' '--compute-setup-mcp' 'C:\\Éva 改\\A&B\\$Env\\user'’s grant.json'",
    );
    for (const platform of ["win32", "darwin"] as const)
      expect(() => computeSetupCommand(["worker.exe", "line\nbreak"], platform)).toThrow("Unsupported setup location");
  });

  it("keeps compute settings in the main-owned application directory and restricts operations", async () => {
    expect(await call("compute-targets", "list", {})).toMatchObject({ study_binding: null });
    expect(mocks.request).toHaveBeenCalledWith("research_compute_targets", {
      directory: path.join(root, "compute-targets-v1.loci-study"), operation: "list", request: {}, project: null,
    }, 0);
    await expect(call("compute-targets", "use", { id: "a".repeat(32), revision: 1 })).rejects.toThrow("study first");
    await expect(call("compute-targets", "shell", {})).rejects.toThrow("Invalid compute settings");
    new ResearchBridge().register(() => { throw new Error("Untrusted sender"); });
    mocks.request.mockClear();
    await expect(call("compute-targets", "list", {})).rejects.toThrow("Untrusted sender");
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it("binds identical profile rows to their listed study, including after reopening or closing it", async () => {
    const a = path.join(root, "First.loci-study"), b = path.join(root, "Second.loci-study");
    const refreshCompute = vi.fn();
    const stop = bridge.onViewDocumentChanged(refreshCompute);
    const row = { alias: "cluster", id: "a".repeat(32), revision: 1 };
    const worker = mocks.clients[3].request;
    worker.mockResolvedValue({ targets: [], study_profiles: [row] });
    const list = () => call("compute-targets", "list", {}) as Promise<{
      study_binding: string; study_profiles: typeof row[];
    }>;
    const save = (study_binding: string) => call("compute-targets", "remember", {
      study_binding, id: row.id, revision: row.revision, expected_revision: 0,
    });
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: a });
    await call("create");
    const first = await list();
    expect(refreshCompute).toHaveBeenCalledExactlyOnceWith();
    expect(first.study_binding).toMatch(/^[0-9a-f-]{36}$/);
    expect(JSON.stringify(first)).not.toContain(root);
    let finishList!: (response: unknown) => void;
    worker.mockImplementationOnce(() => new Promise(resolve => { finishList = resolve; }));
    const pending = list();
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: b });
    await call("create");
    const second = await list();
    expect(refreshCompute).toHaveBeenCalledTimes(2);
    expect(second.study_profiles).toEqual(first.study_profiles);
    expect(second.study_binding).not.toBe(first.study_binding);
    finishList({ targets: [], study_profiles: [row] });
    await expect(pending).rejects.toThrow("study changed");
    worker.mockClear();
    await expect(save(first.study_binding)).rejects.toThrow("study changed");
    expect(worker).not.toHaveBeenCalled();
    worker.mockResolvedValueOnce({ profile: row });
    expect(await save(second.study_binding)).toEqual({ profile: row });
    expect(worker).toHaveBeenCalledWith("research_compute_targets", {
      directory: path.join(root, "compute-targets-v1.loci-study"), operation: "remember",
      project: b, request: { id: row.id, revision: row.revision, expected_revision: 0 },
    }, 0);
    mocks.open.mockResolvedValueOnce({ canceled: false, filePaths: [a] });
    await call("open");
    const reopened = await list();
    expect(reopened.study_binding).not.toBe(first.study_binding);
    worker.mockClear();
    await expect(save(first.study_binding)).rejects.toThrow("study changed");
    await expect(save(second.study_binding)).rejects.toThrow("study changed");
    await call("new-session");
    expect(refreshCompute).toHaveBeenCalledTimes(4);
    stop();
    await expect(save(reopened.study_binding)).rejects.toThrow("study changed");
    expect(worker).not.toHaveBeenCalled();
  });

  it("exports working layers only to the native picker destination and binds the receipt to the exact result", async () => {
    const project = path.join(root, "Study.loci-study");
    const destination = path.join(root, "Images");
    const id = "a".repeat(32);
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create");
    mocks.request.mockClear(); mocks.save.mockClear();
    const run = (...args: unknown[]) => call("export-working-layers", id, sha, ...args);
    await expect(run(destination)).rejects.toThrow(/exact saved/);
    await expect(call("export-working-layers", id, "stale")).rejects.toThrow(/exact saved/);
    expect(mocks.save).not.toHaveBeenCalled();
    mocks.save.mockResolvedValueOnce({ canceled: true });
    expect(await run()).toBeNull();
    expect(mocks.request).not.toHaveBeenCalled();
    const receipt = { result_id: id, revision_hash: sha, manifest_sha256: sha, destination,
      files: ["raw.ome.tif", "image.ome.tif", "methods.md"].map(name => ({ name })) };
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: destination });
    mocks.request.mockResolvedValueOnce(receipt);
    expect(await run()).toEqual({ layerCount: 2, manifestSha256: sha });
    expect(mocks.request).toHaveBeenCalledExactlyOnceWith("research_export_working_layers",
      { project, result_id: id, revision_hash: sha, destination }, 0);
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: destination });
    mocks.request.mockResolvedValueOnce({ ...receipt, result_id: "b".repeat(32) });
    await expect(run()).rejects.toThrow(/invalid layer export receipt/);
  });

  it("exports the exact correction receipt through a trusted native destination and returns only bounded fields", async () => {
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: path.join(root, "Effect.loci-study") });
    await call("create"); mocks.request.mockClear();
    const destination = path.join(root, "Effect report");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: destination });
    mocks.request.mockResolvedValueOnce({ receipt_sha256: sha, manifest_sha256: sha,
      files: ["receipt.json", "conditions.csv"], destination, input_path: "/private/input" });
    expect(await call("export-correction-effect", sha)).toEqual({ receipt_sha256: sha, manifest_sha256: sha, files: ["receipt.json", "conditions.csv"] });
    expect(mocks.request).toHaveBeenCalledWith("research_export_correction_effect", {
      project: path.join(root, "Effect.loci-study"), receipt_sha256: sha, destination,
    }, 0);
  });

  it("rejects renderer paths and invalid correction receipt hashes before picking; cancellation publishes nothing", async () => {
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: path.join(root, "Effect.loci-study") });
    await call("create"); mocks.request.mockClear(); mocks.save.mockClear();
    await expect(call("export-correction-effect", { receipt_sha256: sha, destination: "/private/output" })).rejects.toThrow(/exact saved/);
    await expect(call("export-correction-effect", "bad hash")).rejects.toThrow(/exact saved/);
    expect(mocks.save).not.toHaveBeenCalled(); expect(mocks.request).not.toHaveBeenCalled();
    mocks.save.mockResolvedValueOnce({ canceled: true });
    expect(await call("export-correction-effect", sha)).toBeNull(); expect(mocks.request).not.toHaveBeenCalled();
  });

  it.each([
    ["export-correction-effect", sha],
    ["export-paired-comparison", { table_id: "a".repeat(32), report_hash: sha, comparison_sha256: "b".repeat(64) }],
    ["export-cell-population", { table_id: "a".repeat(32), report_hash: sha,
      population_id: "b".repeat(32), population_sha256: "b".repeat(64) }],
  ] as const)("permits only pending view saves while %s reserves the study", async (route, binding) => {
    const project = path.join(root, "Report.loci-study");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create");
    let cancel!: () => void;
    mocks.save.mockReturnValueOnce(new Promise(resolve => { cancel = () => resolve({ canceled: true }); }));
    const pending = call(route, binding);
    const view = { source_id: "b".repeat(32), source_sha256: sha, expected_revision: 4, state: {} };
    mocks.request.mockResolvedValueOnce({ revision: 5 });
    await expect(call("execute", "save_source_view", view)).resolves.toEqual({ revision: 5 });
    expect(mocks.request).toHaveBeenCalledWith("research_execute", { project, operation: "save_source_view", request: view });
    await expect(call("execute", "viewer_defaults", { source_id: view.source_id })).rejects.toThrow("finish opening");
    await expect(call("execute", "run_recipe", { source_id: view.source_id })).rejects.toThrow("finish opening");
    await expect(call("open")).rejects.toThrow("active study operation");
    cancel();
    await expect(pending).resolves.toBeNull();
  });

  it("pins the correction report picker to its study and rejects mismatched engine export identities", async () => {
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: path.join(root, "Effect.loci-study") });
    await call("create"); mocks.request.mockClear();
    let finish!: (value: unknown) => void;
    mocks.save.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const exporting = call("export-correction-effect", sha);
    await expect(call("create")).rejects.toThrow(/active study operation/);
    finish({ canceled: false, filePath: path.join(root, "Report") });
    mocks.request.mockResolvedValueOnce({ receipt_sha256: "b".repeat(64), manifest_sha256: sha, files: ["receipt.json"] });
    await expect(exporting).rejects.toThrow(/invalid experiment-effect export receipt/);
  });

  const methodInput = () => ({ method_id: "b".repeat(32), manifest_sha256: sha, module_sha256: sha,
    result_id: "c".repeat(32), revision_hash: sha, raw_channels: [1, 0], working_bytes: 64 * 1024 ** 2, preflight_hash: sha });

  it("binds native method input/output pickers to the current study and refuses renderer paths", async () => {
    const project = path.join(root, "Methods.loci-study");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project }); await call("create");
    mocks.request.mockClear(); mocks.open.mockClear();
    await expect(call("method-import", { path: "/private/method.json" })).rejects.toThrow(/native method controls/);
    await expect(call("method-output-grant", { ...methodInput(), path: "/private/output.bin" })).rejects.toThrow(/exact hashes/);
    expect(mocks.open).not.toHaveBeenCalled(); expect(mocks.request).not.toHaveBeenCalled();
    let finish!: (value: unknown) => void;
    mocks.open.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const pending = call("method-output-grant", methodInput());
    await expect(call("create")).rejects.toThrow(/Finish|Wait/);
    await expect(call("execute", "method_run", {})).rejects.toThrow(/finish opening/);
    finish({ canceled: false, filePaths: ["/selected/output.bin"] }); await pending;
    expect(mocks.request).toHaveBeenCalledWith("research_method_output_grant", { project, request: methodInput(), path: "/selected/output.bin" }, 0);
    mocks.request.mockClear(); mocks.save.mockResolvedValueOnce({ canceled: false, filePath: "/selected/inputs.zip" });
    await call("method-input-export", methodInput());
    expect(mocks.request).toHaveBeenCalledWith("research_method_input_export", { project, request: methodInput(), destination: "/selected/inputs.zip" }, 0);
  });

  it("checks the planned grid, storage and source before a picker, limiting lossless presets", async () => {
    const project = path.join(root, "Plan.loci-study");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create");
    mocks.save.mockClear();
    mocks.request.mockClear();
    const binding = { source_id: "a".repeat(32), source_sha256: sha, format: "ome-zarr" };
    const plan = { ...binding, shape: [1, 2, 1, 3, 2], block_yx: [3, 2], dtype: "uint16",
      raw_bytes: 24, required_free_bytes: 1024**2 + 2 * (4096 + 512), bigtiff: false, blocks: 2, planes: 2 };
    for (const bad of [{ destination: "elsewhere" }, { compression: "fast" }]) {
      await expect(call("plan-study-image", { ...binding, ...bad })).rejects.toThrow();
    }
    await expect(call("convert-study-image", { ...binding, compression: "lossy" })).rejects.toThrow();
    expect(mocks.request).not.toHaveBeenCalled();
    mocks.request.mockResolvedValueOnce({ ...plan, private_path: project });
    expect(await call("plan-study-image", binding)).toEqual(plan);
    expect(mocks.request).toHaveBeenCalledWith("research_image_conversion_plan", { ...binding, project });
    for (const bad of [{ source_sha256: "f".repeat(64) }, { blocks: 3 }, { planes: 3 }, { raw_bytes: 0 },
      { required_free_bytes: 1 }, { bigtiff: true }, { block_yx: [2,3] }]) {
      mocks.request.mockResolvedValueOnce({ ...plan, ...bad });
      await expect(call("plan-study-image", binding)).rejects.toThrow(/verify/);
    }
    expect(mocks.save).not.toHaveBeenCalled();
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: "/selected/image" });
    mocks.request.mockResolvedValueOnce({ ...plan, artifact: "image.ome.zarr", axes: "TCZYX",
      pixel_sha256: sha, output_sha256: sha, bytes: 123 });
    await call("convert-study-image", { ...binding, compression: "compact" });
    expect(mocks.request).toHaveBeenLastCalledWith("research_image_convert",
      { ...binding, project, destination: "/selected/image", compression: "compact" }, 0);
  });

  it("pins study image conversion to a native destination and returns only a verified receipt", async () => {
    const project = path.join(root, "Convert.loci-study");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create");
    mocks.save.mockClear();
    mocks.request.mockClear();
    const binding = { source_id: "a".repeat(32), source_sha256: "b".repeat(64), format: "ome-zarr" };
    await expect(call("convert-study-image", { ...binding, destination: "/escaped" })).rejects.toThrow(/current study/i);
    expect(mocks.save).not.toHaveBeenCalled();
    mocks.save.mockResolvedValueOnce({ canceled: true });
    expect(await call("convert-study-image", binding)).toBeNull();
    expect(mocks.request).not.toHaveBeenCalled();
    const receipt = { format: "ome-zarr", artifact: "image.ome.zarr", axes: "TCZYX", shape: [1, 2, 1, 3, 2],
      pixel_sha256: "a".repeat(64), output_sha256: "b".repeat(64), dtype: "uint16", bytes: 84 };
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: "/selected/native" });
    mocks.request.mockResolvedValueOnce({ ...receipt, private_path: "/selected/native" });
    expect(await call("convert-study-image", binding)).toEqual(receipt);
    expect(mocks.request).toHaveBeenCalledWith("research_image_convert",
      { ...binding, project, destination: "/selected/native" }, 0);
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: "/selected/wrong" });
    mocks.request.mockResolvedValueOnce({ ...receipt, format: "ome-tiff" });
    await expect(call("convert-study-image", binding)).rejects.toThrow(/verified/);
  });

  it("keeps cancelled method pickers and unconfirmed rights decisions unpublished", async () => {
    const project = path.join(root, "Methods.loci-study");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project }); await call("create"); mocks.request.mockClear();
    mocks.open.mockResolvedValueOnce({ canceled: true, filePaths: [] });
    expect(await call("method-import")).toBeNull();
    mocks.save.mockResolvedValueOnce({ canceled: true });
    expect(await call("method-input-export", methodInput())).toBeNull();
    const review = { method_id: "b".repeat(32), manifest_sha256: sha, module_sha256: sha,
      decision: "approved", reviewer: "Technical reviewer", evidence: "Authored fixture licence evidence" };
    mocks.message.mockResolvedValueOnce({ response: 0 });
    expect(await call("method-rights-review", review)).toBeNull(); expect(mocks.request).not.toHaveBeenCalled();
    mocks.message.mockResolvedValueOnce({ response: 1 }); await call("method-rights-review", review);
    expect(mocks.request).toHaveBeenCalledWith("research_method_rights_review", { project, request: review }, 0);
    expect(mocks.message.mock.calls[1][0]).toMatchObject({ defaultId: 0, cancelId: 0, detail: expect.stringContaining(sha) });
  });

  it("routes method, remeasurement and annotation publication through exact durable jobs", async () => {
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: path.join(root, "Methods.loci-study") }); await call("create");
    mocks.request.mockClear();
    mocks.request.mockImplementation(async (method: string) => method === "research_submit" ? { id: "c".repeat(32) } : { result: {} });
    for (const operation of ["method_run", "annotation_reference_run", "annotation_evaluation_run", "remeasure_labels"]) {
      const request = { result_id: "b".repeat(32), revision_hash: sha,
        ...(operation === "remeasure_labels" && { measurement_channels: [0, 2] }) };
      await call("execute", operation, request);
      expect(mocks.request).toHaveBeenCalledWith("research_submit", expect.objectContaining({ operation, request }));
    }
    expect(mocks.request.mock.calls.filter(([method]) => method === "research_run")).toHaveLength(4);
    expect(mocks.request.mock.calls.some(([method]) => method === "research_execute")).toBe(false);
  });

  it("keeps label picker cancellation unpublished and rejects renderer paths before picking", async () => {
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: path.join(root, "Labels.loci-study") });
    await call("create"); mocks.request.mockClear(); mocks.open.mockResolvedValue({ canceled: true, filePaths: [] });
    expect(await call("labels-import-preview", labelBinding())).toBeNull(); expect(mocks.request).not.toHaveBeenCalled();
    mocks.open.mockClear();
    await expect(call("labels-import-preview", { ...labelBinding(), path: "/private/labels.tif" })).rejects.toThrow(/Invalid label-import/);
    expect(mocks.open).not.toHaveBeenCalled(); expect(mocks.request).not.toHaveBeenCalled();
  });

  it("pins the TIFF picker and grant to the captured study and blocks document switching while pending", async () => {
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: path.join(root, "Labels.loci-study") });
    await call("create"); const project = mocks.request.mock.calls.find(([method]) => method === "research_create")![1].path;
    mocks.request.mockClear();
    let finish!: (value: { canceled: boolean; filePaths: string[] }) => void;
    mocks.open.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    const pending = call("labels-import-preview", labelBinding());
    await expect(call("create")).rejects.toThrow(/Finish|Wait/);
    await expect(call("execute", "labels_import", { source_id: "b".repeat(32) })).rejects.toThrow(/finish opening/);
    finish({ canceled: false, filePaths: ["/selected/sparse.tif"] }); await pending;
    expect(mocks.request).toHaveBeenCalledWith("research_labels_import_grant", { project, path: "/selected/sparse.tif", ...labelBinding() }, 0);
  });

  it("routes label adoption through the durable worker task instead of the control execute route", async () => {
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: path.join(root, "Labels.loci-study") });
    await call("create"); mocks.request.mockClear();
    mocks.request.mockImplementation(async (method: string) => method === "research_submit" ? { id: "c".repeat(32) } : { result: {} });
    const request = { source_id: "b".repeat(32), source_sha256: sha, grant_id: "d".repeat(32), alignment: "same-native-yx-grid" };
    await call("execute", "labels_import", request);
    expect(mocks.request).toHaveBeenCalledWith("research_submit", expect.objectContaining({ request, operation: "labels_import" }));
    expect(mocks.request).toHaveBeenCalledWith("research_run", expect.objectContaining({ job_id: "c".repeat(32) }), 0);
    expect(mocks.request.mock.calls.some(([method]) => method === "research_execute")).toBe(false);
  });

  it("accepts an explicit ZYX range through the pinned native picker and refuses a singleton depth", async () => {
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: path.join(root, "Volume labels.loci-study") });
    await call("create"); mocks.request.mockClear();
    const base = labelBinding();
    const binding = { ...base, selection: { ...base.selection, z: 2, z_stop: 8 } };
    mocks.open.mockResolvedValueOnce({ canceled: false, filePaths: ["/selected/volume.tif"] });
    await call("labels-import-preview", binding);
    expect(mocks.open).toHaveBeenCalledWith(expect.objectContaining({ title: "Import labels on this volume" }));
    expect(mocks.request).toHaveBeenCalledWith("research_labels_import_grant", expect.objectContaining(binding), 0);
    mocks.open.mockClear();
    await expect(call("labels-import-preview", { ...binding, selection: { ...binding.selection, z_stop: 3 } })).rejects.toThrow(/at least two/);
    expect(mocks.open).not.toHaveBeenCalled();
  });

  it("exports μSAM handoffs through the native save dialog and supports bound manifest and handoff_id returns", async () => {
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: path.join(root, "uSAM.loci-study") });
    await call("create");
    const project = mocks.request.mock.calls.find(([method]) => method === "research_create")![1].path;
    mocks.request.mockClear();

    const base = labelBinding();
    const handoffId = "d".repeat(32);
    const receipt = {
      schema: "loci.usam-handoff-receipt/v1",
      basename: "Loci-uSAM-plane",
      handoff_id: handoffId,
      manifest_sha256: sha,
      export_origin: "verified-loci-native-export",
      source_id: base.source_id,
      source_sha256: base.source_sha256,
      selection: base.selection,
      measurement_channel: { index: 1, name: "2: Marker", basis: "raw-source-channel-values" },
      geometry: { axes: "YX", frame: "image", unit: "pixel", affine: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]] },
      calibration: { status: "unknown", unit: "pixel", axes: "YX", spacing: null },
      input: {
        file_name: "input.tif",
        file_sha256: sha,
        file_size_bytes: 256,
        array_sha256: sha,
        dtype: "uint16",
        shape: [4, 8],
        axes: "YX",
        compression: "deflate",
        value_preservation: "exact-original-native-scalar-samples",
      },
      label_profile: {
        profile: "scalar-native-yx/v1",
        alignment: "same-native-yx-grid",
        axes: "YX",
        shape: [4, 8],
        allowed_dtypes: ["uint8", "uint16", "uint32"],
        background_value: 0,
        format: "TIFF",
      },
      validation: "not-established",
      artifacts: {
        "input.tif": { sha256: sha, size_bytes: 256 },
        "manifest.json": { sha256: sha, size_bytes: 512 },
        "README.md": { sha256: sha, size_bytes: 1024 },
      },
    };

    mocks.save.mockResolvedValueOnce({ canceled: true });
    expect(await call("usam-handoff-export", base)).toBeNull();
    expect(mocks.request).not.toHaveBeenCalled();

    await expect(call("usam-handoff-export", { ...base, path: "/private/out" })).rejects.toThrow(/Invalid label-import/);
    await expect(call("usam-handoff-export", { ...base, handoff_id: handoffId })).rejects.toThrow(/Invalid label-import/);
    expect(mocks.save).toHaveBeenCalledTimes(2);

    let finishSave!: (value: { canceled: boolean; filePath?: string }) => void;
    mocks.save.mockReturnValueOnce(new Promise((resolve) => { finishSave = resolve; }));
    mocks.request.mockResolvedValueOnce(receipt);
    const pendingExport = call("usam-handoff-export", base);
    await expect(call("create")).rejects.toThrow(/Finish|Wait/);
    await expect(call("execute", "labels_import", { source_id: base.source_id })).rejects.toThrow(/finish opening/);
    finishSave({ canceled: false, filePath: path.join(root, "Loci-uSAM-plane") });
    expect(await pendingExport).toEqual(receipt);
    expect(mocks.request).toHaveBeenCalledWith("research_usam_handoff_export", {
      project,
      destination: path.join(root, "Loci-uSAM-plane"),
      ...base,
    }, 0);

    let finishEpochSave!: (value: { canceled: boolean; filePath?: string }) => void;
    mocks.save.mockReturnValueOnce(new Promise((resolve) => { finishEpochSave = resolve; }));
    const staleExport = call("usam-handoff-export", base);
    (bridge as unknown as { viewDocumentEpoch: number }).viewDocumentEpoch += 1;
    finishEpochSave({ canceled: false, filePath: path.join(root, "Stale-bundle") });
    await expect(staleExport).rejects.toThrow(/active study changed/);

    const record = {
      schema: "loci.usam-handoff/v1",
      handoff_id: handoffId,
      export_origin: "verified-loci-native-export",
      source_id: base.source_id,
      source_sha256: base.source_sha256,
      source_name: "sample.ome.tif",
      selection: base.selection,
      measurement_channel: receipt.measurement_channel,
      geometry: receipt.geometry,
      calibration: receipt.calibration,
      input: receipt.input,
      label_profile: receipt.label_profile,
      upstream_reference: { tool: "micro-sam", version: "2.0.1", commit: "d45ab70ece93a9eb3ca1e237b9067767b0a18263" },
      validation: "not-established",
      manifest_sha256: sha,
    };
    mocks.request.mockResolvedValueOnce({ handoffs: [record] });
    expect(await call("usam-handoffs")).toEqual([record]);
    expect(mocks.request).toHaveBeenLastCalledWith("research_usam_handoffs", { project }, 0);
    await expect(call("usam-handoffs", "extra")).rejects.toThrow(/Invalid μSAM handoff query/);

    mocks.open.mockClear();
    mocks.open.mockResolvedValueOnce({ canceled: false, filePaths: ["/selected/handoff-labels.tif"] });
    mocks.request.mockResolvedValueOnce({ grant_id: "e".repeat(32) });
    await call("labels-import-preview", { ...base, handoff_id: handoffId });
    expect(mocks.request).toHaveBeenLastCalledWith("research_labels_import_grant", {
      project,
      path: "/selected/handoff-labels.tif",
      ...base,
      handoff_id: handoffId,
    }, 0);

    mocks.open.mockClear();
    mocks.request.mockClear();
    mocks.open
      .mockResolvedValueOnce({ canceled: false, filePaths: ["/selected/manifest.json"] })
      .mockResolvedValueOnce({ canceled: false, filePaths: ["/selected/manifest-labels.tif"] });
    mocks.request.mockResolvedValueOnce({ grant_id: "f".repeat(32) });
    await call("labels-import-preview", { ...base, use_handoff_manifest: true });
    expect(mocks.open).toHaveBeenCalledTimes(2);
    expect(mocks.open).toHaveBeenNthCalledWith(1, expect.objectContaining({ title: "Select μSAM handoff manifest.json" }));
    expect(mocks.request).toHaveBeenLastCalledWith("research_labels_import_grant", {
      project,
      path: "/selected/manifest-labels.tif",
      ...base,
      handoff_manifest_path: "/selected/manifest.json",
    }, 0);

    mocks.open.mockClear();
    mocks.request.mockClear();
    mocks.open.mockResolvedValueOnce({ canceled: true, filePaths: [] });
    expect(await call("labels-import-preview", { ...base, use_handoff_manifest: true })).toBeNull();
    expect(mocks.open).toHaveBeenCalledTimes(1);
    expect(mocks.request).not.toHaveBeenCalled();

    mocks.open.mockClear();
    mocks.open
      .mockResolvedValueOnce({ canceled: false, filePaths: ["/selected/manifest.json"] })
      .mockResolvedValueOnce({ canceled: true, filePaths: [] });
    expect(await call("labels-import-preview", { ...base, use_handoff_manifest: true })).toBeNull();
    expect(mocks.open).toHaveBeenCalledTimes(2);
    expect(mocks.request).not.toHaveBeenCalled();

    mocks.open.mockClear();
    await expect(call("labels-import-preview", { ...base, handoff_id: handoffId, use_handoff_manifest: true }))
      .rejects.toThrow(/Invalid label-import/);
    expect(mocks.open).not.toHaveBeenCalled();
  });


  it("binds native vision handoff publication to the selected source and sanitizes its receipt", async () => {
    const project = path.join(root, "Vision study.loci-study");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project }); await call("create");
    const request = { source_id: "b".repeat(32), selection: { x: 0, y: 0, width: 10, height: 10, t: 0, c: 0, z: 0, level: 0 },
      channels: [{ channel: 0, low: 0, high: 255, gamma: 1, color: "#ffffff", opacity: 1, visible: true }], projection: "plane", max_size: 512 };
    const receipt = { schema: "loci.vision-handoff-receipt/v1", source_id: request.source_id, source_sha256: sha,
      basename: "candidate.loci-vision", status: "provisional-visualization", artifacts: Object.fromEntries(
        ["image.png", "context.json", "README.md", "manifest.json"].map((name) => [name, { sha256: sha, size_bytes: 10 }])) };
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: path.join(root, receipt.basename) });
    mocks.request.mockResolvedValueOnce(receipt);
    expect(await call("vision-handoff", request, sha)).toEqual(receipt);
    expect(mocks.request).toHaveBeenLastCalledWith("research_vision_handoff", {
      project, request, source_sha256: sha, destination: path.join(root, receipt.basename),
    }, 0);
    const calls = mocks.save.mock.calls.length;
    await expect(call("vision-handoff", { ...request, path: "/private/file" }, sha)).rejects.toThrow();
    expect(mocks.save.mock.calls).toHaveLength(calls);
    mocks.save.mockResolvedValueOnce({ canceled: true });
    expect(await call("vision-handoff", request, sha)).toBeNull();
  });

  it("requests an export root for a handoff-only agent grant and freezes the clicked request", async () => {
    const project = path.join(root, "Agent study.loci-study");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project }); await call("create");
    const value = { allow_export: false, interactive: { allow_handoff: true }, source_id: "b".repeat(32) };
    let folderReady!: (value: unknown) => void;
    mocks.open.mockImplementationOnce(() => new Promise((done) => { folderReady = done; }));
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: path.join(root, "access") });
    const pending = call("agent-access", value);
    value.interactive.allow_handoff = false;
    folderReady({ canceled: false, filePaths: [root] });
    await pending;
    expect(mocks.request).toHaveBeenLastCalledWith("research_agent_access", {
      project, request: { ...value, interactive: { allow_handoff: true } }, export_root: root, destination: path.join(root, "access"),
    }, 0);
  });

  it("reveals only the original setup folder selected for this study", async () => {
    const { folder, policy, workspace, journal } = await createAgentSetup("antigravity");
    await expect(call("reveal-agent-setup", folder)).rejects.toThrow("no longer selected");
    await call("reveal-agent-setup", policy);
    expect(mocks.showItemInFolder).toHaveBeenCalledWith(workspace);
    mocks.request.mockResolvedValueOnce(journal());
    await call("copy-agent-launch", policy);
    const quoted = "'" + workspace.replaceAll("'", process.platform === "win32" ? "''" : "'\\''") + "'";
    expect(mocks.writeClipboard).toHaveBeenCalledWith(process.platform === "win32"
      ? `Set-Location -LiteralPath ${quoted} -ErrorAction Stop; agy` : `cd -- ${quoted} && agy`);
    await fs.rename(folder, folder + ".original");
    await fs.mkdir(folder);
    await expect(call("reveal-agent-setup", policy)).rejects.toThrow("moved or changed");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: path.join(root, "Different.loci-study") });
    await call("create");
    await expect(call("reveal-agent-setup", policy)).rejects.toThrow("no longer selected");
  });

  it("hands off only the validated Codex workspace for the current registered grant", async () => {
    const setup = await createAgentSetup("codex");
    expect(setup.receipt).not.toHaveProperty("workspace_config_sha256");
    expect(await call("can-open-agent-host", setup.policy)).toBe(false);
    expect(await call("open-agent-host", setup.policy)).toBe(false);
    await expect(call("open-agent-host", sha)).rejects.toThrow("no longer selected");
    await expect(call("open-agent-host", setup.policy, "/injected/project")).rejects.toThrow("exact assistant grant");
    const appBundle = "/Applications/ChatGPT.app";
    mocks.findCodexDesktop.mockResolvedValue(appBundle);
    mocks.request.mockResolvedValueOnce(setup.journal());
    expect(await call("can-open-agent-host", setup.policy)).toBe(true);
    expect(mocks.openCodexDesktop).not.toHaveBeenCalled();
    mocks.request.mockResolvedValueOnce(setup.journal());
    expect(await call("open-agent-host", setup.policy)).toBe(true);
    expect(mocks.findCodexDesktop).toHaveBeenLastCalledWith(true);
    expect(mocks.openCodexDesktop).toHaveBeenCalledExactlyOnceWith(appBundle, setup.workspace);
  });

  it.each(["revoked", "different study", "edited config", "edited policy", "replaced workspace", "replaced config directory"] as const)(
    "rejects a Codex handoff for %s", async (change) => {
      const setup = await createAgentSetup("codex");
      mocks.findCodexDesktop.mockResolvedValue("/Applications/ChatGPT.app");
      if (change === "edited config") await fs.appendFile(setup.configFile, "modified");
      if (change === "edited policy") await fs.appendFile(setup.policyFile, "modified");
      if (change === "replaced workspace" || change === "replaced config directory") {
        const directory = change === "replaced workspace" ? setup.workspace : path.dirname(setup.configFile);
        await fs.rename(directory, directory + ".original");
        await fs.cp(directory + ".original", directory, { recursive: true });
      }
      mocks.request.mockResolvedValueOnce(setup.journal(change === "revoked" ? { revoked: true } :
        change === "different study" ? { project_id: "b".repeat(32) } : {}));
      const error = change === "revoked" || change === "different study" ? "no longer available" : "moved or changed";
      await expect(call("open-agent-host", setup.policy)).rejects.toThrow(error);
      expect(mocks.openCodexDesktop).not.toHaveBeenCalled();
    },
  );

  it("copies the selected Antigravity workspace path without dispatching a desktop open", async () => {
    const setup = await createAgentSetup("antigravity");
    expect(await call("can-open-agent-host", setup.policy)).toBe(false);
    expect(await call("open-agent-host", setup.policy)).toBe(false);
    expect(mocks.findCodexDesktop).not.toHaveBeenCalled();
    mocks.request.mockResolvedValueOnce(setup.journal());
    await call("copy-agent-workspace-path", setup.policy);
    expect(mocks.writeClipboard).toHaveBeenCalledExactlyOnceWith(setup.workspace);
    mocks.request.mockResolvedValueOnce(setup.journal({ revoked: true }));
    await expect(call("copy-agent-launch", setup.policy)).rejects.toThrow("no longer available");
    expect(mocks.writeClipboard).toHaveBeenCalledTimes(1);
  });

  it("does not bind a different host's workspace or a cancelled setup picker", async () => {
    const setup = await createAgentSetup("codex", { codex_workspace: "antigravity-workspace" });
    await expect(call("open-agent-host", setup.policy)).rejects.toThrow("no longer selected");
    mocks.save.mockResolvedValueOnce({ canceled: true });
    expect(await call("agent-access", { client: "codex" })).toBeNull();
    await expect(call("open-agent-host", setup.policy)).rejects.toThrow("no longer selected");
    expect(mocks.findCodexDesktop).not.toHaveBeenCalled();
  });

  it("cancels a pending native handoff when the study changes during host discovery", async () => {
    const setup = await createAgentSetup("codex");
    let found!: (bundle: string) => void;
    mocks.findCodexDesktop.mockImplementationOnce(() => new Promise(resolve => { found = resolve; }));
    const opening = call("open-agent-host", setup.policy);
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: path.join(root, "New study.loci-study") });
    await call("create");
    found("/Applications/ChatGPT.app");
    await expect(opening).rejects.toThrow("no longer selected");
    expect(mocks.openCodexDesktop).not.toHaveBeenCalled();
  });

  it("cancels a pending native handoff when the exact policy is revoked during validation", async () => {
    const setup = await createAgentSetup("codex");
    mocks.findCodexDesktop.mockResolvedValue("/Applications/ChatGPT.app");
    let finishSnapshot!: (snapshot: unknown) => void;
    mocks.request.mockImplementationOnce(() => new Promise(resolve => { finishSnapshot = resolve; }));
    const opening = call("open-agent-host", setup.policy);
    await vi.waitFor(() => expect(finishSnapshot).toBeTypeOf("function"));
    await call("agent-session-control", { action: "revoke_policy", policy_sha256: setup.policy });
    finishSnapshot(setup.journal());
    await expect(opening).rejects.toThrow("no longer available");
    expect(mocks.openCodexDesktop).not.toHaveBeenCalled();
  });

  it("preflights every workflow target before any batch submission", async () => {
    const project = path.join(root, "Workflow study.loci-study");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create");
    const sources = ["a", "b"].map((id) => ({
      id: id.repeat(32), sha256: id.repeat(64), name: id, metadata: {},
    }));
    const tasks = sources.map((source) => ({
      operation: "workflow_run" as const,
      source: { id: source.id, sha256: source.sha256 },
      request: { source_id: source.id, source_sha256: source.sha256,
        workflow_id: "c".repeat(32), workflow_revision: 1, definition_sha256: "d".repeat(64), selection: {} },
    }));
    const events: string[] = [];
    let rejectSecond = true;
    mocks.request.mockImplementation(async (method: string, params: Record<string, unknown>) => {
      if (method === "research_navigation_snapshot") return nativeSnapshot(sources);
      if (method === "research_execute") {
        expect(params.operation).toBe("workflow_preflight");
        const request = params.request as Record<string, unknown>;
        events.push(`preflight:${request.source_id}`);
        if (rejectSecond && request.source_id === sources[1].id) throw new Error("Incompatible channel count");
        return {};
      }
      if (method === "research_submit_batch") {
        events.push("submit-all");
        expect(params.tasks).toEqual(tasks);
        return batchReceipt(params);
      }
      return {};
    });
    await expect(call("batch-submit", tasks)).rejects.toThrow("Incompatible channel count");
    expect(events).toEqual(sources.map((source) => `preflight:${source.id}`));
    expect(mocks.request.mock.calls.some(([method]) => method === "research_submit")).toBe(false);
    rejectSecond = false;
    events.length = 0;
    await call("batch-submit", tasks);
    expect(events).toEqual([...sources.map((source) => `preflight:${source.id}`), "submit-all"]);
  });

  it("holds the study once while opening a saved comparison and releases it on failure", async () => {
    const project = path.join(root, "Brain.loci-study");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create");
    const index = { project_id: "3".repeat(32), title: "Study",
      items: [{ target: "aaaaaabc-1", content_sha256: sha, created_at: "2026-01-01T00:00:00Z" }] };
    let fail!: (error: Error) => void;
    mocks.request.mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
    const pending = bridge.openComparison(index, sha);
    expect(mocks.request).toHaveBeenLastCalledWith("research_boundary_get", {
      project, project_id: index.project_id, content_sha256: sha,
    }, 0);
    await expect(bridge.openComparison(index, sha)).rejects.toThrow("Finish the current study operation");
    fail(new Error("Missing field"));
    await expect(pending).rejects.toThrow("Missing field");
    await expect(bridge.withBoundaryStudy(async current => current)).resolves.toBe(project);
  });

  it("asks about embedded molecular images before choosing a portable destination", async () => {
    const project = path.join(root, "Brain.loci-study");
    const destination = path.join(root, "Fields.zip");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create");
    const index = { project_id: "3".repeat(32), title: "Study",
      items: [{ target: "aaaaaabc-1", content_sha256: "d".repeat(64), created_at: "2026-01-01T00:00:00Z" }] };
    mocks.request.mockResolvedValueOnce(index);
    mocks.message.mockResolvedValueOnce({ response: 0 });
    mocks.save.mockClear();
    await expect(call("export-study")).resolves.toBeNull();
    expect(mocks.save).not.toHaveBeenCalled();
    expect(mocks.request).toHaveBeenLastCalledWith("research_boundary_list", { project }, 0);
    expect(mocks.message).toHaveBeenLastCalledWith(expect.objectContaining({ defaultId: 0, cancelId: 0,
      title: "Include saved molecular fields?", buttons: ["Cancel", "Include saved fields"],
      detail: expect.stringMatching(/saved images, masks, detections, counts, coordinates, cell IDs and notes.*Whole Xenium and Visium HD sections and assistant permissions stay on this computer/) }));
    mocks.request.mockResolvedValueOnce(index);
    mocks.message.mockResolvedValueOnce({ response: 1 });
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: destination });
    await call("export-study");
    expect(mocks.request).toHaveBeenLastCalledWith("research_project_export",
      { project, destination, include_boundary_fields: true }, 0);
  });

  it("includes CytAssist originals only after an explicit choice and destination", async () => {
    const project = path.join(root, "Sections.loci-study");
    const destination = path.join(root, "Portable.zip");
    vi.spyOn(bridge, "savedComparisons").mockResolvedValue({ project_id: "3".repeat(32), title: "Study", items: [] });
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create");
    await expect(call("export-study", "true")).rejects.toThrow("Invalid original inclusion choice");
    mocks.save.mockResolvedValueOnce({ canceled: true });
    await expect(call("export-study", true)).resolves.toBeNull();
    expect(mocks.request.mock.calls.some(([method]) => method === "research_project_export")).toBe(false);
    await expect(call("export-study", false, "yes")).rejects.toThrow("Invalid original inclusion choice");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: destination });
    await call("export-study", true, true);
    expect(mocks.request).toHaveBeenLastCalledWith("research_project_export", {project, destination, include_cytassist: true, include_indexed: true}, 0);
    for (const choice of [false, true]) {
      mocks.save.mockResolvedValueOnce({ canceled: false, filePath: destination });
      await call("export-study", choice);
      expect(mocks.request).toHaveBeenLastCalledWith("research_project_export", {
        project, destination, ...(choice ? { include_cytassist: true } : {}),
      }, 0);
    }
  });

  it("exports exact workflow runs only through the native destination picker", async () => {
    const project = path.join(root, "Workflow export study.loci-study");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create");
    const resultId = "a".repeat(32), revision = "b".repeat(64), runId = "c".repeat(32);
    const destination = path.join(root, "Reviewed workflow");
    mocks.request.mockImplementation(async (method: string) => {
      if (method === "research_navigation_snapshot") return nativeSnapshot([]);
      if (method === "research_workflow_export") return {
        export_name: "Reviewed workflow", manifest_sha256: "d".repeat(64), destination,
      };
      return {};
    });
    await expect(call("export", resultId, revision, "invalid")).rejects.toThrow("exact saved workflow run");
    mocks.save.mockResolvedValueOnce({ canceled: true });
    await expect(call("export", resultId, revision, runId)).resolves.toBeNull();
    expect(mocks.request.mock.calls.some(([method]) => method === "research_workflow_export")).toBe(false);
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: destination });
    const receipt = await call("export", resultId, revision, runId);
    expect(mocks.request).toHaveBeenLastCalledWith("research_workflow_export", {
      project, run_id: runId, result_id: resultId, revision_hash: revision, destination,
    }, 0);
    expect(receipt).toMatchObject({ name: "Reviewed workflow", manifest_sha256: "d".repeat(64) });
    expect(JSON.stringify(receipt)).not.toContain(root);
  });

  it("returns installed-memory guidance without a study and enforces sender trust", async () => {
    expect(await call("recipe-resources")).toMatchObject({
      total_memory_bytes: os.totalmem(), maximum_working_bytes: 8 * 1024 ** 3,
      recommendation_basis: "quarter-installed-memory/v1",
    });
    expect(mocks.request).not.toHaveBeenCalled();
    new ResearchBridge().register(() => { throw new Error("Untrusted sender"); });
    await expect(call("recipe-resources")).rejects.toThrow("Untrusted sender");
  });

  it("keeps vendor paths in main and binds conversion to the inspected source hash", async () => {
    const grant = await createAndInspect();
    expect(JSON.stringify(grant)).not.toContain(root);
    expect(grant.source_sha256).toBe(sha);
    const destination = path.join(root, "Converted");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: destination });
    const selection = { series: 0, c: 1, z: 2, t: 0, crop: null,
      heap_mib: 768, timeout_seconds: 300, max_output_bytes: 1024 ** 2 };
    await call("vendor-convert", { grant_id: grant.grant_id, ...selection });
    expect(mocks.request).toHaveBeenLastCalledWith("research_vendor_convert", {
      project: path.join(root, "Study.loci-study"), source: path.join(root, "sample.nd2"),
      jar: path.join(root, "reader.jar"), java: path.join(root, "java"), destination,
      request: selection, expected_source_sha256: sha, expected_java_sha256: sha,
    }, 0);
  });

  it("forwards bounded source ordering to the active engine study", async () => {
    const project = path.join(root, "Ordered study.loci-study");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create");
    const sources = [
      { id: "b".repeat(32), name: "First", sha256: "c".repeat(64), metadata: {} },
      { id: "d".repeat(32), name: "Second", sha256: "e".repeat(64), metadata: {} },
    ];
    mocks.request.mockImplementation(async (method: string) =>
      method === "research_source_order" ? nativeSnapshot([...sources].reverse()) : {});
    const request = {
      expected_revision: 0,
      sources: [...sources].reverse().map(({ id, sha256 }) => ({ id, sha256 })),
    };

    const reordered = await call("source-order", request) as ResearchSnapshot;

    expect(reordered.sources.map(({ id }) => id)).toEqual([sources[1].id, sources[0].id]);
    expect(mocks.request).toHaveBeenLastCalledWith("research_source_order", {
      project,
      request,
    });
  });

  it("exports pending review material through a native parent picker without changing review", async () => {
    const project = path.join(root, "Study.loci-study");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create");
    const output = path.join(root, "outputs");
    await fs.mkdir(output);
    mocks.open.mockResolvedValueOnce({ canceled: false, filePaths: [output] });
    const bindings = [{ source_id: "b".repeat(32), source_sha256: sha,
      result_id: "c".repeat(32), revision_hash: "d".repeat(64) }];
    const expected = { schema: "loci.review-package-receipt/v1", status: "provisional-review-material",
      basename: "Synthetic RGB collection", image_count: 1, summary_name: "counts.csv", manifest_sha256: sha };
    mocks.request.mockResolvedValueOnce(expected);
    const receipt = await call("review-package-export", bindings, { rootLabel: expected.basename });
    expect(receipt).toEqual(expected);
    expect(mocks.request).toHaveBeenLastCalledWith("research_review_package_export", {
      project, request: { bindings, root_label: expected.basename },
      destination: path.join(output, expected.basename),
    }, 0);
    expect(mocks.request.mock.calls.some(([method]) => method === "research_review")).toBe(false);
    expect(JSON.stringify(receipt)).not.toContain(root);
  });

  it("rejects review package path injection before opening a destination picker", async () => {
    const project = path.join(root, "Study.loci-study");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create");
    const bindings = [{ source_id: "b".repeat(32), source_sha256: sha,
      result_id: "c".repeat(32), revision_hash: "d".repeat(64) }];
    for (const rootLabel of ["../escape", "/absolute", "a\\b", ".hidden", "CON", "bad "]) {
      await expect(call("review-package-export", bindings, { rootLabel })).rejects.toThrow("portable");
    }
    await expect(call("review-package-export", bindings, {
      rootLabel: "review", destination: "/renderer/path",
    })).rejects.toThrow("explicit");
    expect(mocks.open).not.toHaveBeenCalled();
  });

  it("exports exact reviewed revisions into mirrored bundles and commits aggregate metadata last", async () => {
    const project = path.join(root, "Study.loci-study");
    const output = path.join(root, "export");
    await fs.mkdir(output);
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create");
    mocks.open.mockResolvedValueOnce({ canceled: false, filePaths: [output] });
    const sourceId = "b".repeat(32);
    const resultId = "c".repeat(32);
    const revision = "d".repeat(64);
    mocks.request.mockImplementation(async (method: string, params: Record<string, unknown>) => {
      if (method === "research_batch_export_plan") return { items: [{
        source_id: sourceId, result_id: resultId, revision_hash: revision,
        source_relative_path: "day-2/repeat/=formula.png", export_basename: "formula_loci",
        object_count: 7,
      }] };
      if (method === "research_export") {
        const destination = params.destination as string;
        await fs.mkdir(destination);
        await fs.writeFile(path.join(destination, "manifest.json"), "{}\n");
        return {
          export_name: path.basename(destination), manifest_sha256: sha,
          files: [{ name: "manifest.json", sha256: sha, size_bytes: 3 }],
          result_id: resultId, revision_hash: revision,
        };
      }
      if (method === "windows_export_directory_identity") return { device: params.device, inode: params.inode };
      if (method === "publish_batch_metadata") return { files: {} };
      return {};
    });

    const receipt = await call("batch-export", [{
      source_id: sourceId, source_sha256: sha, result_id: resultId, revision_hash: revision,
    }], { mode: "bundles+summary" }) as { exportedCount: number; summaryName: string };

    expect(receipt.exportedCount).toBe(1);
    expect(receipt.summaryName).toMatch(/^loci_count_summary_/u);
    expect(await fs.stat(path.join(output, "day-2", "repeat", "formula_loci")))
      .toMatchObject({});
    const publish = mocks.request.mock.calls
      .findLast(([method]) => method === "publish_batch_metadata")![1] as {
        files: Record<string, string>;
      };
    const csv = Object.entries(publish.files).find(([name]) => name.startsWith("loci_count_summary_"))![1];
    expect(csv).toContain("day-2/repeat/=formula.png,7");
    const manifest = JSON.parse(Object.entries(publish.files)
      .find(([name]) => name.startsWith("loci_batch_manifest_"))![1]);
    expect(manifest.outputs[0]).toMatchObject({
      source_relative_path: "day-2/repeat/=formula.png",
      output_directory: "day-2/repeat/formula_loci",
      result_id: resultId,
      revision_hash: revision,
    });
  });

  it("publishes summary-only batch metadata without creating result bundles", async () => {
    const project = path.join(root, "Study.loci-study");
    const output = path.join(root, "summary-export");
    await fs.mkdir(output);
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create");
    mocks.open.mockResolvedValueOnce({ canceled: false, filePaths: [output] });
    const sourceId = "b".repeat(32);
    const resultId = "c".repeat(32);
    const revision = "d".repeat(64);
    mocks.request.mockImplementation(async (method: string, params: Record<string, unknown>) => {
      if (method === "research_batch_export_plan") return { items: [{
        source_id: sourceId, result_id: resultId, revision_hash: revision,
        source_relative_path: "=formula.png", export_basename: "formula_loci", object_count: 7,
      }] };
      if (method === "windows_export_directory_identity") return { device: params.device, inode: params.inode };
      if (method === "publish_batch_metadata") return { files: {} };
      return {};
    });

    const receipt = await call("batch-export", [{
      source_id: sourceId, source_sha256: sha, result_id: resultId, revision_hash: revision,
    }], { mode: "summary-only" }) as { exportedCount: number; selectedCount: number };

    expect(receipt).toMatchObject({ exportedCount: 0, selectedCount: 1 });
    expect(mocks.request.mock.calls.some(([method]) => method === "research_export")).toBe(false);
    expect(await fs.readdir(output)).toEqual([]);
    const publish = mocks.request.mock.calls
      .findLast(([method]) => method === "publish_batch_metadata")![1] as {
        files: Record<string, string>;
      };
    const csv = Object.entries(publish.files).find(([name]) => name.startsWith("loci_count_summary_"))![1];
    expect(csv).toContain("'=formula.png,7");
  });

  it("rejects colliding sanitized bundle targets before publishing either result", async () => {
    const project = path.join(root, "Study.loci-study");
    const output = path.join(root, "collision-export");
    await fs.mkdir(output);
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create");
    mocks.open.mockResolvedValueOnce({ canceled: false, filePaths: [output] });
    const sourceA = "b".repeat(32);
    const sourceB = "e".repeat(32);
    const resultA = "c".repeat(32);
    const resultB = "f".repeat(32);
    const revision = "d".repeat(64);
    mocks.request.mockImplementation(async (method: string, params: Record<string, unknown>) =>
      method === "windows_export_directory_identity" ? { device: params.device, inode: params.inode } :
      method === "research_batch_export_plan" ? { items: [
          { source_id: sourceA, result_id: resultA, revision_hash: revision,
            source_relative_path: "first image.png", export_basename: "same_loci", object_count: 1 },
          { source_id: sourceB, result_id: resultB, revision_hash: revision,
            source_relative_path: "other image.tif", export_basename: "same_loci", object_count: 2 },
        ] }
      : {});

    await expect(call("batch-export", [
      { source_id: sourceA, source_sha256: sha, result_id: resultA, revision_hash: revision },
      { source_id: sourceB, source_sha256: "9".repeat(64), result_id: resultB, revision_hash: revision },
    ], { mode: "bundles" })).rejects.toThrow("same mirrored batch output");
    expect(mocks.request.mock.calls.some(([method]) => method === "research_export")).toBe(false);
    expect(await fs.readdir(output)).toEqual([]);
  });

  it("uses the engine's exact maximum-length portable bundle basename", async () => {
    const project = path.join(root, "Study.loci-study");
    const output = path.join(root, "long-name-export");
    await fs.mkdir(output);
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create");
    mocks.open.mockResolvedValueOnce({ canceled: false, filePaths: [output] });
    const sourceId = "b".repeat(32);
    const resultId = "c".repeat(32);
    const revision = "d".repeat(64);
    const exportBasename = `${"a".repeat(75)}_loci`;
    expect(exportBasename).toHaveLength(80);
    mocks.request.mockImplementation(async (method: string, params: Record<string, unknown>) => {
      if (method === "research_batch_export_plan") return { items: [{
        source_id: sourceId, result_id: resultId, revision_hash: revision,
        source_relative_path: "nested/a very long original acquisition name.ome.tiff",
        export_basename: exportBasename, object_count: 4,
      }] };
      if (method === "research_export") {
        const destination = params.destination as string;
        await fs.mkdir(destination);
        await fs.writeFile(path.join(destination, "manifest.json"), "{}\n");
        return {
          export_name: path.basename(destination), manifest_sha256: sha,
          files: [{ name: "manifest.json", sha256: sha, size_bytes: 3 }],
          result_id: resultId, revision_hash: revision,
        };
      }
      if (method === "windows_export_directory_identity") return { device: params.device, inode: params.inode };
      if (method === "publish_batch_metadata") return { files: {} };
      return {};
    });

    const receipt = await call("batch-export", [{
      source_id: sourceId, source_sha256: sha, result_id: resultId, revision_hash: revision,
    }], { mode: "bundles" }) as { exportedCount: number };

    expect(receipt.exportedCount).toBe(1);
    expect(await fs.stat(path.join(output, "nested", exportBasename))).toMatchObject({});
    const exportRequest = mocks.request.mock.calls
      .find(([method]) => method === "research_export")![1] as { destination: string };
    expect(exportRequest.destination).toBe(path.join(
      await fs.realpath(output), "nested", exportBasename,
    ));
  });

  it("rejects an unsafe engine bundle basename before exporting any result", async () => {
    const project = path.join(root, "Study.loci-study");
    const output = path.join(root, "unsafe-name-export");
    await fs.mkdir(output);
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create");
    mocks.open.mockResolvedValueOnce({ canceled: false, filePaths: [output] });
    const sourceId = "b".repeat(32);
    const resultId = "c".repeat(32);
    const revision = "d".repeat(64);
    mocks.request.mockImplementation(async (method: string, params) =>
      method === "windows_export_directory_identity" ? { device: params.device, inode: params.inode } :
      method === "research_batch_export_plan"
      ? { items: [{
          source_id: sourceId, result_id: resultId, revision_hash: revision,
          source_relative_path: "safe/input.png", export_basename: "../escaped_loci", object_count: 1,
        }] }
      : {});

    await expect(call("batch-export", [{
      source_id: sourceId, source_sha256: sha, result_id: resultId, revision_hash: revision,
    }], { mode: "bundles" })).rejects.toThrow("invalid reviewed bundle name");
    expect(mocks.request.mock.calls.some(([method]) => method === "research_export")).toBe(false);
    expect(await fs.readdir(output)).toEqual([]);
  });

  it("keeps the selected rendered source format exact across the native dialog boundary", async () => {
    const project = path.join(root, "Study.loci-study");
    const destination = path.join(root, "Rendered source.tiff");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: destination });
    const request = {
      source_id: "b".repeat(32), source_sha256: sha, format: "tiff",
      view: { source_id: "b".repeat(32), selection: {
        x: 0, y: 0, width: 16, height: 16, t: 0, c: 0, z: 0, level: 0,
      } },
    };

    await call("export-source-view", request);

    expect(mocks.save).toHaveBeenLastCalledWith({
      title: "Export rendered source TIFF",
      defaultPath: "Rendered source.tiff",
      filters: [{ name: "Rendered TIFF", extensions: ["tiff"] }],
    });
    expect(mocks.request).toHaveBeenLastCalledWith("research_source_rendered_export", {
      project, request, destination,
    }, 0);
  });

  it("forwards split grayscale channel figure options through export-source-view", async () => {
    const project = path.join(root, "Study.loci-study");
    const destination = path.join(root, "Split figure.png");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: destination });
    const request = {
      source_id: "b".repeat(32),
      source_sha256: sha,
      format: "png",
      view: {
        source_id: "b".repeat(32),
        overview: true,
        max_edge: 1024,
        t: 0,
        z: 0,
        c: 0,
        channels: [
          { channel: 0, low: 0, high: 255, gamma: 1, visible: true, color: "#00ffff", opacity: 1 },
          { channel: 1, low: 0, high: 255, gamma: 1, visible: true, color: "#ff00ff", opacity: 1 },
        ],
        figure: {
          dpi: 300,
          scale_bar: true,
          channel_legend: false,
          layout: "channels-and-merge-row",
          invert_grayscale: true,
          channel_labels: [
            { channel: 0, name: "Channel 1", color: "#00ffff" },
            { channel: 1, name: "Channel 2", color: "#ff00ff" },
          ],
        },
      },
    };

    await call("export-source-view", request);

    expect(mocks.request).toHaveBeenLastCalledWith("research_source_rendered_export", {
      project,
      request,
      destination,
    }, 0);
  });

  it("cancels a volume-figure picker without publishing artifacts", async () => {
    const project = path.join(root, "Study.loci-study");
    const request = volumeFigureRequest();
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create");
    mocks.request.mockImplementation(async (method: string, params: Record<string, unknown>) => {
      if (method === "research_execute" && params.operation === "source_view")
        return { source_id: request.source_id, source_sha256: request.source_sha256 };
      throw new Error(`Unexpected engine call: ${method}`);
    });
    let cancel!: () => void;
    mocks.save.mockImplementationOnce(() => new Promise(resolve => { cancel = () => resolve({ canceled: true }); }));
    const saving = call("export-volume-figure", request);
    await vi.waitFor(() => expect(cancel).toBeTypeOf("function"));
    const view = { source_id: request.source_id, source_sha256: request.source_sha256, expected_revision: 3, state: {} };
    mocks.request.mockResolvedValueOnce({ revision: 4 });
    await expect(call("execute", "save_source_view", view)).resolves.toEqual({ revision: 4 });
    await expect(call("execute", "save_source_view", { ...view, source_sha256: "1".repeat(64) })).rejects.toThrow("finish opening");
    await expect(call("new-session")).rejects.toThrow(/active study operation/);
    cancel();
    await expect(saving).resolves.toBeNull();

    expect(mocks.request.mock.calls.filter(([, params]) =>
      params.operation === "verify_source")).toHaveLength(0);
    expect((await fs.readdir(root)).filter((name) =>
      name.endsWith(".loci-figure") || name.startsWith(".loci-volume-figure-"))).toEqual([]);
  });

  it("rejects untrusted statistics export senders before touching a project or picker", async () => {
    new ResearchBridge().register(() => { throw new Error("Untrusted sender"); });
    await expect(call("export-statistics-figure", {})).rejects.toThrow("Untrusted sender");
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it("keeps study switches locked during statistics picker and uses dedicated export RPC", async () => {
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: path.join(root, "Study.loci-study") });
    await call("create");
    const request: StatisticsFigureExportRequest = {
      schema_version: "loci.statistics-figure-request/v1", source_id: "b".repeat(32), source_sha256: sha,
      result_id: "c".repeat(32), revision_hash: "d".repeat(64), query_sha256: "e".repeat(64), membership_sha256: "f".repeat(64),
      query: { x_metric: "measure", y_metric: "voxel_count", filters: [], sort: null, offset: 0, limit: 25, plot_limit: 500, bins: 16, selected_label: null },
      chart: "histogram", domain: { mode: "full" }, width_mm: 85, height_mm: 65, preset: "publication-monochrome",
    };
    const destination = path.join(root, "Statistics.loci-figure");
    const receipt = {
      schema_version: "loci.statistics-figure-receipt/v1", basename: "Statistics.loci-figure",
      source_id: request.source_id, source_sha256: sha, result_id: request.result_id, revision_hash: request.revision_hash,
      query_sha256: request.query_sha256, membership_sha256: request.membership_sha256,
      width_mm: 85, height_mm: 65, width_px: 2008, height_px: 1535, dpi: 600,
      artifacts: Object.fromEntries(["figure.svg", "figure.png", "manifest.json"].map((name) => [name, { sha256: sha, size_bytes: 12 }])),
    };
    mocks.request.mockImplementation(async (method: string, params: Record<string, unknown>) => {
      if (method === "research_execute" && params.operation === "population_query") return { schema: "loci.population/v1", ...request };
      if (method === "research_statistics_figure_export") return receipt;
      throw new Error(`Unexpected method ${method}`);
    });
    let closePicker!: (value: { canceled: false; filePath: string }) => void;
    mocks.save.mockImplementationOnce(() => new Promise((resolve) => { closePicker = resolve; }));
    const pending = call("export-statistics-figure", request);
    await vi.waitFor(() => expect(closePicker).toBeTypeOf("function"));
    const view = { source_id: request.source_id, source_sha256: request.source_sha256, expected_revision: 2, state: {} };
    mocks.request.mockResolvedValueOnce({ revision: 3 });
    await expect(call("execute", "save_source_view", view)).resolves.toEqual({ revision: 3 });
    expect(mocks.request).toHaveBeenCalledWith("research_execute", { project: path.join(root, "Study.loci-study"), operation: "save_source_view", request: view });
    await expect(call("execute", "save_source_view", { ...view, source_id: "1".repeat(32) })).rejects.toThrow("finish opening");
    await expect(call("execute", "save_source_view", { ...view, source_sha256: "1".repeat(64) })).rejects.toThrow("finish opening");
    await expect(call("execute", "run_recipe", { source_id: request.source_id })).rejects.toThrow("finish opening");
    await expect(call("new-session")).rejects.toThrow(/active study operation/);
    closePicker({ canceled: false, filePath: destination });
    await expect(pending).resolves.toEqual(receipt);
    expect(mocks.request.mock.calls.filter(([method, params]) => method === "research_execute" && params.operation === "population_query")).toHaveLength(2);
    expect(mocks.request).toHaveBeenCalledWith("research_statistics_figure_export", expect.objectContaining({ request, destination, application_version: "0.1.0" }), 0);
    await expect(call("export-statistics-figure", { ...request, membership_sha256: "9".repeat(64) })).rejects.toThrow(/changed/);
    let cancelOpen!: () => void;
    mocks.open.mockImplementationOnce(() => new Promise(resolve => { cancelOpen = () => resolve({ canceled: true, filePaths: [] }); }));
    const opening = call("open");
    await expect(call("execute", "save_source_view", view)).rejects.toThrow("finish opening");
    cancelOpen();
    await opening;
  });

  it("rejects a volume figure when the post-picker source verification is stale", async () => {
    const project = path.join(root, "Study.loci-study");
    const destination = path.join(root, "Stale.loci-figure");
    const request = volumeFigureRequest();
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create");
    mocks.request.mockImplementation(async (method: string, params: Record<string, unknown>) => {
      if (method === "research_execute" && params.operation === "source_view")
        return { source_id: request.source_id, source_sha256: request.source_sha256 };
      if (method === "research_execute" && params.operation === "verify_source")
        return { source_id: request.source_id, source_sha256: "d".repeat(64) };
      throw new Error(`Unexpected engine call: ${method}`);
    });
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: destination });

    await expect(call("export-volume-figure", request)).rejects.toThrow(/source changed/i);
    await expect(fs.lstat(destination)).rejects.toMatchObject({ code: "ENOENT" });
    expect((await fs.readdir(root)).filter((name) =>
      name.endsWith(".loci-figure") || name.startsWith(".loci-volume-figure-"))).toEqual([]);
  });

  it("keeps study switching locked while a volume-figure picker is open", async () => {
    const project = path.join(root, "Study.loci-study");
    const request = volumeFigureRequest();
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create");
    mocks.request.mockImplementation(async (method: string, params: Record<string, unknown>) => {
      if (method === "research_execute" && params.operation === "source_view")
        return { source_id: request.source_id, source_sha256: request.source_sha256 };
      throw new Error(`Unexpected engine call: ${method}`);
    });
    let closePicker!: (value: { canceled: true }) => void;
    mocks.save.mockImplementationOnce(() => new Promise((resolve) => { closePicker = resolve; }));

    const pending = call("export-volume-figure", request);
    await vi.waitFor(() => expect(closePicker).toBeTypeOf("function"));
    await expect(call("new-session")).rejects.toThrow("Finish or cancel the active study operation first.");
    closePicker({ canceled: true });

    await expect(pending).resolves.toBeNull();
    await expect(call("session-state")).resolves.toMatchObject({ status: "ready" });
  });

  it("publishes a path-redacted atomic volume-figure bundle after both source checks", async () => {
    const project = path.join(root, "Study.loci-study");
    const destination = path.join(root, "Volume figure.loci-figure");
    const request = volumeFigureRequest();
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create");
    mocks.request.mockImplementation(async (method: string, params: Record<string, unknown>) => {
      if (method === "research_execute" && ["source_view", "verify_source"].includes(String(params.operation)))
        return { source_id: request.source_id, source_sha256: request.source_sha256 };
      if (method === "windows_export_directory_identity") return { device: params.device, inode: params.inode };
      if (method === "publish_volume_figure") {
        await fs.rename(String(params.staging), String(params.destination));
        return { published: true };
      }
      throw new Error(`Unexpected engine call: ${method}`);
    });
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: destination });

    const receipt = await call("export-volume-figure", request) as {
      basename: string;
      width: number;
      height: number;
      hashes: Record<string, string>;
    };

    expect(receipt).toMatchObject({ basename: "Volume figure.loci-figure", width: 2, height: 2 });
    expect(receipt.hashes).toEqual({
      "image.png": expect.stringMatching(/^[a-f0-9]{64}$/),
      "manifest.json": expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    expect(JSON.stringify(receipt)).not.toContain(root);
    expect((await fs.readdir(destination)).sort()).toEqual(["image.png", "manifest.json"]);
    const operations = mocks.request.mock.calls
      .filter(([method]) => method === "research_execute")
      .map(([, params]) => params.operation);
    expect(operations).toEqual(["source_view", "verify_source"]);
    expect(mocks.request.mock.calls.some(([method, params]) =>
      method === "publish_volume_figure" &&
      Array.isArray(params.artifacts) && params.artifacts.length === 2)).toBe(true);
  });

  const lifScan = {
    schema: "loci.lif-emission/v1", source_sha256: sha, width: 4, height: 3,
    display_max: 7, bit_depth: 16, roi: [0, 0, 4, 3],
    bands: [420, 430].map(start_nm => ({ start_nm, end_nm: start_nm + 20, minimum: 0,
      maximum: 7, at_ceiling: 0, sum: 12, preview: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==" })),
  };
  const lifValues = { ...lifScan, bands: lifScan.bands.map(({ preview: _, ...rest }) => rest) };
  const selectLif = () => mocks.open.mockResolvedValueOnce({
    canceled: false, filePaths: [path.join(root, "field.LIF")],
  });

  it("binds maps to the current spectral preview and its native save dialog", async () => {
    selectLif();
    const scan = { ...lifScan, bands: [...lifScan.bands, { ...lifScan.bands[0], start_nm: 440, end_nm: 460 }] };
    mocks.request.mockResolvedValueOnce({ scan });
    const { preview_id } = await call("open-images", "files") as { preview_id: string };
    const areas = { A: [0,0,1,1], B: [1,0,1,1], background: [2,0,1,1], sample: scan.roi };
    const request = { preview_id, areas };
    const result_sha256 = "b".repeat(64), archive_sha256 = "a".repeat(64);
    const save = { ...request, result_sha256 };
    const png = scan.bands[0].preview;
    const fit = { areas, source_sha256: sha, result_sha256, sample_pixels: 12, omitted: 0,
      condition: 1.8, rms: 1, mean_peaks: [1,2], peak_max: 3, rms_max: 1, observed: [-1,2,4],
      fitted: [0,1,3], band_rms: [1,1,1], maps: { mix: png, A: png, B: png, error: png } };
    for (const changes of [{ source: "wrong" }, { preview_id: "expired" }, { areas: { ...areas, B: [2,2,2,2] } },
      { destination: "file" }, { result_sha256 }])
      await expect(call("unmix-lif", { ...request, ...changes })).rejects.toThrow("current Leica");
    await expect(call("export-lif-maps", save)).rejects.toThrow("current Leica");
    expect(mocks.save).not.toHaveBeenCalled();
    for (const changes of [{ source_sha256: "0".repeat(64) }, { fitted: [1,2] }, { rms: NaN },
      { areas: { ...areas, B: areas.A } }, { sample_pixels: 13 }, { condition: 11 },
      { path: root }, { maps: { ...fit.maps, error: "file:///source" } }]) {
      mocks.request.mockResolvedValueOnce({ ...fit, ...changes });
      await expect(call("unmix-lif", request)).rejects.toThrow("verify");
    }
    mocks.request.mockResolvedValueOnce(fit);
    await expect(call("unmix-lif", request)).resolves.toEqual(fit);
    const params = { source: path.join(root, "field.LIF"), expected_sha256: sha, areas };
    expect(mocks.request).toHaveBeenLastCalledWith("research_lif_unmix", params, 0);
    await expect(call("export-lif-maps", { ...save, result_sha256: "0".repeat(64) })).rejects.toThrow();
    mocks.save.mockResolvedValueOnce({ canceled: true });
    await expect(call("export-lif-maps", save)).resolves.toBeNull();
    const destination = path.join(root, "maps.zip");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: destination });
    mocks.request.mockResolvedValueOnce({ archive_sha256, result_sha256 });
    await expect(call("export-lif-maps", save)).resolves.toEqual({ archive_sha256 });
    expect(mocks.request).toHaveBeenLastCalledWith("research_lif_unmix_export",
      { ...params, destination, result_sha256 }, 0);
    mocks.save.mockImplementationOnce(async () => {
      await call("close-lif-preview", preview_id);
      return { canceled: false, filePath: destination };
    });
    await expect(call("export-lif-maps", save)).rejects.toThrow("changed");
    expect(mocks.request.mock.calls.filter(([m]) => m === "research_lif_unmix_export")).toHaveLength(1);
    await expect(call("unmix-lif", request)).rejects.toThrow("current Leica");
  });

  it("opens one emission scan from home without a study, reader dialog or conversion grant", async () => {
    selectLif();
    mocks.request.mockResolvedValueOnce({ scan: lifScan });
    const result = await call("open-images", "files") as { preview_id: string };
    expect(result).toEqual({ preview_id: expect.any(String), source_name: "field.LIF", scan: lifScan });
    expect(JSON.stringify(result)).not.toContain(root);
    expect(mocks.open).toHaveBeenCalledTimes(1);
    expect(mocks.save).not.toHaveBeenCalled();
    expect(mocks.request).toHaveBeenCalledExactlyOnceWith("research_lif_spectrum", {
      source: path.join(root, "field.LIF"), roi: null, expected_sha256: null,
    }, 0);
    const valid = { preview_id: result.preview_id, roi: [1, 0, 2, 2] };
    for (const invalid of [{ ...valid, source: "other" }, { ...valid, preview_id: "wrong" },
      { ...valid, roi: [0, 2, 2, 2] }, { ...valid, roi: [1, 1, true, 1] }, { ...valid, roi: [0.5, 0, 1, 1] }]) {
      await expect(call("measure-lif-region", invalid)).rejects.toThrow("region");
    }
    expect(mocks.request).toHaveBeenCalledTimes(1);
    mocks.request.mockResolvedValueOnce({ scan: { ...lifValues, roi: valid.roi } });
    await expect(call("measure-lif-region", valid)).resolves.toEqual({ ...lifValues, roi: valid.roi });
    expect(mocks.request).toHaveBeenLastCalledWith("research_lif_spectrum", {
      source: path.join(root, "field.LIF"), roi: valid.roi, expected_sha256: sha,
    }, 0);
    await call("close-lif-preview", result.preview_id);
    await expect(call("measure-lif-region", valid)).rejects.toThrow("region");
    expect(mocks.open).toHaveBeenCalledTimes(1);
  });

  const directory = {
    format: "CZI", size_bytes: 1000000, identity: "7".repeat(64),
    series: [0, 1].map(index => ({ index, field: index, tile: null, width: 2, height: 1,
      depth: 3, frames: 2, channels: 1, dtype: "uint16", spacing_um: [.4, .5, null], interval_s: null })),
  };

  it("browses a dropped CZI without a study, then registers exactly the chosen series", async () => {
    const source = path.join(root, "scope.czi");
    await fs.writeFile(source, "fixture");
    const [, control, viewer] = mocks.clients;
    control.request.mockResolvedValueOnce(directory);
    const grant = await call("open-dropped", [source]) as { acquisition_id: string };
    expect(JSON.stringify(grant)).not.toContain(root);
    expect(grant).not.toHaveProperty("identity");
    expect(control.request).toHaveBeenCalledExactlyOnceWith("research_acquisition", { source }, 0);
    const selected = { acquisition_id: grant.acquisition_id, series: 1 };
    const req = { ...selected, z: 2, t: 1, c: 0, thumbnail: false };
    for (const changes of [{ z: 3 }, { t: -1 }, { c: false }, { series: .5 }, { source }])
      await expect(call("acquisition-preview", { ...req, ...changes })).rejects.toThrow();
    const preview = { series: 1, z: 2, c: 0, t: 1, step: 1, width: 2, height: 1, samples: "AQACAA==" };
    control.request.mockResolvedValueOnce({ ...preview, z: 1 });
    await expect(call("acquisition-preview", req)).rejects.toThrow("verify");
    control.request.mockResolvedValueOnce({ ...preview, extra: root });
    await expect(call("acquisition-preview", req)).resolves.toEqual(preview);
    expect(control.request).toHaveBeenLastCalledWith("research_acquisition_preview", {
      source, identity: directory.identity, z: 2, c: 0, t: 1, thumbnail: false, series: 1,
    });
    const detail = { x: 0, y: 0 };
    for (const invalid of [null, { x: 1, y: 0 }, { x: 0, y: false }, { ...detail, source }])
      await expect(call("acquisition-preview", { ...req, detail: invalid })).rejects.toThrow("detail");
    await expect(call("acquisition-preview", { ...req, detail, thumbnail: true })).rejects.toThrow("detail");
    control.request.mockResolvedValueOnce(preview);
    await expect(call("acquisition-preview", { ...req, detail })).rejects.toThrow("verify");
    control.request.mockResolvedValueOnce({ ...preview, detail: { ...detail, extra: root } });
    await expect(call("acquisition-preview", { ...req, detail })).resolves.toEqual({ ...preview, detail });
    expect(control.request).toHaveBeenLastCalledWith("research_acquisition_preview", {
      source, identity: directory.identity, z: 2, c: 0, t: 1, thumbnail: false, series: 1, detail,
    });
    expect(viewer.request).not.toHaveBeenCalled();
    await expect(call("open-acquisition", { ...selected, source })).rejects.toThrow();
    control.request.mockResolvedValueOnce(directory);
    const receipt = volumeImportReceipt("scope.czi");
    receipt.snapshot.sources[0].metadata = { format: "CZI", selected_series: 1 };
    viewer.request.mockResolvedValueOnce(receipt);
    await expect(call("open-acquisition", selected)).resolves.toEqual(receipt);
    expect(viewer.request).toHaveBeenCalledExactlyOnceWith("research_import", expect.objectContaining({
      paths: [source], relative_paths: ["scope.czi"], kind: "files", include_import_receipt: true,
      acquisition: { identity: directory.identity, series: 1 },
    }), 0);
    await expect(call("acquisition-preview", req)).rejects.toThrow();
  });

  it("rejects an altered or closed acquisition before an import", async () => {
    selectLif();
    const [, control, viewer] = mocks.clients;
    control.request.mockResolvedValueOnce({ scan: null }).mockResolvedValueOnce({ ...directory, format: "LIF" });
    const grant = await call("open-images", "files") as { acquisition_id: string };
    const selected = { acquisition_id: grant.acquisition_id, series: 0 };
    control.request.mockResolvedValueOnce({ ...directory, identity: "8".repeat(64) });
    await expect(call("open-acquisition", selected)).rejects.toThrow("changed");
    await call("close-acquisition", grant.acquisition_id);
    await expect(call("open-acquisition", selected)).rejects.toThrow();
    expect(control.request).toHaveBeenCalledTimes(3);
    expect(viewer.request).not.toHaveBeenCalled();
  });

  it("rejects an ambiguous mixed file pick before importing anything or creating a study", async () => {
    mocks.open.mockResolvedValueOnce({ canceled: false, filePaths: ["cells.tif", "sample.lif"] });
    await expect(call("open-images", "files")).rejects.toThrow("one Leica");
    expect(mocks.request).not.toHaveBeenCalled();
    selectLif();
    mocks.request.mockResolvedValueOnce({ scan: null });
    await expect(call("open-images", "files")).rejects.toThrow("Convert vendor images");
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it("isolates spectral access from conversion, rebinding and changed reader responses", async () => {
    const old = await createAndInspect();
    selectLif();
    mocks.request.mockResolvedValueOnce({ scan: lifScan });
    const result = await call("vendor-inspect") as { preview_id: string };
    expect(result).toMatchObject({ source_name: "field.LIF", scan: lifScan });
    for (const grant_id of [result.preview_id, old.grant_id])
      await expect(call("vendor-convert", { grant_id })).rejects.toThrow("Inspect");
    const selection = { preview_id: result.preview_id, roi: [0, 0, 4, 3] };
    for (const bad of [{ source_sha256: "b".repeat(64) }, { roi: [1, 1, 2, 2] },
      { original_path: "not-for-renderer" }, { bit_depth: 12 }, { bands: [] },
      { bands: lifScan.bands.map(b => ({ ...b, preview: "file:///other" })) },
      { bands: lifValues.bands.map(b => ({ ...b, sum: 1000 })) }]) {
      mocks.request.mockResolvedValueOnce({ scan: { ...lifValues, ...bad } });
      await expect(call("measure-lif-region", selection)).rejects.toThrow("verify");
    }
    mocks.open.mockResolvedValueOnce({ canceled: true });
    expect(await call("vendor-inspect")).toBeNull();
    await expect(call("measure-lif-region", selection)).rejects.toThrow("region");
    selectLif();
    for (const file of ["reader.jar", "java"])
      mocks.open.mockResolvedValueOnce({ canceled: false, filePaths: [path.join(root, file)] });
    mocks.request.mockResolvedValueOnce({ scan: null });
    await expect(call("vendor-inspect")).resolves.toMatchObject({ source_name: "field.LIF", grant_id: expect.any(String) });
  });

  it("rejects invented and stale grants and preserves cancellation", async () => {
    await expect(call("vendor-convert", { grant_id: "forged" })).rejects.toThrow("Create or open");
    const grant = await createAndInspect();
    await expect(call("vendor-convert", { grant_id: "forged" })).rejects.toThrow("Inspect");
    mocks.save.mockResolvedValueOnce({ canceled: true });
    expect(await call("vendor-convert", { grant_id: grant.grant_id })).toBeNull();
    expect(mocks.request.mock.calls.some(([method]) => method === "research_vendor_convert")).toBe(false);
    const other = path.join(root, "Other.loci-study");
    await createEngineStudy(other);
    mocks.open.mockResolvedValueOnce({ canceled: false, filePaths: [other] });
    await call("open");
    await expect(call("vendor-convert", { grant_id: grant.grant_id })).rejects.toThrow("Inspect");
  });

  it("checks the sender before opening a native picker", async () => {
    new ResearchBridge().register(() => { throw new Error("Untrusted sender"); });
    await expect(call("vendor-inspect")).rejects.toThrow("Untrusted sender");
    expect(mocks.open).not.toHaveBeenCalled();
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it.each(["research_instrument_export", "research_share_instrument", "research_share_plate_assay"])(
    "keeps navigation available during %s and still locks the study", async operation => {
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: path.join(root, "Data.loci-study") });
    await call("create");
    const snapshot = { project: { project_id: "c".repeat(32) }, sources: [], results: [] };
    let finish!: () => void;
    const pending = new Promise<void>(done => { finish = done; });
    mocks.request.mockImplementation(async (method: string) => {
      if (method === operation) { await pending; return { sha256: sha }; }
      if (method === "research_navigation_snapshot") return snapshot;
      throw new Error(method);
    });
    const first = bridge.getViewSnapshot();
    const report = operation !== "research_instrument_export"
      ? bridge.shareInstrument(snapshot.project.project_id, { sha256: sha, revision: 1, view_sha256: sha,
          ...(operation === "research_share_plate_assay" ? { scope: "plate-assay" } as const : {}) },
        new Date().toISOString(), path.join(root, "Access"))
      : bridge.instrumentComparison(snapshot.project.project_id, { sha256: sha, revision: 1 },
        { destination: path.join(root, "readings.zip"), view_sha256: sha });
    try {
      await expect(first).resolves.toEqual(snapshot);
      await expect(bridge.getViewSnapshot()).resolves.toEqual(snapshot);
      await expect(call("save-as")).rejects.toThrow("Finish or cancel");
      await expect(bridge.withBoundaryStudy(async () => {})).rejects.toThrow("Finish the current");
    } finally { finish(); await report; }
    await expect(bridge.withBoundaryStudy(async () => {
      await expect(bridge.getViewSnapshot()).rejects.toThrow("Wait for the study");
    })).resolves.toBeUndefined();
  });

  it("adopts an image-free recovery study only after a verified first run", async () => {
    const project_id = "c".repeat(32), sha256 = "d".repeat(64);
    const view = { reading: 0, compare: null, cursor: null, window: null };
    const command = { action: "add" as const, sha256, paths: [path.join(root, "spectra.tsv")], view };
    const project = { project_id, title: "spectra" };
    const receipt = { revision: 1, sha256, view };
    let fail = true;
    mocks.request.mockImplementation(async (method: string, params: Record<string, unknown>) => {
      if (method === "research_instrument_create") {
        expect(params).toEqual({ path: expect.any(String), title: "spectra", sha256, paths: command.paths, view });
        if (fail) throw new Error("The export has changed.");
        await createEngineStudy(params.path as string);
        return { project_id, receipt };
      }
      if (method === "research_navigation_snapshot") return { project };
      if (method === "research_instrument_list") return { runs: [receipt] };
      throw new Error(method);
    });
    expect(await bridge.instrumentCatalog()).toEqual({ project: null, runs: [] });
    await expect(bridge.saveInstrument(null, command, () => {})).rejects.toThrow("changed");
    expect(bridge.getViewDocumentIdentity()).toBeNull();
    expect(await call("session-state")).toEqual({ status: "empty" });
    fail = false;
    const result = await bridge.saveInstrument(null, command, () => {});
    expect(result).toEqual({ receipt, created: { ...project, saved: false } });
    expect(await bridge.instrumentCatalog()).toEqual({ project: { ...project, saved: false }, runs: [receipt] });
    expect(await call("session-state")).toMatchObject({ status: "ready", saved: false });
    await expect(bridge.saveInstrument(null, command, () => {})).rejects.toThrow("changed");
  });

  it("creates a fixed offline example without renderer path authority", async () => {
    mocks.request.mockImplementation(async (method: string, params: Record<string, unknown>) => {
      if (method === "research_create_example") {
        await createEngineStudy(params.path as string);
        return { project: { title: "Synthetic shapes practice" }, sources: [{ id: "b".repeat(32) }], results: [] };
      }
      return {};
    });
    await expect(call("try-example", "/arbitrary/source")).rejects.toThrow("does not accept source paths");
    expect(mocks.request).not.toHaveBeenCalled();
    const next = await call("try-example") as ResearchSnapshot;
    expect(next.results).toEqual([]);
    expect(mocks.open).not.toHaveBeenCalled();
    expect(mocks.save).not.toHaveBeenCalled();
    expect(await call("session-state")).toMatchObject({ status: "ready", storage: "managed", title: "Synthetic shapes practice" });
    const request = mocks.request.mock.calls.find(([method]) => method === "research_create_example")![1];
    expect(Object.keys(request)).toEqual(["path"]);
    expect(path.dirname(request.path)).toBe(path.join(root, "sessions"));
    expect(JSON.stringify(next)).not.toContain(root);
  });

  it("keeps the app-owned example source after Save As and managed-session discard", async () => {
    let sourcePath = "";
    mocks.request.mockImplementation(async (method: string, params: Record<string, unknown>) => {
      if (method === "research_create_example") {
        await createEngineStudy(params.path as string);
        sourcePath = `${params.path}.source`;
        await fs.mkdir(sourcePath);
        await fs.writeFile(path.join(sourcePath, "synthetic-shapes-v1.ome.tiff"), "immutable source");
      }
      if (method === "research_project_clone") await fs.cp(params.project as string, params.destination as string, { recursive: true, errorOnExist: true, force: false });
      return {};
    });
    await call("try-example");
    const session = await call("session-state") as { sessionId: string };
    const saved = path.join(root, "Saved.loci-study");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: saved });
    await call("save-as");
    await call("new-session");
    await call("recovery-discard", session.sessionId);
    expect(await fs.readFile(path.join(sourcePath, "synthetic-shapes-v1.ome.tiff"), "utf8")).toBe("immutable source");
    expect(await fs.readFile(path.join(saved, "study.sqlite3"), "utf8")).toBe("engine-study");
  });

  it("preserves the previous active session when offline creation fails", async () => {
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: path.join(root, "Prior.loci-study") });
    await call("create");
    const prior = await call("session-state");
    mocks.request.mockRejectedValueOnce(new Error("Example import rejected"));
    await expect(call("try-example")).rejects.toThrow("Example import rejected");
    expect(await call("session-state")).toEqual(prior);
    await expect(call("snapshot")).resolves.toEqual({});
  });

  it("holds the study lock through exact relink and preserves the study on picker cancellation", async () => {
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: path.join(root, "Prior.loci-study") });
    await call("create");
    const prior = await call("session-state");
    let finish!: (value: { canceled: boolean; filePaths: string[] }) => void;
    mocks.open.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const pending = call("relink-source", "b".repeat(32), "file");
    await vi.waitFor(() => expect(finish).toBeDefined());
    await expect(call("new-session")).rejects.toThrow("Finish or cancel");
    await expect(call("try-example")).rejects.toThrow("Finish or cancel");
    finish({ canceled: true, filePaths: [] });
    await expect(pending).resolves.toBeNull();
    expect(await call("session-state")).toEqual(prior);
    await expect(call("new-session")).resolves.toEqual({ status: "empty" });
  });

  it.each([
    ["file", ["openFile"], "/exact.tiff"],
    ["dicom", ["openFile", "multiSelections"], ["/exact-1.dcm", "/exact-2.dcm"]],
    ["ome_zarr", ["openDirectory"], "/exact.zarr"],
  ])("keeps the native %s relink route and propagates mismatches", async (kind, properties, candidate) => {
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: path.join(root, "Study.loci-study") });
    await call("create");
    mocks.request.mockClear();
    mocks.open.mockResolvedValueOnce({ canceled: false, filePaths: Array.isArray(candidate) ? candidate : [candidate] });
    mocks.request.mockRejectedValueOnce(new Error("Relink rejected: selected bytes do not exactly match the source"));
    await expect(call("relink-source", "b".repeat(32), kind)).rejects.toThrow("do not exactly match");
    expect(mocks.open).toHaveBeenLastCalledWith(expect.objectContaining({ properties }));
    expect(mocks.request).toHaveBeenCalledWith("research_relink", expect.objectContaining({ source_id: "b".repeat(32), candidate }), 0);
    expect(mocks.request).not.toHaveBeenCalledWith("research_navigation_snapshot", expect.anything());
  });

  it("does not allocate a managed session when the image picker is cancelled", async () => {
    mocks.open.mockResolvedValueOnce({ canceled: true, filePaths: [] });
    await expect(call("open-images", "files")).resolves.toBeNull();
    expect(mocks.request).not.toHaveBeenCalled();
    await expect(fs.lstat(path.join(root, "sessions"))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(fs.lstat(path.join(root, "dialog-history.json"))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(call("session-state")).resolves.toEqual({ status: "empty" });
  });

  it("remembers the first file's directory across a cold bridge and another study", async () => {
    const directory = await fs.mkdtemp(path.join(root, "images-"));
    const files = [path.join(directory, "field.tif"), path.join(root, "another.png")];
    await Promise.all(files.map(file => fs.writeFile(file, "image fixture")));
    const snapshot = nativeSnapshot([]);
    mocks.clients[1].request.mockImplementation(async (method, params) => {
      if (method === "research_create") await createEngineStudy(params.path);
      return snapshot;
    });
    mocks.open.mockResolvedValueOnce({ canceled: false, filePaths: files });
    await expect(call("open-images", "files")).resolves.toEqual(snapshot);
    expect(mocks.clients[1].request).toHaveBeenLastCalledWith("research_import", expect.objectContaining({ paths: files }), 0);
    const canonical = await fs.realpath(directory);
    expect(JSON.parse(await fs.readFile(path.join(root, "dialog-history.json"), "utf8"))).toEqual({ imageOpen: canonical });

    await bridge.dispose();
    bridge = new ResearchBridge();
    bridge.register(() => {});
    const study = path.join(root, "Other.loci-study");
    await createEngineStudy(study);
    mocks.open.mockResolvedValueOnce({ canceled: false, filePaths: [study] });
    await call("open");
    expect(mocks.open.mock.lastCall?.[0]).not.toHaveProperty("defaultPath");
    mocks.open.mockResolvedValueOnce({ canceled: true, filePaths: [] });
    await call("import", "dicom");
    expect(mocks.open).toHaveBeenLastCalledWith(expect.objectContaining({
      title: "Select all files from one DICOM image series", defaultPath: canonical,
    }));
  });

  it("preserves image history through cancelled and rejected selections", async () => {
    const oldFolder = await fs.realpath(await fs.mkdtemp(path.join(root, "previous-")));
    const history = path.join(root, "dialog-history.json");
    const saved = JSON.stringify({ imageOpen: oldFolder });
    await fs.writeFile(history, saved);
    const source = path.join(root, "invalid.tif");
    await fs.writeFile(source, "invalid image");
    mocks.open.mockResolvedValueOnce({ canceled: true, filePaths: [source] });
    await expect(call("open-images", "files")).resolves.toBeNull();
    mocks.open.mockResolvedValueOnce({ canceled: false, filePaths: [source] });
    mocks.request.mockImplementation(async (method, params) => {
      if (method === "research_create") await createEngineStudy(params.path);
      if (method === "research_import") throw new Error("Invalid image");
    });
    await expect(call("open-images", "files")).rejects.toThrow("Invalid image");
    expect(await fs.readFile(history, "utf8")).toBe(saved);
    expect(mocks.open.mock.calls.map(([options]) => options.defaultPath)).toEqual([oldFolder, oldFolder]);
  });

  it("opens an explicit OME-Zarr selection when the saved location is gone and remembers the store's parent", async () => {
    const history = path.join(root, "dialog-history.json");
    const store = path.join(root, "acquisition", "stack.ome.zarr");
    await fs.mkdir(store, { recursive: true });
    await fs.writeFile(history, JSON.stringify({ imageOpen: path.join(root, "unmounted") }));
    mocks.open.mockResolvedValueOnce({ canceled: false, filePaths: [store] });
    const [, control, viewer] = mocks.clients;
    const receipt = volumeImportReceipt("stack.ome.zarr");
    viewer.request.mockResolvedValueOnce(receipt);
    await expect(call("open-images", "ome_zarr")).resolves.toEqual(receipt.snapshot);
    expect(mocks.open.mock.lastCall?.[0]).not.toHaveProperty("defaultPath");
    expect(viewer.request).toHaveBeenLastCalledWith("research_import", expect.objectContaining({
      paths: [store], kind: "ome_zarr", include_import_receipt: true,
    }), 0);
    expect(control.request).not.toHaveBeenCalledWith("research_import", expect.anything(), 0);
    const [{ id: source_id, sha256: source_sha256 }] = receipt.imported_sources;
    const request = { source_id };
    viewer.request.mockResolvedValueOnce({ source_id, source_sha256 });
    await call("execute", "viewer_defaults", request);
    expect(viewer.request).toHaveBeenLastCalledWith("research_execute",
      expect.objectContaining({ operation: "viewer_defaults", request }));
    expect(JSON.parse(await fs.readFile(history, "utf8"))).toEqual({
      imageOpen: await fs.realpath(path.dirname(store)),
    });
  });

  it("returns the imported snapshot when dialog history cannot be written", async () => {
    const source = path.join(root, "field.tif");
    await fs.writeFile(source, "image fixture");
    await fs.mkdir(path.join(root, "dialog-history.json"));
    mocks.open.mockResolvedValueOnce({ canceled: false, filePaths: [source] });
    await expect(call("open-images", "files")).resolves.toEqual({});
    expect(mocks.open.mock.lastCall?.[0]).not.toHaveProperty("defaultPath");
  });

  it("uses the normal file import with an exact receipt for a single native 3D selection", async () => {
    const receipt = volumeImportReceipt("stack.tif");
    const selected = path.join(root, "stack.tif");
    await fs.writeFile(selected, "image fixture");
    mocks.open.mockResolvedValueOnce({ canceled: false, filePaths: [selected] });
    const [job, control, viewer, compute] = mocks.clients;
    viewer.request.mockResolvedValueOnce(receipt);

    await expect(call("open-volume-image")).resolves.toEqual(receipt);
    expect(mocks.open).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      properties: process.platform === "darwin" ? ["openFile", "openDirectory"] : ["openFile"],
    }));
    expect(viewer.request).toHaveBeenCalledExactlyOnceWith("research_import", expect.objectContaining({
      paths: [selected], relative_paths: ["stack.tif"], kind: "files", include_import_receipt: true,
    }), 0);
    expect(control.request).toHaveBeenCalledExactlyOnceWith("research_create", expect.anything());
    expect(job.request).not.toHaveBeenCalled();
    expect(compute.request).not.toHaveBeenCalled();
  });

  it.each(["stack.zarr", "stack.ome.zarr"])("routes a picked %s directory through verified OME-Zarr import", async (name) => {
    const selected = path.join(root, name);
    await fs.mkdir(selected);
    mocks.open.mockResolvedValueOnce({ canceled: false, filePaths: [selected] });
    const receipt = volumeImportReceipt(name);
    const viewer = mocks.clients[2];
    viewer.request.mockResolvedValueOnce(receipt);
    await expect(call("open-volume-image")).resolves.toEqual(receipt);
    expect(viewer.request).toHaveBeenCalledExactlyOnceWith("research_import", expect.objectContaining({
      paths: [selected], relative_paths: [name], kind: "ome_zarr", include_import_receipt: true,
    }), 0);
    expect(JSON.parse(await fs.readFile(path.join(root, "dialog-history.json"), "utf8"))).toEqual({
      imageOpen: await fs.realpath(root),
    });
  });

  it("keeps the exact direct source on one reader process for defaults, volume and focus", async () => {
    const name = "stack.ome.zarr";
    const selected = path.join(root, name);
    await fs.mkdir(selected);
    const receipt = volumeImportReceipt(name);
    const { id, sha256 } = receipt.imported_sources[0];
    const project = path.join(root, "Study.loci-study");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create");
    const [job, control, viewer, compute] = mocks.clients;
    mocks.open.mockResolvedValueOnce({ canceled: false, filePaths: [selected] });
    viewer.request.mockResolvedValueOnce(receipt);
    await call("open-volume-image");

    const defaults = { source_id: id, source_sha256: sha256, channels: [] };
    const initial = { source_id: id, t: 0, z: 0, auto: false };
    const auto = { ...initial, z: 9, auto: true };
    for (const request of [initial, auto]) {
      viewer.request.mockResolvedValueOnce(defaults);
      await expect(call("execute", "viewer_defaults", request)).resolves.toEqual(defaults);
      expect(viewer.request).toHaveBeenLastCalledWith("research_execute", { project, operation: "viewer_defaults", request });
    }
    viewer.request.mockResolvedValueOnce({ ...defaults, source_sha256: "c".repeat(64) });
    await expect(call("execute", "viewer_defaults", initial)).rejects.toThrow("do not match the imported image");
    const annotationRequest = { source_id: id };
    const annotations = { source_id: id, source_sha256: sha256, revision: 0, annotations: [] };
    viewer.request.mockResolvedValueOnce(annotations);
    await expect(call("execute", "source_annotations", annotationRequest)).resolves.toEqual(annotations);
    expect(viewer.request).toHaveBeenLastCalledWith("research_execute", { project, operation: "source_annotations", request: annotationRequest });
    const whole = { source_id: id, t: 0, channel_indices: [0, 1], target_long_axis: 128 };
    const focus = { ...whole, focus_region_xyzxyz: [0, 0, 0, 16, 16, 16] };
    for (const request of [whole, focus]) {
      await call("execute", "viewer_volume", request);
      expect(viewer.request).toHaveBeenLastCalledWith("research_execute", { project, operation: "viewer_volume", request }, 0);
    }
    expect(control.request).not.toHaveBeenCalledWith("research_execute", expect.anything());

    const unrelated = { source_id: "c".repeat(32) };
    await call("execute", "viewer_defaults", unrelated);
    await call("execute", "source_annotations", unrelated);
    const annotationWrite = { source_id: id, source_sha256: sha256, expected_revision: 1, action: "undo" };
    await call("execute", "annotate_source", annotationWrite);
    await call("execute", "save_source_view", { source_id: id });
    expect(control.request).toHaveBeenCalledWith("research_execute", { project, operation: "viewer_defaults", request: unrelated });
    expect(control.request).toHaveBeenCalledWith("research_execute", { project, operation: "source_annotations", request: unrelated });
    expect(control.request).toHaveBeenCalledWith("research_execute", { project, operation: "annotate_source", request: annotationWrite });
    expect(control.request).toHaveBeenLastCalledWith("research_execute", { project, operation: "save_source_view", request: { source_id: id } });
    expect(job.request).not.toHaveBeenCalled();
    expect(compute.request).not.toHaveBeenCalled();
  });

  it("rejects a late annotation read after the bound direct source closes", async () => {
    const selected = path.join(root, "stack.tiff");
    const receipt = volumeImportReceipt("stack.tiff");
    const [, control, viewer] = mocks.clients;
    await fs.writeFile(selected, "image fixture");
    mocks.open.mockResolvedValueOnce({ canceled: false, filePaths: [selected] });
    viewer.request.mockResolvedValueOnce(receipt);
    await call("open-volume-image");
    const binding = receipt.imported_sources[0];
    const request = { source_id: binding.id };
    let finish!: (value: unknown) => void;
    viewer.request.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const response = expect(call("execute", "source_annotations", request)).rejects.toThrow("no longer current");
    expect(finish).toBeTypeOf("function");
    control.request.mockResolvedValueOnce(nativeSnapshot([]));
    await call("workspace-visibility", { expected_revision: 0, sources: [{ ...binding, visible: false }], results: [] });
    finish({ ...request, source_sha256: binding.sha256, annotations: [] });
    await response;
    await call("execute", "source_annotations", request);
    expect(control.request).toHaveBeenLastCalledWith("research_execute", {
      project: bridge.getViewDocumentIdentity(), operation: "source_annotations", request,
    });
  });

  it("keeps ordinary import and its defaults on control", async () => {
    const selected = path.join(root, "stack.tif");
    const snapshot = volumeImportReceipt("stack.tif").snapshot;
    const control = mocks.clients[1], viewer = mocks.clients[2];
    mocks.request.mockImplementation(async (method: string, params: Record<string, unknown>) => {
      if (method === "research_create") await createEngineStudy(params.path as string);
      return method === "research_import" ? snapshot : {};
    });
    mocks.open.mockResolvedValueOnce({ canceled: false, filePaths: [selected] });
    await expect(call("open-images", "files")).resolves.toEqual(snapshot);
    const project = bridge.getViewDocumentIdentity();
    expect(control.request).toHaveBeenLastCalledWith("research_import", {
      project, paths: [selected], relative_paths: ["stack.tif"], kind: "files",
    }, 0);
    const request = { source_id: snapshot.sources[0].id };
    await call("execute", "viewer_defaults", request);
    expect(control.request).toHaveBeenLastCalledWith("research_execute", { project, operation: "viewer_defaults", request });
    expect(viewer.request).not.toHaveBeenCalled();
  });

  it.each(["reopen", "another study", "close source", "cancel view"])("revokes direct source routing on %s", async (boundary) => {
    const name = "stack.zarr";
    const receipt = volumeImportReceipt(name);
    const selected = path.join(root, name);
    const project = path.join(root, "Study.loci-study");
    await fs.mkdir(selected);
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create");
    const [, control, viewer] = mocks.clients;
    mocks.open.mockResolvedValueOnce({ canceled: false, filePaths: [selected] });
    viewer.request.mockResolvedValueOnce(receipt);
    await call("open-volume-image");
    const binding = receipt.imported_sources[0];
    const request = { source_id: binding.id };
    let finish!: (value: unknown) => void;
    viewer.request.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const late = expect(call("execute", "viewer_defaults", request)).rejects.toThrow("no longer current");
    expect(finish).toBeTypeOf("function");

    let currentProject = project;
    if (boundary === "reopen" || boundary === "another study") {
      if (boundary === "another study") {
        currentProject = path.join(root, "Other.loci-study");
        await createEngineStudy(currentProject);
      }
      mocks.open.mockResolvedValueOnce({ canceled: false, filePaths: [currentProject] });
      control.request.mockResolvedValueOnce(receipt.snapshot);
      await call("open");
    } else if (boundary === "close source") {
      control.request.mockResolvedValueOnce(nativeSnapshot([]));
      await call("workspace-visibility", { expected_revision: 0, sources: [{ ...binding, visible: false }], results: [] });
    } else {
      await call("cancel-view");
    }
    finish({ ...request, source_sha256: binding.sha256 });
    await late;
    await call("execute", "viewer_defaults", request);
    expect(control.request).toHaveBeenLastCalledWith("research_execute", { project: currentProject, operation: "viewer_defaults", request });
    expect(viewer.request).toHaveBeenCalledTimes(2);
    if (boundary === "cancel view") expect(mocks.clients.at(-1)!.request).not.toHaveBeenCalled();
  });

  it("falls back to control when a direct import returns the wrong source identity", async () => {
    const selected = path.join(root, "stack.zarr");
    await fs.mkdir(selected);
    mocks.open.mockResolvedValueOnce({ canceled: false, filePaths: [selected] });
    const [, control, viewer] = mocks.clients;
    const receipt = volumeImportReceipt("stack.zarr");
    const source_id = receipt.imported_sources[0].id;
    receipt.imported_sources[0].sha256 = "c".repeat(64);
    viewer.request.mockResolvedValueOnce(receipt);
    await expect(call("open-volume-image")).rejects.toThrow("exact source binding");
    await call("execute", "viewer_defaults", { source_id });
    expect(control.request).toHaveBeenLastCalledWith("research_execute", expect.objectContaining({ operation: "viewer_defaults" }));
    expect(viewer.request).toHaveBeenCalledOnce();
  });

  it.each(["2D", "3D"])("cancels reads without aborting a durable %s import or letting jobs start", async mode => {
    const selected = path.join(root, "stack.zarr");
    const receipt = volumeImportReceipt("stack.zarr");
    await fs.mkdir(selected);
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: path.join(root, "Study.loci-study") });
    await call("create");
    const [job, control, viewer] = mocks.clients;
    let finishRead!: (value: unknown) => void;
    let finishImport!: (value: unknown) => void;
    viewer.request.mockImplementationOnce(() => new Promise(resolve => { finishRead = resolve; }));
    viewer.request.mockImplementationOnce(() => new Promise(resolve => { finishImport = resolve; }));
    const read = { source_id: receipt.imported_sources[0].id };
    const active = expect(call("execute", "viewer_tile", read)).rejects.toThrow("View cancelled");
    await vi.waitFor(() => expect(finishRead).toBeTypeOf("function"));
    const queued = expect(call("execute", "viewer_volume", read)).rejects.toThrow("View cancelled");
    mocks.open.mockResolvedValueOnce({ canceled: false, filePaths: [selected] });
    const opening = mode === "2D" ? call("open-images", "ome_zarr") : call("open-volume-image");
    await vi.waitFor(() => expect(finishImport).toBeTypeOf("function"));
    expect(viewer.request.mock.calls.map(([method]) => method)).toEqual(["research_execute", "research_import"]);
    await Promise.all([queued, expect(call("new-session")).rejects.toThrow("active study operation"),
      expect(call("recovery-undo", "any")).rejects.toThrow("active study operation"),
      expect(call("execute", "run_recipe", read)).rejects.toThrow("study to finish opening")]);
    await expect(call("cancel-view")).resolves.toEqual({ cancelled: true });
    await active;
    expect(viewer.forceDispose).not.toHaveBeenCalled();
    expect(job.request).not.toHaveBeenCalled();
    expect(control.request).not.toHaveBeenCalledWith("research_submit", expect.anything());

    const closing = bridge.dispose();
    await Promise.resolve();
    expect(viewer.dispose).not.toHaveBeenCalled();
    finishRead({});
    finishImport(receipt);
    await expect(opening).resolves.toEqual(mode === "2D" ? receipt.snapshot : receipt);
    await closing;
    expect(viewer.dispose).toHaveBeenCalledOnce();
  });

  it("rejects a direct picker result returned after shutdown starts", async () => {
    let finish!: (choice: object) => void;
    const selected = path.join(root, "stack.zarr");
    await fs.mkdir(selected);
    mocks.open.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const opening = expect(call("open-volume-image")).rejects.toThrow("no longer belongs to the active opening request");
    await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
    await bridge.dispose();
    finish({ canceled: false, filePaths: [selected] });
    await opening;
    expect(mocks.request).not.toHaveBeenCalled();
    expect(mocks.clients[2].request).not.toHaveBeenCalled();
  });

  it("never lets an older viewer lane reopen a replaced study", async () => {
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: path.join(root, "Study.loci-study") });
    await call("create");
    const viewer = mocks.clients[2];
    let finish!: (value: unknown) => void;
    viewer.request.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const request = { source_id: "b".repeat(32) };
    const active = expect(call("execute", "viewer_volume", request)).rejects.toThrow("no longer current");
    await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
    const queued = expect(call("execute", "viewer_tile", request)).rejects.toThrow("study changed");

    await call("new-session");
    const project = path.join(root, "Other.loci-study");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create");
    finish({ oldVolume: true });
    await Promise.all([active, queued]);
    expect(viewer.request).toHaveBeenCalledOnce();
    await call("execute", "viewer_volume", request);
    expect(viewer.request).toHaveBeenLastCalledWith("research_execute", { project, operation: "viewer_volume", request }, 0);
  });

  it("leaves the current study intact when 3D selection is cancelled or ambiguous", async () => {
    mocks.open.mockResolvedValueOnce({ canceled: true, filePaths: [] });
    await expect(call("open-volume-image")).resolves.toBeNull();
    mocks.open.mockResolvedValueOnce({ canceled: false, filePaths: ["/one.tif", "/two.tif"] });
    await expect(call("open-volume-image")).rejects.toThrow("Choose one image file");
    await expect(call("open-volume-image", "/direct.tif")).rejects.toThrow("Use the image picker");
    const unrelated = path.join(root, "image-folder");
    await fs.mkdir(unrelated);
    mocks.open.mockResolvedValueOnce({ canceled: false, filePaths: [unrelated] });
    await expect(call("open-volume-image")).rejects.toThrow("OME-Zarr directory ending in .zarr");
    expect(mocks.request).not.toHaveBeenCalled();
    await expect(call("session-state")).resolves.toEqual({ status: "empty" });
  });

  it("allows only a UUID v4 from the trusted picker frame", async () => {
    const main = previewFrame(), other = previewFrame();
    bridge.register(event => { if (event.sender !== main.event.sender as unknown) throw new Error("Untrusted frame."); });
    await expect(other.invoke(openingId)).rejects.toThrow("Untrusted frame");
    for (const args of [["/private/stack.zarr"], [{ path: "/private/stack.zarr" }],
      ["11111111-1111-1111-8111-111111111111"], [openingId, "/private/stack.zarr"]]) {
      await expect(main.invoke(...args)).rejects.toThrow("Use the image picker");
    }
    expect(mocks.open).not.toHaveBeenCalled();
    expect(mocks.clients).toHaveLength(4);
  });

  it("sends the preview only to the invoking frame while strict import stays separate", async () => {
    const f = await openingFixture(), other = previewFrame();
    const payload = openingPreview();
    let finish!: (result: unknown) => void;
    f.viewer.request.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    mocks.request.mockImplementation(async (method: string, params: Record<string, unknown>) => {
      if (method === "research_create") await createEngineStudy(params.path as string);
      return method === "research_zarr_opening_overview" ? payload : {};
    });

    const opening = f.invoke(openingId);
    await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
    expect(f.frame.send).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(f.frame.send).toHaveBeenCalledExactlyOnceWith(previewChannel, { request_id: openingId, preview: payload }));
    expect(f.sender.send).not.toHaveBeenCalled();
    expect(other.frame.send).not.toHaveBeenCalled();
    const auxiliary = mocks.clients[4];
    expect(auxiliary.request).toHaveBeenCalledExactlyOnceWith("research_zarr_opening_overview", { path: f.selected, opening_id: openingId }, 15_000);
    expect(auxiliary.forceDispose).toHaveBeenCalledOnce();
    expect(f.viewer.request).toHaveBeenCalledExactlyOnceWith("research_import", {
      project: bridge.getViewDocumentIdentity(), paths: [f.selected], relative_paths: [path.basename(f.selected)],
      kind: "ome_zarr", include_import_receipt: true,
    }, 0);

    finish(f.receipt);
    await expect(opening).resolves.toEqual(f.receipt);
    expect(f.frame.send).toHaveBeenCalledOnce();
    expect(f.sender.eventNames()).toEqual([]);
    expect(mocks.request.mock.calls.map(([method]) => method)).toEqual(["research_create", "research_zarr_opening_overview"]);
  });

  it.each(["preview completes", "preview fails", "deadline", "cancel view", "quit"])("starts strict reimport when the preview head start ends by %s", async (boundary) => {
    const f = await openingFixture();
    const nextId = "22222222-2222-4222-8222-222222222222";
    const receipt = f.receipt;
    receipt.snapshot.sources[0].size_bytes = 3 * 1024 ** 3;
    let finishImport!: (result: unknown) => void;
    let previewStarted!: () => void;
    let finishPreview!: (result: unknown) => void, failPreview!: (error: Error) => void;
    const started = new Promise<void>(resolve => { previewStarted = resolve; });
    f.viewer.request.mockImplementationOnce(() => new Promise(resolve => { finishImport = resolve; }));
    mocks.request.mockImplementation(async (method: string, params: Record<string, unknown>) => {
      if (method === "research_create") await createEngineStudy(params.path as string);
      if (method !== "research_zarr_opening_overview") return {};
      if (params.opening_id === openingId) return openingPreview();
      return new Promise((resolve, reject) => { finishPreview = resolve; failPreview = reject; previewStarted(); });
    });
    const first = f.invoke(openingId);
    await vi.waitFor(() => expect(f.frame.send).toHaveBeenCalledExactlyOnceWith(previewChannel, { request_id: openingId, preview: openingPreview() }));
    finishImport(receipt);
    await expect(first).resolves.toEqual(receipt);

    f.frame.send.mockClear();
    f.viewer.request.mockClear().mockResolvedValueOnce(receipt);
    mocks.open.mockResolvedValueOnce({ canceled: false, filePaths: [f.selected] });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const reopened = f.invoke(nextId);
      await started;
      const auxiliary = mocks.clients[5];
      expect(auxiliary.request).toHaveBeenCalledExactlyOnceWith("research_zarr_opening_overview", { path: f.selected, opening_id: nextId }, 15_000);
      expect(f.viewer.request).not.toHaveBeenCalled();
      let closing: Promise<void> | undefined;
      switch (boundary) {
        case "preview completes": finishPreview(openingPreview(nextId)); break;
        case "preview fails": failPreview(new Error("Preview unavailable")); break;
        case "deadline":
          await vi.advanceTimersByTimeAsync(1_499);
          expect(f.viewer.request).not.toHaveBeenCalled();
          await vi.advanceTimersByTimeAsync(1);
          break;
        case "cancel view": await call("cancel-view"); break;
        case "quit": closing = bridge.dispose(); break;
      }
      await expect(reopened).resolves.toEqual(receipt);
      expect(f.viewer.request).toHaveBeenCalledExactlyOnceWith("research_import", {
        project: bridge.getViewDocumentIdentity(), paths: [f.selected], relative_paths: [path.basename(f.selected)],
        kind: "ome_zarr", include_import_receipt: true,
      }, 0);
      await closing;
      expect(auxiliary.forceDispose).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(0);
      expect(f.sender.eventNames()).toEqual([]);
      if (boundary === "preview completes") {
        expect(f.frame.send).toHaveBeenCalledExactlyOnceWith(previewChannel, { request_id: nextId, preview: openingPreview(nextId) });
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(["small store", "failed preview"])("keeps strict registration first on reopen after a %s", async (scenario) => {
    const f = await openingFixture();
    f.receipt.snapshot.sources[0].size_bytes = scenario === "small store" ? 1024 : 3 * 1024 ** 3;
    const expectedPreview = scenario === "small store" ? openingPreview() : null;
    let finishImport!: (result: unknown) => void;
    f.viewer.request.mockImplementationOnce(() => new Promise(resolve => { finishImport = resolve; }));
    mocks.request.mockImplementation(async (method: string, params: Record<string, unknown>) => {
      if (method === "research_create") await createEngineStudy(params.path as string);
      return method === "research_zarr_opening_overview" ? expectedPreview : {};
    });
    const first = f.invoke(openingId);
    await vi.waitFor(() => expect(f.frame.send).toHaveBeenCalledExactlyOnceWith(previewChannel, { request_id: openingId, preview: expectedPreview }));
    finishImport(f.receipt);
    await expect(first).resolves.toEqual(f.receipt);
    f.viewer.request.mockResolvedValueOnce(f.receipt);
    mocks.open.mockResolvedValueOnce({ canceled: false, filePaths: [f.selected] });
    await expect(f.invoke("22222222-2222-4222-8222-222222222222")).resolves.toEqual(f.receipt);
    expect(mocks.clients).toHaveLength(5);
  });

  it.each(["legacy invocation", "cancelled picker", "fast import", "TIFF"])("does not start an auxiliary worker for %s", async (scenario) => {
    const f = await openingFixture(scenario === "TIFF" ? "stack.tiff" : "stack.zarr");
    if (scenario === "cancelled picker") {
      mocks.open.mockReset().mockResolvedValueOnce({ canceled: true, filePaths: [] });
      await expect(f.invoke(openingId)).resolves.toBeNull();
    } else if (scenario === "legacy invocation") {
      f.viewer.request.mockResolvedValueOnce(f.receipt);
      await expect(f.invoke()).resolves.toEqual(f.receipt);
    } else {
      f.viewer.request.mockResolvedValueOnce(f.receipt);
      await expect(f.invoke(openingId)).resolves.toEqual(f.receipt);
    }
    expect(f.sender.eventNames()).toEqual([]);
    expect(f.frame.send).not.toHaveBeenCalled();
    expect(mocks.clients).toHaveLength(4);
  });

  it.each(["unavailable", "timeout", "wrong ID", "wrong inventory", "extra private field", "oversize"])("clears %s preview while strict import continues", async (scenario) => {
    const f = await openingFixture();
    const payload = openingPreview();
    let finish!: (result: unknown) => void;
    f.viewer.request.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    mocks.request.mockImplementation(async (method: string, params: Record<string, unknown>) => {
      if (method === "research_create") await createEngineStudy(params.path as string);
      if (method !== "research_zarr_opening_overview") return {};
      if (scenario === "unavailable") throw new Error("Unavailable.");
      if (scenario === "timeout") throw new Error("The research_zarr_opening_overview operation timed out.");
      if (scenario === "wrong ID") return { ...payload, opening_id: "22222222-2222-4222-8222-222222222222" };
      if (scenario === "wrong inventory") return { ...payload, source_inventory_sha256: "unverified" };
      if (scenario === "extra private field") return { ...payload, context: { ...payload.context, source_id: "x", path: f.selected } };
      return { ...payload, context: { ...payload.context, dimensions_xyz: [97, 1, 1] } };
    });
    const opening = f.invoke(openingId);
    await vi.waitFor(() => expect(f.frame.send).toHaveBeenCalledExactlyOnceWith(previewChannel, { request_id: openingId, preview: null }));
    expect(mocks.clients[4].forceDispose).toHaveBeenCalledOnce();
    expect(f.viewer.forceDispose).not.toHaveBeenCalled();
    finish(f.receipt);
    await expect(opening).resolves.toEqual(f.receipt);
  });

  it.each(["import succeeds", "import fails", "navigation", "crash", "destroy", "cancel view", "quit", "force quit"])("reclaims the preview worker when %s", async (boundary) => {
    const f = await openingFixture();
    let finishImport!: (result: unknown) => void, rejectImport!: (error: Error) => void;
    let finishPreview!: (result: unknown) => void;
    f.viewer.request.mockImplementationOnce(() => new Promise((resolve, reject) => { finishImport = resolve; rejectImport = reject; }));
    mocks.request.mockImplementation(async (method: string, params: Record<string, unknown>) => {
      if (method === "research_create") await createEngineStudy(params.path as string);
      if (method === "research_zarr_opening_overview") return new Promise(resolve => { finishPreview = resolve; });
      return {};
    });
    const opening = f.invoke(openingId);
    const result = boundary === "import fails" ? expect(opening).rejects.toThrow("Strict import failed") : expect(opening).resolves.toEqual(f.receipt);
    await vi.waitFor(() => expect(finishPreview).toBeTypeOf("function"));
    const auxiliary = mocks.clients[4];
    let closing: Promise<void> | undefined;
    switch (boundary) {
      case "import succeeds": finishImport(f.receipt); await result; break;
      case "import fails": rejectImport(new Error("Strict import failed")); await result; break;
      case "navigation": f.sender.emit("did-start-navigation", { isMainFrame: true }); break;
      case "crash": f.sender.emit("render-process-gone"); break;
      case "destroy": f.sender.emit("destroyed"); break;
      case "cancel view": await call("cancel-view"); break;
      case "quit": closing = bridge.dispose(); break;
      case "force quit": bridge.forceDispose(); break;
    }
    expect(auxiliary.forceDispose).toHaveBeenCalledOnce();
    if (boundary !== "force quit") expect(f.viewer.forceDispose).not.toHaveBeenCalled();
    finishPreview(openingPreview());
    if (boundary !== "import fails" && boundary !== "import succeeds") finishImport(f.receipt);
    await result;
    await closing;
    if (boundary === "import fails" || boundary === "cancel view") {
      expect(f.frame.send).toHaveBeenCalledExactlyOnceWith(previewChannel, { request_id: openingId, preview: null });
    } else expect(f.frame.send).not.toHaveBeenCalled();
    expect(f.sender.eventNames()).toEqual([]);
  });

  it("ignores the previous preview after a new request begins on the same frame", async () => {
    const f = await openingFixture();
    const nextId = "22222222-2222-4222-8222-222222222222";
    const nextPreview = { ...openingPreview(), opening_id: nextId };
    let finishImport!: (result: unknown) => void, finishFirstPreview!: (result: unknown) => void;
    const holdImport = () => new Promise(resolve => { finishImport = resolve; });
    f.viewer.request.mockImplementationOnce(holdImport).mockImplementationOnce(holdImport);
    mocks.request.mockImplementation(async (method: string, params: Record<string, unknown>) => {
      if (method === "research_create") await createEngineStudy(params.path as string);
      if (method !== "research_zarr_opening_overview") return {};
      return params.opening_id === nextId ? nextPreview : new Promise(resolve => { finishFirstPreview = resolve; });
    });
    const first = f.invoke(openingId);
    await vi.waitFor(() => expect(finishFirstPreview).toBeTypeOf("function"));
    finishImport(f.receipt);
    await first;

    mocks.open.mockResolvedValueOnce({ canceled: false, filePaths: [f.selected] });
    const second = f.invoke(nextId);
    finishFirstPreview(openingPreview());
    await vi.waitFor(() => expect(f.frame.send).toHaveBeenCalledExactlyOnceWith(previewChannel, { request_id: nextId, preview: nextPreview }));
    finishImport(f.receipt);
    await expect(second).resolves.toEqual(f.receipt);
  });

  it("recursively enumerates a bounded image folder before importing files", async () => {
    const folder = path.join(root, "Acquisition");
    await fs.mkdir(path.join(folder, "field-2"), { recursive: true });
    await fs.mkdir(path.join(folder, ".hidden"));
    const first = path.join(folder, "field-2", "image-2.tif");
    const second = path.join(folder, "field-2", "image-10.png");
    await Promise.all([
      fs.writeFile(first, "pixels"),
      fs.writeFile(second, "pixels"),
      fs.writeFile(path.join(folder, ".hidden", "ignored.tif"), "pixels"),
      fs.writeFile(path.join(folder, "notes.txt"), "notes"),
    ]);
    mocks.open.mockResolvedValueOnce({ canceled: false, filePaths: [folder] });

    await call("open-images", "folder");
    expect(mocks.request).toHaveBeenLastCalledWith("research_import", expect.objectContaining({
      paths: [first, second],
      relative_paths: ["field-2/image-2.tif", "field-2/image-10.png"],
      import_root: folder,
      kind: "files",
    }), 0);
    mocks.open.mockResolvedValueOnce({ canceled: true, filePaths: [] });
    await expect(call("open-volume-image")).resolves.toBeNull();
    expect(mocks.open).toHaveBeenLastCalledWith(expect.objectContaining({ defaultPath: await fs.realpath(folder) }));
  });

  it("excludes prior Loci export bundles while retaining ordinary similarly named folders", async () => {
    const folder = path.join(root, "Acquisition");
    const priorExport = path.join(folder, "previous_loci");
    const ordinary = path.join(folder, "control_loci");
    await Promise.all([
      fs.mkdir(priorExport, { recursive: true }),
      fs.mkdir(ordinary, { recursive: true }),
    ]);
    const source = path.join(folder, "field.png");
    const ignored = path.join(priorExport, "old-overlay.png");
    const retained = path.join(ordinary, "control.png");
    await Promise.all([
      fs.writeFile(source, "pixels"),
      fs.writeFile(ignored, "export pixels"),
      fs.writeFile(retained, "control pixels"),
      fs.writeFile(path.join(priorExport, "loci-export.json"), JSON.stringify({
        bundle_kind: "loci-export",
      })),
    ]);
    mocks.open.mockResolvedValueOnce({ canceled: false, filePaths: [folder] });

    await call("open-images", "folder");
    expect(mocks.request).toHaveBeenLastCalledWith("research_import", expect.objectContaining({
      paths: [retained, source],
      kind: "files",
    }), 0);
    expect(JSON.stringify(mocks.request.mock.calls)).not.toContain(ignored);
  });

  it("rejects ambiguous directory routes before allocating a managed study", async () => {
    const dicomFolder = path.join(root, "DICOM");
    await fs.mkdir(dicomFolder);
    await fs.writeFile(path.join(dicomFolder, "slice.dcm"), "dicom");
    mocks.open.mockResolvedValueOnce({ canceled: false, filePaths: [dicomFolder] });
    await expect(call("open-images", "folder")).rejects.toThrow("DICOM import route");

    const zarrFolder = path.join(root, "volume.zarr");
    await fs.mkdir(zarrFolder);
    mocks.open.mockResolvedValueOnce({ canceled: false, filePaths: [zarrFolder] });
    await expect(call("open-images", "folder")).rejects.toThrow("OME-Zarr import route");
    expect(mocks.request).not.toHaveBeenCalled();
    await expect(call("session-state")).resolves.toEqual({ status: "empty" });
  });

  it("retains a managed recovery session when first-image import fails", async () => {
    const source = path.join(root, "cells.tif");
    await fs.writeFile(source, "source pixels");
    mocks.open.mockResolvedValueOnce({ canceled: false, filePaths: [source] });
    mocks.request.mockImplementation(async (method: string, params: Record<string, unknown>) => {
      if (method === "research_create") {
        await createEngineStudy(params.path as string);
        return {};
      }
      if (method === "research_import") throw new Error("decoder rejected the image");
      return {};
    });

    await expect(call("open-images", "files")).rejects.toThrow("decoder rejected");
    const state = await call("session-state") as Record<string, unknown>;
    expect(state).toMatchObject({ status: "ready", storage: "managed", saved: false });
    expect(JSON.stringify(state)).not.toContain(root);
    expect(await call("recovery-list") as unknown[]).toHaveLength(1);
    expect(await fs.readFile(source, "utf8")).toBe("source pixels");
  });

  it("persists an eleven-source queue before execution and rediscovers untouched work after restart", async () => {
    const project = path.join(root, "Batch study.loci-study");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create");
    const sources = Array.from({ length: 11 }, (_, index) => ({
      id: (index + 1).toString(16).padStart(32, "0"),
      name: `Field ${index + 1}`,
      sha256: (index + 17).toString(16).padStart(64, "0"),
      metadata: {},
    }));
    const jobs: ResearchJob[] = [];
    mocks.request.mockImplementation(async (method: string, params: Record<string, unknown>) => {
      if (method === "research_navigation_snapshot") return nativeSnapshot(sources, jobs);
      if (method === "research_submit_batch") {
        const saved = batchReceipt(params);
        jobs.push(...saved.jobs);
        return saved;
      }
      if (method === "research_submit") {
        const created = durableJob({
          id: (jobs.length + 101).toString(16).padStart(32, "0"),
          requestKey: params.request_key as string,
          requestHash: (jobs.length + 201).toString(16).padStart(64, "0"),
          operation: params.operation as string,
          request: params.request as Record<string, unknown>,
        });
        jobs.push(created);
        return created;
      }
      if (method === "research_run") {
        const active = jobs.find((job) => job.id === params.job_id)!;
        active.state = "succeeded";
        active.progress = 1;
        active.result_ids = ["f".repeat(32)];
        return { job: active };
      }
      return {};
    });
    const tasks = sources.map((source) => ({
      operation: "run_recipe" as const,
      source: { id: source.id, sha256: source.sha256 },
      request: { source_id: source.id, selection: {}, recipe: {} },
    }));

    const submitted = await call("batch-submit", tasks) as { batch_id: string; jobs: ResearchJob[] };
    expect(submitted.jobs).toHaveLength(11);
    expect(mocks.request.mock.calls.filter(([method]) => method === "research_submit_batch"))
      .toHaveLength(1);
    expect(submitted.jobs.map(job => job.batch_field?.index)).toEqual(tasks.map((_, index) => index));
    expect(mocks.request.mock.calls.some(([method]) => method === "research_run")).toBe(false);

    mocks.handlers.clear();
    new ResearchBridge().register(() => {});
    const reopened = await call("snapshot") as ResearchSnapshot;
    expect(reopened.jobs.map((job) => job.state)).toEqual(Array(11).fill("queued"));
    const resumed = await call("batch-resume", submitted.batch_id) as { jobs: ResearchJob[] };
    expect(resumed.jobs).toHaveLength(11);
    expect(mocks.request.mock.calls.filter(([method]) => method === "research_submit_batch"))
      .toHaveLength(1);
    expect(mocks.request.mock.calls.filter(([method]) => method === "research_submit")).toHaveLength(0);
    await call("batch-run", submitted.batch_id, resumed.jobs[0].id);
    expect(jobs.filter((job) => job.state === "succeeded")).toHaveLength(1);
    expect(jobs.filter((job) => job.state === "queued")).toHaveLength(10);
  });

  it("resumes only interrupted work and retries failed or cancelled exact requests without duplicating success", async () => {
    const project = path.join(root, "Retry study.loci-study");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create");
    const source = {
      id: "b".repeat(32), name: "Cells", sha256: "c".repeat(64), metadata: {},
    };
    const batchId = "a".repeat(32);
    const recipeRequest = { source_id: source.id, selection: {}, recipe: {} };
    const cellposeRequest = {
      source_id: source.id,
      selection: {},
      profile_id: "cellpose-sam-v2",
      settings: { device: "mps" },
      measurement_channels: [0],
      working_bytes: 512 * 1024 ** 2,
    };
    const jobs = [
      durableJob({ id: "1".repeat(32), requestKey: `loci-batch:${batchId}:initial:00000`,
        requestHash: "1".repeat(64), state: "interrupted", request: recipeRequest }),
      durableJob({ id: "2".repeat(32), requestKey: `loci-batch:${batchId}:initial:00001`,
        requestHash: "2".repeat(64), state: "failed", operation: "cellpose_run",
        request: { source_id: source.id, task_request: cellposeRequest } }),
      durableJob({ id: "3".repeat(32), requestKey: `loci-batch:${batchId}:initial:00002`,
        requestHash: "3".repeat(64), state: "cancelled", request: recipeRequest }),
      durableJob({ id: "4".repeat(32), requestKey: `loci-batch:${batchId}:initial:00003`,
        requestHash: "4".repeat(64), state: "succeeded", request: recipeRequest }),
    ];
    let created = 0;
    mocks.request.mockImplementation(async (method: string, params: Record<string, unknown>) => {
      if (method === "research_navigation_snapshot") return nativeSnapshot([source], jobs);
      if (method === "research_submit") {
        created += 1;
        const added = durableJob({
          id: (created + 10).toString(16).padStart(32, "0"),
          requestKey: params.request_key as string,
          requestHash: params.operation === "cellpose_run" ? "2".repeat(64) :
            (params.request_key as string).includes(":resume:") ? "1".repeat(64) : "3".repeat(64),
          operation: params.operation as string,
          request: params.operation === "cellpose_run"
            ? { source_id: source.id, task_request: params.request }
            : params.request as Record<string, unknown>,
        });
        jobs.push(added);
        return added;
      }
      return {};
    });

    await call("batch-resume", batchId);
    const resumeCalls = mocks.request.mock.calls.filter(
      ([method, params]) => method === "research_submit" &&
        ((params as Record<string, unknown>).request_key as string).includes(":resume:"),
    );
    expect(resumeCalls).toHaveLength(1);
    expect(resumeCalls[0][1]).toMatchObject({ operation: "run_recipe", request: recipeRequest });

    await call("batch-retry", batchId);
    const retryCalls = mocks.request.mock.calls.filter(
      ([method, params]) => method === "research_submit" &&
        ((params as Record<string, unknown>).request_key as string).includes(":retry:"),
    );
    expect(retryCalls).toHaveLength(2);
    expect(retryCalls.find(([, params]) =>
      (params as Record<string, unknown>).operation === "cellpose_run")?.[1])
      .toMatchObject({ request: cellposeRequest });
    expect(retryCalls.some(([, params]) =>
      (params as Record<string, unknown>).request_key ===
        `loci-batch:${batchId}:initial:00003`)).toBe(false);

    await call("batch-retry", batchId);
    expect(mocks.request.mock.calls.filter(
      ([method, params]) => method === "research_submit" &&
        ((params as Record<string, unknown>).request_key as string).includes(":retry:"),
    )).toHaveLength(2);
  });

  async function mappedBatchStudy() {
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: path.join(root, "Mapped.loci-study") });
    await call("create");
    const batchId = "a".repeat(32);
    const sources = ["1", "2", "3", "4"].map(id => ({
      id: id.repeat(32), name: `Field ${id}`, sha256: id.repeat(64), metadata: {},
    }));
    const channel = (index: number, name: string) => ({ index, name, acquisition_name: name });
    const definition = { name: "Saved workflow" }, recipe_sha256 = "e".repeat(64);
    const requests = sources.map((source, index) => ({
      source_id: source.id, source_sha256: source.sha256, workflow_id: "b".repeat(32),
      workflow_revision: 2, definition_sha256: "c".repeat(64),
      selection: { c: index % 2, x: 0, y: 0, width: 32, height: 32, z: 0, t: 0, level: 0 },
      channel_roles: {
        reference_source_id: sources[0].id, reference_source_sha256: sources[0].sha256,
        segmentation: { reference: channel(0, "Structure"), assigned: channel(index % 2, "Structure") },
        measurement: { reference: channel(1, "Reporter"), assigned: channel(1 - index % 2, "Reporter") },
      },
    }));
    const states = ["succeeded", "interrupted", "queued", "failed"] as const;
    const jobs = requests.map((request, index) => durableJob({
      id: String(index + 1).repeat(32), state: states[index], operation: "workflow_run",
      requestHash: String(index + 1).repeat(64), requestKey: `loci-batch:${batchId}:initial:0000${index}`,
      request: { source_id: request.source_id, task_request: request, workflow_context: { ...request, definition, recipe_sha256 } },
    }));
    const resolve = (request: typeof requests[number]) => ({
      ...request, definition, recipe_sha256,
      workflow: { id: request.workflow_id, revision: request.workflow_revision, definition_sha256: request.definition_sha256 },
      recipe: { measurement_channels: [request.channel_roles.measurement.assigned.index] },
    });
    const preflight = vi.fn(resolve);
    const submit = vi.fn((request: typeof requests[number], key: string) => {
      const prior = jobs.find(job => job.request.source_id === request.source_id)!;
      expect(request).toEqual(prior.request.task_request);
      const created = durableJob({ id: (jobs.length + 10).toString(16).padStart(32, "0"),
        operation: prior.operation, request: prior.request, requestHash: prior.request_hash, requestKey: key });
      jobs.push(created);
      return created;
    });
    const run = vi.fn((id: string) => {
      const job = jobs.find(item => item.id === id)!;
      job.state = "succeeded";
      job.result_ids = ["9".repeat(32)];
      return { job };
    });
    mocks.request.mockImplementation(async (method: string, params: Record<string, unknown>) => {
      if (method === "research_navigation_snapshot") return nativeSnapshot(sources, jobs);
      if (method === "research_execute") {
        expect(params.operation).toBe("workflow_preflight");
        return preflight(params.request as typeof requests[number]);
      }
      if (method === "research_submit_batch")
        return batchReceipt(params, (request, key) => submit(request as typeof requests[number], key));
      if (method === "research_submit") return submit(params.request as typeof requests[number], String(params.request_key));
      if (method === "research_run") return run(String(params.job_id));
      throw new Error("Unexpected batch operation " + method);
    });
    return { batchId, jobs, sources, requests, resolve, preflight, submit, run };
  }

  it("preflights interrupted and untouched mapped fields before replacing or executing any attempt", async () => {
    const { batchId, jobs, requests, preflight, resolve, submit, run } = await mappedBatchStudy();
    preflight.mockImplementation(request => {
      if (request.source_id === requests[2].source_id) throw new Error("Assigned channel was renamed");
      return resolve(request);
    });
    await expect(call("batch-resume", batchId)).rejects.toThrow("Assigned channel was renamed");
    expect(preflight.mock.calls.map(([request]) => request)).toEqual([requests[1], requests[2]]);
    preflight.mockImplementation(request => {
      const resolved = resolve(request);
      if (request.source_id === requests[2].source_id) resolved.recipe_sha256 = "f".repeat(64);
      return resolved;
    });
    await expect(call("batch-resume", batchId)).rejects.toThrow("plan a new batch");
    await expect(call("batch-run", batchId, jobs[2].id)).rejects.toThrow("check all remaining fields");
    expect(submit).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });

  it("requires fresh mapped preflight after reopening and dispatches only the remaining field", async () => {
    const { sources, requests, preflight, submit, run } = await mappedBatchStudy();
    const tasks = requests.slice(0, 2).map((request, index) => ({
      operation: "workflow_run", source: { id: sources[index].id, sha256: sources[index].sha256 },
      request: { ...request, selection: { ...request.selection, z_stop: undefined } },
    }));
    const { batch_id, jobs } = await call("batch-submit", tasks) as { batch_id: string; jobs: ResearchJob[] };
    expect(tasks[0].request.selection).toHaveProperty("z_stop");
    expect(preflight.mock.calls[0][0].selection).not.toHaveProperty("z_stop");
    await call("batch-run", batch_id, jobs[0].id);
    mocks.handlers.clear();
    new ResearchBridge().register(() => {});
    await call("snapshot");
    await expect(call("batch-run", batch_id, jobs[1].id)).rejects.toThrow("check all remaining fields");
    preflight.mockClear();
    const resumed = await call("batch-resume", batch_id) as { jobs: ResearchJob[] };
    expect(resumed.jobs).toEqual([jobs[1]]);
    expect(preflight).toHaveBeenCalledExactlyOnceWith(requests[1]);
    await call("batch-run", batch_id, jobs[1].id);
    expect(await call("batch-resume", batch_id)).toEqual({ batch_id, jobs: [] });
    expect(submit).toHaveBeenCalledTimes(2);
    expect(run.mock.calls).toEqual([[jobs[0].id], [jobs[1].id]]);
  });

  it("refuses a changed target or completed reference before mapped recovery", async () => {
    const { batchId, sources, requests, preflight, submit, run } = await mappedBatchStudy();
    sources[2].sha256 = "f".repeat(64);
    await expect(call("batch-resume", batchId)).rejects.toThrow("workflow source changed");
    sources[2].sha256 = requests[2].source_sha256;
    sources[0].sha256 = "f".repeat(64);
    await expect(call("batch-retry", batchId)).rejects.toThrow("reference source changed");
    expect(preflight).not.toHaveBeenCalled();
    expect(submit).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });

  it("returns only the command's queued fields and never revives a cancelled resume or repeats a result", async () => {
    const { batchId, jobs, preflight, requests, submit, run } = await mappedBatchStudy();
    const recover = async (phase: "resume" | "retry") =>
      (await call("batch-" + phase, batchId) as { jobs: ResearchJob[] }).jobs;
    const resumed = await recover("resume");
    expect(resumed.map(job => job.request_hash)).toEqual([jobs[1].request_hash, jobs[2].request_hash]);
    expect(resumed[1].id).toBe(jobs[2].id);
    expect(resumed[0].request_key).toBe(`loci-batch:${batchId}:resume:${jobs[1].id}`);
    expect(submit).toHaveBeenCalledOnce();
    expect(await recover("resume")).toEqual(resumed);
    resumed[0].state = "cancelled";
    expect(await recover("resume")).toEqual([jobs[2]]);
    preflight.mockClear();
    const retried = await recover("retry");
    expect(preflight.mock.calls.map(([request]) => request)).toEqual([requests[1], requests[3]]);
    expect(retried.map(job => job.request_hash)).toEqual([jobs[1].request_hash, jobs[3].request_hash]);
    await expect(call("batch-run", batchId, jobs[2].id)).rejects.toThrow("check all remaining fields");
    expect(await recover("retry")).toEqual([]);
    expect(submit).toHaveBeenCalledTimes(3);
    const [first, duplicate] = await Promise.allSettled([
      call("batch-run", batchId, retried[0].id), call("batch-run", batchId, retried[0].id),
    ]);
    expect(first.status).toBe("fulfilled");
    expect(duplicate.status).toBe("rejected");
    await call("batch-run", batchId, retried[0].id);
    const stale = { ...retried[0], id: "d".repeat(32), state: "queued" as const, result_ids: [],
      request_key: `loci-batch:${batchId}:retry:${"d".repeat(32)}` };
    jobs.push(stale);
    expect(await recover("resume")).toEqual([jobs[2], retried[1]]);
    await expect(call("batch-run", batchId, stale.id)).rejects.toThrow("already owns");
    expect(run).toHaveBeenCalledExactlyOnceWith(retried[0].id);
  });

  it("rejects a mapped replacement whose exact request hash changed after preflight", async () => {
    const { batchId, submit, jobs, run } = await mappedBatchStudy();
    submit.mockImplementationOnce((_request, key) => ({ ...jobs[3], request_key: key, request_hash: "f".repeat(64) }));
    await expect(call("batch-retry", batchId)).rejects.toThrow("does not match the exact batch request");
    expect(run).not.toHaveBeenCalled();
  });

  it("recovers a queued mapped retry after losing its acknowledgement without submitting it twice", async () => {
    const { batchId, submit, jobs, run } = await mappedBatchStudy();
    const persist = submit.getMockImplementation()!;
    submit.mockImplementationOnce((request, key) => {
      persist(request, key);
      throw new Error("Lost acknowledgement");
    });
    await expect(call("batch-retry", batchId)).rejects.toThrow("Lost acknowledgement");
    const queued = jobs.at(-1)!;
    expect(queued.request_hash).toBe(jobs[3].request_hash);
    expect(await call("batch-retry", batchId)).toEqual({ batch_id: batchId, jobs: [] });
    const resumed = await call("batch-resume", batchId) as { jobs: ResearchJob[] };
    expect(resumed.jobs.filter(job => job.request_hash === queued.request_hash)).toEqual([queued]);
    expect(submit.mock.calls.filter(([, key]) => key.includes(":retry:"))).toHaveLength(1);
    await call("batch-run", batchId, queued.id);
    await call("batch-run", batchId, queued.id);
    expect(run).toHaveBeenCalledExactlyOnceWith(queued.id);
  });

  it("returns null plus structured recovery state when a remembered saved study moved", async () => {
    const source = path.join(root, "cells.tif");
    await fs.writeFile(source, "source pixels");
    mocks.open.mockResolvedValueOnce({ canceled: false, filePaths: [source] });
    await call("open-images", "files");
    const saved = path.join(root, "Named study.loci-study");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: saved });
    await call("save-as");
    await fs.rm(saved, { recursive: true });

    mocks.handlers.clear();
    new ResearchBridge().register(() => {});
    await expect(call("snapshot")).resolves.toBeNull();
    await expect(call("session-state")).resolves.toMatchObject({
      status: "recoverable", reason: "saved-study-missing", canKeep: true,
    });
  });

  it("leaves work in Recent, keeps cancelled image opening empty, and starts the next import separately", async () => {
    const saved = path.join(root, "Prior saved.loci-study");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: saved });
    await call("create");

    await expect(call("new-session")).resolves.toEqual({ status: "empty" });
    await expect(call("session-state")).resolves.toEqual({ status: "empty" });
    const recent = await call("recovery-list") as Array<{ sessionId: string; storage: string }>;
    expect(recent).toHaveLength(1);
    expect(recent[0]).toMatchObject({ storage: "saved" });

    mocks.open.mockResolvedValueOnce({ canceled: true, filePaths: [] });
    await expect(call("open-images", "files")).resolves.toBeNull();
    await expect(call("session-state")).resolves.toEqual({ status: "empty" });
    await expect(call("recovery-list") as Promise<unknown[]>).resolves.toHaveLength(1);

    const source = path.join(root, "next-image.tif");
    await fs.writeFile(source, "next source pixels");
    mocks.open.mockResolvedValueOnce({ canceled: false, filePaths: [source] });
    await call("open-images", "files");
    const importCall = mocks.request.mock.calls.findLast(([method]) => method === "research_import");
    const nextProject = importCall?.[1].project as string;
    expect(nextProject).not.toBe(saved);
    expect(nextProject).toMatch(new RegExp(`${path.join(root, "sessions").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}.*\\.loci-study$`));
    expect(importCall?.[1]).toMatchObject({ paths: [source], kind: "files" });
    await expect(call("recovery-list") as Promise<unknown[]>).resolves.toHaveLength(2);
  });

  it("opens a saved study with one navigation snapshot and uses it again on refresh", async () => {
    const project = path.join(root, "Saved history.loci-study");
    await createEngineStudy(project);
    mocks.open.mockResolvedValueOnce({ canceled: false, filePaths: [project] });
    const initial = { project: { title: "Saved history" }, results: [], jobs: [] };
    const refreshed = { ...initial, jobs: [{ state: "queued" }] };
    mocks.request.mockResolvedValueOnce(initial).mockResolvedValueOnce(refreshed);

    await expect(call("open")).resolves.toEqual(initial);
    expect(mocks.request).toHaveBeenCalledExactlyOnceWith("research_navigation_snapshot", { project });
    await expect(call("snapshot")).resolves.toEqual(refreshed);
    expect(mocks.request).toHaveBeenCalledTimes(2);
    expect(mocks.request).toHaveBeenLastCalledWith("research_navigation_snapshot", { project });
  });

  it("binds activity to the native study and drops replies across a same-path reopen", async () => {
    const project = path.join(root, "Live history.loci-study");
    await createEngineStudy(project);
    const project_id = "a".repeat(32), cursor = "b".repeat(32);
    const snapshot = { project: { project_id }, results: [], jobs: [] };
    mocks.open.mockResolvedValue({ canceled: false, filePaths: [project] });
    mocks.request.mockResolvedValue(snapshot);
    await call("open");
    mocks.request.mockClear();
    await expect(call("activity", project, null)).rejects.toThrow("activity cursor");
    await expect(call("activity", project_id, "x".repeat(33))).rejects.toThrow("activity cursor");
    await expect(call("activity", project_id, cursor, "extra")).rejects.toThrow("activity cursor");
    expect(mocks.request).not.toHaveBeenCalled();
    const update = { kind: "idle", project_id, cursor };
    mocks.request.mockResolvedValueOnce(update);
    await expect(call("activity", project_id, cursor)).resolves.toEqual(update);
    expect(mocks.request).toHaveBeenCalledExactlyOnceWith("research_activity", { project, project_id, cursor });
    mocks.request.mockResolvedValueOnce({ ...update, project_id: "f".repeat(32) });
    await expect(call("activity", project_id, cursor)).rejects.toThrow("different study");
    let resolve!: (value: unknown) => void;
    mocks.request.mockReturnValueOnce(new Promise(yes => { resolve = yes; }));
    const previous = call("activity", project_id, cursor);
    await call("open");
    resolve(update);
    await expect(previous).resolves.toBeNull();
  });

  it("reopens a ready recent saved study from its saved location", async () => {
    const saved = path.join(root, "Ready saved.loci-study");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: saved });
    await call("create");
    await call("new-session");
    const [recent] = await call("recovery-list") as Array<{ sessionId: string }>;

    await call("recovery-keep", recent.sessionId);
    expect(mocks.request).toHaveBeenLastCalledWith("research_navigation_snapshot", { project: saved });
    await expect(call("session-state")).resolves.toMatchObject({
      status: "ready",
      storage: "saved",
      sessionId: recent.sessionId,
    });
  });

  it("keeps the prior active study and Recent work order if the chosen recent study cannot open", async () => {
    const broken = path.join(root, "Unavailable study.loci-study");
    const working = path.join(root, "Current cells.loci-study");
    for (const project of [broken, working]) {
      mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
      await call("create");
    }
    const recent = await call("recovery-list") as Array<{ sessionId: string; title: string }>;
    const before = await fs.readFile(path.join(root, "research-study.json"));
    mocks.request.mockRejectedValueOnce(new Error("Study database is missing"));
    await expect(call("recovery-keep", recent[1].sessionId)).rejects.toThrow("Study database is missing");
    expect(await fs.readFile(path.join(root, "research-study.json"))).toEqual(before);
    await expect(call("session-state")).resolves.toMatchObject({ sessionId: recent[0].sessionId });
    await call("snapshot");
    expect(mocks.request).toHaveBeenLastCalledWith("research_navigation_snapshot", { project: working });
    await call("recovery-keep", recent[1].sessionId);
    await expect(call("session-state")).resolves.toMatchObject({ sessionId: recent[1].sessionId });
  });

  it("rejects leaving the active session while a main-process job is running", async () => {
    const project = path.join(root, "Busy.loci-study");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create");
    const jobId = "b".repeat(32);
    let finishRun!: (value: unknown) => void;
    mocks.request.mockImplementation(async (method: string) => {
      if (method === "research_submit") return { id: jobId };
      if (method === "research_run") return new Promise((resolve) => {
        finishRun = resolve;
      });
      return {};
    });
    const running = call("execute", "cellpose_run", { source_id: "a".repeat(32) });
    await vi.waitFor(() => expect(finishRun).toBeTypeOf("function"));

    await expect(call("new-session")).rejects.toThrow(
      "Finish or cancel the active study operation first.",
    );
    await expect(call("session-state")).resolves.toMatchObject({
      status: "ready",
      storage: "saved",
    });
    finishRun({});
    await running;
  });

  it("preserves the prior active study when an explicitly opened path is unsafe", async () => {
    const project = path.join(root, "Prior.loci-study");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create");
    const linked = path.join(root, "Linked.loci-study");
    await fs.symlink(project, linked, process.platform === "win32" ? "junction" : "dir");
    mocks.open.mockResolvedValueOnce({ canceled: false, filePaths: [linked] });

    await expect(call("open")).rejects.toThrow("plain study directory");
    await expect(call("session-state")).resolves.toMatchObject({
      status: "ready", title: "Prior", storage: "saved",
    });
    await call("snapshot");
    expect(mocks.request).toHaveBeenLastCalledWith("research_navigation_snapshot", { project });
  });

  it("uses the active study and native destination for an upgrade without switching", async () => {
    const project = path.join(root, "Original.loci-study");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create");
    const candidate = path.join(root, "Upgraded");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: candidate });
    await expect(call("upgrade-study-copy")).resolves.toBe(true);
    expect(mocks.request).toHaveBeenLastCalledWith("research_project_upgrade_copy", {
      project, destination: candidate + ".loci-study",
    }, 0);
    await call("snapshot");
    expect(mocks.request).toHaveBeenLastCalledWith("research_navigation_snapshot", { project });
  });

  it("does not switch the active study when Save As collides", async () => {
    const project = path.join(root, "Prior.loci-study");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create");
    const collision = path.join(root, "Existing.loci-study");
    await fs.mkdir(collision);
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: collision });

    await expect(call("save-as")).rejects.toThrow();
    await call("snapshot");
    expect(mocks.request).toHaveBeenLastCalledWith("research_navigation_snapshot", { project });
  });

  it.each(["save-as", "upgrade-study-copy"])("reports an uncertain %s publication and keeps the original study open", async (operation) => {
    const project = path.join(root, "Original.loci-study");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create");
    const copy = path.join(root, "Copy.loci-study");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: copy });
    mocks.request.mockImplementationOnce(async () => {
      await createEngineStudy(copy);
      throw new EngineWorkerInterruptedError("The analysis engine stopped unexpectedly (SIGKILL).");
    });
    await expect(call(operation)).rejects.toThrow(/lost the save response.+Open study/);
    await call("snapshot");
    expect(mocks.request).toHaveBeenLastCalledWith("research_navigation_snapshot", { project });
    expect((await fs.stat(copy)).isDirectory()).toBe(true);
  });

  it("reports the known saved copy when updating Recent work fails after Save As", async () => {
    const project = path.join(root, "Original.loci-study");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create");
    const copy = path.join(root, "Saved copy.loci-study");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: copy });
    vi.spyOn(ManagedResearchSessionStore.prototype, "rememberSaved").mockRejectedValueOnce(new Error("EACCES"));
    await expect(call("save-as")).rejects.toThrow(/study copy was saved.+original is still open/);
    await call("snapshot");
    expect(mocks.request).toHaveBeenLastCalledWith("research_navigation_snapshot", { project });
    mocks.open.mockResolvedValueOnce({ canceled: false, filePaths: [copy] });
    await call("open");
    await expect(call("session-state")).resolves.toMatchObject({ title: "Saved copy", storage: "saved" });
  });

  it("imports a main-validated legacy project into a fresh managed study", async () => {
    const legacy = path.join(root, "Legacy.loci-project");
    mocks.open.mockResolvedValueOnce({ canceled: false, filePaths: [legacy] });
    const prepared = {
      legacy_project: { project_id: "project_1", title: "Legacy", revision: 2, sha256: sha },
      items: [{ legacy_source_id: "source_1" }],
    };
    mocks.prepareLegacy.mockResolvedValueOnce(prepared);
    mocks.request.mockImplementationOnce(async (method: string, params: Record<string, unknown>) => {
      expect(method).toBe("research_create");
      await createEngineStudy(params.path as string);
      return {};
    });
    mocks.request.mockResolvedValueOnce({ snapshot: {}, receipt: { sources: [] } });

    await expect(call("import-legacy-project")).resolves.toEqual({
      snapshot: {}, receipt: { sources: [] },
    });
    expect(mocks.prepareLegacy).toHaveBeenCalledWith(
      legacy, path.join(root, "working-results"),
    );
    const state = await call("session-state") as { status: string; storage?: string };
    expect(state).toMatchObject({ status: "ready", storage: "managed" });
    const project = mocks.request.mock.calls.find(([method]) => method === "research_create")![1]
      .path as string;
    expect(mocks.request).toHaveBeenLastCalledWith("research_import_legacy_project", {
      project,
      ...prepared,
    }, 0);
  });

  it("does not allocate a managed study when legacy import selection is cancelled", async () => {
    mocks.open.mockResolvedValueOnce({ canceled: true, filePaths: [] });
    await expect(call("import-legacy-project")).resolves.toBeNull();
    expect(mocks.prepareLegacy).not.toHaveBeenCalled();
    expect(mocks.request).not.toHaveBeenCalled();
    await expect(fs.lstat(path.join(root, "sessions"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("reads one bound study design and discards a response after the study closes", async () => {
    const project = path.join(root, "Study.loci-study");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create");
    const operation = "sample_sheet_source_design";
    const binding = { study_id: "a".repeat(32), source_id: "b".repeat(32), source_sha256: "c".repeat(64) };
    await expect(call("execute", operation, { ...binding, source_name: "extra" })).rejects.toThrow("exact study and image");
    let finish!: (value: unknown) => void;
    mocks.request.mockImplementation((method: string) => method === "research_execute"
      ? new Promise(resolve => { finish = resolve; }) : Promise.resolve({}));
    const rejected = expect(call("execute", operation, binding)).rejects.toThrow("study changed");
    expect(mocks.clients[1].request).toHaveBeenLastCalledWith("research_execute", { project, operation, request: binding });
    await call("new-session");
    finish({ ...binding, revision: 0, design: null });
    await rejected;
  });

  it("describes only an exact result revision on the read-only control worker", async () => {
    const project = path.join(root, "Study.loci-study");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create");
    const binding = { result_id: "a".repeat(32), revision_hash: "b".repeat(64) };
    const control = mocks.clients[1];
    await call("execute", "describe_result", binding);
    expect(control.request).toHaveBeenLastCalledWith("research_execute", {
      project, operation: "describe_result", request: binding,
    });
    expect(mocks.request.mock.calls.some(([method]) => method === "research_submit")).toBe(false);
    for (const invalid of [
      { result_id: binding.result_id },
      { ...binding, revision_hash: "stale" },
      { ...binding, private_path: "/private/source" },
    ]) {
      await expect(call("execute", "describe_result", invalid)).rejects.toThrow("exact result");
    }
  });

  it("rejects a result description after its captured study closes", async () => {
    const project = path.join(root, "Study.loci-study");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create");
    let finish!: (value: unknown) => void;
    mocks.request.mockImplementation((method: string) => method === "research_execute"
      ? new Promise((resolve) => { finish = resolve; }) : Promise.resolve({}));
    const pending = call("execute", "describe_result", {
      result_id: "a".repeat(32), revision_hash: "b".repeat(64),
    });
    const rejected = expect(pending).rejects.toThrow("study changed during inspection");
    await call("new-session");
    finish({ schema: "loci.result-context/v1" });
    await rejected;
  });

  it("uses an isolated restartable viewer worker and never cancels the analysis worker", async () => {
    const project = path.join(root, "Study.loci-study");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create");
    const worker = mocks.clients[0];
    const control = mocks.clients[1];
    const viewer = mocks.clients[2];

    await call("execute", "viewer_tile", { source_id: "a".repeat(32) }, {
      viewer_lane: "comparison-a",
    });
    expect(viewer.request).toHaveBeenCalledWith("research_execute", {
      project, operation: "viewer_tile", request: { source_id: "a".repeat(32) },
    }, 0);
    const histogramRequest = { source_id: "a".repeat(32), t: 1, z: 2, bins: 256 };
    await call("execute", "viewer_histogram", histogramRequest);
    expect(viewer.request).toHaveBeenLastCalledWith("research_execute", {
      project, operation: "viewer_histogram", request: histogramRequest,
    }, 0);
    expect(control.request).not.toHaveBeenCalledWith("research_execute", expect.objectContaining({
      operation: "viewer_histogram",
    }));
    await expect(call("execute", "viewer_tile", { source_id: "a".repeat(32) }, {
      viewer_lane: "../unbounded",
    })).rejects.toThrow("Invalid viewer scheduling lane");
    await expect(call("execute", "source_view", { source_id: "a".repeat(32) }, {
      viewer_lane: "comparison-a",
    })).rejects.toThrow("Invalid viewer scheduling options");
    await call("execute", "viewer_defaults", { source_id: "a".repeat(32) });
    expect(control.request).toHaveBeenLastCalledWith("research_execute", {
      project, operation: "viewer_defaults", request: { source_id: "a".repeat(32) },
    });
    await expect(call("cancel-view")).resolves.toEqual({ cancelled: true });
    expect(viewer.forceDispose).toHaveBeenCalledWith(expect.any(Error));
    expect(worker.forceDispose).not.toHaveBeenCalled();
    expect(control.forceDispose).not.toHaveBeenCalled();

    await call("execute", "view", { source_id: "b".repeat(32) });
    expect(mocks.clients.at(-1)!.request).toHaveBeenCalled();
  });

  it("isolates remote transport from local control and rejects responses after a study switch", async () => {
    const project = path.join(root, "Remote.loci-study");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create");
    const control = mocks.clients[1], compute = mocks.clients[3];
    let finish!: (value: unknown) => void;
    compute.request.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const pending = call("execute", "remote_analysis_start", { analysis: { project_id: "a".repeat(32) } });
    const rejected = expect(pending).rejects.toThrow("study that is no longer open");
    await vi.waitFor(() => expect(compute.request).toHaveBeenCalled());
    await call("snapshot");
    expect(control.request).toHaveBeenLastCalledWith("research_navigation_snapshot", { project });
    await call("new-session");
    finish({ run: { state: "submitted" } });
    await rejected;
  });

  it("isolates large result decoding so control requests settle while a view is pending", async () => {
    const project = path.join(root, "Large.loci-study");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create");
    const control = mocks.clients[1];
    const viewer = mocks.clients[2];
    let finish!: (value: unknown) => void;
    viewer.request.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const view = call("execute", "large_result_view", { result_id: "a".repeat(32), revision_hash: "b".repeat(64) });
    await vi.waitFor(() => expect(viewer.request).toHaveBeenCalled());
    await call("snapshot");
    expect(control.request).toHaveBeenLastCalledWith("research_navigation_snapshot", { project });
    expect(control.request).not.toHaveBeenCalledWith("research_execute", expect.objectContaining({ operation: "large_result_view" }));
    finish({ image: "exact" });
    await expect(view).resolves.toEqual({ image: "exact" });
  });

  it("preserves a unique guided-exploration task key for exact cancellation", async () => {
    const project = path.join(root, "Study.loci-study");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create");
    mocks.request.mockImplementation(async (method: string) => method === "research_submit" ? { id: "b".repeat(32) } : {});
    const request = { source_id: "a".repeat(32), source_sha256: "c".repeat(64) };
    const requestKey = "exploration:12345678-1234-1234-1234-123456789abc";
    await call("execute", "exploration_preview", request, { request_key: requestKey });
    expect(mocks.clients[1].request).toHaveBeenCalledWith("research_submit", { project, request, request_key: requestKey, operation: "exploration_preview" });
    await expect(call("execute", "exploration_preview", request, { request_key: "../unbounded" })).rejects.toThrow("Invalid exploration task key");
    await expect(call("execute", "run_recipe", request, { request_key: requestKey })).rejects.toThrow("Invalid viewer scheduling options");
  });

  it("routes a local Cellpose run through the cancellable durable-job worker", async () => {
    const project = path.join(root, "Study.loci-study");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create");
    const worker = mocks.clients[0];
    const control = mocks.clients[1];
    const jobId = "b".repeat(32);
    mocks.request.mockImplementation(async (method: string) =>
      method === "research_submit" ? { id: jobId } : {});

    await call("execute", "cellpose_run", { source_id: "a".repeat(32) });

    expect(control.request).toHaveBeenLastCalledWith("research_submit", {
      project,
      request: { source_id: "a".repeat(32) },
      request_key: expect.any(String),
      operation: "cellpose_run",
    });
    expect(worker.request).toHaveBeenLastCalledWith(
      "research_run",
      { project, job_id: jobId },
      0,
    );
  });

  it.each(["field_assay_preview", "field_assay_run"])(
    "routes %s through the engine's required durable-task path",
    async (operation) => {
      const project = path.join(root, "Field assay.loci-study");
      mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
      await call("create");
      const worker = mocks.clients[0];
      const control = mocks.clients[1];
      const jobId = "f".repeat(32);
      mocks.request.mockImplementation(async (method: string) =>
        method === "research_submit" ? { id: jobId } : {});
      const request = { source_id: "a".repeat(32), nuclei_channel: 0, signal_channel: 1 };

      await call("execute", operation, request);

      expect(control.request).toHaveBeenLastCalledWith("research_submit", {
        project,
        request,
        request_key: expect.any(String),
        operation,
      });
      expect(worker.request).toHaveBeenLastCalledWith(
        "research_run",
        { project, job_id: jobId },
        0,
      );
      expect(control.request).not.toHaveBeenCalledWith(
        "research_execute",
        expect.objectContaining({ operation }),
      );
    },
  );

  it("routes perinuclear_run through durable submission with the exact nucleus revision and signal request", async () => {
    const project = path.join(root, "Perinuclear.loci-study");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create");
    const worker = mocks.clients[0];
    const control = mocks.clients[1];
    const jobId = "d".repeat(32);
    const request = Object.freeze({
      result_id: "a".repeat(32), revision_hash: "b".repeat(64), signal_channel: 0,
      radius_px: 5, working_bytes: 256 * 1024 ** 2, control: "Synthetic paired-control fixture",
    });
    const output = { result: { id: "c".repeat(32), parent_id: request.result_id } };
    control.request.mockImplementation(async (method: string) => {
      // Mirror the engine's task-only RPC guard, so an omitted registration
      // reproduces the packaged GUI failure instead of silently returning {}.
      if (method === "research_execute") throw new Error("Submit a durable task before execution");
      if (method === "research_submit") return { id: jobId };
      throw new Error(`Unexpected control method: ${method}`);
    });
    worker.request.mockResolvedValueOnce(output);

    await expect(call("execute", "perinuclear_run", request)).resolves.toBe(output);

    expect(control.request).toHaveBeenLastCalledWith("research_submit", {
      project, operation: "perinuclear_run", request, request_key: expect.any(String),
    });
    expect(worker.request).toHaveBeenLastCalledWith("research_run", { project, job_id: jobId }, 0);
    expect(control.request).not.toHaveBeenCalledWith(
      "research_execute", expect.objectContaining({ operation: "perinuclear_run" }),
    );
  });

  it("serializes perinuclear jobs, cancels the exact durable job and permits retry after cancellation", async () => {
    const project = path.join(root, "Perinuclear cancellation.loci-study");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create");
    const worker = mocks.clients[0];
    const control = mocks.clients[1];
    const jobId = "d".repeat(32), retryId = "e".repeat(32);
    const request = {
      result_id: "a".repeat(32), revision_hash: "b".repeat(64), signal_channel: 0,
      radius_px: 5, working_bytes: 256 * 1024 ** 2, control: "Synthetic paired-control fixture",
    };
    let submissions = 0;
    let finishCancel!: () => void;
    control.request.mockImplementation(async (method: string) => {
      if (method === "research_submit") return { id: submissions++ === 0 ? jobId : retryId };
      if (method === "research_cancel") return new Promise((resolve) => {
        finishCancel = () => resolve({ id: jobId, state: "cancelled", cancel_requested: true });
      });
      if (method === "research_navigation_snapshot") return {};
      throw new Error(`Unexpected control method: ${method}`);
    });
    let rejectRun!: (error: Error) => void;
    worker.request.mockImplementationOnce(() => new Promise((_, reject) => { rejectRun = reject; }));
    const pending = call("execute", "perinuclear_run", request);
    const cancelled = expect(pending).rejects.toThrow("Perinuclear job cancelled");
    await vi.waitFor(() => expect(worker.request).toHaveBeenCalledWith(
      "research_run", { project, job_id: jobId }, 0,
    ));
    await expect(call("execute", "perinuclear_run", request)).rejects.toThrow("already running");
    expect(submissions).toBe(1);
    await call("snapshot");
    expect(control.request).toHaveBeenLastCalledWith("research_navigation_snapshot", { project });
    const cancellation = call("cancel", jobId);
    await vi.waitFor(() => expect(control.request).toHaveBeenLastCalledWith(
      "research_cancel", { project, job_id: jobId },
    ));
    expect(worker.cancelCurrent).not.toHaveBeenCalled();
    finishCancel();
    await cancellation;
    expect(control.request).toHaveBeenLastCalledWith("research_cancel", { project, job_id: jobId });
    expect(worker.cancelCurrent).toHaveBeenCalledOnce();
    rejectRun(new Error("Perinuclear job cancelled"));
    await cancelled;

    const output = { result: { id: "f".repeat(32), parent_id: request.result_id } };
    worker.request.mockResolvedValueOnce(output);
    await expect(call("execute", "perinuclear_run", request)).resolves.toBe(output);
    expect(submissions).toBe(2);
    expect(worker.request).toHaveBeenLastCalledWith("research_run", { project, job_id: retryId }, 0);
  });

  it("routes large result remote adoption through private grant and durable worker without path exposure", async () => {
    const project = path.join(root, "Study.loci-study");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create");
    const worker = mocks.clients[0];
    const control = mocks.clients[1];
    const sourceId = "a".repeat(32);
    const bundleDir = path.join(root, "remote_bundle");
    const grantId = "g".repeat(32);
    const manifestSha = "m".repeat(64);
    const jobId = "j".repeat(32);
    const adoptedResult = { id: "r".repeat(32), kind: "large-components" };
    const adoptedMeasurements = [{ id: 1, area: 100 }];

    // Dialog cancelled
    mocks.open.mockResolvedValueOnce({ canceled: true, filePaths: [] });
    await expect(call("import-large-result", sourceId)).resolves.toBeNull();

    // Dialog selected
    mocks.open.mockResolvedValueOnce({ canceled: false, filePaths: [bundleDir] });
    mocks.request.mockImplementation(async (method: string, params: Record<string, unknown>) => {
      if (method === "research_large_exchange_grant") {
        return {
          grant_id: grantId,
          source_id: sourceId,
          source_sha256: sha,
          manifest_sha256: manifestSha,
          bundle_name: "remote_bundle",
        };
      }
      if (method === "research_submit") {
        return { id: jobId };
      }
      if (method === "research_run") {
        return { result: adoptedResult, measurements: adoptedMeasurements };
      }
      if (method === "research_navigation_snapshot") {
        return nativeSnapshot([]);
      }
      return {};
    });

    const res = await call("import-large-result", sourceId) as {
      snapshot: ResearchSnapshot;
      result: typeof adoptedResult;
      measurements: typeof adoptedMeasurements;
    };

    expect(control.request).toHaveBeenCalledWith(
      "research_large_exchange_grant",
      { project, source_id: sourceId, directory: bundleDir },
      0,
    );
    expect(control.request).toHaveBeenCalledWith(
      "research_submit",
      {
        project,
        request: {
          source_id: sourceId,
          grant_id: grantId,
          manifest_sha256: manifestSha,
        },
        request_key: expect.any(String),
        operation: "large_result_adopt",
      },
    );
    // Ensure native bundleDir path is NOT sent in public submit request
    const submitCall = mocks.request.mock.calls.find(
      ([method]) => method === "research_submit",
    );
    expect(JSON.stringify(submitCall)).not.toContain(bundleDir);

    expect(worker.request).toHaveBeenCalledWith(
      "research_run",
      { project, job_id: jobId },
      0,
    );
    expect(res.result).toEqual(adoptedResult);
    expect(res.measurements).toEqual(adoptedMeasurements);
  });

  it("holds the study through large import grant and durable execution", async () => {
    const project = path.join(root, "Study.loci-study");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create");
    const bundle = path.join(root, "bundle");
    mocks.open.mockResolvedValueOnce({ canceled: false, filePaths: [bundle] });
    let releaseGrant!: (value: unknown) => void;
    let grantEntered!: () => void;
    const entered = new Promise<void>((resolve) => { grantEntered = resolve; });
    let releaseWorker!: (value: unknown) => void;
    let workerEntered!: () => void;
    const executing = new Promise<void>((resolve) => { workerEntered = resolve; });
    mocks.request.mockImplementation(async (method: string) => {
      if (method === "research_large_exchange_grant") {
        grantEntered();
        return new Promise((resolve) => { releaseGrant = resolve; });
      }
      if (method === "research_submit") return { id: "j".repeat(32) };
      if (method === "research_run") {
        workerEntered();
        return new Promise((resolve) => { releaseWorker = resolve; });
      }
      if (method === "research_navigation_snapshot") return nativeSnapshot([]);
      return {};
    });
    const importing = call("import-large-result", "s".repeat(32));
    await entered;
    await expect(call("create")).rejects.toThrow(/active study operation/);
    await expect(call("import-large-result", "s".repeat(32))).rejects.toThrow(/active study operation/);
    releaseGrant({ grant_id: "g".repeat(32), source_id: "s".repeat(32),
      source_sha256: sha, manifest_sha256: "m".repeat(64), bundle_name: "bundle" });
    await executing;
    await expect(call("create")).rejects.toThrow(/active study operation/);
    releaseWorker({ result: { id: "r".repeat(32) }, measurements: [] });
    await importing;
  });

  it("routes large-components export through private grant and durable worker, redacting paths", async () => {
    const project = path.join(root, "Study.loci-study");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create");
    const worker = mocks.clients[0];
    const control = mocks.clients[1];
    const resultId = "r".repeat(32);
    const revisionHash = "h".repeat(64);
    const exportDest = path.join(root, "Exported Large Result");
    const grantId = "g".repeat(32);
    const jobId = "j".repeat(32);

    // Provide a snapshot with a large-components result
    const snapshotWithLargeResult = nativeSnapshot([]);
    snapshotWithLargeResult.results = [
      {
        id: resultId,
        schema: "loci.research-result/v2" as const,
        kind: "large-components" as const,
        source_id: "s".repeat(32),
        source_sha256: sha,
        created_at: "2026-09-08T00:00:00Z",
        revision_hash: revisionHash,
        object_count: 100,
      },
    ];

    mocks.request.mockImplementation(async (method: string) => {
      if (method === "research_navigation_snapshot") return snapshotWithLargeResult;
      if (method === "research_large_export_grant") {
        return {
          grant_id: grantId,
          result_id: resultId,
          revision_hash: revisionHash,
          export_name: "Exported Large Result",
        };
      }
      if (method === "research_submit") return { id: jobId };
      if (method === "research_run") {
        return {
          ok: true,
          manifest_sha256: "m".repeat(64),
          destination: exportDest,
          output_directory: exportDest,
        };
      }
      return {};
    });

    // Save dialog canceled
    mocks.save.mockResolvedValueOnce({ canceled: true, filePath: undefined });
    await expect(call("export", resultId, revisionHash)).resolves.toBeNull();

    // Save dialog selected
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: exportDest });
    const receipt = await call("export", resultId, revisionHash) as Record<string, unknown>;

    expect(control.request).toHaveBeenCalledWith(
      "research_large_export_grant",
      {
        project,
        result_id: resultId,
        revision_hash: revisionHash,
        destination: exportDest,
      },
      0,
    );
    expect(control.request).toHaveBeenCalledWith(
      "research_submit",
      {
        project,
        request: {
          result_id: resultId,
          revision_hash: revisionHash,
          grant_id: grantId,
        },
        request_key: expect.any(String),
        operation: "large_result_export",
      },
    );
    expect(worker.request).toHaveBeenCalledWith(
      "research_run",
      { project, job_id: jobId },
      0,
    );
    // Destination/output_directory must be redacted from renderer return
    expect(receipt.destination).toBeUndefined();
    expect(receipt.output_directory).toBeUndefined();
    expect(receipt.name).toBe("Exported Large Result");
  });

  it("reserves the corrected v2 export across its picker and grant", async () => {
    const project = path.join(root, "Study.loci-study");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create");
    const resultId = "r".repeat(32);
    const revisionHash = "h".repeat(64);
    const destination = path.join(root, "Corrected export");
    const snapshot = nativeSnapshot([]);
    snapshot.results = [{ id: resultId, schema: "loci.research-result/v2",
      kind: "large-corrected-labels", source_id: "s".repeat(32),
      source_sha256: sha, created_at: "2026-09-08T00:00:00Z",
      revision_hash: revisionHash, object_count: 1 }];
    let releasePicker!: (value: { canceled: boolean; filePath: string }) => void;
    let pickerEntered!: () => void;
    const entered = new Promise<void>((resolve) => { pickerEntered = resolve; });
    mocks.save.mockImplementationOnce(() => {
      pickerEntered();
      return new Promise((resolve) => { releasePicker = resolve; });
    });
    mocks.request.mockImplementation(async (method: string) => {
      if (method === "research_navigation_snapshot") return snapshot;
      if (method === "research_large_export_grant") return {
        grant_id: "g".repeat(32), result_id: resultId,
        revision_hash: revisionHash, export_name: "Corrected export",
      };
      if (method === "research_submit") return { id: "j".repeat(32) };
      if (method === "research_run") return { destination, output_directory: destination };
      return {};
    });
    const exporting = call("export", resultId, revisionHash);
    await entered;
    await expect(call("create")).rejects.toThrow(/active study operation/);
    await expect(call("export", resultId, revisionHash)).rejects.toThrow(/active study operation/);
    releasePicker({ canceled: false, filePath: destination });
    await exporting;
    expect(mocks.request).toHaveBeenCalledWith("research_large_export_grant", {
      project, result_id: resultId, revision_hash: revisionHash, destination,
    }, 0);
    expect(mocks.request).toHaveBeenCalledWith("research_submit", expect.objectContaining({
      operation: "large_result_export",
    }));
    expect(mocks.request).not.toHaveBeenCalledWith("research_export", expect.anything(), 0);
  });

  it("keeps annotation interchange paths behind native pickers and exact source bindings", async () => {
    const project = path.join(root, "Study.loci-study");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create");
    const binding = {
      source_id: "a".repeat(32),
      source_sha256: "b".repeat(64),
      expected_revision: 3,
    };
    const exported = path.join(root, "annotations.loci-annotations.json");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: exported });
    await call("export-source-annotations", binding);
    expect(mocks.request).toHaveBeenLastCalledWith(
      "research_source_annotations_export",
      { project, ...binding, destination: exported },
      0,
    );

    const imported = path.join(root, "imported.loci-annotations.json");
    mocks.open.mockResolvedValueOnce({ canceled: false, filePaths: [imported] });
    await call("import-source-annotations", binding);
    expect(mocks.request).toHaveBeenLastCalledWith(
      "research_source_annotations_import",
      { project, ...binding, path: imported },
      0,
    );

    mocks.open.mockResolvedValueOnce({ canceled: true, filePaths: [] });
    await expect(call("import-source-annotations", binding)).resolves.toBeNull();
    await expect(call("export-source-annotations", {
      ...binding,
      path: "/renderer/invented.json",
    })).rejects.toThrow("current source annotation revision");
  });

  it("accepts only bounded plain paths from the trusted dropped-file wrapper", async () => {
    const source = path.join(root, "drop.tif");
    await fs.writeFile(source, "immutable");
    await call("open-dropped", [source], "files");
    expect(mocks.request).toHaveBeenLastCalledWith("research_import", expect.objectContaining({
      paths: [source],
    }), 0);
    await expect(fs.lstat(path.join(root, "dialog-history.json"))).rejects.toMatchObject({ code: "ENOENT" });

    const outside = path.join(root, "outside.tif");
    const linked = path.join(root, "linked.tif");
    await fs.writeFile(outside, "outside");
    await linkTestFile(outside, linked);
    await expect(call("open-dropped", [linked], "files")).rejects.toThrow("plain local files");
    await expect(call("open-dropped", ["relative.tif"], "files")).rejects.toThrow("invalid");
  });

  it("routes one dropped folder, Zarr store, saved study, or legacy project by exact local type", async () => {
    const folder = path.join(root, "images");
    const nested = path.join(folder, "day-1");
    await fs.mkdir(nested, { recursive: true });
    const image = path.join(nested, "field.tif");
    await fs.writeFile(image, "image");
    await call("open-dropped", [folder], "files");
    expect(mocks.request).toHaveBeenLastCalledWith("research_import", expect.objectContaining({
      paths: [image], relative_paths: ["day-1/field.tif"], import_root: folder, kind: "files",
    }), 0);

    const zarr = path.join(root, "volume.zarr");
    await fs.mkdir(zarr);
    await call("open-dropped", [zarr], "files");
    expect(mocks.request).toHaveBeenLastCalledWith("research_import", expect.objectContaining({
      paths: [zarr], relative_paths: ["volume.zarr"], kind: "ome_zarr",
    }), 0);
    const zarrImport = mocks.request.mock.calls.at(-1)![1] as Record<string, unknown>;
    expect(zarrImport).not.toHaveProperty("import_root");

    const study = path.join(root, "Dropped.loci-study");
    await createEngineStudy(study);
    await call("open-dropped", [study], "files");
    expect(mocks.request).toHaveBeenCalledWith("research_navigation_snapshot", { project: study });

    const legacy = path.join(root, "legacy.loci-project");
    await fs.writeFile(legacy, "legacy");
    mocks.prepareLegacy.mockResolvedValueOnce({
      legacy_project: { project_id: "old", title: "Legacy", revision: 1, sha256: sha },
      items: [],
    });
    await call("open-dropped", [legacy], "files");
    expect(mocks.prepareLegacy).toHaveBeenLastCalledWith(
      legacy, path.join(root, "working-results"),
    );
    expect(mocks.request).toHaveBeenLastCalledWith("research_import_legacy_project", {
      project: study,
      legacy_project: { project_id: "old", title: "Legacy", revision: 1, sha256: sha },
      items: [],
    }, 0);
  });

  it("validates every multi-file drop before creating or importing a study", async () => {
    const image = path.join(root, "field.tif");
    const unsupported = path.join(root, "notes.txt");
    await Promise.all([fs.writeFile(image, "image"), fs.writeFile(unsupported, "notes")]);
    mocks.request.mockClear();

    await expect(call("open-dropped", [image, unsupported], "files"))
      .rejects.toThrow("every item is a supported image file");
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it("does not auto-open an idle previous session on startup, leaving it for recovery", async () => {
    const project = path.join(root, "Idle.loci-study");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create");
    mocks.handlers.clear();

    new ResearchBridge().register(() => {});
    await expect(call("snapshot")).resolves.toBeNull();

    const recent = await call("recovery-list") as Array<{ sessionId: string; title: string }>;
    const idleEntry = recent.find((s) => s.title === "Idle");
    expect(idleEntry).toBeDefined();

    const restored = await call("recovery-keep", idleEntry!.sessionId) as ResearchSnapshot;
    expect(restored).toBeDefined();
  });
  it("preserves opaque data plans and only cancels their exact active request key", async () => {
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: path.join(root, "Data.loci-study") });
    await call("create"); mocks.request.mockClear();
    const key = "scientific-export:11111111-1111-4111-8111-111111111111";
    let finish!: (value: unknown) => void;
    mocks.request.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const payload = { purpose: "provisional", bindings: [] };
    const pending = call("data-export-plan", payload, key);
    expect(await call("data-export-cancel", "scientific-export:22222222-2222-4222-8222-222222222222")).toEqual({ cancelled: false });
    expect(mocks.clients[0].cancelCurrent).not.toHaveBeenCalled();
    const response = { plan: { plan_sha256: sha }, plan_json: '{"exact_float":64.0}' };
    finish(response);
    expect(await pending).toEqual(response);
    expect(mocks.request).toHaveBeenCalledWith("research_data_export_plan", { project: path.join(root, "Data.loci-study"), request: payload }, 0);
    expect(await call("data-export-cancel", key)).toEqual({ cancelled: false });
  });

  it("discards a cancelled data preparation even if its worker response arrives", async () => {
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: path.join(root, "Data.loci-study") });
    await call("create"); mocks.request.mockClear();
    const key = "scientific-export:11111111-1111-4111-8111-111111111111";
    let finish!: (value: unknown) => void;
    mocks.request.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const pending = call("data-export-plan", { purpose: "provisional", bindings: [] }, key);
    expect(await call("data-export-cancel", key)).toEqual({ cancelled: true });
    expect(mocks.clients[0].cancelCurrent).toHaveBeenCalledOnce();
    finish({ plan: { plan_sha256: sha }, plan_json: '{"exact_float":64.0}' });
    await expect(pending).rejects.toThrow(/preparation cancelled/);
    await expect(call("data-export-plan", {}, "not a key")).rejects.toThrow(/unique/);
  });

  it.each(["spatial_density_save", "wound_closure_save"])("routes %s retained token through its exact durable job", async (operation) => {
    const project = path.join(root, "Density.loci-study");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create"); mocks.request.mockClear();
    const token = { preview_id: "a".repeat(32), preview_hash: "a".repeat(64) }, jobId = "d".repeat(32);
    mocks.request.mockResolvedValueOnce({ id: jobId }).mockResolvedValueOnce({ report_id: "a".repeat(32) });
    await call("execute", operation, token);
    expect(mocks.request).toHaveBeenCalledWith("research_submit", expect.objectContaining({ project, operation, request: token }));
    expect(mocks.request).toHaveBeenCalledWith("research_run", { project, job_id: jobId }, 0);
    expect(mocks.request).not.toHaveBeenCalledWith("research_execute", expect.anything());
  });

  it("routes exact-parent morphometrics through its own durable job", async () => {
    const project = path.join(root, "Morphology.loci-study");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create"); mocks.request.mockClear();
    const request = { result_id: "a".repeat(32), revision_hash: "a".repeat(64), working_bytes: 16 * 1024 ** 2 };
    mocks.request.mockResolvedValueOnce({ id: "d".repeat(32) }).mockResolvedValueOnce({ result: { id: "b".repeat(32) } });
    await call("execute", "morphometrics_run", request);
    expect(mocks.request).toHaveBeenCalledWith("research_submit", expect.objectContaining({ project, operation: "morphometrics_run", request }));
    expect(mocks.request).toHaveBeenCalledWith("research_run", { project, job_id: "d".repeat(32) }, 0);
    expect(mocks.request).not.toHaveBeenCalledWith("research_execute", expect.anything());
  });

  it("minimizes wound export plans and validates source-based status identities", async () => {
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: path.join(root, "Wound.loci-study") });
    await call("create"); mocks.request.mockClear();
    const reportHash = "a".repeat(64), key = "scientific-export:11111111-1111-4111-8111-111111111111";
    const plan = { schema: "loci.wound-closure-export-plan/v1", report_id: reportHash.slice(0, 32), report_hash: reportHash,
      plan_hash: sha, status: { current: false, changes: [{ source_id: "b".repeat(32), reason: "sample_metadata_changed" }] } };
    mocks.request.mockResolvedValueOnce({ ...plan, mask_files: [{ private_path: "/private/secret" }], export_software: { engine: "test" } });
    expect(await call("wound-closure-export-plan", plan.report_id, key)).toEqual(plan);
    expect(mocks.request).toHaveBeenCalledWith("research_wound_closure_export_plan", expect.objectContaining({ report_id: plan.report_id }), 0);
    for (const status of [
      { current: false, changes: [{ result_id: "b".repeat(32), reason: "wrong_identity_kind" }] },
      { current: true, changes: plan.status.changes },
      { current: false, changes: [] },
    ]) {
      mocks.request.mockResolvedValueOnce({ ...plan, status });
      await expect(call("wound-closure-export-plan", plan.report_id, key)).rejects.toThrow(/invalid wound closure export preview/);
    }
  });

  it("requires a native wound export grant and preserves picker cancellation", async () => {
    const project = path.join(root, "Wound.loci-study"), destination = path.join(root, "Wound report");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create"); mocks.request.mockClear();
    const key = "scientific-export:11111111-1111-4111-8111-111111111111", reportHash = "a".repeat(64), reportId = reportHash.slice(0, 32);
    mocks.save.mockResolvedValueOnce({ canceled: true });
    expect(await call("wound-closure-export-package", reportId, sha, key)).toBeNull();
    expect(mocks.request).not.toHaveBeenCalled();
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: destination });
    const grant = { grant_id: "b".repeat(32), plan_hash: sha, basename: "Wound report" };
    const receipt = { schema: "loci.wound-closure-export-receipt/v1", basename: grant.basename, report_hash: reportHash, manifest_sha256: sha };
    mocks.request.mockResolvedValueOnce(grant).mockResolvedValueOnce({ id: "d".repeat(32) }).mockResolvedValueOnce({ ...receipt, private_path: destination });
    expect(await call("wound-closure-export-package", reportId, sha, key)).toEqual(receipt);
    expect(mocks.save).toHaveBeenLastCalledWith(expect.objectContaining({ title: "Export wound closure report" }));
    expect(mocks.request).toHaveBeenCalledWith("research_wound_closure_export_grant", { project, report_id: reportId, plan_hash: sha, destination }, 0);
    expect(mocks.request).toHaveBeenCalledWith("research_submit", { project, operation: "wound_closure_export", request: { grant_id: grant.grant_id, plan_hash: sha }, request_key: key });
    expect(mocks.request).not.toHaveBeenCalledWith("research_execute", expect.anything());
  });

  it("validates and minimizes a density export plan at the native boundary", async () => {
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: path.join(root, "Density.loci-study") });
    await call("create"); mocks.request.mockClear();
    const reportHash = "a".repeat(64), key = "scientific-export:11111111-1111-4111-8111-111111111111";
    const plan = { schema: "loci.spatial-density-export-plan/v1", report_id: reportHash.slice(0, 32), report_hash: reportHash,
      plan_hash: sha, status: { current: false, changes: [{ result_id: "b".repeat(32), reason: "sample_metadata_changed" }] } };
    mocks.request.mockResolvedValueOnce({ ...plan, export_software: { engine: "test" }, private_path: "/private/secret" });
    expect(await call("spatial-density-export-plan", plan.report_id, key)).toEqual(plan);
    expect(mocks.request).toHaveBeenCalledWith("research_spatial_density_export_plan", expect.objectContaining({ report_id: plan.report_id }), 0);
    mocks.request.mockResolvedValueOnce({ ...plan, report_hash: "b".repeat(64) });
    await expect(call("spatial-density-export-plan", plan.report_id, key)).rejects.toThrow(/invalid spatial density export preview/);
  });

  it("publishes a density report only through the native destination grant and strips private receipt fields", async () => {
    const project = path.join(root, "Density.loci-study"), destination = path.join(root, "Density report");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create"); mocks.request.mockClear();
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: destination });
    const reportHash = "a".repeat(64), reportId = reportHash.slice(0, 32);
    const grant = { grant_id: "b".repeat(32), plan_hash: sha, basename: "Density report" };
    const receipt = { schema: "loci.spatial-density-export-receipt/v1", basename: grant.basename, report_hash: reportHash, manifest_sha256: sha };
    mocks.request.mockResolvedValueOnce(grant).mockResolvedValueOnce({ id: "d".repeat(32) })
      .mockResolvedValueOnce({ ...receipt, destination, private_path: "/private/secret", grant_id: grant.grant_id });
    const key = "scientific-export:11111111-1111-4111-8111-111111111111";
    expect(await call("spatial-density-export-package", reportId, sha, key)).toEqual(receipt);
    expect(mocks.request).toHaveBeenCalledWith("research_spatial_density_export_grant", { project, report_id: reportId, plan_hash: sha, destination }, 0);
    expect(mocks.request).toHaveBeenCalledWith("research_submit", { project, operation: "spatial_density_export", request: { grant_id: grant.grant_id, plan_hash: sha }, request_key: key });
  });

  it("does not submit density export after picker cancellation, existing destination refusal, or a mismatched grant", async () => {
    const project = path.join(root, "Density.loci-study"), destination = path.join(root, "Density report");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create"); mocks.request.mockClear();
    const key = "scientific-export:11111111-1111-4111-8111-111111111111", reportId = "a".repeat(32);
    mocks.save.mockResolvedValueOnce({ canceled: true });
    expect(await call("spatial-density-export-package", reportId, sha, key)).toBeNull();
    expect(mocks.request).not.toHaveBeenCalled();
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: destination });
    mocks.request.mockRejectedValueOnce(new Error("Destination already exists; choose a new package name"));
    await expect(call("spatial-density-export-package", reportId, sha, key)).rejects.toThrow(/already exists/);
    expect(mocks.request).not.toHaveBeenCalledWith("research_submit", expect.anything());
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: destination });
    mocks.request.mockResolvedValueOnce({ grant_id: "b".repeat(32), plan_hash: "0".repeat(64), basename: "Density report" });
    await expect(call("spatial-density-export-package", reportId, sha, key)).rejects.toThrow(/invalid report export grant/);
    expect(mocks.request).not.toHaveBeenCalledWith("research_submit", expect.anything());
  });

  it("cooperatively cancels a density export without killing its publication worker", async () => {
    const project = path.join(root, "Density.loci-study");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create"); mocks.request.mockClear();
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: path.join(root, "Density report") });
    let fail!: (reason: Error) => void;
    mocks.request.mockResolvedValueOnce({ grant_id: "b".repeat(32), plan_hash: sha, basename: "Density report" })
      .mockResolvedValueOnce({ id: "d".repeat(32) }).mockReturnValueOnce(new Promise((_resolve, reject) => { fail = reject; }));
    const key = "scientific-export:11111111-1111-4111-8111-111111111111";
    const pending = call("spatial-density-export-package", "a".repeat(32), sha, key);
    await vi.waitFor(() => expect(mocks.request).toHaveBeenCalledWith("research_run", { project, job_id: "d".repeat(32) }, 0));
    mocks.request.mockResolvedValueOnce({ state: "running", cancel_requested: true });
    expect(await call("data-export-cancel", key)).toEqual({ cancelled: true });
    expect(mocks.clients[0].cancelCurrent).not.toHaveBeenCalled();
    const rejected = expect(pending).rejects.toThrow(/cancelled before publication/);
    fail(new Error("Density export cancelled before publication")); await rejected;
  });

  it.each(["intensity", "cell-table"])("validates and minimizes a %s export plan at the native boundary", async (kind) => {
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: path.join(root, "Intensity.loci-study") });
    await call("create"); mocks.request.mockClear();
    const reportHash = "a".repeat(64), key = "scientific-export:11111111-1111-4111-8111-111111111111";
    const plan = { schema: "loci.intensity-export-plan/v1", report_id: reportHash.slice(0, 32), report_hash: reportHash,
      ...(kind === "cell-table" && { input_kind: "observation_table" }), plan_hash: sha, status: { current: true, changes: [] } };
    mocks.request.mockResolvedValueOnce({ ...plan, private_path: "/private/secret" });
    expect(await call(`${kind}-export-plan`, plan.report_id, key)).toEqual(plan);
    if (kind === "cell-table") {
      mocks.request.mockResolvedValueOnce({ ...plan, input_kind: undefined });
      await expect(call("cell-table-export-plan", plan.report_id, key)).rejects.toThrow(/invalid intensity export preview/);
    }
    mocks.request.mockResolvedValueOnce({ ...plan, report_hash: "b".repeat(64) });
    await expect(call(`${kind}-export-plan`, plan.report_id, key)).rejects.toThrow(/invalid intensity export preview/);
  });

  it.each(["intensity", "cell-table"])("publishes an exact %s package with a native destination and strips private receipt fields", async (kind) => {
    const project = path.join(root, "Intensity.loci-study"), destination = path.join(root, "Intensity report");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create"); mocks.request.mockClear();
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: destination });
    const reportHash = "a".repeat(64), reportId = reportHash.slice(0, 32);
    const grant = { grant_id: "b".repeat(32), plan_hash: sha, basename: "Intensity report" };
    const receipt = { schema: "loci.intensity-export-receipt/v1", basename: grant.basename, report_hash: reportHash, manifest_sha256: sha };
    mocks.request.mockResolvedValueOnce(grant).mockResolvedValueOnce({ id: "d".repeat(32) })
      .mockResolvedValueOnce({ ...receipt, destination, private_path: "/private/secret", grant_id: grant.grant_id });
    const key = "scientific-export:11111111-1111-4111-8111-111111111111";
    expect(await call(`${kind}-export-package`, reportId, sha, key)).toEqual(receipt);
    expect(mocks.request).toHaveBeenCalledWith("research_intensity_export_grant", { project, report_id: reportId, plan_hash: sha, destination, ...(kind === "cell-table" && { input_kind: "observation_table" }) }, 0);
    expect(mocks.request).toHaveBeenCalledWith("research_submit", { project, operation: "intensity_export", request: { grant_id: grant.grant_id, plan_hash: sha }, request_key: key });
    await expect(call(`${kind}-export-package`, "bad", sha, key)).rejects.toThrow(/exact saved/);
  });

  it.each(["panel", "jobs", "shutdown"])("drains cooperative intensity export cancellation from %s", async (route) => {
    const project = path.join(root, "Intensity.loci-study");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create"); mocks.request.mockClear();
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: path.join(root, "Intensity report") });
    let fail!: (reason: Error) => void;
    mocks.request.mockResolvedValueOnce({ grant_id: "b".repeat(32), plan_hash: sha, basename: "Intensity report" })
      .mockResolvedValueOnce({ id: "d".repeat(32) })
      .mockReturnValueOnce(new Promise((_resolve, reject) => { fail = reject; }));
    const key = "scientific-export:11111111-1111-4111-8111-111111111111";
    const pending = call("intensity-export-package", "a".repeat(32), sha, key);
    await vi.waitFor(() => expect(mocks.request).toHaveBeenCalledWith("research_run", { project, job_id: "d".repeat(32) }, 0));
    mocks.request.mockResolvedValueOnce({ state: "running", cancel_requested: true });
    const shutdown = route === "shutdown" ? bridge.dispose() : null;
    if (route === "panel") expect(await call("data-export-cancel", key)).toEqual({ cancelled: true });
    if (route === "jobs") await call("cancel", "d".repeat(32));
    if (shutdown) await vi.waitFor(() => expect(mocks.request).toHaveBeenCalledWith("research_cancel", { project, job_id: "d".repeat(32) }));
    expect(mocks.clients[0].cancelCurrent).not.toHaveBeenCalled();
    expect(mocks.clients[0].dispose).not.toHaveBeenCalled();
    const rejected = expect(pending).rejects.toThrow(/cancelled before publication/);
    fail(new Error("Intensity export cancelled before publication"));
    await rejected;
    if (shutdown) await shutdown;
  });

  it("uses a main-owned data destination and removes paths from the returned receipt", async () => {
    const project = path.join(root, "Data.loci-study"), destination = path.join(root, "Scientific data");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create"); mocks.request.mockClear();
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: destination });
    const grant = { grant_id: "b".repeat(32), source_id: "c".repeat(32), plan_sha256: sha, export_name: "Scientific data" };
    const receipt = { schema: "loci.data-export-receipt/v1", basename: "Scientific data", purpose: "provisional", manifest_sha256: sha, result_count: 1, source_count: 1, selected_count: 3 };
    mocks.request.mockResolvedValueOnce(grant).mockResolvedValueOnce({ id: "d".repeat(32) })
      .mockResolvedValueOnce({ ...receipt, destination, grant_id: grant.grant_id, private_path: "/private/secret" });
    const key = "scientific-export:11111111-1111-4111-8111-111111111111", planJson = '{"exact_float":64.0}';
    expect(await call("data-export-package", planJson, key)).toEqual(receipt);
    expect(mocks.request).toHaveBeenCalledWith("research_data_export_grant", { project, plan_json: planJson, destination }, 0);
    expect(mocks.request).toHaveBeenCalledWith("research_submit", { project, operation: "scientific_data_export", request: { grant_id: grant.grant_id, plan_sha256: sha }, request_key: key });
    expect(mocks.request).toHaveBeenCalledWith("research_run", { project, job_id: "d".repeat(32) }, 0);
  });

  it("cancels a data export picker before any destination grant is written", async () => {
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: path.join(root, "Data.loci-study") });
    await call("create"); mocks.request.mockClear();
    let finish!: (value: unknown) => void;
    mocks.save.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const key = "scientific-export:11111111-1111-4111-8111-111111111111";
    const pending = call("data-export-package", "{}", key);
    expect(await call("data-export-cancel", key)).toEqual({ cancelled: true });
    finish({ canceled: false, filePath: path.join(root, "Never written") });
    await expect(pending).rejects.toThrow(/cancelled/);
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it.each(["panel", "jobs", "shutdown"])("preserves the receipt when %s cancellation arrives after publication", async (route) => {
    const project = path.join(root, "Data.loci-study");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create"); mocks.request.mockClear();
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: path.join(root, "Scientific data") });
    const grant = { grant_id: "b".repeat(32), source_id: "c".repeat(32), plan_sha256: sha, export_name: "Scientific data" };
    let finish!: (value: unknown) => void;
    mocks.request.mockResolvedValueOnce(grant).mockResolvedValueOnce({ id: "d".repeat(32) })
      .mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const key = "scientific-export:11111111-1111-4111-8111-111111111111";
    const pending = call("data-export-package", "{}", key);
    await vi.waitFor(() => expect(mocks.request).toHaveBeenCalledWith("research_run", { project, job_id: "d".repeat(32) }, 0));
    mocks.request.mockResolvedValueOnce({ state: "succeeded", cancel_requested: false });
    const shutdown = route === "shutdown" ? bridge.dispose() : null;
    if (route === "panel") expect(await call("data-export-cancel", key)).toEqual({ cancelled: false });
    if (route === "jobs") expect(await call("cancel", "d".repeat(32))).toEqual({ state: "succeeded", cancel_requested: false });
    if (shutdown) {
      await vi.waitFor(() => expect(mocks.request).toHaveBeenCalledWith("research_cancel", { project, job_id: "d".repeat(32) }));
      expect(mocks.clients[0].dispose).not.toHaveBeenCalled();
    }
    expect(mocks.clients[0].cancelCurrent).not.toHaveBeenCalled();
    const receipt = { schema: "loci.data-export-receipt/v1", basename: grant.export_name, purpose: "provisional", manifest_sha256: sha, result_count: 1, source_count: 1, selected_count: 3 };
    finish(receipt);
    expect(await pending).toEqual(receipt);
    if (shutdown) await shutdown;
  });

  it.each(["panel", "jobs", "shutdown"])("requests cooperative data cancellation from %s so the exporter can clean its stage", async (route) => {
    const project = path.join(root, "Data.loci-study");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: project });
    await call("create"); mocks.request.mockClear();
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: path.join(root, "Scientific data") });
    let fail!: (reason: Error) => void;
    mocks.request.mockResolvedValueOnce({ grant_id: "b".repeat(32), source_id: "c".repeat(32), plan_sha256: sha, export_name: "Scientific data" })
      .mockResolvedValueOnce({ id: "d".repeat(32) })
      .mockReturnValueOnce(new Promise((_resolve, reject) => { fail = reject; }));
    const key = "scientific-export:11111111-1111-4111-8111-111111111111";
    const pending = call("data-export-package", "{}", key);
    await vi.waitFor(() => expect(mocks.request).toHaveBeenCalledWith("research_run", { project, job_id: "d".repeat(32) }, 0));
    mocks.request.mockResolvedValueOnce({ state: "running", cancel_requested: true });
    const shutdown = route === "shutdown" ? bridge.dispose() : null;
    if (route === "panel") expect(await call("data-export-cancel", key)).toEqual({ cancelled: true });
    if (route === "jobs") expect(await call("cancel", "d".repeat(32))).toEqual({ state: "running", cancel_requested: true });
    if (shutdown) {
      await vi.waitFor(() => expect(mocks.request).toHaveBeenCalledWith("research_cancel", { project, job_id: "d".repeat(32) }));
      expect(mocks.clients[0].dispose).not.toHaveBeenCalled();
    }
    expect(mocks.clients[0].cancelCurrent).not.toHaveBeenCalled();
    const rejected = expect(pending).rejects.toThrow("cancelled before publication");
    fail(new Error("Data export cancelled before publication"));
    await rejected;
    if (shutdown) await shutdown;
  });

  it.each(["plan", "picker"])("drains %s cancellation before disposing export workers", async (stage) => {
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: path.join(root, "Data.loci-study") });
    await call("create"); mocks.request.mockClear();
    let finish!: (value: unknown) => void;
    const response = new Promise(resolve => { finish = resolve; });
    if (stage === "plan") mocks.request.mockReturnValueOnce(response);
    else mocks.save.mockReturnValueOnce(response);
    const key = "scientific-export:11111111-1111-4111-8111-111111111111";
    const pending = stage === "plan" ? call("data-export-plan", {}, key) : call("data-export-package", "{}", key);
    const rejected = expect(pending).rejects.toThrow(/cancelled/);
    const shutdown = bridge.dispose();
    await Promise.resolve();
    expect(mocks.clients[0].dispose).not.toHaveBeenCalled();
    expect(mocks.clients[0].cancelCurrent).toHaveBeenCalledTimes(stage === "plan" ? 1 : 0);
    finish(stage === "plan" ? { plan: { plan_sha256: sha }, plan_json: "{}" } : { canceled: false, filePath: path.join(root, "Never written") });
    await rejected; await shutdown;
    expect(mocks.clients[0].dispose).toHaveBeenCalledOnce();
    expect(mocks.request.mock.calls.some(([method]) => method === "research_cancel" || method === "research_data_export_grant")).toBe(false);
  });

  it("keeps hard cancellation for an unrelated analysis job", async () => {
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: path.join(root, "Data.loci-study") });
    await call("create"); mocks.request.mockClear();
    let finish!: (value: unknown) => void;
    mocks.request.mockResolvedValueOnce({ id: "d".repeat(32) }).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const pending = call("execute", "cellpose_run", { source_id: "c".repeat(32) });
    await vi.waitFor(() => expect(mocks.request.mock.calls.some(([method]) => method === "research_run")).toBe(true));
    mocks.request.mockResolvedValueOnce({ state: "running", cancel_requested: true });
    await call("cancel", "d".repeat(32));
    expect(mocks.clients[0].cancelCurrent).toHaveBeenCalledOnce();
    finish({}); await pending;
  });

  it("preserves bound view autosaves during an export picker while keeping document guards", async () => {
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: path.join(root, "Data.loci-study") });
    await call("create"); mocks.request.mockClear();
    let closePicker!: (value: unknown) => void;
    mocks.save.mockReturnValueOnce(new Promise(resolve => { closePicker = resolve; }));
    const key = "scientific-export:11111111-1111-4111-8111-111111111111";
    const pending = call("data-export-package", "{}", key);
    const view = { source_id: "b".repeat(32), source_sha256: sha, expected_revision: 0, state: {} };
    await expect(call("execute", "save_source_view", view)).resolves.toEqual({});
    expect(mocks.request).toHaveBeenCalledWith("research_execute", { project: path.join(root, "Data.loci-study"), operation: "save_source_view", request: view });
    await expect(call("execute", "cellpose_run", { source_id: "b".repeat(32) })).rejects.toThrow("finish opening");
    await expect(call("open")).rejects.toThrow("active study operation");
    closePicker({ canceled: true }); await pending;
    let closeOpen!: (value: unknown) => void;
    mocks.open.mockReturnValueOnce(new Promise(resolve => { closeOpen = resolve; }));
    const opening = call("open");
    await expect(call("execute", "save_source_view", view)).rejects.toThrow("finish opening");
    closeOpen({ canceled: true, filePaths: [] }); await opening;
  });

  function graphFixture(state: "queued" | "succeeded" = "queued", owner: null | { policy_sha256: string; session_id: string | null } = null) {
    const runId = "a".repeat(32), jobId = "b".repeat(32), sourceId = "c".repeat(32);
    const request = { source_id: sourceId, selection: {}, recipe: {} };
    const key = `graph-v2:${runId}:labels`;
    const job = { id: jobId, operation: "run_recipe", request, request_key: key, request_hash: sha,
      state, created_at: "2026-10-30", updated_at: "2026-10-30", progress: 0, cancel_requested: false, result_ids: [], error: null };
    const run = { id: runId, kind: "workflow_run", revision: 1, data: { schema: "loci.workflow-run/v2", workflow_id: "d".repeat(32), workflow_revision: 1, project_id: "e".repeat(32), definition_sha256: sha, run_sha256: sha, plan: { plan_sha256: sha }, owner,
      state: state === "queued" ? "running" : "succeeded", cancel_requested: false, outputs: {},
      nodes: { labels: { state, intent: { operation: "run_recipe", request, request_key: key, request_sha256: sha, job_id: jobId }, output: state === "succeeded" ? { result_id: "f".repeat(32), revision_hash: sha } : null } } } };
    return { runId, jobId, job, status: { run, state: run.data.state, partial_results: [] } };
  }

  it("advances composed workflows through exact separate native jobs and never reruns completed nodes", async () => {
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: path.join(root, "Graph.loci-study") });
    await call("create"); mocks.request.mockClear();
    let done = false;
    mocks.request.mockImplementation(async (method: string, params: Record<string, unknown>) => {
      const fixture = graphFixture(done ? "succeeded" : "queued");
      if (method === "research_navigation_snapshot") return { jobs: [fixture.job] };
      if (method === "research_execute") return fixture.status;
      if (method === "research_run") { expect(params.job_id).toBe(fixture.jobId); done = true; return { job: { ...fixture.job, state: "succeeded" } }; }
      throw new Error(method);
    });
    const first = await call("execute", "workflow_graph_advance", { run_id: graphFixture().runId });
    expect(first).toMatchObject({ state: "succeeded" });
    await call("execute", "workflow_graph_advance", { run_id: graphFixture().runId });
    expect(mocks.request.mock.calls.filter(([method]) => method === "research_run")).toHaveLength(1);
    expect(mocks.request.mock.calls.some(([method]) => method === "research_submit")).toBe(false);
  });

  it("refuses agent-owned or mismatched composed child jobs before native execution", async () => {
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: path.join(root, "Graph.loci-study") });
    await call("create"); mocks.request.mockClear();
    const agent = graphFixture("queued", { policy_sha256: sha, session_id: "1".repeat(32) });
    mocks.request.mockImplementation(async (method: string) => method === "research_navigation_snapshot" ? { jobs: [agent.job] } : agent.status);
    await expect(call("execute", "workflow_graph_advance", { run_id: agent.runId })).rejects.toThrow("Agent-owned");
    const fixture = graphFixture();
    mocks.request.mockImplementation(async (method: string) => method === "research_navigation_snapshot" ? { jobs: [{ ...fixture.job, request_key: "another-job" }] } : fixture.status);
    await expect(call("execute", "workflow_graph_advance", { run_id: fixture.runId })).rejects.toThrow("exact composed workflow node");
    expect(mocks.request.mock.calls.some(([method]) => method === "research_run")).toBe(false);
  });

  it("keeps composed cancellation available while one native child owns the worker", async () => {
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: path.join(root, "Graph.loci-study") });
    await call("create"); mocks.request.mockClear();
    let finish!: () => void, cancelled = false;
    const fixture = graphFixture();
    mocks.request.mockImplementation(async (method: string, params: Record<string, unknown>) => {
      if (method === "research_navigation_snapshot") return { jobs: [fixture.job] };
      if (method === "research_run") return new Promise<void>((resolve) => { finish = resolve; });
      if (params.operation === "workflow_graph_cancel") { cancelled = true; return { ...fixture.status, state: "cancelling", run: { ...fixture.status.run, data: { ...fixture.status.run.data, state: "cancelling", cancel_requested: true } } }; }
      if (cancelled) return { ...fixture.status, state: "cancelled", run: { ...fixture.status.run, data: { ...fixture.status.run.data, state: "cancelled", cancel_requested: true } } };
      return fixture.status;
    });
    const advancing = call("execute", "workflow_graph_advance", { run_id: fixture.runId });
    await vi.waitFor(() => expect(finish).toBeDefined());
    await expect(call("execute", "workflow_graph_advance", { run_id: fixture.runId })).rejects.toThrow("already running");
    await expect(call("execute", "workflow_graph_cancel", { run_id: fixture.runId })).resolves.toMatchObject({ state: "cancelling" });
    expect(mocks.clients[0].cancelCurrent).toHaveBeenCalled();
    finish(); await expect(advancing).resolves.toMatchObject({ state: "cancelled" });
  });

  it("opens only fixed-ID model library links and rejects raw URLs or extra arguments", async () => {
    mocks.openExternal.mockReset().mockResolvedValue(undefined);
    await call("model-library-link", "cellpose-sam-v2-checkpoint");
    expect(mocks.openExternal).toHaveBeenCalledExactlyOnceWith(
      "https://huggingface.co/mouseland/cellpose-sam/blob/7c61431b5fbb078f3296754bd15d9f51b320f837/cpsam_v2",
    );
    mocks.openExternal.mockClear();
    await expect(
      call("model-library-link", "https://huggingface.co/mouseland/cellpose-sam"),
    ).rejects.toThrow("Choose a registered official model-library source.");
    await expect(
      call("model-library-link", "cellpose-sam-v2-checkpoint", "extra"),
    ).rejects.toThrow("Choose a registered official model-library source.");
    expect(mocks.openExternal).not.toHaveBeenCalled();
  });

  it("validates experiment observation requests and rejects stale cross-study completions", async () => {
    const studyA = path.join(root, "CellsA.loci-study");
    const studyB = path.join(root, "CellsB.loci-study");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: studyA });
    await call("create");
    mocks.request.mockClear();

    await expect(
      call("execute", "experiment_observations_get", {
        table_id: "t".repeat(32),
        offset: 0,
        find: { source_id: "a".repeat(32), result_id: "b".repeat(32), revision_hash: "c".repeat(64), label: 1 },
      }),
    ).rejects.toThrow(/cannot be combined/);
    await expect(
      call("execute", "experiment_observations_list", { limit: 201 }),
    ).rejects.toThrow(/200/);
    await expect(
      call("execute", "experiment_observations_plot", { table_id: "t".repeat(32), max_points: 501 }),
    ).rejects.toThrow(/500/);
    await expect(call("execute", "experiment_observations_pair", {
      x_table_id: "a".repeat(32), y_table_id: "a".repeat(32),
    })).rejects.toThrow(/distinct/);
    expect(mocks.request).not.toHaveBeenCalled();

    const contrast = { table_id: "a".repeat(32), report_hash: "a".repeat(64) };
    const design = { name: "QA pair", pairing_basis: "Authored fixture", reference_condition: "A",
      comparison_condition: "B", pairs: [{ reference_replicate: " 1", comparison_replicate: "1 " }] };
    const prefix = "experiment_observations_contrast_";
    for (const [op, payload] of [
      ["list", { ...contrast, path: "/bad" }], ["get", contrast], ["save", { ...contrast, design }],
      ["preview", { ...contrast, design: { ...design, pairing_basis: " " } }],
      ["preview", { ...contrast, design: { ...design, pairs: [...design.pairs, ...design.pairs] } }],
      ["list", { ...contrast, table_id: "b".repeat(32) }], ["unknown", contrast],
    ] as const) await expect(call("execute", prefix + op, payload)).rejects.toThrow(/Invalid paired comparison/);
    expect(mocks.request).not.toHaveBeenCalled();
    for (const [op, payload] of [["list", contrast], ["get", {...contrast, comparison_sha256: sha}],
      ["save", {...contrast, design, comparison_sha256: sha}]] as const) {
      await call("execute", prefix + op, payload);
      expect(mocks.request).toHaveBeenCalledWith("research_execute", {project: studyA, operation: prefix + op, request: payload});
    }
    let finishPca!: (value: unknown) => void;
    let finishContrast!: (value: unknown) => void;
    let finishPair!: (value: unknown) => void;
    let finishGet!: (value: unknown) => void;
    let finishPlot!: (value: unknown) => void;
    mocks.request.mockImplementation(async (method: string, params: Record<string, unknown>) => {
      if (method === "research_execute" && params.operation === "experiment_observations_pca_get") {
        return new Promise(resolve => { finishPca = resolve; });
      }
      if (method === "research_execute" && params.operation === prefix + "preview") {
        return new Promise(resolve => { finishContrast = resolve; });
      }
      if (method === "research_execute" && params.operation === "experiment_observations_get") {
        return new Promise((resolve) => { finishGet = resolve; });
      }
      if (method === "research_execute" && params.operation === "experiment_observations_plot") {
        return new Promise((resolve) => { finishPlot = resolve; });
      }
      if (method === "research_execute" && params.operation === "experiment_observations_pair") {
        return new Promise((resolve) => { finishPair = resolve; });
      }
      if (method === "research_create") {
        await fs.mkdir(params.path as string, { recursive: true });
        return { project: { title: "CellsB" } };
      }
      return {};
    });

    const inFlight = call("execute", "experiment_observations_get", {
      table_id: "t".repeat(32),
      offset: 0,
      limit: 50,
    });
    const inFlightPlot = call("execute", "experiment_observations_plot", {
      table_id: "t".repeat(32),
    });
    const inFlightPair = call("execute", "experiment_observations_pair", {
      x_table_id: "a".repeat(32), y_table_id: "b".repeat(32),
    });
    const inFlightPca = call("execute", "experiment_observations_pca_get", {
      anchor_hash: contrast.report_hash, analysis_id: "c".repeat(32), offset: 0,
    });
    await vi.waitFor(() => expect(finishPca).toBeDefined());
    const inFlightContrast = call("execute", prefix + "preview", { ...contrast, design });
    await vi.waitFor(() => expect(finishContrast).toBeDefined());
    await vi.waitFor(() => expect(finishPair).toBeDefined());
    await vi.waitFor(() => expect(finishGet).toBeDefined());
    await vi.waitFor(() => expect(finishPlot).toBeDefined());
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: studyB });
    await call("create");
    finishPca({});
    finishContrast({});
    finishPair({});
    finishGet({ table_id: "t".repeat(32) });
    finishPlot({ table_id: "t".repeat(32) });
    await expect(inFlight).rejects.toThrow(/study changed/);
    await expect(inFlightPca).rejects.toThrow(/study changed/);
    await expect(inFlightContrast).rejects.toThrow(/study changed/);
    await expect(inFlightPair).rejects.toThrow(/study changed/);
    await expect(inFlightPlot).rejects.toThrow(/study changed/);
  });

  it("exports only an exact saved paired comparison through the native picker", async () => {
    const study = path.join(root, "Paired.loci-study");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: study });
    await call("create");
    mocks.request.mockClear();
    const request = {table_id: "a".repeat(32), report_hash: "a".repeat(64), comparison_sha256: "b".repeat(64)};
    const destination = path.join(root, "comparison.json");
    await expect(call("export-paired-comparison", {...request, destination})).rejects.toThrow();
    await expect(call("export-paired-comparison", request, destination)).rejects.toThrow();
    mocks.save.mockResolvedValueOnce({canceled: true});
    await expect(call("export-paired-comparison", request)).resolves.toBeNull();
    expect(mocks.request).not.toHaveBeenCalled();
    const receipt = {...request, basename: path.basename(destination), sha256: "d".repeat(64)};
    mocks.save.mockResolvedValueOnce({canceled: false, filePath: destination});
    mocks.request.mockResolvedValueOnce(receipt);
    await expect(call("export-paired-comparison", request)).resolves.toEqual(receipt);
    expect(mocks.request).toHaveBeenCalledExactlyOnceWith("research_observation_contrast_export", {project: study, request, destination}, 0);
    mocks.save.mockResolvedValueOnce({canceled: false, filePath: destination});
    mocks.request.mockResolvedValueOnce({...receipt, comparison_sha256: "f".repeat(64)});
    await expect(call("export-paired-comparison", request)).rejects.toThrow();
  });

  it("restricts paired figures to the SVG picker and the bound worker receipt", async () => {
    const study = path.join(root, "Pairs.loci-study");
    mocks.save.mockResolvedValueOnce({canceled: false, filePath: study});
    await call("create");
    mocks.request.mockClear();
    mocks.save.mockClear();
    const binding = {table_id: "a".repeat(32), report_hash: "a".repeat(64), comparison_sha256: "b".repeat(64)};
    const request = {...binding, format: "svg"};
    const destination = path.join(root, "comparison.svg");
    const exportFigure = (value: unknown) => call("export-paired-comparison", value);
    for (const extra of [{destination}, {svg: "<svg/>"}, {format: "png"}, {format: undefined}]) {
      await expect(exportFigure({...request, ...extra})).rejects.toThrow();
    }
    expect(mocks.save).not.toHaveBeenCalled();
    mocks.save.mockResolvedValueOnce({canceled: true});
    await expect(exportFigure(request)).resolves.toBeNull();
    expect(mocks.request).not.toHaveBeenCalled();
    expect(mocks.save).toHaveBeenCalledWith(expect.objectContaining({
      title: "Export paired figure", filters: [{name: "Editable paired figure", extensions: ["svg"]}],
    }));
    const receipt = {...request, basename: path.basename(destination), sha256: "d".repeat(64)};
    mocks.save.mockResolvedValueOnce({canceled: false, filePath: destination});
    mocks.request.mockResolvedValueOnce(receipt);
    await expect(exportFigure(request)).resolves.toEqual(receipt);
    expect(mocks.request).toHaveBeenCalledExactlyOnceWith("research_observation_contrast_export", {project: study, request, destination}, 0);
    mocks.save.mockResolvedValueOnce({canceled: false, filePath: destination});
    mocks.request.mockResolvedValueOnce({...binding, basename: receipt.basename, sha256: receipt.sha256});
    await expect(exportFigure(request)).rejects.toThrow();
  });

  it("exports an exact cell population only through the native destination picker", async () => {
    const study = path.join(root, "Cells.loci-study");
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: study });
    await call("create");
    mocks.request.mockClear();
    const request = {
      table_id: "a".repeat(32), report_hash: "a".repeat(64),
      population_id: "b".repeat(32), population_sha256: "b".repeat(64),
    };
    await expect(call("export-cell-population", { ...request, destination: "/renderer.json" }))
      .rejects.toThrow(/exact saved cell population/);
    mocks.save.mockResolvedValueOnce({ canceled: true });
    await expect(call("export-cell-population", request)).resolves.toBeNull();
    expect(mocks.request).not.toHaveBeenCalled();

    const destination = path.join(root, "Membership.json");
    const receipt = {
      schema: "loci.observation-population-export/v1",
      basename: path.basename(destination),
      population_sha256: request.population_sha256,
      sha256: "c".repeat(64),
    };
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: destination });
    mocks.request.mockResolvedValueOnce(receipt);
    await expect(call("export-cell-population", request)).resolves.toEqual(receipt);
    expect(mocks.request).toHaveBeenCalledExactlyOnceWith(
      "research_observation_population_export", { project: study, request, destination }, 0,
    );
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: destination });
    mocks.request.mockResolvedValueOnce({ ...receipt, population_sha256: "d".repeat(64) });
    await expect(call("export-cell-population", request)).rejects.toThrow(/receipt does not match/);
    const polygon = { ...request, y_table_id: "e".repeat(32) };
    const polygonReceipt = { ...receipt, schema: "loci.paired-cell-polygon-export/v1" };
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: destination });
    mocks.request.mockResolvedValueOnce(polygonReceipt);
    await expect(call("export-cell-population", polygon)).resolves.toEqual(polygonReceipt);
    expect(mocks.request).toHaveBeenLastCalledWith("research_observation_population_export",
      { project: study, request: polygon, destination }, 0);
    mocks.save.mockResolvedValueOnce({ canceled: false, filePath: destination });
    mocks.request.mockResolvedValueOnce(receipt);
    await expect(call("export-cell-population", polygon)).rejects.toThrow(/receipt does not match/);
  });

});
