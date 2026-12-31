import type { ResearchResult, ResearchSource } from "./research-contracts";
import { specialist } from "./specialists";

const profile = specialist("nimbus-v1");
const masks = new Set(["external-labels", "segmentation", "adaptive-segmentation", "cellpose-segmentation",
  "microsam-box-2d", "instanseg-cells-2d", "livecell-cells-2d"]);

export function wholeFieldMasks(source: ResearchSource, results: readonly ResearchResult[]) {
  const d = source.metadata.levels?.[0]?.dimensions;
  const records = new Map(results.map(r => [r.id, r]));
  function eligible(r: ResearchResult, visited = new Set<string>()): boolean {
    if (visited.has(r.id) || visited.size >= 64 || r.review?.disposition === "excluded") return false;
    if (r.kind !== "corrected-labels" && r.kind !== "remeasured-labels") return masks.has(r.kind);
    visited.add(r.id);
    const parent = r.parent_id && records.get(r.parent_id);
    return !!parent && parent.source_id === r.source_id && parent.source_sha256 === r.source_sha256 && eligible(parent, visited);
  }
  return results.filter(r => {
    const s = r.selection, shape = r.arrays?.labels?.shape;
    return d && s && r.source_id === source.id && r.source_sha256 === source.sha256 &&
      eligible(r) && Number.isSafeInteger(r.object_count) &&
      r.object_count > 0 && r.object_count <= 1024 && shape?.length === 2 &&
      shape[0] === d.y && shape[1] === d.x && s.level === 0 && s.x === 0 && s.y === 0 &&
      s.z === 0 && s.t === 0 && s.z_stop === undefined && s.width === d.x && s.height === d.y;
  });
}

export type MarkerRow = { label: number; score: number; mean_intensity: number; area_px: number };
export type Scores = {
  schema: string; result_id: string; revision_hash: string; source_id: string; source_sha256: string;
  channel: number; marker: string; single_field_dataset: boolean; model_id: string; model_sha256: string;
  normalization_value: number; quantile: number; total: number; rows: MarkerRow[];
};

export function verifyScores(value: unknown, mask: ResearchResult, channel: number): Scores {
  const s = value as Scores;
  const fail = () => new Error("The marker scores no longer match the selected mask and channel.");
  if (!s || s.schema !== "loci.nimbus-scores/v1" || s.result_id !== mask.id || s.revision_hash !== mask.revision_hash ||
      s.source_id !== mask.source_id || !s.source_sha256 || s.source_sha256 !== mask.source_sha256 ||
      s.model_id !== profile.id || s.model_sha256 !== profile.sha256 || s.channel !== channel ||
      typeof s.marker !== "string" || !s.marker.trim() || s.marker.length > 96 || /[\r\n\t/\\]/.test(s.marker) ||
      s.single_field_dataset !== true ||
      !Number.isFinite(s.normalization_value) || s.normalization_value <= 0 || s.quantile !== .999 ||
      s.total !== mask.object_count || s.total < 1 || s.total > 1024 || !Array.isArray(s.rows) ||
      s.rows.length !== s.total || !mask.selection) throw fail();
  let previous = 0, pixels = 0;
  for (const row of s.rows) {
    if (!row || !Number.isSafeInteger(row.label) || row.label <= previous || row.label > 2147483647 ||
        !Number.isFinite(row.score) || row.score < 0 || row.score > 1 ||
        !Number.isFinite(row.mean_intensity) || row.mean_intensity < 0 ||
        !Number.isSafeInteger(row.area_px) || row.area_px <= 0) throw fail();
    previous = row.label;
    pixels += row.area_px;
  }
  if (pixels > mask.selection.width * mask.selection.height) throw fail();
  // Project the verified contract. Additional worker fields are never forwarded
  // to another renderer or included in the table.
  const { schema, result_id, revision_hash, source_id, source_sha256, marker, single_field_dataset,
    model_id, model_sha256, normalization_value, quantile, total } = s;
  return { schema, result_id, revision_hash, source_id, source_sha256, channel, marker, single_field_dataset,
    model_id, model_sha256, normalization_value, quantile, total,
    rows: s.rows.map(({ label, score, mean_intensity, area_px }) => ({ label, score, mean_intensity, area_px })) };
}
