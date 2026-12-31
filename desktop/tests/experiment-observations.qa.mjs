/** Packaged Mac Cells journey using two pinned BBBC039 training images.
 * Run from the repository root with LOCI_PACKAGED_APP, LOCI_QA_SOURCE_COMMIT,
 * LOCI_QA_OUTPUT_ROOT and LOCI_QA_BBBC039_TRAINING. Set LOCI_QA_REFERENCE_PYTHON
 * to use a separate reference interpreter. Pass --prepare-only to run the packaged CLI and
 * independent oracle without launching Electron. The full journey checks named range
 * membership against the original independently measured means. Use --check-export
 * to export both saved tables and verify each package with Python and R/jsonlite.
 * Add --check-gallery to verify the five rendered crops and owned pixels against the original TIFFs.
 * Add --check-indexed-portable to roundtrip one indexed BBBC039 crop through the packaged CLI.
 * Add --check-assistant to qualify native grant selection and generated Codex MCP stdio
 * after cold reopen. Use --check-table-only instead to issue just one v10 grant.
 * LOCI_QA_MCP_PYTHON defaults to the reference interpreter.
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, promises as fs } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { fileMenuAction, selectResultSection, selectWorkbenchTool, waitForSnapshot } from "./workbench-qa-helpers.mjs";

const exec = promisify(execFile);
const repo = path.resolve(import.meta.dirname, "../..");
const { env } = process;
const prepareOnly = process.argv.slice(2).includes("--prepare-only");
const tableOnly = process.argv.includes("--check-table-only");
const studyGrant = process.argv.includes("--check-assistant");
assert.ok(!(tableOnly && studyGrant), "Choose a single assistant grant journey");
assert.ok(!(prepareOnly && (tableOnly || studyGrant)), "Assistant grants require the desktop journey");
const commit = env.LOCI_QA_SOURCE_COMMIT;
const python = env.LOCI_QA_REFERENCE_PYTHON ?? path.join(repo, "engine/.venv/bin/python");
const training = env.LOCI_QA_BBBC039_TRAINING;
assert.equal(process.platform, "darwin", "This driver targets a packaged Mac app");
assert.match(commit ?? "", /^[a-f0-9]{40}$/u, "Set LOCI_QA_SOURCE_COMMIT to the full build revision");
for (const value of [env.LOCI_PACKAGED_APP, env.LOCI_QA_OUTPUT_ROOT, python, training]) {
  assert.ok(value && path.isAbsolute(value), "App, output, Python and input paths must be absolute");
}

const contents = path.join(await fs.realpath(env.LOCI_PACKAGED_APP), "Contents");
const executable = path.join(contents, "MacOS/Loci");
const cliPath = path.join(contents, "Resources/bin/loci");
const oracleScript = path.join(repo, "scripts/qa/experiment_observations_oracle.py");
await fs.mkdir(env.LOCI_QA_OUTPUT_ROOT, { recursive: true });
const output = await fs.mkdtemp(path.join(env.LOCI_QA_OUTPUT_ROOT, "experiment-observations-"));
const study = path.join(output, "BBBC039 QA.loci-study");
const commandEnv = { ...env, LOCI_MODEL_HOME: path.join(output, "models") };
delete commandEnv.PYTHONPATH;
delete commandEnv.ELECTRON_RUN_AS_NODE;
const processOptions = { cwd: output, env: commandEnv, maxBuffer: 8 * 1024 ** 2, timeout: 120_000 };
const engineeringPlate = process.argv.includes("--check-plate") ? "QA plate A" : null;
const report = {
  schema: "loci.experiment-observations-packaged-qa/v1",
  status: "running", started_at: new Date().toISOString(), output, build_commit: commit,
  scope: "Engineering QA with public training images and scripted software review. Experimental conditions and replicate assignments are unknown.",
  checks: [], screenshots: {}, renderer_errors: [], network_requests: [],
};
let app, page, launchCount = 0;
const declaration = {
  channel: "BBBC039 published single DNA channel (index 0)",
  context: "Two pinned BBBC039 v1 training fields. Same native uint16 plane selection and crop; no intensity transformations.",
  rationale: "The same authored Components recipe tests engineering consistency of raw-channel means. Treatment and biological replicate identities are unknown.",
};

async function sha(file) {
  const hash = createHash("sha256");
  for await (const bytes of createReadStream(file)) hash.update(bytes);
  return hash.digest("hex");
}
async function save(name, value) {
  const file = path.join(output, name);
  await fs.writeFile(file, JSON.stringify(value, null, 2) + "\n", { flag: "wx" });
  return file;
}
async function saveEvidence(name, value) {
  const file = await save(name, value);
  report.hashes[name] = await sha(file);
  return file;
}
const json = async (binary, args) => JSON.parse((await exec(binary, args, processOptions)).stdout);
const cli = (command, ...args) => json(cliPath, [command, "--project", study, ...args, "--json"]);
const runOracle = (...args) => json(python, [oracleScript, training, ...args]);
const cliOperation = (operation, request) => cli("execute", operation, "--request", JSON.stringify(request));

async function prepareStudy(prediction) {
  const sources = prediction.fields.map(field => path.join(training, field.name));
  await cli("create", "--title", prediction.study_label);
  const imported = await cli("import", ...sources);
  const bindings = [];
  for (const field of prediction.fields) {
    const source = imported.sources.find(candidate => candidate.name === field.name);
    assert.equal(source.sha256, field.source_sha256);
    const request = { source_id: source.id, selection: prediction.selection, recipe: prediction.recipe };
    const requestFile = await saveEvidence(`recipe-${field.well}.json`, request);
    const { result, job } = await cli("submit", "--operation", "run_recipe", "--request", "@" + requestFile,
      "--request-key", "bbbc039-observations-" + field.well, "--run");
    assert.equal(job.state, "succeeded");
    assert.equal(result.source_id, source.id);
    assert.equal(result.object_count, field.rows.length);
    await cli("review", "--result", result.id, "--revision", result.revision_hash, "--disposition", "reviewed");
    bindings.push({
      name: field.name, source_id: source.id, source_sha256: source.sha256,
      result_id: result.id, revision_hash: result.revision_hash,
    });
  }
  const csv = ["source_id,study,sample,condition,biological_replicate,plate,well",
    ...prediction.fields.map((field, index) =>
      [bindings[index].source_id, prediction.study_label, field.sample, prediction.condition, "", engineeringPlate, field.well].join(","))].join("\n");
  const preview = await cliOperation("sample_sheet_preview", { csv_text: csv });
  const requestFile = await saveEvidence("sample-sheet-apply.json", { preview });
  await cli("execute", "sample_sheet_apply", "--request", "@" + requestFile);
  return bindings;
}

async function verifyArtifacts(bindings, tag) {
  const bindingsPath = await saveEvidence("bindings-" + tag + ".json", bindings);
  const verified = await runOracle("--study", study, "--bindings", bindingsPath);
  await saveEvidence("oracle-" + tag + ".json", verified);
  return verified;
}

const cells = () => page.getByRole("region", { name: "Study cells", exact: true });
const saved = () => cells().getByRole("region", { name: "Saved cell table", exact: true });
const plotSection = () => saved().getByRole("region", { name: "Cell distribution and condition summary", exact: true });
const populations = () => saved().getByRole("region", { name: "Cell populations", exact: true });
const populationMembers = () => populations().getByRole("region", { name: "Saved population members", exact: true });
const populationPicker = () => populations().getByRole("combobox", { name: "Saved population", exact: true });
const populationOperation = (name, request) => operation("experiment_observations_population_" + name, request);
const paging = () => saved().getByRole("navigation", { name: "Cell table pagination", exact: true });
const tableRows = () => saved().locator("tr[data-cell-row-key]");
const cellRow = (field, label) => tableRows().and(page.locator(
  `[data-source-id="${field.source_id}"][data-result-id="${field.result_id}"][data-revision-hash="${field.revision_hash}"][data-label="${label}"]`,
));
const button = (region, name) => region.getByRole("button", { name, exact: true });
const operation = (operationName, request) => page.evaluate(
  ({ operationName, request }) => window.lociResearch.execute(operationName, request),
  { operationName, request },
);

async function shot(name) {
  const target = path.join(output, name + ".png");
  await page.screenshot({ path: target });
  report.screenshots[path.basename(target)] = await sha(target);
}

async function openStudy(electron, fields) {
  const profile = path.join(output, "profile-" + ++launchCount);
  app = await electron.launch({
    executablePath: executable, args: ["--user-data-dir=" + profile], env: commandEnv,
    cwd: output, timeout: 120_000,
  });
  page = await app.firstWindow();
  page.setDefaultTimeout(30_000);
  page.on("pageerror", error => report.renderer_errors.push(error.message));
  page.on("request", request => { if (/^https?:/u.test(request.url())) report.network_requests.push(request.url()); });
  const bounds = await app.evaluate(({ BrowserWindow, dialog, screen }, studyPath) => {
    const win = BrowserWindow.getAllWindows()[0];
    const { x, y, width, height } = screen.getPrimaryDisplay().workArea;
    win.setBounds({ x, y, width: Math.min(1280, width), height: Math.min(820, height) });
    win.show();
    dialog.showOpenDialog = async (...args) => {
      const title = args.at(-1)?.title;
      if (title !== "Open research study") throw new Error("Unexpected open dialog: " + title);
      return { canceled: false, filePaths: [studyPath] };
    };
    return win.getContentBounds();
  }, study);
  report.window_bounds ??= [];
  report.window_bounds.push(bounds);
  await page.locator("main.image-first-empty, main.image-first-workbench").filter({ visible: true }).waitFor();
  await fileMenuAction(page, "Open study");
  await waitForSnapshot(page, snapshot => fields.every(field =>
    snapshot?.sources.some(source => source.id === field.source_id && source.sha256 === field.source_sha256) &&
    snapshot.results.some(result => result.id === field.result_id && result.revision_hash === field.revision_hash &&
      result.review?.disposition === "reviewed")), "exact reviewed fields");
  await selectWorkbenchTool(page, "Study", "Cells");
  await cells().waitFor({ state: "visible" });
}

async function closeApp() {
  if (!app) return;
  const closing = app;
  app = undefined;
  await closing.close();
  page = undefined;
}

async function createTable(fields) {
  const builder = cells().getByRole("group", { name: "Build cell table", exact: true });
  if (!(await builder.isVisible())) await button(cells(), "New cell table").click();
  // The builder retains controls between snapshots. Set both selections
  // explicitly instead of relying on the retained values or default revision.
  for (const field of fields) {
    await cells().getByLabel("Include field: " + field.name, { exact: true }).check();
    const revision = cells().getByRole("combobox", { name: "Result revision for " + field.name, exact: true });
    if (await revision.count()) await revision.selectOption(field.result_id + ":" + field.revision_hash);
  }
  await cells().getByRole("combobox", { name: "Cell feature compartment", exact: true }).selectOption("object");
  for (const field of fields) {
    const feature = "intensity:" + Buffer.from(field.channel, "utf8").toString("hex") + ":mean";
    await cells().getByRole("combobox", { name: "Stored channel feature for " + field.name, exact: true }).selectOption(feature);
  }
  for (const [label, value] of [
    ["Cells shared channel declaration", declaration.channel],
    ["Cells acquisition context", declaration.context],
    ["Cells comparability rationale", declaration.rationale],
  ]) await cells().getByRole("textbox", { name: label, exact: true }).fill(value);
  const previous = await cells().getAttribute("data-cells-active-table-id");
  await button(cells(), "Create cell table").click();
  await page.waitForFunction(before => {
    const current = document.querySelector(".study-cells")?.getAttribute("data-cells-active-table-id");
    return current && current !== before;
  }, previous);
  return saved().getAttribute("data-cells-table-id");
}

async function inspectTable(tableId, fields, prediction) {
  const result = await operation("experiment_observations_get", { table_id: tableId, offset: 0, limit: 200 });
  assert.equal(result.table_id, tableId);
  assert.equal(result.total, fields.reduce((total, f) => total + f.rows.length, 0));
  assert.equal(result.rows.length, result.total);
  assert.equal(result.bindings.length, fields.length);
  assert.equal(result.features.length, fields.length);
  assert.equal(new Set(result.features.map(feature => feature.id)).size, fields.length);
  for (const field of fields) {
    const binding = result.bindings.find(candidate => candidate.result_id === field.result_id);
    assert.equal(binding.revision_hash, field.revision_hash);
    assert.equal(binding.source_id, field.source_id);
    assert.equal(binding.source_sha256, field.source_sha256);
    assert.equal(binding.review.disposition, "reviewed");
    assert.deepEqual(binding.sample_document.data, {
      study: prediction.study_label, sample: field.sample, condition: prediction.condition,
      biological_replicate: null, plate: engineeringPlate, well: field.well,
    });
    assert.equal(binding.geometry.axes, "YX");
    for (const [k, v] of Object.entries(prediction.selection)) assert.equal(binding.selection[k], v);
    assert.deepEqual(binding.shape, [prediction.selection.height, prediction.selection.width]);
    const feature = result.features.find(candidate => candidate.id === binding.feature_id);
    assert.equal(feature.source_id, field.source_id);
    assert.equal(feature.channel_index, 0);
    assert.equal(feature.compartment, "object");
    assert.equal(feature.statistic, "mean");
    assert.equal(feature.unit, "source-intensity");
    const rows = result.rows.filter(row => row.result_id === field.result_id);
    assert.equal(rows.length, field.rows.length);
    for (const [index, row] of rows.entries()) {
      const expected = field.rows[index];
      assert.equal(row.source_id, field.source_id);
      assert.equal(row.revision_hash, field.revision_hash);
      assert.equal(row.feature_id, feature.id);
      assert.equal(row.status, "value");
      assert.equal(row.label, expected.label);
      assert.equal(row.value, expected.mean);
    }
  }
  return result;
}

async function inspectPlot(tableId, fields, expectedSummary) {
  const plot = await operation("experiment_observations_plot", { table_id: tableId });
  assert.equal(plot.schema, "loci.experiment-observations-plot/v1");
  assert.equal(plot.table_id, tableId);
  assert.deepEqual(plot.denominators, expectedSummary.denominators);
  assert.equal(plot.distribution.sampled, false);
  assert.equal(plot.distribution.displayed_count, expectedSummary.denominators.valid_objects);
  assert.deepEqual(plot.distribution.quantiles, expectedSummary.quantiles);
  assert.equal(plot.distribution.condition_curves.length, 1);
  assert.equal(plot.distribution.condition_curves[0].unique_value_count, expectedSummary.unique_value_count);
  assert.deepEqual(plot.distribution.condition_curves[0].steps, expectedSummary.ecdf_steps);
  const expectedByValue = new Map(expectedSummary.ecdf_steps);
  for (const pt of plot.distribution.points) {
    assert.equal(pt.ecdf_fraction, expectedByValue.get(pt.value));
    assert.equal(pt.condition_ecdf_fraction, expectedByValue.get(pt.value));
  }
  assert.deepEqual(plot.replicates, []);
  assert.equal(plot.conditions.length, 1);
  assert.equal(plot.conditions[0].mean, null);
  assert.equal(plot.conditions[0].sd, null);
  assert.equal(plot.conditions[0].declared_replicate_count, 0);
  assert.equal(plot.conditions[0].unassigned_image_count, fields.length);
  for (const field of fields) {
    const image = plot.images.find(candidate => candidate.result_id === field.result_id);
    const expectedField = expectedSummary.fields.find(candidate => candidate.well === field.well);
    assert.equal(image.biological_replicate, null);
    assert.equal(image.reason, expectedField.reason);
    assert.equal(image.valid_object_count, expectedField.valid_object_count);
    assert.ok(Math.abs(image.mean - expectedField.mean) <= 1e-12);
  }
  await plotSection().and(page.locator(`[data-cells-plot-table-id="${tableId}"]`)).waitFor({ state: "visible" });
  await plotSection().locator('[data-unassigned-replicates-only="true"]').waitFor({ state: "visible" });
  return plot;
}

function rowKey(row) {
  const { source_id, result_id, revision_hash, label } = row;
  return { source_id, result_id, revision_hash, label };
}

async function openPopulations() {
  const toggle = button(populations(), "Cell populations");
  if (await toggle.getAttribute("aria-expanded") === "false") await toggle.click();
  await populations().locator('input[type="number"]:enabled').first().waitFor();
}

async function previewRange(minimum, maximum, expectedCount) {
  await populations().getByRole("spinbutton", { name: "Lower bound", exact: true }).fill(String(minimum));
  await populations().getByRole("spinbutton", { name: "Upper bound", exact: true }).fill(String(maximum));
  await button(populations(), "Preview range").click();
  await populations().locator('form').last().getByLabel("Population name", { exact: true }).waitFor();
  await populations().locator(`[data-population-count="${expectedCount}"]`).waitFor();
}

async function checkPopulation(originalTable, plot, first, second) {
  const fields = [first, second];
  const name = "Original label 1 mean interval";
  // Choose bounds from the two original independent means to include both reused
  // labels at the endpoints. This is an engineering choice with no biological cutoff.
  const endpointMeans = fields.map(field => field.rows.find(row => row.label === 1).mean);
  const minimum = Math.min(...endpointMeans), maximum = Math.max(...endpointMeans);
  const expected = Object.fromEntries(fields.map(field => [field.result_id,
    field.rows.filter(row => minimum <= row.mean && row.mean <= maximum)
      .map(({ label, mean }) => ({ label, value: mean })),
  ]));
  const memberCount = Object.values(expected).reduce((sum, rows) => sum + rows.length, 0);
  const request = { table_id: originalTable.table_id, report_hash: plot.report_hash };
  await openPopulations();
  const emptyBound = Math.max(...fields.flatMap(field => field.rows.map(row => row.mean))) + 1;
  await previewRange(emptyBound, emptyBound, 0);
  await populations().getByText(/No measurements fall in this interval/u).waitFor();
  await previewRange(minimum, maximum, memberCount);
  await populations().getByRole("textbox", { name: "Population name", exact: true }).fill(name);
  await button(populations(), "Save population").click();
  await populationMembers().getByRole("heading", { name, exact: true }).waitFor();
  const populationId = await populationMembers().getAttribute("data-population-id");
  assert.match(populationId ?? "", /^[a-f0-9]{32}$/u);

  const destination = path.join(output, "population-original.json");
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = async (...args) => {
      if (args.at(-1)?.title !== "Export cell population membership") throw new Error("Unexpected save dialog");
      return { canceled: false, filePath };
    };
  }, destination);
  await button(populations(), "Export membership…").click();
  await populations().getByRole("status").filter({ hasText: "Exported membership to population-original.json." }).waitFor();
  const exported = JSON.parse(await fs.readFile(destination, "utf8"));
  assert.equal(exported.schema, "loci.observation-population-export/v1");
  assert.equal(exported.population_id, populationId);
  assert.deepEqual(exported.members_by_result, expected);
  assert.deepEqual(exported.population.range, { minimum, maximum, edge_policy: "include" });
  assert.deepEqual(exported.population.counts, { members: memberCount, finite: originalTable.total, null: 0, missing: 0 });
  assert.equal(exported.population.report_hash, request.report_hash);
  const labelsByResult = Object.fromEntries(Object.keys(expected).sort().map(id =>
    [id, expected[id].map(row => row.label)]));
  const membershipHash = createHash("sha256").update(JSON.stringify({
    labels_by_result: labelsByResult, report_hash: request.report_hash,
  })).digest("hex");
  assert.equal(exported.population.membership_sha256, membershipHash);
  for (const field of exported.population.fields) {
    const binding = originalTable.bindings.find(binding => binding.result_id === field.result_id);
    assert.equal(field.source_id, binding.source_id);
    assert.equal(field.source_sha256, binding.source_sha256);
    assert.equal(field.revision_hash, binding.revision_hash);
    assert.deepEqual(field.feature, originalTable.features.find(feature => feature.id === binding.feature_id));
  }
  report.hashes["population-original.json"] = await sha(destination);

  assert.equal(await showPageFor(originalTable, first, 1), 0);
  await locateLabelOne(first);
  assert.equal(await cellRow(second, 1).count(), 0);
  const mark = page.locator(
    `[data-located-source-id="${second.source_id}"][data-located-result-id="${second.result_id}"][data-located-label="1"]`,
  );
  assert.equal(await mark.count(), 0);
  const locate = button(populationMembers(), "Locate member #1 from " + second.name);
  const memberPagination = populationMembers().getByRole("navigation", { name: "Population member pagination" });
  const secondOffset = Math.floor(expected[first.result_id].length / 25) * 25;
  for (let offset = 25; offset <= secondOffset; offset += 25) {
    await button(memberPagination, "Next").click();
    await memberPagination.getByText(`Members ${offset + 1}–${Math.min(offset + 25, memberCount)} of ${memberCount}`, { exact: true }).waitFor();
  }
  await locate.click();
  await cellRow(second, 1).and(page.locator('[data-selected="true"]')).waitFor({ state: "visible" });
  await mark.waitFor({ state: "visible" });
  assert.equal(await mark.getAttribute("data-located-revision-hash"), second.revision_hash);
  assert.equal(await mark.getAttribute("data-located-point-index"), second.rows.find(row => row.label === 1).point_index.join(","));
  report.checks.push("Saved inclusive interval matches the independent raw means in both fields, including both label 1 endpoints and exact off-page image navigation. Empty interval verified on the measured fixture.");
  report.population = { name, minimum, maximum, memberCount, chosenFrom: "Original independent raw means of label 1 in both fields; engineering coverage only", endpointMeans };
  return { ...request, population_id: populationId, expectedRecord: exported.population };
}

// Optional CELL-11 qualification against the oracle-verified original and corrected tables.
async function checkExport(table, route) {
  const destination = path.join(output, "Cells-" + route);
  if (route === "native") {
    await app.evaluate(({ dialog }, target) => {
      dialog.showSaveDialog = async (...args) => {
        if (args.at(-1)?.title !== "Export cell table") throw new Error("Unexpected export dialog");
        return { canceled: false, filePath: target };
      };
    }, destination);
    await button(saved(), "Export cell table…").click();
    await saved().getByRole("status").filter({ hasText: "Saved Cells-native." }).waitFor({ timeout: 120_000 });
  } else {
    const receipt = await cli("export-cell-table", "--table-id", table.table_id, "--destination", destination);
    assert.equal(receipt.report_hash.slice(0, 32), table.table_id);
    assert.equal(receipt.manifest_sha256, await sha(path.join(destination, "manifest.json")));
  }
  const schema = JSON.parse(await fs.readFile(path.join(destination, "schema.json"), "utf8"));
  assert.equal(schema.observation_table.table_id, table.table_id);
  assert.equal(schema.observation_table.table_hash, schema.report_hash);
  assert.deepEqual(schema.observation_table.features, table.features);
  for (const [binary, reader] of [[python, "read_report.py"], ["Rscript", "read_report.R"]]) {
    const verified = await json(binary, [path.join(destination, reader), destination]);
    assert.equal(verified.verified, true);
    assert.equal(verified.report_hash, schema.report_hash);
    assert.equal(verified.object_count, table.total);
    assert.equal(verified.conditions.length, 1);
    assert.equal(verified.conditions[0].declared_replicate_count, 0);
    assert.equal(verified.conditions[0].unassigned_image_count, table.bindings.length);
    assert.equal(verified.conditions[0].mean, null);
    await saveEvidence(route + "-" + reader + ".json", verified);
  }
  report.checks.push(route + " cell table export and independent Python/R readback for " + table.table_id);
}

async function showPageFor(table, field, label) {
  const size = 25;
  const index = table.rows.findIndex(row => row.source_id === field.source_id && row.label === label);
  assert.ok(index >= 0);
  const pageLabel = offset => `Rows ${offset + 1}–${Math.min(offset + size, table.total)} of ${table.total}, Page ${offset / size + 1} of ${Math.ceil(table.total / size)}`;
  await paging().getByRole("combobox", { name: "Cell table page size", exact: true }).selectOption(String(size));
  if (await button(paging(), "First").isEnabled()) await button(paging(), "First").click();
  await paging().getByText(pageLabel(0), { exact: true }).waitFor();
  const offset = Math.floor(index / size) * size;
  for (let next = size; next <= offset; next += size) {
    await button(paging(), "Next").click();
    await paging().getByText(pageLabel(next), { exact: true }).waitFor();
  }
  const actual = await tableRows().evaluateAll(rows => rows.map(row => ({
    source_id: row.dataset.sourceId, result_id: row.dataset.resultId,
    revision_hash: row.dataset.revisionHash, label: Number(row.dataset.label),
  })));
  assert.deepEqual(actual, table.rows.slice(offset, offset + size).map(rowKey));
  return offset;
}

async function locateLabelOne(field) {
  const expected = field.rows.find(row => row.label === 1);
  const row = cellRow(field, 1);
  await row.waitFor({ state: "visible" });
  assert.match(await row.innerText(), new RegExp(field.well));
  assert.match(await row.innerText(), /Unassigned replicate/u);
  assert.equal(await row.getAttribute("data-observation-status"), "value");
  const summary = row.locator(".scientific-number > summary");
  await summary.press("Enter");
  assert.equal(Number(await row.getByLabel("Exact value", { exact: true }).innerText()), expected.mean);
  await summary.press("Enter");
  await button(row, "Locate object 1 in " + field.name).click();
  const mark = page.locator(`[data-located-source-id="${field.source_id}"][data-located-result-id="${field.result_id}"][data-located-label="1"]`);
  await mark.waitFor({ state: "visible" });
  const actual = await mark.evaluate(element => ({ ...element.dataset }));
  assert.equal(actual.locatedRevisionHash, field.revision_hash);
  assert.equal(actual.locatedPointIndex, expected.point_index.join(","));
  assert.equal(actual.locatedChannel, "0");
  assert.equal(actual.locatedZ, "0");
  assert.equal(actual.locatedT, "0");
  return actual;
}

async function clickSourcePixel(field) {
  const [y, x] = field.rows[0].point_source_yx;
  const viewport = page.locator(
    `.image-viewport[data-viewer-source="${field.source_id}"][data-result-overlay="${field.result_id}:${field.revision_hash}"][data-prepared="true"]`,
  ).filter({ visible: true });
  const canvas = viewport.locator('canvas[aria-label="Source image and bound annotations"]');
  await canvas.waitFor({ state: "visible" });
  // These square-pixel fields use the canvas center as their camera origin.
  // A docked toolbar contributes to the viewport rectangle but not to the canvas.
  const point = await canvas.evaluate((surface, target) => {
    const rect = surface.getBoundingClientRect();
    const camera = JSON.parse(surface.closest(".image-viewport").dataset.camera);
    const px = rect.x + rect.width / 2 + (target.x + 0.5 - camera.x) * camera.scale;
    const py = rect.y + rect.height / 2 + (target.y + 0.5 - camera.y) * camera.scale;
    return { px, py, sourceX: target.x, sourceY: target.y,
      hittable: document.elementFromPoint(px, py) === surface };
  }, { x, y });
  assert.equal(point.hittable, true, "The owned source pixel should be reachable on the visible canvas");
  report.reverseClick = { source_id: field.source_id, revision_hash: field.revision_hash, ...point };
  await page.mouse.click(point.px, point.py);
}

try {
  const identityFile = path.join(contents, "Resources/loci-build-identity.json");
  report.identity = JSON.parse(await fs.readFile(identityFile, "utf8"));
  assert.equal(report.identity.sourceRevision, commit);
  assert.equal(report.identity.sourceDirty, false);
  const { stdout: tree } = await exec("git", ["rev-parse", commit + "^{tree}"], { cwd: repo });
  assert.equal(report.identity.sourceTree, tree.trim());
  report.hashes = {};
  for (const relative of ["MacOS/Loci", "Resources/app.asar", "Resources/loci-engine/loci-engine",
    "Resources/loci-build-identity.json", "Resources/bin/loci"]) {
    report.hashes[relative] = await sha(path.join(contents, relative));
  }
  report.hashes.driver = await sha(import.meta.filename);
  report.hashes.oracle_script = await sha(oracleScript);
  // Check both source digests and derive expected labels before writing any setup state.
  let assistant;
  const sdkPython = env.LOCI_QA_MCP_PYTHON ?? python;
  if (studyGrant || tableOnly) {
    assert.ok(path.isAbsolute(sdkPython), "Use an absolute MCP SDK interpreter path");
    assistant = await import("./cells-assistant.qa.mjs");
    report.assistant_preflight = await json(sdkPython, [assistant.assistantClient, "preflight"]);
    report.hashes.assistant_sdk_client = await sha(assistant.assistantClient);
    report.hashes.assistant_driver = await sha(path.join(import.meta.dirname, "cells-assistant.qa.mjs"));
  }
  const indexedArchive = path.join(output, "indexed-a06.zip");
  let portable;
  if (process.argv.includes("--check-indexed-portable")) {
    const driver = path.join(repo, "scripts/qa/indexed_portable.py");
    report.hashes.indexed_portable_driver = await sha(driver);
    portable = await json(python, [driver, training, "--cli", cliPath, "--archive", indexedArchive]);
    await saveEvidence("indexed-portable.json", portable);
    report.checks.push("Cold packaged CLI import retained every A06 label and indexed object in the original and corrected crops");
  }
  const prediction = await runOracle();
  const bindings = await prepareStudy(prediction);
  const original = await verifyArtifacts(bindings, "original");
  report.checks.push("Packaged CLI recipe, exact TIFF source hashes, all label pixels and raw integer sums/means verified independently");
  report.fields = original.fields.map(({ rows, ...field }) => ({ ...field, count: rows.length, first: rows[0] }));
  if (prepareOnly) {
    report.status = "prepared";
  } else {
    const { _electron: electron } = await import("playwright");
    await openStudy(electron, original.fields);
    const originalId = await createTable(original.fields);
    const paired = saved().getByRole("region", { name: "Paired replicate comparison" });
    await button(paired, "Paired conditions").click();
    await paired.getByText(/Pairing requires two distinct conditions with assigned biological replicates/).waitFor();
    assert.equal(await paired.getByRole("button", { name: "Preview comparison" }).count(), 0);
    await button(paired, "Paired conditions").click();
    report.checks.push("Unknown BBBC039 biological replicates remain unavailable for pairing.");
    const originalTable = await inspectTable(originalId, original.fields, prediction);
    await saveEvidence("table-original.json", originalTable);
    const originalPlot = await inspectPlot(originalId, original.fields, original.plot_summary);
    await saveEvidence("plot-original.json", originalPlot);
    if (process.argv.includes("--check-gallery")) {
      const gallery = saved().getByRole("region", { name: "Quantile object gallery" });
      await button(gallery, "Object gallery").click();
      const cards = gallery.locator("[data-gallery-result]");
      await cards.nth(4).getByRole("img").waitFor();
      const tiles = await cards.evaluateAll(entries => entries.map(card => ({
        result: card.dataset.galleryResult, label: Number(card.dataset.galleryLabel),
        image: card.querySelector("img").src, u: Number(card.querySelector("i").dataset.u),
        v: Number(card.querySelector("i").dataset.v),
        range: Array.from(card.querySelectorAll("small")).find(el => el.textContent.startsWith("Display range")).textContent,
      })));
      const tilesFile = await saveEvidence("gallery-tiles.json", tiles);
      const checked = await json(python, [path.join(repo, "scripts/qa/verify_cell_gallery.py"), training,
        path.join(output, "table-original.json"), tilesFile]);
      await saveEvidence("gallery-verified.json", checked);
      await shot("gallery-original");
      await cards.last().getByRole("button").click();
      await tableRows().and(page.locator(`[data-selected="true"][data-result-id="${tiles.at(-1).result}"][data-label="${tiles.at(-1).label}"]`)).waitFor();
      await button(gallery, "Object gallery").click();
      report.checks.push("Independent TIFF decode matched every pixel and label-owned focus in five displayed gallery crops.");
    }
    const ordered = original.fields.toSorted((a, b) =>
      originalTable.rows.findIndex(row => row.source_id === a.source_id) -
      originalTable.rows.findIndex(row => row.source_id === b.source_id));
    const [first, second] = ordered;
    assert.equal(await showPageFor(originalTable, first, 1), 0);
    // Select off-page reused label #1 on second field directly via keyboard on the ECDF plot
    const secondPlotPoint = plotSection().locator(
      `circle[data-source-id="${second.source_id}"][data-result-id="${second.result_id}"][data-revision-hash="${second.revision_hash}"][data-label="1"]`,
    );
    await secondPlotPoint.focus();
    await secondPlotPoint.press("Enter");
    await cellRow(second, 1).and(page.locator('[data-selected="true"]')).waitFor({ state: "visible" });
    await page.locator(
      `[data-located-source-id="${second.source_id}"][data-located-result-id="${second.result_id}"][data-located-label="1"]`,
    ).waitFor({ state: "visible" });
    assert.equal(await showPageFor(originalTable, first, 1), 0);
    const firstLocate = await locateLabelOne(first);
    const firstRow = cellRow(first, 1);
    const fieldLabel = firstRow.getByText(first.name, { exact: true });
    // Scrolling dismisses contextual help. Finish the scroll before entering the label.
    await fieldLabel.scrollIntoViewIfNeeded();
    await fieldLabel.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.mouse.move(0, 0);
    await fieldLabel.hover();
    const fieldTip = page.getByRole("tooltip");
    await fieldTip.waitFor({ state: "visible" });
    assert.equal(await fieldTip.innerText(), first.name);
    await page.keyboard.press("Escape");
    await fieldTip.waitFor({ state: "hidden" });
    const rowLayout = await fieldLabel.evaluate(label => {
      const style = getComputedStyle(label);
      const row = label.closest("tr");
      const locate = row.querySelector("button");
      return {
        height: row.getBoundingClientRect().height,
        nameOverflow: style.textOverflow, nameWrap: style.whiteSpace,
        locateWrap: getComputedStyle(locate).whiteSpace,
      };
    });
    assert.equal(rowLayout.nameOverflow, "ellipsis");
    assert.equal(rowLayout.nameWrap, "nowrap");
    assert.equal(rowLayout.locateWrap, "nowrap");
    assert.ok(rowLayout.height < 72, "A typical field needs the object and its measurement on two lines");
    const records = cells().getByRole("region", { name: "Cell observations", exact: true });
    await records.getByRole("columnheader", { name: "Object mean Source intensity", exact: true }).waitFor();
    await records.evaluate(el => el.scrollTo(0, el.scrollHeight));
    const pinned = await records.evaluate(async el => {
      await new Promise(requestAnimationFrame);
      const header = el.querySelector("thead th:nth-child(2)").getBoundingClientRect();
      const last = el.querySelector("tbody tr:last-child").getBoundingClientRect();
      return {
        offset: el.scrollTop, label: header.top - el.getBoundingClientRect().top,
        visible: last.top >= header.bottom && last.bottom <= el.getBoundingClientRect().bottom + 1,
      };
    });
    assert.ok(pinned.offset > 0 && Math.abs(pinned.label) < 1 && pinned.visible, "Keep the unit above the last row");
    await records.evaluate(el => el.scrollTo(0, 0));
    report.rowLayout = rowLayout;
    assert.ok(await showPageFor(originalTable, second, 1) > 0);
    const secondLocate = await locateLabelOne(second);
    assert.notEqual(firstLocate.locatedPointIndex, secondLocate.locatedPointIndex);
    assert.notEqual(firstLocate.locatedResultId, secondLocate.locatedResultId);
    await shot("01-cross-field-label-1");
    await button(paging(), "First").click();
    await cellRow(first, 1).waitFor({ state: "visible" });
    assert.equal(await cellRow(second, 1).count(), 0);
    await clickSourcePixel(second);
    await cellRow(second, 1).and(page.locator('[data-selected="true"]')).waitFor({ state: "visible" });
    await shot("02-reverse-locate-off-page");
    report.checks.push("Both label 1 rows on distinct pages and exact forward image bindings verified; a source-pixel click restored the off-page row");
    report.location = { first: firstLocate, second: secondLocate };
    const originalPopulation = await checkPopulation(originalTable, originalPlot, first, second);

    await selectWorkbenchTool(page, "Correction");
    await page.getByLabel("Correction label", { exact: true }).selectOption("1");
    await button(page, "Delete selected label").click();
    const edit = await waitForSnapshot(page, snapshot => snapshot?.results.some(result =>
      result.parent_id === second.result_id && result.object_count === second.rows.length - 1), "label 1 deletion");
    const child = edit.results.find(result => result.parent_id === second.result_id);
    assert.notEqual(child.revision_hash, second.revision_hash);
    assert.equal(child.source_id, second.source_id);
    await selectWorkbenchTool(page, "Info");
    await selectResultSection(page, "Details");
    await button(page, "Mark reviewed").click();
    await waitForSnapshot(page, snapshot => snapshot?.results.some(result =>
      result.id === child.id && result.review?.disposition === "reviewed"), "reviewed correction");
    const correctedBindings = bindings.map(binding => binding.result_id === second.result_id
      ? { ...binding, result_id: child.id, revision_hash: child.revision_hash, removed_label: 1 }
      : binding);
    const corrected = await verifyArtifacts(correctedBindings, "corrected");
    await selectWorkbenchTool(page, "Study", "Cells");
    const correctedId = await createTable(corrected.fields);
    assert.notEqual(originalId, correctedId);
    const correctedTable = await inspectTable(correctedId, corrected.fields, prediction);
    await saveEvidence("table-corrected.json", correctedTable);
    assert.equal(correctedTable.total, originalTable.total - 1);
    assert.deepEqual(await inspectTable(originalId, original.fields, prediction), originalTable);
    await shot("03-reviewed-correction-snapshot");
    report.tables = { original: originalId, corrected: correctedId };

    await closeApp();
    await openStudy(electron, [...original.fields, ...corrected.fields]);
    if (engineeringPlate) {
      const { checkPlateMap } = await import("./experiment-plate.qa-helper.mjs");
      report.plate = await checkPlateMap(page, original.fields, prediction.study_label, engineeringPlate);
    }
    const picker = cells().getByRole("combobox", { name: "Saved cell table", exact: true });
    await picker.selectOption(originalId);
    await saved().and(page.locator(`[data-cells-table-id="${originalId}"]`)).waitFor();
    assert.deepEqual(await inspectTable(originalId, original.fields, prediction), originalTable);
    const { expectedRecord, ...populationBinding } = originalPopulation;
    await openPopulations();
    await populationPicker().selectOption(populationBinding.population_id);
    await populationMembers().getByRole("heading", { name: expectedRecord.name, exact: true }).waitFor();
    const reopenedPopulation = await populationOperation("get", { ...populationBinding, limit: 25 });
    assert.deepEqual(reopenedPopulation.record, expectedRecord);
    await showPageFor(originalTable, second, 1);
    await locateLabelOne(second);
    await shot("04-cold-reopen-original");
    if (process.argv.includes("--check-export")) await checkExport(originalTable, "native");
    await picker.selectOption(correctedId);
    await saved().and(page.locator(`[data-cells-table-id="${correctedId}"]`)).waitFor();
    assert.deepEqual(await inspectTable(correctedId, corrected.fields, prediction), correctedTable);
    assert.equal(await cellRow(second, 1).count(), 0);
    await openPopulations();
    assert.equal(await populationPicker().count(), 0);
    const correctedPlot = await operation("experiment_observations_plot", { table_id: correctedId });
    await assert.rejects(populationOperation("get", {
      ...populationBinding, table_id: correctedId, report_hash: correctedPlot.report_hash,
    }), /different saved table snapshot/u);
    if (process.argv.includes("--check-export")) await checkExport(correctedTable, "cli");
    report.checks.push("GUI deletion, distinct reviewed child snapshot, and both retained snapshots after fresh-process reopen verified");
    if (assistant) {
      report.assistant = await assistant.checkCellsAssistant({
        app, page, output, worker: path.join(contents, "Resources/loci-engine/loci-engine"), python: sdkPython,
        originalId, correctedId, tableOnly,
      });
      await saveEvidence("cells-assistant.json", report.assistant);
    }
    if (portable) {
      const restored = path.join(output, "Desktop indexed.loci-study");
      const reexport = path.join(output, "Desktop indexed.zip");
      await app.evaluate(({ dialog }, paths) => {
        dialog.showOpenDialog = async (...args) => {
          assertTitle(args, "Import portable Loci study");
          return { canceled: false, filePaths: [paths.archive] };
        };
        dialog.showSaveDialog = async (...args) => {
          const title = args.at(-1)?.title;
          if (title === "Choose a new study directory") return { canceled: false, filePath: paths.restored };
          assertTitle(args, "Export portable study with derived results");
          return { canceled: false, filePath: paths.reexport };
        };
        function assertTitle(args, expected) {
          if (args.at(-1)?.title !== expected) throw new Error("Unexpected indexed archive dialog");
        }
      }, { archive: indexedArchive, restored, reexport });
      await selectWorkbenchTool(page, "Portability");
      await button(page, "Import portable study").click();
      await waitForSnapshot(page, state => portable.revisions.every(r =>
        state?.results.some(item => item.id === r.result_id && item.revision_hash === r.revision_hash)
      ), "imported indexed revisions", 120_000);
      const layers = button(page, "Layers & results");
      if (await layers.getAttribute("aria-expanded") === "false") await layers.click();
      for (const revision of portable.revisions) {
        await page.locator(`.research-layer-stack button[data-result-id="${revision.result_id}"]`).click();
        await page.locator('[aria-label="Large quantitative result"][data-ready="true"]').waitFor();
        const slice = await operation("result", { result_id: revision.result_id, offset: 0, limit: 2 });
        assert.equal(slice.total_rows, revision.objects);
      }
      await selectWorkbenchTool(page, "Portability");
      await page.getByLabel(/Include indexed result crops/).check();
      await button(page, "Export portable study").click();
      await page.getByRole("status").filter({ hasText: "Exported Desktop indexed.zip" }).waitFor({ timeout: 120_000 });
      const replay = path.join(output, "Reexported indexed.loci-study");
      await json(cliPath, ["import-study", "--archive", reexport, "--destination", replay, "--json"]);
      for (const revision of portable.revisions) {
        const snapshot = await json(cliPath, ["execute", "--project", replay, "result",
          "--request", JSON.stringify({ result_id: revision.result_id, offset: 0, limit: 1 }), "--json"]);
        assert.equal(snapshot.total_rows, revision.objects);
      }
      report.checks.push("Desktop ZIP import opened both offline result canvases and the explicit crop export survived a fresh CLI import");
    }
    assert.deepEqual(report.renderer_errors, []);
    assert.deepEqual(report.network_requests, []);
    report.status = "passed";
  }
  for (const field of prediction.fields) assert.equal(await sha(path.join(training, field.name)), field.source_sha256);
} catch (error) {
  report.status = "failed";
  report.failure = error.stack ?? String(error);
  if (page) await shot("failure").catch(() => {});
  throw error;
} finally {
  try {
    await closeApp();
  } finally {
    report.completed_at = new Date().toISOString();
    await save("receipt.json", report);
    console.log(output, report.status);
  }
}
