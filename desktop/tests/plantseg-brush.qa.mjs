/**
 * Real N590 data only. Prepare with scripts/qa/plantseg_brush.py and point
 * LOCI_QA_BRUSH_FIXTURE at that fresh output directory. This changes only the
 * disposable study. Run the Python verifier afterwards on the reopened files.
 */
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { closeSettings, openSettings } from "./settings-qa-helpers.mjs";
import { installAtlasPickers } from "./model-atlas-qa-helpers.mjs";
import { close, launch, requiredPath, sha256 } from "./research-model-workbench.qa.mjs";
import { selectWorkbenchTool, setVolumeDetailsOpen, waitForSnapshot } from "./workbench-qa-helpers.mjs";

const bundle = requiredPath("LOCI_PACKAGED_APP");
const fixture = await fs.realpath(requiredPath("LOCI_QA_BRUSH_FIXTURE"));
const root = requiredPath("LOCI_QA_OUTPUT_ROOT");
const study = path.join(fixture, "N590.loci-study");
const resources = path.join(bundle, "Contents/Resources");
const read = async file => JSON.parse(await fs.readFile(file, "utf8"));
const build = await read(path.join(resources, "loci-build-identity.json"));
const initial = await read(path.join(fixture, "prepared.json"));
assert.equal(process.env.LOCI_QA_DISPOSABLE, "1");
assert.equal(build.sourceDirty, false);
assert.equal(build.sourceRevision, process.env.LOCI_QA_SOURCE_COMMIT);
assert.equal(initial.schema, "loci.n590-brush-check/v1");
assert.equal(initial.worker, await sha256(path.join(resources, "loci-engine/loci-engine")));
assert.equal(initial.states.length, 1);
assert.equal(initial.states[0].label_sha256, "d9ff26db4ea1f5c627f1433e1c3f43c38895b5a33f8ad8f00176e54f4a27e0b7");
assert.equal(await fs.realpath(study), study);
await fs.mkdir(root, { mode: 0o700 });
const report = { status: "running", build, stage: "open", captures: {}, errors: [] };
const button = (name, parent = page) => parent.getByRole("button", { name, exact: true });
const shot = async name => {
  const file = path.join(root, name + ".png");
  await page.screenshot({ path: file, animations: "disabled", scale: "css" });
  report.captures[name] = await sha256(file);
};
let page, app;
async function open(count) {
  ({ page, app } = await launch(path.join(root, "profile"), [], {
    executablePath: path.join(bundle, "Contents/MacOS/Loci"),
    env: { ...process.env, LOCI_MODEL_HOME: path.join(root, "models") },
  }));
  page.setDefaultTimeout(35_000);
  page.on("pageerror", error => report.errors.push(error.name));
  await installAtlasPickers(app, [{ title: "Open research study", property: "openDirectory", file: study }]);
  await button("Open study").click();
  const snapshot = await waitForSnapshot(page, s => s?.sources?.length === 1 && s.results.length === count, "opened N590");
  await page.locator('[data-viewer-source][data-prepared="true"]').first().waitFor();
  const parent = snapshot.results.find(item => item.id === initial.states[0].result_id);
  assert.equal(parent.revision_hash, initial.states[0].revision_hash);
  assert.equal(parent.source_sha256, initial.source);
  assert.equal(parent.kind, "external-labels");
  const result = count === 1 ? parent : snapshot.results.find(item => item.parent_id === parent.id);
  await page.locator(`button[data-source-id="${result.source_id}"]`).click();
  await page.locator(`button[data-result-id="${result.id}"]`).click();
  await selected(result.id);
  if (await button("3D volume").isVisible()) await button("3D volume").click();
  await page.locator(".volume-workspace-result").filter({ hasText: result.revision_hash.slice(0,8) }).waitFor();
  const labels = page.getByRole("region", { name: "Volume labels and selection", exact: true });
  await labels.getByLabel("Labels", { exact: true }).check();
  await button("Four panes").click();
  const panel = page.getByRole("region", { name: "Object contacts", exact: true });
  const toggle = button("Object contacts", panel);
  if (await toggle.getAttribute("aria-expanded") === "false") await toggle.click();
  await panel.getByRole("table").waitFor();
  return { panel, parent, result };
}
async function checkEditor(panel, capture) {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  const visible = await panel.evaluate(element => {
    const inspector = element.closest(".volume-inspector-tools");
    if (!inspector) return null;
    const rect = inspector.getBoundingClientRect();
    const editor = element.querySelector(".volume-contact-editor");
    const controls = [...editor.querySelectorAll("input,button")];
    const clipped = controls.filter(node => {
      const b = node.getBoundingClientRect();
      return b.width <= 0 || b.height <= 0 || b.left < rect.left - 1 || b.right > rect.right + 1 ||
        node.scrollWidth > node.clientWidth + 1 || !node.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2));
    }).map(node => node.textContent.trim() || node.parentElement.textContent.trim());
    const grid = document.querySelector(".mpr-pane")?.getBoundingClientRect();
    return { width: innerWidth, height: innerHeight, theme: document.documentElement.dataset.theme,
      editorWidth: rect.width, sliceHeight: grid?.height, clipped };
  });
  await shot(capture);
  assert.ok(visible, "Visible View inspector must host the editor outside the volume dock");
  (report.layout ??= []).push(visible);
  assert.deepEqual(visible.clipped, [], "Preview and its input controls must remain accessible without scrolling");
  assert.ok(visible.sliceHeight >= 215, "Leave a usable four-pane view");
  await panel.getByText(/34 voxels/).waitFor();
  await button("Save new result", panel).waitFor();
}
async function inspectLayouts(panel) {
  const win = await app.browserWindow(page);
  const original = await win.evaluate(window => window.getBounds());
  const originalTheme = await page.locator("html").getAttribute("data-theme");
  const setTheme = async theme => {
    const settings = await openSettings(app, page);
    await settings.dialog.getByRole("tab", { name: "Appearance", exact: true }).click();
    await settings.dialog.getByRole("combobox", { name: "Application theme", exact: true }).selectOption(theme);
    await closeSettings(settings, "Close settings");
    await page.waitForFunction(value => document.documentElement.dataset.theme === value, theme);
  };
  await checkEditor(panel, "02-preview");
  await setTheme(originalTheme === "paper" ? "graphite" : "paper");
  for (const [width, height] of [[1280,800], [1152,768]]) {
    await win.evaluate((window, size) => window.setContentSize(...size), [width, height]);
    await page.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, [width, height]);
    await checkEditor(panel, "02-preview-" + width);
  }
  await win.evaluate((window, bounds) => window.setBounds(bounds), original);
  await setTheme(originalTheme);
  await checkEditor(panel, "02-restored");
}
async function selected(id) {
  await page.locator(`button[data-result-id="${id}"][aria-pressed="true"]`).waitFor();
}
async function slice(axis, target) {
  const field = page.getByLabel(axis + " slice", { exact: true });
  await field.evaluate((input, value) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, String(value));
    input.dispatchEvent(new Event("input", { bubbles:true }));
    input.dispatchEvent(new Event("change", { bubbles:true }));
  }, target);
  assert.equal(Number(await field.inputValue()), target);
}
async function stop() {
  if (app) await close(app);
  page = null;
  app = null;
}
try {
  const { panel, parent } = await open(1);
  report.stage = "position";
  await setVolumeDetailsOpen(page);
  for (const [axis, value] of [["X",78],["Y",48],["Z",29]]) await slice(axis, value);
  await setVolumeDetailsOpen(page, false);
  const action = name => button(name, panel);
  await action("Correct labels").click();
  await action("Brush").click();
  const fill = (name, value) => panel.getByLabel(name, { exact: true }).fill(String(value));
  await fill("From label", 11);
  await fill("To label", 20);
  await panel.getByLabel(/^Radius \(/).fill("0.28");
  await action("Add crosshair point").click();
  await panel.getByText(/Last XYZ 78, 48, 29/).waitFor();
  await action("Undo point").click();
  assert.equal(await action("Preview correction").isEnabled(), false);
  await action("Draw on slices").click();
  await page.keyboard.press("Escape");
  await action("Draw on slices").waitFor();
  report.stage = "native stroke";
  await action("Draw on slices").click();
  const brush = page.locator('[data-pane="axial"] canvas.volume-brush-layer[aria-label$="drawing"]');
  await brush.waitFor();
  const bounds = await brush.boundingBox();
  assert.ok(bounds && bounds.width > 110 && bounds.height > 110);
  const move = (x,y) => page.mouse.move(bounds.x + bounds.width * x / 95, bounds.y + bounds.height * y / 95);
  await move(71,48);
  await page.mouse.down();
  for (let x = 72; x <= 84; x++) await move(x,48);
  await page.mouse.up();
  await action("Redraw stroke").waitFor();
  await panel.getByText(/Last XYZ 84, 48, 29/).waitFor();
  await page.waitForFunction(() => {
    const canvases = [...document.querySelectorAll("canvas.volume-brush-layer")];
    return canvases.length === 3 && canvases.every(canvas => {
      const pixels = canvas.getContext("2d").getImageData(0,0,canvas.width,canvas.height).data;
      return pixels.some((v,i) => i % 4 === 3 && v > 0);
    });
  });
  await shot("01-stroke");
  report.stage = "preview";
  await action("Preview correction").click();
  await panel.getByText(/34 voxels/).waitFor();
  await action("Save new result").waitFor();
  await panel.getByLabel(/^Radius \(/).fill("0.29");
  assert.equal(await action("Save new result").count(), 0);
  await panel.getByLabel(/^Radius \(/).fill("0.28");
  await action("Preview correction").click();
  await panel.getByText(/34 voxels/).waitFor();
  await inspectLayouts(panel);
  report.stage = "publish";
  await action("Save new result").click();
  const latest = await waitForSnapshot(page, s => s.results.length === 2, "single brush revision");
  const child = latest.results.find(item => item.parent_id === parent.id);
  assert.equal(child.kind, "volume-correction");
  assert.equal(child.object_count, 38);
  assert.equal(child.review, null);
  assert.deepEqual(child.arrays.image, parent.arrays.image);
  await selected(child.id);
  report.stage = "undo and redo";
  await selectWorkbenchTool(page, "Correction");
  await button("Undo revision").click();
  await selected(parent.id);
  await button("Redo revision").click();
  await selected(child.id);
  report.stage = "cold reopen";
  await stop();
  const after = await open(2);
  assert.equal(after.result.id, child.id);
  assert.equal(after.result.revision_hash, child.revision_hash);
  assert.deepEqual(after.parent.arrays, parent.arrays);
  assert.deepEqual(after.result.arrays, child.arrays);
  await shot("03-reopen");
  assert.deepEqual(report.errors, []);
  report.result = { parent: parent.revision_hash, child: child.revision_hash };
  report.stage = "complete";
  report.status = "passed";
} catch (error) {
  report.status = "failed";
  if (page) await shot("failure").catch(() => {});
  throw error;
} finally {
  try { await stop(); }
  finally { await fs.writeFile(path.join(root, "journey.json"), JSON.stringify(report, null, 2) + "\n"); }
}
