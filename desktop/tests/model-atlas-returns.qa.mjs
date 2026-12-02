/** Run with LOCI_PACKAGED_APP, LOCI_QA_ATLAS_FIXTURES and a fresh LOCI_QA_OUTPUT_ROOT.
 * Use --fixture-preflight for a read-only hash check without launching the application.
 * The fixture generator is scripts/fixtures/model_atlas_external_pairs.py.
 */
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { close, dialogCalls, fileIdentity, inside, launch, plainFile, projectRoot, requiredPath, sha256, waitFor } from "./research-model-workbench.qa.mjs";
import { fileMenuAction, selectWorkbenchTool, setSelectionField, sourceRowByName, waitForSnapshot } from "./workbench-qa-helpers.mjs";
import { openAtlasAction, installAtlasPickers } from "./model-atlas-qa-helpers.mjs";
import { checkInstanSegReturn, verifySavedInstanSegReturns } from "./instanseg-atlas-return.mjs";

const ADD = "Add microscopy or medical images";
const LABELS = "Import labels on this volume";
const OPEN = "Open research study";
const SAVE = "Save research study as";
const FIXTURES = {
  "tapenade-source": "a352474752cd2b563738ec3a9b73724fff895a0be71fad4adf15ed0083ca9af9",
  "tapenade-labels": "6f8ac9ba3e30182125d37df8d6447dcfa27b2e4ec2faec02b859eb2b5e55cd33",
  "n2v2-source": "2e50034c7f6f76cd4a1d4befeb108c2682935dd1ea4e0d173c1147f76ed0be32",
  "n2v2-denoised": "de22d4fff2e66898c47c10f6e7a605d727c2f81b8c434c5f47bb5f2353f99ea5",
};

const fixturesRoot = requiredPath("LOCI_QA_ATLAS_FIXTURES");
const fixtures = {};
for (const [id, expected] of Object.entries(FIXTURES)) {
  const name = `${id}.ome.tif`;
  const file = path.join(fixturesRoot, name);
  await plainFile(file, name);
  const identity = await fileIdentity(file);
  assert.equal(identity.sha256, expected, `Unexpected public fixture: ${name}`);
  fixtures[id] = { name, file, sha256: expected, size: identity.size_bytes };
}
assert.ok(process.argv.length === 2 || (process.argv.length === 3 && process.argv[2] === "--fixture-preflight"));
if (process.argv[2] === "--fixture-preflight") console.log(JSON.stringify(fixtures, null, 2));
else await journey();

function checkSource(snapshot, id) {
  const fixture = fixtures[id];
  const source = snapshot.sources.find(item => item.name === fixture.name);
  assert.ok(source, `Missing exact source ${fixture.name}`);
  assert.equal(source.sha256, fixture.sha256);
  assert.equal(source.size_bytes, fixture.size);
  assert.equal(source.source_kind, "native");
  assert.equal(source.locator_state, undefined);
  const volume = id.startsWith("tapenade");
  assert.deepEqual(source.metadata.dimensions, { t: 1, c: 1, z: volume ? 40 : 1, y: volume ? 384 : 256, x: volume ? 416 : 256, s: 1 });
  assert.deepEqual(source.metadata.channel_dtypes, [volume ? "uint16" : "float32"]);
  return source.id;
}

async function semPixels(page, id) {
  const handle = await page.waitForFunction(sourceId => {
    const view = document.querySelector(`.image-viewport[data-viewer-source="${sourceId}"][data-prepared="true"]`);
    const canvas = view?.querySelector("canvas");
    const ctx = canvas?.getContext("2d");
    if (!ctx || !canvas.clientWidth || !canvas.clientHeight || view.querySelector(".image-view-loading")) return false;
    const camera = JSON.parse(view.dataset.camera);
    const samples = [];
    for (const y of [64.5, 96.5, 128.5, 160.5, 192.5]) for (const x of [64.5, 96.5, 128.5, 160.5, 192.5]) {
      const px = Math.floor(canvas.width / 2 + (x - camera.x) * camera.scale * canvas.width / canvas.clientWidth);
      const py = Math.floor(canvas.height / 2 + (y - camera.y) * camera.scale * canvas.height / canvas.clientHeight);
      if (px < 0 || px >= canvas.width || py < 0 || py >= canvas.height) return false;
      const [r, g, b, a] = ctx.getImageData(px, py, 1, 1).data;
      if (a !== 255) return false;
      samples.push((r << 16) + (g << 8) + b);
    }
    return new Set(samples).size > 2 && samples;
  }, id, { timeout: 30_000 });
  try { return await handle.jsonValue(); } finally { await handle.dispose(); }
}

async function checkLabels(page, summary) {
  assert.equal(summary.kind, "external-labels");
  assert.equal(summary.source_sha256, fixtures["tapenade-source"].sha256);
  assert.equal(summary.object_count, 951);
  const record = await page.evaluate(result_id => window.lociResearch.execute("result", { result_id, limit: 1000 }), summary.id);
  const origin = record.provenance.external_labels;
  assert.equal(origin.alignment, "same-native-zyx-grid");
  assert.equal(origin.file_sha256, fixtures["tapenade-labels"].sha256);
  assert.equal(origin.labels_sha256, "cf85d175a1d555139a79ca0d7f5d6a05af5a1b185170743446768e81026de1b6");
  assert.equal(origin.upstream_validation, "unknown");
  assert.equal(origin.producer.name, "StarDist");
  assert.equal(origin.producer.model, "Tapenade");
  assert.deepEqual(origin.shape, [40, 384, 416]);
  assert.equal(origin.preview.source_z, 20);
  assert.equal(record.total_rows, 951);
  assert.equal(record.measurements.reduce((sum, row) => sum + row.voxel_count, 0), 1389478);
  for (const [id, count, sum] of [[1, 2317, 308658], [177, 1813, 453906], [519, 1334, 390483], [951, 532, 41339]]) {
    const row = record.measurements.find(item => item.label === id);
    assert.equal(row.voxel_count, count);
    assert.equal(row.measure_unit, "um^3");
    assert.ok(Math.abs(row.measure - count * .7 ** 3) < 1e-8);
    assert.equal(Object.values(row.intensity)[0].sum, sum);
  }
  return { id: summary.id, revision: summary.revision_hash, labelsSha256: origin.labels_sha256, objects: record.total_rows, foregroundVoxels: 1389478 };
}

async function journey() {
  const bundle = await fs.realpath(requiredPath("LOCI_PACKAGED_APP"));
  const requested = requiredPath("LOCI_QA_OUTPUT_ROOT");
  const output = path.join(await fs.realpath(path.dirname(requested)), path.basename(requested));
  assert.ok(!inside(bundle, output) && (!inside(projectRoot, output) || inside(path.join(projectRoot, ".loci/evidence"), output)));
  const win = process.platform === "win32";
  const executablePath = path.join(bundle, win ? "Loci.exe" : "Contents/MacOS/Loci");
  const resources = path.join(bundle, win ? "resources" : "Contents/Resources");
  const build = JSON.parse(await fs.readFile(path.join(resources, "loci-build-identity.json"), "utf8"));
  if (process.env.LOCI_QA_SOURCE_COMMIT) assert.equal(build.sourceRevision, process.env.LOCI_QA_SOURCE_COMMIT);
  assert.equal(build.sourceDirty, false);
  const report = { status: "running", stage: "launch", build, fixtures: FIXTURES,
    asarSha256: await sha256(path.join(resources, "app.asar")), workerSha256: await sha256(path.join(resources, "loci-engine", win ? "loci-engine.exe" : "loci-engine")) };
  const saved = path.join(output, "Atlas.loci-study");
  await fs.mkdir(output, { mode: 0o700 });
  let activeApp;
  async function open(profile, picks, savePath) {
    const { app, page } = await launch(path.join(output, profile), [], { executablePath });
    activeApp = app;
    page.setDefaultTimeout(45_000);
    await installAtlasPickers(app, picks, savePath);
    return page;
  }
  try {
    const page = await open("first-profile", [
      { title: ADD, file: fixtures["n2v2-source"].file }, { title: ADD, file: fixtures["n2v2-denoised"].file },
      { title: ADD, file: fixtures["tapenade-source"].file }, { title: LABELS, file: fixtures["tapenade-labels"].file },
    ], saved);
    report.stage = "N2V2 separate images";
    await page.getByRole("button", { name: "Open images", exact: true }).click();
    const initial = await waitForSnapshot(page, s => s?.sources.length === 1, "SEM acquisition");
    const raw = checkSource(initial, "n2v2-source");
    const rawPaint = await semPixels(page, raw);
    await openAtlasAction(page, "n2v2-sem", "Open denoised image…");
    const two = await waitForSnapshot(page, s => s?.sources.length === 2, "separate denoised SEM image");
    assert.equal(two.project.project_id, initial.project.project_id);
    assert.equal(checkSource(two, "n2v2-source"), raw);
    assert.equal(two.results.length, 0);
    assert.equal(two.jobs.length, 0);
    const restored = checkSource(two, "n2v2-denoised");
    assert.notEqual(raw, restored);
    const restoredPaint = await semPixels(page, restored);
    assert.notDeepEqual(rawPaint, restoredPaint);
    report.sem = { raw, restored, rawPaint, restoredPaint };
    await page.screenshot({ path: path.join(output, "01-denoised-sem.png") });
    // A single-plane SEM source cannot satisfy PlantSeg's volume contract.
    await fileMenuAction(page, "Model Zoo…");
    const zoo = page.getByRole("dialog", { name: "Model Zoo", exact: true });
    await zoo.locator('article[data-model-id="plantseg-ovules-ds1x"] .model-zoo-card__select').click();
    const plantseg = zoo.getByRole("button", { name: "Open volume label importer", exact: true });
    assert.ok(await plantseg.isDisabled());
    await zoo.getByText("Open a scalar Z stack with at least two planes.", { exact: true }).waitFor();
    await zoo.getByRole("button", { name: "Close Model Zoo" }).click();
    report.stage = "Tapenade native volume preview";
    await fileMenuAction(page, "Add images…");
    const three = await waitForSnapshot(page, s => s?.sources.length === 3, "Tapenade nuclear fluorescence");
    const volume = checkSource(three, "tapenade-source");
    await page.locator(`.image-viewport[data-viewer-source="${volume}"][data-prepared="true"]`).waitFor();
    const depth = page.getByLabel("Analysis depth", { exact: true });
    await openAtlasAction(page, "plantseg-ovules-ds1x", "Open volume label importer");
    await selectWorkbenchTool(page, "Display");
    assert.equal(await depth.inputValue(), "volume");
    assert.equal(await page.getByLabel("Z stop", { exact: true }).inputValue(), "40");
    await setSelectionField(page, "Z", 7);
    await openAtlasAction(page, "micro-sam-vit-b-lm", "Open μSAM handoff in Analyze");
    await page.getByRole("button", { name: "Export native TIFF for μSAM", exact: true }).waitFor();
    await selectWorkbenchTool(page, "Display");
    assert.equal(await depth.inputValue(), "volume");
    assert.equal(await page.getByLabel("Z", { exact: true }).inputValue(), "7");
    await openAtlasAction(page, "stardist-tapenade-3d", "Import 3D nuclear labels");
    await selectWorkbenchTool(page, "Display");
    assert.equal(await depth.inputValue(), "volume");
    await setSelectionField(page, "Z", 7);
    await openAtlasAction(page, "instanseg-fluorescence", "Import compartment labels");
    await selectWorkbenchTool(page, "Display");
    assert.equal(await depth.inputValue(), "plane");
    assert.equal(await page.getByLabel("Z", { exact: true }).inputValue(), "7");
    assert.equal(await page.getByLabel("Z stop", { exact: true }).count(), 0);
    assert.equal((await page.evaluate(() => window.lociResearch.getSnapshot())).results.length, 0);
    report.routeSelection = { source: volume, plantsegRejected2D: true, plantsegDepth: 40,
      usamRange: [7, 40], tapenadeDepth: 40, instansegPlane: 7 };
    await openAtlasAction(page, "stardist-tapenade-3d", "Import 3D nuclear labels");
    await page.getByLabel("Segmentation model", { exact: true }).selectOption("classical");
    const memory = page.getByRole("region", { name: "Recipe resources" }).getByRole("combobox", { name: "Recipe memory allowance" });
    if (!(await memory.isVisible())) await page.getByRole("region", { name: "Recipe resources" }).locator("summary").click();
    await memory.selectOption(String(2 * 1024 ** 3));
    const panel = page.getByRole("region", { name: "Import external labels" });
    await panel.getByRole("button", { name: "Import labels", exact: true }).click();
    const overlay = panel.getByAltText("Checked label overlay on the volume’s middle XY plane, source Z 20", { exact: true });
    await overlay.waitFor();
    await overlay.evaluate(img => img.decode());
    assert.ok(await overlay.evaluate(img => img.naturalWidth > 0));
    await panel.getByText("uint16 · 40 × 384 × 416 ZYX", { exact: true }).waitFor();
    await panel.getByText("951", { exact: true }).waitFor();
    await panel.getByText(/native level 0 · T 0 \/ C 0 \/ Z 0–39 inclusive/).waitFor();
    await panel.getByLabel("Producer name (optional)").fill("StarDist");
    await panel.locator("summary").filter({ hasText: "External model details" }).click();
    await panel.getByLabel("Model (optional)", { exact: true }).fill("Tapenade");
    await panel.screenshot({ path: path.join(output, "02-volume-preview.png") });
    report.stage = "Tapenade adoption";
    await panel.getByRole("button", { name: "Import on this volume" }).click();
    const adopted = await waitForSnapshot(page, s => s?.results.length === 1, "volume labels", 120_000);
    assert.equal(adopted.results[0].source_id, volume);
    report.tapenade = await checkLabels(page, adopted.results[0]);
    await fileMenuAction(page, "Save study");
    await page.getByText("Saved locally", { exact: true }).waitFor();
    await plainFile(path.join(saved, "study.sqlite3"), "Saved atlas study");
    assert.deepEqual(await dialogCalls(activeApp), [ADD, ADD, ADD, LABELS, SAVE].map(title => ({ title, kind: title === SAVE ? "save" : "open" })));
    await close(activeApp);
    activeApp = undefined;
    report.stage = "Cold reopen";
    const cold = await open("cold-profile", [{ title: OPEN, property: "openDirectory", file: saved }]);
    await cold.getByRole("button", { name: "Open study", exact: true }).click();
    const state = await waitForSnapshot(cold, s => s?.sources.length === 3 && s.results.length === 1, "cold study");
    assert.equal(state.project.project_id, initial.project.project_id);
    assert.equal(checkSource(state, "tapenade-source"), volume);
    assert.deepEqual(await checkLabels(cold, state.results[0]), report.tapenade);
    const show = cold.getByRole("button", { name: "Show image list", exact: true });
    if (await show.isVisible()) await show.click();
    for (const [id, sourceId, painted] of [["n2v2-source", raw, rawPaint], ["n2v2-denoised", restored, restoredPaint]]) {
      assert.equal(checkSource(state, id), sourceId);
      await (await sourceRowByName(cold, fixtures[id].name)).click();
      assert.deepEqual(await semPixels(cold, sourceId), painted);
    }
    report.coldReopen = true;
    report.stage = "InstanSeg dual compartment return";
    report.instanseg = await checkInstanSegReturn(activeApp, cold, output);
    report.stage = "Save dual compartment results";
    const finalStudy = path.join(output, "Atlas-all-returns.loci-study");
    await installAtlasPickers(activeApp, [], finalStudy);
    const priorSave = await cold.evaluate(() => window.lociResearch.sessionState());
    await fileMenuAction(cold, "Save study");
    await waitFor(cold, () => cold.evaluate(() => window.lociResearch.sessionState()),
      value => value?.status === "ready" && value.storage === "saved" && value.updatedAt !== priorSave.updatedAt,
      "saved the study copy containing both compartment results", 60_000);
    await cold.getByText("Saved locally", { exact: true }).waitFor();
    await plainFile(path.join(finalStudy, "study.sqlite3"), "Saved study with both InstanSeg returns");
    assert.deepEqual(await dialogCalls(activeApp), [{ title: SAVE, kind: "save" }]);
    await close(activeApp);
    activeApp = undefined;
    report.stage = "Reopen dual compartment results";
    const replay = await open("final-profile", [{ title: OPEN, property: "openDirectory", file: finalStudy }]);
    await replay.getByRole("button", { name: "Open study", exact: true }).click();
    report.instansegReopened = await verifySavedInstanSegReturns(replay, report.instanseg);
    report.status = "passed";
    report.stage = "complete";
  } catch (error) {
    report.status = "failed";
    report.error = String(error);
    throw error;
  } finally {
    if (activeApp) await activeApp.close().catch(() => {});
    await fs.writeFile(path.join(output, "report.json"), JSON.stringify(report, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  }
}
