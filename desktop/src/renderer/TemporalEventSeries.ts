import type { ResearchResult, ResearchSnapshot } from "../shared/research-contracts";
import type { TrackingGraph, TrackingRecord } from "./ResearchTemporalPanel";

export type Trajectory = TrackingGraph["trajectories"][number];
export type EventFrame = {
  id: string;
  frame: number;
  elapsed: number;
  sourceT: number | null;
  object: string | null;
  area: number | null;
  notes: string[];
};

const invalid = { error: "Check the saved frame times, links and area measurements before aligning this track." };
const unavailable = { error: "Restore the original frame revisions to align this track." };

/** Join by the selected graph nodes, never by a label alone or by measurement row order. */
export function eventSeries(
  { result, tracking, inputs, units }: TrackingRecord,
  points: Trajectory,
  snapshot: ResearchSnapshot,
): { rows: EventFrame[]; unit: string } | { error: string } {
  const position = result.geometry?.unit;
  if (result.geometry?.axes !== "YX" || !position || units?.position !== position || units.time !== "s" ||
      !["pixel", "nm", "um", "mm", "m"].includes(position) || !Array.isArray(inputs) ||
      inputs.length !== tracking.frames.length || inputs.length > 1000 || !points.length) return invalid;
  const unit = position + "^2";
  const selected = new Map(points.map(point => [point.frame_id, point.label]));
  if (selected.size !== points.length) return invalid;
  const incoming = new Map<string, TrackingGraph["edges"][number]>();
  for (const edge of tracking.edges) {
    const from = selected.get(edge.source_frame_id) === edge.source_label;
    const to = selected.get(edge.target_frame_id) === edge.target_label;
    if (!from && !to) continue;
    if (!from || !to || incoming.has(edge.target_frame_id)) return invalid;
    incoming.set(edge.target_frame_id, edge);
  }
  const flagged = new Set<string>();
  for (const item of tracking.hypotheses) {
    if (selected.get(item.frame_id) === item.label) flagged.add(item.frame_id);
    const candidate = selected.get(item.candidate_frame_id);
    if (candidate && item.candidate_labels.includes(candidate)) flagged.add(item.candidate_frame_id);
  }

  const results = new Map(snapshot.results.map(item => [item.id, item]));
  const sources = new Map(snapshot.sources.map(item => [item.id, item]));
  const seen = new Set<string>();
  const rows: EventFrame[] = [];
  let next = 0;
  let last = -1;
  for (const [index, frame] of tracking.frames.entries()) {
    const { frame_id: id, time_s: elapsed } = frame;
    const input = inputs[index];
    if (!id || seen.has(id) || !input || input.time_s !== elapsed || !Number.isFinite(elapsed) ||
        Math.abs(elapsed) > 1e15 || (index && elapsed <= tracking.frames[index - 1].time_s)) return invalid;
    seen.add(id);
    // Only the scheduled frames inside this trajectory can be observation gaps.
    if (!selected.has(id) && (next === 0 || next === points.length)) continue;
    const row: EventFrame = { id, frame: index + 1, elapsed, sourceT: null, object: null, area: null, notes: [] };
    rows.push(row);
    if ("missing_reason" in input) {
      if (selected.has(id) || "result_id" in input || input.frame_id !== id || frame.detections.length ||
          typeof input.missing_reason !== "string" || !input.missing_reason.trim()) return invalid;
      row.notes.push("Missing frame", input.missing_reason);
      continue;
    }
    const original = results.get(id);
    const source = original && sources.get(original.source_id);
    const t = original?.selection?.t;
    if (!original || !source || source.locator_state === "relink-required" || input.result_id !== id ||
        input.revision_hash !== original.revision_hash || input.source_id !== original.source_id ||
        input.source_sha256 !== original.source_sha256 || source.sha256 !== input.source_sha256 ||
        original.geometry?.axes !== "YX" || original.geometry.unit !== position ||
        t == null || !Number.isSafeInteger(t) || t < 0 || (input.selection as ResearchResult["selection"])?.t !== t)
      return unavailable;
    row.sourceT = t;
    if (!selected.has(id)) {
      row.notes.push("No observation on this track");
      continue;
    }

    const point = points[next];
    const previous = points[next - 1];
    const link = incoming.get(id);
    const gap = previous ? index - last - 1 : null;
    if (point.frame_id !== id || point.time_s !== elapsed || point.gap_before !== gap) return invalid;
    if (previous) {
      if (!link || link.source_frame_id !== previous.frame_id || link.source_label !== previous.label ||
          link.gap !== gap || typeof link.identity_uncertain !== "boolean") return invalid;
    } else if (link) return invalid;
    const measurements = input.raw_object_measurements;
    if (!Array.isArray(measurements)) return invalid;
    const matches = measurements.filter(item => String(item?.label) === point.label);
    const detections = frame.detections.filter(item => item.label === point.label);
    const raw = matches[0];
    if (matches.length !== 1 || detections.length !== 1 || !Number.isSafeInteger(raw.label) || raw.label <= 0 ||
        raw.index_axes !== "YX" || raw.measure_kind !== "area" || raw.measure_unit !== unit ||
        raw.measure !== point.measure || detections[0].measure !== point.measure ||
        (point.measure !== null && (!Number.isFinite(point.measure) || point.measure < 0))) return invalid;
    row.object = point.label;
    row.area = point.measure;
    if (row.area === null) row.notes.push("Area unavailable");
    if (link?.identity_uncertain) row.notes.push("Uncertain link");
    if (flagged.has(id)) row.notes.push("Association flagged for review");
    if (gap) row.notes.push(`Link skips ${gap} ${gap === 1 ? "frame" : "frames"}`);
    last = index;
    next++;
  }
  return next === points.length ? { unit, rows } : invalid;
}
