import { describe, expect, it } from "vitest";
import type { ResearchSource } from "../shared/research-contracts";
import { alignPixelGrid, boundedCamera, displayTileStack, fitCamera, imageExtent, screenToSource, sourceToScreen, visibleTiles, zoomCamera } from "./viewer-camera";

const source: ResearchSource = { id: "a", name: "fixture", sha256: "b", metadata: {
  dimensions: { x: 8998, y: 10121, c: 3, z: 1, t: 1 },
  levels: [0, 1, 2, 3, 4].map((index) => ({ index,
    dimensions: { x: Math.floor(8998 / 2 ** index), y: Math.floor(10121 / 2 ** index), c: 3, z: 1, t: 1 } })),
} };
const size = { width: 1000, height: 800 };

describe("image camera independent of analysis scope", () => {
  it("fits every original edge and round trips source coordinates", () => {
    const extent = imageExtent(source), camera = fitCamera(extent, size);
    for (const [x, y] of [[0, 0], [8998, 10121], [7523.25, 889.75]]) {
      const screen = sourceToScreen(camera, size, extent, x, y);
      expect(screen.x).toBeGreaterThanOrEqual(0);
      expect(screen.x).toBeLessThanOrEqual(size.width);
      expect(screen.y).toBeGreaterThanOrEqual(0);
      expect(screen.y).toBeLessThanOrEqual(size.height);
      const returned = screenToSource(camera, size, extent, screen.x, screen.y);
      expect(returned.x).toBeCloseTo(x, 8); expect(returned.y).toBeCloseTo(y, 8);
    }
  });
  it("keeps the cursor source point fixed through zoom", () => {
    const extent = imageExtent(source), camera = fitCamera(extent, size);
    const before = screenToSource(camera, size, extent, 560, 240);
    const after = zoomCamera(camera, extent, size, 4, 560, 240);
    expect(screenToSource(after, size, extent, 560, 240)).toEqual(before);
  });
  it("automatically requests native pixels at device-pixel 1:1 and near all edges", () => {
    const extent = imageExtent(source);
    expect(visibleTiles(source, fitCamera(extent, size), size, 2).level).toBeGreaterThan(0);
    for (const x of [0, extent.width]) for (const y of [0, extent.height]) {
      const request = visibleTiles(source, { x, y, scale: 0.5 }, size, 2);
      expect(request.level).toBe(0); expect(request.tiles.length).toBeGreaterThan(0);
      expect(request.tiles.length).toBeLessThanOrEqual(64);
      for (const tile of request.tiles) {
        expect(tile.width).toBeLessThanOrEqual(512); expect(tile.height).toBeLessThanOrEqual(512);
      }
    }
  });
  it("preserves physical pixel aspect without inventing units", () => {
    const anisotropic = { ...source, metadata: { ...source.metadata,
      physical_calibration: { spacing: [1, 3, 2], unit: "um" } } };
    expect(imageExtent(anisotropic).aspectY).toBe(1.5);
  });
  it("fits a small image within the same persisted-safe scale used by zoom", () => {
    const tiny: ResearchSource = { ...source, metadata: { ...source.metadata,
      dimensions: { x: 8, y: 8, c: 2, z: 2, t: 1 },
      levels: [{ index: 0, dimensions: { x: 8, y: 8, c: 2, z: 2, t: 1 } }],
    } };
    const extent = imageExtent(tiny);
    const fitted = fitCamera(extent, { width: 640, height: 480 });

    expect(fitted).toEqual({ x: 4, y: 4, scale: 32 });
    expect(boundedCamera(fitted, extent, { width: 640, height: 480 })).toEqual(fitted);
    expect(zoomCamera(fitted, extent, { width: 640, height: 480 }, 100).scale).toBe(32);
    for (const [x, y] of [[0, 0], [8, 8]]) {
      const screen = sourceToScreen(fitted, { width: 640, height: 480 }, extent, x, y);
      expect(screen.x).toBeGreaterThanOrEqual(0);
      expect(screen.x).toBeLessThanOrEqual(640);
      expect(screen.y).toBeGreaterThanOrEqual(0);
      expect(screen.y).toBeLessThanOrEqual(480);
    }
  });
  it("centers the image in the visible region when a right inspector overlay is present", () => {
    const extent = imageExtent(source);
    const viewportSize = { width: 1200, height: 800 };
    const insets = { right: 320 }; // 320px inspector on right side
    const camera = fitCamera(extent, viewportSize, insets);
    const centerScreen = sourceToScreen(camera, viewportSize, extent, extent.width / 2, extent.height / 2);
    // Visible area is [0, 1200 - 320] = [0, 880], so center must be at 440px
    expect(centerScreen.x).toBeCloseTo((1200 - 320) / 2, 4);
    expect(centerScreen.y).toBeCloseTo(800 / 2, 4);

    // Bounded camera preserves this accessible center
    const bounded = boundedCamera(camera, extent, viewportSize, insets);
    const boundedCenter = sourceToScreen(bounded, viewportSize, extent, extent.width / 2, extent.height / 2);
    expect(boundedCenter.x).toBeCloseTo((1200 - 320) / 2, 4);
  });

  it("excludes pyramid levels with reduced Z from plane detail tile planning", () => {
    const multiZSource: ResearchSource = {
      id: "multi-z",
      name: "3D Stack",
      sha256: "hash",
      metadata: {
        dimensions: { x: 2048, y: 2048, z: 10, t: 1, c: 1 },
        levels: [
          { index: 0, dimensions: { x: 2048, y: 2048, z: 10, t: 1, c: 1 } },
          { index: 1, dimensions: { x: 1024, y: 1024, z: 2, t: 1, c: 1 } }, // reduced Z: 2 != 10
          { index: 2, dimensions: { x: 512, y: 512, z: 10, t: 1, c: 1 } },   // full Z preserved
        ],
      },
    };
    const extent = imageExtent(multiZSource);
    const camera = fitCamera(extent, size);
    // For single-plane, level 1 must be excluded because it downsamples Z
    const planePlan = visibleTiles(multiZSource, camera, size, 1, { projection: "plane" });
    expect(planePlan.level).not.toBe(1);

    // For max projection, level 1 is allowed
    const maxPlan = visibleTiles(multiZSource, camera, size, 1, { projection: "max" });
    expect(maxPlan.level).toBe(1);
  });
});


describe("physical display pixel registration", () => {
  it("removes an exact half-pixel ambiguity for odd image widths on a Retina display", () => {
    const extent = { width: 2169, height: 2048, aspectY: 1 };
    const size = { width: 666, height: 764 };
    const saved = Object.freeze({ x: 1084.5, y: 1024, scale: .5 });
    const draw = alignPixelGrid(saved, size, extent, 2);
    expect(draw).toEqual({ x: 1084, y: 1024, scale: .5 });
    expect(saved.x).toBe(1084.5);
    const edge = sourceToScreen(draw, size, extent, 512, 512);
    expect(Number.isInteger(edge.x * 2)).toBe(true);
    expect(screenToSource(draw, size, extent, edge.x + .25, edge.y + .25)).toEqual({ x: 512.5, y: 512.5 });
    expect(alignPixelGrid(draw, size, extent, 2)).toBe(draw);
  });
  it("keeps unequal physical spacing and leaves subpixel sampling alone", () => {
    for (const dpr of [1, 1.25, 1.5, 2, 3]) {
      const extent = { width: 511, height: 728, aspectY: 1.37 };
      const size = { width: 731, height: 499 };
      const c = { x: 43.125, y: 72.75, scale: 2 / dpr };
      const next = alignPixelGrid(c, size, extent, dpr);
      expect(next.y).toBe(c.y);
      expect(next.scale).toBe(c.scale);
      expect(Math.abs(next.x - c.x) * c.scale * dpr).toBeLessThanOrEqual(.5);
      const edge = sourceToScreen(next, size, extent, 34, 9);
      expect(edge.x * dpr).toBeCloseTo(Math.round(edge.x * dpr), 10);
      const fractional = { ...c, scale: 1.25 / dpr };
      expect(alignPixelGrid(fractional, size, extent, dpr)).toBe(fractional);
    }
  });
});

it("uses the requested complete level even with sharper tiles from a previous zoom", () => {
  const item = (key: string, level: number, x = 0) => ({
    tile: { key, level, x, y: 0, left: x * 2, top: 0, width: 256, height: 256,
      sourceWidth: level === 0 ? 256 : 512, sourceHeight: level === 0 ? 256 : 512 },
  });
  const base = item("overview", -1), preview = item("preview", -1);
  const left = item("1:0:0", 1), right = item("1:256:0", 1, 256), fine = item("0:0:0", 0);
  const needed = [right.tile, left.tile];
  const cache = new Map([preview, fine, right, base].map(entry => [entry.tile.key, entry]));
  expect(displayTileStack(cache, needed, "overview")).toEqual([base, right, fine, preview]);
  cache.set(left.tile.key, left);
  expect(displayTileStack(cache, needed, "overview")).toEqual([base, left, right, preview]);
  expect(displayTileStack(cache, [fine.tile], "overview")).toEqual([base, fine, preview]);
  expect(displayTileStack(cache, [], "overview")).toEqual([base, preview]);
  expect(cache.size).toBe(5);
});
