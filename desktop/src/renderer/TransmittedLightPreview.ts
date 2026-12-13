import type { ResearchResult, ResearchSelection, ResearchSource } from "../shared/research-contracts";

export type Point = [number, number];
export type SeedEdit = { action: "add" | "remove"; point: Point };
export type Preview = { image: string; label_image: string; object_count: number };
export type CellPreview = Preview & { automatic: Point[]; edits: SeedEdit[]; diameter: number; workingBytes: number };

export const samePoint = (a: Point, b: Point) => a[0] === b[0] && a[1] === b[1];
export const objectCount = (count: number) => `${count.toLocaleString()} ${count === 1 ? "object" : "objects"}`;

export function selectionKey({ x, y, width, height, z, t, c, level, z_stop }: ResearchSelection) {
  return JSON.stringify({ x, y, width, height, z, t, c, level, z_stop });
}

export function planeAvailable(source: ResearchSource, selection: ResearchSelection) {
  const { x, y, width, height, z, t, c, level, z_stop } = selection;
  const dims = source.metadata.levels?.find(item => item.index === 0)?.dimensions ?? source.metadata.dimensions;
  return level === 0 && z_stop === undefined && [x, y, width, height, z, t, c].every(n => Number.isSafeInteger(n) && n >= 0)
    && width > 0 && height > 0 && (!dims || (x + width <= dims.x && y + height <= dims.y && z < dims.z && t < dims.t && c < dims.c));
}

/** Never assume a scale from magnification, another level, or a medical affine. */
export function diameterScale(source: ResearchSource) {
  if (source.source_kind === "medical") return null;
  const { levels, physical_calibration: physical } = source.metadata;
  const native = levels?.filter(item => item.index === 0);
  const calibration = native ? (native.length === 1 ? native[0].calibration : null) : physical;
  const { axes, spacing, unit } = calibration ?? {};
  if (!unit || !["µm", "μm", "um", "micrometer", "micrometers", "nm", "mm", "m"].includes(unit)
    || (axes !== "YX" && axes !== "ZYX") || !Array.isArray(spacing) || spacing.length !== axes.length
    || !spacing.every(n => Number.isFinite(n) && n > 0) || spacing.at(-1) !== spacing.at(-2)
    || !Number.isFinite(spacing.at(-1)! * 256) || (source.source_kind === "ome_zarr" && unit !== "um")) return null;
  if (physical && (physical.unit !== unit || physical.axes !== axes ||
    !Array.isArray(physical.spacing) || physical.spacing.length !== spacing.length ||
    spacing.some((n, i) => physical.spacing![i] !== n))) return null;
  return { unit: ["nm", "mm", "m"].includes(unit) ? unit : "µm", spacing: spacing.at(-1)! };
}

function validCount(value: number, selection: ResearchSelection) {
  return Number.isSafeInteger(value) && value >= 0 && value <= selection.width * selection.height;
}

export function checkedPreview(raw: unknown, source: ResearchSource, selection: ResearchSelection): Preview {
  const reply = raw as Preview & { preview: boolean; adopted: boolean; source_id?: string;
    source_sha256?: string; provenance?: { selection?: ResearchSelection } };
  const prefix = "data:image/png;base64,";
  const png = (url: string) => typeof url === "string" && url.startsWith(prefix) && url.length > prefix.length;
  if (reply?.preview !== true || reply.adopted !== false || !png(reply.image) || !png(reply.label_image)
    || !validCount(reply.object_count, selection)
    || !source.sha256 || reply.source_id !== source.id || reply.source_sha256 !== source.sha256
    || !reply.provenance?.selection || selectionKey(reply.provenance.selection) !== selectionKey(selection))
    throw new Error("The preview does not match the selected image plane.");
  return { image: reply.image, label_image: reply.label_image, object_count: reply.object_count };
}

/** Reconstruct original centers so Undo can restore removals even after a successful rerun. */
export function automaticCenters(raw: unknown, selection: ResearchSelection, edits: SeedEdit[]) {
  const points = (raw as { seed_points?: Point[] })?.seed_points;
  const centers = new Map<number, Point>();
  const index = ([x, y]: Point) => y * selection.width + x;
  const invalid = () => new Error("The preview returned invalid or inconsistent seed centers.");
  if (!Array.isArray(points)) throw invalid();
  for (const point of points) {
    if (!Array.isArray(point) || point.length !== 2 || !point.every(Number.isSafeInteger) ||
      point[0] < 0 || point[0] >= selection.width || point[1] < 0 || point[1] >= selection.height ||
      centers.has(index(point))) throw invalid();
    centers.set(index(point), point);
  }
  for (const { action, point } of edits) {
    if (action === "add") {
      if (!centers.delete(index(point))) throw invalid();
    } else {
      if (centers.has(index(point))) throw invalid();
      centers.set(index(point), point);
    }
  }
  return [...centers.values()];
}

export function checkedResult(raw: unknown, source: ResearchSource, selection: ResearchSelection) {
  const result = (raw as { result?: ResearchResult })?.result;
  if (typeof result?.id !== "string" || !result.id || result.kind !== "segmentation" ||
    result.source_id !== source.id || result.source_sha256 !== source.sha256
    || !result.selection || selectionKey(result.selection) !== selectionKey(selection) || !validCount(result.object_count, selection))
    throw new Error("The saved result does not match the selected source and plane.");
  return result;
}
