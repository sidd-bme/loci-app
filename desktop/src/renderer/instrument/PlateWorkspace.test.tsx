// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { InstrumentApi, InstrumentPage, InstrumentView, PlateCell, PlateValue, ReadingDetail } from "../../shared/instrument";
import { InstrumentWorkspace } from "./InstrumentWorkspace";
import { IntervalPanel } from "./PlateInterval";
import { address, selectedWells } from "../../shared/instrument";
import { plateColor, plateView } from "./plate";
import { compactReading } from "./Measurements";

afterEach(cleanup);
it("keeps large standard levels legible on the calibration axis without changing the readout", () => {
  for (const level of [7.354e11, 1.888e14, 7.53e14, -2.123e-9, 0, 6.75]) {
    const label = compactReading(level);
    expect(label.length).toBeLessThanOrEqual(10);
    expect(Number(label)).toBe(level);
  }
});
const initial: InstrumentView = { reading: 0, compare: null, cursor: null, window: null };
function plate(view = initial, large = false): InstrumentPage {
  const times = large ? [] : [0, 150, 450];
  const columns = large ? 24 : 12;
  const count = large ? 384 : 96;
  const grid: PlateValue[][] = Array.from({ length: times.length || 1 }, (_, t) =>
    Array.from({ length: count }, (_, i) => t === 1 && i === 0 ? "overflow" : i === 1 ? null : i + t));
  function stats(indices: number[]) {
    return grid.map(row => {
      const values = indices.map(i => row[i]);
      const measured = values.filter((v): v is number => typeof v === "number");
      const numeric = measured.length;
      const mean = numeric === indices.length ? measured.reduce((n,v) => n + v,0) / numeric : null;
      return { numeric, missing: values.filter(v => v === null).length,
        overflow: values.filter(v => v === "overflow").length, mean, sample_sd: mean !== null && numeric > 1
          ? Math.sqrt(measured.reduce((n, v) => n + (v - mean) ** 2,0) / (numeric - 1)) : null };
    });
  }
  const groups = view.groups && Object.fromEntries(Object.entries(view.groups).map(([id, group]) =>
    [id, { all: stats(group.wells), kept: group.omit.length ? stats(group.wells.filter(i => !group.omit.includes(i))) : undefined }]));
  const reference = view.reference_group;
  function subtract(scope: "all" | "kept") {
    const a = groups![reference === "2" ? "1" : "2"], b = groups![reference!];
    return (a[scope] ?? a.all).map(({ mean }, i) => {
      const other = (b[scope] ?? b.all)[i].mean;
      return mean === null || other === null ? null : mean - other;
    });
  }
  const difference = reference && groups ? { all: subtract("all"),
    kept: groups["1"].kept || groups["2"].kept ? subtract("kept") : undefined } : undefined;
  const cell = (i: number, t: number): PlateCell => {
    const v = grid[t][i];
    return { raw: typeof v === "number" ? v.toFixed(3) : v ?? "",
      value: typeof v === "number" ? v : null, state: v === null ? "missing" : v === "overflow" ? v : "value",
      row: 12 + (large ? Math.floor(i / columns) : t), column: large ? i % columns + 2 : i + 3 };
  };
  const readings = Array.from({ length: count }, (_, i) => ({
    sample: address(i, columns), timestamp: "", summary_row: null, spectrum_row: null,
    well_id: i % 12 === 0 && i < 24 && !large ? "STD10" : null, length: times.length,
    endpoint: large ? cell(i, 0) : undefined, reported_overview: null,
  }));
  const interval = view.interval && readings.map(({ sample }, i) => {
    const [lo, hi] = view.interval!;
    const start = cell(i, lo), end = cell(i, hi);
    const missing = i === 1 ? hi - lo + 1 : 0;
    const overflow = i === 0 ? 1 : 0;
    const area = missing || overflow ? null : times.slice(lo + 1, hi + 1).reduce((sum, t, j) =>
      sum + (t - times[lo + j]) * (i + lo + j + .5), 0);
    return {
      well: sample, start_s: times[lo], end_s: times[hi], rounds: hi - lo + 1, missing, overflow,
      start_reading: start.raw, end_reading: end.raw, start_line: start.row, end_line: end.row, source_column: start.column,
      change: start.value === null || end.value === null ? null : end.value - start.value,
      area_signal_s: area, time_mean: area === null ? null : area / (times[hi] - times[lo]),
    };
  });
  const detail = (i: number): ReadingDetail => ({
    ...readings[i], basis: null, calibration: [], reported: [], calculated: [],
    cells: grid.map((_, t) => cell(i, t)), points: times.map((x, t) => [x, cell(i, t).value, 12 + t]),
  });
  return {
    view, current: detail(view.reading), comparison: view.compare === null ? null : detail(view.compare),
    readings, sha256: "2".repeat(64), view_sha256: "3".repeat(64), reader: large ? "kaleido-endpoint/1" : "gen5-kinetic/1",
    members: { plate: { bytes: 4455, encoding: "utf-8", sha256: "6".repeat(64) } }, file_labels: { plate: "Signals.csv" },
    plate: { rows: large ? 16 : 8, columns, signal: large ? "Fluorescence" : "Absorbance", unit: null,
      settings: large ? { software: "Kaleido 3.0", excitation_nm: 485, emission_nm: 535, declared_rows: 24, declared_columns: 16 }
        : { software: "Gen5 3.0", wavelength_nm: 420, declared_reads: 61, declared_interval_seconds: 30 },
      times, grid, interval, groups, difference, limits: [0, count + times.length - 2 + Number(large)],
      warnings: [large ? "Check orientation." : "Measured timing differs."], orientation_warning: large },
  };
}
function open(large = false, sparkView?: InstrumentView) {
  const api = {
    choose: vi.fn().mockResolvedValue(sparkView ? spark(sparkView) : plate(initial, large)), drop: vi.fn(), showStudy: vi.fn(),
    findAssayImages: vi.fn(),
    session: vi.fn().mockResolvedValue({ binding: "current", project: null, runs: [] }),
    read: vi.fn<InstrumentApi["read"]>(async (_binding, _key, view) => {
      if (sparkView) return spark(view!);
      const result = plate(view!, large);
      return { ...result, readings: null, plate: { ...result.plate!, grid: null } };
    }),
    keep: vi.fn(), relink: vi.fn(), exportView: vi.fn(), grant: vi.fn(), verifyView: vi.fn(), saveStudyAs: vi.fn(),
    onCommand: () => () => {}, onCopy: () => () => {},
  } satisfies InstrumentApi;
  render(<InstrumentWorkspace api={api}/>);
  return api;
}

function spark(view: InstrumentView): InstrumentPage {
  const base = plate();
  const settings = [{ wavelength_nm: 600 }, { gain: 70, excitation_nm: 488, emission_nm: 530, direction: "TOP" }] as const;
  const cell = (n: number, i: number): PlateCell => {
    const source = { row: n * 100 + 1 + i, column: 2, time_ms: i * 111 };
    if (n === 2 && i === 0) return { ...source, state: "overflow", value: null, raw: "OVER" };
    return { ...source, state: "value", value: i * n, raw: String(i * n) };
  };
  const n = view.signal!;
  const readings = base.readings!.map(({sample}, i) => ({
    sample, timestamp: "", summary_row: null, spectrum_row: null, length: 0,
    reported_overview: null, endpoint: cell(n, i),
  }));
  const signalCell = (n: number, i: number) => ({ well: address(i, 12), ...cell(n, i) });
  const detail = (i: number): ReadingDetail => ({
    ...readings[i], cells: [readings[i].endpoint], points: [], reported: [], calculated: [], basis: null, calibration: [],
  });
  return {
    ...base, view, readings, current: detail(view.reading), comparison: view.compare === null ? null : detail(view.compare),
    reader: "spark-endpoint/1", plate: {
      ...base.plate!, times: [], warnings: [], signal: n === 1 ? "Absorbance" : "Fluorescence",
      settings: { software: "SparkControl V2.3", ...settings[n-1] },
      signals: settings.map((s, i) => ({ settings: s, current: signalCell(i+1, view.reading),
        comparison: view.compare === null ? null : signalCell(i+1, view.compare), missing: 0, overflow: i })),
      grid: [readings.map(({ endpoint: c }) => c.state === "overflow" ? "overflow" : c.value)],
      limits: n === 1 ? [0, 95] : [2, 190],
    },
  };
}

it("keeps the selected addresses and refreshes the map, plate table and source times together", async () => {
  const start = { ...initial, signal: 1, compare: 1 };
  const api = open(false, start);
  const select = await screen.findByRole("combobox", { name: "Plate signal" });
  const zero = () => screen.getByRole("grid").querySelector('[data-slot="0"]');
  expect(zero()).toHaveAccessibleName("A1, 0");
  expect(screen.queryByRole("slider")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /Signal 2, Gain 70.*A1 Overflow, A2 2/ }));
  await waitFor(() => expect(select).toHaveValue("2"));
  expect(api.read.mock.lastCall?.[2]).toEqual({ ...start, signal: 2 });
  expect(zero()).toHaveAttribute("data-state", "overflow");
  expect(screen.getByText("Line 201, column 2")).toBeVisible();
  expect(screen.getByText("Recorded at 0 ms in this signal")).toBeVisible();
  fireEvent.click(screen.getByText("Table"));
  const table = within(screen.getByRole("table", { name: "Plate readings" }));
  expect(table.getByText("Time (ms)")).toBeVisible();
  expect(table.getByText("Overflow")).toBeVisible();
  expect(table.getByText("201")).toBeVisible();
  fireEvent.change(select, { target: { value: "1" } });
  await waitFor(() => expect(select).toHaveValue("1"));
  expect(table.queryByText("Overflow")).toBeNull();
  expect(table.getByText("101")).toBeVisible();
});

it("rejects stale well values and optics after switching signals within one source", () => {
  const before = spark({ ...initial, signal: 1 }), after = spark({ ...initial, signal: 2 });
  const p = after.plate!;
  const stale = spark({ ...initial, signal: 1, reading: 7 }).plate!.signals![0];
  expect(() => plateView({ ...after, plate: { ...p, signals: [stale, p.signals![1]] } }, before)).toThrow(/signal/);
  for (const changed of [{ grid: null }, { grid: before.plate!.grid }, { settings: before.plate!.settings },
    { signals: undefined }, { signals: p.signals!.slice(0, 1) }]) {
    expect(() => plateView({ ...after, plate: { ...p, ...changed } }, before)).toThrow(/signal/);
  }
  for (const changed of [{ readings: before.readings }, { current: before.current }, { view: before.view }])
    expect(() => plateView({ ...after, ...changed }, before)).toThrow(/signal/);
});

it("distinguishes missing, overflow and zero and follows one clock while comparing or swapping", async () => {
  const api = open();
  const grid = await screen.findByRole("grid");
  expect(within(grid).getAllByRole("gridcell")).toHaveLength(96);
  const well = (i: number) => grid.querySelector<HTMLButtonElement>('[data-slot="' + i + '"]')!;
  expect(well(0)).toHaveAccessibleName("A1 STD10, 0");
  fireEvent.keyDown(well(0), { key: "ArrowRight" });
  expect(well(1)).toHaveFocus();
  expect(well(1)).toHaveAccessibleName("A2, Missing");
  const position = () => screen.getByLabelText("Recorded round").style.getPropertyValue("--range-progress");
  expect(position()).toBe("0%");
  fireEvent.click(screen.getByLabelText("Next round"));
  expect(position()).toBe("50%");
  const plot = screen.getByRole("slider", { name: "Elapsed time (s)" });
  expect(plot).toHaveAttribute("aria-valuetext", "150 s, Overflow");
  expect(well(0)).toHaveAttribute("data-state", "overflow");
  expect(api.read).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Compare B1 (same ID)"));
  await waitFor(() => expect(well(12)).toHaveAttribute("data-kind", "compare"));
  expect(plot).toHaveAttribute("aria-valuetext", "150 s, A1 Overflow, B1 13.000");
  fireEvent.click(well(12));
  await waitFor(() => expect(well(0)).toHaveAttribute("data-kind", "compare"));
  expect(api.read).toHaveBeenLastCalledWith("current", expect.anything(), { ...initial, reading: 12, compare: 0, cursor: 1 });
  expect(screen.getByText("13.000")).toBeVisible();
  fireEvent.click(well(0), { shiftKey: true });
  await waitFor(() => expect(well(0)).not.toHaveAttribute("data-kind"));
  fireEvent.click(screen.getByText("Table"));
  const table = screen.getByRole("table");
  fireEvent.click(within(table).getByText("450"));
  fireEvent.click(screen.getByRole("button", { name: "Plate" }));
  expect(screen.getByLabelText("Recorded round")).toHaveValue("2");
  expect(position()).toBe("100%");
  expect(screen.getByText("Line 14, column 15")).toBeVisible();
});

it("keeps an interval distinct from the cursor, follows gaps and ranks all wells", async () => {
  const api = open();
  await screen.findByRole("grid");
  fireEvent.click(screen.getByText("Interval"));
  expect(api.read).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Measure full run"));
  const summary = await screen.findByRole("table", { name: "Interval measurements" });
  expect(within(summary).getByText("2")).toBeVisible();
  expect(within(summary).getAllByText("—")).toHaveLength(2);
  expect(screen.getByText(/Intervals vary/)).toBeVisible();
  expect(api.read.mock.lastCall?.[2]).toEqual({ ...initial, interval: [0, 2] });
  fireEvent.click(screen.getByText(/A1 at 150 s/));
  await screen.findByText("Line 13, column 3");
  expect(api.read.mock.lastCall?.[2]).toEqual({ ...initial, cursor: 1, interval: [0, 2] });
  fireEvent.click(screen.getByText("Interval"));
  fireEvent.click(screen.getByText("All wells"));
  const table = await screen.findByRole("table", { name: "All wells in interval" });
  const ordered = () => Array.from(table.querySelectorAll("tbody button")).map(el => el.getAttribute("aria-label"));
  fireEvent.click(screen.getByLabelText("Sort by Time mean"));
  expect(ordered().slice(0, 2)).toEqual(["Inspect H12", "Inspect H11"]);
  expect(ordered().slice(-2)).toEqual(["Inspect A1", "Inspect A2"]);
  fireEvent.click(screen.getByLabelText("Sort by Time mean"));
  expect(ordered().slice(0, 2)).toEqual(["Inspect A3", "Inspect A4"]);
  expect(ordered().slice(-2)).toEqual(["Inspect A1", "Inspect A2"]);
  fireEvent.click(screen.getByLabelText("Inspect A3"));
  await screen.findByLabelText(/Inspect A3 at 450 s/);
  fireEvent.click(screen.getByLabelText("Inspect A4"), { shiftKey: true });
  const endpoint = await screen.findByLabelText(/Inspect A4 at 450 s/);
  fireEvent.click(endpoint);
  await screen.findByText("Line 14, column 6");
  expect(api.read.mock.lastCall?.[2]).toEqual({ reading: 3, compare: 2, interval: [0, 2], cursor: 2, window: null });
  fireEvent.click(screen.getByText("Interval"));
  fireEvent.change(screen.getByLabelText("Interval start"), { target: { value: "1" } });
  await screen.findByText("2 rounds in 300 s");
  expect(api.read.mock.lastCall?.[2]?.interval).toEqual([1, 2]);
  fireEvent.click(screen.getByLabelText("Clear interval"));
  await screen.findByText("Measure full run");
  expect(api.read.mock.lastCall?.[2]).toEqual({ reading: 3, compare: 2, cursor: 2, window: null });
});

it("rejects swapped, stale, missing or invented interval summaries", () => {
  const view: InstrumentView = { ...initial, interval: [0, 2] };
  const page = plate(view);
  const rows = page.plate!.interval!;
  expect(plateView(page).plate!.interval).toEqual(rows);
  const check = (patch: Partial<typeof rows[number]>) => {
    const interval = [{ ...rows[0], ...patch }, ...rows.slice(1)];
    expect(() => plateView({ ...page, plate: { ...page.plate!, interval } })).toThrow(/interval/);
  };
  for (const patch of [{ start_s: 150 }, { well: "A2" }, { start_line: 100 }, { end_reading: "2.1" },
    { source_column: 4 }, { change: NaN }, { change: null }, { overflow: 0 }, { area_signal_s: 0 }]) check(patch);
  expect(() => plateView({ ...page, view: initial })).toThrow(/interval/);
  expect(() => plateView({ ...page, view: { ...view, interval: [1, 2] } })).toThrow(/interval/);
  expect(() => plateView({ ...page, plate: { ...page.plate!, interval: undefined } })).toThrow(/interval/);
});

it("shows the conflicting metadata on an endpoint and never fabricates a time axis", async () => {
  open(true);
  const grid = await screen.findByRole("grid");
  expect(screen.queryByText("Interval")).toBeNull();
  expect(screen.getByText("Check orientation.")).toBeVisible();
  expect(screen.queryByRole("slider")).toBeNull();
  const last = grid.querySelector<HTMLButtonElement>('[data-slot="383"]')!;
  fireEvent.click(last);
  expect(await screen.findByText("Line 27, column 25")).toBeVisible();
  expect(last).toHaveAttribute("aria-current", "true");
  fireEvent.click(screen.getByText("Table"));
  expect(within(screen.getByRole("table")).getByText("P24")).toBeVisible();
  fireEvent.click(screen.getByText("Source"));
  expect(screen.getByText("Declared 24 × 16")).toBeVisible();
  expect(selectedWells(384, { ...initial, reading: 383, compare: 0 })).toEqual("P24 and A1");
});

it("reuses a grid only for this exact run and maps extreme scales consistently", () => {
  const page = plate();
  const next = { ...page, plate: { ...page.plate!, grid: null } };
  expect(plateView(next, page).plate?.grid).toBe(page.plate!.grid);
  expect(() => plateView({ ...next, sha256: "1".repeat(64) }, page)).toThrow(/verify the plate/);
  expect(() => plateView({ ...next, plate: { ...next.plate, grid: [[]] } }, page)).toThrow(/verify the plate/);
  expect(plateColor(0, [0, 1])).toBe("#e4f1ee");
  expect(plateColor(1, [0, 1])).toBe("#00636a");
  expect(plateColor(2, [2, 2])).toBe("#72aaac");
  expect(plateColor(0, [-Number.MAX_VALUE, Number.MAX_VALUE])).toBe("#72aaac");
});

it("creates two groups on the map, compares exclusions through time and returns to the source", async () => {
  const api = open();
  const grid = await screen.findByRole("grid");
  const well = (i: number) => grid.querySelector<HTMLButtonElement>('[data-slot="' + i + '"]')!;
  fireEvent.click(screen.getByText("Groups"));
  fireEvent.click(well(2));
  await screen.findByLabelText("Keep A3");
  fireEvent.click(well(26), { shiftKey: true });
  const check = await screen.findByLabelText("Keep C3");
  expect(screen.getByLabelText("Keep B3")).toBeChecked();
  expect(well(14)).toHaveAttribute("data-group", "1");
  expect(well(14)).toHaveAttribute("aria-pressed", "true");
  fireEvent.click(check);
  await waitFor(() => expect(well(26)).toHaveAttribute("data-omitted", "true"));
  const stats = within(screen.getByRole("table", { name: "Group 1 statistics" }));
  expect(stats.getByText("14")).toBeVisible();
  expect(stats.getByText("8")).toBeVisible();
  fireEvent.click(screen.getByLabelText("Next round"));
  expect(stats.getByText("9")).toBeVisible();
  expect(api.read).toHaveBeenCalledTimes(3);
  fireEvent.click(screen.getByLabelText("Group 2"));
  expect(screen.getByLabelText("Group 1")).toHaveTextContent("Group 1 (2/3)");
  expect(screen.getByLabelText("Group 1")).toHaveAccessibleDescription("2 of 3 wells kept");
  expect(well(14)).toHaveAttribute("aria-pressed", "false");
  fireEvent.click(well(26));
  expect(screen.getByRole("alert")).toHaveTextContent("Remove C3 from Group 1 first.");
  fireEvent.click(well(3));
  await screen.findByLabelText("Keep A4");
  expect(api.read).toHaveBeenLastCalledWith("current", expect.anything(), {
    ...initial, cursor: 1, groups: { "1": { wells: [2,14,26], omit: [26] }, "2": { wells: [3], omit: [] } },
  });
  fireEvent.click(screen.getByLabelText("Inspect A4"));
  expect(await screen.findByText("Line 13, column 6")).toBeVisible();
  expect(well(3)).toHaveAttribute("aria-current","true");
  fireEvent.click(screen.getByText("Groups"));
  expect(screen.getByLabelText("Keep A4")).toBeDisabled();
  fireEvent.click(screen.getByText("Clear group"));
  await waitFor(() => expect(well(3)).not.toHaveAttribute("data-group"));
  expect(well(2)).toHaveAttribute("data-group","1");
});

it("changes the reference, shows both scopes and clears the comparison with either group", async () => {
  const api = open();
  const grid = await screen.findByRole("grid");
  const pick = (i: number) => fireEvent.click(grid.querySelector('[data-slot="' + i + '"]')!);
  fireEvent.click(screen.getByText("Groups"));
  pick(0);
  await screen.findByLabelText("Keep A1");
  pick(4);
  fireEvent.click(await screen.findByLabelText("Keep A5"));
  await waitFor(() => expect(screen.getByLabelText("Keep A5")).not.toBeChecked());
  expect(screen.queryByLabelText("Group comparison")).toBeNull();
  fireEvent.click(screen.getByLabelText("Group 2"));
  pick(3);
  const choice = await screen.findByLabelText("Group comparison");
  const choose = (value: string) => fireEvent.change(choice, { target: { value } });
  choose("2");
  const table = await screen.findByRole("table", { name: "Difference between group means" });
  expect(within(table).getByTitle("Group 1 mean minus Group 2 mean")).toHaveTextContent("Difference");
  const plot = screen.getByRole("slider", { name: "Elapsed time (s)" });
  expect(plot).toHaveAttribute("aria-valuetext", "0 s, All -1, Kept -3");
  expect(within(table).getByText("-1")).toBeVisible();
  expect(within(table).getByText("-3")).toBeVisible();
  choose("1");
  expect(await within(table).findByTitle("Group 2 mean minus Group 1 mean")).toHaveTextContent("Difference");
  expect(plot).toHaveAttribute("aria-valuetext", "0 s, All 1, Kept 3");
  expect(within(table).getByText("1")).toBeVisible();
  expect(api.read.mock.lastCall?.[2]?.reference_group).toBe("1");
  fireEvent.click(screen.getByLabelText("Next round"));
  expect(screen.getByText(/Group 1 has 1 overflow/)).toBeVisible();
  expect(within(table).getAllByText("—")).toHaveLength(4);
  choose("");
  await screen.findByRole("table", { name: "Group 2 statistics" });
  expect(api.read.mock.lastCall?.[2]).not.toHaveProperty("reference_group");
  choose("2");
  await screen.findByRole("table", { name: "Difference between group means" });
  fireEvent.click(screen.getByText("Clear group"));
  await waitFor(() => expect(screen.queryByLabelText("Group comparison")).toBeNull());
  expect(api.read.mock.lastCall?.[2]).not.toHaveProperty("reference_group");
  expect(api.read.mock.lastCall?.[2]?.groups).toEqual({ "1": { wells: [0,4], omit: [4] } });
});

it("links a sign reversal to the omitted well at this round only", async () => {
  open();
  const grid = await screen.findByRole("grid");
  const pick = (i: number) => fireEvent.click(grid.querySelector('[data-slot="' + i + '"]')!);
  fireEvent.click(screen.getByText("Groups"));
  pick(0);
  await screen.findByLabelText("Keep A1");
  pick(8);
  fireEvent.click(await screen.findByLabelText("Keep A9"));
  await waitFor(() => expect(screen.getByLabelText("Keep A9")).not.toBeChecked());
  fireEvent.click(screen.getByLabelText("Group 2"));
  pick(3);
  fireEvent.change(await screen.findByLabelText("Group comparison"), { target: { value: "2" } });
  const link = await screen.findByRole("button", { name: "Show reading for A9" });
  expect(link.parentElement).toHaveTextContent("Leaving out A9 changes the sign at 0 s.");
  fireEvent.click(screen.getByLabelText("Group 1"));
  const original = screen.getByRole("button", { name: "Inspect A1" });
  expect(original).toHaveTextContent("STD10");
  expect(original).toHaveAccessibleDescription("Well ID STD10");
  fireEvent.click(screen.getByLabelText("Next round"));
  await waitFor(() => expect(screen.queryByText(/changes the sign/)).toBeNull());
  fireEvent.click(screen.getByLabelText("Next round"));
  fireEvent.click(await screen.findByRole("button", { name: "Show reading for A9" }));
  expect(await screen.findByText("Line 14, column 11")).toBeVisible();
});

it("checks difference scopes and gaps before reading a changed trace", () => {
  const view: InstrumentView = { ...initial, groups: {
    "1": { wells: [0, 2], omit: [0] }, "2": { wells: [4], omit: [] },
  }, reference_group: "2" };
  const page = plate(view);
  const good = { all: [-3, null, -3], kept: [-2, -2, -2] };
  expect(page.plate?.difference).toEqual(good);
  for (const difference of [undefined, { all: good.all }, { ...good, all: [-3, 0, -3] },
    { ...good, kept: [NaN, -2, -2] }, { ...good, all: [-3] }]) {
    expect(() => plateView({ ...page, plate: { ...page.plate!, difference } })).toThrow(/verify the difference/);
  }
  expect(() => plateView({ ...page, view: { ...view, reference_group: undefined } })).toThrow(/verify the difference/);
});

it("keeps incomplete rounds visible and never estimates a mean over the remainder", async () => {
  open();
  const grid = await screen.findByRole("grid");
  fireEvent.click(screen.getByText("Groups"));
  fireEvent.click(screen.getByText("Use A1"));
  await screen.findByLabelText("Keep A1");
  fireEvent.click(grid.querySelector('[data-slot="1"]')!);
  await screen.findByLabelText("Keep A2");
  fireEvent.click(screen.getByLabelText("Next round"));
  expect(screen.getByText(/1 missing, 1 overflow/)).toBeVisible();
  expect(within(screen.getByRole("table")).getAllByText("—")).toHaveLength(2);
});

it("refuses missing, mismatched or non-finite group rows before showing a plot", () => {
  const page = plate({ ...initial, groups: { "1": { wells: [0,12], omit: [0] } } });
  const source = page.plate!.groups!["1"]!;
  const wrong = (change: unknown) => ({ ...page, plate: { ...page.plate!, groups: { "1": change } } } as InstrumentPage);
  for (const changed of [undefined, { all: source.all }, { ...source, all: source.all.slice(0, 1) },
    ...[{ numeric: 1 }, { mean: NaN }, { sample_sd: -1 }].map(fields =>
      ({ ...source, all: [{ ...source.all[0], ...fields }, ...source.all.slice(1)] }))])
    expect(() => plateView(wrong(changed))).toThrow(/verify the well groups/);
});

it("offers a one-action common complete kinetic interval suggestion while preserving zoom window and manual controls (C-11)", async () => {
  const basePage = plate({ ...initial, window: [0, 2] });
  const suggestedPage: InstrumentPage = {
    ...basePage,
    plate: {
      ...basePage.plate!,
      times: [0, 60, 180, 300],
      complete_interval_suggestion: {
        status: "suggested",
        scope: "selected wells",
        well_indices: [0, 12],
        wells: ["A1", "B1"],
        well_count: 2,
        original_bounds: [0, 3],
        original_start_s: 0,
        original_end_s: 300,
        original_rounds: 4,
        suggested_interval: [0, 1],
        suggested_start_s: 0,
        suggested_end_s: 60,
        retained_rounds: 2,
        retained_duration_s: 60,
        truncated_rounds: 2,
        first_incomplete_frame: 2,
        first_incomplete_s: 180,
        trigger_wells: [{ well: "A1", index: 0, state: "overflow" }],
        excluded_incomplete_wells: [{ well: "A1", index: 0, overflow: 2, missing: 0, first_frame: 2, first_s: 180, first_state: "overflow" }],
        caveat: "Truncates later rounds where any selected well overflows or is missing. Raw points and the original time window stay unchanged; truncation does not imply unbiased recovery or invent a ceiling.",
      },
    },
  };
  const onRead = vi.fn();
  const { rerender } = render(
    <IntervalPanel
      page={suggestedPage}
      busy={false}
      onRead={onRead}
      inspect={vi.fn()}
      onTable={vi.fn()}
    />,
  );
  const btn = screen.getByRole("button", { name: "Use common complete interval (0–60 s)" });
  expect(screen.getByText(/2 later rounds truncated starting at 180 s due to A1 \(overflow\)/)).toBeVisible();
  expect(screen.getByText(/does not imply unbiased recovery or invent a ceiling/)).toBeVisible();
  fireEvent.click(btn);
  // Preserves original window [0, 2] while setting interval [0, 1]!
  expect(onRead).toHaveBeenCalledWith({ ...suggestedPage.view, interval: [0, 1] });

  // No-valid-interval state renders cleanly without fabricating a ceiling.
  const noValidPage: InstrumentPage = {
    ...suggestedPage,
    plate: {
      ...suggestedPage.plate!,
      complete_interval_suggestion: {
        ...suggestedPage.plate!.complete_interval_suggestion!,
        status: "no-valid-interval",
        suggested_interval: null,
        suggested_start_s: null,
        suggested_end_s: null,
        first_incomplete_frame: 1,
        first_incomplete_s: 60,
      },
    },
  };
  rerender(<IntervalPanel page={noValidPage} busy={false} onRead={onRead} inspect={vi.fn()} onTable={vi.fn()} />);
  expect(screen.getByRole("status")).toHaveTextContent(/No common complete kinetic interval/);
  // Manual interval selector stays usable.
  expect(screen.getByLabelText("Interval start")).toBeEnabled();
});

it("maps an endpoint block only after a valid assignment and confirms a gain change", async () => {
  const api = open(false, { ...initial, signal: 1 });
  api.read.mockImplementation(async (_b,_k,next) => {
    const page = spark(next!);
    const a = next!.assay!;
    const rows = a.wells.map(w => {
      const { sample, endpoint } = page.readings![w.index];
      const c = endpoint!;
      return { ...w, well: sample, raw: c.raw, state: c.state, source_line: c.row, source_column: c.column,
        time_ms: c.time_ms!, status: w.omit ? "excluded" as const : c.state === "value" ? "no fit" as const : c.state,
        response: c.value, predicted: null, estimate: null, residual: null, alternative: null };
    });
    page.plate!.assay = { ...a, rows, problem: "Assign at least three different standard levels.",
      fit: null, alternate: null, blanks: 0, blank_mean: null, blank_sd: null,
      standards: rows.filter(w => !w.omit).length, levels: 2, specimens: [],
      ...(rows.some(w => w.omit) ? { all: { problem: "Check standards.", fit: null, alternate: null,
        standards: rows.length, levels: 2, blanks: 0, blank_mean: null, blank_sd: null } } : {}) };
    return page;
  });
  fireEvent.click(await screen.findByText("Assay"));
  const grid = screen.getByRole("grid");
  fireEvent.click(grid.querySelector('[data-slot="13"]')!, { shiftKey: true });
  fireEvent.change(screen.getByLabelText("Role"), { target: { value: "standard" } });
  fireEvent.change(screen.getByLabelText("Name or code"), { target: { value: "Series 1" } });
  const level = screen.getByLabelText(/Known level/);
  fireEvent.change(level, { target: { value: "1e-" } });
  fireEvent.click(screen.getByText("Assign wells"));
  expect(screen.getByRole("alert")).toHaveTextContent(/positive/);
  expect(level).toHaveValue("1e-");
  expect(api.read).not.toHaveBeenCalled();
  fireEvent.change(level, { target: { value: "0.01 2e-2" } });
  fireEvent.click(screen.getByText("Assign wells"));
  await screen.findByText("4 assigned");
  expect(api.read.mock.lastCall?.[2]?.assay?.wells.map(w => [w.index,w.level])).toEqual([
    [0,"0.01"],[1,"2e-2"],[12,"0.01"],[13,"2e-2"],
  ]);
  expect(grid.querySelectorAll("[data-assigned=standard]")).toHaveLength(4);
  fireEvent.click(screen.getByText("Results"));
  fireEvent.click(screen.getByLabelText("Keep B2"));
  await screen.findByText("excluded");
  expect(screen.getByLabelText("Keep B2")).not.toBeChecked();
  const signal = screen.getByLabelText("Plate signal");
  fireEvent.change(signal, { target: { value: "2" } });
  expect(signal).toHaveValue("1");
  expect(api.read).toHaveBeenCalledTimes(2);
  fireEvent.click(screen.getByText("Recalculate"));
  await waitFor(() => expect(signal).toHaveValue("2"));
  expect(api.read.mock.lastCall?.[2]?.assay?.signal).toBe(2);
  expect(screen.getByLabelText("Keep B2")).not.toBeChecked();
  const page = await api.read.mock.results.at(-1)!.value as InstrumentPage;
  const result = page.plate!.assay!;
  for (const change of [{ signal: 1 }, { weighting: "level" as const }, { rows: result.rows.slice(1) },
    { rows: result.rows.map(r => ({ ...r, raw: "5" })) }, { rows: result.rows.map(r => ({ ...r, estimate: 10 })) }])
    expect(() => plateView({ ...page, plate: { ...page.plate!, assay: { ...result, ...change } } })).toThrow(/assay/);
});

it("rejects duplicate, formula-like, or out-of-plate pasted assignments before any read", async () => {
  const api = open(false, { ...initial, signal: 1 });
  fireEvent.click(await screen.findByText("Assay"));
  fireEvent.click(screen.getByText("Paste layout"));
  for (const value of ["A1,blank,PBS,,0\nA1,specimen,S1,,0", "A1,blank,=x,,0", "P24,blank,PBS,,0",
    "A1,standard,Cal,1,0\nA2,standard,Cal,1.00000000000000001,0"]) {
    fireEvent.change(screen.getByLabelText("Layout rows"), { target: { value } });
    fireEvent.click(screen.getByText("Apply layout"));
    expect(screen.getByRole("alert")).toBeVisible();
    expect(api.read).not.toHaveBeenCalled();
  }
});

it("looks up the selected specimen against a saved layout without repinning the cursor or using unsaved changes", async () => {
  const api = open(false, { ...initial, signal: 1 });
  api.read.mockImplementation(async (_binding, _key, next) => {
    const page = spark(next!);
    const assay = next!.assay!;
    const rows = assay.wells.map(w => {
      const { sample, endpoint } = page.readings![w.index], cell = endpoint!;
      return { ...w, well: sample, raw: cell.raw, state: cell.state, source_line: cell.row, source_column: cell.column,
        time_ms: cell.time_ms!, status: "no fit" as const, response: cell.value, predicted: null,
        estimate: null, residual: null, alternative: null };
    });
    page.plate!.assay = { ...assay, rows, problem: "Assign standards.", fit: null, alternate: null,
      blanks: 0, blank_mean: null, blank_sd: null, standards: 0, levels: 0,
      specimens: [{ name: "Check 4", wells: ["A1", "A2"], kept: 2, in_range: 0, mean_response: 0.5,
        sd_response: Math.SQRT1_2, mean: null, sample_sd: null }] };
    return page;
  });
  const hash = "9".repeat(64);
  api.keep.mockImplementation(async (_binding, key, view) => ({ binding: "updated", runs: [
    { ...spark(view), ...key, view_sha256: hash, revision: 1, linked: true, count: 96 },
  ], project: { title: "Study", project_id: "abc", saved: true } }));
  fireEvent.click(await screen.findByText("Assay"));
  fireEvent.click(screen.getByText("Paste layout"));
  fireEvent.change(screen.getByLabelText("Layout rows"), { target: { value:
    "A1,specimen,Check 4,,0\nA2,specimen,Check 4,,0" } });
  fireEvent.click(screen.getByText("Apply layout"));
  await screen.findByText(/Save this assay to look up images/);
  expect(screen.queryByText(/Find images in study/)).toBeNull();
  fireEvent.click(screen.getByText("Keep in study"));
  await screen.findByText(/Find images in study.*A1/);
  fireEvent.click(screen.getByText("Results"));
  fireEvent.click(screen.getByLabelText("Inspect A2"));
  fireEvent.click(await screen.findByText(/Find images in study.*A2/));
  await waitFor(() => expect(api.findAssayImages).toHaveBeenCalledExactlyOnceWith(
    "updated", { sha256: "2".repeat(64), revision: 1 }, hash, 1));
  expect(api.keep).toHaveBeenCalledOnce();
  expect(api.grant).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText("Level unit"), { target: { value: "nM" } });
  await screen.findByText(/Save this assay to look up images/);
  expect(screen.queryByText(/Find images in study/)).toBeNull();
});
