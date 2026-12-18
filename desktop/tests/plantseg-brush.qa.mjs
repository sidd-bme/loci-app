/**
 * Real N590 data only. Prepare a new external-label study with scripts/qa/plantseg_brush.py
 * using all six files pinned by verify_plantseg_ovules.py and the same packaged worker.
 * The native inference study is separate and remains untouched.
 * Set LOCI_PACKAGED_APP (exact Windows x64 app-* or unpacked directory, or macOS Loci.app),
 * LOCI_QA_SOURCE_COMMIT, LOCI_QA_DISPOSABLE=1, LOCI_QA_BRUSH_FIXTURE (prepared directory)
 * and LOCI_QA_OUTPUT_ROOT (new directory outside the checkout, app and fixture).
 * --fixture-preflight checks the receipt and package without launching or writing.
 * Use the secondary-display loader on Mac. After the GUI run, repeat Python with --verify.
 */
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import {
  isDirectExecution, isPathInside, modelQaEnvironment, resolvePackagedAppLayout, verifyWindowsClient,
} from "../../scripts/packaged-qa-platform.mjs";
import { parseDevelopmentBuildIdentity } from "../src/main/build-identity.ts";
import { closeSettings, openSettings } from "./settings-qa-helpers.mjs";
import { installAtlasPickers } from "./model-atlas-qa-helpers.mjs";
import {
  close, dialogCalls, launch, plainDirectory, plainFile, projectRoot, requiredPath, sha256,
} from "./research-model-workbench.qa.mjs";
import { selectWorkbenchTool, setVolumeDetailsOpen, waitForSnapshot } from "./workbench-qa-helpers.mjs";

export function brushLayout(bundle, fixture, root, checkout = projectRoot, options = {}) {
  const layout = resolvePackagedAppLayout(bundle, options);
  if (layout.platform === "win32") {
    for (const dir of [bundle, fixture, root]) {
      assert.match(dir, /^[A-Za-z]:[\\/]/, "Use an absolute local Windows drive path");
      assert.doesNotMatch(dir, /[%!"\r\n]/, "Use literal Windows launch paths");
    }
  }
  for (const dir of [fixture, root]) {
    assert.ok(!isPathInside(checkout, dir, options), "Keep brush QA outside the checkout");
    assert.ok(!isPathInside(bundle, dir, options), "Keep brush QA outside the app");
  }
  assert.ok(!isPathInside(fixture, root, options), "Keep evidence outside the prepared fixture");
  return layout;
}

async function preflight() {
  assert.equal(process.env.LOCI_QA_DISPOSABLE, "1");
  assert.match(process.env.LOCI_QA_SOURCE_COMMIT ?? "", /^[a-f0-9]{40}$/);
  const appPath = requiredPath("LOCI_PACKAGED_APP");
  const prepared = requiredPath("LOCI_QA_BRUSH_FIXTURE");
  const output = requiredPath("LOCI_QA_OUTPUT_ROOT");
  brushLayout(appPath, prepared, output);
  const fixture = await fs.realpath(prepared);
  const root = path.join(await fs.realpath(path.dirname(output)), path.basename(output));
  const layout = brushLayout(await fs.realpath(appPath), fixture, root, await fs.realpath(projectRoot));
  const study = path.join(fixture, "N590.loci-study");
  const identity = path.join(layout.resourcesDir, "loci-build-identity.json");
  const receipt = path.join(fixture, "prepared.json");
  await assert.rejects(fs.lstat(root), { code: "ENOENT" }, "Choose a fresh output directory");
  await plainDirectory(prepared, "Prepared fixture");
  await plainDirectory(study, "N590 study");
  assert.equal(await fs.realpath(study), study);
  await plainFile(path.join(study, "study.sqlite3"), "N590 study database");
  await plainFile(receipt, "Prepared receipt");
  for (const file of [layout.executable, layout.worker, layout.asar, identity]) {
    await plainFile(file, "Packaged file", file === layout.executable || file === layout.worker);
    assert.equal(await fs.realpath(file), file, "Packaged file must stay in its original location");
  }
  const read = async file => JSON.parse(await fs.readFile(file, "utf8"));
  const build = parseDevelopmentBuildIdentity(await read(identity));
  const initial = await read(receipt);
  assert.equal(build.sourceDirty, false);
  assert.equal(build.sourceRevision, process.env.LOCI_QA_SOURCE_COMMIT);
  assert.equal(initial.schema, "loci.n590-brush-check/v1");
  assert.equal(initial.worker, await sha256(layout.worker), "Worker differs from the prepared fixture");
  assert.equal(initial.source, "abd5af62f702dcc710edac832a9ac7187621bad7d87a7e41b8a149c0f06a8e21");
  assert.equal(initial.labels, "4885493629e480f29e35edaa4121eaba4ee08aadccafda4c5c02d80e6357998e");
  assert.equal(initial.states.length, 1);
  assert.match(initial.states[0].result_id, /^[0-9a-f]{32}$/);
  assert.match(initial.states[0].source_id, /^[0-9a-f]{32}$/);
  assert.match(initial.states[0].revision_hash, /^[0-9a-f]{64}$/);
  assert.equal(initial.states[0].source_sha256, initial.source);
  assert.equal(initial.states[0].label_sha256, "d9ff26db4ea1f5c627f1433e1c3f43c38895b5a33f8ad8f00176e54f4a27e0b7");
  const evidence = {
    build, platform: layout.platform, arch: layout.arch,
    package_layout: layout.platform === "darwin" ? "macos-app"
      : /^app-/i.test(path.basename(layout.appPath)) ? "windows-version-dir" : "windows-unpacked-dir",
    worker_sha256: initial.worker, asar_sha256: await sha256(layout.asar),
    source_sha256: initial.source, labels_tiff_sha256: initial.labels,
  };
  return { layout, initial, study, root, evidence };
}

export function brushEnvironment(profile, platform = process.platform, base = process.env) {
  const isolated = modelQaEnvironment(profile, platform, base);
  const offline = "http://127.0.0.1:9";
  Object.assign(isolated.env, { HTTP_PROXY: offline, HTTPS_PROXY: offline, ALL_PROXY: offline, NO_PROXY: "" });
  return isolated;
}

const report = { status: "running", stage: "open", captures: {}, errors: [] };
const button = (name, parent = page) => parent.getByRole("button", { name, exact: true });
const shot = async (root, name) => {
  const file = path.join(root, name + ".png");
  await page.screenshot({ path: file, animations: "disabled", scale: "css" });
  report.captures[name] = await sha256(file);
};
let page, app;
async function open(count, { root, study, initial, layout }) {
  const profile = path.join(root, count === 1 ? "profile" : "cold-profile");
  const { env, directories } = brushEnvironment(profile);
  for (const dir of directories) await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  ({ page, app } = await launch(profile, [], { executablePath: layout.executable, env, cwd: root }));
  const actual = await app.evaluate(({ app }) => app.getPath("userData"));
  assert.equal(await fs.realpath(actual), await fs.realpath(profile));
  page.setDefaultTimeout(35_000);
  page.on("pageerror", error => report.errors.push(error.name));
  await installAtlasPickers(app, [{ title: "Open research study", property: "openDirectory", file: study }]);
  await button("Open study").click();
  const snapshot = await waitForSnapshot(page, s => s?.sources?.length === 1 && s.results.length === count, "opened N590");
  assert.deepEqual(await dialogCalls(app), [{ kind: "open", title: "Open research study" }]);
  assert.equal(snapshot.sources[0].id, initial.states[0].source_id);
  assert.equal(snapshot.sources[0].sha256, initial.source);
  await page.locator('[data-viewer-source][data-prepared="true"]').first().waitFor();
  const parent = snapshot.results.find(item => item.id === initial.states[0].result_id);
  assert.equal(parent.revision_hash, initial.states[0].revision_hash);
  assert.equal(parent.source_sha256, initial.source);
  assert.equal(parent.kind, "external-labels");
  const result = count === 1 ? parent : snapshot.results.find(item => item.parent_id === parent.id);
  await page.locator(`button[data-source-id="${result.source_id}"]`).click();
  const layers = button("Layers & results");
  if (await layers.getAttribute("aria-expanded") !== "true") await layers.click();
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
async function checkEditor(root, panel, capture) {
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
    return { width: innerWidth, height: innerHeight, devicePixelRatio, theme: document.documentElement.dataset.theme,
      editorWidth: rect.width, sliceHeight: grid?.height, clipped };
  });
  await shot(root, capture);
  assert.ok(visible, "Visible View inspector must host the editor outside the volume dock");
  (report.layout ??= []).push(visible);
  assert.deepEqual(visible.clipped, [], "Preview and its input controls must remain accessible without scrolling");
  assert.ok(visible.sliceHeight >= 215, "Leave a usable four-pane view");
  await panel.getByText(/34 voxels/).waitFor();
  await button("Save new result", panel).waitFor();
}
async function inspectLayouts(root, panel) {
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
  await checkEditor(root, panel, "02-preview");
  await setTheme(originalTheme === "paper" ? "graphite" : "paper");
  for (const [width, height] of [[1280,800], [1152,768]]) {
    await win.evaluate((window, size) => window.setContentSize(...size), [width, height]);
    if (process.platform === "win32") await verifyWindowsClient(win, page, [width, height]);
    else await page.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, [width, height]);
    await checkEditor(root, panel, "02-preview-" + width);
  }
  await win.evaluate((window, bounds) => window.setBounds(bounds), original);
  await setTheme(originalTheme);
  await checkEditor(root, panel, "02-restored");
}
async function readStroke(child, parent) {
  const record = await page.evaluate(result_id => window.lociResearch.execute("result", {
    result_id, offset: 0, limit: 100,
  }), child.id);
  assert.equal(record.result.id, child.id);
  assert.equal(record.result.revision_hash, child.revision_hash);
  assert.equal(record.provenance.parent_result.result_id, parent.id);
  assert.equal(record.provenance.parent_result.revision_hash, parent.revision_hash);
  const edit = record.provenance.volume_edit;
  verifyBrushEdit(edit);
  return edit;
}

export function verifyBrushEdit(edit) {
  assert.equal(edit.schema, "loci.volume-edit/v1");
  assert.equal(edit.operation, "replace-id-in-physical-brush");
  assert.equal(edit.from_label, 11);
  assert.equal(edit.to_label, 20);
  assert.equal(edit.radius, 0.28);
  assert.equal(edit.unit, "um");
  assert.equal(edit.changed_voxels, 34);
  assert.deepEqual(edit.points_source_xyz, Array.from({ length: 14 }, (_, i) => [71 + i, 48, 29]));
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
async function journey(options) {
  const { root } = options;
  const { panel, parent } = await open(1, options);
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
  await shot(root, "01-stroke");
  report.stage = "preview";
  await action("Preview correction").click();
  await panel.getByText(/34 voxels/).waitFor();
  await action("Save new result").waitFor();
  await panel.getByLabel(/^Radius \(/).fill("0.29");
  assert.equal(await action("Save new result").count(), 0);
  await panel.getByLabel(/^Radius \(/).fill("0.28");
  await action("Preview correction").click();
  await panel.getByText(/34 voxels/).waitFor();
  await inspectLayouts(root, panel);
  report.stage = "publish";
  await action("Save new result").click();
  const latest = await waitForSnapshot(page, s => s.results.length === 2, "single brush revision");
  const child = latest.results.find(item => item.parent_id === parent.id);
  assert.equal(child.kind, "volume-correction");
  assert.equal(child.object_count, 38);
  assert.equal(child.review, null);
  assert.deepEqual(child.arrays.image, parent.arrays.image);
  await selected(child.id);
  report.edit = await readStroke(child, parent);
  report.stage = "undo and redo";
  await selectWorkbenchTool(page, "Correction");
  await button("Undo revision").click();
  await selected(parent.id);
  await button("Redo revision").click();
  await selected(child.id);
  report.stage = "cold reopen";
  await stop();
  const after = await open(2, options);
  assert.equal(after.result.id, child.id);
  assert.equal(after.result.revision_hash, child.revision_hash);
  assert.deepEqual(after.parent.arrays, parent.arrays);
  assert.deepEqual(after.result.arrays, child.arrays);
  assert.deepEqual(await readStroke(after.result, after.parent), report.edit);
  await shot(root, "03-reopen");
  await stop();
  assert.deepEqual(report.errors, []);
  report.result = { parent: parent.revision_hash, child: child.revision_hash };
  report.stage = "complete";
  report.status = "passed";
}

if (isDirectExecution(process.argv[1], import.meta.url)) {
  if (process.argv.length > 2) assert.deepEqual(process.argv.slice(2), ["--fixture-preflight"]);
  const options = await preflight();
  if (process.argv.includes("--fixture-preflight")) {
    console.log(JSON.stringify({ ...options.evidence, stage: "fixture-preflight" }));
  } else {
    const { root, evidence } = options;
    await fs.mkdir(root, { mode: 0o700 });
    Object.assign(report, evidence);
    try {
      await journey(options);
    } catch (error) {
      report.status = "failed";
      if (page) await shot(root, "failure").catch(() => {});
      throw error;
    } finally {
      try { await stop(); }
      finally { await fs.writeFile(path.join(root, "journey.json"), JSON.stringify(report, null, 2) + "\n", { flag: "wx" }); }
    }
  }
}
