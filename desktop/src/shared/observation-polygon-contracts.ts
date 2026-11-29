import {
  observationRowKey,
  type checkedObservationPair,
  type ObservationTablePage,
} from "./observation-contracts";
export type Vertex = [number, number];
export function verticesFromText(text: string): Vertex[] {
  if (!text.trim()) return [];
  const lines = text.trim().split(/\n/);
  if (lines.length > 64) throw new Error("A polygon can have up to 64 vertices.");
  return lines.map((line) => {
    const fields = line.trim().split(/\s*,\s*|\s+/);
    if (
      fields.length !== 2 ||
      fields.some(
        (f) => !/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(f) || !Number.isFinite(Number(f)),
      )
    )
      throw new Error("Enter two finite numbers on each line.");
    return [Number(fields[0]), Number(fields[1])];
  });
}

const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
const hash = (v: unknown): v is string => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
const id = (v: unknown): v is string => typeof v === "string" && /^[a-f0-9]{32}$/.test(v);
export type Pair = ReturnType<typeof checkedObservationPair>;
export type Choice = { population_id: string; name: string };

export function checkedPolygonPage(
  raw: unknown,
  page: ObservationTablePage,
  y: string,
  pair: Pair,
  offset: number,
  expectedId?: string,
  expectedVertices?: Vertex[],
) {
  const invalid = () => new Error("Polygon response disagrees with the active table pair.");
  if (!object(raw) || !object(raw.record) || !Array.isArray(raw.rows) || raw.offset !== offset)
    throw invalid();
  const r = raw.record,
    c = r.counts;
  if (
    r.schema !== "loci.paired-cell-polygon/v1" ||
    r.edge_policy !== "include" ||
    r.x_table_id !== page.table_id ||
    r.y_table_id !== y ||
    !hash(r.x_report_hash) ||
    r.x_report_hash !== pair.xHash ||
    !hash(r.y_report_hash) ||
    r.y_report_hash !== pair.yHash ||
    !hash(r.membership_sha256) ||
    !Array.isArray(r.vertices) ||
    r.vertices.length < 3 ||
    r.vertices.length > 64 ||
    !object(c)
  )
    throw invalid();
  const vertices: Vertex[] = r.vertices.map((v) => {
    if (!Array.isArray(v) || v.length !== 2 || !v.every(Number.isFinite)) throw invalid();
    return [v[0], v[1]];
  });
  if (expectedVertices && JSON.stringify(expectedVertices) !== JSON.stringify(vertices)) throw invalid();
  for (const [i, axis] of ["x", "y"].entries()) {
    const features = r[axis + "_features"];
    if (
      !Array.isArray(features) ||
      features.length !== page.bindings.length ||
      !pair.axes[i].features.every((f) =>
        features.some((g) => object(g) && Object.entries(f).every(([k, v]) => g[k] === v)),
      )
    )
      throw invalid();
    if (
      c[axis + "_missing"] !== pair.axes[i].missing ||
      c[axis + "_null"] !== pair.axes[i].undefinedCount
    )
      throw invalid();
  }
  const members = c.members,
    tied = c.tied_objects,
    tiedMembers = c.tied_members;
  if (
    c.total !== pair.total ||
    c.finite !== pair.valid ||
    c.incomplete !== pair.total - pair.valid ||
    typeof members !== "number" ||
    !Number.isSafeInteger(members) ||
    members < 0 ||
    members > pair.valid ||
    c.outside !== pair.valid - members ||
    typeof tied !== "number" ||
    !Number.isSafeInteger(tied) ||
    tied < 0 ||
    tied > pair.valid ||
    typeof tiedMembers !== "number" ||
    !Number.isSafeInteger(tiedMembers) ||
    tiedMembers < 0 ||
    tiedMembers > Math.min(members, tied) ||
    raw.rows.length !== Math.min(25, Math.max(0, members - offset))
  )
    throw invalid();
  const saved = r.population_sha256;
  if (
    (saved !== undefined && (!hash(saved) || typeof r.name !== "string")) ||
    (expectedId && (!hash(saved) || saved.slice(0, 32) !== expectedId))
  )
    throw invalid();
  const seen = new Set<string>();
  const rows = raw.rows.map((row) => {
    if (!object(row) || !object(row.target)) throw invalid();
    const t = row.target;
    const binding = page.bindings.find(
      (b) =>
        b.source_id === t.source_id &&
        b.source_sha256 === t.source_sha256 &&
        b.result_id === t.result_id &&
        b.revision_hash === t.revision_hash,
    );
    if (
      !binding ||
      typeof t.label !== "number" ||
      !Number.isSafeInteger(t.label) ||
      t.label < 1 ||
      t.label > 0xffffffff ||
      typeof row.x !== "number" ||
      !Number.isFinite(row.x) ||
      typeof row.y !== "number" ||
      !Number.isFinite(row.y)
    )
      throw invalid();
    const target = {
      source_id: binding.source_id,
      result_id: binding.result_id,
      revision_hash: binding.revision_hash,
      source_sha256: binding.source_sha256,
      label: t.label,
    };
    const key = observationRowKey(target);
    if (seen.has(key)) throw invalid();
    seen.add(key);
    return { target, field: binding.source_name, x: row.x, y: row.y };
  });
  return {
    rows,
    vertices,
    members,
    tied,
    tiedMembers,
    offset,
    digest: r.membership_sha256,
    xHash: r.x_report_hash,
    saved: hash(saved) ? saved : null,
    name: typeof r.name === "string" ? r.name : "",
  };
}

export function checkedPolygonList(raw: unknown, x: string, y: string): Choice[] {
  if (
    !object(raw) ||
    raw.x_table_id !== x ||
    raw.y_table_id !== y ||
    !Array.isArray(raw.groups) ||
    raw.groups.length > 64 ||
    !raw.groups.every((g) => object(g) && id(g.population_id) && typeof g.name === "string")
  )
    throw new Error("Invalid saved polygon list.");
  return raw.groups as Choice[];
}
