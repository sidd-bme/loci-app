import type { ObservationPlotResponse } from "./observation-contracts";

export const contrastPrefix = "experiment_observations_contrast_";
export interface ReplicatePair { reference_replicate: string; comparison_replicate: string }
export interface ContrastDesign {
  name: string; reference_condition: string; comparison_condition: string; pairing_basis: string;
  pairs: ReplicatePair[];
}
export interface ContrastField {
  source_id: string; result_id: string; revision_hash: string; field_mean: number | null;
  finite_objects: number; total_objects: number; null_objects: number; missing_objects: number;
  example_label: number | null;
}
interface PairResult extends ReplicatePair {
  reference_mean: number | null; comparison_mean: number | null; difference: number | null;
  reference_fields: ContrastField[]; comparison_fields: ContrastField[];
}
interface ContrastSummary {
  declared_pairs: number; complete_pairs: number; mean_difference: number | null;
  unpaired_reference: string[]; unpaired_comparison: string[];
  unassigned_reference_fields: number; unassigned_comparison_fields: number;
}
export interface SavedContrast { name: string; comparison_sha256: string }
export interface ContrastResult {
  schema: "loci.paired-replicate-contrast/v1"; table_id: string; report_hash: string;
  comparison_sha256: string; unit: string; design: ContrastDesign; pairs: PairResult[]; summary: ContrastSummary;
}

function requireValid(test: unknown): asserts test {
  if (!test) throw new Error("Invalid paired comparison or inconsistent saved table binding.");
}
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const exact = (v: unknown, keys: string[]): v is Record<string, unknown> =>
  record(v) && Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v, k));
const hash = (v: unknown): v is string => typeof v === "string" && /^[a-f0-9]{64}$/u.test(v);
const text = (v: unknown, max: number): v is string =>
  typeof v === "string" && !!v.trim() && [...v].length <= max && !/[\u0000-\u0008\u000b-\u001f\u007f]/u.test(v);
const nullableFinite = (v: unknown) => v === null || Number.isFinite(v);
const matches = (a: unknown, b: string[]) => Array.isArray(a) && a.length === b.length &&
  new Set(a).size === a.length && b.every(id => a.includes(id));

function checkDesign(d: unknown): asserts d is ContrastDesign {
  requireValid(exact(d, ["name", "pairing_basis", "reference_condition", "comparison_condition", "pairs"]) &&
    text(d.name, 128) && text(d.pairing_basis, 512) && text(d.reference_condition, 256) &&
    text(d.comparison_condition, 256) && d.reference_condition !== d.comparison_condition &&
    Array.isArray(d.pairs) && d.pairs.length > 0 && d.pairs.length <= 50);
  const refs = new Set<string>(), comps = new Set<string>();
  for (const pair of d.pairs) {
    requireValid(exact(pair, ["reference_replicate", "comparison_replicate"]) &&
      text(pair.reference_replicate, 256) && text(pair.comparison_replicate, 256) &&
      !refs.has(pair.reference_replicate) && !comps.has(pair.comparison_replicate));
    refs.add(pair.reference_replicate);
    comps.add(pair.comparison_replicate);
  }
}

export function checkContrastRequest(operation: string, request: unknown) {
  const op = operation.slice(contrastPrefix.length);
  const keys = ["table_id", "report_hash"];
  requireValid(["list", "get", "preview", "save"].includes(op));
  if (op === "save" || op === "get") keys.push("comparison_sha256");
  if (op === "save" || op === "preview") keys.push("design");
  requireValid(exact(request, keys) && hash(request.report_hash) && request.table_id === request.report_hash.slice(0, 32));
  if ("comparison_sha256" in request) requireValid(hash(request.comparison_sha256));
  if ("design" in request) checkDesign(request.design);
}

// The original three-key request always publishes the canonical comparison JSON.
export type ContrastExportBinding = Pick<ContrastResult, "table_id" | "report_hash" | "comparison_sha256"> & { format?: "svg" };
export type ContrastExportReceipt = ContrastExportBinding & { basename: string; sha256: string };

export function checkContrastExportBinding(value: unknown): asserts value is ContrastExportBinding {
  if (record(value) && Object.hasOwn(value, "format")) {
    const { format, ...binding } = value;
    requireValid(format === "svg");
    checkContrastRequest(contrastPrefix + "get", binding);
    return;
  }
  checkContrastRequest(contrastPrefix + "get", value);
}

export function checkContrastExportReceipt(value: unknown, binding: ContrastExportBinding, basename: string): ContrastExportReceipt {
  requireValid(exact(value, [...Object.keys(binding), "basename", "sha256"]) &&
    Object.entries(binding).every(([key, expected]) => value[key] === expected) &&
    value.basename === basename && hash(value.sha256));
  return {...binding, basename, sha256: value.sha256};
}

export function checkContrastList(v: unknown, plot: ObservationPlotResponse): SavedContrast[] {
  requireValid(record(v) && v.table_id === plot.table_id && v.report_hash === plot.report_hash &&
    Array.isArray(v.comparisons) && v.comparisons.length <= 64);
  const seen = new Set<string>();
  return v.comparisons.map(row => {
    requireValid(exact(row, ["name", "comparison_sha256"]) && text(row.name, 128) &&
      hash(row.comparison_sha256) && !seen.has(row.comparison_sha256));
    seen.add(row.comparison_sha256);
    return {name: row.name, comparison_sha256: row.comparison_sha256};
  });
}

export function checkContrastResult(v: unknown, plot: ObservationPlotResponse, expected?: ContrastDesign, sha?: string): ContrastResult {
  requireValid(record(v) && v.schema === "loci.paired-replicate-contrast/v1" && v.table_id === plot.table_id &&
    v.report_hash === plot.report_hash && v.unit === plot.endpoint.unit && hash(v.comparison_sha256) &&
    (!sha || v.comparison_sha256 === sha));
  const d = v.design;
  checkDesign(d);
  if (expected) requireValid(expected.name === d.name && expected.pairing_basis === d.pairing_basis &&
    expected.reference_condition === d.reference_condition && expected.comparison_condition === d.comparison_condition &&
    expected.pairs.length === d.pairs.length && expected.pairs.every(p => d.pairs.some(q =>
      p.reference_replicate === q.reference_replicate && p.comparison_replicate === q.comparison_replicate)));
  requireValid(Array.isArray(v.pairs) && v.pairs.length === d.pairs.length && record(v.summary));
  const summary = v.summary;
  const differences: number[] = [];
  for (const [i, pair] of v.pairs.entries()) {
    requireValid(record(pair));
    for (const side of ["reference", "comparison"] as const) {
      const rep = d.pairs[i][`${side}_replicate`];
      const fields = pair[`${side}_fields`];
      const images = plot.images.filter(img => img.condition === d[`${side}_condition`] && img.biological_replicate === rep);
      requireValid(images.length && pair[`${side}_replicate`] === rep && Array.isArray(fields) &&
        matches(fields.map(f => f?.result_id), images.map(img => img.result_id)));
      for (const field of fields) {
        const image = images.find(img => img.result_id === field.result_id);
        requireValid(image && field.source_id === image.source_id && field.revision_hash === image.revision_hash &&
          field.total_objects === image.object_count && field.finite_objects === image.valid_object_count &&
          field.missing_objects === image.missing_object_count && field.null_objects === image.null_object_count &&
          field.field_mean === image.mean && (field.finite_objects ? Number.isSafeInteger(field.example_label) &&
          field.example_label > 0 : field.example_label === null));
      }
      const replicate = plot.replicates.find(r => r.condition === d[`${side}_condition`] && r.biological_replicate === rep);
      requireValid(replicate && pair[`${side}_mean`] === replicate.mean);
    }
    const hasMeans = pair.reference_mean !== null && pair.comparison_mean !== null;
    requireValid(nullableFinite(pair.difference) && (pair.difference !== null) === hasMeans);
    if (typeof pair.reference_mean === "number" && typeof pair.comparison_mean === "number") {
      requireValid(pair.difference === pair.comparison_mean - pair.reference_mean);
      differences.push(pair.difference);
    }
  }
  // The engine owns the exact mean. A mark outside the complete pairs' range
  // cannot represent that mean, even when a naive JS sum would overflow.
  requireValid(summary.declared_pairs === d.pairs.length && summary.complete_pairs === differences.length &&
    (differences.length === 0 ? summary.mean_difference === null :
      typeof summary.mean_difference === "number" && summary.mean_difference >= Math.min(...differences) &&
      summary.mean_difference <= Math.max(...differences)));
  for (const side of ["reference", "comparison"] as const) {
    const images = plot.images.filter(img => img.condition === d[`${side}_condition`]);
    const ids = new Set(images.map(img => img.biological_replicate).filter((id): id is string => typeof id === "string"));
    d.pairs.forEach(p => ids.delete(p[`${side}_replicate`]));
    requireValid(matches(summary[`unpaired_${side}`], [...ids]) &&
      summary[`unassigned_${side}_fields`] === images.filter(img => img.biological_replicate === null).length);
  }
  return v as unknown as ContrastResult;
}
