/** Public-pixel primitives/registration GUI; review transitions are QA simulations. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream, promises as fs } from 'node:fs';
import path from 'node:path';
import { _electron as electron } from 'playwright';
import { selectMeasurement, selectResultSection, setRawMeasurements, selectWorkbenchTool, setSelectionField } from './workbench-qa-helpers.mjs';

const appPath = process.env.LOCI_PACKAGED_APP;
const reportPath = process.env.LOCI_PROCESSING_REPORT;
const outputRoot = process.env.LOCI_QA_OUTPUT_ROOT;
assert.ok([appPath, reportPath, outputRoot].every((s) => s && path.isAbsolute(s)),
  'Set absolute LOCI_PACKAGED_APP, LOCI_PROCESSING_REPORT and LOCI_QA_OUTPUT_ROOT.');
const report = JSON.parse(await fs.readFile(reportPath, 'utf8'));
assert.equal(report.schema, 'loci.public-processing-qualification/v1');
assert.equal(report.status, 'passed');
assert.equal(report.failed_check_count, 0);
assert.equal(report.cases.length, 18);
const pins = { 'kidney.tif': '80c0799bc58b08cf6eaa53ecd202305eb42fd7bc73746cb6c5064dbeae7e8476',
  'Kidney fluorescence.ome.tiff': '83f9df040b58d0d4ee175730e3087216bb313cb4d450c59ac5d612525c6c9564' };
assert.equal(report.source_binding.sha256, pins['Kidney fluorescence.ome.tiff']);
const sha = async (file) => { const h = createHash('sha256'); for await (const b of createReadStream(file)) h.update(b); return h.digest('hex'); };
const subset = (actual, expected, name = 'oracle') => {
  if (typeof expected === 'number') {
    assert.ok(Number.isFinite(actual), `${name}: nonfinite`);
    assert.ok(Math.abs(actual - expected) <= 1e-9 + 1e-12 * Math.abs(expected), `${name}: ${actual} != ${expected}`);
  } else if (expected && typeof expected === 'object') {
    if (Array.isArray(expected)) assert.equal(actual.length, expected.length, name);
    for (const [key, value] of Object.entries(expected)) subset(actual[key], value, `${name}.${key}`);
  } else assert.equal(actual, expected, name);
};
const sourceFiles = report.source_manifest.selected_entries.map((e) => {
  assert.equal(e.sha256, pins[e.file]); assert.equal(e.licence, 'CC0-1.0');
  return { path: path.join(path.dirname(report.source_manifest.path), e.file), sha256: e.sha256 };
}).concat(report.authored_controls.map((c) => ({ path: c.path, sha256: c.sha256 })));
for (const file of sourceFiles) assert.equal(await sha(file.path), file.sha256);
await fs.mkdir(outputRoot, { recursive: true });
const output = await fs.mkdtemp(path.join(outputRoot, 'run-'));
const study = path.join(output, 'SIMULATED automated processing review.loci-study');
const originalDatabase = path.join(report.gui_study, 'study.sqlite3');
const originalDatabaseHash = await sha(originalDatabase);
await fs.cp(report.gui_study, study, { recursive: true, force: false, errorOnExist: true });
const executablePath = path.join(appPath, 'Contents/MacOS/Loci');
const identity = async () => ({ executable: await sha(executablePath), asar: await sha(path.join(appPath, 'Contents/Resources/app.asar')),
  worker: await sha(path.join(appPath, 'Contents/Resources/loci-engine/loci-engine')) });
const receipt = { schema: 'loci.public-processing-gui/v1', status: 'running', started_at: new Date().toISOString(),
  app: appPath, build: await identity(), harness_sha256: await sha(new URL(import.meta.url)),
  source_receipt: { path: reportPath, sha256: await sha(reportPath), identity: report.identity }, study,
  review: 'SIMULATED automated UI gate transition, never human scientific approval',
  meaning: report.meaning, checks: [], errors: [], gaps: report.gaps.filter((g) => !g.startsWith('Source evidence only')) };
let app;
const snapshot = (p) => p.evaluate(() => window.lociResearch.getSnapshot());
const launch = async () => {
  app = await electron.launch({ executablePath, args: [`--user-data-dir=${path.join(output, 'user-data')}`], timeout: 120000 });
  const p = await app.firstWindow();
  p.on('pageerror', (e) => receipt.errors.push(e.message));
  await app.evaluate(({ BrowserWindow, dialog }, study) => {
    BrowserWindow.getAllWindows()[0].setContentSize(1440, 940);
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [study] });
    dialog.showMessageBox = async () => ({ response: 0, checkboxChecked: false });
  }, study);
  await p.getByRole('button', { name: 'Open study', exact: true }).click();
  await p.getByRole('main', { name: 'Research workspace' }).waitFor();
  await p.locator(`.research-source-item[data-source-id="${report.source_binding.id}"]`).click();
  return p;
};
const newlyAdopted = async (p, before) => {
  for (let attempt = 0; attempt < 200; attempt++) {
    const created = (await snapshot(p)).results.filter((r) => !before.includes(r.id));
    assert.ok(created.length <= 1, 'One action unexpectedly published multiple results.');
    if (created.length === 1) return created[0];
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('Actual UI action did not publish its immutable result within the bounded wait.');
};
const read = async (p, id) => {
  const first = await p.evaluate((id) => window.lociResearch.execute('result', { result_id: id, offset: 0, limit: 1000 }), id);
  assert.ok(first.total_rows <= 5000, 'Bounded row budget exceeded.');
  const rows = [...first.measurements];
  while (rows.length < first.total_rows) {
    const next = await p.evaluate(({ id, offset }) => window.lociResearch.execute('result', { result_id: id, offset, limit: 1000 }), { id, offset: rows.length });
    assert.equal(next.result.revision_hash, first.result.revision_hash); assert.equal(next.total_rows, first.total_rows);
    assert.ok(next.measurements.length); rows.push(...next.measurements);
  }
  assert.equal(rows.length, first.total_rows);
  return { ...first, measurements: rows };
};
const crop = async (p, s) => {
  await p.getByRole('button', { name: 'Original image', exact: true }).click();
  await selectWorkbenchTool(p, 'Display');
  await p.getByLabel('Analysis depth', { exact: true }).selectOption('plane');
  for (const [label, key] of [['Width', 'width'], ['Height', 'height'], ['X', 'x'], ['Y', 'y'], ['C', 'c'], ['Z', 'z']])
    await setSelectionField(p, label, s[key]);
  if (s.z_stop !== undefined) {
    await p.getByLabel('Analysis depth', { exact: true }).selectOption('volume');
    await setSelectionField(p, 'Z stop', s.z_stop);
  }
};
const processing = async (p, fixture) => {
  await crop(p, fixture.request.selection);
  // Remove flat-field references via their own control; deleting its step alone
  // would leave an unused reference binding and correctly fail backend validation.
  await selectWorkbenchTool(p, 'Quantify');
  await selectMeasurement(p, "Recipe & marker gates");
  const flatRemove = p.getByRole('button', { name: 'Remove flat-field step', exact: true });
  if (await flatRemove.count()) await flatRemove.click();
  await selectWorkbenchTool(p, 'Process');
  const stepToggle = p.locator('.preprocess-step-toggle');
  const remove = p.getByRole('button', { name: /^Remove (gaussian|median|opening|closing|subtract_background|subtract_constant|flatfield)$/ });
  while (await stepToggle.count()) {
    if ((await stepToggle.first().getAttribute('aria-expanded')) !== 'true') {
      await stepToggle.first().click();
    }
    await remove.first().click();
  }
  const step = fixture.request.recipe.steps[0];
  if (step.op === 'flatfield') {
    await selectWorkbenchTool(p, 'Quantify');
    await selectMeasurement(p, "Recipe & marker gates");
    const refs = fixture.request.recipe.references;
    await p.getByLabel('Flat-field source', { exact: true }).selectOption(refs.flatfield.source_id);
    await p.getByLabel('Flat-field channel', { exact: true }).fill('0');
    await p.getByLabel('Dark-field source', { exact: true }).selectOption(refs.darkfield.source_id);
    await p.getByLabel('Dark-field channel', { exact: true }).fill('0');
    await p.getByRole('button', { name: 'Bind flat-field step', exact: true }).click();
    await selectWorkbenchTool(p, 'Process');
  } else {
    const stepLabels = {
      gaussian: 'Gaussian blur',
      median: 'Median filter',
      subtract_background: 'Background subtraction',
      subtract_constant: 'Subtract constant',
      opening: 'Morphological opening',
      closing: 'Morphological closing',
    };
    await p.getByRole('button', { name: 'Add processing step', exact: true }).click();
    await p.getByRole('button', { name: stepLabels[step.op] ?? step.op.replaceAll('_', ' '), exact: true }).click();
    const parameter = step.sigma !== undefined ? 'sigma' : step.radius !== undefined ? 'radius' : 'value';
    await setSelectionField(p, `Step 1 ${parameter}`, step[parameter]);
  }
  await p.getByRole('button', { name: 'Preview recipe', exact: true }).click();
  await selectWorkbenchTool(p, 'Analyze');
  await setSelectionField(p, 'Threshold', 1000);
  await p.getByLabel('Segmentation method', { exact: true }).selectOption('components');
  await p.getByLabel('Object foreground', { exact: true }).selectOption('bright');
  await setSelectionField(p, 'Minimum object measure', 0);
  await p.getByRole('checkbox', { name: 'Exclude border objects', exact: true }).setChecked(false);
  await setRawMeasurements(p, [0]);
  await selectWorkbenchTool(p, 'Quantify');
  await selectMeasurement(p, "Recipe & marker gates");
  const channels = p.getByRole('group', { name: 'Raw measurement channels', exact: true }).getByRole('checkbox');
  await channels.nth(2).waitFor();
  assert.equal(await channels.count(), 3);
  for (const channel of await channels.all()) await channel.setChecked(true);
  await selectWorkbenchTool(p, 'Analyze');
  await p.getByRole('button', { name: 'Run recipe', exact: true }).click();
};
const registration = async (p, fixture) => {
  await selectWorkbenchTool(p, 'Registration');
  await p.getByRole('tab', { name: 'Register', exact: true }).click();
  const r = fixture.request;
  await p.getByLabel('Registration fixed result', { exact: true }).selectOption(r.fixed.result_id);
  await p.getByLabel('Registration moving result', { exact: true }).selectOption(r.moving.result_id);
  await p.getByLabel('Registration fixed array', { exact: true }).selectOption('image');
  await p.getByLabel('Registration moving array', { exact: true }).selectOption('image');
  await p.getByLabel('Registration method', { exact: true }).selectOption(r.method);
  const fields = r.method === 'translation_phase_correlation'
    ? [['Registration upsample factor', 'upsample_factor'], ['Registration minimum normalized correlation', 'min_normalized_correlation']]
    : [['Rigid iterations', 'iterations'], ['Rigid learning rate', 'learning_rate'], ['Rigid minimum step', 'minimum_step'], ['Rigid minimum correlation', 'min_correlation'], ['Rigid minimum overlap', 'min_overlap']];
  for (const [label, key] of fields) await p.getByLabel(label, { exact: true }).fill(String(r.settings[key]));
  await p.getByLabel('Registration scalar interpolation', { exact: true }).selectOption('linear');
  await p.getByLabel('Include moving labels', { exact: true }).setChecked(true);
  await p.getByLabel('Registration working-memory budget', { exact: true }).selectOption(String(report.working_bytes));
  const before = (await snapshot(p)).results.map((r) => r.id);
  const preview = p.getByRole('region', { name: 'Exact registration preview', exact: true });
  const button = p.getByRole('button', { name: 'Preview registration', exact: true });
  await button.click(); await preview.waitFor();
  await p.waitForFunction(() => [...document.querySelectorAll('button')].some((b) => b.textContent?.trim() === 'Apply registration' && !b.disabled));
  assert.deepEqual((await snapshot(p)).results.map((r) => r.id), before, 'Registration preview must not publish.');
  const edited = fields[0][0];
  const original = String(r.settings[fields[0][1]]);
  await p.getByLabel(edited, { exact: true }).fill(String(Number(original) + 1));
  await p.waitForFunction(() => [...document.querySelectorAll('button')].some((b) => b.textContent?.trim() === 'Apply registration' && b.disabled));
  await preview.waitFor({ state: 'detached' });
  assert.equal(await preview.count(), 0, 'Settings edit must discard the exact preview.');
  await p.getByLabel(edited, { exact: true }).fill(original);
  await button.click(); await preview.waitFor();
  await p.waitForFunction(() => [...document.querySelectorAll('button')].some((b) => b.textContent?.trim() === 'Apply registration' && !b.disabled));
  const values = (await preview.locator('table td').allTextContents()).map(Number);
  subset(values, fixture.preview.preview.transform.moving_to_fixed.homogeneous_matrix.flat(), `${fixture.name}.visible_matrix`);
  await preview.locator('details > summary').click();
  assert.equal(await preview.locator('code').textContent(), fixture.preview.preview_sha256);
  await preview.locator('details > summary').click();
  await p.getByRole('button', { name: 'Apply registration', exact: true }).click();
};
const grid = async (p, fixture) => {
  await selectWorkbenchTool(p, 'Registration');
  await p.getByRole('tab', { name: 'Resample grid', exact: true }).click();
  const r = fixture.request;
  await p.getByLabel('Grid parent result', { exact: true }).selectOption(r.parent.result_id);
  await p.getByLabel('Grid parent array', { exact: true }).selectOption('image');
  for (const [label, key] of [['Grid crop start', 'start'], ['Grid output shape', 'shape'], ['Grid physical spacing', 'spacing']])
    await p.getByLabel(label, { exact: true }).fill(r.grid[key].join(', '));
  await p.getByLabel('Grid scalar interpolation', { exact: true }).selectOption('linear');
  await p.getByLabel('Include parent labels', { exact: true }).setChecked(true);
  await p.getByLabel('Grid working-memory budget', { exact: true }).selectOption(String(report.working_bytes));
  await p.getByRole('button', { name: 'Create resampled result', exact: true }).click();
};
const exportResult = async (p, fixture, result, answer) => {
  await p.locator(`.research-sources [data-result-id="${result.id}"]`).click();
  await selectWorkbenchTool(p, 'Info');
  await selectResultSection(p, "Export");
  const button = p.getByRole('button', { name: 'Export result', exact: true });
  assert.equal(await button.isEnabled(), false);
  await selectResultSection(p, "Details"); await p.getByRole('button', { name: 'Mark reviewed', exact: true }).click();
  await selectResultSection(p, "Export");
  await p.waitForFunction(() => [...document.querySelectorAll('button')].some((b) => b.textContent?.trim() === 'Export result' && !b.disabled));
  const destination = path.join(output, `${fixture.name}-simulated-reviewed-export`);
  await app.evaluate(({ dialog }, destination) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: destination }); }, destination);
  await button.click();
  let manifest;
  for (let i = 0; i < 100; i++) {
    try { manifest = JSON.parse(await fs.readFile(path.join(destination, 'manifest.json'), 'utf8')); break; }
    catch (e) { if (e.code !== 'ENOENT') throw e; await new Promise((r) => setTimeout(r, 100)); }
  }
  assert.ok(manifest, 'Atomic export manifest absent.');
  for (const file of manifest.files) assert.equal(await sha(path.join(destination, file.name)), file.sha256);
  const exported = JSON.parse(await fs.readFile(path.join(destination, 'result.json'), 'utf8')).result;
  assert.equal(exported.id, result.id); assert.equal(exported.revision_hash, result.revision_hash);
  assert.deepEqual(exported.provenance.measurements, answer.measurements);
  for (const [key, value] of Object.entries(answer.provenance)) assert.deepEqual(exported.provenance[key], value);
  const source = JSON.parse(await fs.readFile(path.join(path.dirname(reportPath), fixture.name, 'result.json'), 'utf8'));
  for (const [name, descriptor] of Object.entries(exported.arrays)) {
    assert.equal(await sha(path.join(destination, `${name}.npy`)), descriptor.sha256);
    assert.equal(descriptor.sha256, source.arrays[name].sha256);
    assert.equal(descriptor.dtype, fixture.arrays[name].dtype); assert.deepEqual(descriptor.shape, fixture.arrays[name].shape);
  }
  assert.equal((await fs.readdir(output)).some((n) => n.startsWith('.loci-export-')), false);
  return { destination, manifest_sha256: await sha(path.join(destination, 'manifest.json')) };
};
try {
  let p = await launch();
  assert.ok((await snapshot(p)).results.every((r) => r.review?.disposition !== 'reviewed'));
  const published = [];
  for (const fixture of report.cases) {
    const before = (await snapshot(p)).results.map((r) => r.id);
    if (fixture.operation === 'run_recipe') await processing(p, fixture);
    else if (fixture.operation === 'registration_run') await registration(p, fixture);
    else { assert.equal(fixture.operation, 'resample_grid'); await grid(p, fixture); }
    const result = await newlyAdopted(p, before);
    assert.equal(result.source_sha256, report.source_binding.sha256);
    const answer = await read(p, result.id);
    subset(answer.measurements, (fixture.gui_oracle ?? fixture.oracle).measurements, fixture.name);
    if (fixture.operation === 'run_recipe') {
      assert.deepEqual(answer.provenance.selection, fixture.request.selection);
      subset(answer.provenance.recipe, { ...fixture.gui_recipe, steps: fixture.gui_recipe.steps.map(({ clip_negative, ...step }) => step) });
      if (fixture.request.recipe.steps[0].op === 'flatfield') {
        assert.equal(answer.provenance.references.flatfield.source_id, fixture.request.recipe.references.flatfield.source_id);
        assert.equal(answer.provenance.references.darkfield.source_id, fixture.request.recipe.references.darkfield.source_id);
      }
    } else if (fixture.operation === 'registration_run') {
      assert.equal(result.parent_id, fixture.request.moving.result_id);
      assert.equal(answer.provenance.registration_preview.sha256, fixture.preview.preview_sha256);
      assert.deepEqual(answer.provenance.registration_preview.receipt, fixture.preview.preview);
    } else {
      assert.equal(result.parent_id, fixture.request.parent.result_id);
      assert.deepEqual(answer.provenance.output_grid.request, fixture.request.grid);
    }
    await p.screenshot({ path: path.join(output, `${fixture.name}-actual-ui.png`), animations: 'disabled' });
    const exported = await exportResult(p, fixture, result, answer);
    published.push({ result, answer });
    receipt.checks.push({ name: `${fixture.name}-actual-controls-oracle-simulated-review-export`, result_id: result.id,
      revision_hash: result.revision_hash, provenance: answer.provenance, export: exported });
  }
  await app.close(); app = null;
  p = await launch();
  const reopened = await snapshot(p);
  for (const saved of published) {
    const r = reopened.results.find((r) => r.id === saved.result.id);
    assert.equal(r.revision_hash, saved.result.revision_hash); assert.equal(r.review.disposition, 'reviewed');
    const answer = await read(p, r.id);
    assert.deepEqual(answer.measurements, saved.answer.measurements); assert.deepEqual(answer.provenance, saved.answer.provenance);
  }
  assert.equal(await sha(originalDatabase), originalDatabaseHash);
  for (const file of sourceFiles) assert.equal(await sha(file.path), file.sha256);
  assert.deepEqual(await identity(), receipt.build); assert.deepEqual(receipt.errors, []);
  receipt.checks.push({ name: 'cold-reopen-exact-identities-numbers-simulated-reviews-and-immutable-sources', count: published.length });
  receipt.status = 'passed';
} catch (e) {
  receipt.status = 'failed'; receipt.failure = e.stack ?? String(e); process.exitCode = 1;
  if (app) await app.firstWindow().then((p) => p.screenshot({ path: path.join(output, 'failure.png') })).catch(() => {});
} finally {
  await app?.close().catch((e) => { receipt.close_error = String(e); receipt.status = 'failed'; process.exitCode = 1; });
  receipt.finished_at = new Date().toISOString();
  await fs.writeFile(path.join(output, 'receipt.json'), JSON.stringify(receipt, null, 2));
  console.log(JSON.stringify({ status: receipt.status, output, checks: receipt.checks.length, failure: receipt.failure }));
}
