// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import type { InstrumentApi, Reading, ReadingDetail, InstrumentPage, InstrumentView } from "../../shared/instrument";
import { InstrumentWorkspace } from "./InstrumentWorkspace";

import { runNames } from "./run-title";

afterEach(cleanup);

it("distinguishes identical export names and leaves unique names uncluttered", () => {
  const runs = [
    { file_labels: { plate: "plate.csv" }, sha256: "a".repeat(64) },
    { file_labels: { plate: "plate.csv" }, sha256: "b".repeat(64) },
    { file_labels: { summary: "summary.csv" }, sha256: "c".repeat(64) },
  ];
  expect(runs.map(runNames(runs))).toEqual(["plate.csv (aaaaaaaa)", "plate.csv (bbbbbbbb)", "summary.csv"]);
});

const key = { sha256: "f".repeat(64), revision: 0 };
const view: InstrumentView = { reading: 0, compare: null, cursor: null, window: null };
const rows: Reading[] = ["07:00:15", "07:01:16"].map((timestamp, i) => ({
  sample: "Pair", timestamp, summary_row: i + 2, spectrum_row: i * 10 + 1,
  length: 4, reported_overview: null,
}));
function detail(i: number): ReadingDetail {
  return { ...rows[i], basis: "10 mm absorbance as exported", calibration: [],
    points: [[230, -1, 4], [250, null, 5], [260, i ? .25 : .052, 6], [280, .019, 7]],
    reported: [{ role: "summary", name: "A260/A280", row: i + 2, column: 4, value: "2.673" }],
    calculated: [{ label: "A260/A280", value: .052/.019, rows: [6, 7], state: "calculated" }] };
}
function report(selection = view): InstrumentPage {
  return { sha256: key.sha256, reader: "nanodrop-one/1", view_sha256: "e".repeat(64),
    file_labels: { spectra: "example.tsv" }, members: { spectra: { sha256: "a".repeat(64), bytes: 101, encoding: "utf-8" } },
    readings: rows, current: detail(selection.reading), comparison: selection.compare === null ? null : detail(selection.compare),
    view: selection };
}
function mock() {
  const session = { project: null, binding: "session", runs: [] };
  const api = {
    choose: vi.fn().mockResolvedValue(report()), session: vi.fn().mockResolvedValue(session),
    keep: vi.fn(), onCommand: vi.fn(() => () => {}), onCopy: vi.fn(() => () => {}),
    read: vi.fn<InstrumentApi["read"]>(async (_binding, _key, selection) => ({ ...report(selection ?? view), readings: null })),
    drop: vi.fn(), exportView: vi.fn(), grant: vi.fn(), verifyView: vi.fn(), saveStudyAs: vi.fn(), showStudy: vi.fn(), relink: vi.fn(),
  } satisfies InstrumentApi;
  return api;
}
function start(api: InstrumentApi) {
  return render(<StrictMode><InstrumentWorkspace api={api}/></StrictMode>);
}
const button = (name: string) => screen.getByRole("button", { name });

function applyWindowStyles(width: number) {
  const style = document.createElement("style");
  // jsdom applies screen rules but doesn't evaluate viewport widths.
  style.textContent = ["styles", "instrument/instrument"]
    .map(name => readFileSync(resolve("src/renderer", name + ".css"), "utf8")).join("\n")
    .replace(/@media \(max-width: (\d+)px\)/g, (query, max) => width <= Number(max) ? "@media screen" : query);
  document.head.append(style);
  onTestFinished(() => style.remove());
}

it.each([{ width: 680, linked: true }, { width: 725, linked: false }, { width: 1200, linked: true }])(
  "can switch from missing originals to a saved comparison at $width px", async ({ width, linked }) => {
    applyWindowStyles(width);
    const api = mock();
    const missing = { ...report(), sha256: "b".repeat(64), view_sha256: "c".repeat(64), file_labels: { spectra: "missing.tsv" },
      count: 2, revision: 2, linked };
    const saved = { ...report({ ...view, compare: 1, cursor: 2 }), count: 2, revision: 4, linked: true };
    api.session.mockResolvedValue({ binding: "current", project: { title: "Test study", project_id: "abc", saved: true },
      runs: [missing, saved] });
    if (linked) api.read.mockRejectedValueOnce(new Error("Original file missing."));
    api.read.mockResolvedValueOnce(saved);
    start(api);
    expect(await screen.findByRole("button", { name: "Relink files…" })).toBeEnabled();
    if (linked) expect(screen.getByRole("alert")).toHaveTextContent("Original file missing.");
    expect(screen.getByText("Test study")).toBeVisible();
    expect(screen.getByText(missing.sha256)).toBeVisible();
    expect(screen.queryByRole("slider")).toBeNull();
    expect(screen.queryByText("View saved")).toBeNull();
    const picker = screen.getByLabelText("Study run");
    expect(picker).toBeVisible();
    expect(picker).toBeEnabled();
    expect(picker).toHaveValue(missing.sha256);
    expect(picker).toHaveAttribute("title", "missing.tsv");
    expect(getComputedStyle(picker).getPropertyValue("--select-chevron")).toBeTruthy();
    expect(picker.closest(".run-switch")!.querySelector("svg")).toBeNull();

    fireEvent.change(picker, { target: { value: saved.sha256 } });
    const plot = await screen.findByRole("slider");
    expect(plot).toHaveAttribute("aria-valuenow", "260");
    expect(api.read).toHaveBeenLastCalledWith("current", { sha256: saved.sha256, revision: 4 }, null);
    expect(picker).toHaveValue(saved.sha256);
    expect(picker).toHaveAttribute("title", "example.tsv");
    expect(screen.getByText("0.25 (line 6)")).toBeVisible();
    expect(getComputedStyle(plot.querySelector(".line-other")!).stroke).toBe("var(--compare)");
    expect(getComputedStyle(document.querySelector(".trace-rail-list [data-compare] strong")!).color).toBe("var(--compare)");
    expect(screen.getByText("View saved")).toBeVisible();
    expect(screen.getByRole("status")).toHaveTextContent("Linked to original files");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText(missing.sha256)).toBeNull();
    expect(api.keep).not.toHaveBeenCalled();
    expect(api.relink).not.toHaveBeenCalled();
  },
);

it("hides the empty rail until a preview is open in a split window", async () => {
  applyWindowStyles(680);
  const api = mock();
  api.choose.mockResolvedValueOnce(null);
  start(api);
  await screen.findByText("Local files");
  expect(screen.queryByRole("navigation", { name: "Instrument runs" })).toBeNull();
  fireEvent.click(button("Choose files…"));
  expect(await screen.findByRole("combobox", { name: "Select reading" })).toBeVisible();
  expect(screen.queryByLabelText("Study run")).toBeNull();
});

it("opens once, distinguishes reported from calculated, compares and pins a true zero-based point", async () => {
  const api = mock();
  start(api);
  const plot = await screen.findByRole("slider");
  expect(api.choose).toHaveBeenCalledOnce();
  expect(screen.getByText("2.673")).toBeVisible();
  expect(screen.getByText("2.7368")).toBeVisible();
  fireEvent.keyDown(plot, { key: "Home" });
  expect(plot).toHaveAttribute("aria-valuenow", "230");
  fireEvent.keyDown(plot, { key: "ArrowRight" });
  expect(screen.getByText("Missing")).toBeVisible();
  fireEvent.click(button("260 nm"));
  expect(screen.getByText("Spectrum line 6, column 2")).toBeVisible();
  fireEvent.change(screen.getByLabelText("Compare with"), { target: { value: "1" } });
  expect((await screen.findByText("0.25 (line 6)")).parentElement).toHaveTextContent("Pair 0.25 (line 6)");
  expect(api.read).toHaveBeenCalledWith("session", key, { ...view, cursor: 2, compare: 1 });
  const pinned = { ...view, cursor: 2, compare: 1 };
  const entry = { ...report(pinned), count: 2, revision: 1, linked: true };
  api.keep.mockResolvedValueOnce({ project: { project_id: "id", saved: false, title: "Test study" },
    runs: [entry], binding: "new" });
  fireEvent.click(button("Keep in study"));
  await screen.findByText("View saved");
  expect(api.keep).toHaveBeenCalledWith("session", key, pinned);
  fireEvent.click(button("Save study as…"));
  await waitFor(() => expect(api.saveStudyAs).toHaveBeenCalledWith("new"));
});

it("shows a summary table with true zeros and missing values and no calculated spectrum", async () => {
  const api = mock();
  const reading = { ...rows[0], length: 0, spectrum_row: null,
    reported_overview: { "Nucleic Acid(ng/uL)": "0.00", "A260/A230": null, "A260/A280": null } };
  api.choose.mockResolvedValueOnce({ ...report(), readings: [reading],
    current: { ...detail(0), ...reading, basis: null, points: [], calculated: [], reported: [] } });
  start(api);
  expect(await screen.findByText("0.00")).toBeVisible();
  expect(screen.getAllByText("—")).toHaveLength(2);
  expect(screen.queryByRole("slider")).toBeNull();
  expect(screen.queryByText("From trace")).toBeNull();
  expect(api.keep).not.toHaveBeenCalled();
});

it("does not offer stale points or publication after a linked file changes", async () => {
  const api = mock();
  const saved = { ...report(), count: 2, revision: 3, linked: true };
  const session = { binding: "current", project: { title: "Test study", project_id: "abc", saved: true }, runs: [saved] };
  api.session.mockResolvedValue(session);
  api.read.mockResolvedValueOnce(report()).mockRejectedValueOnce(new Error("The export has changed."));
  start(api);
  await screen.findByRole("slider");
  expect(api.choose).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText("Compare with"), { target: { value: "1" } });
  expect(await screen.findByRole("alert")).toHaveTextContent("The export has changed");
  expect(screen.queryByRole("slider")).toBeNull();
  expect(button("Relink files…")).toBeEnabled();
  api.relink.mockResolvedValueOnce(null);
  await act(async () => { fireEvent.click(button("Relink files…")); });
  expect(api.relink).toHaveBeenCalledWith("current", { ...key, revision: 3 });
  expect(api.keep).not.toHaveBeenCalled();
});

it("reopens a historical comparison without writing it over the current saved selection", async () => {
  const api = mock();
  const saved = { ...report(), count: 2, revision: 3, linked: true };
  const current = { ...key, revision: 3 };
  const session = { binding: "saved", project: { title: "Run", project_id: "abc", saved: true }, runs: [saved] };
  api.session.mockResolvedValue(session);
  api.read.mockResolvedValueOnce(report());
  start(api);
  await screen.findByRole("slider");
  api.grant.mockResolvedValueOnce({ name: "Trace pair", expires_at: "2026-01-01T08:45:00Z" });
  fireEvent.click(button("Assistant access…"));
  await screen.findByText(/Connect with mcp-config.json in “Trace pair”/);
  expect(api.grant).toHaveBeenCalledExactlyOnceWith("saved", current, saved.view_sha256);
  api.exportView.mockResolvedValueOnce({ figure_omitted: null });
  fireEvent.click(button("Export…"));
  await screen.findByText(/Exported tables, SVG/);
  expect(api.exportView).toHaveBeenCalledWith("saved", current, saved.view_sha256);
  const archived = { ...view, compare: 1, cursor: 2 };
  api.verifyView.mockResolvedValueOnce({ view: archived, view_sha256: report(archived).view_sha256 });
  fireEvent.click(button("Reopen export…"));
  await screen.findByText(/Reproduced the exported view/);
  expect(button("Assistant access…")).toBeDisabled();
  expect(api.verifyView).toHaveBeenCalledWith("saved", current);
  expect(button("Export…")).toBeDisabled();
  expect(screen.getByText("0.25 (line 6)").parentElement).toHaveTextContent("2. Pair");
  fireEvent.click(button("Table"));
  expect(screen.getByRole("columnheader", { name: "1. Pair" })).toBeVisible();
  expect(screen.getByRole("columnheader", { name: "2. Pair" })).toBeVisible();
  api.read.mockResolvedValueOnce(report());
  fireEvent.click(button("Restore saved view"));
  await screen.findByText("View saved");
  expect(button("Export…")).toBeEnabled();
  expect(api.keep).not.toHaveBeenCalled();
});

function fluorescence(v: InstrumentView): InstrumentPage {
  const amp = v.trace === "amplification";
  const raw_axis = amp ? ["3", "5", "8"] : ["60.00", "60.4", "61.00", "61.5"];
  const list: Reading[] = rows.map((row, i) => ({
    ...row, timestamp: "", summary_row: null, spectrum_row: null, length: raw_axis.length,
    well_id: i ? "B7" : "B3", sample: i ? "Second" : "First",
    reaction: { row: amp ? i + 2 : 3 - i, sample_type: "unkn", target: "Reference", target_type: "ref", dye: "Dye 1",
      raw_call: i ? "" : amp ? "-1.0" : "62.30;61.24", state: i ? "missing" : amp ? "failed" : "reported" },
  }));
  function row(i: number): ReadingDetail {
    const raw_values = amp ? ["0", "", "8.640"] : ["4", "3.50", "2", "1"];
    return { ...list[i], basis: null, calculated: [], calibration: [], reported: [], raw_values,
      points: raw_axis.map((x, j) => [Number(x), raw_values[j] ? Number(raw_values[j]) : null, j + 8]) };
  }
  const file = { sha256: "a".repeat(64), bytes: 321, encoding: "utf-8" };
  return { ...report(v), reader: "rdes-v1/1", file_labels: { amplification: "A.tsv", melting: "B.tsv" },
    members: { amplification: file, melting: { ...file, sha256: "b".repeat(64) } },
    rdes: { axes: { amplification: 3, melting: 4 }, raw_axis, pairing: "Check these exports." },
    readings: list, current: row(v.reading), comparison: v.compare === null ? null : row(v.compare) };
}

function rdmlPage(v: InstrumentView): InstrumentPage {
  const page = fluorescence(v);
  page.reader = "rdml-v1.3/1";
  page.file_labels = { rdml: "Original.rdml", amplification: "Compare.tsv" };
  page.members = { rdml: { ...page.members.melting!, encoding: "zip-utf8" }, amplification: page.members.amplification };
  page.rdes = { ...page.rdes!, rdml: { rows: 8, columns: 12, xml_sha256: "c".repeat(64), comparison: "amplification" },
    pairing: v.trace === "amplification" ? "The recorded readings match." : null };
  page.readings!.forEach(({ reaction: r }, i) => {
    if (!r) throw new Error("Missing reaction");
    if (v.trace === "amplification") {
      r.rdes = { row: r.row!, raw_call: r.raw_call, state: r.state, agreement: i === 0 ? "different" : "rdml_only" };
      r.state = i ? "reported" : "unavailable";
      r.raw_call = i ? "24.5" : "-1";
    }
    r.row = null;
    r.react_id = i ? 19 : 15;
    r.data_index = 1;
    r.excluded = i === 1;
  });
  for (const detail of [page.current, page.comparison]) {
    if (detail) detail.points = detail.points.map(([x,y], i) => [x,y,i+1]);
  }
  return page;
}

it("follows RDML exclusions, separate reported calls and locations across traces", async () => {
  const api = mock();
  api.choose.mockResolvedValue(rdmlPage({ ...view, trace: "amplification" }));
  api.read.mockImplementation(async (_b, _k, selection) => rdmlPage(selection!));
  start(api);
  const plot = await screen.findByRole("slider", { name: "Cycle" });
  expect(screen.getByText("Original.rdml")).toBeVisible();
  expect(screen.getByText("Unavailable (-1)")).toBeVisible();
  expect(screen.getByText("Calculation failed (-1.0)")).toBeVisible();
  fireEvent.keyDown(plot, { key: "Home" });
  expect(screen.getByText("RDML ID 15, target record 1, point 1")).toBeVisible();
  fireEvent.click(button("Next excluded reaction, 1"));
  expect(await screen.findByText("Excluded in RDML")).toBeVisible();
  expect(screen.getByRole("table", { name: "Reported Cq" })).toHaveTextContent("Excluded in RDML");
  expect(screen.getByText("Only RDML reports a call")).toBeVisible();
  expect(screen.getByText("RDML ID 19, target record 1, point 1")).toBeVisible();
  fireEvent.click(button("Next difference, 2"));
  expect(await screen.findByText("Unavailable (-1)")).toBeVisible();
  fireEvent.click(button("Wells"));
  expect(screen.getByRole("gridcell", { name: "H12, no record" })).toBeVisible();
  expect(screen.getByRole("button", { name: /B7, Sample Second.*excluded in RDML/ })).toHaveTextContent("!");
  fireEvent.click(button("Melting"));
  await screen.findByRole("slider", { name: "Temperature (°C)" });
  expect(screen.queryByText("Calculation failed (-1.0)")).toBeNull();
  expect(screen.queryByText("Calls differ")).toBeNull();
  fireEvent.click(button("Table"));
  expect(screen.getByRole("columnheader", { name: "Point" })).toBeVisible();
  fireEvent.click(button("Source"));
  expect(screen.getByText("The RDES comparison covers amplification only.")).toBeVisible();
});

it.each([{ excluded: true }, { react_id: 18 }, { data_index: 2 }, { rdes: undefined }])(
  "refuses inconsistent RDML evidence %j", async patch => {
    const api = mock();
    const page = rdmlPage({ ...view, trace: "amplification" });
    page.current = { ...page.current, reaction: { ...page.current.reaction!, ...patch } };
    api.choose.mockResolvedValue(page);
    start(api);
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not verify");
    expect(screen.queryByRole("slider")).toBeNull();
  },
);

it("keeps reaction identity across traces and resets only the coordinate and zoom", async () => {
  const api = mock();
  const initial = { ...view, trace: "amplification" as const };
  api.choose.mockResolvedValue(fluorescence(initial));
  api.read.mockImplementation(async (_b, _k, selection) => fluorescence(selection!));
  start(api);
  const plot = await screen.findByRole("slider", { name: "Cycle" });
  expect(screen.getByText("Calculation failed (-1.0)")).toBeVisible();
  fireEvent.keyDown(plot, { key: "Home" });
  expect(screen.getByText("Line 2, column 8")).toBeVisible();
  expect(screen.getByText("0", { selector: ".trace-readout strong" })).toBeVisible();
  expect(plot).toHaveAttribute("aria-valuetext", "Cycle 3, 0");
  fireEvent.keyDown(plot, { key: "ArrowRight" });
  expect(screen.getByText("Line 2, column 9")).toBeVisible();
  fireEvent.change(screen.getByLabelText("Compare with"), { target: { value: "1" } });
  expect(await screen.findByText("Not reported")).toBeVisible();
  expect(api.read).toHaveBeenCalledWith("session", key, { ...initial, compare: 1, cursor: 1 });
  fireEvent.click(button("Zoom in"));
  fireEvent.click(button("Melting"));
  await screen.findByRole("slider", { name: "Temperature (°C)" });
  expect(api.read).toHaveBeenLastCalledWith("session", key, { ...view, trace: "melting", compare: 1 });
  expect(screen.getByText("62.30 °C, 61.24 °C")).toBeVisible();
  expect(screen.queryByText("Line 2, column 9")).toBeNull();
  const coord = screen.getByRole("textbox", { name: "Temperature (°C)" });
  fireEvent.change(coord, { target: { value: "60.4000000000000001" } });
  fireEvent.click(button("Go to recorded point"));
  expect(screen.getByRole("alert")).toHaveTextContent("No exact match");
  fireEvent.change(coord, { target: { value: "60.400" } });
  fireEvent.click(button("Go to recorded point"));
  expect(screen.getByRole("slider")).toHaveAttribute("aria-valuetext", "60.4 °C, 3.50, 3.50");
  expect(screen.getByText("Line 3, column 9")).toBeVisible();
  expect(screen.getByText("Line 2, column 9")).toBeVisible();
  fireEvent.click(button("Table"));
  expect(screen.getByRole("table")).toHaveTextContent("60.00");
  expect(screen.getByRole("table")).toHaveTextContent("3.50");
  fireEvent.click(button("Source"));
  expect(screen.getByText("B.tsv")).toBeVisible();
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "B7" } });
  fireEvent.click(screen.getByRole("button", { name: /B7, sample Second/ }));
  await waitFor(() => expect(api.read).toHaveBeenLastCalledWith("session", key, {
    ...view, reading: 1, compare: 0, trace: "melting", cursor: 1,
  }));
});

it("does not show a mismatched reaction row under an earlier result", async () => {
  const api = mock();
  const page = fluorescence({ ...view, trace: "melting" });
  page.current = { ...page.current, reaction: { ...page.current.reaction!, row: 59 } };
  api.choose.mockResolvedValue(page);
  start(api);
  expect(await screen.findByRole("alert")).toHaveTextContent("Could not verify");
  expect(screen.queryByRole("slider")).toBeNull();
});

it("returns to the selected value from a later table page on an explicit jump, including a repeated one", async () => {
  const api = mock();
  const page = fluorescence({ ...view, trace: "melting" });
  const axis = Array.from({ length: 82 }, (_, i) => (60 + 0.4 * i).toFixed(1));
  page.rdes = { ...page.rdes!, axes: { amplification: 3, melting: axis.length }, raw_axis: axis };
  page.current = { ...page.current, length: axis.length, raw_values: axis.map(() => "1.00"),
    points: axis.map((v, i) => [Number(v), 1, i + 8]) };
  api.choose.mockResolvedValue(page);
  start(api);
  fireEvent.click(await screen.findByRole("button", { name: "Table" }));
  for (let attempt = 0; attempt < 2; attempt++) {
    fireEvent.click(button("Next rows"));
    expect(screen.getByRole("table")).toHaveTextContent("92.4");
    fireEvent.change(screen.getByRole("textbox", { name: "Temperature (°C)" }), { target: { value: "60.4" } });
    fireEvent.click(button("Go to recorded point"));
    expect(screen.getByRole("table").querySelector('[aria-current="true"]')).toHaveTextContent("60.4");
    expect(screen.getByText("Line 3, column 9")).toBeVisible();
  }
});

it("navigates a sparse well map without filling absent reactions or guessing a multiplex target", async () => {
  const api = mock();
  const page = fluorescence({ ...view, trace: "amplification" });
  const other = page.readings![1];
  page.readings!.push({ ...other, reaction: { ...other.reaction!, target: "Other", row: 4, dye: "Dye 2" } });
  api.choose.mockResolvedValue(page);
  api.read.mockResolvedValue({ ...page, view: { ...page.view, compare: 2 },
    comparison: { ...page.current, ...page.readings![2] } });
  start(api);
  fireEvent.click(await screen.findByRole("button", { name: "Wells" }));
  expect(screen.getByRole("gridcell", { name: "B5, no record" })).toBeEmptyDOMElement();
  const first = screen.getByRole("button", { name: "B3, Sample First, Reference, Cq failed" });
  expect(screen.getByText(/Cq calculation failed \(not failed amplification\)/i)).toBeVisible();
  fireEvent.keyDown(first, { key: "ArrowRight" });
  const pair = screen.getByRole("button", { name: "B7, 2 targets" });
  expect(pair).toHaveFocus();
  fireEvent.click(pair, { shiftKey: true });
  expect(api.read).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText("Target in well"), { target: { value: "2" } });
  await screen.findByRole("button", { name: "B7, 2 targets, comparison" });
  expect(api.read).toHaveBeenCalledExactlyOnceWith("session", key, { ...page.view, compare: 2 });
});
