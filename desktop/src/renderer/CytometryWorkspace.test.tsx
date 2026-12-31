// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { StrictMode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { CytometryApi, CytometryDocument, CytometryPair, CytometryRequest } from "../shared/cytometry";
import { axes, initial, sample } from "../shared/cytometry-fixture";
import { plotBin, plotPoint } from "./CytometryPlot";
import { CytometryWorkspace } from "./CytometryWorkspace";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

function desktop(files = [sample("a")]) {
  return {
    open: vi.fn<CytometryApi["open"]>().mockResolvedValue(files),
    loadStrategy: vi.fn<CytometryApi["loadStrategy"]>().mockResolvedValue(null),
    cancel: vi.fn<CytometryApi["cancel"]>().mockResolvedValue(undefined),
    setDirty: vi.fn<CytometryApi["setDirty"]>().mockResolvedValue(undefined),
    analyze: vi.fn<CytometryApi["analyze"]>().mockImplementation(async (token, request) => sample(token, request)),
    export: vi.fn<CytometryApi["export"]>().mockResolvedValue(true),
  };
}
const button = (name: string) => screen.getByRole("button", { name });
const click = (name: string) => fireEvent.click(button(name));
const field = (name: string) => screen.getByLabelText(name);
const change = (name: string, value: string) => fireEvent.change(field(name), { target: { value } });
const idle = () => waitFor(() => expect(screen.getByLabelText("Cytometry").querySelector("[aria-busy]")).toHaveAttribute("aria-busy", "false"));
async function start(api = desktop(), plot = "Density plot") {
  render(<StrictMode><CytometryWorkspace api={api}/></StrictMode>);
  await screen.findByLabelText(plot);
  return api;
}
function surface(name = "Density plot") {
  const node = field(name);
  node.getBoundingClientRect = () => new DOMRect(20, 40, 400, 200);
  node.setPointerCapture = vi.fn();
  return node;
}
const point = (x: number, y: number, pointerId = 1) =>
  ({ clientX: 20 + x, clientY: 40 + y, isPrimary: true, button: 0, pointerId });
function vertices(rows: CytometryPair[]) {
  for (const [x, y] of rows) {
    fireEvent.pointerDown(surface(), point(x, y));
    fireEvent.pointerUp(surface(), point(x, y));
  }
}
function exactRectangle() {
  click("Rectangle");
  change("X minimum", "-1"); change("X maximum", "4.5");
  change("Y minimum", "2"); change("Y maximum", "12");
  click("Add gate");
}

it("opens once even under StrictMode, lets the user retry, and keeps the current plot on native cancellation", async () => {
  const api = desktop();
  api.open.mockResolvedValueOnce([]);
  render(<StrictMode><CytometryWorkspace api={api}/></StrictMode>);
  await screen.findByText("Choose files…");
  expect(api.open).toHaveBeenCalledTimes(1);
  click("Choose files…");
  await screen.findByLabelText("Density plot");
  api.open.mockResolvedValueOnce([]);
  click("Open FCS…"); await idle();
  expect(button("sample-a.fcs")).toHaveAttribute("aria-pressed", "true");
  api.export.mockResolvedValueOnce(false);
  click("Export CSV…"); await idle();
  expect(api.export).toHaveBeenCalledWith(["a"], initial, "csv");
  expect(screen.getByRole("status")).not.toHaveTextContent("Exported");
});

it("maps coordinates continuously, flips increasing Y exactly once and includes the final histogram edge", async () => {
  const plot = sample("a").plot;
  expect(plotPoint([.25, .75], plot.ranges)).toEqual([0, 4]);
  expect(plotPoint([2, -1], plot.ranges)).toEqual([6, 16]);
  expect(plotBin([1, 0], plot)).toEqual([7, 7]);
  expect(plotBin([.25, .75], plot)).toEqual([2, 2]);
  await start();
  const node = surface();
  const marks = node.querySelectorAll("path");
  expect([...marks].map(p => p.getAttribute("d"))).toEqual(["M7 0h1v1h-1Z", "M0 7h1v1h-1Z"]);
  fireEvent.pointerMove(node, point(400, 0));
  expect(screen.getByText("1 event")).toBeVisible();
  expect(screen.getByText(/X \[5, 6\].*Y \[14, 16\]/)).toBeVisible();
  fireEvent.pointerLeave(node);
  fireEvent.keyDown(node, { key: "ArrowRight" });
  expect(screen.getByText("11 events")).toBeVisible();
  fireEvent.keyDown(node, { key: "ArrowUp" });
  expect(screen.getByText("0 events")).toBeVisible();
});

const childAxes: CytometryRequest["axes"] = [axes[0], { ...axes[2], transform: "logicle" }];
const nested: CytometryRequest = {
  ...initial, axes: childAxes, population: "g2", gates: [
    { id: "g1", parent: "all", kind: "rectangle", axes: initial.axes, bounds: [[0, 4], [4, 12]] },
    { id: "g2", parent: "g1", kind: "polygon", axes: childAxes, vertices: [[0, .25], [4, .25], [2, .75]] },
  ],
};

it("draws a reversed rectangle, handles cancellation and keeps its measured axes through a child polygon", async () => {
  const api = await start();
  click("Rectangle");
  const node = surface();
  fireEvent.pointerDown(node, point(300, 150));
  fireEvent.pointerCancel(node);
  fireEvent.pointerUp(node, point(100, 50));
  expect(field("X minimum")).toHaveValue("");
  fireEvent.pointerDown(node, point(300, 150));
  fireEvent.pointerMove(node, point(100, 50));
  fireEvent.pointerUp(node, point(100, 50));
  expect(field("X minimum")).toHaveValue("0");
  expect(field("Y minimum")).toHaveValue("4");
  expect(field("X maximum")).toHaveValue("4");
  expect(field("Y maximum")).toHaveValue("12");
  expect(button("Export JSON…")).toBeDisabled();
  click("Add gate"); await idle();
  expect(api.analyze).toHaveBeenCalledWith("a", { ...initial, population: "g1", gates: [nested.gates[0]] });
  expect(button("g1")).toHaveTextContent("50.00% of all");
  expect(field("Compensation")).toBeDisabled();
  change("Y channel", axes[2].channel); await idle();
  change("Y scale", "logicle"); await idle();
  expect(node.querySelector("polygon")).toBeNull();
  click("Polygon");
  vertices([[100, 150], [300, 150], [200, 50]]);
  expect(field("Y 3")).toHaveValue("0.75");
  expect(button("Add gate")).toBeEnabled();
  click("Add gate"); await idle();
  expect(api.analyze).toHaveBeenLastCalledWith("a", nested);
  expect(button("g2")).toHaveTextContent("50.00% of g1");
  expect(screen.getByText("25.00%")).toBeVisible();
  click("g1"); await idle();
  expect(button("Remove gate")).toBeDisabled();
  expect(surface().querySelector(".cy-child")).toBeInTheDocument();
});

it("edits the original parent axes and keeps the child until it is explicitly removed", async () => {
  const api = await start(desktop([sample("a", { ...nested, population: "g1" })]));
  expect(button("Remove gate")).toBeDisabled();
  click("Edit gate");
  await screen.findByLabelText("Y maximum");
  expect(field("Y channel")).toHaveValue(axes[1].channel);
  expect(api.analyze.mock.lastCall![1].population).toBe("all");
  change("X maximum", "1e-");
  expect(field("X maximum")).toHaveValue("1e-");
  expect(button("Save gate")).toBeDisabled();
  fireEvent.keyDown(field("X maximum"), { key: "Escape" });
  expect(field("Y channel")).toHaveValue(axes[2].channel);
  expect(button("g1")).toHaveAttribute("aria-pressed", "true");
  click("Edit gate"); await screen.findByLabelText("X maximum");
  change("X maximum", "3.875"); click("Save gate"); await idle();
  expect(api.analyze.mock.lastCall![1].gates).toHaveLength(2);
  expect(api.analyze.mock.lastCall![1].gates[0]).toEqual({ ...nested.gates[0], bounds: [[0, 3.875], [4, 12]] });
  expect(api.analyze.mock.lastCall![1].gates[1]).toEqual(nested.gates[1]);
  click("g2"); await idle(); click("Remove gate"); await idle();
  expect(button("g1")).toHaveAttribute("aria-pressed", "true");
  expect(screen.queryByRole("button", { name: "g2" })).toBeNull();
});

it("preserves exact numeric drafts, rejects crossings, and restores the last result after cancelling drawing", async () => {
  const api = await start();
  click("Polygon");
  click("Add vertex");
  for (const [i, [x, y]] of [[0, 0], [1, 1], [0, 1], [1, 0]].entries()) {
    change("X " + (i + 1), String(x)); change("Y " + (i + 1), String(y));
  }
  expect(screen.getByRole("alert")).toHaveTextContent("do not cross");
  expect(button("Add gate")).toBeDisabled();
  click("Remove vertex 4");
  expect(button("Add gate")).toBeEnabled();
  change("X 1", "1e-400"); expect(button("Add gate")).toBeDisabled();
  click("Cancel gate");
  expect(api.analyze).not.toHaveBeenCalled();
  expect(button("Export CSV…")).toBeEnabled();
});

it("uses one channel for a range, shows untransformed compensated statistics and locks compensation under gates", async () => {
  const api = await start();
  change("Compensation", "embedded"); await idle();
  const table = screen.getByRole("table", { name: "Channel statistics" });
  expect(within(table).getAllByText("1.125")).toHaveLength(2);
  expect(within(table).getAllByText("compensated scale")).toHaveLength(2);
  expect(within(table).getByText("recorded channel")).toBeVisible();
  click("Histogram of SSC-A"); await idle();
  change("X scale", "logicle"); await idle();
  expect(screen.queryByLabelText("Y channel")).toBeNull();
  expect(within(table).getAllByText("1.125")).toHaveLength(2);
  click("Range");
  const node = surface("Histogram plot");
  fireEvent.pointerDown(node, point(300, 80)); fireEvent.pointerUp(node, point(100, 80));
  expect(field("X minimum")).toHaveValue("0.25");
  expect(field("X maximum")).toHaveValue("0.75");
  click("Add gate"); await idle();
  expect(api.analyze.mock.lastCall![1].gates[0]).toMatchObject({ bounds: [[.25, .75]],
    axes: [{ channel: axes[1].channel, transform: "logicle" }] });
  expect(field("Compensation")).toBeDisabled();
  click("Remove gate"); await idle();
  expect(field("Compensation")).toBeEnabled();
  expect(field("Compensation")).toHaveValue("embedded");
});

it("shows missing statistics and percent of an empty parent separately from zero", async () => {
  const api = await start();
  api.analyze.mockImplementation(async (token, request) => sample(token, request, true));
  exactRectangle(); await idle();
  expect(screen.getByText("No events in this population")).toBeVisible();
  expect(button("g1")).toHaveTextContent("0.00% of all");
  expect(within(screen.getByRole("table", { name: "Channel statistics" })).getAllByText("—")).toHaveLength(6);
  exactRectangle(); await idle();
  expect(screen.getByText("Parent has no events.")).toBeVisible();
  expect(button("g2")).toHaveTextContent("— of g1");
});

it("compares by panel and channel identity across reordered channels, then returns to independent samples", async () => {
  const other = sample("c", { ...initial, panel_sha256: "d".repeat(64) });
  const api = await start(desktop([sample("a"), sample("b"), other]));
  expect(field("Include sample-c.fcs")).toBeDisabled();
  expect(button("sample-c.fcs")).toHaveTextContent("Different panel");
  fireEvent.click(field("Include sample-b.fcs"));
  expect(button("Apply to matching samples")).toBeDisabled();
  fireEvent.click(field("Include sample-b.fcs"));
  exactRectangle(); await idle();
  const request = api.analyze.mock.lastCall![1];
  api.analyze.mockClear();
  click("Apply to matching samples"); await idle();
  expect(api.analyze.mock.calls).toEqual([["a", request], ["b", request]]);
  expect(field("Density plot")).toBeVisible();
  expect(screen.queryByLabelText("Paired histograms")).toBeNull();
  expect(button("sample-b.fcs")).toHaveTextContent("4 events");
  const table = screen.getByRole("table", { name: "Sample comparison" });
  expect(within(table).getByText("3.25")).toBeVisible();
  click("sample-b.fcs");
  expect(screen.queryByRole("button", { name: "Edit gate" })).toBeNull();
  expect(field("X channel")).toHaveValue(axes[0].channel);
  expect(button("Rectangle")).toBeDisabled();
  click("Export JSON…"); await idle();
  expect(api.export).toHaveBeenCalledWith(["a", "b"], request, "json");
  expect(screen.getByRole("status")).toHaveTextContent("Exported JSON for 2 samples.");
  click("End comparison");
  expect(button("sample-a.fcs")).toHaveAttribute("aria-pressed", "true");
  expect(button("g1")).toHaveAttribute("aria-pressed", "true");
  click("sample-b.fcs");
  expect(screen.queryByRole("button", { name: "g1" })).toBeNull();
  click("Export CSV…"); await idle();
  expect(api.export).toHaveBeenLastCalledWith(["b"], initial, "csv");
});

// FlowCal 006/007 FL1 plot aggregates from the g3 journey in cytometry_cases.json.
// Only the two histogram inputs are reproduced here. The IPC envelopes are synthetic.
function flowCalPair() {
  const x = [axes[2]];
  const request: CytometryRequest = { ...initial, axes: x, bins: 64, population: "g3",
    gates: [{ id: "g3", parent: "all", kind: "rectangle", axes: x, bounds: [[250, 350]] }] };
  function file(token: string, name: string, total: number, end: number, offset: number, values: number[]) {
    const doc = sample(token, request);
    doc.name = name;
    doc.datatype = "I";
    doc.event_count = doc.populations[0].count = total;
    const channel = doc.channels.find(c => c.id === axes[2].channel)!;
    channel.name = "FL1";
    channel.unit = "log channel";
    channel.amplification = [4, 1];
    channel.range = doc.plot.ranges[0] = [0, end];
    const p = doc.populations[1];
    p.count = doc.plot.count = values.reduce((a, b) => a + b);
    p.percent_total = p.percent_parent = 100 * p.count / total;
    doc.plot.counts.fill(0).splice(offset, values.length, ...values);
    return doc;
  }
  return [
    file("a", "sample006.fcs", 32224, 813, 19, [282, 846, 1136, 1342, 1329, 1325, 1135, 771, 326]),
    file("b", "sample007.fcs", 31788, 846, 18, [107, 875, 1129, 1325, 1566, 1384, 1138, 868, 287]),
  ];
}

async function compareHistograms(files: CytometryDocument[]) {
  const api = await start(desktop(files), "Histogram plot");
  api.analyze.mockImplementation(async token => files.find(d => d.token === token)!);
  click("Apply to matching samples"); await idle();
  return api;
}

it("aligns both FL1 distributions and g3 on one axis, preserving every native bin's position and area", async () => {
  const files = flowCalPair();
  const api = await compareHistograms(files);
  const figure = field("Paired histograms");
  expect(figure).toHaveTextContent("Population % per X unit");
  expect(figure).toHaveTextContent("FL1 (log channel)");
  expect(figure).toHaveTextContent("Bin width 12.703125");
  expect(figure).toHaveTextContent("Bin width 13.21875");
  const plots = within(figure).getAllByRole("img");
  expect(plots).toHaveLength(2);
  expect(field("Histogram plot")).toBe(plots[0]);
  const tops = [...figure.querySelectorAll(".cy-y-ticks span:last-child")].map(t => Number(t.textContent));
  expect(tops[0]).toBeGreaterThan(1.36);
  expect(tops[1]).toEqual(tops[0]);
  plots.forEach((plot, row) => {
    const { counts, count } = files[row].plot;
    const width = [813, 846][row] / 64;
    const path = plot.querySelector(".cy-histogram")!.getAttribute("d")!;
    const steps = [...path.matchAll(/V([^H]+)H([^V]+)/g)];
    expect(steps).toHaveLength(64);
    steps.forEach(([, y, x], i) => {
      expect(Number(x) * 846 / 100).toBeCloseTo((i + 1) * width, 10);
      expect((1 - Number(y) / 100) * tops[row] * width).toBeCloseTo(100 * counts[i] / count, 10);
    });
    const points = plot.querySelector(".cy-current polygon")!.getAttribute("points")!.split(" ");
    expect(points.map(p => Number(p.split(",")[0]))).toEqual([250, 250, 350, 350].map(x => 100 * (x / 846)));
  });
  click("sample007.fcs");
  expect(field("Histogram plot")).toHaveAttribute("aria-description", expect.stringContaining("8679 events. sample007.fcs, active"));
  expect(button("g3")).toHaveAttribute("aria-pressed", "true");
  expect(button("Range")).toBeDisabled();
  expect(api.analyze).toHaveBeenCalledTimes(2);
  click("Export CSV…"); await idle();
  expect(api.export).toHaveBeenCalledWith(["a", "b"], files[0].request, "csv");
  click("End comparison");
  expect(screen.queryByLabelText("Paired histograms")).toBeNull();
  expect(field("Histogram plot")).toHaveAttribute("aria-description", expect.stringContaining("8492 events."));
  expect(screen.getByText("Events per bin")).toBeVisible();
});

it("inspects both native intervals at one X, including each final edge without extending the shorter sample", async () => {
  await compareHistograms(flowCalPair());
  const figure = field("Paired histograms");
  const plot = field("Histogram plot for sample007.fcs");
  plot.getBoundingClientRect = () => new DOMRect(20, 40, 846, 160);
  const move = (x: number) => fireEvent.pointerMove(plot, point(x, 80));
  const readouts = () => [...figure.querySelectorAll(".cy-readout")].map(row => row.textContent);
  move(298);
  expect(readouts()).toEqual([
    "sample006.fcs X [292.171875, 304.875) 1,329 events 1.232% per X unit",
    "sample007.fcs X [290.8125, 304.03125) 1,566 events 1.365% per X unit",
  ]);
  expect(figure.querySelectorAll(".cy-bin")).toHaveLength(2);
  move(290.8125);
  expect(readouts()[0]).toContain("1,342 events");
  expect(readouts()[1]).toContain("1,566 events");
  move(813);
  expect(readouts()[0]).toContain("X [800.296875, 813] 0 events");
  move(846);
  expect(readouts()).toEqual(["sample006.fcs Outside sample range", "sample007.fcs X [832.78125, 846] 0 events 0% per X unit"]);
  expect(figure.querySelectorAll(".cy-bin")).toHaveLength(1);
  fireEvent.pointerLeave(plot);
  expect(readouts()).toEqual([]);
});

it("steps through the focused sample's Logicle bins, distinguishing duplicate filenames and partial overlap", async () => {
  const request: CytometryRequest = { ...initial, axes: [{ ...axes[0], transform: "logicle" }] };
  const a = sample("a", request), b = sample("b", request);
  a.name = b.name = "run.fcs";
  a.plot.ranges = [[-1, 1]];
  b.plot.ranges = [[-.25, .75]];
  await compareHistograms([a, b]);
  const figure = field("Paired histograms");
  expect(figure).toHaveTextContent("FSC-A (Logicle)");
  const [first, second] = within(figure).getAllByRole("img");
  for (const plot of [first, second]) expect(plot).toHaveAttribute("tabindex", "0");
  fireEvent.keyDown(first, { key: "ArrowRight" });
  const caption = figure.querySelector("figcaption")!;
  expect(caption).toHaveAttribute("aria-live", "polite");
  expect(caption).toHaveTextContent("run.fcs · aaaaaaaa X [-1, -0.75) 11 events");
  expect(caption).toHaveTextContent("run.fcs · bbbbbbbb Outside sample range");
  fireEvent.blur(first);
  fireEvent.keyDown(second, { key: "Home" });
  expect(caption).toHaveTextContent("X [-0.25, 0) 0 events");
  expect(caption).toHaveTextContent("X [-0.25, -0.125) 7 events");
  fireEvent.keyDown(second, { key: "ArrowRight" });
  expect(caption).toHaveTextContent("X [-0.125, 0) 0 events");
  fireEvent.keyDown(second, { key: "End" });
  expect(caption).toHaveTextContent("X [0.625, 0.75] 1 event");
  fireEvent.keyDown(second, { key: "Escape" });
  expect(figure.querySelector(".cy-bin")).toBeNull();
  expect(button("run.fcs · aaaaaaaa")).toHaveAttribute("aria-pressed", "true");
});

it.each([false, true])("shows empty gates without fabricating normalized heights (both empty = %s)", async both => {
  const request: CytometryRequest = { ...initial, axes: [axes[0]], population: "g1",
    gates: [{ id: "g1", parent: "all", kind: "rectangle", axes: [axes[0]], bounds: [[0, 4]] }] };
  await compareHistograms([sample("a", request, true), sample("b", request, both)]);
  const figure = field("Paired histograms");
  expect(figure.querySelectorAll(".cy-histogram")).toHaveLength(both ? 0 : 1);
  expect(within(figure).getAllByText("No events in this population")).toHaveLength(both ? 2 : 1);
  fireEvent.keyDown(field("Histogram plot"), { key: "ArrowRight" });
  expect(figure.querySelector(".cy-readout")).toHaveTextContent("0 events —");
  expect(figure.innerHTML).not.toMatch(/NaN|Infinity/);
  expect(screen.getByLabelText("Sample comparison")).toHaveTextContent("—");
});

it("keeps the active histogram if the common scale would collapse distinct native edges", async () => {
  const request: CytometryRequest = { ...initial, axes: [{ ...axes[0], transform: "logicle" }] };
  const a = sample("a", request), b = sample("b", request);
  a.plot.ranges = [[-1, 1]];
  b.plot.ranges = [[0, 1e-18]];
  await compareHistograms([a, b]);
  expect(screen.getByRole("alert")).toHaveTextContent("Showing the active sample");
  expect(field("Histogram plot")).toHaveAttribute("aria-description", expect.stringContaining("12 events."));
  expect(screen.queryByLabelText("Paired histograms")).toBeNull();
});

it("keeps the active sample histogram and count scale for larger comparisons", async () => {
  const request = { ...initial, axes: [axes[0]] };
  await compareHistograms(["a", "b", "c"].map(token => sample(token, request)));
  expect(screen.queryByLabelText("Paired histograms")).toBeNull();
  click("sample-c.fcs");
  expect(field("Histogram plot")).toHaveAttribute("aria-description", expect.stringContaining("8 events."));
  expect(screen.getByText("Events per bin")).toBeVisible();
});

it("stops a cancelled batch, ignores its late reply and keeps the newer histogram", async () => {
  const api = await start(desktop([sample("a"), sample("b")]));
  let resolve!: (value: CytometryDocument) => void;
  const late = new Promise<CytometryDocument>(done => { resolve = done; });
  api.analyze.mockReturnValueOnce(late);
  click("Apply to matching samples");
  expect(button("Export CSV…")).toBeDisabled();
  click("Cancel update");
  expect(api.cancel).toHaveBeenCalledOnce();
  click("Histogram"); await idle();
  expect(field("Histogram plot")).toBeVisible();
  await act(async () => { resolve(sample("a")); await late; });
  expect(screen.queryByRole("table", { name: "Sample comparison" })).toBeNull();
  expect(field("Histogram plot")).toBeVisible();
  expect(api.analyze.mock.calls.map(([id]) => id)).toEqual(["a", "a"]);
  click("Export JSON…"); await idle();
  expect(api.export).toHaveBeenCalledWith(["a"], { ...initial, axes: [axes[0]] }, "json");
});

it("retains drafts if a source, token or request drifts, and redacts rejected native paths", async () => {
  const api = await start();
  api.analyze.mockResolvedValueOnce(sample("b")).mockResolvedValueOnce(sample("a"))
    .mockImplementationOnce(async (token, request) => ({ ...sample(token, request), sha256: "d".repeat(64) }))
    .mockRejectedValueOnce(new Error("Unable to read /Users/fakeuser/secret/sample.fcs"));
  exactRectangle(); await idle();
  expect(screen.getByRole("alert")).toHaveTextContent("different sample");
  for (let i = 0; i < 2; i++) {
    click("Add gate"); await idle();
    expect(screen.getByRole("alert")).toHaveTextContent("changed");
    expect(field("X maximum")).toHaveValue("4.5");
  }
  click("Add gate"); await idle();
  expect(screen.getByRole("alert")).not.toHaveTextContent("fakeuser");
  expect(button("Export CSV…")).toBeDisabled();
  click("Add gate"); await idle();
  expect(button("g1")).toHaveAttribute("aria-pressed", "true");
  expect(screen.queryByRole("alert")).toBeNull();
});

it("publishes no partial batch when the second sample fails, and never reports a failed export as saved", async () => {
  const api = await start(desktop([sample("a"), sample("b")]));
  api.analyze.mockResolvedValueOnce(sample("a")).mockRejectedValueOnce(new Error("FCS content changed."));
  click("Apply to matching samples"); await idle();
  expect(screen.getByRole("alert")).toHaveTextContent("FCS content changed.");
  expect(screen.queryByRole("table", { name: "Sample comparison" })).toBeNull();
  api.export.mockRejectedValueOnce(new Error("Could not write the export."));
  click("Export CSV…"); await idle();
  expect(api.export).toHaveBeenCalledWith(["a"], initial, "csv");
  expect(screen.getByRole("alert")).toHaveTextContent("Could not write");
  expect(screen.getByRole("status")).not.toHaveTextContent("Exported");
});

it("handles a single-channel file and allows new files without changing the previous setup", async () => {
  const one = sample("a", { ...initial, axes: [axes[0]] });
  one.channels = one.channels.slice(0, 1);
  one.populations[0].statistics = one.populations[0].statistics.slice(0, 1);
  one.spillover = null;
  const api = desktop([one]);
  render(<CytometryWorkspace api={api}/>);
  await screen.findByLabelText("Histogram plot");
  expect(button("Density")).toBeDisabled();
  expect(field("Compensation")).toBeDisabled();
  expect(screen.getByText("No embedded spillover matrix.")).toBeVisible();
  api.open.mockResolvedValueOnce([sample("b", { ...initial, panel_sha256: "e".repeat(64) })]);
  click("Open FCS…"); await idle();
  expect(screen.getByLabelText("Density plot")).toBeVisible();
  expect(button("Apply to matching samples")).toBeDisabled();
  click("sample-a.fcs");
  expect(screen.getByLabelText("Histogram plot")).toBeVisible();
});

it("restores the chosen density axes and clears a hovered high row when switching to a histogram", async () => {
  const api = await start();
  change("Y channel", axes[2].channel); await idle();
  change("Y scale", "logicle"); await idle();
  fireEvent.pointerMove(surface(), point(400, 0));
  expect(screen.getByText("1 event")).toBeVisible();
  click("Histogram"); await idle();
  expect(screen.queryByText("1 event")).toBeNull();
  click("Density"); await idle();
  expect(api.analyze.mock.lastCall![1].axes).toEqual([axes[0], { ...axes[2], transform: "logicle" }]);
  expect(field("Y scale")).toHaveValue("logicle");
});

it("rejects an entire selection if the second sample has no safe display name", async () => {
  const api = await start();
  api.open.mockResolvedValueOnce([sample("b"), { ...sample("c"), name: "/tmp/private/sample-c.fcs" }]);
  click("Open FCS…"); await idle();
  expect(screen.getByRole("alert")).toHaveTextContent("Invalid FCS sample identity");
  expect(screen.queryByRole("button", { name: "sample-b.fcs" })).toBeNull();
  expect(screen.getByRole("main")).not.toHaveTextContent("private");
  expect(button("sample-a.fcs")).toHaveAttribute("aria-pressed", "true");
});

it("reopens gates on the active source only and warns before losing unsaved edits", async () => {
  const api = await start(desktop([sample("a"), sample("b")]));
  exactRectangle(); await idle();
  expect(api.setDirty).toHaveBeenLastCalledWith(true);
  const recipe = api.analyze.mock.lastCall![1];
  click("Export CSV…"); await idle();
  expect(api.setDirty).toHaveBeenLastCalledWith(true);
  click("Export JSON…"); await idle();
  expect(api.setDirty).toHaveBeenLastCalledWith(false);
  click("sample-b.fcs");
  api.loadStrategy.mockResolvedValueOnce(null).mockResolvedValueOnce(sample("a", recipe))
    .mockResolvedValueOnce(sample("b", recipe));
  click("Open gates…"); await idle();
  expect(api.loadStrategy).toHaveBeenCalledWith("b");
  expect(screen.queryByRole("button", { name: "g1" })).toBeNull();
  click("Open gates…"); await idle();
  expect(screen.getByRole("alert")).toHaveTextContent("do not match");
  expect(screen.queryByRole("button", { name: "g1" })).toBeNull();
  click("Open gates…"); await idle();
  expect(button("g1")).toHaveAttribute("aria-pressed", "true");
  expect(button("sample-b.fcs")).toHaveAttribute("aria-pressed", "true");
  expect(api.setDirty).toHaveBeenLastCalledWith(false);
  click("Edit gate"); await idle();
  expect(api.setDirty).toHaveBeenLastCalledWith(true);
  expect(button("Open gates…")).toBeDisabled();
  click("Cancel edit");
  expect(api.setDirty).toHaveBeenLastCalledWith(false);
});
