import type { ResearchResult, ResearchSelection, ResearchSource } from "./research-contracts";

export interface SpotPlane {
  source_id: string; source_sha256: string; series: number; t: number; c: number; z: number; width: number; height: number;
}
export interface SpotTable extends SpotPlane {
  id: string; document_sha256: string; file_sha256: string; model: string; software_version: string; point_count: number;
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

export function compatibleSpotMask(b: SpotPlane, r: ResearchResult) {
  const s = r.selection, labels = r.arrays?.labels;
  return r.schema === "loci.research-result/v1" && r.source_id === b.source_id && r.source_sha256 === b.source_sha256 &&
    !r.channel_mapping?.length && !["registered-derived", "resampled-derived"].includes(r.kind) &&
    labels?.shape?.length === 2 && labels.shape[0] === b.height && labels.shape[1] === b.width &&
    r.review?.disposition === "reviewed" && (!r.review.revision_hash || r.review.revision_hash === r.revision_hash) &&
    (!r.review.result_id || r.review.result_id === r.id) && s && s.level === 0 && s.x === 0 && s.y === 0 && s.width === b.width && s.height === b.height &&
    s.t === b.t && Number.isSafeInteger(s.c) && s.c >= 0 && s.z === b.z && s.z_stop === undefined;
}
