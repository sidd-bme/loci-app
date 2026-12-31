/** Public CZI/ND2/LIF conversion via actual controls, then SIMULATED review/export.
 * LOCI_PACKAGED_APP, LOCI_VENDOR_REPORT, LOCI_QA_OUTPUT_ROOT must be absolute.
 * The source receipt supplies exact verified local input/runtime paths and oracles.
 * Use --expect-jpeg-xr only with the positive four-file receipt. By default
 * require the failed JPEG-XR conversion and verify it leaves no study output.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream, promises as fs } from 'node:fs';
import path from 'node:path';
import { _electron as electron } from 'playwright';
import { selectResultSection, setRawMeasurements, selectWorkbenchTool, setSelectionField, waitForSnapshot } from './workbench-qa-helpers.mjs';

const required = name => { const value = process.env[name]; assert.ok(value && path.isAbsolute(value), `Set absolute ${name}`); return value; };
const appPath = required('LOCI_PACKAGED_APP');
const reportPath = required('LOCI_VENDOR_REPORT');
const outputRoot = required('LOCI_QA_OUTPUT_ROOT');
const report = JSON.parse(await fs.readFile(reportPath, 'utf8'));
assert.equal(report.schema, 'loci.public-vendor-qualification/v1');
const jpegXr = process.argv.includes('--expect-jpeg-xr');
const expected = jpegXr ? ['czi', 'nd2', 'lif', 'czi-palm'] : ['nd2', 'lif', 'czi-palm'];
assert.equal(report.status, jpegXr ? 'passed' : 'passed-with-gaps');
assert.equal(report.failed_check_count, 0);
assert.equal(report.completed_case_count, expected.length);
assert.deepEqual(report.cases.map(c => c.name), expected);
assert.deepEqual(report.unsupported_cases.map(c => c.name), jpegXr ? [] : ['czi']);
const imageCrop = jpegXr ? report.cases[0] : report.unsupported_cases[0];
assert.deepEqual(imageCrop.request.crop, { x: 16360, y: 10330, width: 32, height: 24 });
if (jpegXr) assert.equal(imageCrop.conversion.artifact.pixel_sha256,
  'd4f113643caf4c1fa0a7450081dc670afd94012de85a22fef6f7476e10a38fc1');
const pins = {
  czi: '1e19c9c0cf5f067404bc0483c3ff608cc3ddb67dcfb39765ae91b5a50996d29e',
  nd2: '77c921fa2d3ebce182c261d28790de97d119062e550029b5e501d6200720eb0d',
  lif: 'a4bc49b2fb9f1adf3a66872d01e1450db1d898fc7f4d2386aefa28836c2ec419',
  'czi-palm': '309ba0942eedbed3004adf571cfae146a05cb6e1de4514b3644b07e82f9858c3',
};
const jarPin = 'c6e60665d53a334b66e4d635340151f403dfe57a64704c573dd4c03b873befb9';
const sha = async file => { const hash = createHash('sha256'); for await (const block of createReadStream(file)) hash.update(block); return hash.digest('hex'); };
const subset = (actual, expected, label = 'oracle') => {
  if (typeof expected === 'number') assert.ok(Number.isFinite(actual) && Math.abs(actual - expected) <= 1e-9 + 1e-12 * Math.abs(expected), `${label}: ${actual} != ${expected}`);
  else if (expected && typeof expected === 'object') {
    assert.ok(actual && typeof actual === 'object', label);
    if (Array.isArray(expected)) assert.equal(actual.length, expected.length, label);
    for (const [key, value] of Object.entries(expected)) subset(actual[key], value, `${label}.${key}`);
  } else assert.equal(actual, expected, label);
};
for (const input of report.inputs) {
  assert.equal(input.licence, 'CC-BY-4.0'); assert.equal(input.identity.sha256, pins[input.format]);
  assert.equal(await sha(input.path), pins[input.format]);
}
assert.equal(await sha(report.runtime_inputs.jar), jarPin);
assert.equal(await sha(report.runtime_inputs.java), report.runtime_inputs.java_identity.sha256);
assert.deepEqual(report.initial_probe_request, { series: 0, c: 0, z: 0, t: 0, crop: { x: 50, y: 60, width: 32, height: 24 }, heap_mib: 512, timeout_seconds: 120, max_output_bytes: 16 << 20 });
const within = (parent, candidate) => { const relative = path.relative(parent, candidate); return !relative || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative)); };
const repo = path.resolve(import.meta.dirname, '../..');
if (within(repo, outputRoot)) assert.ok(within(path.join(repo, '.loci/evidence'), outputRoot), 'Repository-local output must be ignored .loci/evidence.');
for (const input of [...report.inputs.map(i => i.path), reportPath, report.gui_study, report.runtime_inputs.jar, report.runtime_inputs.java])
  assert.equal(within(outputRoot, input), false, 'Inputs must be separate from GUI output.');
await fs.mkdir(outputRoot, { recursive: true });
const output = await fs.mkdtemp(path.join(outputRoot, 'run-'));
const study = path.join(output, 'SIMULATED automated vendor review.loci-study');
const originalDatabase = path.join(report.gui_study, 'study.sqlite3');
const originalDatabaseHash = await sha(originalDatabase);
await fs.cp(report.gui_study, study, { recursive: true, errorOnExist: true, force: false });
const executablePath = path.join(appPath, 'Contents/MacOS/Loci');
const receipt = { schema: 'loci.public-vendor-gui/v1', status: 'running', started_at: new Date().toISOString(),
  oracle: { path: reportPath, sha256: await sha(reportPath), source_identity: report.identity },
  package: { executable: await sha(executablePath), asar: await sha(path.join(appPath, 'Contents/Resources/app.asar')),
    worker: await sha(path.join(appPath, 'Contents/Resources/loci-engine/loci-engine')) },
  harness_sha256: await sha(new URL(import.meta.url)), study, original_study: report.gui_study,
  review: 'SIMULATED automated UI gate transition; not human scientific approval', checks: [], errors: [],
  gaps: ['One nonconstant 32×24 scalar crop per converted file. The TIFF oracle shares the Bio-Formats decoder. No biological accuracy or whole-file claim.'],
  dialog_calls: [] };
let app;
let page;
const snapshot = p => p.evaluate(() => window.lociResearch.getSnapshot());
const launch = async () => {
  app = await electron.launch({ executablePath, args: [`--user-data-dir=${path.join(output, 'user-data')}`], timeout: 120000 });
  page = await app.firstWindow();
  page.on('pageerror', error => receipt.errors.push(error.message));
  await app.evaluate(({ BrowserWindow, dialog }, target) => {
    BrowserWindow.getAllWindows()[0].setContentSize(1440, 940);
    dialog.showOpenDialog = async (...args) => {
      if (String(args.at(-1)?.title).includes('vendor')) throw new Error('Vendor picker not bound');
      return { canceled: false, filePaths: [target] };
    };
    dialog.showMessageBox = async () => ({ response: 0, checkboxChecked: false });
  }, study);
  await page.getByRole('button', { name: 'Open study', exact: true }).click();
  await page.getByRole('main', { name: 'Research workspace' }).waitFor();
};
const picker = async (input, destination) => app.evaluate(({ dialog }, values) => {
  globalThis.__vendorCalls = [];
  dialog.showOpenDialog = async (...args) => {
    const title = args.at(-1)?.title;
    const exact = { 'Choose a vendor image': values.input,
      'Select the verified Bio-Formats 8.5.0 package JAR': values.jar,
      'Select your installed Java executable': values.java };
    if (!(title in exact)) throw new Error(`Unexpected open picker: ${title}`);
    globalThis.__vendorCalls.push({ kind: 'open', title });
    return { canceled: false, filePaths: [exact[title]] };
  };
  dialog.showSaveDialog = async (...args) => {
    const title = args.at(-1)?.title;
    if (title !== 'Create a new derived OME-TIFF conversion folder') throw new Error(`Unexpected save picker: ${title}`);
    globalThis.__vendorCalls.push({ kind: 'save', title });
    return { canceled: false, filePath: values.destination };
  };
}, { input, destination, jar: report.runtime_inputs.jar, java: report.runtime_inputs.java });
const read = async id => {
  const answer = await page.evaluate(id => window.lociResearch.execute('result', { result_id: id, offset: 0, limit: 1000 }), id);
  assert.equal(answer.total_rows, answer.measurements.length, '32×24 field fits row budget');
  return answer;
};
const exportResult = async (fixture, result, answer) => {
  await page.locator(`.research-sources [data-result-id="${result.id}"]`).click();
  await selectWorkbenchTool(page, 'Info');
  await selectResultSection(page, "Export");
  const exportButton = page.getByRole('button', { name: 'Export result', exact: true });
  assert.equal(await exportButton.isEnabled(), false, 'Unreviewed export disabled');
  await selectResultSection(page, "Details"); await page.getByRole('button', { name: 'Mark reviewed', exact: true }).click();
  await waitForSnapshot(page, s => s.results.find(r => r.id === result.id)?.review?.disposition === 'reviewed', 'exact simulated review');
  await selectResultSection(page, "Export");
  await page.waitForFunction(() => [...document.querySelectorAll('button')].some(b => b.textContent?.trim() === 'Export result' && !b.disabled));
  const destination = path.join(output, `${fixture.name}-SIMULATED-reviewed-export`);
  await app.evaluate(({ dialog }, target) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: target }); }, destination);
  await exportButton.click();
  let manifest;
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    try { manifest = JSON.parse(await fs.readFile(path.join(destination, 'manifest.json'), 'utf8')); break; }
    catch (error) { if (error.code !== 'ENOENT') throw error; await new Promise(resolve => setTimeout(resolve, 100)); }
  }
  assert.ok(manifest, 'Atomic export manifest');
  for (const file of manifest.files) assert.equal(await sha(path.join(destination, file.name)), file.sha256);
  const exported = JSON.parse(await fs.readFile(path.join(destination, 'result.json'), 'utf8'));
  assert.equal(exported.result.id, result.id); assert.equal(exported.result.revision_hash, result.revision_hash);
  // The bounded renderer result route returns measurement rows separately;
  // the canonical export embeds the complete rows in its provenance record.
  assert.deepEqual(exported.result.provenance, { ...answer.provenance, measurements: answer.measurements });
  const sourceRecord = JSON.parse(await fs.readFile(path.join(path.dirname(reportPath), fixture.name, 'result.json'), 'utf8'));
  for (const [name, descriptor] of Object.entries(exported.result.arrays)) {
    assert.equal(await sha(path.join(destination, `${name}.npy`)), descriptor.sha256);
    assert.equal(descriptor.sha256, sourceRecord.arrays[name].sha256, `${name}: source oracle bytes`);
    assert.deepEqual(descriptor.shape, fixture.arrays[name].descriptor.shape);
    assert.equal(descriptor.dtype, fixture.arrays[name].descriptor.dtype);
  }
  assert.deepEqual(exported.source.derivation, answer.provenance.source_derivation);
  return { destination, manifest_sha256: await sha(path.join(destination, 'manifest.json')) };
};
try {
  await launch();
  assert.equal((await snapshot(page)).sources.length, 0);
  assert.equal((await snapshot(page)).results.length, 0);
  const saved = [];
  for (const fixture of report.cases) {
    const input = report.inputs.find(i => i.format === fixture.name);
    const destination = path.join(output, `${fixture.name}-conversion`);
    await picker(input.path, destination);
    await selectWorkbenchTool(page, 'Vendor import');
    await page.getByRole('button', { name: 'Vendor file', exact: true }).click();
    await page.getByRole('button', { name: 'Choose vendor image…', exact: true }).click();
    const inspection = page.getByLabel('Exact vendor inspection');
    await inspection.waitFor({ state: 'visible', timeout: 180000 });
    assert.ok((await inspection.innerText()).includes(path.basename(input.path)));
    assert.equal(await inspection.getByText(pins[fixture.name], { exact: true }).isVisible(), false, 'Source fingerprint initially closed');
    await inspection.getByText('Technical record', { exact: true }).click();
    assert.equal(await inspection.getByText(pins[fixture.name], { exact: true }).isVisible(), true);
    assert.equal(await inspection.getByText(jarPin, { exact: true }).isVisible(), true);
    assert.equal(await inspection.getByText(report.runtime_inputs.java_identity.sha256, { exact: true }).isVisible(), true);
    await inspection.getByText('Technical record', { exact: true }).click();
    await page.getByLabel('Vendor series', { exact: true }).selectOption('0');
    await page.getByLabel('Vendor scope', { exact: true }).selectOption('plane');
    await page.getByLabel('Vendor channel', { exact: true }).selectOption('0');
    await page.getByLabel('Vendor Z index').fill('0'); await page.getByLabel('Vendor T index').fill('0');
    await page.getByLabel('Crop vendor plane').check();
    const frozenCrop = fixture.request.crop;
    const frozenRecipe = fixture.recipe_request.recipe;
    assert.ok(fixture.conversion.artifact.numeric_summary.minimum < fixture.conversion.artifact.numeric_summary.maximum, 'Frozen crop must be nonconstant');
    assert.equal(frozenCrop.width, 32); assert.equal(frozenCrop.height, 24);
    for (const [label, value] of [['X', frozenCrop.x], ['Y', frozenCrop.y], ['width', frozenCrop.width], ['height', frozenCrop.height]])
      await page.getByLabel(`Vendor crop ${label}`, { exact: true }).fill(String(value));
    await page.getByText('Resource limits', { exact: true }).click();
    for (const [label, value] of [['Vendor heap MiB', 512], ['Vendor timeout seconds', 120], ['Vendor maximum output MiB', 16]])
      await page.getByLabel(label, { exact: true }).fill(String(value));
    const convert = page.getByRole('button', { name: 'Convert and import plane', exact: true });
    await page.getByLabel('Vendor crop width').fill(String(fixture.inspection.series[0].dimensions.x + 1));
    assert.equal(await convert.isEnabled(), false, 'Out-of-bounds crop blocked');
    await page.getByLabel('Vendor crop width').fill('32');
    assert.equal(await convert.isEnabled(), true);
    const before = await snapshot(page);
    await convert.click();
    const converted = await waitForSnapshot(page, s => s.sources.length === before.sources.length + 1, `${fixture.name}: converted source`, 180000);
    const source = converted.sources.find(s => !before.sources.some(old => old.id === s.id));
    assert.equal(source.name, `${fixture.input_filename} · converted S0 C0 Z0 T0`);
    assert.deepEqual(source.metadata.dimensions, { c: 1, s: 1, t: 1, x: 32, y: 24, z: 1 });
    const derivation = source.derivation;
    assert.equal(derivation.receipt.source_sha256, pins[fixture.name]);
    assert.deepEqual(derivation.record.source_series, fixture.inspection.series[0]);
    assert.deepEqual(derivation.receipt.selection, fixture.conversion.selection);
    assert.deepEqual(derivation.receipt.runtime, fixture.conversion.runtime);
    assert.equal(derivation.receipt.artifact.pixel_sha256, fixture.conversion.artifact.pixel_sha256);
    assert.equal(derivation.receipt.artifact.sha256, await sha(path.join(destination, 'image.ome.tif')));
    assert.equal(derivation.receipt.provenance.sha256, await sha(path.join(destination, 'provenance.json')));
    const conversionCard = page.getByLabel('Vendor conversion receipt');
    await conversionCard.waitFor();
    assert.equal(await conversionCard.getByText(derivation.receipt.artifact.sha256, { exact: true }).isVisible(), false);
    await conversionCard.getByText('Technical record', { exact: true }).click();
    assert.equal(await conversionCard.getByText(derivation.receipt.artifact.pixel_sha256, { exact: true }).isVisible(), true);
    await page.screenshot({ path: path.join(output, `${fixture.name}-actual-conversion.png`), animations: 'disabled' });
    receipt.dialog_calls.push({ format: fixture.name, calls: await app.evaluate(() => globalThis.__vendorCalls) });
    assert.equal(receipt.dialog_calls.at(-1).calls.length, 4, 'Exact source, reader, Java, destination pickers');
    await page.locator(`.research-sources [data-source-id="${source.id}"]`).click();
    await selectWorkbenchTool(page, 'Display');
    for (const [label, key] of [['Width', 'width'], ['Height', 'height'], ['X', 'x'], ['Y', 'y']])
      await setSelectionField(page, label, fixture.recipe_request.selection[key]);
    const depth = page.getByLabel('Analysis depth', { exact: true });
    if (await depth.count()) await depth.selectOption('plane');
    else assert.equal(source.metadata.dimensions.z, 1, 'A single-plane source has no depth selector');
    await selectWorkbenchTool(page, 'Analyze');
    const memory = page.getByLabel('Recipe memory allowance', { exact: true });
    if (!(await memory.isVisible())) await page.getByRole('region', { name: 'Recipe resources', exact: true }).locator('summary').click();
    await memory.selectOption(String(frozenRecipe.working_bytes));
    await setSelectionField(page, 'Threshold', frozenRecipe.segmentation.threshold);
    await page.getByLabel('Segmentation method', { exact: true }).selectOption('components');
    await page.getByLabel('Object foreground', { exact: true }).selectOption('bright');
    await setSelectionField(page, 'Minimum object measure', 0);
    await page.getByRole('checkbox', { name: 'Exclude border objects', exact: true }).setChecked(false);
    await setRawMeasurements(page, [0]);
    await page.getByRole('button', { name: 'Run recipe', exact: true }).click();
    const state = await waitForSnapshot(page, s => s.results.length === before.results.length + 1, `${fixture.name}: result`);
    const result = state.results.find(r => r.source_id === source.id);
    const answer = await read(result.id);
    assert.equal(answer.result.source_sha256, source.sha256);
    assert.deepEqual(answer.provenance.source_derivation, source.derivation);
    assert.deepEqual(answer.provenance.selection, fixture.recipe_request.selection);
    subset(answer.provenance.recipe, { steps: [], segmentation: frozenRecipe.segmentation, measurement_channels: [0], gates: [], working_bytes: frozenRecipe.working_bytes });
    subset(answer.measurements, fixture.oracle.measurements);
    const publicPayload = JSON.stringify({ state, answer });
    for (const privatePath of [input.path, report.runtime_inputs.jar, report.runtime_inputs.java, destination, study, output])
      assert.equal(publicPayload.includes(privatePath), false, 'Renderer payload path redaction');
    const exported = await exportResult(fixture, result, answer);
    saved.push({ result, answer, source });
    receipt.checks.push({ name: `${fixture.name}: actual conversion, arithmetic, simulated review and atomic export`, result_id: result.id,
      revision_hash: result.revision_hash, pixel_sha256: derivation.receipt.artifact.pixel_sha256, export: exported });
  }
  if (!jpegXr) await checkUnsupportedCrop();
  await app.close(); app = null;
  await launch();
  const reopened = await snapshot(page);
  for (const item of saved) {
    const result = reopened.results.find(r => r.id === item.result.id);
    assert.equal(result.revision_hash, item.result.revision_hash); assert.equal(result.review.disposition, 'reviewed');
    const answer = await read(result.id);
    assert.deepEqual(answer.provenance, item.answer.provenance); assert.deepEqual(answer.measurements, item.answer.measurements);
    assert.deepEqual(reopened.sources.find(s => s.id === item.source.id).derivation, item.source.derivation);
  }
  for (const input of report.inputs) assert.equal(await sha(input.path), input.identity.sha256);
  assert.equal(await sha(originalDatabase), originalDatabaseHash, 'Original seed study unchanged');
  assert.equal((await fs.readdir(output)).some(n => n.startsWith('.loci-vendor-stage-') || n.startsWith('.loci-export-')), false);
  assert.equal(receipt.errors.length, 0);
  receipt.status = report.status; receipt.cold_reopen = 'exact result/source derivation, review and measurements preserved';
} catch (error) {
  receipt.status = 'failed'; receipt.error = { message: error.message, stack: error.stack };
  if (page) await page.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {});
  throw error;
} finally {
  receipt.finished_at = new Date().toISOString();
  await fs.writeFile(path.join(output, 'receipt.json'), `${JSON.stringify(receipt, null, 2)}\n`);
  console.log(JSON.stringify({ status: receipt.status, receipt: path.join(output, 'receipt.json') }));
  if (app) await app.close().catch(() => {});
}

async function checkUnsupportedCrop() {
  receipt.gaps.push('This runtime refused the JPEG-XR CZI crop. No output was adopted.');
  const blocked = report.unsupported_cases[0];
  const blockedInput = report.inputs.find(i => i.format === 'czi');
  const blockedDestination = path.join(output, 'czi-image-bearing-must-not-exist');
  await picker(blockedInput.path, blockedDestination);
  await selectWorkbenchTool(page, 'Vendor import');
  await page.getByRole('button', { name: 'Vendor file', exact: true }).click();
  await page.getByRole('button', { name: 'Choose vendor image…', exact: true }).click();
  const blockedInspection = page.getByLabel('Exact vendor inspection');
  await blockedInspection.waitFor({ state: 'visible', timeout: 180000 });
  assert.equal(await blockedInspection.getByText(pins.czi, { exact: true }).isVisible(), false);
  await blockedInspection.getByText('Technical record', { exact: true }).click();
  assert.equal(await blockedInspection.getByText(pins.czi, { exact: true }).isVisible(), true);
  await blockedInspection.getByText('Technical record', { exact: true }).click();
  await page.getByLabel('Vendor series').selectOption(String(blocked.request.series));
  await page.getByLabel('Vendor scope').selectOption('plane');
  await page.getByLabel('Vendor channel').selectOption(String(blocked.request.c));
  await page.getByLabel('Vendor Z index').fill(String(blocked.request.z));
  await page.getByLabel('Vendor T index').fill(String(blocked.request.t));
  await page.getByLabel('Crop vendor plane').check();
  for (const [label, key] of [['X', 'x'], ['Y', 'y'], ['width', 'width'], ['height', 'height']])
    await page.getByLabel(`Vendor crop ${label}`, { exact: true }).fill(String(blocked.request.crop[key]));
  const beforeFailure = await snapshot(page);
  await page.getByRole('button', { name: 'Convert and import plane', exact: true }).click();
  const alert = page.locator('.research-alert[role=alert]');
  await alert.waitFor({ state: 'visible', timeout: 180000 });
  const errorText = await alert.innerText();
  assert.match(errorText, /convert|reader|Bio-Formats/i);
  if (process.platform === 'darwin') assert.match(errorText, /x86-64 Java for JPEG-XR/);
  // The renderer may collapse a long summary; explicit details must retain recovery.
  const details = alert.getByText('Details', { exact: true });
  if (await details.isVisible()) await details.click();
  const errorDetails = await alert.innerText();
  assert.ok(errorDetails.includes(blocked.error), 'Exact actionable codec error preserved in error details');
  assert.ok(errorText.length < 600, 'Concise decoder error');
  assert.doesNotMatch(errorText, /Exception in thread|\bat loci\.|UnsatisfiedLinkError|JXRJNI/, 'No Java traceback disclosed');
  for (const privatePath of [blockedInput.path, report.runtime_inputs.jar, report.runtime_inputs.java, output]) assert.equal(errorText.includes(privatePath), false);
  for (const privatePath of [blockedInput.path, report.runtime_inputs.jar, report.runtime_inputs.java, output]) assert.equal(errorDetails.includes(privatePath), false);
  assert.doesNotMatch(errorDetails, /Exception in thread|\bat loci\.|UnsatisfiedLinkError|JXRJNI/, 'Technical error details also redact native traceback');
  const afterFailure = await snapshot(page);
  assert.deepEqual(afterFailure.sources, beforeFailure.sources, 'Failed CZI never adopts a source');
  assert.deepEqual(afterFailure.results, beforeFailure.results, 'Failed CZI never publishes a result');
  await assert.rejects(fs.stat(blockedDestination), { code: 'ENOENT' });
  await page.screenshot({ path: path.join(output, 'czi-actual-decode-gap.png'), animations: 'disabled' });
  receipt.checks.push({ name: 'CZI image-bearing decode fails closed', request: blocked.request, error: errorText });
}
