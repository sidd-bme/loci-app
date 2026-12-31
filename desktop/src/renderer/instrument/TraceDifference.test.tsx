// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { InstrumentApi, InstrumentPage, InstrumentView, ReadingDetail } from "../../shared/instrument";
import { InstrumentWorkspace } from "./InstrumentWorkspace";
import { checkTraceDifference, differenceStrip, differenceTsv, visibleDifference } from "./trace-difference";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const member = { sha256: "2".repeat(64), encoding: "utf-8", bytes: 500 };
const view: InstrumentView = { reading: 0, compare: 1, cursor: 2, window: null };
type Pairs = NonNullable<InstrumentPage["trace_difference"]>;

function trace(x: number[], raw_values: string[], start: number): ReadingDetail {
  return {
    sample: "=Private", timestamp: "13:01:12", summary_row: null, spectrum_row: start - 3, length: x.length,
    reported_overview: null, reported: [], calibration: [], calculated: [], basis: "10 mm absorbance as exported",
    raw_values, points: x.map((v, i) => [v, raw_values[i] ? Number(raw_values[i]) : null, start + i]),
  };
}

function spectra(v = view): InstrumentPage {
  const rows = [
    trace([230, 250, 260, 261, 280], ["-2", "3", "0.052", "0.0", ""], 4),
    trace([210, 230, 260, 260.5, 261, 280], ["3", "1", "0.050", "20", "0", "1.0"], 12),
  ];
  const pairs: Pairs = v.reading === 0
    ? [[1, "-3"], [null, null], [2, "0.002"], [4, "0"], [5, null]]
    : [[null, null], [0, "3"], [2, "-0.002"], [null, null], [3, "0"], [4, null]];
  return {
    sha256: "1".repeat(64), view_sha256: "c".repeat(64), view: v, reader: "nanodrop-one/1",
    members: { spectra: member }, file_labels: { spectra: "test.tsv" }, readings: rows,
    current: rows[v.reading], comparison: v.compare === null ? null : rows[v.compare],
    trace_difference: v.compare === null ? undefined : pairs,
  };
}

function rdes(v: InstrumentView): InstrumentPage {
  const amp = v.trace === "amplification";
  const raw_axis = amp ? ["3", "8", "12"] : ["81.600", "82.00"];
  const rows: ReadingDetail[] = ["F5", "F6"].map((well_id, i) => ({
    ...trace(raw_axis.map(Number), amp ? (i ? ["0", "7", "693.11"] : ["0.00", "", "561.83"])
      : (i ? ["1528.46", "0"] : ["1282.53", "0"]), 8),
    well_id, basis: null, spectrum_row: null, timestamp: "",
    reaction: { row: amp ? 2 + i : 3 - i, sample_type: "unkn", target: "T", target_type: "toi", dye: "D",
      raw_call: i ? "" : amp ? "-1.0" : "81.800", state: i ? "missing" : amp ? "failed" : "reported" },
  }));
  return {
    ...spectra(v), reader: "rdes-v1/1", rdes: { raw_axis, axes: { amplification: 3, melting: 2 }, pairing: null },
    readings: rows, current: rows[0], comparison: rows[1], file_labels: { amplification: "A.tsv", melting: "B.tsv" },
    members: { amplification: member, melting: member },
    trace_difference: amp ? [[0, "0"], [1, null], [2, "-131.28"]] : [[0, "-245.93"], [1, "0"]],
  };
}

function open(page: InstrumentPage, load: (v: InstrumentView) => InstrumentPage = spectra) {
  const api = {
    choose: vi.fn().mockResolvedValue(page),
    session: vi.fn().mockResolvedValue({ binding: "test", project: null, runs: [] }),
    read: vi.fn<InstrumentApi["read"]>(async (_b, _k, v) => load(v!)),
    onCopy: () => () => {}, onCommand: () => () => {}, keep: vi.fn(), verifyView: vi.fn(),
    drop: vi.fn(), exportView: vi.fn(), grant: vi.fn(), saveStudyAs: vi.fn(), showStudy: vi.fn(), relink: vi.fn(),
  } satisfies InstrumentApi;
  render(<InstrumentWorkspace api={api}/>);
  return api;
}
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const range = () => screen.getByRole("region", { name: "Differences in range" });

it("keeps one focused cursor for both plots and uses exact unequal-grid values, blanks and absent rows", async () => {
  open(spectra());
  const slider = await screen.findByRole("slider");
  expect(slider).toHaveAttribute("aria-valuetext", "260 nm, 0.052, 0.050");
  expect(slider).toHaveAccessibleDescription(/Difference #1 − #2, \+0.002/);
  expect(range()).toHaveTextContent("3 paired1 missing1 absent");
  const cursors = [...slider.querySelectorAll(".trace-cursor")];
  expect(cursors).toHaveLength(2);
  expect(cursors[0].getAttribute("x1")).toEqual(cursors[1].getAttribute("x1"));
  expect(slider.querySelector(".difference-strip path")!.getAttribute("d")!.match(/M/g)).toHaveLength(3);
  fireEvent.pointerMove(slider, { clientX: 76, clientY: 240 });
  expect(document.querySelector(".trace-tip-pair")).toHaveTextContent("#1 − #2 −3");
  expect(slider.querySelectorAll(".trace-hover")).toHaveLength(2);
  expect(slider).toHaveAccessibleDescription(/Difference #1 − #2, \+0.002/);
  fireEvent.keyDown(slider, { key: "ArrowLeft" });
  expect(slider).toHaveAttribute("aria-valuetext", "250 nm, 3, Absent");
  expect(slider.querySelector(".difference-strip circle")).toBeNull();
  fireEvent.keyDown(slider, { key: "End" });
  expect(slider).toHaveAccessibleDescription(/#1 − #2, Missing/);
  fireEvent.keyDown(slider, { key: "ArrowLeft" });
  expect(slider).toHaveAttribute("aria-valuetext", "261 nm, 0.0, 0");
  expect(slider).toHaveAccessibleDescription(/#1 − #2, 0/);
  fireEvent.click(button(/Min difference/));
  expect(slider).toHaveAttribute("aria-valuenow", "230");
  fireEvent.click(button(/Max difference/));
  fireEvent.click(button("Table"));
  const table = screen.getByRole("table", { name: "Exact exported measurements" });
  expect(within(table).getByRole("columnheader", { name: "Difference #1 − #2" })).toBeVisible();
  expect([...table.querySelectorAll("tr[aria-current=true] td")].map(c => c.textContent)).toEqual([
    "260", "0.052", "6", "0.050", "14", "+0.002",
  ]);
  fireEvent.click(within(table).getByRole("button", { name: "261" }));
  fireEvent.click(button("Spectrum"));
  expect(screen.getByRole("slider")).toHaveAttribute("aria-valuenow", "261");
});

it("reverses on original coordinates, restores a saved zoom and removes all derived output on deselection", async () => {
  const api = open(spectra({ ...view, window: [0, 3] }));
  await screen.findByRole("slider");
  fireEvent.click(document.querySelector<HTMLButtonElement>('[data-row="1"]')!);
  await screen.findByText("−0.002", { selector: ".selected-difference bdi" });
  expect(api.read).toHaveBeenCalledWith("test", expect.anything(), { reading: 1, compare: 0, window: [1, 4], cursor: 2 });
  expect(range()).toHaveTextContent("Reading 2 grid");
  expect(screen.getByRole("slider")).toHaveAccessibleDescription(/Difference #2 − #1/);
  fireEvent.change(screen.getByLabelText("Compare with"), { target: { value: "" } });
  await screen.findByText("Click to inspect. Drag to zoom. Use arrow keys to step.");
  expect(document.querySelector(".difference-strip, .difference-range, .selected-difference")).toBeNull();
});

it("clears unmatched positions on reversal and never substitutes the nearest sample", async () => {
  const api = open(spectra({ ...view, cursor: 1, window: [1, 3] }));
  await screen.findByRole("slider");
  fireEvent.click(document.querySelector<HTMLButtonElement>('[data-row="1"]')!);
  await screen.findByText("Reading 2 grid");
  expect(api.read).toHaveBeenCalledWith("test", expect.anything(), { reading: 1, compare: 0, window: null, cursor: null });
  expect(screen.getByRole("slider")).toHaveAttribute("aria-valuetext", "No selection");
});

it("copies only the displayed range including gap states without labels and reports clipboard failure", async () => {
  const writeText = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("unavailable"));
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
  open(spectra());
  await screen.findByRole("slider");
  fireEvent.click(button("Zoom in"));
  expect(range()).toHaveTextContent("250 nm – 261 nm2 paired1 absent");
  fireEvent.click(button("Copy differences in range as TSV"));
  await screen.findByText("Copied");
  const tsv = writeText.mock.calls[0][0] as string;
  expect(tsv.split("\n")).toHaveLength(4);
  expect(tsv).toContain("\t250\t3\t\t\tmeasured\tabsent\t5\t\t2");
  expect(tsv).toContain("\t261\t0.0\t0\t0\tmeasured\tmeasured\t7\t16\t2");
  expect(tsv).not.toMatch(/Private|test.tsv|13:01|260.5/);
  fireEvent.click(button("Fit"));
  expect(screen.queryByText("Copied")).toBeNull();
  fireEvent.click(button("Copy differences in range as TSV"));
  expect(await screen.findByRole("alert")).toHaveTextContent("Couldn’t copy");
});

it("changes axes and preserves vendor calls separately from the signed difference", async () => {
  open(rdes({ ...view, trace: "amplification" }), rdes);
  const plot = await screen.findByRole("slider");
  expect(plot).toHaveAccessibleDescription(/F5 − F6, −131.28/);
  expect(screen.getByText("Calculation failed (-1.0)")).toBeVisible();
  fireEvent.click(button("Melting"));
  const temp = await screen.findByRole("slider", { name: "Temperature (°C)" });
  expect(temp).toHaveAttribute("aria-valuetext", "No selection");
  expect(screen.queryByText("−131.28")).toBeNull();
  fireEvent.keyDown(temp, { key: "Home" });
  expect(temp).toHaveAttribute("aria-valuetext", "81.600 °C, 1282.53, 1528.46");
  expect(temp).toHaveAccessibleDescription(/F5 − F6, −245.93/);
  expect(screen.getByText("81.800 °C")).toBeVisible();
  const text = differenceTsv(rdes({ ...view, trace: "melting", cursor: null }));
  expect(text).toContain("\t81.600\t1282.53\t1528.46\t-245.93\tmeasured\tmeasured\t3\t2\t8");
  expect(text).not.toContain("81.800");
});

it("does not join gaps or turn an unrepresentable difference into zero", () => {
  const page = spectra();
  const strip = differenceStrip(page.current.points, page.trace_difference!, [1, 3], x => x, 10, 80)!;
  expect(strip.path).toBe("M260.00,0.00h.01M261.00,40.00h.01");
  expect(differenceStrip([[5, 1, 1]], [[0, "0"]], null, () => 50, 100, 60)?.path).toBe("M50.00,30.00h.01");
  expect(differenceStrip([[5, 1, 1]], [[0, "0." + "0".repeat(340) + "1"]], null, () => 50, 100, 60)).toBeNull();
  expect(visibleDifference([[0, null], [null, null]], null)).toMatchObject({ minimum: null, maximum: null, paired: 0 });
  expect(visibleDifference([[0, "-9"], [1, "-10"], [2, "0.100000000000000001"], [3, "0.100000000000000002"]], null))
    .toMatchObject({ minimum: 1, maximum: 3, paired: 4 });
});

it.each([() => { const p = spectra(); p.trace_difference![1][0] = 2; return p; },
  () => { const p = spectra(); p.trace_difference![4][1] = "0"; return p; },
  () => { const p = spectra(); p.comparison!.raw_values![2] = "0.051"; return p; },
  () => { const p = spectra(); p.trace_difference![0][1] = "NaN"; return p; },
  () => { const p = spectra(); p.comparison!.basis = null; return p; },
])("rejects a mismatched grid, basis, source value or gap before display", corrupt => {
  expect(() => checkTraceDifference(corrupt())).toThrow(/verify/);
});
