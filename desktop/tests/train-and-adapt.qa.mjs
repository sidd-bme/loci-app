/**
 * Packaged macOS and Windows x64 QA. Run with an approved offline runtime, a
 * disposable copy of a 3 train + 1 validation teacher study and a separate
 * one-plane candidate study with two precomputed whole-field predictions.
 * Alternatively supply LOCI_QA_ADAPT_ORIGINAL with the licensed April 2025
 * file and four disposable 512-square crops. The adaptation uses that study
 * for both training and prediction. No study path is written to the report.
 * Only file pickers are replaced. This exercises adoption on the disposable
 * study. It confers no review, export or validation status on the originals.
 *
 * Set LOCI_PACKAGED_APP to the bundle, installed app-* or unpacked directory,
 * LOCI_QA_SOURCE_COMMIT to its clean commit, LOCI_QA_OUTPUT_ROOT to a new
 * directory outside the checkout and LOCI_QA_DISPOSABLE=1 for disposable copies.
 * LOCI_QA_BBBC039=1 uses the new Training.loci-study prepared by
 * scripts/qa/bbbc039_training_fields.py as LOCI_QA_FIELDS_COPY. The fifth
 * distinct plate is used for a full-plane prediction after a cold restart.
 * Set LOCI_QA_RUNTIME_PACK unless using bundled full on Windows or in this mode.
 * Windows: node desktop/tests/train-and-adapt.qa.mjs
 * For synthetic LOCI_QA_FIELDS_COPY see scripts/qa/windows_training_fields.py.
 * Mac: use the secondary-display loader described in docs/BUILDING.md.
 */
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { isDirectExecution, isPathInside, modelQaEnvironment } from "../../scripts/packaged-qa-platform.mjs";
import { parseDevelopmentBuildIdentity } from "../src/main/build-identity.ts";
import {
  CELLPOSE_RUNTIME_VERSION, resolveCellposePin, resolveInstalledAppLayout, validateIsolatedOutputRoot,
} from "./cellpose-workbench-qa-helpers.mjs";
import { installAtlasPickers } from "./model-atlas-qa-helpers.mjs";
import { selectWorkbenchTool, waitForSnapshot } from "./workbench-qa-helpers.mjs";

export async function trainingLayout({
  bundle, output, projectRoot, studies, commit, platform = process.platform, arch = process.arch,
}) {
  const layout = await resolveInstalledAppLayout(await fs.realpath(bundle), { platform, arch, pathApi: path });
  const root = path.join(await fs.realpath(path.dirname(output)), path.basename(output));
  const boundaries = {
    projectRoot: await fs.realpath(projectRoot), appRoot: layout.appPath, installRoot: layout.installRoot,
    platform, pathApi: path, allowMacIgnoredEvidence: false,
  };
  const profiles = platform === "win32"
    ? [process.env.APPDATA, process.env.LOCALAPPDATA].filter(Boolean).map(dir => path.join(dir, "Loci"))
    : [path.join(homedir(), "Library/Application Support/Loci")];
  for (const target of [root, ...studies]) {
    validateIsolatedOutputRoot(target, boundaries);
    for (const profile of profiles)
      assert.ok(!isPathInside(profile, target, { platform }), "Keep QA outside the normal Loci profile");
  }
  for (const study of studies) {
    assert.match(study, /\.loci-study$/);
    assert.ok(!isPathInside(study, root, { platform }), "Keep QA output outside the disposable studies");
  }
  const identity = path.join(layout.resourcesDir, "loci-build-identity.json");
  const build = parseDevelopmentBuildIdentity(JSON.parse(await fs.readFile(identity, "utf8")));
  assert.match(commit ?? "", /^[a-f0-9]{40}$/);
  assert.equal(build.sourceRevision, commit);
  assert.equal(build.sourceDirty, false);
  await fs.mkdir(root, { mode: 0o700, recursive: false });
  return { layout, root, build };
}

export function verifyTrainingRuntime({ runtime, inventory }, fromPack) {
  assert.equal(runtime.installed, true);
  assert.equal(runtime.enabled, true);
  assert.equal(runtime.running, true);
  assert.equal(runtime.bundled, !fromPack);
  assert.equal(runtime.issue, null);
  assert.equal(inventory?.variant, "full");
  assert.ok(inventory.capabilities.some(item => item.id === "local-torch" && item.installed === true));
}

async function runTrainingJourney() {
  const { close, launch, plainDirectory, plainFile, projectRoot, requiredPath, sha256 } =
    await import("./research-model-workbench.qa.mjs");
  assert.equal(process.env.LOCI_QA_DISPOSABLE, "1");
  const broad = process.env.LOCI_QA_BBBC039 === "1";
  if (broad) assert.ok(!process.env.LOCI_QA_ADAPT_ORIGINAL, "Use one training fixture at a time");
  const plates = new Map([
    ["588808cacb2985263edd7afff831e1391b37b83f796a496d124b1cc3ebde59e6", "Plate 20639"],
    ["5029f62a7cd06ad30d528ac22fa83a94ac0f2aef9d01f041ff96e80ea621ae9d", "Plate 20592"],
    ["be0de5924e22ab3f7ff7e39cc041b8f3c71d4f0ee2f3deff9a29f7ce102133e1", "Plate 20585"],
    ["6d9c79e14473510fce59f9634e25eca437dff8893de5143f8d27c3a9ece321fc", "Plate 20608"],
  ]);
  const broadInputs = [...plates.keys()].sort();
  const predictionField = "c118bfba48188ad76d17c36135384f7658bf98c4399d97a037b3cd0623ce78ff";
  const pack = (broad || process.platform === "win32") && !process.env.LOCI_QA_RUNTIME_PACK ? null : requiredPath("LOCI_QA_RUNTIME_PACK");
  if (pack) await plainFile(pack, "Offline runtime pack");
  const originalFile = process.env.LOCI_QA_ADAPT_ORIGINAL && requiredPath("LOCI_QA_ADAPT_ORIGINAL");
  const pin = resolveCellposePin("cellpose-sam");
  if (originalFile) assert.equal((await plainFile(originalFile, "Original checkpoint")).size, pin.sizeBytes);
  const studyCopy = async key => {
    const folder = requiredPath(key);
    await plainDirectory(folder, key);
    await plainFile(path.join(folder, "study.sqlite3"), "Study database");
    return fs.realpath(folder);
  };
  const fields = await studyCopy("LOCI_QA_FIELDS_COPY");
  const sameStudy = Boolean(originalFile || broad);
  const candidates = sameStudy ? fields : await studyCopy("LOCI_QA_CANDIDATES_COPY");
  if (!sameStudy) assert.notEqual(fields, candidates);
  const { root, layout, build } = await trainingLayout({
    bundle: requiredPath("LOCI_PACKAGED_APP"), output: requiredPath("LOCI_QA_OUTPUT_ROOT"),
    projectRoot, studies: [fields, candidates], commit: process.env.LOCI_QA_SOURCE_COMMIT,
  });
  const profile = path.join(root, "user");
  const { env, directories } = modelQaEnvironment(profile, layout.platform);
  await Promise.all(directories.map(dir => fs.mkdir(dir, { mode: 0o700, recursive: true })));
  // WorkerClient always isolates managed models under Electron's actual userData.
  const checkpoint = path.join(profile, "models", "cellpose", CELLPOSE_RUNTIME_VERSION, pin.artifactId);
  const report = {
    build, status: "running", stage: "start", displays: [], pages: {},
    platform: layout.platform, arch: layout.arch, layout: layout.layoutKind,
    executable_sha256: await sha256(layout.executable), bundled_worker_sha256: await sha256(layout.worker),
    asar_sha256: await sha256(layout.asar), runtime_sha256: pack ? await sha256(pack) : null,
    worker: pack ? "offline-pack" : "bundled-full", runs: [], revisions: [],
    review: "Automated QA on machine labels. No human scientific review or accuracy assessment.",
  };
  const errors = [];
  let app, page, studio;
  const button = (name, parent = studio) => parent.getByRole("button", { name, exact: true });
  const label = (name, parent = studio) => parent.getByLabel(name, { exact: true });
  const combo = (name, parent = studio) => parent.getByRole("combobox", { name, exact: true });
  const detail = name => studio.locator(".cs-pages > :not([hidden]) dl.cs-info > div")
    .filter({ has: page.getByText(name, { exact: true }) }).locator("dd").textContent();
  const readPrediction = id => page.evaluate(result_id =>
    window.lociResearch.execute("result", { result_id, limit: 1000 }), id);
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
    ({ app, page } = await launch(profile, [], { executablePath: layout.executable, cwd: root, env }));
    const actual = await app.evaluate(({ app }) => app.getPath("userData"));
    assert.equal(await fs.realpath(actual), await fs.realpath(profile));
    page.setDefaultTimeout(45_000);
    page.on("pageerror", err => errors.push(err.name));
    studio = page.getByTestId("training-workspace");
    report.displays.push(await app.evaluate(({ BrowserWindow, screen, session }) => {
      session.defaultSession.enableNetworkEmulation({ offline: true });
      const win = BrowserWindow.getAllWindows().find(w => w.isVisible());
      const { size, workAreaSize, scaleFactor } = screen.getDisplayMatching(win.getBounds());
      return { content: win.getContentSize(), size, workAreaSize, scaleFactor };
    }));
    await installAtlasPickers(app, picks);
  }
  async function stop() {
    if (app) await close(app);
    app = undefined;
  }
  async function open(file, count, predict = false) {
    await start([{ title: "Open research study", property: "openDirectory", file }]);
    verifyTrainingRuntime(await page.evaluate(() => window.lociSetup.read()), Boolean(pack));
    await button("Open study", page).click();
    const before = await waitForSnapshot(page, s => s?.sources.length > 0 && s.results.length === count, "opened disposable study");
    await page.locator('[data-viewer-source][data-prepared="true"]').first().waitFor();
    if (broad) {
      assert.deepEqual(before.sources.map(source => source.sha256).sort(), [...broadInputs, predictionField].sort());
      if (predict) {
        const source = before.sources.find(item => item.sha256 === predictionField);
        await page.locator(`#research-image-list button[data-source-id="${source.id}"]`).click();
        await page.locator(`[data-viewer-source="${source.id}"][data-prepared="true"]`).waitFor();
      }
      await page.keyboard.press("Control+k");
      await combo("Search all tools", page).fill("Train & adapt");
      await page.getByRole("option", { name: "Train & adapt", exact: true }).click();
    } else {
      await selectWorkbenchTool(page, "Analyze");
      const methods = page.getByText("Reusable methods", { exact: true });
      if (!await methods.evaluate(summary => summary.parentElement.open)) await methods.click();
      await page.getByTestId("training-open").click();
    }
    await studio.waitFor();
    return before;
  }
  async function inspect(name, right) {
    await button("Inspect native detail").click();
    const dlg = page.getByRole("dialog", { name: "Native detail", exact: true });
    const map = button("Position inspection area", dlg);
    const grid = dlg.locator(".cs-native-grid");
    await grid.waitFor();
    const read = () => dlg.locator(".cs-origin").textContent();
    const coords = await read();
    if (originalFile) {
      assert.match(coords, /X 0–511\s+Y 0–511/);
      await dlg.getByText("The whole field fits at native resolution.", { exact: true }).waitFor();
      assert.equal(await map.count(), 0);
      await dlg.getByAltText("Source image overview", { exact: true }).waitFor();
    } else {
      assert.ok(await map.getAttribute("aria-describedby"));
      await map.press("Shift+ArrowRight");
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
    await studio.getByText(/^3 training, 1 validation, 0 sealed test fields\. Exploratory set\./).waitFor();
    assert.equal(await combo("Compute target").inputValue(), "");
    assert.equal(await combo("Device").inputValue(), "cpu");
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
    assert.equal(await start.isEnabled(), !originalFile);
    assert.equal((await start.innerText()).trim(), originalFile ? "Start adaptation" : adapting ? "Start fine-tuning" : "Start training");
    const approve = label((originalFile ? "Use the original Cellpose-SAM weights for private research. " : "") +
      "I approve training this model within the reviewed budget.");
    if (originalFile) await approve.check();
    else assert.equal(await approve.count(), 0, "Local training needs only the explicit Start action");
    if (!adapting) {
      await label("Maximum epochs").fill("4");
      await start.waitFor({ state: "hidden" });
      await label("Maximum epochs").fill("3");
      await button("Review plan").click();
      await start.waitFor();
      assert.equal(await start.isEnabled(), !originalFile, "An edit must invalidate external weight consent");
      if (originalFile) await approve.check();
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
    const run = {
      name, device: await detail("Device"), runtime: await detail("Runtime"),
      weights_sha256: await detail("Weights SHA-256"), steps: Number(await detail("Optimization steps")),
    };
    assert.equal(run.device, "CPU");
    if (layout.platform === "win32") assert.equal(run.runtime, "win32, Torch 2.13.0+cpu");
    assert.match(run.weights_sha256, /^[a-f0-9]{64}$/);
    assert.equal(run.steps, originalFile ? 9 : 18);
    report.runs.push(run);
    await studio.getByRole("slider").first().press("Home");
    assert.equal(await label("Inspect epoch").inputValue(), "1");
    await label("Inspect epoch").fill("3");
    await capture(name + "-curve");
    await button("Compare results").click();
    report.stage = "inspect " + name;
    await combo("Fields").selectOption("validation");
    if (adapting) assert.equal(await combo("Compare against").inputValue(), "parent");
    else if (!originalFile) {
      assert.equal(await combo("Compare against").inputValue(), "");
      assert.ok(await button("Run comparison").isDisabled());
      await combo("Compare against").selectOption(broad ? "bright" : "dark");
    }
    if (originalFile) {
      assert.equal(await combo("Compare against").inputValue(), "unadapted");
      await label("Cutoff").fill("0.75");
      await label("Min area (px²)").fill("564");
    }
    const checkActionVisible = async () => {
      const inView = await button("Run comparison").evaluate(control => {
        const box = control.getBoundingClientRect();
        const side = control.closest("aside").getBoundingClientRect();
        return box.bottom <= side.bottom && box.top >= side.top &&
          control.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
      });
      assert.equal(inView, true, "Run comparison should be reachable without scrolling");
    };
    if (broad && !adapting) {
      report.stage = "suggest settings on training fields";
      const cutoff = label("Cutoff");
      const area = label("Min area (px²)");
      const current = async () => [Number(await cutoff.inputValue()), Number(await area.inputValue())];
      const before = await current();
      await button("Suggest settings").click();
      const choices = studio.getByRole("table", { name: "Training suggestions" });
      await choices.waitFor();
      await studio.getByText(/3 training fields in 3 acquisition groups\./u).waitFor();
      const trials = choices.getByRole("radio");
      const settings = await trials.evaluateAll(items => items.map(item => item.getAttribute("aria-label")));
      const scores = await choices.locator("tbody tr").evaluateAll(rows => rows.map(row =>
        Array.from(row.querySelectorAll("td"), cell => cell.innerText)));
      assert.equal(scores.length, 25);
      assert.ok(scores.every(cells => cells.length === 7 && cells[4] === "3/3"));
      assert.equal(await choices.evaluate(t => t.parentElement.scrollWidth <= t.parentElement.clientWidth), true);
      await checkActionVisible();
      assert.equal(settings.length, 25);
      assert.deepEqual(await current(), before, "Suggestions must not silently change settings");
      const alternative = settings.findIndex(item => !item.endsWith(`Cutoff ${before[0]}, minimum ${before[1]} px²`));
      assert.ok(alternative >= 0);
      await trials.first().press("ArrowDown");
      assert.equal(await trials.nth(1).isChecked(), true);
      assert.deepEqual(await current(), before, "Reading another row must not change settings");
      await choices.locator("tbody tr").nth(alternative).getByRole("cell").first().click();
      assert.equal(await trials.nth(alternative).isChecked(), true);
      await button("Use these settings").click();
      const chosen = await current();
      assert.notDeepEqual(chosen, before);
      assert.equal(settings[alternative], `${alternative + 1}. Cutoff ${chosen[0]}, minimum ${chosen[1]} px²`);
      await capture(name + "-settings");
      await button("Reset").click();
      assert.deepEqual(await current(), before);
      report.suggestions = { settings, scores, chosen, reset: before };
    }
    await button("Run comparison").click();
    const choice = studio.locator(".cs-scores tbody th button");
    await choice.first().waitFor({ timeout: 180_000 });
    assert.equal(await choice.count(), 1);
    assert.ok(await label("Private model name").inputValue());
    assert.ok(await button("Keep model in study").isEnabled(), "A saved comparison can be kept before opening a field");
    assert.equal(await studio.getByLabel(/I inspected the masks/).count(), 0);
    await choice.click();
    await button("Inspect native detail").waitFor();
    const field = studio.getByRole("table", { name: "Selected field agreement" });
    const rows = field.getByRole("row");
    assert.equal(await rows.count(), 3);
    assert.equal(await rows.nth(1).getByRole("rowheader").innerText(), "Candidate");
    if (broad && !adapting && !originalFile) {
      assert.equal(await rows.nth(2).getByRole("rowheader").innerText(), "Otsu (bright objects)");
      assert.equal(await rows.nth(2).getByRole("cell").first().innerText(), "84");
      await checkActionVisible();
      const scoreLayout = await field.evaluate(table => {
        const pane = table.closest(".cs-scroll").getBoundingClientRect();
        const preview = table.closest(".cs-inspected").querySelector(".cs-image-frame").getBoundingClientRect();
        return { top: preview.top - pane.top, height: preview.height, bottom: pane.bottom - table.getBoundingClientRect().bottom };
      });
      assert.ok(scoreLayout.top >= 0 && scoreLayout.bottom >= 0 && scoreLayout.height >= 192,
        "Fit should show both the preview and field agreement " + JSON.stringify(scoreLayout));
      report.scoreLayout = scoreLayout;
      await button("Show training suggestions").click();
      await studio.getByRole("table", {name: "Training suggestions"}).waitFor();
      assert.equal(await field.isVisible(), false);
      await button("Show saved comparison").click();
      await field.waitFor();
      await checkActionVisible();
    }
    await capture(name + "-comparison");
    await inspect(name + "-detail", (adapting || originalFile) ? "Baseline" : "Reference");
  }
  async function verifyAdaptation() {
    await studio.getByText(/^Exploratory\. 4 machine-labelled fields\./).waitFor();
    assert.equal(await detail("Training fields"), "3");
    assert.equal(await detail("Validation fields"), "1");
    assert.equal(await detail("Starting weights"), pin.sha256);
    assert.equal(await detail("Weights SHA-256"), report.runs[0].weights_sha256);
    assert.equal(await detail("Export weights"), "Withheld");
    assert.equal(await detail("Remote training"), "Withheld");
  }

  let copied = false;
  try {
    if (originalFile) {
      report.stage = "verify original weights";
      await fs.mkdir(path.dirname(checkpoint), { recursive:true, mode:0o700 });
      const clone = layout.platform === "darwin" ? fs.constants.COPYFILE_FICLONE : 0;
      await fs.copyFile(originalFile, checkpoint, fs.constants.COPYFILE_EXCL | clone);
      copied = true;
      report.original_sha256 = await sha256(checkpoint);
      assert.equal(report.original_sha256, pin.sha256);
    }
    if (pack) {
      report.stage = "install offline worker";
      await start([{ title: "Choose a Loci runtime pack", file: pack }]);
      const installed = await page.evaluate(async () => {
        const state = await window.lociSetup.runtime("offline");
        return !!state?.installed && !!state.enabled;
      });
      assert.ok(installed);
      await stop();
    }
    report.stage = "verify copied examples";
    const input = await open(fields, 4);
    const inputRevisions = input.results.map(r => [r.id, r.revision_hash]).sort();
    if (broad) assert.deepEqual(input.results.map(r => r.source_sha256).sort(), broadInputs);
    const nativeShape = broad ? [520, 696] : [512, 512];
    if (sameStudy) report.inputs = input.results.map(row => {
      assert.deepEqual(row.arrays.labels.shape, nativeShape);
      assert.match(row.source_sha256, /^[0-9a-f]{64}$/);
      assert.match(row.arrays.labels.sha256, /^[0-9a-f]{64}$/);
      return { revision_hash: row.revision_hash, source_sha256: row.source_sha256,
        labels_artifact_sha256: row.arrays.labels.sha256 };
    });
    if (broad) {
      // Inspect and assign from the actual list. Copying an existing set alone
      // would never reveal a broken preview or disabled assignment controls.
      for (const [index, result] of input.results.entries()) {
        const row = studio.locator(".cs-fields tbody tr").filter({ hasText: result.revision_hash.slice(0, 7) });
        await row.getByRole("button").click();
        const aside = studio.locator(".cs-aside");
        await aside.getByText(new RegExp("of " + result.object_count + " objects touch the edge")).waitFor();
        assert.equal(await aside.getByRole("alert").count(), 0);
        await label("Acquisition group").fill(plates.get(result.source_sha256));
        await combo("Use for").selectOption(plates.get(result.source_sha256) === "Plate 20608" ? "validation" : "train");
        await combo("Reference").selectOption("teacher");
        assert.equal(await studio.getByLabel(/Labels cover each entire field/).count(), 0);
        await button("Add complete field").click();
        await button(`Review set (${index + 1})`).waitFor();
        await row.getByText(plates.get(result.source_sha256), { exact: true }).waitFor();
      }
    } else {
      const source = combo("Copy a frozen set");
      await source.selectOption({ index: 1 });
      await button("Copy to draft").click();
    }
    await button("Review set (4)").waitFor();
    await studio.getByText("Checking source and labels…", { exact: true }).waitFor({ state: "hidden" });
    await capture("01-examples");
    await button("Review set (4)").click();
    assert.equal(await label("Exploratory training").isChecked(), true);
    assert.equal(await detail("Reviewed fields"), "0");
    assert.equal(await detail("Machine-labelled fields"), "4");
    await label("Set name").fill("Exploratory desktop QA");
    await label("Permission basis").fill(broad ? "Public BBBC039 training fields (CC0) and local machine labels" :
      "Private training on owner approved development images and teacher labels");
    assert.equal(await button("Freeze 4 fields").isEnabled(), false);
    await label("I may train on all of these images and masks").check();
    await capture("02-groups");
    await button("Freeze 4 fields").click();
    await train(originalFile ? "03-original" : "03-scratch", false);
    report.stage = "save test-only candidate for adaptation";
    const keep = button("Keep model in study");
    if (broad) {
      const savedComparisons = combo("Saved comparisons");
      const key = await savedComparisons.inputValue();
      assert.match(key, /^[0-9a-f]{32}$/);
      await savedComparisons.selectOption("");
      await keep.waitFor({ state: "detached" });
      await savedComparisons.selectOption(key);
      await keep.waitFor();
      assert.equal(await button("Inspect native detail").count(), 0);
      await capture("03b-keep-from-scores");
    }
    await label("Private model name").fill("");
    assert.equal(await keep.isEnabled(), false);
    await label("Private model name").fill("Disposable QA parent");
    assert.ok(await keep.isEnabled());
    await keep.click();
    await button(originalFile ? "New correction round" : "Fine-tune a copy").waitFor();
    assert.equal(await button("Export .locicells…").count(), 0);
    await capture("04-model");
    if (originalFile) {
      await verifyAdaptation();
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
    const original = await open(candidates, sameStudy ? 4 : 2, true);
    if (sameStudy) assert.deepEqual(original.results.map(r => [r.id, r.revision_hash]).sort(), inputRevisions);
    await button("My models").click();
    const selector = combo("Private model");
    const id = await selector.locator("option").filter({ hasText: sameStudy ? /Disposable QA parent/ : /compact/i }).getAttribute("value");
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
    const saved = await waitForSnapshot(page, s => s?.results.length === (sameStudy ? 5 : 3), "new prediction");
    const additions = saved.results.filter(row => !original.results.some(old => old.id === row.id));
    assert.equal(additions.length, 1);
    const [result] = additions;
    assert.match(result.revision_hash, /^[0-9a-f]{64}$/);
    const record = sameStudy ? await readPrediction(result.id) : null;
    if (sameStudy) {
      if (broad) assert.equal(result.source_sha256, predictionField);
      assert.deepEqual(result.arrays.labels.shape, nativeShape);
      assert.match(result.arrays.labels.sha256, /^[0-9a-f]{64}$/);
      assert.equal(record.result.revision_hash, result.revision_hash);
      assert.equal(record.total_rows, result.object_count);
      assert.equal(record.measurements.length, record.total_rows);
      const model = record.provenance.cell_model;
      assert.equal(model.model_id, id);
      assert.equal(model.weights_sha256, report.runs[0].weights_sha256);
      if (originalFile) assert.deepEqual(model.detection, { foreground_threshold: 0.75, min_area_px: 564 });
      assert.match(model.measurements_sha256, /^[0-9a-f]{64}$/);
      report.prediction = {
        model_id: id, result_id: result.id, source_sha256: result.source_sha256,
        labels_artifact_sha256: result.arrays.labels.sha256, objects: result.object_count,
        measurement_basis: record.provenance.measurement_basis, measurements_sha256: model.measurements_sha256,
      };
    }
    report.revisions = saved.results.map(r => [r.id, r.revision_hash]).sort();
    assert.deepEqual(report.revisions.filter(([key]) => key !== result.id),
      original.results.map(r => [r.id, r.revision_hash]).sort());
    await stop();
    report.stage = "cold reopen";
    const reopened = await open(candidates, sameStudy ? 5 : 3, true);
    assert.deepEqual(reopened.results.map(r => [r.id, r.revision_hash]).sort(), report.revisions);
    await button("My models").click();
    await combo("Private model").selectOption(id);
    assert.equal(await combo("Private model").inputValue(), id);
    if (sameStudy) {
      if (originalFile) await verifyAdaptation();
      const prediction = reopened.results.find(row => row.id === result.id);
      assert.deepEqual(await readPrediction(result.id), record);
      assert.deepEqual(prediction.arrays, result.arrays);
      const artifacts = path.join(candidates, "artifacts");
      await plainDirectory(artifacts, "Study artifacts");
      for (const { sha256: digest, bytes } of [prediction.arrays.image, prediction.arrays.labels]) {
        assert.match(digest, /^[0-9a-f]{64}$/);
        const file = path.join(artifacts, digest + ".npy");
        assert.equal((await plainFile(file, "Prediction artifact")).size, bytes);
        assert.equal(await sha256(file), digest);
      }
    }
    if (broad) {
      report.stage = "segment and measure without preview";
      if (await button("Whole plane").isVisible()) await button("Whole plane").click();
      assert.equal(await button("Save masks and measurements").count(), 0);
      await capture("08-direct");
      await button("Segment & measure").click();
      await studio.waitFor({ state: "hidden" });
      const after = await waitForSnapshot(page, s => s?.results.length === 6, "one direct prediction");
      const added = after.results.filter(row => !reopened.results.some(old => old.id === row.id));
      assert.equal(added.length, 1);
      const direct = added[0];
      assert.equal(direct.source_sha256, predictionField);
      assert.deepEqual(direct.arrays, result.arrays);
      assert.equal(direct.object_count, result.object_count);
      assert.ok(!direct.review);
      const measured = await readPrediction(direct.id);
      const binding = measured.provenance.cell_model;
      assert.match(binding.prediction_sha256, /^[0-9a-f]{64}$/);
      assert.equal(binding.preview_sha256, undefined);
      assert.equal(binding.model_id, id);
      assert.equal(binding.weights_sha256, report.runs[0].weights_sha256);
      assert.equal(binding.measurements_sha256, record.provenance.cell_model.measurements_sha256);
      assert.deepEqual(measured.measurements, record.measurements);
      await stop();
      const cold = await open(candidates, 6, true);
      assert.deepEqual(cold.results.map(r => [r.id, r.revision_hash]).sort(),
        after.results.map(r => [r.id, r.revision_hash]).sort());
      assert.deepEqual(await readPrediction(direct.id), measured);
      report.direct = { result_id: direct.id, objects: direct.object_count, prediction_sha256: binding.prediction_sha256 };
    }
    await stop();
    assert.deepEqual(errors, []);
    report.status = "passed";
    report.stage = "complete";
  } catch (error) {
    report.status = "failed";
    if (page) await page.screenshot({ path: path.join(root, "failure.png"), scale: "css" }).catch(() => {});
    throw error;
  } finally {
    try {
      await stop();
    } finally {
      if (copied) await fs.rm(checkpoint, { force:true });
      await fs.writeFile(path.join(root, "journey.json"), JSON.stringify({ ...report, errors }, null, 2), { flag: "wx" });
    }
  }
}

if (isDirectExecution(process.argv[1], import.meta.url)) await runTrainingJourney();
