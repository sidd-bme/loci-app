// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ResearchWorkbench from "./ResearchWorkbench";
import type { ResearchDesktopApi, ResearchResult, ResearchSnapshot, ResearchSource } from "../shared/research-contracts";
import {
  OBSERVATION_PLOT_SCHEMA,
  type ObservationBinding,
  type ObservationFeature,
  type ObservationPlotResponse,
  type ObservationRow,
  type ObservationTablePage,
} from "../shared/observation-contracts";

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
      unobserve() {}
    },
  );
  window.HTMLElement.prototype.scrollIntoView = vi.fn();
  const ctx = Object.fromEntries(
    [
      "setTransform", "fillRect", "clearRect", "scale", "drawImage", "beginPath",
      "moveTo", "lineTo", "closePath", "arc", "stroke", "fillText", "setLineDash",
      "save", "restore", "ellipse", "fill", "getImageData", "putImageData",
    ].map((name) => [name, vi.fn()]),
  );
  ctx.getImageData = vi.fn(() => ({ data: new Uint8ClampedArray(16) }));
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    () => ({ left: 0, top: 0, right: 512, bottom: 512, width: 512, height: 512, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect,
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const sourceA: ResearchSource = {
  id: "a".repeat(32),
  name: "Field A.ome.tiff",
  sha256: "1".repeat(64),
  source_kind: "native",
  metadata: {
    format: "OME-TIFF",
    geometry: { axes: "YX", unit: "um", affine: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]] },
    dimensions: { x: 64, y: 64, c: 2, z: 4, t: 2 },
    levels: [{ index: 0, dimensions: { x: 64, y: 64, c: 2, z: 4, t: 2 } }],
    channel_names: ["DAPI", "GFP"],
  },
};
const sourceB: ResearchSource = {
  id: "b".repeat(32),
  name: "Field B.ome.tiff",
  sha256: "2".repeat(64),
  source_kind: "native",
  metadata: {
    format: "OME-TIFF",
    geometry: { axes: "YX", unit: "um", affine: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]] },
    dimensions: { x: 64, y: 64, c: 2, z: 4, t: 2 },
    levels: [{ index: 0, dimensions: { x: 64, y: 64, c: 2, z: 4, t: 2 } }],
    channel_names: ["GFP", "DAPI"],
  },
};

const resultA: ResearchResult = {
  id: "c".repeat(32),
  source_id: sourceA.id,
  source_sha256: sourceA.sha256,
  revision_hash: "a1".repeat(32),
  kind: "segmentation",
  method_label: "Cellpose",
  created_at: "2026-11-28T10:00:00Z",
  object_count: 26,
  selection: { level: 0, t: 0, c: 0, z: 1, x: 0, y: 0, width: 64, height: 64 },
  arrays: { image: { shape: [64, 64] }, labels: { shape: [64, 64], dtype: "uint16", sha256: "3".repeat(64) } },
  geometry: { axes: "YX", unit: "um", affine: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]] },
  review: { disposition: "reviewed" },
};
const resultB: ResearchResult = {
  id: "d".repeat(32),
  source_id: sourceB.id,
  source_sha256: sourceB.sha256,
  revision_hash: "b2".repeat(32),
  kind: "segmentation",
  method_label: "Cellpose",
  created_at: "2026-11-28T10:05:00Z",
  object_count: 2,
  selection: { level: 0, t: 1, c: 1, z: 2, x: 0, y: 0, width: 64, height: 64 },
  arrays: { image: { shape: [64, 64] }, labels: { shape: [64, 64], dtype: "uint16", sha256: "4".repeat(64) } },
  geometry: { axes: "YX", unit: "um", affine: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]] },
  review: { disposition: "reviewed" },
};

const featureA: ObservationFeature = {
  id: "feat-a", source_id: sourceA.id, channel_index: 1, channel_name: "GFP", compartment: "object", statistic: "mean", unit: "source-intensity",
};
const featureB: ObservationFeature = {
  id: "feat-b", source_id: sourceB.id, channel_index: 0, channel_name: "GFP", compartment: "object", statistic: "mean", unit: "source-intensity",
};

const sampleA = { study: "Study", sample: "Field A", condition: "Control", biological_replicate: "R1", plate: null, well: null };
const sampleB = { study: "Study", sample: "Field B", condition: "Treated", biological_replicate: "R1", plate: null, well: null };

const bindingA: ObservationBinding = {
  source_id: sourceA.id, source_sha256: sourceA.sha256, source_name: sourceA.name, result_id: resultA.id, revision_hash: resultA.revision_hash,
  review: { disposition: "reviewed", review_sha256: "e1".repeat(32) },
  sample_document: { revision: 1, data: sampleA },
  geometry: resultA.geometry, selection: resultA.selection, shape: [64, 64], feature_id: featureA.id,
};
const bindingB: ObservationBinding = {
  source_id: sourceB.id, source_sha256: sourceB.sha256, source_name: sourceB.name, result_id: resultB.id, revision_hash: resultB.revision_hash,
  review: { disposition: "reviewed", review_sha256: "e2".repeat(32) },
  sample_document: { revision: 1, data: sampleB },
  geometry: resultB.geometry, selection: resultB.selection, shape: [64, 64], feature_id: featureB.id,
};

const allRows: ObservationRow[] = [
  ...Array.from({ length: 26 }, (_, idx): ObservationRow => ({
    source_id: sourceA.id, result_id: resultA.id, revision_hash: resultA.revision_hash,
    label: idx + 1, feature_id: featureA.id, value: 10 + idx, status: "value",
  })),
  // Reused label #1 and #2 on Field B (indices 26 and 27)
  { source_id: sourceB.id, result_id: resultB.id, revision_hash: resultB.revision_hash, label: 1, feature_id: featureB.id, value: 99.5, status: "value" },
  { source_id: sourceB.id, result_id: resultB.id, revision_hash: resultB.revision_hash, label: 2, feature_id: featureB.id, value: 120.0, status: "value" },
];

const tableId = "7".repeat(32);

function buildWorkbenchPlot(): ObservationPlotResponse {
  const validRows = allRows
    .map((row, row_index) => ({
      row,
      row_index,
      binding: row.source_id === sourceA.id ? bindingA : bindingB,
    }))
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
  const vals = validRows.map((e) => e.row.value!);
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
  const meanA = validRows.filter((e) => e.row.source_id === sourceA.id).reduce((s, e) => s + e.row.value!, 0) / 26;
  const meanB = (99.5 + 120.0) / 2;
  return {
    schema: OBSERVATION_PLOT_SCHEMA,
    table_id: tableId,
    report_hash: "a".repeat(64),
    created_at: "2026-11-28T17:00:00Z",
    endpoint: { schema: "loci.intensity-endpoint/v1", kind: "raw-channel-intensity", statistic: "mean", unit: "source-intensity", compartment: "object" },
    declaration: { channel: "GFP", acquisition_context: "Matched", rationale: "Test" },
    aggregation: { object_to_image: "equal weight" },
    bindings: [bindingA, bindingB],
    features: [featureA, featureB],
    denominators: {
      total_objects: allRows.length, valid_objects: allRows.length, null_objects: 0, missing_objects: 0,
      field_count: 2, valid_field_count: 2, unassigned_field_count: 0,
      condition_count: 2, declared_replicate_count: 2, valid_replicate_count: 2,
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
          condition: cond, total_objects: list.length, valid_objects: list.length, null_objects: 0, missing_objects: 0,
          unique_value_count: steps.length,
          quantiles: q(cVals), sampled: false, displayed_count: steps.length,
          steps,
        };
      }),
    },
    conditions: [
      { condition: "Control", mean: meanA, sd: null, object_count: 26, valid_object_count: 26, image_count: 1, valid_image_count: 1, declared_replicate_count: 1, valid_replicate_count: 1, unassigned_image_count: 0 },
      { condition: "Treated", mean: meanB, sd: null, object_count: 2, valid_object_count: 2, image_count: 1, valid_image_count: 1, declared_replicate_count: 1, valid_replicate_count: 1, unassigned_image_count: 0 },
    ],
    replicates: [
      { condition: "Control", biological_replicate: "R1", mean: meanA, object_count: 26, valid_object_count: 26, image_count: 1, valid_image_count: 1 },
      { condition: "Treated", biological_replicate: "R1", mean: meanB, object_count: 2, valid_object_count: 2, image_count: 1, valid_image_count: 1 },
    ],
    images: [
      { result_id: resultA.id, source_id: sourceA.id, revision_hash: resultA.revision_hash, ...sampleA, object_count: 26, valid_object_count: 26, null_object_count: 0, missing_object_count: 0, mean: meanA, included: true, reason: "included" },
      { result_id: resultB.id, source_id: sourceB.id, revision_hash: resultB.revision_hash, ...sampleB, object_count: 2, valid_object_count: 2, null_object_count: 0, missing_object_count: 0, mean: meanB, included: true, reason: "included" },
    ],
  };
}

function buildWorkbenchApi(options: { snapshotOverride?: ResearchSnapshot; staleSourceB?: boolean; indexedB?: boolean; incorrectPick?: boolean; otherResult?: ResearchResult } = {}) {
  // Cropped Field B uses source C0 at (x=5, y=7); both fields have labels 1 and 2.
  const indexedResult: ResearchResult = { ...resultB, schema: "loci.research-result/v2", kind: "large-corrected-labels",
    selection: { ...resultB.selection!, x: 5, y: 7, width: 55, height: 48, c: 0 },
    arrays: { image: { shape: [48, 55] }, labels: { shape: [48, 55] } },
    geometry: { axes: "YX", frame: "image", unit: "um", affine: [[1,0,0,5],[0,1,0,7],[0,0,1,0],[0,0,0,1]] } };
  const indexedObjects = [
    { label: 1, centroid_index: [18, 44], measure: 3, voxel_count: 3, intensity: { GFP: { mean: 99.5, sum: 298.5 } } },
    { label: 2, centroid_index: [30, 40], measure: 4, voxel_count: 4, intensity: { GFP: { mean: 120, sum: 480 } } },
  ];
  const savedB: ObservationBinding = options.indexedB ? {
    ...bindingB, result_schema: "loci.research-result/v2", selection: indexedResult.selection, geometry: indexedResult.geometry,
    shape: [48, 55], label_sha256: "5".repeat(64),
    object_table: { schema: "loci.object-table/v1", sha256: "6".repeat(64), bytes: 8192, count: 2 },
  } : bindingB;
  const snapshot: ResearchSnapshot = options.snapshotOverride ?? {
    project: { title: "Study", project_id: "8".repeat(32) },
    sources: [sourceA, options.staleSourceB ? { ...sourceB, sha256: "f".repeat(64) } : sourceB],
    results: [resultA, options.indexedB ? indexedResult : resultB, ...(options.otherResult ? [options.otherResult] : [])],
    samples: [
      { id: sourceA.id, revision: 1, data: sampleA },
      { id: sourceB.id, revision: 1, data: sampleB },
    ],
    selections: [], recipes: [], displays: [], jobs: [], operations: {},
  };

  const execute = vi.fn(async (op: string, args: Record<string, unknown>) => {
    const src = snapshot.sources.find((s) => s.id === args.source_id) ?? sourceA;
    if (op === "viewer_defaults") {
      return {
        source_id: src.id,
        source_sha256: src.sha256,
        basis: "Source acquisition range",
        channels: [
          { channel: 0, low: 0, high: 255, gamma: 1, color: "#ffffff", opacity: 1, visible: true },
          { channel: 1, low: 0, high: 255, gamma: 1, color: "#00ff00", opacity: 1, visible: true },
        ],
      };
    }
    if (op === "source_view") {
      return { source_id: src.id, source_sha256: src.sha256, revision: 0, state: null };
    }
    if (op === "save_source_view") {
      return { source_id: src.id, source_sha256: src.sha256, revision: Number(args.expected_revision ?? 0) + 1, state: args.state };
    }
    if (op === "source_annotations") {
      return { source_id: src.id, source_sha256: src.sha256, revision: 0, annotations: [], can_undo: false, can_redo: false };
    }
    if (op === "viewer_tile") {
      return {
        image: "data:image/png;base64,iVBORw0KGgo=",
        source_sha256: src.sha256,
        source_extent: [64, 64],
        selection: args.selection ?? { t: args.t ?? 0, z: args.z ?? 0, c: args.c ?? 0, z_stop: args.z_stop ?? null },
        projection: args.projection ?? null,
        width: 64,
        height: 64,
      };
    }
    if (op === "experiment_observations_list") {
      return {
        tables: [{ table_id: tableId, created_at: "2026-11-28T17:00:00Z", total: allRows.length }],
        total: 1, offset: 0, limit: 50,
      };
    }
    if (op === "experiment_observations_get") {
      if (args.find) {
        const find = args.find as { source_id: string; result_id: string; revision_hash: string; label: number };
        const index = allRows.findIndex(
          (r) => r.source_id === find.source_id && r.result_id === find.result_id && r.revision_hash === find.revision_hash && r.label === find.label,
        );
        if (index < 0) throw new Error("Object absent from saved table.");
        return {
          table_id: tableId, created_at: "2026-11-28T17:00:00Z", total: allRows.length,
          offset: index, limit: 1, bindings: [bindingA, savedB], features: [featureA, featureB], rows: [allRows[index]],
        } satisfies ObservationTablePage;
      }
      const offset = Number(args.offset ?? 0);
      const limit = Number(args.limit ?? 50);
      return {
        table_id: tableId, created_at: "2026-11-28T17:00:00Z", total: allRows.length,
        offset, limit, bindings: [bindingA, savedB], features: [featureA, featureB], rows: allRows.slice(offset, offset + limit),
      } satisfies ObservationTablePage;
    }
    if (op === "experiment_observations_plot") {
      return { ...buildWorkbenchPlot(), bindings: [bindingA, savedB] };
    }
    if (op === "large_result_locate") return { ...args, point_index: args.label === 1 ? [18, 44] : [30, 40] };
    if (op === "large_result_pick") {
      const label = args.u === 44 && args.v === 18 && !options.incorrectPick ? 1 : 2;
      return { result_id: args.result_id, revision_hash: args.revision_hash, label, measurement: indexedObjects[label - 1] };
    }
    if (op === "large_result_view") {
      const region = args.region as { x: number; y: number; width: number; height: number };
      return { result_id: args.result_id, revision_hash: args.revision_hash, region, step: 1, shape: [48, 55],
        image_shape: [region.height, region.width], image: "data:image/png;base64,aGVsbG8=" };
    }
    if (op === "population_locate") {
      return {
        result_id: args.result_id,
        revision_hash: args.revision_hash,
        label: args.label,
        point_index: args.result_id === resultB.id ? (args.label === 1 ? [18, 44] : [30, 40]) : [12, 20],
      };
    }
    if (op === "result") {
      const target = snapshot.results.find(r => r.id === args.result_id)!;
      return {
        result: target,
        measurements: target.schema === "loci.research-result/v2" ? indexedObjects : [
          { label: 1, centroid_index: [12, 20] },
          { label: 2, centroid_index: [30, 40] },
        ],
      };
    }
    if (op === "result_view") {
      const target = snapshot.results.find(r => r.id === args.result_id)!;
      return {
        image: "data:image/png;base64,iVBORw0KGgo=",
        label_image: "data:image/png;base64,iVBORw0KGgo=",
        result_id: target.id,
        revision_hash: target.revision_hash,
        axis: args.axis ?? "z",
        index: args.index ?? 0,
        shape: [64, 64],
        display: {},
        geometry: target.geometry,
      };
    }
    if (op === "result_label_at") {
      return {
        result_id: args.result_id,
        revision_hash: args.revision_hash,
        label: 2,
      };
    }
    return {};
  });

  const api = {
    getSnapshot: vi.fn(async () => structuredClone(snapshot)),
    execute,
    reviewResult: vi.fn(),
  } as unknown as ResearchDesktopApi;
  return { api, execute };
}

async function openCellsTab() {
  const nav = await screen.findByRole("navigation", { name: "Task groups" });
  const tools = within(nav.parentElement!);
  fireEvent.click(within(nav).getByRole("button", { name: "Results" }));
  fireEvent.click(await tools.findByRole("combobox", { name: "Results tool" }));
  const options = within(await tools.findByRole("listbox", { name: "Results tool" }));
  fireEvent.click(await options.findByRole("option", { name: "Study & batch" }));
  const study = await screen.findByRole("region", { name: "Study workspace" });
  const tabs = within(await within(study).findByRole("tablist", { name: "Study sections" }));
  const cells = await tabs.findByRole("tab", { name: "Cells" });
  await act(async () => { fireEvent.click(cells); });
  return within(study).findByRole("region", { name: "Saved cell table" });
}

function locateFieldBObject(table: HTMLElement, label: number) {
  // Labels repeat across fields. Scope accessible-name computation to the exact saved row.
  const row = table.querySelector<HTMLTableRowElement>(
    `tr[data-source-id="${sourceB.id}"][data-result-id="${resultB.id}"][data-revision-hash="${resultB.revision_hash}"][data-label="${label}"]`,
  );
  expect(row).toBeInTheDocument();
  return within(row!).getByRole("button", { name: `Locate object ${label} in ${sourceB.name}` });
}

function tablePagination(table: HTMLElement) {
  return within(within(table).getByRole("navigation", { name: "Cell table pagination" }));
}

describe("ResearchWorkbench Cells bidirectional navigation", () => {
  it("checks each owned pixel but reuses the exact field and measurement page when moving between cells", async () => {
    const { api, execute } = buildWorkbenchApi();
    render(<ResearchWorkbench api={api} onBack={vi.fn()} />);
    const table = await openCellsTab();
    await act(async () => { fireEvent.click(locateFieldBObject(table, 1)); });
    await waitFor(() => expect(document.querySelector("[data-located-label='1']")).toBeInTheDocument());
    expect(execute).toHaveBeenCalledWith("result_view", expect.objectContaining({ result_id: resultB.id }));
    execute.mockClear();
    await act(async () => { fireEvent.click(locateFieldBObject(table, 2)); });
    await waitFor(() => expect(document.querySelector("[data-located-label='2']")).toBeInTheDocument());
    expect(execute).toHaveBeenCalledWith("population_locate", {
      result_id: resultB.id, revision_hash: resultB.revision_hash, label: 2,
    });
    expect(execute).not.toHaveBeenCalledWith("result_view", expect.anything());
    expect(execute).not.toHaveBeenCalledWith("result", expect.anything());
  });

  it("jumps from a cross-field cell row to exact source, revision, channel, Z, T and highlights owned pixel via population_locate, then returns off-page from image selection", async () => {
    const { api, execute } = buildWorkbenchApi();
    render(<ResearchWorkbench api={api} onBack={vi.fn()} />);

    const tableRegion = await openCellsTab();

    // Locate Field B label #1 (cross-field switch from Field A -> Field B, channel 0, Z 2, T 1)
    const locateB1 = locateFieldBObject(tableRegion, 1);
    await act(async () => { fireEvent.click(locateB1); });

    await waitFor(() =>
      expect(execute).toHaveBeenCalledWith("population_locate", {
        result_id: resultB.id,
        revision_hash: resultB.revision_hash,
        label: 1,
      }),
    );

    // Verify exact located badge reflects Field B, exact revision, owned pixel [18, 44], channel 0 (C1), Z 2 (Z 3), T 1 (T 2)
    await waitFor(() => {
      const badge = document.querySelector("[data-located-result-id]");
      expect(badge).not.toBeNull();
      expect(badge).toHaveAttribute("data-located-source-id", sourceB.id);
      expect(badge).toHaveAttribute("data-located-result-id", resultB.id);
      expect(badge).toHaveAttribute("data-located-revision-hash", resultB.revision_hash);
      expect(badge).toHaveAttribute("data-located-label", "1");
      expect(badge).toHaveAttribute("data-located-point-index", "18,44");
      expect(badge).toHaveAttribute("data-located-channel", "0");
      expect(badge).toHaveAttribute("data-located-z", "2");
      expect(badge).toHaveAttribute("data-located-t", "1");
    });

    // Now switch page size to 25 so Field B rows (indices 26 & 27) are OFF PAGE on page 2,
    // and return from the image toolbar "Show in Cells table" button!
    fireEvent.change(tablePagination(tableRegion).getByRole("combobox", { name: "Cell table page size" }), { target: { value: "25" } });
    await waitFor(() =>
      expect(tableRegion.querySelector(`tr[data-source-id="${sourceB.id}"][data-label="1"]`)).toBeNull(),
    );

    const stage = document.getElementById("research-image-stage")!;
    const showInCells = within(stage).getByRole("button", { name: "Show object 1 in Cells table" });
    fireEvent.click(screen.getByRole("button", { name: "Hide tools panel" }));
    await act(async () => { fireEvent.click(showInCells); });
    expect(screen.getByRole("button", { name: "Hide tools panel" })).toBeVisible();

    await waitFor(() =>
      expect(execute).toHaveBeenCalledWith("experiment_observations_get", {
        table_id: tableId,
        find: { source_id: sourceB.id, result_id: resultB.id, revision_hash: resultB.revision_hash, label: 1 },
      }),
    );
    await waitFor(() => {
      const row = tableRegion.querySelector(`tr[data-source-id="${sourceB.id}"][data-label="1"]`);
      expect(row).not.toBeNull();
      expect(row).toHaveAttribute("data-selected", "true");
    });

    // Navigate back to page 1 (offset 0), then click an object directly on the displayed result image
    // (result_label_at returns label 2 on Field B, which is OFF PAGE at index 27 on page 2!)
    fireEvent.click(tablePagination(tableRegion).getByRole("button", { name: "First" }));
    await waitFor(() =>
      expect(tableRegion.querySelector(`tr[data-source-id="${sourceB.id}"][data-label="2"]`)).toBeNull(),
    );
    const canvas = document.querySelector(".research-image-frame") ?? document.querySelector("canvas");
    expect(canvas).not.toBeNull();
    fireEvent.pointerDown(canvas!, { button: 0, clientX: 256, clientY: 256 });
    fireEvent.pointerUp(canvas!, { button: 0, clientX: 256, clientY: 256 });
    await waitFor(() =>
      expect(execute).toHaveBeenCalledWith("experiment_observations_get", {
        table_id: tableId,
        find: { source_id: sourceB.id, result_id: resultB.id, revision_hash: resultB.revision_hash, label: 2 },
      }),
    );
    await waitFor(() => {
      const row2 = tableRegion.querySelector(`tr[data-source-id="${sourceB.id}"][data-label="2"]`);
      expect(row2).not.toBeNull();
      expect(row2).toHaveAttribute("data-selected", "true");
    });
  });

  it("locates a saved indexed object on its cropped grid and finds a different off-page label on that field", async () => {
    const { api, execute } = buildWorkbenchApi({ indexedB: true });
    render(<ResearchWorkbench api={api} onBack={vi.fn()} />);
    const table = await openCellsTab();
    const locate = locateFieldBObject(table, 1);
    await waitFor(() => expect(locate).toBeEnabled());
    await act(async () => { fireEvent.click(locate); });
    const stage = document.getElementById("research-image-stage")!;
    const canvas = await within(stage).findByRole("region", { name: "Large quantitative result" });
    const image = await within(canvas).findByRole("img");
    fireEvent.load(image);
    const marker = canvas.querySelector("[data-located-label]");
    expect(marker).toHaveAttribute("data-located-source-id", sourceB.id);
    expect(marker).toHaveAttribute("data-located-point-index", "18,44");
    expect(marker).toHaveAttribute("data-located-source-point-index", "25,49");
    expect(marker).toHaveAttribute("data-located-channel", "0");
    expect(marker).toHaveAttribute("data-located-z", "2");
    expect(marker).toHaveAttribute("data-located-t", "1");
    expect(execute).not.toHaveBeenCalledWith("result_view", expect.objectContaining({ result_id: resultB.id }));
    expect(execute).not.toHaveBeenCalledWith("population_locate", expect.anything());

    fireEvent.change(tablePagination(table).getByRole("combobox", { name: "Cell table page size" }), { target: { value: "25" } });
    await waitFor(() => expect(table.querySelector(`tr[data-source-id="${sourceB.id}"]`)).toBeNull());
    image.setPointerCapture = vi.fn();
    fireEvent.pointerDown(image, { button: 0, clientX: 20, clientY: 15, pointerId: 1 });
    fireEvent.pointerUp(image, { button: 0, clientX: 20, clientY: 15, pointerId: 1 });
    await waitFor(() => expect(table.querySelector(`tr[data-source-id="${sourceB.id}"][data-label="2"]`))
      .toHaveAttribute("data-selected", "true"));
    expect(canvas.querySelector("[data-located-label]")).toBeNull();
    expect(execute).toHaveBeenCalledWith("experiment_observations_get", {
      table_id: tableId, find: { source_id: sourceB.id, result_id: resultB.id, revision_hash: resultB.revision_hash, label: 2 },
    });
  });

  it.each(["select", "locate"])("retires the Cells marker on inspector %s and ignores an older failed image pick", async (action) => {
    const { api } = buildWorkbenchApi({ indexedB: true });
    let rejectPick: ((error: Error) => void) | undefined;
    let delayPick = false;
    const bridge: ResearchDesktopApi = { ...api, execute: (op, args, options) => {
      if (delayPick && op === "large_result_pick") {
        return new Promise((_resolve, reject) => { rejectPick = reject; });
      }
      return api.execute(op, args, options);
    } };
    render(<ResearchWorkbench api={bridge} onBack={vi.fn()} />);
    const table = await openCellsTab();
    const locate = locateFieldBObject(table, 1);
    await waitFor(() => expect(locate).toBeEnabled());
    await act(async () => { fireEvent.click(locate); });
    const stage = document.getElementById("research-image-stage")!;
    const canvas = await within(stage).findByRole("region", { name: "Large quantitative result" });
    const image = await within(canvas).findByRole("img");
    fireEvent.load(image);
    fireEvent.click(screen.getByRole("combobox", { name: "Results tool" }));
    fireEvent.click(await screen.findByRole("option", { name: "Details & export" }));
    const inspector = await screen.findByRole("region", { name: "Large result objects" });
    expect(canvas.querySelector("[data-located-label]")).toHaveAttribute("data-located-label", "1");
    fireEvent.click(await within(inspector).findByRole("button", { name: action === "select" ? "#2" : "Inspect object pixels" }));
    expect(canvas.querySelector("[data-located-label]")).toBeNull();

    delayPick = true;
    image.setPointerCapture = vi.fn();
    fireEvent.pointerDown(image, { button: 0, clientX: 20, clientY: 15, pointerId: 1 });
    fireEvent.pointerUp(image, { button: 0, clientX: 20, clientY: 15, pointerId: 1 });
    expect(rejectPick).toBeDefined();
    const nextLabel = action === "select" ? 1 : 2;
    fireEvent.click(within(inspector).getByRole("button", { name: `#${nextLabel}` }));
    await act(async () => rejectPick!(new Error("Obsolete indexed image read")));
    expect(screen.queryByText("Obsolete indexed image read")).toBeNull();
    expect(canvas.querySelector("[data-located-label]")).toBeNull();
    expect(within(inspector).getByRole("heading", { name: `Object #${nextLabel}` })).toBeVisible();
  });

  it.each(["large_result_locate", "large_result_pick"])("ignores late %s failure after a direct history selection", async operation => {
    const other = { ...resultB, id: "e".repeat(32), revision_hash: "b3".repeat(32) };
    const { api } = buildWorkbenchApi({ indexedB: true, otherResult: other });
    let rejectRead: ((error: Error) => void) | undefined;
    let delayRead = false;
    const bridge: ResearchDesktopApi = { ...api, execute: (op, args, options) => {
      if (delayRead && op === operation) return new Promise((_resolve, reject) => { rejectRead = reject; });
      return api.execute(op, args, options);
    } };
    // Both history revisions belong to B. Cross-field navigation has its own test.
    await act(async () => render(<ResearchWorkbench api={bridge} initialSourceId={sourceB.id} onBack={vi.fn()} />));
    const table = await openCellsTab();
    const firstObject = locateFieldBObject(table, 1);
    await waitFor(() => expect(firstObject).toBeEnabled());
    await act(async () => { fireEvent.click(firstObject); });
    const stage = document.getElementById("research-image-stage")!;
    const canvas = await within(stage).findByRole("region", { name: "Large quantitative result" });
    fireEvent.load(await within(canvas).findByRole("img"));
    expect(canvas.querySelector("[data-located-label]")).toHaveAttribute("data-located-label", "1");

    delayRead = true;
    fireEvent.click(locateFieldBObject(table, 2));
    await waitFor(() => expect(rejectRead).toBeDefined());
    const history = document.querySelector<HTMLButtonElement>(`button[data-result-id="${other.id}"]`)!;
    fireEvent.click(history);
    await act(async () => rejectRead!(new Error("Obsolete table navigation")));
    expect(history).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByText("Obsolete table navigation")).toBeNull();
    expect(canvas).not.toBeInTheDocument();
    expect(document.querySelector("[data-located-label]")).toBeNull();
    expect(screen.queryByRole("button", { name: "Show object 2 in Cells table" })).toBeNull();
  });

  it("refuses to mark an indexed pixel that no longer matches the located label", async () => {
    const { api } = buildWorkbenchApi({ indexedB: true, incorrectPick: true });
    await act(async () => render(<ResearchWorkbench api={api} onBack={vi.fn()} />));
    const table = await openCellsTab();
    const locate = locateFieldBObject(table, 1);
    await waitFor(() => expect(locate).toBeEnabled());
    await act(async () => { fireEvent.click(locate); });
    await waitFor(() => expect(screen.getByText(/located indexed pixel does not belong/, { selector: "span" })).toBeVisible());
    expect(document.querySelector("[data-located-label]")).toBeNull();
  });

  it("refuses navigation when the bound source fingerprint is stale without calling population_locate", async () => {
    const { api, execute } = buildWorkbenchApi({ staleSourceB: true });
    render(<ResearchWorkbench api={api} onBack={vi.fn()} />);

    const tableRegion = await openCellsTab();
    expect(screen.getByText(/source fingerprint changed/)).toBeVisible();

    fireEvent.click(locateFieldBObject(tableRegion, 1));

    expect(await screen.findByRole("alert")).toHaveTextContent(/changed fingerprint/);
    expect(execute).not.toHaveBeenCalledWith("population_locate", expect.anything());
  });

  it("navigates from an off-page ECDF point (reused label #1 on Field B) to both the saved table page and native owned-pixel image locate", async () => {
    const { api, execute } = buildWorkbenchApi();
    render(<ResearchWorkbench api={api} onBack={vi.fn()} />);

    const tableRegion = await openCellsTab();
    const plotRegion = await screen.findByRole("region", { name: "Cell distribution and condition summary" });

    // Switch page size to 25 so Field B label #1 (row 27) is OFF PAGE on page 2
    fireEvent.change(tablePagination(tableRegion).getByRole("combobox", { name: "Cell table page size" }), { target: { value: "25" } });
    await waitFor(() =>
      expect(tableRegion.querySelector(`tr[data-source-id="${sourceB.id}"][data-label="1"]`)).toBeNull(),
    );

    // Select Field B label #1 via keyboard Enter directly on the ECDF plot
    const pointB1 = plotRegion.querySelector(
      `circle[data-source-id="${sourceB.id}"][data-result-id="${resultB.id}"][data-label="1"]`,
    ) as SVGCircleElement;
    expect(pointB1).not.toBeNull();
    pointB1.focus();
    fireEvent.keyDown(pointB1, { key: "Enter" });

    // Both table locate (page 2 row highlight) AND native owned-pixel image locate fire with exact Field B bindings
    await waitFor(() => {
      const row = tableRegion.querySelector(`tr[data-source-id="${sourceB.id}"][data-label="1"]`);
      expect(row).not.toBeNull();
      expect(row).toHaveAttribute("data-selected", "true");
    });
    await waitFor(() => {
      const badge = document.querySelector("[data-located-result-id]");
      expect(badge).not.toBeNull();
      expect(badge).toHaveAttribute("data-located-source-id", sourceB.id);
      expect(badge).toHaveAttribute("data-located-result-id", resultB.id);
      expect(badge).toHaveAttribute("data-located-revision-hash", resultB.revision_hash);
      expect(badge).toHaveAttribute("data-located-label", "1");
      expect(badge).toHaveAttribute("data-located-point-index", "18,44");
      expect(badge).toHaveAttribute("data-located-channel", "0");
      expect(badge).toHaveAttribute("data-located-z", "2");
      expect(badge).toHaveAttribute("data-located-t", "1");
    });
    expect(execute).toHaveBeenCalledWith("population_locate", {
      result_id: resultB.id,
      revision_hash: resultB.revision_hash,
      label: 1,
    });
  });
});
