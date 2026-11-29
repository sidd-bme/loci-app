import {
  checkedObservationTablePage,
  OBSERVATION_MAX_ROWS,
  type ObservationFeature,
  type ObservationPlotResponse,
  type ObservationRow,
} from "./observation-contracts";

export const CELL_POPULATION_PREFIX = "experiment_observations_population_";
export const CELL_POPULATION_PAGE_SIZE = 25;
export const CELL_POPULATION_EXPORT_SCHEMA = "loci.observation-population-export/v1";

export interface CellPopulationExportBinding {
  table_id: string;
  y_table_id?: string;
  report_hash: string;
  population_id: string;
  population_sha256: string;
}

export interface CellPopulationExportReceipt {
  schema: typeof CELL_POPULATION_EXPORT_SCHEMA | "loci.paired-cell-polygon-export/v1";
  population_sha256: string;
  basename: string;
  sha256: string;
}

const countKeys = ["members", "finite", "null", "missing"] as const;
type Counts = Record<typeof countKeys[number], number>;

interface PopulationField {
  source_id: string;
  source_sha256: string;
  result_id: string;
  revision_hash: string;
  feature: ObservationFeature;
  metric_id: string;
  counts: Counts;
}

export interface CellPopulationPreview {
  range: { minimum: number; maximum: number; edge_policy: "include" };
  membership_sha256: string;
  fields: PopulationField[];
  counts: Counts;
}

export interface CellPopulationListItem {
  population_id: string;
  name: string;
}

export interface CellPopulationPage {
  population_id: string;
  record: CellPopulationPreview & { name: string; population_sha256: string };
  rows: ObservationRow[];
  offset: number;
}

const id = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{32}$/u.test(value);
const sha = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/u.test(value);
const isName = (value: unknown): value is string =>
  typeof value === "string" && value.length <= 256 && !!value && value.trim() === value;
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const count = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= OBSERVATION_MAX_ROWS;
const counts = (value: unknown): value is Counts =>
  object(value) && countKeys.every(key => count(value[key])) &&
  (value.members as number) <= (value.finite as number);
const hasTable = (value: Record<string, unknown>, plot: ObservationPlotResponse) =>
  value.table_id === plot.table_id && value.report_hash === plot.report_hash;

export function checkedCellPopulationExportBinding(value: unknown): CellPopulationExportBinding {
  if (!object(value) || Object.keys(value).some(k => !["table_id", "report_hash", "population_id", "population_sha256", "y_table_id"].includes(k)) ||
      ("y_table_id" in value && (!id(value.y_table_id) || value.y_table_id === value.table_id)) ||
      !id(value.table_id) || !sha(value.report_hash) || !value.report_hash.startsWith(value.table_id) ||
      !id(value.population_id) || !sha(value.population_sha256) || !value.population_sha256.startsWith(value.population_id))
    throw new Error("Choose an exact saved cell population for export.");
  const { table_id, report_hash, population_id, population_sha256 } = value;
  return { table_id, report_hash, population_id, population_sha256, ...(id(value.y_table_id) && { y_table_id: value.y_table_id }) };
}

export function checkedCellPopulationExportReceipt(
  value: unknown, binding: CellPopulationExportBinding, basename: string,
): CellPopulationExportReceipt {
  const schema = binding.y_table_id ? "loci.paired-cell-polygon-export/v1" : CELL_POPULATION_EXPORT_SCHEMA;
  if (!object(value) || value.schema !== schema ||
      value.population_sha256 !== binding.population_sha256 || value.basename !== basename ||
      !sha(value.sha256))
    throw new Error("The membership export receipt does not match the selected population.");
  return { schema, population_sha256: binding.population_sha256, basename, sha256: value.sha256 };
}

export function checkedCellPopulationList(value: unknown, plot: ObservationPlotResponse): CellPopulationListItem[] {
  if (!object(value) || !hasTable(value, plot) ||
      !Array.isArray(value.populations) || value.populations.length > 64)
    throw new Error("Saved populations do not match this cell table.");
  const seen = new Set<string>();
  return value.populations.map(item => {
    if (!object(item) || !id(item.population_id) || !isName(item.name) || seen.has(item.population_id))
      throw new Error("Saved cell population list is invalid.");
    seen.add(item.population_id);
    return { population_id: item.population_id, name: item.name };
  });
}

export function checkedCellPopulationPreview(
  value: unknown, plot: ObservationPlotResponse, expected?: { minimum: number; maximum: number },
): CellPopulationPreview {
  if (!object(value) || !hasTable(value, plot) || value.schema !== "loci.observation-population/v1" ||
      !sha(value.membership_sha256) || !counts(value.counts) ||
      !object(value.range) || value.range.edge_policy !== "include" ||
      !finite(value.range.minimum) || !finite(value.range.maximum) || value.range.minimum > value.range.maximum ||
      (expected && (value.range.minimum !== expected.minimum || value.range.maximum !== expected.maximum)) ||
      !object(value.endpoint) || value.endpoint.schema !== plot.endpoint.schema ||
      value.endpoint.kind !== plot.endpoint.kind || value.endpoint.compartment !== plot.endpoint.compartment ||
      value.endpoint.unit !== plot.endpoint.unit || value.endpoint.statistic !== plot.endpoint.statistic ||
      value.counts.finite !== plot.denominators.valid_objects ||
      value.counts.null !== plot.denominators.null_objects ||
      value.counts.missing !== plot.denominators.missing_objects ||
      !Array.isArray(value.fields) || value.fields.length !== plot.bindings.length)
    throw new Error("Population counts, bounds, or measurement do not match the saved table.");
  const features = new Map(plot.features.map(feature => [feature.id, feature]));
  const images = new Map(plot.images.map(image => [image.result_id, image]));
  const fields = value.fields.map((field, index): PopulationField => {
    const binding = plot.bindings[index];
    const feature = features.get(binding.feature_id);
    const image = images.get(binding.result_id);
    if (!object(field) || !feature || !image || field.source_id !== binding.source_id ||
        field.source_sha256 !== binding.source_sha256 || field.result_id !== binding.result_id ||
        field.revision_hash !== binding.revision_hash || !object(field.feature) ||
        !Object.entries(feature).every(([key, expected]) =>
          (field.feature as Record<string, unknown>)[key] === expected) ||
        typeof field.metric_id !== "string" || !field.metric_id ||
        !counts(field.counts) || field.counts.finite !== image.valid_object_count ||
        field.counts.null !== image.null_object_count || field.counts.missing !== image.missing_object_count)
      throw new Error("A population field does not match its exact saved measurement mapping.");
    return {
      source_id: binding.source_id, source_sha256: binding.source_sha256,
      result_id: binding.result_id, revision_hash: binding.revision_hash,
      feature, metric_id: field.metric_id, counts: field.counts,
    };
  });
  if (fields.reduce((sum, field) => sum + field.counts.members, 0) !== value.counts.members)
    throw new Error("Population field counts do not match the total membership.");
  return {
    range: { minimum: value.range.minimum, maximum: value.range.maximum, edge_policy: "include" },
    membership_sha256: value.membership_sha256, fields, counts: value.counts,
  };
}

export function checkedCellPopulationPage(
  value: unknown, plot: ObservationPlotResponse, offset: number, expectedId?: string,
): CellPopulationPage {
  if (!object(value) || !id(value.population_id) || (expectedId && value.population_id !== expectedId) ||
      !object(value.record) || !isName(value.record.name) || !sha(value.record.population_sha256) ||
      !value.record.population_sha256.startsWith(value.population_id) ||
      value.offset !== offset || value.limit !== CELL_POPULATION_PAGE_SIZE)
    throw new Error("Could not reopen the exact saved population.");
  const preview = checkedCellPopulationPreview(value.record, plot);
  const page = checkedObservationTablePage({
    table_id: plot.table_id, created_at: plot.created_at,
    bindings: plot.bindings, features: plot.features,
    total: preview.counts.members, offset, limit: value.limit, rows: value.rows,
  }, plot.table_id);
  if (page.rows.length !== Math.min(page.limit, Math.max(0, page.total - offset)) ||
      page.rows.some(row => row.status !== "value" || row.value === null ||
        row.value < preview.range.minimum || row.value > preview.range.maximum))
    throw new Error("The population page contains invalid membership.");
  return {
    population_id: value.population_id, offset,
    record: { ...preview, name: value.record.name, population_sha256: value.record.population_sha256 },
    rows: page.rows,
  };
}
