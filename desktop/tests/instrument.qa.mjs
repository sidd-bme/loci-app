/** Loci Data Analysis, public samples only. Use the exact kelps-vs-urchins
 * and nanodRop exports documented in BUILDING.md. Originals stay untouched.
 * Only native pickers are replaced. Use an absent LOCI_QA_OUTPUT_ROOT outside Git.
 */
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { close, launch, plainFile, requiredPath, sha256, waitForSavedStudyCopy } from "./research-model-workbench.qa.mjs";
import { waitForSnapshot } from "./workbench-qa-helpers.mjs";
import { button, fitData, prepareInstrument } from "./instrument-qa-helpers.mjs";

const source = requiredPath("LOCI_QA_SPECTRA");
const hashes = {
  "summary.tsv": "81618fa2073a9028cd16f95809b0c69bec2c452666673d7ced84454a9ece6e4c",
  "spectra.tsv": "0c6e9a080b93cc5a9a30929494d5d70a814b0db86b5d696800d7d31c3cc07947",
  "condensed.csv": "5f3809568fe421f52ffbdfe004cf11fd5f66aa379974a0bf04c462710ba64a88",
  "example.tsv": "ce4092bfac2dd4cdaeeb94c5fd0320405b832e3c76162b7c4edfa2de218003e3",
};
const { build, output, cli, observe, capture, results, executablePath } = await prepareInstrument(source, hashes);
const field = requiredPath("LOCI_QA_AGENT_FIELD");
await plainFile(field, "BBBC039 A18");
const fieldHash = "c118bfba48188ad76d17c36135384f7658bf98c4399d97a037b3cd0623ce78ff";
assert.equal(await sha256(field), fieldHash);
await fs.copyFile(field, path.join(output, "A18.tif"), fs.constants.COPYFILE_EXCL);
const saved = path.join(output, "Spectra.loci-study"), zip = path.join(output, "comparison.zip");
let app, page, data;
const fit = (width, height) => fitData(app, data, width, height);
const item = name => button(data, name);
const record = (name, result) => { results[name] = result; console.log(results.stage, name, result); };
async function start(cold) {
  ({ app, page } = await launch(path.join(output, cold ? "cold" : "initial"), [], { executablePath }));
  observe(page);
  await app.evaluate(({ dialog, BrowserWindow, screen }, { output, cold, saved }) => {
    const area = screen.getPrimaryDisplay().workArea;
    BrowserWindow.getAllWindows()[0].setBounds({ x: area.x, y: area.y,
      width: Math.min(1240, area.width), height: Math.min(802, area.height) });
    const plan = cold
      ? [["Open research study", [saved]], ["Relink the original exports", ["summary.tsv", "example.tsv"]],
        ["Relink the original exports", ["moved.tsv", "summary.tsv"]],
        ["Verify exported readings", ["changed.zip"]], ["Verify exported readings", ["comparison.zip"]],
        ["Add microscopy or medical images", ["A18.tif"]]]
      : [["Open instrument data", ["spectra.tsv", "condensed.csv"]],
        ["Open instrument data", ["summary.tsv"]], ["Open instrument data", ["example.tsv"]],
        ["Open instrument data", ["summary.tsv", "spectra.tsv"]]];
    const pending = globalThis.__instrumentPlan = plan;
    let copied = false;
    dialog.showOpenDialog = async (...args) => {
      const options = args.at(-1), entry = pending.shift();
      if (!entry || entry[0] !== options.title) throw new Error("Unexpected open dialog: " + options.title);
      if (entry[1].length > 1 && !options.properties.includes("multiSelections")) throw new Error("No multi-select");
      return { canceled: false, filePaths: entry[1].map(leaf => leaf === saved ? saved : output + "/" + leaf) };
    };
    dialog.showSaveDialog = async (...args) => {
      if (!cold && !copied && args.at(-1).title === "Export readings 1 and 2") {
        if (args.at(-1).defaultPath !== "Readings 1 and 2.zip") throw new Error("Unidentified comparison");
        return { canceled: false, filePath: output + "/comparison.zip" };
      }
      if (cold || copied || args.at(-1).title !== "Save research study as") throw new Error("Unexpected Save As");
      copied = true;
      return { canceled: false, filePath: saved };
    };
  }, { output, saved, cold });
  if (cold) {
    await button(page, "Open study").click();
    await page.getByText("Readings 1 and 2", { exact: true }).waitFor();
    await button(page, "Open Data Analysis").waitFor();
  } else await capture(page, "01-welcome");
  const waiting = app.waitForEvent("window", { timeout: 30000 });
  await button(page, cold ? "Open Data Analysis" : "Open instrument data").click();
  data = await waiting;
  observe(data);
  await data.getByRole("main", { name: "Data Analysis" }).waitFor();
  assert.ok(await data.evaluate(() => !!window.lociInstrument && !window.lociResearch && !window.lociMolecular));
  assert.ok(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length === 2 &&
    BrowserWindow.getAllWindows().every(w => !w.isModal() && w.isEnabled())));
}

try {
  await start(false);
  results.stage = "ambiguous pair";
  await data.getByRole("alert").getByText(/including seconds/).waitFor();
  assert.equal(await page.evaluate(() => window.lociResearch.getSnapshot()), null);
  await capture(data, "02-mismatch");
  results.stage = "reported summary only";
  await item("Open data…").click();
  const report = data.getByRole("table", { name: "Reported readings" });
  await report.waitFor();
  assert.equal(await report.locator("tbody tr").count(), 21);
  assert.equal(await report.locator("tbody tr").first().locator("td").nth(2).textContent(), "2.584");
  assert.equal(await data.getByRole("slider").count(), 0);
  await report.getByRole("button", { name: /^Sample 2 / }).click();
  await data.getByText("Summary line 3", { exact: true }).waitFor();
  await capture(data, "03-summary");
  results.stage = "spectrum only";
  await item("Open data…").click();
  await data.getByText("24 readings, 1,321 points").waitFor();
  await item("260 nm").click();
  await capture(data, "04-standalone");
  results.stage = "paired";
  await item("Open data…").click();
  await data.getByText("21 readings, 261 points").waitFor();
  await fit(1250, 826);
  await data.getByRole("cell", { name: "2.673", exact: true }).waitFor();
  await data.getByRole("cell", { name: "2.7368", exact: true }).waitFor();
  await item("260 nm").click();
  await data.getByText("Spectrum line 95, column 2").waitFor();
  await data.getByLabel("Compare with").selectOption("1");
  await data.locator(".trace-compared").filter({ hasText: "Sample 2 0.050 (line 372)" }).waitFor();
  const difference = () => data.locator(".selected-difference").getByText("+0.002", { exact: true }).waitFor();
  await difference();
  await data.getByRole("region", { name: "Differences in range" }).getByText("261 paired").waitFor();
  const slider = data.getByRole("slider");
  await slider.press("ArrowRight");
  assert.equal(await slider.getAttribute("aria-valuenow"), "260.5");
  await slider.press("ArrowLeft");
  const cursors = await slider.locator(".trace-cursor").evaluateAll(lines => lines.map(line => line.getAttribute("x1")));
  assert.equal(cursors.length, 2);
  assert.equal(cursors[0], cursors[1]);
  await capture(data, "05-comparison");
  await item("Table").click();
  const selected = data.getByRole("table", { name: "Exact exported measurements" }).locator("tr[aria-current=true]");
  await selected.waitFor();
  assert.deepEqual(await selected.locator("td").allTextContents(), ["260", "0.052", "95", "0.050", "372", "+0.002"]);
  await capture(data, "06-table");
  await item("Spectrum").click();
  await item("Zoom in").click();
  await item("Zoom in").click();
  const bounds = await slider.evaluate(el => [el.getAttribute("aria-valuemin"), el.getAttribute("aria-valuemax")]);
  assert.ok(Number(bounds[0]) > 220 && Number(bounds[1]) < 350);
  record("window", bounds);
  await item("Source").click();
  await data.getByText("Wavelength calibration").click();
  await capture(data, "07-evidence");
  await item("Reading").click();
  await fit(860, 678);
  await capture(data, "08-compact");
  await fit(545, 530);
  await capture(data, "09-narrow");
  await fit(1180, 804);
  results.stage = "first study";
  await item("Keep in study").click();
  await item("Save study as…").waitFor();
  const opened = await waitForSnapshot(page, s => s?.project.counts?.instrument_runs === 1, "first data-only study");
  assert.equal(opened.sources.length, 0);
  assert.equal(opened.results.length, 0);
  await button(page, "Open Data Analysis").waitFor();
  await page.getByText("Readings 1 and 2", { exact: true }).waitFor();
  assert.ok(await button(page, "Show image list").isVisible());
  assert.ok(await button(page, "Show tools panel").isVisible());
  await capture(page, "10-study");
  results.stage = "export comparison";
  await fit(860, 678);
  await capture(data, "10a-saved");
  await fit(545, 530);
  await capture(data, "10b-saved-narrow");
  await fit(1180, 804);
  await item("Export…").click();
  await data.getByText(/Exported tables, SVG and PNG/).waitFor();
  const archive = await fs.readFile(zip);
  assert.ok(!archive.includes("Sample 1") && !archive.includes(output) && !archive.includes("spectra.tsv"));
  assert.ok(archive.includes("measurements.csv") && archive.includes("figure.svg") && archive.includes("figure.png"));
  assert.ok(archive.includes("trace_difference.csv") && archive.includes("1,2,260.0,0.052,0.050,0.002,measured,measured,95,372,2,1,1"));
  const pos = archive.indexOf(",0.052,10 mm");
  assert.ok(pos > 0);
  archive[pos + 5] = 51; // Alter a measured value. Leave the selection and file layout intact.
  await fs.writeFile(path.join(output, "changed.zip"), archive, { flag: "wx" });
  results.comparison = { sha256: await sha256(zip), bytes: archive.byteLength };
  const previous = await page.evaluate(() => window.lociResearch.sessionState());
  results.stage = "save a copy";
  await item("Save study as…").click();
  await waitForSavedStudyCopy(page, saved, previous);
  await item("Save a copy…").waitFor();
  await data.getByText("Spectrum line 95, column 2").waitFor();
  assert.equal(await app.evaluate(() => globalThis.__instrumentPlan.length), 0);
  await close(app); app = undefined;
  results.stage = "cold relink";
  await fs.rename(path.join(output, "spectra.tsv"), path.join(output, "moved.tsv"));
  await start(true);
  await item("Relink files…").waitFor();
  await capture(data, "11-missing");
  await item("Relink files…").click();
  await data.getByText(/has changed|match exactly|including seconds/).first().waitFor();
  assert.equal(await data.getByRole("slider").count(), 0);
  await item("Relink files…").click();
  await data.locator(".trace-compared").filter({ hasText: "Sample 2 0.050 (line 372)" }).waitFor();
  await difference();
  await data.getByText("Spectrum line 95, column 2").waitFor();
  assert.deepEqual(await data.getByRole("slider").evaluate(el =>
    [el.getAttribute("aria-valuemin"), el.getAttribute("aria-valuemax")]), bounds);
  await capture(data, "12-restored");
  results.stage = "replay an older comparison";
  await item("280 nm").click();
  assert.ok(await item("Export…").isDisabled());
  await item("Save view").click();
  await item("Reopen export…").click();
  await data.getByRole("alert").getByText(/could not be reproduced/).waitFor();
  assert.equal(await data.getByRole("slider").getAttribute("aria-valuenow"), "280");
  await item("Reopen export…").click();
  await data.getByText(/Reproduced the exported view/).waitFor();
  await difference();
  await data.getByText("Spectrum line 95, column 2").waitFor();
  await capture(data, "13-replayed");
  await item("Restore saved view").click();
  await data.getByText("View saved", { exact: true }).waitFor();
  assert.equal(await data.getByRole("slider").getAttribute("aria-valuenow"), "280");
  results.stage = "images and instruments in one study";
  await button(page, "Add images…").click();
  const mixed = await waitForSnapshot(page, s => s?.sources.length === 1, "image in instrument study");
  assert.equal(mixed.project.counts.instrument_runs, 1);
  assert.equal(mixed.results.length, 0);
  assert.equal(mixed.sources[0].sha256, fieldHash);
  await page.getByText("A18.tif", { exact: true }).first().waitFor();
  await page.waitForFunction(id => {
    const canvas = document.querySelector(`.image-viewport[data-viewer-source="${id}"][data-prepared="true"] > canvas`);
    if (!canvas?.width || !canvas.height) return false;
    const probe = Object.assign(document.createElement("canvas"), { width: 64, height: 64 });
    const ctx = probe.getContext("2d");
    ctx.drawImage(canvas, 0, 0, 64, 64);
    return new Set(ctx.getImageData(0, 0, 64, 64).data.filter((_, i) => i % 4 === 0)).size > 15;
  }, mixed.sources[0].id);
  await capture(page, "14-image");
  await button(page, "Open Data Analysis").click();
  assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 2);
  assert.equal(await data.getByRole("slider").getAttribute("aria-valuenow"), "280");
  assert.equal(await app.evaluate(() => globalThis.__instrumentPlan.length), 0);
  await close(app); app = undefined;
  results.stage = "independent frozen CLI";
  const { runs } = await cli("list", "--project", saved);
  assert.equal(runs.length, 1);
  assert.equal(runs[0].view.cursor, 120);
  assert.equal(runs[0].view.compare, 1);
  const parameters = ["--project", saved, "--run", runs[0].sha256, "--revision", String(runs[0].revision)];
  const verified = await cli("verify", ...parameters, "--input", zip, "--expect-archive", results.comparison.sha256);
  assert.equal(verified.receipt_matched, true);
  assert.equal(verified.matches_saved_view, false);
  assert.equal(verified.view.cursor, 80);
  assert.equal(verified.view.compare, 1);
  assert.equal(verified.archive_sha256, results.comparison.sha256);
  results.replay = verified;
  const viaCli = path.join(output, "pinned.zip");
  const revised = await cli("export", ...parameters, "--output", viaCli, "--expect-view", runs[0].view_sha256);
  assert.equal(revised.archive_sha256, await sha256(viaCli));
  assert.notEqual(revised.archive_sha256, verified.archive_sha256);
  results.pinned = revised;
  assert.equal(await sha256(field), fieldHash);
  assert.equal(await sha256(path.join(output, "A18.tif")), fieldHash);
  results.stage = "source identities";
  for (const [leaf, identity] of Object.entries(hashes)) {
    assert.equal(await sha256(path.join(source, leaf)), identity);
    assert.equal(await sha256(path.join(output, leaf === "spectra.tsv" ? "moved.tsv" : leaf)), identity);
  }
  assert.equal(results.remote, 0);
  assert.deepEqual(results.errors, []);
  results.stage = "complete"; results.status = "passed";
  console.log(JSON.stringify({ status: results.status, build: build.buildNumber, errors: results.errors }));
} catch (error) {
  if (data && !data.isClosed()) await capture(data, "failure").catch(() => {});
  if (page && !page.isClosed()) await capture(page, "main-failure").catch(() => {});
  console.error(results.stage, error);
  process.exitCode = 1;
} finally {
  await fs.writeFile(path.join(output, "receipt.json"), JSON.stringify(results, null, 2) + "\n");
  if (app) await close(app);
}
