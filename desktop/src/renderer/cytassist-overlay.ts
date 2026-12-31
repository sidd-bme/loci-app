import type {
  CytAssistCountRef,
  CytAssistGenePage,
  CytAssistGeneRequest,
  CytAssistSection,
  CytAssistSpotRow,
  CytAssistView,
} from "../shared/cytassist";
import {
  assertCytAssistMeasuredInFrame,
  CYTASSIST_MAX_GENE_PAGE_LIMIT,
  CYTASSIST_MAX_SPOTS_PER_SECTION,
  checkedCytAssistGenePage,
} from "../shared/cytassist";
import type { ResearchSource } from "../shared/research-contracts";
import { imageExtent } from "./viewer-camera";

export type CytAssistColorTransform = CytAssistView["color_transform"];
export type CytAssistScaleScope = "section" | "shared";

export interface ViewportSpotItem {
  barcode: string;
  x: number;
  y: number;
  fullres_col: number;
  fullres_row: number;
  in_tissue: boolean;
  state: "measured" | "excluded";
  umi: number | null;
  fillColor: string;
  strokeColor: string;
  inRegion?: boolean;
  onRegionBoundary?: boolean;
  change?: "entered" | "left";
}

type Boundary = ReadonlyArray<{ x: number; y: number }>;

export interface CytAssistActiveRegionOverlay {
  countRef?: CytAssistCountRef;
  boundary?: Boundary;
  comparison?: { id: string; points: Boundary; hash: string; entered: ReadonlySet<string>; left: ReadonlySet<string> };
  studyScope: string;
  sectionRecordId: string;
  sourceId: string;
  sourceSha256: string;
  featureId: string;
  annotationId: string;
  annotationRevision: number;
  regionSha256: string;
  selectedBarcodes: ReadonlySet<string>;
  boundaryBarcodes: ReadonlySet<string>;
}

export interface ViewportSpotOverlay {
  revealSelection?: object;
  key: string;
  sectionRecordId: string;
  sectionId: string;
  libraryId: string;
  featureId: string;
  sourceId: string;
  sourceSha256: string;
  width: number;
  height: number;
  spotDiameterHiresPx: number;
  opacity: number;
  spots: ViewportSpotItem[];
  selectedBarcode: string | null;
  regionAnnotationId?: string | null;
  regionRevision?: number | null;
  regionSelectedCount?: number;
  regionBoundary?: Boundary;
  comparisonBoundary?: Boundary;
  comparisonAnnotationId?: string;
}

export interface LoadedCytAssistGene {
  studyScope: string;
  sectionRecordId: string;
  sourceId: string;
  sourceSha256: string;
  inputSha256?: CytAssistSection["input_sha256"];
  feature_id: string;
  symbol: string | null;
  state: "measured" | "missing_feature";
  rows: CytAssistSpotRow[];
  total: number;
  summary: CytAssistGenePage["summary"];
  maxUmi: number;
}

export interface CytAssistScaleInfo {
  scope: CytAssistScaleScope;
  transform: CytAssistColorTransform;
  maxValue: number;
  label: string;
  sharedAvailable: boolean;
}

// Perceptually uniform Viridis stops (display encoding only; never modifies raw UMI).
const VIRIDIS_STOPS: ReadonlyArray<readonly [number, number, number]> = [
  [68, 1, 84],
  [59, 82, 139],
  [33, 145, 140],
  [94, 201, 98],
  [253, 231, 37],
];

export const CYTASSIST_ZERO_FILL = "rgba(44, 54, 66, 0.30)";
export const CYTASSIST_ZERO_STROKE = "#94a3b8";
export const CYTASSIST_EXCLUDED_STROKE = "rgba(182, 178, 168, 0.72)";
export const CYTASSIST_POSITIVE_STROKE = "rgba(15, 20, 24, 0.55)";

export function isCytAssistEligibleSource(source: ResearchSource | null): {
  eligible: boolean;
  reason: string | null;
} {
  if (!source) {
    return {
      eligible: false,
      reason: "Open a registered native hires H&E PNG image first.",
    };
  }
  if (source.locator_state === "relink-required") {
    return {
      eligible: false,
      reason: "This image requires relinking before CytAssist spatial data can be bound to it.",
    };
  }
  if (source.source_kind !== undefined && source.source_kind !== "native") {
    return {
      eligible: false,
      reason: "10x CytAssist FFPE Space Ranger 2 import requires a normal registered native hires H&E PNG source.",
    };
  }
  const format = source.metadata.format?.trim().toUpperCase();
  if (format !== "PNG") {
    return {
      eligible: false,
      reason: `Active image format is ${source.metadata.format ?? "unknown"}. Open a native hires H&E PNG image to register a CytAssist section.`,
    };
  }
  const extent = imageExtent(source);
  if (extent.width <= 0 || extent.height <= 0) {
    return {
      eligible: false,
      reason: "The active PNG image has invalid dimensions.",
    };
  }
  return { eligible: true, reason: null };
}

export function sectionMatchesSource(
  section: CytAssistSection,
  source: ResearchSource | null,
): boolean {
  if (!source || source.locator_state === "relink-required") return false;
  const extent = imageExtent(source);
  return (
    section.source_id === source.id &&
    section.source_sha256 === source.sha256 &&
    section.width === extent.width &&
    section.height === extent.height
  );
}

export function cytAssistDisplayColor(
  umi: number,
  scaleMax: number,
  transform: CytAssistColorTransform,
): string {
  if (!Number.isFinite(umi) || umi <= 0) {
    return CYTASSIST_ZERO_FILL;
  }
  const denom = scaleMax > 0
    ? (transform === "log1p" ? Math.log1p(scaleMax) : scaleMax)
    : 1;
  const num = transform === "log1p" ? Math.log1p(umi) : umi;
  const t = Math.max(0, Math.min(1, denom > 0 ? num / denom : 1));
  const scaled = t * (VIRIDIS_STOPS.length - 1);
  const index = Math.min(VIRIDIS_STOPS.length - 2, Math.floor(scaled));
  const fraction = scaled - index;
  const a = VIRIDIS_STOPS[index];
  const b = VIRIDIS_STOPS[index + 1];
  const r = Math.round(a[0] + (b[0] - a[0]) * fraction);
  const g = Math.round(a[1] + (b[1] - a[1]) * fraction);
  const bl = Math.round(a[2] + (b[2] - a[2]) * fraction);
  return `rgb(${r}, ${g}, ${bl})`;
}

export const NORMALIZED_UNIT = "UMI per 10,000 spot GEX UMIs";
export const NORMALIZATION_NOTE = "Descriptive share of the spot’s filtered Gene Expression (GEX) library. Library size can vary with tissue structure.";
type SpotCount = Pick<CytAssistSpotRow, "umi" | "library_umi">;

export function perTenThousand(spot: SpotCount): number | null {
  return spot.umi !== null && spot.library_umi ? 10000 * spot.umi / spot.library_umi : null;
}

export function formatDisplayValue(value: number, transform: CytAssistColorTransform) {
  return transform === "per_10000"
    ? value.toLocaleString(undefined, { maximumSignificantDigits: 6 })
    : value.toLocaleString();
}

export function normalizedReadout(spot: SpotCount): string {
  const value = perTenThousand(spot);
  if (value === null) return spot.library_umi === 0 ? "Undefined (zero spot library)" : "Unavailable";
  return `${formatDisplayValue(value, "per_10000")} ${NORMALIZED_UNIT}, spot total ${spot.library_umi?.toLocaleString()}`;
}

export function displayMax(gene: LoadedCytAssistGene | null, transform: CytAssistColorTransform) {
  if (gene?.state !== "measured") return 0;
  return transform === "per_10000" ? gene.rows.reduce((max, row) =>
    Math.max(max, perTenThousand(row) ?? 0), 0) : gene.maxUmi;
}

export function computeCytAssistScaleInfo({
  activeSection,
  activeGene,
  comparisonSection,
  comparisonGene,
  requestedScope,
  transform,
}: {
  activeSection: CytAssistSection | null;
  activeGene: LoadedCytAssistGene | null;
  comparisonSection: CytAssistSection | null;
  comparisonGene: LoadedCytAssistGene | null;
  requestedScope: CytAssistScaleScope;
  transform: CytAssistColorTransform;
}): CytAssistScaleInfo {
  const activeMax = displayMax(activeGene, transform);
  const comparisonReady = Boolean(
    activeSection &&
    comparisonSection &&
    comparisonSection.id !== activeSection.id &&
    activeGene?.state === "measured" &&
    comparisonGene?.state === "measured" &&
    comparisonGene.feature_id === activeGene.feature_id,
  );
  const effectiveScope: CytAssistScaleScope =
    requestedScope === "shared" && comparisonReady ? "shared" : "section";
  const maxValue = effectiveScope === "shared"
    ? Math.max(activeMax, displayMax(comparisonGene, transform))
    : activeMax;
  const unit = transform === "per_10000" ? NORMALIZED_UNIT : "UMI";
  const transformLabel = transform === "log1p" ? "log1p display" : "linear display";
  const label = effectiveScope === "shared" && activeSection && comparisonSection
    ? `Shared descriptive max (${activeSection.section_id} & ${comparisonSection.section_id}): 0–${formatDisplayValue(maxValue, transform)} ${unit} (${transformLabel} only)`
    : activeSection
      ? `Section ${activeSection.section_id} max: 0–${formatDisplayValue(maxValue, transform)} ${unit} (${transformLabel} only)`
      : `0–${formatDisplayValue(maxValue, transform)} ${unit} (${transformLabel} only)`;

  return {
    scope: effectiveScope,
    transform,
    maxValue,
    label,
    sharedAvailable: comparisonReady,
  };
}

export interface CytAssistBaseSpots {
  keyPrefix: string;
  regionSuffix: string;
  sectionRecordId: string;
  sectionId: string;
  libraryId: string;
  featureId: string;
  sourceId: string;
  sourceSha256: string;
  width: number;
  height: number;
  spotDiameterHiresPx: number;
  spots: ViewportSpotItem[];
  regionAnnotationId: string | null;
  regionRevision: number | null;
  regionSelectedCount?: number;
  regionBoundary?: Boundary;
  comparisonBoundary?: Boundary;
  comparisonAnnotationId?: string;
}

export function buildCytAssistBaseSpots({
  studyScope,
  section,
  source,
  gene,
  expectedFeatureId,
  scaleMax,
  transform,
  showExcluded,
  regionSelection = null,
}: {
  studyScope: string;
  section: CytAssistSection;
  source: ResearchSource | null;
  gene: LoadedCytAssistGene | null;
  expectedFeatureId: string;
  scaleMax: number;
  transform: CytAssistColorTransform;
  showExcluded: boolean;
  regionSelection?: CytAssistActiveRegionOverlay | null;
}): CytAssistBaseSpots | null {
  if (!gene || gene.state !== "measured") return null;
  if (
    gene.studyScope !== studyScope ||
    gene.sectionRecordId !== section.id ||
    gene.sourceId !== section.source_id ||
    gene.sourceSha256 !== section.source_sha256 ||
    gene.feature_id !== expectedFeatureId
  ) {
    return null;
  }
  if (!sectionMatchesSource(section, source)) return null;

  const validRegion =
    regionSelection &&
    regionSelection.studyScope === studyScope &&
    regionSelection.sectionRecordId === section.id &&
    regionSelection.sourceId === section.source_id &&
    regionSelection.sourceSha256 === section.source_sha256 &&
    regionSelection.featureId === gene.feature_id
      ? regionSelection
      : null;

  const spots: ViewportSpotItem[] = [];
  let regionSelectedCount = 0;
  for (const row of gene.rows) {
    assertCytAssistMeasuredInFrame(row, section.width, section.height);
    if (row.state === "excluded" && !showExcluded) continue;
    const isMeasured = row.state === "measured";
    const value = transform === "per_10000" ? perTenThousand(row) : row.umi;
    const fillColor = value === null ? "transparent" : cytAssistDisplayColor(value, scaleMax, transform);
    let strokeColor = CYTASSIST_EXCLUDED_STROKE;
    if (isMeasured) {
      if (value === null) strokeColor = "#e879f9";
      else strokeColor = value === 0 ? CYTASSIST_ZERO_STROKE : CYTASSIST_POSITIVE_STROKE;
    }
    const inRegion = validRegion ? validRegion.selectedBarcodes.has(row.barcode) : undefined;
    const onRegionBoundary = validRegion
      ? validRegion.boundaryBarcodes.has(row.barcode)
      : undefined;
    if (inRegion) regionSelectedCount += 1;
    const change = validRegion?.comparison?.entered.has(row.barcode) ? "entered"
      : validRegion?.comparison?.left.has(row.barcode) ? "left" : undefined;
    spots.push({
      barcode: row.barcode,
      x: row.x,
      y: row.y,
      fullres_col: row.fullres_col,
      fullres_row: row.fullres_row,
      in_tissue: row.in_tissue,
      state: row.state,
      umi: row.umi,
      fillColor,
      strokeColor,
      ...(change ? { change } : {}),
      ...(inRegion !== undefined ? { inRegion } : {}),
      ...(onRegionBoundary !== undefined ? { onRegionBoundary } : {}),
    });
  }

  return {
    keyPrefix: [
      section.id,
      section.source_sha256,
      gene.feature_id,
      transform,
      scaleMax,
      showExcluded ? "all" : "measured",
    ].join(":"),
    regionSuffix: validRegion
      ? `:${validRegion.annotationId}@${validRegion.annotationRevision}:${validRegion.regionSha256}` +
        (validRegion.comparison ? `:${validRegion.comparison.hash}` : "")
      : "",
    sectionRecordId: section.id,
    sectionId: section.section_id,
    libraryId: section.library_id,
    featureId: gene.feature_id,
    sourceId: section.source_id,
    sourceSha256: section.source_sha256,
    width: section.width,
    height: section.height,
    spotDiameterHiresPx: section.spot_diameter_hires_px,
    spots,
    regionAnnotationId: validRegion ? validRegion.annotationId : null,
    regionRevision: validRegion ? validRegion.annotationRevision : null,
    ...(validRegion ? { regionSelectedCount, regionBoundary: validRegion.boundary,
      comparisonAnnotationId: validRegion.comparison?.id, comparisonBoundary: validRegion.comparison?.points } : {}),
  };
}

export function finalizeCytAssistSpotOverlay(
  base: CytAssistBaseSpots | null,
  opacity: number,
  selectedBarcode: string | null,
): ViewportSpotOverlay | null {
  if (!base) return null;
  const boundedOpacity = Math.max(0.05, Math.min(1, Number.isFinite(opacity) ? opacity : 0.75));
  return {
    key: `${base.keyPrefix}:${boundedOpacity.toFixed(2)}:${selectedBarcode ?? ""}${base.regionSuffix}`,
    sectionRecordId: base.sectionRecordId,
    sectionId: base.sectionId,
    libraryId: base.libraryId,
    featureId: base.featureId,
    sourceId: base.sourceId,
    sourceSha256: base.sourceSha256,
    width: base.width,
    height: base.height,
    spotDiameterHiresPx: base.spotDiameterHiresPx,
    opacity: boundedOpacity,
    spots: base.spots,
    selectedBarcode,
    regionAnnotationId: base.regionAnnotationId,
    regionRevision: base.regionRevision,
    regionBoundary: base.regionBoundary,
    comparisonBoundary: base.comparisonBoundary,
    comparisonAnnotationId: base.comparisonAnnotationId,
    ...(base.regionSelectedCount !== undefined
      ? { regionSelectedCount: base.regionSelectedCount }
      : {}),
  };
}

export function buildCytAssistSpotOverlay({
  studyScope,
  section,
  source,
  gene,
  expectedFeatureId,
  scaleMax,
  transform,
  opacity,
  showExcluded,
  selectedBarcode,
  regionSelection = null,
}: {
  studyScope: string;
  section: CytAssistSection;
  source: ResearchSource | null;
  gene: LoadedCytAssistGene | null;
  expectedFeatureId: string;
  scaleMax: number;
  transform: CytAssistColorTransform;
  opacity: number;
  showExcluded: boolean;
  selectedBarcode: string | null;
  regionSelection?: CytAssistActiveRegionOverlay | null;
}): ViewportSpotOverlay | null {
  const base = buildCytAssistBaseSpots({
    studyScope,
    section,
    source,
    gene,
    expectedFeatureId,
    scaleMax,
    transform,
    showExcluded,
    regionSelection,
  });
  return finalizeCytAssistSpotOverlay(base, opacity, selectedBarcode);
}

/**
 * Hit-test a hires source coordinate against registered spot circles.
 * Uses the exact spot center (x, y) and spot_diameter_hires_px with a
 * bounded minimum screen radius when zoomed far out.
 */
export function hitTestViewportSpot(
  overlay: ViewportSpotOverlay,
  point: { x: number; y: number },
  cameraScale: number,
): ViewportSpotItem | null {
  if (!overlay.spots.length || !Number.isFinite(point.x) || !Number.isFinite(point.y)) {
    return null;
  }
  const exactRadius = overlay.spotDiameterHiresPx / 2;
  const safeScale = Number.isFinite(cameraScale) && cameraScale > 0 ? cameraScale : 1;
  // Expand slightly only when circles are tiny on screen, never exceeding 0.85x diameter.
  const hitRadius = Math.max(
    exactRadius,
    Math.min(overlay.spotDiameterHiresPx * 0.85, 5 / safeScale),
  );
  const hitRadiusSq = hitRadius * hitRadius;
  let best: ViewportSpotItem | null = null;
  let bestDistSq = Infinity;
  for (const spot of overlay.spots) {
    const dx = point.x - spot.x;
    const dy = point.y - spot.y;
    const distSq = dx * dx + dy * dy;
    if (distSq <= hitRadiusSq && distSq < bestDistSq) {
      best = spot;
      bestDistSq = distSq;
    }
  }
  return best;
}

export async function loadAllCytAssistGenePages({
  fetchPage,
  studyScope,
  section,
  featureId,
  pageLimit = CYTASSIST_MAX_GENE_PAGE_LIMIT,
  signal,
  isCurrent,
}: {
  fetchPage: (request: CytAssistGeneRequest) => Promise<CytAssistGenePage>;
  studyScope: string;
  section: Pick<CytAssistSection, "id" | "source_id" | "source_sha256" | "input_sha256" | "width" | "height">;
  featureId: string;
  pageLimit?: number;
  signal?: AbortSignal;
  isCurrent: () => boolean;
}): Promise<LoadedCytAssistGene | null> {
  const limit = Math.max(1, Math.min(CYTASSIST_MAX_GENE_PAGE_LIMIT, Math.trunc(pageLimit)));
  let offset = 0;
  let state: "measured" | "missing_feature" = "measured";
  let symbol: string | null = null;
  let total = 0;
  let summary: CytAssistGenePage["summary"] = null;
  const rows: CytAssistSpotRow[] = [];
  const seenBarcodes = new Set<string>();
  let maxUmi = 0;

  while (true) {
    if (signal?.aborted || !isCurrent()) return null;
    const discard = () => {
      rows.length = 0;
      seenBarcodes.clear();
    };
    signal?.addEventListener("abort", discard, { once: true });
    let rawPage;
    try {
      rawPage = await fetchPage({ id: section.id, feature_id: featureId, offset, limit });
    } finally {
      signal?.removeEventListener("abort", discard);
    }
    if (signal?.aborted || !isCurrent()) return null;

    const page = checkedCytAssistGenePage(rawPage, featureId, limit);
    if (offset === 0) {
      state = page.state;
      symbol = page.symbol;
      total = page.total;
      summary = page.summary;
    } else if (page.state !== state || page.total !== total) {
      throw new Error("CytAssist gene page state changed unexpectedly during loading.");
    }

    if (page.state === "missing_feature") {
      return {
        studyScope,
        sectionRecordId: section.id,
        sourceId: section.source_id,
        sourceSha256: section.source_sha256,
        inputSha256: section.input_sha256,
        feature_id: page.feature_id,
        symbol: page.symbol,
        state: "missing_feature",
        rows: [],
        total: 0,
        summary: null,
        maxUmi: 0,
      };
    }

    for (const row of page.rows) {
      assertCytAssistMeasuredInFrame(row, section.width, section.height);
      if (seenBarcodes.has(row.barcode)) {
        throw new Error("Duplicate spot barcode encountered while paging CytAssist gene counts.");
      }
      seenBarcodes.add(row.barcode);
      rows.push(row);
      if (row.state === "measured" && row.umi !== null && row.umi > maxUmi) {
        maxUmi = row.umi;
      }
    }

    if (rows.length > CYTASSIST_MAX_SPOTS_PER_SECTION) {
      throw new Error("CytAssist section spot count exceeds the bounded display limit.");
    }

    if (page.next_offset === null) {
      break;
    }
    if (page.next_offset <= offset) {
      throw new Error("CytAssist gene page offset did not advance.");
    }
    offset = page.next_offset;
  }

  return {
    studyScope,
    sectionRecordId: section.id,
    sourceId: section.source_id,
    sourceSha256: section.source_sha256,
    inputSha256: section.input_sha256,
    feature_id: featureId,
    symbol,
    state,
    rows,
    total,
    summary,
    maxUmi,
  };
}
