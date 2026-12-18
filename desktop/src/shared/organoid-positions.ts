import type { ResearchSelection, ResearchSource } from "./research-contracts";

export const ORGANOID_POSITIONS_OPERATION = "organoid_positions_preview";
export const ORGANOID_POSITIONS_TASK_PREFIX = "organoid-positions-preview";
export const ORGANOID_POSITIONS_MODEL_ID = "organoidtracker-v3-nuclear-positions";
export const ORGANOID_POSITIONS_CHECKPOINT_SHA256 = "4f9848c2d34b8dc699ab26f2262ffc5140caae71e4053133bbcaeba056245c4f";
export const ORGANOID_POSITIONS_ARCHIVE = {
  id: "models_all.zip",
  sizeBytes: 296_341_241,
  sha256: "000604534e8b987c2cb64170f653494061536e307f440c1817425f7a238ff1fd",
  url: "https://zenodo.org/records/18479952/files/models_all.zip?download=1",
} as const;

export type OrganoidPositionsSelection = ResearchSelection & { level: 0; z_stop: number };
export interface OrganoidPositionsBinding { source_id: string; source_sha256: string }
export interface OrganoidPositionsRequest extends OrganoidPositionsBinding {
  series: number;
  selection: OrganoidPositionsSelection;
}
export interface OrganoidPosition { z: number; y: number; x: number; raw_value: number }
interface OrganoidPositionsData extends OrganoidPositionsRequest {
  points: OrganoidPosition[];
  spacing_zyx_um: [number, number, number];
  interval_s: number;
  context_frames: [number, number];
  model_id: typeof ORGANOID_POSITIONS_MODEL_ID;
  checkpoint_sha256: string;
}
export interface OrganoidPositionsPreview extends OrganoidPositionsData {
  adopted: false;
  preview_id: string;
  preview_sha256: string;
  image: string;
  index: number;
}
export interface OrganoidPositionsSet extends OrganoidPositionsData {
  id: string;
  positions_sha256: string;
}
export interface OrganoidPositionsSummary {
  id: string;
  positions_sha256: string;
  selection: OrganoidPositionsSelection;
  point_count: number;
}
export interface OrganoidPositionsStatus {
  model_id: string;
  platform_supported: boolean;
  runtime_ready: boolean;
  model_ready: boolean;
  ready: boolean;
}
export interface OrganoidPositionsApi {
  organoidPositionsStatus?(): Promise<OrganoidPositionsStatus>;
  setupOrganoidPositions?(mode: "download" | "weights"): Promise<OrganoidPositionsStatus | null>;
  cancelOrganoidPositionsDownload?(): Promise<boolean>;
  revokeOrganoidPositionsPreview?(key: string): Promise<void>;
  saveOrganoidPositions?(request: OrganoidPositionsRequest, previewId: string, previewSha256: string): Promise<OrganoidPositionsSet>;
  listOrganoidPositions?(binding: OrganoidPositionsBinding): Promise<OrganoidPositionsSummary[]>;
  loadOrganoidPositions?(binding: OrganoidPositionsBinding, id: string): Promise<OrganoidPositionsSet>;
}

function record(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}
const integer = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0 && v < 2 ** 31;
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const positive = (v: unknown): v is number => finite(v) && v > 0;
export const isOrganoidPositionsId = (v: unknown): v is string => typeof v === "string" && /^[a-f0-9]{32}$/u.test(v);
export const isOrganoidPositionsDigest = (v: unknown): v is string => typeof v === "string" && /^[a-f0-9]{64}$/u.test(v);
const positionKeys = ["x", "y", "width", "height", "t", "c", "z", "z_stop", "level"] as const;
const maxPoints = 20_000;
const checkpointBytes = 96_113_303;
export const ORGANOID_POSITIONS_MAX_SIDE = 256;
export const ORGANOID_POSITIONS_MIN_SIDE = 32;
export const ORGANOID_POSITIONS_MAX_DEPTH = 32;
const requiredSpacing = [2, 0.32, 0.32] as const;
const compatibleSpacing = (n: unknown, i: number) => positive(n) &&
  Math.abs(n - requiredSpacing[i]) <= 1e-6;
const fitsRegion = (s: OrganoidPositionsSelection) => s.z_stop - s.z >= 2 &&
  s.z_stop - s.z <= ORGANOID_POSITIONS_MAX_DEPTH && [s.width, s.height].every(n => n >= ORGANOID_POSITIONS_MIN_SIDE && n <= ORGANOID_POSITIONS_MAX_SIDE);

function selectionOf(v: unknown): OrganoidPositionsSelection {
  if (!record(v) || Object.keys(v).length !== positionKeys.length || !positionKeys.every(k => integer(v[k])) ||
      v.level !== 0 || Number(v.z_stop) <= Number(v.z) || !positive(v.width) || !positive(v.height) ||
      !integer(Number(v.x) + v.width) || !integer(Number(v.y) + v.height))
    throw new Error("Choose a bounded, full-resolution OrganoidTracker region.");
  const selection = v as unknown as OrganoidPositionsSelection;
  if (!fitsRegion(selection)) throw new Error("Choose 32–256 pixels across X and Y and 2–32 Z sections.");
  return selection;
}

function bindingOf(v: unknown): OrganoidPositionsBinding {
  if (!record(v) || !isOrganoidPositionsId(v.source_id) || !isOrganoidPositionsDigest(v.source_sha256))
    throw new Error("Choose an exact OrganoidTracker source image.");
  return { source_id: v.source_id, source_sha256: v.source_sha256 };
}

export function checkedOrganoidPositionsBinding(v: unknown): OrganoidPositionsBinding {
  if (!record(v) || Object.keys(v).length !== 2) throw new Error("Choose an exact OrganoidTracker source image.");
  return bindingOf(v);
}

function requestOf(v: unknown): OrganoidPositionsRequest {
  const binding = bindingOf(v);
  if (!record(v) || !integer(v.series)) throw new Error("Choose the exact source series.");
  return { ...binding, series: v.series, selection: selectionOf(v.selection) };
}

export function checkedOrganoidPositionsRequest(v: unknown): OrganoidPositionsRequest {
  if (!record(v) || Object.keys(v).length !== 4) throw new Error("Choose an exact OrganoidTracker request.");
  return requestOf(v);
}

function matchesSource(a: OrganoidPositionsBinding, b: OrganoidPositionsBinding) {
  return a.source_id === b.source_id && a.source_sha256 === b.source_sha256;
}

export function matchesOrganoidPositionsRequest(a: OrganoidPositionsRequest, b: OrganoidPositionsRequest) {
  return matchesSource(a, b) && a.series === b.series && positionKeys.every(k => a.selection[k] === b.selection[k]);
}

function dataOf(v: Record<string, unknown>): OrganoidPositionsData {
  const request = requestOf(v);
  const s = request.selection;
  const points = v.points;
  const spacing = v.spacing_zyx_um;
  const context = v.context_frames;
  if (v.model_id !== ORGANOID_POSITIONS_MODEL_ID || v.checkpoint_sha256 !== ORGANOID_POSITIONS_CHECKPOINT_SHA256 ||
      !Array.isArray(points) || points.length > maxPoints || (v.point_count !== undefined && v.point_count !== points.length) ||
      !Array.isArray(spacing) || spacing.length !== 3 || !spacing.every(compatibleSpacing) || !positive(v.interval_s) ||
      !Array.isArray(context) || context.length !== 2 || !context.every(integer) || context[0] !== s.t ||
      ![s.t, s.t + 1].includes(context[1]))
    throw new Error("The OrganoidTracker result has invalid calibration or model identity.");
  const seen = new Set<string>();
  const cleanPoints: OrganoidPosition[] = points.map(point => {
    if (!record(point) || Object.keys(point).length !== 4 || !integer(point.z) || !integer(point.y) ||
        !integer(point.x) || !finite(point.raw_value) || point.z < s.z || point.z >= s.z_stop ||
        point.y < s.y || point.y >= s.y + s.height || point.x < s.x || point.x >= s.x + s.width)
      throw new Error("An OrganoidTracker position is outside its native region.");
    const center = `${point.z},${point.y},${point.x}`;
    if (seen.has(center)) throw new Error("The same nuclear center occurs more than once.");
    seen.add(center);
    return { z: point.z, y: point.y, x: point.x, raw_value: point.raw_value };
  });
  return { ...request, points: cleanPoints, spacing_zyx_um: [spacing[0], spacing[1], spacing[2]],
    context_frames: [context[0], context[1]], interval_s: v.interval_s,
    model_id: v.model_id, checkpoint_sha256: v.checkpoint_sha256 };
}

function nativeSectionPng(value: unknown, selection: OrganoidPositionsSelection): value is string {
  const prefix = "data:image/png;base64,";
  if (typeof value !== "string" || value.length > 2_000_000 || !value.startsWith(prefix + "iVBORw0KGgo"))
    return false;
  const encoded = value.slice(prefix.length);
  if (encoded.length < 32 || encoded.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/u.test(encoded)) return false;
  const bytes = Uint8Array.from(atob(encoded.slice(0, 32)), character => character.charCodeAt(0));
  const header = new DataView(bytes.buffer);
  return header.getUint32(8) === 13 && header.getUint32(12) === 0x49484452 &&
    header.getUint32(16) === selection.width && header.getUint32(20) === selection.height;
}

export function checkedOrganoidPositionsPreview(v: unknown, target: OrganoidPositionsRequest, jobId: string, key: string): OrganoidPositionsPreview | null {
  if (!record(v) || !record(v.job)) throw new Error("Missing OrganoidTracker preview job.");
  const job = v.job;
  if (!isOrganoidPositionsId(job.id) || job.id !== jobId || job.owner != null ||
      job.operation !== ORGANOID_POSITIONS_OPERATION || job.request_key !== key || !record(job.request) ||
      job.request.source_id !== target.source_id ||
      !matchesOrganoidPositionsRequest(checkedOrganoidPositionsRequest(job.request.task_request), target) ||
      !Array.isArray(job.result_ids) || job.result_ids.length || v.result !== undefined)
    throw new Error("The OrganoidTracker preview belongs to another request.");
  if (job.state === "cancelled" && job.cancel_requested === true) return null;
  const data = dataOf(v);
  if (job.state !== "succeeded" || v.adopted !== false || v.preview_id !== jobId || !isOrganoidPositionsDigest(v.preview_sha256) ||
      !matchesOrganoidPositionsRequest(data, target) || !integer(v.index) || v.index < target.selection.z || v.index >= target.selection.z_stop ||
      !nativeSectionPng(v.image, target.selection))
    throw new Error("The OrganoidTracker preview does not match the selected native region.");
  return { ...data, adopted: false, preview_id: jobId, preview_sha256: v.preview_sha256, image: v.image, index: v.index };
}

export function checkedOrganoidPositionsSet(v: unknown, binding: OrganoidPositionsBinding, id?: string): OrganoidPositionsSet {
  if (!record(v) || !record(v.positions)) throw new Error("Missing saved OrganoidTracker positions.");
  const saved = v.positions;
  const data = dataOf(saved);
  if (!matchesSource(data, binding) || !isOrganoidPositionsId(saved.id) || (id !== undefined && saved.id !== id) ||
      !isOrganoidPositionsDigest(saved.positions_sha256) || saved.id !== saved.positions_sha256.slice(0, 32)) throw new Error("The saved positions belong to another source or set.");
  return { ...data, id: saved.id, positions_sha256: saved.positions_sha256 };
}

export function checkedOrganoidPositionsList(v: unknown): OrganoidPositionsSummary[] {
  if (!record(v) || !Array.isArray(v.sets)) throw new Error("Invalid list of saved OrganoidTracker positions.");
  const ids = new Set<string>();
  return v.sets.map(item => {
    if (!record(item) || !isOrganoidPositionsId(item.id) || ids.has(item.id) || !isOrganoidPositionsDigest(item.positions_sha256) ||
        item.id !== item.positions_sha256.slice(0, 32) || !integer(item.point_count) || item.point_count > maxPoints) throw new Error("Invalid saved OrganoidTracker positions identity.");
    ids.add(item.id);
    return { id: item.id, positions_sha256: item.positions_sha256, point_count: item.point_count, selection: selectionOf(item.selection) };
  });
}

export function checkedOrganoidPositionsStatus(v: unknown, platformSupported: boolean): OrganoidPositionsStatus {
  if (!record(v) || !record(v.model) || !record(v.runtime) || v.model.artifact_id !== ORGANOID_POSITIONS_MODEL_ID ||
      v.model.expected_sha256 !== ORGANOID_POSITIONS_CHECKPOINT_SHA256 || v.model.expected_size_bytes !== checkpointBytes ||
      typeof v.model.present !== "boolean" || typeof v.model.verified !== "boolean" || v.model.verified && !v.model.present ||
      typeof v.ready !== "boolean" || typeof v.runtime.ready !== "boolean" ||
      (v.runtime.required_version !== "2.13.0" && v.runtime.required_version !== "2.13.0+cpu") ||
      !(typeof v.runtime.installed_version === "string" || v.runtime.installed_version === null) ||
      !["ready", "model_missing", "model_invalid", "runtime_unavailable"].includes(String(v.code)))
    throw new Error("The OrganoidTracker setup status could not be verified.");
  const runtime = v.runtime.ready;
  if ((runtime && v.runtime.installed_version !== v.runtime.required_version) ||
      v.ready !== (runtime && v.model.verified) || (v.code === "ready") !== v.ready)
    throw new Error("The OrganoidTracker setup state is inconsistent.");
  return { model_id: ORGANOID_POSITIONS_MODEL_ID, platform_supported: platformSupported, runtime_ready: runtime,
    model_ready: v.model.verified, ready: platformSupported && v.ready };
}

export function organoidPositionsTarget(source: ResearchSource, view: ResearchSelection): OrganoidPositionsRequest | string {
  const m = source.metadata;
  const d = m.dimensions;
  const spacing = m.physical_calibration;
  const timing = m.timing;
  if (source.source_kind !== "native" || source.locator_state || source.derivation ||
      !isOrganoidPositionsId(source.id) || !isOrganoidPositionsDigest(source.sha256) || !integer(m.selected_series) ||
      m.format !== "OME-TIFF" || m.geometry || m.plane_positions?.length || !d || d.s !== 1 || d.t < 2 || d.z < 2 || !m.axes?.includes("T") || !m.axes.includes("Z") || m.sample_semantics !== "none" || m.palette || m.axes?.includes("S") ||
      spacing?.axes !== "ZYX" || spacing.unit !== "µm" || spacing.spacing?.length !== 3 || !spacing.spacing.every(positive) ||
      timing?.source !== "ome-time-increment" || timing.interval_unit !== "s" || !positive(timing.uniform_interval))
    return "Open an original scalar 3D nuclear fluorescence OME-TIFF with uniform timing and no stage transform.";
  if (!spacing.spacing.every(compatibleSpacing))
    return "This checkpoint requires 2 µm Z spacing and 0.32 µm Y and X spacing.";
  if (d.x < ORGANOID_POSITIONS_MIN_SIDE || d.y < ORGANOID_POSITIONS_MIN_SIDE)
    return "Open a movie with at least 32 × 32 native XY pixels.";
  if (!integer(view.t) || view.t >= d.t || !integer(view.c) || view.c >= d.c || !integer(view.z) || view.z >= d.z)
    return "Select a time point, nuclear channel and Z plane inside the native series.";
  const dtype = m.channel_dtypes?.[view.c];
  if (!dtype || !["uint8", "uint16", "float32", "|u1", "<u2", ">u2", "<f4", ">f4"].includes(dtype))
    return "Select a uint8, uint16 or float32 nuclear fluorescence channel.";
  const useViewRegion = view.level === 0 &&
    (view.x !== 0 || view.y !== 0 || view.width !== d.x || view.height !== d.y);
  const width = useViewRegion
    ? Math.min(Math.max(view.width, ORGANOID_POSITIONS_MIN_SIDE), ORGANOID_POSITIONS_MAX_SIDE, d.x) : Math.min(d.x, 128);
  const height = useViewRegion
    ? Math.min(Math.max(view.height, ORGANOID_POSITIONS_MIN_SIDE), ORGANOID_POSITIONS_MAX_SIDE, d.y) : Math.min(d.y, 128);
  const depth = Math.min(d.z, ORGANOID_POSITIONS_MAX_DEPTH);
  const x = Math.max(0, Math.min(d.x - width, view.level === 0 ? view.x + Math.floor((view.width - width) / 2) : Math.floor((d.x - width) / 2)));
  const y = Math.max(0, Math.min(d.y - height, view.level === 0 ? view.y + Math.floor((view.height - height) / 2) : Math.floor((d.y - height) / 2)));
  const z = Math.max(0, Math.min(d.z - depth, view.z - Math.floor(depth / 2)));
  return { source_id: source.id, source_sha256: source.sha256, series: m.selected_series,
    selection: { level: 0, t: view.t, c: view.c, z, z_stop: z + depth, x, y, width, height } };
}
