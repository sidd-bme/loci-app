import type { ResearchResult, ResearchSelection, ResearchSource } from "./research-contracts";

export interface SpotPlane {
  source_id: string; source_sha256: string; series: number; t: number; c: number; z: number; width: number; height: number;
}
export interface SpotTable extends SpotPlane {
  id: string; document_sha256: string; file_sha256: string; model: string; software_version: string; point_count: number;
  preview_id?: string; preview_sha256?: string;
}
export interface SpotiflowStatus { platform_supported: boolean; runtime_ready: boolean; model_ready: boolean; ready: boolean }
export interface SpotiflowInstallPlan { download_bytes: number; required_free_bytes: number; available_bytes: number; platform_supported: boolean }
export interface SpotiflowInstallProgress {
  state: "pending" | "running" | "succeeded" | "cancelled" | "failed";
  phase: "pending" | "download" | "unpack" | "install" | "verify" | "ready";
  completed_bytes: number; total_bytes: number;
}
export interface SpotiflowPreview {
  preview_id: string; preview_sha256: string; binding: SpotPlane; point_count: number;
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
  spotiflowStatus?(): Promise<SpotiflowStatus>;
  setupSpotiflow?(part: "runtime" | "weights"): Promise<SpotiflowStatus | null>;
  spotiflowInstallPlan?(): Promise<SpotiflowInstallPlan>;
  installSpotiflowRuntime?(): Promise<SpotiflowStatus>;
  installSpotiflowModel?(): Promise<SpotiflowStatus>;
  spotiflowInstallProgress?(): Promise<SpotiflowInstallProgress | null>;
  cancelSpotiflowInstall?(): Promise<boolean>;
  previewSpotiflow?(binding: SpotPlane): Promise<SpotiflowPreview>;
  saveSpotiflow?(binding: SpotPlane, previewId: string, previewSha256: string): Promise<SpotTable>;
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

const detectorId = "spotiflow-fluo-live";
export const SPOTIFLOW_ARCHIVE = {
  id: detectorId,
  sizeBytes: 87866897,
  sha256: "4d29f6874bc6ecbcacf760e2fb34d3547c0ec899ad449415fcbfd8637f32e729",
  url: "https://github.com/weigertlab/spotiflow-models/releases/download/0.6.0/fluo_live.zip",
  redirectOrigins: ["https://release-assets.githubusercontent.com"],
} as const;
const digest = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const validCount = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0 && n <= 50000;

export function spotiflowInputIssue(b: SpotPlane, dtype: string | undefined) {
  if (b.width < 64 || b.height < 64 || b.width > 1024 || b.height > 1024)
    return "The detector accepts full planes from 64 to 1,024 pixels along each axis.";
  if (!dtype || !["uint8", "uint16", "float32"].includes(dtype))
    return "Choose a uint8, uint16 or float32 fluorescence channel.";
  return undefined;
}

export function checkedSpotiflowStatus(value: unknown): SpotiflowStatus {
  const s = value as (SpotiflowStatus & { model_id: string }) | null;
  if (!s || s.model_id !== detectorId || typeof s.platform_supported !== "boolean" ||
      typeof s.runtime_ready !== "boolean" || typeof s.model_ready !== "boolean" ||
      s.ready !== (s.platform_supported && s.runtime_ready && s.model_ready)) throw new Error("Invalid Spotiflow setup status.");
  return { platform_supported: s.platform_supported, runtime_ready: s.runtime_ready, model_ready: s.model_ready, ready: s.ready };
}

export function checkedSpotiflowPreview(value: unknown, plane: SpotPlane, jobId: string): SpotiflowPreview {
  const p = value as (SpotiflowPreview & { adopted: boolean; job?: { id: string; state: string } }) | null;
  if (!p || p.adopted !== false || typeof p.preview_id !== "string" || !/^[a-f0-9]{32}$/.test(p.preview_id) ||
      p.preview_id !== jobId || p.job?.id !== jobId || p.job.state !== "succeeded" || !digest(p.preview_sha256) ||
      !sameSpotPlane(checkedSpotPlane(p.binding), plane) || !validCount(p.point_count) || !Array.isArray(p.rows) ||
      p.rows.length !== Math.min(1000, p.point_count) || p.rows.some((r, i) => !r || r.point_id !== i + 1 ||
        !Number.isFinite(r.y) || r.y < -0.5 || r.y >= plane.height - 0.5 ||
        !Number.isFinite(r.x) || r.x < -0.5 || r.x >= plane.width - 0.5 ||
        !Number.isFinite(r.intensity) || !Number.isFinite(r.probability) || r.probability < 0 || r.probability > 1))
    throw new Error("The detector preview does not match the selected plane.");
  return { preview_id: p.preview_id, preview_sha256: p.preview_sha256, binding: plane, point_count: p.point_count,
    rows: p.rows.map(({ point_id, y, x, intensity, probability }) => ({ point_id, y, x, intensity, probability })) };
}

export function checkedSavedDetections(value: unknown, plane: SpotPlane, id: string, sha256: string): SpotTable {
  const t = value as (SpotTable & { native_receipt?: { model_id: string; output_sha256: string; point_count: number } }) | null;
  if (!t || !sameSpotPlane(t, plane) || !digest(t.document_sha256) || t.id !== t.document_sha256.slice(0, 32) ||
      !digest(t.file_sha256) || t.preview_id !== id || t.preview_sha256 !== sha256 || !validCount(t.point_count) ||
      t.native_receipt?.model_id !== detectorId || t.native_receipt.output_sha256 !== t.file_sha256 ||
      t.native_receipt.point_count !== t.point_count) throw new Error("The saved detections do not match the reviewed preview.");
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
