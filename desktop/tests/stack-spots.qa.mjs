/** Packaged engineering journey with the public SUT509 Position 1 stack.
 * LOCI_QA_STACK_REFERENCE is scripts/fixtures/stack_spots.py's oracle.json.
 * Requires a fresh LOCI_QA_OUTPUT_ROOT outside Git and the normal packaged
 * app and commit variables. All review actions are simulated in this study.
 */
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { resolvePackagedAppLayout } from "../../scripts/packaged-qa-platform.mjs";
import { close, inside, launch, plainFile, projectRoot, requiredPath, sha256, waitFor, waitForSavedStudyCopy } from "./research-model-workbench.qa.mjs";
import { installAtlasPickers } from "./model-atlas-qa-helpers.mjs";
import { fileMenuAction, selectResultSection, selectWorkbenchTool, waitForSnapshot } from "./workbench-qa-helpers.mjs";

const reference = requiredPath("LOCI_QA_STACK_REFERENCE");
const fixture = path.join(path.dirname(reference), "SUT509-P1-Cy3.ome.tif");
await plainFile(reference, "Spot reference");
await plainFile(fixture, "Stack");
const oracle = JSON.parse(await fs.readFile(reference, "utf8"));
assert.equal(oracle.original, "6361dcc0dc6f7faa51716fa56b7bb86508c906bbee812963b16d22e5d214998c");
assert.deepEqual(oracle.counts, { 200: 29, 250: 11, 300: 9 });
assert.equal(oracle.points.length, 11);
assert.equal(await sha256(fixture), oracle.image_sha256);
const bundle = await fs.realpath(requiredPath("LOCI_PACKAGED_APP"));
const { executable: executablePath, resourcesDir, worker } = resolvePackagedAppLayout(bundle);
const build = JSON.parse(await fs.readFile(path.join(resourcesDir, "loci-build-identity.json"), "utf8"));
assert.equal(build.sourceRevision, process.env.LOCI_QA_SOURCE_COMMIT);
assert.equal(build.sourceDirty, false);
const request = requiredPath("LOCI_QA_OUTPUT_ROOT");
const output = path.join(await fs.realpath(path.dirname(request)), path.basename(request));
assert.ok(!inside(bundle, output) && !inside(projectRoot, output));
await fs.mkdir(output, { mode: 0o700 });
const saved = path.join(output, "Spots.loci-study");
const exported = path.join(output, "Reviewed");
const report = { build, status: "running", stage: "open", source: oracle.image_sha256,
  worker: await sha256(worker), asar: await sha256(path.join(resourcesDir,"app.asar")),
  screenshots: {}, errors: [], remoteRequests: 0 };
let app, page;
const button = (name, parent = page) => parent.getByRole("button", { name, exact: true });
const panel = () => page.getByRole("region", { name: "Stack spots", exact: true });
const captured = async (file) => {
  const target = path.join(output, file + ".png");
  await page.screenshot({ path: target, scale: "css" });
  report.screenshots[file] = await sha256(target);
};
async function start(cold, withLabels = false) {
  ({ app, page } = await launch(path.join(output, withLabels ? "counts" : cold ? "cold" : "initial"), [], { executablePath }));
  page.setDefaultTimeout(30000);
  page.on("pageerror", error => report.errors.push(error.message));
  page.on("request", request => { if (/^https?:/.test(request.url())) report.remoteRequests++; });
  await app.evaluate(({ screen, BrowserWindow }, narrow) => {
    const { x, y, width, height } = screen.getPrimaryDisplay().workArea;
    BrowserWindow.getAllWindows()[0].setBounds({ x, y, width: Math.min(narrow ? 1100 : 1390, width),
      height: Math.min(narrow ? 760 : 910, height) });
  }, cold);
  await installAtlasPickers(app, cold ? [{ title: "Open research study", file: saved, property: "openDirectory" }] :
    [{ title: "Add microscopy or medical images", file: fixture }], cold ? undefined : saved);
  await button(cold ? "Open study" : "Open images").click();
  const data = await waitForSnapshot(page, s => s?.sources.length === 1 && s.results.length === (withLabels ? 4 : Number(cold)), "SUT509");
  assert.equal(data.sources[0].sha256, oracle.image_sha256);
  await selectWorkbenchTool(page, "Detected points");
  await button("Z stack").click();
  await panel().waitFor();
  return data;
}

async function locate(id) {
  const [z, y, x] = oracle.points[id - 1].zyx;
  await button("Show spot " + id + " on Z " + (z + 1), panel()).click();
  await page.waitForFunction(({ x, y, z, id }) => {
    const el = document.querySelector(".image-viewport[data-prepared=true]");
    if (!el?.dataset.camera) return false;
    const cam = JSON.parse(el.dataset.camera);
    return cam.x === x + .5 && cam.y === y + .5 && Number(document.querySelector('[aria-label="Detection Z"]').value) === z + 1 &&
      Number(el.querySelector("canvas[data-detected-stack]")?.dataset.detectedSelected) === id;
  }, { x, y, z, id });
}

async function checkResult(result) {
  const record = await page.evaluate(id => window.lociResearch.execute("result", { result_id: id, limit: 50 }), result.id);
  assert.equal(record.result.revision_hash, result.revision_hash);
  assert.equal(record.total_rows, 11);
  assert.equal(record.provenance.puncta.response_threshold, 250);
  record.measurements.forEach((row, i) => {
    const ref = oracle.points[i];
    assert.equal(row.label, i + 1);
    assert.deepEqual([row.z_index, row.y_px, row.x_px], ref.zyx);
    assert.equal(row.raw, ref.raw);
    assert.ok(Math.abs(row.response - ref.response) < 1e-9);
    ref.zyx.forEach((index, j) => assert.ok(Math.abs(row.world_xyz[2 - j] - index * oracle.spacing_zyx_um[j]) < 1e-10));
  });
}

async function compareSpots(first) {
  report.stage = "Try a second scale on the reopened field";
  await button("New detection", panel()).click();
  const sigma = panel().getByLabel("Spot sigma (µm)");
  assert.equal(await sigma.inputValue(), "0.12");
  await sigma.fill("0.17");
  await button("Preview spots", panel()).click();
  await panel().getByLabel("Response above", { exact: true }).fill("250");
  await panel().getByLabel("Control or assumption").fill("Second scale on the same field. Simulated review only.");
  await button("Save 14 spots", panel()).click();
  const savedPair = await waitForSnapshot(page, s => s?.results.length === 2, "second detection");
  const second = savedPair.results.find(r => r.id !== first.id);
  assert.equal(second.object_count, 14);
  const comparison = page.getByRole("region", { name: "Compare spot detections" });
  async function open() {
    await button("Compare detections…", panel()).click();
    assert.equal(await comparison.getByLabel("Detection B").inputValue(), second.id);
  }
  async function compare(radius, text) {
    const field = comparison.getByLabel("Radius (µm)");
    await field.fill(radius);
    assert.equal(await comparison.getByRole("table").count(), 0);
    assert.equal(await button("Export comparison…", comparison).count(), 0);
    await button("Compare", comparison).click();
    await comparison.getByText(text).waitFor();
    await comparison.getByRole("table").waitFor();
  }

  report.stage = "Exact, crowded and displaced peaks";
  await panel().getByLabel("Saved detections").selectOption(first.id);
  await panel().getByRole("heading", { name: "11 spots", exact: true }).waitFor();
  await open();
  await compare("0", /9 same voxel, 0 nearby/);
  await comparison.getByText(/2 only in A, 5 only in B/).waitFor();
  await compare("0.5", /7 same voxel, 1 nearby/);
  await comparison.getByText(/4 crowded/).waitFor();
  await comparison.getByLabel("Filter spot comparison").selectOption("crowded");
  assert.equal(await comparison.locator("tbody tr").count(), 4);
  assert.equal(await comparison.locator("tbody tr button").count(), 4);
  await captured("08-crowded");
  await compare("0.25", /9 same voxel, 1 nearby/);
  await comparison.getByText(/1 only in A, 4 only in B/).waitFor();
  assert.equal(await button("Export comparison…", comparison).count(), 0);
  await comparison.getByLabel("Filter spot comparison").selectOption("near");
  await comparison.getByText("0.1019", { exact: true }).waitFor();
  for (const [side,id,x,y,raw] of [["A",10,492,463,3171],["B",7,493,462,3176]]) {
    const target = button(`Show ${side} spot ${id} on Z 5`, comparison);
    if (side === "A") await target.click();
    else {
      await button("Show A spot 10 on Z 5", comparison).press("ArrowRight");
      await target.evaluate(e => { if (document.activeElement !== e) throw Error("Spot keyboard focus lost"); });
    }
    await page.waitForFunction(({ x, y, id }) => {
      const el = document.querySelector(".image-viewport[data-prepared=true]");
      if (!el?.dataset.camera) return false;
      const cam = JSON.parse(el.dataset.camera);
      return cam.x === x + .5 && cam.y === y + .5 && Number(document.querySelector('[aria-label="Detection Z"]').value) === 5 &&
        Number(el.querySelector("canvas[data-detected-stack]")?.dataset.detectedSelected) === id;
    }, { x, y, id });
    await comparison.getByText(`X ${x}, Y ${y} px (from 0)`).waitFor();
    await comparison.getByText("Intensity through Z", { exact: true }).click();
    const trace = comparison.getByLabel("Inspect raw intensity by Z");
    await trace.waitFor();
    assert.equal(await trace.getAttribute("aria-valuetext"), `Z 5, intensity ${raw}`);
    await captured("09-pair-" + side);
  }
  report.stage = "Review second detection before comparison export";
  await button("Review B", comparison).click();
  await selectResultSection(page, "Details");
  await button("Mark reviewed").click();
  await waitForSnapshot(page, s => s.results.length === 2 && s.results.every(r => r.review?.disposition === "reviewed"), "both simulated reviews");
  await button("Return to comparison").click();
  await comparison.getByLabel("Detection B").waitFor();
  assert.equal(await comparison.getByLabel("Detection B").inputValue(), second.id);
  assert.equal(await comparison.getByLabel("Radius (µm)").inputValue(), "0.25");
  assert.equal(await comparison.getByRole("table").count(), 0);
  assert.equal(await button("Export comparison…", comparison).count(), 0);
  await button("Compare", comparison).click();
  await comparison.getByText(/9 same voxel, 1 nearby/).waitFor();
  await comparison.getByText(/Spot scale.*0.12.*0.17/).waitFor();
  await captured("10-compared");
  report.stage = "Recheck both revisions and export";
  const pairPath = path.join(output, "comparison.zip");
  await app.evaluate(({ dialog }, destination) => {
    dialog.showSaveDialog = async (...args) => {
      if (args.at(-1)?.title !== "Export reviewed spot comparison") throw new Error("Unexpected export destination");
      return { canceled: false, filePath: destination };
    };
  }, pairPath);
  await button("Export comparison…",comparison).click();
  await comparison.getByText("Spot comparison exported.", { exact: true }).waitFor();
  report.pair = { first: first.revision_hash, second: second.revision_hash, sha256: await sha256(pairPath) };
  await captured("11-archive");
}

try {
  const original = await start(false);
  await captured("01-stack");
  report.stage = "survey";
  await panel().getByLabel("Spot sigma (µm)").fill("0.12");
  const started = performance.now();
  await button("Preview spots", panel()).click();
  const cut = panel().getByLabel("Response above", { exact: true });
  await cut.waitFor();
  report.previewMs = Math.round(performance.now() - started);
  for (const threshold of [200, 300, 250]) {
    await cut.fill(String(threshold));
    await panel().getByRole("heading", { name: oracle.counts[threshold] + " spots", exact: true }).waitFor();
  }
  await captured("02-cutoff");
  report.stage = "inspect through Z";
  await locate(1);
  await panel().getByText("5 peaks at this XY", { exact: true }).click();
  const slider = panel().getByLabel("Inspect raw intensity by Z");
  await slider.waitFor();
  assert.equal(await slider.getAttribute("aria-valuetext"), "Z 1, intensity 6915");
  await slider.press("ArrowRight");
  await panel().getByText("Z 2, raw 6793", { exact: true }).waitFor();
  await captured("03-column");
  await locate(6);
  await panel().getByText("Intensity through Z", { exact: true }).click();
  await panel().getByText("Z 9, raw 4334", { exact: true }).waitFor();
  await captured("04-source");
  const selectedRow = panel().locator("th button[aria-pressed=true][aria-disabled=false]");
  await selectedRow.press("ArrowDown");
  await button("Show spot 7 on Z " + (oracle.points[6].zyx[0] + 1), panel()).and(selectedRow).waitFor();
  assert.ok(await selectedRow.evaluate(el => el === document.activeElement));
  await page.keyboard.press("ArrowUp");
  await button("Show spot 6 on Z 9", panel()).and(selectedRow).waitFor();
  assert.ok(await selectedRow.evaluate(el => el === document.activeElement));
  report.stage = "image to table";
  const view = page.locator(".image-viewport[data-prepared=true]");
  const other = oracle.points[7];
  const pos = await view.evaluate((el, [z, y, x]) => {
    const r = el.querySelector("canvas").getBoundingClientRect();
    const cam = JSON.parse(el.dataset.camera);
    return [r.left + r.width / 2 + (x + .5 - cam.x) * cam.scale, r.top + r.height / 2 + (y + .5 - cam.y) * cam.scale];
  }, other.zyx);
  await page.mouse.click(...pos);
  await view.locator('canvas[data-detected-selected="8"]').waitFor();
  assert.equal(await button("Show spot 8 on Z 9", panel()).getAttribute("aria-pressed"), "true");
  await button("Previous", panel()).click();
  await button("Next", panel()).click();
  await locate(11);
  report.stage = "save";
  await panel().getByLabel("Control or assumption").fill("Exploratory SUT509 field. Automated QA, no scientific review.");
  await button("Save 11 spots", panel()).click();
  const savedResult = await waitForSnapshot(page, s => s.results.some(r => r.kind === "puncta-centers-3d"), "stack spots");
  const result = savedResult.results[0];
  report.result = result.id;
  report.revision = result.revision_hash;
  await checkResult(result);
  await captured("05-retained");
  const previous = await page.evaluate(() => window.lociResearch.sessionState());
  await fileMenuAction(page, "Save study");
  await waitForSavedStudyCopy(page, saved, previous);
  await close(app); app = undefined;

  report.stage = "cold reopen";
  const reopened = await start(true);
  assert.equal(reopened.project.project_id, original.project.project_id);
  assert.equal(reopened.results[0].revision_hash, report.revision);
  await panel().getByLabel("Saved detections").selectOption(result.id);
  await locate(6);
  await checkResult(result);
  await captured("06-reopened");
  report.stage = "review and export";
  await button("Review and export", panel()).click();
  await selectResultSection(page, "Details");
  await button("Mark reviewed").click();
  await waitForSnapshot(page, s => s.results[0].review?.disposition === "reviewed", "simulated review");
  await app.evaluate(({ dialog }, destination) => {
    dialog.showSaveDialog = async (...args) => {
      if (args.at(-1)?.title !== "Export reviewed result bundle") throw new Error("Unexpected export destination");
      return { canceled: false, filePath: destination };
    };
  }, exported);
  await selectResultSection(page, "Export");
  await button("Export result").click();
  const manifest = await waitFor(page,
    async () => fs.readFile(path.join(exported, "manifest.json"), "utf8").then(JSON.parse)
      .catch(error => { if (error.code !== "ENOENT") throw error; return null; }),
    Boolean, "Reviewed stack export");
  assert.equal(manifest.revision_hash, report.revision);
  for (const file of manifest.files) {
    assert.equal(path.basename(file.name), file.name);
    assert.equal(await sha256(path.join(exported, file.name)), file.sha256);
  }
  const csv = await fs.readFile(path.join(exported, "puncta-peaks.csv"), "utf8");
  assert.equal(csv.trim().split(/\r?\n/).length, 12);
  report.csv = await sha256(path.join(exported, "puncta-peaks.csv"));
  await captured("07-export");
  await button("Inspect spots on source").click();
  await locate(1);
  await compareSpots(result);
  if (process.env.LOCI_QA_SPOT_OBJECTS) {
    const { countObjects, reopenCounts } = await import("./spot-objects.qa.mjs");
    await countObjects({ page, app, button, panel, oracle, result, captured, output, report });
    await close(app); app = undefined;
    report.stage = "Reopen label revisions and repeat both counts";
    const again = await start(true, true);
    assert.equal(again.project.project_id, original.project.project_id);
    assert.ok(again.results.every(r => r.review?.disposition === "reviewed"));
    await reopenCounts({ page, app, button, panel, oracle, captured, report });
  }
  assert.equal(await sha256(fixture), report.source);
  assert.deepEqual(report.errors, []);
  assert.equal(report.remoteRequests, 0);
  report.status = "passed"; report.stage = "complete";
} catch (error) {
  if (page && !page.isClosed()) await captured("failure").catch(() => {});
  console.error(report.stage, error);
  process.exitCode = 1;
} finally {
  await fs.writeFile(path.join(output, "receipt.json"), JSON.stringify(report, null, 2) + "\n");
  if (app) await close(app);
}
