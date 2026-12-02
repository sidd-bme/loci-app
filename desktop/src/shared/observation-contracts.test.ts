import { describe, expect, it } from "vitest";
import type { ResearchSnapshot } from "./research-contracts";
import {
  checkedObservationCatalogRequest,
  checkedObservationCreateRequest,
  checkedObservationCreateResponse,
  checkedObservationFindResponse,
  checkedObservationGetRequest,
  checkedObservationListRequest,
  checkedObservationListResponse,
  checkedObservationPlotRequest,
  checkedObservationPlotResponse,
  checkedObservationTablePage,
  describeObservationSnapshotDrift,
  OBSERVATION_PLOT_SCHEMA,
  OBSERVATION_POLICY,
  observationRowKey,
  resolveObservationNavigationTarget,
  type ObservationBinding,
  type ObservationFeature,
  type ObservationPlotResponse,
  type ObservationTablePage,
} from "./observation-contracts";

const sourceAId = "a".repeat(32);
const sourceASha = "1".repeat(64);
const resultAId = "c".repeat(32);
const revA = "d".repeat(64);
const featureA: ObservationFeature = {
  id: "feat-a",
  source_id: sourceAId,
  channel_index: 1,
  channel_name: "GFP",
  compartment: "object",
  statistic: "mean",
  unit: "source-intensity",
};
const bindingA: ObservationBinding = {
  source_id: sourceAId,
  source_sha256: sourceASha,
  source_name: "Field A.ome.tiff",
  result_id: resultAId,
  revision_hash: revA,
  review: { disposition: "reviewed", review_sha256: "9".repeat(64) },
  sample_document: {
    revision: 1,
    data: {
      study: "Study 1",
      sample: "S1",
      condition: "Control",
      biological_replicate: "R1",
      plate: "P1",
      well: "A01",
    },
  },
  geometry: { axes: "YX", unit: "um", affine: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]] },
  selection: { level: 0, t: 0, c: 0, z: 2, x: 0, y: 0, width: 64, height: 64 },
  shape: [64, 64],
  feature_id: featureA.id,
};

const validPage: ObservationTablePage = {
  table_id: "t".repeat(32),
  created_at: "2026-11-28T17:00:00Z",
  total: 3,
  offset: 0,
  limit: 50,
  bindings: [bindingA],
  features: [featureA],
  rows: [
    { source_id: sourceAId, result_id: resultAId, revision_hash: revA, label: 1, feature_id: featureA.id, value: 0, status: "value" },
    { source_id: sourceAId, result_id: resultAId, revision_hash: revA, label: 2, feature_id: featureA.id, value: null, status: "null" },
    { source_id: sourceAId, result_id: resultAId, revision_hash: revA, label: 3, feature_id: featureA.id, value: null, status: "missing" },
  ],
};

const snapshot: ResearchSnapshot = {
  project: { title: "Study 1", project_id: "p".repeat(32) },
  sources: [
    {
      id: sourceAId,
      name: "Field A.ome.tiff",
      sha256: sourceASha,
      metadata: { dimensions: { t: 2, c: 3, z: 5, y: 64, x: 64 } },
    },
  ],
  results: [
    {
      id: resultAId,
      source_id: sourceAId,
      source_sha256: sourceASha,
      revision_hash: revA,
      kind: "segmentation",
      created_at: "2026-11-28T16:00:00Z",
      object_count: 3,
      selection: { level: 0, t: 0, c: 0, z: 2, x: 0, y: 0, width: 64, height: 64 },
      arrays: { labels: { shape: [64, 64] } },
      review: { disposition: "reviewed" },
    },
  ],
  samples: [{ id: sourceAId, revision: 1, data: bindingA.sample_document.data }],
  recipes: [],
  displays: [],
  selections: [],
  jobs: [],
  operations: {},
};

describe("observation-contracts", () => {
  it("validates create, list, and get requests and forbids offset/limit with find", () => {
    expect(
      checkedObservationCreateRequest({
        selections: [{ result_id: resultAId, revision_hash: revA, metric_id: "m1" }],
        compartment: "object",
        policy: OBSERVATION_POLICY,
        declaration: { channel: "GFP", acquisition_context: "Same laser", rationale: "Comparable" },
      }),
    ).toMatchObject({ compartment: "object", policy: "one-revision-per-source" });

    expect(() =>
      checkedObservationCreateRequest({
        selections: [{ result_id: resultAId, revision_hash: revA, metric_id: "m1" }],
        compartment: "object",
        policy: "all-revisions",
        declaration: { channel: "GFP", acquisition_context: "Same laser", rationale: "Comparable" },
      }),
    ).toThrow(/one-revision-per-source/);

    expect(checkedObservationListRequest({ offset: 0, limit: 200 })).toEqual({ offset: 0, limit: 200 });
    expect(() => checkedObservationListRequest({ limit: 201 })).toThrow(/200/);

    expect(
      checkedObservationGetRequest({
        table_id: validPage.table_id,
        find: { source_id: sourceAId, result_id: resultAId, revision_hash: revA, label: 2 },
      }),
    ).toMatchObject({ table_id: validPage.table_id, find: { label: 2 } });

    expect(() =>
      checkedObservationGetRequest({
        table_id: validPage.table_id,
        offset: 0,
        find: { source_id: sourceAId, result_id: resultAId, revision_hash: revA, label: 2 },
      }),
    ).toThrow(/cannot be combined/);

    expect(() =>
      checkedObservationGetRequest({
        table_id: validPage.table_id,
        limit: 50,
        find: { source_id: sourceAId, result_id: resultAId, revision_hash: revA, label: 2 },
      }),
    ).toThrow(/cannot be combined/);
  });

  it("distinguishes finite zero from recorded null and missing and rejects invalid value/status pairs", () => {
    const parsed = checkedObservationTablePage(validPage, validPage.table_id);
    expect(parsed.rows[0]).toMatchObject({ value: 0, status: "value" });
    expect(parsed.rows[1]).toMatchObject({ value: null, status: "null" });
    expect(parsed.rows[2]).toMatchObject({ value: null, status: "missing" });

    expect(() =>
      checkedObservationTablePage({
        ...validPage,
        rows: [{ ...validPage.rows[0], value: null, status: "value" }],
      }),
    ).toThrow(/finite/);

    expect(() =>
      checkedObservationTablePage({
        ...validPage,
        rows: [{ ...validPage.rows[1], value: 0, status: "null" }],
      }),
    ).toThrow(/null value/);

    expect(() =>
      checkedObservationTablePage({
        ...validPage,
        rows: [{ ...validPage.rows[2], value: 0, status: "missing" }],
      }),
    ).toThrow(/null value/);
  });

  it("keeps compound row identities distinct across fields with reused label numbers", () => {
    const key1 = observationRowKey({ source_id: "src-a", result_id: "res-a", revision_hash: "rev-a", label: 1 });
    const key2 = observationRowKey({ source_id: "src-b", result_id: "res-b", revision_hash: "rev-b", label: 1 });
    expect(key1).not.toBe(key2);
  });

  it("validates create, list, and find responses fail-closed", () => {
    expect(checkedObservationCreateResponse({ table_id: validPage.table_id })).toEqual({ table_id: validPage.table_id });
    expect(
      checkedObservationListResponse({
        tables: [{ table_id: validPage.table_id, created_at: validPage.created_at, total: 3 }],
        total: 1,
        offset: 0,
        limit: 50,
      }).tables,
    ).toHaveLength(1);

    const target = { source_id: sourceAId, result_id: resultAId, revision_hash: revA, label: 2 };
    const found = checkedObservationFindResponse(
      { ...validPage, offset: 1, limit: 1, rows: [validPage.rows[1]] },
      validPage.table_id,
      target,
    );
    expect(found.offset).toBe(1);
    expect(() =>
      checkedObservationFindResponse(
        { ...validPage, offset: 0, limit: 1, rows: [validPage.rows[0]] },
        validPage.table_id,
        target,
      ),
    ).toThrow(/different object/);
  });

  it("binds indexed schema and table identity together without falling back to the v1 locator", () => {
    const indexed = { ...bindingA, result_schema: "loci.research-result/v2" as const,
      label_sha256: "9".repeat(64), object_table: { schema: "loci.object-table/v1" as const,
        bytes: 8192, count: 3, sha256: "8".repeat(64) } };
    const page = checkedObservationTablePage({ ...validPage, bindings: [indexed] });
    expect(page.bindings[0]).toEqual(indexed);
    const liveIndexed: ResearchSnapshot = { ...snapshot, results: [
      { ...snapshot.results[0], schema: "loci.research-result/v2", kind: "large-components" },
    ] };
    expect(() => resolveObservationNavigationTarget(snapshot, page, validPage.rows[0])).toThrow(/format/);
    expect(() => resolveObservationNavigationTarget(liveIndexed, validPage, validPage.rows[0])).toThrow(/format/);
    expect(() => resolveObservationNavigationTarget(liveIndexed, page, validPage.rows[0])).toThrow(/indexed result/);
    for (const corrupt of [{ object_table: undefined }, { result_schema: undefined }, { label_sha256: "invalid" }]) {
      expect(() => checkedObservationTablePage({ ...validPage, bindings: [{ ...indexed, ...corrupt }] })).toThrow(/indexed/);
    }
    expect(checkedObservationCatalogRequest({ result_ids: [resultAId] })).toEqual({ result_ids: [resultAId] });
    expect(() => checkedObservationCatalogRequest({ result_ids: [resultAId, resultAId] })).toThrow(/distinct/);
  });

  it("resolves exact navigation targets and refuses stale source SHA or revision mismatches", () => {
    const resolved = resolveObservationNavigationTarget(snapshot, validPage, validPage.rows[0]);
    expect(resolved.channelIndex).toBe(1);
    expect(resolved.baseZ).toBe(2);
    expect(resolved.t).toBe(0);

    const changedShaSnapshot: ResearchSnapshot = {
      ...snapshot,
      sources: [{ ...snapshot.sources[0], sha256: "f".repeat(64) }],
    };
    expect(() =>
      resolveObservationNavigationTarget(changedShaSnapshot, validPage, validPage.rows[0]),
    ).toThrow(/changed fingerprint/);

    const changedRevSnapshot: ResearchSnapshot = {
      ...snapshot,
      results: [{ ...snapshot.results[0], revision_hash: "e".repeat(64) }],
    };
    expect(() =>
      resolveObservationNavigationTarget(changedRevSnapshot, validPage, validPage.rows[0]),
    ).toThrow(/unavailable/);

    const drift = describeObservationSnapshotDrift(changedShaSnapshot, validPage.bindings);
    expect(drift).toHaveLength(1);
    expect(drift[0].reasons).toContain("source fingerprint changed");
  });

  it("validates plot requests and plot responses fail-closed", () => {
    expect(checkedObservationPlotRequest({ table_id: validPage.table_id })).toEqual({
      table_id: validPage.table_id,
    });
    expect(checkedObservationPlotRequest({ table_id: validPage.table_id, max_points: 100 })).toEqual({
      table_id: validPage.table_id,
      max_points: 100,
    });
    expect(() =>
      checkedObservationPlotRequest({ table_id: validPage.table_id, max_points: 501 }),
    ).toThrow(/500/);
    expect(() =>
      checkedObservationPlotRequest({ table_id: validPage.table_id, extra: true }),
    ).toThrow(/unsupported/);

    const validPlot: ObservationPlotResponse = {
      schema: OBSERVATION_PLOT_SCHEMA,
      table_id: validPage.table_id,
      report_hash: "a".repeat(64),
      created_at: validPage.created_at,
      endpoint: {
        schema: "loci.intensity-endpoint/v1",
        kind: "raw-channel-intensity",
        statistic: "mean",
        unit: "source-intensity",
        compartment: "object",
      },
      declaration: { channel: "GFP", acquisition_context: "Same laser", rationale: "Comparable" },
      aggregation: { object_to_image: "equal weight" },
      bindings: [bindingA],
      features: [featureA],
      denominators: {
        total_objects: 3,
        valid_objects: 1,
        null_objects: 1,
        missing_objects: 1,
        field_count: 1,
        valid_field_count: 1,
        unassigned_field_count: 0,
        condition_count: 1,
        declared_replicate_count: 1,
        valid_replicate_count: 1,
      },
      distribution: {
        kind: "ecdf",
        quantiles: { method: "linear-interpolation-r7", min: 0, q25: 0, median: 0, q75: 0, max: 0 },
        sampled: false,
        sampling_policy: "all-valid-observations",
        displayed_count: 1,
        total_valid_count: 1,
        max_points: 240,
        points: [
          {
            source_id: sourceAId,
            result_id: resultAId,
            revision_hash: revA,
            label: 1,
            feature_id: featureA.id,
            value: 0,
            row_index: 0,
            rank: 1,
            ecdf_fraction: 1,
            condition: "Control",
            condition_rank: 1,
            condition_ecdf_fraction: 1,
            biological_replicate: "R1",
          },
        ],
        representatives: [
          {
            roles: ["min", "q25", "median", "q75", "max"],
            source_id: sourceAId,
            result_id: resultAId,
            revision_hash: revA,
            label: 1,
            feature_id: featureA.id,
            value: 0,
            row_index: 0,
            rank: 1,
            ecdf_fraction: 1,
            condition: "Control",
            condition_rank: 1,
            condition_ecdf_fraction: 1,
            biological_replicate: "R1",
          },
        ],
        condition_curves: [
          {
            condition: "Control",
            total_objects: 3,
            valid_objects: 1,
            null_objects: 1,
            missing_objects: 1,
            unique_value_count: 1,
            quantiles: { method: "linear-interpolation-r7", min: 0, q25: 0, median: 0, q75: 0, max: 0 },
            sampled: false,
            displayed_count: 1,
            steps: [[0, 1]],
          },
        ],
      },
      conditions: [
        {
          condition: "Control",
          mean: 0,
          sd: null,
          object_count: 3,
          valid_object_count: 1,
          image_count: 1,
          valid_image_count: 1,
          declared_replicate_count: 1,
          valid_replicate_count: 1,
          unassigned_image_count: 0,
        },
      ],
      replicates: [
        {
          condition: "Control",
          biological_replicate: "R1",
          mean: 0,
          object_count: 3,
          valid_object_count: 1,
          image_count: 1,
          valid_image_count: 1,
        },
      ],
      images: [
        {
          result_id: resultAId,
          source_id: sourceAId,
          revision_hash: revA,
          ...bindingA.sample_document.data,
          object_count: 3,
          valid_object_count: 1,
          null_object_count: 1,
          missing_object_count: 1,
          mean: 0,
          included: true,
          reason: "included",
        },
      ],
    };

    expect(checkedObservationPlotResponse(validPlot, validPage.table_id).denominators.valid_objects).toBe(1);
    expect(() =>
      checkedObservationPlotResponse({
        ...validPlot,
        denominators: { ...validPlot.denominators, null_objects: 2 },
      }),
    ).toThrow(/denominators/);
    expect(() =>
      checkedObservationPlotResponse({
        ...validPlot,
        distribution: { ...validPlot.distribution, sampled: true },
      }),
    ).toThrow(/metadata/);
    expect(() =>
      checkedObservationPlotResponse({
        ...validPlot,
        conditions: [{ ...validPlot.conditions[0], mean: Number.NaN }],
      }),
    ).toThrow(/Condition/);

    // Reject per-rank tie bug (identical x with different ecdf_fraction) and duplicate step x
    const tiedPlot: ObservationPlotResponse = {
      ...validPlot,
      denominators: { ...validPlot.denominators, total_objects: 2, valid_objects: 2, null_objects: 0, missing_objects: 0 },
      distribution: {
        ...validPlot.distribution,
        displayed_count: 2,
        total_valid_count: 2,
        points: [
          { ...validPlot.distribution.points[0], label: 1, value: 10, row_index: 0, rank: 1, ecdf_fraction: 1, condition_rank: 1, condition_ecdf_fraction: 1 },
          { ...validPlot.distribution.points[0], label: 2, value: 10, row_index: 1, rank: 2, ecdf_fraction: 1, condition_rank: 2, condition_ecdf_fraction: 1 },
        ],
        representatives: [
          { ...validPlot.distribution.representatives[0], label: 1, value: 10, row_index: 0, rank: 1, ecdf_fraction: 1, condition_rank: 1, condition_ecdf_fraction: 1 },
        ],
        condition_curves: [
          {
            ...validPlot.distribution.condition_curves[0],
            total_objects: 2, valid_objects: 2, null_objects: 0, missing_objects: 0,
            unique_value_count: 1, displayed_count: 1, sampled: false, steps: [[10, 1]],
          },
        ],
      },
    };
    expect(checkedObservationPlotResponse(tiedPlot).distribution.points[0].ecdf_fraction).toBe(1);
    expect(() =>
      checkedObservationPlotResponse({
        ...tiedPlot,
        distribution: {
          ...tiedPlot.distribution,
          points: [
            { ...tiedPlot.distribution.points[0], ecdf_fraction: 0.5, condition_ecdf_fraction: 0.5 },
            tiedPlot.distribution.points[1],
          ],
        },
      }),
    ).toThrow(/Tied values/);
    expect(() =>
      checkedObservationPlotResponse({
        ...tiedPlot,
        distribution: {
          ...tiedPlot.distribution,
          condition_curves: [
            { ...tiedPlot.distribution.condition_curves[0], unique_value_count: 2, displayed_count: 2, steps: [[10, 0.5], [10, 1]] },
          ],
        },
      }),
    ).toThrow(/strictly increasing/);
  });
});
