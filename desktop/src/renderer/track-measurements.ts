import type { ResearchResult, ResearchSelection, ResearchSnapshot } from "../shared/research-contracts";
import type { TrackingRecord } from "./ResearchTemporalPanel";
import { eventSeries, type Trajectory } from "./TemporalEventSeries";
import { planeAvailable, selectionKey } from "./source-selection";
import { researcherReviewed } from "./ResearchReviewHistory";

export type TrackFrame = {
  frame: number; elapsed_s: number; t: number | null; label: number | null;
  result_id: string | null; revision_hash: string | null; status: "observed" | "missing" | "unlinked";
  centre_yx?: number[]; mask_touches_edge?: boolean; missing_reason?: string; label_sha256?: string;
  mask_channel?: number; gap_before?: number | null; uncertain_link?: boolean | null; association?: "manual" | "automatic" | null;
};
export type TrackMeasurement = {
  result_id: string; revision_hash: string; graph_sha256: string;
  source_id: string; source_sha256: string; series: number; region: Omit<ResearchSelection, "t">;
  geometry: ResearchResult["geometry"]; spacing_yx: number[];
  time_unit: "s"; frames: TrackFrame[];
  reviewed: boolean; review_sha256: string | null;
};

export const digest = (value: unknown) => typeof value === "string" && /^[0-9a-f]{64}$/u.test(value);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export function trackScope(record: TrackingRecord, points: Trajectory, snapshot: ResearchSnapshot) {
  const unit = record.result.geometry?.unit;
  const affine = record.result.geometry?.affine;
  if (!unit || !affine || affine.length !== 4 ||
      affine.some(row => !Array.isArray(row) || row.length !== 4 || !row.every(Number.isFinite)))
    return "Choose a 2D track with a saved X and Y grid.";
  const source = snapshot.sources.find(s => s.id === record.result.source_id);
  const results = new Map(snapshot.results.map(r => [r.id, r]));
  const graph = results.get(record.result.id);
  const summary = record.trajectory_metrics as { graph_sha256?: string };
  const channels = source?.metadata.dimensions?.c;
  if (!source || source.source_kind !== "native" || source.derivation || source.sha256 !== record.result.source_sha256 ||
    source.metadata.sample_semantics !== "none" || source.metadata.palette || !channels || !Number.isSafeInteger(channels) ||
    record.inputs?.some(input => !("missing_reason" in input) &&
      (input.source_id !== source.id || input.source_sha256 !== source.sha256)) ||
    channels < 1 || graph?.revision_hash !== record.result.revision_hash || !digest(summary?.graph_sha256))
    return "Use a saved track from one original scalar movie.";
  const series = eventSeries(record, points, snapshot);
  if ("error" in series) return "Check the original frame revisions and increasing times in seconds, including gaps.";
  const plane = results.get(points[0].frame_id)?.selection;
  let last = -1;
  for (const row of series.rows) {
    if (row.sourceT === null) continue;
    const result = results.get(row.id);
    const s = result?.selection;
    const selection = record.inputs?.[row.frame - 1].selection as ResearchSelection | undefined;
    if (!plane || !s || !selection || !planeAvailable(source, s) || result?.source_id !== source.id ||
      s.t <= last || selectionKey(s) !== selectionKey(selection) || selectionKey(s) !== selectionKey({ ...plane, t: s.t, c: s.c }) ||
      result.geometry?.unit !== unit || !same(result.geometry?.affine, affine) || !digest(result.arrays?.labels?.sha256))
      return "Use one level-zero crop and Z plane in increasing movie time order.";
    last = s.t;
  }
  if (!plane || points.length < 2) return "Select a track with at least two observations.";
  const spacing = [1, 0].map(i => Math.hypot(affine[0][i], affine[1][i], affine[2][i]));
  if (!spacing.every(d => Number.isFinite(d) && d > 0)) return "Check the calibrated X and Y pixel sizes.";
  if (unit === "pixel" && spacing.some(d => d !== 1)) return "Choose an original pixel grid.";
  return { source, graph, channels: Math.min(channels, 256), plane, unit, spacing, rows: series.rows,
    results, record, graphHash: summary.graph_sha256 };
}
export type TrackScope = Exclude<ReturnType<typeof trackScope>, string>;

export function checkTrack(view: TrackMeasurement, scope: TrackScope, channel: number, invalid: Error) {
  const { source, graph, plane, spacing, rows, record, results } = scope;
  if (!view || view.result_id !== graph.id ||
      view.revision_hash !== graph.revision_hash || view.graph_sha256 !== scope.graphHash ||
      view.source_id !== source.id || view.source_sha256 !== source.sha256 || view.series !== source.metadata.selected_series ||
      !view.region || selectionKey({ ...view.region, t: plane.t }) !== selectionKey({ ...plane, c: channel }) ||
      view.geometry?.unit !== scope.unit || view.geometry.axes !== "YX" || !same(view.geometry.affine, graph.geometry?.affine) ||
      !Array.isArray(view.spacing_yx) || view.spacing_yx.length !== 2 || !spacing.every((n,i) =>
        Number.isFinite(view.spacing_yx[i]) && Math.abs(view.spacing_yx[i] - n) <= 1e-12 * n) ||
      view.reviewed !== researcherReviewed(graph) ||
      (graph.review ? !digest(view.review_sha256) : view.review_sha256 !== null) ||
      view.time_unit !== "s" ||
      !Array.isArray(view.frames) || view.frames.length !== rows.length) throw invalid;
  const links = new Map(record.tracking.edges.map(edge => [
    JSON.stringify([edge.target_frame_id, edge.target_label]), edge,
  ]));
  for (const [i, ref] of rows.entries()) {
    const row = view.frames[i], original = results.get(ref.id), input = record.inputs![ref.frame - 1];
    const missing = ref.sourceT === null;
    if (!row || row.frame !== ref.frame || row.elapsed_s !== ref.elapsed || row.t !== ref.sourceT ||
        row.result_id !== (missing ? null : ref.id) || row.revision_hash !== (missing ? null : original?.revision_hash) ||
        row.label !== (ref.object === null ? null : Number(ref.object))) throw invalid;
    if (ref.object === null) {
      if (row.status !== (missing ? "missing" : "unlinked") ||
          (missing && row.missing_reason !== input.missing_reason)) throw invalid;
      continue;
    }
    const measured = (input.raw_object_measurements as Record<string, unknown>[]).find(item => item.label === row.label);
    const link = links.get(JSON.stringify([ref.id, ref.object]));
    if (row.status !== "observed" || row.label_sha256 !== original?.arrays?.labels?.sha256 ||
        row.mask_channel !== original?.selection?.c || typeof row.mask_touches_edge !== "boolean" ||
        !Array.isArray(row.centre_yx) || row.centre_yx.length !== 2 || !same(row.centre_yx, measured?.centroid_index) ||
        row.gap_before !== (link?.gap ?? null) || row.uncertain_link !== (link?.identity_uncertain ?? null)) throw invalid;
    const [y, x] = row.centre_yx;
    if (![x,y].every(Number.isFinite) || y < 0 || y > plane.height - 1 || x < 0 || x > plane.width - 1) throw invalid;
  }
}
