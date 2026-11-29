// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  OBSERVATION_PLOT_SCHEMA,
  observationRowKey,
  type ObservationBinding,
  type ObservationFeature,
  type ObservationPlotResponse,
} from "../shared/observation-contracts";
import { StudyCellsPlot } from "./StudyCellsPlot";

afterEach(cleanup);

const src1 = "a".repeat(32);
const src2 = "b".repeat(32);
const src3 = "c".repeat(32);
const res1 = "1".repeat(32);
const res2 = "2".repeat(32);
const res3 = "3".repeat(32);
const rev1 = "d1".repeat(32);
const rev2 = "d2".repeat(32);
const rev3 = "d3".repeat(32);

const feat1: ObservationFeature = {
  id: "f1", source_id: src1, channel_index: 1, channel_name: "GFP", compartment: "object", statistic: "mean", unit: "source-intensity",
};
const feat2: ObservationFeature = {
  id: "f2", source_id: src2, channel_index: 0, channel_name: "GFP", compartment: "object", statistic: "mean", unit: "source-intensity",
};
const feat3: ObservationFeature = {
  id: "f3", source_id: src3, channel_index: 0, channel_name: "GFP", compartment: "object", statistic: "mean", unit: "source-intensity",
};

const bind1: ObservationBinding = {
  source_id: src1, source_sha256: "e1".repeat(32), source_name: "Field A1.ome.tif", result_id: res1, revision_hash: rev1,
  review: { disposition: "reviewed", review_sha256: "f1".repeat(32) },
  sample_document: { revision: 1, data: { study: "Uneven", sample: "S1", condition: "A", biological_replicate: "R1", plate: null, well: "A01" } },
  geometry: { axes: "YX", unit: "um" }, selection: { level: 0, t: 0, c: 0, z: 0, x: 0, y: 0, width: 64, height: 64 }, shape: [64, 64], feature_id: feat1.id,
};
const bind2: ObservationBinding = {
  source_id: src2, source_sha256: "e2".repeat(32), source_name: "Field A2.ome.tif", result_id: res2, revision_hash: rev2,
  review: { disposition: "reviewed", review_sha256: "f2".repeat(32) },
  sample_document: { revision: 1, data: { study: "Uneven", sample: "S2", condition: "A", biological_replicate: "R2", plate: null, well: "A02" } },
  geometry: { axes: "YX", unit: "um" }, selection: { level: 0, t: 0, c: 0, z: 0, x: 0, y: 0, width: 64, height: 64 }, shape: [64, 64], feature_id: feat2.id,
};
const bind3: ObservationBinding = {
  source_id: src3, source_sha256: "e3".repeat(32), source_name: "Field B1.ome.tif", result_id: res3, revision_hash: rev3,
  review: { disposition: "reviewed", review_sha256: "f3".repeat(32) },
  sample_document: { revision: 1, data: { study: "Uneven", sample: "S3", condition: "B", biological_replicate: null, plate: null, well: "B01" } },
  geometry: { axes: "YX", unit: "um" }, selection: { level: 0, t: 0, c: 0, z: 0, x: 0, y: 0, width: 64, height: 64 }, shape: [64, 64], feature_id: feat3.id,
};

function makePlot(overrides: Partial<ObservationPlotResponse> = {}): ObservationPlotResponse {
  // Repeated label #1 across all 3 fields; Field A1 has 101 tied values at 10, Field A2 has 1 at 40, Field B1 has 1 at 999
  const pt1 = {
    source_id: src1, result_id: res1, revision_hash: rev1, label: 1, feature_id: feat1.id,
    value: 10, row_index: 0, rank: 1, ecdf_fraction: 101 / 103,
    condition: "A", condition_rank: 1, condition_ecdf_fraction: 101 / 102, biological_replicate: "R1",
  };
  const pt2 = {
    source_id: src2, result_id: res2, revision_hash: rev2, label: 1, feature_id: feat2.id,
    value: 40, row_index: 102, rank: 102, ecdf_fraction: 102 / 103,
    condition: "A", condition_rank: 102, condition_ecdf_fraction: 1.0, biological_replicate: "R2",
  };
  const pt3 = {
    source_id: src3, result_id: res3, revision_hash: rev3, label: 1, feature_id: feat3.id,
    value: 999, row_index: 103, rank: 103, ecdf_fraction: 1.0,
    condition: "B", condition_rank: 1, condition_ecdf_fraction: 1.0, biological_replicate: null,
  };
  return {
    schema: OBSERVATION_PLOT_SCHEMA,
    table_id: "5".repeat(32),
    report_hash: "9".repeat(64),
    created_at: "2026-11-28T17:00:00Z",
    endpoint: {
      schema: "loci.intensity-endpoint/v1",
      kind: "raw-channel-intensity",
      statistic: "mean",
      unit: "source-intensity",
      compartment: "object",
    },
    declaration: { channel: "GFP", acquisition_context: "Matched", rationale: "Test" },
    aggregation: {
      object_to_image: "equal weight of finite stored object means",
      missing_replicate: "unassigned; excluded from condition estimates",
    },
    bindings: [bind1, bind2, bind3],
    features: [feat1, feat2, feat3],
    denominators: {
      total_objects: 105,
      valid_objects: 103,
      null_objects: 1,
      missing_objects: 1,
      field_count: 3,
      valid_field_count: 3,
      unassigned_field_count: 1,
      condition_count: 2,
      declared_replicate_count: 2,
      valid_replicate_count: 2,
    },
    distribution: {
      kind: "ecdf",
      quantiles: { method: "linear-interpolation-r7", min: 10, q25: 10, median: 10, q75: 40, max: 999 },
      sampled: true,
      sampling_policy: "evenly-spaced-order-statistics",
      displayed_count: 3,
      total_valid_count: 103,
      max_points: 3,
      points: [pt1, pt2, pt3],
      representatives: [
        { roles: ["min", "q25", "median"], ...pt1 },
        { roles: ["q75"], ...pt2 },
        { roles: ["max"], ...pt3 },
      ],
      condition_curves: [
        {
          condition: "A", total_objects: 104, valid_objects: 102, null_objects: 1, missing_objects: 1,
          unique_value_count: 2,
          quantiles: { method: "linear-interpolation-r7", min: 10, q25: 10, median: 10, q75: 10, max: 40 },
          sampled: false, displayed_count: 2, steps: [[10, 101 / 102], [40, 1]],
        },
        {
          condition: "B", total_objects: 1, valid_objects: 1, null_objects: 0, missing_objects: 0,
          unique_value_count: 1,
          quantiles: { method: "linear-interpolation-r7", min: 999, q25: 999, median: 999, q75: 999, max: 999 },
          sampled: false, displayed_count: 1, steps: [[999, 1]],
        },
      ],
    },
    conditions: [
      {
        condition: "A", mean: 25, sd: 21.213203435596427, object_count: 104, valid_object_count: 102,
        image_count: 2, valid_image_count: 2, declared_replicate_count: 2, valid_replicate_count: 2, unassigned_image_count: 0,
      },
      {
        condition: "B", mean: null, sd: null, object_count: 1, valid_object_count: 1,
        image_count: 1, valid_image_count: 1, declared_replicate_count: 0, valid_replicate_count: 0, unassigned_image_count: 1,
      },
    ],
    replicates: [
      { condition: "A", biological_replicate: "R1", mean: 10, object_count: 103, valid_object_count: 101, image_count: 1, valid_image_count: 1 },
      { condition: "A", biological_replicate: "R2", mean: 40, object_count: 1, valid_object_count: 1, image_count: 1, valid_image_count: 1 },
    ],
    images: [
      {
        result_id: res1, source_id: src1, revision_hash: rev1, ...bind1.sample_document.data,
        object_count: 103, valid_object_count: 101, null_object_count: 1, missing_object_count: 1, mean: 10, included: true, reason: "included",
      },
      {
        result_id: res2, source_id: src2, revision_hash: rev2, ...bind2.sample_document.data,
        object_count: 1, valid_object_count: 1, null_object_count: 0, missing_object_count: 0, mean: 40, included: true, reason: "included",
      },
      {
        result_id: res3, source_id: src3, revision_hash: rev3, ...bind3.sample_document.data,
        object_count: 1, valid_object_count: 1, null_object_count: 0, missing_object_count: 0, mean: 999, included: true, reason: "missing-biological-replicate",
      },
    ],
    ...overrides,
  };
}

describe("StudyCellsPlot", () => {
  it("displays all-page denominators, distinguishes bounded sample from full population, keeps reused labels distinct, and supports keyboard selection + numeric alternative", () => {
    const plot = makePlot();
    const onSelectPoint = vi.fn();
    render(
      <StudyCellsPlot
        plot={plot}
        loading={false}
        error=""
        selectedRowKey={null}
        onSelectPoint={onSelectPoint}
      />,
    );

    const section = screen.getByRole("region", { name: "Cell distribution and condition summary" });
    expect(section).toHaveAttribute("data-cells-plot-sampled", "true");
    expect(screen.getByText(/Displayed interactive points: 3 of 103 valid objects/)).toBeVisible();
    expect(screen.getByText(/all 105 saved rows across all pages/)).toBeVisible();

    // Denominators across all pages
    expect(section.querySelector('[data-denominator="total-objects"] dd')).toHaveTextContent("105");
    expect(section.querySelector('[data-denominator="valid-objects"] dd')).toHaveTextContent("103");
    expect(section.querySelector('[data-denominator="null-objects"] dd')).toHaveTextContent("1");
    expect(section.querySelector('[data-denominator="missing-objects"] dd')).toHaveTextContent("1");

    // Repeated label #1 across 3 fields stay distinct by compound key
    const circles = Array.from(section.querySelectorAll<SVGCircleElement>("circle[data-plot-point-key]"));
    expect(circles).toHaveLength(3);
    expect(new Set(circles.map((node) => node.getAttribute("data-plot-point-key"))).size).toBe(3);

    // Keyboard navigation: focus first point -> ArrowRight -> End -> Enter selects exact Field B1 #1
    circles[0].focus();
    fireEvent.keyDown(circles[0], { key: "ArrowRight" });
    expect(document.activeElement).toBe(circles[1]);
    fireEvent.keyDown(circles[1], { key: "End" });
    expect(document.activeElement).toBe(circles[2]);
    fireEvent.keyDown(circles[2], { key: "Enter" });
    expect(onSelectPoint).toHaveBeenCalledWith(plot.distribution.points[2]);

    // Accessible numeric alternative: locate observed Q3 representative (Field A2 #1)
    fireEvent.click(screen.getByText(/Observed quantile representatives/));
    const repButton = screen.getByRole("button", { name: /Locate observed Q3 \(75%\) object 1 in Field A2\.ome\.tif/ });
    fireEvent.click(repButton);
    expect(onSelectPoint).toHaveBeenCalledWith(expect.objectContaining({ source_id: src2, result_id: res2, revision_hash: rev2, label: 1 }));

    // Hierarchical means: Condition A shows replicate-weighted 25 (NOT object-pooled), Condition B stays Not estimable
    const condARow = section.querySelector('tr[data-condition-summary="A"]') as HTMLElement;
    const condBRow = section.querySelector('tr[data-condition-summary="B"]') as HTMLElement;
    expect(condARow).toHaveAttribute("data-condition-mean", "25");
    expect(within(condARow).getByText("25")).toBeVisible();
    expect(condBRow).toHaveAttribute("data-condition-mean", "null");
    expect(within(condBRow).getAllByText("Not estimable")).toHaveLength(2);
    expect(screen.getByText(/No statistical independence, significance test, or accuracy is claimed/)).toBeVisible();
  });

  it("handles unassigned-only studies (like BBBC039) honestly without fabricating replicates", () => {
    const base = makePlot();
    const pt = { ...base.distribution.points[2], condition: "Training field", ecdf_fraction: 1, condition_ecdf_fraction: 1, rank: 1, condition_rank: 1 };
    const unassignedPlot = makePlot({
      bindings: [bind3],
      features: [feat3],
      denominators: {
        total_objects: 1, valid_objects: 1, null_objects: 0, missing_objects: 0,
        field_count: 1, valid_field_count: 1, unassigned_field_count: 1,
        condition_count: 1, declared_replicate_count: 0, valid_replicate_count: 0,
      },
      distribution: {
        kind: "ecdf",
        quantiles: { method: "linear-interpolation-r7", min: 999, q25: 999, median: 999, q75: 999, max: 999 },
        sampled: false,
        sampling_policy: "all-valid-observations",
        displayed_count: 1,
        total_valid_count: 1,
        max_points: 240,
        points: [pt],
        representatives: [{ roles: ["min", "q25", "median", "q75", "max"], ...pt }],
        condition_curves: [{
          condition: "Training field", total_objects: 1, valid_objects: 1, null_objects: 0, missing_objects: 0,
          unique_value_count: 1,
          quantiles: { method: "linear-interpolation-r7", min: 999, q25: 999, median: 999, q75: 999, max: 999 },
          sampled: false, displayed_count: 1, steps: [[999, 1]],
        }],
      },
      conditions: [{
        condition: "Training field", mean: null, sd: null, object_count: 1, valid_object_count: 1,
        image_count: 1, valid_image_count: 1, declared_replicate_count: 0, valid_replicate_count: 0, unassigned_image_count: 1,
      }],
      replicates: [],
      images: [{ ...base.images[2], condition: "Training field" }],
    });

    render(
      <StudyCellsPlot
        plot={unassignedPlot}
        loading={false}
        error=""
        selectedRowKey={observationRowKey(pt)}
        onSelectPoint={vi.fn()}
      />,
    );

    expect(screen.getByText(/No declared biological replicates in this saved table/)).toBeVisible();
    expect(screen.getByText(/All 1 valid finite observed cells are plotted/)).toBeVisible();
  });

  it("renders a clear empty state when all saved rows are null or missing", () => {
    const emptyPlot = makePlot({
      denominators: {
        total_objects: 2, valid_objects: 0, null_objects: 1, missing_objects: 1,
        field_count: 1, valid_field_count: 0, unassigned_field_count: 1,
        condition_count: 1, declared_replicate_count: 0, valid_replicate_count: 0,
      },
      distribution: {
        kind: "ecdf", quantiles: null, sampled: false, sampling_policy: "all-valid-observations",
        displayed_count: 0, total_valid_count: 0, max_points: 240, points: [], representatives: [],
        condition_curves: [{
          condition: "Empty", total_objects: 2, valid_objects: 0, null_objects: 1, missing_objects: 1,
          unique_value_count: 0,
          quantiles: null, sampled: false, displayed_count: 0, steps: [],
        }],
      },
      conditions: [{
        condition: "Empty", mean: null, sd: null, object_count: 2, valid_object_count: 0,
        image_count: 1, valid_image_count: 0, declared_replicate_count: 0, valid_replicate_count: 0, unassigned_image_count: 1,
      }],
      replicates: [],
      images: [{ ...makePlot().images[2], condition: "Empty", object_count: 2, valid_object_count: 0, null_object_count: 1, missing_object_count: 1, mean: null, reason: "no-valid-object-means" }],
    });

    render(
      <StudyCellsPlot
        plot={emptyPlot}
        loading={false}
        error=""
        selectedRowKey={null}
        onSelectPoint={vi.fn()}
      />,
    );

    expect(screen.getByText(/No finite raw-channel values are available to plot/)).toBeVisible();
  });

  it("shows exact upper ECDF F(x) on tied points, true step geometry, and truthful sparse disclosure when max_points < conditions", () => {
    const base = makePlot();
    const ptA = {
      source_id: src1, result_id: res1, revision_hash: rev1, label: 1, feature_id: feat1.id,
      value: 10, row_index: 0, rank: 1, ecdf_fraction: 5 / 6,
      condition: "A", condition_rank: 1, condition_ecdf_fraction: 1.0, biological_replicate: "R1",
    };
    const ptC = {
      source_id: src3, result_id: res3, revision_hash: rev3, label: 1, feature_id: feat3.id,
      value: 20, row_index: 5, rank: 6, ecdf_fraction: 1.0,
      condition: "C", condition_rank: 2, condition_ecdf_fraction: 1.0, biological_replicate: null,
    };
    const sparsePlot = makePlot({
      denominators: {
        total_objects: 6, valid_objects: 6, null_objects: 0, missing_objects: 0,
        field_count: 3, valid_field_count: 3, unassigned_field_count: 1,
        condition_count: 3, declared_replicate_count: 2, valid_replicate_count: 2,
      },
      distribution: {
        kind: "ecdf",
        quantiles: { method: "linear-interpolation-r7", min: 10, q25: 10, median: 10, q75: 10, max: 20 },
        sampled: true,
        sampling_policy: "evenly-spaced-order-statistics",
        displayed_count: 2,
        total_valid_count: 6,
        max_points: 2,
        points: [ptA, ptC],
        representatives: [
          { roles: ["min", "q25", "median", "q75"], ...ptA },
          { roles: ["max"], ...ptC },
        ],
        condition_curves: [
          {
            condition: "A", total_objects: 2, valid_objects: 2, null_objects: 0, missing_objects: 0,
            unique_value_count: 1,
            quantiles: { method: "linear-interpolation-r7", min: 10, q25: 10, median: 10, q75: 10, max: 10 },
            sampled: false, displayed_count: 1, steps: [[10, 1]],
          },
          {
            condition: "B", total_objects: 2, valid_objects: 2, null_objects: 0, missing_objects: 0,
            unique_value_count: 1,
            quantiles: { method: "linear-interpolation-r7", min: 10, q25: 10, median: 10, q75: 10, max: 10 },
            sampled: false, displayed_count: 1, steps: [[10, 1]],
          },
          {
            condition: "C", total_objects: 2, valid_objects: 2, null_objects: 0, missing_objects: 0,
            unique_value_count: 2,
            quantiles: { method: "linear-interpolation-r7", min: 10, q25: 12.5, median: 15, q75: 17.5, max: 20 },
            sampled: false, displayed_count: 2, steps: [[10, 0.5], [20, 1]],
          },
        ],
      },
      conditions: [
        { condition: "A", mean: 10, sd: null, object_count: 2, valid_object_count: 2, image_count: 1, valid_image_count: 1, declared_replicate_count: 1, valid_replicate_count: 1, unassigned_image_count: 0 },
        { condition: "B", mean: 10, sd: null, object_count: 2, valid_object_count: 2, image_count: 1, valid_image_count: 1, declared_replicate_count: 1, valid_replicate_count: 1, unassigned_image_count: 0 },
        { condition: "C", mean: null, sd: null, object_count: 2, valid_object_count: 2, image_count: 1, valid_image_count: 1, declared_replicate_count: 0, valid_replicate_count: 0, unassigned_image_count: 1 },
      ],
      replicates: [
        { condition: "A", biological_replicate: "R1", mean: 10, object_count: 2, valid_object_count: 2, image_count: 1, valid_image_count: 1 },
        { condition: "B", biological_replicate: "R1", mean: 10, object_count: 2, valid_object_count: 2, image_count: 1, valid_image_count: 1 },
      ],
      images: base.images,
    });

    render(
      <StudyCellsPlot
        plot={sparsePlot}
        loading={false}
        error=""
        selectedRowKey={null}
        onSelectPoint={vi.fn()}
      />,
    );

    // Truthful sparse disclosure: does NOT promise all conditions have selectable points
    expect(screen.getByText(/2 of 3 non-empty conditions have selectable points under the 2-point cap/)).toBeVisible();

    // Hover/focus on tied point A #1 shows upper F(x) = 83.3% (overall) and 100.0% (condition A) with ordinal 1
    const firstCircle = screen.getByRole("region", { name: "Saved raw-channel ECDF" })
      .querySelector(`circle[data-source-id="${src1}"][data-label="1"]`) as SVGCircleElement;
    fireEvent.focus(firstCircle);
    expect(screen.getByText(/Condition ECDF F\(x\) = 100\.0% \(ordinal 1\/2\) · Overall F\(x\) = 83\.3% \(ordinal 1\/6\)/)).toBeVisible();

    // Filter to unrepresented Condition B: SVG curve still renders (1 true step at x=10 -> 1.0) with truthful readout
    fireEvent.change(screen.getByRole("combobox", { name: "Filter cell distribution by condition" }), { target: { value: "B" } });
    const svg = screen.getByRole("region", { name: "Saved raw-channel ECDF" }).querySelector("svg.cells-ecdf-svg") as SVGSVGElement;
    expect(svg).toHaveAttribute("data-ecdf-curves", "1");
    expect(svg).toHaveAttribute("data-ecdf-points", "0");
    expect(svg.querySelector('path[data-curve-condition="B"]')).toHaveAttribute("data-curve-steps", "1");
    expect(screen.getByText(/Per-condition ECDF curve shown \(2 valid objects\); no individual observed points from "B" fall within the current 2-point display cap/)).toBeVisible();
  });
});
