import type { ResearchResult, ResearchSelection } from "../shared/research-contracts";
import type { SpotPlane } from "../shared/spotiflow";
import { checkedPoints, checkedSpotiflowMethod, sameRegion, STACK_RESULT, type StackPoint, type Spotiflow3DMethod } from "./stack-spots";

export const sides = ["a", "b"] as const;
export type Side = typeof sides[number];
export type SpotRow = {
  a: number | null;
  b: number | null;
  state: "same" | "near" | "only_a" | "only_b" | "crowded";
  distance: number | null;
  candidates: number;
};
type Detection = {
  result_id: string;
  revision_hash: string;
  review: "reviewed" | "pending" | "excluded";
  review_sha256: string | null;
  settings: Spotiflow3DMethod | { sigma: number; raw_threshold: number; response_threshold: number;
    minimum_distance: number; aperture_radius: number; exclude_border: boolean };
  points: StackPoint[];
};
export type Comparison = {
  schema: "loci.stack-spot-comparison/v1";
  comparison_sha256: string;
  source_id: string;
  source_sha256: string;
  series: number;
  selection: ResearchSelection;
  image_sha256: string;
  radius: number;
  unit: string;
  spacing_zyx: [number, number, number];
  integer_max: number | null;
  a: Detection;
  b: Detection;
  rows: SpotRow[];
};

export const spotBinding = (r: ResearchResult) => ({ result_id: r.id, revision_hash: r.revision_hash });
export type SpotPairDraft = {
  a: ReturnType<typeof spotBinding>;
  b: ReturnType<typeof spotBinding>;
  radius: string;
};

export function resolveSpotPair(draft: SpotPairDraft, results: ResearchResult[]) {
  const find = (key: Side) => results.find(r => r.kind === STACK_RESULT &&
    r.id === draft[key].result_id && r.revision_hash === draft[key].revision_hash);
  const a = find("a"), b = find("b");
  return a && b && a.id !== b.id && a.source_id === b.source_id && a.source_sha256 === b.source_sha256 &&
    a.selection && b.selection && sameRegion(a.selection, b.selection) ? { a, b } : null;
}

const hash = (value: unknown) => typeof value === "string" && /^[a-f0-9]{64}$/u.test(value);

export function checkedComparison(raw: unknown, saved: Record<Side, ResearchResult>, plane: SpotPlane,
  radius: number, unit: string): Comparison {
  const d = raw as Comparison;
  const invalid = new Error("The comparison does not match the two saved detections. Compare again.");
  if (d?.schema !== "loci.stack-spot-comparison/v1" || !hash(d.comparison_sha256) || !hash(d.image_sha256) ||
      saved.a.id === saved.b.id || plane.source_id !== d.source_id || plane.source_sha256 !== d.source_sha256 ||
      plane.series !== d.series || !d.selection || d.selection.t !== plane.t || d.selection.c !== plane.c ||
      d.radius !== radius || !Number.isFinite(radius) || radius < 0 || d.unit !== unit ||
      !Array.isArray(d.spacing_zyx) || d.spacing_zyx.length !== 3 ||
      !d.spacing_zyx.every(n => Number.isFinite(n) && n > 0) ||
      (d.integer_max !== null && (!Number.isSafeInteger(d.integer_max) || d.integer_max <= 0))) throw invalid;

  for (const side of sides) {
    const r = saved[side], data = d[side], method = data?.settings;
    if (!method || data.result_id !== r.id || data.revision_hash !== r.revision_hash || r.kind !== STACK_RESULT ||
        r.source_id !== plane.source_id || r.source_sha256 !== plane.source_sha256 ||
        !r.selection || !sameRegion(r.selection, d.selection) ||
        (r.arrays?.image?.sha256 && r.arrays.image.sha256 !== d.image_sha256) ||
        !["reviewed", "pending", "excluded"].includes(data.review) || data.review !== (r.review?.disposition ?? "pending") ||
        (!hash(data.review_sha256) && !(data.review === "pending" && data.review_sha256 === null)) ||
        data.points?.length !== r.object_count) throw invalid;
    if ("model_id" in method) {
      checkedSpotiflowMethod(method, r);
      checkedPoints(data.points, d.selection, method.response_threshold, null);
    } else {
      if (r.spotiflow3d || ![method.sigma, method.raw_threshold, method.minimum_distance, method.response_threshold].every(Number.isFinite) ||
          !Number.isFinite(method.aperture_radius) || method.aperture_radius <= 0 || method.sigma <= 0 ||
          method.minimum_distance < 0 || typeof method.exclude_border !== "boolean") throw invalid;
      checkedPoints(data.points, d.selection, method.response_threshold, method.raw_threshold);
    }
  }

  // Check one occurrence per saved peak, including crowded or unmatched peaks.
  // The engine alone decides which candidates satisfy the pairing rule.
  const seen = { a: new Set<number>(), b: new Set<number>() };
  if (!Array.isArray(d.rows) || d.rows.length > d.a.points.length + d.b.points.length) throw invalid;
  for (const row of d.rows) {
    if (!row || !Number.isSafeInteger(row.candidates) || row.candidates < 0) throw invalid;
    for (const k of sides) {
      const id = row[k];
      if (id === null) continue;
      if (!Number.isSafeInteger(id) || id < 1 || id > d[k].points.length || seen[k].has(id) ||
          row.candidates > d[k === "a" ? "b" : "a"].points.length) throw invalid;
      seen[k].add(id);
    }
    if (row.a !== null && row.b !== null) {
      const a = d.a.points[row.a - 1], b = d.b.points[row.b - 1];
      const same = (a.x ?? a.x_px) === (b.x ?? b.x_px) && (a.y ?? a.y_px) === (b.y ?? b.y_px) &&
        (a.z ?? a.z_index) === (b.z ?? b.z_index);
      if (row.candidates !== 1 || row.distance === null || !Number.isFinite(row.distance) || row.distance > radius ||
          (same ? row.state !== "same" || row.distance !== 0 || a.raw !== b.raw : row.state !== "near" || row.distance <= 0))
        throw invalid;
    } else if (row.distance !== null || row.a === row.b ||
        row.state !== (row.candidates ? "crowded" : row.a === null ? "only_b" : "only_a")) throw invalid;
  }
  if (sides.some(k => seen[k].size !== d[k].points.length)) throw invalid;
  return d;
}
