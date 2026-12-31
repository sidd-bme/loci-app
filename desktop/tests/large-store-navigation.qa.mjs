/** Packaged local OME-Zarr navigation. The native picker is simulated. No model downloads.
 * Set LOCI_PACKAGED_APP, LOCI_QA_SOURCE_COMMIT, LOCI_QA_ZARR, LOCI_QA_ZARR_SHA256
 * (Loci manifest digest) and LOCI_QA_OUTPUT_ROOT (new directory, existing parent).
 * On Windows use the folder containing Loci.exe and a foreground x64 desktop.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createReadStream, promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright";
import { isPathInside, resolvePackagedAppLayout } from "../../scripts/packaged-qa-platform.mjs";
import { placeQaWindow } from "../../scripts/qa/display-placement.mjs";
import {
  largeLaunchOptions, largeWindowsLayout, startWindowsMemory, verifyLargeWindowsLaunch, verifyLargeWindowsPackage,
} from "./large-windows-qa.mjs";
import { startProcessTreeRssSampler } from "./navigation-performance-qa-helpers.mjs";

async function digest(file) {
  const h = createHash("sha256");
  for await (const chunk of createReadStream(file)) h.update(chunk);
  return h.digest("hex");
}
async function footprint(root) {
  let files = 0, bytes = 0;
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop();
    for (const e of await fs.readdir(dir, { withFileTypes: true })) {
      const entry = path.join(dir, e.name);
      if (e.isDirectory()) stack.push(entry);
      if (e.isFile()) {
        const stat = await fs.lstat(entry).catch(err => { if (err.code !== "ENOENT") throw err; });
        if (stat?.isFile()) { files++; bytes += stat.size; }
      }
    }
  }
  return { files, bytes };
}
const env = process.env;
const windows = process.platform === "win32";
const config = windows ? largeWindowsLayout(env, "LOCI_QA_ZARR") : resolvePackagedAppLayout(env.LOCI_PACKAGED_APP);
const { executable, worker, asar, resourcesDir } = config;
const input = config.input ?? env.LOCI_QA_ZARR;
const output = config.root ?? env.LOCI_QA_OUTPUT_ROOT;
for (const p of [env.LOCI_PACKAGED_APP, output, input]) assert.ok(path.isAbsolute(p));
assert.match(env.LOCI_QA_ZARR_SHA256, /^[a-f0-9]{64}$/u);
assert.match(env.LOCI_QA_SOURCE_COMMIT, /^[a-f0-9]{40}$/u);
const build = windows ? await verifyLargeWindowsPackage(config)
  : JSON.parse(await fs.readFile(path.join(resourcesDir, "loci-build-identity.json"), "utf8"));
assert.ok((await fs.lstat(input)).isDirectory());
assert.equal(path.relative(await fs.realpath(input), input), "");
assert.ok(!isPathInside(input, await fs.realpath(path.dirname(output))));
assert.equal(build.sourceDirty, false);
assert.equal(build.sourceRevision, env.LOCI_QA_SOURCE_COMMIT);
const report = {
  schema: "loci.packaged-store-navigation/v1", build, source: env.LOCI_QA_ZARR_SHA256,
  asar: await digest(asar), executable: await digest(executable),
  platform: process.platform, arch: process.arch,
  platform_driver: await digest(path.join(import.meta.dirname, "large-windows-qa.mjs")),
  engine: await digest(worker), driver: await digest(import.meta.filename), ram: os.totalmem(),
  basis: [
    "Local OME-Zarr and a fresh profile. The filesystem cache is uncontrolled.",
    "Renderer event to first draw of a decoded image. Presentation latency is unmeasured.",
    "Settled times include input and waits for the requested viewport, stable state and two animation frames.",
    "Image reuse counts distinct decoded objects drawn more than once across gestures. No inference about OS or GPU cache hits.",
    "Footprint is logical bytes in this profile only. Process-tree RSS includes potentially shared memory.",
  ],
  actions: [], page_errors: [], started: new Date().toISOString(),
};
await fs.mkdir(output, { mode: 0o700 });
const profile = path.join(output, "profile");
let app, sampler;
try {
  const options = await largeLaunchOptions(output, profile);
  app = await electron.launch({ executablePath: executable, ...options });
  const page = await app.firstWindow();
  page.setDefaultTimeout(120_000);
  page.on("pageerror", error => report.page_errors.push(error.message));
  const pid = windows ? await verifyLargeWindowsLaunch(app, page, config, profile, report) : app.process().pid;
  if (!windows) await placeQaWindow(app, { requestedDisplay: env.LOCI_QA_SECONDARY_DISPLAY, launch: 1 }, report);
  await app.evaluate(({ dialog }, file) => {
    dialog.showOpenDialog = async (...args) => {
      if (args.at(-1)?.title !== "Select an OME-Zarr image directory") throw new Error("Unexpected file dialog");
      return { canceled: false, filePaths: [file] };
    };
  }, input);
  await page.locator(".image-first-empty").waitFor();
  await page.getByRole("button", { name: "More opening options", exact: true }).click();
  const open = page.getByRole("button", { name: "OME-Zarr store", exact: true });
  await open.waitFor();
  sampler = windows ? await startWindowsMemory(pid, worker, options.env, 200)
    : await startProcessTreeRssSampler(pid, { intervalMs: 200, workerCommandIncludes: "/Resources/loci-engine/" });
  report.profile_at_start = await footprint(profile);
  // Observe the real draw calls. Do not replace image bytes, returned values or the workbench API.
  await page.evaluate(() => {
    const ids = new WeakMap();
    let next = 1;
    const s = window.__largeStore = { index: 0, opening: {} };
    // Measure user-visible stages without wrapping IPC or bypassing source checks.
    const observe = new MutationObserver(() => {
      if (s.when === undefined) return;
      const elapsed = performance.now() - s.when;
      if (document.querySelector("#research-image-list [data-source-id]")) s.opening.listed_ms ??= elapsed;
      const view = document.querySelector(".image-viewport[data-viewer-source]");
      if (view) s.opening.viewport_ms ??= elapsed;
      if (view?.dataset.prepared === "true") s.opening.prepared_ms ??= elapsed;
      if (s.opening.prepared_ms !== undefined && s.opening.listed_ms !== undefined) observe.disconnect();
    });
    observe.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-prepared", "data-viewer-source"] });
    const original = CanvasRenderingContext2D.prototype.drawImage;
    CanvasRenderingContext2D.prototype.drawImage = function (image, ...rest) {
      const result = original.call(this, image, ...rest);
      if (s.seen && image instanceof HTMLImageElement && this.canvas.matches(".image-viewport > canvas")) {
        if (!ids.has(image)) ids.set(image, next++);
        s.seen.add(ids.get(image));
        s.draws++;
        if (s.first === undefined && s.when !== undefined) s.first = performance.now() - s.when;
      }
      return result;
    };
    for (const kind of ["click", "pointerdown"]) addEventListener(kind, e => {
      if (e.isTrusted && s.kind === kind && s.when === undefined) s.when = performance.now();
    }, true);
  });
  const viewer = page.locator(".image-viewport[data-viewer-source]");
  const image = viewer.locator('canvas[aria-label="Source image and bound annotations"]');
  async function act(label, action, { pan = false, level = null, requireBytesAbove = 0 } = {}) {
    await page.evaluate(kind => {
      const s = window.__largeStore;
      Object.assign(s, { kind, when: undefined, first: undefined, draws: 0, previous: s.seen, seen: new Set() });
    }, pan ? "pointerdown" : "click");
    const before = await page.evaluate(() => document.querySelector(".image-viewport")?.dataset.camera ?? null);
    await action();
    await page.waitForFunction(({ before, level, requireBytesAbove }) => {
      const v = document.querySelector(".image-viewport");
      return v?.dataset.prepared === "true" && Number(v.dataset.cacheBytes) > requireBytesAbove &&
        window.__largeStore.first !== undefined && !v.querySelector(".image-view-loading") &&
        v.dataset.camera !== before && (level === null || Number(v.dataset.autoLevel) === level);
    }, { before, level, requireBytesAbove });
    const result = await viewer.evaluate(async (v, label) => {
      const s = window.__largeStore;
      // A very fast cache hit can paint before the delayed loading indicator.
      const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
      let last = "", quiet = 0, settled_ms = 0;
      do {
        await frame();
        const state = [s.draws, v.dataset.camera, v.dataset.cacheBytes].join(" ");
        quiet = state === last && !v.querySelector(".image-view-loading") ? quiet + 1 : 0;
        last = state;
        if (quiet === 2) settled_ms = performance.now() - s.when;
        if (performance.now() - s.when > 120000) throw new Error("Viewport did not settle");
      } while (quiet < 2 || performance.now() - s.when < 180);
      // The 150 ms delayed loading affordance must have had time to appear.
      // Do not charge the confirmation interval when the cached view stayed put.
      const canvas = v.querySelector(":scope > canvas");
      // Read each frame from a fresh, dedicated surface. Repeated getImageData
      // on the live canvas itself changes Chromium's raster backend mid-run.
      const copy = document.createElement("canvas");
      copy.width = canvas.width;
      copy.height = canvas.height;
      const probe = copy.getContext("2d", { willReadFrequently: true });
      probe.drawImage(canvas, 0, 0);
      const data = probe.getImageData(0, 0, canvas.width, canvas.height).data;
      copy.width = copy.height = 0;
      let difference;
      if (label === "native") s.native = data;
      if (label === "open") s.fit = data;
      const reference = label === "fit" ? s.fit : s.native;
      if (reference && (label.startsWith("back") || label === "return" || label === "fit")) {
        let n = 0, plus = 0, minus = 0, max = 0;
        const ranges = [canvas.width, canvas.height, -1, -1];
        for (let i = 0; i < data.length; i += 4) {
          if (data[i] === reference[i] && data[i+1] === reference[i+1] && data[i+2] === reference[i+2]) continue;
          const x = (i/4)%canvas.width, y = Math.floor(i/4/canvas.width);
          n++; if (x && reference[i-4] === data[i]) minus++;
          if (x+1 < canvas.width && reference[i+4] === data[i]) plus++;
          max = Math.max(max, Math.abs(reference[i]-data[i]));
          ranges[0] = Math.min(x, ranges[0]); ranges[1] = Math.min(y, ranges[1]);
          ranges[2] = Math.max(x, ranges[2]); ranges[3] = Math.max(y, ranges[3]);
        }
        difference = { n, plus, minus, max, ranges };
      }
      const key = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
      return {
        ...(label === "open" ? s.opening : {}),
        first_draw_ms: s.first, settled_ms, camera: JSON.parse(v.dataset.camera),
        difference, level: Number(v.dataset.autoLevel), bytes: Number(v.dataset.cacheBytes),
        image_count: s.seen.size, reused_from_previous: [...s.seen].filter(id => s.previous?.has(id)).length,
        draws: s.draws, width: canvas.width, height: canvas.height,
        canvas_sha256: [...key].map(x => x.toString(16).padStart(2, "0")).join(""),
      };
    }, label);
    assert.ok(Number.isFinite(result.first_draw_ms) && result.first_draw_ms >= 0 && result.settled_ms >= result.first_draw_ms);
    report.actions.push({ label, ...result });
    return result;
  }
  const fit = await act("open", () => open.click());
  // On a high-DPI laptop the full field may merit level zero even at Fit.
  // Visit an actual coarser pyramid level before returning to native detail.
  let overview = fit;
  for (let i = 1; overview.level === 0 && i <= 6; i++) {
    overview = await act("overview-" + i, () => viewer.getByRole("button", { name: "Zoom out", exact: true }).click());
  }
  assert.ok(overview.level > 0);
  if (fit !== overview) assert.ok(overview.bytes > fit.bytes, "Coarser tiles must actually load");
  const snapshot = await page.evaluate(() => window.lociResearch.getSnapshot());
  assert.equal(snapshot.sources.length, 1);
  const source = snapshot.sources[0];
  assert.equal(source.sha256, report.source);
  assert.equal(await viewer.getAttribute("data-viewer-source"), source.id);
  report.dimensions = source.metadata.dimensions;
  await page.screenshot({ path: path.join(output, "overview.png") });
  const native = await act("native", () => viewer.getByRole("button", { name: "1:1", exact: true }).click(), { level: 0, requireBytesAbove: fit.bytes });
  if (!windows) report.device_pixel_ratio = await page.evaluate(() => devicePixelRatio);
  assert.ok(Math.abs(native.camera.scale * report.device_pixel_ratio - 1) < 1e-9,
    "The 1:1 view must show one source pixel per physical pixel");
  await page.screenshot({ path: path.join(output, "native.png") });
  const bounds = await image.boundingBox();
  assert.ok(bounds.width >= 400 && bounds.height >= 260);
  const x = Math.floor(bounds.x + bounds.width / 2), y = Math.floor(bounds.y + bounds.height / 2);
  async function pan(dx) {
    await page.mouse.move(x, y);
    await page.mouse.down({ button: "middle" });
    try { await page.mouse.move(x + dx, y, { steps: 5 }); }
    finally { await page.mouse.up({ button: "middle" }); }
  }
  const shift = Math.floor(bounds.width * 0.3);
  for (let trial = 1; trial <= 3; trial++) {
    const out = await act(`pan-${trial}`, () => pan(shift), { pan: true, level: 0 });
    const back = await act(`back-${trial}`, () => pan(-shift), { pan: true, level: 0 });
    assert.notEqual(out.canvas_sha256, native.canvas_sha256);
    assert.deepEqual(back.camera, native.camera);
    if (trial === 1) await page.screenshot({ path: path.join(output, "return.png") });
    assert.equal(back.canvas_sha256, native.canvas_sha256, "Bytes changed on returning to the same native view");
    assert.ok(back.reused_from_previous > 0);
  }
  const refit = await act("fit", () => viewer.getByRole("button", { name: "Fit image", exact: true }).click(), { level: fit.level });
  await page.screenshot({ path: path.join(output, "refit.png") });
  assert.deepEqual(refit.camera, fit.camera);
  assert.equal(refit.canvas_sha256, fit.canvas_sha256, "Cached detail changed the fitted image");
  const repeat = await act("return", () => viewer.getByRole("button", { name: "1:1", exact: true }).click(), { level: 0 });
  assert.equal(repeat.canvas_sha256, native.canvas_sha256);
  assert.deepEqual(report.page_errors, []);
  const measured = sampler;
  sampler = null;
  report.rss = await measured.stop();
  report.status = "passed";
} catch (error) {
  report.status = "failed";
  report.error = error.stack;
  throw error;
} finally {
  if (sampler && !report.rss) {
    report.rss = await sampler.stop().catch(error => ({ failed: error.message }));
  }
  if (app) {
    const closed = app.waitForEvent("close", { timeout: 30_000 });
    await app.evaluate(({ app }) => { setImmediate(() => app.quit()); });
    await closed;
  }
  report.profile_on_exit = await footprint(profile).catch(error => {
    if (report.status !== "failed") throw error;
    return { failed: error.message };
  });
  report.ended = new Date().toISOString();
  await fs.writeFile(path.join(output, "navigation.json"), JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify({ status: report.status, actions: report.actions.length, peak_kb: report.rss?.launch_process_tree?.peak_kb }));
}
