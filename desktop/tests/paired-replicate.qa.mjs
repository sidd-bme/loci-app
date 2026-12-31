/** Use scripts/qa/paired_replicate_fixture.py --multi-pair and pass oracle.json
 * followed by --check-export for the four-pair figure and independent replay. */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { promisify } from "node:util";
import fs from "node:fs/promises";
import path from "node:path";
import { _electron as electron } from "playwright";
import { fileMenuAction, selectWorkbenchTool, waitForSnapshot } from "./workbench-qa-helpers.mjs";

const { LOCI_PACKAGED_APP, LOCI_QA_OUTPUT_ROOT, LOCI_QA_SOURCE_COMMIT } = process.env;
const fixturePath = process.argv[2];
for (const p of [LOCI_PACKAGED_APP, LOCI_QA_OUTPUT_ROOT, fixturePath]) assert.ok(p && path.isAbsolute(p));
const oracle = JSON.parse(await fs.readFile(fixturePath, "utf8"));
const pairs = oracle.figure_pairs ?? [oracle];
const expectedMean = oracle.figure_pairs ? 3 : oracle.difference;
assert.ok(path.isAbsolute(oracle.study));
assert.match(LOCI_QA_SOURCE_COMMIT ?? "", /^[a-f0-9]{40}$/u);
const contents = path.join(LOCI_PACKAGED_APP, "Contents");
const identity = JSON.parse(await fs.readFile(path.join(contents, "Resources/loci-build-identity.json"), "utf8"));
assert.equal(identity.sourceDirty, false);
assert.equal(identity.sourceRevision, LOCI_QA_SOURCE_COMMIT);
await fs.mkdir(LOCI_QA_OUTPUT_ROOT, {recursive: true});
const output = await fs.mkdtemp(path.join(LOCI_QA_OUTPUT_ROOT, "paired-replicate-"));
const receipt = {identity, table_id: oracle.table_id, report_hash: oracle.report_hash, status: "running", errors: []};
const env = {...process.env};
delete env.PYTHONPATH;
delete env.ELECTRON_RUN_AS_NODE;
let app;
const name = "Authored QA pair";
const basis = "The engineering fixture explicitly declares the pairing.";
async function open(pass) {
  app = await electron.launch({executablePath: path.join(contents, "MacOS/Loci"),
    args: ["--user-data-dir=" + path.join(output, pass)], cwd: output, env});
  const page = await app.firstWindow();
  page.setDefaultTimeout(30_000);
  page.on("pageerror", e => receipt.errors.push(e.message));
  await app.evaluate(({dialog}, study) => {
    dialog.showOpenDialog = async (...args) => {
      if (args.at(-1)?.title !== "Open research study") throw new Error("Unexpected native dialog");
      return {canceled: false, filePaths: [study]};
    };
  }, oracle.study);
  await page.locator("main.image-first-empty, main.image-first-workbench").filter({visible: true}).waitFor();
  await fileMenuAction(page, "Open study");
  await waitForSnapshot(page, snapshot => snapshot?.results.some(r =>
    r.id === oracle.reference_field.result_id && r.revision_hash === oracle.reference_field.revision_hash), "authored paired fixture");
  await selectWorkbenchTool(page, "Study", "Cells");
  await page.getByRole("combobox", {name: "Saved cell table", exact: true}).selectOption(oracle.table_id);
  const panel = page.locator(`[data-cells-table-id="${oracle.table_id}"]`).getByRole("region", {name: "Paired replicate comparison"});
  await panel.getByRole("button", {name: "Paired conditions"}).click();
  return {page, panel};
}
try {
  const first = await open("create");
  const {panel} = first;
  await panel.getByRole("combobox", {name: "Reference condition", exact: true}).selectOption(oracle.reference_condition);
  await panel.getByRole("combobox", {name: "Comparison condition", exact: true}).selectOption(oracle.comparison_condition);
  for (const pair of pairs) {
    const mapping = panel.getByRole("combobox", {name: "Pair " + pair.reference_replicate, exact: true});
    assert.equal(await mapping.inputValue(), "");
    await mapping.selectOption(pair.comparison_replicate);
  }
  await panel.getByLabel("Comparison name").fill(name);
  await panel.getByLabel("Pairing rationale").fill(basis);
  await panel.getByRole("button", {name: "Preview comparison"}).click();
  const result = panel.getByRole("region", {name: "Comparison results"});
  await result.waitFor();
  const hash = await result.getAttribute("data-comparison-sha256");
  assert.match(hash, /^[a-f0-9]{64}$/u);
  assert.equal(Number(await result.locator("[data-mean-difference]").getAttribute("data-mean-difference")), expectedMean);
  assert.equal(await result.getByRole("button", {name: "Export paired figure…"}).count(), 0);
  await panel.getByRole("button", {name: "Save comparison"}).click();
  await first.page.waitForFunction(h => [...document.querySelectorAll("select")].some(s => s.value === h), hash);
  await app.close();
  app = undefined;
  const second = await open("reopen");
  await second.panel.getByRole("combobox", {name: "Saved comparisons", exact: true}).selectOption(hash);
  const reopened = second.panel.locator(`[data-comparison-sha256="${hash}"]`);
  await reopened.waitFor();
  assert.equal(await second.panel.getByLabel("Pairing rationale").inputValue(), basis);
  assert.equal(await second.panel.getByRole("combobox", {name: "Pair " + oracle.reference_replicate, exact: true}).inputValue(), oracle.comparison_replicate);
  const stored = await second.page.evaluate(binding => window.lociResearch.execute("experiment_observations_contrast_get", binding),
    {table_id: oracle.table_id, report_hash: oracle.report_hash, comparison_sha256: hash});
  assert.equal(stored.summary.complete_pairs, pairs.length);
  assert.equal(stored.summary.declared_pairs, pairs.length);
  assert.equal(stored.summary.mean_difference, expectedMean);
  assert.ok(stored.summary.unpaired_reference.length + stored.summary.unpaired_comparison.length > 0);
  const figure = reopened.getByRole("figure", {name: "Paired replicate differences"});
  const rows = figure.getByRole("radio");
  assert.equal(await rows.count(), pairs.length);
  for (const [i, pair] of pairs.entries()) {
    for (const key of ["reference_replicate", "comparison_replicate", "reference_mean", "comparison_mean", "difference"])
      assert.equal(stored.pairs[i][key], pair[key]);
  }
  if (oracle.figure_pairs) {
    const dots = await rows.locator("circle").evaluateAll(nodes => nodes.map(node => {
      const box = node.ownerSVGElement.getBoundingClientRect();
      const dot = node.getBoundingClientRect();
      if (dot.width < 6 || box.height > 64) throw new Error("Invalid paired mark size");
      return (dot.x + dot.width / 2 - box.x) / box.width;
    }));
    assert.equal(dots.length, 4);
    [0.44375, 0.44375, 0.95, 0.5].forEach((x, i) => assert.ok(Math.abs(x - dots[i]) < 0.005));
    await rows.nth(1).click();
    assert.equal(await rows.nth(1).isChecked(), true);
    await rows.nth(1).press("ArrowDown");
    assert.equal(await rows.nth(2).isChecked(), true);
    assert.deepEqual(await figure.locator("dd").allTextContents(), ["4", "20", "+16"]);
    await figure.screenshot({path: path.join(output, "pair-selected.png")});
    await rows.nth(2).press("Home");
    assert.equal(await rows.first().isChecked(), true);
  }
  if (process.argv.includes("--check-export")) {
    const table = path.join(output, "Cells");
    const companion = path.join(output, "comparison.json");
    const drawing = path.join(output, "pairs.svg");
    await app.evaluate(({dialog}, {table, companion, drawing}) => {
      dialog.showSaveDialog = async (...args) => {
        const title = args.at(-1)?.title;
        if (title === "Export cell table") return {canceled: false, filePath: table};
        if (title === "Export paired comparison") return {canceled: false, filePath: companion};
        if (title === "Export paired figure") return {canceled: false, filePath: drawing};
        throw new Error("Unexpected export dialog " + title);
      };
    }, {table, companion, drawing});
    await reopened.getByRole("button", {name: "Export paired figure…"}).click();
    await reopened.getByRole("status").filter({hasText: "Saved pairs.svg."}).waitFor();
    const svg = await fs.readFile(drawing, "utf8");
    const chart = await second.page.evaluate(xml => {
      const doc = new DOMParser().parseFromString(xml, "image/svg+xml");
      if (doc.querySelector("parsererror,script,image,foreignObject") || !doc.querySelector("text"))
        throw new Error("Expected editable SVG");
      return {metadata: JSON.parse(doc.querySelector("metadata").textContent),
        x: Array.from(doc.querySelectorAll("circle"), dot => Number(dot.getAttribute("cx")))};
    }, svg);
    assert.equal(chart.metadata.comparison_sha256, hash);
    assert.equal(chart.metadata.report_hash, oracle.report_hash);
    assert.equal(chart.metadata.mean_difference, expectedMean);
    assert.equal(chart.metadata.unit, stored.unit);
    assert.deepEqual(chart.x, oracle.figure_pairs ? [485.5, 485.5, 634, 502] : [370]);
    if (oracle.figure_pairs) assert.deepEqual(chart.metadata.pairs, oracle.figure_pairs);
    receipt.figure = {...chart, sha256: createHash("sha256").update(svg).digest("hex")};
    await reopened.getByRole("button", {name: "Export paired comparison…"}).click();
    await reopened.getByRole("status").filter({hasText: "Saved comparison.json."}).waitFor();
    const bytes = await fs.readFile(companion);
    assert.deepEqual(JSON.parse(bytes), stored);
    await second.page.getByRole("button", {name: "Export cell table…", exact: true}).click();
    await second.page.getByRole("status").filter({hasText: "Saved Cells."}).waitFor({timeout: 120_000});
    const receipts = {};
    for (const [binary, reader] of [[env.LOCI_QA_REFERENCE_PYTHON ?? "python3", "read_report.py"], ["Rscript", "read_report.R"]]) {
      const {stdout} = await promisify(execFile)(binary, [path.join(table, reader), table, companion, hash], {timeout: 60_000});
      const verified = JSON.parse(stdout);
      assert.equal(verified.report_hash, oracle.report_hash);
      assert.equal(verified.object_count, oracle.figure_pairs ? 15 : 8);
      for (const key of ["comparison_sha256", "unit", "design", "pairs", "summary"]) {
        assert.deepEqual(verified.comparison[key], stored[key]);
      }
      assert.equal(verified.comparison.summary.mean_difference, expectedMean);
      receipts[reader] = verified.comparison.summary;
    }
    receipt.export = {comparison_sha256: hash, file_sha256: createHash("sha256").update(bytes).digest("hex"), readers: receipts};
  }
  await reopened.locator("summary").filter({hasText: /^Fields \(/}).click();
  await second.page.screenshot({path: path.join(output, "reopened.png")});
  const target = oracle.reference_field;
  await reopened.locator(`[data-example-result="${target.result_id}"]`).click();
  await second.page.locator(`[data-located-source-id="${target.source_id}"][data-located-result-id="${target.result_id}"][data-located-revision-hash="${target.revision_hash}"][data-located-label="${target.label}"]`).filter({visible: true}).first().waitFor();
  Object.assign(receipt, {comparison: stored, located: target});
  assert.deepEqual(receipt.errors, []);
  receipt.status = "passed";
} catch (error) {
  receipt.status = "failed";
  receipt.errors.push(String(error));
  throw error;
} finally {
  await app?.close();
  await fs.writeFile(path.join(output, "receipt.json"), JSON.stringify(receipt, null, 2));
  console.log(output);
}
