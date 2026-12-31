import type { ResearchDesktopApi, ResearchResult, ResearchSelection, ResearchSource } from "../shared/research-contracts";
import { isDigest, isSpotiflow3D, SPOTIFLOW_3D, STACK_BYTES, stackBlockIssue, type Spotiflow3DBinding } from "../shared/spotiflow3d";
import { spotPlane, type SpotPlane } from "../shared/spotiflow";

export const STACK_RESULT = "puncta-centers-3d";
export const MAX_STACK_POINTS = 4096;
export { STACK_BYTES };
export const STACK_VOXELS = STACK_BYTES / 64;

export type StackPoint = {
  label: number;
  x?: number;
  y?: number;
  z?: number;
  probability?: number;
  x_px: number;
  y_px: number;
  z_index: number;
  world_xyz: [number, number, number];
  response: number;
  raw: number;
};

export type StackPointOverlay = {
  stack: string;
  plane: SpotPlane;
  outline?: { label: number; edges: [number, number, number, number][] };
  rows: { x: number; y: number; point_id: number }[];
  selected: number | null;
  onPick: (id: number) => void;
};

export type StackSettings = {
  source_id: string;
  selection: ResearchSelection;
  output: "centers";
  sigma: number;
  raw_threshold: number;
  minimum_distance: number;
  aperture_radius: number;
  exclude_border: boolean;
  working_bytes: number;
};

export type Spotiflow3DMethod = Spotiflow3DBinding & {
  schema: "loci.stack-spotiflow/v1"; output: "centers"; version: string; response_threshold: number;
  shape_zyx: number[]; raw_sha256: string; detections_sha256: string;
  registration: { spacing_zyx_um: number[]; reference_spacing_zyx_um: number[]; best_sha256: string;
    threshold: number; resampled: false };
};

export type StackSurvey = {
  input: StackSettings | (Spotiflow3DMethod & { source_id: string; selection: ResearchSelection });
  digest: string;
  floor: number;
  points: StackPoint[];
  saved?: ResearchResult;
  control?: string;
};

// The acquired plane is always rendered in full-source coordinates. A crop
// restricts detection only. A projected image cannot display these markers.
export function stackPlane(source: ResearchSource, s: ResearchSelection, projection: string) {
  const d = source.metadata.dimensions;
  if (!d || d.z < 2 || s.x < 0 || s.y < 0 || s.width < 1 || s.height < 1 ||
      s.x + s.width > d.x || s.y + s.height > d.y) return "Choose a native Z stack.";
  return spotPlane(source, { ...s, x: 0, y: 0, width: d.x, height: d.y }, projection);
}

export function sameSpatialField(a: ResearchSelection, b: ResearchSelection) {
  return a.t === b.t && a.x === b.x && a.y === b.y &&
    a.width === b.width && a.height === b.height && a.level === 0 && b.level === 0;
}

export function sameField(a: ResearchSelection, b: ResearchSelection) {
  return a.c === b.c && sameSpatialField(a, b);
}

export function sameSpatialRegion(a: ResearchSelection, b: ResearchSelection) {
  return sameSpatialField(a, b) && a.z === b.z && a.z_stop === b.z_stop;
}

export function sameRegion(a: ResearchSelection, b: ResearchSelection) {
  return sameField(a, b) && a.z === b.z && a.z_stop === b.z_stop;
}

export function stackHit(rows: StackPointOverlay["rows"], point: { x: number; y: number }, scale: number) {
  let nearest = null;
  let best = 9 ** 2;
  for (const row of rows) {
    const dx = (point.x - (row.x + .5)) * scale;
    const dy = (point.y - (row.y + .5)) * scale;
    const distance = dx * dx + dy * dy;
    if (distance < best) {
      nearest = row.point_id;
      best = distance;
    }
  }
  return nearest;
}

export const stackMarker = (p: StackPoint) => ({ x: p.x ?? p.x_px, y: p.y ?? p.y_px, point_id: p.label });

export function checkedSpotiflowMethod(m: Spotiflow3DMethod, result: ResearchResult) {
  const binding = result.spotiflow3d, s = result.selection;
  const model = isSpotiflow3D(m.model_id) && SPOTIFLOW_3D[m.model_id];
  const grid = m.registration;
  if (!model || !s || stackBlockIssue(s) || binding?.model_id !== m.model_id ||
      m.schema !== "loci.stack-spotiflow/v1" || m.output !== "centers" || m.version !== "0.6.0" ||
      !isDigest(m.binding_sha256) || binding.binding_sha256 !== m.binding_sha256 ||
      !isDigest(m.detections_sha256) || !isDigest(m.raw_sha256) ||
      binding.archive_sha256 !== model.sha256 || m.archive_sha256 !== model.sha256 ||
      grid?.best_sha256 !== model.weightsSha256 || grid.threshold !== model.prob_thresh ||
      m.response_threshold !== model.prob_thresh || grid.resampled !== false ||
      !Array.isArray(m.shape_zyx) || m.shape_zyx.length !== 3 ||
      [s.z_stop! - s.z, s.height, s.width].some((size, i) => m.shape_zyx[i] !== size) ||
      !Array.isArray(grid.reference_spacing_zyx_um) || grid.reference_spacing_zyx_um.length !== 3 ||
      model.spacing.some((value, i) => grid.reference_spacing_zyx_um[i] !== value) ||
      !Array.isArray(grid.spacing_zyx_um) || grid.spacing_zyx_um.length !== 3 ||
      !grid.spacing_zyx_um.every(v => Number.isFinite(v) && v > 0)) {
    throw Error("This stack does not match the saved Spotiflow detector.");
  }
}

function validCenter(p: StackPoint, s: ResearchSelection, model: boolean) {
  if (!model) return p.z === undefined && p.y === undefined && p.x === undefined && p.probability === undefined;
  const matches = (coord: number | undefined, voxel: number, start: number) =>
    typeof coord === "number" && Number.isFinite(coord) && coord >= start && Math.floor(coord + .5) === voxel;
  return p.probability === p.response && p.response <= 1 &&
    matches(p.z, p.z_index, s.z) && matches(p.y, p.y_px, s.y) && matches(p.x, p.x_px, s.x);
}

export function checkedPoints(rows: StackPoint[], s: ResearchSelection, floor: number, raw: number | null) {
  if (!Array.isArray(rows) || rows.length > MAX_STACK_POINTS || !Number.isFinite(floor) || floor < 0 ||
      !Number.isSafeInteger(s.z_stop) || rows.some((p, i) =>
        !p || p.label !== i + 1 || ![p.x_px, p.y_px, p.z_index].every(Number.isSafeInteger) ||
        p.x_px < s.x || p.x_px >= s.x + s.width || p.y_px < s.y || p.y_px >= s.y + s.height ||
        p.z_index < s.z || p.z_index >= s.z_stop! || !Number.isFinite(p.raw) || (raw !== null && p.raw <= raw) ||
        !validCenter(p, s, raw === null) ||
        !Number.isFinite(p.response) || p.response <= floor || (i && p.response > rows[i - 1].response) ||
        !Array.isArray(p.world_xyz) || p.world_xyz.length !== 3 || !p.world_xyz.every(Number.isFinite))) {
    throw new Error("Returned points do not match the selected stack.");
  }
  return rows;
}

export async function surveyStack(api: ResearchDesktopApi, source: ResearchSource, input: StackSettings): Promise<StackSurvey> {
  const reply = await api.execute("puncta_preview", { ...input }) as {
    preview: true; adopted: false; source_id: string; source_sha256: string; selection: ResearchSelection;
    preview_sha256: string; response_floor: number; peaks: StackPoint[]; total_peaks: number;
  };
  if (reply.preview !== true || reply.adopted !== false || reply.source_id !== source.id ||
      reply.source_sha256 !== source.sha256 || !reply.selection || !sameRegion(reply.selection, input.selection) ||
      !/^[0-9a-f]{64}$/.test(reply.preview_sha256) || reply.peaks?.length !== reply.total_peaks) {
    throw new Error("This preview belongs to a different stack. Preview again.");
  }
  return { input, digest: reply.preview_sha256, floor: reply.response_floor,
    points: checkedPoints(reply.peaks, input.selection, reply.response_floor, input.raw_threshold) };
}

export async function loadStack(api: ResearchDesktopApi, expected: ResearchResult): Promise<StackSurvey> {
  const points: StackPoint[] = [];
  const selected = expected.selection;
  if (expected.kind !== STACK_RESULT || !selected?.z_stop || selected.z_stop - selected.z < 2 ||
      !Number.isSafeInteger(expected.object_count) || expected.object_count < 0 || expected.object_count > MAX_STACK_POINTS) {
    throw new Error("Choose a saved stack detection.");
  }
  let method: ((StackSettings | Spotiflow3DMethod) & { control: string; response_threshold: number }) | undefined;
  do {
    const page = await api.execute("result", { result_id: expected.id, offset: points.length, limit: 1000 }) as {
      result: ResearchResult; provenance: { puncta: typeof method }; total_rows: number; measurements: StackPoint[];
    };
    const result = page.result;
    if (result.id !== expected.id || result.kind !== STACK_RESULT || result.revision_hash !== expected.revision_hash ||
        result.source_id !== expected.source_id || result.source_sha256 !== expected.source_sha256 ||
        !result.selection || !sameRegion(selected, result.selection) || page.total_rows !== expected.object_count ||
        !Array.isArray(page.measurements) || page.measurements.length !== Math.min(1000, page.total_rows - points.length)) {
      throw new Error("This saved result changed. Select it again.");
    }
    const current = page.provenance.puncta;
    if (!current || current.output !== "centers" || Boolean(expected.spotiflow3d) !== ("model_id" in current) ||
        result.spotiflow3d?.binding_sha256 !== expected.spotiflow3d?.binding_sha256 ||
        result.spotiflow3d?.model_id !== expected.spotiflow3d?.model_id ||
        result.spotiflow3d?.archive_sha256 !== expected.spotiflow3d?.archive_sha256)
      throw Error("The saved detection settings are unavailable.");
    if ("model_id" in current) checkedSpotiflowMethod(current, expected);
    method ??= current;
    points.push(...page.measurements);
  } while (points.length < expected.object_count);
  if (!method || method.output !== "centers") throw new Error("The saved detection settings are unavailable.");
  return { input: { ...method, selection: selected, source_id: expected.source_id }, digest: expected.revision_hash,
    floor: method.response_threshold, points: checkedPoints(points, selected, method.response_threshold, "model_id" in method ? null : method.raw_threshold),
    saved: expected, control: method.control };
}

export function countAbove(rows: StackPoint[], threshold: number) {
  let lo = 0, hi = rows.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (rows[mid].response > threshold) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
