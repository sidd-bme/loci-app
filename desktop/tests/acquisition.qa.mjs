/** Public raw acquisitions in an isolated packaged session. Substitute only native dialogs. */
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import { close, launch, requiredPath, sha256, waitForSavedStudyCopy } from "./research-model-workbench.qa.mjs";
import { openSettings, closeSettings, selectSettingsTheme } from "./settings-qa-helpers.mjs";
import { waitForSnapshot } from "./workbench-qa-helpers.mjs";
import { exerciseLifComparison } from "./lif-comparison.qa.mjs";

assert.equal(process.platform, "darwin");
const bundle = requiredPath("LOCI_PACKAGED_APP");
const run = await fs.mkdtemp(path.join(requiredPath("LOCI_QA_OUTPUT_ROOT"), "fields-"));
const executablePath = path.join(bundle,"Contents/MacOS/Loci");
const resources = path.join(bundle,"Contents/Resources");
const lif = path.join(requiredPath("LOCI_VENDOR_FIXTURE_DIR"), "sample.lif");
const czi = path.join(requiredPath("LOCI_QA_CZI_DIR"), "ztacktimeposition16bit.czi");
const emission = process.env.LOCI_QA_LEICA_EMISSION;
if (emission) assert.equal(await sha256(emission), "27f1282cf02f87e11f8c7d3064066a4517ad4c9c769c796b32e459774f18c62a");
const losslessRoot = process.env.LOCI_QA_CZI_LOSSLESS_DIR;
const extra = losslessRoot ? [
  ["CellDivision_T10_Z20_CH2_X600_Y500_DCV_ZSTD.czi", "40a276d44af82f24f35c00760e899506bebcbbbe951e0e1d38a432e5978d31f1"],
  ["10x10.czi", "f76425491ae1c795b1039b5c775d61639d96e7e79ed37244cf6ab281a68c357a"],
].map(([name, hash]) => ({ file: path.join(losslessRoot, name), hash })) : [];
const mapArchives = ["field.zip","sample.zip"].map(name => path.join(run, name));
const study = path.join(run, "Survey.loci-study");
const identity = JSON.parse(await fs.readFile(path.join(resources, "loci-build-identity.json"), "utf8"));
assert.equal(identity.sourceDirty, false);
assert.equal(identity.sourceRevision, process.env.LOCI_QA_SOURCE_COMMIT);
const fingerprint = async () => Promise.all([
  lif, czi, executablePath, path.join(resources,"app.asar"), path.join(resources,"loci-engine/loci-engine"),
  ...(emission ? [emission] : []), ...extra.map(e => e.file),
].map(file => sha256(file)));
const before = await fingerprint();
assert.deepEqual(before.slice(0, 2), [
  "a4bc49b2fb9f1adf3a66872d01e1450db1d898fc7f4d2386aefa28836c2ec419",
  "7298e245460885f13ee83340a72438b3b0aa435df9bc29a6ad1294790b184db7",
]);
if (extra.length) assert.deepEqual(before.slice(-extra.length), extra.map(e => e.hash));
const issues = [], report = { identity, before, issues, captures: [], timings: [] };
let app, page;
const button = name => page.getByRole("button", { name, exact: true });
const capture = async name => {
  await page.screenshot({ path: path.join(run, name + ".png"), scale: "css" });
  report.captures.push(name);
};
async function start(cold) {
  ({ app, page } = await launch(path.join(run, cold ? "cold" : "fresh"), [], {
    executablePath, env: { ...process.env, LOCI_QA_SKIP_SETUP: "1", LOCI_MODEL_HOME: path.join(run, "models") },
  }));
  page.setDefaultTimeout(15_000);
  page.on("pageerror", error => issues.push(error.message));
  report.display = await app.evaluate(({ BrowserWindow, screen, dialog }, { cold, lif, czi, study, emission, extra, mapArchives }) => {
    const window = BrowserWindow.getAllWindows().find(w => w.isVisible());
    const monitor = screen.getDisplayMatching(window.getBounds());
    const { x, y, width, height } = monitor.workArea;
    const w = Math.min(width, cold ? 1260 : 1366), h = Math.min(height, 876);
    window.setBounds({ x: x + Math.floor((width - w) / 2), y: y + Math.floor((height - h) / 2), width: w, height: h });
    const open = cold ? [study] : [emission, lif, lif, czi, czi, ...extra.map(e => e.file)].filter(Boolean);
    dialog.showOpenDialog = async (...args) => {
      const file = open.shift();
      if (!file || args.at(-1).title !== (cold ? "Open research study" : "Add microscopy or medical images"))
        throw Error("Unexpected picker");
      return { canceled: false, filePaths: [file] };
    };
    let saved = false;
    dialog.showSaveDialog = async (...args) => {
      if (!cold && emission && mapArchives.length && args.at(-1).title === "Export spectral maps")
        return { canceled: false, filePath: mapArchives.shift() };
      if (saved || cold || args.at(-1).title !== "Save research study as") throw Error("Unexpected save");
      saved = true;
      return { canceled: false, filePath: study };
    };
    return { id: monitor.id, label: monitor.label, bounds: window.getBounds() };
  }, { cold, lif, czi, study, emission, extra, mapArchives });
  if (process.env.LOCI_QA_SECONDARY_DISPLAY) assert.equal(report.display.label, process.env.LOCI_QA_SECONDARY_DISPLAY);
  const settings = await openSettings(app, page);
  await settings.dialog.getByRole("tab", { name: "Appearance", exact: true }).click();
  await selectSettingsTheme(settings, "black");
  await closeSettings(settings, "Close settings");
  await page.waitForFunction(() => document.documentElement.dataset.theme === "black");
}
const ready = id => page.locator('[data-viewer-source="' + id + '"][data-prepared="true"]').waitFor();
async function browse(first, count) {
  const start = performance.now();
  await button(first ? "Open images" : "Add images…").click();
  const modal = page.getByRole("dialog", { name: "Browse acquisition" });
  await modal.waitFor();
  await modal.locator(".acq-raster canvas").waitFor();
  report.timings.push({ count, previewMs: Math.round(performance.now() - start) });
  if (count > 1) await modal.locator(".acq-thumb canvas").nth(count - 1).waitFor();
  assert.equal(await modal.locator(".acq-thumb canvas").count(), count === 1 ? 0 : count);
  assert.equal(await modal.locator("aside").count(), count === 1 ? 0 : 1);
  assert.equal(await modal.evaluate(e => e.scrollWidth <= e.clientWidth && e.scrollHeight <= e.clientHeight), true);
  return modal;
}
async function register(series, count, format, index, z, t) {
  await button("Open series " + series).click();
  await page.locator("dialog.acquisition-browser").waitFor({ state: "detached" });
  const state = await waitForSnapshot(page, s => s?.sources?.length === count, "field registration");
  // Different CZI acquisitions may both open at series 1.
  const fields = state.sources.filter(s => s.sha256 === before[index] &&
    s.metadata.selected_series === series - 1 && s.metadata.format === format);
  assert.equal(fields.length, 1);
  const [field] = fields;
  assert.equal(field.source_kind, "native");
  await ready(field.id);
  if (z !== null) assert.equal(await page.getByLabel("Z plane", { exact: true }).inputValue(), String(z));
  if (t !== null) assert.equal(await page.getByLabel("Time frame", { exact: true }).inputValue(), String(t));
  return field.id;
}
try {
  await start(false);
  if (emission) {
    await button("Open images").click();
    const scan = page.getByRole("region", { name: "Emission scan" });
    await scan.waitFor();
    report.emission = await exerciseLifComparison(page, capture);
    report.mapHashes = await Promise.all(mapArchives.map(file => sha256(file)));
    assert.notEqual(...report.mapHashes);
    await button("Back to start").click();
    await scan.waitFor({ state: "detached" });
    assert.equal((await page.evaluate(() => window.lociResearch.sessionState())).status, "empty");
  }
  const modal = await browse(true, 7);
  await button("Compare series").click();
  await modal.locator(".acq-images canvas").nth(1).waitFor();
  const sizes = () => modal.locator(".acq-images canvas").evaluateAll(canvases =>
    canvases.map(c => ({ width: c.getBoundingClientRect().width, height: c.getBoundingClientRect().height })));
  const physical = button("Match physical scale");
  assert.equal(await physical.getAttribute("aria-pressed"), "true");
  report.scale = await sizes();
  for (const key of ["width", "height"]) {
    const ratio = report.scale[0][key] / report.scale[1][key];
    assert.ok(Math.abs(ratio - 0.2407 / 0.1806) < 0.001);
  }
  await capture("matched-scale");
  // Independent Bio-Formats 8.5.0 ImageReader.openBytes checks, series 1/2,
  // Z4, C1, T1, X/Y 176–335. Arrow movement affects only one native crop.
  const detail = button("Pixel detail");
  await detail.click();
  const maps = modal.locator(".acq-map");
  const crops = modal.locator(".acq-raster canvas");
  await crops.nth(1).waitFor();
  assert.equal(await maps.count(), 2);
  for (const [i, expected] of [3, 2].entries()) {
    const crop = crops.nth(i);
    assert.deepEqual(await crop.evaluate(c => [c.width, c.height]), [160,160]);
    const box = await crop.boundingBox();
    await crop.hover({ position: { x: box.width * .503, y: box.height * .503 } });
    assert.equal(await modal.locator(".acq-probe").nth(i).innerText(), "X 256  Y 256   Value " + expected);
  }
  await maps.nth(0).press("ArrowLeft");
  await maps.nth(1).press("Shift+ArrowRight");
  await modal.getByText("X 136–295 Y 176–335", { exact: true }).waitFor();
  await modal.getByText("X 177–336 Y 176–335", { exact: true }).waitFor();
  await capture("native-details");
  await detail.click();
  await modal.locator(".acq-raster canvas[width='512']").nth(1).waitFor();
  await physical.click();
  const fitted = await sizes();
  assert.deepEqual(fitted[0], fitted[1]);
  await physical.click();
  await modal.getByRole("combobox", {name: "Channel"}).selectOption({ label: "2" });
  await modal.getByLabel("Z", { exact: true }).press("Home");
  const plane = modal.getByRole("img", { name: /Series 2, channel 2, Z 1, frame 1/ });
  await plane.hover();
  assert.match(await modal.locator(".acq-probe").last().innerText(), /Value \d+/);
  const limits = await modal.locator(".acq-key span:last-child").allTextContents();
  assert.equal(limits.length, 2);
  assert.equal(limits[0], limits[1]);
  await capture("compare-leica");
  await button("Cancel").click();
  assert.equal((await page.evaluate(() => window.lociResearch.sessionState())).status, "empty");
  await browse(true, 7);
  await button("Next series").click();
  await modal.getByRole("combobox", {name: "Channel"}).selectOption({ label: "2" });
  await modal.getByLabel("Z", { exact: true }).press("Home");
  const a = await register(2, 1, "LIF", 0, 0, null);
  await capture("native-leica");
  await browse(false, 3);
  await button("Compare series").click();
  await modal.getByLabel("Frame", { exact: true }).press("End");
  await modal.getByRole("img", { name: /Series 2, channel 1, Z 2, frame 2/ }).waitFor();
  await capture("compare-zeiss");
  const b = await register(2, 2, "CZI", 1, 1, 1);
  await browse(false, 3);
  await button("Select Series 3").click();
  const c = await register(3, 3, "CZI", 1, 1, 0);
  assert.equal(new Set([a,b,c]).size, 3);
  await capture("three-fields");
  const lossless = [];
  // The mouse values at these points come directly from independent Bio-Formats crops.
  for (const [i, { hash }] of extra.entries()) {
    const field = await browse(false, 1);
    if (i === 0) {
      await field.getByRole("combobox", { name: "Channel" }).selectOption({ label: "2" });
      await field.getByLabel("Frame", { exact: true }).press("End");
    }
    await button("Pixel detail").click();
    const crop = field.locator(".acq-raster canvas[width='160'][height='160']");
    await crop.waitFor();
    const box = await crop.boundingBox();
    await crop.hover({ position: { x: Math.ceil(box.width / 2) + 0.25, y: Math.ceil(box.height / 2) + 0.25 } });
    const expected = i === 0 ? "X 300 Y 250 Value 478" : "X 3000 Y 3000 Value 56";
    await field.getByText(expected, { exact: true }).waitFor();
    if (i === 0) {
      await field.getByText("Display 0–17975", { exact: true }).waitFor();
      const contrast = button("Local contrast");
      const pixel = () => crop.evaluate(canvas => canvas.getContext("2d").getImageData(80, 80, 1, 1).data[0]);
      assert.equal(await pixel(), Math.round(478 * 255 / 17975));
      await contrast.click();
      await field.getByText("Display 0–2823", { exact: true }).waitFor();
      assert.equal(await pixel(), Math.round(478 * 255 / 2823));
      await crop.hover({ position: { x: Math.ceil(box.width / 2) + 0.25, y: Math.ceil(box.height / 2) + 0.25 } });
      await field.getByText(expected, { exact: true }).waitFor();
    }
    await capture(i === 0 ? "compressed-cell-division" : "tile-intersection");
    const id = await register(1, 4 + i, "CZI", before.indexOf(hash), i === 0 ? 10 : null, i === 0 ? 9 : null);
    lossless.push({ id, sha256: hash, series: 0 });
  }
  const previous = await page.evaluate(() => window.lociResearch.sessionState());
  await page.locator("details.workbench-file-menu summary").click();
  await button("Save as study…").click();
  await waitForSavedStudyCopy(page, study, previous);
  await close(app);
  app = null;
  await start(true);
  await button("Open study").click();
  const reopened = await waitForSnapshot(page, s => s?.sources?.length === 3 + extra.length, "reopened fields");
  report.fields = reopened.sources.map(({ id, sha256, metadata }) => ({ id, sha256, series: metadata.selected_series }));
  assert.deepEqual(report.fields.sort((x,y) => x.id.localeCompare(y.id)), [
    { id: a, sha256: before[0], series: 1 }, { id: b, sha256: before[1], series: 1 }, { id: c, sha256: before[1], series: 2 }, ...lossless,
  ].sort((x,y) => x.id.localeCompare(y.id)));
  for (const { id } of lossless) {
    await page.locator('.research-sources button[data-source-id="' + id + '"]').click();
    await ready(id);
  }
  for (const id of [c,a,b]) {
    await page.locator('.research-sources button[data-source-id="' + id + '"]').click();
    await ready(id);
    const suffix = id === c ? "(series 3)" : "(series 2)";
    const name = page.locator('.research-sources button[data-source-id="' + id + '"] .workbench-filename-suffix');
    assert.equal((await name.innerText()).trim(), suffix);
    assert.ok(await name.evaluate(e => e.scrollWidth <= e.clientWidth));
    assert.ok((await page.locator(".active-image-name").innerText()).endsWith(suffix));
  }
  await capture("reopened");
  assert.deepEqual(issues, []);
  assert.deepEqual(await fingerprint(), before);
  console.log("Verified native acquisition workflow", run);
} catch (error) {
  report.error = String(error);
  if (page && !page.isClosed()) await capture("failure").catch(() => {});
  throw error;
} finally {
  if (app) await close(app);
  await fs.writeFile(path.join(run,"acquisition.json"),JSON.stringify(report,null,2) + "\n");
}
