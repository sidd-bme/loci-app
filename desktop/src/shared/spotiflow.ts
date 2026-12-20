import type {
  ManagedRuntimeInstallPlan,
  ManagedRuntimeInstallProgress,
} from "./managed-runtime-install";
import type { ResearchResult, ResearchSelection, ResearchSource } from "./research-contracts";

export interface SpotPlane {
  source_id: string; source_sha256: string; series: number; t: number; c: number; z: number; width: number; height: number;
}
export interface SpotTable extends SpotPlane {
  id: string; document_sha256: string; file_sha256: string; model: string; software_version: string; point_count: number;
  preview_id?: string; preview_sha256?: string;
  native_receipt?: { model_id: SpotiflowId };
}
export interface SpotiflowStatus extends Partial<ReturnType<typeof spotiflowIdentity>> {
  platform_supported: boolean; runtime_ready: boolean; model_ready: boolean; ready: boolean;
}
export type SpotiflowInstallPlan = ManagedRuntimeInstallPlan;
export type SpotiflowInstallProgress = ManagedRuntimeInstallProgress;
export interface SpotiflowPreview {
  preview_id: string; preview_sha256: string; binding: SpotPlane; point_count: number;
  native_receipt?: { model_id: SpotiflowId };
  rows: { point_id: number; y: number; x: number; intensity: number; probability: number }[];
}
export interface SpotRow {
  point_id: number; x: number; y: number; x_text: string; y_text: string; pixel_x: number; pixel_y: number;
  detector_probability: number | null; upstream_intensity: number | null; raw_value: number | null;
}
export interface SpotPage { table: SpotTable; offset: number; total: number; rows: SpotRow[] }
export interface SpotCounts {
  table: SpotTable; result_id: string; revision_hash: string; review_revision: number; review_sha256: string;
  point_channel: number; label_channel: number; offset: number; total: number; point_count: number; background_count: number; rows: { object_id: number; spot_count: number }[];
}
export interface SpotiflowApi {
  spotiflowStatus?(modelId?: SpotiflowId): Promise<SpotiflowStatus>;
  setupSpotiflow?(part: "runtime" | "weights", modelId?: SpotiflowId): Promise<SpotiflowStatus | null>;
  spotiflowInstallPlan?(): Promise<SpotiflowInstallPlan>;
  installSpotiflowRuntime?(): Promise<SpotiflowStatus>;
  installSpotiflowModel?(modelId?: SpotiflowId): Promise<SpotiflowStatus>;
  spotiflowInstallProgress?(): Promise<SpotiflowInstallProgress | null>;
  cancelSpotiflowInstall?(): Promise<boolean>;
  previewSpotiflow?(binding: SpotPlane, modelId?: SpotiflowId): Promise<SpotiflowPreview>;
  saveSpotiflow?(binding: SpotPlane, previewId: string, previewSha256: string, modelId?: SpotiflowId): Promise<SpotTable>;
  importSpotiflow?(binding: SpotPlane, model: string): Promise<SpotTable | null>;
  listSpotiflow?(binding: SpotPlane): Promise<{ tables: SpotTable[] }>;
  spotiflowPoints?(binding: SpotPlane, id: string, offset: number, limit: number): Promise<SpotPage>;
  spotiflowCounts?(binding: SpotPlane, id: string, resultId: string, revision: string, offset: number, limit: number): Promise<SpotCounts>;
}
export interface SpotPointOverlay { table: SpotTable; rows: SpotRow[]; selected: number | null }

export function spotPlane(source: ResearchSource, s: ResearchSelection, projection: string): SpotPlane | string {
  const d = source.metadata.dimensions;
  if (source.locator_state || source.source_kind !== "native" || !d || !Number.isSafeInteger(source.metadata.selected_series) ||
      (d.s ?? 1) !== 1 || source.metadata.palette || source.metadata.sample_semantics !== "none" || source.metadata.axes?.includes("S"))
    return "Choose a linked native scalar image.";
  if (d.x * d.y > 4 * 1024 ** 2) return "Choose a native plane with at most 4,194,304 pixels.";
  if (projection !== "plane" || s.z_stop !== undefined || s.level !== 0 || s.x !== 0 || s.y !== 0 || s.width !== d.x || s.height !== d.y)
    return "Choose a full-resolution, uncropped YX plane.";
  if ((["t", "c", "z"] as const).some(k => !Number.isSafeInteger(s[k]) || s[k] < 0 || s[k] >= d[k]))
    return "Choose a valid time, channel and Z plane.";
  return { source_id: source.id, source_sha256: source.sha256, series: source.metadata.selected_series ?? 0,
    t: s.t, c: s.c, z: s.z, width: d.x, height: d.y };
}

const planeKeys = ["source_id", "source_sha256", "series", "t", "c", "z", "width", "height"] as const;
export function sameSpotPlane(a: SpotPlane, b: SpotPlane) { return planeKeys.every(k => a[k] === b[k]); }
export function checkedSpotPlane(value: unknown): SpotPlane {
  if (!value || typeof value !== "object" || Object.keys(value).length !== planeKeys.length ||
      !planeKeys.every(k => Object.hasOwn(value, k))) throw new Error("Choose an exact registered source plane.");
  const v = value as SpotPlane;
  if (typeof v.source_id !== "string" || !/^[a-f0-9]{32}$/.test(v.source_id) ||
      typeof v.source_sha256 !== "string" || !/^[a-f0-9]{64}$/.test(v.source_sha256) ||
      !([v.series, v.t, v.c, v.z, v.width - 1, v.height - 1].every(n => Number.isSafeInteger(n) && n >= 0)) ||
      !Number.isSafeInteger(v.width) || !Number.isSafeInteger(v.height)) throw new Error("Invalid source plane identity.");
  return v;
}

export const SPOT_MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9 _+.-]{0,79}$/;

export const SPOTIFLOW_DEFAULT_ID = "spotiflow-fluo-live";
function release(stem: string, label: string, sizeBytes: number, sha256: string, weightsSha256: string, prob_thresh: number) {
  return {
    filename: stem + ".zip", label, version: stem + " 0.6.0 best", sizeBytes, sha256, weightsSha256, prob_thresh,
    url: "https://github.com/weigertlab/spotiflow-models/releases/download/0.6.0/" + stem + ".zip",
  } as const;
}

export const SPOTIFLOW_MODELS = {
  [SPOTIFLOW_DEFAULT_ID]: release("fluo_live", "Live cells", 87_866_897,
    "4d29f6874bc6ecbcacf760e2fb34d3547c0ec899ad449415fcbfd8637f32e729",
    "9ffe622630950c888514a173990cb76dad8a578946481b112d7a701ce5d16278", 0.5),
  "spotiflow-general": release("general", "General", 87_885_382,
    "1da93a8282fedab697dbb9f5c24f623e452063b296ffaad9becd0afdc7bd2797",
    "1c3575464d621924b27f4deb66495b807f175a0ccd995d3533403f00daf806f2", 0.49999999999999994),
  "spotiflow-hybiss": release("hybiss", "HybISS", 87_945_684,
    "d6221339a104cddfac77b3b8a1014bd316a7060934d69bc078f5a653cb72658b",
    "fa5d5cb313bcfd75527f3d0962ccc3654bc7aa33359097d16f3b0835b0103bd1", 0.5319999999999999),
  "spotiflow-synth-complex": release("synth_complex", "Synthetic", 87_896_954,
    "e47cf86a4d0ec5defa7712d8ac33b988a843c66428e9e2a4333a5697d52c1c97",
    "bdac7d769d8c4b3450e4782ed5a2f6a575892058ee36ad19ef656a610efeb3be", 0.5239999999999999),
} as const;
export type SpotiflowId = keyof typeof SPOTIFLOW_MODELS;
export function isSpotiflowId(value: unknown): value is SpotiflowId {
  return typeof value === "string" && Object.hasOwn(SPOTIFLOW_MODELS, value);
}

export function spotiflowIdentity(modelId: SpotiflowId = SPOTIFLOW_DEFAULT_ID) {
  if (!isSpotiflowId(modelId)) throw new Error("Choose a registered Spotiflow model.");
  const model = SPOTIFLOW_MODELS[modelId];
  return {
    model_id: modelId, model_version: model.version, archive_sha256: model.sha256, archive_bytes: model.sizeBytes,
  } as const;
}

export function spotiflowArchive(modelId: SpotiflowId = SPOTIFLOW_DEFAULT_ID) {
  if (!isSpotiflowId(modelId)) throw new Error("Choose a registered Spotiflow model.");
  const { sizeBytes, sha256, url } = SPOTIFLOW_MODELS[modelId];
  return { id: modelId, sizeBytes, sha256, url, redirectOrigins: ["https://release-assets.githubusercontent.com"] } as const;
}
export const SPOTIFLOW_ARCHIVE = spotiflowArchive();
const digest = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const validCount = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0 && n <= 50000;

export function spotiflowInputIssue(b: SpotPlane, dtype: string | undefined) {
  if (b.width < 64 || b.height < 64 || b.width > 1024 || b.height > 1024)
    return "The detector accepts full planes from 64 to 1,024 pixels along each axis.";
  if (!dtype || !["uint8", "uint16", "float32"].includes(dtype))
    return "Choose a uint8, uint16 or float32 fluorescence channel.";
  return undefined;
}

export function checkedSpotiflowStatus(value: unknown, modelId?: SpotiflowId): SpotiflowStatus {
  const s = value as SpotiflowStatus | null;
  const identity = spotiflowIdentity(modelId);
  if (!s || s.model_id !== identity.model_id || s.model_version !== identity.model_version ||
      s.archive_sha256 !== identity.archive_sha256 || s.archive_bytes !== identity.archive_bytes ||
      typeof s.platform_supported !== "boolean" ||
      typeof s.runtime_ready !== "boolean" || typeof s.model_ready !== "boolean" ||
      s.ready !== (s.platform_supported && s.runtime_ready && s.model_ready)) throw new Error("Invalid Spotiflow setup status.");
  return { ...(modelId === undefined ? {} : identity),
    platform_supported: s.platform_supported, runtime_ready: s.runtime_ready, model_ready: s.model_ready, ready: s.ready };
}

interface NativeReceipt {
  schema: string; model_id: SpotiflowId; model_version: string; archive_sha256: string;
  model_files_sha256: Record<string, string>; parameters: { prob_thresh: number };
  output_sha256: string; point_count: number; shape_yx: number[];
}

function matchesReceipt(value: unknown, plane: SpotPlane, count: number, modelId: SpotiflowId = SPOTIFLOW_DEFAULT_ID): value is NativeReceipt {
  if (!isSpotiflowId(modelId)) return false;
  const receipt = value as NativeReceipt | null;
  const model = SPOTIFLOW_MODELS[modelId];
  return receipt?.schema === "loci.spotiflow-native/v1" && receipt.model_id === modelId &&
    receipt.model_version === model.version && receipt.archive_sha256 === model.sha256 &&
    receipt.model_files_sha256?.["best.pt"] === model.weightsSha256 &&
    receipt.parameters?.prob_thresh === model.prob_thresh && receipt.point_count === count &&
    digest(receipt.output_sha256) && Array.isArray(receipt.shape_yx) && receipt.shape_yx.length === 2 &&
    receipt.shape_yx[0] === plane.height && receipt.shape_yx[1] === plane.width;
}

export function checkedSpotiflowPreview(value: unknown, plane: SpotPlane, jobId: string, modelId?: SpotiflowId): SpotiflowPreview {
  const p = value as (SpotiflowPreview & { adopted: boolean; job?: { id: string; state: string } }) | null;
  if (!p || p.adopted !== false || typeof p.preview_id !== "string" || !/^[a-f0-9]{32}$/.test(p.preview_id) ||
      p.preview_id !== jobId || p.job?.id !== jobId || p.job.state !== "succeeded" || !digest(p.preview_sha256) ||
      !sameSpotPlane(checkedSpotPlane(p.binding), plane) || !validCount(p.point_count) ||
      !matchesReceipt(p.native_receipt, plane, p.point_count, modelId) || !Array.isArray(p.rows) ||
      p.rows.length !== Math.min(1000, p.point_count) || p.rows.some((r, i) => !r || r.point_id !== i + 1 ||
        !Number.isFinite(r.y) || r.y < -0.5 || r.y >= plane.height - 0.5 ||
        !Number.isFinite(r.x) || r.x < -0.5 || r.x >= plane.width - 0.5 ||
        !Number.isFinite(r.intensity) || !Number.isFinite(r.probability) || r.probability < 0 || r.probability > 1))
    throw new Error("The detector preview does not match the selected plane.");
  return { preview_id: p.preview_id, preview_sha256: p.preview_sha256, binding: plane, point_count: p.point_count,
    ...(modelId === undefined ? {} : { native_receipt: { model_id: modelId } }),
    rows: p.rows.map(({ point_id, y, x, intensity, probability }) => ({ point_id, y, x, intensity, probability })) };
}

export function checkedSavedDetections(value: unknown, plane: SpotPlane, id: string, sha256: string, modelId?: SpotiflowId): SpotTable {
  const t = value as SpotTable | null;
  if (!t || !sameSpotPlane(t, plane) || !digest(t.document_sha256) || t.id !== t.document_sha256.slice(0, 32) ||
      !digest(t.file_sha256) || t.preview_id !== id || t.preview_sha256 !== sha256 || !validCount(t.point_count) ||
      !matchesReceipt(t.native_receipt, plane, t.point_count, modelId) || t.native_receipt.output_sha256 !== t.file_sha256 ||
      t.model !== t.native_receipt.model_version || t.software_version !== "0.6.5")
    throw new Error("The saved detections do not match the reviewed preview.");
  return t;
}

export function compatibleSpotMask(b: SpotPlane, r: ResearchResult) {
  const s = r.selection, labels = r.arrays?.labels;
  return r.schema === "loci.research-result/v1" && r.source_id === b.source_id && r.source_sha256 === b.source_sha256 &&
    !r.channel_mapping?.length && !["registered-derived", "resampled-derived"].includes(r.kind) &&
    labels?.shape?.length === 2 && labels.shape[0] === b.height && labels.shape[1] === b.width &&
    r.review?.disposition === "reviewed" && (!r.review.revision_hash || r.review.revision_hash === r.revision_hash) &&
    (!r.review.result_id || r.review.result_id === r.id) && s && s.level === 0 && s.x === 0 && s.y === 0 && s.width === b.width && s.height === b.height &&
    s.t === b.t && Number.isSafeInteger(s.c) && s.c >= 0 && s.z === b.z && s.z_stop === undefined;
}
