import assert from "node:assert/strict";
import { measureSpot } from "../../scripts/qa/cytassist_canvas.mjs";

const camera = async (viewer) => JSON.parse(await viewer.getAttribute("data-camera"));

async function verifyRegionSearch({ dialog, panes, expect, report, screenshot }) {
  const [reference, target] = panes;
  // Section 2 → 1. Independent CSC columns and entropy identity in
  // engine/tests/test_cytassist_measured_regions.py. Both sections reuse this barcode.
  assert.equal(reference.target.barcode, "GTAGACCTGTCAACCA-1");
  const field = reference.pane.getByRole("textbox", { name: "Spot barcode for section-2", exact: true });
  await field.fill(reference.target.barcode);
  await field.press("Enter");
  await dialog.getByRole("button", { name: "Find regions by expression" }).click();
  const ranks = dialog.locator("button[data-region-distance]");
  await ranks.first().waitFor();
  await expect(ranks).toHaveCount(5);
  const checkRegion = async ({ pane, viewer, expected }, barcode, library, umi) => {
    const header = pane.locator("[data-region-center]");
    await expect(header).toHaveAttribute("data-region-center", barcode);
    await expect(header).toHaveAttribute("data-region-total", String(library));
    await expect(header).toHaveAttribute("data-region-umi", String(umi));
    await expect(viewer).toHaveAttribute("data-spot-region-selected-count", "7");
    await expect(viewer).toHaveAttribute("data-spot-selected", barcode);
    await expect(viewer).toHaveAttribute("data-prepared", "true");
    const { x, y } = expected.positions[barcode];
    const actual = await camera(viewer);
    assert.ok(Math.abs(actual.x - x) < 1e-6 && Math.abs(actual.y - y) < 1e-6,
      "The selected seven-spot region must center on the original section image");
  };
  const expected = [
    ["CAGTTGCGACTTCTCG-1", 0.16638198187368122, 234869, 899],
    ["CATCGGCCTGCATATC-1", 0.17221081680640724, 200407, 792],
    ["TGGTGCCTAGCACGGC-1", 0.17482318674194783, 225249, 755],
    ["ATAAGTACCACGAGTT-1", 0.18366873740938766, 216576, 635],
    ["CTACCTTATCAACTGA-1", 0.1842566549464979, 203170, 602],
  ];
  for (const [index, [barcode, distance, library, umi]] of expected.entries()) {
    const button = ranks.nth(index);
    await expect(button).toHaveAttribute("data-region-center", barcode);
    assert.ok(Math.abs(Number(await button.getAttribute("data-region-distance")) - distance) < 1e-12);
    await button.click();
    await expect(button).toHaveAttribute("aria-pressed", "true");
    await checkRegion(reference, reference.target.barcode, 179919, 721);
    await checkRegion(target, barcode, library, umi);
  }
  await screenshot("measured-regions");
  await dialog.getByRole("button", { name: "Inspect counts" }).click();
  const counts = dialog.getByRole("region", { name: "Region measurements" });
  await expect(counts).toBeFocused();
  const numbers = counts.locator('[data-region-feature="ENSMUSG00000070570"] td');
  await expect(numbers.nth(0)).toHaveText("721");
  await expect(numbers.nth(2)).toHaveText("602");
  await screenshot("measured-region-counts");
  await counts.getByRole("button", { name: "Back to images" }).click();
  await expect(ranks.last()).toBeFocused();
  await dialog.getByRole("button", { name: "Clear ranking" }).click();
  await expect(counts).toHaveCount(0);
  report.checks.push("Measured regions: section-2 to section-1 top five, JS distances, raw Slc17a7 and library totals, both image centers");
}

async function projectLandmark(viewer, target, diameter, dpr) {
  const canvas = viewer.locator("canvas");
  // ResizeObserver can update CSS layout one paint before the backing store.
  // Capture the camera and fitted canvas together in the displayed frame.
  const { box, current } = await canvas.evaluate(async (element, ratio) => {
    const end = performance.now() + 10_000;
    do {
      await new Promise(resolve => requestAnimationFrame(resolve));
      const rect = element.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0 &&
          element.width === Math.round(rect.width * ratio) &&
          element.height === Math.round(rect.height * ratio)) {
        return { box: { left: rect.left, top: rect.top, width: rect.width, height: rect.height,
          backingWidth: element.width, backingHeight: element.height },
          current: JSON.parse(element.closest("[data-camera]").dataset.camera) };
      }
    } while (performance.now() < end);
    throw new Error("The split canvas did not reach its displayed pixel dimensions.");
  }, dpr);
  const scale = current.scale * dpr;
  // These 10x fixture PNGs have square source pixels. The target and
  // diameter come from the independent Space Ranger file readback.
  const x = box.width / 2 + (target.x - current.x) * current.scale;
  const y = box.height / 2 + (target.y - current.y) * current.scale;
  return { canvas, box, current, x, y,
    projection: { x: x * dpr, y: y * dpr, scale, diameter: diameter * scale } };
}

export async function verifySplitCanvases({
  page, expect, panel, bindings, featureId, settledPixels, frameAfterPaint, save, screenshot, report,
}) {
  const [active, comparison] = bindings;
  const opener = panel.getByRole("button", { name: "Compare registered images", exact: true });
  const primary = page.locator(`main [data-viewer-source="${active.source.id}"]`).filter({ visible: true });
  const primaryCamera = await primary.getAttribute("data-camera");
  await opener.click();
  const dialog = page.getByRole("dialog", { name: "Compare spatial expression", exact: true });
  const overlayToggle = dialog.getByRole("checkbox", { name: "Spot overlay", exact: true });
  await expect(dialog).toBeVisible();
  await overlayToggle.check();
  await dialog.getByRole("checkbox", { name: "Show excluded", exact: true }).uncheck();
  await dialog.getByRole("slider", { name: "Comparison spot opacity", exact: true }).fill("1");
  await dialog.getByRole("combobox", { name: "Comparison color transform", exact: true }).selectOption("linear");

  const panes = await Promise.all([active, comparison].map(async (binding, index) => {
    const slot = index === 0 ? "active" : "comparison";
    const pane = dialog.locator(`[data-cytassist-split-pane="${slot}"]`);
    const viewer = pane.locator(`[data-viewer-source="${binding.source.id}"]`);
    const nav = viewer.getByRole("group", { name: "Image navigation", exact: true });
    const { expected, section } = binding;
    const summary = expected.features[featureId];
    for (const [attribute, value] of [
      ["data-section-record", section.id],
      ["data-source-sha", expected.file_sha256.hires_image],
      ["data-matrix-sha", expected.file_sha256.matrix],
      ["data-feature-id", featureId],
      ["data-total-umi", summary.total_umi],
      ["data-positive-spots", summary.positive_spots],
      ["data-zero-spots", summary.zero_spots],
    ]) await expect(pane).toHaveAttribute(attribute, String(value));
    await expect(viewer).toHaveAttribute("data-prepared", "true");
    await expect(viewer).toHaveAttribute("data-spot-feature-id", featureId);
    await expect(viewer).toHaveAttribute("data-spot-section", section.id);
    await expect(viewer).toHaveAttribute("data-spot-source-sha", expected.file_sha256.hires_image);
    await expect(viewer).toHaveAttribute("data-spot-count", String(expected.in_tissue_count));
    const max = Math.max(...Object.values(expected.positions).map((position) => position.umis[featureId] ?? 0));
    const target = expected.positions[expected.controls.repeat_positive];
    return { pane, viewer, nav, expected, target, max };
  }));

  // A carried-in selection has a larger focus ring. Keep it off the landmark
  // until the separate selection check so the diameter measures the spot.
  if (await panes[0].viewer.getAttribute("data-spot-selected") === panes[0].target.barcode) {
    const field = panes[0].pane.getByRole("textbox", { name: `Spot barcode for ${active.expected.section_id}`, exact: true });
    await field.fill(active.expected.controls.excluded);
    await field.press("Enter");
    await expect(panes[0].viewer).not.toHaveAttribute("data-spot-selected", panes[0].target.barcode);
  }

  const scale = dialog.getByRole("combobox", { name: "Comparison color scale", exact: true });
  await scale.selectOption("section");
  for (const item of panes) await expect(item.pane).toHaveAttribute("data-scale-max", String(item.max));
  await scale.selectOption("shared");
  for (const item of panes) {
    await expect(item.pane).toHaveAttribute("data-scale-max", String(Math.max(...panes.map((peer) => peer.max))));
  }
  await screenshot("split-fit");

  const dpr = await page.evaluate(() => window.devicePixelRatio);
  for (const [index, { nav, viewer, expected, target }] of panes.entries()) {
    const other = panes[1 - index].viewer;
    const otherBefore = await camera(other);
    await nav.getByRole("button", { name: "Fit image", exact: true }).click();
    const { canvas } = await projectLandmark(viewer, target, expected.spot_diameter_hires_px, dpr);
    await canvas.scrollIntoViewIfNeeded();
    const { box, x, y } = await projectLandmark(viewer, target, expected.spot_diameter_hires_px, dpr);
    await page.mouse.move(box.left + x, box.top + y);
    await page.mouse.down();
    await page.mouse.move(box.left + box.width / 2, box.top + box.height / 2, { steps: 6 });
    await page.mouse.up();
    // Switching from tile progress to image dimensions must not interrupt a pan.
    const moved = await projectLandmark(viewer, target, expected.spot_diameter_hires_px, dpr);
    assert.equal(moved.box.height, box.height, "The image should keep its height through a drag");
    assert.ok(Math.hypot(moved.x - moved.box.width / 2, moved.y - moved.box.height / 2) <= 1,
      "The landmark must follow the pointer to the canvas centre");
    await nav.getByRole("button", { name: "1:1", exact: true }).click();
    for (let click = 0; click < 4; click++) await nav.getByRole("button", { name: "Zoom in", exact: true }).click();
    assert.deepEqual(await camera(other), otherBefore, "Navigating one split canvas must leave the other camera in place");
  }

  for (let pass = 1; pass <= 2; pass++) {
    if (pass === 2) {
      for (const { nav } of panes) await nav.getByRole("button", { name: "Zoom in", exact: true }).click();
    }
    const samples = await Promise.all(panes.map(async ({ viewer, target, expected }) => {
      await expect(viewer).toHaveAttribute("data-prepared", "true");
      const sample = await projectLandmark(viewer, target, expected.spot_diameter_hires_px, dpr);
      const { projection, box } = sample;
      assert.ok(Math.abs(projection.scale - 1.25 ** (3 + pass)) < 1e-12, "Unexpected native-pixel zoom");
      const margin = Math.ceil(projection.diameter / 2) + 5;
      const patch = { left: Math.floor(projection.x) - margin, top: Math.floor(projection.y) - margin,
        width: 2 * margin + 1, height: 2 * margin + 1 };
      assert.ok(patch.left >= 0 && patch.top >= 0 && patch.left + patch.width < box.backingWidth &&
        patch.top + patch.height < box.backingHeight, "Landmark is outside its active canvas");
      return { ...sample, patch };
    }));
    await overlayToggle.uncheck();
    for (const { viewer } of panes) await expect(viewer).not.toHaveAttribute("data-spot-overlay");
    await frameAfterPaint();
    const before = await Promise.all(samples.map(({ canvas, patch, box, current }) =>
      settledPixels(canvas, patch, { box, camera: current })));
    await overlayToggle.check();
    for (const { viewer } of panes) await expect(viewer).toHaveAttribute("data-spot-feature-id", featureId);
    await frameAfterPaint();
    const after = await Promise.all(samples.map(({ canvas, patch, box, current }) =>
      settledPixels(canvas, patch, { box, camera: current })));
    for (const [index, { pane, target, expected }] of panes.entries()) {
      const { canvas, patch, projection, current, box } = samples[index];
      await save(`canvas-split-${expected.section_id}-${pass}.json`, {
        patch, before: before[index], after: after[index], projection, camera: current, box,
      });
      const result = measureSpot(before[index], after[index], patch, projection);
      report.canvas.push({ stage: "split", section_id: expected.section_id, barcode: target.barcode,
        expected_hires_px: { x: target.x, y: target.y }, projection, ...result });
      if (pass === 2) {
        // Scroll may have shifted the whole dialog since projection was sampled.
        await canvas.click({ position: { x: projection.x / dpr, y: projection.y / dpr } });
        const readout = pane.locator(`[data-spot-barcode="${target.barcode}"]`);
        await expect(readout).toHaveAttribute("data-spot-state", "measured");
        await expect(readout).toHaveAttribute("data-spot-umi", String(target.umis[featureId]));
        await expect(readout).toContainText(`${target.umis[featureId]} UMI`);
        await expect(readout).toBeInViewport({ ratio: 0.99 });
        const title = await dialog.locator(".cytassist-comparison-heading").boundingBox();
        const value = await readout.boundingBox();
        assert.ok(value.y >= title.y + title.height - 1, "The spot count must clear the sticky heading");
      }
    }
  }

  for (const { pane, target } of panes) {
    await expect(pane.locator(`[data-spot-barcode="${target.barcode}"]`))
      .toHaveAttribute("data-spot-umi", String(target.umis[featureId]));
  }
  await dialog.getByRole("combobox", { name: "Comparison color transform", exact: true }).selectOption("log1p");
  await expect(dialog).toHaveAttribute("data-transform", "log1p");
  for (const { pane, target } of panes) {
    await expect(pane.locator(`[data-spot-barcode="${target.barcode}"]`))
      .toHaveAttribute("data-spot-umi", String(target.umis[featureId]));
  }

  const imageBounds = () => Promise.all(panes.map(({ viewer }) => viewer.boundingBox()));
  const beforeNormalization = await imageBounds();
  await dialog.getByRole("combobox", { name: "Comparison color transform" }).selectOption("per_10000");
  const maxima = panes.map(({ expected }) => Math.max(...Object.values(expected.positions)
    .map(row => row.library_umi ? 10000 * row.umis[featureId] / row.library_umi : 0)));
  for (const [index, { pane, target }] of panes.entries()) {
    const readout = pane.locator(`[data-spot-barcode="${target.barcode}"]`);
    await expect(readout).toHaveAttribute("data-spot-library-umi", String(target.library_umi));
    await expect(readout).toBeInViewport({ ratio: 0.99 });
    await expect(pane.locator(".cytassist-comparison-legend")).toBeInViewport({ ratio: 0.99 });
    await expect(readout).toHaveAttribute("data-normalized-value", String(10000 * target.umis[featureId] / target.library_umi));
    await expect(pane).toHaveAttribute("data-scale-max", String(Math.max(...maxima)));
    assert.ok(maxima[index] > 0);
  }
  assert.deepEqual(await imageBounds(), beforeNormalization, "Normalization must not shift the tissue images");
  await screenshot("split-selected");
  await scale.selectOption("section");
  for (const [index, { pane }] of panes.entries()) {
    await expect(pane).toHaveAttribute("data-scale-max", String(maxima[index]));
  }

  const { pane, expected } = panes[0];
  const field = pane.getByRole("textbox", { name: `Spot barcode for ${expected.section_id}`, exact: true });
  for (const [barcode, state, umi] of [
    [expected.controls.zero, "measured", "0"],
    [expected.controls.outside_hires ?? expected.controls.excluded, "excluded", null],
  ]) {
    await field.fill(barcode);
    await field.press("Enter");
    const readout = pane.locator(`[data-spot-barcode="${barcode}"]`);
    await expect(readout).toHaveAttribute("data-spot-state", state);
    if (umi === null) await expect(readout).not.toHaveAttribute("data-spot-umi");
    else await expect(readout).toHaveAttribute("data-spot-umi", umi);
  }
  if (expected.controls.outside_hires) {
    await expect(pane.locator(`[data-spot-barcode="${expected.controls.outside_hires}"]`))
      .toContainText("center outside image");
  }
  await screenshot("split-inspected");
  await verifyRegionSearch({ dialog, panes, expect, report, screenshot });
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(opener).toBeFocused();
  await expect(primary).toHaveAttribute("data-camera", primaryCamera);
  report.checks.push("Split view: both native canvases independently reproject 10x landmarks at two zooms and retain section-local exact UMI inspection");
}
