import type { ResearchResult } from "../shared/research-contracts";

/** Overlay coordinates only. Object picking uses the label at the actual pixel. */
export function centroidOnView(center: unknown, view: { axis: "x" | "y" | "z"; index: number } | null) {
  if (!view || !Array.isArray(center) || !center.every(Number.isFinite)) return null;
  if (center.length === 2 && view.axis === "z" && view.index === 0)
    return { u: center[1], v: center[0] };
  if (center.length !== 3) return null;
  const [z, y, x] = center;
  if (view.axis === "z" && Math.round(z) === view.index) return { u: x, v: y };
  if (view.axis === "y" && Math.round(y) === view.index) return { u: x, v: z };
  if (view.axis === "x" && Math.round(x) === view.index) return { u: y, v: z };
  return null;
}

export function isContinuousVolume(result: ResearchResult | null | undefined): boolean {
  return result?.kind === "specialist-restoration-2d" || result?.kind === "specialist-maps-2d" ||
    result?.kind === "specialist-maps-3d" || result?.kind === "care-planaria-restoration-3d" || result?.kind === "embryo-boundary-probability-3d";
}

/** A navigation hint only. The worker verifies the actual table and its binding. */
export function hasObjectMeasurements(result: ResearchResult | null, source: { id: string; sha256: string } | null): boolean {
  if (!source || !result || result.source_id !== source.id || result.source_sha256 !== source.sha256 ||
    !Number.isSafeInteger(result.object_count) || result.object_count < 1 || result.object_count > 100_000 ||
    result.kind === "temporal-tracking" || result.kind === "tracking" ||
    result.kind === "processed" || result.kind === "annotation-reference" || result.kind === "annotation-agreement" || isContinuousVolume(result)) return false;
  const labels = result.arrays?.labels;
  return !!labels && /^u?int(8|16|32|64)$/.test(labels.dtype ?? "") && Array.isArray(labels.shape) &&
    [2, 3].includes(labels.shape.length) && labels.shape.every(n => Number.isSafeInteger(n) && n > 0);
}

/** object_count counts measured rows, not annotation instances or report inputs. */
export function resultSummary(result: ResearchResult, localized = true): string {
  if (result.kind === "processed") {
    const image = result.arrays?.image;
    const shape = image?.shape;
    if (!shape || (shape.length !== 2 && shape.length !== 3) || !shape.every(n => Number.isSafeInteger(n) && n > 0)) return "Image processed";
    return [`${[...shape].reverse().join(" × ")} px`, image?.dtype].filter(Boolean).join(", ");
  }
  if (result.kind === "temporal-tracking" || result.kind === "tracking") {
    const graph = result.tracking_summary;
    if (!graph) return "Tracking graph";
    const count = (value: number, noun: string) =>
      (localized ? value.toLocaleString() : String(value)) + " " + noun + (value === 1 ? "" : "s");
    return [count(graph.track_count, "track"), count(graph.frame_count, "frame")].join(", ");
  }
  if (result.kind === "annotation-reference") return "Frozen reference";
  if (result.kind === "annotation-agreement") return "Agreement report";
  if (isContinuousVolume(result)) {
    const shape = result.arrays?.image?.shape;
    if (result.specialist && shape?.length === 2) return `${shape[1]} × ${shape[0]} px`;
    if (Array.isArray(shape) && shape.length === 3 && shape.every(n => Number.isSafeInteger(n) && n > 0)) {
      const [depth, height, width] = shape;
      return `${width} × ${height} px, ${depth} Z ${depth === 1 ? "plane" : "planes"}`;
    }
    if (result.specialist) return result.kind === "specialist-restoration-2d" ? "Restored image" : "Model scores";
    return result.kind === "care-planaria-restoration-3d" ? "Restored intensity volume" : "Boundary probability volume";
  }
  if (result.object_count == null) return "Object count unavailable";
  const count = localized ? result.object_count.toLocaleString() : String(result.object_count);
  if (result.kind === "specialist-histology-2d") return `${count} candidate ${result.object_count === 1 ? "nucleus" : "nuclei"}`;
  if (result.kind === "puncta-centers-3d") return `${count} ${result.object_count === 1 ? "spot" : "spots"}`;
  return `${count} ${result.object_count === 1 ? "object" : "objects"}`;
}

const revisionKinds = new Set(["corrected-labels", "annotated-result", "remeasured-labels", "volume-correction", "large-corrected-labels"]);

/** Reports also name an input as their parent. Only actual edit revisions belong in Undo and Redo. */
export function editHistory(results: ResearchResult[], current: ResearchResult | null, redoId?: string) {
  if (!current) return { undo: null, redo: null };
  const sameSource = (item: ResearchResult) =>
    item.source_id === current.source_id && item.source_sha256 === current.source_sha256;
  const undo = current.parent_id && revisionKinds.has(current.kind)
    ? results.find(item => item.id === current.parent_id && sameSource(item)) ?? null : null;
  const children = results.filter(item => item.parent_id === current.id && revisionKinds.has(item.kind) && sameSource(item));
  const redo = redoId ? children.find(item => item.id === redoId) ?? null : children.length === 1 ? children[0] : null;
  return { undo, redo };
}

/** A retained parent records derivation; only label corrections imply an edit. */
export function resultParentRelation(result: ResearchResult): string {
  return result.kind === "corrected-labels" || result.kind === "large-corrected-labels"
    || result.tissue_model?.label_semantics === "edited_selected_compartment"
    ? "Edited from" : "Derived from";
}
