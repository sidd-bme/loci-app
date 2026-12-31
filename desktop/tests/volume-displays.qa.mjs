// Isolated packaged journey. Use two extended displays, without the single-screen loader.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { _electron as electron } from "playwright";
import { selectWorkbenchTool } from "./workbench-qa-helpers.mjs";

const run = promisify(execFile);
const desktop = path.resolve(import.meta.dirname, "..");
const bundle = process.env.LOCI_PACKAGED_APP;
const evidence = process.env.LOCI_QA_OUTPUT_ROOT;
assert(bundle && evidence && path.isAbsolute(bundle) && path.isAbsolute(evidence));
assert.equal(process.platform, "darwin");
const baseline = process.argv.includes("--baseline");
const root = await fs.mkdtemp(path.join(evidence, "volume-displays-"));
const hash = async file => createHash("sha256").update(await fs.readFile(file)).digest("hex");
const executablePath = path.join(bundle, "Contents/MacOS/Loci");
const python = path.resolve(desktop, "../engine/.venv/bin/python");
await run("codesign", ["--verify", "--strict", "--deep", bundle]);
const report = {
  baseline, bundle, harness: await hash(import.meta.filename),
  executable: await hash(executablePath),
  archive: await hash(path.join(bundle, "Contents/Resources/app.asar")),
  worker: await hash(path.join(bundle, "Contents/Resources/loci-engine/loci-engine")),
  screens: [], samples: [], errors: [],
};
const scratch = await fs.mkdtemp(path.join(root, "profile-"));
const fixture = path.join(scratch, "Calibrated volume.ome.tif");
let app, main;
const requests = () => app.evaluate(() => globalThis.__volumeLoads ?? []);
try {
  await run(python, ["-c", `import sys, numpy as np, tifffile
y,x=np.ogrid[:320,:320]
data=np.empty((256,320,320),dtype=np.uint16)
for k in range(len(data)):
    data[k]=((x*19+y*37+k*137)%49152)+12000*((x-170)**2+(y-138)**2+(k-164)**2<61**2)
tifffile.imwrite(sys.argv[1],data,ome=True,photometric="minisblack",metadata={
    "axes":"ZYX","UUID":"urn:uuid:45fe712f-302b-4ce4-9128-b2be2fcf5d35","PhysicalSizeX":0.5,"PhysicalSizeXUnit":"µm","PhysicalSizeY":0.75,
    "PhysicalSizeYUnit":"µm","PhysicalSizeZ":2.5,"PhysicalSizeZUnit":"µm"})
`, fixture]);
  report.source = await hash(fixture);
  const env = { ...process.env, LOCI_MODEL_HOME: path.join(scratch, "models") };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.PYTHONPATH;
  app = await electron.launch({ executablePath, env, args: [`--user-data-dir=${path.join(scratch, "data")}`], cwd: desktop });
  main = await app.firstWindow();
  const button = (page, name) => page.getByRole("button", { name, exact: true });
  const state = () => main.evaluate(() => window.lociImageWindows.state());
  const geometry = async page => {
    const handle = await app.browserWindow(page);
    try { return await handle.evaluate(win => win.getBounds()); }
    finally { await handle.dispose(); }
  };
  async function until(check, description) {
    const end = Date.now() + 30000;
    while (Date.now() < end) {
      if (await check()) return;
      await main.waitForTimeout(60);
    }
    throw new Error(`Timed out waiting for ${description}`);
  }
  const contains = (area, win) => win.x >= area.x && win.y >= area.y &&
    win.x + win.width <= area.x + area.width && win.y + win.height <= area.y + area.height;
  const watch = page => page.on("pageerror", error => report.errors.push(error.message));
  watch(main);
  app.on("window", watch);
  const [first, second] = await app.evaluate(({ BrowserWindow, dialog, screen, ipcMain }, fixture) => {
    const primary = screen.getPrimaryDisplay();
    const other = screen.getAllDisplays().find(d => d.id !== primary.id);
    if (!other) throw new Error("Connect a second display with mirroring off.");
    BrowserWindow.getAllWindows()[0].setBounds(primary.workArea);
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [fixture] });
    dialog.showMessageBox = async () => ({ response: 0, checkboxChecked: false });
    // Observe the original sender-validated handler. No synthetic replies.
    const channel = "loci-image:execute";
    const original = ipcMain._invokeHandlers?.get(channel);
    if (!original) throw new Error("Missing detached viewer handler");
    const loads = globalThis.__volumeLoads = [];
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, async (event, target, operation, request, ...args) => {
      const start = performance.now();
      const result = await original(event, target, operation, request, ...args);
      if (operation === "viewer_volume") {
        const c = result.context;
        loads.push({ view: target.viewId, elapsed: performance.now() - start, axis: request.target_long_axis,
          budget: request.max_decoded_bytes, size: c.dimensions_xyz, hash: c.data_sha256,
          source: c.source_sha256, read: c.sampling.estimated_aggregate_bytes,
          available: c.refinement.available });
      }
      return result;
    });
    return [primary.workArea, other.workArea];
  }, fixture);
  report.screens = [first, second];
  await button(main, "Open images").click();
  await button(main, "Detach image").waitFor();
  await selectWorkbenchTool(main, "Display");
  const info = main.locator("details.source-information").first();
  if (!await info.evaluate(node => node.open)) await info.locator(":scope > summary").click();
  await main.getByLabel("Open as", { exact: true }).selectOption("volume");
  await main.locator(".raw-volume-stage canvas").first().waitFor();
  await main.getByLabel("3D rendering mode", { exact: true }).selectOption("mip");
  await until(async () => await main.locator(".raw-volume").getAttribute("data-context-dimensions") === "256x256x205" &&
    await main.locator("details.raw-volume-rendering-detail").getByText("Export PNG…", { exact: true }).isEnabled(), "main volume ready");
  const title = "Show source image on other display";
  await main.screenshot({ path: path.join(root, "workbench.png") });
  const newWindow = app.waitForEvent("window");
  const start = performance.now();
  await button(main, baseline ? "Detach image" : title).click();
  const view = await newWindow;
  if (baseline) {
    const handle = await app.browserWindow(view);
    await handle.evaluate((win, area) => win.setBounds(area), second);
    await handle.dispose();
  }
  await main.getByRole("heading", { name: "Image controls" }).waitFor();
  await view.locator(".raw-volume-stage canvas").first().waitFor();
  await until(async () => (await requests()).length >= 2 &&
    await view.locator(".raw-volume").getAttribute("data-context-dimensions") === "160x160x128" &&
    await view.locator("details.raw-volume-rendering-detail").getByText("Export PNG…", { exact: true }).isEnabled(), "verified 32 MiB context");
  report.refinedMs = performance.now() - start;
  report.control = await geometry(main);
  report.viewer = await geometry(view);
  assert(contains(first, report.control) && contains(second, report.viewer), "view and controls must occupy distinct screens");
  assert.equal(await view.getByLabel("3D rendering mode", { exact: true }).inputValue(), "mip");
  if (!baseline) {
    const spacing = main.locator(".detached-source-summary dt", { hasText: "Spacing (ZYX)" });
    const expected = await main.evaluate(() => [2.5, 0.75, 0.5].map(n => n.toLocaleString()).join(" × "));
    report.calibration = await spacing.evaluate(label => label.nextElementSibling.textContent);
    assert.equal(report.calibration, expected + " µm");
  }
  // Idle observation across five opportunities for the 450 ms refinement timer.
  await view.waitForTimeout(2500);
  report.samples = await requests();
  const expected = JSON.parse((await run(python, ["-c", `import hashlib,json,numpy as np,sys,tifffile
data=tifffile.imread(sys.argv[1])
def digest(shape):
    indices=[np.rint(np.linspace(0,n-1,m)).astype(int) for n,m in zip(data.shape,shape[::-1])]
    return hashlib.sha256(data[np.ix_(*indices)].astype('<u2').tobytes()).hexdigest()
print(json.dumps([digest(s) for s in json.loads(sys.argv[2])]))
`, fixture, JSON.stringify(report.samples.map(row => row.size))])).stdout);
  for (const [index, sample] of report.samples.entries()) {
    assert.equal(sample.source, report.source);
    assert.equal(sample.hash, expected[index]);
    assert.equal(sample.budget, 32 * 1024 ** 2);
    assert(sample.read <= sample.budget);
  }
  await view.screenshot({ path: path.join(root, "volume.png") });
  await main.screenshot({ path: path.join(root, "controls.png") });
  if (!baseline) {
    assert.deepEqual(report.samples.map(row => row.axis), [128, 256]);
    assert.equal(report.samples.at(-1).available, false);
    const target = (await state()).target;
    await button(main, "Pin this target").click();
    const handle = await app.browserWindow(main);
    await handle.evaluate((win, area) => win.setBounds(area), second);
    await handle.dispose();
    await until(async () => contains(second, await geometry(main)), "moving the control panel");
    await button(main, "Fit on other display").click();
    await until(async () => contains(first, await geometry(view)), "viewer on primary");
    report.reversed = [await geometry(main), await geometry(view)];
    assert.deepEqual((await state()).target, target);
    assert.equal((await state()).pinned, true);
    assert.equal((await requests()).length, 2);
    // B opens the same 3D source with its own transfer mode and decode budget.
    assert(report.samples.every(row => row.view === target.viewId));
    await main.getByLabel("Open source in a new view").selectOption(target.sourceId);
    const openingB = app.waitForEvent("window");
    await button(main, "Open selected source").click();
    const secondView = await openingB;
    await secondView.locator(".raw-volume-stage canvas").first().waitFor();
    const other = (await state()).views.find(entry => entry.target.viewId !== target.viewId);
    assert(other && other.target.sourceId === target.sourceId);
    await until(async () => await secondView.locator(".raw-volume").getAttribute("data-context-dimensions") === "160x160x128"
      && await secondView.locator("details.raw-volume-rendering-detail").getByText("Export PNG…", { exact: true }).isEnabled(), "verified second volume");
    const both = await requests();
    assert.deepEqual(both.slice(0, 2), report.samples);
    assert.deepEqual(both.slice(2).map(({ elapsed, view, ...row }) => ({ ...row, view })),
      report.samples.map(({ elapsed, ...row }) => ({ ...row, view: other.target.viewId })));
    report.secondView = both.slice(2);
    const tilePair = async (area, name) => {
      const layout = (await state()).otherDisplayLayout;
      assert(["rows", "columns"].includes(layout), "Both work areas must fit two image windows");
      await button(main, "Tile on other display").click();
      await until(async () => {
        const [a, b] = await Promise.all([geometry(view), geometry(secondView)]);
        const gap = layout === "columns" ? b.x - a.x - a.width : b.y - a.y - a.height;
        return gap === 8 && contains(area, a) && contains(area, b);
      }, "tiling two viewers on " + name);
      const pair = await state();
      assert.equal(pair.pinned, true);
      assert.deepEqual(pair.target, target);
      assert.equal(pair.views.length, 2);
      assert.equal(await view.getByLabel("3D rendering mode", { exact: true }).inputValue(), "mip");
      assert.equal(await secondView.getByLabel("3D rendering mode", { exact: true }).inputValue(), "blend");
      report[name] = { layout, a: await geometry(view), b: await geometry(secondView) };
      for (const [label, page] of [["a", view], ["b", secondView]]) {
        await page.screenshot({ path: path.join(root, name + "-" + label + ".png") });
        assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      }
    };
    await tilePair(first, "primary");
    const controller = await app.browserWindow(main);
    await controller.evaluate((win, area) => win.setBounds(area), first);
    await controller.dispose();
    await until(async () => contains(first, await geometry(main)), "returning controls to primary");
    await tilePair(second, "secondary");
    await secondView.waitForTimeout(2500);
    assert.deepEqual(await requests(), both, "repositioning settled views must not request volume data");
    await button(main, "Return to workspace").click();
    await button(main, title).waitFor();
    assert.equal((await state()).views.length, 0);
  }
  assert.equal(await hash(fixture), report.source);
  assert.deepEqual(report.errors, []);
  report.passed = true;
} catch (error) {
  report.error = String(error.stack ?? error);
  if (app) report.samples = await requests().catch(() => []);
  if (main) await main.screenshot({ path: path.join(root, "failure.png") }).catch(() => {});
  process.exitCode = 1;
} finally {
  try {
    await app?.close();
    await fs.writeFile(path.join(root, "report.json"), JSON.stringify(report, null, 2));
  } finally {
    await fs.rm(scratch, { recursive: true, force: true });
  }
  console.log(JSON.stringify({ root, passed: report.passed, calls: report.samples.length, error: report.error }));
}
