import { expect, it } from "vitest";
import { axis, exactPoint, traceView, zoomRange } from "./trace-view";
import type { TracePoint } from "./trace-samples";

const sample: TracePoint[] = [[230, 1, 1], [250, null, 2], [260, 0, 3], [270, -2, 4], [280, 2, 5]];
it("distinguishes a blank from an absent wavelength, plots explicit zeros and leaves gaps", () => {
  expect(exactPoint(sample, 250)).toEqual([250, null, 2]);
  expect(exactPoint(sample, 255)).toBeNull();
  const view = traceView(sample, [], null, 500, 300)!;
  expect(view.paths[0]?.isolated).toContain("M0.00");
  expect(view.paths[0]?.line).toContain("M300.00");
  expect(view.paths[0]?.line.split("L")).toHaveLength(3);
  expect(view.y.first).toBeLessThanOrEqual(-2);
  expect(view.y.last).toBeGreaterThanOrEqual(2);
});

it("draws only measured samples in the saved window, including on a single-wavelength axis", () => {
  const primary: TracePoint[] = [[259, 0, 1], [261, 1, 2]];
  const outer: TracePoint[] = [[258, .5, 5], [262, .5, 6]];
  const plot = (p: TracePoint[], mids: TracePoint[]) => traceView(p, [outer[0], ...mids, outer[1]], null, 520, 300)!;
  expect(plot(primary, []).paths[1]).toEqual({ line: "", isolated: "" });
  const one = plot(primary, [[260, .75, 10]]);
  expect(one.paths[1]?.line).toBe("");
  expect(one.paths[1]?.isolated).toContain("M260.00,");
  expect(plot(primary, [[259, .25, 8], [260.5, .75, 9]]).paths[1]?.line.split("L")).toHaveLength(2);
  const single = plot([primary[0]], [[258.9, 5000, 10], [259, 0, 11], [260, 1000, 12]]);
  expect(single.y.last).toBeLessThan(1);
  expect(single.paths[1]?.line).toBe("");
  expect(single.paths[1]?.isolated).toContain("M260.00,");
});

it("uses one scale across traces, refits after zoom and can restore the domain", () => {
  const comparison: TracePoint[] = [[230, 20, 8], [260, 1, 9], [275, -5, 10]];
  const full = traceView(sample, comparison, null, 500, 300)!;
  expect(full.y.last).toBeGreaterThanOrEqual(20);
  const range = zoomRange(sample, null, 2, .5);
  expect(range).toEqual([1, 3]);
  const slice = traceView(sample, comparison, range, 500, 300)!;
  expect(slice.y.last).toBeLessThan(20);
  expect(slice.x.first).toBe(250);
  expect(slice.x.last).toBe(270);
  expect(zoomRange(sample, range, 2, 2)).toBeNull();
});

it("remains finite for flat data and refuses unrepresentable scales", () => {
  expect(axis(-1.6e308, 1.6e308, 6)).toBeNull();
  expect(axis(0, Number.MIN_VALUE, 10)).toBeNull();
  expect(traceView([[260, null, 1]], [], null, 340, 210)).toBeNull();
  const visible = traceView([[260, 0, 1]], [], null, 340, 210)!;
  expect(visible.paths[0]?.isolated).toContain("M170.00,105.00");
});
