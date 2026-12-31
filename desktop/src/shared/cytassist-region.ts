/**
 * Renderer-safe contracts and fail-closed validators for source-bound
 * CytAssist tissue-region selection and guarded count export (SPATIAL-07).
 *
 * Canonical filesystem paths never cross the main/renderer IPC boundary.
 */
import {
  CYTASSIST_CONTROL_CHARACTER as CONTROL_CHARACTER,
  CYTASSIST_MAX_ABS_COORDINATE,
  CYTASSIST_MAX_SPOTS_PER_SECTION,
  checkedCountRef,
  type CytAssistCountRef,
  exactKeys,
  isPlainRecord,
  requireBoundedCoordinate,
  requireHex32,
  requireHex64,
  requireNonNegativeInt,
  requirePositiveFinite,
  requirePositiveInt,
  requireSafeToken,
  requireSafeSectionId as requireSectionId,
} from "./cytassist";

export const CYTASSIST_MAX_REGION_VERTICES = 2048;
export const CYTASSIST_MAX_REGIONS_PER_SOURCE = 1000;
export const CYTASSIST_REGION_INCLUSION_RULE = "spot_center_inside_or_on_boundary" as const;

export interface CytAssistRegionsRequest {
  id: string;
}

export interface CytAssistRegionPoint {
  x: number;
  y: number;
}

export interface CytAssistRegionDescriptor {
  annotation_id: string;
  annotation_revision: number;
  kind: "rectangle" | "polygon";
  label: string;
  point_count: number;
  points: CytAssistRegionPoint[];
  area: number;
  length: number;
  unit: string;
  z: number;
  t: number;
  coordinate_space: "level0-pixel-edges";
  region_sha256: string;
}

export interface CytAssistSavedCount extends CytAssistCountRef {
  feature_id: string;
  symbol: string | null;
  label: string;
}

export interface CytAssistRegionsResponse {
  saved_counts?: CytAssistSavedCount[];
  id: string;
  source_id: string;
  source_sha256: string;
  annotation_revision: number;
  coordinate_space: "level0-pixel-edges";
  regions: CytAssistRegionDescriptor[];
}

export interface CytAssistRegionRequest {
  count_sha256?: string;
  id: string;
  feature_id: string;
  annotation_id: string;
  annotation_revision: number;
  region_sha256: string;
}

export interface CytAssistRegionSummary {
  position_count: number;
  selected_position_count: number;
  selected_in_tissue_count: number;
  positive_spots: number;
  zero_spots: number;
  selected_excluded_count: number;
  not_selected_count: number;
  not_selected_in_tissue_count: number;
  not_selected_excluded_count: number;
  total_umi: number;
}

export interface CytAssistRegionSpotRow {
  barcode: string;
  in_tissue: boolean;
  in_region: true;
  on_boundary: boolean;
  state: "measured" | "excluded";
  selection_state: "selected_measured" | "selected_excluded";
  array_row: number;
  array_col: number;
  fullres_col: number;
  fullres_row: number;
  x: number;
  y: number;
  umi: number | null;
}

export interface CytAssistRegionInterpretation {
  covered_positions: number;
  occupied_in_tissue_spots: number;
  excluded_off_tissue_positions: number;
  raw_feature_umi: number;
  region_library_umi: number;
  mean_umi_per_in_tissue_spot: number | null;
  compositional_per_10k_region: number | null;
  compositional_basis: string;
  calibrated_area_um2: null;
  area_density_umi_per_um2: null;
  area_density_basis: string;
}

export interface CytAssistRegionEvaluation {
  count_sha256?: string;
  id: string;
  library_id: string;
  section_id: string;
  sample_id: string;
  source_id: string;
  source_sha256: string;
  feature_id: string;
  symbol: string | null;
  state: "measured" | "missing_feature";
  inclusion_rule: typeof CYTASSIST_REGION_INCLUSION_RULE;
  coordinate_mapping: string;
  region: CytAssistRegionDescriptor;
  summary: CytAssistRegionSummary | null;
  interpretation?: CytAssistRegionInterpretation;
  rows: CytAssistRegionSpotRow[];
}

export interface CytAssistRegionExportRequest extends CytAssistRegionRequest {
  source_id: string;
  source_sha256: string;
}

export interface CytAssistRegionExportReceipt {
  schema: "loci.cytassist-region-export-receipt/v1";
  basename: string;
  sha256: string;
  content_sha256: string;
  section_id: string;
  library_id: string;
  feature_id: string;
  symbol: string | null;
  annotation_id: string;
  annotation_revision: number;
  region_sha256: string;
  selected_in_tissue_count: number;
  selected_excluded_count: number;
  total_umi: number;
}

function requireSafeBasename(value: unknown): string {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    value !== value.trim() ||
    value.length > 120 ||
    CONTROL_CHARACTER.test(value) ||
    value.includes("/") ||
    value.includes("\\") ||
    !value.toLowerCase().endsWith(".json")
  ) {
    throw new Error("The engine returned an invalid export filename.");
  }
  return value;
}

export function checkedCytAssistRegionsRequest(value: unknown): CytAssistRegionsRequest {
  if (!isPlainRecord(value) || !exactKeys(value, "id")) {
    throw new Error("Invalid CytAssist region list request.");
  }
  return { id: requireSectionId(value.id) };
}

export function checkedCytAssistRegionRequest(value: unknown): CytAssistRegionRequest {
  if (
    !isPlainRecord(value) ||
    !exactKeys(value, "annotation_id,annotation_revision," +
      ("count_sha256" in value ? "count_sha256," : "") + "feature_id,id,region_sha256")
  ) {
    throw new Error("Invalid CytAssist region query request.");
  }
  return {
    id: requireSectionId(value.id),
    ...("count_sha256" in value ? { count_sha256: requireHex64(value.count_sha256, "saved count SHA-256") } : {}),
    feature_id: requireSafeToken(value.feature_id, "feature ID"),
    annotation_id: requireHex32(value.annotation_id, "region annotation ID"),
    annotation_revision: requirePositiveInt(
      value.annotation_revision,
      "Choose a positive integer source annotation revision.",
    ),
    region_sha256: requireHex64(value.region_sha256, "region provenance SHA-256"),
  };
}

export function checkedCytAssistRegionExportRequest(
  value: unknown,
): CytAssistRegionExportRequest {
  if (!isPlainRecord(value)) {
    throw new Error("Provide only the verified section, feature, and region provenance.");
  }
  const { source_id, source_sha256, ...request } = value;
  return {
    ...checkedCytAssistRegionRequest(request),
    source_id: requireHex32(source_id, "registered H&E source ID"),
    source_sha256: requireHex64(source_sha256, "registered H&E source SHA-256"),
  };
}

export function checkedCytAssistRegionDescriptor(
  value: unknown,
  expectedRevision?: number,
): CytAssistRegionDescriptor {
  if (!isPlainRecord(value)) {
    throw new Error("The engine returned an invalid CytAssist region descriptor.");
  }
  const annotation_id = requireHex32(value.annotation_id, "region annotation ID");
  const annotation_revision = requirePositiveInt(
    value.annotation_revision,
    "The CytAssist region descriptor has an invalid annotation revision.",
  );
  if (expectedRevision !== undefined && annotation_revision !== expectedRevision) {
    throw new Error("The CytAssist region descriptor revision disagrees with its document.");
  }
  if (value.kind !== "rectangle" && value.kind !== "polygon") {
    throw new Error("The CytAssist region must be a rectangle or simple polygon.");
  }
  if (
    typeof value.label !== "string" ||
    value.label.length > 120 ||
    CONTROL_CHARACTER.test(value.label)
  ) {
    throw new Error("The CytAssist region descriptor has an invalid label.");
  }
  const minPoints = value.kind === "rectangle" ? 4 : 3;
  const point_count = requirePositiveInt(
    value.point_count,
    "The CytAssist region descriptor has an invalid vertex count.",
  );
  if (
    point_count < minPoints ||
    point_count > CYTASSIST_MAX_REGION_VERTICES ||
    (value.kind === "rectangle" && point_count !== 4) ||
    !Array.isArray(value.points) ||
    value.points.length !== point_count
  ) {
    throw new Error("The CytAssist region descriptor has an invalid polygon vertex array.");
  }
  const points = value.points.map((pt) => {
    if (!isPlainRecord(pt) || !exactKeys(pt, "x,y")) {
      throw new Error("The CytAssist region vertex is malformed.");
    }
    return {
      x: requireBoundedCoordinate(pt.x, "The CytAssist region vertex X coordinate is invalid."),
      y: requireBoundedCoordinate(pt.y, "The CytAssist region vertex Y coordinate is invalid."),
    };
  });
  const area = requirePositiveFinite(value.area, "The CytAssist region area must be positive.");
  const length = requirePositiveFinite(
    value.length,
    "The CytAssist region perimeter must be positive.",
  );
  const unit = requireSafeToken(value.unit, "region unit", 32);
  const z = requireNonNegativeInt(value.z, "The CytAssist region Z index is invalid.");
  const t = requireNonNegativeInt(value.t, "The CytAssist region T index is invalid.");
  if (z !== 0 || t !== 0 || value.coordinate_space !== "level0-pixel-edges") {
    throw new Error("The CytAssist region does not match the native 2D H&E coordinate plane.");
  }
  const region_sha256 = requireHex64(value.region_sha256, "region provenance SHA-256");
  return {
    annotation_id,
    annotation_revision,
    kind: value.kind,
    label: value.label,
    point_count,
    points,
    area,
    length,
    unit,
    z,
    t,
    coordinate_space: "level0-pixel-edges",
    region_sha256,
  };
}

export function checkedCytAssistRegionsResponse(
  value: unknown,
  expectedSectionId: string,
): CytAssistRegionsResponse {
  if (!isPlainRecord(value)) {
    throw new Error("The engine returned an invalid CytAssist region list.");
  }
  const id = requireSectionId(value.id);
  if (id !== expectedSectionId) {
    throw new Error("The CytAssist region list did not match the requested section.");
  }
  const source_id = requireHex32(value.source_id, "registered H&E source ID");
  const source_sha256 = requireHex64(value.source_sha256, "registered H&E source SHA-256");
  const annotation_revision = requireNonNegativeInt(
    value.annotation_revision,
    "The CytAssist region list has an invalid source annotation revision.",
  );
  if (value.coordinate_space !== "level0-pixel-edges" || !Array.isArray(value.regions)) {
    throw new Error("The engine returned an invalid CytAssist region list payload.");
  }
  if (
    value.regions.length > CYTASSIST_MAX_REGIONS_PER_SOURCE ||
    (annotation_revision === 0 && value.regions.length > 0)
  ) {
    throw new Error("The CytAssist region list count is inconsistent with its revision.");
  }
  const seen = new Set<string>();
  const regions = value.regions.map((item) => {
    const desc = checkedCytAssistRegionDescriptor(item, annotation_revision);
    if (seen.has(desc.annotation_id)) {
      throw new Error("The engine returned duplicate CytAssist region identifiers.");
    }
    seen.add(desc.annotation_id);
    return desc;
  });
  let saved_counts: CytAssistSavedCount[] | undefined;
  if ("saved_counts" in value) {
    if (!Array.isArray(value.saved_counts)) throw new Error("Invalid saved count list.");
    const hashes = new Set<string>();
    saved_counts = value.saved_counts.map((item) => {
      if (!isPlainRecord(item)) throw new Error("Invalid saved count.");
      const { feature_id, symbol, label, ...reference } = item;
      const ref = checkedCountRef(reference);
      if (hashes.has(ref.count_sha256) || typeof label !== "string" ||
          label.length > 120 || CONTROL_CHARACTER.test(label) ||
          (symbol !== null && (typeof symbol !== "string" || symbol.length > 256 || CONTROL_CHARACTER.test(symbol)))) {
        throw new Error("Invalid or duplicate saved count.");
      }
      hashes.add(ref.count_sha256);
      return { ...ref, feature_id: requireSafeToken(feature_id, "feature ID"), symbol, label };
    });
  }
  return {
    id,
    source_id,
    source_sha256,
    annotation_revision,
    coordinate_space: "level0-pixel-edges",
    regions,
    ...(saved_counts ? { saved_counts } : {}),
  };
}

function checkedRegionSpotRow(value: unknown): CytAssistRegionSpotRow {
  if (!isPlainRecord(value)) {
    throw new Error("The engine returned an invalid CytAssist region spot row.");
  }
  const barcode = requireSafeToken(value.barcode, "spot barcode", 64);
  if (typeof value.in_tissue !== "boolean" || value.in_region !== true || typeof value.on_boundary !== "boolean") {
    throw new Error("The CytAssist region spot row has invalid membership flags.");
  }
  const array_row = requireNonNegativeInt(value.array_row, "Invalid CytAssist spot array_row.");
  const array_col = requireNonNegativeInt(value.array_col, "Invalid CytAssist spot array_col.");
  const fullres_col = requireBoundedCoordinate(value.fullres_col, "Invalid CytAssist fullres_col.");
  const fullres_row = requireBoundedCoordinate(value.fullres_row, "Invalid CytAssist fullres_row.");
  if (!Number.isSafeInteger(fullres_col) || !Number.isSafeInteger(fullres_row)) {
    throw new Error("CytAssist full-resolution positions must be integers.");
  }
  const x = requireBoundedCoordinate(value.x, "Invalid CytAssist hires X coordinate.");
  const y = requireBoundedCoordinate(value.y, "Invalid CytAssist hires Y coordinate.");
  if (value.state === "measured") {
    if (
      !value.in_tissue ||
      value.selection_state !== "selected_measured" ||
      fullres_col < 0 ||
      fullres_row < 0 ||
      x < 0 ||
      y < 0
    ) {
      throw new Error("A measured CytAssist region spot must be in-tissue with non-negative coordinates.");
    }
    const umi = requireNonNegativeInt(
      value.umi,
      "A measured CytAssist region spot must carry an exact non-negative integer UMI.",
    );
    return {
      barcode,
      in_tissue: true,
      in_region: true,
      on_boundary: value.on_boundary,
      state: "measured",
      selection_state: "selected_measured",
      array_row,
      array_col,
      fullres_col,
      fullres_row,
      x,
      y,
      umi,
    };
  }
  if (
    value.state !== "excluded" ||
    value.in_tissue ||
    value.selection_state !== "selected_excluded" ||
    value.umi !== null
  ) {
    throw new Error("An excluded CytAssist region spot must not carry a numeric UMI.");
  }
  return {
    barcode,
    in_tissue: false,
    in_region: true,
    on_boundary: value.on_boundary,
    state: "excluded",
    selection_state: "selected_excluded",
    array_row,
    array_col,
    fullres_col,
    fullres_row,
    x,
    y,
    umi: null,
  };
}

export function checkedCytAssistRegionEvaluation(
  value: unknown,
  expected: CytAssistRegionRequest,
): CytAssistRegionEvaluation {
  if (!isPlainRecord(value)) {
    throw new Error("The engine returned an invalid CytAssist region response.");
  }
  const id = requireSectionId(value.id);
  if (id !== expected.id) {
    throw new Error("The CytAssist region response did not match the requested section.");
  }
  const library_id = requireSafeToken(value.library_id, "library ID");
  const section_id = requireSafeToken(value.section_id, "section ID");
  const sample_id = requireSafeToken(value.sample_id, "sample ID");
  const source_id = requireHex32(value.source_id, "registered H&E source ID");
  const source_sha256 = requireHex64(value.source_sha256, "registered H&E source SHA-256");
  const feature_id = requireSafeToken(value.feature_id, "feature ID");
  if (feature_id !== expected.feature_id) {
    throw new Error("The CytAssist region response did not match the requested feature ID.");
  }
  let symbol: string | null = null;
  if (value.symbol !== null && value.symbol !== undefined) {
    if (
      typeof value.symbol !== "string" ||
      value.symbol.length > 256 ||
      CONTROL_CHARACTER.test(value.symbol)
    ) {
      throw new Error("The CytAssist region response has an invalid gene symbol.");
    }
    symbol = value.symbol;
  }
  if (value.inclusion_rule !== CYTASSIST_REGION_INCLUSION_RULE) {
    throw new Error("The CytAssist region response has an unsupported inclusion rule.");
  }
  const coordinate_mapping = requireSafeToken(value.coordinate_mapping, "coordinate mapping", 128);
  const region = checkedCytAssistRegionDescriptor(value.region, expected.annotation_revision);
  if (region.annotation_id !== expected.annotation_id || region.region_sha256 !== expected.region_sha256) {
    throw new Error("The CytAssist region response did not match the requested annotation identity.");
  }
  const count_sha256 = "count_sha256" in value ? requireHex64(value.count_sha256, "count SHA-256") : undefined;
  if (expected.count_sha256 && (value.state !== "measured" || count_sha256 !== expected.count_sha256)) {
    throw new Error("The returned count differs from the saved count.");
  }
  if (value.state === "missing_feature") {
    if (
      count_sha256 || value.summary !== null ||
      !Array.isArray(value.rows) ||
      value.rows.length !== 0
    ) {
      throw new Error("A missing CytAssist feature cannot report region summaries or rows.");
    }
    return {
      id,
      library_id,
      section_id,
      sample_id,
      source_id,
      source_sha256,
      feature_id,
      symbol: null,
      state: "missing_feature",
      inclusion_rule: CYTASSIST_REGION_INCLUSION_RULE,
      coordinate_mapping,
      region,
      summary: null,
      rows: [],
    };
  }
  if (value.state !== "measured" || !isPlainRecord(value.summary) || !Array.isArray(value.rows)) {
    throw new Error("The engine returned an unsupported CytAssist region state.");
  }
  if (value.rows.length > CYTASSIST_MAX_SPOTS_PER_SECTION) {
    throw new Error("CytAssist region spot count exceeds the bounded display limit.");
  }
  const seenBarcodes = new Set<string>();
  const rows = value.rows.map((item) => {
    const parsed = checkedRegionSpotRow(item);
    if (seenBarcodes.has(parsed.barcode)) {
      throw new Error("Duplicate spot barcode in CytAssist region evaluation.");
    }
    seenBarcodes.add(parsed.barcode);
    return parsed;
  });

  const s = value.summary;
  const summary: CytAssistRegionSummary = {
    position_count: requireNonNegativeInt(s.position_count, "Invalid position_count."),
    selected_position_count: requireNonNegativeInt(
      s.selected_position_count,
      "Invalid selected_position_count.",
    ),
    selected_in_tissue_count: requireNonNegativeInt(
      s.selected_in_tissue_count,
      "Invalid selected_in_tissue_count.",
    ),
    positive_spots: requireNonNegativeInt(s.positive_spots, "Invalid positive_spots."),
    zero_spots: requireNonNegativeInt(s.zero_spots, "Invalid zero_spots."),
    selected_excluded_count: requireNonNegativeInt(
      s.selected_excluded_count,
      "Invalid selected_excluded_count.",
    ),
    not_selected_count: requireNonNegativeInt(s.not_selected_count, "Invalid not_selected_count."),
    not_selected_in_tissue_count: requireNonNegativeInt(
      s.not_selected_in_tissue_count,
      "Invalid not_selected_in_tissue_count.",
    ),
    not_selected_excluded_count: requireNonNegativeInt(
      s.not_selected_excluded_count,
      "Invalid not_selected_excluded_count.",
    ),
    total_umi: requireNonNegativeInt(s.total_umi, "Invalid total_umi."),
  };

  if (
    summary.selected_in_tissue_count !== summary.positive_spots + summary.zero_spots ||
    summary.selected_position_count !==
      summary.selected_in_tissue_count + summary.selected_excluded_count ||
    summary.not_selected_count !==
      summary.not_selected_in_tissue_count + summary.not_selected_excluded_count ||
    summary.position_count !== summary.selected_position_count + summary.not_selected_count ||
    rows.length !== summary.selected_position_count ||
    rows.filter((row) => row.umi === 0).length !== summary.zero_spots ||
    rows.filter((row) => row.umi === null).length !== summary.selected_excluded_count ||
    rows.reduce((total, row) => total + (row.umi ?? 0), 0) !== summary.total_umi
  ) {
    throw new Error("The CytAssist region summary counts are internally inconsistent.");
  }

  let interpretation: CytAssistRegionInterpretation | undefined;
  if (value.interpretation !== undefined) {
    const raw = value.interpretation;
    if (!isPlainRecord(raw)) {
      throw new Error("Invalid CytAssist region interpretation summary.");
    }
    const covered_positions = requireNonNegativeInt(raw.covered_positions, "Invalid covered_positions.");
    const occupied_in_tissue_spots = requireNonNegativeInt(
      raw.occupied_in_tissue_spots,
      "Invalid occupied_in_tissue_spots.",
    );
    const excluded_off_tissue_positions = requireNonNegativeInt(
      raw.excluded_off_tissue_positions,
      "Invalid excluded_off_tissue_positions.",
    );
    const raw_feature_umi = requireNonNegativeInt(raw.raw_feature_umi, "Invalid raw_feature_umi.");
    const region_library_umi = requireNonNegativeInt(raw.region_library_umi, "Invalid region_library_umi.");
    const mean = raw.mean_umi_per_in_tissue_spot;
    const per10k = raw.compositional_per_10k_region;
    if (
      covered_positions !== summary.selected_position_count ||
      occupied_in_tissue_spots !== summary.selected_in_tissue_count ||
      excluded_off_tissue_positions !== summary.selected_excluded_count ||
      raw_feature_umi !== summary.total_umi ||
      region_library_umi < raw_feature_umi ||
      (occupied_in_tissue_spots === 0 ? mean !== null : typeof mean !== "number" || !Number.isFinite(mean) || mean < 0) ||
      (region_library_umi === 0 ? per10k !== null : typeof per10k !== "number" || !Number.isFinite(per10k) || per10k < 0) ||
      raw.calibrated_area_um2 !== null ||
      raw.area_density_umi_per_um2 !== null ||
      typeof raw.compositional_basis !== "string" ||
      typeof raw.area_density_basis !== "string"
    ) {
      throw new Error("CytAssist region interpretation summary disagrees with verified counts.");
    }
    interpretation = {
      covered_positions,
      occupied_in_tissue_spots,
      excluded_off_tissue_positions,
      raw_feature_umi,
      region_library_umi,
      mean_umi_per_in_tissue_spot: mean as number | null,
      compositional_per_10k_region: per10k as number | null,
      compositional_basis: raw.compositional_basis,
      calibrated_area_um2: null,
      area_density_umi_per_um2: null,
      area_density_basis: raw.area_density_basis,
    };
  }

  return {
    id,
    library_id,
    section_id,
    sample_id,
    source_id,
    source_sha256,
    feature_id,
    symbol,
    state: "measured",
    ...(count_sha256 ? { count_sha256 } : {}),
    inclusion_rule: CYTASSIST_REGION_INCLUSION_RULE,
    coordinate_mapping,
    region,
    summary,
    ...(interpretation ? { interpretation } : {}),
    rows,
  };
}

export function checkedCytAssistRegionExportReceipt(
  value: unknown,
  expected: CytAssistRegionExportRequest,
): CytAssistRegionExportReceipt {
  if (!isPlainRecord(value) || value.schema !== "loci.cytassist-region-export-receipt/v1") {
    throw new Error("The engine returned an invalid CytAssist region export receipt.");
  }
  const basename = requireSafeBasename(value.basename);
  const sha256 = requireHex64(value.sha256, "exported file SHA-256");
  const content_sha256 = requireHex64(value.content_sha256, "export content SHA-256");
  const section_id = requireSafeToken(value.section_id, "section ID");
  const library_id = requireSafeToken(value.library_id, "library ID");
  const feature_id = requireSafeToken(value.feature_id, "feature ID");
  const annotation_id = requireHex32(value.annotation_id, "region annotation ID");
  const annotation_revision = requirePositiveInt(
    value.annotation_revision,
    "Invalid exported annotation revision.",
  );
  const region_sha256 = requireHex64(value.region_sha256, "exported region SHA-256");
  if (
    feature_id !== expected.feature_id ||
    annotation_id !== expected.annotation_id ||
    annotation_revision !== expected.annotation_revision ||
    region_sha256 !== expected.region_sha256
  ) {
    throw new Error("The CytAssist region export receipt disagreed with the requested bindings.");
  }
  let symbol: string | null = null;
  if (value.symbol !== null && value.symbol !== undefined) {
    if (
      typeof value.symbol !== "string" ||
      value.symbol.length > 256 ||
      CONTROL_CHARACTER.test(value.symbol)
    ) {
      throw new Error("Invalid exported gene symbol.");
    }
    symbol = value.symbol;
  }
  return {
    schema: "loci.cytassist-region-export-receipt/v1",
    basename,
    sha256,
    content_sha256,
    section_id,
    library_id,
    feature_id,
    symbol,
    annotation_id,
    annotation_revision,
    region_sha256,
    selected_in_tissue_count: requireNonNegativeInt(
      value.selected_in_tissue_count,
      "Invalid exported selected_in_tissue_count.",
    ),
    selected_excluded_count: requireNonNegativeInt(
      value.selected_excluded_count,
      "Invalid exported selected_excluded_count.",
    ),
    total_umi: requireNonNegativeInt(value.total_umi, "Invalid exported total_umi."),
  };
}
