import type { Vec3 } from "./mpr-reslice";
import type { VolumeLabelPayload } from "./volume-label-display";

export function contactBinding(payload: VolumeLabelPayload) {
  return { source_id: payload.source_id, source_sha256: payload.source_sha256, ...payload.result, t: payload.t };
}

type Binding = ReturnType<typeof contactBinding>;
type MeasuredObject = { label: number; voxels: number; volume: number; anchor_xyz: Vec3 };
type Contact = { a: number; b: number; area: number; faces_xyz: Vec3; anchor_a_xyz: Vec3; anchor_b_xyz: Vec3 };
export type Measurements = { binding: Binding; unit: string; objects: MeasuredObject[]; contacts: Contact[] };
export type SphereEdit = { center_source_xyz: Vec3; radius: number; unit: VolumeLabelPayload["unit"] };
export const MAX_BRUSH_POINTS = 2048;
export type BrushEdit = { points_source_xyz: Vec3[]; radius: number; unit: VolumeLabelPayload["unit"] };
export type Edit = { from_label: number; to_label: number } & ({ start_xyz: Vec3; stop_xyz: Vec3 } | SphereEdit | BrushEdit);
export type Preview = { changed_voxels: number; output_sha256: string; edit_sha256?: string };

function checkBinding(actual: Binding, expected: Binding) {
  if (!actual || Object.keys(actual).length !== Object.keys(expected).length ||
      Object.entries(expected).some(([key, value]) => actual[key as keyof Binding] !== value)) {
    throw new Error("The response belongs to a different source, time or label revision.");
  }
}

function count(n: number, max: number, min = 0) {
  return Number.isSafeInteger(n) && n >= min && n <= max;
}

export function inside(xyz: unknown, grid: VolumeLabelPayload): xyz is Vec3 {
  return Array.isArray(xyz) && xyz.length === 3 && grid.source_offset_xyz.every((start, i) =>
    count(xyz[i], start + grid.dimensions_xyz[i] - 1, start));
}

// Verified orthogonal native grids may have a rotated or reflected basis.
// Spacing gives an independent check of the worker's affine-based measures.
function matches(value: number, expected: number) {
  return Number.isFinite(value) && value > 0 && Number.isFinite(expected) &&
    Math.abs(expected - value) <= 1e-6 * expected;
}

export function checkMeasurements(response: unknown, grid: VolumeLabelPayload): Measurements {
  const data = response as Measurements;
  checkBinding(data?.binding, contactBinding(grid));
  if (data.unit !== grid.unit || !Array.isArray(data.objects) || data.objects.length > 4096 ||
      !Array.isArray(data.contacts) || data.contacts.length > 8192) {
    throw new Error("The contact table does not match the retained label grid.");
  }
  const [sx, sy, sz] = grid.spacing_xyz;
  const size = grid.dimensions_xyz.reduce((n, d) => n * d, 1);
  const counts = new Map<number, number>();
  let available = size;
  let last = 0;
  for (const row of data.objects) {
    if (!row || !count(row.label, 0xffffffff, last + 1) || !count(row.voxels, available, 1) ||
        !inside(row.anchor_xyz, grid) || !matches(row.volume, row.voxels * sx * sy * sz)) {
      throw new Error("An object has an invalid label, position, count or volume.");
    }
    counts.set(row.label, row.voxels);
    available -= row.voxels;
    last = row.label;
  }

  const remaining = grid.dimensions_xyz.map(d => size - size / d);
  let previous: Contact | undefined;
  for (const pair of data.contacts) {
    if (!pair || pair.a >= pair.b || !counts.has(pair.a) || !counts.has(pair.b) ||
        (previous && (pair.a < previous.a || (pair.a === previous.a && pair.b <= previous.b))) ||
        !inside(pair.anchor_a_xyz, grid) || !inside(pair.anchor_b_xyz, grid)) {
      throw new Error("A contact has an invalid object pair or position.");
    }
    const delta = pair.anchor_a_xyz.map((v, axis) => Math.abs(v - pair.anchor_b_xyz[axis]));
    const max = 2 * Math.min(counts.get(pair.a)!, counts.get(pair.b)!);
    const faces = pair.faces_xyz;
    if (delta[0] + delta[1] + delta[2] !== 1 || !Array.isArray(faces) || faces.length !== 3 ||
        delta.some((d, i) => !count(faces[i], Math.min(max, remaining[i]), d)) ||
        !matches(pair.area, faces[0] * sy * sz + faces[1] * sx * sz + faces[2] * sx * sy)) {
      throw new Error("A contact has inconsistent shared faces or area.");
    }
    faces.forEach((n, i) => { remaining[i] -= n; });
    previous = pair;
  }
  return data;
}

export function checkPreview(response: unknown, data: Measurements, edit: Edit, grid?: VolumeLabelPayload): Preview {
  const preview = response as Preview & { binding: Binding };
  checkBinding(preview?.binding, data.binding);
  let boxSize: number;
  if ("radius" in edit) {
    const brush = "points_source_xyz" in edit;
    const points = brush ? edit.points_source_xyz : [edit.center_source_xyz];
    if (!grid || !Array.isArray(points) || !points.length || points.length > MAX_BRUSH_POINTS ||
        !points.every(p => inside(p, grid)) || edit.unit !== grid.unit || grid.unit === "pixel" ||
        !Number.isFinite(edit.radius) || edit.radius <= 0 ||
        typeof preview.edit_sha256 !== "string" || !/^[a-f0-9]{64}$/.test(preview.edit_sha256)) {
      throw new Error(brush ? "The preview is missing a valid brush identity." : "The preview is missing a valid sphere identity.");
    }
    // Conservative upper bound, including clipped edges and rounded affine spacings.
    boxSize = grid.dimensions_xyz.reduce((n, size, i) => {
      const extent = Math.ceil(edit.radius / grid.spacing_xyz[i] * (1 + 1e-6));
      const centers = points.map(point => point[i] - grid.source_offset_xyz[i]);
      const high = Math.min(size - 1, Math.max(...centers) + extent);
      const low = Math.max(0, Math.min(...centers) - extent);
      return n * (high - low + 1);
    }, 1);
  } else {
    boxSize = edit.start_xyz.reduce((n, start, i) => n * (edit.stop_xyz[i] - start), 1);
  }
  const from = data.objects.find(obj => obj.label === edit.from_label);
  if (!count(preview.changed_voxels, Math.min(boxSize, from?.voxels ?? boxSize), 1) ||
      typeof preview.output_sha256 !== "string" || !/^[a-f0-9]{64}$/.test(preview.output_sha256) ||
      preview.output_sha256 === data.binding.label_sha256) {
    throw new Error("The preview does not describe a valid change to these labels.");
  }
  return { changed_voxels: preview.changed_voxels, output_sha256: preview.output_sha256,
    ...("radius" in edit && { edit_sha256: preview.edit_sha256 }) };
}

export function checkSave(response: unknown, binding: Binding, preview: Preview) {
  const saved = response as { binding: Binding; result_id: string; revision_hash: string; label_sha256: string; changed_voxels: number };
  checkBinding(saved?.binding, binding);
  if (typeof saved.result_id !== "string" || !/^[a-f0-9]{32}$/.test(saved.result_id) || saved.result_id === binding.result_id ||
      typeof saved.revision_hash !== "string" || !/^[a-f0-9]{64}$/.test(saved.revision_hash) || saved.revision_hash === binding.revision_hash ||
      saved.label_sha256 !== preview.output_sha256 || saved.changed_voxels !== preview.changed_voxels) {
    throw new Error("The saved revision could not be matched to the preview. Check the study before repeating this edit.");
  }
  return saved;
}
