/** Actual public-kidney GUI actions, driven by publication-fluorescence.py's receipt.
 * Review transitions are automated gate simulations, never scientific approval.
 * Run: LOCI_PACKAGED_APP=... LOCI_FLUORESCENCE_REPORT=... LOCI_QA_OUTPUT_ROOT=... node ...
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream, promises as fs } from 'node:fs';
import path from 'node:path';
import { _electron as electron } from 'playwright';
import { selectMeasurement, selectResultSection, setRawMeasurements, selectWorkbenchTool, setSelectionField, waitForSnapshot } from './workbench-qa-helpers.mjs';

const appPath = process.env.LOCI_PACKAGED_APP;
const reportPath = process.env.LOCI_FLUORESCENCE_REPORT;
const outputRoot = process.env.LOCI_QA_OUTPUT_ROOT;
assert.ok([appPath, reportPath, outputRoot].every((s) => s && path.isAbsolute(s)),
  'Set absolute LOCI_PACKAGED_APP, LOCI_FLUORESCENCE_REPORT and LOCI_QA_OUTPUT_ROOT.');
const report = JSON.parse(await fs.readFile(reportPath, 'utf8'));
assert.equal(report.schema, 'loci.public-fluorescence-qualification/v1');
assert.equal(report.status, 'passed');
assert.equal(report.failed_check_count, 0);
assert.equal(report.completed_case_count, 5);
assert.equal(report.cases.length, 5);
assert.deepEqual(report.fixed_region, { x: 48, y: 96, width: 64, height: 64, z: 8, t: 0, c: 0, level: 0 });
const pins = {
  'kidney.tif': '80c0799bc58b08cf6eaa53ecd202305eb42fd7bc73746cb6c5064dbeae7e8476',
  'Kidney fluorescence.ome.tiff': '83f9df040b58d0d4ee175730e3087216bb313cb4d450c59ac5d612525c6c9564',
};
assert.equal(report.source_binding.sha256, pins['Kidney fluorescence.ome.tiff']);
assert.equal(report.source_manifest.selected_entries.length, 2);
for (const entry of report.source_manifest.selected_entries) {
  assert.equal(entry.sha256, pins[entry.file]);
  assert.equal(entry.licence, 'CC0-1.0');
}
const sha = async (file) => { const hash = createHash('sha256'); for await (const block of createReadStream(file)) hash.update(block); return hash.digest('hex'); };
const subset = (actual, expected, label = 'oracle') => {
  if (typeof expected === 'number') {
    assert.ok(Number.isFinite(actual), `${label}: nonfinite`);
    assert.ok(Math.abs(actual - expected) <= 1e-9 + 1e-12 * Math.abs(expected), `${label}: ${actual} != ${expected}`);
  } else if (expected && typeof expected === 'object') {
    if (Array.isArray(expected)) assert.equal(actual.length, expected.length, label);
    for (const [key, value] of Object.entries(expected)) subset(actual[key], value, `${label}.${key}`);
  } else assert.equal(actual, expected, label);
};
await fs.mkdir(outputRoot, { recursive: true });
const output = await fs.mkdtemp(path.join(outputRoot, 'run-'));
const study = path.join(output, 'SIMULATED automated fluorescence review.loci-study');
const originalDatabase = path.join(report.gui_study, 'study.sqlite3');
const originalDatabaseHash = await sha(originalDatabase);
await fs.cp(report.gui_study, study, { recursive: true, force: false, errorOnExist: true });
const executablePath = path.join(appPath, 'Contents/MacOS/Loci');
const identity = async () => ({ executable: await sha(executablePath), asar: await sha(path.join(appPath, 'Contents/Resources/app.asar')),
  worker: await sha(path.join(appPath, 'Contents/Resources/loci-engine/loci-engine')) });
const inputs = report.source_manifest.selected_entries.map((item) => ({ ...item,
  path: path.join(path.dirname(report.source_manifest.path), item.file) }));
for (const item of inputs) assert.equal(await sha(item.path), item.sha256);
const receipt = { schema: 'loci.public-fluorescence-gui/v1', status: 'running', started_at: new Date().toISOString(),
  app: appPath, build: await identity(), harness_sha256: await sha(new URL(import.meta.url)),
  oracle: { path: reportPath, sha256: await sha(reportPath), source_identity: report.identity },
  study, original_study: report.gui_study, review: 'SIMULATED automated UI transition, not human scientific approval',
  field_assay: 'Exploratory only: fixed illustrative ROI, background=65535 ADU, manual count=3; no biological truth.',
  checks: [], errors: [], gaps: ['This fixture measures channel 2. The independent source check covers all three channels.'] };
let app;
const snapshot = (page) => page.evaluate(() => window.lociResearch.getSnapshot());
const launch = async () => {
  app = await electron.launch({ executablePath, args: [`--user-data-dir=${path.join(output, 'user-data')}`], timeout: 120000 });
  const page = await app.firstWindow();
  page.on('pageerror', (error) => receipt.errors.push(error.message));
  await app.evaluate(({ BrowserWindow, dialog }, studyPath) => {
    BrowserWindow.getAllWindows()[0].setContentSize(1440, 940);
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [studyPath] });
    dialog.showMessageBox = async () => ({ response: 0, checkboxChecked: false });
  }, study);
  await page.getByRole('button', { name: 'Open study', exact: true }).click();
  await page.getByRole('main', { name: 'Research workspace' }).waitFor();
  return page;
};
const crop = async (page) => {
  await page.getByRole('button', { name: 'Original image', exact: true }).click();
  await selectWorkbenchTool(page, 'Display');
  // Shrink first so moving the crop cannot exceed source bounds.
  for (const [label, key] of [['Width', 'width'], ['Height', 'height'], ['X', 'x'], ['Y', 'y'], ['C', 'c'], ['Z', 'z']])
    await setSelectionField(page, label, report.fixed_region[key]);
  await page.getByLabel('Analysis depth', { exact: true }).selectOption('plane');
};
const newlyAdopted = async (page, before) => {
  const state = await waitForSnapshot(page, state => state?.results.filter(r => !before.includes(r.id)).length === 1, 'new public fluorescence result');
  const results = state.results.filter((r) => !before.includes(r.id));
  assert.equal(results.length, 1);
  assert.equal(results[0].source_sha256, report.source_binding.sha256);
  return results[0];
};
const readResult = async (page, id) => {
  const first = await page.evaluate((id) => window.lociResearch.execute('result', { result_id: id, offset: 0, limit: 1000 }), id);
  assert.ok(first.total_rows <= 5000, 'Fixed field result exceeds bounded QA row budget.');
  const rows = [...first.measurements];
  while (rows.length < first.total_rows) {
    const next = await page.evaluate(({ id, offset }) => window.lociResearch.execute('result', { result_id: id, offset, limit: 1000 }), { id, offset: rows.length });
    assert.equal(next.result.revision_hash, first.result.revision_hash);
    assert.equal(next.total_rows, first.total_rows);
    assert.ok(next.measurements.length > 0);
    rows.push(...next.measurements);
  }
  assert.equal(rows.length, first.total_rows);
  return { ...first, measurements: rows };
};
const exported = async (page, result, fixture, answer) => {
  await page.locator(`button[data-result-id="${result.id}"]`).click();
  await selectWorkbenchTool(page, 'Info');
  await selectResultSection(page, "Export");
  const button = page.getByRole('button', { name: 'Export result', exact: true });
  assert.equal(await button.isEnabled(), false, 'Unreviewed export must be disabled.');
  await selectResultSection(page, "Details"); await page.getByRole('button', { name: 'Mark reviewed', exact: true }).click();
  await selectResultSection(page, "Export");
  await page.waitForFunction(() => [...document.querySelectorAll('button')].some((b) => b.textContent?.trim() === 'Export result' && !b.disabled));
  const destination = path.join(output, `${fixture.name}-simulated-reviewed-export`);
  await app.evaluate(({ dialog }, target) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: target }); }, destination);
  await button.click();
  let manifest;
  for (let attempt = 0; attempt < 100; attempt++) {
    try { manifest = JSON.parse(await fs.readFile(path.join(destination, 'manifest.json'), 'utf8')); break; }
    catch (error) { if (error.code !== 'ENOENT') throw error; await new Promise((resolve) => setTimeout(resolve, 100)); }
  }
  assert.ok(manifest, 'Atomic export manifest was published.');
  for (const item of manifest.files) assert.equal(await sha(path.join(destination, item.name)), item.sha256);
  const record = JSON.parse(await fs.readFile(path.join(destination, 'result.json'), 'utf8')).result;
  assert.equal(record.id, result.id);
  assert.equal(record.revision_hash, result.revision_hash);
  assert.deepEqual(record.provenance.measurements ?? [], answer.measurements);
  for (const [key, value] of Object.entries(answer.provenance)) assert.deepEqual(record.provenance[key], value);
  // All persisted array artifacts must agree with the fixed source-run array bytes;
  // exported .npy SHA also binds exact dtype, shape and bytes through its descriptor.
  for (const [name, descriptor] of Object.entries(record.arrays)) {
    assert.equal(await sha(path.join(destination, `${name}.npy`)), descriptor.sha256);
    assert.equal(descriptor.dtype, fixture.arrays[name].dtype);
    assert.deepEqual(descriptor.shape, fixture.arrays[name].shape);
    const sourceRecord = JSON.parse(await fs.readFile(path.join(path.dirname(reportPath), fixture.name, 'result.json'), 'utf8'));
    assert.equal(descriptor.sha256, sourceRecord.arrays[name].sha256);
  }
  assert.equal((await fs.readdir(output)).some((n) => n.startsWith('.loci-export-')), false, 'No staging export remains.');
  return { destination, manifest_sha256: await sha(path.join(destination, 'manifest.json')) };
};
try {
  let page = await launch();
  const initial = await snapshot(page);
  assert.ok(initial.results.every((r) => r.review?.disposition !== 'reviewed'));
  assert.equal(initial.sources.length, 1);
  assert.equal(initial.sources[0].id, report.source_binding.id);
  const published = [];
  for (const fixture of report.cases) {
    await crop(page);
    const before = (await snapshot(page)).results.map((r) => r.id);
    if (fixture.operation === 'run_recipe') {
      await selectWorkbenchTool(page, 'Process');
      assert.equal(await page.getByLabel('Step 1 value', { exact: true }).count(), 0, 'Fresh study must start with an empty recipe.');
      await page.getByRole('button', { name: 'Add processing step', exact: true }).click();
      await page.getByRole('button', { name: 'Subtract constant', exact: true }).click();
      await setSelectionField(page, 'Step 1 value', 65535);
      await page.getByRole('button', { name: 'Preview recipe', exact: true }).click();
      await selectWorkbenchTool(page, 'Analyze');
      await setSelectionField(page, 'Threshold', -64535);
      await page.getByLabel('Segmentation method', { exact: true }).selectOption('components');
      await page.getByLabel('Object foreground', { exact: true }).selectOption('bright');
      await setSelectionField(page, 'Minimum object measure', 0);
      await page.getByRole('checkbox', { name: 'Exclude border objects', exact: true }).setChecked(false);
      await setRawMeasurements(page, [1]);
      await page.getByRole('button', { name: 'Run recipe', exact: true }).click();
    } else {
      await selectWorkbenchTool(page, 'Quantify');
      if (fixture.operation === 'puncta_run') {
        await selectMeasurement(page, "Puncta");
        const r = fixture.request;
        // publication-fluorescence.py verifies the pinned source's micrometre calibration.
        for (const [label, value] of [['LoG sigma (µm)', r.sigma], ['LoG response threshold', r.response_threshold],
          ['Raw intensity threshold (source values)', r.raw_threshold], ['Minimum peak separation (µm)', r.minimum_distance], ['Aperture radius (µm)', r.aperture_radius]])
          await page.getByLabel(label, { exact: true }).fill(String(value));
        await page.getByRole('checkbox', { name: 'Exclude peaks whose aperture touches the crop border', exact: true }).setChecked(r.exclude_border);
        await page.getByLabel('Puncta control and assumptions', { exact: true }).fill(r.control);
        await page.getByRole('button', { name: 'Preview puncta candidates', exact: true }).click();
        const adopt = page.getByRole('button', { name: 'Adopt unchanged puncta request', exact: true });
        await page.waitForFunction(() => [...document.querySelectorAll('button')].some((b) => b.textContent?.trim() === 'Adopt unchanged puncta request' && !b.disabled));
        assert.deepEqual((await snapshot(page)).results.map((r) => r.id), before, 'Preview must not publish results.');
        // Editing a setting invalidates adoption; restore and explicitly preview again.
        await page.getByLabel('LoG response threshold', { exact: true }).fill(String(r.response_threshold + 1));
        await page.waitForFunction(() => [...document.querySelectorAll('button')].some((b) => b.textContent?.trim() === 'Adopt unchanged puncta request' && b.disabled));
        assert.equal(await adopt.isEnabled(), false);
        await page.getByLabel('LoG response threshold', { exact: true }).fill(String(r.response_threshold));
        await page.getByRole('button', { name: 'Preview puncta candidates', exact: true }).click();
        await page.waitForFunction(() => [...document.querySelectorAll('button')].some((b) => b.textContent?.trim() === 'Adopt unchanged puncta request' && !b.disabled));
        await adopt.click();
      } else if (fixture.operation === 'colocalisation_run') {
        await selectMeasurement(page, "Colocalisation");
        const r = fixture.request;
        await page.getByLabel('First colocalisation channel', { exact: true }).selectOption(String(r.first_channel));
        await page.getByLabel('Second colocalisation channel', { exact: true }).selectOption(String(r.second_channel));
        await page.getByLabel('First colocalisation threshold', { exact: true }).fill(String(r.threshold_first));
        await page.getByLabel('Second colocalisation threshold', { exact: true }).fill(String(r.threshold_second));
        await page.getByLabel('Colocalisation controls and assumptions', { exact: true }).fill(r.control);
        await page.getByRole('button', { name: 'Run and adopt colocalisation', exact: true }).click();
      } else {
        assert.equal(fixture.operation, 'field_assay_run');
        await selectMeasurement(page, "Field assay");
        const r = fixture.request;
        await page.getByLabel('Nuclear channel', { exact: true }).selectOption('0');
        await page.getByLabel('Signal channel', { exact: true }).selectOption('1');
        await page.getByLabel('Focus region selection', { exact: true }).selectOption(r.focus_annotation_id);
        await page.getByLabel('Background estimation', { exact: true }).selectOption('value');
        await page.getByLabel('Background (ADU)', { exact: true }).fill('65535');
        await page.getByLabel('Background estimator', { exact: true }).selectOption('median');
        await page.getByLabel('Segmentation method', { exact: true }).selectOption('manual');
        for (const [label, value] of [['Manual threshold', 1000], ['Minimum nucleus area (pixels)', 10], ['Maximum nucleus area (pixels)', 5000], ['Watershed minimum peak distance (px)', 5]])
          await page.getByLabel(label, { exact: true }).fill(String(value));
        await page.getByRole('checkbox', { name: 'Exclude boundary-touching nuclei', exact: true }).setChecked(true);
        await page.getByLabel('Count mode', { exact: true }).selectOption('override');
        await page.getByLabel('Manual count override value', { exact: true }).fill('3');
        await page.getByRole('button', { name: 'Preview field assay', exact: true }).click();
        await page.getByRole('heading', { name: 'Assay quantification preview', exact: true }).waitFor();
        assert.deepEqual((await snapshot(page)).results.map((r) => r.id), before);
        const signed = page.locator('.field-assay-preview-results .research-kv').getByText('Signed corrected total', { exact: true }).locator('..').locator('dd');
        subset(Number((await signed.textContent()).replace(/[^0-9.-]/g, '')), fixture.oracle.summary.integrated_signal_minus_background_adu, 'visible signed integral');
        // Save exploratory; never click the scientific approval control.
        assert.equal(await page.getByRole('button', { name: 'Approve & save', exact: true }).isEnabled(), false);
        await page.getByRole('button', { name: 'Save exploratory', exact: true }).click();
      }
    }
    const result = await newlyAdopted(page, before);
    const answer = await readResult(page, result.id);
    assert.deepEqual(answer.provenance.selection, fixture.request.selection ?? { x: 0, y: 0, width: 512, height: 512, c: 1, z: 8, t: 0, level: 0 });
    const oracle = fixture.gui_oracle ?? fixture.oracle;
    if (oracle.measurements) subset(answer.measurements, oracle.measurements, fixture.name);
    if (oracle.peaks) subset(answer.provenance.peaks, oracle.peaks, `${fixture.name}.peaks`);
    if (oracle.metrics) {
      subset(answer.provenance.colocalisation, oracle.metrics, fixture.name);
      if (fixture.name.endsWith('empty-threshold')) {
        await page.getByText('not defined', { exact: true }).first().waitFor({ state: 'visible' });
        assert.equal(await page.getByText('not defined', { exact: true }).count(), 2);
      }
    }
    if (oracle.summary) subset(answer.provenance.summary, oracle.summary, fixture.name);
    if (fixture.operation === 'run_recipe') {
      subset(answer.provenance.recipe, { segmentation: fixture.gui_recipe.segmentation, measurement_channels: [1], gates: [], working_bytes: report.working_bytes });
      subset(answer.provenance.processing, [{ op: 'subtract_constant', value: 65535, clip_negative: false }]);
    }
    if (fixture.operation === 'puncta_run') subset(answer.provenance.puncta, Object.fromEntries(Object.entries(fixture.request).filter(([k]) => !['source_id', 'selection', 'working_bytes'].includes(k))));
    await page.screenshot({ path: path.join(output, `${fixture.name}-actual-ui.png`), animations: 'disabled' });
    const publication = await exported(page, result, fixture, answer);
    published.push({ result, measurements: answer.measurements, provenance: answer.provenance });
    receipt.checks.push({ name: `${fixture.name}-actual-ui-oracle-simulated-review-export`, result_id: result.id, revision_hash: result.revision_hash,
      request_from_persisted_provenance: answer.provenance, export: publication });
  }
  await app.close(); app = null;
  page = await launch();
  const reopened = await snapshot(page);
  for (const saved of published) {
    const retained = reopened.results.find((r) => r.id === saved.result.id);
    assert.equal(retained.revision_hash, saved.result.revision_hash);
    assert.equal(retained.review.disposition, 'reviewed');
    const answer = await readResult(page, retained.id);
    assert.deepEqual(answer.measurements, saved.measurements);
    assert.deepEqual(answer.provenance, saved.provenance);
  }
  assert.equal(await sha(originalDatabase), originalDatabaseHash, 'Original unreviewed study changed.');
  for (const item of inputs) assert.equal(await sha(item.path), item.sha256);
  assert.deepEqual(await identity(), receipt.build);
  assert.deepEqual(receipt.errors, []);
  receipt.checks.push({ name: 'cold-reopen-exact-identities-numbers-and-simulated-reviews-source-immutable', count: published.length });
  receipt.status = 'passed';
} catch (error) {
  receipt.status = 'failed'; receipt.failure = error.stack ?? String(error); process.exitCode = 1;
  if (app) await app.firstWindow().then((p) => p.screenshot({ path: path.join(output, 'failure.png') })).catch(() => {});
} finally {
  await app?.close().catch((error) => { receipt.close_error = String(error); receipt.status = 'failed'; process.exitCode = 1; });
  receipt.finished_at = new Date().toISOString();
  await fs.writeFile(path.join(output, 'receipt.json'), JSON.stringify(receipt, null, 2));
  console.log(JSON.stringify({ status: receipt.status, output, checks: receipt.checks.length, failure: receipt.failure }));
}
