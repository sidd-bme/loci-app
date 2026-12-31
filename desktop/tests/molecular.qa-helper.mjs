/** Optional real-data stages for cytassist-spots.qa.mjs. Both inputs are public QA fixtures. */
import assert from "node:assert/strict";
import { fileMenuAction } from "./workbench-qa-helpers.mjs";

async function openWindow(app, page, launch, report) {
  const waiting = app.waitForEvent("window");
  await launch();
  const child = await waiting;
  child.setDefaultTimeout(25000);
  child.on("pageerror", error => report.renderer_errors.push({ stage: "molecular", message: error.message }));
  child.on("request", request => {
    if (/^https?:/u.test(request.url())) report.renderer_network_requests.push({ stage: "molecular", url: request.url() });
  });
  const root = child.getByRole("main", { name: "Molecular data" });
  await root.waitFor();
  assert.notEqual(page, child);
  assert.ok(await child.evaluate(() => !!window.lociMolecular && !window.lociResearch));
  assert.ok(await page.evaluate(() => !window.lociMolecular && !!window.lociResearch));
  assert.equal(await page.locator("dialog[open].molecular").count(), 0);
  assert.ok(await app.evaluate(({ BrowserWindow, screen }) => {
    const windows = BrowserWindow.getAllWindows();
    return windows.length === 2 && windows.every(win => !win.isModal() && win.isEnabled() &&
      (!process.env.LOCI_QA_SECONDARY_DISPLAY || screen.getDisplayMatching(win.getBounds()).id !== screen.getPrimaryDisplay().id));
  }));
  return { child, root };
}

async function closeWindow(child, root) {
  const closed = child.waitForEvent("close");
  await button(root, "Close molecular data").click();
  await closed;
}

const button = (root, name) => root.getByRole("button", { name, exact: true });
async function checkSelection(row) {
  const appearance = await row.evaluate(el => {
    const style = getComputedStyle(el);
    return {
      fill: style.backgroundColor,
      shadow: style.boxShadow,
      start: style.borderInlineStartWidth,
      end: style.borderInlineEndWidth,
    };
  });
  assert.notEqual(appearance.fill, "rgba(0, 0, 0, 0)", "The selected row needs a visible tint");
  assert.equal(appearance.start, appearance.end, "Selection has no one-sided border");
  assert.equal(appearance.shadow, "none", "Selection has no inset stripe");
}

async function marker(dialog, name, id, expect) {
  const field = dialog.getByRole("combobox", { name: "Feature", exact: true });
  await field.fill(name);
  await checkSelection(dialog.locator(".mol-picker [role=option][aria-selected=true]"));
  await dialog.getByRole("option", { name: new RegExp(id) }).click();
  await expect(dialog.locator(".mol-grid")).toHaveAttribute("data-marker", id);
}

export async function welcomeMolecules({ app, page, expect, pick, screenshot: capture, digest, report, bundle }) {
  const sha = await digest(bundle);
  assert.equal(sha, "c4d028676e8b74d0241f77306685d12c237acb9d7ded7d41333ca9398ddc56bf");
  await pick("Open molecular data", [bundle]);
  const { child, root: dlg } = await openWindow(app, page, () => button(page, "Open molecular data").click(), report);
  const screenshot = name => capture(name, child);
  await expect(dlg.locator(".mol-xenium")).toBeVisible({ timeout: 25000 });
  await expect(dlg.locator(".mol-heading")).toContainText("36 cells, 1,985 detections");
  await expect(dlg.locator(".mol-stat strong")).toHaveText(["352", "51", "269"]);
  await expect(dlg.locator(".mol-dapi circle.counted")).toHaveCount(65);
  await button(dlg, "Next").click();
  const readout = dlg.locator("[data-molecule]");
  await expect(readout).toHaveAttribute("data-molecule", "281474976711277");
  await expect(readout).toContainText("niehkpen-1");
  await expect(readout).toContainText("X 409.25 µm");
  await expect(readout).toContainText("Q40");
  await screenshot("xenium-defa5");
  await button(dlg, "Compare counts").click();
  await dlg.getByRole("combobox", { name: "Compare with" }).fill("Igha");
  await dlg.getByRole("option", { name: /ENSMUSG00000095079/ }).click();
  await button(dlg, "Sort by Igha count").click();
  await expect(dlg.locator("[data-cell]").first()).toHaveAttribute("data-cell", "jedneilm-1");
  await expect(button(dlg, "niehkpen-1, Defa5 65, Igha 0")).toHaveAttribute("aria-pressed", "true");
  await expect(readout).toHaveAttribute("data-molecule", "281474976711277");
  await button(dlg, "jedneilm-1, Defa5 9, Igha 26").click();
  await expect(dlg.locator(".mol-dapi circle.counted")).toHaveCount(9);
  await button(dlg, "View Igha").click();
  await expect(button(dlg, "jedneilm-1, Igha 26, Defa5 9")).toHaveAttribute("aria-pressed", "true");
  await expect(dlg.locator(".mol-dapi circle.counted")).toHaveCount(26);
  await expect(readout).toHaveCount(0);
  await screenshot("paired-counts");
  // Simulate an unrelated display leaving. No system display settings change.
  await app.evaluate(({ screen }) => { screen.emit("display-removed", {}, { id: -1 }); });
  await expect(button(dlg, "jedneilm-1, Igha 26, Defa5 9")).toHaveAttribute("aria-pressed", "true");
  await expect(dlg.locator(".mol-dapi circle.counted")).toHaveCount(26);
  report.checks.push("Simulated display removal kept the live molecular window, cell and paired markers");
  const win = await app.browserWindow(child);
  const original = await win.evaluate(w => w.getBounds());
  try {
    for (const width of [760, 540]) {
      await win.evaluate((w, width) => w.setBounds({ width, height: 685 }), width);
      await child.waitForFunction(width => window.innerWidth <= width, width);
      const layout = await dlg.evaluate(root => {
        const list = root.querySelector(".mol-list");
        const row = list.querySelector("button[data-cell][aria-pressed=true]");
        const image = root.querySelector(".mol-dapi").getBoundingClientRect();
        const bounds = list.getBoundingClientRect();
        const labels = [...list.querySelectorAll(":scope > div > button > span:first-child")];
        const arrow = list.querySelector(":scope > div > button[aria-pressed=true] > [aria-hidden]");
        const complete = node => node.clientWidth > 0 && node.scrollWidth <= node.clientWidth;
        return {
          labelsFit: labels.length === 2 && labels.every(complete) && arrow && complete(arrow),
          adjacent: bounds.right <= image.left && image.top < bounds.bottom && image.bottom > bounds.top,
          endSpace: bounds.right - row.lastElementChild.getBoundingClientRect().right,
          overflow: root.getBoundingClientRect().right > window.innerWidth || image.right > window.innerWidth ||
            root.scrollWidth > root.clientWidth || list.scrollWidth > list.clientWidth,
        };
      });
      await expect(dlg.locator(".mol-list button[data-cell][aria-pressed=true]")).toBeInViewport({ ratio: 0.95 });
      await checkSelection(dlg.locator(".mol-list button[data-cell][aria-pressed=true]"));
      await screenshot(width === 760 ? "paired-counts-narrow" : "paired-counts-minimum");
      assert.ok(layout.labelsFit && layout.adjacent && layout.endSpace >= 12 && !layout.overflow, JSON.stringify(layout));
      const mask = dlg.locator(".mol-dapi");
      const at = await mask.boundingBox();
      const dots = mask.locator("circle.counted");
      const index = await dots.evaluateAll(nodes => nodes.findIndex(dot => {
        const r = dot.getBoundingClientRect();
        return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === dot;
      }));
      assert.ok(index >= 0);
      const transcript = await dots.nth(index).getAttribute("data-transcript");
      await dots.nth(index).click();
      await expect(button(dlg, "Detections")).toHaveAttribute("aria-pressed", "true");
      await expect(readout).toHaveAttribute("data-molecule", transcript);
      await expect(readout).toBeInViewport({ ratio: 0.95 });
      await expect(readout).toContainText("Counted in this cell");
      assert.deepEqual(await mask.boundingBox(), at);
      await screenshot("detection-beside-cell-" + width);
      await button(dlg, "Cells").click();
      await expect(button(dlg, "jedneilm-1, Igha 26, Defa5 9")).toHaveAttribute("aria-pressed", "true");
      await button(dlg, "Detections").click();
      await expect(readout).toHaveAttribute("data-molecule", transcript);
      await button(dlg, "Cells").click();
    }
  } finally {
    await win.evaluate((w, bounds) => w.setBounds(bounds), original);
    await win.dispose();
  }
  await button(dlg, "View Defa5").click();
  await button(dlg, "Remove comparison").click();
  await button(dlg, "niehkpen-1, 65 counted").click();
  const display = dlg.getByLabel("Molecules to display");
  await display.selectOption("hidden");
  await expect(dlg.locator(".mol-dapi circle")).toHaveCount(0);
  await expect(dlg.locator(".mol-dapi image")).toBeVisible();
  await display.selectOption("cell");
  await expect(dlg.locator(".mol-dapi circle")).toHaveCount(65);
  await button(dlg, "Next").click();
  await screenshot("xenium-selected-cell");
  await display.selectOption("nearby");
  const low = dlg.getByRole("checkbox", { name: "Show below Q20" });
  await low.check();
  assert.ok(await dlg.locator(".mol-dapi circle.low").count() > 0);
  await expect(dlg.locator(".mol-dapi circle.counted")).toHaveCount(65);
  await low.uncheck();
  // Check an original Q40 transcript in a neighbouring cell against the source Parquet row.
  const neighbouring = dlg.locator('[data-transcript="281474976711291"]');
  await expect(neighbouring).toHaveClass("other");
  await neighbouring.click();
  await button(dlg, "Show cell hbpoaeic-1").click();
  await expect(button(dlg, "hbpoaeic-1, 59 counted")).toHaveAttribute("aria-pressed", "true");
  await expect(readout).toHaveAttribute("data-molecule", "281474976711291");
  await expect(neighbouring).toHaveClass("counted");
  await screenshot("xenium-neighbour");
  const search = dlg.getByRole("searchbox");
  await search.fill("aaamobki-1");
  await button(dlg, "aaamobki-1, 0 counted").click();
  await expect(dlg.locator(".mol-dapi circle.counted")).toHaveCount(0);
  await expect(readout).toHaveCount(0);
  await search.fill("");
  await marker(dlg, "Igha", "ENSMUSG00000095079", expect);
  await expect(dlg.locator(".mol-stat strong").first()).toHaveText("95");
  await dlg.locator("[data-cell]").first().click();
  await expect(dlg.locator(".mol-dapi circle.counted")).toHaveCount(26);
  await dlg.locator("summary").click();
  await expect(dlg.locator(".mol-provenance")).toContainText(sha);
  await screenshot("xenium-igha");
  await closeWindow(child, dlg);
  assert.equal(await digest(bundle), sha);
  report.xenium = { sha256: sha, defa5: { assigned: 352, outside: 51, below_q20: 269, "niehkpen-1": 65, "aaamobki-1": 0 },
    igha: 95, paired: { "jedneilm-1": { Defa5: 9, Igha: 26 } } };
}

async function brushLeftHalf(child, dlg, expect) {
  const box = await dlg.locator(".mol-chart canvas").boundingBox();
  await child.mouse.move(box.x + 1, box.y + 1);
  await child.mouse.down();
  await child.mouse.move(box.x + box.width * 0.5, box.y + box.height - 1, { steps: 6 });
  await child.mouse.up();
  await expect(button(dlg, "Clear selection")).toBeVisible();
}

async function compactWorkspace({ app, child, expect, dlg, image, row, detail, screenshot }) {
  const win = await app.browserWindow(child);
  const original = await win.evaluate(w => w.getBounds());
  const total = await image.getAttribute("data-spot-count");
  try {
    for (const width of [760, 540]) {
      await win.evaluate((w, width) => w.setBounds({ width, height: 685 }), width);
      await child.waitForFunction(width => window.innerWidth <= width, width);
      await expect(row).toBeInViewport({ ratio: 0.95 });
      await checkSelection(row);
      await screenshot("anndata-side-" + width);
      await expect(detail).toBeInViewport({ ratio: 0.95 });
      await expect(button(detail, "Show in study")).toBeInViewport({ ratio: 1 });
      const matrix = dlg.getByRole("combobox", { name: "Matrix", exact: true });
      assert.ok(await matrix.evaluate(el => {
        const style = getComputedStyle(el);
        const ctx = document.createElement("canvas").getContext("2d");
        ctx.font = [style.fontWeight, style.fontSize, style.fontFamily].join(" ");
        const available = el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
        return ctx.measureText(el.selectedOptions[0].text).width <= available;
      }), "Show the full matrix name beside the selected feature");
      assert.ok(await detail.locator("strong").evaluate(el => {
        const text = document.createRange();
        text.selectNodeContents(el);
        return new Set([...text.getClientRects()].map(rect => rect.top)).size === 1;
      }), "Keep the example's section, barcode and suffix together");
      await expect(image).toBeInViewport({ ratio: 0.95 });
      const sort = dlg.locator(".mol-list > div");
      assert.ok(await sort.evaluate(el => getComputedStyle(el).backgroundColor === getComputedStyle(el.closest(".mol-panel")).backgroundColor));
      const header = await sort.boundingBox();
      assert.ok(header.y + header.height <= (await row.boundingBox()).y + 1);
      const bounds = await image.boundingBox();
      assert.ok(bounds.x + bounds.width <= (await row.boundingBox()).x);
      const at = JSON.parse(await image.getAttribute("data-camera"));
      await button(dlg, "Plot & summary").click();
      await expect(image).toBeHidden();
      await expect(dlg.locator(".mol-chart canvas")).toBeInViewport({ ratio: 0.95 });
      await expect(row).toHaveAttribute("aria-pressed", "true");
      await screenshot("anndata-plot-" + width);
      if (width === 540) await brushLeftHalf(child, dlg, expect);
      await button(dlg, "Tissue").click();
      await expect(image).toBeVisible();
      assert.deepEqual(JSON.parse(await image.getAttribute("data-camera")), at);
      if (width === 540) {
        const selected = Number(await image.getAttribute("data-spot-count"));
        assert.ok(selected > 0 && selected < Number(total));
        const count = selected.toLocaleString("en-US");
        await expect(dlg.locator(".mol-observations h3")).toHaveText(`${count} of ${count} selected mapped`);
        await button(dlg, "Clear selection").click();
        await expect(image).toHaveAttribute("data-spot-count", total);
      }
      assert.ok(await dlg.evaluate(root => [root, ...root.querySelectorAll(".mol-panel, .mol-list, .mol-view")]
        .every(el => el.scrollWidth <= el.clientWidth)));
    }
  } finally {
    await win.evaluate((w, bounds) => w.setBounds(bounds), original);
    await win.dispose();
  }
}

export async function linkedObservations({ app, page, inspected, viewport, expect, pick, screenshot: capture, digest, report, h5ad, bindings, primary, cold = false }) {
  const sha = await digest(h5ad);
  await pick("Open molecular data", [h5ad]);
  const { child, root: dlg } = await openWindow(app, page, () => cold
    ? fileMenuAction(page, "Open molecular data…") : button(page, "Molecular data…").click(), report);
  const screenshot = name => capture(name, child);
  const grid = dlg.locator(".mol-grid");
  const tissue = dlg.getByRole("combobox", { name: "Link tissue" });
  const matrix = dlg.getByRole("combobox", { name: "Matrix" });
  const search = dlg.getByRole("searchbox");
  const image = dlg.locator(".mol-image .image-viewport");
  await expect(grid).toHaveAttribute("data-marker", primary, { timeout: 25000 });
  await expect(dlg.locator(".mol-heading")).toContainText("4,545 observations");
  if (!cold) {
    await expect(dlg.locator(".mol-summary tbody tr")).toHaveCount(2);
    await screenshot("anndata-overview");
    const sample = dlg.getByRole("combobox", { name: "Sample" });
    await sample.selectOption(bindings[1].expected.sample_id);
    await expect(dlg.locator(".mol-chart strong")).toContainText("2,235 observations");
    await marker(dlg, "Mbp", "ENSMUSG00000041607", expect);
    await marker(dlg, "Gad1", "ENSMUSG00000070880", expect);
    await marker(dlg, "Slc17a7", primary, expect);

    // A brush in the second sample must stay empty on the first image, even after removing the sample filter.
    await brushLeftHalf(child, dlg, expect);
    const count = await dlg.locator(".mol-summary tbody td:nth-child(2)").innerText();
    const n = Number(count.replaceAll(",", ""));
    assert.ok(n > 0 && n < bindings[1].expected.in_tissue_count);
    const id = await dlg.locator("[data-observation]").first().getAttribute("data-observation");
    const prefix = bindings[1].section.section_id + ":";
    assert.ok(id.startsWith(prefix) && bindings[1].expected.positions[id.slice(prefix.length)]?.in_tissue);
    await search.fill(id);
    const row = dlg.locator(`[data-observation="${id}"]`);
    await row.click();
    await tissue.selectOption(bindings[0].section.id);
    await expect(image).toHaveAttribute("data-spot-count", "0");
    await expect(sample).toHaveValue(bindings[1].expected.sample_id);
    await sample.selectOption("");
    await expect(dlg.locator(".mol-observations h3")).toHaveText(`0 of ${count} selected mapped`);
    await expect(image).toHaveAttribute("data-spot-count", "0");
    await expect(dlg.locator("[data-observation], [data-selected-observation]")).toHaveCount(0);
    await tissue.selectOption(bindings[1].section.id);
    await expect(image).toHaveAttribute("data-spot-count", String(n));
    await expect(image).toHaveAttribute("data-spot-selected", id.slice(prefix.length));
    await expect(dlg.locator(".mol-observations h3")).toHaveText(`${count} of ${count} selected mapped`);
    await expect(search).toHaveValue(id);
    await expect(row).toHaveAttribute("aria-pressed", "true");
    await screenshot("anndata-brush-before-link");
    await tissue.selectOption("");
    await expect(dlg.locator(".mol-observations h3")).toHaveText(`${count} selected`);
    await expect(row).toHaveAttribute("aria-pressed", "true");
    await button(dlg, "Clear search").click();
    await button(dlg, "Clear selection").click();
    report.checks.push(`Brush before linking kept ${id} and mapped 0 then ${n} of ${n} selected observations`);
  }
  const paired = [];
  for (const { section, expected } of cold ? bindings.slice(1) : bindings) {
    await tissue.selectOption(section.id);
    await expect(image).toHaveAttribute("data-spot-section", section.id);
    await expect(image).toHaveAttribute("data-spot-count", String(expected.in_tissue_count));
    await expect(image).toHaveAttribute("data-prepared", "true");
    await expect(dlg.locator(".mol-image .cytassist-colorbar")).toHaveCSS("background-image", /linear-gradient/);
    await expect(dlg.locator(".mol-image .cytassist-colorbar-labels")).toHaveCSS("display", "flex");
    await expect(dlg.locator(".mol-scale")).toContainText("File range");
    const code = expected.controls.repeat_positive;
    const spot = expected.positions[code];
    const id = section.section_id + ":" + code;
    const raw = spot.umis[primary];
    const value = Math.log1p(10000 * raw / spot.library_umi);
    await search.fill(code);
    const row = dlg.locator(`[data-observation="${id}"]`);
    await expect(row).toHaveCount(1);
    await expect(dlg.locator(".mol-list > div > span").first()).toHaveText("Barcode");
    await expect(row.locator("span").first()).toHaveText(code);
    await expect(row.locator("span").first()).toHaveAttribute("title", id);
    await expect(row.locator("span").nth(1)).toHaveText(String(Number(value.toPrecision(6))));
    await row.click();
    await expect(image).toHaveAttribute("data-spot-selected", code);
    const detail = dlg.locator("[data-selected-observation]");
    await expect(detail).toContainText(`Registered ${raw} raw UMIs`);
    const exact = (await detail.getByText(/^X = /u).innerText()).match(/^X = (\S+)$/u);
    assert.ok(exact && Math.abs(Number(exact[1])-value) < 1e-12, `Expected ${value}, saw ${await detail.innerText()}`);
    if (!cold) {
      const overlay = dlg.getByLabel("Raw UMI spots");
      await overlay.uncheck();
      await expect(image).not.toHaveAttribute("data-spot-overlay");
      await overlay.check();
      await expect(image).toHaveAttribute("data-spot-selected", code);
      await button(image, "Zoom in").click();
      await screenshot("anndata-linked-" + section.section_id);
      const at = JSON.parse(await image.getAttribute("data-camera"));
      await button(dlg, "Show in study").click();
      const binding = bindings.find(b => b.section.id === section.id);
      await inspected(binding, code, "measured", primary);
      await expect(viewport(binding.source)).toHaveAttribute("data-spot-selected", code);
      await capture("study-revealed-" + section.section_id);
      if (section === bindings[0].section) {
        // A highlighted result in the same section must not replace an explicit handoff.
        const gene = page.getByRole("combobox", { name: "Search gene by feature ID or symbol" });
        await gene.fill("Mbp");
        await gene.press("Enter");
        await expect(page.locator('[data-feature-id="ENSMUSG00000041607"]')).toBeVisible();
        await button(dlg, "Show in study").click();
        await expect(gene).toHaveValue(primary);
        await expect(gene).toHaveAttribute("aria-expanded", "false");
        await gene.press("Enter");
        await expect(page.getByRole("listbox", { name: "Matching CytAssist features" })
          .locator(`[data-feature-id="${primary}"]`)).toBeVisible();
        await gene.press("Escape");
        await inspected(binding, code, "measured", primary);
      }
      await button(page, "Molecular data…").click();
      assert.equal(app.windows().length, 2, "Opening again should focus the existing molecular window");
      await expect(row).toHaveAttribute("aria-pressed", "true");
      assert.deepEqual(JSON.parse(await image.getAttribute("data-camera")), at);
      (report.molecular_navigation ??= []).push({ section: section.id, id, raw, native: true });
    }
    const zoom = JSON.parse(await image.getAttribute("data-camera")).scale;
    await matrix.selectOption("layers/counts");
    await expect(detail.getByText(`layers/counts = ${raw}`, { exact: true })).toBeVisible();
    await expect(detail.getByText(`Registered ${raw} raw UMIs`, { exact: true })).toBeVisible();
    await expect(image).toHaveAttribute("data-prepared", "true");
    assert.equal(JSON.parse(await image.getAttribute("data-camera")).scale, zoom);
    paired.push({ id, value, raw });
    if (!cold) {
      await search.fill("");
      await expect(image).not.toHaveAttribute("data-spot-selected");
      const native = image.getByLabel("Source image and bound annotations", { exact: true });
      const box = await native.boundingBox();
      const camera = JSON.parse(await image.getAttribute("data-camera"));
      await child.mouse.click(box.x+box.width/2+(spot.x-camera.x)*camera.scale,
        box.y+box.height/2+(spot.y-camera.y)*camera.scale);
      await expect(detail).toHaveAttribute("data-selected-observation", id);
      await expect(row).toHaveAttribute("aria-pressed", "true");
      const other = bindings.find(b => b.section.id !== section.id);
      await tissue.selectOption(other.section.id);
      await expect(image).toHaveAttribute("data-spot-section", other.section.id);
      await marker(dlg, "Mbp", "ENSMUSG00000041607", expect);
      await search.fill("hides-the-target");
      await expect(row).toHaveCount(0);
      await button(page, "Find in molecular data").click();
      await expect(tissue).toHaveValue(section.id);
      await expect(grid).toHaveAttribute("data-marker", primary);
      await expect(detail).toHaveAttribute("data-selected-observation", id);
      await expect(detail.getByText(`layers/counts = ${raw}`, { exact: true })).toBeVisible();
      await expect(detail.getByText(`Registered ${raw} raw UMIs`, { exact: true })).toBeVisible();
      await expect(row).toHaveAttribute("aria-pressed", "true");
      await expect(image).toHaveAttribute("data-spot-selected", code);
      await expect(search).toHaveValue("");
      assert.equal(app.windows().length, 2);
      await expect(row).toBeInViewport({ ratio: 0.95 });
      const order = dlg.getByRole("button", { name: "Sort by value" });
      await expect(order).toHaveAttribute("title", "layers/counts");
      assert.ok(await order.evaluate(el => el.scrollWidth <= el.clientWidth));
      await screenshot("anndata-return-" + section.section_id);
      if (section === bindings[0].section) {
        await compactWorkspace({ app, child, expect, dlg, image, row, detail, screenshot });
        report.checks.push("Tissue, plot and selected values stayed linked at 760 and 540 px");
      }
      report.molecular_navigation.at(-1).return_matrix = await matrix.inputValue();
      await matrix.selectOption("X");
      await expect(grid).toHaveAttribute("data-matrix", "X");
    }
  }
  if (!cold) {
    await brushLeftHalf(child, dlg, expect);
    const count = Number(await image.getAttribute("data-spot-count"));
    assert.ok(count > 0 && count < bindings[1].expected.in_tissue_count);
    await expect(dlg.locator(".mol-chart strong")).toContainText(count.toLocaleString("en-US") + " selected");
    await screenshot("anndata-brush");
    await button(dlg, "Clear selection").click();
    await expect(image).toHaveAttribute("data-spot-count", String(bindings[1].expected.in_tissue_count));
    report.anndata = { sha256: sha, paired, brush: count };
  } else {
    assert.equal(sha, report.anndata.sha256);
    assert.deepEqual(paired, report.anndata.paired.slice(1));
    report.anndata.reopened = true;
  }
  await closeWindow(child, dlg);
  if (!cold) {
    await pick("Find study spot in AnnData", [h5ad]);
    const again = await openWindow(app, page, () => button(page, "Find in molecular data").click(), report);
    await expect(again.root.locator("[data-selected-observation]")).toHaveAttribute(
      "data-selected-observation", paired.at(-1).id, { timeout: 25000 });
    await expect(again.root.locator("[data-selected-observation]")).toContainText(`Registered ${paired.at(-1).raw} raw UMIs`);
    report.anndata.opened_from_tissue = true;
    await closeWindow(again.child, again.root);
  }
  assert.equal(await digest(h5ad), sha);
}
