/**
 * macOS packaged QA. Run only with an operator-approved offline runtime, a
 * disposable copy of a 3 train + 1 validation teacher study and a separate
 * one-plane candidate study with two precomputed whole-field predictions.
 * Alternatively supply LOCI_QA_ADAPT_ORIGINAL with the licensed April 2025
 * file and four disposable 512-square crops. The adaptation uses that study
 * for both training and prediction. No study path is written to the report.
 * Only file pickers are replaced. This exercises adoption on the disposable
 * study. It confers no review, export or validation status on the originals.
 */
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { installAtlasPickers } from "./model-atlas-qa-helpers.mjs";
import { close, launch, requiredPath, sha256 } from "./research-model-workbench.qa.mjs";
import { selectWorkbenchTool, waitForSnapshot } from "./workbench-qa-helpers.mjs";

const root = requiredPath("LOCI_QA_OUTPUT_ROOT");
const bundle = await fs.realpath(requiredPath("LOCI_PACKAGED_APP"));
const resources = path.join(bundle, "Contents/Resources");
const pack = await fs.realpath(requiredPath("LOCI_QA_RUNTIME_PACK"));
const fields = await fs.realpath(requiredPath("LOCI_QA_FIELDS_COPY"));
const originalFile = process.env.LOCI_QA_ADAPT_ORIGINAL;
const candidates = originalFile ? fields : await fs.realpath(requiredPath("LOCI_QA_CANDIDATES_COPY"));
const profile = path.join(root, "user");
// WorkerClient always isolates managed models under Electron's actual userData.
const checkpoint = path.join(profile, "models/cellpose/4.2.1.1/cpsam");
const build = JSON.parse(await fs.readFile(path.join(resources, "loci-build-identity.json"), "utf8"));
assert.match(process.env.LOCI_QA_SOURCE_COMMIT ?? "", /^[a-f0-9]{40}$/);
assert.equal(build.sourceRevision, process.env.LOCI_QA_SOURCE_COMMIT);
assert.equal(build.sourceDirty, false);
assert.equal(process.env.LOCI_QA_DISPOSABLE, "1");
if (!originalFile) assert.notEqual(fields, candidates);
for (const study of [fields, candidates]) assert.match(study, /\.loci-study$/);
await fs.mkdir(root, { mode: 0o700 });
const report = {
  build, status: "running", stage: "start", displays: [], pages: {},
  asar_sha256: await sha256(path.join(resources, "app.asar")),
  runtime_sha256: await sha256(pack), revisions: [],
};
const errors = [];
let app, page, studio;
const button = (name, parent = studio) => parent.getByRole("button", { name, exact: true });
const label = (name, parent = studio) => parent.getByLabel(name, { exact: true });
const combo = (name, parent = studio) => parent.getByRole("combobox", { name, exact: true });
const capture = async name => {
  const target = path.join(root, name + ".png");
  await page.screenshot({ path: target, scale: "css", animations: "disabled" });
  const info = await studio.evaluate(el => {
    const bounds = el.getBoundingClientRect();
    const outside = [...el.querySelectorAll("button,input,select,summary")].filter(node => {
      if (!node.getClientRects().length) return false;
      const r = node.getBoundingClientRect();
      return r.left + 2 < bounds.left || r.right - 2 > bounds.right;
    });
    return {
      x: innerWidth, y: innerHeight, width: bounds.width, height: bounds.height,
      overflow: outside.map(node => node.tagName + "." + node.className),
    };
  });
  report.pages[name] = { ...info, sha256: await sha256(target) };
  assert.deepEqual(info.overflow, [], name + " has controls outside the dialog");
};
async function start(picks) {
  ({ app, page } = await launch(profile, [], {
    executablePath: path.join(bundle, "Contents/MacOS/Loci"),
    env: { ...process.env, LOCI_MODEL_HOME: path.join(profile, "models") },
  }));
  assert.equal(await app.evaluate(({ app }) => app.getPath("userData")), profile);
  page.setDefaultTimeout(45_000);
  page.on("pageerror", err => errors.push(err.name));
  studio = page.getByTestId("training-workspace");
  report.displays.push(await app.evaluate(({ BrowserWindow, screen }) => {
    const win = BrowserWindow.getAllWindows().find(w => w.isVisible());
    return { content: win.getContentSize(), size: screen.getDisplayMatching(win.getBounds()).size };
  }));
  await installAtlasPickers(app, picks);
}
async function stop() {
  if (app) await close(app);
  app = undefined;
}
async function open(file, count) {
  await start([{ title: "Open research study", property: "openDirectory", file }]);
  const runtime = await page.evaluate(async () => (await window.lociSetup.read()).runtime);
  assert.ok(runtime.running);
  await button("Open study", page).click();
  const before = await waitForSnapshot(page, s => s?.sources.length > 0 && s.results.length === count, "opened disposable study");
  await page.locator('[data-viewer-source][data-prepared="true"]').first().waitFor();
  await selectWorkbenchTool(page, "Analyze");
  await page.getByTestId("training-open").click();
  await studio.waitFor();
  return before;
}
async function inspect(name, right) {
  await button("Inspect native detail").click();
  const dlg = page.getByRole("dialog", { name: "Native detail", exact: true });
  const map = button("Position inspection area", dlg);
  const grid = dlg.locator(".cs-native-grid");
  await grid.waitFor();
  const before = await map.getAttribute("aria-describedby");
  assert.ok(before);
  const read = () => dlg.locator(".cs-origin").textContent();
  const coords = await read();
  await map.press("Shift+ArrowRight");
  if (originalFile) {
    assert.match(coords, /X 0–511\s+Y 0–511/);
    assert.equal(await read(), coords, "The whole crop already fits at native resolution");
  } else {
    await page.waitForFunction(text => document.querySelector(".cs-native[open] .cs-origin")?.textContent !== text, coords);
  }
  await grid.waitFor();
  await label("Compare with a second layer", dlg).check();
  const side = combo("Right side", dlg);
  if (right) await side.selectOption({ label: right });
  const slider = label("Layer divider", dlg);
  const position = Number(await slider.inputValue());
  await slider.press("ArrowRight");
  assert.equal(Number(await slider.inputValue()), position + 1);
  await grid.locator("img").first().waitFor();
  await capture(name);
  await button("Done", dlg).click();
  await dlg.waitFor({ state: "hidden" });
}

async function train(name, adapting) {
  report.stage = "review budget and consent " + name;
  if (originalFile) {
    await combo("Starting weights").selectOption("cellpose-sam-original");
    await button("Check local weights").click();
    const status = studio.locator('.cs-original-weights [role="status"]');
    await status.filter({ hasText: /\S/ }).waitFor();
    assert.equal(await status.textContent(), "Original weights verified on this computer.");
    await button("Set 4 GiB working limit").click();
  }
  await label("Maximum epochs").fill("3");
  await label("Typical diameter (px)").fill("42");
  await combo("Training resolution").selectOption("2");
  await label("Minimum area (px²)").fill("300");
  const advanced = studio.locator("details").filter({ has: studio.page().getByText("Sampling and optimization", { exact: true }) });
  if (!await advanced.evaluate(el => el.open)) await advanced.locator("summary").click();
  if (originalFile) {
    assert.equal(await combo("Patch side (px)").isDisabled(), true);
    assert.equal(await combo("Patch side (px)").inputValue(), "256");
    assert.equal(Number(await label("Learning rate").inputValue()), 0.00005);
  } else await combo("Patch side (px)").selectOption("128");
  await label("Patches per field").fill(originalFile ? "2" : "4");
  await label("Patches per batch").fill("2");
  await label("Epochs without improvement").fill("0");
  if (adapting) {
    assert.match(await combo("Starting weights").inputValue(), /^[a-f0-9]{32}$/);
    assert.equal(Number(await label("Learning rate").inputValue()), 0.0001);
  } else assert.equal(await combo("Starting weights").inputValue(), originalFile ? "cellpose-sam-original" : "");
  await advanced.locator("summary").click();
  await button("Review plan").click();
  const start = studio.getByTestId("training-start");
  await start.waitFor();
  assert.equal(await start.isEnabled(), false);
  assert.equal((await start.innerText()).trim(), originalFile ? "Start adaptation" : adapting ? "Start fine-tuning" : "Start training");
  const approve = label((originalFile ? "Use the original Cellpose-SAM weights for private research. " : "") +
    "I approve training this model within the reviewed budget.");
  await approve.check();
  if (!adapting) {
    await label("Maximum epochs").fill("4");
    await start.waitFor({ state: "hidden" });
    await label("Maximum epochs").fill("3");
    await button("Review plan").click();
    await start.waitFor();
    assert.equal(await start.isEnabled(), false, "An edit must invalidate consent");
    await approve.check();
  }
  await capture(name + "-plan");
  report.stage = name + " optimization";
  await start.click();
  const compare = button("Compare results");
  const failed = studio.getByRole("heading", { name: /^(Failed|Interrupted|Cancelled)\b/ });
  await compare.or(failed).first().waitFor({ timeout: 180_000 });
  if (await failed.isVisible()) {
    const detail = await studio.getByRole("alert").allTextContents();
    throw new Error("Training ended without a result. " + detail.join(" "));
  }
  assert.equal(await compare.isVisible(), true);
  await studio.getByRole("slider").first().press("Home");
  assert.equal(await label("Inspect epoch").inputValue(), "1");
  await label("Inspect epoch").fill("3");
  await capture(name + "-curve");
  await button("Compare results").click();
  report.stage = "inspect " + name;
  await combo("Fields").selectOption("validation");
  if (adapting) await combo("Compare against").selectOption("parent");
  if (originalFile) {
    assert.equal(await combo("Compare against").inputValue(), "unadapted");
    await label("Cutoff").fill("0.75");
    await label("Min area (px²)").fill("564");
  }
  await button("Run comparison").click();
  const choice = studio.locator(".cs-scores tbody th button");
  await choice.first().waitFor({ timeout: 180_000 });
  assert.equal(await choice.count(), 1);
  await choice.click();
  await button("Inspect native detail").waitFor();
  await capture(name + "-comparison");
  await inspect(name + "-detail", (adapting || originalFile) ? "Baseline" : "Reference");
}
try {
  if (originalFile) {
    report.stage = "verify original weights";
    const info = await fs.lstat(originalFile);
    assert.ok(info.isFile() && info.size === 1233587898);
    await fs.mkdir(path.dirname(checkpoint), { recursive:true, mode:0o700 });
    await fs.copyFile(originalFile, checkpoint, fs.constants.COPYFILE_EXCL | fs.constants.COPYFILE_FICLONE);
    report.original_sha256 = await sha256(checkpoint);
    assert.equal(report.original_sha256, "e1440429eb384f95afe32bcba6510f90d518eaedc917ede549bed6804004abe2");
  }
  report.stage = "install offline worker";
  await start([{ title: "Choose a Loci runtime pack", file: pack }]);
  const installed = await page.evaluate(async () => {
    const state = await window.lociSetup.runtime("offline");
    return !!state?.installed && !!state.enabled;
  });
  assert.ok(installed);
  await stop();
  report.stage = "verify copied examples";
  await open(fields, 4);
  const source = combo("Copy a frozen set");
  await source.selectOption({ index: 1 });
  await button("Copy to draft").click();
  await button("Review set (4)").waitFor();
  await studio.getByText("Checking source and labels…", { exact: true }).waitFor({ state: "hidden" });
  await capture("01-examples");
  await button("Review set (4)").click();
  assert.equal(await label("Exploratory training").isChecked(), true);
  await label("Set name").fill("Exploratory desktop QA");
  await label("Permission basis").fill("Private training on owner approved development images and teacher labels");
  assert.equal(await button("Freeze 4 fields").isEnabled(), false);
  await label("I may train on all of these images and masks").check();
  await capture("02-groups");
  await button("Freeze 4 fields").click();
  await train(originalFile ? "03-original" : "03-scratch", false);
  report.stage = "save test-only candidate for adaptation";
  const keep = button("Keep model in study");
  await label("Private model name").fill("Disposable QA parent");
  assert.equal(await keep.isEnabled(), false);
  await label("I inspected the masks and want to keep this version with these settings.").check();
  await keep.click();
  await button(originalFile ? "New correction round" : "Fine-tune a copy").waitFor();
  assert.equal(await button("Export .locicells…").count(), 0);
  await capture("04-model");
  if (originalFile) {
    assert.equal(await button("Fine-tune a copy").count(), 0);
    await button("New correction round").click();
    assert.equal(await combo("Starting weights").inputValue(), "cellpose-sam-original");
  } else {
    await button("Fine-tune a copy").click();
    assert.equal(await combo("Training resolution").inputValue(), "2");
    await train("05-adapt", true);
  }
  await stop();
  report.stage = "predict from independent worker and inspect original grid";
  const original = await open(candidates, originalFile ? 4 : 2);
  await button("My models").click();
  const selector = combo("Private model");
  const id = await selector.locator("option").filter({ hasText: originalFile ? /Disposable QA parent/ : /compact/i }).getAttribute("value");
  assert.match(id, /^[0-9a-f]{32}$/);
  await selector.selectOption(id);
  assert.equal(await button("Export .locicells…").count(), 0);
  if (await button("Whole plane").isVisible()) await button("Whole plane").click();
  if (originalFile) await button("Set 4 GiB working limit").click();
  await button("Preview cells").click();
  await button("Inspect native detail").waitFor();
  await capture("06-whole");
  await inspect("07-prediction", "Image");
  await button("Save masks and measurements").click();
  await studio.waitFor({ state: "hidden" });
  const saved = await waitForSnapshot(page, s => s?.results.length === (originalFile ? 5 : 3), "new prediction");
  const result = saved.results.find(row => !original.results.some(old => old.id === row.id));
  assert.match(result.revision_hash, /^[0-9a-f]{64}$/);
  report.revisions = saved.results.map(r => [r.id, r.revision_hash]).sort();
  await stop();
  report.stage = "cold reopen";
  const reopened = await open(candidates, originalFile ? 5 : 3);
  assert.deepEqual(reopened.results.map(r => [r.id, r.revision_hash]).sort(), report.revisions);
  await button("My models").click();
  await combo("Private model").selectOption(id);
  assert.equal(await combo("Private model").inputValue(), id);
  await stop();
  assert.deepEqual(errors, []);
  report.status = "passed";
  report.stage = "complete";
} catch (error) {
  report.status = "failed";
  if (page) await page.screenshot({ path: path.join(root, "failure.png"), scale: "css" }).catch(() => {});
  throw error;
} finally {
  await fs.writeFile(path.join(root, "journey.json"), JSON.stringify({ ...report, errors }, null, 2));
  await stop();
  if (originalFile) await fs.rm(checkpoint, { force:true });
}
