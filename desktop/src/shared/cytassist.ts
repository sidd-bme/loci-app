/**
 * Renderer-safe contracts and fail-closed validators for the explicit
 * 10x CytAssist FFPE Space Ranger 2 spatial gene-expression workflow.
 *
 * Canonical filesystem paths never cross the main/renderer IPC boundary.
 */

export const CYTASSIST_CONTROL_CHARACTER = /[\u0000-\u001f\u007f]/u;
const CONTROL_CHARACTER = CYTASSIST_CONTROL_CHARACTER;
const HEX32 = /^[a-f0-9]{32}$/u;
const HEX64 = /^[a-f0-9]{64}$/u;
const SPACE_RANGER_2_VERSION = /^2\.\d+(?:\.\d+)?$/u;

export const CYTASSIST_MAX_SEARCH_LIMIT = 100;
export const CYTASSIST_MAX_GENE_PAGE_LIMIT = 1000;
export const CYTASSIST_MAX_SPOTS_PER_SECTION = 6000;
export const CYTASSIST_MAX_ABS_COORDINATE = 10_000_000;

export interface CytAssistReadScope {
  lane: "active" | "comparison";
  id: string;
}

export interface CytAssistImportRequest {
  source_id: string;
  source_sha256: string;
  library_id: string;
  section_id: string;
  sample_id: string;
  space_ranger_version: string;
}

export interface CytAssistSection {
  id: string;
  library_id: string;
  section_id: string;
  sample_id: string;
  space_ranger_version: string;
  source_id: string;
  source_sha256: string;
  input_sha256?: Readonly<Record<"histology" | "matrix" | "positions" | "scalefactors", string>>;
  in_tissue_count: number;
  position_count: number;
  feature_count: number;
  hires_scale: number;
  spot_diameter_hires_px: number;
  width: number;
  height: number;
}

export type CytAssistViewBinding = Pick<CytAssistSection, "id" | "source_id" | "source_sha256">;

export interface CytAssistCountRef {
  annotation_id: string;
  annotation_revision: number;
  region_sha256: string;
  count_sha256: string;
}

export interface CytAssistView {
  region?: CytAssistCountRef;
  active: CytAssistViewBinding;
  comparison: CytAssistViewBinding | null;
  feature_id: string;
  barcode: string | null;
  color_transform: "linear" | "log1p" | "per_10000";
  scale_scope: "section" | "shared";
  opacity: number;
  show_overlay: boolean;
  show_excluded: boolean;
}

export interface CytAssistViewDocument {
  revision: number;
  view: CytAssistView | null;
}

export interface CytAssistFeature {
  feature_id: string;
  symbol: string;
}

export interface CytAssistSpotRow {
  barcode: string;
  in_tissue: boolean;
  array_row?: number;
  array_col?: number;
  fullres_col: number;
  fullres_row: number;
  x: number;
  y: number;
  state: "measured" | "excluded";
  umi: number | null;
  library_umi?: number | null;
}

export interface CytAssistGeneSummary {
  positive_spots: number;
  zero_spots: number;
  total_umi: number;
}

export interface CytAssistGenePage {
  state: "measured" | "missing_feature";
  feature_id: string;
  symbol: string | null;
  rows: CytAssistSpotRow[];
  total: number;
  next_offset: number | null;
  summary: CytAssistGeneSummary | null;
}

export type CytAssistLookupState =
  | "measured"
  | "excluded"
  | "missing_observation"
  | "missing_feature";

export interface CytAssistSpotLookup {
  state: CytAssistLookupState;
  umi: number | null;
  library_umi?: number | null;
  barcode?: string;
  in_tissue?: boolean;
  array_row?: number;
  array_col?: number;
  fullres_col?: number;
  fullres_row?: number;
  x?: number;
  y?: number;
  feature_id?: string;
  symbol?: string | null;
}

export interface CytAssistSearchRequest {
  id: string;
  query: string;
  limit: number;
}

export interface CytAssistGeneRequest {
  id: string;
  feature_id: string;
  offset: number;
  limit: number;
}

export interface CytAssistLookupRequest {
  id: string;
  feature_id: string;
  barcode: string;
}

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

export function exactKeys(value: Record<string, unknown>, sortedKeys: string): boolean {
  return Object.keys(value).sort().join(",") === sortedKeys;
}

export function requireHex32(value: unknown, label: string): string {
  if (typeof value !== "string" || !HEX32.test(value)) {
    throw new Error(`Choose a valid ${label}.`);
  }
  return value;
}

export function requireHex64(value: unknown, label: string): string {
  if (typeof value !== "string" || !HEX64.test(value)) {
    throw new Error(`Invalid ${label}.`);
  }
  return value;
}

function viewBinding(value: unknown): CytAssistViewBinding {
  if (
    !isPlainRecord(value) || !exactKeys(value, "id,source_id,source_sha256") ||
    typeof value.id !== "string" || !HEX32.test(value.id) ||
    typeof value.source_id !== "string" || !HEX32.test(value.source_id) ||
    typeof value.source_sha256 !== "string" || !HEX64.test(value.source_sha256)
  ) throw new Error("Choose a registered spatial section and its exact histology image.");
  return { id: value.id, source_id: value.source_id, source_sha256: value.source_sha256 };
}

export function checkedCountRef(value: unknown): CytAssistCountRef {
  if (!isPlainRecord(value) || !exactKeys(value, "annotation_id,annotation_revision,count_sha256,region_sha256")) {
    throw new Error("Invalid saved region count.");
  }
  return {
    annotation_id: requireHex32(value.annotation_id, "region annotation ID"),
    annotation_revision: requirePositiveInt(value.annotation_revision, "Invalid region revision."),
    region_sha256: requireHex64(value.region_sha256, "region provenance SHA-256"),
    count_sha256: requireHex64(value.count_sha256, "saved count SHA-256"),
  };
}

export function checkedCytAssistView(value: unknown): CytAssistView {
  if (!isPlainRecord(value) || !exactKeys(value,
    "active,barcode,color_transform,comparison,feature_id,opacity," +
    ("region" in value ? "region," : "") + "scale_scope,show_excluded,show_overlay",
  )) throw new Error("Invalid saved spatial view.");
  const active = viewBinding(value.active);
  const comparison = value.comparison === null ? null : viewBinding(value.comparison);
  const feature_id = requireSafeToken(value.feature_id, "feature ID");
  const barcode = value.barcode === null ? null : requireSafeToken(value.barcode, "spot barcode", 64);
  if (feature_id !== value.feature_id || barcode !== value.barcode ||
    comparison?.id === active.id || (value.scale_scope === "shared" && !comparison) ||
    (value.color_transform !== "linear" && value.color_transform !== "log1p" && value.color_transform !== "per_10000") ||
    (value.scale_scope !== "shared" && value.scale_scope !== "section") ||
    typeof value.opacity !== "number" || !Number.isFinite(value.opacity) || value.opacity < 0 || value.opacity > 1 ||
    typeof value.show_overlay !== "boolean" || typeof value.show_excluded !== "boolean"
  ) throw new Error("Invalid saved spatial view selection or display settings.");
  return {
    ...("region" in value ? { region: checkedCountRef(value.region) } : {}),
    active, comparison, feature_id, barcode, color_transform: value.color_transform,
    scale_scope: value.scale_scope, opacity: value.opacity,
    show_overlay: value.show_overlay, show_excluded: value.show_excluded,
  };
}

export function checkedCytAssistViewSave(value: unknown): { expected_revision: number; view: CytAssistView } {
  if (!isPlainRecord(value) || !exactKeys(value, "expected_revision,view")) throw new Error("Invalid spatial view save request.");
  return {
    expected_revision: requireNonNegativeInt(value.expected_revision, "Invalid spatial view revision."),
    view: checkedCytAssistView(value.view),
  };
}

export function checkedCytAssistViewDocument(value: unknown): CytAssistViewDocument {
  if (!isPlainRecord(value) || !exactKeys(value, "revision,view")) throw new Error("Invalid spatial view document.");
  const revision = requireNonNegativeInt(value.revision, "Invalid spatial view revision.");
  if ((revision === 0) !== (value.view === null)) throw new Error("Spatial view and revision disagree.");
  return { revision, view: value.view === null ? null : checkedCytAssistView(value.view) };
}

export function checkCytAssistQueryIdentity(
  value: unknown, request: CytAssistGeneRequest | CytAssistLookupRequest,
): void {
  if (!isPlainRecord(value) || value.id !== request.id || value.feature_id !== request.feature_id ||
    ("barcode" in request && (value.state === "measured" || value.state === "excluded") &&
      value.barcode !== request.barcode)) {
    throw new Error("The spatial response belongs to a different section, feature or spot.");
  }
}

function requireSafeLabel(value: unknown, fieldLabel: string, maxLength = 128): string {
  if (typeof value !== "string") {
    throw new Error(`Enter a valid ${fieldLabel}.`);
  }
  const trimmed = value.trim();
  if (
    !trimmed ||
    trimmed.length > maxLength ||
    CONTROL_CHARACTER.test(trimmed) ||
    trimmed.includes("/") ||
    trimmed.includes("\\") ||
    trimmed.includes("..")
  ) {
    throw new Error(`Enter a valid ${fieldLabel} without path separators or control characters.`);
  }
  return trimmed;
}

export function requireSafeSectionId(value: unknown): string {
  if (typeof value !== "string") {
    throw new Error("Choose a valid CytAssist section identifier.");
  }
  const trimmed = value.trim();
  if (
    !trimmed ||
    trimmed !== value ||
    trimmed.length > 128 ||
    CONTROL_CHARACTER.test(trimmed) ||
    trimmed.includes("/") ||
    trimmed.includes("\\") ||
    trimmed.includes("..")
  ) {
    throw new Error("Choose a valid CytAssist section identifier.");
  }
  return trimmed;
}

export function requireSafeToken(value: unknown, fieldLabel: string, maxLength = 128): string {
  if (typeof value !== "string") {
    throw new Error(`Enter a valid ${fieldLabel}.`);
  }
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > maxLength || CONTROL_CHARACTER.test(trimmed)) {
    throw new Error(`Enter a valid ${fieldLabel}.`);
  }
  return trimmed;
}

export function requireNonNegativeInt(value: unknown, message: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(message);
  }
  return value;
}

export function requirePositiveInt(value: unknown, message: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    throw new Error(message);
  }
  return value;
}

export function requirePositiveFinite(value: unknown, message: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new Error(message);
  }
  return value;
}

export function requireBoundedCoordinate(value: unknown, message: string): number {
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    Math.abs(value) > CYTASSIST_MAX_ABS_COORDINATE
  ) {
    throw new Error(message);
  }
  return value;
}

export function assertCytAssistMeasuredInFrame(
  row: Pick<CytAssistSpotRow, "state" | "in_tissue" | "fullres_col" | "fullres_row" | "x" | "y">,
  width: number,
  height: number,
): void {
  if (row.state !== "measured") return;
  if (!row.in_tissue) {
    throw new Error("A measured CytAssist spot must be marked in-tissue.");
  }
  if (
    row.fullres_col < 0 ||
    row.fullres_row < 0 ||
    row.x < 0 ||
    row.y < 0 ||
    row.x >= width ||
    row.y >= height
  ) {
    throw new Error("A measured CytAssist spot lies outside the native hires image frame.");
  }
}

export function checkedCytAssistImportRequest(value: unknown): CytAssistImportRequest {
  if (
    !isPlainRecord(value) ||
    !exactKeys(
      value,
      "library_id,sample_id,section_id,source_id,source_sha256,space_ranger_version",
    )
  ) {
    throw new Error("Provide only the image identity and CytAssist section labels.");
  }
  if (typeof value.source_id !== "string" || !HEX32.test(value.source_id)) {
    throw new Error("Choose an exact registered hires H&E PNG image.");
  }
  if (typeof value.source_sha256 !== "string" || !HEX64.test(value.source_sha256)) {
    throw new Error("Choose an exact registered hires H&E PNG image.");
  }
  const spaceRangerVersion = typeof value.space_ranger_version === "string"
    ? value.space_ranger_version.trim()
    : "";
  if (!SPACE_RANGER_2_VERSION.test(spaceRangerVersion)) {
    throw new Error(
      "Only explicit 10x CytAssist FFPE Space Ranger 2.x versions (for example 2.0.0 or 2.1.0) are supported.",
    );
  }
  return {
    source_id: value.source_id,
    source_sha256: value.source_sha256,
    library_id: requireSafeLabel(value.library_id, "library ID"),
    section_id: requireSafeLabel(value.section_id, "section ID"),
    sample_id: requireSafeLabel(value.sample_id, "sample ID"),
    space_ranger_version: spaceRangerVersion,
  };
}

export function checkedCytAssistSearchRequest(value: unknown): CytAssistSearchRequest {
  if (!isPlainRecord(value) || !exactKeys(value, "id,limit,query")) {
    throw new Error("Invalid CytAssist feature search request.");
  }
  const id = requireSafeSectionId(value.id);
  if (
    typeof value.query !== "string" ||
    value.query.length > 128 ||
    CONTROL_CHARACTER.test(value.query)
  ) {
    throw new Error("Enter a valid feature ID or gene symbol query.");
  }
  const limit = requirePositiveInt(
    value.limit,
    `Choose a feature search limit between 1 and ${CYTASSIST_MAX_SEARCH_LIMIT}.`,
  );
  if (limit > CYTASSIST_MAX_SEARCH_LIMIT) {
    throw new Error(`Choose a feature search limit between 1 and ${CYTASSIST_MAX_SEARCH_LIMIT}.`);
  }
  return { id, query: value.query.trim(), limit };
}

export function checkedCytAssistGeneRequest(value: unknown): CytAssistGeneRequest {
  if (!isPlainRecord(value) || !exactKeys(value, "feature_id,id,limit,offset")) {
    throw new Error("Invalid CytAssist gene request.");
  }
  const id = requireSafeSectionId(value.id);
  const feature_id = requireSafeToken(value.feature_id, "feature ID");
  const offset = requireNonNegativeInt(value.offset, "CytAssist page offset must be a non-negative integer.");
  const limit = requirePositiveInt(
    value.limit,
    `CytAssist page limit must be between 1 and ${CYTASSIST_MAX_GENE_PAGE_LIMIT}.`,
  );
  if (limit > CYTASSIST_MAX_GENE_PAGE_LIMIT) {
    throw new Error(`CytAssist page limit must be between 1 and ${CYTASSIST_MAX_GENE_PAGE_LIMIT}.`);
  }
  return { id, feature_id, offset, limit };
}

export function checkedCytAssistLookupRequest(value: unknown): CytAssistLookupRequest {
  if (!isPlainRecord(value) || !exactKeys(value, "barcode,feature_id,id")) {
    throw new Error("Invalid CytAssist spot lookup request.");
  }
  return {
    id: requireSafeSectionId(value.id),
    feature_id: requireSafeToken(value.feature_id, "feature ID"),
    barcode: requireSafeToken(value.barcode, "spot barcode"),
  };
}

export function checkedCytAssistSection(value: unknown): CytAssistSection {
  if (!isPlainRecord(value)) {
    throw new Error("The engine returned an invalid CytAssist section record.");
  }
  const id = requireSafeSectionId(value.id);
  const library_id = requireSafeToken(value.library_id, "library ID");
  const section_id = requireSafeToken(value.section_id, "section ID");
  const sample_id = requireSafeToken(value.sample_id, "sample ID");
  const space_ranger_version = requireSafeToken(value.space_ranger_version, "Space Ranger version");
  if (!SPACE_RANGER_2_VERSION.test(space_ranger_version)) {
    throw new Error("The CytAssist section record has an unsupported Space Ranger version.");
  }
  if (typeof value.source_id !== "string" || !HEX32.test(value.source_id)) {
    throw new Error("The CytAssist section record has an invalid source identity.");
  }
  if (typeof value.source_sha256 !== "string" || !HEX64.test(value.source_sha256)) {
    throw new Error("The CytAssist section record has an invalid source fingerprint.");
  }
  const in_tissue_count = requireNonNegativeInt(
    value.in_tissue_count,
    "The CytAssist section record has an invalid in-tissue spot count.",
  );
  const position_count = requireNonNegativeInt(
    value.position_count,
    "The CytAssist section record has an invalid total position count.",
  );
  if (in_tissue_count > position_count) {
    throw new Error("The CytAssist section in-tissue count exceeds total positions.");
  }
  const feature_count = requireNonNegativeInt(
    value.feature_count,
    "The CytAssist section record has an invalid feature count.",
  );
  const hires_scale = requirePositiveFinite(
    value.hires_scale,
    "The CytAssist section record has an invalid hires scale factor.",
  );
  const spot_diameter_hires_px = requirePositiveFinite(
    value.spot_diameter_hires_px,
    "The CytAssist section record has an invalid hires spot diameter.",
  );
  const width = requirePositiveInt(
    value.width,
    "The CytAssist section record has an invalid image width.",
  );
  const height = requirePositiveInt(
    value.height,
    "The CytAssist section record has an invalid image height.",
  );
  let input_sha256: CytAssistSection["input_sha256"];
  if (value.input_sha256 !== undefined) {
    const hashes = value.input_sha256;
    if (!isPlainRecord(hashes) || hashes.histology !== value.source_sha256 ||
        typeof hashes.matrix !== "string" || !HEX64.test(hashes.matrix) ||
        typeof hashes.positions !== "string" || !HEX64.test(hashes.positions) ||
        typeof hashes.scalefactors !== "string" || !HEX64.test(hashes.scalefactors)) {
      throw new Error("The CytAssist section record has invalid input fingerprints.");
    }
    input_sha256 = {
      histology: value.source_sha256, matrix: hashes.matrix,
      positions: hashes.positions, scalefactors: hashes.scalefactors,
    };
  }

  // Project strictly to allowlisted renderer-safe fields; never forward paths.
  return {
    id,
    library_id,
    section_id,
    sample_id,
    space_ranger_version,
    source_id: value.source_id,
    source_sha256: value.source_sha256,
    ...(input_sha256 && { input_sha256 }),
    in_tissue_count,
    position_count,
    feature_count,
    hires_scale,
    spot_diameter_hires_px,
    width,
    height,
  };
}

export function checkedCytAssistSections(value: unknown): CytAssistSection[] {
  const list = isPlainRecord(value) && Array.isArray(value.sections)
    ? value.sections
    : Array.isArray(value)
      ? value
      : null;
  if (!list) {
    throw new Error("The engine returned an invalid CytAssist section list.");
  }
  const seen = new Set<string>();
  return list.map((item) => {
    const section = checkedCytAssistSection(item);
    if (seen.has(section.id)) {
      throw new Error("The engine returned duplicate CytAssist section identifiers.");
    }
    seen.add(section.id);
    return section;
  });
}

export function checkedCytAssistFeatures(value: unknown): CytAssistFeature[] {
  const list = isPlainRecord(value) && Array.isArray(value.features) ? value.features : null;
  if (!list || list.length > CYTASSIST_MAX_SEARCH_LIMIT) {
    throw new Error("The engine returned an invalid CytAssist feature search response.");
  }
  const seen = new Set<string>();
  return list.map((item) => {
    if (!isPlainRecord(item)) {
      throw new Error("The engine returned an invalid CytAssist feature record.");
    }
    const feature_id = requireSafeToken(item.feature_id, "feature ID");
    if (seen.has(feature_id)) {
      throw new Error("The engine returned duplicate CytAssist feature identifiers.");
    }
    seen.add(feature_id);
    const rawSymbol = item.symbol;
    if (typeof rawSymbol !== "string" || rawSymbol.length > 256 || CONTROL_CHARACTER.test(rawSymbol)) {
      throw new Error("The engine returned an invalid CytAssist gene symbol.");
    }
    return { feature_id, symbol: rawSymbol };
  });
}

function checkedLibraryTotal(value: unknown, umi: number | null) {
  if (value === undefined) return {};
  if (umi === null && value === null) return { library_umi: null };
  const total = requireNonNegativeInt(value, "Invalid spot Gene Expression library size.");
  if (umi === null || total < umi || total > 32768 * 0xffffffff) {
    throw new Error("The spot library size conflicts with its raw UMI count.");
  }
  return { library_umi: total };
}

function checkedCytAssistSpotRow(value: unknown): CytAssistSpotRow {
  if (!isPlainRecord(value)) {
    throw new Error("The engine returned an invalid CytAssist spot row.");
  }
  const barcode = requireSafeToken(value.barcode, "spot barcode");
  if (typeof value.in_tissue !== "boolean") {
    throw new Error("The CytAssist spot row has an invalid tissue-membership flag.");
  }
  const fullres_col = requireBoundedCoordinate(value.fullres_col, "The CytAssist spot row has an invalid full-resolution column.");
  const fullres_row = requireBoundedCoordinate(value.fullres_row, "The CytAssist spot row has an invalid full-resolution row.");
  const x = requireBoundedCoordinate(value.x, "The CytAssist spot row has an invalid hires X coordinate.");
  const y = requireBoundedCoordinate(value.y, "The CytAssist spot row has an invalid hires Y coordinate.");
  if (value.state !== "measured" && value.state !== "excluded") {
    throw new Error("The CytAssist spot row has an unsupported measurement state.");
  }
  let array_row: number | undefined;
  if (value.array_row !== undefined && value.array_row !== null) {
    array_row = requireNonNegativeInt(value.array_row, "The CytAssist spot array_row must be a non-negative integer.");
  }
  let array_col: number | undefined;
  if (value.array_col !== undefined && value.array_col !== null) {
    array_col = requireNonNegativeInt(value.array_col, "The CytAssist spot array_col must be a non-negative integer.");
  }
  let umi: number | null;
  if (value.state === "measured") {
    if (!value.in_tissue || fullres_col < 0 || fullres_row < 0 || x < 0 || y < 0) {
      throw new Error("A measured CytAssist spot must have non-negative coordinates inside the native frame.");
    }
    umi = requireNonNegativeInt(value.umi, "A measured CytAssist spot must carry an exact non-negative integer UMI count.");
  } else {
    if (value.umi !== null) {
      throw new Error("An excluded CytAssist spot must not carry a numeric UMI count.");
    }
    umi = null;
  }
  return {
    barcode,
    in_tissue: value.in_tissue,
    ...(array_row === undefined ? {} : { array_row }),
    ...(array_col === undefined ? {} : { array_col }),
    fullres_col,
    fullres_row,
    x,
    y,
    state: value.state,
    umi,
    ...checkedLibraryTotal(value.library_umi, umi),
  };
}

export function checkedCytAssistGenePage(
  value: unknown,
  expectedFeatureId: string,
  requestedLimit: number,
): CytAssistGenePage {
  if (!isPlainRecord(value)) {
    throw new Error("The engine returned an invalid CytAssist gene response.");
  }
  if (value.state !== "measured" && value.state !== "missing_feature") {
    throw new Error("The engine returned an unsupported CytAssist gene state.");
  }
  const feature_id = requireSafeToken(value.feature_id, "feature ID");
  if (feature_id !== expectedFeatureId) {
    throw new Error("The CytAssist gene response did not match the requested feature ID.");
  }
  const rawSymbol = value.symbol;
  let symbol: string | null;
  if (rawSymbol === null || rawSymbol === undefined) {
    symbol = null;
  } else if (typeof rawSymbol === "string" && rawSymbol.length <= 256 && !CONTROL_CHARACTER.test(rawSymbol)) {
    symbol = rawSymbol;
  } else {
    throw new Error("The engine returned an invalid CytAssist gene symbol.");
  }
  if (!Array.isArray(value.rows) || value.rows.length > requestedLimit) {
    throw new Error("The CytAssist gene response exceeded its bounded page size.");
  }
  const rows = value.rows.map(checkedCytAssistSpotRow);
  const total = requireNonNegativeInt(value.total, "The CytAssist gene response has an invalid total row count.");
  if (total > CYTASSIST_MAX_SPOTS_PER_SECTION) {
    throw new Error("CytAssist section spot count exceeds the bounded display limit.");
  }
  let next_offset: number | null;
  if (value.next_offset === null || value.next_offset === undefined) {
    next_offset = null;
  } else {
    next_offset = requireNonNegativeInt(value.next_offset, "The CytAssist gene response has an invalid next page offset.");
  }

  let summary: CytAssistGeneSummary | null = null;
  if (value.state === "measured") {
    if (!isPlainRecord(value.summary)) {
      throw new Error("A measured CytAssist gene response must include an exact count summary.");
    }
    const positive_spots = requireNonNegativeInt(
      value.summary.positive_spots,
      "The CytAssist summary positive spot count is invalid.",
    );
    const zero_spots = requireNonNegativeInt(
      value.summary.zero_spots,
      "The CytAssist summary zero spot count is invalid.",
    );
    const total_umi = requireNonNegativeInt(
      value.summary.total_umi,
      "The CytAssist summary total UMI count is invalid.",
    );
    summary = { positive_spots, zero_spots, total_umi };
  } else if (value.summary !== null && value.summary !== undefined) {
    throw new Error("A missing CytAssist feature must not report measured UMI summaries.");
  }

  return {
    state: value.state,
    feature_id,
    symbol,
    rows,
    total,
    next_offset,
    summary,
  };
}

export function checkedCytAssistSpotLookup(value: unknown): CytAssistSpotLookup {
  if (!isPlainRecord(value)) {
    throw new Error("The engine returned an invalid CytAssist spot lookup.");
  }
  const state = value.state;
  if (
    state !== "measured" &&
    state !== "excluded" &&
    state !== "missing_observation" &&
    state !== "missing_feature"
  ) {
    throw new Error("The engine returned an unsupported CytAssist spot lookup state.");
  }
  let umi: number | null;
  if (state === "measured") {
    umi = requireNonNegativeInt(
      value.umi,
      "A measured CytAssist spot lookup must carry an exact non-negative integer UMI count.",
    );
  } else {
    if (value.umi !== null) {
      throw new Error("A non-measured CytAssist spot lookup must not carry a numeric UMI count.");
    }
    umi = null;
  }

  const result: CytAssistSpotLookup = { state, umi, ...checkedLibraryTotal(value.library_umi, umi) };
  if (value.barcode !== undefined && value.barcode !== null) {
    result.barcode = requireSafeToken(value.barcode, "spot barcode");
  }
  if (value.in_tissue !== undefined && value.in_tissue !== null) {
    if (typeof value.in_tissue !== "boolean") {
      throw new Error("The CytAssist spot lookup has an invalid tissue-membership flag.");
    }
    result.in_tissue = value.in_tissue;
  }
  if (value.array_row !== undefined && value.array_row !== null) {
    result.array_row = requireNonNegativeInt(value.array_row, "The CytAssist spot lookup array_row must be a non-negative integer.");
  }
  if (value.array_col !== undefined && value.array_col !== null) {
    result.array_col = requireNonNegativeInt(value.array_col, "The CytAssist spot lookup array_col must be a non-negative integer.");
  }
  if (value.fullres_col !== undefined && value.fullres_col !== null) {
    result.fullres_col = requireBoundedCoordinate(value.fullres_col, "The CytAssist spot lookup has an invalid full-resolution column.");
  }
  if (value.fullres_row !== undefined && value.fullres_row !== null) {
    result.fullres_row = requireBoundedCoordinate(value.fullres_row, "The CytAssist spot lookup has an invalid full-resolution row.");
  }
  if (value.x !== undefined && value.x !== null) {
    result.x = requireBoundedCoordinate(value.x, "The CytAssist spot lookup has an invalid hires X coordinate.");
  }
  if (value.y !== undefined && value.y !== null) {
    result.y = requireBoundedCoordinate(value.y, "The CytAssist spot lookup has an invalid hires Y coordinate.");
  }
  if (state === "measured") {
    if (
      result.in_tissue === false ||
      (result.fullres_col !== undefined && result.fullres_col < 0) ||
      (result.fullres_row !== undefined && result.fullres_row < 0) ||
      (result.x !== undefined && result.x < 0) ||
      (result.y !== undefined && result.y < 0)
    ) {
      throw new Error("A measured CytAssist spot lookup must have non-negative coordinates inside the native frame.");
    }
  }
  if (value.feature_id !== undefined && value.feature_id !== null) {
    result.feature_id = requireSafeToken(value.feature_id, "feature ID");
  }
  if (value.symbol !== undefined) {
    if (value.symbol === null) {
      result.symbol = null;
    } else if (typeof value.symbol === "string" && value.symbol.length <= 256 && !CONTROL_CHARACTER.test(value.symbol)) {
      result.symbol = value.symbol;
    } else {
      throw new Error("The CytAssist spot lookup has an invalid gene symbol.");
    }
  }
  return result;
}

export * from "./cytassist-region";
