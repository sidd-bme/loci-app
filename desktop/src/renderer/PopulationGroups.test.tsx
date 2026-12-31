// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { createHash } from "node:crypto";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ResearchDesktopApi, ResearchResult } from "../shared/research-contracts";
import { statisticsFigurePixels, type StatisticsFigureExportReceipt } from "../shared/statistics-figure-contracts";
import { linearScatterAxes } from "./PopulationChart";
import { checkedMembership, PopulationGroups } from "./PopulationGroups";
import { ResearchPopulationExplorer, type PopulationResponse } from "./ResearchPopulationExplorer";
import { fullChartView } from "./population-chart-view";

const X = "intensity:7261772058:mean", Y = "intensity:7261772059:mean";
const result: ResearchResult = {
  schema: "loci.research-result/v1", id: "a".repeat(32), revision_hash: "b".repeat(64),
  source_id: "c".repeat(32), source_sha256: "d".repeat(64), kind: "segmentation",
  created_at: "2026-10-18T00:00:00+00:00", object_count: 1000,
  arrays: { labels: { shape: [100, 10], dtype: "uint32" } },
};
const binding = (current = result) => ({ result_id: current.id, revision_hash: current.revision_hash,
  source_id: current.source_id, source_sha256: current.source_sha256! });
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.entries(value).sort(([a], [b]) => a.localeCompare(b))
    .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(",")}}`;
  return JSON.stringify(value);
}
const sha = (value: unknown) => createHash("sha256").update(canonical(value)).digest("hex");
const allLabels = Array.from({ length: 1000 }, (_, index) => index + 1);
const xDescriptor = { id: X, label: "raw X mean", kind: "intensity", unit: "source-intensity", channel: "raw X", statistic: "mean" };
const yDescriptor = { id: Y, label: "raw Y mean", kind: "intensity", unit: "source-intensity", channel: "raw Y", statistic: "mean" };
function membership(labels = [2, 3, 4], current = result) {
  const gate = { kind: "rectangle", x_metric: X, y_metric: Y, x_transform: "linear", y_transform: "linear",
    x_descriptor: xDescriptor, y_descriptor: yDescriptor, bounds: [2, 4, 4, 8], edge_policy: "include" };
  return {
    schema: "loci.population-gate/v1", ...binding(current), total_count: 1000,
    included_count: labels.length, labels, membership_sha256: sha({ ...binding(current), labels }),
    population_sha256: sha({ ...binding(current), labels: allLabels }), gate_sha256: sha(gate), gate,
    accounting: { excluded_missing_or_nonfinite_count: 0, excluded_nonpositive_log_count: 0,
      excluded_outside_count: 1000 - labels.length, axis_missing_or_nonfinite_counts: { x: 0, y: 0 },
      axis_nonpositive_log_counts: { x: 0, y: 0 } },
    centroids: labels.map((label) => ({ label, centroid_index: [Math.floor(((label - 1) % 1000) / 10), (label - 1) % 10], index_axes: "YX" })),
  };
}
type MembershipFixture = ReturnType<typeof membership>;
function populationData(current = result, xMetric = X, xOffset = 0): PopulationResponse {
  const value = (label: number, metric: string) => metric === X ? label - xOffset : metric === Y ? label * 2 : 1;
  const summary = (metric: string) => ({ metric, count: 1000, missing_count: 0,
    min: value(1, metric), max: value(1000, metric), mean: value(500.5, metric), median: value(500.5, metric) });
  const points = allLabels.filter((label) => label % 2 === 1).map((label) => ({ label, x: value(label, xMetric), y: label * 2 }));
  const log = (v: number) => v > 0 ? Math.log10(v) : null;
  const axis = (key: "x" | "y", metric: string) => ({
    min: log(summary(metric).min), max: log(summary(metric).max), values: points.map(p => log(p[key])),
  });
  return {
    scatter_log10: { x: axis("x", xMetric), y: axis("y", Y) },
    schema: "loci.population/v1", ...binding(current),
    metrics: [xDescriptor, yDescriptor,
      { id: "measure", label: "Area", kind: "area", unit: "pixel^2" }],
    query: { x_metric: xMetric, y_metric: Y, filters: [], sort: null, offset: 0, limit: 25,
      bins: 2, plot_limit: 500, selected_label: null }, total_count: 1000, filtered_count: 1000,
    accounting: { filter_excluded_count: 0, filter_missing_count: 0, scatter_missing_count: 0,
      metric_missing_counts: { [X]: 0, [Y]: 0, measure: 0 } },
    rows: allLabels.slice(0, 25).map((label) => ({ label, values: { [X]: value(label, X), [Y]: label * 2, measure: 1 },
      index_axes: "YX", centroid_index: [Math.floor((label - 1) / 10), (label - 1) % 10] })), selected: null,
    scatter: { points,
      total_count: 1000, displayed_count: 500, sampled: true, sampling: "deterministic-evenly-spaced-label-order" },
    histogram: { metric: xMetric, edges: xMetric === "measure" ? [1, 1] : [1, 501, 1000].map((label) => value(label, xMetric)),
      counts: xMetric === "measure" ? [1000] : [500, 500], finite_count: 1000,
      missing_count: 0, endpoints: "left-closed-right-open-last-closed" },
    summaries: { x: summary(xMetric), y: summary(Y) }, membership_sha256: "7".repeat(64), query_sha256: "8".repeat(64),
  };
}
function summary(id: string, name: string, labels = [2, 3, 4], current = result, kind = "gate") {
  return { id, name, ...binding(current), definition_kind: kind, included_count: labels.length,
    total_count: 1000, membership_sha256: membership(labels, current).membership_sha256, record_sha256: "5".repeat(64) };
}
const left = summary("1".repeat(32), "Left", [1, 2, 3]);
const right = summary("2".repeat(32), "Right", [2, 3, 4]);
function saved(id = "3".repeat(32), name = "Named", labels = [2, 3, 4], current = result) {
  const { centroids: _centroids, ...receipt } = membership(labels, current);
  const data = { schema: "loci.population-group/v1", id, name, definition: { kind: "gate", gate: receipt.gate }, receipt };
  return { id, kind: "population_group", revision: 1, updated_at: "2026-10-18T00:00:00+00:00",
    data: { ...data, record_sha256: sha(data) } };
}
type Run = (operation: string, request: Record<string, unknown>) => Promise<unknown>;
function mount(run?: Run, groups = [left, right]) {
  const execute = vi.fn<Run>(run ?? (async (operation) => {
    if (operation === "population_group_list") return { schema: "loci.population-group-list/v1", groups };
    if (operation === "population_gate_evaluate") return membership();
    if (operation === "population_group_save") return saved();
    throw new Error(`Unexpected operation: ${operation}`);
  }));
  const api = { execute } as unknown as ResearchDesktopApi;
  const onHighlight = vi.fn(), onSelect = vi.fn(), onViewChange = vi.fn();
  function Connected({ current, data }: { current: ResearchResult; data: PopulationResponse }) {
    const [scatterAxes, setScatterAxes] = useState(linearScatterAxes);
    return <PopulationGroups api={api} result={current} scatterAxes={scatterAxes} onAxesChange={setScatterAxes}
      data={data} disabled={false} selectedLabel={null} view={fullChartView()} onViewChange={onViewChange}
      onSelect={onSelect} onHighlight={onHighlight} />;
  }
  const element = (current = result, data = populationData(current)) => <Connected current={current} data={data} />;
  const rendered = render(element());
  return { ...rendered, api, execute, onHighlight, onSelect, onViewChange,
    replace: (current = result, data = populationData(current)) => rendered.rerender(element(current, data)) };
}
function editor() { return within(screen.getByRole("region", { name: "Population gates and groups" })); }
async function open() {
  fireEvent.click(screen.getByText("Axes, gates & groups", { selector: "button" }));
  await waitFor(() => expect(screen.getByLabelText("Combine group Left")).toBeInTheDocument());
}
function setRectangle(bounds = [2, 4, 4, 8]) {
  fireEvent.change(screen.getByLabelText("Population gate tool"), { target: { value: "rectangle" } });
  for (const [index, label] of ["X minimum", "X maximum", "Y minimum", "Y maximum"].entries()) {
    fireEvent.change(screen.getByLabelText(`Gate ${label}`), { target: { value: String(bounds[index]) } });
  }
}
function evaluate() { fireEvent.click(editor().getByRole("button", { name: "Evaluate gate on all objects" })); }
async function highlighted(count = 3) {
  await waitFor(() => expect(editor().getByText(`${count.toLocaleString()} of 1,000 objects highlighted.`)).toBeInTheDocument());
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => { resolve = resolvePromise; });
  return { promise, resolve };
}
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("Exact membership response validation", () => {
  it("accepts the full engine-shaped sparse membership without using the scatter sample", () => {
    const receipt = membership([1, 42, 90000]);
    expect(checkedMembership(receipt, result)).toBe(receipt);
    expect(receipt.membership_sha256).toBe(sha({ ...binding(), labels: [1, 42, 90000] }));
  });
  const failures: Array<[string, (receipt: MembershipFixture) => void]> = [
    ["result", (receipt) => { receipt.result_id = "f".repeat(32); }],
    ["revision", (receipt) => { receipt.revision_hash = "f".repeat(64); }],
    ["source ID", (receipt) => { receipt.source_id = "f".repeat(32); }],
    ["source SHA", (receipt) => { receipt.source_sha256 = "f".repeat(64); }],
    ["hash", (receipt) => { receipt.membership_sha256 = "not-a-sha256"; }],
    ["population size", (receipt) => { receipt.total_count = 999; }],
    ["count", (receipt) => { receipt.included_count = 2; }],
    ["over-limit population", (receipt) => { receipt.total_count = 100001; }],
    ["duplicate labels", (receipt) => { receipt.labels = [2, 2, 4]; }],
    ["unsorted labels", (receipt) => { receipt.labels = [4, 3, 2]; }],
    ["background label", (receipt) => { receipt.labels[0] = 0; }],
    ["noninteger label", (receipt) => { receipt.labels[0] = 1.5; }],
    ["centroid identity", (receipt) => { receipt.centroids[0].label = 1; }],
    ["centroid axes", (receipt) => { receipt.centroids[0].index_axes = "XY"; }],
    ["centroid dimensions", (receipt) => { receipt.centroids[0].centroid_index = [1]; }],
    ["nonfinite centroid", (receipt) => { receipt.centroids[0].centroid_index[0] = Infinity; }],
  ];
  it.each(failures)("refuses stale or malformed %s before highlighting", (_name, mutate) => {
    const receipt = membership(); mutate(receipt);
    expect(() => checkedMembership(receipt, result)).toThrow(/exact result revision/);
  });
});

describe("Reproducible gate and named group controls", () => {
  it("keeps the full detector, statistic, unit and transform on long axes", async () => {
    const { replace, container } = mount();
    const data = populationData(result);
    data.metrics = data.metrics.map(metric => metric.id === Y ? { ...metric, label: "3: 605 nm emission mean" }
      : metric.id === X ? { ...metric, label: "1: Far-red detector, maximum intensity of all assigned disjoint pixels" } : metric);
    replace(result, data);
    await open();
    fireEvent.change(screen.getByLabelText("Relationship Y scale"), { target: { value: "log10" } });
    const captions = container.querySelectorAll(".population-axis-caption");
    expect(captions).toHaveLength(2);
    expect(captions[0]).toHaveTextContent("log10(3: 605 nm emission mean (source units))");
    expect(captions[1]).toHaveTextContent("maximum intensity of all assigned disjoint pixels (source units)");
    expect(container.querySelector("svg.population-chart")).toHaveAccessibleName(/log10\(3: 605 nm emission mean .*versus.*maximum intensity/);
  });

  it("reserves the empty group message for a successful read and allows a retry", async () => {
    const pending = deferred<unknown>();
    let calls = 0;
    mount(async () => ++calls === 1 ? pending.promise : { groups: [left] });
    fireEvent.click(screen.getByText("Axes, gates & groups", { selector: "button" }));
    const empty = "No named groups on this revision yet.";
    expect(editor().getByText("Loading named groups…")).toBeVisible();
    expect(screen.queryByText(empty)).toBeNull();
    await act(async () => pending.resolve({ groups: null }));
    expect(editor().getByRole("alert")).toHaveTextContent("Could not read saved groups");
    expect(screen.queryByText(empty)).toBeNull();
    fireEvent.click(editor().getByRole("button", { name: "Retry groups" }));
    expect(await screen.findByLabelText("Combine group Left")).toBeVisible();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("discards a delayed list after the groups panel is closed and reopened", async () => {
    const pending = deferred<unknown>();
    let calls = 0;
    mount(async () => ++calls === 1 ? pending.promise : { groups: [left] });
    const toggle = screen.getByText("Axes, gates & groups", { selector: "button" });
    fireEvent.click(toggle);
    fireEvent.click(toggle);
    await open();
    await act(async () => pending.resolve({ groups: [] }));
    expect(screen.getByLabelText("Combine group Left")).toBeVisible();
  });

  it("keeps unused group actions out of axes setup and releases the download with the gate", async () => {
    const { execute } = mount(undefined, []);
    fireEvent.click(screen.getByText("Axes, gates & groups", { selector: "button" }));
    await screen.findByText("No named groups on this revision yet.");
    expect(screen.queryByLabelText("Population group name")).toBeNull();
    expect(screen.queryByRole("button", { name: "Save union" })).toBeNull();
    setRectangle();
    expect(editor().getByText(/Checks every eligible object/)).toBeVisible();
    evaluate();
    await highlighted();
    expect(editor().getByText("Download exact membership record")).toBeEnabled();
    expect(editor().getByRole("button", { name: "Save fixed group & gate" })).toBeDisabled();
    fireEvent.click(editor().getByText("Clear highlight"));
    expect(editor().queryByText("Download exact membership record")).toBeNull();
    expect(screen.queryByLabelText("Population group name")).toBeNull();
    expect(execute.mock.calls.map(([name]) => name)).toEqual(["population_group_list", "population_gate_evaluate"]);
  });

  it("submits exact keyboard rectangle bounds and saves the evaluated membership hash with the trimmed name", async () => {
    const { execute, onHighlight, onSelect } = mount(); await open(); setRectangle(); evaluate(); await highlighted();
    expect(execute).toHaveBeenCalledWith("population_gate_evaluate", {
      result_id: result.id, revision_hash: result.revision_hash, include_centroids: true,
      gate: { kind: "rectangle", x_metric: X, y_metric: Y, x_transform: "linear", y_transform: "linear", bounds: [2, 4, 4, 8] },
    });
    expect(onHighlight).toHaveBeenLastCalledWith(membership());
    expect(onSelect).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("Population group name"), { target: { value: "  Positives  " } });
    fireEvent.click(editor().getByRole("button", { name: "Save fixed group & gate" }));
    await waitFor(() => expect(execute).toHaveBeenCalledWith("population_group_save", {
      result_id: result.id, revision_hash: result.revision_hash, name: "Positives",
      gate: { kind: "rectangle", x_metric: X, y_metric: Y, x_transform: "linear", y_transform: "linear", bounds: [2, 4, 4, 8] },
      membership_sha256: membership().membership_sha256,
    }));
  });

  it("uses complete membership of 1000 objects while only 500 scatter points are drawn", async () => {
    const { container, onHighlight } = mount(async (operation) => operation === "population_group_list" ? { groups: [left, right] } : membership(allLabels));
    await open(); setRectangle([1, 1000, 2, 2000]); evaluate(); await highlighted(1000);
    const highlightedMembership = onHighlight.mock.calls.at(-1)![0] as MembershipFixture;
    expect(highlightedMembership.labels).toHaveLength(1000);
    expect(highlightedMembership.labels).toContain(1000);
    expect(container.querySelector('[data-point-label="1000"]')).toBeNull();
    expect(container.querySelectorAll("circle.population-point")).toHaveLength(500);
    expect(container.querySelectorAll("circle.population-point.selected")).toHaveLength(500);
  });

  it("submits polygon geometry in the chosen log10 coordinates and keeps accounting visible", async () => {
    const labels = [1, 2, 3, 4, 5, 6, 7]; // raw X*raw Y <= 100; label 8 gives 128.
    const { execute } = mount(async (operation) => operation === "population_group_list" ? { groups: [left, right] } : membership(labels));
    await open();
    fireEvent.change(screen.getByLabelText("Population gate tool"), { target: { value: "polygon" } });
    for (const axis of ["X", "Y"]) fireEvent.change(screen.getByLabelText(`Relationship ${axis} scale`), { target: { value: "log10" } });
    fireEvent.change(screen.getByLabelText("Gate polygon vertices"), { target: { value: "0, 0\n2, 0\n0, 2" } });
    evaluate(); await highlighted(7);
    expect(execute).toHaveBeenCalledWith("population_gate_evaluate", {
      result_id: result.id, revision_hash: result.revision_hash, include_centroids: true,
      gate: { kind: "polygon", x_metric: X, y_metric: Y, x_transform: "log10", y_transform: "log10", vertices: [[0, 0], [2, 0], [0, 2]] },
    });
    expect(editor().getByText(/993 outside, 0 missing or non-finite, 0 nonpositive on log axes/)).toBeVisible();
    expect(editor().getByText(/Includes edges/)).toBeVisible();
    expect(screen.getByText("In view").closest("p")).toHaveTextContent(/pairs/);
    const gate = editor().getByRole("button", { name: "Evaluate gate on all objects" })
      .closest<HTMLElement>(".population-gate-panel")!;
    const scope = within(gate).getByText("Full revision");
    expect(scope.closest('[role="status"]')).toHaveTextContent("7 of 1,000 objects highlighted.");
    expect(within(gate).getByText(/993 outside/)).toBeVisible();
    expect(document.querySelectorAll(".population-gate-outline")).toHaveLength(1);
    expect(editor().getByText("Download exact membership record")).toBeEnabled();
    fireEvent.change(screen.getByLabelText("Relationship Y scale"), { target: { value: "linear" } });
    expect(editor().queryByText("Download exact membership record")).toBeNull();
    expect(document.querySelector(".population-gate-outline")).toBeNull();
  });

  it.each(["blank", "nonfinite", "reversed"])("refuses %s rectangle drafts before an engine request", async (problem) => {
    const { execute } = mount(); await open(); setRectangle();
    fireEvent.change(screen.getByLabelText("Gate X minimum"), { target: { value: problem === "blank" ? "" : problem === "nonfinite" ? "Infinity" : "5" } });
    evaluate(); await screen.findByRole("alert");
    expect(execute.mock.calls.some(([operation]) => operation === "population_gate_evaluate")).toBe(false);
  });

  it("loads a fixed saved group with the exact revision and complete centroids", async () => {
    const { execute, onHighlight } = mount(async (operation) => {
      if (operation === "population_group_list") return { groups: [left, right] };
      return { group: saved(left.id, "Left", [1, 2, 3]), membership: membership([1, 2, 3]) };
    });
    await open(); fireEvent.click(editor().getByRole("button", { name: "Highlight Left" })); await highlighted();
    expect(execute).toHaveBeenCalledWith("population_group_get", {
      result_id: result.id, revision_hash: result.revision_hash, group_id: left.id, include_centroids: true,
    });
    expect(onHighlight.mock.calls.at(-1)![0].labels).toEqual([1, 2, 3]);
    expect(editor().queryByRole("button", { name: "Save fixed group & gate" })).not.toBeInTheDocument();
  });

  it("keeps a different membership out of a saved group's highlight and download", async () => {
    let stale = true;
    const { onHighlight } = mount(async operation => {
      if (operation === "population_group_list") return { groups: [left, right] };
      if (operation === "population_group_export") return { json: JSON.stringify(saved(left.id, "Left", [2, 3, 4])) };
      return { group: saved(left.id, "Left", [1, 2, 3]), membership: membership(stale ? [2, 3, 4] : [1, 2, 3]) };
    });
    await open();
    fireEvent.click(editor().getByRole("button", { name: "Highlight Left" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("does not match");
    expect(onHighlight).toHaveBeenLastCalledWith(null);
    expect(editor().queryByText("Download exact membership record")).toBeNull();
    stale = false;
    fireEvent.click(editor().getByRole("button", { name: "Highlight Left" }));
    await highlighted();
    fireEvent.click(editor().getByRole("button", { name: "Download exact membership record" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("does not match");
    expect(onHighlight.mock.calls.at(-1)![0].labels).toEqual([1, 2, 3]);
  });

  it.each(["union", "intersection", "unclassified"] as const)("creates an exact %s group from overlapping fixed groups", async (mode) => {
    const labels = mode === "union" ? [1, 2, 3, 4] : mode === "intersection" ? [2, 3] : allLabels.slice(4);
    const generated = saved("4".repeat(32), `Combined ${mode}`, labels);
    let combined = false;
    const { execute, onHighlight } = mount(async (operation) => {
      if (operation === "population_group_list") return { groups: [left, right, ...(combined ? [summary(generated.id, generated.data.name, labels, result, "combination")] : [])] };
      if (operation === "population_group_combine") { combined = true; return generated; }
      return { group: generated, membership: membership(labels) };
    });
    await open();
    fireEvent.click(screen.getByLabelText("Combine group Left")); fireEvent.click(screen.getByLabelText("Combine group Right"));
    fireEvent.change(screen.getByLabelText("Population group name"), { target: { value: generated.data.name } });
    fireEvent.click(editor().getByRole("button", { name: `Save ${mode}` }));
    await waitFor(() => expect(execute).toHaveBeenCalledWith("population_group_combine", {
      result_id: result.id, revision_hash: result.revision_hash, group_ids: [left.id, right.id], name: generated.data.name, mode,
    }));
    const checkbox = await screen.findByLabelText(`Combine group ${generated.data.name}`);
    expect(checkbox.closest("li")).toHaveTextContent(`${generated.data.name}, ${labels.length}`);
    // The saved combination replaces the previous highlight immediately.
    await highlighted(labels.length);
    expect(editor().getByRole("status")).toHaveTextContent(generated.data.name);
    expect(execute).toHaveBeenCalledWith("population_group_get", {
      result_id: result.id, revision_hash: result.revision_hash, group_id: generated.id, include_centroids: true,
    });
    fireEvent.click(editor().getByRole("button", { name: `Highlight ${generated.data.name}` })); await highlighted(labels.length);
    expect(onHighlight.mock.calls.at(-1)![0].labels).toEqual(labels);
  });

  it("applies a reusable gate from another result as a newly named group on the current revision", async () => {
    const otherResult = { ...result, id: "e".repeat(32), revision_hash: "f".repeat(64) };
    const reference = summary("6".repeat(32), "Reference", [1, 2, 3], otherResult);
    const created = saved("7".repeat(32), "Applied", [2, 3, 4]);
    let applied = false;
    const { execute } = mount(async (operation) => {
      if (operation === "population_group_list") return { groups: [left, right, reference, ...(applied ? [summary(created.id, "Applied")] : [])] };
      if (operation === "population_gate_apply") { applied = true; return created; }
      if (operation === "population_group_get") return { group: created, membership: membership() };
      throw new Error(`Unexpected operation: ${operation}`);
    });
    await open(); fireEvent.change(screen.getByLabelText("Population group name"), { target: { value: "Applied" } });
    fireEvent.click(editor().getByText("Apply a saved gate to this result", { selector: "summary" }));
    fireEvent.click(editor().getByRole("button", { name: "Apply Reference as new group" }));
    await waitFor(() => expect(execute).toHaveBeenCalledWith("population_gate_apply", {
      result_id: result.id, revision_hash: result.revision_hash, group_id: reference.id, name: "Applied",
    }));
    expect(await screen.findByLabelText("Combine group Applied")).toBeInTheDocument();
    expect(created.id).not.toBe(reference.id);
    await highlighted(3);
    expect(editor().getByRole("status")).toHaveTextContent("Applied");
    expect(screen.getByLabelText("Population group name")).toHaveValue("");
  });

  it("isolates unavailable-source groups while keeping intact current groups usable and reusable gates discoverable", async () => {
    const otherResult = { ...result, id: "e".repeat(32), revision_hash: "f".repeat(64), source_id: "9".repeat(32), source_sha256: "9".repeat(64) };
    const unavailableOtherGate = { ...summary("6".repeat(32), "Unavailable Other Gate", [1, 2, 3], otherResult), source_available: false };
    const unavailableOwnGroup = { ...summary("8".repeat(32), "Unavailable Own", [5], result), source_available: false };
    const created = saved("7".repeat(32), "Applied Reused", [2, 3, 4]);
    let applied = false;
    const { execute } = mount(async (operation) => {
      if (operation === "population_group_list") return { groups: [left, unavailableOwnGroup, unavailableOtherGate, ...(applied ? [summary(created.id, "Applied Reused")] : [])] };
      if (operation === "population_gate_apply") { applied = true; return created; }
      if (operation === "population_group_get") return { group: saved(left.id, "Left", [1, 2, 3]), membership: membership([1, 2, 3]) };
      throw new Error(`Unexpected operation: ${operation}`);
    });
    await open();
    expect(screen.getByLabelText("Combine group Left")).toBeEnabled();
    expect(editor().getByRole("button", { name: "Highlight Left" })).toBeEnabled();

    expect(screen.getByText(/Unavailable Own, 1 \(source unavailable\)/)).toBeInTheDocument();
    expect(screen.getByLabelText("Combine group Unavailable Own")).toBeDisabled();
    expect(editor().getByRole("button", { name: "Highlight Unavailable Own" })).toBeDisabled();

    fireEvent.change(screen.getByLabelText("Population group name"), { target: { value: "Applied Reused" } });
    fireEvent.click(editor().getByText("Apply a saved gate to this result", { selector: "summary" }));
    fireEvent.click(editor().getByRole("button", { name: "Apply Unavailable Other Gate as new group" }));
    await waitFor(() => expect(execute).toHaveBeenCalledWith("population_gate_apply", {
      result_id: result.id, revision_hash: result.revision_hash, group_id: unavailableOtherGate.id, name: "Applied Reused",
    }));
    expect(await screen.findByLabelText("Combine group Applied Reused")).toBeInTheDocument();
    // Creation succeeded but the follow-up response belongs to the old group.
    expect(await screen.findByRole("alert")).toHaveTextContent("Saved “Applied Reused”");
    expect(editor().queryByText("Download exact membership record")).toBeNull();
  });
});

describe("Gate response invalidation", () => {
  it.each(["geometry", "metric", "result"])("does not highlight a delayed response after %s changes", async (change) => {
    const pending = deferred<MembershipFixture>();
    const { execute, container, replace, onHighlight } = mount(async (operation) => operation === "population_group_list" ? { groups: [left, right] } : pending.promise);
    await open(); setRectangle(); evaluate();
    expect(execute.mock.calls.some(([operation]) => operation === "population_gate_evaluate")).toBe(true);
    if (change === "geometry") {
      fireEvent.keyDown(container.querySelector("svg.population-chart")!, { key: "Escape" });
      expect(screen.getByLabelText("Gate X minimum")).toHaveValue("");
    } else if (change === "metric") replace(result, populationData(result, "measure"));
    else replace({ ...result, id: "e".repeat(32), revision_hash: "f".repeat(64), parent_id: result.id });
    await act(async () => { pending.resolve(membership()); await pending.promise; });
    expect(onHighlight.mock.calls.filter(([value]) => value !== null)).toHaveLength(0);
    expect(container.querySelectorAll("circle.population-point.selected")).toHaveLength(0);
    expect(screen.queryByText(/objects highlighted/)).not.toBeInTheDocument();
  });

  it("clears fixed membership when a correction creates a new revision and keeps parent groups out of the new list", async () => {
    const { replace, onHighlight, container } = mount(); await open(); setRectangle(); evaluate(); await highlighted();
    expect(container.querySelectorAll("circle.population-point.selected")).toHaveLength(1); // Only label 3 is displayed.
    replace({ ...result, id: "e".repeat(32), revision_hash: "f".repeat(64), parent_id: result.id });
    expect(onHighlight).toHaveBeenLastCalledWith(null);
    expect(container.querySelectorAll("circle.population-point.selected")).toHaveLength(0);
    expect(screen.queryByLabelText("Combine group Left")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Population gate tool")).toHaveValue("inspect");
    expect(screen.queryByLabelText("Gate X minimum")).toBeNull();
    expect(editor().getByText("No named groups on this revision yet.")).toBeInTheDocument();
  });

  it("clears selected combination operands when a correction creates a new revision", async () => {
    const { replace } = mount(); await open();
    fireEvent.click(screen.getByLabelText("Combine group Left"));
    fireEvent.change(screen.getByLabelText("Population group name"), { target: { value: "New combination" } });
    expect(editor().getByRole("button", { name: "Save union" })).toBeEnabled();
    replace({ ...result, id: "e".repeat(32), revision_hash: "f".repeat(64), parent_id: result.id });
    expect(screen.queryByLabelText("Combine group Left")).not.toBeInTheDocument();
    expect(editor().queryByRole("button", { name: "Save union" })).not.toBeInTheDocument();
    expect(screen.getByLabelText("Population group name")).toHaveValue("");
    expect(screen.getByText("Apply a saved gate to this result")).toBeVisible();
  });

  it("refuses an engine response carrying another source identity without highlighting it", async () => {
    const wrong = membership(); wrong.source_sha256 = "0".repeat(64);
    const { onHighlight } = mount(async (operation) => operation === "population_group_list" ? { groups: [left, right] } : wrong);
    await open(); setRectangle(); evaluate();
    expect(await screen.findByRole("alert")).toHaveTextContent("exact result revision");
    expect(onHighlight.mock.calls.filter(([value]) => value !== null)).toHaveLength(0);
  });
});

describe("Relationship axes and figure export", () => {
  async function figures(xOffset = 3) {
    const data = populationData(result, X, xOffset);
    data.query.bins = 16;
    const exportStatisticsFigure = vi.fn<NonNullable<ResearchDesktopApi["exportStatisticsFigure"]>>(async () => null);
    const api = { execute: async (operation: string) => operation === "population_query" ? data : { groups: [left, right] },
      exportStatisticsFigure } as unknown as ResearchDesktopApi;
    render(<ResearchPopulationExplorer api={api} result={result} selectedLabel={null} onSelect={vi.fn()} onLocate={vi.fn()} />);
    await screen.findByRole("table", { name: "Population object table" });
    await open();
    fireEvent.click(screen.getByText("Export figure"));
    const form = screen.getByRole("form", { name: "Statistics figure export" });
    const choose = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
    return { data, exportStatisticsFigure, form, choose, save: within(form).getByRole("button", { name: "Export SVG + PNG…" }) };
  }

  it("separates a selected nonmember from the gate and preserves group colour on enlarge", async () => {
    const data = populationData();
    data.query.bins = 16;
    data.query.selected_label = 1;
    data.selected = { row: data.rows[0], filtered_index: 0 };
    const api = { execute: async (operation: string) => {
      if (operation === "population_query") return data;
      if (operation === "population_group_list") return { groups: [left, right] };
      if (operation === "population_gate_evaluate") return membership([2, 3, 4]);
      throw new Error("Unexpected operation");
    } } as unknown as ResearchDesktopApi;
    render(<ResearchPopulationExplorer api={api} result={result} selectedLabel={1} onSelect={vi.fn()} onLocate={vi.fn()} />);
    await screen.findByRole("table", { name: "Population object table" });
    await open(); setRectangle(); evaluate(); await highlighted();
    const inspect = (panel: Element) => {
      const plot = panel.querySelector(".population-scatter")!;
      const selected = plot.querySelector('[data-point-label="1"]')!;
      expect(selected).toHaveAttribute("aria-pressed", "true");
      expect(selected).toHaveAccessibleDescription("Outside highlighted group");
      expect(plot.querySelector(".population-selection-ring circle:last-child")).toHaveAttribute("fill", "var(--mineral)");
      expect(Array.from(plot.querySelectorAll("circle.selected"), p => p.getAttribute("data-point-label"))).toEqual(["3"]);
      expect(panel.querySelector(".population-chart-readout")).toHaveTextContent("Object #1, outside group");
    };
    inspect(document.querySelector(".population-groups")!);
    fireEvent.click(screen.getByText("Axes, gates & groups", { selector: "button" }));
    fireEvent.click(screen.getByLabelText("Enlarge relationship chart"));
    inspect(screen.getByRole("dialog"));
  });

  it("shares log axes, zoom and sample accounting with the enlarged chart after Gates collapses", async () => {
    const { data, choose, form, save, exportStatisticsFigure } = await figures();
    choose("Relationship X scale", "log10");
    const plot = screen.getByRole("group", { name: /log10\(raw X mean \(source units\)\)/ });
    expect(plot.querySelectorAll("circle")).toHaveLength(498);
    const full = [Math.log10(2), Math.log10(997)].join(",");
    expect(plot).toHaveAttribute("data-view-x", full);
    fireEvent.pointerEnter(plot.querySelector("circle")!);
    expect(screen.getByText(/Object #5, log10/)).toBeVisible();
    fireEvent.click(screen.getByLabelText("Zoom in relationship"));
    expect(plot).not.toHaveAttribute("data-view-x", full);
    expect(screen.queryByText(/Object #5, log10/)).toBeNull();
    fireEvent.click(screen.getByText("Axes, gates & groups"));
    const chart = screen.getByRole("region", { name: "Relationship chart" });
    expect(chart).toHaveTextContent("X log10, Y linear");
    expect(chart).not.toHaveTextContent("Figure export uses linear axes");
    expect(chart).toHaveTextContent("500 of 1000 valid pairs");
    expect(chart).toHaveTextContent("2 sampled pairs omitted for nonpositive values");
    const caption = `${plot.querySelectorAll("circle").length} of 500 sampled pairs in view`;
    expect(chart).toHaveTextContent(caption);
    fireEvent.click(screen.getByLabelText("Enlarge relationship chart"));
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent(caption);
    expect(dialog).toHaveTextContent("X log10, Y linear");
    const enlarged = within(dialog).getByRole("group", { name: /log10/ });
    expect(enlarged).toHaveAttribute("data-view-x", plot.getAttribute("data-view-x"));
    fireEvent.keyDown(enlarged, { key: "ArrowRight" });
    expect(plot).toHaveAttribute("data-view-x", enlarged.getAttribute("data-view-x"));
    fireEvent.keyDown(dialog, { key: "Escape" });

    choose("Figure chart", "scatter");
    expect(within(form).getByRole("option", { name: "Current chart view" })).toBeEnabled();
    expect(form).toHaveTextContent("X log10, Y linear");
    expect(form).toHaveTextContent("500-point sample from 1,000 valid pairs");
    expect(form).not.toHaveTextContent(/same .*display sample|Uses the visible axes/);
    expect(within(form).getByRole("option", { name: "Full data range" })).toBeEnabled();
    expect(form).toHaveTextContent("498 points in figure. 2 omitted for nonpositive values.");
    fireEvent.click(save);
    await screen.findByText("Export cancelled.");
    expect(exportStatisticsFigure).toHaveBeenCalledWith(expect.objectContaining({
      schema_version: "loci.statistics-figure-request/v2", axes: { x: "log10", y: "linear" },
      chart: "scatter", domain: { mode: "full" }, query: data.query, membership_sha256: data.membership_sha256,
    }));
    choose("Figure display domain", "current");
    const inView = plot.querySelectorAll("circle").length;
    expect(inView).toBeGreaterThan(0);
    expect(inView).toBeLessThan(498);
    expect(form).toHaveTextContent(`${inView} points in figure. 2 omitted for nonpositive values. ${498 - inView} outside this view.`);
    fireEvent.click(save);
    await screen.findByText("Export cancelled.");
    expect(exportStatisticsFigure).toHaveBeenLastCalledWith(expect.objectContaining({
      schema_version: "loci.statistics-figure-request/v2", axes: { x: "log10", y: "linear" },
      domain: { mode: "view", x: [expect.closeTo(.29, 12), expect.closeTo(.99, 12)], y: [expect.closeTo(.15, 12), expect.closeTo(.85, 12)] },
      query: data.query, membership_sha256: data.membership_sha256,
    }));
    expect(data.scatter.points[0].x).toBe(-2);
  });

  it("blocks both log figure domains when no pairs are positive and keeps the histogram linear", async () => {
    const { choose, form, save, exportStatisticsFigure } = await figures(1000);
    choose("Figure display domain", "current");
    choose("Relationship X scale", "log10");
    expect(screen.getByText(/No sampled pairs are positive/)).toBeVisible();
    expect(screen.queryByText(/No objects have finite values/)).toBeNull();
    expect(save).toBeEnabled();
    fireEvent.click(save);
    await screen.findByText("Export cancelled.");
    expect(exportStatisticsFigure).toHaveBeenCalledWith(expect.objectContaining({
      chart: "histogram", domain: { mode: "current", x: [-999, 0], y: [0, 500] },
    }));
    choose("Figure chart", "scatter");
    expect(save).toBeDisabled();
    fireEvent.submit(form);
    expect(exportStatisticsFigure).toHaveBeenCalledTimes(1);
    choose("Figure display domain", "full");
    expect(save).toBeDisabled();
    expect(form).toHaveTextContent("No positive pairs");
    fireEvent.submit(form);
    expect(exportStatisticsFigure).toHaveBeenCalledTimes(1);
    choose("Relationship X scale", "linear");
    expect(save).toBeEnabled();
  });

  it("invalidates saved and pending Current receipts when the view or either axis changes", async () => {
    const { data, choose, save, exportStatisticsFigure } = await figures();
    const [width_px, height_px] = statisticsFigurePixels(85, 65);
    const artifact = { sha256: "6".repeat(64), size_bytes: 10 };
    const receipt: StatisticsFigureExportReceipt = { ...binding(), schema_version: "loci.statistics-figure-receipt/v1",
      basename: "test.loci-figure", width_mm: 85, height_mm: 65, width_px, height_px, dpi: 600,
      membership_sha256: data.membership_sha256, query_sha256: data.query_sha256,
      artifacts: { "figure.png": artifact, "figure.svg": artifact, "manifest.json": artifact } };
    const pending = deferred<StatisticsFigureExportReceipt>();
    exportStatisticsFigure.mockResolvedValueOnce(receipt).mockReturnValueOnce(pending.promise);
    choose("Figure chart", "scatter");
    choose("Figure display domain", "current");
    fireEvent.click(save);
    await screen.findByText(/Saved test.loci-figure/);
    fireEvent.click(screen.getByLabelText("Zoom in relationship"));
    expect(screen.queryByText(/Saved test.loci-figure/)).toBeNull();
    fireEvent.click(screen.getByLabelText("Reset relationship view"));
    fireEvent.click(save);
    choose("Relationship Y scale", "log10");
    const mode = screen.getByLabelText("Figure display domain");
    expect(mode).toBeDisabled();
    expect(mode).toHaveValue("current");
    choose("Relationship Y scale", "linear");
    await act(async () => { pending.resolve(receipt); await pending.promise; });
    expect(save).toBeEnabled();
    expect(screen.queryByText(/Saved test.loci-figure/)).toBeNull();
    choose("Relationship Y scale", "log10");
    expect(within(mode).getByText("Current chart view")).toBeEnabled();
    const logReceipt: StatisticsFigureExportReceipt = { ...receipt, schema_version: "loci.statistics-figure-receipt/v2",
      axes: { x: "linear", y: "log10" }, domain: { mode: "view", ...fullChartView() } };
    exportStatisticsFigure.mockResolvedValueOnce({ ...logReceipt, domain: { mode: "full" } })
      .mockResolvedValueOnce(logReceipt);
    fireEvent.click(save);
    expect(await screen.findByRole("alert")).toHaveTextContent("requested axes and view");
    expect(screen.queryByText(/Saved test.loci-figure/)).toBeNull();
    fireEvent.click(save);
    await screen.findByText(/Saved test.loci-figure/);
    choose("Relationship X scale", "log10");
    expect(screen.queryByText(/Saved test.loci-figure/)).toBeNull();
  });
});
