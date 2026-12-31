import { Slider } from "./Slider";
import { useEffect, useState } from "react";
import type { DisplayHistogram, DisplayPlane, HistogramRecord, SourceHistogram } from "../shared/display-inspector-api";
import type { ResearchDesktopApi, ResearchSource } from "../shared/research-contracts";
import "./DisplayHistogram.css";

export type { HistogramRecord, SourceHistogram } from "../shared/display-inspector-api";

export function checkedHistogram(value: unknown, source: ResearchSource, t: number, z: number, c = 0): SourceHistogram {
  const data = value as SourceHistogram | null;
  if (!data || data.source_id !== source.id || data.source_sha256 !== source.sha256 ||
    !data.sample || data.sample.viewport_dependent !== false || data.sample.t !== t || data.sample.z !== z ||
    (["RGB", "RGBA"].includes(source.metadata.sample_semantics ?? "") && data.sample.c !== c) ||
    !["deterministic-native-pyramid-level", "deterministic-nearest-whole-source"].includes(data.sample.kind) ||
    !Array.isArray(data.sample.shape) || data.sample.shape.length !== 2 ||
    !data.sample.shape.every((size) => Number.isSafeInteger(size) && size > 0) ||
    !Number.isSafeInteger(data.sample.sample_count_per_component) || data.sample.sample_count_per_component < 1 ||
    data.sample.sample_count_per_component > 4 * 1024 ** 2 ||
    data.sample.shape[0] * data.sample.shape[1] !== data.sample.sample_count_per_component ||
    !Number.isInteger(data.sample.level) || data.sample.level < 0 ||
    !Array.isArray(data.histograms) || !data.histograms.length || data.histograms.length > 16 ||
    new Set(data.histograms.map((item) => item?.component)).size !== data.histograms.length ||
    data.histograms.some((item) => !item || !Number.isInteger(item.component) || item.component < 0 ||
      typeof item.label !== "string" || typeof item.units !== "string" ||
      !Array.isArray(item.bin_range) || item.bin_range.length !== 2 || !item.bin_range.every(Number.isFinite) ||
      item.bin_range[0] >= item.bin_range[1] || !Number.isFinite(item.bin_range[1] - item.bin_range[0]) || ![item.min, item.max, item.percentile_1, item.percentile_99].every(Number.isFinite) ||
      item.min > item.max || item.percentile_1 < item.min || item.percentile_99 > item.max || item.percentile_1 > item.percentile_99 ||
      item.sample_count !== data.sample.sample_count_per_component ||
      !Number.isSafeInteger(item.sample_count) || item.sample_count < 1 || item.sample_count > 4 * 1024 ** 2 ||
      !Array.isArray(item.counts) || item.counts.length < 2 || item.counts.length > 256 ||
      item.counts.some((count) => !Number.isSafeInteger(count) || count < 0) ||
      item.counts.reduce((total, count) => total + count, 0) !== item.sample_count)) {
    throw new Error("Histogram does not match the selected source plane.");
  }
  return data;
}

/** Only the workspace reads the native plane. The detached inspector receives
 * validated counts and can request them only for the current display target. */
export function usePlaneHistogram(api: Pick<ResearchDesktopApi, "execute"> | undefined, source: ResearchSource | null,
  { t, z, c }: DisplayPlane, requested: boolean, ready = true): DisplayHistogram {
  const [data, setData] = useState<DisplayHistogram>(null);
  const rgb = ["RGB", "RGBA"].includes(source?.metadata.sample_semantics ?? "");
  const component = rgb ? c : undefined;
  const current = data && data !== "unavailable" && source &&
    data.source_id === source.id && data.source_sha256 === source.sha256 &&
    data.sample.t === t && data.sample.z === z && (!rgb || data.sample.c === c) ? data : null;
  useEffect(() => {
    if (!requested || !api || !source) { setData(null); return; }
    // A tone edit repaints the same native samples. Preserve them while
    // dragging, but never start a read for an unseen replacement plane.
    if (current) return;
    setData(null);
    if (!ready) return;
    let active = true;
    const read = async () => {
      try {
        const output = await api.execute("viewer_histogram", { source_id: source.id, t, z,
          ...(component !== undefined ? { c: component } : {}), bins: 256 });
        if (active) setData(checkedHistogram(output, source, t, z, component));
      } catch {
        if (active) setData("unavailable");
      }
    };
    // Skip intermediate planes during scrubbing.
    const timer = window.setTimeout(read, 100);
    return () => { active = false; window.clearTimeout(timer); };
  }, [api, requested, ready, source?.id, source?.sha256, t, z, component, current]);
  if (!requested || !source) return null;
  return data === "unavailable" && ready ? data : current;
}

const numberLabel = (value: number) => value.toLocaleString(undefined, { maximumSignificantDigits: 5 });

/** When integer codes are narrower than the requested bin grid, some
 * buckets cannot contain a value. Skip those buckets, not real zero counts. */
function histogramSeries(record: HistogramRecord, low: number, high: number) {
  const [start, end] = record.bin_range;
  const n = record.counts.length;
  const span = end - start;
  const points: [number, number][] = [];
  let outside = 0;
  if (/^u?int\d+$/.test(record.dtype) && Number.isSafeInteger(start) &&
      Number.isSafeInteger(end) && span < n) {
    for (let offset = 0; offset <= span; offset++) {
      const code = start + offset;
      const count = record.counts[Math.min(n - 1, Math.floor(offset * n / span))];
      points.push([code, count]);
      if (code < low || code > high) outside += count;
    }
    if (points.reduce((sum, [, count]) => sum + count, 0) === record.sample_count)
      return { points, outside, exact: true };
    points.length = 0;
    outside = 0;
  }
  // Count only whole bins beyond the range. The final bin includes its right endpoint.
  let exact = true;
  record.counts.forEach((count, index) => {
    const a = start + span * index / n;
    const b = start + span * (index + 1) / n;
    points.push([a + (b - a) / 2, count]);
    if ((index === n - 1 ? end < low : b <= low) || a > high) outside += count;
    else if (count && ((a < low && record.min < low) || (b > high && record.max > high))) exact = false;
  });
  return { points, outside, exact };
}

export function outsidePercent(outside: number, total: number) {
  const pct = total ? 100 * outside / total : 0;
  return pct > 0 && pct < 0.01 ? "<0.01%" : `${Number(pct.toFixed(2))}%`;
}

/** Counts are native samples; the overlaid range changes display only. */
export function histogramBounds(records: HistogramRecord[], low: number, high: number) {
  return {
    start: Math.min(low, ...records.map((record) => record.bin_range[0])),
    end: Math.max(high, ...records.map((record) => record.bin_range[1])),
  };
}

export function HistogramPlot({ records, low, high, colors = ["#91bdb5"], label, onRange, showSliders = true, showOutside = true, fitSample = false }: {
  showSliders?: boolean;
  showOutside?: boolean;
  fitSample?: boolean;
  records: HistogramRecord[]; low: number; high: number; colors?: string[]; label: string;
  onRange: (low: number, high: number) => void;
}) {
  const [logCounts, setLogCounts] = useState(true);
  const { start, end } = histogramBounds(records, low, high);
  const extent = end - start;
  const x = (value: number) => 256 * (value - start) / extent;
  const scale = (count: number) => logCounts ? Math.log1p(count) : count;
  const peak = Math.max(1, ...records.flatMap((record) => record.counts.map(scale)));
  const percentileLow = Math.min(...records.map((record) => record.percentile_1));
  const percentileHigh = Math.max(...records.map((record) => record.percentile_99));
  const series = records.map(record => histogramSeries(record, low, high));
  const clipped = series.reduce((sum, item) => sum + item.outside, 0);
  const exact = series.every(item => item.exact);
  const minimum = Math.min(...records.map(record => record.min));
  const uniform = records.every(record => record.min === record.max);
  const flatTrim = records.every(record => record.percentile_1 === record.percentile_99);
  const maximum = Math.max(...records.map(record => record.max));
  const total = records.reduce((count, record) => count + record.sample_count, 0);
  return <div className="display-histogram">
    <svg viewBox="0 0 256 80" preserveAspectRatio="none" role="img" aria-label={`${label} histogram`}>
      <title>{label}: {total.toLocaleString()} sampled values, range {numberLabel(start)} to {numberLabel(end)}</title>
      <rect x={0} y={0} width={Math.max(0, x(low))} height={80} className="histogram-clipped" />
      <rect x={x(high)} y={0} width={Math.max(0, 256 - x(high))} height={80} className="histogram-clipped" />
      {records.map((record, recordIndex) => <path key={record.component} fill="none" stroke={colors[recordIndex % colors.length]} strokeWidth="1.2"
        d={series[recordIndex].points.map(([value, count], index) => `${index ? "L" : "M"}${x(value)},${77 - scale(count) / peak * 72}`).join(" ")} />)}
      <line x1={x(low)} x2={x(low)} y1={0} y2={80} className="histogram-window" />
      <line x1={x(high)} x2={x(high)} y1={0} y2={80} className="histogram-window" />
    </svg>
    <div className="histogram-axis"><span>{numberLabel(start)}</span><span>{numberLabel(end)}</span></div>
    {showSliders && <><label className="histogram-range">Black point<Slider aria-label={`${label} black point`} min={start} max={end} step="any" value={low}
      onChange={(event) => { const next = Number(event.target.value); if (next < high) onRange(next, high); }} /></label>
    <label className="histogram-range">White point<Slider aria-label={`${label} white point`} min={start} max={end} step="any" value={high}
      onChange={(event) => { const next = Number(event.target.value); if (next > low) onRange(low, next); }} /></label></>}
    <div className="histogram-actions">
      {fitSample && <button type="button" disabled={uniform || minimum >= maximum || (minimum === low && maximum === high)}
        title="Use the lowest and highest sampled RGB values" onClick={() => onRange(minimum, maximum)}>Fit sample</button>}
      <button type="button" disabled={uniform || flatTrim || percentileHigh <= percentileLow}
      title="Set the display range to the sampled 1st–99th percentiles. Values outside it will clip in rendered figures."
      onClick={() => onRange(percentileLow, percentileHigh)}>Trim 1–99%</button>
      <label><input type="checkbox" checked={logCounts} onChange={(event) => setLogCounts(event.target.checked)} />Log counts</label></div>
    {(!showSliders || (showOutside && (clipped > 0 || !exact))) && <small className="histogram-coverage"
      title={showOutside ? "Counts use sampled values before display adjustments. Partial bins are excluded." : undefined}>
      {showOutside && (clipped ? `${exact ? "" : "At least "}${outsidePercent(clipped, total)} of sampled ${records.length > 1 ? "RGB values" : "values"} outside range`
        : exact ? "All sampled values in range" : "Range cuts through a populated bin")}
    </small>}
  </div>;
}
