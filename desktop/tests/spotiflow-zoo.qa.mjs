/** Apple silicon. Use --download with LOCI_QA_SPOTIFLOW_SOURCE set to the published
 * telomeres/test/img_001.tif. These CPU hashes come from an independent upstream
 * Spotiflow 0.6.5 run on the complete plane, before display cropping or windowing.
 */
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { resolvePackagedAppLayout } from "../../scripts/packaged-qa-platform.mjs";
import {
  close, dialogCalls, inside, launch, projectRoot, requiredPath, sha256, waitForSavedStudyCopy,
} from "./research-model-workbench.qa.mjs";
import { downloadFromZoo, installAtlasPickers, openAtlasAction } from "./model-atlas-qa-helpers.mjs";
import { fileMenuAction, waitForSnapshot } from "./workbench-qa-helpers.mjs";

assert.equal(process.platform, "darwin");
assert.equal(process.arch, "arm64");
assert.deepEqual(process.argv.slice(2), ["--download"], "Pass --download to allow the runtime and three original model downloads");
const inputHash = "ade8454962a1c4ea6cb4a34447434d66378ecf2b292fcf7e04432305dec45cef";
const planeHash = "41f9adfbb4a54d76eb4174c07ff15f30c82e60dc8c6c6420a37b3dbb57ba6280";
const models = [
  {
    id: "spotiflow-general", label: "General", points: 968, threshold: 0.49999999999999994,
    archive: "1da93a8282fedab697dbb9f5c24f623e452063b296ffaad9becd0afdc7bd2797",
    full: "0dd442022dd0bbef3398b5aa284950b4a6dcc6c5be8c8f01b7e331d331e6cafc",
    csv: "ed4b3dcb1f5aab2e5e53e8c8b9df90cf3071f243f45a28abd97f7bf1e06cb679",
  },
  {
    id: "spotiflow-hybiss", label: "HybISS", points: 742, threshold: 0.5319999999999999,
    archive: "d6221339a104cddfac77b3b8a1014bd316a7060934d69bc078f5a653cb72658b",
    full: "0dbac15ba11b06ad3e02b8093e6eeb42815eb925dc6d585d6ddf285b43bb88c8",
    csv: "7101d0d5b99577bdb6369242dd675663338cb246ad4bc9a59c6594a628117a99",
  },
  {
    id: "spotiflow-synth-complex", label: "Synthetic", points: 989, threshold: 0.5239999999999999,
    archive: "e47cf86a4d0ec5defa7712d8ac33b988a843c66428e9e2a4333a5697d52c1c97",
    full: "baee5d5a427ef25376c07381d8f533d742cb9c5989866394c63fe0f11bb89535",
    csv: "8cd21c4d19fd0e97bf4baa6e8c1395f26b472d0c768ee8724d5294a52bfd74d1",
  },
];
const image = requiredPath("LOCI_QA_SPOTIFLOW_SOURCE");
assert.equal(await sha256(image), inputHash);
const bundle = await fs.realpath(requiredPath("LOCI_PACKAGED_APP"));
const requested = requiredPath("LOCI_QA_OUTPUT_ROOT");
const output = path.join(await fs.realpath(path.dirname(requested)), path.basename(requested));
assert.ok(!inside(bundle, output) &&
  (!inside(projectRoot, output) || inside(path.join(projectRoot, ".loci/evidence"), output)));
const { executable: executablePath, resourcesDir, worker, asar } = resolvePackagedAppLayout(bundle);
const build = JSON.parse(await fs.readFile(path.join(resourcesDir, "loci-build-identity.json"), "utf8"));
assert.equal(build.sourceRevision, process.env.LOCI_QA_SOURCE_COMMIT);
assert.equal(build.sourceDirty, false);
await fs.mkdir(output, { mode: 0o700 });
const saved = path.join(output, "Point tables.loci-study");
const report = { build, worker: await sha256(worker), asar: await sha256(asar), status: "failed", runs: [] };
let app, page;
async function start(name, pick, savePath) {
  const profile = path.join(output, name);
  ({ app, page } = await launch(profile, [], { executablePath }));
  assert.equal(await app.evaluate(({ app }) => app.getPath("userData")), profile);
  page.setDefaultTimeout(45_000);
  await installAtlasPickers(app, [pick], savePath);
}
async function readTables(binding) {
  const { tables } = await page.evaluate(b => window.lociResearch.listSpotiflow(b), binding);
  return tables.sort((a, b) => a.id.localeCompare(b.id));
}
function stage(label) {
  report.stage = label;
  console.log(new Date().toISOString(), label);
}
try {
  stage("Open public field");
  const add = "Add microscopy or medical images";
  await start("first-profile", { title: add, file: image }, saved);
  await page.getByRole("button", { name: "Open images", exact: true }).click();
  const initial = await waitForSnapshot(page, s => s?.sources.length === 1, "image");
  const source = initial.sources[0];
  assert.equal(source.sha256, inputHash);
  const binding = { source_id: source.id, source_sha256: inputHash, series: 0, t: 0, c: 0, z: 0, width: 1024, height: 1024 };
  const view = page.locator(`[data-viewer-source="${source.id}"][data-prepared="true"]`);
  await view.waitFor();
  const panel = page.getByRole("region", { name: "Spotiflow detection", exact: true });
  for (const [index, m] of models.entries()) {
    const root = path.join(output, m.id);
    await fs.mkdir(root);
    stage("Set up " + m.label);
    const before = await readTables(binding);
    assert.equal(before.length, index);
    const status = await page.evaluate(id => window.lociResearch.spotiflowStatus(id), m.id);
    assert.equal(status.model_ready, false);
    assert.equal(status.runtime_ready, index > 0);
    assert.equal(status.archive_sha256, m.archive);
    const run = { model: m.id };
    report.runs.push(run);
    await openAtlasAction(page, "spotiflow-fluo-live", "Detect spots", async zoo => {
      run.setup = await downloadFromZoo(page, zoo, root, {
        variant: { label: "Spotiflow checkpoint", id: m.id }, storage: new RegExp("Spotiflow · " + m.label), runtime: index === 0,
      });
      assert.doesNotMatch(run.setup.summary, /partial count/i);
      for (const visible of models.slice(0, index + 1)) assert.ok(run.setup.summary.includes("Spotiflow · " + visible.label));
    });
    stage("Preview " + m.label);
    const selector = panel.getByRole("combobox", { name: "Spotiflow checkpoint" });
    assert.equal(await selector.inputValue(), m.id);
    assert.equal(await view.locator("canvas[data-detected-preview]").count(), 0);
    await panel.getByRole("button", { name: "Preview detections", exact: true }).click();
    const preview = panel.getByRole("heading", { name: m.points + " detections in preview", exact: true });
    const failure = panel.getByRole("alert");
    await preview.or(failure).first().waitFor({ timeout: 330_000 });
    assert.deepEqual(await failure.allTextContents(), []);
    await preview.waitFor();
    const overlay = view.locator(`canvas[data-detected-preview][data-detected-count='${m.points}']`);
    await overlay.waitFor();
    const digest = await overlay.getAttribute("data-detected-preview");
    assert.match(digest, /^[0-9a-f]{64}$/);
    assert.deepEqual(await readTables(binding), before);
    const coordinates = panel.getByRole("table", { name: "Spotiflow preview coordinates" });
    const lines = await coordinates.locator("th, td").evaluateAll(cells => cells.map(cell => {
      const range = document.createRange();
      range.selectNodeContents(cell);
      return range.getClientRects().length;
    }));
    assert.ok(lines.length > 5 && lines.every(n => n === 1), "Every column label and numeric value stays on one line");
    await page.screenshot({ path: path.join(root, "preview.png"), animations: "disabled" });
    const pages = panel.getByRole("navigation", { name: "Spotiflow preview", exact: true });
    const number = pages.getByRole("spinbutton", { name: "Spotiflow preview page" });
    const go = pages.getByRole("button", { name: "Go", exact: true });
    const layout = await pages.evaluate(nav => {
      const box = el => el.getBoundingClientRect();
      const label = nav.querySelector("label"), submit = nav.querySelector("button[type=submit]");
      const input = nav.querySelector("input");
      return {
        fits: nav.scrollWidth <= nav.clientWidth + 1 && label.scrollWidth <= label.clientWidth + 1,
        separated: box(label).right <= box(submit).left,
        inputWidth: box(input).width,
      };
    });
    assert.ok(layout.fits && layout.separated && layout.inputWidth >= 48, JSON.stringify(layout));
    await number.fill("2");
    await go.click();
    await coordinates.getByRole("cell", { name: "26", exact: true }).first().waitFor();
    await pages.getByRole("button", { name: "Previous", exact: true }).click();
    assert.equal(await number.inputValue(), "1");
    assert.equal(await overlay.getAttribute("data-detected-preview"), digest);
    stage("Save " + m.label);
    await panel.getByRole("button", { name: "Save detections to study" }).click();
    await page.getByRole("heading", { name: m.points + " detected points", exact: true }).waitFor();
    await overlay.waitFor({ state: "detached" });
    const after = await readTables(binding);
    assert.equal(after.length, index + 1);
    const table = after.find(t => t.preview_sha256 === digest);
    assert.ok(table);
    assert.deepEqual(after.filter(t => t.id !== table.id), before);
    const receipt = table.native_receipt;
    assert.equal(receipt.model_id, m.id);
    assert.equal(receipt.input_plane_sha256, planeHash);
    assert.equal(receipt.archive_sha256, m.archive);
    assert.equal(receipt.parameters.prob_thresh, m.threshold);
    assert.equal(receipt.full_precision_sha256, m.full);
    assert.equal(receipt.output_sha256, m.csv);
    assert.equal(table.file_sha256, m.csv);
    assert.equal(table.point_count, m.points);
    run.table = table;
  }
  stage("Save and close");
  const accepted = await readTables(binding);
  const state = await page.evaluate(() => window.lociResearch.sessionState());
  await fileMenuAction(page, "Save study");
  await waitForSavedStudyCopy(page, saved, state);
  assert.deepEqual((await dialogCalls(app)).map(d => d.title), [add, "Save research study as"]);
  await close(app); app = undefined;
  stage("Cold reopen without the runtime or models");
  await start("cold-profile", { title: "Open research study", property: "openDirectory", file: saved });
  await page.getByRole("button", { name: "Open study", exact: true }).click();
  const reopened = await waitForSnapshot(page, s => s?.sources.length === 1, "saved study");
  assert.equal(reopened.project.project_id, initial.project.project_id);
  assert.deepEqual(await readTables(binding), accepted);
  for (const { id } of models) {
    const status = await page.evaluate(key => window.lociResearch.spotiflowStatus(key), id);
    assert.equal(status.runtime_ready || status.model_ready, false);
  }
  assert.equal(await sha256(image), inputHash);
  report.cold_reopened = true;
  report.status = "passed";
} catch (error) {
  report.error = String(error);
  await page?.screenshot({ path: path.join(output, "failure.png") }).catch(() => {});
  throw error;
} finally {
  try { if (app) await close(app); }
  finally { await fs.writeFile(path.join(output, "report.json"), JSON.stringify(report, null, 2)); }
}
