// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ResearchDesktopApi } from "../shared/research-contracts";
import type { ObservationBinding, ObservationFeature, ObservationTablePage } from "../shared/observation-contracts";
import * as observationContracts from "../shared/observation-contracts";
import { observationRowKey } from "../shared/observation-contracts";
import { StudyCellPca } from "./StudyCellPca";
import { StudyCellScatter } from "./StudyCellScatter";

afterEach(cleanup);

const xTable = "1".repeat(32);
const yTable = "2".repeat(32);
const createdAt = "2026-11-27T14:00:00Z";

function binding(index: number): ObservationBinding {
  return {
    source_id: String(index).repeat(32), source_sha256: String(index).repeat(64), source_name: "Field.tif",
    result_id: String(index + 2).repeat(32), revision_hash: String(index + 2).repeat(64),
    review: { disposition: "reviewed", review_sha256: "c".repeat(64) },
    sample_document: {
      revision: 1,
      data: { study: "Scatter", sample: String(index), condition: "Control", biological_replicate: null, plate: null, well: null },
    },
    shape: [8, 8], geometry: { axes: "YX" }, selection: { x: 0, y: 0, width: 8, height: 8, c: 0, t: 0, z: 0, level: 0 },
    feature_id: String(index + 4).repeat(64),
  };
}

const fields = [binding(1), binding(2)];
const xFeatures: ObservationFeature[] = fields.map((field) => ({
  source_id: field.source_id, id: field.feature_id, channel_index: 0, channel_name: "Signal",
  statistic: "mean", compartment: "object", unit: "source-intensity",
}));
const yFeatures = xFeatures.map((feature, index) => ({ ...feature, id: (index ? "b" : "a").repeat(64), channel_index: 1 }));
const targets = fields.map(({ source_id, source_sha256, result_id, revision_hash }) => ({
  source_id, source_sha256, result_id, revision_hash, label: 1,
}));
const scatter = {
  x_table_id: xTable, y_table_id: yTable, x_features: xFeatures, y_features: yFeatures,
  x_report_hash: xTable.repeat(2), y_report_hash: yTable.repeat(2),
  x_domain: [0, 72], y_domain: [0, 38], total: 3, valid: 2, x_null: 1, x_missing: 0, y_missing: 0, y_null: 0, x_zero: 1, y_zero: 1,
  rows: [
    { target: targets[1], x: 72, y: 0, x_status: "value", y_status: "value" },
    { target: targets[0], x: 0, y: 38, x_status: "value", y_status: "value" },
    { target: { ...targets[0], label: 2 }, x: null, y: 91, x_status: "null", y_status: "value" },
  ],
};
const page: ObservationTablePage = {
  table_id: xTable, created_at: createdAt, total: 3, offset: 0, limit: 25,
  bindings: fields, features: xFeatures, rows: [],
};
const tables = [xTable, yTable].map((table_id) => ({
  table_id, total: 3, created_at: createdAt, report_hash: table_id.repeat(2),
}));

describe("paired raw feature scatter", () => {
  it("uses one tab stop and moves focus by arrows, Home and End without locating an object", async () => {
    const execute = vi.fn().mockResolvedValue(scatter);
    const onLocate = vi.fn();
    const api = { execute } as unknown as ResearchDesktopApi;
    const view = render(<StudyCellScatter api={api} tables={tables} page={page} disabled={false}
      selectedRowKey={observationRowKey(targets[0])} onLocate={onLocate} />);
    fireEvent.change(screen.getByLabelText("Y feature table"), { target: { value: yTable } });
    const plot = within(await screen.findByRole("group", { name: "Raw feature scatter plot" }));
    const [first, second] = plot.getAllByRole("button");
    expect(first).toHaveAttribute("tabindex", "-1");
    expect(second).toHaveAttribute("tabindex", "0");
    fireEvent.keyDown(second, { key: "Home" });
    expect(first).toHaveFocus();
    expect(first).toHaveAttribute("tabindex", "0");
    fireEvent.keyDown(first, { key: "ArrowRight" });
    expect(second).toHaveFocus();
    fireEvent.keyDown(second, { key: "ArrowLeft" });
    fireEvent.keyDown(first, { key: "End" });
    expect(second).toHaveFocus();
    expect(onLocate).not.toHaveBeenCalled();
    fireEvent.keyDown(second, { key: " " });
    expect(onLocate).toHaveBeenCalledExactlyOnceWith(targets[0]);
    view.rerender(<StudyCellScatter api={api} tables={tables} page={page} disabled onLocate={onLocate} />);
    expect(first).toHaveAttribute("tabindex", "-1");
    expect(second).toHaveAttribute("tabindex", "-1");
    fireEvent.keyDown(second, { key: "Enter" });
    expect(onLocate).toHaveBeenCalledTimes(1);
  });

  it("locates exact reused labels from both a plotted zero and an accessible numeric row", async () => {
    const execute = vi.fn().mockResolvedValue(scatter);
    const onLocate = vi.fn();
    render(<StudyCellScatter api={{ execute } as unknown as ResearchDesktopApi} tables={tables} page={page} disabled={false} onLocate={onLocate} />);
    fireEvent.change(screen.getByLabelText("Y feature table"), { target: { value: yTable } });
    fireEvent.click(await screen.findByText("Inspect numeric rows"));
    const numeric = await screen.findByRole("cell", { name: "72" });
    expect(execute).toHaveBeenCalledWith("experiment_observations_pair", { x_table_id: xTable, y_table_id: yTable });
    const row = numeric.closest("tr")!;
    expect(within(row).getByRole("cell", { name: "0" })).toBeVisible();
    fireEvent.click(within(row).getByRole("button"));
    expect(onLocate).toHaveBeenLastCalledWith(expect.objectContaining(targets[1]));
    const plot = screen.getByRole("group", { name: "Raw feature scatter plot" });
    expect(within(plot).getAllByRole("button")).toHaveLength(2);
    const plottedZero = within(plot).getByRole("button", { name: /X 0, Y 38/ });
    fireEvent.keyDown(plottedZero, { key: "Enter" });
    expect(onLocate).toHaveBeenLastCalledWith(expect.objectContaining(targets[0]));
  });

  it("rejects a point bound to the other identically named field's fingerprint", async () => {
    const rows = [...scatter.rows];
    rows[0] = { ...rows[0], target: { ...rows[0].target, source_sha256: targets[0].source_sha256 } };
    const execute = vi.fn().mockResolvedValue({ ...scatter, rows });
    const onLocate = vi.fn();
    render(<StudyCellScatter api={{ execute } as unknown as ResearchDesktopApi} tables={tables} page={page} disabled={false} onLocate={onLocate} />);
    fireEvent.change(screen.getByLabelText("Y feature table"), { target: { value: yTable } });
    expect(await screen.findByRole("alert")).toHaveTextContent(/disagree/);
    expect(screen.queryByRole("group", { name: "Raw feature scatter plot" })).toBeNull();
    expect(onLocate).not.toHaveBeenCalled();
  });

  it("avoids rechecking identical paired points across UI rerenders while still revalidating on page changes", async () => {
    const execute = vi.fn(async (op: string) => {
      if (op === "experiment_observations_pair") return scatter;
      if (op.endsWith("_list")) return { x_table_id: xTable, y_table_id: yTable, x_report_hash: scatter.x_report_hash, y_report_hash: scatter.y_report_hash, groups: [] };
      return {};
    });
    const onLocate = vi.fn();
    const api = { execute } as unknown as ResearchDesktopApi;
    const pairSpy = vi.spyOn(observationContracts, "checkedObservationPair");
    const rowKeySpy = vi.spyOn(observationContracts, "observationRowKey");
    try {
      const view = render(<StudyCellScatter api={api} tables={tables} page={page} disabled={false}
        selectedRowKey={observationRowKey(targets[0])} onLocate={onLocate} />);
      fireEvent.change(screen.getByLabelText("Y feature table"), { target: { value: yTable } });
      const plot = within(await screen.findByRole("group", { name: "Raw feature scatter plot" }));
      expect(pairSpy).toHaveBeenCalledTimes(1);

      const nextSelected = observationRowKey(targets[1]);
      pairSpy.mockClear();
      rowKeySpy.mockClear();

      view.rerender(<StudyCellScatter api={api} tables={tables} page={page} disabled={false}
        selectedRowKey={nextSelected} onLocate={onLocate} />);
      view.rerender(<StudyCellScatter api={api} tables={tables} page={page} disabled
        selectedRowKey={nextSelected} onLocate={onLocate} />);
      view.rerender(<StudyCellScatter api={api} tables={tables} page={page} disabled={false}
        selectedRowKey={nextSelected} onLocate={onLocate} />);
      const [first, second] = plot.getAllByRole("button");
      fireEvent.keyDown(first, { key: "ArrowRight" });
      expect(second).toHaveFocus();
      fireEvent.change(screen.getByLabelText("Raw X, Y vertices"), { target: { value: "0, 0\n72, 0\n0, 38" } });
      expect(pairSpy).not.toHaveBeenCalled();
      expect(rowKeySpy).not.toHaveBeenCalled();
      expect(first).toHaveAttribute("aria-pressed", "true");
      expect(second).toHaveAttribute("aria-pressed", "false");

      // Changing page bindings forces revalidation and rejects a fingerprint mismatch.
      const mismatchedPage: ObservationTablePage = {
        ...page,
        bindings: [{ ...fields[0], source_sha256: "f".repeat(64) }, fields[1]],
      };
      view.rerender(<StudyCellScatter api={api} tables={tables} page={mismatchedPage} disabled={false}
        selectedRowKey={nextSelected} onLocate={onLocate} />);
      expect(pairSpy).toHaveBeenCalledTimes(1);
      expect(await screen.findByRole("alert")).toHaveTextContent(/disagree/);
      expect(screen.queryByRole("group", { name: "Raw feature scatter plot" })).toBeNull();
    } finally {
      pairSpy.mockRestore();
      rowKeySpy.mockRestore();
    }
  });
});

describe("paired polygon membership", () => {
  const axes = { x_table_id:xTable,y_table_id:yTable,x_report_hash:scatter.x_report_hash,y_report_hash:scatter.y_report_hash };
  const digest = "e".repeat(64);
  const record = { ...axes, schema:"loci.paired-cell-polygon/v1", edge_policy:"include",
    x_report_hash:xTable.repeat(2),y_report_hash:yTable.repeat(2),x_features:xFeatures,y_features:yFeatures,
    counts:{total:3,finite:2,incomplete:1,outside:0,members:2,tied_objects:0,tied_members:0,x_missing:0,y_missing:0,x_null:1,y_null:0},
    membership_sha256:"a".repeat(64),vertices:[[0,0],[72,0],[0,38]] };
  const rows = scatter.rows.slice(0,2);
  const saved = {...record,name:"Triangle",population_sha256:digest};
  function mount(forged = false) {
    const execute = vi.fn(async (op: string) => {
      if (op === "experiment_observations_pair") return scatter;
      if (op.endsWith("_list")) return {...axes,groups:[{population_id:digest.slice(0,32),name:"Triangle"}]};
      if (op.endsWith("_get") || op.endsWith("_save")) return {record:saved,offset:0,rows};
      return {record,offset:0,rows:forged ? [{...rows[0],target:{...targets[1],revision_hash:targets[0].revision_hash}},rows[1]] : rows};
    });
    const onLocate=vi.fn(), exportCellPopulation=vi.fn().mockResolvedValue({basename:"triangle.json"});
    render(<StudyCellScatter api={{execute,exportCellPopulation} as unknown as ResearchDesktopApi} tables={tables}
      page={page} disabled={false} onLocate={onLocate}/>);
    fireEvent.change(screen.getByLabelText("Y feature table"),{target:{value:yTable}});
    return {execute,onLocate,exportCellPopulation};
  }
  it("previews typed raw vertices, saves and reopens a named gate, exports and locates exact members",async () => {
    const {execute,onLocate,exportCellPopulation} = mount();
    const gate = within(await screen.findByRole("region",{name:"Polygon gate"}));
    const input = gate.getByLabelText("Raw X, Y vertices");
    fireEvent.change(input,{target:{value:"0,0\n72,0\n0,38"}});
    fireEvent.click(gate.getByRole("button",{name:"Preview polygon"}));
    expect(await gate.findByText(/2 members of 2 finite pairs/)).toBeVisible();
    expect(execute).toHaveBeenCalledWith("experiment_observations_polygon_preview",{...axes,vertices:record.vertices,offset:0});
    fireEvent.change(gate.getByLabelText("Polygon name"),{target:{value:"Triangle"}});
    fireEvent.click(gate.getByRole("button",{name:"Save polygon"}));
    fireEvent.click(await gate.findByRole("button",{name:"Export polygon members"}));
    expect(exportCellPopulation).toHaveBeenCalledWith({table_id:xTable,y_table_id:yTable,report_hash:record.x_report_hash,
      population_id:digest.slice(0,32),population_sha256:digest});
    await gate.findByText("Exported triangle.json");
    fireEvent.click(gate.getByRole("button",{name:"Clear vertices"}));
    expect(gate.queryByRole("table")).toBeNull();
    fireEvent.change(gate.getByLabelText("Saved polygon"),{target:{value:digest.slice(0,32)}});
    const members = within(await gate.findByRole("table",{name:"Polygon members"}));
    fireEvent.click(members.getAllByRole("button")[0]);
    expect(onLocate).toHaveBeenCalledWith(targets[1]);
    expect(input).toHaveValue("0, 0\n72, 0\n0, 38");
  });
  it("rejects a reused label carrying another field's revision",async () => {
    mount(true);
    const gate = within(await screen.findByRole("region",{name:"Polygon gate"}));
    fireEvent.change(gate.getByLabelText("Raw X, Y vertices"),{target:{value:"0 0\n72 0\n0 38"}});
    fireEvent.click(gate.getByRole("button",{name:"Preview polygon"}));
    expect(await gate.findByRole("alert")).toHaveTextContent(/disagrees/);
    expect(gate.queryByRole("table")).toBeNull();
  });
  it("converts plot clicks into raw vertices and restores point navigation after drawing",async () => {
    const {onLocate}=mount();
    const plot=await screen.findByRole("group",{name:"Raw feature scatter plot"});
    Object.defineProperty(plot,"getScreenCTM",{value:() => ({inverse:()=>({})})});
    class Point { constructor(readonly x:number,readonly y:number) {} matrixTransform(){return this;} }
    vi.stubGlobal("DOMPoint",Point);
    try {
      fireEvent.click(screen.getByRole("button",{name:"Draw on plot"}));
      fireEvent.click(within(plot).getAllByRole("button")[0],{clientX:94,clientY:214});
      fireEvent.click(plot,{clientX:536,clientY:214});
      fireEvent.click(plot,{clientX:94,clientY:20});
      expect(screen.getByLabelText("Raw X, Y vertices")).toHaveValue("0, 0\n72, 0\n0, 38");
      expect(onLocate).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("button",{name:"Finish drawing"}));
      fireEvent.click(within(plot).getAllByRole("button")[0]);
      expect(onLocate).toHaveBeenCalledWith(targets[1]);
    } finally { vi.unstubAllGlobals(); }
  });
});

describe("exploratory cell PCA", () => {
  const anchor = xTable.repeat(2);
  const digest = "d".repeat(64);
  const inputRefs = tables.map(({table_id, report_hash}) => ({table_id, report_hash}));
  const points = [
    { target: targets[0], pc1: 0, pc2: -2 },
    { target: targets[1], pc1: -4, pc2: 1 },
    { target: { ...targets[1], label: 3 }, pc1: 4, pc2: 1 },
  ];
  const pca = {
    schema: "loci.cell-pca/v1", analysis_sha256: digest, offset: 0, name: "Signals", scaling: "none",
    policy: { relative_singular_gap: 1e-8, variance_ddof: 1 }, runtime: {numpy: "2", solver: "numpy.linalg.svd"},
    inputs: inputRefs, model: {rank: 2, means: [10,12], scales: [1,1], variance: [16,3],
      fraction: [16/19,3/19], loadings: [[1,0],[0,1]]},
    metadata: {total: 5, complete: 3, counts: [{null: 1, missing: 0, zero: 1}, {null: 0, missing: 1, zero: 0}],
      features: [xFeatures,yFeatures], fields},
    rows: points, points, domain: [[-4,4],[-2,1]],
  };
  async function mount(invalid = false) {
    const execute = vi.fn(async (op: string) => {
      if (op.endsWith("_list")) return {analyses: [{analysis_id: digest.slice(0,32), name: "Signals"}]};
      if (op === "experiment_observations_get") return {...page, table_id: yTable, limit: 1,
        features: yFeatures, bindings: fields.map((f,i)=>({...f,feature_id:yFeatures[i].id}))};
      if (invalid) return {...pca, rows: [{...points[0], target: {...targets[0], source_sha256: targets[1].source_sha256}}, ...points.slice(1)]};
      return pca;
    });
    const onLocate = vi.fn();
    render(<StudyCellPca api={{execute} as unknown as ResearchDesktopApi} page={{...page,total:5}} anchor={anchor}
      tables={tables} onLocate={onLocate} disabled={false} selectedRowKey={null}/>);
    fireEvent.click(screen.getByText("Exploratory PCA"));
    await screen.findByRole("option",{name:/Signals/});
    return {execute,onLocate};
  }
  it("fits ordered inputs, reports exclusions and locates exact same-named fields from scores and rows",async () => {
    const {execute,onLocate} = await mount();
    fireEvent.change(screen.getByLabelText("Add PCA feature"),{target:{value:yTable}});
    await screen.findByRole("button",{name:"Remove feature 2"});
    fireEvent.change(screen.getByLabelText("PCA name"),{target:{value:"Signals"}});
    fireEvent.click(screen.getByRole("button",{name:"Fit and save PCA"}));
    expect(await screen.findByText(/3 of 5 objects scored, 2 incomplete/)).toBeVisible();
    expect(execute).toHaveBeenCalledWith("experiment_observations_pca_save",{inputs:inputRefs,name:"Signals",scaling:"none"});
    fireEvent.click(screen.getByText("Feature loadings and preprocessing"));
    expect(screen.getByRole("table",{name:"PCA feature loadings"})).toHaveTextContent("C2, Signal, object, mean, source-intensity");
    const plot=within(screen.getByRole("group",{name:"PCA score plot"}));
    fireEvent.keyDown(plot.getByRole("button",{name:/PC1 0, PC2 -2/}),{key:"Enter"});
    expect(onLocate).toHaveBeenLastCalledWith(targets[0]);
    fireEvent.click(screen.getByText("Inspect PCA score rows"));
    const rows=within(screen.getByRole("table",{name:"PCA score rows"}));
    fireEvent.click(rows.getAllByRole("button",{name:"Locate #1"})[1]);
    expect(onLocate).toHaveBeenLastCalledWith(targets[1]);
  });
  it("refuses to locate a saved score carrying a different field fingerprint",async () => {
    const {execute,onLocate}=await mount(true);
    fireEvent.change(screen.getByLabelText("Saved PCA"),{target:{value:digest.slice(0,32)}});
    expect(await screen.findByRole("alert")).toHaveTextContent(/object identities/);
    expect(execute).toHaveBeenCalledWith("experiment_observations_pca_get",{analysis_id:digest.slice(0,32),anchor_hash:anchor,offset:0});
    expect(screen.queryByRole("group",{name:"PCA score plot"})).toBeNull();
    expect(onLocate).not.toHaveBeenCalled();
  });
});
