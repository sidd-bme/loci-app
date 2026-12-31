/** Full instrument window journey using the pinned public FlopR calibration plate.
 * Only native file dialogs are substituted. Follow with plate_assay_readback.py. */
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { close, launch, requiredPath, sha256, waitForSavedStudyCopy } from "./research-model-workbench.qa.mjs";
import { waitForSnapshot } from "./workbench-qa-helpers.mjs";
import { button, fitData, prepareInstrument } from "./instrument-qa-helpers.mjs";

const raw = "191219_calibration_membrane.csv", layout = "calibration_plate_layout.csv";
const source = requiredPath("LOCI_QA_SPARK");
const hashes = {
  [raw]: "8c512d2b5ad1f4f6bdd7d2d50a0ca4ef55a8d635f7625bff941a57dcb7d0222f",
  "191219_calibration_membrane_parsed.csv": "f1907e0dc4956acd0693abe7a837002d93b29c63a707025c6e952d0a455900bb",
  [layout]: "737a53c80b75f03dac3fc6fdae39217eb8b65970399d5b3c4cb42888c56ffdab",
};
const { output, cli, observe, capture, results, executablePath } = await prepareInstrument(source, hashes);
const dest = file => path.join(output, file);
const study = dest("Assay.loci-study");
let app, page, data;
const item = label => button(data, label);
const field = name => ["Role", "Background", "Linear fit", "Plate signal"].includes(name)
  ? data.getByRole("combobox", { name, exact: true }) : data.getByLabel(name, { exact: true });
const idle = async () => {
  await data.locator('.instrument[aria-busy="false"]').waitFor();
  assert.equal(await data.locator(".instrument-issue").count(), 0);
};
const click = async label => { await item(label).click(); await idle(); };
const choose = async (name, value) => { await field(name).selectOption(value); await idle(); };
const well = i => data.locator('[data-slot="' + i + '"]');
// The engine updates the controlled checkbox after recomputing the fit.
const exclude = async label => {
  const checkbox = field("Keep " + label);
  assert.ok(await checkbox.isChecked());
  await checkbox.click();
  await idle();
  assert.equal(await checkbox.isChecked(), false);
};
const saved = async () => (await cli("list", "--project", study)).runs[0];

async function start(cold) {
  ({ app, page } = await launch(dest(cold ? "cold" : "initial"), [], { executablePath }));
  observe(page);
  await app.evaluate(({ dialog }, { output, study, raw, cold }) => {
    const plan = globalThis.assayPlan = cold ? [
      ["Open research study", study], ["Export plate signal 5", output + "/weighted.zip"],
      ["Export plate signal 6", output + "/gain70.zip"], ["Verify exported readings", output + "/gain60.zip"],
    ] : [
      ["Open instrument data", output + "/" + raw], ["Save research study as", study],
      ["Export plate signal 5", output + "/gain60.zip"],
    ];
    function take(args) {
      const next = plan.shift(), opts = args.at(-1);
      if (!next || next[0] !== opts.title) throw new Error("Unexpected dialog " + opts.title);
      if (opts.title.startsWith("Export") && !opts.message.includes("assigned assay codes"))
        throw new Error("Missing disclosure of assigned codes.");
      return next[1];
    }
    dialog.showOpenDialog = async (...args) => ({ canceled: false, filePaths: [take(args)] });
    dialog.showSaveDialog = async (...args) => ({ canceled: false, filePath: take(args) });
  }, { output, study, raw, cold });
  if (cold) {
    await button(page, "Open study").click();
    await button(page, "Open Data Analysis").waitFor();
  }
  [data] = await Promise.all([app.waitForEvent("window"), button(page, cold ? "Open Data Analysis" : "Open instrument data").click()]);
  observe(data);
  await well(0).waitFor();
  await idle();
  await fitData(app, data, 1180, 805);
}

async function finish() {
  assert.deepEqual(await app.evaluate(() => globalThis.assayPlan), []);
  await close(app);
  app = null;
}

async function checkExport(scenario) {
  await click("Export plate…");
  await data.getByText(/Exported all wells, assigned codes/).waitFor();
  const run = await saved(), archive = dest(scenario + ".zip"), copy = dest(scenario + "-cli.zip");
  const args = ["--project", study, "--run", run.sha256, "--revision", String(run.revision)];
  const receipt = await cli("verify", ...args, "--input", archive, "--expect-archive", await sha256(archive));
  assert.ok(receipt.receipt_matched && receipt.matches_saved_view);
  await cli("export", ...args, "--output", copy, "--expect-view", run.view_sha256);
  assert.equal(await sha256(archive), await sha256(copy));
  const result = (await cli("read", ...args)).plate.assay;
  assert.equal(result.rows.length, 48);
  assert.equal(result.standards, { gain60: 33, weighted: 31, gain70: 29 }[scenario]);
  assert.equal(result.signal, scenario === "gain70" ? 6 : 5);
  assert.equal(result.blank_mean, scenario === "gain70" ? 19.75 : 6.75);
  assert.equal(await data.locator(".assay-point").count(), result.standards);
  const levels = await data.locator(".assay-curve svg").evaluate(svg => {
    const { x, width } = svg.viewBox.baseVal;
    return [...svg.querySelectorAll('g > text[text-anchor="middle"]')].map(node => {
      const box = node.getBBox();
      return { text: node.textContent, left: box.x - x, right: x + width - box.x - box.width };
    });
  });
  assert.equal(levels.length, 5);
  assert.ok(levels.every(({ left, right }) => left >= 0 && right >= 0), "Every calibration tick must fit inside the plot");
  assert.equal(Number(levels.at(-1).text), Number(result.fit.high.toPrecision(4)));
  assert.equal(await data.locator(".assay-table tbody tr").count(), result.rows.length);
  for (const row of result.rows) {
    const cells = await item("Inspect " + row.well).locator("xpath=ancestor::tr").locator("td").evaluateAll(nodes =>
      nodes.map(n => n.getAttribute("title") ?? n.textContent));
    assert.equal(cells[1], row.name);
    assert.equal(cells[4], row.raw);
    assert.equal(cells[6], row.status);
    assert.equal(cells[7], row.estimate === null ? "—" : String(row.estimate));
    assert.equal(cells[8], row.residual === null ? "—" : String(row.residual));
  }
  results.exports[scenario] = receipt;
}

try {
  results.driver = await sha256(import.meta.filename);
  results.exports = {};
  results.stage = "Map the authors' three standard series, controls and four PBS blanks";
  await start(false);
  await choose("Plate signal", "5");
  await click("Assay");
  await click("Paste layout");
  const assignments = (await fs.readFile(dest(layout), "utf8")).trimEnd().split(/\r?\n/).slice(1)
    .map(line => line.split(",")).filter(r => r[0] === "fluorescein")
    .map(([, , , level, replica, well]) => level === "0" ? [well,"blank","PBS","","0"] :
      [well, replica === "4" ? "control" : "standard","Fluorescein",level,"0"]);
  assert.equal(assignments.length, 48);
  await field("Layout rows").fill(assignments.map(r => r.join("\t")).join("\n"));
  await click("Apply layout");
  await choose("Background", "mean");
  assert.equal(await data.locator("[data-assigned=blank]").count(), 4);
  await capture(data, "01-map");
  await click("Results");
  await click("Inspect D10");
  await data.getByText("control · below range", { exact: true }).waitFor();
  await capture(data, "02-controls");
  await click("Keep in study");
  await waitForSnapshot(page, s => s?.project.counts?.instrument_runs === 1, "assay study");
  const previous = await page.evaluate(() => window.lociResearch.sessionState());
  await item("Save study as…").click();
  await waitForSavedStudyCopy(page, study, previous);
  await item("Save a copy…").waitFor();
  await click("Results");
  await checkExport("gain60");
  await finish();

  results.stage = "Cold reopen, group two blind wells and change the weighting";
  await start(true);
  assert.equal(await field("Background").inputValue(), "mean");
  assert.equal(await data.locator("[data-assigned=standard]").count(), 33);
  await well(27).click(); await idle();
  await well(39).click({ modifiers: ["Shift"] }); await idle();
  await choose("Role", "specimen");
  await field("Specimen code").fill("Check 4");
  await click("Update assignment");
  assert.equal(await data.locator("[data-assigned=specimen]").count(), 2);
  await click("Results");
  await exclude("B1");
  await choose("Linear fit", "level");
  await data.locator(".assay-specimens summary").click();
  await data.getByRole("table", { name: "Specimen comparison" }).getByText("Check 4").waitFor();
  await fitData(app, data, 885, 698);
  await capture(data, "03-weighted");
  await fitData(app, data, 1180, 805);
  await click("Save view");
  await checkExport("weighted");

  results.stage = "Change gain, withhold the incomplete fit, then exclude overflows explicitly";
  await choose("Plate signal", "6");
  assert.equal(await field("Plate signal").inputValue(), "5");
  await click("Recalculate");
  await data.locator(".plate-assay [role=status]").filter({ hasText: /Check missing or overflow standards/ }).waitFor();
  assert.equal(await data.locator(".assay-point").count(), 0);
  await capture(data, "04-overflow");
  await exclude("A1");
  await exclude("C1");
  await click("Save view");
  await checkExport("gain70");
  await capture(data, "05-recalculated");
  results.stage = "Replay the earlier ZIP without changing the current view";
  const after = await saved();
  await click("Reopen export…");
  await data.getByText(/Reproduced the exported view/).waitFor();
  assert.equal(await field("Plate signal").inputValue(), "5");
  await click("Results");
  assert.equal(await data.locator(".assay-point").count(), 33);
  await capture(data, "06-replay");
  await click("Restore saved view");
  assert.equal(await field("Plate signal").inputValue(), "6");
  assert.deepEqual(await saved(), after);
  if (process.env.LOCI_QA_ASSAY_ACCESS === "1") {
    results.stage = "Grant only the saved assay, inspect pages and revoke access";
    const { checkAssayAccess } = await import("./plate-assay-access.qa.mjs");
    results.access = await checkAssayAccess({ app, page, data, output, study, saved: after, cli, click, capture });
  }
  if (process.env.LOCI_QA_ASSAY_IMAGES === "1") {
    results.stage = "Locate simulated microscopy assignments for two specimen wells sharing a code";
    const { checkAssayImages } = await import("./plate-assay-images.qa.mjs");
    results.imagesByWell = await checkAssayImages({ app, page, data, capture, click, idle });
  }
  await finish();
  for (const [name, hash] of Object.entries(hashes)) {
    assert.equal(await sha256(path.join(source, name)), hash);
    assert.equal(await sha256(dest(name)), hash);
  }
  assert.deepEqual(results.errors, []);
  assert.equal(results.remote, 0);
  results.status = results.stage = "passed";
  console.log("Endpoint assay", results.status);
} catch (error) {
  if (page && !page.isClosed()) await capture(page, "workbench-failure").catch(() => {});
  if (data && !data.isClosed()) await capture(data, "failure").catch(() => {});
  console.error(results.stage, error);
  process.exitCode = 1;
} finally {
  await fs.writeFile(dest("receipt.json"), JSON.stringify(results, null, 2) + "\n");
  if (app) await close(app);
}
