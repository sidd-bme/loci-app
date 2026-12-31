// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { webcrypto } from "node:crypto";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { previousFloat, ResearchPopulationExplorer, type PopulationFilter, type PopulationResponse, type PopulationRow } from "./ResearchPopulationExplorer";
import type { ResearchDesktopApi, ResearchResult } from "../shared/research-contracts";

const result: ResearchResult = { id: "result-a", revision_hash: "a".repeat(64), source_id: "source-a", source_sha256: "b".repeat(64),
  kind: "segmentation", created_at: "2026-10-03", object_count: 1000, arrays: { image: { shape: [64, 64] }, labels: { shape: [64, 64] } },
  selection: { x: 0, y: 0, width: 64, height: 64, level: 0, z: 2, c: 0, t: 3 } };
const objects: PopulationRow[] = Array.from({ length: 1000 }, (_, index) => ({ label: index + 1,
  values: { measure: index + 1, voxel_count: index + 2 }, index_axes: "YX", centroid_index: [index % 60 + 0.5, index % 60 + 0.5],
  bbox_start: [index % 60, index % 60], bbox_stop_exclusive: [index % 60 + 2, index % 60 + 2] }));

function response(request: Record<string, unknown>, input = objects, exactResult = result): PopulationResponse {
  const x = String(request.x_metric ?? "measure"), y = String(request.y_metric ?? "voxel_count");
  const filters = (request.filters ?? []) as PopulationFilter[];
  const filtered = input.filter((row) => filters.every(({ metric, min, max }) => row.values[metric] !== null &&
    (min === undefined || row.values[metric]! >= min) && (max === undefined || row.values[metric]! <= max)));
  const sort = request.sort as { metric: string; direction: "asc" | "desc" } | undefined;
  const ordered = [...filtered].sort((left, right) => {
    if (!sort) return left.label - right.label;
    const a = sort.metric === "label" ? left.label : left.values[sort.metric];
    const b = sort.metric === "label" ? right.label : right.values[sort.metric];
    if (a === null || b === null) return a === b ? left.label - right.label : a === null ? 1 : -1;
    return (sort.direction === "asc" ? 1 : -1) * (a - b) || left.label - right.label;
  });
  const selectedLabel = request.selected_label as number | null;
  const selectedRow = input.find((row) => row.label === selectedLabel);
  const selectedIndex = ordered.findIndex((row) => row.label === selectedLabel);
  const finite = filtered.filter((row) => row.values[x] !== null);
  const pairs = filtered.filter((row) => row.values[x] !== null && row.values[y] !== null).map((row) => ({ label: row.label, x: row.values[x]!, y: row.values[y]! }));
  const plotLimit = Number(request.plot_limit);
  const sampled = pairs.length > plotLimit;
  const points = sampled ? Array.from({ length: plotLimit }, (_, index) =>
    pairs[plotLimit === 1 ? 0 : Math.floor(index * (pairs.length - 1) / (plotLimit - 1))]) : pairs;
  const values = finite.map((row) => row.values[x]!);
  const low = Math.min(...values), high = Math.max(...values), mid = low / 2 + high / 2;
  const counts = values.length ? low === high ? [values.length] : [values.filter((value) => value < mid).length, values.filter((value) => value >= mid).length] : [];
  const offset = Number(request.offset);
  const summary = (metric: string) => {
    const numbers = filtered.map((row) => row.values[metric]).filter((value): value is number => value !== null).sort((a, b) => a - b);
    return { metric: input.length ? metric : null, count: numbers.length, missing_count: filtered.length - numbers.length,
      min: numbers[0] ?? null, max: numbers.at(-1) ?? null, mean: numbers.length ? numbers.reduce((sum, value) => sum + value / numbers.length, 0) : null,
      median: numbers.length ? numbers[Math.floor(numbers.length / 2)] : null };
  };
  const log = (value: number | null) => value !== null && value > 0 ? Math.log10(value) : null;
  const axis = (key: "x" | "y", metric: string) => {
    const { min, max } = summary(metric);
    return { min: log(min), max: log(max), values: points.map(p => log(p[key])) };
  };
  return { scatter_log10: { x: axis("x", x), y: axis("y", y) }, schema: "loci.population/v1", result_id: exactResult.id, revision_hash: exactResult.revision_hash, source_id: exactResult.source_id,
    source_sha256: exactResult.source_sha256!, metrics: input.length ? [{ id: "measure", label: "Area", kind: "area", unit: "um^2" }, { id: "voxel_count", label: "Pixel count", kind: "count", unit: "pixel" }] : [],
    query: { x_metric: input.length ? x : null, y_metric: input.length ? y : null, filters, sort: sort ?? null, offset, limit: Number(request.limit),
      bins: Number(request.bins), plot_limit: plotLimit, selected_label: selectedLabel }, total_count: input.length, filtered_count: filtered.length,
    accounting: { filter_excluded_count: input.length - filtered.length, filter_missing_count: input.filter((row) => filters.some(({ metric }) => row.values[metric] === null)).length,
      scatter_missing_count: filtered.length - pairs.length, metric_missing_counts: { measure: filtered.filter((row) => row.values.measure === null).length,
        voxel_count: filtered.filter((row) => row.values.voxel_count === null).length } },
    rows: ordered.slice(offset, offset + Number(request.limit)), selected: selectedRow ? { row: selectedRow, filtered_index: selectedIndex < 0 ? null : selectedIndex } : null,
    histogram: { metric: input.length ? x : null, edges: counts.length ? low === high ? [low, high] : [low, mid, high] : [], counts,
      finite_count: finite.length, missing_count: filtered.length - finite.length, endpoints: "left-closed-right-open-last-closed" },
    scatter: { points, displayed_count: points.length, total_count: pairs.length, sampled, sampling: sampled ? "deterministic-evenly-spaced-label-order" : "all" },
    summaries: { x: summary(x), y: summary(y) },
    membership_sha256: "c".repeat(64), query_sha256: "d".repeat(64) };
}
function api(run = (request: Record<string, unknown>) => Promise.resolve(response(request))) {
  return { execute: vi.fn((operation: string, request: Record<string, unknown>) => {
    if (operation !== "population_query") throw new Error("Unexpected operation"); return run(request);
  }) } as unknown as ResearchDesktopApi;
}
function requestedPages(desktopApi: ResearchDesktopApi) {
  return vi.mocked(desktopApi.execute).mock.calls.map(([, request]) => [request.offset, request.selected_label]);
}
function delayedQuery() {
  let finish!: (data: PopulationResponse) => void;
  const promise = new Promise<PopulationResponse>((resolve) => { finish = resolve; });
  return { promise, finish };
}
function mount(desktopApi = api(), selectedLabel: number | null = null, exactResult = result) {
  const onSelect = vi.fn(), onLocate = vi.fn();
  const view = render(<ResearchPopulationExplorer api={desktopApi} result={exactResult} selectedLabel={selectedLabel} onSelect={onSelect} onLocate={onLocate} />);
  return { ...view, desktopApi, onSelect, onLocate };
}
function mountNavigation(desktopApi = api(), initialLabel: number | null = null, exactResult = result) {
  const onSelect = vi.fn(), onLocate = vi.fn();
  function Connected() {
    const [label, setLabel] = useState(initialLabel);
    return <ResearchPopulationExplorer api={desktopApi} result={exactResult} selectedLabel={label}
      onSelect={(row) => { onSelect(row); setLabel(Number(row.label)); }} onLocate={onLocate} />;
  }
  return { ...render(<Connected />), desktopApi, onSelect, onLocate };
}
function goToObject(label: string) {
  fireEvent.change(screen.getByLabelText("Go to object label"), { target: { value: label } });
  fireEvent.submit(screen.getByRole("form", { name: "Go to object" }));
}
  it("hands a sparse object beyond the first page to correction with the exact result revision", async () => {
  const sparse = { ...objects[999], label: 0xffffffff };
  const desktopApi = api((request) => Promise.resolve(response(request, [...objects.slice(0, 999), sparse])));
  const onEdit = vi.fn();
  const onOpenReviewExport = vi.fn();
  render(<ResearchPopulationExplorer api={desktopApi} result={result} selectedLabel={sparse.label} onSelect={vi.fn()} onLocate={vi.fn()} onEdit={onEdit} onOpenReviewExport={onOpenReviewExport} />);
  expect(screen.getByText("Segmentation")).toBeVisible();
  expect(screen.queryByText(/To review/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Export data" }));
  expect(onOpenReviewExport).toHaveBeenCalledTimes(1);
  await screen.findByLabelText("Selected population object");
  fireEvent.click(controls(".population-selected").getByRole("button", { name: "Edit selected object" }));
  expect(onEdit).toHaveBeenCalledWith({ result_id: result.id, revision_hash: result.revision_hash, label: sparse.label });
  expect(desktopApi.execute).toHaveBeenCalledWith("population_query", expect.objectContaining({ selected_label: sparse.label, offset: 0 }));
});
// The scatter keeps 500 accessible object buttons. Query the actual control
// region so an unrelated button lookup does not inspect every plotted point.
function controls(selector: string, root: ParentNode = document) {
  const region = root.querySelector<HTMLElement>(selector);
  if (!region) throw new Error(`Missing population control region: ${selector}`);
  return within(region);
}
function scatterPoint(label: string) {
  const point = screen.getByLabelText(label, { selector: "circle[role=button]" });
  expect(point).toBeVisible();
  return point;
}
async function ready() {
  await screen.findByRole("table", { name: "Population object table" });
}
beforeEach(() => { HTMLElement.prototype.scrollIntoView = vi.fn(); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("Revision-bound object population exploration", () => {
  it("names measured axes, gives access to full precision and keeps exact coordinates for gates", async () => {
    const rows = objects.slice(0, 3).map((row, index) => ({
      ...row, values: { ...row.values, measure: index ? index + 40 : 21.526400000000002 },
    }));
    const { onLocate } = mount(api(async request => response(request, rows)), 1);
    await ready();
    const values = document.querySelector<HTMLElement>(".population-coordinates")!;
    expect(onLocate).not.toHaveBeenCalled();
    fireEvent.click(within(values).getByRole("button", { name: "Locate plotted object #1 on the image" }));
    expect(onLocate).toHaveBeenCalledExactlyOnceWith(rows[0]);
    expect(values).toHaveTextContent("Area (µm²)");
    expect(values).toHaveTextContent("Pixel count (px)");
    fireEvent.click(within(values).getByText("≈ 21.5264"));
    expect(within(values).getByText("21.526400000000002")).toBeVisible();
    fireEvent.click(screen.getByText("Axes, gates & groups"));
    fireEvent.change(screen.getByLabelText("Population gate tool"), { target: { value: "rectangle" } });
    expect(document.querySelector('[data-coordinate="x"]')?.textContent).toBe("21.526400000000002");
  });

  it("shows the exact engine coordinate for an inclusive log gate, even a last bit from the browser value", async () => {
    const rows = objects.slice(0, 4).map((r, i) => ({ ...r, values: { ...r.values, measure: i ? i + 20 : 15.376000000000001 } }));
    mount(api(async request => {
      const reply = response(request, rows);
      reply.scatter_log10.x.values[0] = reply.scatter_log10.x.min = 1.18684337032447;
      return reply;
    }), 1);
    await ready();
    fireEvent.click(screen.getByText("Axes, gates & groups"));
    fireEvent.change(screen.getByLabelText("Relationship X scale"), { target: { value: "log10" } });
    const x = () => document.querySelector('.population-chart-readout [data-coordinate="x"]')?.textContent;
    expect(x()).toBe("1.18684337032447");
    expect(screen.getByRole("group", { name: /versus/ })).toHaveAttribute("data-view-x", [1.18684337032447, Math.log10(23)].join(","));
    fireEvent.change(screen.getByLabelText("Population gate tool"), { target: { value: "rectangle" } });
    expect(x()).toBe("1.18684337032447");
    fireEvent.change(screen.getByLabelText("Gate X maximum"), { target: { value: x() } });
    expect(screen.getByLabelText("Gate X maximum")).toHaveValue("1.18684337032447");
  });

  it.each(["sample", "limit", "length", "null"])("refuses an inconsistent log projection (%s)", async (issue) => {
    mount(api(async request => {
      const reply = response(request, objects.slice(0, 4));
      const log = reply.scatter_log10.x;
      if (issue === "sample") log.values.reverse();
      if (issue === "limit") log.max = 7;
      if (issue === "length") log.values.pop();
      if (issue === "null") log.values[1] = null;
      return reply;
    }));
    await screen.findByText(/Plot coordinates do not match/);
    expect(screen.queryByRole("group", { name: /versus/ })).toBeNull();
  });

  it("centres a truly constant positive log range", async () => {
    const rows = objects.slice(0, 2).map(r => ({ ...r, values: { ...r.values, measure: 10 } }));
    mount(api(async request => response(request, rows)));
    await ready();
    fireEvent.click(screen.getByText("Axes, gates & groups"));
    fireEvent.change(screen.getByLabelText("Relationship X scale"), { target: { value: "log10" } });
    const scatter = controls(".population-groups").getByRole("group", { name: /versus/ });
    expect(scatter).toHaveAttribute("data-view-x", "1,1");
    const first = Number(scatter.querySelector("circle")!.getAttribute("cx"));
    const frame = scatter.querySelector("clipPath rect")!;
    expect(first).toBe(Number(frame.getAttribute("x")) + Number(frame.getAttribute("width")) / 2);
  });

  it("reports a lost log range before export and offers linear axes", async () => {
    const rows = objects.slice(0, 2).map((r, i) => ({ ...r, values: { ...r.values, measure: i ? 10.000000000000002 : 10 } }));
    const desktop = api(async request => {
      const reply = response(request, rows);
      reply.histogram.edges = [10, 10.000000000000002];
      reply.histogram.counts = [2];
      reply.scatter_log10.x = { min: 1, max: 1, values: [1, 1] };
      return reply;
    });
    desktop.exportStatisticsFigure = vi.fn();
    mount(desktop);
    await ready();
    fireEvent.click(screen.getByText("Axes, gates & groups"));
    fireEvent.change(screen.getByLabelText("Relationship X scale"), { target: { value: "log10" } });
    const scatter = controls(".population-groups");
    expect(scatter.getByText(/X values are too close/)).toBeVisible();
    expect(scatter.queryByRole("group", { name: /versus/ })).toBeNull();
    fireEvent.click(screen.getByText("Export figure"));
    fireEvent.change(screen.getByLabelText("Figure chart"), { target: { value: "scatter" } });
    const form = screen.getByRole("form", { name: "Statistics figure export" });
    expect(within(form).getByText(/X values are too close/)).toBeVisible();
    expect(within(form).getByRole("button", { name: "Export SVG + PNG…" })).toBeDisabled();
    fireEvent.submit(form);
    expect(desktop.exportStatisticsFigure).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("Relationship X scale"), { target: { value: "linear" } });
    expect(scatter.getByRole("group", { name: /versus/ })).toBeVisible();
    expect(within(form).getByRole("button", { name: "Export SVG + PNG…" })).toBeEnabled();
  });

  it("separates measured objects from density counts and preserves the selected excluded object", async () => {
    const band = "spatial:band_index";
    const spatial = { ...result, object_count: 3, kind: "spatial-distance-bands" };
    const rows = objects.slice(0, 3).map((r, i) => ({ ...r, values: { ...r.values, [band]: i === 2 ? null : i } }));
    const desktop = api(async request => {
      const reply = response(request, rows, spatial);
      reply.metrics.push({ id: band, label: "Distance band (zero based)", kind: "index", unit: "index" });
      reply.accounting.metric_missing_counts[band] = reply.filtered_count === 3 ? 1 : 0;
      return reply;
    });
    mount(desktop, 3, spatial);
    await screen.findByText(/2 counted in bands, 1 excluded/u);
    expect(screen.getByText("Excluded from distance band counts")).toBeInTheDocument();
    const shortcut = screen.getByRole("button", { name: "Show counted objects" });
    fireEvent.click(screen.getByRole("button", { name: "Add range" }));
    expect(shortcut).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Reset draft" }));
    fireEvent.click(shortcut);
    await screen.findByText("2 of 3 objects counted in distance bands.");
    expect(screen.getByText("Excluded from distance band counts")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Locate selected object" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    await screen.findByText("3 objects");
  });
  it("uses full counts while paging a bounded table and discloses the scatter sample", async () => {
    const { desktopApi } = mount(); await ready();
    expect(screen.getByText("1,000 objects")).toBeInTheDocument();
    expect(screen.getByText(/Display sample: 500 of 1000 valid pairs/)).toBeInTheDocument();
    expect(screen.getByText(/T 4, Z 3/)).toBeInTheDocument();
    expect(screen.getByRole("table", { name: "Population object table" }).querySelectorAll("tbody tr")).toHaveLength(25);
    fireEvent.click(controls(".population-pagination").getByRole("button", { name: "Next page" }));
    await waitFor(() => expect(screen.getByRole("table", { name: "Population object table" }).querySelector("tbody tr")).toHaveAttribute("data-label", "26"));
    expect(desktopApi.execute).toHaveBeenLastCalledWith("population_query", expect.objectContaining({ offset: 25, limit: 25, plot_limit: 500 }));
    fireEvent.change(screen.getByLabelText("Population sort direction"), { target: { value: "desc" } });
    await waitFor(() => expect(screen.getByRole("table", { name: "Population object table" }).querySelector("tbody tr")).toHaveAttribute("data-label", "1000"));
  });

  it("applies inclusive finite ranges, preserves invalid drafts and restores them with Escape", async () => {
    const { desktopApi } = mount(); await ready();
    fireEvent.click(controls(".population-filter-heading").getByRole("button", { name: "Add range" }));
    fireEvent.change(screen.getByLabelText("Population minimum"), { target: { value: "3" } });
    fireEvent.change(screen.getByLabelText("Population maximum"), { target: { value: "5" } });
    fireEvent.click(controls(".population-filters").getByRole("button", { name: "Apply filter" }));
    await screen.findByText(/3 of 1,000 objects match/);
    expect(screen.getByText("3 of 1,000 in range")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Next page" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Apply filter" })).toBeNull();
    expect(screen.getByRole("table", { name: "Population object table" }).querySelectorAll("tbody tr")).toHaveLength(3);
    expect(desktopApi.execute).toHaveBeenLastCalledWith("population_query", expect.objectContaining({ filters: [{ metric: "measure", min: 3, max: 5 }] }));
    const calls = vi.mocked(desktopApi.execute).mock.calls.length;
    fireEvent.change(screen.getByLabelText("Population minimum"), { target: { value: "Infinity" } });
    fireEvent.click(controls(".population-filters").getByRole("button", { name: "Apply filter" }));
    expect(screen.getByRole("alert")).toHaveTextContent("finite bound");
    expect(screen.getByLabelText("Population minimum")).toHaveValue("Infinity");
    expect(vi.mocked(desktopApi.execute).mock.calls).toHaveLength(calls);
    fireEvent.keyDown(screen.getByLabelText("Population minimum"), { key: "Escape" });
    expect(screen.getByLabelText("Population minimum")).toHaveValue("3");
    fireEvent.click(controls(".population-filter-heading").getByRole("button", { name: "Clear filters" }));
    await screen.findByText("1,000 objects");
  });

  it("keeps other ranges and narrows histogram bins using the exact right-open boundary", async () => {
    const { desktopApi } = mount(); await ready();
    fireEvent.click(controls(".population-filter-heading").getByRole("button", { name: "Add range" }));
    fireEvent.change(screen.getByLabelText("Range 1 metric"), { target: { value: "voxel_count" } });
    fireEvent.change(screen.getByLabelText("Population minimum"), { target: { value: "201" } });
    fireEvent.change(screen.getByLabelText("Population maximum"), { target: { value: "301" } });
    fireEvent.click(controls(".population-filters").getByRole("button", { name: "Apply filter" }));
    await screen.findByText(/101 of 1,000 objects match/);
    const bin = screen.getByLabelText("200 to 250: 50 objects. Filter to this bin", { selector: "g[role=button]" });
    expect(bin).toBeVisible();
    fireEvent.click(bin);
    await screen.findByText(/50 of 1,000 objects match/);
    expect(desktopApi.execute).toHaveBeenLastCalledWith("population_query", expect.objectContaining({ filters: [
      { metric: "voxel_count", min: 201, max: 301 }, { metric: "measure", min: 200, max: previousFloat(250) },
    ] }));
    expect(previousFloat(250)).toBeLessThan(250); expect(previousFloat(-250)).toBeLessThan(-250); expect(previousFloat(0)).toBe(-Number.MIN_VALUE);
  });

  it("preserves changed, empty, and invalid filter drafts across histogram and figure actions", async () => {
    const desktopApi = { ...api(), exportStatisticsFigure: vi.fn() };
    mount(desktopApi); await ready();
    fireEvent.click(screen.getByRole("button", { name: "Add range" }));
    const minimum = () => screen.getByLabelText("Population minimum");
    fireEvent.change(minimum(), { target: { value: "50.0" } });
    fireEvent.click(screen.getByText("Apply filter"));
    await screen.findByText(/951 of 1,000 objects match/);
    const bin = () => document.querySelector(".population-bin-hit")!.parentElement!;
    const exportButton = () => screen.getByText("Export SVG + PNG…");
    const download = screen.getByText("Download query receipt");
    expect(exportButton()).toBeEnabled();
    const applied = requestedPages(desktopApi);
    for (const value of ["100", "", "invalid"]) {
      fireEvent.change(minimum(), { target: { value } });
      expect(bin()).toHaveAttribute("aria-disabled", "true");
      fireEvent.click(bin());
      fireEvent.keyDown(bin(), { key: "Enter" });
      expect(minimum()).toHaveValue(value);
      expect(exportButton()).toBeDisabled();
      expect(download).toBeDisabled();
      expect(requestedPages(desktopApi)).toEqual(applied);
      fireEvent.click(screen.getByText("Reset draft"));
      expect(minimum()).toHaveValue("50");
      expect(bin()).toHaveAttribute("aria-disabled", "false");
      expect(exportButton()).toBeEnabled();
      expect(download).toBeEnabled();
    }
    fireEvent.change(minimum(), { target: { value: "100" } });
    fireEvent.click(screen.getByText("Apply filter"));
    await screen.findByText(/901 of 1,000 objects match/);
    expect(exportButton()).toBeEnabled();
    expect(desktopApi.exportStatisticsFigure).not.toHaveBeenCalled();
  });

  it("keeps the plot in view when selecting points and puts Locate beside the selected row", async () => {
    const { onLocate } = mountNavigation(); await ready();
    const scroll = vi.fn();
    const row = document.querySelector('tr[data-label="1"]')!;
    Object.defineProperty(row, "scrollIntoView", { value: scroll });
    fireEvent.click(document.querySelector('[data-point-label="1"]')!);
    const locate = await screen.findByRole("button", { name: "Locate object #1" });
    await waitFor(() => expect(locate).toBeEnabled());
    expect(row.contains(locate)).toBe(true);
    expect(scroll).not.toHaveBeenCalled();
    fireEvent.click(locate);
    expect(onLocate).toHaveBeenCalledWith(objects[0]);
    goToObject("1");
    await waitFor(() => expect(scroll).toHaveBeenCalledTimes(1));
  });

  it("resolves a scatter object beyond the visible page by exact label, then locates its supplied row", async () => {
    const { desktopApi, onSelect, onLocate, rerender } = mount(); await ready();
    fireEvent.keyDown(scatterPoint("Object 1000: 1,000, 1,001"), { key: "Enter" });
    await waitFor(() => expect(onSelect).toHaveBeenCalledWith(objects[999]));
    expect(desktopApi.execute).toHaveBeenLastCalledWith("population_query", expect.objectContaining({ selected_label: 1000 }));
    rerender(<ResearchPopulationExplorer api={desktopApi} result={result} selectedLabel={1000} onSelect={onSelect} onLocate={onLocate} />);
    await screen.findByLabelText("Selected population object");
    fireEvent.click(controls(".population-selected").getByRole("button", { name: "Locate selected object" }));
    expect(onLocate).toHaveBeenCalledWith(objects[999]);
    fireEvent.click(controls(".population-selected").getByRole("button", { name: "Show selected object's page" }));
    await waitFor(() => expect(screen.getByRole("table", { name: "Population object table" }).querySelector('[data-label="1000"]')).toHaveAttribute("aria-selected", "true"));
  });

  it("keeps exact selection outside filters and supports keyboard table selection", async () => {
    const { onSelect, onLocate } = mount(api(), 1); await ready();
    fireEvent.keyDown(screen.getByRole("region", { name: "Filtered object measurements" }), { key: "ArrowDown" });
    expect(onSelect).toHaveBeenCalledWith(objects[1]);
    fireEvent.keyDown(screen.getByRole("region", { name: "Filtered object measurements" }), { key: "End" });
    expect(onSelect).toHaveBeenCalledWith(objects[24]);
    fireEvent.click(controls(".population-filter-heading").getByRole("button", { name: "Add range" }));
    fireEvent.change(screen.getByLabelText("Population minimum"), { target: { value: "100" } });
    fireEvent.click(controls(".population-filters").getByRole("button", { name: "Apply filter" }));
    await screen.findByText("This selected object is outside the current ranges.");
    fireEvent.click(controls(".population-selected").getByRole("button", { name: "Locate selected object" }));
    expect(onLocate).toHaveBeenCalledWith(objects[0]);
  });

  it.each(["revision", "source", "counts", "histogram", "hash", "metric", "query"])("refuses malformed %s responses", async (failure) => {
    const desktopApi = api(async (request) => {
      const data = response(request);
      if (failure === "revision") data.revision_hash = "f".repeat(64);
      if (failure === "source") data.source_sha256 = "f".repeat(64);
      if (failure === "counts") data.filtered_count--;
      if (failure === "histogram") data.histogram.counts[0]++;
      if (failure === "hash") data.membership_sha256 = "not-a-hash";
      if (failure === "metric") data.histogram.metric = "unknown";
      if (failure === "query") data.query.filters = [{ metric: "measure", min: 20 }];
      return data;
    });
    mount(desktopApi);
    await screen.findByRole("alert"); expect(screen.queryByRole("table")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry population" })).toBeEnabled();
  });

  it.each(["missing", "page", "scatter"])("rejects a selected object inconsistent with the %s evidence", async failure => {
    const desktopApi = api(async request => {
      const answer = response(request, objects.slice(0, 30));
      if (failure === "missing") answer.selected = null;
      if (failure === "page") answer.selected!.row = { ...answer.selected!.row, centroid_index: [0, 0] };
      if (failure === "scatter") answer.scatter.points.at(-1)!.x = 1;
      return answer;
    });
    mount(desktopApi, failure === "scatter" ? 30 : 2);
    await screen.findByRole("alert");
    expect(screen.queryByLabelText("Selected population object")).toBeNull();
    expect(screen.queryByText("Download query receipt")).toBeNull();
  });

  it("resets ranges on a new revision and discards its predecessor's delayed response", async () => {
    let resolveOld!: (data: PopulationResponse) => void;
    let oldRequest!: Record<string, unknown>;
    const desktopApi = api((request) => request.revision_hash === result.revision_hash ? new Promise((resolve) => { resolveOld = resolve; oldRequest = request; })
      : Promise.resolve(response(request, objects.slice(0, 2), { ...result, id: "result-b", revision_hash: "e".repeat(64) })));
    const { rerender } = mount(desktopApi);
    expect(screen.getByText("Reading the complete population…")).toBeInTheDocument();
    await waitFor(() => expect(desktopApi.execute).toHaveBeenCalledTimes(1));
    rerender(<ResearchPopulationExplorer api={desktopApi} result={{ ...result, id: "result-b", revision_hash: "e".repeat(64) }} selectedLabel={null} onSelect={vi.fn()} onLocate={vi.fn()} />);
    await screen.findByText("2 objects");
    await act(async () => resolveOld(response(oldRequest)));
    await waitFor(() => expect(screen.getByText("2 objects")).toBeInTheDocument());
    expect(screen.queryByText("1,000 objects")).not.toBeInTheDocument();
  });

  it("summarizes both complete axes and distinguishes a selected zero from a missing value", async () => {
    const few = structuredClone(objects.slice(0, 3));
    few[0].values = { measure: 0, voxel_count: null };
    mount(api(async request => response(request, few)), 1);
    const summary = await screen.findByRole("table", { name: "Measurement summary" });
    expect(within(summary).getByRole("columnheader", { name: "Metric" })).toBeInTheDocument();
    const rows = within(summary).getAllByRole("row").slice(1);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent("Area µm²");
    expect(rows[0].querySelector('[data-statistic="min"]')).toHaveTextContent("0");
    expect(rows[1]).toHaveTextContent("1 missing");
    expect(rows[1].querySelector('[data-statistic="mean"]')).toHaveTextContent("3.5");
    const selected = screen.getByLabelText("Selected population object");
    expect(selected.querySelector("dd")).toHaveTextContent(/^0$/);
    expect(within(selected).getByText("Missing")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Object table" }));
    expect(screen.getByRole("region", { name: "Filtered object measurements" })).toHaveFocus();
    fireEvent.change(screen.getByLabelText("Population Y metric"), { target: { value: "measure" } });
    await waitFor(() => expect(within(screen.getByRole("table", { name: "Measurement summary" })).getAllByRole("row")).toHaveLength(2));
  });

  it("accounts for missing plot values and the empty-result state", async () => {
    const few = structuredClone(objects.slice(0, 3)); few[1].values.measure = null;
    const { unmount } = mount(api(async (request) => response(request, few))); await ready();
    expect(screen.getByText(/2 finite values, 1 missing/)).toBeInTheDocument();
    expect(screen.getByText(/1 object missing an axis value/)).toBeInTheDocument();
    expect(screen.getByRole("table", { name: "Population object table" })).toHaveTextContent("Missing"); unmount();
    mount(api(async (request) => response(request, [])));
    await screen.findByText(/This result contains no measured objects/);
    expect(screen.getByLabelText("Population X metric")).toBeDisabled();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });

  it("keeps finite plot coordinates when numeric ranges would overflow subtraction", async () => {
    const extreme = structuredClone(objects.slice(0, 2)); extreme[0].values.measure = -Number.MAX_VALUE; extreme[1].values.measure = Number.MAX_VALUE;
    mount(api(async (request) => response(request, extreme))); await ready();
    const circles = screen.getByRole("group", { name: /versus/ }).querySelectorAll("circle");
    expect(circles).toHaveLength(2);
    for (const circle of circles) { expect(Number(circle.getAttribute("cx"))).toBeGreaterThanOrEqual(76); expect(Number(circle.getAttribute("cx"))).toBeLessThanOrEqual(480); }
  });

  it("places the active marker above coincident points without intercepting clicks or changing point order", async () => {
    const rows = structuredClone(objects.slice(0, 4));
    rows[1].values = { ...rows[0].values };
    mount(api(async request => response(request, rows)), 1); await ready();
    const plot = screen.getByRole("group", { name: /versus/ });
    const section = plot.closest("section")!;
    const points = [...plot.querySelectorAll("circle[role=button]")];
    expect(points.map(item => item.getAttribute("data-point-label"))).toEqual(["1", "2", "3", "4"]);
    const ring = plot.querySelector(".population-selection-ring")!;
    expect(ring).toHaveAttribute("pointer-events", "none");
    expect(ring).toHaveAttribute("aria-hidden", "true");
    expect(ring).toHaveAttribute("transform", `translate(${points[0].getAttribute("cx")} ${points[0].getAttribute("cy")})`);
    const readout = section.querySelector<HTMLElement>(".population-chart-readout")!;
    expect(within(readout).getByText("Object #1")).toBeVisible();
    fireEvent.pointerEnter(points[2]);
    expect(readout).toHaveTextContent("Object #3,");
    fireEvent.pointerLeave(points[2]);
    expect(within(readout).getByText("Object #1")).toBeVisible();
    fireEvent.click(within(section).getByRole("button", { name: "Zoom in relationship" }));
    expect(plot.querySelector(".population-selection-ring")).toBeNull();
    expect(readout).toHaveTextContent("Zoomed view");
  });

  it("uses full-population summary domains when sampling omits an extreme object", async () => {
    const sampled = structuredClone(objects);
    // Label 2 is not one of the 500 evenly spaced display labels.
    sampled[1].values.measure = 5000;
    mount(api(async (request) => response(request, sampled)), 2); await ready();
    expect(document.querySelector(".population-selection-ring")).toBeNull();
    const plot = screen.getByRole("group", { name: /versus/ });
    expect(plot).toHaveTextContent("5,000");
    expect(screen.queryByLabelText("Object 2: 5,000, 3", { selector: "circle[role=button]" })).not.toBeInTheDocument();
    const finalPoint = scatterPoint("Object 1000: 1,000, 1,001");
    expect(Number(finalPoint.getAttribute("cx"))).toBeCloseTo(76 + (1000 - 1) / (5000 - 1) * 404);
  });
});

describe("Filtered population object navigation", () => {
  it("requests one initial receipt under StrictMode and skips a repeated Go lookup for the selected label", async () => {
    const desktopApi = api(async request => response(request, objects.slice(0, 30)));
    const onSelect = vi.fn();
    render(<StrictMode><ResearchPopulationExplorer api={desktopApi} result={result} selectedLabel={30}
      onSelect={onSelect} onLocate={vi.fn()} /></StrictMode>);
    await ready();
    expect(requestedPages(desktopApi)).toEqual([[0, 30]]);
    goToObject("30");
    await waitFor(() => expect(controls(".population-table").getByText("#30")).toHaveAttribute("aria-pressed", "true"));
    expect(onSelect).toHaveBeenCalledWith(objects[29]);
    expect(requestedPages(desktopApi)).toEqual([[0, 30], [25, 30]]);
  });

  it("hands off the exact page once when the controlled label follows an arrow in a later render", async () => {
    const desktopApi = api(async request => response(request, objects.slice(0, 30)));
    const { onSelect, onLocate, rerender } = mount(desktopApi, 25); await ready();
    const region = screen.getByRole("region", { name: "Filtered object measurements" });
    fireEvent.keyDown(region, { key: "ArrowDown" });
    await waitFor(() => expect(controls(".population-table").getByText("#26")).toBeVisible());
    expect(onSelect).toHaveBeenCalledWith(objects[25]);
    expect(requestedPages(desktopApi)).toEqual([[0, 25], [25, 25]]);
    expect(controls(".population-selected").getByRole("heading")).toHaveTextContent("Object #25");
    rerender(<ResearchPopulationExplorer api={desktopApi} result={result} selectedLabel={26} onSelect={onSelect} onLocate={onLocate} />);
    await waitFor(() => expect(controls(".population-selected").getByRole("heading")).toHaveTextContent("Object #26"));
    expect(requestedPages(desktopApi)).toEqual([[0, 25], [25, 25], [25, 26]]);
    expect(region).toHaveFocus();
  });

  it("traverses page edges with arrows and restores table focus without moving the image", async () => {
    const { onSelect, onLocate, desktopApi } = mountNavigation(api(), 25); await ready();
    const region = screen.getByRole("region", { name: "Filtered object measurements" });
    region.focus();
    fireEvent.keyDown(region, { key: "ArrowDown" });
    await waitFor(() => expect(screen.getByRole("table", { name: "Population object table" }).querySelector('[data-label="26"]')).toHaveAttribute("aria-selected", "true"));
    expect(region).toHaveFocus();
    expect(desktopApi.execute).toHaveBeenCalledWith("population_query", expect.objectContaining({ offset: 25, selected_label: 25, limit: 25 }));
    fireEvent.keyDown(region, { key: "ArrowUp" });
    await waitFor(() => expect(screen.getByRole("table", { name: "Population object table" }).querySelector('[data-label="25"]')).toHaveAttribute("aria-selected", "true"));
    expect(onSelect.mock.calls.map(([row]) => row.label)).toEqual([26, 25]);
    expect(requestedPages(desktopApi)).toEqual([[0, 25], [25, 25], [25, 26], [0, 26], [0, 25]]);
    expect(onLocate).not.toHaveBeenCalled();
  });

  it("keeps first and last boundaries bounded, including keys from object buttons", async () => {
    const { onSelect } = mountNavigation(api(), 1); await ready();
    expect(controls(".population-object-steps").getByRole("button", { name: "Previous object" })).toBeDisabled();
    fireEvent.keyDown(screen.getByRole("region", { name: "Filtered object measurements" }), { key: "ArrowUp" });
    expect(onSelect).not.toHaveBeenCalled();
    fireEvent.keyDown(controls(".population-table").getByRole("button", { name: "#1" }), { key: "End" });
    await waitFor(() => expect(screen.getByRole("table", { name: "Population object table" }).querySelector('[data-label="25"]')).toHaveAttribute("aria-selected", "true"));
    goToObject("1000");
    await waitFor(() => expect(screen.getByRole("table", { name: "Population object table" }).querySelector('[data-label="1000"]')).toHaveAttribute("aria-selected", "true"));
    const calls = onSelect.mock.calls.length;
    expect(controls(".population-object-steps").getByRole("button", { name: "Next object" })).toBeDisabled();
    fireEvent.keyDown(screen.getByRole("region", { name: "Filtered object measurements" }), { key: "ArrowDown" });
    expect(onSelect).toHaveBeenCalledTimes(calls);
    fireEvent.keyDown(screen.getByRole("region", { name: "Filtered object measurements" }), { key: "Home" });
    await waitFor(() => expect(screen.getByRole("table", { name: "Population object table" }).querySelector('[data-label="976"]')).toHaveAttribute("aria-selected", "true"));
  });

  it("traverses from a selection outside the visible page using its filtered index", async () => {
    const { onSelect, desktopApi } = mountNavigation(api(), 1000); await ready();
    fireEvent.click(controls(".population-object-steps").getByRole("button", { name: "Previous object" }));
    await waitFor(() => expect(screen.getByRole("table", { name: "Population object table" }).querySelector('[data-label="999"]')).toHaveAttribute("aria-selected", "true"));
    expect(onSelect).toHaveBeenCalledWith(objects[998]);
    expect(desktopApi.execute).toHaveBeenCalledWith("population_query", expect.objectContaining({ offset: 975, selected_label: 1000 }));
  });

  it("goes to an exact label in filtered descending order and continues across its page edge", async () => {
    const { desktopApi, onLocate } = mountNavigation(); await ready();
    fireEvent.click(controls(".population-filter-heading").getByRole("button", { name: "Add range" }));
    fireEvent.change(screen.getByLabelText("Population minimum"), { target: { value: "10" } });
    fireEvent.change(screen.getByLabelText("Population maximum"), { target: { value: "60" } });
    fireEvent.click(controls(".population-filters").getByRole("button", { name: "Apply filter" }));
    await screen.findByText(/51 of 1,000 objects match/);
    fireEvent.change(screen.getByLabelText("Population sort metric"), { target: { value: "measure" } });
    await ready();
    fireEvent.change(screen.getByLabelText("Population sort direction"), { target: { value: "desc" } });
    await waitFor(() => expect(screen.getByRole("table", { name: "Population object table" }).querySelector("tbody tr")).toHaveAttribute("data-label", "60"));
    goToObject("36");
    await waitFor(() => expect(screen.getByRole("table", { name: "Population object table" }).querySelector('[data-label="36"]')).toHaveAttribute("aria-selected", "true"));
    await waitFor(() => expect(controls(".population-selected").getByRole("heading")).toHaveTextContent("Object #36"));
    fireEvent.click(controls(".population-object-steps").getByRole("button", { name: "Next object" }));
    await waitFor(() => expect(screen.getByRole("table", { name: "Population object table" }).querySelector('[data-label="35"]')).toHaveAttribute("aria-selected", "true"));
    expect(desktopApi.execute).toHaveBeenLastCalledWith("population_query", expect.objectContaining({ offset: 25, selected_label: 35,
      filters: [{ metric: "measure", min: 10, max: 60 }], sort: { metric: "measure", direction: "desc" } }));
    expect(onLocate).not.toHaveBeenCalled();
    fireEvent.click(controls(".population-selected").getByRole("button", { name: "Locate selected object" }));
    expect(onLocate).toHaveBeenCalledWith(objects[34]);
  });

  it("rejects invalid label drafts without queries or losing the draft", async () => {
    const { desktopApi, onSelect } = mount(); await ready();
    const calls = vi.mocked(desktopApi.execute).mock.calls.length;
    for (const label of ["", "0", "-1", "1.5", "1e3", "Infinity", "NaN", "4294967296", "9007199254740993", "0x10"]) {
      goToObject(label);
      expect(screen.getByText(/Enter an object label from 1 to 4294967295/)).toBeVisible();
      expect(screen.getByLabelText("Go to object label")).toHaveValue(label);
      expect(screen.getByLabelText("Go to object label")).toHaveAttribute("aria-invalid", "true");
    }
    expect(vi.mocked(desktopApi.execute).mock.calls).toHaveLength(calls);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("starts on the shown page when selection is outside ranges and keeps missing values last", async () => {
    const few = structuredClone(objects.slice(0, 3)); few[1].values.measure = null;
    const { onLocate } = mountNavigation(api(async (request) => response(request, few)), 1); await ready();
    fireEvent.change(screen.getByLabelText("Population sort metric"), { target: { value: "measure" } });
    await ready();
    fireEvent.change(screen.getByLabelText("Population sort direction"), { target: { value: "desc" } });
    await waitFor(() => expect(screen.getByRole("table", { name: "Population object table" }).querySelector("tbody tr")).toHaveAttribute("data-label", "3"));
    fireEvent.click(controls(".population-object-steps").getByRole("button", { name: "Next object" }));
    await waitFor(() => expect(screen.getByRole("table", { name: "Population object table" }).querySelector('[data-label="2"]')).toHaveAttribute("aria-selected", "true"));
    expect(screen.getByRole("table", { name: "Population object table" }).querySelector("tbody tr:last-child")).toHaveTextContent("Missing");
    fireEvent.click(controls(".population-filter-heading").getByRole("button", { name: "Add range" }));
    fireEvent.change(screen.getByLabelText("Population minimum"), { target: { value: "3" } });
    fireEvent.click(controls(".population-filters").getByRole("button", { name: "Apply filter" }));
    await screen.findByText("This selected object is outside the current ranges.");
    fireEvent.click(controls(".population-object-steps").getByRole("button", { name: "Next object" }));
    await waitFor(() => expect(screen.getByRole("table", { name: "Population object table" }).querySelector('[data-label="3"]')).toHaveAttribute("aria-selected", "true"));
    expect(screen.getByLabelText("Population minimum")).toHaveValue("3");
    expect(onLocate).not.toHaveBeenCalled();
  });

  it("preserves filters and selection for absent or excluded labels and an empty filtered population", async () => {
    const { onSelect, desktopApi } = mountNavigation(api(), 1); await ready();
    goToObject("1001");
    await screen.findByText("Object #1001 is absent from this result revision. Check the label.");
    fireEvent.click(controls(".population-filter-heading").getByRole("button", { name: "Add range" }));
    fireEvent.change(screen.getByLabelText("Population minimum"), { target: { value: "2000" } });
    fireEvent.click(controls(".population-filters").getByRole("button", { name: "Apply filter" }));
    await screen.findByText(/0 of 1,000 objects match/);
    expect(screen.queryByRole("button", { name: "Previous page" })).toBeNull();
    goToObject("2");
    await screen.findByText("Object #2 is outside the current ranges. Clear or widen the filters to navigate to it.");
    expect(controls(".population-object-steps").getByRole("button", { name: "Next object" })).toBeDisabled();
    expect(controls(".population-object-steps").getByRole("button", { name: "Previous object" })).toBeDisabled();
    fireEvent.keyDown(screen.getByRole("region", { name: "Filtered object measurements" }), { key: "End" });
    expect(onSelect).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Population minimum")).toHaveValue("2000");
    expect(desktopApi.execute).toHaveBeenLastCalledWith("population_query", expect.objectContaining({ filters: [{ metric: "measure", min: 2000 }], selected_label: 2, offset: 0 }));
  });

  it("supports the largest label and a 100,000-object population with bounded page requests", async () => {
    const large = Array.from({ length: 100000 }, (_, index) => ({ ...objects[index % objects.length], label: index === 99999 ? 0xffffffff : index + 1 }));
    const desktopApi = api(async (request) => response(request, large));
    const { onSelect } = mountNavigation(desktopApi, null, { ...result, object_count: large.length }); await ready();
    goToObject("4294967295");
    await waitFor(() => expect(screen.getByRole("table", { name: "Population object table" }).querySelector('[data-label="4294967295"]')).toHaveAttribute("aria-selected", "true"));
    expect(onSelect).toHaveBeenCalledWith(large[99999]);
    expect(screen.getByText("100,000 objects")).toBeVisible();
    expect(screen.getByRole("table", { name: "Population object table" }).querySelectorAll("tbody tr")).toHaveLength(25);
    for (const [, request] of vi.mocked(desktopApi.execute).mock.calls) expect(request).toMatchObject({ limit: 25, plot_limit: 500 });
    expect(desktopApi.execute).toHaveBeenLastCalledWith("population_query", expect.objectContaining({ offset: 99975, selected_label: 0xffffffff }));
    expect(requestedPages(desktopApi)).toEqual([[0, null], [0, 0xffffffff], [99975, 0xffffffff]]);
  });

  it("discards a delayed label lookup after the result revision changes", async () => {
    let resolveLookup!: (value: PopulationResponse) => void;
    let lookup!: Record<string, unknown>;
    const nextResult = { ...result, revision_hash: "e".repeat(64) };
    const desktopApi = api((request) => {
      if (request.selected_label === 1000) { lookup = request; return new Promise((resolve) => { resolveLookup = resolve; }); }
      return Promise.resolve(response(request, objects, request.revision_hash === nextResult.revision_hash ? nextResult : result));
    });
    const { onSelect, onLocate, rerender } = mount(desktopApi); await ready();
    goToObject("1000");
    expect(screen.getByText("Reading the selected object…")).toBeVisible();
    rerender(<ResearchPopulationExplorer api={desktopApi} result={nextResult} selectedLabel={null} onSelect={onSelect} onLocate={onLocate} />);
    await ready();
    await act(async () => resolveLookup(response(lookup)));
    expect(onSelect).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Go to object label")).toHaveValue("");
  });

  it("discards an old page traversal when a newer metric query completes first", async () => {
    let resolvePage!: (value: PopulationResponse) => void;
    let oldPage!: Record<string, unknown>;
    const desktopApi = api((request) => {
      if (request.offset === 25 && !request.x_metric) { oldPage = request; return new Promise((resolve) => { resolvePage = resolve; }); }
      return Promise.resolve(response(request));
    });
    const { onSelect } = mount(desktopApi, 25); await ready();
    fireEvent.keyDown(screen.getByRole("region", { name: "Filtered object measurements" }), { key: "ArrowDown" });
    fireEvent.change(screen.getByLabelText("Population X metric"), { target: { value: "voxel_count" } });
    await ready();
    await act(async () => resolvePage(response(oldPage)));
    expect(onSelect).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Population X metric")).toHaveValue("voxel_count");
    expect(screen.getByRole("table", { name: "Population object table" }).querySelector("tbody tr")).toHaveAttribute("data-label", "1");
  });

  it("rejects a lookup response bound to a different revision without selecting or changing page", async () => {
    const desktopApi = api(async (request) => {
      const value = response(request);
      if (request.selected_label === 1000) value.revision_hash = "f".repeat(64);
      return value;
    });
    const { onSelect } = mount(desktopApi); await ready();
    goToObject("1000");
    await screen.findByText(/The population response does not match this exact result, page and selection/);
    expect(onSelect).not.toHaveBeenCalled();
    expect(screen.getByRole("table", { name: "Population object table" }).querySelector("tbody tr")).toHaveAttribute("data-label", "1");
    expect(screen.getByLabelText("Go to object label")).toHaveValue("1000");
  });
});

describe("Statistics workspace interactions", () => {
  it("keeps the same charts and table during selection, withholding object details and exports until verified", async () => {
    const delayed = delayedQuery();
    const rows = objects.slice(0, 4);
    const desktopApi = api(async request => request.selected_label === 2 ? delayed.promise : response(request, rows));
    desktopApi.exportStatisticsFigure = vi.fn(async () => null);
    const { onLocate, onSelect, rerender } = mount(desktopApi, 1); await ready();
    const panel = screen.getByRole("region", { name: "Object population explorer" });
    const table = screen.getByRole("table", { name: "Population object table" });
    const histogram = screen.getByRole("group", { name: /Histogram of/ });
    const scatter = screen.getByRole("group", { name: /versus/ });
    fireEvent.click(screen.getByText("Export figure"));
    expect(screen.queryByLabelText("Figure width in millimetres")).toBeNull();
    fireEvent.change(screen.getByLabelText("Figure size preset"), { target: { value: "custom" } });
    fireEvent.change(screen.getByLabelText("Figure width in millimetres"), { target: { value: "90" } });
    const form = screen.getByRole("form", { name: "Statistics figure export" });
    const save = within(form).getByRole("button", { name: "Export SVG + PNG…" });
    fireEvent.click(screen.getByText("Source & query details"));
    const download = screen.getByText("Download query receipt");
    expect(download).toBeEnabled();
    expect(save).toBeEnabled();
    expect(screen.getByText("d".repeat(64))).toBeVisible();
    fireEvent.click(screen.getByText("Add range"));
    fireEvent.change(screen.getByLabelText("Population minimum"), { target: { value: "-2e" } });
    fireEvent.click(screen.getByLabelText("Enlarge relationship chart"));
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent("Selected object #1");
    rerender(<ResearchPopulationExplorer api={desktopApi} result={result} selectedLabel={2} onSelect={onSelect} onLocate={onLocate} onEdit={vi.fn()} />);
    await waitFor(() => expect(requestedPages(desktopApi)).toEqual([[0, 1], [0, 2]]));
    expect(panel).toHaveAttribute("aria-busy", "true");
    expect(screen.queryByText("Reading the complete population…")).toBeNull();
    expect(screen.getByText("Reading the selected object…")).toBeVisible();
    for (const node of [table, histogram, scatter, dialog]) expect(node).toBeVisible();
    expect(screen.getByText("4 objects")).toBeVisible();
    expect(table.querySelector('[aria-selected="true"]')).toBeNull();
    expect(panel.querySelector('circle[aria-pressed="true"]')).toBeNull();
    expect(screen.queryByLabelText("Selected population object")).toBeNull();
    expect(screen.queryByText(/Object #2 is absent|Selected centroid|Selected object #1/)).toBeNull();
    expect(screen.queryByText("d".repeat(64))).toBeNull();
    expect(download).toBeDisabled();
    expect(save).toBeDisabled();
    fireEvent.submit(form);
    fireEvent.keyDown(within(dialog).getByLabelText("Object 3: 3, 4"), { key: "Enter" });
    expect(onSelect).not.toHaveBeenCalled();
    expect(desktopApi.exportStatisticsFigure).not.toHaveBeenCalled();
    const answer = response(vi.mocked(desktopApi.execute).mock.calls[1][1], rows);
    answer.query_sha256 = "e".repeat(64);
    await act(async () => delayed.finish(answer));
    expect(panel).toHaveAttribute("aria-busy", "false");
    expect(table.querySelector('[data-label="2"]')).toHaveAttribute("aria-selected", "true");
    expect(scatter.querySelector('[data-point-label="2"]')).toHaveAttribute("aria-pressed", "true");
    expect(dialog).toHaveTextContent("Selected object #2");
    fireEvent.click(within(dialog).getByText("Locate selected object"));
    expect(onLocate).toHaveBeenCalledWith(rows[1]);
    expect(screen.getByLabelText("Population minimum")).toHaveValue("-2e");
    expect(screen.getByText("e".repeat(64))).toBeVisible();
    expect(download).toBeDisabled();
    expect(save).toBeDisabled();
    fireEvent.submit(form);
    expect(desktopApi.exportStatisticsFigure).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Reset draft"));
    expect(save).toBeEnabled();
    expect(download).toBeEnabled();
    fireEvent.click(save);
    await screen.findByText("Export cancelled.");
    expect(desktopApi.exportStatisticsFigure).toHaveBeenCalledWith(expect.objectContaining({
      query: answer.query, query_sha256: answer.query_sha256, width_mm: 90,
    }));
    expect(requestedPages(desktopApi)).toEqual([[0, 1], [0, 2]]);
  });

  it("discards superseded selections, fails closed on a mismatched receipt and retries independently", async () => {
    const delayed = delayedQuery();
    const rows = objects.slice(0, 4);
    let failed = false;
    const desktopApi = api(async request => {
      if (request.selected_label === 2) return delayed.promise;
      const answer = response(request, rows);
      if (request.selected_label === 3 && !failed) { failed = true; answer.membership_sha256 = "f".repeat(64); }
      return answer;
    });
    const { onLocate, onSelect, rerender } = mount(desktopApi, 1); await ready();
    const select = (label: number) => rerender(<ResearchPopulationExplorer api={desktopApi} result={result}
      selectedLabel={label} onSelect={onSelect} onLocate={onLocate} />);
    select(2);
    await waitFor(() => expect(desktopApi.execute).toHaveBeenCalledTimes(2));
    select(3);
    await screen.findByRole("alert");
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByLabelText("Selected population object")).toBeNull();
    expect(screen.queryByText("Download query receipt")).toBeNull();
    fireEvent.click(screen.getByText("Retry population"));
    await ready();
    await act(async () => delayed.finish(response(vi.mocked(desktopApi.execute).mock.calls[1][1], rows)));
    expect(controls(".population-selected").getByRole("heading")).toHaveTextContent("Object #3");
    expect(requestedPages(desktopApi)).toEqual([[0, 1], [0, 2], [0, 3], [0, 3]]);
  });

  it("keeps gate drafts but hides the old page when a filter supersedes a selection read", async () => {
    const selection = delayedQuery(), filtered = delayedQuery();
    const rows = objects.slice(0, 4);
    const query = vi.fn(async (request: Record<string, unknown>) => {
      if ((request.filters as PopulationFilter[]).length) return filtered.promise;
      if (request.selected_label === 2) return selection.promise;
      return response(request, rows);
    });
    const desktopApi = { execute: async (op: string, request: Record<string, unknown>) =>
      op === "population_group_list" ? { groups: [] } : query(request) } as ResearchDesktopApi;
    const { onSelect, onLocate, rerender } = mount(desktopApi, 1); await ready();
    fireEvent.click(screen.getByText("Axes, gates & groups"));
    fireEvent.change(screen.getByLabelText("Population gate tool"), { target: { value: "rectangle" } });
    fireEvent.change(screen.getByLabelText("Gate X minimum"), { target: { value: "1.2" } });
    fireEvent.click(screen.getByText("Add range"));
    fireEvent.change(screen.getByLabelText("Population minimum"), { target: { value: "3" } });
    rerender(<ResearchPopulationExplorer api={desktopApi} result={result} selectedLabel={2} onSelect={onSelect} onLocate={onLocate} />);
    await waitFor(() => expect(query).toHaveBeenCalledTimes(2));
    expect(screen.getByText("Evaluate gate on all objects")).toBeDisabled();
    fireEvent.click(screen.getByText("Apply filter"));
    await waitFor(() => expect(query).toHaveBeenCalledTimes(3));
    await act(async () => selection.finish(response(query.mock.calls[1][0], rows)));
    expect(screen.getByText("Reading the complete population…")).toBeVisible();
    expect(screen.queryByRole("table", { name: "Population object table" })).toBeNull();
    expect(screen.queryByRole("group", { name: /versus/ })).toBeNull();
    await act(async () => filtered.finish(response(query.mock.calls[2][0], rows)));
    expect(screen.getByText("This selected object is outside the current ranges.")).toBeVisible();
    expect(screen.getByLabelText("Gate X minimum")).toHaveValue("1.2");
    expect(screen.getByText("Evaluate gate on all objects")).toBeEnabled();
    expect(query).toHaveBeenCalledTimes(3);
  });

  it.each(["api", "inactive"])("drops a pending scatter handoff across an %s boundary", async change => {
    const rows = objects.slice(0, 30);
    const desktopApi = api(async request => response(request, rows));
    const { onLocate, onSelect, rerender } = mount(desktopApi, 1); await ready();
    fireEvent.click(scatterPoint("Object 30: 30, 31"));
    await waitFor(() => expect(onSelect).toHaveBeenCalledWith(rows[29]));
    expect(requestedPages(desktopApi)).toEqual([[0, 1], [0, 30]]);
    if (change === "inactive") {
      rerender(<ResearchPopulationExplorer api={desktopApi} result={result} active={false} selectedLabel={1} onSelect={onSelect} onLocate={onLocate} />);
    }
    const next = change === "api" ? api() : desktopApi;
    const delayed = delayedQuery();
    vi.mocked(next.execute).mockReturnValueOnce(delayed.promise);
    rerender(<ResearchPopulationExplorer api={next} result={result} selectedLabel={30} onSelect={onSelect} onLocate={onLocate} />);
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.getByText("Reading the complete population…")).toBeVisible();
    await waitFor(() => expect(next.execute).toHaveBeenCalledTimes(change === "api" ? 1 : 3));
    await act(async () => delayed.finish(response(vi.mocked(next.execute).mock.calls.at(-1)![1], rows)));
    expect(controls(".population-selected").getByRole("heading")).toHaveTextContent("Object #30");
  });

  it("zooms, pans and resets display domains without querying or filtering objects", async () => {
    const { desktopApi } = mount(); await ready();
    const calls = vi.mocked(desktopApi.execute).mock.calls.length;
    const chart = screen.getByRole("group", { name: /versus/ });
    expect(chart).toHaveAttribute("data-view-x", "1,1000");
    fireEvent.click(within(screen.getByRole("group", { name: "Relationship view controls" })).getByRole("button", { name: "Zoom in relationship" }));
    const domain = chart.getAttribute("data-view-x")!.split(",").map(Number);
    expect(domain[0]).toBeCloseTo(150.85); expect(domain[1]).toBeCloseTo(850.15);
    fireEvent.keyDown(chart, { key: "ArrowRight" });
    expect(Number(chart.getAttribute("data-view-x")!.split(",")[0])).toBeGreaterThan(domain[0]);
    fireEvent.keyDown(chart, { key: "Home" });
    expect(chart).toHaveAttribute("data-view-x", "1,1000");
    expect(screen.getByText("1,000 objects")).toBeInTheDocument();
    expect(vi.mocked(desktopApi.execute).mock.calls).toHaveLength(calls);
  });

  it("enlarges the same view, restores focus on Escape, and uses one tab stop for scatter objects", async () => {
    mount(); await ready();
    expect(document.querySelectorAll('.population-scatter circle[tabindex="0"]')).toHaveLength(1);
    fireEvent.click(within(screen.getByRole("group", { name: "Relationship view controls" })).getByRole("button", { name: "Zoom in relationship" }));
    const domain = screen.getByRole("group", { name: /versus/ }).getAttribute("data-view-x");
    const enlarge = within(screen.getByRole("group", { name: "Relationship view controls" }))
      .getByRole("button", { name: "Enlarge relationship chart" });
    enlarge.focus(); fireEvent.click(enlarge);
    const dialog = screen.getByRole("dialog");
    expect(dialog.querySelector(".population-scatter")).toHaveAttribute("data-view-x", domain);
    expect(controls(".population-dialog-heading", dialog).getByRole("button", { name: "Close enlarged chart" })).toHaveFocus();
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(enlarge).toHaveFocus();
    expect(screen.getByRole("group", { name: /versus/ })).toHaveAttribute("data-view-x", domain);
  });

  it("retains filters, page and chart domain when inactive, and resets the domain on metric changes", async () => {
    const { desktopApi, onSelect, onLocate, rerender } = mount(); await ready();
    const relationshipControls = screen.getByRole("group", { name: "Relationship view controls" });
    fireEvent.click(controls(".population-filter-heading").getByRole("button", { name: "Add range" }));
    const filters = screen.getByRole("form", { name: "Population numeric filters" });
    fireEvent.change(screen.getByLabelText("Population minimum"), { target: { value: "100" } });
    fireEvent.click(within(filters).getByRole("button", { name: "Apply filter" }));
    await screen.findByText(/901 of 1,000 objects match/);
    fireEvent.click(controls(".population-pagination").getByRole("button", { name: "Next page" }));
    await waitFor(() => expect(screen.getByRole("table", { name: "Population object table" }).querySelector("tbody tr")).toHaveAttribute("data-label", "125"));
    fireEvent.click(within(relationshipControls).getByRole("button", { name: "Zoom in relationship" }));
    const domain = screen.getByRole("group", { name: /versus/ }).getAttribute("data-view-x");
    rerender(<ResearchPopulationExplorer api={desktopApi} result={result} selectedLabel={null} onSelect={onSelect} onLocate={onLocate} active={false} />);
    rerender(<ResearchPopulationExplorer api={desktopApi} result={result} selectedLabel={null} onSelect={onSelect} onLocate={onLocate} active />);
    await waitFor(() => expect(screen.getByRole("table", { name: "Population object table" }).querySelector("tbody tr")).toHaveAttribute("data-label", "125"));
    expect(screen.getByLabelText("Population minimum")).toHaveValue("100");
    expect(screen.getByRole("group", { name: /versus/ })).toHaveAttribute("data-view-x", domain);
    fireEvent.change(screen.getByLabelText("Population X metric"), { target: { value: "voxel_count" } });
    await waitFor(() => expect(within(relationshipControls).getByRole("button", { name: "Reset relationship view" })).toBeDisabled());
    expect(desktopApi.execute).toHaveBeenLastCalledWith("population_query", expect.objectContaining({ x_metric: "voxel_count", offset: 0, filters: [{ metric: "measure", min: 100 }] }));
  });

  it("exports canonical bindings and explicit current axes at physical size, without renderer geometry", async () => {
    const desktopApi = api();
    desktopApi.exportStatisticsFigure = vi.fn(async () => null);
    mount(desktopApi); await ready();
    fireEvent.click(within(screen.getByRole("group", { name: "Relationship view controls" })).getByRole("button", { name: "Zoom in relationship" }));
    fireEvent.click(screen.getByText("Export figure"));
    fireEvent.change(screen.getByLabelText("Figure chart"), { target: { value: "scatter" } });
    fireEvent.change(screen.getByLabelText("Figure display domain"), { target: { value: "current" } });
    fireEvent.click(within(screen.getByRole("form", { name: "Statistics figure export" })).getByRole("button", { name: "Export SVG + PNG…" }));
    await screen.findByText("Export cancelled.");
    const request = vi.mocked(desktopApi.exportStatisticsFigure).mock.calls[0][0];
    expect(request).toEqual({ schema_version: "loci.statistics-figure-request/v1", source_id: result.source_id, source_sha256: result.source_sha256,
      result_id: result.id, revision_hash: result.revision_hash, query: expect.objectContaining({ offset: 0, selected_label: null, bins: 16, plot_limit: 500, sort: null }),
      query_sha256: "d".repeat(64), membership_sha256: "c".repeat(64), chart: "scatter", domain: { mode: "current", x: expect.any(Array), y: expect.any(Array) },
      width_mm: 85, height_mm: 65, preset: "publication-monochrome" });
    if (request.domain.mode === "current") { expect(request.domain.x[0]).toBeCloseTo(150.85); expect(request.domain.x[1]).toBeCloseTo(850.15); }
    fireEvent.change(screen.getByLabelText("Figure size preset"), { target: { value: "custom" } });
    expect(screen.getByLabelText("Figure height in millimetres")).toHaveValue("65");
    fireEvent.change(screen.getByLabelText("Figure width in millimetres"), { target: { value: "99999" } });
    fireEvent.click(within(screen.getByRole("form", { name: "Statistics figure export" })).getByRole("button", { name: "Export SVG + PNG…" }));
    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(desktopApi.exportStatisticsFigure).toHaveBeenCalledTimes(1);
    // Export options survive the query refresh needed for pagination.
    fireEvent.change(screen.getByLabelText("Figure width in millimetres"), { target: { value: "90" } });
    fireEvent.click(controls(".population-pagination").getByRole("button", { name: "Next page" }));
    await waitFor(() => expect(screen.getByRole("table", { name: "Population object table" }).querySelector("tbody tr")).toHaveAttribute("data-label", "26"));
    expect(screen.getByLabelText("Figure width in millimetres")).toHaveValue("90");
    expect(screen.getByLabelText("Figure chart")).toHaveValue("scatter");
  });

  it("deduplicates population_query RPCs when selecting off-page scatter objects or jumping to visible labels (N-04)", async () => {
    const desktopApi = api();
    const { onSelect, onLocate, rerender } = mount(desktopApi);
    await ready();
    const beforeSelect = vi.mocked(desktopApi.execute).mock.calls.length;
    fireEvent.keyDown(scatterPoint("Object 1000: 1,000, 1,001"), { key: "Enter" });
    await waitFor(() => expect(onSelect).toHaveBeenCalledWith(objects[999]));
    // Parent updates selectedLabel prop after onSelect: must reuse prefetched validated response (1 RPC, not 2!).
    rerender(<ResearchPopulationExplorer api={desktopApi} result={result} selectedLabel={1000} onSelect={onSelect} onLocate={onLocate} />);
    await screen.findByLabelText("Selected population object");
    expect(vi.mocked(desktopApi.execute).mock.calls).toHaveLength(beforeSelect + 1);

    // Go to a label already on the current visible page: 1 RPC (via selectedLabel update), not 2!
    const beforeGoTo = vi.mocked(desktopApi.execute).mock.calls.length;
    goToObject("12");
    await waitFor(() => expect(onSelect).toHaveBeenLastCalledWith(objects[11]));
    rerender(<ResearchPopulationExplorer api={desktopApi} result={result} selectedLabel={12} onSelect={onSelect} onLocate={onLocate} />);
    await waitFor(() => expect(screen.getByRole("table", { name: "Population object table" }).querySelector('[data-label="12"]')).toHaveAttribute("aria-selected", "true"));
    expect(vi.mocked(desktopApi.execute).mock.calls).toHaveLength(beforeGoTo + 1);
  });
});

describe("Notebook column in Statistics & objects", () => {
  const exact: ResearchResult = {
    ...result, schema: "loci.research-result/v1", id: "2".repeat(32), source_id: "3".repeat(32), object_count: 3,
    arrays: { image: { shape: [64, 128] }, labels: { shape: [64, 128], dtype: "uint32", sha256: "4".repeat(64) } },
  };
  const maskHash = "5".repeat(64);
  const prefix = [exact.source_id, exact.source_sha256, exact.id, exact.revision_hash, maskHash].join(",");
  const csv = ["source_id,source_sha256,result_id,revision_hash,label_sha256,label,pixel_count,ratio",
    `${prefix},3,4,0`, `${prefix},1,2,-3.40`, `${prefix},2,3,`].join("\n");
  const bytes = new TextEncoder().encode(csv).buffer;
  const upload = (read = async () => bytes) => fireEvent.change(screen.getByLabelText("Notebook CSV"), {
    target: { files: [{ name: "private.csv", size: bytes.byteLength, arrayBuffer: read }] },
  });
  function notebookApi() {
    const measured = objects.slice(0, 3).map((row, i) => ({ ...row, centroid_index: [i + 0.5, i + 8] }));
    const mask = { result_id: exact.id, revision_hash: exact.revision_hash, shape: [64, 128], label_sha256: maskHash, label_ids: [1, 2, 3] };
    const execute = vi.fn(async (op: string, request: Record<string, unknown>) => {
      if (op === "population_query") return response(request, measured, exact);
      if (op === "correction_info") return mask;
      if (op === "result") return { result: exact, total_rows: 3,
        measurements: measured.map(row => ({ ...row, voxel_count: row.values.voxel_count, measure_kind: "area" })) };
      throw new Error("Unexpected operation");
    });
    return { desktopApi: { execute } as unknown as ResearchDesktopApi, mask, execute };
  }
  beforeEach(() => { vi.stubGlobal("crypto", webcrypto); });
  afterEach(() => { vi.unstubAllGlobals(); });

  it("downloads the complete template, preserves exact returned bytes and relinks on demand", async () => {
    const { desktopApi, execute } = notebookApi();
    const clicks: string[] = [];
    const files: Blob[] = [];
    vi.stubGlobal("URL", {
      createObjectURL: (file: Blob) => { files.push(file); return "blob:download"; },
      revokeObjectURL: vi.fn(),
    });
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      clicks.push(this.download);
    });
    const read = (file: Blob) => new Promise<ArrayBuffer>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as ArrayBuffer);
      reader.onerror = () => reject(reader.error);
      reader.readAsArrayBuffer(file);
    });
    mount(desktopApi, null, exact);
    await ready();
    fireEvent.click(screen.getByText("Python or R column"));
    fireEvent.click(screen.getByRole("button", { name: "Download object template" }));
    await waitFor(() => expect(clicks).toEqual(["loci-objects-aaaaaaaaaaaa.csv"]));
    expect(new TextDecoder().decode(await read(files[0]))).toBe([
      "source_id,source_sha256,result_id,revision_hash,label_sha256,label,pixel_count,score",
      `${prefix},1,2,`, `${prefix},2,3,`, `${prefix},3,4,`, "",
    ].join("\r\n"));
    upload();
    fireEvent.click(await screen.findByRole("button", { name: "Download linked CSV" }));
    await waitFor(() => expect(clicks.at(-1)).toBe("loci-column-aaaaaaaaaaaa.csv"));
    const copy = await read(files[1]);
    expect(new Uint8Array(copy)).toEqual(new Uint8Array(bytes));
    fireEvent.click(screen.getByRole("button", { name: "Unlink" }));
    expect(document.querySelector(".notebook-value")).toBeNull();
    upload(async () => copy);
    await screen.findByRole("columnheader", { name: "Notebook · ratio" });
    expect(execute.mock.calls.filter(call => call[0] === "correction_info")).toHaveLength(4);
    expect(JSON.stringify(execute.mock.calls)).not.toContain("ratio");
  });

  it("maps colour and selection using the exact labels, preserves the source metrics and rechecks export", async () => {
    const { desktopApi, mask, execute } = notebookApi();
    const { onLocate, onSelect, rerender } = mount(desktopApi, 3, exact);
    await ready();
    expect(execute.mock.calls.map(call => call[0])).toEqual(["population_query"]);
    fireEvent.click(screen.getByText("Python or R column"));
    upload();
    const map = await screen.findByRole("group", { name: "Notebook values at object centroids" });
    const table = screen.getByRole("table", { name: "Population object table" });
    const values = () => [...table.querySelectorAll("td .notebook-value")].map(cell => cell.textContent);
    expect(values()).toEqual(["-3.40", "Missing", "0"]);
    expect(screen.getByLabelText("Selected population object")).toHaveTextContent("Notebook · ratio0");
    expect(screen.getByLabelText("Population X metric")).not.toHaveTextContent("ratio");
    const points = within(map).getAllByRole("button");
    expect(points[0]).toHaveAttribute("cx", "21.25");
    expect(points[0]).toHaveAttribute("cy", "2.5");
    expect(points[1]).toHaveAttribute("fill", "none");
    expect(points[2].getAttribute("fill")).not.toEqual(points[0].getAttribute("fill"));
    expect(points[2]).toHaveAttribute("aria-pressed", "true");
    fireEvent.keyDown(points[2], { key: "ArrowRight" });
    expect(points[0]).toHaveFocus();
    fireEvent.keyDown(points[0], { key: "Enter" });
    expect(onLocate).toHaveBeenCalledExactlyOnceWith({ label: 1, index_axes: "YX", centroid_index: [0.5, 8] });
    fireEvent.change(screen.getByLabelText("Population sort direction"), { target: { value: "desc" } });
    await waitFor(() => expect(values()).toEqual(["0", "Missing", "-3.40"]));
    fireEvent.click(points[1]);
    expect(onLocate).toHaveBeenLastCalledWith(expect.objectContaining({ label: 2 }));
    mask.label_sha256 = "6".repeat(64);
    fireEvent.click(screen.getByRole("button", { name: "Download linked CSV" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("masks differ");
    expect(values()).toEqual([]);
    expect(execute.mock.calls.filter(call => call[0] === "correction_info")).toHaveLength(2);
    mask.label_sha256 = maskHash;
    upload();
    await waitFor(() => expect(values()).toEqual(["0", "Missing", "-3.40"]));
    const changed = { ...exact, arrays: { ...exact.arrays, labels: { ...exact.arrays!.labels, sha256: "8".repeat(64) } } };
    rerender(<ResearchPopulationExplorer api={desktopApi} result={changed} selectedLabel={3} onSelect={onSelect} onLocate={onLocate} />);
    expect(document.querySelector(".notebook-value")).toBeNull();
    await ready();
    expect(document.querySelector(".notebook-value")).toBeNull();
  });

  it("blocks late attachment after leaving the view and keeps file and worker paths private", async () => {
    const { desktopApi, execute } = notebookApi();
    const { onLocate, onSelect, rerender } = mount(desktopApi, null, exact);
    await ready();
    fireEvent.click(screen.getByText("Python or R column"));
    let finish!: (bytes: ArrayBuffer) => void;
    const file = new Promise<ArrayBuffer>(resolve => { finish = resolve; });
    upload(() => file);
    rerender(<ResearchPopulationExplorer api={desktopApi} result={exact} active={false} selectedLabel={null} onSelect={onSelect} onLocate={onLocate} />);
    await act(async () => { finish(bytes); });
    expect(execute.mock.calls.map(call => call[0])).toEqual(["population_query"]);
    rerender(<ResearchPopulationExplorer api={desktopApi} result={exact} selectedLabel={null} onSelect={onSelect} onLocate={onLocate} />);
    await screen.findByRole("button", { name: "Link CSV…" });
    execute.mockRejectedValueOnce(new Error("/private/data/source.tif"));
    upload();
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not verify");
    expect(document.body).not.toHaveTextContent("private");
    expect(document.querySelector(".notebook-value")).toBeNull();
  });
});
