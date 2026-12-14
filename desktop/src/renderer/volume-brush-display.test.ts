import { expect, it } from "vitest";
import { brushContains, brushPoint, paintBrushSamples } from "./volume-brush-display";
import { labelGeometry, type VolumeLabelPayload } from "./volume-label-display";
import { indexToWorld, planeGrid, sourceGridPlanes, type Vec3 } from "./mpr-reslice";

const grid = {
  dimensions_xyz: [9, 7, 5], source_offset_xyz: [17, 10, 2], spacing_xyz: [0.5, 1.5, 3],
  direction_3x3: [0,1,0, -1,0,0, 0,0,1], origin_xyz: [120, -512, 17], unit: "um",
} as VolumeLabelPayload;

it("uses physical distances for a clipped anisotropic path with a rotated basis and source offset", () => {
  const points: Vec3[] = [[17,10,2], [19,10,2], [25,10,2], [25,15,2], [25,15,3], [25,15,5], [25,15,6], [25,15,6]];
  const contains = brushContains(grid, { points, radius: 1.5 });
  const back = brushContains(grid, { points: [...points].reverse(), radius: 1.5 });
  for (let z = 2; z <= 6; z++) for (let y = 10; y <= 16; y++) for (let x = 17; x <= 25; x++) {
    const expected = (z === 2 && (y <= 11 || (x >= 22 && y <= 15))) ||
      ((x - 25) ** 2 + 9 * (y - 15) ** 2 <= 9);
    expect(contains(x, y, z)).toBe(expected);
    expect(back(x, y, z)).toBe(expected);
  }
  const singleton = brushContains(grid, { points: [[22,11,3]], radius: 3 });
  expect(singleton(22,11,2)).toBe(true);
  expect(singleton(23,11,2)).toBe(false);
});

it("picks the correct absolute native voxel on each orthogonal plane, including the reversed Z display", () => {
  const payload = labelGeometry(grid);
  const center = indexToWorld(payload, [4,3,2]);
  const planes = sourceGridPlanes(payload.direction_3x3);
  for (const [i, plane] of planes.entries()) {
    const sampling = planeGrid(payload, plane, center);
    const at = (u: number, v: number) => brushPoint(grid, plane, sampling, u, v);
    expect(at(0,0)).toEqual([[17,10,4],[17,13,6],[21,10,6]][i]);
    expect(at(0.5,0.5)).toEqual([21,13,4]);
    expect(at(1,1)).toEqual([[25,16,4],[25,13,2],[21,16,2]][i]);
    expect(at(-0.01,0.5)).toBeNull();
    expect(at(1,NaN)).toBeNull();
    expect(brushPoint(grid, plane, { ...sampling, normalPosition: 1e5 }, 0, 0)).toBeNull();
  }
});

it("distinguishes background from voxels outside loaded detail and paints only the requested label", () => {
  const values = new Uint32Array(9 * 7 * 5);
  values[0] = 0xffffffff;
  const [plane] = sourceGridPlanes(labelGeometry(grid).direction_3x3);
  const { uMin, vMin, normalPosition } = planeGrid(labelGeometry(grid), plane, grid.origin_xyz);
  const sampling = { width: 4, height: 1, uMin: uMin - 0.5, uMax: uMin + 1, vMin, vMax: vMin, normalPosition };
  function row(from: number) {
    const output = new Uint8ClampedArray(16);
    const steps = paintBrushSamples(output, { payload: grid, values }, plane, sampling,
      { radius: 1, points: [[17,10,2]], from });
    Array.from(steps);
    return [...output].filter((_, i) => i % 4 === 3);
  }
  expect(row(0)).toEqual([0,0,180,180]);
  expect(row(0xffffffff)).toEqual([0,180,0,0]);
  expect(row(1)).toEqual([0,0,0,0]);
});
