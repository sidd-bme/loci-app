import type { InstrumentPage, ReadingDetail } from "../../shared/instrument";
import { traceSegments, type TracePoint } from "./trace-samples";
import type { PointRange } from "./trace-view";

type Pairs = NonNullable<InstrumentPage["trace_difference"]>;

// Validate the link while accepting a page, never on each pointer move.
// The worker subtracts original decimal tokens. Rounded plotting coordinates
// and binary64 differences are not interchangeable with the source values.
export function checkTraceDifference(page: InstrumentPage) {
  const { current, comparison, view, trace_difference: pairs } = page;
  if (!pairs) return page;
  const fail = () => { throw new Error("Could not verify the paired readings. Reopen the run."); };
  if (!comparison || view.compare === null || view.compare === view.reading || page.plate || page.rdes?.rdml ||
      pairs.length !== current.points.length || !pairs.length) return fail();
  if (page.rdes ? page.reader !== "rdes-v1/1" || !view.trace ||
      current.reaction?.dye !== comparison.reaction?.dye || current.reaction?.target !== comparison.reaction?.target
    : page.reader !== "nanodrop-one/1" || current.basis !== "10 mm absorbance as exported" || current.basis !== comparison.basis)
    return fail();
  for (const row of [current, comparison]) {
    if (row.points.length !== row.raw_values?.length || row.length !== row.points.length) return fail();
    for (const [i, [x, y, source]] of row.points.entries()) {
      const token = row.raw_values[i];
      if (!Number.isFinite(x) || (i && x <= row.points[i - 1][0]) || !Number.isSafeInteger(source) || source < 1 ||
          (y === null ? token !== "" : !Number.isFinite(y) || typeof token !== "string" || token.length > 128 ||
            !/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(token) || Number(token) !== y)) return fail();
    }
  }
  let next = 0;
  for (const [i, [j, delta]] of pairs.entries()) {
    const [x, y] = current.points[i];
    while (next < comparison.points.length && comparison.points[next][0] < x) next++;
    if (j !== (comparison.points[next]?.[0] === x ? next : null)) return fail();
    if (j === null || y === null || comparison.points[j][1] === null) {
      if (delta !== null) return fail();
    } else if (typeof delta !== "string" || delta.length > 800 ||
        !/^-?(?:0|[1-9]\d*)(?:\.\d*[1-9])?$/.test(delta) || delta === "-0") return fail();
  }
  return page;
}

export function readingText(row: ReadingDetail, i: number) {
  if (row.points[i][1] === null) return "Missing";
  return row.raw_values?.[i] ?? String(row.points[i][1]);
}

export function direction(page: InstrumentPage) {
  const { current, comparison, view } = page;
  return current.well_id && current.well_id !== comparison?.well_id
    ? current.well_id + " − " + comparison!.well_id
    : "#" + (view.reading + 1) + " − #" + (view.compare! + 1);
}

export function differenceText([j, delta]: Pairs[number]) {
  if (j === null) return "Absent";
  if (delta === null) return "Missing";
  return delta.startsWith("-") ? "−" + delta.slice(1) : delta === "0" ? delta : "+" + delta;
}

export function coordinateText(page: InstrumentPage, index: number) {
  if (!page.rdes) return page.current.points[index][0] + " nm";
  const x = page.rdes.raw_axis[index];
  return page.view.trace === "amplification" ? "Cycle " + x : x + " °C";
}

// Canonical plain decimals (no exponent, padded integer or trailing fraction
// zero). Order by sign, integer digits and then lexical magnitude. This also
// distinguishes adjacent exact values with the same plotting projection.
function less(a: string, b: string) {
  const negative = a.startsWith("-");
  if (negative !== b.startsWith("-")) return negative;
  const digits = (s: string) => s.includes(".") ? s.indexOf(".") : s.length;
  if (digits(a) !== digits(b)) return negative ? digits(a) > digits(b) : digits(a) < digits(b);
  return negative ? a > b : a < b;
}

export function visibleDifference(pairs: Pairs, range: PointRange | null) {
  const [first, last] = range ?? [0, pairs.length - 1];
  let minimum: number | null = null, maximum: number | null = null;
  let paired = 0, absent = 0, missing = 0;
  for (let i = first; i <= last; i++) {
    const [j, value] = pairs[i];
    if (j === null) absent++;
    else if (value === null) missing++;
    else {
      paired++;
      if (minimum === null || less(value, pairs[minimum][1]!)) minimum = i;
      if (maximum === null || less(pairs[maximum][1]!, value)) maximum = i;
    }
  }
  return { first, last, minimum, maximum, paired, absent, missing };
}

// Isolated marks avoid joining across a gap on either grid. Only this drawing
// is thinned. Position, readout, extrema and export use all recorded samples.
export function differenceStrip(primary: readonly TracePoint[], pairs: Pairs, range: PointRange | null,
  projectX: (x: number) => number, width: number, height: number) {
  const [first, last] = range ?? [0, pairs.length - 1];
  let peak = 0;
  const points: TracePoint[] = [];
  for (let i = first; i <= last; i++) {
    const text = pairs[i][1];
    const y = text === null ? null : Number(text);
    if (y !== null) {
      if (!Number.isFinite(y) || (y === 0 && text !== "0")) return null;
      peak = Math.max(peak, Math.abs(y));
    }
    points.push([primary[i][0], y, null]);
  }
  const groups = first === last ? (points[0][1] === null ? [] : [[0]]) :
    traceSegments(points, points[0][0], points[points.length - 1][0], Math.floor(width));
  const projectY = (y: number) => height / 2 * (1 - (peak ? y / peak : 0));
  let path = "";
  for (const group of groups) for (const i of group) {
    const [x, value] = points[i];
    path += "M" + projectX(x).toFixed(2) + "," + projectY(value!).toFixed(2) + "h.01";
  }
  return { path, peak, projectY };
}

export function differenceTsv(page: InstrumentPage) {
  const { current, comparison, view, trace_difference: pairs } = page;
  if (!pairs || !comparison) throw new Error("Choose a pair of readings.");
  const [start, end] = view.window ?? [0, pairs.length - 1];
  const axis = page.rdes ? (view.trace === "amplification" ? "cycle" : "temperature_c") : "wavelength_nm";
  const signal = page.rdes ? "fluorescence_unit_unspecified" : "absorbance_10mm";
  const rows = [["run_sha256", "reading", "comparison", axis, "selected_" + signal, "comparison_" + signal,
    "selected_minus_comparison", "selected_state", "comparison_state", "selected_line", "comparison_line", "source_column"].join("\t")];
  for (let i = start; i <= end; i++) {
    const [j, delta] = pairs[i];
    const [x, , loc] = current.points[i];
    const a = current.raw_values![i], b = j === null ? "" : comparison.raw_values![j];
    rows.push([page.sha256, view.reading + 1, view.compare! + 1, page.rdes?.raw_axis[i] ?? x, a, b, delta,
      a ? "measured" : "missing", j === null ? "absent" : b ? "measured" : "missing",
      current.reaction?.row ?? loc, comparison.reaction?.row ?? (j === null ? "" : comparison.points[j][2]),
      page.rdes ? loc : 2].join("\t"));
  }
  return rows.join("\n");
}
