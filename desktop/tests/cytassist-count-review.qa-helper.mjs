import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";

const button = (scope, name) => scope.getByRole("button", { name, exact: true });

export async function drawCountRectangle({ page, card, viewer, expect, api, source, points, label, count }) {
  await button(card, count === 1 ? "Draw region" : "Draw comparison region").click();
  await expect(button(page, "Back to counts")).toBeFocused();
  const tools = page.locator(".source-annotations");
  await expect(button(tools, "Rectangle")).toBeInViewport();
  await button(tools, "Rectangle").click();
  await expect(viewer).toHaveAttribute("data-prepared", "true");
  await expect(viewer).toHaveAttribute("data-spot-overlay", /.+/u);
  if (count === 1) {
    // Preserve fractional coordinates exactly to put a measured landmark on a corner.
    const coordinates = tools.locator(".annotation-coordinate-entry");
    await coordinates.locator("summary").click();
    for (const { x, y } of points) {
      await coordinates.getByLabel("X (px)", { exact: true }).fill(String(x));
      await coordinates.getByLabel("Y (px)", { exact: true }).fill(String(y));
      await button(coordinates, "Add point").click();
    }
    await expect(coordinates.getByRole("status")).toContainText("2 placed");
  } else {
    await expect(viewer).toHaveAttribute("data-spot-region-id", /.+/u);
    await button(viewer, "Fit image").click();
    await expect.poll(() => viewer.evaluate(element => {
      const camera = JSON.parse(element.dataset.rasterCamera);
      return camera.scale * 2000 <= element.getBoundingClientRect().height + 1;
    })).toBe(true);
    const [start, end] = await viewer.evaluate((element, coords) => {
      const camera = JSON.parse(element.dataset.rasterCamera);
      const canvas = element.querySelector('canvas[aria-label="Source image and bound annotations"]');
      const box = canvas.getBoundingClientRect();
      return coords.map(point => {
        const x = box.left + box.width / 2 + (point.x - camera.x) * camera.scale;
        const y = box.top + box.height / 2 + (point.y - camera.y) * camera.scale;
        return { x, y, visible: document.elementFromPoint(x, y) === canvas };
      });
    }, points);
    assert.ok(start.visible && end.visible, "Drawing endpoints must be on the unobstructed tissue canvas");
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(end.x, end.y, { steps: 8 });
    await page.mouse.up();
  }
  await tools.getByLabel("Annotation label", { exact: true }).fill(label);
  await button(tools, "Save annotation").click();
  await expect(tools.getByText(`${count} saved`, { exact: true })).toBeVisible();
  const saved = await api("execute", ["source_annotations", { source_id: source.id }]);
  const region = saved.annotations.find(item => item.label === label);
  assert.equal(region.kind, "rectangle");
  await button(page, "Back to counts").click();
  await expect(card).toBeVisible();
  return { region, revision: saved.revision };
}

export async function verifyCountReview({ binding, feature, original, page, expect, panel, viewer, api, output,
  inspected, pick, digest, report }) {
  const { source, expected } = binding;
  await expect(page.locator(`.research-sources [data-source-id="${source.id}"] .source-browser__dimensions`))
    .toContainText(expected.section_id);
  const card = panel.locator("[data-cytassist-region-card]");
  const saved = card.getByLabel("Saved count", { exact: true });
  const summary = card.locator("[data-cytassist-region-summary]");
  await expect(saved).toHaveValue(original.ref.count_sha256);
  await expect(summary).toHaveAttribute("data-cytassist-region-total-umi", String(original.data.summary.total_umi));
  const [a, , b] = original.data.provenance.region.points;
  const { region, revision } = await drawCountRectangle({
    page, card, viewer, expect, api, source, count: 2, label: "Shifted boundary",
    points: [a, b].map(p => ({ x: p.x + 50, y: p.y })),
  });
  const [min, , max] = region.points;
  for (const [actual, target] of [[min, a], [max, b]]) {
    assert.ok(Math.abs(actual.x - target.x - 50) < 6 && Math.abs(actual.y - target.y) < 6);
  }
  await expect(saved).toHaveValue(original.ref.count_sha256);
  await expect(card.getByLabel("CytAssist tissue region")).toHaveValue("");
  await card.getByLabel("CytAssist tissue region").selectOption(region.id);
  const old = new Set(original.data.observations.map(row => row.barcode));
  // Recompute inclusion independently from publisher CSV coordinates, HDF5 and the dragged corners.
  const inside = Object.values(expected.positions).filter(({ x, y }) =>
    min.x <= x && x <= max.x && min.y <= y && y <= max.y);
  const revised = new Set(inside.map(row => row.barcode));
  const entered = [...revised].filter(code => !old.has(code)).sort();
  const left = [...old].filter(code => !revised.has(code)).sort();
  const raw = code => expected.positions[code].in_tissue ? expected.positions[code].umis[feature] : null;
  const describe = codes => ({
    positions: codes.length, excluded: codes.filter(c => raw(c) === null).length,
    zeros: codes.filter(c => raw(c) === 0).length, umi: codes.reduce((n, c) => n + (raw(c) ?? 0), 0),
  });
  const after = describe([...revised]);
  assert.equal(original.data.summary.total_umi + describe(entered).umi - describe(left).umi, after.umi);
  const review = card.locator("[data-cytassist-entry-count]");
  await expect(review).toHaveAttribute("data-cytassist-entry-count", String(entered.length));
  await expect(review).toHaveAttribute("data-cytassist-exit-count", String(left.length));
  await expect(review).toHaveAttribute("data-cytassist-comparison-umi", String(after.umi));
  const onScreen = code => viewer.evaluate((element, { x, y }) => {
    const canvas = element.querySelector('canvas[aria-label="Source image and bound annotations"]');
    const box = canvas.getBoundingClientRect();
    const camera = JSON.parse(element.dataset.rasterCamera);
    return Math.abs(x - camera.x) * camera.scale < box.width / 2 &&
      Math.abs(y - camera.y) * camera.scale < box.height / 2;
  }, expected.positions[code]);
  const inspectedKinds = new Set();
  for (const [name, codes] of [["Entered", entered], ["Left", left]]) {
    const { umi } = describe(codes);
    const change = umi === 0 ? "" : name === "Entered" ? "+" : "−";
    await button(review, `${name} ${codes.length} ${change}${umi.toLocaleString()} UMIs`).click();
    const observed = [];
    while (observed.length < codes.length) {
      const rows = review.locator("[data-spot-member]");
      const pageCodes = await rows.evaluateAll(nodes => nodes.map(node => node.dataset.spotMember));
      assert.deepEqual(pageCodes, codes.slice(observed.length, observed.length + 5));
      for (const code of pageCodes) {
        const kind = raw(code) === null ? "excluded" : raw(code) === 0 ? "zero" : "positive";
        const row = button(review, `Inspect spot ${code}`);
        await expect(row).toContainText(kind === "excluded" ? "Excluded" : `${raw(code)} UMI`);
        if (inspectedKinds.has(kind) && inspectedKinds.has(name)) continue;
        await row.click();
        await inspected(binding, code, kind === "excluded" ? "excluded" : "measured", feature);
        await expect(viewer).toHaveAttribute("data-spot-selected", code);
        await expect(viewer).toBeVisible();
        await expect.poll(() => onScreen(code)).toBe(true);
        if (name === "Left" && !inspectedKinds.has(name)) {
          await expect(viewer).toHaveAttribute("data-prepared", "true");
          await page.screenshot({ path: path.join(output, "spot-revealed.png"), scale: "css" });
          report.files_sha256["spot-revealed.png"] = await digest(path.join(output, "spot-revealed.png"));
        }
        await expect(page.locator("dialog[open]")).toHaveCount(0);
        inspectedKinds.add(kind);
        inspectedKinds.add(name);
      }
      if (!observed.length && name === "Entered") {
        await review.scrollIntoViewIfNeeded();
        assert.ok(await card.evaluate(element => element.scrollWidth <= element.clientWidth + 1));
        await page.screenshot({ path: path.join(output, "review.png"), scale: "css" });
        report.files_sha256["review.png"] = await digest(path.join(output, "review.png"));
      }
      observed.push(...pageCodes);
      if (observed.length < codes.length) await button(review, "Next").click();
    }
    assert.deepEqual(observed, codes);
    if (name === "Entered") {
      await button(viewer, "1:1").click();
      for (let i = 0; i < 5; ++i) await button(viewer, "Zoom in").click();
      await expect.poll(() => onScreen(left[0])).toBe(false);
    }
  }
  assert.deepEqual(inspectedKinds, new Set(["Entered", "Left", "positive", "zero", "excluded"]));
  await review.locator("summary").filter({ hasText: "Comparison summary" }).click();
  const text = await review.locator(".cytassist-copy-summary").innerText();
  assert.ok(!text.includes(output) && !text.includes(region.label) && ![...entered, ...left].some(c => text.includes(c)));
  const filename = "reopened-count.json";
  await pick("Export CytAssist region counts", [path.join(output, filename)], "save");
  await button(card, "Export saved count").click();
  await expect(card.getByText(`Saved region counts to ${filename}.`)).toBeVisible();
  const exported = JSON.parse(await fs.readFile(path.join(output, filename), "utf8"));
  assert.deepEqual(exported.provenance.region, original.data.provenance.region);
  assert.deepEqual(exported.summary, original.data.summary);
  assert.deepEqual(exported.observations, original.data.observations);
  assert.equal(exported.provenance.saved_count_sha256, original.ref.count_sha256);
  assert.deepEqual(exported.provenance.saved_count_software, original.data.software);
  report.files_sha256[filename] = await digest(path.join(output, filename));
  const currentPath = path.join(output, "current-count.json");
  await pick("Export CytAssist region counts", [currentPath], "save");
  await button(card, "Export current region").click();
  await expect(card.getByText("Saved region counts to current-count.json.")).toBeVisible();
  const current = JSON.parse(await fs.readFile(currentPath, "utf8"));
  assert.equal(current.provenance.region.annotation_id, region.id);
  assert.equal(current.provenance.region.source_annotations_revision, revision);
  assert.deepEqual(current.provenance.region.points, region.points);
  assert.equal(current.provenance.section.source_sha256, source.sha256);
  assert.equal(current.feature.feature_id, feature);
  assert.equal(current.summary.total_umi, after.umi);
  assert.equal(current.summary.zero_spots, after.zeros);
  assert.equal(current.summary.selected_excluded_count, after.excluded);
  assert.deepEqual(current.observations.map(row => [row.barcode, row.umi]),
    [...revised].sort().map(code => [code, raw(code)]));
  assert.equal((await api("getCytAssistView")).view.region.count_sha256, original.ref.count_sha256);
  report.files_sha256["current-count.json"] = await digest(currentPath);
  await button(card, "Save as new count").click();
  await expect(summary).toHaveAttribute("data-cytassist-region-total-umi", String(after.umi));
  const second = (await api("getCytAssistView")).view.region;
  assert.equal(second.annotation_id, region.id);
  assert.equal(second.annotation_revision, revision);
  assert.notEqual(second.count_sha256, original.ref.count_sha256);
  await expect(saved).toHaveValue(second.count_sha256);
  await saved.selectOption(original.ref.count_sha256);
  await expect(summary).toHaveAttribute("data-cytassist-region-total-umi", String(original.data.summary.total_umi));
  await expect(viewer).toHaveAttribute("data-spot-region-id", original.ref.annotation_id);
  await button(panel, "Save spatial view").click();
  await expect(panel.locator('[data-cytassist-view-status="saved"]')).toBeVisible();
  report.count_review = { revised: second, original: describe([...old]), after, entered: describe(entered), left: describe(left),
    saved: original.ref, revision, corners: [min, max], summary: text };
  report.checks.push("Cold count replay, native rectangle drag, all changed barcodes and raw UMIs, zero/excluded inspection, separate saved and current exports and independent selection of both counts");
}
