import {
  checkedFeature,
  observationFeatureLabel,
  observationRowKey,
  type ObservationTablePage,
} from "./observation-contracts";

export interface PcaInput {
  table_id: string;
  report_hash: string;
}
const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
const sha = (v: unknown): v is string => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const count = (v: unknown): v is number => finite(v) && Number.isSafeInteger(v) && v >= 0;
const bad = () => new Error("Saved PCA disagrees with its feature tables or object identities.");

function vector(v: unknown, length: number): number[] {
  if (!Array.isArray(v) || v.length !== length || !v.every(finite)) throw bad();
  return v;
}

export function pcaChoices(raw: unknown): { analysis_id: string; name: string }[] {
  if (!object(raw) || !Array.isArray(raw.analyses) || raw.analyses.length > 64) throw bad();
  return raw.analyses.map((a) => {
    if (
      !object(a) ||
      typeof a.analysis_id !== "string" ||
      !/^[0-9a-f]{32}$/.test(a.analysis_id) ||
      typeof a.name !== "string"
    )
      throw bad();
    return { analysis_id: a.analysis_id, name: a.name };
  });
}

export function checkedPca(
  raw: unknown,
  page: ObservationTablePage,
  anchor: string,
  offset: number,
  expectedId?: string,
) {
  if (
    !object(raw) ||
    raw.schema !== "loci.cell-pca/v1" ||
    !sha(raw.analysis_sha256) ||
    (expectedId && raw.analysis_sha256.slice(0, 32) !== expectedId) ||
    raw.offset !== offset ||
    typeof raw.name !== "string" ||
    !Array.isArray(raw.inputs) ||
    raw.inputs.length < 2 ||
    raw.inputs.length > 8 ||
    (raw.scaling !== "none" && raw.scaling !== "sample-sd") ||
    !object(raw.model) ||
    !object(raw.metadata) ||
    !object(raw.runtime) ||
    typeof raw.runtime.numpy !== "string" ||
    raw.runtime.solver !== "numpy.linalg.svd" ||
    !object(raw.policy) ||
    raw.policy.relative_singular_gap !== 1e-8 ||
    raw.policy.variance_ddof !== 1
  )
    throw bad();
  const inputs = raw.inputs.map((v) => {
    if (!object(v) || !sha(v.report_hash) || v.table_id !== v.report_hash.slice(0, 32)) throw bad();
    return { table_id: v.report_hash.slice(0, 32), report_hash: v.report_hash };
  });
  if (inputs[0].report_hash !== anchor || new Set(inputs.map((i) => i.table_id)).size !== inputs.length)
    throw bad();
  const p = inputs.length,
    m = raw.metadata,
    model = raw.model;
  if (
    m.total !== page.total ||
    !count(m.complete) ||
    m.complete < 3 ||
    m.complete > page.total ||
    !Array.isArray(m.features) ||
    m.features.length !== p ||
    !Array.isArray(m.counts) ||
    m.counts.length !== p ||
    !Array.isArray(m.fields) ||
    m.fields.length !== page.bindings.length ||
    !count(model.rank) ||
    model.rank < 2 ||
    model.rank > Math.min(p, m.complete - 1)
  )
    throw bad();
  const fields = m.fields.map((f) => {
    if (!object(f)) throw bad();
    const b = page.bindings.find(
      (b) =>
        b.source_id === f.source_id &&
        b.source_sha256 === f.source_sha256 &&
        b.result_id === f.result_id &&
        b.revision_hash === f.revision_hash,
    );
    if (!b) throw bad();
    return b;
  });
  if (new Set(fields.map((b) => b.source_id)).size !== fields.length) throw bad();
  const complete = m.complete;
  const counts = m.counts.map((c) => {
    if (
      !object(c) ||
      !count(c.zero) ||
      !count(c.null) ||
      !count(c.missing) ||
      c.null + c.missing > page.total - complete ||
      c.zero + c.null + c.missing > page.total
    )
      throw bad();
    return { zero: c.zero, missing: c.missing, null: c.null };
  });
  const features = m.features.map((column, col) => {
    if (!Array.isArray(column) || column.length !== fields.length) throw bad();
    return column.map((rawFeature, i) => {
      const f = checkedFeature(rawFeature);
      if (
        !sha(f.id) ||
        f.source_id !== fields[i].source_id ||
        (col === 0 && fields[i].feature_id !== f.id) ||
        f.unit !== "source-intensity" ||
        f.statistic !== "mean"
      )
        throw bad();
      return { id: f.id, label: observationFeatureLabel(f) };
    });
  });
  if (new Set(features.flat().map((f) => f.id)).size !== p * fields.length) throw bad();
  const means = vector(model.means, p),
    scales = vector(model.scales, p);
  if (scales.some((s) => s <= 0) || !Array.isArray(model.loadings) || model.loadings.length !== 2)
    throw bad();
  const loadings = model.loadings.map((v) => vector(v, p));
  const fraction = vector(model.fraction, Math.min(p, complete)),
    variance = vector(model.variance, fraction.length);
  if (
    fraction.some((f) => f < 0 || f > 1) ||
    Math.abs(fraction.reduce((a, b) => a + b, 0) - 1) > 1e-10 ||
    variance.some((v) => v < 0)
  )
    throw bad();
  const domains = raw.domain;
  if (!Array.isArray(domains) || domains.length !== 2) throw bad();
  const domain = domains.map((d) => {
    const [lo, hi] = vector(d, 2);
    if (!(lo < hi)) throw bad();
    return [lo, hi] as [number, number];
  });
  function points(v: unknown, n: number) {
    if (!Array.isArray(v) || v.length !== n) throw bad();
    const seen = new Set<string>();
    return v.map((row) => {
      if (!object(row) || !object(row.target) || !finite(row.pc1) || !finite(row.pc2)) throw bad();
      const t = row.target;
      const field = fields.find(
        (f) =>
          f.source_id === t.source_id &&
          f.result_id === t.result_id &&
          f.source_sha256 === t.source_sha256 &&
          f.revision_hash === t.revision_hash,
      );
      if (
        !field ||
        !count(t.label) ||
        t.label === 0 ||
        t.label > 0xffffffff ||
        row.pc1 < domain[0][0] ||
        row.pc1 > domain[0][1] ||
        row.pc2 < domain[1][0] ||
        row.pc2 > domain[1][1]
      )
        throw bad();
      const target = {
        source_id: field.source_id,
        source_sha256: field.source_sha256,
        result_id: field.result_id,
        revision_hash: field.revision_hash,
        label: t.label,
      };
      const key = observationRowKey(target);
      if (seen.has(key)) throw bad();
      seen.add(key);
      return { target, key, field: field.source_name, x: row.pc1, y: row.pc2 };
    });
  }
  const rawBalance = object(raw.field_balance) ? raw.field_balance : null;
  const fieldBalance =
    rawBalance &&
    count(rawBalance.min_field_complete_objects) &&
    count(rawBalance.max_field_complete_objects) &&
    finite(rawBalance.dominant_field_share)
      ? {
          minComplete: rawBalance.min_field_complete_objects,
          maxComplete: rawBalance.max_field_complete_objects,
          imbalanceRatio: finite(rawBalance.field_count_imbalance_ratio)
            ? rawBalance.field_count_imbalance_ratio
            : null,
          dominantShare: rawBalance.dominant_field_share,
        }
      : null;
  return {
    id: raw.analysis_sha256.slice(0, 32),
    digest: raw.analysis_sha256,
    name: raw.name,
    scaling: raw.scaling,
    inputs,
    means,
    scales,
    fraction,
    variance,
    loadings,
    features,
    fields,
    counts,
    domain,
    rank: model.rank,
    complete,
    total: page.total,
    runtime: `NumPy ${raw.runtime.numpy}, ${raw.runtime.solver}`,
    offset,
    fieldBalance,
    points: points(raw.points, Math.min(240, complete)),
    rows: points(raw.rows, Math.max(0, Math.min(25, complete - offset))),
  };
}
