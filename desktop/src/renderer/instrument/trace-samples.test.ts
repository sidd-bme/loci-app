import { describe, expect, it } from "vitest";
import { nearestSample, traceSegments, type TracePoint } from "./trace-samples";

function pts(entries: readonly (readonly [number, number | null])[]): TracePoint[] {
  return entries.map(([x, y], index) => [x, y, index + 10] as const);
}

describe("nearestSample", () => {
  it("returns null for empty series or non-finite query", () => {
    const sample = pts([[200, 1], [300, 2]]);
    expect(nearestSample([], 250)).toBeNull();
    expect(nearestSample(sample, Number.NaN)).toBeNull();
    expect(nearestSample(sample, Number.POSITIVE_INFINITY)).toBeNull();
    expect(nearestSample(sample, Number.NEGATIVE_INFINITY)).toBeNull();
  });

  it("clamps outside domain and handles single-point series including null y", () => {
    const single = pts([[260, null]]);
    expect(nearestSample(single, 100)).toBe(0);
    expect(nearestSample(single, 260)).toBe(0);
    expect(nearestSample(single, 500)).toBe(0);

    const series = pts([[220, 0.1], [260, 0.8], [320, 0.2]]);
    expect(nearestSample(series, 190)).toBe(0);
    expect(nearestSample(series, 220)).toBe(0);
    expect(nearestSample(series, 320)).toBe(2);
    expect(nearestSample(series, 900)).toBe(2);
  });

  it("breaks ties toward the lower wavelength and includes unmeasured entries", () => {
    const series = pts([[200, 1], [210, null], [240, 2], [250, 3]]);
    expect(nearestSample(series, 205)).toBe(0);
    expect(nearestSample(series, 205.001)).toBe(1);
    expect(nearestSample(series, 210)).toBe(1);
    expect(nearestSample(series, 225)).toBe(1);
    expect(nearestSample(series, 225.001)).toBe(2);
    expect(nearestSample(series, 245)).toBe(2);
    expect(nearestSample(series, 245.1)).toBe(3);
  });

  it("handles extreme coordinate ranges without overflow and leaves frozen input intact", () => {
    const extreme: readonly TracePoint[] = Object.freeze([
      Object.freeze([-1.5e308, 0, 0] as const),
      Object.freeze([1.5e308, 1, 1] as const),
    ]);
    expect(nearestSample(extreme, 0)).toBe(0);
    expect(nearestSample(extreme, -0.5e308)).toBe(0);
    expect(nearestSample(extreme, 0.5e308)).toBe(1);
  });

  it("finds exact and nearest indices across 32,000 nonuniform samples", () => {
    const series: TracePoint[] = [];
    for (let i = 0; i < 32000; i++) {
      // Dyadic steps keep exact binary midpoints for tie verification.
      const x = i * 0.25 + (i % 7) * 0.015625;
      series.push([x, i % 97 === 0 ? null : Math.sin(i * 0.01), i]);
    }
    expect(nearestSample(series, series[12345][0])).toBe(12345);
    expect(nearestSample(series, (series[97][0] + series[98][0]) / 2)).toBe(97);
    expect(nearestSample(series, series[97][0] + (series[98][0] - series[97][0]) * 0.75)).toBe(98);
  });
});

describe("traceSegments", () => {
  it("returns empty for empty series, all-null series, or invalid viewport and columns", () => {
    const series = pts([[0, 1], [10, 2]]);
    expect(traceSegments([], 0, 10, 10)).toEqual([]);
    expect(traceSegments(pts([[0, null], [5, null], [10, null]]), 0, 10, 10)).toEqual([]);
    expect(traceSegments(series, 5, 5, 10)).toEqual([]);
    expect(traceSegments(series, 10, 0, 10)).toEqual([]);
    expect(traceSegments(series, Number.NaN, 10, 10)).toEqual([]);
    expect(traceSegments(series, 0, Number.POSITIVE_INFINITY, 10)).toEqual([]);
    expect(traceSegments(series, 0, 10, 0)).toEqual([]);
    expect(traceSegments(series, 0, 10, -4)).toEqual([]);
    expect(traceSegments(series, 0, 10, 2.5)).toEqual([]);
    expect(traceSegments(series, 0, 10, 32769)).toEqual([]);
    expect(traceSegments(series, 0, 10, Number.NaN)).toEqual([]);
  });

  it("returns empty when all points fall strictly outside viewport", () => {
    const left = pts([[0, 1], [5, 2]]);
    const right = pts([[25, 1], [30, 2]]);
    expect(traceSegments(left, 10, 20, 10)).toEqual([]);
    expect(traceSegments(right, 10, 20, 10)).toEqual([]);
  });

  it("preserves inclusive boundary singletons and never returns a singleton outside", () => {
    const atBounds = pts([[9, null], [10, 1], [15, null], [20, 2], [21, null]]);
    expect(traceSegments(atBounds, 10, 20, 10)).toEqual([[1], [3]]);

    const outsideWithNulls = pts([[5, 1], [10, null], [15, 2], [20, null], [25, 3]]);
    expect(traceSegments(outsideWithNulls, 10, 20, 10)).toEqual([[2]]);

    const onlyOutsideAroundGap = pts([[5, 1], [15, null], [25, 3]]);
    expect(traceSegments(onlyOutsideAroundGap, 10, 20, 10)).toEqual([]);

    const nullOnOneSideOfCrossing = pts([[5, null], [25, 3]]);
    expect(traceSegments(nullOnOneSideOfCrossing, 10, 20, 10)).toEqual([]);
  });

  it("includes immediate outside neighbors for clipping, including crossings with no interior point", () => {
    const crossing = pts([[0, 0], [5, 1], [25, 2], [30, 3]]);
    expect(traceSegments(crossing, 10, 20, 10)).toEqual([[1, 2]]);

    const interior = pts([[0, 0], [5, 1], [12, 2], [18, 3], [25, 4], [30, 5]]);
    expect(traceSegments(interior, 10, 20, 10)).toEqual([[1, 2, 3, 4]]);

    const gapBeforeInterior = pts([[0, 0], [5, 1], [8, null], [12, 2], [18, 3], [22, null], [25, 4]]);
    expect(traceSegments(gapBeforeInterior, 10, 20, 10)).toEqual([[3, 4]]);

    const exactEdges = pts([[0, 0], [5, 1], [10, 2], [20, 3], [25, 4], [30, 5]]);
    expect(traceSegments(exactEdges, 10, 20, 10)).toEqual([[1, 2, 3, 4]]);
  });

  it("splits at every null gap even when multiple runs share a single pixel column", () => {
    const series = pts([
      [0, 1], [1, null], [2, 2], [3, null], [4, null], [5, 3], [6, 4], [7, null], [8, 5],
    ]);
    expect(traceSegments(series, 0, 8, 1)).toEqual([[0], [2], [5, 6], [8]]);
  });

  it("reduces a column via first, min, max, last in original order with deterministic ties", () => {
    const minBeforeMax = pts([[0, 5], [1, -3], [2, 1], [3, 9], [4, 4]]);
    expect(traceSegments(minBeforeMax, 0, 4, 1)).toEqual([[0, 1, 3, 4]]);

    const maxBeforeMin = pts([[0, 5], [1, 9], [2, 1], [3, -3], [4, 4]]);
    expect(traceSegments(maxBeforeMin, 0, 4, 1)).toEqual([[0, 1, 3, 4]]);

    const flat = pts([[0, 2], [1, 2], [2, 2], [3, 2], [4, 2]]);
    expect(traceSegments(flat, 0, 4, 1)).toEqual([[0, 4]]);

    const tiedExtremes = pts([[0, 5], [1, 10], [2, 10], [3, -4], [4, -4], [5, 5]]);
    expect(traceSegments(tiedExtremes, 0, 5, 1)).toEqual([[0, 1, 3, 5]]);
  });

  it("does not let extreme outside clipping neighbors hide interior spikes", () => {
    const series = pts([[0, 1000], [11, 1], [15, 20], [19, 2], [30, -1000]]);
    expect(traceSegments(series, 10, 20, 1)).toEqual([[0, 1, 2, 3, 4]]);
  });

  it("handles nonuniform grids, max column count, huge spans, and frozen inputs", () => {
    const denseAndSparse: readonly TracePoint[] = Object.freeze([
      Object.freeze([200.0, 0, 0] as const),
      Object.freeze([200.1, 1, 1] as const),
      Object.freeze([200.2, 50, 2] as const),
      Object.freeze([200.3, -25, 3] as const),
      Object.freeze([200.4, 2, 4] as const),
      Object.freeze([250.0, 3, 5] as const),
      Object.freeze([300.0, 4, 6] as const),
    ]);
    expect(traceSegments(denseAndSparse, 200, 300, 100)).toEqual([[0, 2, 3, 4, 5, 6]]);
    expect(traceSegments(denseAndSparse, 200, 300, 32768)).toEqual([[0, 1, 2, 3, 4, 5, 6]]);

    const huge = pts([[-1.5e308, 1], [0, 5], [1.5e308, 2]]);
    expect(traceSegments(huge, -1.5e308, 1.5e308, 4)).toEqual([[0, 1, 2]]);
  });

  it("preserves single-sample spikes, troughs, and gaps across 32,000 samples", () => {
    const spikeIdx = 12345;
    const troughIdx = 12350;
    const gapIdx = 20000;
    const series: TracePoint[] = [];
    for (let i = 0; i < 32000; i++) {
      let y: number | null = Math.sin(i * 0.005);
      if (i === spikeIdx) y = 42;
      if (i === troughIdx) y = -37;
      if (i === gapIdx) y = null;
      series.push([200 + i * 0.02, y, i]);
    }

    const columns = 600;
    const full = traceSegments(series, 200, 200 + 31999 * 0.02, columns);
    expect(full).toHaveLength(2);
    expect(full[0]).toContain(spikeIdx);
    expect(full[0]).toContain(troughIdx);
    expect(full[0][0]).toBe(0);
    expect(full[0].at(-1)).toBe(gapIdx - 1);
    expect(full[1][0]).toBe(gapIdx + 1);
    expect(full[1].at(-1)).toBe(31999);

    for (const seg of full) {
      expect(seg.length).toBeGreaterThan(0);
      expect(seg.length).toBeLessThanOrEqual(4 * columns + 2);
      for (let k = 0; k < seg.length; k++) {
        expect(series[seg[k]][1]).not.toBeNull();
        if (k > 0) expect(seg[k]).toBeGreaterThan(seg[k - 1]);
      }
    }

    const zoomLow = series[12340][0] + 0.005;
    const zoomHigh = series[12355][0] - 0.005;
    const zoomed = traceSegments(series, zoomLow, zoomHigh, 8);
    expect(zoomed).toHaveLength(1);
    expect(zoomed[0][0]).toBe(12340);
    expect(zoomed[0].at(-1)).toBe(12355);
    expect(zoomed[0]).toContain(spikeIdx);
    expect(zoomed[0]).toContain(troughIdx);
  });
});
