import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { inflateSync } from "node:zlib";

const indices = [64, 96, 128, 160, 192];

// The driver authenticates the entire TIFF before calling this fixture-specific reader.
// tifffile reports one little-endian float32 DEFLATE strip at offset 224 in each file.
const semStrips = {
  "n2v2-source": { compressedBytes: 173635, window: [0, 65535] },
  "n2v2-denoised": { compressedBytes: 225211, window: [24145.796875, 66985.125] },
};

export async function readSemReference(file, id) {
  const { compressedBytes, window } = semStrips[id];
  const tif = await readFile(file);
  const planeBytes = 256 * 256 * 4;
  const plane = inflateSync(tif.subarray(224, 224 + compressedBytes), { maxOutputLength: planeBytes });
  assert.equal(plane.length, planeBytes);
  let min = Infinity, max = -Infinity;
  for (let offset = 0; offset < plane.length; offset += 4) {
    const value = plane.readFloatLE(offset);
    min = Math.min(min, value);
    max = Math.max(max, value);
  }
  assert.deepEqual([min, max], window, id);
  // The initial scalar display is linear with an opaque white channel at unit gain.
  const samples = indices.flatMap(y => indices.map(x => {
    const value = plane.readFloatLE(4 * (256 * y + x));
    const gray = Math.round((value - min) * 255 / (max - min));
    return gray * 0x010101;
  }));
  return { id, samples };
}

export async function sampleSemCanvas(page, sourceId, reference) {
  const view = page.locator(`.image-viewport[data-viewer-source="${sourceId}"][data-controls="docked"]`);
  await view.getByRole("button", { name: "Nearest pixel", exact: true }).click();
  await view.getByRole("button", { name: "Fit image" }).click();
  await view.getByRole("button", { name: "1:1", exact: true }).click();
  // Enlarge every original pixel to more than three physical canvas pixels.
  const steps = 5;
  for (let step = 0; step < steps; step++) await view.getByRole("button", { name: "Zoom in" }).click();
  const nativeZoom = 1.25 ** steps;
  const painted = await view.evaluate(async (element, { indices, nativeZoom }) => {
    const canvas = element.querySelector("canvas");
    const ctx = canvas.getContext("2d");
    let previous, stableFrames = 0;
    const deadline = performance.now() + 30000;
    while (performance.now() < deadline) {
      await new Promise(requestAnimationFrame);
      const box = canvas.getBoundingClientRect();
      const dpr = window.devicePixelRatio;
      const camera = JSON.parse(element.dataset.camera);
      const geometry = { width: box.width, height: box.height, dpr, camera, backingWidth: canvas.width, backingHeight: canvas.height };
      const signature = JSON.stringify(geometry);
      const transform = ctx.getTransform();
      const ready = element.isConnected && element.dataset.prepared === "true" && element.dataset.autoLevel === "0" &&
        element.dataset.displaySampling === "nearest" && element.dataset.effectiveSampling === "nearest" &&
        !element.dataset.resultOverlay && !element.dataset.spotOverlay && !element.querySelector(".image-view-loading") &&
        Math.abs(camera.scale * dpr - nativeZoom) < 1e-7 && box.width > 0 && box.height > 0 &&
        canvas.width === Math.round(box.width * dpr) && canvas.height === Math.round(box.height * dpr) &&
        transform.a === dpr && transform.d === dpr && transform.b === 0 && transform.c === 0 &&
        transform.e === 0 && transform.f === 0 && !ctx.imageSmoothingEnabled;
      stableFrames = ready ? (signature === previous ? stableFrames + 1 : 1) : 0;
      previous = signature;
      if (stableFrames < 3) continue;

      // ImageViewport paints in fractional CSS pixels, then applies the DPR transform.
      // Both pinned specimens have square source pixels. Check the inverse transform at
      // each chosen device pixel's center before reading its color exactly once.
      const position = (index, span, center, limit) => {
        const pixel = Math.floor(dpr * (span / 2 + (index + 0.5 - center) * camera.scale));
        const source = center + ((pixel + 0.5) / dpr - span / 2) / camera.scale;
        if (pixel < 0 || pixel >= limit || Math.floor(source) !== index)
          throw new Error(`SEM source index ${index} falls outside its expected canvas pixel at ${pixel} (${source})`);
        return pixel;
      };
      const columns = indices.map(x => position(x, box.width, camera.x, canvas.width));
      const rows = indices.map(y => position(y, box.height, camera.y, canvas.height));
      if (new Set(columns).size !== 5 || new Set(rows).size !== 5) throw new Error("SEM probes must cover 25 distinct pixels");
      const samples = rows.flatMap(y => columns.map(x => {
        const [r, g, b, a] = ctx.getImageData(x, y, 1, 1).data;
        if (a !== 255) throw new Error(`Transparent SEM pixel at ${x},${y}`);
        return (r << 16) + (g << 8) + b;
      }));
      return { geometry: { ...geometry, columns, rows }, samples };
    }
    throw new Error(`SEM native canvas did not settle: ${previous}`);
  }, { indices, nativeZoom });
  assert.deepEqual(painted.samples, reference.samples, `${reference.id} native TIFF pixels at ${JSON.stringify(painted.geometry)}`);
  return painted;
}
