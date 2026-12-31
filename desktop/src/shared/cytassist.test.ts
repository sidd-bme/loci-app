// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  assertCytAssistMeasuredInFrame,
  checkedCytAssistFeatures,
  checkedCytAssistGenePage,
  checkedCytAssistGeneRequest,
  checkedCytAssistImportRequest,
  checkedCytAssistLookupRequest,
  checkedCytAssistSearchRequest,
  checkedCytAssistSection,
  checkedCytAssistSections,
  checkedCytAssistSpotLookup,
} from "./cytassist";

const sourceId = "a".repeat(32);
const sourceSha = "b".repeat(64);

const validSection = {
  id: "sec-1",
  library_id: "CytAssist_FFPE_Mouse_Brain_Rep1",
  section_id: "A1",
  sample_id: "Mouse_Brain_Coronal_1",
  space_ranger_version: "2.0.0",
  source_id: sourceId,
  source_sha256: sourceSha,
  in_tissue_count: 2310,
  position_count: 4992,
  feature_count: 19465,
  hires_scale: 0.0825,
  spot_diameter_hires_px: 14.2,
  width: 2000,
  height: 1920,
};

describe("CytAssist contracts and validators", () => {
  it("accepts valid Space Ranger 2 import metadata and rejects forged paths or wrong versions", () => {
    const valid = checkedCytAssistImportRequest({
      source_id: sourceId,
      source_sha256: sourceSha,
      library_id: " CytAssist_FFPE_Mouse_Brain_Rep1 ",
      section_id: "A1",
      sample_id: "Mouse_Brain_Coronal_1",
      space_ranger_version: "2.0.0",
    });
    expect(valid.library_id).toBe("CytAssist_FFPE_Mouse_Brain_Rep1");
    expect(valid.space_ranger_version).toBe("2.0.0");

    expect(() =>
      checkedCytAssistImportRequest({
        ...valid,
        matrix_path: "/forged/filtered_feature_bc_matrix.h5",
      }),
    ).toThrow(/only the image identity/i);
    expect(() =>
      checkedCytAssistImportRequest({
        ...valid,
        space_ranger_version: "1.3.1",
      }),
    ).toThrow(/Space Ranger 2/i);
    expect(() =>
      checkedCytAssistImportRequest({
        ...valid,
        space_ranger_version: "3.0.0",
      }),
    ).toThrow(/Space Ranger 2/i);
    expect(() =>
      checkedCytAssistImportRequest({
        ...valid,
        library_id: "../escape",
      }),
    ).toThrow(/path separators/i);
  });

  it("enforces bounded search and gene page limits", () => {
    expect(checkedCytAssistSearchRequest({ id: "sec-1", query: "Hpca", limit: 25 })).toEqual({
      id: "sec-1",
      query: "Hpca",
      limit: 25,
    });
    expect(() =>
      checkedCytAssistSearchRequest({ id: "sec-1", query: "Hpca", limit: 101 }),
    ).toThrow(/1 and 100/);

    expect(
      checkedCytAssistGeneRequest({ id: "sec-1", feature_id: "ENSMUSG00000070570", offset: 0, limit: 1000 }),
    ).toEqual({
      id: "sec-1",
      feature_id: "ENSMUSG00000070570",
      offset: 0,
      limit: 1000,
    });
    expect(() =>
      checkedCytAssistGeneRequest({ id: "sec-1", feature_id: "ENSMUSG00000070570", offset: 0, limit: 1001 }),
    ).toThrow(/1 and 1000/);
    expect(() =>
      checkedCytAssistLookupRequest({ id: "sec-1", feature_id: "ENSMUSG00000070570", barcode: "ACGT-1", extra: true }),
    ).toThrow(/Invalid CytAssist spot lookup/);
  });

  it("projects section records to allowlisted fields and strips unexpected path properties", () => {
    const projected = checkedCytAssistSection({
      ...validSection,
      matrix_path: "/private/data/filtered_feature_bc_matrix.h5",
      positions_path: "/private/data/tissue_positions.csv",
    });
    expect(projected).toEqual(validSection);
    expect("matrix_path" in projected).toBe(false);
    expect("positions_path" in projected).toBe(false);

    expect(checkedCytAssistSections({ sections: [validSection] })).toEqual([validSection]);
    expect(() =>
      checkedCytAssistSections({ sections: [validSection, validSection] }),
    ).toThrow(/duplicate/i);
    expect(() =>
      checkedCytAssistSection({ ...validSection, in_tissue_count: 5000 }),
    ).toThrow(/exceeds total/i);
  });

  it("retains the section's four immutable input fingerprints without forwarding other fields", () => {
    const hashes = { histology: validSection.source_sha256, matrix: "d".repeat(64),
      positions: "e".repeat(64), scalefactors: "f".repeat(64) };
    expect(checkedCytAssistSection({
      ...validSection, input_sha256: { ...hashes, extra: "/private/source" },
    }).input_sha256).toEqual(hashes);
    expect(() => checkedCytAssistSection({
      ...validSection, input_sha256: { ...hashes, histology: hashes.matrix },
    })).toThrow(/fingerprints/);
  });

  it("validates feature search, gene pages, and exact lookup states", () => {
    expect(
      checkedCytAssistFeatures({
        features: [
          { feature_id: "ENSMUSG00000070570", symbol: "Hpca" },
          { feature_id: "ENSMUSG00000099999", symbol: "Hpca" },
        ],
      }),
    ).toHaveLength(2);

    const page = checkedCytAssistGenePage(
      {
        state: "measured",
        feature_id: "ENSMUSG00000070570",
        symbol: "Hpca",
        rows: [
          {
            barcode: "AAACAAGTATCTCCCA-1",
            in_tissue: true,
            fullres_col: 1200,
            fullres_row: 800,
            x: 99,
            y: 66,
            state: "measured",
            umi: 0,
          },
          {
            barcode: "OUTOFTISSUE-1",
            in_tissue: false,
            fullres_col: 100,
            fullres_row: 100,
            x: 8.25,
            y: 8.25,
            state: "excluded",
            umi: null,
          },
        ],
        total: 2,
        next_offset: null,
        summary: { positive_spots: 0, zero_spots: 1, total_umi: 0 },
      },
      "ENSMUSG00000070570",
      1000,
    );
    expect(page.rows[0].umi).toBe(0);
    expect(page.rows[1].state).toBe("excluded");
    expect(page.rows[1].umi).toBeNull();

    // Refuse excluded row carrying a numeric UMI or measured row with null UMI.
    expect(() =>
      checkedCytAssistGenePage(
        {
          state: "measured",
          feature_id: "ENSMUSG00000070570",
          symbol: "Hpca",
          rows: [
            {
              barcode: "BAD-1",
              in_tissue: false,
              fullres_col: 1,
              fullres_row: 1,
              x: 1,
              y: 1,
              state: "excluded",
              umi: 0,
            },
          ],
          total: 1,
          next_offset: null,
          summary: { positive_spots: 0, zero_spots: 0, total_umi: 0 },
        },
        "ENSMUSG00000070570",
        1000,
      ),
    ).toThrow(/excluded/i);

    expect(checkedCytAssistSpotLookup({ state: "measured", umi: 0, barcode: "BC-0" })).toEqual({
      state: "measured",
      umi: 0,
      barcode: "BC-0",
    });
    expect(checkedCytAssistSpotLookup({ state: "excluded", umi: null, barcode: "BC-EX" })).toEqual({
      state: "excluded",
      umi: null,
      barcode: "BC-EX",
    });
    expect(checkedCytAssistSpotLookup({ state: "missing_observation", umi: null })).toEqual({
      state: "missing_observation",
      umi: null,
    });
    expect(checkedCytAssistSpotLookup({ state: "missing_feature", umi: null })).toEqual({
      state: "missing_feature",
      umi: null,
    });
    expect(() => checkedCytAssistSpotLookup({ state: "missing_observation", umi: 0 })).toThrow(/must not carry/i);
  });

  it("preserves signed out-of-frame coordinates for excluded spots while rejecting out-of-frame measured spots and negative lattice indices", () => {
    const page = checkedCytAssistGenePage(
      {
        state: "measured",
        feature_id: "ENSMUSG00000070570",
        symbol: "Hpca",
        rows: [
          {
            barcode: "NEG-EXCL-1",
            in_tissue: false,
            array_row: 0,
            array_col: 0,
            fullres_col: -518,
            fullres_row: -81,
            x: -42.735,
            y: -6.6825,
            state: "excluded",
            umi: null,
          },
          {
            barcode: "POS-OUT-EXCL-1",
            in_tissue: false,
            array_row: 77,
            array_col: 127,
            fullres_col: 25000,
            fullres_row: 24000,
            x: 2062.5,
            y: 1980,
            state: "excluded",
            umi: null,
          },
        ],
        total: 2,
        next_offset: null,
        summary: { positive_spots: 0, zero_spots: 0, total_umi: 0 },
      },
      "ENSMUSG00000070570",
      1000,
    );
    expect(page.rows[0].fullres_col).toBe(-518);
    expect(page.rows[0].fullres_row).toBe(-81);
    expect(page.rows[0].x).toBe(-42.735);
    expect(page.rows[0].y).toBe(-6.6825);
    expect(page.rows[0].umi).toBeNull();
    expect(page.rows[1].x).toBe(2062.5);
    expect(() => assertCytAssistMeasuredInFrame(page.rows[0], 2000, 1920)).not.toThrow();
    expect(() => assertCytAssistMeasuredInFrame(page.rows[1], 2000, 1920)).not.toThrow();

    // Signed excluded lookup preserves exact negative coordinates.
    expect(
      checkedCytAssistSpotLookup({
        state: "excluded",
        umi: null,
        barcode: "NEG-EXCL-1",
        in_tissue: false,
        array_row: 0,
        array_col: 1,
        fullres_col: -518,
        fullres_row: -81,
        x: -42.735,
        y: -6.6825,
      }),
    ).toMatchObject({ fullres_col: -518, fullres_row: -81, x: -42.735, y: -6.6825, umi: null });

    // Measured spots with negative or out-of-frame coordinates fail closed.
    expect(() =>
      checkedCytAssistGenePage(
        {
          state: "measured",
          feature_id: "ENSMUSG00000070570",
          symbol: "Hpca",
          rows: [
            {
              barcode: "NEG-MEASURED",
              in_tissue: true,
              fullres_col: -10,
              fullres_row: 50,
              x: -0.825,
              y: 4.125,
              state: "measured",
              umi: 1,
            },
          ],
          total: 1,
          next_offset: null,
          summary: { positive_spots: 1, zero_spots: 0, total_umi: 1 },
        },
        "ENSMUSG00000070570",
        1000,
      ),
    ).toThrow(/non-negative coordinates/i);

    expect(() =>
      assertCytAssistMeasuredInFrame(
        { state: "measured", in_tissue: true, fullres_col: 25000, fullres_row: 100, x: 2062.5, y: 8.25 },
        2000,
        1920,
      ),
    ).toThrow(/outside the native hires image frame/i);

    expect(() =>
      checkedCytAssistSpotLookup({
        state: "measured",
        umi: 4,
        in_tissue: true,
        fullres_col: -5,
        fullres_row: 10,
        x: -0.5,
        y: 1,
      }),
    ).toThrow(/non-negative coordinates/i);

    // Negative lattice array_row/array_col rejected even on excluded spots.
    expect(() =>
      checkedCytAssistSpotLookup({
        state: "excluded",
        umi: null,
        array_row: -1,
        array_col: 0,
      }),
    ).toThrow(/array_row/i);
  });
});

it("binds saved count replay to a verified view and rejects forged or mismatched requests", async () => {
  const { checkedCytAssistView } = await import("./cytassist");
  const { checkedCytAssistRegionRequest, checkedCytAssistRegionExportRequest, checkedCytAssistRegionsResponse } =
    await import("./cytassist-region");
  const region = { annotation_id: "f".repeat(32), annotation_revision: 1, region_sha256: "2".repeat(64),
    count_sha256: "e".repeat(64) };
  const active = { id: "7".repeat(32), source_id: sourceId, source_sha256: sourceSha };
  const view = { active, comparison: null, feature_id: "gene", barcode: null, color_transform: "linear",
    scale_scope: "section", show_overlay: true, show_excluded: false, opacity: 0.3 };
  expect(checkedCytAssistView(view)).toEqual(view);
  expect(checkedCytAssistView({ ...view, region }).region).toEqual(region);
  for (const bad of [null, { ...region, count_sha256: "invalid" }, { ...region, label: "secret" }]) {
    expect(() => checkedCytAssistView({ ...view, region: bad })).toThrow();
  }
  const query = { id: active.id, feature_id: "gene", ...region };
  expect(checkedCytAssistRegionRequest(query)).toEqual(query);
  expect(checkedCytAssistRegionExportRequest({ ...active, ...query })).toEqual({ ...active, ...query });
  expect(() => checkedCytAssistRegionExportRequest({ ...active, ...query, destination: "/tmp/output" })).toThrow();
  const count = { ...region, feature_id: "gene", symbol: "G", label: "A" };
  const list = { ...active, coordinate_space: "level0-pixel-edges", annotation_revision: 2, regions: [], saved_counts: [count] };
  expect(checkedCytAssistRegionsResponse(list, active.id)).toEqual(list);
  expect(() => checkedCytAssistRegionsResponse({ ...list, saved_counts: [count, count] }, active.id)).toThrow();
});
