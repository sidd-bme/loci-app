/**
 * Packaged macOS CytAssist FFPE journey with the original 10x public sections.
 * Set LOCI_QA_CYTASSIST_SPLIT=1 to verify both native comparison canvases.
 * From repository root, set absolute LOCI_QA_CYTASSIST_ROOT,
 * LOCI_QA_REFERENCE_PYTHON (h5py, NumPy, SciPy) and LOCI_QA_OUTPUT_ROOT.
 * For the GUI journey also set LOCI_PACKAGED_APP and LOCI_QA_SOURCE_COMMIT,
 * and install the ordinary desktop dev dependencies. Run serially:
 *   node desktop/tests/cytassist-spots.qa.mjs [--prepare-only]
 * Set LOCI_QA_CYTASSIST_NORMALIZED=1 to persist the per-10,000 display across cold reopen.
 * Set LOCI_QA_CYTASSIST_REGIONS=1 to exercise saved-region counting and export.
 * Set LOCI_QA_CYTASSIST_PORTABLE=1 to import the ZIP after moving both acquisitions offline.
 * Optional LOCI_QA_H5AD and LOCI_QA_XENIUM_ZIP exercise the public molecular fixtures.
 * Prepare-only verifies and copies the original fixtures without launching the app.
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, promises as fs } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { linkedObservations, welcomeMolecules } from "./molecular.qa-helper.mjs";
import { skipFreshSetup } from "./settings-qa-helpers.mjs";
import { copyCytAssistAcquisitions, verifyCytAssistRelink } from "./cytassist-relink-stage.mjs";
import { measureSpot } from "../../scripts/qa/cytassist_canvas.mjs";
import { verifySplitCanvases } from "./cytassist-split.qa-helper.mjs";
import { startProcessTreeRssSampler } from "./navigation-performance-qa-helpers.mjs";
import { drawCountRectangle, verifyCountReview } from "./cytassist-count-review.qa-helper.mjs";
import { fileMenuAction, selectWorkbenchTool, waitForSnapshot } from "./workbench-qa-helpers.mjs";

const exec = promisify(execFile);
const repo = path.resolve(import.meta.dirname, "../..");
const oracle = path.join(repo, "scripts/qa/cytassist_oracle.py");
const { env } = process;
const args = process.argv.slice(2);
assert.ok(args.length === 0 || (args.length === 1 && args[0] === "--prepare-only"), "Unexpected CLI argument");
const prepareOnly = args.length === 1;

function requiredAbsolute(name) {
  const value = env[name];
  assert.ok(value && path.isAbsolute(value), `Set ${name} to an absolute path`);
  return value;
}

const fixtureRoot = await fs.realpath(requiredAbsolute("LOCI_QA_CYTASSIST_ROOT"));
const python = requiredAbsolute("LOCI_QA_REFERENCE_PYTHON");
const outputRoot = requiredAbsolute("LOCI_QA_OUTPUT_ROOT");
function assertOutsideFixtureTree(destination) {
  const relative = path.relative(fixtureRoot, destination);
  assert.ok(relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative),
    "Write receipts outside the source fixture tree");
}

assertOutsideFixtureTree(outputRoot);
await fs.mkdir(outputRoot, { recursive: true });
const realOutputRoot = await fs.realpath(outputRoot);
assertOutsideFixtureTree(realOutputRoot);
const output = await fs.mkdtemp(path.join(realOutputRoot, "cytassist-spots-"));
const study = path.join(output, "CytAssist QA.loci-study");
const isolatedEnv = { ...env, LOCI_MODEL_HOME: path.join(output, "models") };
delete isolatedEnv.PYTHONPATH;
delete isolatedEnv.ELECTRON_RUN_AS_NODE;
const report = {
  schema: "loci.cytassist-packaged-qa/v1",
  status: "running", started_at: new Date().toISOString(),
  checks: [], files_sha256: {}, numerical_readback: [], canvas: [], dialogs: [], renderer_errors: [],
  renderer_network_requests: [], rapid_switches: [],
  memory: { method: "Sampled process-tree RSS in KiB, first sample after launch and before study actions",
    stages: {} },
};
let app, page, expect, prediction, rssSampler, disposable;
const button = (scope, name) => scope.getByRole("button", { name, exact: true });
const paths = section => {
  const root = path.join(disposable, section.section_id);
  const spatial = path.join(root, "spatial");
  return { spatial, matrix: path.join(root, "filtered_feature_bc_matrix.h5"), png: path.join(spatial, "tissue_hires_image.png") };
};

async function digest(file) {
  const hash = createHash("sha256");
  for await (const buffer of createReadStream(file)) hash.update(buffer);
  return hash.digest("hex");
}

async function save(name, value) {
  const destination = path.join(output, name);
  await fs.writeFile(destination, JSON.stringify(value, null, 2) + "\n", { flag: "wx" });
  report.files_sha256[name] = await digest(destination);
}

async function screenshot(name, target = page) {
  const destination = path.join(output, name + ".png");
  await target.screenshot({ path: destination });
  report.files_sha256[path.basename(destination)] = await digest(destination);
}

async function runOracle(...options) {
  const result = await exec(python, [oracle, fixtureRoot, ...options], {
    cwd: output, env: isolatedEnv, timeout: 120_000, maxBuffer: 8 * 1024 ** 2,
  });
  return JSON.parse(result.stdout);
}

async function openApp(electron, executable, stage) {
  const profile = path.join(output, "profile-" + stage);
  app = await electron.launch({
    executablePath: executable,
    args: ["--user-data-dir=" + profile, "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost"],
    env: isolatedEnv, cwd: output, timeout: 90_000,
  });
  rssSampler = await startProcessTreeRssSampler(app.process().pid, {
    intervalMs: 100, workerCommandIncludes: "loci-engine",
  });
  page = await app.firstWindow();
  page.setDefaultTimeout(25_000);
  page.on("pageerror", error => report.renderer_errors.push({ stage, message: error.message }));
  page.on("request", request => {
    if (/^https?:/u.test(request.url())) report.renderer_network_requests.push({ stage, url: request.url() });
  });
  await app.evaluate(({ dialog, BrowserWindow, screen }) => {
    const win = BrowserWindow.getAllWindows()[0];
    const { x, y, width, height } = screen.getPrimaryDisplay().workArea;
    win.setBounds({ x, y, width: Math.min(width, 1400), height: Math.min(height, 925) });
    win.show();
    const records = globalThis.cytAssistQaDialogs = { queue: [], observed: [] };
    function choose(kind, args) {
      const title = args.at(-1)?.title;
      const entry = records.queue.shift();
      records.observed.push({ kind, title, selection_count: entry?.files.length ?? 0 });
      if (!entry || entry.title !== title || entry.kind !== kind) {
        throw new Error(`Unexpected native file picker: ${kind} ${title}`);
      }
      return kind === "save"
        ? { canceled: false, filePath: entry.files[0] }
        : { canceled: false, filePaths: entry.files };
    }
    dialog.showOpenDialog = async (...args) => choose("open", args);
    dialog.showSaveDialog = async (...args) => choose("save", args);
  });
  await page.locator("main.image-first-empty").waitFor({ state: "visible" });
  if (isolatedEnv.LOCI_QA_SKIP_SETUP !== "1") {
    report.setup ??= {};
    report.setup[stage] = await skipFreshSetup(page, "full");
  }
}

async function pick(title, files, kind = "open") {
  await app.evaluate((_, item) => { globalThis.cytAssistQaDialogs.queue.push(item); }, { title, files, kind });
}

async function closeApp(stage) {
  if (!app) return;
  const closing = app;
  app = undefined;
  try {
    if (rssSampler) {
      report.memory.stages[stage] = await rssSampler.stop();
      rssSampler = undefined;
    }
    const { queue, observed } = await closing.evaluate(() => globalThis.cytAssistQaDialogs);
    report.dialogs.push({ stage, observed });
    assert.equal(queue.length, 0, "An expected native dialog did not run");
  } finally {
    await closing.close();
  }
}

async function api(method, args = []) {
  return page.evaluate(({ method, args }) => window.lociResearch[method](...args), { method, args });
}

async function sections() {
  return api("listCytAssistSections");
}

function assertSection(section, expected, source) {
  assert.match(section.id, /^[a-f0-9]{32}$/u);
  for (const key of ["library_id", "section_id", "sample_id", "space_ranger_version", "width", "height",
    "in_tissue_count", "position_count", "feature_count", "hires_scale", "spot_diameter_hires_px"]) {
    assert.equal(section[key], expected[key], `Wrong checked section ${key}`);
  }
  assert.equal(section.source_id, source.id);
  assert.equal(section.source_sha256, expected.file_sha256.hires_image);
  assert.equal(source.sha256, section.source_sha256);
  assert.equal(source.metadata.format, "PNG");
  assert.equal(source.metadata.physical_calibration ?? null, null, "Hires pixels have no calibrated microns");
}

function assertSpot(actual, reference, featureId) {
  const barcode = reference.barcode;
  assert.equal(actual.barcode, barcode);
  assert.equal(actual.in_tissue, reference.in_tissue, barcode);
  assert.equal(actual.state, reference.in_tissue ? "measured" : "excluded", barcode);
  assert.equal(actual.library_umi, reference.library_umi, barcode);
  assert.equal(actual.umi, reference.umis[featureId], barcode);
  assert.ok(actual.umi === null || Number.isSafeInteger(actual.umi), `Non-integer count for ${barcode}`);
  for (const axis of ["fullres_col", "fullres_row"]) assert.equal(actual[axis], reference[axis], barcode);
  for (const axis of ["x", "y"]) assert.ok(Math.abs(actual[axis] - reference[axis]) <= 1e-9, `${barcode}: ${axis}`);
}

async function verifySectionValues(expected, section, featureIds, stage) {
  const id = section.id;
  for (const featureId of featureIds) {
    const { symbol, ...summary } = expected.features[featureId];
    for (const query of [featureId, symbol]) {
      const found = await api("searchCytAssistFeatures", [{ id, query, limit: 100 }]);
      assert.equal(found.filter(row => row.feature_id === featureId && row.symbol === symbol).length, 1);
    }
    let offset = 0;
    const limit = 997; // 4,992 rows need a sixth, two-row page.
    const seen = new Set();
    let excluded = 0, measured = 0, positive = 0, zero = 0, sum = 0, pageCount = 0;
    do {
      const observed = await api("getCytAssistGene", [{ id, feature_id: featureId, offset, limit }]);
      assert.equal(observed.feature_id, featureId);
      assert.equal(observed.symbol, symbol);
      assert.equal(observed.state, "measured");
      assert.equal(observed.total, expected.position_count);
      assert.deepEqual(observed.summary, summary);
      assert.equal(observed.rows.length, Math.min(limit, expected.position_count - offset));
      for (const row of observed.rows) {
        assert.ok(Object.hasOwn(expected.positions, row.barcode), `Unknown barcode ${row.barcode}`);
        assert.ok(!seen.has(row.barcode), `Duplicate barcode ${row.barcode}`);
        seen.add(row.barcode);
        assertSpot(row, expected.positions[row.barcode], featureId);
        if (row.umi === null) excluded++;
        else {
          measured++;
          if (row.umi > 0) positive++;
          else zero++;
          sum += row.umi;
        }
      }
      assert.equal(observed.next_offset, offset + limit < expected.position_count ? offset + limit : null);
      offset = observed.next_offset;
      pageCount++;
    } while (offset !== null);
    assert.equal(seen.size, expected.position_count);
    assert.deepEqual([excluded, measured, positive, zero, sum],
      [expected.excluded_count, expected.in_tissue_count, summary.positive_spots, summary.zero_spots, summary.total_umi]);
    report.numerical_readback.push({ stage, section: expected.section_id, feature_id: featureId, symbol, pageCount,
      positions: seen.size, excluded, measured, positive, zero, sum });
  }
  const { controls } = expected;
  const feature_id = prediction.primary_feature_id;
  for (const control of ["repeat_positive", "zero", "excluded", "outside_hires"]) {
    const barcode = controls[control];
    if (!barcode) continue;
    const observed = await api("lookupCytAssistSpot", [{ id, feature_id, barcode }]);
    assertSpot(observed, expected.positions[barcode], feature_id);
  }
  const missingGene = await api("getCytAssistGene", [{ id, feature_id: controls.missing_feature, offset: 0, limit: 25 }]);
  assert.deepEqual(
    [missingGene.state, missingGene.feature_id, missingGene.symbol, missingGene.rows, missingGene.total,
      missingGene.next_offset, missingGene.summary],
    ["missing_feature", controls.missing_feature, null, [], 0, null, null],
  );
  for (const [feature, barcode, state] of [
    [feature_id, controls.missing_observation, "missing_observation"],
    [controls.missing_feature, controls.repeat_positive, "missing_feature"],
  ]) {
    const missing = await api("lookupCytAssistSpot", [{ id, feature_id: feature, barcode }]);
    assert.equal(missing.state, state);
    assert.equal(missing.umi, null);
  }
}

function viewport(source) {
  return page.locator(`[data-viewer-source="${source.id}"]`).filter({ visible: true });
}

async function savedCamera(source, predicate) {
  let camera;
  await expect.poll(async () => {
    const view = await api("execute", ["source_view", { source_id: source.id }]);
    assert.equal(view.source_id, source.id);
    assert.equal(view.source_sha256, source.sha256);
    camera = view.state?.camera;
    return Boolean(camera && predicate(camera));
  }, { timeout: 15_000 }).toBe(true);
  return camera;
}

async function readPixels(canvas, patch, expectedFrame) {
  return canvas.evaluate((element, { area, frame }) => {
    if (frame) {
      const rect = element.getBoundingClientRect();
      const viewer = element.closest("[data-camera]");
      if (rect.width !== frame.box.width || rect.height !== frame.box.height ||
          element.width !== frame.box.backingWidth || element.height !== frame.box.backingHeight ||
          viewer?.dataset.camera !== JSON.stringify(frame.camera)) return null;
    }
    return Array.from(element.getContext("2d").getImageData(area.left, area.top, area.width, area.height).data);
  }, { area: patch, frame: expectedFrame });
}

async function settledPixels(canvas, patch, expectedFrame) {
  let prior, current;
  await expect.poll(async () => {
    current = await readPixels(canvas, patch, expectedFrame);
    const equal = current && prior && current.every((value, index) => value === prior[index]);
    prior = current;
    return Boolean(equal);
  }, { timeout: 12_000, intervals: [120, 140, 220, 320] }).toBe(true);
  return current;
}

async function frameAfterPaint() {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

async function checkCanvas(expected, source, stage) {
  const overlay = panel().getByRole("checkbox", { name: "Show spot overlay", exact: true });
  const opacity = panel().getByRole("slider", { name: "Spot overlay opacity", exact: true });
  await overlay.check();
  await opacity.fill("1");
  const target = expected.positions[expected.controls.repeat_positive];
  const viewer = viewport(source);
  const excluded = panel().getByRole("checkbox", { name: "Show excluded out-of-tissue positions", exact: true });
  await excluded.check();
  await expect(viewer).toHaveAttribute("data-spot-count", String(expected.position_count));
  await excluded.uncheck();
  await expect(viewer).toHaveAttribute("data-spot-count", String(expected.in_tissue_count));
  const canvas = viewer.getByLabel("Source image and bound annotations", { exact: true });
  await canvas.waitFor();
  const nav = viewer.getByRole("group", { name: "Image navigation", exact: true });
  const dpr = await page.evaluate(() => window.devicePixelRatio);
  await button(nav, "Fit image").click();
  await button(nav, "1:1").click();
  let camera = await savedCamera(source, candidate => Math.round(candidate.scale * dpr * 100) === 100);
  // Move the actual camera using the viewer's keyboard bindings. End with the
  // target comfortably near the center before zooming the installed canvas.
  await viewer.focus();
  const horizontal = Math.round((target.x - camera.x) * camera.scale / 80);
  const vertical = Math.round((target.y - camera.y) * camera.scale / 80);
  for (const [steps, decreasing, increasing] of [[horizontal, "ArrowLeft", "ArrowRight"], [vertical, "ArrowUp", "ArrowDown"]]) {
    for (let i = 0; i < Math.abs(steps); i++) await page.keyboard.press(steps < 0 ? decreasing : increasing);
  }
  for (let i = 0; i < 4; i++) await button(nav, "Zoom in").click();
  let expectedZoom = 1.25 ** 4;
  for (let pass = 1; pass <= 2; pass++) {
    if (pass === 2) {
      await button(nav, "Zoom in").click();
      expectedZoom *= 1.25;
    }
    camera = await savedCamera(source, candidate => Math.abs(candidate.scale * dpr - expectedZoom) < 1e-12);
    const box = await canvas.evaluate(element => {
      const rect = element.getBoundingClientRect();
      return { left: rect.left, top: rect.top, width: rect.width, height: rect.height,
        backingWidth: element.width, backingHeight: element.height };
    });
    assert.ok(Math.abs(box.width * dpr - box.backingWidth) <= 0.51);
    assert.ok(Math.abs(box.height * dpr - box.backingHeight) <= 0.51);
    const projection = {
      x: (box.width / 2 + (target.x - camera.x) * camera.scale) * dpr,
      y: (box.height / 2 + (target.y - camera.y) * camera.scale) * dpr,
      scale: camera.scale * dpr,
      diameter: expected.spot_diameter_hires_px * camera.scale * dpr,
    };
    const margin = Math.ceil(projection.diameter / 2) + 5;
    const patch = { left: Math.floor(projection.x) - margin, top: Math.floor(projection.y) - margin,
      width: 2 * margin + 1, height: 2 * margin + 1 };
    assert.ok(patch.left >= 0 && patch.top >= 0 && patch.left + patch.width < box.backingWidth
      && patch.top + patch.height < box.backingHeight, "Landmark patch must be in the native canvas");
    await expect(viewer).toHaveAttribute("data-prepared", "true");
    await overlay.uncheck();
    await expect(viewer).not.toHaveAttribute("data-spot-overlay");
    await frameAfterPaint();
    const before = await settledPixels(canvas, patch);
    await overlay.check();
    await expect(viewer).toHaveAttribute("data-spot-count", String(expected.in_tissue_count));
    await frameAfterPaint();
    const after = await settledPixels(canvas, patch);
    const measured = measureSpot(before, after, patch, projection);
    await save(`canvas-${stage}-${expected.section_id}-${pass}.json`, { patch, before, after, projection, camera, box });
    report.canvas.push({ stage, section_id: expected.section_id, barcode: target.barcode,
      expected_hires_px: { x: target.x, y: target.y }, projection, ...measured });
    if (pass === 2) {
      // Use the truth projection for the pointer click, not a center returned by the app.
      await page.mouse.click(box.left + projection.x / dpr, box.top + projection.y / dpr);
    }
  }
}

const panel = () => page.getByRole("region", { name: "10x CytAssist spatial expression", exact: true });
const activeSection = () => panel().getByRole("combobox", { name: "CytAssist active section", exact: true });
const featureSearch = () => panel().getByRole("combobox", { name: "Search gene by feature ID or symbol", exact: true });

async function showSpatialTool() {
  if (await panel().isVisible()) return;
  await page.keyboard.press("Escape");
  await button(page, "Search all tools").click();
  await page.getByRole("combobox", { name: "Search all tools", exact: true }).fill("Spatial expression");
  await page.getByRole("option", { name: "Spatial expression", exact: true }).click();
  await panel().waitFor();
}

async function register(expected, cancelFirst = false) {
  const fixture = paths(expected);
  await pick("Add microscopy or medical images", [fixture.png]);
  await fileMenuAction(page, "Add images…");
  const snapshot = await waitForSnapshot(page,
    state => state?.sources?.some(source => source.sha256 === expected.file_sha256.hires_image),
    `native hires PNG ${expected.section_id}`);
  const matches = snapshot.sources.filter(source => source.sha256 === expected.file_sha256.hires_image);
  assert.equal(matches.length, 1);
  const [source] = matches;
  await viewport(source).waitFor();
  await showSpatialTool();
  const importToggle = panel().getByRole("button", { name: /^(?:Import section|Hide import)$/ });
  await expect(importToggle).toBeVisible();
  if (await importToggle.getAttribute("aria-expanded") === "false") await importToggle.click();
  await expect(importToggle).toHaveAttribute("aria-expanded", "true");
  await expect(panel().locator("[data-cytassist-import-card]").getByText("Target registered PNG:", { exact: false }))
    .toContainText(`${source.name} (${source.sha256.slice(0, 12)})`);
  for (const [name, value] of [
    ["Space Ranger 2 version", expected.space_ranger_version],
    ["CytAssist library ID", expected.library_id],
    ["CytAssist section ID", expected.section_id],
    ["CytAssist sample ID", expected.sample_id],
  ]) {
    await panel().getByLabel(name, { exact: true }).fill(value);
  }
  const startImport = async () => {
    await pick("Choose 10x Space Ranger 2 spatial folder", [fixture.spatial]);
    await pick("Choose 10x filtered feature-barcode matrix (.h5)", [fixture.matrix]);
    await button(panel(), "Choose spatial folder & H5 matrix…").click();
  };
  if (cancelFirst) {
    await startImport();
    await expect.poll(async () => {
      const stat = await fs.stat(path.join(study, "study.sqlite3-journal")).catch(error => {
        if (error.code === "ENOENT") return null;
        throw error;
      });
      return stat?.size ?? 0;
    }, { intervals: [10, 20, 30], timeout: 5000 }).toBeGreaterThan(0);
    const started = performance.now();
    await button(panel(), "Cancel CytAssist import").click();
    await expect(panel().getByText("CytAssist import canceled.", { exact: true })).toBeVisible();
    assert.deepEqual(await sections(), []);
    report.import_cancellation = { observed_nonempty_rollback_journal: true,
      published_sections_after_cancel: 0, elapsed_ms: performance.now() - started };
  }
  await startImport();
  await expect(activeSection().locator("option:checked")).toHaveText(
    `${expected.section_id}, ${expected.library_id} (${source.name})`, { timeout: 60_000 });
  const section = (await sections()).find(candidate => candidate.section_id === expected.section_id);
  assertSection(section, expected, source);
  return { expected, section, source };
}

async function chooseFeature(id) {
  await featureSearch().fill(id);
  await button(panel(), "Load ID").click();
}

async function searchFeature(id, symbol) {
  await featureSearch().fill(symbol);
  await button(panel(), "Search").click();
  const option = panel().getByRole("option").and(panel().locator(`[data-feature-id="${id}"]`));
  await expect(option).toContainText(symbol);
  await expect(option).toContainText(id);
  await option.click();
}

async function visibleSummary(binding, featureId) {
  const { expected, section, source } = binding;
  const summary = expected.features[featureId];
  await expect(panel()).toHaveAttribute("data-cytassist-active-section", section.id);
  await expect(panel()).toHaveAttribute("data-cytassist-feature-id", featureId);
  const viewer = viewport(source);
  await expect(viewer).toBeVisible();
  await expect(viewer).toHaveAttribute("data-prepared", "true");
  await expect(viewer).toHaveAttribute("data-spot-overlay",
    new RegExp(`^${section.id}:${section.source_sha256}:${featureId}:`, "u"));
  const metadata = panel().getByLabel("Active section metadata", { exact: true });
  await expect(metadata.getByText(`${section.section_id}, ${section.library_id}`, { exact: true })).toBeVisible();
  await expect(metadata.getByText(`${section.sample_id}, SR ${section.space_ranger_version}`, { exact: true })).toBeVisible();
  const measured = panel().locator('[data-cytassist-gene-state="measured"]');
  await expect(measured.getByText(`${summary.symbol}, ${featureId}`, { exact: true })).toBeVisible();
  for (const [name, value] of [
    ["positive-spots", summary.positive_spots], ["zero-spots", summary.zero_spots], ["total-umi", summary.total_umi],
  ]) {
    await expect(measured.locator(`[data-cytassist-${name}]`)).toHaveAttribute(`data-cytassist-${name}`, String(value));
  }
}

async function inspected(binding, barcode, state, featureId) {
  const { expected } = binding;
  const spot = expected.positions[barcode];
  const umi = state === "measured" ? spot.umis[featureId] : "";
  const card = panel().locator(`[data-cytassist-inspected-barcode="${barcode}"]`);
  await expect(card).toHaveAttribute("data-cytassist-inspected-state", state);
  await expect(card).toHaveAttribute("data-cytassist-inspected-umi", String(umi));
  await expect(card).toHaveAttribute("data-cytassist-inspected-section", expected.section_id);
  await expect(card.getByText(`${expected.section_id}, ${expected.library_id}`, { exact: true })).toBeVisible();
  const feature = expected.features[featureId];
  await expect(card.getByText(feature ? `${feature.symbol} (${featureId})` : featureId, { exact: true })).toBeVisible();
  if (state === "measured" || state === "excluded") {
    await expect(card.getByText(`${spot.x.toFixed(2)}, ${spot.y.toFixed(2)}`, { exact: true })).toBeVisible();
    await expect(card.getByText(`${spot.fullres_col}, ${spot.fullres_row}`, { exact: true })).toBeVisible();
  }
  if (state === "measured") await expect(card.getByText(String(umi), { exact: true })).toBeVisible();
  else {
    const label = {
      excluded: "Excluded (out-of-tissue)", missing_feature: "Missing feature", missing_observation: "Missing observation",
    }[state];
    await expect(card.getByText(label, { exact: true })).toBeVisible();
  }
}

async function inspectBarcode(barcode) {
  const input = panel().getByLabel("Inspect spot barcode", { exact: true });
  await input.fill(barcode);
  await input.press("Enter");
}

async function inspectControls(binding, primary) {
  const { controls } = binding.expected;
  for (const [key, state] of [["zero", "measured"], ["excluded", "excluded"], ["missing_observation", "missing_observation"]]) {
    await inspectBarcode(controls[key]);
    await inspected(binding, controls[key], state, primary);
  }
  if (controls.outside_hires) {
    await inspectBarcode(controls.outside_hires);
    await inspected(binding, controls.outside_hires, "excluded", primary);
  }
  await chooseFeature(controls.missing_feature);
  const missing = panel().locator('[data-cytassist-gene-state="missing_feature"]');
  await expect(missing).toHaveText(
    `Feature ${controls.missing_feature} is not present in section ${binding.section.section_id} (${binding.section.library_id}).`);
  await expect(panel().locator('[data-cytassist-gene-state="measured"]')).toHaveCount(0);
  await inspectBarcode(controls.repeat_positive);
  await inspected(binding, controls.repeat_positive, "missing_feature", controls.missing_feature);
}

async function startTransitionTrace() {
  await panel().evaluate(element => {
    const rows = [];
    const collect = () => {
      const read = (name) => element.querySelector(`[data-cytassist-${name}]`)?.getAttribute(`data-cytassist-${name}`);
      const row = {
        time_ms: performance.now(),
        section: element.getAttribute("data-cytassist-active-section"),
        feature: element.getAttribute("data-cytassist-feature-id"),
        loading: Boolean(element.textContent.match(/Loading exact counts for/u)),
        total: read("total-umi") ?? null,
      };
      const previous = rows.at(-1);
      if (!previous || Object.keys(row).some(key => key !== "time_ms" && previous[key] !== row[key])) rows.push(row);
    };
    const observer = new MutationObserver(collect);
    observer.observe(element, { childList: true, subtree: true, attributes: true, characterData: true });
    collect();
    globalThis.cytAssistQaTrace = { observer, rows };
  });
}

async function finishTransitionTrace(name, bindings, timings) {
  const transitions = await page.evaluate(() => {
    const trace = globalThis.cytAssistQaTrace;
    trace.observer.disconnect();
    delete globalThis.cytAssistQaTrace;
    return trace.rows;
  });
  report.rapid_switches.push({ name, timings, observed_intermediate_loading: transitions.slice(1, -1).some(row => row.loading),
    transitions });
  const measured = transitions.filter(row => row.total !== null);
  assert.ok(measured.length >= 2, "Expected the initial and final measured UI frames");
  for (const row of measured) {
    const expected = bindings.find(binding => binding.section.id === row.section)?.expected;
    assert.equal(row.total, String(expected?.features[row.feature]?.total_umi),
      "A visible summary carried the wrong counts for its section and feature");
  }
}

async function rapidSwitches(first, second, primary) {
  const [, mbp, gad1] = Object.keys(first.expected.features);
  await visibleSummary(second, primary);
  await startTransitionTrace();
  let start = performance.now();
  await chooseFeature(mbp);
  const firstFeatureChange = performance.now();
  await chooseFeature(gad1);
  const secondFeatureChange = performance.now();
  await visibleSummary(second, gad1);
  await finishTransitionTrace("feature → feature", [second], {
    first_ms: firstFeatureChange - start, second_ms: secondFeatureChange - firstFeatureChange,
  });

  await chooseFeature(primary);
  await visibleSummary(second, primary);
  const comparison = panel().getByRole("combobox", { name: "Comparison CytAssist section", exact: true });
  await comparison.selectOption(first.section.id);
  const comparisonSummary = panel().locator('[data-cytassist-compare-slot="comparison"]');
  await expect(comparisonSummary).toContainText(
    `Total: ${first.expected.features[primary].total_umi.toLocaleString("en-US")} UMI`);
  await startTransitionTrace();
  const beforePair = performance.now();
  await chooseFeature(mbp);
  await chooseFeature(gad1);
  await visibleSummary(second, gad1);
  await expect(comparisonSummary).toHaveAttribute("data-cytassist-compare-section", first.section.id);
  await expect(comparisonSummary).toContainText(
    `Total: ${first.expected.features[gad1].total_umi.toLocaleString("en-US")} UMI`);
  await finishTransitionTrace("feature switches with comparison", [first, second], {
    settled_ms: performance.now() - beforePair,
  });
  await chooseFeature(primary);
  await visibleSummary(second, primary);
  await expect(comparisonSummary).toContainText(
    `Total: ${first.expected.features[primary].total_umi.toLocaleString("en-US")} UMI`);
  const scale = panel().getByRole("combobox", { name: "Spot color scale scope", exact: true });
  await expect(scale.locator('option[value="shared"]')).toBeEnabled();
  await scale.selectOption("shared");
  const max = Math.max(...[first, second].flatMap(binding =>
    Object.values(binding.expected.positions).map(spot => spot.umis[primary] ?? 0)));
  const scaleLabel = panel().locator("[data-cytassist-scale-label]");
  await expect(scaleLabel).toContainText(`0–${max.toLocaleString("en-US")} UMI`);
  await panel().getByRole("combobox", { name: "Spot color transform", exact: true }).selectOption("log1p");
  await expect(scaleLabel).toContainText("log1p display");
  await inspectBarcode(second.expected.controls.repeat_positive);
  await inspected(second, second.expected.controls.repeat_positive, "measured", primary);
  await panel().getByRole("combobox", { name: "Spot color transform", exact: true }).selectOption("linear");
  await scale.selectOption("section");
  await comparison.selectOption("");

  // These are two ordinary user selections without waiting for intermediate
  // gene loading or image paint. The final section differs from the start.
  await startTransitionTrace();
  start = performance.now();
  await activeSection().selectOption(first.section.id);
  const firstSectionChange = performance.now();
  await activeSection().selectOption(second.section.id);
  const secondSectionChange = performance.now();
  await activeSection().selectOption(first.section.id);
  const finalSectionChange = performance.now();
  await visibleSummary(first, primary);
  await finishTransitionTrace("section → section → section", [first, second], {
    first_ms: firstSectionChange - start, second_ms: secondSectionChange - firstSectionChange,
    third_ms: finalSectionChange - secondSectionChange,
  });
  await inspectBarcode(first.expected.controls.repeat_positive);
  await inspected(first, first.expected.controls.repeat_positive, "measured", primary);
}

// Optional SPATIAL-07 stage. The annotation and export use the normal native bridge.
async function verifyRegionExport({ source, section, expected }, feature) {
  const roi = path.join(output, "tissue-region-counts.json");
  const anchor = expected.positions[expected.controls.repeat_positive];
  const left = anchor.x, top = anchor.y;
  const right = Math.min(expected.width, left + 450);
  const bottom = Math.min(expected.height, top + 600);
  const points = [{ x: left, y: top }, { x: right, y: top },
    { x: right, y: bottom }, { x: left, y: bottom }];
  const card = panel().locator("[data-cytassist-region-card]");
  const { region, revision } = await drawCountRectangle({ page, card, viewer: viewport(source),
    expect, api, source, count: 1, label: "Independent rectangle", points: [points[0], points[2]] });
  assert.deepEqual(region.points, points);
  const picker = card.getByRole("combobox", { name: "CytAssist tissue region" });
  await expect(picker).toHaveValue(region.id);

  const selected = Object.entries(expected.positions).filter(([, spot]) =>
    spot.x >= left && spot.x <= right && spot.y >= top && spot.y <= bottom);
  const measured = selected.filter(([, spot]) => spot.in_tissue);
  const positive = measured.filter(([, spot]) => spot.umis[feature] > 0);
  const sum = measured.reduce((total, [, spot]) => total + spot.umis[feature], 0);
  await expect(card).toHaveAttribute("data-cytassist-region-state", "measured");
  await expect(card.locator("[data-cytassist-region-summary]"))
    .toHaveAttribute("data-cytassist-region-total-umi", String(sum));
  await expect(viewport(source)).toHaveAttribute("data-spot-region-id", region.id);
  await pick("Export CytAssist region counts", [roi], "save");
  await button(card, "Export region counts").click();
  await expect(card.getByText("Saved region counts to tissue-region-counts.json.")).toBeVisible();
  const raw = await fs.readFile(roi, "utf8");
  for (const privatePath of [fixtureRoot, output, study]) assert.ok(!raw.includes(privatePath));
  const data = JSON.parse(raw);
  assert.equal(data.schema, "loci.cytassist-region-export/v1");
  assert.equal(data.feature.feature_id, feature);
  assert.equal(data.provenance.region.annotation_id, region.id);
  assert.equal(data.provenance.region.source_annotations_revision, revision);
  assert.deepEqual(data.provenance.region.points, points);
  assert.equal(data.provenance.section.frame_id, section.id);
  assert.equal(data.provenance.section.source_sha256, source.sha256);
  assert.deepEqual(data.provenance.section.input_sha256, {
    matrix: expected.file_sha256.matrix,
    positions: expected.file_sha256.positions,
    scalefactors: expected.file_sha256.scale_factors,
    histology: expected.file_sha256.hires_image,
  });
  assert.equal(data.summary.total_umi, sum);
  assert.equal(data.summary.positive_spots, positive.length);
  assert.equal(data.summary.zero_spots, measured.length - positive.length);
  assert.equal(data.summary.selected_excluded_count, selected.length - measured.length);
  assert.equal(data.summary.not_selected_count, expected.position_count - selected.length);
  assert.deepEqual(data.observations.map(row => [row.barcode, row.x, row.y, row.umi, row.on_boundary]),
    selected.toSorted(([a], [b]) => a.localeCompare(b)).map(([barcode, spot]) => [
      barcode, spot.x, spot.y, spot.in_tissue ? spot.umis[feature] : null,
      spot.x === left || spot.x === right || spot.y === top || spot.y === bottom,
    ]));
  await expect(viewport(source).getByRole("button", { name: "Retry view" })).toHaveCount(0);
  await expect(page.getByText("Wait for the study to finish opening.", { exact: true })).toHaveCount(0);
  report.files_sha256["tissue-region-counts.json"] = await digest(roi);
  report.checks.push("Saved H&E annotation, registered region overlay and native export match independent 10x spot values");
  await button(card, "Save count & view").click();
  await expect(card.getByLabel("Saved count", { exact: true })).toHaveValue(/^[a-f0-9]{64}$/u);
  const ref = (await api("getCytAssistView")).view.region;
  assert.equal(ref.annotation_id, region.id);
  assert.equal(ref.annotation_revision, revision);
  assert.equal(ref.region_sha256, data.provenance.region.region_sha256);
  return { ref, data };
}

try {
  report.files_sha256.split_canvas_driver = await digest(path.join(import.meta.dirname, "cytassist-split.qa-helper.mjs"));
  report.files_sha256.driver = await digest(import.meta.filename);
  report.files_sha256.setup_driver = await digest(path.join(import.meta.dirname, "settings-qa-helpers.mjs"));
  report.files_sha256.oracle_script = await digest(oracle);
  report.files_sha256.canvas_measurement_script = await digest(path.join(repo, "scripts/qa/cytassist_canvas.mjs"));
  report.files_sha256.review_stage = await digest(path.join(import.meta.dirname, "cytassist-count-review.qa-helper.mjs"));
  report.files_sha256.relink_stage = await digest(path.join(import.meta.dirname, "cytassist-relink-stage.mjs"));
  prediction = await runOracle();
  disposable = await copyCytAssistAcquisitions(fixtureRoot, output, prediction.sections, digest);
  await save("source-oracle.json", prediction);
  report.reused_in_tissue_barcodes = prediction.reused_in_tissue_barcodes;
  report.sources = prediction.sections.map(({ positions, ...summary }) => summary);
  report.checks.push("Pinned publisher inputs, sparse exact UMI references, all position coordinates and section-local controls");
  if (prepareOnly) {
    report.status = "prepared";
  } else {
    assert.equal(process.platform, "darwin", "This journey targets the packaged macOS application");
    const commit = env.LOCI_QA_SOURCE_COMMIT ?? "";
    assert.match(commit, /^[a-f0-9]{40}$/u, "Set LOCI_QA_SOURCE_COMMIT to the full packaged source revision");
    const contents = path.join(await fs.realpath(requiredAbsolute("LOCI_PACKAGED_APP")), "Contents");
    const executable = path.join(contents, "MacOS/Loci");
    const identity = path.join(contents, "Resources/loci-build-identity.json");
    report.build = JSON.parse(await fs.readFile(identity, "utf8"));
    assert.equal(report.build.sourceRevision, commit);
    assert.equal(report.build.sourceDirty, false);
    const { stdout: tree } = await exec("git", ["rev-parse", commit + "^{tree}"], { cwd: repo });
    assert.equal(report.build.sourceTree, tree.trim());
    for (const relative of ["MacOS/Loci", "Resources/app.asar", "Resources/loci-engine/loci-engine",
      "Resources/loci-build-identity.json"]) {
      report.files_sha256[relative] = await digest(path.join(contents, relative));
    }

    const { _electron: electron } = await import("playwright");
    ({ expect } = await import("playwright/test"));
    await openApp(electron, executable, "initial");
    if (env.LOCI_QA_H5AD || env.LOCI_QA_XENIUM_ZIP)
      report.files_sha256.molecular_stage = await digest(path.join(import.meta.dirname, "molecular.qa-helper.mjs"));
    if (env.LOCI_QA_XENIUM_ZIP) await welcomeMolecules({ app, page, expect, pick, screenshot, digest, report,
      bundle: requiredAbsolute("LOCI_QA_XENIUM_ZIP") });
    await pick("Create research study", [study], "save");
    await button(page, "New empty study").click();
    await page.locator("main.image-first-workbench").waitFor();
    const projectId = (await api("getSnapshot")).project.project_id;
    assert.match(projectId, /^[a-f0-9]{32}$/u);
    const primary = prediction.primary_feature_id;
    const bindings = [];
    for (const expected of prediction.sections) {
      const binding = await register(expected, bindings.length === 0);
      bindings.push(binding);
      await searchFeature(primary, expected.features[primary].symbol);
      await visibleSummary(binding, primary);
      await checkCanvas(expected, binding.source, "initial");
      await inspected(binding, expected.controls.repeat_positive, "measured", primary);
      const transform = panel().getByRole("combobox", { name: "Spot color transform", exact: true });
      await transform.selectOption("per_10000");
      const target = expected.positions[expected.controls.repeat_positive];
      const value = 10000 * target.umis[primary] / target.library_umi;
      const card = panel().locator(`[data-cytassist-inspected-barcode="${target.barcode}"]`);
      await expect(card).toContainText(value.toLocaleString(undefined, { maximumSignificantDigits: 6 }));
      await expect(card).toContainText("UMI per 10,000 spot GEX UMIs");
      await transform.selectOption("linear");
      await screenshot(`spot-${expected.section_id}`);
      await verifySectionValues(expected, binding.section, Object.keys(expected.features), "initial");
      await inspectControls(binding, primary);
      await chooseFeature(primary);
      await visibleSummary(binding, primary);
    }
    assert.notEqual(bindings[0].section.id, bindings[1].section.id);
    assert.notEqual(bindings[0].source.id, bindings[1].source.id);
    await rapidSwitches(...bindings, primary);

    const [first, second] = bindings;
    const sharedBarcode = second.expected.controls.repeat_positive;
    assert.equal(first.expected.controls.repeat_positive, sharedBarcode);
    assert.equal(first.expected.positions[sharedBarcode].umis[primary], 101);
    assert.equal(second.expected.positions[sharedBarcode].umis[primary], 111);
    await activeSection().selectOption(second.section.id);
    await visibleSummary(second, primary);
    if (env.LOCI_QA_H5AD) await linkedObservations({ app, page, inspected, viewport, expect, pick, screenshot, digest, report,
      bindings, primary, h5ad: requiredAbsolute("LOCI_QA_H5AD") });
    const comparisonSelect = () => panel().getByRole("combobox", { name: "Comparison CytAssist section", exact: true });
    const transformSelect = () => panel().getByRole("combobox", { name: "Spot color transform", exact: true });
    const scaleSelect = () => panel().getByRole("combobox", { name: "Spot color scale scope", exact: true });
    const opacitySlider = () => panel().getByRole("slider", { name: "Spot overlay opacity", exact: true });
    const showOverlay = () => panel().getByRole("checkbox", { name: "Show spot overlay", exact: true });
    const showExcluded = () => panel().getByRole("checkbox", { name: "Show excluded out-of-tissue positions", exact: true });
    const viewStatus = state => panel().locator(`[data-cytassist-view-status="${state}"]`);
    await comparisonSelect().selectOption(first.section.id);
    if (env.LOCI_QA_CYTASSIST_SPLIT === "1") {
      await verifySplitCanvases({
        page, expect, panel: panel(), bindings: [second, first], featureId: primary,
        settledPixels, frameAfterPaint, save, screenshot, report,
      });
    }
    await expect(scaleSelect().locator('option[value="shared"]')).toBeEnabled();
    await scaleSelect().selectOption("shared");
    const savedTransform = env.LOCI_QA_CYTASSIST_NORMALIZED === "1" ? "per_10000" : "log1p";
    await transformSelect().selectOption(savedTransform);
    await opacitySlider().fill("0.45");
    await showExcluded().uncheck();
    let original;
    if (env.LOCI_QA_CYTASSIST_REGIONS === "1" || env.LOCI_QA_CYTASSIST_PORTABLE === "1") {
      await showOverlay().check();
      // Show in study may already have selected the final repeated barcode.
      // Save a different, measured zero first so the following edit is real.
      const zero = second.expected.controls.zero;
      assert.notEqual(zero, sharedBarcode);
      assert.equal(second.expected.positions[zero].umis[primary], 0);
      await inspectBarcode(zero);
      await inspected(second, zero, "measured", primary);
      original = await verifyRegionExport(second, primary);
      assert.equal((await api("getCytAssistView")).view.barcode, zero);
    }
    await inspectBarcode(sharedBarcode);
    await inspected(second, sharedBarcode, "measured", primary);
    await expect(viewStatus("unsaved")).toBeVisible();
    await button(panel(), "Save spatial view").click();
    await expect(viewStatus("saved")).toHaveText("Spatial view saved.");
    report.checks.push("Native registration, exact pageable assay readback, canvas reprojection at two zooms per section, lookup and rapid switches");
    report.relink = await verifyCytAssistRelink({
      disposable, source: fixtureRoot, first, second, primary, expect, panel: panel(), pick,
      api, digest, visibleSummary, inspected,
    });
    await screenshot("relinked-spatial-view");
    await closeApp("initial");
    const originalReadback = await runOracle("--study", study);
    await save("study-before-reopen.json", originalReadback);
    for (const { section } of bindings) {
      const record = originalReadback.sections.find(item => item.id === section.id);
      assert.equal(record.source_id, section.source_id);
      assert.equal(record.source_sha256, section.source_sha256);
    }
    await openApp(electron, executable, "cold");
    await pick("Open research study", [study]);
    await fileMenuAction(page, "Open study");
    const reopened = await waitForSnapshot(page, snapshot => snapshot?.project?.project_id === projectId, "cold study reopen");
    await showSpatialTool();
    await expect(activeSection()).toHaveValue(second.section.id);
    await visibleSummary(second, primary);
    await inspected(second, sharedBarcode, "measured", primary);
    await expect(panel().getByLabel("Inspect spot barcode", { exact: true })).toHaveValue(sharedBarcode);
    await expect(featureSearch()).toHaveValue(primary);
    await expect(comparisonSelect()).toHaveValue(first.section.id);
    await expect(transformSelect()).toHaveValue(savedTransform);
    await expect(scaleSelect()).toHaveValue("shared");
    await expect(opacitySlider()).toHaveValue("0.45");
    await expect(showOverlay()).toBeChecked();
    await expect(showExcluded()).not.toBeChecked();
    await expect(viewStatus("saved")).toHaveText("Spatial view saved.");
    const maxValue = Math.max(...bindings.flatMap(binding =>
      Object.values(binding.expected.positions).map(spot => savedTransform === "per_10000"
        ? (spot.library_umi ? 10000 * spot.umis[primary] / spot.library_umi : 0) : spot.umis[primary] ?? 0)));
    const restoredOverlayKey = [second.section.id, second.section.source_sha256, primary,
      savedTransform, maxValue, "measured", "0.45", sharedBarcode].join(":") +
      (original ? `:${original.ref.annotation_id}@${original.ref.annotation_revision}:${original.ref.region_sha256}` : "");
    await expect(viewport(second.source)).toHaveAttribute("data-spot-overlay", restoredOverlayKey);
    await screenshot("cold-saved-spatial-view");
    if (env.LOCI_QA_H5AD) await linkedObservations({ app, page, inspected, viewport, expect, pick, screenshot, digest, report,
      bindings, primary, cold: true, h5ad: requiredAbsolute("LOCI_QA_H5AD") });
    report.saved_view_restore = {
      active_section: second.section.section_id,
      comparison_section: first.section.section_id,
      barcode: sharedBarcode, umi: 111, overlay_key: restoredOverlayKey,
    };
    if (original) await verifyCountReview({ binding: second, feature: primary, original, page, expect,
      panel: panel(), viewer: viewport(second.source), api, output, inspected, pick, digest, report });
    const coldSections = await sections();
    assert.equal(coldSections.length, 2);
    const coldUmis = [];
    for (const binding of bindings) {
      const { expected, section, source } = binding;
      const spot = await api("lookupCytAssistSpot", [{ id: section.id, feature_id: primary, barcode: sharedBarcode }]);
      coldUmis.push(spot.umi);
      assert.deepEqual(coldSections.find(item => item.id === section.id), section);
      assertSection(section, expected, reopened.sources.find(item => item.id === source.id));
      await activeSection().selectOption(section.id);
      await chooseFeature(primary);
      await visibleSummary(binding, primary);
      await inspectBarcode(expected.controls.repeat_positive);
      await inspected(binding, expected.controls.repeat_positive, "measured", primary);
      await verifySectionValues(expected, section, [primary], "cold");
    }
    await screenshot("cold-reopen");
    if (env.LOCI_QA_CYTASSIST_PORTABLE === "1") {
      const archive = path.join(output, "sections.zip");
      const imported = path.join(output, "Portable.loci-study");
      const annotations = () => api("execute", ["source_annotations", { source_id: second.source.id }]);
      const before = await annotations();
      assert.ok(before.annotations.some(item => item.label === "Independent rectangle"));
      const view = await api("getCytAssistView");
      await selectWorkbenchTool(page, "Portability");
      await pick("Export study with all registered CytAssist originals", [archive], "save");
      await button(page, "Export with all CytAssist originals").click();
      await expect(page.getByRole("status").filter({ hasText: "Exported sections.zip" })).toBeVisible({ timeout: 120_000 });
      await fs.rename(disposable, disposable + "-offline");
      await pick("Import portable Loci study", [archive]);
      await pick("Choose a new study directory", [imported], "save");
      await button(page, "Import portable study").click();
      await expect.poll(() => fs.stat(imported).then(s => s.isDirectory(), () => false), { timeout: 180_000 }).toBe(true);
      await closeApp("portable-import");
      await openApp(electron, executable, "portable-cold");
      await pick("Open research study", [imported]);
      await fileMenuAction(page, "Open study");
      await waitForSnapshot(page, s => s?.project?.project_id === projectId, "cold portable study");
      assert.deepEqual(await annotations(), before);
      assert.deepEqual(await api("getCytAssistView"), view);
      await showSpatialTool();
      const replay = panel().locator("[data-cytassist-region-summary]");
      await expect(replay).toHaveAttribute("data-cytassist-region-total-umi", String(original.data.summary.total_umi));
      await expect(viewport(second.source)).toHaveAttribute("data-spot-region-id", original.ref.annotation_id);
      const savedCounts = panel().getByLabel("Saved count", { exact: true });
      await savedCounts.selectOption(report.count_review.revised.count_sha256);
      await expect(replay).toHaveAttribute("data-cytassist-region-total-umi", String(report.count_review.after.umi));
      await expect(viewport(second.source)).toHaveAttribute("data-spot-region-id", report.count_review.revised.annotation_id);
      for (const [i, { section }] of bindings.entries()) {
        assert.equal((await api("lookupCytAssistSpot", [{ id: section.id, feature_id: primary, barcode: sharedBarcode }])).umi, [101, 111][i]);
      }
      assert.deepEqual(await runOracle("--study", imported), originalReadback);
      report.portable = { archive_sha256: await digest(archive), umi: [101, 111], roi_revision: before.revision, view_revision: view.revision };
    }
    await closeApp("cold");
    const coldReadback = await runOracle("--study", study);
    await save("study-after-reopen.json", coldReadback);
    assert.deepEqual(coldReadback, originalReadback);
    assert.deepEqual(coldUmis, [101, 111]);
    report.relink.umi_after_cold_reopen = coldUmis;
    assert.deepEqual(report.renderer_errors, []);
    assert.deepEqual(report.renderer_network_requests, []);
    report.checks.push("Fresh-profile cold reopen restores section 2, 111 raw UMI and saved overlay settings before manual selection",
      "Exact persisted source and coordinate receipts, section 1 retains 101 raw UMI for the reused barcode, and no observed renderer HTTP(S)");
    report.status = "passed";
  }
} catch (error) {
  report.status = "failed";
  report.failure = String(error);
  if (page && app && !page.isClosed()) await screenshot("failure").catch(() => {});
  throw error;
} finally {
  if (app) await closeApp("cleanup").catch(error => { report.cleanup_error = String(error); });
  report.ended_at = new Date().toISOString();
  await fs.writeFile(path.join(output, "receipt.json"), JSON.stringify(report, null, 2) + "\n", { flag: "wx" });
  process.stdout.write(output + "\n");
}
