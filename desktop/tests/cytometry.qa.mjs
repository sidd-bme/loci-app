/** Run against a staged, clean package with LOCI_PACKAGED_APP, LOCI_QA_SOURCE_COMMIT,
 * a new LOCI_QA_OUTPUT_ROOT outside Git, and LOCI_QA_CYTOMETRY pointing to the four
 * pinned local FCS files in docs/design/CYTOMETRY.md. Only file pickers are replaced.
 */
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { resolvePackagedAppLayout } from "../../scripts/packaged-qa-platform.mjs";
import { button, prepareInstrument } from "./instrument-qa-helpers.mjs";
import { close, launch, plainFile, requiredPath, run, sha256 } from "./research-model-workbench.qa.mjs";

const source = requiredPath("LOCI_QA_CYTOMETRY");
const cases = path.join(import.meta.dirname, "../../scripts/qa/cytometry_cases.json");
const { sha256: hashes, request, pair } = JSON.parse(await fs.readFile(cases, "utf8"));
const paths = Object.keys(hashes).map(name => path.join(source, name));
async function verifyInputs() {
  for (const file of paths) {
    await plainFile(file, path.basename(file));
    assert.equal(await sha256(file), hashes[path.basename(file)]);
  }
}
await verifyInputs();
// Use the originals read-only. No specimen or archive copies enter the receipt folder.
const { output, observe, capture, results, executablePath } = await prepareInstrument(source, {});
const { worker } = resolvePackagedAppLayout(requiredPath("LOCI_PACKAGED_APP"));
const csv = path.join(output, "paired.csv"), json = path.join(output, "paired.json");
Object.assign(results, { hashes, cases_sha256: await sha256(cases), script_sha256: await sha256(import.meta.filename) });
let app, page, data;
const item = name => button(data, name);
const field = name => data.getByLabel(name, { exact: true });
const idle = async () => {
  await data.locator('.cy-workspace[aria-busy="false"]').waitFor();
  assert.deepEqual(await data.getByRole("alert").allTextContents(), []);
};

async function start(cold) {
  ({ app, page } = await launch(path.join(output, cold ? "cold" : "initial"), [], { executablePath }));
  observe(page);
  await app.evaluate(({ dialog }, { paths, csv, json, cold }) => {
    const plan = globalThis.cytometryPlan = cold
      ? [["Open FCS", [paths[1]]], ["Open gating strategy", [json]]]
      : [["Open FCS", paths], ["Export cytometry CSV", csv], ["Export cytometry JSON", json]];
    function next(parent, options) {
      const step = plan.shift();
      if (!step || step[0] !== options.title || !parent.getTitle().startsWith("Cytometry"))
        throw new Error("Unexpected cytometry dialog");
      if (options.title === "Open FCS" && !options.properties.includes("multiSelections"))
        throw new Error("Native multi-select is missing");
      return step[1];
    }
    dialog.showOpenDialog = async (...args) => ({ canceled: false, filePaths: next(...args) });
    dialog.showSaveDialog = async (...args) => ({ canceled: false, filePath: next(...args) });
  }, { paths, csv, json, cold });
  const waiting = app.waitForEvent("window", { timeout: 30_000 });
  if (cold) {
    await app.evaluate(({ Menu }) => {
      const file = Menu.getApplicationMenu().items.find(item => item.label === "File");
      const open = file.submenu.items.find(item => item.label === "Open FCS…");
      open.click();
    });
  } else {
    await button(page, "Open FCS").click();
  }
  data = await waiting;
  observe(data);
  await data.getByRole("main", { name: "Cytometry" }).waitFor();
  assert.ok(await data.evaluate(() => !!window.lociCytometry && !window.lociResearch && !window.lociMolecular &&
    !window.lociInstrument && !window.loci && !window.require && !window.process));
  assert.ok(await page.evaluate(() => !window.lociCytometry && !!window.lociResearch));
  assert.ok(await app.evaluate(({ BrowserWindow, screen }) => {
    const windows = BrowserWindow.getAllWindows();
    return windows.length === 2 && windows.every(w => !w.isModal() && w.isEnabled() &&
      (!process.env.LOCI_QA_SECONDARY_DISPLAY || screen.getDisplayMatching(w.getBounds()).id !== screen.getPrimaryDisplay().id));
  }));
  await field("Density plot").waitFor();
  await idle();
  assert.equal(await item(cold ? "sample007.fcs" : "sample006.fcs").getAttribute("aria-pressed"), "true");
}
async function finish() {
  await data.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.deepEqual(await app.evaluate(() => globalThis.cytometryPlan), []);
  await close(app);
  app = undefined;
}
async function select(label, value) {
  await data.getByRole("combobox", { name: label, exact: true }).selectOption(value);
  await idle();
}
async function plotted(count, histogram = false) {
  await idle();
  const plot = field(histogram ? "Histogram plot" : "Density plot");
  await plot.waitFor();
  assert.ok((await plot.getAttribute("aria-description")).includes(", " + count + " events."));
}
async function gate(index) {
  const g = request.gates[index], polygon = g.kind === "polygon";
  await item(polygon ? "Polygon" : g.axes.length === 1 ? "Range" : "Rectangle").click();
  for (const [row, values] of (g.vertices ?? g.bounds).entries()) {
    for (const [col, value] of values.entries()) {
      const label = polygon ? (col ? "Y " : "X ") + (row + 1) : (row ? "Y " : "X ") + (col ? "maximum" : "minimum");
      await field(label).fill(String(value));
    }
  }
  await item("Add gate").click();
  await item(g.id).waitFor();
  await plotted(pair["sample006.fcs"].counts[index + 1], g.axes.length === 1);
}

async function checkExport() {
  const doc = JSON.parse(await fs.readFile(json, "utf8"));
  const lines = (await fs.readFile(csv, "utf8")).trimEnd().split("\n");
  assert.equal(doc.schema, "loci.cytometry-export/v1");
  assert.deepEqual(doc.request, request);
  assert.equal(doc.samples.length, 2);
  assert.equal(lines.length, 65);
  assert.ok(lines.shift().startsWith("sample_sha256,panel_sha256,"));
  assert.doesNotMatch(JSON.stringify(doc) + lines.join(""), /\.fcs|"(path|token|filename)"/i);
  for (const [index, result] of doc.samples.entries()) {
    const name = path.basename(paths[index]);
    assert.equal(result.sha256, hashes[name]);
    assert.deepEqual(result.request, request);
    assert.ok(result.channels.every(c => c.bits === 24));
    assert.deepEqual(result.populations.map(p => p.count), pair[name].counts);
    assert.deepEqual(result.populations.slice(1).map(p => p.membership_sha256), pair[name].membership);
    for (const p of result.populations) {
      for (const [i, stat] of p.statistics.entries()) {
        const row = lines.shift().split(",");
        assert.deepEqual(row.slice(0, 5), [result.sha256, result.panel_sha256, "recorded", p.id, p.parent ?? ""]);
        assert.equal(Number(row[5]), p.count);
        assert.equal(Number(row[6]), p.percent_total);
        assert.equal(row[7] === "" ? null : Number(row[7]), p.percent_parent);
        assert.deepEqual(row.slice(8, 12), [p.membership_sha256, stat.channel, String(i + 1), result.channels[i].unit]);
        assert.deepEqual(row.slice(12).map(s => s === "" ? null : Number(s)), [stat.mean, stat.median]);
      }
    }
    const { stdout } = await run(worker, ["--loci", "--json", "cytometry", paths[index], "--sha256", result.sha256,
      "--strategy", json], { timeout: 60_000, maxBuffer: 2 * 1024 * 1024 });
    const { result_sha256, ...cli } = JSON.parse(stdout);
    assert.match(result_sha256, /^[0-9a-f]{64}$/);
    assert.deepEqual(cli, result);
  }
  results.exports = { json_sha256: await sha256(json), csv_sha256: await sha256(csv), pair };
}

try {
  await start(false);
  results.stage = "active sample and incompatible panels";
  await plotted(32224);
  await button(page, "Open FCS").click();
  assert.equal(app.windows().length, 2);
  assert.ok(await field("Include dpbs.fcs").isDisabled());
  assert.ok(await field("Include data2.fcs").isDisabled());
  await item("dpbs.fcs").click();
  await plotted(5944);
  await item("data2.fcs").click();
  await select("Compensation", "embedded");
  await select("X scale", "logicle");
  await plotted(10000);
  await capture(data, "01-compensated");
  results.stage = "three nested gates";
  await item("sample006.fcs").click();
  await gate(0);
  await select("X channel", request.gates[1].axes[0].channel);
  await select("Y channel", request.gates[1].axes[1].channel);
  await gate(1);
  await capture(data, "02-polygon");
  await item("Histogram").click();
  await idle();
  await gate(2);
  results.stage = "matching samples and exports";
  await item("Apply to matching samples").click();
  const table = data.getByRole("table", { name: "Sample comparison" });
  await table.waitFor();
  assert.equal(await table.locator("tbody tr").count(), 2);
  await item("sample007.fcs").click();
  await plotted(8679, true);
  const comparison = data.getByRole("figure", { name: "Paired histograms" });
  const activePlot = comparison.getByRole("img", { name: "Histogram plot", exact: true });
  await data.mouse.move(4, 4);
  await activePlot.press("Home");
  for (let i = 0; i < 22; i++) await activePlot.press("ArrowRight");
  const readouts = comparison.locator(".cy-readout");
  assert.deepEqual(await readouts.allTextContents(), [
    "sample006.fcs X [292.171875, 304.875) 1,329 events 1.232% per X unit",
    "sample007.fcs X [290.8125, 304.03125) 1,566 events 1.365% per X unit",
  ]);
  await capture(data, "03-comparison");
  await activePlot.press("End");
  assert.deepEqual(await readouts.allTextContents(), [
    "sample006.fcs Outside sample range",
    "sample007.fcs X [832.78125, 846] 0 events 0% per X unit",
  ]);
  await activePlot.press("Escape");
  assert.equal(await readouts.count(), 0);
  for (const format of ["CSV", "JSON"]) {
    await item("Export " + format + "…").click();
    await data.getByText("Exported " + format + " for 2 samples.", { exact: true }).waitFor();
  }
  await finish();
  results.stage = "exact exported JSON, CSV and packaged CLI replay";
  await checkExport();
  results.stage = "cold reopen from native File menu";
  await start(true);
  await item("Open gates…").click();
  await item("g3").waitFor();
  await plotted(8679, true);
  assert.equal(await item("g3").getAttribute("aria-pressed"), "true");
  await page.evaluate(() => localStorage.setItem("loci.preferences.v1", JSON.stringify({ theme: "paper", textSize: "large" })));
  await data.waitForFunction(() => document.documentElement.dataset.theme === "paper" &&
    document.documentElement.dataset.textSize === "large");
  await capture(data, "04-reopened");
  await finish();
  await verifyInputs();
  assert.deepEqual(results.errors, []);
  assert.equal(results.remote, 0);
  results.status = results.stage = "passed";
  console.log(results.status, results.exports);
} catch (error) {
  results.status = "failed";
  if (data && !data.isClosed()) await capture(data, "failure").catch(() => {});
  console.error(results.stage, error);
  process.exitCode = 1;
} finally {
  await fs.writeFile(path.join(output, "receipt.json"), JSON.stringify(results, null, 2) + "\n", { flag: "wx" });
  if (app) {
    // A failed run may have an unsaved draft in its disposable profile.
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(w => w.getTitle().startsWith("Cytometry"))?.destroy());
    await close(app);
  }
}
