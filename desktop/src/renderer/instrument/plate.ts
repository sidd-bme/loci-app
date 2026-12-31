import { validAssay } from "./assay";
import { address, groupIds, type InstrumentPage, type InstrumentPlate, type InstrumentView, type PlateCell, type PlateValue, type Reading, type WellSummary } from "../../shared/instrument";

export function wellLabel(row: Reading) {
  return row.well_id ? row.sample + "  " + row.well_id : row.sample;
}

export function atWell(view: InstrumentView, reading: number): InstrumentView {
  return { ...view, reading, compare: view.compare === reading ? view.reading : view.compare };
}

function completeSeries(series: WellSummary[] | undefined, indices: number[], grid: PlateValue[][]) {
  if (!indices.length || !series || series.length !== grid.length) return false;
  return series.every((item, round) => {
    let numeric = 0, missing = 0, overflow = 0;
    for (const index of indices) {
      const v = grid[round][index];
      if (v === null) missing++;
      else if (v === "overflow") overflow++;
      else if (Number.isFinite(v)) numeric++;
      else return false;
    }
    const complete = numeric === indices.length;
    return item && item.numeric === numeric && item.missing === missing && item.overflow === overflow &&
      (complete ? Number.isFinite(item.mean) : item.mean === null) &&
      (complete && numeric > 1 ? item.sample_sd !== null && item.sample_sd >= 0 && Number.isFinite(item.sample_sd)
        : item.sample_sd === null);
  });
}

function validDifference(view: InstrumentView, plate: InstrumentPlate, frames: number) {
  const { difference, groups } = plate;
  if (view.reference_group === undefined) return difference === undefined;
  const first = groups?.["1"], second = groups?.["2"];
  if (!first || !second || !difference || !groupIds.includes(view.reference_group)) return false;
  for (const scope of ["all", "kept"] as const) {
    const values = difference[scope];
    if (!first[scope] && !second[scope]) return values === undefined;
    const left = first[scope] ?? first.all, right = second[scope] ?? second.all;
    if (!Array.isArray(values) || values.length !== frames ||
        !left.every((row, i) => row.mean === null || right[i].mean === null
          ? values[i] === null : Number.isFinite(values[i]))) return false;
  }
  return true;
}

function sameCell(a?: PlateCell | null, b?: PlateCell | null) {
  return a && b ? a.value === b.value && a.state === b.state && a.raw === b.raw &&
    a.row === b.row && a.column === b.column && a.time_ms === b.time_ms : !a && !b;
}

/** Never fill an endpoint block from another signal's index, even within one source hash. */
function validSignal(page: InstrumentPage, plate: InstrumentPlate) {
  const { signals, settings } = plate;
  const n = page.view.signal;
  if (page.reader !== "spark-endpoint/1") return !signals && n === undefined;
  if (!n || !Number.isInteger(n) || !signals || signals.length > 32 || !signals[n - 1] ||
      plate.times.length || plate.rows !== 8 || plate.columns !== 12 || !plate.grid?.[0] ||
      !page.readings || page.readings.length !== 96) return false;
  const active = signals[n - 1], values = plate.grid[0], optics = active.settings;
  if ("gain" in optics
    ? plate.signal !== "Fluorescence" || settings.gain !== optics.gain || settings.direction !== optics.direction ||
      settings.excitation_nm !== optics.excitation_nm || settings.emission_nm !== optics.emission_nm
    : plate.signal !== "Absorbance" || settings.wavelength_nm !== optics.wavelength_nm) return false;
  if (active.overflow !== values.filter(v => v === "overflow").length ||
      active.missing !== values.filter(v => v === null).length) return false;
  const { reading, compare } = page.view;
  const selected = address(reading, 12), paired = compare === null ? undefined : address(compare, 12);
  if (page.current.sample !== selected || page.comparison?.sample !== paired ||
      signals.some(s => s.current?.well !== selected || s.comparison?.well !== paired)) return false;
  return sameCell(active.current, page.current.cells?.[0]) && sameCell(active.current, page.readings[reading]?.endpoint) &&
    sameCell(active.comparison, page.comparison?.cells?.[0]) &&
    sameCell(active.comparison, compare === null ? null : page.readings[compare]?.endpoint) &&
    page.readings.every(({ endpoint: c, sample }, i) => c && sample === address(i, 12) &&
      Number.isSafeInteger(c.time_ms) && values[i] === (c.state === "overflow" ? "overflow" : c.value));
}

function validInterval(page: InstrumentPage, plate: InstrumentPlate, grid: PlateValue[][]) {
  const { view } = page;
  const rows = plate.interval;
  if (view.interval === undefined) return rows === undefined;
  if (!Array.isArray(view.interval) || view.interval.length !== 2 || !Array.isArray(rows) ||
      page.reader !== "gen5-kinetic/1" || rows.length !== plate.rows * plate.columns) return false;
  const [lo, hi] = view.interval;
  if (!Number.isInteger(lo) || !Number.isInteger(hi) || lo < 0 || hi >= plate.times.length || lo >= hi) return false;
  const source = page.current.cells!;
  const columns = new Set<number>();
  return rows.every((row, i) => {
    if (!row || row.well !== address(i, plate.columns) || row.rounds !== hi - lo + 1 ||
        row.start_s !== plate.times[lo] || row.end_s !== plate.times[hi] ||
        row.start_line !== source[lo].row || row.end_line !== source[hi].row ||
        !Number.isInteger(row.source_column) || row.source_column < 3 || row.source_column > rows.length + 2 ||
        columns.has(row.source_column)) return false;
    columns.add(row.source_column);
    const selected = i === view.reading ? source : i === view.compare ? page.comparison?.cells : null;
    if (selected && (row.source_column !== selected[lo].column || row.source_column !== selected[hi].column ||
        row.start_reading !== selected[lo].raw || row.end_reading !== selected[hi].raw)) return false;
    let missing = 0, overflow = 0;
    for (let j = lo; j <= hi; j++) {
      if (grid[j][i] === null) missing++;
      else if (grid[j][i] === "overflow") overflow++;
      else if (!Number.isFinite(grid[j][i])) return false;
    }
    const ends = Number.isFinite(grid[lo][i]) && Number.isFinite(grid[hi][i]);
    return missing === row.missing && overflow === row.overflow &&
      (ends ? Number.isFinite(row.change) : row.change === null) &&
      (missing || overflow ? row.time_mean === null && row.area_signal_s === null
        : Number.isFinite(row.time_mean) && Number.isFinite(row.area_signal_s));
  });
}

export function plateView(page: InstrumentPage, previous?: InstrumentPage) {
  if (!page.plate && !previous?.plate) return page;
  const plate = page.plate;
  if (plate && !validSignal(page, plate)) throw new Error("Could not verify the selected signal. Reopen the plate.");
  const grid = plate?.grid ?? (previous?.sha256 === page.sha256 ? previous.plate?.grid : null);
  if (!plate || !grid || grid.length !== (plate.times.length || 1) ||
    grid.some(row => row.length !== plate.rows * plate.columns) ||
    page.current.cells?.length !== grid.length || (page.comparison && page.comparison.cells?.length !== grid.length))
    throw new Error("Could not verify the plate. Reopen the original file.");
  for (const id of groupIds) {
    const group = page.view.groups?.[id], series = plate.groups?.[id];
    if (!group && !series) continue;
    if (!group || !series || !completeSeries(series.all, group.wells, grid) ||
        (group.omit.length ? !completeSeries(series.kept, group.wells.filter(i => !group.omit.includes(i)), grid)
          : series.kept !== undefined))
      throw new Error("Could not verify the well groups against the plate. Reopen the original file.");
  }
  if (!validAssay(page, grid))
    throw new Error("Could not verify the assay against the endpoint readings. Reopen the plate.");
  if (!validInterval(page, plate, grid))
    throw new Error("Could not verify the interval against the original rounds. Reopen the plate.");
  if (!validDifference(page.view, plate, grid.length))
    throw new Error("Could not verify the difference between groups. Reopen the original file.");
  return { ...page, plate: { ...plate, grid } };
}

export function channel(plate: InstrumentPlate) {
  const { wavelength_nm: wl, excitation_nm: ex, emission_nm: em } = plate.settings;
  if (wl) return wl + " nm";
  if (ex && em) return "Ex " + ex + " nm, Em " + em + " nm";
  return "";
}

export function measured(value: PlateValue) {
  return value === null ? "Missing" : value === "overflow" ? "Overflow" : String(value);
}

export function cellText(cell: PlateCell) {
  return cell.state === "value" ? cell.raw : cell.state === "overflow" ? "Overflow" : "Missing";
}

// Match the linear interpolation and ties-to-even rounding of plate_figure.py.
function component(v: number) {
  return Math.round(v) - (v % 2 === .5 ? 1 : 0);
}
export function plateColor(value: number, [low, high]: [number, number]) {
  const span = high - low;
  const t = low === high ? .5 : Number.isFinite(span) ? (value - low) / span
    : (value / 2 - low / 2) / (high / 2 - low / 2);
  return "#" + [228 - 228 * t, 241 - 142 * t, 238 - 132 * t]
    .map(x => component(x).toString(16).padStart(2, "0")).join("");
}
