/** Public 16-bit DAPI field, SHA-bound against the independent fixed-box masks.
 * Verify what was painted in the main image. Never use a thumbnail to count pixels.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import path from "node:path";

// All foreground in these three published-box reference runs fits strictly inside
// this crop. Reconstructing the complete YX masks with zero outside must match
// their independent full-plane digests, including the seven Base-only pixels.
const crop = { x: 419, y: 826, width: 132, height: 164 };
const fullWidth = 1360, fullHeight = 1020;
const time = async (page) => page.evaluate(() =>
  new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));

async function sample(viewer) {
  return viewer.evaluate((root, crop) => {
    const canvas = root.querySelector('canvas[aria-label="Source image and bound annotations"]');
    const { x, y, scale } = JSON.parse(root.dataset.rasterCamera);
    const zoom = scale * window.devicePixelRatio;
    if (!canvas || !Number.isFinite(zoom) || zoom < 1.5 || root.dataset.prepared !== "true") {
      throw new Error("Focus the native box and wait for the source plane.");
    }
    const source = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);
    const rgb = [];
    // This pinned PNG has square pixels and a camera centred in the viewport.
    for (let row = crop.y; row < crop.y + crop.height; ++row) {
      const cy = Math.floor(canvas.height / 2 + (row + .5 - y) * zoom);
      for (let col = crop.x; col < crop.x + crop.width; ++col) {
        const cx = Math.floor(canvas.width / 2 + (col + .5 - x) * zoom);
        if (cx < 0 || cy < 0 || cx >= source.width || cy >= source.height) throw new Error("Cropped overlay.");
        const pos = (cy * source.width + cx) * 4;
        rgb.push(source.data[pos], source.data[pos + 1], source.data[pos + 2]);
      }
    }
    return { camera: [x, y, zoom, canvas.width, canvas.height], rgb };
  }, crop);
}

const orange = [255, 167, 70], teal = [31, 212, 202], common = [242, 244, 247];
function blended(image, overlay, pos, paint, alpha) {
  if (!alpha) return image.slice(pos, pos + 3).every((value, i) => value === overlay[pos + i]);
  return paint.every((value, i) => Math.abs(overlay[pos + i] -
    ((255 - alpha) * image[pos + i] + alpha * value) / 255) < 2.1);
}

export function verifyPaintedMasks({ image, reference, current, both }, ref, active) {
  const a = Buffer.alloc(fullWidth * fullHeight), b = Buffer.alloc(fullWidth * fullHeight);
  const counts = { reference: 0, shared: 0, current: 0 };
  for (const rgb of [image, reference, current, both]) assert.equal(rgb.length, crop.width * crop.height * 3);
  for (let i = 0; i < image.length; i += 3) {
    const x = crop.x + i / 3 % crop.width, y = crop.y + Math.floor(i / 3 / crop.width);
    const left = !blended(image, reference, i, orange, 0);
    const right = !blended(image, current, i, teal, 0);
    if (left) {
      assert.ok(blended(image, reference, i, orange, 106), `Reference overlay at (${x}, ${y})`);
      a[y * fullWidth + x] = 1;
    }
    if (right) {
      assert.ok(blended(image, current, i, teal, 106), `Active overlay at (${x}, ${y})`);
      b[y * fullWidth + x] = 1;
    }
    const expected = left && right ? [common, 76] : left ? [orange, 225] : right ? [teal, 218] : [common, 0];
    assert.ok(blended(image, both, i, ...expected), `Joint overlay at (${x}, ${y})`);
    if (left && right) counts.shared++;
    else if (left) counts.reference++;
    else if (right) counts.current++;
  }
  for (const [mask, variant] of [[a, ref], [b, active]]) {
    assert.equal(createHash("sha256").update(mask).digest("hex"), variant.maskSha256,
      `The painted ${variant.radioLabel} mask differs from the full-plane reference`);
  }
  return counts;
}

export async function inspectMaskPair({ page, panel, viewer, output, ref, active }) {
  const region = panel.getByRole("region", { name: "Mask comparison", exact: true });
  await region.waitFor();
  const frames = {};
  let camera;
  for (const [key, label] of [["image", "Image"], ["reference", ref.radioLabel], ["current", active.radioLabel], ["both", "Both"]]) {
    const button = region.getByRole("button", { name: label, exact: true });
    await button.click();
    await time(page);
    assert.equal(await button.getAttribute("aria-pressed"), "true");
    const result = await sample(viewer);
    if (camera) assert.deepEqual(result.camera, camera);
    camera = result.camera;
    frames[key] = result.rgb;
  }
  await page.screenshot({ path: path.join(output, `compare-${ref.short}-${active.short}.png`) });
  const counts = verifyPaintedMasks(frames, ref, active);
  const numbers = (await region.locator("dd").allTextContents()).map(s => Number(s.replace(/[^0-9]/g, "")));
  assert.deepEqual(numbers, Object.values(counts));
  assert.equal(Number((await region.getByRole("status").innerText()).replace(/[^0-9]/g, "")), counts.current + counts.reference);
  const size = await panel.getByRole("radio", { name: active.radioLabel, exact: true }).boundingBox();
  const save = await panel.getByRole("button", { name: `Save ${active.radioLabel} mask`, exact: true }).boundingBox();
  assert.ok(size && save && size.y + size.height < save.y, "The model picker and save action must be distinct.");
  const controlsHeight = save.y + save.height - size.y;
  return { reference: ref.id, current: active.id, counts, camera, controlsHeight, sampled: crop.width * crop.height };
}
