import type {
  IntensityCompartment,
  IntensityCondition,
  IntensityDeclaration,
  IntensityEndpoint,
  IntensityImage,
  IntensityReplicate,
} from "./intensity-contracts";
import type { ResearchResult, ResearchSelection, ResearchSnapshot, ResearchSource } from "./research-contracts";

export const OBSERVATION_POLICY = "one-revision-per-source" as const;
export const OBSERVATION_PLOT_SCHEMA = "loci.experiment-observations-plot/v1" as const;
export const OBSERVATION_MAX_FIELDS = 100;
export const OBSERVATION_MAX_ROWS = 50_000;
export const OBSERVATION_DEFAULT_LIMIT = 50;
export const OBSERVATION_MAX_LIMIT = 200;
export const OBSERVATION_PAGE_SIZES = [25, 50, 100, 200] as const;
export const OBSERVATION_PLOT_DEFAULT_MAX_POINTS = 240;
export const OBSERVATION_PLOT_MAX_POINTS = 500;

export type ObservationCompartment = IntensityCompartment;
export type ObservationPolicy = typeof OBSERVATION_POLICY;
export type ObservationDeclaration = IntensityDeclaration;
export type ObservationStatus = "value" | "null" | "missing";

export interface ObservationSelectionInput {
  result_id: string;
  revision_hash: string;
  metric_id: string;
}

export interface ObservationCreateRequest {
  selections: ObservationSelectionInput[];
  compartment: ObservationCompartment;
  policy: ObservationPolicy;
  declaration: ObservationDeclaration;
}

export interface ObservationCreateResponse {
  table_id: string;
}

export interface ObservationListRequest {
  offset?: number;
  limit?: number;
}

export interface ObservationListItem {
  report_hash?: string;
  table_id: string;
  created_at: string;
  total: number;
}

export interface ObservationListResponse {
  tables: ObservationListItem[];
  total: number;
  offset: number;
  limit: number;
}

export interface ObservationFindTarget {
  source_id: string;
  result_id: string;
  revision_hash: string;
  label: number;
}

export type ObservationGetRequest =
  | { table_id: string; offset?: number; limit?: number; find?: undefined }
  | { table_id: string; find: ObservationFindTarget; offset?: undefined; limit?: undefined };

export interface ObservationReview {
  disposition: "reviewed";
  review_sha256: string;
}

export interface ObservationSampleDocument {
  revision: number;
  data: {
    study: string;
    sample: string;
    condition: string;
    biological_replicate: string | null;
    plate: string | null;
    well: string | null;
  };
}

export interface ObservationBinding {
  source_id: string;
  source_sha256: string;
  source_name: string;
  result_id: string;
  revision_hash: string;
  result_schema?: "loci.research-result/v2";
  object_table?: { schema: "loci.object-table/v1"; sha256: string; bytes: number; count: number };
  label_sha256?: string;
  review: ObservationReview;
  sample_document: ObservationSampleDocument;
  geometry: ResearchResult["geometry"];
  selection: ResearchResult["selection"];
  shape: number[];
  feature_id: string;
}

export interface ObservationFeature {
  id: string;
  source_id: string;
  channel_index: number | null;
  channel_name: string;
  compartment: ObservationCompartment;
  statistic: string;
  unit: string;
}

export interface ObservationRow {
  source_id: string;
  result_id: string;
  revision_hash: string;
  label: number;
  feature_id: string;
  value: number | null;
  status: ObservationStatus;
}

export interface ObservationTablePage {
  table_id: string;
  created_at: string;
  total: number;
  offset: number;
  limit: number;
  bindings: ObservationBinding[];
  features: ObservationFeature[];
  rows: ObservationRow[];
}

export interface ResolvedObservationNavigationTarget {
  source: ResearchSource;
  result: ResearchResult;
  binding: ObservationBinding;
  feature: ObservationFeature;
  row: ObservationRow;
  expectedShape: number[];
  channelIndex: number;
  baseZ: number;
  t: number;
}

export interface ObservationPlotRequest {
  table_id: string;
  max_points?: number;
}

export interface ObservationPlotDenominators {
  total_objects: number;
  valid_objects: number;
  null_objects: number;
  missing_objects: number;
  field_count: number;
  valid_field_count: number;
  unassigned_field_count: number;
  condition_count: number;
  declared_replicate_count: number;
  valid_replicate_count: number;
}

export interface ObservationPlotQuantiles {
  method: "linear-interpolation-r7";
  min: number;
  q25: number;
  median: number;
  q75: number;
  max: number;
}

export interface ObservationPlotPoint {
  source_id: string;
  result_id: string;
  revision_hash: string;
  label: number;
  feature_id: string;
  value: number;
  row_index: number;
  rank: number;
  ecdf_fraction: number;
  condition: string;
  condition_rank: number;
  condition_ecdf_fraction: number;
  biological_replicate: string | null;
}

export type ObservationRepresentativeRole = "min" | "q25" | "median" | "q75" | "max";

export interface ObservationPlotRepresentative extends ObservationPlotPoint {
  roles: ObservationRepresentativeRole[];
}

export interface ObservationPlotConditionCurve {
  condition: string;
  total_objects: number;
  valid_objects: number;
  null_objects: number;
  missing_objects: number;
  unique_value_count: number;
  quantiles: ObservationPlotQuantiles | null;
  sampled: boolean;
  displayed_count: number;
  steps: Array<[number, number]>;
}

export interface ObservationPlotDistribution {
  kind: "ecdf";
  quantiles: ObservationPlotQuantiles | null;
  sampled: boolean;
  sampling_policy: "all-valid-observations" | "evenly-spaced-order-statistics";
  displayed_count: number;
  total_valid_count: number;
  max_points: number;
  points: ObservationPlotPoint[];
  representatives: ObservationPlotRepresentative[];
  condition_curves: ObservationPlotConditionCurve[];
}

export interface ObservationPlotResponse {
  schema: typeof OBSERVATION_PLOT_SCHEMA;
  table_id: string;
  report_hash: string;
  created_at: string;
  endpoint: IntensityEndpoint;
  declaration: ObservationDeclaration;
  aggregation: Record<string, string>;
  bindings: ObservationBinding[];
  features: ObservationFeature[];
  denominators: ObservationPlotDenominators;
  distribution: ObservationPlotDistribution;
  conditions: IntensityCondition[];
  replicates: IntensityReplicate[];
  images: IntensityImage[];
}

const COMPARTMENTS = new Set<string>(["object", "cell", "nuclear", "cytoplasm"]);
const STATUSES = new Set<string>(["value", "null", "missing"]);
const REPRESENTATIVE_ROLES = new Set<string>(["min", "q25", "median", "q75", "max"]);

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isNullableFiniteNumber(value: unknown): value is number | null {
  return value === null || isFiniteNumber(value);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function isNonEmptyString(value: unknown, maxLength = 4096): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= maxLength;
}

function isNullableString(value: unknown, maxLength = 4096): value is string | null {
  return value === null || (typeof value === "string" && value.length <= maxLength);
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isPositiveInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1;
}

function isCompartment(value: unknown): value is ObservationCompartment {
  return typeof value === "string" && COMPARTMENTS.has(value);
}

function isStatus(value: unknown): value is ObservationStatus {
  return typeof value === "string" && STATUSES.has(value);
}

/** Compound identity key for an observation row; never key by label alone. */
export function observationRowKey(
  row: Pick<ObservationRow, "source_id" | "result_id" | "revision_hash" | "label">,
): string {
  return JSON.stringify([row.source_id, row.result_id, row.revision_hash, row.label]);
}

export function isObservationResultCandidate(result: ResearchResult): boolean {
  return result.schema === undefined || result.schema === "loci.research-result/v1" ||
    (result.schema === "loci.research-result/v2" &&
      (result.kind === "large-components" || result.kind === "large-corrected-labels"));
}

export function checkedObservationCatalogRequest(value: unknown): { result_ids: string[] } {
  if (!isPlainObject(value) || Object.keys(value).join() !== "result_ids" ||
      !Array.isArray(value.result_ids) || !value.result_ids.length || value.result_ids.length > OBSERVATION_MAX_FIELDS ||
      !value.result_ids.every(id => isNonEmptyString(id, 256)) || new Set(value.result_ids).size !== value.result_ids.length)
    throw new Error("Choose distinct result revisions for the cell feature catalog.");
  return { result_ids: value.result_ids };
}

export function checkedObservationCreateRequest(value: unknown): ObservationCreateRequest {
  if (!isPlainObject(value)) throw new Error("Invalid cell table creation request.");
  const allowedKeys = new Set(["selections", "compartment", "policy", "declaration"]);
  if (Object.keys(value).some((key) => !allowedKeys.has(key)))
    throw new Error("Cell table creation request contains unsupported fields.");
  if (value.policy !== OBSERVATION_POLICY)
    throw new Error("Cell tables require the explicit one-revision-per-source policy.");
  if (!isCompartment(value.compartment))
    throw new Error("Choose a valid measured compartment for the cell table.");
  if (!Array.isArray(value.selections) || value.selections.length < 1 || value.selections.length > OBSERVATION_MAX_FIELDS)
    throw new Error(`Choose between 1 and ${OBSERVATION_MAX_FIELDS} exact result revisions.`);
  const seenResults = new Set<string>();
  const selections: ObservationSelectionInput[] = value.selections.map((item) => {
    if (!isPlainObject(item) || Object.keys(item).sort().join(",") !== "metric_id,result_id,revision_hash" ||
        !isNonEmptyString(item.result_id, 256) || !isNonEmptyString(item.revision_hash, 256) ||
        !isNonEmptyString(item.metric_id, 1024))
      throw new Error("Each cell table selection requires an exact result ID, revision hash, and stored metric ID.");
    if (seenResults.has(item.result_id))
      throw new Error("Each result revision may only be selected once.");
    seenResults.add(item.result_id);
    return {
      result_id: item.result_id,
      revision_hash: item.revision_hash,
      metric_id: item.metric_id,
    };
  });
  const declaration = value.declaration;
  if (!isPlainObject(declaration) ||
      Object.keys(declaration).sort().join(",") !== "acquisition_context,channel,rationale" ||
      typeof declaration.channel !== "string" || !declaration.channel.trim() || declaration.channel.length > 256 ||
      typeof declaration.acquisition_context !== "string" || !declaration.acquisition_context.trim() || declaration.acquisition_context.length > 2048 ||
      typeof declaration.rationale !== "string" || !declaration.rationale.trim() || declaration.rationale.length > 2048)
    throw new Error("Describe the shared channel, acquisition context, and comparability rationale.");
  return {
    selections,
    compartment: value.compartment,
    policy: OBSERVATION_POLICY,
    declaration: {
      channel: declaration.channel,
      acquisition_context: declaration.acquisition_context,
      rationale: declaration.rationale,
    },
  };
}

export function checkedObservationListRequest(value: unknown): ObservationListRequest {
  if (!isPlainObject(value)) throw new Error("Invalid cell table list request.");
  const allowedKeys = new Set(["offset", "limit"]);
  if (Object.keys(value).some((key) => !allowedKeys.has(key)))
    throw new Error("Cell table list request contains unsupported fields.");
  const request: ObservationListRequest = {};
  if (value.offset !== undefined) {
    if (!isNonNegativeInt(value.offset)) throw new Error("Cell table list offset must be a non-negative integer.");
    request.offset = value.offset;
  }
  if (value.limit !== undefined) {
    if (!isPositiveInt(value.limit) || value.limit > OBSERVATION_MAX_LIMIT)
      throw new Error(`Cell table list limit must be between 1 and ${OBSERVATION_MAX_LIMIT}.`);
    request.limit = value.limit;
  }
  return request;
}

export function checkedObservationGetRequest(value: unknown): ObservationGetRequest {
  if (!isPlainObject(value) || !isNonEmptyString(value.table_id, 256))
    throw new Error("Choose a valid saved cell table ID.");
  const allowedKeys = new Set(["table_id", "offset", "limit", "find"]);
  if (Object.keys(value).some((key) => !allowedKeys.has(key)))
    throw new Error("Cell table query contains unsupported fields.");
  if (value.find !== undefined) {
    if (value.offset !== undefined || value.limit !== undefined)
      throw new Error("Exact object lookup cannot be combined with page offset or limit.");
    const target = value.find;
    if (!isPlainObject(target) ||
        Object.keys(target).sort().join(",") !== "label,result_id,revision_hash,source_id" ||
        !isNonEmptyString(target.source_id, 256) || !isNonEmptyString(target.result_id, 256) ||
        !isNonEmptyString(target.revision_hash, 256) || !isPositiveInt(target.label))
      throw new Error("Exact object lookup requires source ID, result ID, revision hash, and positive integer label.");
    return {
      table_id: value.table_id,
      find: {
        source_id: target.source_id,
        result_id: target.result_id,
        revision_hash: target.revision_hash,
        label: target.label,
      },
    };
  }
  const request: { table_id: string; offset?: number; limit?: number } = { table_id: value.table_id };
  if (value.offset !== undefined) {
    if (!isNonNegativeInt(value.offset)) throw new Error("Cell table page offset must be a non-negative integer.");
    request.offset = value.offset;
  }
  if (value.limit !== undefined) {
    if (!isPositiveInt(value.limit) || value.limit > OBSERVATION_MAX_LIMIT)
      throw new Error(`Cell table page limit must be between 1 and ${OBSERVATION_MAX_LIMIT}.`);
    request.limit = value.limit;
  }
  return request;
}

export function checkedObservationCreateResponse(value: unknown): ObservationCreateResponse {
  if (!isPlainObject(value) || !isNonEmptyString(value.table_id, 256))
    throw new Error("Invalid cell table creation response.");
  return { table_id: value.table_id };
}

export function checkedObservationListResponse(value: unknown): ObservationListResponse {
  if (!isPlainObject(value) || !Array.isArray(value.tables) ||
      !isNonNegativeInt(value.total) || !isNonNegativeInt(value.offset) ||
      !isPositiveInt(value.limit) || value.limit > OBSERVATION_MAX_LIMIT ||
      value.tables.length > value.limit)
    throw new Error("Could not read saved cell tables. Refresh the list.");
  const seen = new Set<string>();
  const tables: ObservationListItem[] = value.tables.map((item) => {
    if (!isPlainObject(item) || !isNonEmptyString(item.table_id, 256) ||
        !isNonEmptyString(item.created_at, 128) || !isNonNegativeInt(item.total) ||
        item.total > OBSERVATION_MAX_ROWS)
      throw new Error("Saved cell table entry is invalid.");
    if (seen.has(item.table_id)) throw new Error("Saved cell table list contains duplicate table IDs.");
    seen.add(item.table_id);
    if (item.report_hash !== undefined && (typeof item.report_hash !== "string" ||
        !/^[a-f0-9]{64}$/.test(item.report_hash) || item.report_hash.slice(0, 32) !== item.table_id))
      throw new Error("Saved cell table hash does not match its identifier.");
    return { ...(item.report_hash ? {report_hash: item.report_hash} : {}), table_id: item.table_id, created_at: item.created_at, total: item.total };
  });
  return { tables, total: value.total, offset: value.offset, limit: value.limit };
}

function checkedSampleDocument(value: unknown): ObservationSampleDocument {
  if (!isPlainObject(value) || !isNonNegativeInt(value.revision) || !isPlainObject(value.data))
    throw new Error("Saved cell table binding lacks valid sample metadata.");
  const data = value.data;
  if (!isNonEmptyString(data.study, 512) || !isNonEmptyString(data.sample, 512) ||
      !isNonEmptyString(data.condition, 512) || !isNullableString(data.biological_replicate, 512) ||
      !isNullableString(data.plate, 512) || !isNullableString(data.well, 512))
    throw new Error("Saved cell table binding sample metadata is incomplete or invalid.");
  return {
    revision: value.revision,
    data: {
      study: data.study,
      sample: data.sample,
      condition: data.condition,
      biological_replicate: data.biological_replicate,
      plate: data.plate,
      well: data.well,
    },
  };
}

export function observationFeatureLabel(f: ObservationFeature): string {
  return [f.channel_index === null ? "" : `C${f.channel_index + 1}`, f.channel_name,
    f.compartment, f.statistic, f.unit].filter(Boolean).join(" · ");
}

export function checkedFeature(value: unknown): ObservationFeature {
  if (!isPlainObject(value) || !isNonEmptyString(value.id, 512) || !isNonEmptyString(value.source_id, 256) ||
      !(value.channel_index === null || isNonNegativeInt(value.channel_index)) ||
      typeof value.channel_name !== "string" || !isCompartment(value.compartment) ||
      !isNonEmptyString(value.statistic, 128) || !isNonEmptyString(value.unit, 128))
    throw new Error("Saved cell table feature descriptor is invalid.");
  return {
    id: value.id,
    source_id: value.source_id,
    channel_index: value.channel_index,
    channel_name: value.channel_name,
    compartment: value.compartment,
    statistic: value.statistic,
    unit: value.unit,
  };
}

function checkedBinding(value: unknown): ObservationBinding {
  if (!isPlainObject(value) ||
      !isNonEmptyString(value.source_id, 256) || !isNonEmptyString(value.source_sha256, 256) ||
      !isNonEmptyString(value.source_name, 1024) || !isNonEmptyString(value.result_id, 256) ||
      !isNonEmptyString(value.revision_hash, 256) || !isNonEmptyString(value.feature_id, 512) ||
      !isPlainObject(value.review) || value.review.disposition !== "reviewed" ||
      !isNonEmptyString(value.review.review_sha256, 256) ||
      !Array.isArray(value.shape) || value.shape.length < 2 || value.shape.length > 3 ||
      value.shape.some((dim) => !isPositiveInt(dim)))
    throw new Error("Saved cell table binding is invalid or unreviewed.");
  let indexed: Pick<ObservationBinding, "result_schema" | "label_sha256" | "object_table"> = {};
  if ("result_schema" in value || "object_table" in value || "label_sha256" in value) {
    const table = value.object_table;
    const digest = (hash: unknown): hash is string => typeof hash === "string" && /^[a-f0-9]{64}$/u.test(hash);
    if (value.result_schema !== "loci.research-result/v2" || !digest(value.label_sha256) ||
        !isPlainObject(table) || table.schema !== "loci.object-table/v1" || !digest(table.sha256) ||
        !isPositiveInt(table.bytes) || !isNonNegativeInt(table.count) || table.count > OBSERVATION_MAX_ROWS)
      throw new Error("Saved cell table has an invalid indexed result binding.");
    indexed = { result_schema: value.result_schema, label_sha256: value.label_sha256,
      object_table: { schema: table.schema, sha256: table.sha256, bytes: table.bytes, count: table.count } };
  }
  return {
    ...indexed,
    source_id: value.source_id,
    source_sha256: value.source_sha256,
    source_name: value.source_name,
    result_id: value.result_id,
    revision_hash: value.revision_hash,
    review: {
      disposition: "reviewed",
      review_sha256: value.review.review_sha256,
    },
    sample_document: checkedSampleDocument(value.sample_document),
    geometry: (value.geometry ?? null) as ResearchResult["geometry"],
    selection: (value.selection ?? null) as ResearchResult["selection"],
    shape: value.shape as number[],
    feature_id: value.feature_id,
  };
}

export function checkedObservationTablePage(
  value: unknown,
  expectedTableId?: string,
): ObservationTablePage {
  if (!isPlainObject(value) || !isNonEmptyString(value.table_id, 256) ||
      (expectedTableId !== undefined && value.table_id !== expectedTableId) ||
      !isNonEmptyString(value.created_at, 128) ||
      !isNonNegativeInt(value.total) || value.total > OBSERVATION_MAX_ROWS ||
      !isNonNegativeInt(value.offset) ||
      !isPositiveInt(value.limit) || value.limit > OBSERVATION_MAX_LIMIT ||
      !Array.isArray(value.bindings) || value.bindings.length < 1 || value.bindings.length > OBSERVATION_MAX_FIELDS ||
      !Array.isArray(value.features) || value.features.length < 1 ||
      !Array.isArray(value.rows) || value.rows.length > value.limit)
    throw new Error("Saved cell table response is invalid or out of bounds.");

  const features = value.features.map(checkedFeature);
  const featureById = new Map<string, ObservationFeature>();
  for (const feature of features) {
    if (featureById.has(feature.id)) throw new Error("Saved cell table contains duplicate feature IDs.");
    featureById.set(feature.id, feature);
  }

  const bindings = value.bindings.map(checkedBinding);
  const bindingByResultKey = new Map<string, ObservationBinding>();
  const seenSources = new Set<string>();
  for (const binding of bindings) {
    if (seenSources.has(binding.source_id))
      throw new Error("Saved cell table violates the one-revision-per-source policy.");
    seenSources.add(binding.source_id);
    const feature = featureById.get(binding.feature_id);
    if (!feature || feature.source_id !== binding.source_id)
      throw new Error("Saved cell table binding does not match its source feature descriptor.");
    bindingByResultKey.set(
      JSON.stringify([binding.source_id, binding.result_id, binding.revision_hash]),
      binding,
    );
  }

  const seenRows = new Set<string>();
  const rows: ObservationRow[] = value.rows.map((item) => {
    if (!isPlainObject(item) ||
        !isNonEmptyString(item.source_id, 256) || !isNonEmptyString(item.result_id, 256) ||
        !isNonEmptyString(item.revision_hash, 256) || !isPositiveInt(item.label) ||
        !isNonEmptyString(item.feature_id, 512) || !isStatus(item.status))
      throw new Error("Saved cell table contains an invalid observation row.");
    if (item.status === "value") {
      if (typeof item.value !== "number" || !Number.isFinite(item.value))
        throw new Error("Saved cell table numeric value must be finite.");
    } else if (item.value !== null) {
      throw new Error("Null or missing observation rows must carry a null value.");
    }
    const binding = bindingByResultKey.get(
      JSON.stringify([item.source_id, item.result_id, item.revision_hash]),
    );
    if (!binding || binding.feature_id !== item.feature_id)
      throw new Error("Observation row does not match any bound result revision in this saved table.");
    const row: ObservationRow = {
      source_id: item.source_id,
      result_id: item.result_id,
      revision_hash: item.revision_hash,
      label: item.label,
      feature_id: item.feature_id,
      value: item.value as number | null,
      status: item.status,
    };
    const key = observationRowKey(row);
    if (seenRows.has(key)) throw new Error("Saved cell table page contains duplicate object rows.");
    seenRows.add(key);
    return row;
  });

  return {
    table_id: value.table_id,
    created_at: value.created_at,
    total: value.total,
    offset: value.offset,
    limit: value.limit,
    bindings,
    features,
    rows,
  };
}

export function checkedObservationFindResponse(
  value: unknown,
  expectedTableId: string,
  target: ObservationFindTarget,
): ObservationTablePage {
  const page = checkedObservationTablePage(value, expectedTableId);
  if (page.limit !== 1 || page.rows.length !== 1 || page.offset >= page.total)
    throw new Error("Exact object lookup did not return a single valid table row.");
  const [found] = page.rows;
  if (found.source_id !== target.source_id || found.result_id !== target.result_id ||
      found.revision_hash !== target.revision_hash || found.label !== target.label)
    throw new Error("Exact object lookup returned a different object than requested.");
  return page;
}

/**
 * Validate that a saved cell-table row still resolves to the exact bound source
 * fingerprint, exact retained result revision, geometry shape, and channel/Z/T scope
 * in the currently open study snapshot. Fails closed on any drift or mismatch.
 */
export function resolveObservationNavigationTarget(
  snapshot: ResearchSnapshot | null,
  page: Pick<ObservationTablePage, "bindings" | "features">,
  row: ObservationRow,
): ResolvedObservationNavigationTarget {
  if (!snapshot) throw new Error("Open a study before locating objects from a saved cell table.");
  const binding = page.bindings.find(
    (entry) =>
      entry.source_id === row.source_id &&
      entry.result_id === row.result_id &&
      entry.revision_hash === row.revision_hash &&
      entry.feature_id === row.feature_id,
  );
  if (!binding)
    throw new Error("This cell row does not match any bound revision in the saved table.");
  const feature = page.features.find(
    (entry) => entry.id === row.feature_id && entry.source_id === binding.source_id,
  );
  if (!feature)
    throw new Error("This cell row lacks a matching source feature descriptor.");

  const source = snapshot.sources.find((entry) => entry.id === binding.source_id);
  if (!source)
    throw new Error(`The bound source "${binding.source_name}" is no longer in this study. The saved cell table remains anchored to its snapshot.`);
  if (source.sha256 !== binding.source_sha256)
    throw new Error(`The bound source "${binding.source_name}" changed fingerprint and no longer matches this saved cell table snapshot.`);
  if (source.locator_state === "relink-required")
    throw new Error(`Relink "${binding.source_name}" before locating objects in its image.`);

  const result = snapshot.results.find(
    (entry) => entry.id === binding.result_id && entry.revision_hash === binding.revision_hash,
  );
  if (!result)
    throw new Error(`The exact bound result revision for "${binding.source_name}" is unavailable in this study. The saved cell table remains anchored to its snapshot.`);
  if (result.source_id !== binding.source_id || result.source_sha256 !== binding.source_sha256)
    throw new Error(`The bound result revision for "${binding.source_name}" no longer matches the saved source identity.`);

  if (!isObservationResultCandidate(result) ||
      (binding.result_schema === "loci.research-result/v2") !== (result.schema === "loci.research-result/v2"))
    throw new Error("The stored result format does not match this cell table binding.");

  if (binding.result_schema === "loci.research-result/v2") {
    const scope = binding.selection, live = result.selection;
    const dims = source.metadata.dimensions;
    const sameScope = scope && live && (["x", "y", "width", "height", "level", "c", "z", "t", "z_stop"] as const)
      .every(key => scope[key] === live[key]);
    if (!sameScope || !dims || scope.level !== 0 || scope.z_stop !== undefined ||
        !isNonNegativeInt(scope.x) || !isNonNegativeInt(scope.y) ||
        scope.y + scope.height > dims.y || scope.x + scope.width > dims.x ||
        feature.channel_index === null || feature.channel_index !== scope.c ||
        binding.object_table?.count !== result.object_count || binding.shape.length !== 2 ||
        binding.shape[0] !== scope.height || binding.shape[1] !== scope.width ||
        !["image", "labels"].every(key => result.arrays?.[key]?.shape?.length === 2 &&
          result.arrays[key].shape!.every((size, index) => size === binding.shape[index])) ||
        !binding.geometry || binding.geometry.axes !== "YX" || binding.geometry.axes !== result.geometry?.axes ||
        binding.geometry.frame !== result.geometry.frame || binding.geometry.unit !== result.geometry.unit ||
        !Array.isArray(binding.geometry.affine) || binding.geometry.affine.length !== 4 ||
        !binding.geometry.affine.every((axis, i) => Array.isArray(axis) && axis.length === 4 &&
          axis.every((n, j) => Number.isFinite(n) && n === result.geometry?.affine?.[i]?.[j])))
      throw new Error("The indexed result no longer matches the saved native grid, object table, or measured channel.");
  }

  const liveShape = result.arrays?.labels?.shape ?? result.arrays?.image?.shape;
  if (liveShape && (liveShape.length !== binding.shape.length || liveShape.some((dim, i) => dim !== binding.shape[i])))
    throw new Error(`The result grid shape for "${binding.source_name}" no longer matches this saved cell table snapshot.`);

  const expectedShape = liveShape ?? binding.shape;
  const persistedSelection: Partial<ResearchSelection> = binding.selection ?? result.selection ?? {};
  const dimensions = source.metadata.dimensions;
  const channelIndex = feature.channel_index !== null ? feature.channel_index : (persistedSelection.c ?? 0);
  const baseZ = persistedSelection.z ?? 0;
  const t = persistedSelection.t ?? 0;

  if (!isNonNegativeInt(channelIndex) || (dimensions && channelIndex >= dimensions.c))
    throw new Error(`Channel ${channelIndex + 1} is out of range for "${binding.source_name}".`);
  if (!isNonNegativeInt(baseZ) || (dimensions && baseZ >= dimensions.z))
    throw new Error(`Z plane ${baseZ + 1} is out of range for "${binding.source_name}".`);
  if (!isNonNegativeInt(t) || (dimensions && t >= dimensions.t))
    throw new Error(`Timepoint ${t + 1} is out of range for "${binding.source_name}".`);

  return {
    source,
    result,
    binding,
    feature,
    row,
    expectedShape,
    channelIndex,
    baseZ,
    t,
  };
}

/** Describe non-destructive drift between a saved cell table's bindings and live study state. */
export function describeObservationSnapshotDrift(
  snapshot: ResearchSnapshot,
  bindings: ObservationBinding[],
): Array<{ source_id: string; source_name: string; result_id: string; reasons: string[] }> {
  const issues: Array<{ source_id: string; source_name: string; result_id: string; reasons: string[] }> = [];
  for (const binding of bindings) {
    const reasons: string[] = [];
    const source = snapshot.sources.find((entry) => entry.id === binding.source_id);
    if (!source) {
      reasons.push("source unavailable");
    } else if (source.sha256 !== binding.source_sha256) {
      reasons.push("source fingerprint changed");
    }
    const result = snapshot.results.find(
      (entry) => entry.id === binding.result_id && entry.revision_hash === binding.revision_hash,
    );
    if (!result) {
      reasons.push("bound revision unavailable");
    } else {
      if (result.source_id !== binding.source_id || result.source_sha256 !== binding.source_sha256)
        reasons.push("result source binding changed");
      if ((result.review?.disposition ?? "pending") !== "reviewed")
        reasons.push(`review is now ${result.review?.disposition ?? "pending"}`);
    }
    const sample = snapshot.samples.find((entry) => entry.id === binding.source_id);
    if (!sample) {
      reasons.push("sample metadata removed");
    } else if (sample.revision !== binding.sample_document.revision) {
      reasons.push("sample metadata updated");
    }
    if (reasons.length > 0) {
      issues.push({
        source_id: binding.source_id,
        source_name: binding.source_name,
        result_id: binding.result_id,
        reasons,
      });
    }
  }
  return issues;
}

export function checkedObservationPlotRequest(value: unknown): ObservationPlotRequest {
  if (!isPlainObject(value) || !isNonEmptyString(value.table_id, 256))
    throw new Error("Choose a valid saved cell table ID.");
  const allowedKeys = new Set(["table_id", "max_points"]);
  if (Object.keys(value).some((key) => !allowedKeys.has(key)))
    throw new Error("Cell distribution query contains unsupported fields.");
  const request: ObservationPlotRequest = { table_id: value.table_id };
  if (value.max_points !== undefined) {
    if (!isPositiveInt(value.max_points) || value.max_points > OBSERVATION_PLOT_MAX_POINTS)
      throw new Error(`Cell distribution max_points must be between 1 and ${OBSERVATION_PLOT_MAX_POINTS}.`);
    request.max_points = value.max_points;
  }
  return request;
}

function checkedPlotQuantiles(value: unknown): ObservationPlotQuantiles {
  if (
    !isPlainObject(value) ||
    value.method !== "linear-interpolation-r7" ||
    !isFiniteNumber(value.min) ||
    !isFiniteNumber(value.q25) ||
    !isFiniteNumber(value.median) ||
    !isFiniteNumber(value.q75) ||
    !isFiniteNumber(value.max) ||
    !(value.min <= value.q25 && value.q25 <= value.median && value.median <= value.q75 && value.q75 <= value.max)
  )
    throw new Error("Cell distribution quantiles are invalid or non-monotonic.");
  return {
    method: "linear-interpolation-r7",
    min: value.min,
    q25: value.q25,
    median: value.median,
    q75: value.q75,
    max: value.max,
  };
}

function checkedPlotPoint(
  value: unknown,
  bindingByResultKey: Map<string, ObservationBinding>,
  totalObjects: number,
  totalValid: number,
): ObservationPlotPoint {
  if (
    !isPlainObject(value) ||
    !isNonEmptyString(value.source_id, 256) ||
    !isNonEmptyString(value.result_id, 256) ||
    !isNonEmptyString(value.revision_hash, 256) ||
    !isPositiveInt(value.label) ||
    !isNonEmptyString(value.feature_id, 512) ||
    !isFiniteNumber(value.value) ||
    !isNonNegativeInt(value.row_index) ||
    value.row_index >= totalObjects ||
    !isPositiveInt(value.rank) ||
    value.rank > totalValid ||
    !isFiniteNumber(value.ecdf_fraction) ||
    value.ecdf_fraction <= 0 ||
    value.ecdf_fraction > 1 + 1e-12 ||
    !isNonEmptyString(value.condition, 512) ||
    !isPositiveInt(value.condition_rank) ||
    value.condition_rank > totalValid ||
    !isFiniteNumber(value.condition_ecdf_fraction) ||
    value.condition_ecdf_fraction <= 0 ||
    value.condition_ecdf_fraction > 1 + 1e-12 ||
    !isNullableString(value.biological_replicate, 512)
  )
    throw new Error("Cell distribution point is invalid or out of bounds.");
  const binding = bindingByResultKey.get(
    JSON.stringify([value.source_id, value.result_id, value.revision_hash]),
  );
  if (!binding || binding.feature_id !== value.feature_id)
    throw new Error("Cell distribution point does not match any bound revision in this saved table.");
  return {
    source_id: value.source_id,
    result_id: value.result_id,
    revision_hash: value.revision_hash,
    label: value.label,
    feature_id: value.feature_id,
    value: value.value,
    row_index: value.row_index,
    rank: value.rank,
    ecdf_fraction: value.ecdf_fraction,
    condition: value.condition,
    condition_rank: value.condition_rank,
    condition_ecdf_fraction: value.condition_ecdf_fraction,
    biological_replicate: value.biological_replicate,
  };
}

export function checkedObservationPlotResponse(
  value: unknown,
  expectedTableId?: string,
): ObservationPlotResponse {
  if (
    !isPlainObject(value) ||
    value.schema !== OBSERVATION_PLOT_SCHEMA ||
    !isNonEmptyString(value.table_id, 256) ||
    (expectedTableId !== undefined && value.table_id !== expectedTableId) ||
    typeof value.report_hash !== "string" ||
    !/^[a-f0-9]{64}$/u.test(value.report_hash) ||
    !isNonEmptyString(value.created_at, 128) ||
    !isPlainObject(value.endpoint) ||
    value.endpoint.schema !== "loci.intensity-endpoint/v1" ||
    value.endpoint.kind !== "raw-channel-intensity" ||
    value.endpoint.statistic !== "mean" ||
    value.endpoint.unit !== "source-intensity" ||
    !isCompartment(value.endpoint.compartment) ||
    !isPlainObject(value.declaration) ||
    !isNonEmptyString(value.declaration.channel, 256) ||
    !isNonEmptyString(value.declaration.acquisition_context, 2048) ||
    !isNonEmptyString(value.declaration.rationale, 2048) ||
    !isPlainObject(value.aggregation) ||
    !Array.isArray(value.bindings) ||
    value.bindings.length < 1 ||
    value.bindings.length > OBSERVATION_MAX_FIELDS ||
    !Array.isArray(value.features) ||
    value.features.length < 1 ||
    !isPlainObject(value.denominators) ||
    !isPlainObject(value.distribution) ||
    !Array.isArray(value.conditions) ||
    !Array.isArray(value.replicates) ||
    !Array.isArray(value.images)
  )
    throw new Error("Cell distribution summary is invalid or incomplete.");

  const features = value.features.map(checkedFeature);
  const featureById = new Map<string, ObservationFeature>();
  for (const feature of features) {
    if (featureById.has(feature.id)) throw new Error("Cell distribution contains duplicate feature IDs.");
    featureById.set(feature.id, feature);
  }

  const bindings = value.bindings.map(checkedBinding);
  const bindingByResultKey = new Map<string, ObservationBinding>();
  const seenSources = new Set<string>();
  for (const binding of bindings) {
    if (seenSources.has(binding.source_id))
      throw new Error("Cell distribution violates the one-revision-per-source policy.");
    seenSources.add(binding.source_id);
    const feature = featureById.get(binding.feature_id);
    if (!feature || feature.source_id !== binding.source_id)
      throw new Error("Cell distribution binding does not match its source feature descriptor.");
    bindingByResultKey.set(
      JSON.stringify([binding.source_id, binding.result_id, binding.revision_hash]),
      binding,
    );
  }

  const d = value.denominators;
  if (
    !isNonNegativeInt(d.total_objects) ||
    d.total_objects > OBSERVATION_MAX_ROWS ||
    !isNonNegativeInt(d.valid_objects) ||
    !isNonNegativeInt(d.null_objects) ||
    !isNonNegativeInt(d.missing_objects) ||
    d.valid_objects + d.null_objects + d.missing_objects !== d.total_objects ||
    !isPositiveInt(d.field_count) ||
    d.field_count !== bindings.length ||
    !isNonNegativeInt(d.valid_field_count) ||
    d.valid_field_count > d.field_count ||
    !isNonNegativeInt(d.unassigned_field_count) ||
    d.unassigned_field_count > d.field_count ||
    !isNonNegativeInt(d.condition_count) ||
    d.condition_count !== value.conditions.length ||
    !isNonNegativeInt(d.declared_replicate_count) ||
    d.declared_replicate_count !== value.replicates.length ||
    !isNonNegativeInt(d.valid_replicate_count) ||
    d.valid_replicate_count > d.declared_replicate_count
  )
    throw new Error("Cell distribution denominators are inconsistent.");

  const denominators: ObservationPlotDenominators = {
    total_objects: d.total_objects,
    valid_objects: d.valid_objects,
    null_objects: d.null_objects,
    missing_objects: d.missing_objects,
    field_count: d.field_count,
    valid_field_count: d.valid_field_count,
    unassigned_field_count: d.unassigned_field_count,
    condition_count: d.condition_count,
    declared_replicate_count: d.declared_replicate_count,
    valid_replicate_count: d.valid_replicate_count,
  };

  const dist = value.distribution;
  if (
    dist.kind !== "ecdf" ||
    typeof dist.sampled !== "boolean" ||
    (dist.sampling_policy !== "all-valid-observations" &&
      dist.sampling_policy !== "evenly-spaced-order-statistics") ||
    !isNonNegativeInt(dist.displayed_count) ||
    !isNonNegativeInt(dist.total_valid_count) ||
    dist.total_valid_count !== denominators.valid_objects ||
    !isPositiveInt(dist.max_points) ||
    dist.max_points > OBSERVATION_PLOT_MAX_POINTS ||
    !Array.isArray(dist.points) ||
    !Array.isArray(dist.representatives) ||
    !Array.isArray(dist.condition_curves) ||
    dist.points.length !== dist.displayed_count ||
    dist.displayed_count > dist.total_valid_count ||
    dist.displayed_count > dist.max_points ||
    dist.sampled !== (dist.total_valid_count > dist.displayed_count) ||
    dist.sampling_policy !== (dist.sampled ? "evenly-spaced-order-statistics" : "all-valid-observations")
  )
    throw new Error("Cell distribution metadata is invalid or out of bounds.");

  const maxPoints = dist.max_points;

  const quantiles =
    dist.total_valid_count === 0
      ? (() => {
          if (dist.quantiles !== null)
            throw new Error("Empty cell distribution must not report quantiles.");
          return null;
        })()
      : checkedPlotQuantiles(dist.quantiles);

  const condition_curves: ObservationPlotConditionCurve[] = dist.condition_curves.map((item) => {
    if (
      !isPlainObject(item) ||
      !isNonEmptyString(item.condition, 512) ||
      !isNonNegativeInt(item.total_objects) ||
      !isNonNegativeInt(item.valid_objects) ||
      !isNonNegativeInt(item.null_objects) ||
      !isNonNegativeInt(item.missing_objects) ||
      item.valid_objects + item.null_objects + item.missing_objects !== item.total_objects ||
      !isNonNegativeInt(item.unique_value_count) ||
      item.unique_value_count > item.valid_objects ||
      (item.valid_objects === 0) !== (item.unique_value_count === 0) ||
      typeof item.sampled !== "boolean" ||
      !isNonNegativeInt(item.displayed_count) ||
      !Array.isArray(item.steps) ||
      item.steps.length !== item.displayed_count ||
      item.displayed_count > item.unique_value_count ||
      item.displayed_count > maxPoints ||
      item.sampled !== (item.unique_value_count > item.displayed_count)
    )
      throw new Error("Condition ECDF curve is invalid.");
    const curveQuantiles =
      item.valid_objects === 0
        ? (() => {
            if (item.quantiles !== null) throw new Error("Empty condition curve must not report quantiles.");
            return null;
          })()
        : checkedPlotQuantiles(item.quantiles);
    let prevStepX = -Infinity;
    let prevStepY = 0;
    const steps: Array<[number, number]> = item.steps.map((pair) => {
      if (
        !Array.isArray(pair) ||
        pair.length !== 2 ||
        !isFiniteNumber(pair[0]) ||
        !isFiniteNumber(pair[1]) ||
        pair[1] <= 0 ||
        pair[1] > 1 + 1e-12 ||
        !(pair[0] > prevStepX) ||
        !(pair[1] > prevStepY)
      )
        throw new Error("Condition ECDF step coordinates must be strictly increasing distinct values.");
      prevStepX = pair[0];
      prevStepY = pair[1];
      return [pair[0], pair[1]];
    });
    if (
      steps.length > 0 &&
      (maxPoints >= 2 || item.unique_value_count <= 1) &&
      Math.abs(steps[steps.length - 1][1] - 1) > 1e-12
    )
      throw new Error("Condition ECDF curve must reach 1 at its maximum observed value.");
    return {
      condition: item.condition,
      total_objects: item.total_objects,
      valid_objects: item.valid_objects,
      null_objects: item.null_objects,
      missing_objects: item.missing_objects,
      unique_value_count: item.unique_value_count,
      quantiles: curveQuantiles,
      sampled: item.sampled,
      displayed_count: item.displayed_count,
      steps,
    };
  });

  const condValidByName = new Map(condition_curves.map((curve) => [curve.condition, curve.valid_objects]));
  const seenPointKeys = new Set<string>();
  const globalFracByValue = new Map<number, number>();
  const condFracByPair = new Map<string, number>();
  let previousValue = -Infinity;
  let previousRank = 0;
  let previousFrac = 0;
  const checkUpperTieInvariants = (pt: ObservationPlotPoint) => {
    const condValid = condValidByName.get(pt.condition);
    if (condValid === undefined || pt.condition_rank > condValid)
      throw new Error("Cell distribution point condition ordinal is out of bounds.");
    if (pt.ecdf_fraction < pt.rank / denominators.valid_objects - 1e-12)
      throw new Error("Cell distribution ECDF fraction cannot fall below ordinal rank / N.");
    if (pt.condition_ecdf_fraction < pt.condition_rank / condValid - 1e-12)
      throw new Error("Condition ECDF fraction cannot fall below condition ordinal / condition N.");
    const existingGlobal = globalFracByValue.get(pt.value);
    if (existingGlobal !== undefined && Math.abs(existingGlobal - pt.ecdf_fraction) > 1e-12)
      throw new Error("Tied values must share one upper empirical cumulative fraction F(x).");
    globalFracByValue.set(pt.value, pt.ecdf_fraction);
    const pairKey = JSON.stringify([pt.condition, pt.value]);
    const existingCond = condFracByPair.get(pairKey);
    if (existingCond !== undefined && Math.abs(existingCond - pt.condition_ecdf_fraction) > 1e-12)
      throw new Error("Tied values within a condition must share one upper ECDF fraction.");
    condFracByPair.set(pairKey, pt.condition_ecdf_fraction);
  };

  const points: ObservationPlotPoint[] = dist.points.map((item) => {
    const pt = checkedPlotPoint(item, bindingByResultKey, denominators.total_objects, denominators.valid_objects);
    const key = observationRowKey(pt);
    if (seenPointKeys.has(key)) throw new Error("Cell distribution contains duplicate observation points.");
    seenPointKeys.add(key);
    if (pt.value < previousValue || pt.rank <= previousRank || pt.ecdf_fraction < previousFrac - 1e-12)
      throw new Error("Cell distribution points must be ordered with monotonic ECDF fractions.");
    checkUpperTieInvariants(pt);
    previousValue = pt.value;
    previousRank = pt.rank;
    previousFrac = pt.ecdf_fraction;
    return pt;
  });

  const seenRepKeys = new Set<string>();
  const representatives: ObservationPlotRepresentative[] = dist.representatives.map((item) => {
    const pt = checkedPlotPoint(item, bindingByResultKey, denominators.total_objects, denominators.valid_objects);
    const rawRoles = (item as Record<string, unknown>).roles;
    if (
      !Array.isArray(rawRoles) ||
      rawRoles.length === 0 ||
      rawRoles.some((role) => typeof role !== "string" || !REPRESENTATIVE_ROLES.has(role))
    )
      throw new Error("Cell distribution representative lacks valid quantile roles.");
    const key = observationRowKey(pt);
    if (seenRepKeys.has(key)) throw new Error("Cell distribution contains duplicate representative points.");
    seenRepKeys.add(key);
    checkUpperTieInvariants(pt);
    return { ...pt, roles: rawRoles as ObservationRepresentativeRole[] };
  });
  if ((denominators.valid_objects === 0) !== (representatives.length === 0))
    throw new Error("Cell distribution representatives disagree with valid object count.");

  const conditions: IntensityCondition[] = value.conditions.map((item) => {
    if (
      !isPlainObject(item) ||
      !isNonEmptyString(item.condition, 512) ||
      !isNullableFiniteNumber(item.mean) ||
      !isNullableFiniteNumber(item.sd) ||
      !isNonNegativeInt(item.object_count) ||
      !isNonNegativeInt(item.valid_object_count) ||
      !isNonNegativeInt(item.image_count) ||
      !isNonNegativeInt(item.valid_image_count) ||
      !isNonNegativeInt(item.declared_replicate_count) ||
      !isNonNegativeInt(item.valid_replicate_count) ||
      !isNonNegativeInt(item.unassigned_image_count)
    )
      throw new Error("Condition hierarchical summary is invalid.");
    return {
      condition: item.condition,
      mean: item.mean,
      sd: item.sd,
      object_count: item.object_count,
      valid_object_count: item.valid_object_count,
      image_count: item.image_count,
      valid_image_count: item.valid_image_count,
      declared_replicate_count: item.declared_replicate_count,
      valid_replicate_count: item.valid_replicate_count,
      unassigned_image_count: item.unassigned_image_count,
    };
  });

  const replicates: IntensityReplicate[] = value.replicates.map((item) => {
    if (
      !isPlainObject(item) ||
      !isNonEmptyString(item.condition, 512) ||
      !isNonEmptyString(item.biological_replicate, 512) ||
      !isNullableFiniteNumber(item.mean) ||
      !isNonNegativeInt(item.object_count) ||
      !isNonNegativeInt(item.valid_object_count) ||
      !isNonNegativeInt(item.image_count) ||
      !isNonNegativeInt(item.valid_image_count)
    )
      throw new Error("Replicate hierarchical summary is invalid.");
    return {
      condition: item.condition,
      biological_replicate: item.biological_replicate,
      mean: item.mean,
      object_count: item.object_count,
      valid_object_count: item.valid_object_count,
      image_count: item.image_count,
      valid_image_count: item.valid_image_count,
    };
  });

  const images: IntensityImage[] = value.images.map((item) => {
    if (
      !isPlainObject(item) ||
      !isNonEmptyString(item.result_id, 256) ||
      !isNonEmptyString(item.source_id, 256) ||
      !isNonEmptyString(item.revision_hash, 256) ||
      !isNonEmptyString(item.study, 512) ||
      !isNonEmptyString(item.sample, 512) ||
      !isNonEmptyString(item.condition, 512) ||
      !isNullableString(item.biological_replicate, 512) ||
      !isNullableString(item.plate, 512) ||
      !isNullableString(item.well, 512) ||
      !isNonNegativeInt(item.object_count) ||
      !isNonNegativeInt(item.valid_object_count) ||
      !isNonNegativeInt(item.null_object_count) ||
      !isNonNegativeInt(item.missing_object_count) ||
      !isNullableFiniteNumber(item.mean) ||
      typeof item.included !== "boolean" ||
      !isNonEmptyString(item.reason, 256)
    )
      throw new Error("Image hierarchical summary is invalid.");
    return {
      result_id: item.result_id,
      source_id: item.source_id,
      revision_hash: item.revision_hash,
      study: item.study,
      sample: item.sample,
      condition: item.condition,
      biological_replicate: item.biological_replicate,
      plate: item.plate,
      well: item.well,
      object_count: item.object_count,
      valid_object_count: item.valid_object_count,
      null_object_count: item.null_object_count,
      missing_object_count: item.missing_object_count,
      mean: item.mean,
      included: item.included,
      reason: item.reason,
    };
  });

  const aggregation: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value.aggregation)) {
    if (typeof entry !== "string") throw new Error("Invalid aggregation definition.");
    aggregation[key] = entry;
  }

  return {
    schema: OBSERVATION_PLOT_SCHEMA,
    table_id: value.table_id,
    report_hash: value.report_hash,
    created_at: value.created_at,
    endpoint: {
      schema: "loci.intensity-endpoint/v1",
      kind: "raw-channel-intensity",
      statistic: "mean",
      unit: "source-intensity",
      compartment: value.endpoint.compartment,
    },
    declaration: {
      channel: value.declaration.channel,
      acquisition_context: value.declaration.acquisition_context,
      rationale: value.declaration.rationale,
    },
    aggregation,
    bindings,
    features,
    denominators,
    distribution: {
      kind: "ecdf",
      quantiles,
      sampled: dist.sampled,
      sampling_policy: dist.sampling_policy,
      displayed_count: dist.displayed_count,
      total_valid_count: dist.total_valid_count,
      max_points: dist.max_points,
      points,
      representatives,
      condition_curves,
    },
    conditions,
    replicates,
    images,
  };
}

export function checkedObservationPairRequest(value: unknown) {
  if (!isPlainObject(value) || Object.keys(value).sort().join(",") !== "x_table_id,y_table_id" ||
      typeof value.x_table_id !== "string" || !/^[a-f0-9]{32}$/.test(value.x_table_id) ||
      typeof value.y_table_id !== "string" || !/^[a-f0-9]{32}$/.test(value.y_table_id) ||
      value.x_table_id === value.y_table_id) throw new Error("Choose two distinct saved cell tables.");
  return { x_table_id: value.x_table_id, y_table_id: value.y_table_id };
}

export function checkedObservationPair(value: unknown, page: ObservationTablePage, yId: string) {
  const invalid = () => new Error("Paired cell measurements disagree with the saved table.");
  if (!isPlainObject(value) || value.x_table_id !== page.table_id || value.y_table_id !== yId ||
      value.total !== page.total || !isNonNegativeInt(value.valid) || value.valid > page.total ||
      !Array.isArray(value.rows) || value.rows.length !==
        Math.min(240, value.valid) + Math.min(20, page.total - value.valid)) throw invalid();
  const xHash = value.x_report_hash, yHash = value.y_report_hash;
  if (typeof xHash !== "string" || !/^[a-f0-9]{64}$/.test(xHash) || !xHash.startsWith(page.table_id) ||
      typeof yHash !== "string" || !/^[a-f0-9]{64}$/.test(yHash) || !yHash.startsWith(yId)) throw invalid();
  const valid = value.valid;
  const axes = (["x", "y"] as const).map(axis => {
    const range = value[axis + "_domain"];
    let domain: [number, number] | null = null;
    if (value.valid === 0 && range !== null) throw invalid();
    if (value.valid !== 0) {
      if (!Array.isArray(range) || range.length !== 2 || !isFiniteNumber(range[0]) ||
          !isFiniteNumber(range[1]) || range[0] > range[1]) throw invalid();
      domain = [range[0], range[1]];
    }
    const raw = value[axis + "_features"];
    if (!Array.isArray(raw) || raw.length !== page.bindings.length) throw invalid();
    const features = raw.map(checkedFeature);
    for (const binding of page.bindings) {
      const feature = features.find(f => f.source_id === binding.source_id);
      if (!feature || feature.unit !== "source-intensity" || feature.statistic !== "mean" ||
          (axis === "x" && feature.id !== binding.feature_id)) throw invalid();
    }
    const counts = (["missing", "null", "zero"] as const).map(kind => {
      const count = value[axis + "_" + kind];
      if (!isNonNegativeInt(count) || count > page.total) throw invalid();
      return count;
    });
    const [missing, undefinedCount, zero] = counts;
    if (missing + undefinedCount + zero > page.total ||
        missing + undefinedCount > page.total - valid) throw invalid();
    return { features, domain, missing, undefinedCount, zero };
  });
  const incompleteCount = page.total - valid;
  if (incompleteCount > axes.reduce((sum, axis) => sum + axis.missing + axis.undefinedCount, 0))
    throw invalid();
  const seen = new Set<string>();
  const rows = value.rows.map(row => {
    if (!isPlainObject(row) || !isPlainObject(row.target)) throw invalid();
    const target = row.target;
    const binding = page.bindings.find(b => b.source_id === target.source_id &&
      b.source_sha256 === target.source_sha256 && b.result_id === target.result_id &&
      b.revision_hash === target.revision_hash);
    if (!binding || !isPositiveInt(target.label) || target.label > 0xffffffff ||
        !isStatus(row.x_status) || !isStatus(row.y_status) ||
        !isNullableFiniteNumber(row.x) || !isNullableFiniteNumber(row.y) ||
        (row.x_status === "value") !== (row.x !== null) ||
        (row.y_status === "value") !== (row.y !== null)) throw invalid();
    if (row.x !== null && row.y !== null) {
      const [x, y] = axes.map(a => a.domain);
      if (!x || !y || row.x < x[0] || row.x > x[1] || row.y < y[0] || row.y > y[1]) throw invalid();
    }
    const identity = { source_id: binding.source_id, source_sha256: binding.source_sha256,
      result_id: binding.result_id, revision_hash: binding.revision_hash, label: target.label };
    const key = observationRowKey(identity);
    if (seen.has(key)) throw invalid();
    seen.add(key);
    return { target: identity, x: row.x, y: row.y, x_status: row.x_status, y_status: row.y_status };
  });
  if (rows.filter(r => r.x !== null && r.y !== null).length !== Math.min(240, value.valid))
    throw invalid();
  return { axes, xHash, yHash, total: page.total, valid: value.valid, rows };
}
