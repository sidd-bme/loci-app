/** Packaged Cells qualification for two original BBBC039 training fields.
 * Run from the repository with absolute paths in LOCI_PACKAGED_APP,
 * LOCI_QA_OUTPUT_ROOT, LOCI_QA_BBBC039_ORIGINALS and LOCI_QA_REFERENCE_PYTHON,
 * and the exact packaged commit in LOCI_QA_SOURCE_COMMIT. The originals
 * directory contains the published images.zip's two unmodified TIFF members.
 * Pass --prepare-only to check both indexed results without opening Electron.
 * The full journey uses the native desktop controls and Python/R export readers.
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, promises as fs } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { fileMenuAction, selectWorkbenchTool, waitForSnapshot } from "./workbench-qa-helpers.mjs";

const exec = promisify(execFile);
const repo = path.resolve(import.meta.dirname, "../..");
const { env } = process;
const revision = env.LOCI_QA_SOURCE_COMMIT;
const originals = env.LOCI_QA_BBBC039_ORIGINALS;
const python = env.LOCI_QA_REFERENCE_PYTHON ?? path.join(repo, "engine/.venv/bin/python");
const prepareOnly = process.argv.slice(2).includes("--prepare-only");
const studyName = "BBBC039 indexed Cells QA";
const condition = "Training field (QA assignment)";
assert.equal(process.platform, "darwin", "Run against a packaged Mac app");
assert.match(revision ?? "", /^[a-f0-9]{40}$/u, "Set the full packaged commit SHA");
for (const [label, value] of Object.entries({ app: env.LOCI_PACKAGED_APP, output: env.LOCI_QA_OUTPUT_ROOT, originals, python })) {
  assert.ok(value && path.isAbsolute(value), `Set an absolute path for ${label}`);
}

const appPath = await fs.realpath(env.LOCI_PACKAGED_APP);
const contents = path.join(appPath, "Contents");
const cliPath = path.join(contents, "Resources/bin/loci");
const executable = path.join(contents, "MacOS/Loci");
const oraclePath = path.join(repo, "scripts/qa/indexed_cell_observations_oracle.py");
await fs.mkdir(env.LOCI_QA_OUTPUT_ROOT, { recursive: true });
const output = await fs.mkdtemp(path.join(env.LOCI_QA_OUTPUT_ROOT, "indexed-cell-observations-"));
const study = path.join(output, `${studyName}.loci-study`);
const sources = path.join(output, "sources");
const commandEnv = { ...env, LOCI_MODEL_HOME: path.join(output, "models"), PYTHONDONTWRITEBYTECODE: "1" };
for (const key of ["ELECTRON_RUN_AS_NODE", "LOCI_ENGINE_RESOURCE", "PYTHONPATH", "VIRTUAL_ENV"]) delete commandEnv[key];
const opts = { cwd: output, env: commandEnv, maxBuffer: 8 * 1024 ** 2, timeout: 120_000 };
const receipt = {
  schema: "loci.indexed-cell-observations-packaged-qa/v1",
  status: "running", started_at: new Date().toISOString(), build_commit: revision,
  scope: "Engineering QA with public BBBC039 training fields and scripted software review. Treatment and replicate assignments remain unspecified.",
  checks: [], hashes: {}, screenshots: {}, renderer_errors: [], network_requests: [],
};
let app, page, launchCount = 0;

async function sha(file) {
  const hash = createHash("sha256");
  for await (const bytes of createReadStream(file)) hash.update(bytes);
  return hash.digest("hex");
}

async function save(name, value) {
  const file = path.join(output, name);
  await fs.writeFile(file, JSON.stringify(value, null, 2) + "\n", { flag: "wx" });
  receipt.hashes[name] = await sha(file);
  return file;
}

async function shot(name) {
  const file = path.join(output, `${name}.png`);
  await page.screenshot({ path: file });
  receipt.screenshots[name] = await sha(file);
}

const json = async (binary, args) => JSON.parse((await exec(binary, args, opts)).stdout);
const cli = (command, ...args) => json(cliPath, [command, "--project", study, ...args, "--json"]);
const oracle = (...args) => json(python, [oraclePath, ...args]);
const operation = (name, request) => page.evaluate(
  ({ name, request }) => window.lociResearch.execute(name, request), { name, request },
);

async function prepareStudy(fixture) {
  await cli("create", "--title", studyName);
  const { sources: imported } = await cli("import", ...fixture.fields.map(field => path.join(sources, field.name)));
  const bindings = [];
  for (const field of fixture.fields) {
    const source = imported.find(source => source.name === field.name);
    assert.equal(source.sha256, field.source_sha256);
    const requestFile = await save(`recipe-${field.well}.json`, {
      source_id: source.id, selection: fixture.selection, segmentation: fixture.segmentation, working_bytes: 256 * 1024 ** 2,
    });
    const { result, job } = await cli("submit", "--operation", "large_components_run", "--request", `@${requestFile}`,
      "--request-key", `indexed-cells-${field.well}`, "--run");
    assert.equal(job.state, "succeeded");
    assert.equal(result.schema, "loci.research-result/v2");
    assert.equal(result.source_id, source.id);
    assert.equal(result.object_count, field.count);
    await cli("review", "--result", result.id, "--revision", result.revision_hash, "--disposition", "reviewed");
    bindings.push({ ...field, source_id: source.id, result_id: result.id, revision_hash: result.revision_hash });
  }
  const csv = ["source_id,study,sample,condition,biological_replicate,plate,well", ...bindings.map(field =>
    [field.source_id, studyName, field.sample, condition, "", "", field.well].join(","))].join("\n");
  const preview = await cli("execute", "sample_sheet_preview", "--request", JSON.stringify({ csv_text: csv }));
  const requestFile = await save("assign-fields.json", { preview });
  assert.equal(preview.can_apply, true, preview.errors.join("; "));
  await cli("execute", "sample_sheet_apply", "--request", `@${requestFile}`);
  return bindings;
}

async function verifyFields(tag, bindings) {
  const bindingFile = await save(`bindings-${tag}.json`, bindings);
  return oracle("verify", originals, study, bindingFile);
}

async function openStudy(electron, fields) {
  app = await electron.launch({ executablePath: executable, args: [`--user-data-dir=${path.join(output, `profile-${++launchCount}`)}`],
    env: commandEnv, cwd: output, timeout: 120_000 });
  page = await app.firstWindow();
  page.setDefaultTimeout(30_000);
  page.on("pageerror", error => receipt.renderer_errors.push(error.message));
  page.on("request", request => { if (/^https?:/u.test(request.url())) receipt.network_requests.push(request.url()); });
  const bounds = await app.evaluate(({ BrowserWindow, dialog, screen }, studyPath) => {
    const win = BrowserWindow.getAllWindows()[0];
    const { x, y, width, height } = screen.getPrimaryDisplay().workArea;
    win.setBounds({ x, y, width: Math.min(1280, width), height: Math.min(820, height) });
    win.show();
    dialog.showOpenDialog = async (...args) => {
      const title = args.at(-1)?.title;
      if (title !== "Open research study") throw new Error(`Unexpected open dialog ${title}`);
      return { canceled: false, filePaths: [studyPath] };
    };
    return win.getContentBounds();
  }, study);
  (receipt.window_bounds ??= []).push(bounds);
  (receipt.process_ids ??= []).push(app.process().pid);
  await page.locator("main.image-first-empty, main.image-first-workbench").filter({ visible: true }).waitFor();
  await fileMenuAction(page, "Open study");
  await waitForSnapshot(page, snapshot => fields.every(field =>
    snapshot?.sources.some(source => source.id === field.source_id && source.sha256 === field.source_sha256) &&
    snapshot.results.some(result => result.id === field.result_id && result.revision_hash === field.revision_hash &&
      result.schema === "loci.research-result/v2" && result.review?.disposition === "reviewed")), "exact reviewed indexed results");
  await selectWorkbenchTool(page, "Study", "Cells");
  await cells().waitFor();
}

async function closeApp() {
  if (!app) return;
  const closing = app;
  app = undefined;
  await closing.close();
  page = undefined;
}

const region = (scope, name) => scope.getByRole("region", { name, exact: true });
const button = (scope, name) => scope.getByRole("button", { name, exact: true });
const select = (scope, name) => scope.getByRole("combobox", { name, exact: true });
const cells = () => region(page, "Study cells");
const saved = () => region(cells(), "Saved cell table");
const paging = () => saved().getByRole("navigation", { name: "Cell table pagination", exact: true });
const compound = field => `[data-source-id="${field.source_id}"][data-result-id="${field.result_id}"][data-revision-hash="${field.revision_hash}"]`;
const rowLocator = (field, label) => saved().locator(`tr[data-cell-row-key]${compound(field)}[data-label="${label}"]`);
const resultViewport = field => region(page, "Large quantitative result").and(page.locator(`${compound(field)}[data-ready="true"]`));
const key = row => JSON.stringify([row.source_id, row.result_id, row.revision_hash, row.label]);

async function createTable(fields, previousId = null, otherRevision = null) {
  const builder = cells().getByRole("group", { name: "Build cell table", exact: true });
  if (!(await builder.isVisible())) await button(cells(), "New cell table").click();
  for (const field of fields) {
    await builder.getByLabel(`Include field: ${field.name}`, { exact: true }).check();
    const revisionPicker = select(builder, `Result revision for ${field.name}`);
    if (otherRevision?.source_id === field.source_id) {
      const oldValue = `${otherRevision.result_id}:${otherRevision.revision_hash}`;
      await revisionPicker.waitFor();
      assert.equal(await revisionPicker.locator(`option[value="${oldValue}"]`).count(), 1);
    }
    if (await revisionPicker.count()) await revisionPicker.selectOption(`${field.result_id}:${field.revision_hash}`);
    const identity = builder.getByLabel(`Technical identity for ${field.name}`, { exact: true });
    await identity.click();
    const details = identity.locator("..");
    await details.getByText(field.revision_hash, { exact: true }).waitFor();
    await identity.click();
  }
  await select(builder, "Cell feature compartment").selectOption("object");
  for (const field of fields) {
    const option = `intensity:${Buffer.from(field.channel, "utf8").toString("hex")}:mean`;
    const feature = select(builder, `Stored channel feature for ${field.name}`);
    await feature.selectOption(option);
    assert.equal(await feature.inputValue(), option);
  }
  for (const [label, value] of [
    ["Cells shared channel declaration", "BBBC039 single published DNA channel (index 0)"],
    ["Cells acquisition context", "Native uint16 intensity on the same result crop of each original TIFF. Engineering unit pitch only."],
    ["Cells comparability rationale", "The same CPU components threshold measures the stored raw-channel object means. Treatment and biological replicate identities are unknown."],
  ]) await builder.getByRole("textbox", { name: label, exact: true }).fill(value);
  await button(builder, "Create cell table").click();
  await page.waitForFunction(previous => {
    const active = document.querySelector(".study-cells")?.getAttribute("data-cells-active-table-id");
    return active && active !== previous;
  }, previousId);
  const id = await saved().getAttribute("data-cells-table-id");
  assert.match(id ?? "", /^[a-f0-9]{32}$/u);
  return id;
}

async function inspectTable(tableId, fields, selection) {
  const table = await operation("experiment_observations_get", { table_id: tableId, offset: 0, limit: 200 });
  assert.equal(table.table_id, tableId);
  assert.equal(table.total, fields.reduce((sum, field) => sum + field.rows.length, 0));
  assert.equal(table.rows.length, table.total);
  assert.equal(table.bindings.length, fields.length);
  assert.equal(table.features.length, fields.length);
  const expected = new Map();
  for (const field of fields) {
    const binding = table.bindings.find(item => item.result_id === field.result_id);
    for (const name of ["source_id", "revision_hash", "source_sha256", "label_sha256", "object_table"]) {
      assert.deepEqual(binding[name], field[name], `${field.well} ${name}`);
    }
    assert.equal(binding.review.disposition, "reviewed");
    assert.equal(binding.sample_document.data.biological_replicate, null);
    assert.equal(binding.sample_document.data.well, field.well);
    assert.equal(binding.geometry.axes, "YX");
    for (const [axis, value] of Object.entries(selection)) assert.equal(binding.selection[axis], value);
    assert.deepEqual(binding.shape, [selection.height, selection.width]);
    const feature = table.features.find(item => item.id === binding.feature_id);
    assert.equal(feature.source_id, field.source_id);
    assert.equal(feature.channel_index, 0);
    assert.equal(feature.unit, "source-intensity");
    assert.equal(feature.compartment, "object");
    assert.equal(feature.statistic, "mean");
    for (const row of field.rows) expected.set(key({ ...field, label: row.label }), [feature.id, row.mean]);
  }
  for (const row of table.rows) {
    const identity = key(row);
    assert.equal(row.status, "value");
    assert.deepEqual([row.feature_id, row.value], expected.get(identity), identity);
    assert.ok(expected.delete(identity));
  }
  assert.equal(expected.size, 0);
  return table;
}

async function showPage(table, rowOffset) {
  const size = 25;
  const offset = Math.floor(rowOffset / size) * size;
  const label = start => `Rows ${start + 1}–${Math.min(start + size, table.total)} of ${table.total} · Page ${start / size + 1} of ${Math.ceil(table.total / size)}`;
  const pageSize = select(paging(), "Cell table page size");
  if (await pageSize.inputValue() !== String(size)) await pageSize.selectOption(String(size));
  if (await button(paging(), "First").isEnabled()) await button(paging(), "First").click();
  await paging().getByText(label(0), { exact: true }).waitFor();
  for (let next = size; next <= offset; next += size) {
    await button(paging(), "Next").click();
    await paging().getByText(label(next), { exact: true }).waitFor();
  }
}

async function inspectLocation(field, selection) {
  const viewport = resultViewport(field);
  const marker = viewport.locator(`[data-located-source-id="${field.source_id}"][data-located-result-id="${field.result_id}"][data-located-revision-hash="${field.revision_hash}"][data-located-label="1"]`);
  await marker.waitFor({ state: "attached" });
  await viewport.getByText("Native pixels", { exact: true }).waitFor();
  const actual = await marker.evaluate(marker => ({ ...marker.dataset }));
  for (const axis of ["Channel", "Z", "T"]) assert.equal(actual[`located${axis}`], "0");
  const local = actual.locatedPointIndex.split(",").map(Number);
  assert.ok(field.label_one_pixels_yx.some(([y, x]) => y === local[0] && x === local[1]), "The location owns label 1 in the independent mask");
  assert.equal(actual.locatedSourcePointIndex, [local[0] + selection.y, local[1] + selection.x].join(","));
  return actual;
}

async function locate(field, selection) {
  const row = rowLocator(field, 1);
  await row.waitFor();
  const disclosure = row.locator(".scientific-number > summary");
  await disclosure.press("Enter");
  assert.equal(Number(await row.getByLabel("Exact value", { exact: true }).innerText()), field.rows.find(row => row.label === 1).mean);
  await disclosure.press("Enter");
  await button(row, `Locate object 1 in ${field.name}`).click();
  return inspectLocation(field, selection);
}

async function clickOwnedPixel(field) {
  const viewport = resultViewport(field);
  const surface = viewport.getByRole("img", { name: "Selected quantitative result region", exact: true });
  await surface.waitFor();
  assert.equal(await viewport.getByRole("checkbox", { name: "Objects", exact: true }).isChecked(), true);
  const [y, x] = field.rows.find(row => row.label === 1).point_index;
  const point = await surface.evaluate((image, { x, y }) => {
    const stage = image.closest(".large-result-viewport");
    const [left, top, width, height] = stage.dataset.region.split(",").map(Number);
    const rect = image.getBoundingClientRect();
    const px = rect.left + (x - left + 0.5) * rect.width / image.naturalWidth;
    const py = rect.top + (y - top + 0.5) * rect.height / image.naturalHeight;
    return { px, py, x, y, width, height, naturalWidth: image.naturalWidth, naturalHeight: image.naturalHeight,
      step: Number(stage.dataset.step), hittable: document.elementFromPoint(px, py) === image };
  }, { x, y });
  assert.equal(point.step, 1);
  assert.equal(point.naturalWidth, point.width);
  assert.equal(point.naturalHeight, point.height);
  assert.equal(point.hittable, true, "The independent mask-owned pixel must be reachable by the local pointer");
  await page.mouse.click(point.px, point.py);
  return point;
}

async function exportTable(tag, table, expected) {
  const destination = path.join(output, `Cells-${tag}`);
  await assert.rejects(fs.access(destination), { code: "ENOENT" });
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = async (...args) => {
      if (args.at(-1)?.title !== "Export cell table") throw new Error("Unexpected export dialog");
      return { canceled: false, filePath };
    };
  }, destination);
  await button(saved(), "Export cell table…").click();
  await saved().getByRole("status").filter({ hasText: `Saved Cells-${tag}.` }).waitFor({ timeout: 120_000 });
  receipt.hashes[`${tag}-export-manifest`] = await sha(path.join(destination, "manifest.json"));
  const readback = await oracle("verify-export", destination, expected, table.table_id);
  assert.equal(readback.object_count, table.total);
  for (const [binary, reader] of [[python, "read_report.py"], ["Rscript", "read_report.R"]]) {
    const result = await json(binary, [path.join(destination, reader), destination]);
    assert.equal(result.verified, true);
    assert.equal(result.report_hash.slice(0, 32), table.table_id);
    assert.equal(result.object_count, table.total);
    await save(`${tag}-${reader}.json`, result);
  }
  await save(`${tag}-export-verification.json`, readback);
}

try {
  const identityPath = path.join(contents, "Resources/loci-build-identity.json");
  receipt.identity = JSON.parse(await fs.readFile(identityPath, "utf8"));
  const { stdout: sourceTree } = await exec("git", ["rev-parse", `${revision}^{tree}`], { cwd: repo });
  assert.equal(receipt.identity.sourceRevision, revision);
  assert.equal(receipt.identity.sourceTree, sourceTree.trim());
  assert.equal(receipt.identity.sourceDirty, false);
  for (const file of ["MacOS/Loci", "Resources/app.asar", "Resources/bin/loci", "Resources/loci-engine/loci-engine", "Resources/loci-build-identity.json"]) {
    receipt.hashes[file] = await sha(path.join(contents, file));
  }
  receipt.hashes.driver = await sha(import.meta.filename);
  for (const file of [oraclePath, path.join(repo, "scripts/qa/experiment_observations_oracle.py"), path.join(repo, "scripts/qa/indexed_portable.py")]) {
    receipt.hashes[path.basename(file)] = await sha(file);
  }
  const fixture = await oracle("prepare", originals, sources);
  await save("fixture.json", fixture);
  const bindings = await prepareStudy(fixture);
  const original = await verifyFields("original", bindings);
  const originalOracle = await save("oracle-original.json", original);
  receipt.fields = original.map(({ rows, label_one_pixels_yx, ...field }) => ({ ...field, first: rows[0] }));
  receipt.checks.push("Publisher TIFFs, unchanged tiled copies, CPU-indexed raw pixels, all mask components and raw sums/means match the independent oracle.");
  if (prepareOnly) {
    receipt.status = "prepared";
  } else {
    const { _electron: electron } = await import("playwright");
    await openStudy(electron, original);
    const originalId = await createTable(original);
    const originalTable = await inspectTable(originalId, original, fixture.selection);
    assert.equal(originalTable.total, 172);
    await save("table-original.json", originalTable);
    const offsets = original.map(field => ({ field, offset: originalTable.rows.findIndex(row => key(row) === key({ ...field, label: 1 })) }));
    offsets.sort((a, b) => a.offset - b.offset);
    const [first, second] = offsets;
    assert.equal(first.offset, 0);
    assert.ok(second.offset >= 25);
    await showPage(originalTable, first.offset);
    const firstLocation = await locate(first.field, fixture.selection);
    assert.equal(await rowLocator(second.field, 1).count(), 0);
    const plotPoint = region(saved(), "Cell distribution and condition summary")
      .locator(`circle${compound(second.field)}[data-label="1"]`);
    await plotPoint.focus();
    await plotPoint.press("Enter");
    await rowLocator(second.field, 1).and(page.locator('[data-selected="true"]')).waitFor();
    const offPageLocation = await inspectLocation(second.field, fixture.selection);
    await showPage(originalTable, second.offset);
    const secondLocation = await locate(second.field, fixture.selection);
    assert.deepEqual(secondLocation, offPageLocation);
    assert.notEqual(firstLocation.locatedPointIndex, secondLocation.locatedPointIndex);
    await shot("01-indexed-cross-field");
    await showPage(originalTable, first.offset);
    assert.equal(await rowLocator(second.field, 1).count(), 0);
    const pixel = await clickOwnedPixel(second.field);
    await rowLocator(second.field, 1).and(page.locator('[data-selected="true"]')).waitFor();
    assert.equal(await saved().getAttribute("data-cells-table-id"), originalId);
    await shot("02-indexed-reverse-off-page");
    receipt.navigation = { first: firstLocation, second: secondLocation, off_page: offPageLocation, reverse_pixel: pixel };
    receipt.checks.push("Both compound label-1 keys opened the exact native-pixel indexed masks. A keyboard ECDF point and the second mask click independently restored its off-page row in the same table.");

    const a15 = original.find(field => field.well === "A15");
    await showPage(originalTable, offsets.find(item => item.field.well === "A15").offset);
    await locate(a15, fixture.selection);
    await selectWorkbenchTool(page, "Info");
    await clickOwnedPixel(a15);
    const inspector = region(page, "Large result objects");
    await region(inspector, "Selected quantitative object").getByRole("heading", { name: "Object #1", exact: true }).waitFor();
    await button(inspector, "Remove object in new revision").click();
    const correctedState = await waitForSnapshot(page, snapshot => snapshot?.results.some(result =>
      result.parent_id === a15.result_id && result.source_id === a15.source_id && result.object_count === 112), "A15 label-1 removal");
    const child = correctedState.results.find(result => result.parent_id === a15.result_id);
    assert.notEqual(child.revision_hash, a15.revision_hash);
    await button(inspector, "Mark reviewed").click();
    await waitForSnapshot(page, snapshot => snapshot?.results.some(result =>
      result.id === child.id && result.review?.disposition === "reviewed"), "reviewed A15 child");

    const verified = await verifyFields("corrected", [...bindings, {
      ...bindings.find(field => field.well === "A15"), count: 112, result_id: child.id, revision_hash: child.revision_hash,
      parent_id: a15.result_id, removed_label: 1,
    }]);
    assert.deepEqual(verified.slice(0, 2), original);
    const corrected = verified.filter(field => field.result_id !== a15.result_id);
    const correctedOracle = await save("oracle-corrected.json", corrected);
    assert.equal(corrected.find(field => field.well === "A15").rows.some(row => row.label === 1), false);
    await selectWorkbenchTool(page, "Study", "Cells");
    const correctedId = await createTable(corrected, originalId, a15);
    const correctedTable = await inspectTable(correctedId, corrected, fixture.selection);
    assert.equal(correctedTable.total, 171);
    await save("table-corrected.json", correctedTable);
    assert.deepEqual(await inspectTable(originalId, original, fixture.selection), originalTable);
    await shot("03-indexed-corrected-table");

    await closeApp();
    await openStudy(electron, verified);
    assert.notEqual(receipt.process_ids[0], receipt.process_ids[1]);
    const picker = select(cells(), "Saved cell table");
    for (const [tag, savedTable, fields, oracleFile] of [
      ["original", originalTable, original, originalOracle], ["corrected", correctedTable, corrected, correctedOracle],
    ]) {
      await picker.selectOption(savedTable.table_id);
      await saved().and(page.locator(`[data-cells-table-id="${savedTable.table_id}"]`)).waitFor();
      assert.deepEqual(await inspectTable(savedTable.table_id, fields, fixture.selection), savedTable);
      if (tag === "original") {
        await showPage(savedTable, offsets.find(item => item.field.well === "A15").offset);
        await locate(a15, fixture.selection);
        await shot("04-indexed-cold-original");
      }
      await exportTable(tag, savedTable, oracleFile);
    }
    receipt.tables = { original: originalId, corrected: correctedId };
    receipt.checks.push("The reviewed A15 child removes its complete label-1 component. Cold reopen preserves the original 172 rows and corrected 171 rows. Native exports match the compound-key oracle and pass both reference readers.");
    assert.deepEqual(receipt.renderer_errors, []);
    assert.deepEqual(receipt.network_requests, []);
    receipt.status = "passed";
  }
  for (const field of fixture.fields) {
    assert.equal(await sha(path.join(sources, field.name)), field.source_sha256);
    assert.equal(await sha(path.join(originals, path.basename(field.publisher_member))), field.publisher_sha256);
  }
} catch (error) {
  receipt.status = "failed";
  receipt.failure = error.stack ?? String(error);
  if (page) await shot("failure").catch(() => {});
  throw error;
} finally {
  try {
    await closeApp();
  } finally {
    receipt.completed_at = new Date().toISOString();
    await fs.writeFile(path.join(output, "receipt.json"), JSON.stringify(receipt, null, 2) + "\n", { flag: "wx" });
    console.log(output, receipt.status);
  }
}
