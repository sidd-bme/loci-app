import { nearestSample, traceSegments, type TracePoint } from "./trace-samples";

export type PointRange = [number, number];
export type Axis = { first: number; last: number; ticks: number[]; scale(value: number): number };

export function exactPoint(points: readonly TracePoint[], x: number) {
  const i = nearestSample(points, x);
  return i !== null && points[i][0] === x ? points[i] : null;
}

export function axis(low: number, high: number, n: number, fit = false): Axis | null {
  if (low === high) {
    const margin = Math.abs(low) * .05 || .05;
    low -= margin;
    high += margin;
  }
  const delta = high - low;
  if (!Number.isFinite(delta) || delta <= 0) return null;
  const step = delta / Math.max(2, Math.floor(n));
  const unit = 10 ** Math.floor(Math.log10(step));
  const by = ([1, 2, 2.5, 5, 10].find(v => v * unit >= step) ?? 10) * unit;
  if (!(by > 0) || !Number.isFinite(by) || !Number.isSafeInteger(Math.floor(low / by))) return null;
  // Leave a small breathing space without stretching a tiny negative
  // absorbance all the way to the next whole tick below zero.
  const margin = fit ? delta * .04 : 0;
  const start = Math.ceil((low - margin) / by);
  const end = Math.floor((high + margin) / by);
  if (!Number.isSafeInteger(end - start) || end - start > 100) return null;
  const ticks = Array.from({ length: Math.max(0, end - start + 1) }, (_, i) => Number(((start + i) * by).toPrecision(14)));
  const first = low - margin;
  const last = high + margin;
  if (!Number.isFinite(last - first) || new Set(ticks).size !== ticks.length) return null;
  return { first, last, ticks, scale: v => (v - first) / (last - first) };
}

export function traceView(primary: readonly TracePoint[], other: readonly TracePoint[], range: PointRange | null,
  width: number, height: number) {
  if (!primary.length) return null;
  const [a, b] = range ?? [0, primary.length - 1];
  const x = axis(primary[a][0], primary[b][0], Math.min(12, width / 70));
  if (!x) return null;
  let low = Infinity, high = -Infinity;
  const lines = [primary, other].map(points => {
    // Clipping a line between outside samples can invent a visible segment
    // even when this reading contributes no measurement within the window.
    const indices = traceSegments(points, x.first, x.last, Math.max(1, Math.floor(width)))
      .map(group => group.filter(i => points[i][0] >= primary[a][0] && points[i][0] <= primary[b][0]))
      .filter(group => group.length);
    for (const segment of indices) for (const i of segment) {
      const [at, y] = points[i];
      if (y === null || at < x.first || at > x.last) continue;
      low = Math.min(low, y);
      high = Math.max(high, y);
    }
    return indices;
  });
  const y = axis(low, high, Math.min(9, height / 42), true);
  if (!y) return null;
  const projectX = (value: number) => x.scale(value) * width;
  const projectY = (value: number) => (1 - y.scale(value)) * height;
  const paths = lines.map((segments, index) => {
    const points = index ? other : primary;
    let line = "", isolated = "";
    for (const segment of segments) {
      for (const [j, i] of segment.entries()) {
        const [at, v] = points[i];
        const px = projectX(at), py = projectY(v!);
        if (![px, py].every(Number.isFinite)) return null;
        const pos = px.toFixed(2) + "," + py.toFixed(2);
        if (segment.length === 1) isolated += "M" + pos + "h.01";
        else line += (j === 0 ? "M" : "L") + pos;
      }
    }
    return { line, isolated };
  });
  return paths.some(p => p === null) ? null : { x, y, projectX, projectY, paths };
}

export function zoomRange(points: readonly TracePoint[], window: PointRange | null, cursor: number | null, factor: number): PointRange | null {
  const [first, last] = window ?? [0, points.length - 1];
  const at = cursor === null || cursor < first || cursor > last ? Math.round((first + last) / 2) : cursor;
  const count = Math.max(1, Math.round((last - first) * factor));
  if (count >= points.length - 1) return null;
  const offset = Math.round((at - first) * count / (last - first));
  const start = Math.min(points.length - 1 - count, Math.max(0, at - offset));
  return [start, start + count];
}
