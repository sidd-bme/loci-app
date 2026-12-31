export type TracePoint = readonly [x: number, y: number | null, sourceRow: number | null];

const MAX_COLUMNS = 32768;

function findBound(points: readonly TracePoint[], target: number, lower: boolean): number {
  let lo = 0;
  let hi = points.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (lower ? points[mid][0] < target : points[mid][0] <= target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function flushBucket(segment: number[], first: number, minIdx: number, maxIdx: number, last: number): void {
  const midA = minIdx < maxIdx ? minIdx : maxIdx;
  const midB = minIdx < maxIdx ? maxIdx : minIdx;
  segment.push(first);
  if (midA > first) segment.push(midA);
  if (midB > midA) segment.push(midB);
  if (last > midB) segment.push(last);
}

/**
 * Selects original zero-based sample indices for inclusive `[low, high]` using
 * per-column M4 reduction (first, min, max, last in original order; Jugel et al.,
 * VLDB 2014) within each continuous non-null run, preserving gaps, singletons,
 * spikes, and immediate outside neighbors for clipping.
 */
export function traceSegments(
  points: readonly TracePoint[],
  low: number,
  high: number,
  columns: number,
): number[][] {
  const n = points.length;
  if (
    n === 0 || !Number.isFinite(low) || !Number.isFinite(high) || !(low < high) ||
    !Number.isInteger(columns) || columns < 1 || columns > MAX_COLUMNS
  ) return [];

  const firstIn = findBound(points, low, true);
  if (firstIn === n) return [];
  const afterIn = findBound(points, high, false);
  if (afterIn === 0) return [];

  const scanStart = firstIn > 0 ? firstIn - 1 : 0;
  const scanEnd = afterIn < n ? afterIn : n - 1;
  const span = high - low;
  const finiteSpan = Number.isFinite(span);
  const halfSpan = finiteSpan ? 0 : high / 2 - low / 2;
  const segments: number[][] = [];

  for (let i = scanStart; i <= scanEnd; ) {
    while (i <= scanEnd && points[i][1] === null) i++;
    if (i > scanEnd) break;
    const runStart = i;
    while (i <= scanEnd && points[i][1] !== null) i++;
    const runEnd = i - 1;
    if (points[runEnd][0] < low || points[runStart][0] > high) continue;

    const segment: number[] = [];
    let innerStart = runStart;
    if (points[innerStart][0] < low) { segment.push(innerStart); innerStart++; }
    let innerEnd = runEnd;
    const hasRightNeighbor = points[innerEnd][0] > high;
    if (hasRightNeighbor) innerEnd--;

    if (innerStart <= innerEnd) {
      let bucketCol = -1, first = 0, minIdx = 0, maxIdx = 0, last = 0, minY = 0, maxY = 0;
      for (let idx = innerStart; idx <= innerEnd; idx++) {
        const y = points[idx][1];
        if (y === null) continue;
        const x = points[idx][0];
        const t = finiteSpan ? (x - low) / span : (x / 2 - low / 2) / halfSpan;
        const col = Math.min(columns - 1, Math.max(0, Math.floor(t * columns)));
        if (col !== bucketCol) {
          if (bucketCol !== -1) flushBucket(segment, first, minIdx, maxIdx, last);
          bucketCol = col;
          first = minIdx = maxIdx = last = idx;
          minY = maxY = y;
        } else {
          last = idx;
          if (y < minY) { minY = y; minIdx = idx; }
          if (y > maxY) { maxY = y; maxIdx = idx; }
        }
      }
      flushBucket(segment, first, minIdx, maxIdx, last);
    }

    if (hasRightNeighbor) segment.push(runEnd);
    segments.push(segment);
  }
  return segments;
}

export function nearestSample(points: readonly TracePoint[], x: number): number | null {
  const n = points.length;
  if (n === 0 || !Number.isFinite(x)) return null;
  if (x <= points[0][0]) return 0;
  if (x >= points[n - 1][0]) return n - 1;
  const hi = findBound(points, x, true);
  return x - points[hi - 1][0] <= points[hi][0] - x ? hi - 1 : hi;
}
