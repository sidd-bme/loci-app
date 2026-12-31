// Paired desktop observations use this same script, dependencies and fixture on both apps.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, promises as fs } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const desktop = path.resolve(import.meta.dirname, "../../desktop");
const fixture = path.join(desktop, "src/renderer/model-zoo/examples/instanseg-fluorescence/source-crop.tif");
const sha256 = async (file) => {
  const hash = createHash("sha256");
  for await (const bytes of createReadStream(file)) hash.update(bytes);
  return hash.digest("hex");
};
const json = async (file) => JSON.parse(await fs.readFile(file, "utf8"));

export function summarize(samples) {
  assert.ok(samples.length >= 3 && samples.every((ms) => Number.isFinite(ms) && ms >= 0));
  const warm = samples.slice(1).sort((a, b) => a - b);
  const middle = Math.floor(warm.length / 2);
  return { samples_ms: samples, first_ms: samples[0],
    warm_median_ms: (warm[middle] + warm[warm.length - middle - 1]) / 2 };
}

export async function identify(bundle) {
  const resources = path.join(bundle, "Contents/Resources");
  const identity = await json(path.join(resources, "loci-build-identity.json"));
  assert.equal(identity.schema, "loci.development-build/v1");
  assert.match(identity.sourceRevision, /^[a-f0-9]{40}$/);
  assert.match(identity.sourceTree, /^[a-f0-9]{40}$/);
  assert.ok(Number.isInteger(identity.buildNumber) && typeof identity.sourceDirty === "boolean");
  return { identity,
    executable_sha256: await sha256(path.join(bundle, "Contents/MacOS/Loci")),
    asar_sha256: await sha256(path.join(resources, "app.asar")),
    worker_sha256: await sha256(path.join(resources, "loci-engine/loci-engine")) };
}

export async function checkFixture() {
  const credit = await json(path.join(path.dirname(fixture), "credit.json"));
  const record = credit.files[path.basename(fixture)];
  assert.equal(await sha256(fixture), record.sha256);
  assert.deepEqual(record.dimensionsXY, [256, 256]);
  return { ...record, source: credit.sourceUrl, image_license: credit.imageLicense };
}

// The end point is a renderer scheduling opportunity, not physical display scanout.
async function frames(page) {
  await page.evaluate(() => new Promise((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
}
async function elapsed(page, start) {
  await frames(page);
  return Math.round((performance.now() - start) * 100) / 100;
}
async function frame(viewer) {
  return viewer.locator('canvas[aria-label="Source image and bound annotations"]').evaluate(async (canvas) => {
    const { width, height } = canvas;
    // Repeated direct reads can change how Chromium draws subsequent frames.
    // Keep readback on a throwaway surface at the same physical resolution.
    const copy = document.createElement("canvas");
    copy.width = width;
    copy.height = height;
    const context = copy.getContext("2d", { willReadFrequently: true, alpha: false });
    context.drawImage(canvas, 0, 0);
    const rgba = context.getImageData(0, 0, width, height).data;
    const hash = await crypto.subtle.digest("SHA-256", rgba);
    return { width, height, rgba_sha256: Array.from(new Uint8Array(hash),
      (value) => value.toString(16).padStart(2, "0")).join("") };
  });
}

async function observe(app, start, profile, report) {
  const page = await app.firstWindow();
  page.setDefaultTimeout(30_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error));
  const actual = await app.evaluate(({ app }) => app.getPath("userData"));
  assert.equal(await fs.realpath(actual), await fs.realpath(profile));
  const open = page.getByRole("button", { name: "Open images", exact: true });
  await open.waitFor();
  assert.ok(await open.isEnabled());
  report.launch_to_welcome_ms = await elapsed(page, start);
  await app.evaluate(({ BrowserWindow, dialog }, fixture) => {
    BrowserWindow.getAllWindows()[0].setContentSize(1280, 800);
    dialog.showOpenDialog = async (...args) => {
      if (args.at(-1)?.title !== "Add microscopy or medical images") throw Error("Unexpected picker");
      return { canceled: false, filePaths: [fixture] };
    };
  }, fixture);
  await frames(page);
  report.display = await page.evaluate(() => ({ width: innerWidth, height: innerHeight, dpr: devicePixelRatio }));
  const viewer = page.locator('.image-viewport[data-prepared="true"]');
  const opening = performance.now();
  await open.click();
  await viewer.waitFor();
  report.open_to_view_ms = await elapsed(page, opening);
  const sources = await page.evaluate(async () => (await window.lociResearch.getSnapshot()).sources
    .map((source) => ({ id: source.id, hash: source.sha256 })));
  assert.deepEqual(sources, [{ id: await viewer.getAttribute("data-viewer-source"), hash: report.fixture.sha256 }]);
  report.fit = await frame(viewer);
  const initial = JSON.parse(await viewer.getAttribute("data-camera"));
  report.fit_camera = initial;
  const zoom = [], lookup = [];
  for (let i = 0; i < 6; i++) {
    await viewer.focus();
    assert.ok(await viewer.evaluate(el => el === document.activeElement), "The image must own keyboard focus before zoom");
    const zooming = performance.now();
    await page.keyboard.press("=");
    await page.waitForFunction((scale) => {
      const camera = document.querySelector('.image-viewport[data-prepared="true"]')?.dataset.camera;
      return camera && JSON.parse(camera).scale > scale;
    }, initial.scale);
    zoom.push(await elapsed(page, zooming));
    if (i === 0) {
      report.zoom = await frame(viewer);
      report.zoom_camera = JSON.parse(await viewer.getAttribute("data-camera"));
      assert.notEqual(report.zoom.rgba_sha256, report.fit.rgba_sha256);
    }
    await page.keyboard.press("f");
    await page.waitForFunction((scale) => {
      const camera = document.querySelector('.image-viewport[data-prepared="true"]')?.dataset.camera;
      return camera && JSON.parse(camera).scale === scale;
    }, initial.scale);
    await frames(page);
    const searching = performance.now();
    await page.keyboard.press("Meta+k");
    await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Search all tools"
      && document.activeElement.tagName === "INPUT");
    await page.keyboard.insertText("scratch");
    await page.waitForFunction(() => {
      const options = document.querySelectorAll('.tool-search-results [role="option"]');
      return options.length === 1 && options[0].getAttribute("aria-label") === "Wound closure" &&
        !options[0].disabled && options[0].getClientRects().length > 0;
    });
    lookup.push(await elapsed(page, searching));
    await page.keyboard.press("Escape");
    await page.locator(".tool-search-results").waitFor({ state: "hidden" });
  }
  report.key_zoom = summarize(zoom);
  report.command_k_scratch = summarize(lookup);
  await frames(page);
  assert.deepEqual(JSON.parse(await viewer.getAttribute("data-camera")), initial);
  report.returned_fit = await frame(viewer);
  assert.deepEqual(report.returned_fit, report.fit, "Fit must recover the same canvas bytes");
  assert.equal(errors.length, 0, errors[0]?.message);
}

async function run([bundle, output, mode, ...extra]) {
  assert.ok(bundle && path.isAbsolute(bundle) && output && !extra.length && [undefined, "--concurrent"].includes(mode),
    "Usage: node scripts/performance/workbench.mjs /absolute/Loci.app NEW_DIRECTORY [--concurrent]");
  assert.equal(process.platform, "darwin");
  const require = createRequire(path.join(desktop, "package.json"));
  const { _electron } = require("playwright");
  const report = { schema: "loci.workbench-performance/v1", started: new Date().toISOString(),
    concurrent_jobs: mode === "--concurrent" ? "reported" : "unspecified",
    system: { macos: execFileSync("sw_vers", ["-productVersion"], { encoding: "utf8" }).trim(),
      arch: os.arch(), cpu: os.cpus()[0].model, ram_bytes: os.totalmem(), load_average: os.loadavg(),
      node: process.version, playwright: require("playwright/package.json").version },
    harness_sha256: await sha256(import.meta.filename), fixture: await checkFixture(),
    build: await identify(bundle) };
  await fs.mkdir(output, { mode: 0o700 });
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), "loci-workbench-"));
  try {
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
      !/^(LOCI_|PYTHON|ELECTRON_|VIRTUAL_ENV|NODE_OPTIONS)/.test(key)));
    // Observe a returning user's image workflow. Exercise onboarding separately
    // in modular-setup.qa.mjs with a fresh, unmodified first-run profile.
    env.LOCI_QA_SKIP_SETUP = "1";
    report.profile = "fresh-setup-skipped";
    const start = performance.now();
    const app = await _electron.launch({ executablePath: path.join(bundle, "Contents/MacOS/Loci"),
      env, cwd: desktop, args: [`--user-data-dir=${profile}`] });
    try {
      await observe(app, start, profile, report);
    } finally {
      await app.close();
    }
    assert.deepEqual(await checkFixture(), report.fixture);
    assert.deepEqual(await identify(bundle), report.build);
    report.passed = true;
  } finally {
    await fs.rm(profile, { recursive: true, force: true });
    report.passed ??= false;
    await fs.writeFile(path.join(output, "workbench.json"), JSON.stringify(report, null, 2) + "\n", { flag: "wx" });
  }
  console.log(JSON.stringify(report, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await run(process.argv.slice(2));
