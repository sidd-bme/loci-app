// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { StudyCellObservations } from "./StudyCellObservations";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ResearchDesktopApi, ResearchResult, ResearchSnapshot } from "../shared/research-contracts";
import type { IntensityCatalog, IntensityDescriptor } from "../shared/intensity-contracts";
import {
  OBSERVATION_PLOT_SCHEMA,
  observationRowKey,
  type ObservationBinding,
  type ObservationFeature,
  type ObservationPlotResponse,
  type ObservationRow,
  type ObservationTablePage,
} from "../shared/observation-contracts";
import { StudyCellGallery } from "./StudyCellGallery";
import { readGalleryCrop } from "./cell-gallery-crop";
import { StudyPairedConditions } from "./StudyPairedConditions";
import { StudyCellsPanel, type StudyCellsPanelProps } from "./StudyCellsPanel";

afterEach(cleanup);

const srcA = { id: "a".repeat(32), name: "Field A.ome.tiff", sha256: "1".repeat(64), metadata: { dimensions: { t: 1, c: 2, z: 3, y: 64, x: 64 } } };
const srcB = { id: "b".repeat(32), name: "Field B.ome.tiff", sha256: "2".repeat(64), metadata: { dimensions: { t: 1, c: 2, z: 3, y: 64, x: 64 } } };
const srcPending = { id: "c".repeat(32), name: "Field Pending.ome.tiff", sha256: "3".repeat(64), metadata: {} };
const srcUnassigned = { id: "d".repeat(32), name: "Field Unassigned.ome.tiff", sha256: "4".repeat(64), metadata: {} };

const resA: ResearchResult = {
  id: "e".repeat(32), revision_hash: "a1".repeat(32), source_id: srcA.id, source_sha256: srcA.sha256,
  kind: "segmentation", method_label: "Cellpose", object_count: 26, created_at: "2026-11-28T10:00:00Z",
  review: { disposition: "reviewed" }, selection: { level: 0, t: 0, c: 0, z: 1, x: 0, y: 0, width: 64, height: 64 },
  arrays: { labels: { shape: [64, 64] } },
};
const resB: ResearchResult = {
  id: "f".repeat(32), revision_hash: "b2".repeat(32), source_id: srcB.id, source_sha256: srcB.sha256,
  kind: "segmentation", method_label: "Cellpose", object_count: 2, created_at: "2026-11-28T10:05:00Z",
  review: { disposition: "reviewed" }, selection: { level: 0, t: 0, c: 1, z: 0, x: 0, y: 0, width: 64, height: 64 },
  arrays: { labels: { shape: [64, 64] } },
};
const resPending: ResearchResult = {
  id: "7".repeat(32), revision_hash: "c3".repeat(32), source_id: srcPending.id, source_sha256: srcPending.sha256,
  kind: "segmentation", object_count: 5, created_at: "2026-11-28T10:10:00Z", review: { disposition: "pending" },
};
const resUnassigned: ResearchResult = {
  id: "8".repeat(32), revision_hash: "d4".repeat(32), source_id: srcUnassigned.id, source_sha256: srcUnassigned.sha256,
  kind: "segmentation", object_count: 5, created_at: "2026-11-28T10:15:00Z", review: { disposition: "reviewed" },
};

const sampleDataA = { study: "Two-field study", sample: "S1", condition: "Control", biological_replicate: "R1", plate: "P1", well: "A01" };
const sampleDataB = { study: "Two-field study", sample: "S2", condition: "Treated", biological_replicate: null, plate: null, well: null };
const sampleDataPending = { study: "Two-field study", sample: "S3", condition: "Control", biological_replicate: "R2", plate: null, well: null };

const baseSnapshot: ResearchSnapshot = {
  project: { title: "Two-field study", project_id: "9".repeat(32) },
  sources: [srcA, srcB, srcPending, srcUnassigned],
  results: [resA, resB, resPending, resUnassigned],
  samples: [
    { id: srcA.id, revision: 1, data: sampleDataA },
    { id: srcB.id, revision: 1, data: sampleDataB },
    { id: srcPending.id, revision: 1, data: sampleDataPending },
  ],
  recipes: [], displays: [], selections: [], jobs: [], operations: {},
};

const descA: IntensityDescriptor = {
  id: "raw-gfp-a", label: "GFP mean", kind: "intensity", statistic: "mean", unit: "source-intensity", channel: "GFP",
};
const descB: IntensityDescriptor = {
  id: "raw-gfp-b", label: "GFP mean", kind: "intensity", statistic: "mean", unit: "source-intensity", channel: "GFP",
};

const featureA: ObservationFeature = {
  id: "feat-a", source_id: srcA.id, channel_index: 1, channel_name: "GFP", compartment: "object", statistic: "mean", unit: "source-intensity",
};
const featureB: ObservationFeature = {
  id: "feat-b", source_id: srcB.id, channel_index: 0, channel_name: "GFP", compartment: "object", statistic: "mean", unit: "source-intensity",
};
const bindingA: ObservationBinding = {
  source_id: srcA.id, source_sha256: srcA.sha256, source_name: srcA.name, result_id: resA.id, revision_hash: resA.revision_hash,
  review: { disposition: "reviewed", review_sha256: "e1".repeat(32) },
  sample_document: { revision: 1, data: sampleDataA },
  geometry: { axes: "YX", unit: "um" }, selection: resA.selection, shape: [64, 64], feature_id: featureA.id,
};
const bindingB: ObservationBinding = {
  source_id: srcB.id, source_sha256: srcB.sha256, source_name: srcB.name, result_id: resB.id, revision_hash: resB.revision_hash,
  review: { disposition: "reviewed", review_sha256: "e2".repeat(32) },
  sample_document: { revision: 1, data: sampleDataB },
  geometry: { axes: "YX", unit: "um" }, selection: resB.selection, shape: [64, 64], feature_id: featureB.id,
};

// 28 total rows: 26 from Field A (labels 1..26) + 2 from Field B (reused labels 1 and 2!)
const allRows: ObservationRow[] = [
  { source_id: srcA.id, result_id: resA.id, revision_hash: resA.revision_hash, label: 1, feature_id: featureA.id, value: 0, status: "value" },
  { source_id: srcA.id, result_id: resA.id, revision_hash: resA.revision_hash, label: 2, feature_id: featureA.id, value: null, status: "null" },
  { source_id: srcA.id, result_id: resA.id, revision_hash: resA.revision_hash, label: 3, feature_id: featureA.id, value: null, status: "missing" },
  ...Array.from({ length: 23 }, (_, idx): ObservationRow => ({
    source_id: srcA.id, result_id: resA.id, revision_hash: resA.revision_hash, label: idx + 4,
    feature_id: featureA.id, value: 100 + idx, status: "value",
  })),
  // Field B reuses label 1 and label 2!
  { source_id: srcB.id, result_id: resB.id, revision_hash: resB.revision_hash, label: 1, feature_id: featureB.id, value: 42.5, status: "value" },
  { source_id: srcB.id, result_id: resB.id, revision_hash: resB.revision_hash, label: 2, feature_id: featureB.id, value: 88.25, status: "value" },
];

const tableId = "5".repeat(32);

function buildMockPlot(treatedReplicate: string | null = null): ObservationPlotResponse {
  const treatedSample = { ...sampleDataB, biological_replicate: treatedReplicate };
  const treatedBinding = { ...bindingB, sample_document: { revision: 1, data: treatedSample } };
  const validRows = allRows
    .map((row, row_index) => ({
      row,
      row_index,
      binding: row.source_id === srcA.id ? bindingA : treatedBinding,
    }))
    .filter((entry) => entry.row.status === "value")
    .sort((a, b) => (a.row.value! - b.row.value!) || (a.row_index - b.row_index));
  const byCond = new Map<string, typeof validRows>();
  for (const entry of validRows) {
    const cond = entry.binding.sample_document.data.condition;
    const list = byCond.get(cond) ?? [];
    list.push(entry);
    byCond.set(cond, list);
  }
  const upperCount = (arr: number[], value: number) => {
    let count = 0;
    for (const v of arr) if (v <= value) count++;
    return count;
  };
  const uniqueSteps = (arr: number[]): Array<[number, number]> => {
    const out: Array<[number, number]> = [];
    for (let i = 0; i < arr.length; i++) {
      if (i + 1 === arr.length || arr[i + 1] !== arr[i]) out.push([arr[i], (i + 1) / arr.length]);
    }
    return out;
  };
  const vals = validRows.map((entry) => entry.row.value!);
  const points = validRows.map((entry, idx) => {
    const cond = entry.binding.sample_document.data.condition;
    const condList = byCond.get(cond)!;
    const condVals = condList.map((e) => e.row.value!);
    const condIdx = condList.indexOf(entry);
    return {
      source_id: entry.row.source_id,
      result_id: entry.row.result_id,
      revision_hash: entry.row.revision_hash,
      label: entry.row.label,
      feature_id: entry.row.feature_id,
      value: entry.row.value!,
      row_index: entry.row_index,
      rank: idx + 1,
      ecdf_fraction: upperCount(vals, entry.row.value!) / vals.length,
      condition: cond,
      condition_rank: condIdx + 1,
      condition_ecdf_fraction: upperCount(condVals, entry.row.value!) / condVals.length,
      biological_replicate: entry.binding.sample_document.data.biological_replicate,
    };
  });
  const q = (arr: number[]) => ({
    method: "linear-interpolation-r7" as const,
    min: arr[0],
    q25: arr[Math.floor((arr.length - 1) * 0.25)],
    median: arr[Math.floor((arr.length - 1) * 0.5)],
    q75: arr[Math.floor((arr.length - 1) * 0.75)],
    max: arr[arr.length - 1],
  });
  const meanA = validRows.filter((e) => e.row.source_id === srcA.id).reduce((s, e) => s + e.row.value!, 0) / 24;
  const meanB = (42.5 + 88.25) / 2;
  return {
    schema: OBSERVATION_PLOT_SCHEMA,
    table_id: tableId,
    report_hash: "9".repeat(64),
    created_at: "2026-11-28T17:00:00Z",
    endpoint: { schema: "loci.intensity-endpoint/v1", kind: "raw-channel-intensity", statistic: "mean", unit: "source-intensity", compartment: "object" },
    declaration: { channel: "GFP fluorescence", acquisition_context: "Same exposure", rationale: "Matched optical path" },
    aggregation: { object_to_image: "equal weight" },
    bindings: [bindingA, treatedBinding],
    features: [featureA, featureB],
    denominators: {
      total_objects: allRows.length,
      valid_objects: validRows.length,
      null_objects: 1,
      missing_objects: 1,
      field_count: 2,
      valid_field_count: 2,
      unassigned_field_count: treatedReplicate ? 0 : 1,
      condition_count: 2,
      declared_replicate_count: treatedReplicate ? 2 : 1,
      valid_replicate_count: treatedReplicate ? 2 : 1,
    },
    distribution: {
      kind: "ecdf",
      quantiles: q(vals),
      sampled: false,
      sampling_policy: "all-valid-observations",
      displayed_count: points.length,
      total_valid_count: points.length,
      max_points: 240,
      points,
      representatives: [
        { roles: ["min"], ...points[0] },
        { roles: ["median"], ...points[Math.floor((points.length - 1) / 2)] },
        { roles: ["max"], ...points[points.length - 1] },
      ],
      condition_curves: ["Control", "Treated"].map((cond) => {
        const list = byCond.get(cond)!;
        const cVals = list.map((e) => e.row.value!);
        const steps = uniqueSteps(cVals);
        return {
          condition: cond,
          total_objects: cond === "Control" ? 26 : 2,
          valid_objects: list.length,
          null_objects: cond === "Control" ? 1 : 0,
          missing_objects: cond === "Control" ? 1 : 0,
          unique_value_count: steps.length,
          quantiles: q(cVals),
          sampled: false,
          displayed_count: steps.length,
          steps,
        };
      }),
    },
    conditions: [
      { condition: "Control", mean: meanA, sd: null, object_count: 26, valid_object_count: 24, image_count: 1, valid_image_count: 1, declared_replicate_count: 1, valid_replicate_count: 1, unassigned_image_count: 0 },
      { condition: "Treated", mean: treatedReplicate ? meanB : null, sd: null, object_count: 2, valid_object_count: 2, image_count: 1, valid_image_count: 1, declared_replicate_count: treatedReplicate ? 1 : 0, valid_replicate_count: treatedReplicate ? 1 : 0, unassigned_image_count: treatedReplicate ? 0 : 1 },
    ],
    replicates: [
      { condition: "Control", biological_replicate: "R1", mean: meanA, object_count: 26, valid_object_count: 24, image_count: 1, valid_image_count: 1 },
      ...(treatedReplicate === null ? [] : [
        { condition: "Treated", biological_replicate: treatedReplicate, mean: meanB, object_count: 2, valid_object_count: 2, image_count: 1, valid_image_count: 1 },
      ]),
    ],
    images: [
      { result_id: resA.id, source_id: srcA.id, revision_hash: resA.revision_hash, ...sampleDataA, object_count: 26, valid_object_count: 24, null_object_count: 1, missing_object_count: 1, mean: meanA, included: true, reason: "included" },
      { result_id: resB.id, source_id: srcB.id, revision_hash: resB.revision_hash, ...treatedSample, object_count: 2, valid_object_count: 2, null_object_count: 0, missing_object_count: 0, mean: meanB, included: true, reason: treatedReplicate ? "included" : "missing-biological-replicate" },
    ],
  };
}

function makeApi(options: {
  initialTables?: boolean;
  catalogOverride?: (resultIds: string[]) => IntensityCatalog;
  populationOperation?: (operation: string, payload: Record<string, unknown>) => unknown;
} = {}) {
  let hasTable = Boolean(options.initialTables);
  const execute = vi.fn(async (operation: string, payload: Record<string, unknown>) => {
    if (operation.startsWith("experiment_observations_population_") && options.populationOperation) {
      return options.populationOperation(operation, payload);
    }
    if (operation === "experiment_observations_catalog") {
      const ids = payload.result_ids as string[];
      if (options.catalogOverride) return options.catalogOverride(ids);
      return {
        schema: "loci.experiment-intensity-catalog/v1",
        results: ids.map((id) =>
          id === resA.id
            ? { result_id: resA.id, revision_hash: resA.revision_hash, source_id: srcA.id, name: srcA.name, review_status: "reviewed", descriptors: [descA], binding: {} }
            : { result_id: resB.id, revision_hash: resB.revision_hash, source_id: srcB.id, name: srcB.name, review_status: "reviewed", descriptors: [descB], binding: {} },
        ),
      } satisfies IntensityCatalog;
    }
    if (operation === "experiment_observations_list") {
      return {
        tables: hasTable ? [{ table_id: tableId, created_at: "2026-11-28T17:00:00Z", total: allRows.length }] : [],
        total: hasTable ? 1 : 0,
        offset: Number(payload.offset ?? 0),
        limit: Number(payload.limit ?? 50),
      };
    }
    if (operation === "experiment_observations_create") {
      hasTable = true;
      return { table_id: tableId };
    }
    if (operation === "experiment_observations_get") {
      if (payload.find) {
        expect(payload.offset).toBeUndefined();
        expect(payload.limit).toBeUndefined();
        const find = payload.find as { source_id: string; result_id: string; revision_hash: string; label: number };
        const index = allRows.findIndex(
          (row) =>
            row.source_id === find.source_id &&
            row.result_id === find.result_id &&
            row.revision_hash === find.revision_hash &&
            row.label === find.label,
        );
        if (index < 0) throw new Error("Object not found in this saved cell table.");
        return {
          table_id: tableId,
          created_at: "2026-11-28T17:00:00Z",
          total: allRows.length,
          offset: index,
          limit: 1,
          bindings: [bindingA, bindingB],
          features: [featureA, featureB],
          rows: [allRows[index]],
        } satisfies ObservationTablePage;
      }
      const offset = Number(payload.offset ?? 0);
      const limit = Number(payload.limit ?? 50);
      return {
        table_id: tableId,
        created_at: "2026-11-28T17:00:00Z",
        total: allRows.length,
        offset,
        limit,
        bindings: [bindingA, bindingB],
        features: [featureA, featureB],
        rows: allRows.slice(offset, offset + limit),
      } satisfies ObservationTablePage;
    }
    if (operation === "experiment_observations_plot") {
      return buildMockPlot();
    }
    throw new Error(`Unexpected operation: ${operation}`);
  });
  const api = {
    execute,
    getSnapshot: vi.fn().mockResolvedValue(baseSnapshot),
  } as unknown as ResearchDesktopApi;
  return { api, execute };
}

function mount(overrides: Partial<StudyCellsPanelProps> = {}, apiOptions?: Parameters<typeof makeApi>[0]) {
  const { api, execute } = makeApi(apiOptions);
  const onLocateRow = vi.fn();
  const onSnapshot = vi.fn();
  const props: StudyCellsPanelProps = {
    api,
    snapshot: baseSnapshot,
    active: true,
    onLocateRow,
    onSnapshot,
    ...overrides,
  };
  return { ...render(<StudyCellsPanel {...props} />), api, execute, onLocateRow, onSnapshot, props };
}

describe("StudyCellsPanel", () => {
  it("shows a zero count only after the list succeeds, including a retry", async () => {
    const { api } = makeApi();
    const execute = api.execute;
    let fail!: () => void;
    let first = true;
    api.execute = async (op, payload, options) => {
      if (op === "experiment_observations_list" && first) {
        first = false;
        await new Promise<void>(resolve => { fail = resolve; });
        throw new Error("Read failed");
      }
      return execute(op, payload, options);
    };
    mount({ api });
    const picker = screen.getByRole("combobox", { name: "Saved cell table" });
    expect(picker).toHaveTextContent("Loading tables…");
    expect(picker.closest("label")).not.toHaveTextContent("(0)");
    await act(async () => fail());
    expect(picker).toHaveTextContent("Could not load tables");
    expect(screen.getByRole("alert")).toBeVisible();
    expect(picker.closest("label")).not.toHaveTextContent("(0)");
    fireEvent.click(screen.getByRole("button", { name: "Refresh tables" }));
    await waitFor(() => expect(picker).toHaveTextContent("No saved cell tables"));
    expect(picker.closest("label")).toHaveTextContent("(0)");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("exports the selected saved table by identity and verifies the full receipt hash", async () => {
    const { api } = makeApi({ initialTables: true });
    const hash = tableId.repeat(2), planHash = "a".repeat(64);
    api.planCellTableExport = vi.fn().mockResolvedValue({ input_kind: "observation_table", report_id: tableId,
      report_hash: hash, plan_hash: planHash, status: { current: false, changes: [] } });
    api.exportCellTable = vi.fn().mockResolvedValue({ report_hash: hash, basename: "Cells" });
    api.cancelDataExport = vi.fn();
    mount({ api });
    const region = await screen.findByRole("region", { name: "Saved cell table" });
    const button = within(region).getByRole("button", { name: "Export cell table…" });
    fireEvent.click(button);
    await within(region).findByText(/Saved Cells.*Current inputs have changed/u);
    expect(api.exportCellTable).toHaveBeenCalledWith(tableId, planHash, expect.stringMatching(/^scientific-export:/u));
    vi.mocked(api.exportCellTable).mockResolvedValueOnce({ schema: "loci.intensity-export-receipt/v1",
      report_hash: tableId + "0".repeat(32), manifest_sha256: hash, basename: "Cells" });
    fireEvent.click(button);
    await within(region).findByText(/receipt differs from the saved table/u);
  });

  it("enforces reviewed + sample-assigned eligibility, creates a cross-field cell table, and distinguishes zero, null, and missing", async () => {
    const view = mount();
    await waitFor(() => expect(view.execute).toHaveBeenCalledWith("experiment_observations_list", { offset: 0, limit: 50 }));

    // Ineligible fields are disabled with clear explanations
    expect(screen.getByRole("checkbox", { name: `Include field: ${srcPending.name}` })).toBeDisabled();
    expect(screen.getByText(/Review pending/)).toBeVisible();
    expect(screen.getByRole("checkbox", { name: `Include field: ${srcUnassigned.name}` })).toBeDisabled();
    expect(screen.getByText(/Assign study, sample, and condition/)).toBeVisible();

    // Select both eligible fields
    fireEvent.click(screen.getByRole("checkbox", { name: `Include field: ${srcA.name}` }));
    fireEvent.click(screen.getByRole("checkbox", { name: `Include field: ${srcB.name}` }));

    await screen.findByRole("option", { name: "Object mean" });
    fireEvent.change(screen.getByRole("combobox", { name: "Cell feature compartment" }), { target: { value: "object" } });
    fireEvent.change(screen.getByRole("combobox", { name: `Stored channel feature for ${srcA.name}` }), { target: { value: descA.id } });
    fireEvent.change(screen.getByRole("combobox", { name: `Stored channel feature for ${srcB.name}` }), { target: { value: descB.id } });
    fireEvent.change(screen.getByRole("textbox", { name: "Cells shared channel declaration" }), { target: { value: "GFP fluorescence" } });
    fireEvent.change(screen.getByRole("textbox", { name: "Cells acquisition context" }), { target: { value: "Same exposure" } });
    fireEvent.change(screen.getByRole("textbox", { name: "Cells comparability rationale" }), { target: { value: "Matched optical path" } });

    const createBtn = screen.getByRole("button", { name: "Create cell table" });
    expect(createBtn).toBeEnabled();
    fireEvent.click(createBtn);

    await waitFor(() =>
      expect(view.execute).toHaveBeenCalledWith("experiment_observations_create", {
        selections: [
          { result_id: resA.id, revision_hash: resA.revision_hash, metric_id: descA.id },
          { result_id: resB.id, revision_hash: resB.revision_hash, metric_id: descB.id },
        ],
        compartment: "object",
        policy: "one-revision-per-source",
        declaration: {
          channel: "GFP fluorescence",
          acquisition_context: "Same exposure",
          rationale: "Matched optical path",
        },
      }),
    );

    const tableRegion = await screen.findByRole("region", { name: "Saved cell table" });
    const observationsRegion = within(tableRegion).getByRole("region", { name: "Cell observations" });
    expect(within(observationsRegion).getAllByRole("columnheader").map(header => header.textContent))
      .toEqual(["Object", "Object mean Source intensity", "Field", "Sample & condition"]);
    expect(within(observationsRegion).getByRole("columnheader", { name: "Object mean Source intensity" })).toBeVisible();
    expect(within(observationsRegion).queryAllByText("source-intensity")).toHaveLength(0);
    const rows = within(observationsRegion).getAllByRole("row");
    // Header + 28 rows (default page size 50)
    expect(rows.length).toBe(29);

    // Distinct status badges: finite 0 vs Null (recorded) vs Missing (absent)
    const row1A = tableRegion.querySelector(`tr[data-source-id="${srcA.id}"][data-label="1"]`) as HTMLElement;
    const row2A = tableRegion.querySelector(`tr[data-source-id="${srcA.id}"][data-label="2"]`) as HTMLElement;
    const row3A = tableRegion.querySelector(`tr[data-source-id="${srcA.id}"][data-label="3"]`) as HTMLElement;
    const row1B = tableRegion.querySelector(`tr[data-source-id="${srcB.id}"][data-label="1"]`) as HTMLElement;
    expect(row1A).toHaveAttribute("data-observation-status", "value");
    expect(within(row1A).getByTitle(srcA.name)).toHaveTextContent(srcA.name);
    expect(within(row1A).getByText("0")).toBeVisible();
    expect(row2A).toHaveAttribute("data-observation-status", "null");
    expect(within(row2A).getByText("Null (recorded)")).toBeVisible();
    expect(row3A).toHaveAttribute("data-observation-status", "missing");
    expect(within(row3A).getByText("Missing (absent)")).toBeVisible();
    // Reused label #1 on Field B is a distinct row with distinct channel C1 vs Field A C2
    expect(row1B).toHaveAttribute("data-cell-row-key", observationRowKey(allRows[26]));
    expect(row1B.getAttribute("data-cell-row-key")).not.toBe(row1A.getAttribute("data-cell-row-key"));
    expect(within(row1A).getByText(/C2: GFP/)).toBeVisible();
    expect(within(row1B).getByText(/C1: GFP/)).toBeVisible();
    expect(within(row1A).getAllByRole("cell")[1]).toHaveTextContent("Z 2, T 1");
    expect(within(row1A).getAllByRole("cell")[1]).not.toHaveTextContent(/C\d/);
    expect(within(row1B).getAllByRole("cell")[1]).toHaveTextContent("Z 1, T 1");
  });

  it.each([
    { statistic: "median" },
    { unit: "counts" },
    { compartment: "nuclear" as const },
  ])("keeps different measurement definitions visible even across pages (%o)", difference => {
    const features = [featureA, { ...featureB, ...difference }];
    const page = {
      table_id: tableId, created_at: "2026-11-28T17:00:00Z", total: allRows.length,
      offset: 0, limit: 25, features, bindings: [bindingA, bindingB], rows: allRows.slice(0, 25),
    };
    const onLocate = vi.fn();
    render(<StudyCellObservations page={page} active disabled={false} selectedRowKey={null}
      features={new Map(features.map(f => [f.id, f]))} onLocate={onLocate} />);
    expect(screen.getByRole("columnheader", { name: "Measurement" })).toBeVisible();
    const first = within(screen.getAllByRole("row")[1]);
    expect(first.getByText("source-intensity")).toBeVisible();
    expect(first.getByText("Object, mean")).toBeVisible();
    const locate = first.getByRole("button", { name: `Locate object 1 in ${srcA.name}` });
    expect(locate).toHaveTextContent("#1");
    fireEvent.click(locate);
    expect(onLocate).toHaveBeenCalledWith(allRows[0]);
  });

  it("offers reviewed indexed parents and deletions in Cells and explains offline fields", async () => {
    const view = mount({ snapshot: { ...baseSnapshot,
      results: baseSnapshot.results.map(r => ({ ...r, schema: "loci.research-result/v2",
        kind: r === resB ? "large-corrected-labels" : "large-components" })),
    } });
    for (const src of [srcA, srcB]) fireEvent.click(screen.getByRole("checkbox", { name: `Include field: ${src.name}` }));
    expect(await screen.findByRole("option", { name: "Object mean" })).toBeVisible();
    expect(view.execute).toHaveBeenCalledWith("experiment_observations_catalog", { result_ids: [resA.id, resB.id] });
    expect(view.execute).not.toHaveBeenCalledWith("intensity_catalog", expect.anything());
    expect(screen.getByRole("checkbox", { name: `Include field: ${srcPending.name}` })).toBeDisabled();
    view.unmount();
    mount({ snapshot: { ...baseSnapshot, sources: [{ ...srcB, locator_state: "relink-required" }],
      results: [{ ...resB, schema: "loci.research-result/v2", kind: "large-components" }] } });
    expect(screen.getByRole("checkbox", { name: `Include field: ${srcB.name}` })).toBeDisabled();
    expect(screen.getByText("Relink the original source to verify this indexed field")).toBeVisible();
  });

  it("blocks creation when a selected field cannot supply the requested compartment feature", async () => {
    mount(
      {},
      {
        catalogOverride: (ids) => ({
          schema: "loci.experiment-intensity-catalog/v1",
          results: ids.map((id) =>
            id === resA.id
              ? { result_id: resA.id, revision_hash: resA.revision_hash, source_id: srcA.id, name: srcA.name, review_status: "reviewed", descriptors: [descA], binding: {} }
              : { result_id: resB.id, revision_hash: resB.revision_hash, source_id: srcB.id, name: srcB.name, review_status: "reviewed", descriptors: [], binding: {} },
          ),
        }),
      },
    );
    fireEvent.click(screen.getByRole("checkbox", { name: `Include field: ${srcA.name}` }));
    fireEvent.click(screen.getByRole("checkbox", { name: `Include field: ${srcB.name}` }));
    await screen.findByRole("option", { name: "Object mean" });
    fireEvent.change(screen.getByRole("combobox", { name: "Cell feature compartment" }), { target: { value: "object" } });

    expect(screen.getByText(/Field B\.ome\.tiff cannot supply a stored object raw-channel mean/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Create cell table" })).toBeDisabled();
  });

  it("supports bounded paging and off-page reverse find back to the unique reused-label row", async () => {
    const view = mount(
      {
        activeImageObject: {
          source_id: srcB.id,
          source_name: srcB.name,
          source_sha256: srcB.sha256,
          result_id: resB.id,
          revision_hash: resB.revision_hash,
          label: 1,
        },
      },
      { initialTables: true },
    );

    // Auto-opens saved table on active mount
    const tableRegion = await screen.findByRole("region", { name: "Saved cell table" });
    // Shrink page size to 25 so Field B label #1 (index 26) is OFF PAGE on page 2!
    fireEvent.change(screen.getByRole("combobox", { name: "Cell table page size" }), { target: { value: "25" } });
    await waitFor(() =>
      expect(view.execute).toHaveBeenCalledWith("experiment_observations_get", {
        table_id: tableId,
        offset: 0,
        limit: 25,
      }),
    );
    expect(tableRegion.querySelector(`tr[data-source-id="${srcB.id}"][data-label="1"]`)).toBeNull();

    // Reverse find Field B label #1 -> calls find WITHOUT offset/limit, then jumps to page 2 (offset 25)
    fireEvent.click(screen.getByRole("button", { name: `Find object 1 from ${srcB.name} in cell table` }));
    await waitFor(() =>
      expect(view.execute).toHaveBeenCalledWith("experiment_observations_get", {
        table_id: tableId,
        find: { source_id: srcB.id, result_id: resB.id, revision_hash: resB.revision_hash, label: 1 },
      }),
    );
    await waitFor(() =>
      expect(view.execute).toHaveBeenCalledWith("experiment_observations_get", {
        table_id: tableId,
        offset: 25,
        limit: 25,
      }),
    );

    const highlighted = tableRegion.querySelector(`tr[data-source-id="${srcB.id}"][data-label="1"]`) as HTMLElement;
    expect(highlighted).not.toBeNull();
    expect(highlighted).toHaveAttribute("data-selected", "true");
    expect(screen.getByText(/Located object #1 in Field B\.ome\.tiff \(row 27 of 28, page 2\)/)).toBeVisible();
  });

  it("stays anchored to its saved snapshot and shows non-destructive drift notice when live study changes", async () => {
    const view = mount({}, { initialTables: true });
    await screen.findByRole("region", { name: "Saved cell table" });

    // Live study source A fingerprint changes
    const driftedSnapshot: ResearchSnapshot = {
      ...baseSnapshot,
      sources: [{ ...srcA, sha256: "f".repeat(64) }, srcB, srcPending, srcUnassigned],
    };
    view.rerender(<StudyCellsPanel {...view.props} snapshot={driftedSnapshot} />);

    expect(screen.getByText(/Anchored to saved snapshot; live study inputs changed/)).toBeVisible();
    expect(screen.getByText(/source fingerprint changed/)).toBeVisible();
    // Saved rows remain intact
    expect(screen.getByRole("region", { name: "Saved cell table" }).querySelector(`tr[data-source-id="${srcA.id}"][data-label="1"]`)).not.toBeNull();
  });

  it("queries experiment_observations_plot once per table across pagination and takes a selected off-page plotted point to both table and image locate", async () => {
    const view = mount({}, { initialTables: true });
    const tableRegion = await screen.findByRole("region", { name: "Saved cell table" });
    const plotRegion = await screen.findByRole("region", { name: "Cell distribution and condition summary" });

    // Shrink page size to 25 so Field B label #1 (row 27) is OFF PAGE on page 2
    fireEvent.change(screen.getByRole("combobox", { name: "Cell table page size" }), { target: { value: "25" } });
    await waitFor(() =>
      expect(tableRegion.querySelector(`tr[data-source-id="${srcB.id}"][data-label="1"]`)).toBeNull(),
    );

    // One validated plot query for the table — pagination does NOT re-fetch it
    const plotCalls = view.execute.mock.calls.filter(([op]) => op === "experiment_observations_plot");
    expect(plotCalls).toHaveLength(1);
    expect(plotCalls[0][1]).toEqual({ table_id: tableId });

    // Activate Field B label #1 directly on the ECDF plot -> jumps to page 2 AND invokes onLocateRow!
    const fieldBPoint1 = plotRegion.querySelector(
      `circle[data-source-id="${srcB.id}"][data-result-id="${resB.id}"][data-label="1"]`,
    ) as SVGCircleElement;
    expect(fieldBPoint1).not.toBeNull();
    fireEvent.click(fieldBPoint1);

    await waitFor(() => {
      const row = tableRegion.querySelector(`tr[data-source-id="${srcB.id}"][data-label="1"]`);
      expect(row).not.toBeNull();
      expect(row).toHaveAttribute("data-selected", "true");
    });
    expect(view.onLocateRow).toHaveBeenCalledWith(
      expect.objectContaining({ table_id: tableId, offset: 25 }),
      expect.objectContaining({ source_id: srcB.id, result_id: resB.id, revision_hash: resB.revision_hash, label: 1 }),
    );
  });

  it("preserves one open Paired conditions card for the current table and isolates designs when switching tables", async () => {
    const first = { ...buildMockPlot("R2"), report_hash: tableId.repeat(2) };
    const secondId = "6".repeat(32);
    const second = { ...buildMockPlot("R3"), table_id: secondId, report_hash: secondId.repeat(2) };
    const plots = [first, second];
    const { api, execute } = makeApi({ initialTables: true });
    const fallback = execute.getMockImplementation()!;
    let completeSecondPlot!: (plot: ObservationPlotResponse) => void;
    const secondPlot = new Promise<ObservationPlotResponse>(resolve => { completeSecondPlot = resolve; });
    execute.mockImplementation(async (operation, payload) => {
      if (operation === "experiment_observations_list") {
        return { tables: plots.map(plot => ({
          table_id: plot.table_id, report_hash: plot.report_hash, created_at: plot.created_at, total: allRows.length,
        })), total: plots.length, offset: 0, limit: 50 };
      }
      const plot = plots.find(entry => entry.table_id === payload.table_id);
      if (plot && operation === "experiment_observations_get") {
        const page = await fallback(operation, payload) as ObservationTablePage;
        return { ...page, table_id: plot.table_id, bindings: plot.bindings };
      }
      if (plot && operation === "experiment_observations_plot") {
        return plot === second ? secondPlot : plot;
      }
      if (plot && operation === "experiment_observations_contrast_list") {
        expect(payload.report_hash).toBe(plot.report_hash);
        return { table_id: plot.table_id, report_hash: plot.report_hash, comparisons: [] };
      }
      return fallback(operation, payload);
    });
    const snapshot: ResearchSnapshot = {
      ...baseSnapshot,
      samples: baseSnapshot.samples.map(sample => sample.id === srcB.id
        ? { ...sample, data: first.bindings[1].sample_document.data } : sample),
    };
    let view!: ReturnType<typeof mount>;
    await act(async () => { view = mount({ api, snapshot }); });
    const picker = screen.getByRole("combobox", { name: "Saved cell table" });
    const pairingRegion = { name: "Paired replicate comparison" };
    const pairing = () => within(screen.getByRole("region", pairingRegion));
    const pairingButton = () => pairing().getByRole("button", { name: "Paired conditions" });
    const reference = () => pairing().getByLabelText("Reference condition");
    const comparison = () => pairing().getByLabelText("Comparison condition");
    const pairSelect = () => pairing().getByLabelText("Pair R1");

    const toggle = pairingButton();
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    await act(async () => { fireEvent.click(toggle); });
    expect(pairingButton()).toBe(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    fireEvent.change(reference(), { target: { value: "Control" } });
    fireEvent.change(comparison(), { target: { value: "Treated" } });
    fireEvent.change(pairSelect(), { target: { value: "R2" } });

    const refresh = screen.getByRole("button", { name: "Refresh tables" });
    await act(async () => { fireEvent.click(refresh); });
    await act(async () => { fireEvent.change(picker, { target: { value: tableId } }); });
    const pageSize = screen.getByRole("combobox", { name: "Cell table page size" });
    await act(async () => { fireEvent.change(pageSize, { target: { value: "25" } }); });

    // Live input drift hides the independent scatter card while keeping this saved report visible.
    const driftedSnapshot = { ...snapshot, sources: [{ ...srcA, sha256: "f".repeat(64) }, ...snapshot.sources.slice(1)] };
    view.rerender(<StudyCellsPanel {...view.props} snapshot={driftedSnapshot} />);
    expect(pairingButton()).toBe(toggle);
    view.rerender(<StudyCellsPanel {...view.props} snapshot={snapshot} />);
    expect(pairingButton()).toBe(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(reference()).toHaveValue("Control");
    expect(pairSelect()).toHaveValue("R2");
    expect(execute.mock.calls.filter(([op]) => op === "experiment_observations_plot")).toEqual([
      ["experiment_observations_plot", { table_id: tableId }],
    ]);
    expect(execute.mock.calls.filter(([op, args]) => op === "experiment_observations_get" && args.limit === 50)).toHaveLength(1);

    await act(async () => { fireEvent.change(picker, { target: { value: secondId } }); });
    expect(screen.getByRole("region", { name: "Saved cell table" })).toHaveAttribute("data-cells-table-id", secondId);
    expect(screen.queryByRole("region", pairingRegion)).toBeNull();
    await act(async () => { completeSecondPlot(second); });
    expect(pairingButton()).toHaveAttribute("aria-expanded", "false");
    await act(async () => { fireEvent.click(pairingButton()); });
    expect(reference()).toHaveValue("");
    expect(comparison()).toHaveValue("");
    fireEvent.change(reference(), { target: { value: "Control" } });
    fireEvent.change(comparison(), { target: { value: "Treated" } });
    expect(within(pairSelect()).queryByRole("option", { name: "R2" })).toBeNull();
    expect(within(pairSelect()).getByRole("option", { name: "R3" })).toBeInTheDocument();
    expect(execute).toHaveBeenCalledWith("experiment_observations_contrast_list", {
      table_id: secondId, report_hash: second.report_hash,
    });
  });

  it("previews, saves, reopens and locates an off-page member across repeated labels", async () => {
    const plot = buildMockPlot();
    const identity = "a".repeat(64);
    const members = [allRows[0], allRows[26]];
    const preview = {
      schema: "loci.observation-population/v1", table_id: tableId, report_hash: plot.report_hash,
      endpoint: plot.endpoint, range: { minimum: 0, maximum: 42.5, edge_policy: "include" },
      membership_sha256: "b".repeat(64),
      counts: { members: 2, finite: 26, null: 1, missing: 1 },
      fields: plot.bindings.map((binding, index) => ({
        source_id: binding.source_id, source_sha256: binding.source_sha256,
        result_id: binding.result_id, revision_hash: binding.revision_hash,
        feature: plot.features[index], metric_id: [descA, descB][index].id,
        counts: { members: 1, finite: index === 0 ? 24 : 2, null: 1 - index, missing: 1 - index },
      })),
    };
    const name = "Observed raw-mean interval";
    const populationId = identity.slice(0, 32);
    const population = { population_id: populationId, name };
    let list: typeof population[] = [];
    const view = mount({}, { initialTables: true, populationOperation: (operation, payload) => {
      expect(payload).toMatchObject({ table_id: tableId, report_hash: plot.report_hash });
      if (operation.endsWith("_list")) return { ...payload, populations: list };
      if (operation.endsWith("_preview")) return preview;
      if (operation.endsWith("_save")) {
        expect(payload).toMatchObject({ minimum: 0, maximum: 42.5, name, membership_sha256: preview.membership_sha256 });
        list = [population];
      } else expect(payload).toMatchObject({ population_id: populationId, offset: 0, limit: 25 });
      return {
        population_id: populationId,
        record: { ...preview, name, population_sha256: identity },
        offset: 0, limit: 25, rows: members,
      };
    } });
    await screen.findByRole("region", { name: "Saved cell table" });
    fireEvent.change(screen.getByRole("combobox", { name: "Cell table page size" }), { target: { value: "25" } });
    fireEvent.click(await screen.findByRole("button", { name: "Cell populations" }));
    const panel = screen.getByRole("region", { name: "Cell populations" });
    const lower = within(panel).getByLabelText("Lower bound");
    await waitFor(() => expect(lower).toBeEnabled());
    fireEvent.change(lower, { target: { value: "0" } });
    fireEvent.change(within(panel).getByLabelText("Upper bound"), { target: { value: "42.5" } });
    fireEvent.click(within(panel).getByRole("button", { name: "Preview range" }));
    expect(await within(panel).findByText("2 of 26 finite values in range")).toBeVisible();
    fireEvent.change(within(panel).getByLabelText("Population name"), { target: { value: name } });
    fireEvent.click(within(panel).getByRole("button", { name: "Save population" }));
    const picker = await within(panel).findByRole("combobox", { name: "Saved population" });
    expect(picker).toHaveValue(populationId);
    await waitFor(() => expect(picker).toBeEnabled());
    fireEvent.change(picker, { target: { value: "" } });
    expect(within(panel).queryByRole("region", { name: "Saved population members" })).toBeNull();
    await waitFor(() => expect(picker).toBeEnabled());
    fireEvent.change(picker, { target: { value: populationId } });
    const region = await within(panel).findByRole("region", { name: "Saved population members" });
    const locate = within(region).getByRole("button", { name: `Locate member #1 from ${srcB.name}` });
    fireEvent.click(locate);
    await waitFor(() => {
      expect(view.onLocateRow).toHaveBeenCalledWith(expect.objectContaining({ offset: 25 }), members[1]);
    });
    expect(view.execute).toHaveBeenCalledWith("experiment_observations_get", {
      table_id: tableId, find: { source_id: srcB.id, result_id: resB.id, revision_hash: resB.revision_hash, label: 1 },
    });
  });
});

describe("paired conditions", () => {
  it("requires an explicit mapping even for equal names, and binds late preview and reopened results to the draft", async () => {
    const plot = buildMockPlot();
    const rep = "R1";
    plot.replicates.push({...plot.replicates[0], condition: "Treated", mean: 0});
    plot.images[1] = {...plot.images[1], biological_replicate: rep, mean: 0};
    plot.conditions[1].unassigned_image_count = 0;
    const design = {name: "Pair", pairing_basis: "Declared in log", reference_condition: "Control",
      comparison_condition: "Treated", pairs: [{reference_replicate: rep, comparison_replicate: rep}]};
    const fields = plot.images.map(i => ({source_id: i.source_id, result_id: i.result_id, revision_hash: i.revision_hash,
      field_mean: i.mean, finite_objects: i.valid_object_count, total_objects: i.object_count,
      null_objects: i.null_object_count, missing_objects: i.missing_object_count, example_label: 2}));
    const delta = -plot.images[0].mean!;
    const response = {schema: "loci.paired-replicate-contrast/v1", table_id: plot.table_id, report_hash: plot.report_hash,
      comparison_sha256: "a".repeat(64), unit: plot.endpoint.unit, design, pairs: [{...design.pairs[0],
        reference_fields: [fields[0]], comparison_fields: [fields[1]], reference_mean: fields[0].field_mean,
        comparison_mean: 0, difference: delta}], summary: {declared_pairs: 1, complete_pairs: 1, mean_difference: delta,
        unpaired_reference: [], unpaired_comparison: [], unassigned_reference_fields: 0, unassigned_comparison_fields: 0}};
    const prefix = "experiment_observations_contrast_";
    let finish!: (raw: unknown) => void;
    let finishSave!: (raw: unknown) => void;
    const execute = vi.fn(async (op: string) => {
      if (op === prefix + "list") return {...response, comparisons: []};
      if (op === prefix + "preview") return new Promise(resolve => { finish = resolve; });
      if (op === prefix + "save") return new Promise(resolve => { finishSave = resolve; });
      return response;
    });
    const onLocate = vi.fn();
    const exportPairedComparison = vi.fn(async () => ({basename: "pair.json"}));
    render(<StudyPairedConditions api={{execute, exportPairedComparison} as unknown as ResearchDesktopApi} plot={plot}
      disabled={false} drafts={new Map()} onLocate={onLocate}/>);
    const change = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), {target: {value}});
    const click = (name: string) => fireEvent.click(screen.getByRole("button", {name}));
    click("Paired conditions");
    change("Reference condition", "Control");
    change("Comparison condition", "Treated");
    expect(screen.getByLabelText("Pair R1")).toHaveValue("");
    change("Comparison name", design.name);
    change("Pairing rationale", design.pairing_basis);
    expect(screen.getByText("Preview comparison")).toBeDisabled();
    change("Pair R1", rep);
    click("Preview comparison");
    change("Comparison name", "Edited during read");
    await act(async () => finish(response));
    expect(screen.queryByRole("region", {name: "Comparison results"})).toBeNull();
    expect(screen.getByLabelText("Comparison name")).toHaveValue("Edited during read");
    change("Comparison name", design.name);
    click("Preview comparison");
    await act(async () => finish({...response, design: {...design, name: "Wrong comparison"}}));
    expect(screen.getByRole("alert")).toHaveTextContent(/inconsistent/);
    click("Preview comparison");
    await act(async () => finish({...response, summary: {...response.summary, mean_difference: delta + 1}}));
    expect(screen.getByRole("alert")).toHaveTextContent(/inconsistent/);
    expect(screen.queryByRole("figure", {name: "Paired replicate differences"})).toBeNull();
    click("Preview comparison");
    await act(async () => finish(response));
    expect(screen.getByRole("region", {name: "Comparison results"})).toHaveTextContent("1 complete of 1 declared");
    expect(screen.queryByRole("button", {name: "Export paired comparison…"})).toBeNull();
    expect(screen.queryByRole("button", {name: "Export paired figure…"})).toBeNull();
    click("Save comparison");
    change("Comparison name", "Next draft");
    await act(async () => finishSave(response));
    expect(screen.getByLabelText("Comparison name")).toHaveValue("Next draft");
    expect(screen.getByLabelText("Saved comparisons")).toHaveValue("");
    expect(screen.queryByRole("region", {name: "Comparison results"})).toBeNull();
    expect(execute).toHaveBeenCalledWith(prefix + "save", {table_id: plot.table_id, report_hash: plot.report_hash,
      design, comparison_sha256: response.comparison_sha256});
    change("Saved comparisons", "");
    change("Saved comparisons", response.comparison_sha256);
    await screen.findByRole("region", {name: "Comparison results"});
    click("Export paired comparison…");
    await screen.findByText("Saved pair.json.");
    expect(exportPairedComparison).toHaveBeenCalledWith({table_id: plot.table_id, report_hash: plot.report_hash,
      comparison_sha256: response.comparison_sha256});
    exportPairedComparison.mockResolvedValueOnce({basename: "pair.svg"});
    click("Export paired figure…");
    await screen.findByText("Saved pair.svg.");
    expect(exportPairedComparison).toHaveBeenLastCalledWith({table_id: plot.table_id, report_hash: plot.report_hash,
      comparison_sha256: response.comparison_sha256, format: "svg"});
    fireEvent.click(screen.getByText("Fields (2)"));
    fireEvent.click(screen.getAllByRole("button", {name: "Locate example #2"})[1]);
    expect(onLocate).toHaveBeenCalledWith({source_id: srcB.id, result_id: resB.id, revision_hash: resB.revision_hash, label: 2});
  });
});

describe("saved-table object gallery", () => {
  const image = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAIklEQVR4nO3BAQ0AAADCoPdPbQ8HFAAAAAAAAAAAAAAA8G4wQAABiwCo9wAAAABJRU5ErkJggg==";
  function fixture() {
    const plot = buildMockPlot();
    const sources = [srcA, srcB].map(source => ({
      ...source, source_kind: "native" as const, metadata: { ...source.metadata,
        levels: [{ index: 0, dimensions: { ...source.metadata.dimensions, x: 256, y: 256 } }] },
    }));
    const geometry = { axes: "YX", unit: "pixel", affine: [[1,0,0,11],[0,1,0,17],[0,0,1,0],[0,0,0,1]] };
    const results = [resA, resB].map(result => ({ ...result, geometry, arrays: { labels: { shape: [80, 90] } },
      selection: { ...result.selection!, x: 11, y: 17, width: 90, height: 80 } }));
    plot.bindings = plot.bindings.map((binding, i) => ({ ...binding, geometry, shape: [80, 90], selection: results[i].selection }));
    // Equal-valued objects with the same label on distinct fields own distinct tiles.
    plot.distribution.representatives = results.map((result, i) => ({
      ...plot.distribution.points.find(p => p.result_id === result.id)!,
      label: 1, value: 42.5, roles: i === 0 ? ["min", "q25", "median", "q75"] : ["max"],
    }));
    const snapshot = { ...baseSnapshot, results, sources };
    const execute = vi.fn<ResearchDesktopApi["execute"]>(async (op, req) => {
      if (op === "population_locate") return { ...req, point_index: [79, 1] };
      expect(op).toEqual("view");
      const source = sources.find(s => s.id === req.source_id)!;
      const c = plot.features.find(f => f.source_id === source.id)!.channel_index;
      expect(req.channels).toEqual([{ channel: c }]);
      expect(req.selection).toMatchObject({ x: 11, y: 33, c, width: 64, height: 64 });
      return { image, selection: req.selection, source_sha256: source.sha256, projection: null,
        display: [{ channel: c, basis: "display-only; analysis values unchanged", gamma: 1, visible: true, color: "#ffffff", low: 5, high: 5 }] };
    });
    return { props: { api: { execute } as unknown as ResearchDesktopApi, snapshot, plot,
      onLocate: vi.fn(), selected: null, disabled: false }, execute };
  }

  it("locates an off-page gallery member through the saved-table selection workflow", async () => {
    const view = mount({}, { initialTables: true });
    const gallery = await screen.findByRole("region", { name: "Quantile object gallery" });
    fireEvent.change(screen.getByRole("combobox", { name: "Cell table page size" }), { target: { value: "25" } });
    await waitFor(() => expect(document.querySelector(`tr[data-source-id="${srcA.id}"][data-label="26"]`)).toBeNull());
    fireEvent.click(within(gallery).getByRole("button", { name: "Object gallery" }));
    const card = gallery.querySelector(`article[data-gallery-result="${resA.id}"][data-gallery-label="26"]`)!;
    await waitFor(() => expect(card).toHaveTextContent("Crop unavailable"));
    fireEvent.click(within(card as HTMLElement).getByRole("button"));
    await waitFor(() => expect(view.onLocateRow).toHaveBeenCalledWith(
      expect.objectContaining({ table_id: tableId, offset: 25 }),
      expect.objectContaining({ source_id: srcA.id, result_id: resA.id, revision_hash: resA.revision_hash, label: 26 }),
    ));
    expect(card).toHaveAttribute("data-selected", "true");
  });

  it("loads tied cross-field labels only on open and forwards the exact selected object", async () => {
    const { props, execute } = fixture();
    render(<StudyCellGallery {...props} />);
    expect(execute).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Object gallery" }));
    await waitFor(() => expect(screen.getAllByRole("img")).toHaveLength(2));
    expect(execute.mock.calls.map(([op]) => op)).toEqual(["population_locate", "view", "population_locate", "view"]);
    expect(screen.getAllByText("Display range 5–5")).toHaveLength(2);
    expect(screen.getByText(/fewer than five distinct rank/i)).toBeVisible();
    expect(document.querySelectorAll('i[data-u="1"][data-v="63"]')).toHaveLength(2);
    fireEvent.click(screen.getAllByRole("button", { name: "Locate object #1" })[1]);
    expect(props.onLocate).toHaveBeenCalledWith(props.plot.distribution.representatives[1]);
  });

  it("discards a delayed locate when the table changes before the crop read", async () => {
    const { props, execute } = fixture();
    let resolve!: (v: unknown) => void;
    execute.mockImplementationOnce(() => new Promise(r => { resolve = r; }));
    const view = render(<StudyCellGallery key="a" {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Object gallery" }));
    view.rerender(<StudyCellGallery key="b" {...props} />);
    const [, identity] = execute.mock.calls[0];
    await act(async () => resolve({ ...identity, point_index: [0, 0] }));
    expect(execute).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("img")).toBeNull();
  });

  it("refuses changed source, geometry, owned-pixel identity, or returned view binding", async () => {
    const { props, execute } = fixture();
    const read = () => readGalleryCrop(props.api, props.snapshot, props.plot, props.plot.distribution.representatives[0], () => true);
    const source = props.snapshot.sources[0];
    const fingerprint = source.sha256;
    source.sha256 = "0".repeat(64);
    await expect(read()).rejects.toThrow(/fingerprint/);
    source.sha256 = fingerprint;
    const geom = props.plot.bindings[0].geometry;
    props.plot.bindings[0].geometry = { ...geom, unit: "mm" };
    await expect(read()).rejects.toThrow(/verified 2D source grid/);
    props.plot.bindings[0].geometry = geom;
    expect(execute).not.toHaveBeenCalled();
    execute.mockResolvedValueOnce({ label: 0 });
    await expect(read()).rejects.toThrow(/location disagrees/);
    const impl = execute.getMockImplementation()!;
    execute.mockImplementationOnce(impl).mockResolvedValueOnce({ source_sha256: "wrong", image });
    await expect(read()).rejects.toThrow(/could not be verified/);
  });
});
