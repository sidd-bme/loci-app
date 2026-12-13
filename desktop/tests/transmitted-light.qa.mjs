/** Local packaged journey with an operator-supplied EVICAN evaluation field.
 * Set LOCI_QA_PC3_SOURCE to the unmodified 67_PC3.jpg, LOCI_PACKAGED_APP,
 * LOCI_QA_SOURCE_COMMIT, LOCI_QA_PYTHON and a fresh LOCI_QA_OUTPUT_ROOT.
 * No external clients or model downloads. Only native file pickers are replaced.
 */
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { installAtlasPickers } from "./model-atlas-qa-helpers.mjs";
import { close, launch, projectRoot, requiredPath, run, sha256, waitForSavedStudyCopy } from "./research-model-workbench.qa.mjs";
import { fileMenuAction, selectWorkbenchTool, setSelectionField, waitForSnapshot } from "./workbench-qa-helpers.mjs";

const output = requiredPath("LOCI_QA_OUTPUT_ROOT");
const bundle = await fs.realpath(requiredPath("LOCI_PACKAGED_APP"));
const source = requiredPath("LOCI_QA_PC3_SOURCE");
const python = requiredPath("LOCI_QA_PYTHON");
const sourceHash = "95c6f41ee2a89c4bdf471ea48e51b25fe6bdaf2694e51158a098ec4206451c97";
const saved = path.join(output, "Brightfield.loci-study");
const resources = path.join(bundle, "Contents/Resources");
const build = JSON.parse(await fs.readFile(path.join(resources, "loci-build-identity.json"), "utf8"));
assert.match(process.env.LOCI_QA_SOURCE_COMMIT ?? "", /^[0-9a-f]{7,40}$/);
assert.equal(build.sourceRevision, process.env.LOCI_QA_SOURCE_COMMIT);
assert.equal(build.sourceDirty, false);
assert.equal(await sha256(source), sourceHash);
await fs.mkdir(output, { mode: 0o700 });
const report = {
  status: "running", stage: "open", build, source_sha256: sourceHash,
  asar_sha256: await sha256(path.join(resources, "app.asar")),
  worker_sha256: await sha256(path.join(resources, "loci-engine/loci-engine")),
};
let app, page;
const button = (name, root = page) => root.getByRole("button", { name, exact: true });
const capture = name => page.screenshot({ scale: "css", path: path.join(output, name + ".png") });
async function start(profile, picks, savePath) {
  ({ app, page } = await launch(path.join(output, profile), [], {
    executablePath: path.join(bundle, "Contents/MacOS/Loci"),
    env: { ...process.env, LOCI_MODEL_HOME: path.join(output, profile + "-models") },
  }));
  page.setDefaultTimeout(30_000);
  await installAtlasPickers(app, picks, savePath);
}
async function readback() {
  const { stdout } = await run(python, ["-I", path.join(projectRoot, "scripts/qa/verify_transmitted_light.py"), source, saved]);
  return JSON.parse(stdout);
}
try {
  await start("first", [{ title: "Add microscopy or medical images", file: source }], saved);
  await button("Open images").click();
  const before = await waitForSnapshot(page, s => s?.sources.length === 1, "PC3 source");
  const [src] = before.sources;
  assert.equal(src.sha256, sourceHash);
  await page.locator(`[data-viewer-source="${src.id}"][data-prepared="true"]`).waitFor();
  report.stage = "select native region";
  await selectWorkbenchTool(page, "Display");
  for (const [key, value] of [["X", 0], ["Y", 0], ["Width", 864], ["Height", 1292]])
    await setSelectionField(page, key, value);
  await selectWorkbenchTool(page, "Analyze");
  await page.getByLabel("Segmentation model", { exact: true }).selectOption("transmitted-light");
  const panel = page.getByTestId("transmitted-light-panel");
  const preview = page.getByTestId("transmitted-light-preview");
  const save = page.getByTestId("transmitted-light-save");
  assert.equal(await preview.isEnabled(), false);
  await panel.getByRole("combobox", { name: "Modality", exact: true }).selectOption("brightfield");
  await panel.getByRole("combobox", { name: "Cell interior", exact: true }).selectOption("dark");
  const diameter = panel.getByLabel("Expected diameter (px)", { exact: true });
  await diameter.fill("200");
  await diameter.press("Enter");
  await capture("01-settings");
  report.stage = "measure and inspect";
  await preview.click();
  const dialog = page.getByTestId("transmitted-light-dialog");
  const image = page.getByTestId("transmitted-light-image");
  await dialog.waitFor();
  const imageReady = () => page.waitForFunction(() => {
    const raw = document.querySelector('[data-testid="transmitted-light-image"] img[data-layer="raw"]');
    return raw?.naturalWidth === 864 && raw.naturalHeight === 1292;
  });
  await imageReady();
  await button("Measure diameter", dialog).click();
  await image.focus();
  await image.press("Enter");
  for (let i = 0; i < 21; i++) await image.press("Shift+ArrowRight");
  await image.press("Enter");
  await dialog.getByText("Diameter 210 px", { exact: true }).waitFor();
  await button("Update preview", dialog).click();
  const count = n => dialog.getByText(n + " objects", { exact: true }).waitFor();
  await count(6);
  await imageReady();
  const filter = layer => image.locator(`img[data-layer="${layer}"]`).evaluate(node => getComputedStyle(node).filter);
  assert.equal(await filter("raw"), "none");
  assert.match(await filter("outlines"), /drop-shadow/);
  await capture("02-outlines");
  await button("Native 1:1", dialog).click();
  await page.waitForFunction(() => document.querySelector('[data-testid="transmitted-light-image"]')?.clientWidth === 864);
  assert.equal(await filter("outlines"), "none");
  await button("Raw", dialog).click();
  assert.equal(await image.getAttribute("data-layer"), "raw");
  await button("Outlines", dialog).click();
  await button("Fit", dialog).click();
  report.stage = "compare and edit";
  await button("Compare Otsu", dialog).click();
  await dialog.getByText(/Otsu 44[,.\s]?285 .*Difference [-−]44[,.\s]?279/).waitFor();
  assert.equal(await image.getAttribute("data-layer"), "otsu");
  assert.match(await filter("otsu"), /drop-shadow/);
  assert.equal(await filter("raw"), "none");
  await button("Remove seed", dialog).click();
  const box = await image.boundingBox();
  assert.ok(box && box.width > 0 && box.height > 0);
  await image.click({ position: { x: box.width * 580.5 / 864, y: box.height * 422.5 / 1292 } });
  await dialog.getByText("Update preview to check changes").waitFor();
  assert.equal(await save.isEnabled(), false);
  await button("Update preview", dialog).click();
  await count(5);
  await capture("03-verified-edit");
  await button("Undo", dialog).click();
  await button("Update preview", dialog).click();
  await count(6);
  await button("Close preview", dialog).click();
  assert.equal((await page.evaluate(() => window.lociResearch.getSnapshot())).results.length, 0);
  report.stage = "save one result";
  await save.click();
  const committed = await waitForSnapshot(page, s => s?.results.length === 1, "published result");
  const [result] = committed.results;
  assert.equal(result.object_count, 6);
  assert.equal(result.method_label, "Transmitted-light segmentation");
  await capture("04-saved");
  report.stage = "inspect Agent scope without granting";
  await button("Set up Agent with this preview").click();
  const scope = page.getByRole("region", { name: "Exact agent source and scope" });
  await scope.getByText(/Transmitted light .*Brightfield .*210 px/).waitFor();
  await scope.getByText("RGB-derived intensity", { exact: true }).waitFor();
  await scope.getByText("Displayed recipe settings", { exact: true }).click();
  const recipe = JSON.parse(await scope.locator("details").filter({ hasText: "Displayed recipe settings" }).locator("pre").innerText());
  assert.equal(recipe.segmentation.method, "transmitted_light");
  assert.equal(recipe.segmentation.diameter_px, 210);
  assert.equal(recipe.input_transform, "rgb_intensity");
  assert.deepEqual(recipe.segmentation.remove_seeds, []);
  await capture("05-agent");
  report.stage = "save study and verify";
  const session = await page.evaluate(() => window.lociResearch.sessionState());
  await fileMenuAction(page, "Save study");
  await waitForSavedStudyCopy(page, saved, session);
  await close(app); app = undefined;
  report.readback = await readback();
  assert.equal(report.readback.revision_hash, result.revision_hash);
  report.stage = "cold reopen";
  await start("cold", [{ title: "Open research study", property: "openDirectory", file: saved }]);
  await button("Open study").click();
  const reopened = await waitForSnapshot(page, s => s?.project.project_id === before.project.project_id
    && s.results.length === 1, "cold-reopened PC3 study");
  assert.equal(reopened.results[0].revision_hash, result.revision_hash);
  assert.deepEqual(reopened.results[0].arrays, result.arrays);
  await close(app); app = undefined;
  assert.deepEqual(await readback(), report.readback);
  assert.equal(await sha256(source), sourceHash);
  report.status = "passed";
  report.stage = "complete";
} catch (error) {
  report.status = "failed";
  if (app && page) {
    await capture("failure").catch(() => {});
    report.alerts = await page.getByRole("alert").allTextContents().catch(() => []);
  }
  throw error;
} finally {
  await fs.writeFile(path.join(output, "receipt.json"), JSON.stringify(report, null, 2));
  if (app) await close(app);
}
