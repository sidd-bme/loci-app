// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import type { CytAssistGenePage, CytAssistSection } from "../shared/cytassist";
import type { ResearchSource } from "../shared/research-contracts";
import {
  buildCytAssistSpotOverlay,
  computeCytAssistScaleInfo,
  CYTASSIST_EXCLUDED_STROKE,
  CYTASSIST_ZERO_FILL,
  CYTASSIST_ZERO_STROKE,
  cytAssistDisplayColor,
  hitTestViewportSpot,
  isCytAssistEligibleSource,
  loadAllCytAssistGenePages,
  sectionMatchesSource,
} from "./cytassist-overlay";

const sourcePng: ResearchSource = {
  id: "a".repeat(32),
  name: "tissue_hires_image.png",
  sha256: "b".repeat(64),
  source_kind: "native",
  metadata: {
    format: "PNG",
    dimensions: { x: 2000, y: 1920, z: 1, t: 1, c: 3 },
  },
};

const section1: CytAssistSection = {
  id: "sec-1",
  library_id: "CytAssist_FFPE_Mouse_Brain_Rep1",
  section_id: "A1",
  sample_id: "Mouse_Brain_1",
  space_ranger_version: "2.0.0",
  source_id: sourcePng.id,
  source_sha256: sourcePng.sha256,
  in_tissue_count: 2,
  position_count: 3,
  feature_count: 100,
  hires_scale: 0.1,
  spot_diameter_hires_px: 20,
  width: 2000,
  height: 1920,
};

const section2: CytAssistSection = {
  ...section1,
  id: "sec-2",
  library_id: "CytAssist_FFPE_Mouse_Brain_Rep2",
  section_id: "D1",
  source_id: "c".repeat(32),
  source_sha256: "d".repeat(64),
};

describe("CytAssist overlay geometry, paging, and descriptive scales", () => {
  it("accepts only registered native PNG sources and verifies exact source binding", () => {
    expect(isCytAssistEligibleSource(sourcePng)).toEqual({ eligible: true, reason: null });
    expect(isCytAssistEligibleSource(null).eligible).toBe(false);
    expect(
      isCytAssistEligibleSource({ ...sourcePng, metadata: { ...sourcePng.metadata, format: "OME-TIFF" } }).eligible,
    ).toBe(false);
    expect(
      isCytAssistEligibleSource({ ...sourcePng, locator_state: "relink-required" }).eligible,
    ).toBe(false);

    expect(sectionMatchesSource(section1, sourcePng)).toBe(true);
    expect(sectionMatchesSource(section1, { ...sourcePng, sha256: "f".repeat(64) })).toBe(false);
    expect(
      sectionMatchesSource(section1, {
        ...sourcePng,
        metadata: { ...sourcePng.metadata, dimensions: { x: 1024, y: 1024, z: 1, t: 1, c: 3 } },
      }),
    ).toBe(false);
  });

  it("builds registered spot overlays distinguishing positive, measured zero, and excluded spots", () => {
    const gene = {
      studyScope: "study-1",
      sectionRecordId: section1.id,
      sourceId: section1.source_id,
      sourceSha256: section1.source_sha256,
      feature_id: "ENSMUSG00000070570",
      symbol: "Hpca",
      state: "measured" as const,
      rows: [
        { barcode: "POS-1", in_tissue: true, fullres_col: 1000, fullres_row: 500, x: 100, y: 50, state: "measured" as const, umi: 42 },
        { barcode: "ZERO-1", in_tissue: true, fullres_col: 1500, fullres_row: 500, x: 150, y: 50, state: "measured" as const, umi: 0 },
        { barcode: "EXCL-1", in_tissue: false, fullres_col: -518, fullres_row: -81, x: -51.8, y: -8.1, state: "excluded" as const, umi: null },
      ],
      total: 3,
      summary: { positive_spots: 1, zero_spots: 1, total_umi: 42 },
      maxUmi: 42,
    };

    const overlay = buildCytAssistSpotOverlay({
      studyScope: "study-1",
      section: section1,
      source: sourcePng,
      gene,
      expectedFeatureId: "ENSMUSG00000070570",
      scaleMax: 42,
      transform: "linear",
      opacity: 0.8,
      showExcluded: true,
      selectedBarcode: "ZERO-1",
    })!;
    expect(overlay.spots).toHaveLength(3);
    expect(overlay.spots[0].fillColor).toBe(cytAssistDisplayColor(42, 42, "linear"));
    expect(overlay.spots[0].umi).toBe(42);
    expect(overlay.spots[1].fillColor).toBe(CYTASSIST_ZERO_FILL);
    expect(overlay.spots[1].strokeColor).toBe(CYTASSIST_ZERO_STROKE);
    expect(overlay.spots[1].umi).toBe(0);
    expect(overlay.spots[2].fillColor).toBe("transparent");
    expect(overlay.spots[2].strokeColor).toBe(CYTASSIST_EXCLUDED_STROKE);
    expect(overlay.spots[2].x).toBe(-51.8);
    expect(overlay.spots[2].y).toBe(-8.1);
    expect(overlay.spots[2].umi).toBeNull();

    const normalized = buildCytAssistSpotOverlay({
      studyScope: gene.studyScope, section: section1, source: sourcePng,
      gene: { ...gene, rows: gene.rows.map((row, i) => ({ ...row, library_umi: [840, 0, null][i] })) },
      expectedFeatureId: gene.feature_id, scaleMax: 2000, transform: "per_10000",
      opacity: 1, showExcluded: true, selectedBarcode: null,
    })!;
    expect(normalized.spots[0].fillColor).toBe(cytAssistDisplayColor(500, 2000, "linear"));
    expect(normalized.spots[0].umi).toBe(42);
    expect(normalized.spots[1].fillColor).toBe("transparent");
    expect(normalized.spots[1].strokeColor).not.toBe(CYTASSIST_ZERO_STROKE);
    expect(normalized.spots[1].strokeColor).not.toBe(normalized.spots[2].strokeColor);

    // Hit-testing finds exact registered circles and misses empty tissue.
    expect(hitTestViewportSpot(overlay, { x: 103, y: 52 }, 1)?.barcode).toBe("POS-1");
    expect(hitTestViewportSpot(overlay, { x: 150, y: 50 }, 1)?.barcode).toBe("ZERO-1");
    expect(hitTestViewportSpot(overlay, { x: 400, y: 400 }, 1)).toBeNull();

    // Source mismatch or study/feature mismatch refuses to construct an overlay.
    expect(
      buildCytAssistSpotOverlay({
        studyScope: "study-1",
        section: section1,
        source: { ...sourcePng, sha256: "e".repeat(64) },
        gene,
        expectedFeatureId: "ENSMUSG00000070570",
        scaleMax: 42,
        transform: "linear",
        opacity: 0.8,
        showExcluded: true,
        selectedBarcode: null,
      }),
    ).toBeNull();
    expect(
      buildCytAssistSpotOverlay({
        studyScope: "study-2",
        section: section1,
        source: sourcePng,
        gene,
        expectedFeatureId: "ENSMUSG00000070570",
        scaleMax: 42,
        transform: "linear",
        opacity: 0.8,
        showExcluded: true,
        selectedBarcode: null,
      }),
    ).toBeNull();
  });

  it("pages gene rows with bounded limit, preserves signed excluded rows, rejects out-of-frame measured rows, cancels cleanly, and refuses non-advancing offsets", async () => {
    const pages: CytAssistGenePage[] = [
      {
        state: "measured",
        feature_id: "F1",
        symbol: "G1",
        rows: [
          { barcode: "B1", in_tissue: true, fullres_col: 10, fullres_row: 20, x: 1, y: 2, state: "measured", umi: 5 },
          { barcode: "B2", in_tissue: true, fullres_col: 30, fullres_row: 40, x: 3, y: 4, state: "measured", umi: 0 },
        ],
        total: 4,
        next_offset: 2,
        summary: { positive_spots: 2, zero_spots: 1, total_umi: 15 },
      },
      {
        state: "measured",
        feature_id: "F1",
        symbol: "G1",
        rows: [
          { barcode: "B3", in_tissue: true, fullres_col: 50, fullres_row: 60, x: 5, y: 6, state: "measured", umi: 10 },
          { barcode: "B4-EXCL", in_tissue: false, fullres_col: -518, fullres_row: -81, x: -51.8, y: -8.1, state: "excluded", umi: null },
        ],
        total: 4,
        next_offset: null,
        summary: { positive_spots: 2, zero_spots: 1, total_umi: 15 },
      },
    ];
    const fetchPage = vi.fn(async ({ offset }: { offset: number }) => (offset === 0 ? pages[0] : pages[1]));
    const loaded = await loadAllCytAssistGenePages({
      fetchPage,
      studyScope: "study-1",
      section: section1,
      featureId: "F1",
      pageLimit: 2,
      isCurrent: () => true,
    });
    expect(loaded?.rows).toHaveLength(4);
    expect(loaded?.rows[3]).toMatchObject({ barcode: "B4-EXCL", fullres_col: -518, fullres_row: -81, x: -51.8, y: -8.1, umi: null });
    expect(loaded?.maxUmi).toBe(10);

    // Measured spot outside section width/height fails closed.
    await expect(
      loadAllCytAssistGenePages({
        fetchPage: async () => ({
          state: "measured",
          feature_id: "F1",
          symbol: "G1",
          rows: [{ barcode: "OOB", in_tissue: true, fullres_col: 25000, fullres_row: 100, x: 2500, y: 10, state: "measured", umi: 3 }],
          total: 1,
          next_offset: null,
          summary: { positive_spots: 1, zero_spots: 0, total_umi: 3 },
        }),
        studyScope: "study-1",
        section: section1,
        featureId: "F1",
        pageLimit: 2,
        isCurrent: () => true,
      }),
    ).rejects.toThrow(/outside the native hires image frame/i);

    // Non-advancing offset fails closed.
    await expect(
      loadAllCytAssistGenePages({
        fetchPage: async () => ({ ...pages[0], next_offset: 0 }),
        studyScope: "study-1",
        section: section1,
        featureId: "F1",
        pageLimit: 2,
        isCurrent: () => true,
      }),
    ).rejects.toThrow(/did not advance/i);

    // Stale cancellation stops between pages.
    let current = true;
    const cancelled = await loadAllCytAssistGenePages({
      fetchPage: async () => {
        current = false;
        return pages[0];
      },
      studyScope: "study-1",
      section: section1,
      featureId: "F1",
      pageLimit: 2,
      isCurrent: () => current,
    });
    expect(cancelled).toBeNull();
  });

  it("computes truthful section-max versus shared-max descriptive scales", () => {
    const gene1 = {
      studyScope: "study-1",
      sectionRecordId: section1.id,
      sourceId: section1.source_id,
      sourceSha256: section1.source_sha256,
      feature_id: "F1",
      symbol: "Hpca",
      state: "measured" as const,
      rows: [],
      total: 10,
      summary: { positive_spots: 8, zero_spots: 2, total_umi: 120 },
      maxUmi: 40,
    };
    const gene2 = {
      ...gene1,
      sectionRecordId: section2.id,
      sourceId: section2.source_id,
      sourceSha256: section2.source_sha256,
      maxUmi: 95,
    };

    const sectionScale = computeCytAssistScaleInfo({
      activeSection: section1,
      activeGene: gene1,
      comparisonSection: section2,
      comparisonGene: gene2,
      requestedScope: "section",
      transform: "linear",
    });
    expect(sectionScale.scope).toBe("section");
    expect(sectionScale.maxValue).toBe(40);
    expect(sectionScale.label).toContain("Section A1 max");

    const sharedScale = computeCytAssistScaleInfo({
      activeSection: section1,
      activeGene: gene1,
      comparisonSection: section2,
      comparisonGene: gene2,
      requestedScope: "shared",
      transform: "log1p",
    });
    expect(sharedScale.scope).toBe("shared");
    expect(sharedScale.maxValue).toBe(95);
    expect(sharedScale.label).toContain("Shared descriptive max (A1 & D1)");
    expect(sharedScale.label).toContain("log1p display only");
  });
});
