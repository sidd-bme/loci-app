/** Packaged tissue engineering QA. Existing public fixture/model only.
 * Required absolute env paths are listed below. Use --download-publisher-archive
 * to exercise the real registered 2.52 GB transfer and stop after verified setup.
 * Set LOCI_QA_TISSUE_MEMORY_GIB=12 to exercise the extended native allowance
 * on a suitable machine. Omit it to use the untouched platform default.
 * Native pickers are explicitly simulated; their real main/preload/worker routing
 * remains intact. Reviews are automated QA, never human/scientific approval.
 */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, promises as fs } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { _electron as electron } from 'playwright';
import { isIsolatedEvidencePath, isPathInside, resolvePackagedAppLayout } from '../../scripts/packaged-qa-platform.mjs';
import { checkTissueInference, descendants, selectTissueMemory, tissueArrayChecks, tissueEnvironment, tissueExportCheck,
  windowsPreview, windowsScan, windowsTable } from './tissue-model-qa-helpers.mjs';
import { openAtlasAction } from './model-atlas-qa-helpers.mjs';
import { createEmptyStudy, fileMenuAction, selectWorkbenchTool, selectResultSection, setSelectionField } from './workbench-qa-helpers.mjs';

const exec = promisify(execFile), repo = path.resolve(import.meta.dirname, '../..');
const originalArchive = process.env.LOCI_QA_TISSUE_ORIGINAL_ARCHIVE;
const downloadMode = process.argv.includes('--download-publisher-archive');
const originalMode = Boolean(originalArchive) || downloadMode;
const installButton = downloadMode ? 'Download original PUMA archive'
  : originalMode ? 'Import original PUMA archive…' : 'Import weights & receipt…';
const requiredPaths = ['LOCI_PACKAGED_APP', 'LOCI_QA_PYTHON', 'LOCI_QA_OUTPUT_ROOT',
  'LOCI_QA_TISSUE_SOURCE',
  'LOCI_QA_TISSUE_REFERENCE_RECEIPT', 'LOCI_QA_TISSUE_REFERENCE_CLASSES', 'LOCI_QA_TISSUE_REFERENCE_PROBABILITIES',
  ...(downloadMode ? [] : originalMode ? ['LOCI_QA_TISSUE_ORIGINAL_ARCHIVE'] :
    ['LOCI_QA_TISSUE_WEIGHTS', 'LOCI_QA_TISSUE_CONVERSION_RECEIPT', 'LOCI_QA_TISSUE_FREEZE', 'LOCI_QA_TISSUE_DESKTOP_PACKET'])];
const windows = process.platform === 'win32';
assert.ok(!downloadMode || process.env.LOCI_QA_TISSUE_MEMORY_GIB === undefined, 'Setup-only QA cannot check an inference allowance');
assert.equal(process.versions.node.split('.')[0], '24', 'Run with supported Node 24');
for (const name of requiredPaths) assert.ok(path.isAbsolute(process.env[name] ?? ''), `${name} must be an explicit absolute path`);
const env = process.env, bundle = env.LOCI_PACKAGED_APP, python = env.LOCI_QA_PYTHON;
const layout = resolvePackagedAppLayout(bundle, { label: 'Tissue model QA' });
const executablePath = layout.executable;
const evidenceRoot = await fs.realpath(env.LOCI_QA_OUTPUT_ROOT);
assert.ok(isIsolatedEvidencePath(await fs.realpath(repo), evidenceRoot) && !isPathInside(await fs.realpath(bundle), evidenceRoot),
  'Write evidence outside the packaged app and outside source or under .loci');
const sourceCommit = env.LOCI_QA_SOURCE_COMMIT;
assert.match(sourceCommit ?? '', /^[a-f0-9]{40}$/u);
const SOURCE = '34d13bdc3b05a9ab580f3edc63e826f38f1e1c10bafeacacb0d7573096226166';
const ORACLE = '1b97c2b1ab9291d52f0c2bf1963fc61e59a12e6a6d9df508a7bea81c5b67a7d7';
const context = { x: 0, y: 0, width: 1024, height: 1024, z: 0, t: 0, c: 0, level: 0 };
const region = { ...context, x: 960, width: 64, height: 64 };
const output = await fs.mkdtemp(path.join(evidenceRoot, 'tissue-model-'));
const study = path.join(output, 'TRAINING004.loci-study'), source = path.join(output, 'TRAINING004.tif');
const exported = path.join(output, 'exported'), oracle = path.join(repo, 'scripts/qa/tissue_model_journey.py');
async function isolatedEnvironment(profile) {
  const { env, directories } = tissueEnvironment(profile, process.platform);
  await Promise.all(directories.map(dir => fs.mkdir(dir, { recursive: true, mode: 0o700 })));
  return env;
}
const toolsEnv = await isolatedEnvironment(path.join(output, 'tools'));
const sha = async file => { assert.equal((await fs.lstat(file)).isFile(), true, `Expected plain file: ${file}`); const h = createHash('sha256'); for await (const b of createReadStream(file)) h.update(b); return h.digest('hex'); };
const json = async file => JSON.parse(await fs.readFile(file, 'utf8'));
const identity = async () => ({ executable: await sha(executablePath), asar: await sha(layout.asar), worker: await sha(layout.worker) });
const receipt = { schema: 'loci.tissue-model-packaged-qa/v1', status: 'running', platform: layout.platform, arch: layout.arch, output, source_commit: sourceCommit,
  started_at: new Date().toISOString(), scientific_qualification: 'not-established', human_review: false,
  scope: 'Packaged engineering QA on one corner ROI of public TRAINING004. No holdout, full-grid, seam, accuracy or official CUDA parity claim.',
  limits: ['Class-4 epidermis does not establish a basal boundary; stroma is not automatically dermis.',
    'Softmax scores are uncalibrated; model grid spacing is not physical source calibration.',
    'Native picker selections are harness simulations; ordinary native CUA remains separate.',
    'Compartment correction and portable restore are covered by the separate source journey, not this harness.',
    'Cold reopen verifies retained routing with an empty model cache; it does not instrument source decoder imports.',
    'Working-memory policy is not a hard RSS guarantee.'], checks: [], dialogs: [], screenshots: [], renderer_errors: [], network_requests: [], processes: [] };
let app, page, failure, processTimer, previewGroup, processScan = Promise.resolve();
const owned = new Map(), expectedCancelledJobs = new Set();
const snapshot = () => page.evaluate(() => window.lociResearch.getSnapshot());
const execute = (operation, request = {}) => page.evaluate(({ operation, request }) => window.lociResearch.execute(operation, request), { operation, request });
async function table() {
  if (windows) {
    const powershell = path.join(toolsEnv.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
    const { stdout } = await exec(powershell, ['-NoProfile', '-NonInteractive', '-Command', windowsScan],
      { env: { ...toolsEnv, LOCI_QA_WORKER: layout.worker }, timeout: 3000, windowsHide: true });
    return windowsTable(stdout);
  }
  const { stdout } = await exec('/bin/ps', ['-axo', 'pid=,ppid=,pgid=,stat=,lstart='], { timeout: 3000 });
  return new Map(stdout.trim().split('\n').filter(Boolean).map(line => { const f = line.trim().split(/\s+/u); return [Number(f[0]), { parent: Number(f[1]), group: Number(f[2]), state: f[3], start: f.slice(4).join(' ') }]; }));
}
async function remember() {
  if (!app) return;
  const rows = await table(), root = app.process().pid;
  assert.ok(rows.has(root) && (!owned.has(root) || owned.get(root) === rows.get(root).start), 'Electron identity lost');
  const roots = new Set([root]);
  for (const [pid, start] of owned) if (rows.get(pid)?.start === start) roots.add(pid);
  if (windows) {
    for (const pid of descendants(rows, roots)) owned.set(pid, rows.get(pid).start);
    if (previewGroup) trackPreview(rows, previewGroup);
    return rows;
  }
  for (;;) { const before = roots.size; for (const [pid, row] of rows) if (roots.has(row.parent)) roots.add(pid); if (roots.size === before) break; }
  for (const pid of roots) if (rows.has(pid)) owned.set(pid, rows.get(pid).start);
}
function trackPreview(rows, group) {
  const live = group.filter(member => rows.get(member.pid)?.start === member.start);
  const roots = new Set(live.map(member => member.pid));
  for (const pid of descendants(rows, roots)) {
    if (roots.has(pid)) continue;
    const start = rows.get(pid).start;
    owned.set(pid, start);
    group.push({ pid, start });
  }
  return group.filter(member => rows.get(member.pid)?.start === member.start);
}
async function wait(read, accept, label, timeout = 180000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await read(); if (accept(value)) return value;
    const state = await snapshot();
    const failed = state?.jobs.find(job => ['failed', 'cancelled', 'interrupted'].includes(job.state) &&
      !(job.state === 'cancelled' && expectedCancelledJobs.has(job.id)));
    assert.ok(!failed, `${label}: ${JSON.stringify(failed)}`);
    if (page) {
      const alert = page.locator('.research-alert.recoverable-error').filter({ visible: true }).first();
      if (await alert.count() > 0) {
        const summary = alert.locator('summary');
        if (await summary.count() > 0) await summary.click().catch(() => {});
        const alertText = await alert.innerText().catch(() => 'alert text unavailable');
        throw new Error(`Encountered research alert while waiting for ${label}: ${alertText}`);
      }
    }
    await page.waitForTimeout(100);
  }
  throw new Error(`Timed out: ${label}`);
}
async function shot(name) { const file = path.join(output, name + '.png'); await page.screenshot({ path: file }); receipt.screenshots.push({ name, sha256: await sha(file) }); }
async function launch(session) {
  const profile = path.join(output, 'profile-' + session);
  app = await electron.launch({ executablePath, args: ['--user-data-dir=' + profile], cwd: path.join(repo, 'desktop'), timeout: 120000,
    env: await isolatedEnvironment(profile) });
  if (app.process().stdout) app.process().stdout.pipe(process.stdout);
  if (app.process().stderr) app.process().stderr.pipe(process.stderr);
  await remember();
  let scanning = false;
  processTimer = setInterval(() => {
    if (scanning) return; // A CIM query can take longer than the sampling interval.
    scanning = true;
    processScan = remember().catch(error => { receipt.process_tracking_error = error.message; }).finally(() => { scanning = false; });
  }, 500);
  assert.equal(await fs.realpath(await app.evaluate(({ app }) => app.getPath('userData'))), await fs.realpath(profile));
  page = await app.firstWindow(); page.setDefaultTimeout(30000);
  page.on('pageerror', error => receipt.renderer_errors.push(error.message));
  page.on('request', request => { if (/^https?:/u.test(request.url())) receipt.network_requests.push(request.url()); });
  await app.evaluate(({ BrowserWindow, dialog, screen }, values) => {
    const win = BrowserWindow.getAllWindows()[0];
    if (values.secondary) {
      const current = screen.getDisplayMatching(win.getBounds());
      if (current.id === screen.getPrimaryDisplay().id)
        throw new Error('The tissue QA window must be on the designated secondary display.');
      win.setFocusable(false);
      win.blur();
      if (win.isFocused()) throw new Error('The tissue QA window must remain inactive.');
    } else {
      const area = screen.getDisplayMatching(win.getBounds()).workArea;
      win.setBounds(process.platform === 'win32'
        ? { x: area.x, y: area.y, width: Math.min(area.width, 1440), height: Math.min(area.height, 1000) }
        : { width: 1440, height: 1000 });
    }
    globalThis.__tissueQAPickerSimulation = [];
    dialog.showOpenDialog = async (...args) => {
      const title = args.at(-1)?.title;
      const selected = { 'Open research study': values.study, 'Add microscopy or medical images': values.source,
        'Choose original PUMA checkpoints archive': values.archive, 'Import exact PUMA network weights': values.weights, 'Select the exact PUMA conversion receipt': values.conversion }[title];
      if (!selected) throw new Error('Unexpected harness-simulated native open picker: ' + title);
      globalThis.__tissueQAPickerSimulation.push({ title, simulation: true });
      return { canceled: false, filePaths: [selected] };
    };
    dialog.showSaveDialog = async (...args) => {
      const title = args.at(-1)?.title;
      const filePath = { 'Create research study': values.study, 'Export reviewed result bundle': values.exported }[title];
      if (!filePath) throw new Error('Unexpected harness-simulated native save picker: ' + title);
      globalThis.__tissueQAPickerSimulation.push({ title, simulation: true });
      return { canceled: false, filePath };
    };
  }, { study, source, exported, archive: downloadMode ? null : originalArchive, secondary: env.LOCI_QA_SECONDARY_DISPLAY, weights: env.LOCI_QA_TISSUE_WEIGHTS, conversion: env.LOCI_QA_TISSUE_CONVERSION_RECEIPT });
  await page.waitForFunction(() => Boolean(window.lociResearch));
}
async function close() {
  clearInterval(processTimer); await processScan;
  if (!app && !owned.size) return;
  let quitError;
  if (app) {
    await remember().catch(error => { receipt.process_tracking_error = error.message; });
    receipt.dialogs.push(...await app.evaluate(() => globalThis.__tissueQAPickerSimulation ?? []).catch(() => []));
    const closing = app, closed = closing.waitForEvent('close', { timeout: 30000 });
    try { await Promise.all([closing.evaluate(({ app }) => app.quit()), closed]); }
    catch (error) { quitError = error; await closing.close().catch(() => {}); }
    finally { app = undefined; page = undefined; }
  }
  const quitDeadline = Date.now() + 3000;
  let rows = await table();
  // Worker EOF and process reaping can trail the Electron close event briefly.
  for (let attempt = 0; attempt < 15 && (!windows || Date.now() < quitDeadline) && [...owned].some(([pid, start]) => rows.get(pid)?.start === start); attempt++) {
    await new Promise(resolve => setTimeout(resolve, 200)); rows = await table();
  }
  let remaining = [...owned].filter(([pid, start]) => rows.get(pid)?.start === start);
  const cleanup = { quit_error: quitError?.message, observed: [...owned].map(([pid, start]) => ({ pid, start })), survivors_after_quit: remaining.map(([pid]) => pid) };
  // Escalate only processes observed as descendants with matching start identity.
  for (const signal of ['SIGTERM', 'SIGKILL']) {
    if (!remaining.length) break;
    for (const [pid, start] of remaining) {
      if ((await table()).get(pid)?.start !== start) continue;
      try { process.kill(pid, signal); } catch (error) { if (error.code !== 'ESRCH') throw error; }
    }
    await new Promise(resolve => setTimeout(resolve, 1500));
    rows = await table(); remaining = [...owned].filter(([pid, start]) => rows.get(pid)?.start === start);
  }
  cleanup.final_survivors = remaining.map(([pid]) => pid); receipt.processes.push(cleanup); owned.clear();
  assert.deepEqual(cleanup.final_survivors, [], 'Owned process survived cleanup');
  assert.deepEqual(cleanup.survivors_after_quit, [], 'Ordinary quit left owned processes; forced cleanup was required');
  if (quitError) throw quitError;
  assert.ok(!receipt.process_tracking_error, receipt.process_tracking_error);
}
async function tissueTool() {
  await page.keyboard.press('Escape'); await page.getByRole('button', { name: 'Search all tools', exact: true }).click();
  await page.getByRole('combobox', { name: 'Search all tools', exact: true }).fill('Epidermis model');
  await page.getByRole('option', { name: 'Epidermis model', exact: true }).click();
}
async function chooseResult(result) {
  await page.locator(`button[data-source-id="${result.source_id}"]`).click();
  await page.locator(`button[data-result-id="${result.id}"]`).click();
}
async function cancelActualPreview(panel) {
  assert.equal((await snapshot()).jobs.length, 0, 'Cancellation begins with no historical or competing jobs');
  await panel.getByRole('button', { name: 'Preview candidate mask', exact: true }).click();
  const observed = await wait(async () => {
    const state = await snapshot();
    assert.equal(state.results.length, 0);
    if (state.jobs.length === 0) return null; // Native submission is asynchronous.
    assert.equal(state.jobs.length, 1, 'Exactly one isolated preview job must identify the visible cancellation target');
    const job = state.jobs[0]; assert.equal(job.operation, 'tissue_model_preview');
    assert.equal(job.request.task_request.working_bytes, receipt.memory.working_bytes);
    assert.equal(job.request.task_request.profile_contract_sha256, receipt.memory.profile_contract_sha256);
    assert.ok(['queued', 'running'].includes(job.state), 'Preview completed before actual in-flight cancellation could be observed');
    const tracked = await remember();
    if (windows) {
      for (const [pid, row] of tracked) {
        if (owned.get(pid) !== row.start || !windowsPreview(row, study, job.id, receipt.memory.working_bytes)) continue;
        const supervisor = tracked.get(row.parent);
        if (!supervisor || owned.get(row.parent) !== supervisor.start || !supervisor.command) continue;
        return { job_id: job.id, child: row, supervisor: { pid: row.parent, start: supervisor.start },
          observation: 'Windows CIM worker subtree',
          observed_group: [...descendants(tracked, [pid])].map(pid => ({ pid, start: tracked.get(pid).start })) };
      }
      return null;
    }
    const rows = await table();
    const candidates = [...rows].filter(([pid, row]) => pid === row.group &&
      owned.get(pid) === row.start && owned.has(row.parent) && owned.get(row.parent) === rows.get(row.parent)?.start);
    for (const [pid, row] of candidates) {
      let command;
      try { command = (await exec('/bin/ps', ['-ww', '-p', String(pid), '-o', 'command='], { timeout: 3000 })).stdout.trim(); }
      catch { continue; } // The next durable snapshot detects a completed task.
      if (!command.includes(`--job ${job.id} `) || !command.includes(`--project ${study} `) ||
          !new RegExp(`--supervisor-pid ${row.parent}(?:\\s|$)`, 'u').test(command)) continue;
      const current = await table();
      if (current.get(pid)?.start !== row.start || current.get(pid)?.parent !== row.parent) continue;
      const parent = current.get(row.parent);
      assert.equal(parent?.start, owned.get(row.parent), 'Supervised child parent identity changed');
      return { job_id: job.id, child: { pid, start: row.start, parent: row.parent, group: row.group, command },
        supervisor: { pid: row.parent, start: parent.start },
        observed_group: [...current].filter(([, value]) => value.group === row.group).map(([member, value]) => ({ pid: member, start: value.start })) };
    }
    return null;
  }, Boolean, 'actual supervised disposable preview child', 30000);
  receipt.cancellation = observed;
  if (windows) previewGroup = observed.observed_group;
  await page.locator('button.workbench-jobs__trigger').click();
  const center = page.getByRole('region', { name: 'Job center', exact: true });
  const row = center.locator('li.workbench-jobs__row').filter({ has: page.getByText('tissue model preview', { exact: true }) });
  await row.waitFor({ state: 'visible' });
  assert.equal(await row.count(), 1, 'Visible native Job Center must expose exactly one tissue preview row');
  const live = await snapshot();
  assert.deepEqual(live.jobs.filter(job => ['queued', 'running'].includes(job.state)).map(job => job.id), [observed.job_id]);
  assert.equal(live.jobs.length, 1); assert.equal(live.results.length, 0);
  // Only this exact intentionally cancelled job is exempt from later failure scans.
  expectedCancelledJobs.add(observed.job_id);
  await row.getByRole('button', { name: 'Cancel', exact: true }).click();
  const cancelled = await wait(snapshot, state => state?.jobs.find(job => job.id === observed.job_id)?.state === 'cancelled', 'native in-flight preview cancellation', 30000);
  const job = cancelled.jobs.find(job => job.id === observed.job_id);
  assert.equal(job.cancel_requested, true); assert.deepEqual(job.result_ids, []); assert.equal(cancelled.results.length, 0);
  await wait(async () => {
    const rows = await table();
    if (windows) return trackPreview(rows, observed.observed_group);
    return observed.observed_group.filter(member => rows.get(member.pid)?.start === member.start);
  }, survivors => survivors.length === 0, 'cancelled supervised child process exit', 30000);
  previewGroup = undefined;
  observed.cancelled_job = job; observed.surviving_observed_inference_processes = [];
  await shot('02-native-inflight-cancelled');
  await center.getByRole('button', { name: 'Close Job Center', exact: true }).click();
  await wait(() => panel.getByRole('button', { name: 'Preview candidate mask', exact: true }).isEnabled(), Boolean, 'preview UI recovered after native cancellation', 30000);
  assert.equal(await panel.getByRole('img', { name: 'Exact source-region preview with candidate epidermis overlay', exact: true }).count(), 0);
  receipt.checks.push('actual-supervised-child-observed-before-visible-native-job-cancel-no-result-no-child-survivors');
}
async function verifyResult(result, name) {
  const record = await execute('result', { result_id: result.id });
  assert.equal(record.result.id, result.id); assert.equal(record.result.revision_hash, result.revision_hash);
  assert.deepEqual(result.selection, region); assert.equal(result.source_sha256, SOURCE);
  assert.equal(result.geometry.axes, 'YX'); assert.equal(result.geometry.unit, 'pixel');
  assert.deepEqual(result.geometry.affine, [[1, 0, 0, 960], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]]);
  assert.equal(record.total_rows, result.object_count); assert.equal(record.measurements.length, record.total_rows);
  assert.equal(record.total_rows, receipt.preview.region_count);
  assert.deepEqual(record.provenance.measurement_channels, []);
  assert.equal(record.provenance.measurement_basis, 'selected-tissue-region-geometry-only');
  assert.equal(result.working_bytes, receipt.memory.working_bytes);
  assert.equal(record.result.working_bytes, receipt.memory.working_bytes);
  assert.equal(record.provenance.working_bytes, receipt.memory.working_bytes);
  assert.deepEqual(result.tissue_model.preview, receipt.preview.token);
  assert.deepEqual(record.provenance.tissue_model.preview, receipt.preview.token);
  const retained = record.provenance.tissue_model.receipt;
  assert.deepEqual(retained.request, receipt.preview.request);
  assert.equal(retained.display.encoded_sha256, receipt.preview.overlay_sha256);
  const reference = (await json(env.LOCI_QA_TISSUE_REFERENCE_RECEIPT)).backend;
  checkTissueInference(retained.inference, reference, process.platform, receipt.memory);
  for (const key of ['class_labels', 'probabilities']) {
    assert.deepEqual(retained.artifacts[key], retained.inference.artifacts[key], 'Preview artifact identity: ' + key);
  }
  const views = [];
  for (const field of ['tissue_classes', 'compartments', 'epidermis_score']) {
    const request = { result_id: result.id, display: { low: 0, high: 1, gamma: 1, color: '#ffffff' } };
    if (field === 'epidermis_score') request.labels = false;
    else if (field === 'tissue_classes') request.label_field = field;
    const view = await execute('result_view', request);
    assert.equal(view.result_id, result.id); assert.equal(view.revision_hash, result.revision_hash);
    assert.equal(view.field, field); assert.ok(view.basis); assert.deepEqual(view.shape, [64, 64]);
    views.push({ request, view });
  }
  const config = path.join(output, name + '-oracle.json');
  await fs.writeFile(config, JSON.stringify({ oracle, study, result, reference, views, windows, retained, measurements: record.measurements,
    references: { class_labels: env.LOCI_QA_TISSUE_REFERENCE_CLASSES, probabilities: env.LOCI_QA_TISSUE_REFERENCE_PROBABILITIES },
    views_output: path.join(output, name + '-views') }));
  const verifier = String.raw`
import hashlib, importlib.util, json, pathlib, sys
import numpy as np
${tissueArrayChecks}
c=json.loads(pathlib.Path(sys.argv[1]).read_text(encoding='utf-8'))
spec=importlib.util.spec_from_file_location('frozen_tissue_oracle', c['oracle'])
m=importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
arrays={}
assert set(c['result']['arrays']) == {'labels','image','class_labels','probabilities'}
for key,d in c['result']['arrays'].items():
 p=pathlib.Path(c['study'])/'artifacts'/(d['sha256']+'.npy')
 assert m.digest(p)==d['sha256']
 arrays[key]=m.load_array(p)
 a=arrays[key]
 assert list(a.shape)==d['shape'] and str(a.dtype)==d['dtype']
 assert c['retained']['artifacts'][key]=={'axes':'CYX' if key=='probabilities' else 'YX',
    'shape':list(a.shape),'dtype':str(a.dtype),'sha256':hashlib.sha256(a.tobytes()).hexdigest()}
references={}
for key,p in c['references'].items():
 references[key]=m.load_array(pathlib.Path(p),c['reference']['artifacts'][key])
 assert hashlib.sha256(references[key].tobytes()).hexdigest()==m.REFERENCE_ARRAYS[key]
checks=compare_predictions(arrays,references,c['windows'])
for key,p in c['references'].items():
 checks[key]['reference_file_sha256']=m.digest(pathlib.Path(p))
regions=check_tissue_regions(arrays,c['measurements'])
out=pathlib.Path(c['views_output']);out.mkdir()
def call(operation,request):
 assert operation=='result_view'
 matches=[item['view'] for item in c['views'] if item['request']==request]
 assert len(matches)==1
 return matches[0]
m.check_views(call,c['result'],arrays,out,'retained')
print(json.dumps({'arrays':checks,'regions':regions,'native_png_pixels_equal':True},allow_nan=False))
`;
  assert.equal(await sha(oracle), ORACLE);
  const verified = await exec(python, ['-I', '-B', '-c', verifier, config], { env: toolsEnv, windowsHide: true, timeout: 30000, maxBuffer: 1024 * 1024 });
  return { record, numerical: JSON.parse(verified.stdout), views: views.map(({ view }) => ({ field: view.field, basis: view.basis, revision_hash: view.revision_hash })) };
}
journey: try {
  receipt.harness_sha256 = await sha(import.meta.filename); receipt.oracle_sha256 = await sha(oracle); assert.equal(receipt.oracle_sha256, ORACLE);
  receipt.helper_sha256 = await sha(path.join(import.meta.dirname, 'tissue-model-qa-helpers.mjs'));
  const harnessFiles = ['desktop/tests/tissue-model.qa.mjs', 'desktop/tests/tissue-model-qa-helpers.mjs',
    'scripts/packaged-qa-platform.mjs', 'desktop/tests/model-atlas-qa-helpers.mjs', 'desktop/tests/workbench-qa-helpers.mjs'];
  await exec('git', ['ls-files', '--error-unmatch', '--', ...harnessFiles], { cwd: repo });
  await exec('git', ['diff', '--quiet', sourceCommit, '--', ...harnessFiles], { cwd: repo });
  receipt.build = await identity(); receipt.build_manifest = await json(path.join(layout.resourcesDir, 'loci-build-identity.json'));
  assert.equal(receipt.build_manifest.sourceRevision, sourceCommit); assert.equal(receipt.build_manifest.sourceDirty, false);
  receipt.git_head = (await exec('git', ['rev-parse', 'HEAD'], { cwd: repo, timeout: 5000 })).stdout.trim();
  assert.equal(receipt.git_head, sourceCommit, 'QA checkout and packaged source revision must agree');
  receipt.source_packets = [];
  if (originalMode) {
    const paths = ['engine/src/loci_engine/puma_archive.py', 'engine/src/loci_engine/puma-conversion-receipt.json',
      'engine/src/loci_engine/research_tissue_integration.py', 'engine/src/loci_engine/puma_backend.py',
      'engine/src/loci_engine/tissue_model_store.py', 'desktop/src/main/research-bridge.ts',
      'desktop/src/preload.ts', 'desktop/src/renderer/TissueModelPanel.tsx', 'desktop/tests/tissue-model.qa.mjs'];
    if (downloadMode) paths.push('desktop/src/shared/puma-archive.ts', 'desktop/src/main/model-download.ts', 'desktop/src/main/checkpoint-download.ts');
    await exec('git', ['ls-files', '--error-unmatch', '--', ...paths], { cwd: repo });
    await exec('git', ['diff', '--quiet', sourceCommit, '--', ...paths], { cwd: repo });
    receipt.source_packets.push({ revision: sourceCommit, files: Object.fromEntries(await Promise.all(paths.map(async p => [p, await sha(path.join(repo, p))]))) });
  }
  for (const filename of originalMode ? [] : [env.LOCI_QA_TISSUE_FREEZE, env.LOCI_QA_TISSUE_DESKTOP_PACKET]) {
    const packet = await json(filename);
    for (const [relative, expected] of Object.entries(packet.files)) {
      assert.ok(!path.isAbsolute(relative) && !relative.split(/[\\/]/u).includes('..') && isPathInside(repo, path.resolve(repo, relative)));
      assert.equal(await sha(path.join(repo, relative)), expected, `Frozen source changed: ${relative}`);
    }
    const paths = Object.keys(packet.files); assert.ok(paths.length > 0, 'Empty frozen source packet');
    await exec('git', ['ls-files', '--error-unmatch', '--', ...paths], { cwd: repo, timeout: 5000 });
    await exec('git', ['diff', '--quiet', sourceCommit, '--', ...paths], { cwd: repo, timeout: 5000 });
    receipt.source_packets.push({ path: filename, sha256: await sha(filename), files: packet.files });
  }
  receipt.inputs = {};
  for (const key of requiredPaths.filter(key => !['LOCI_PACKAGED_APP', 'LOCI_QA_OUTPUT_ROOT'].includes(key))) receipt.inputs[key] = { path: env[key], sha256: await sha(await fs.realpath(env[key])) };
  assert.equal(await sha(env.LOCI_QA_TISSUE_SOURCE), SOURCE);
  assert.equal(receipt.inputs.LOCI_QA_TISSUE_REFERENCE_RECEIPT.sha256, 'a599bff208a11a1dd2067492a9231cae8eeaf1d5b8e446df0fc5dc4de34b32b2');
  assert.equal(receipt.inputs.LOCI_QA_TISSUE_REFERENCE_CLASSES.sha256, 'ce6bc9c3e4a8a6b3e090990fcf979157a0676e76c621c8d06b7ef7f9aa79904f');
  assert.equal(receipt.inputs.LOCI_QA_TISSUE_REFERENCE_PROBABILITIES.sha256, '3e7be44d383ef92f73938d8d243c828fbd58e72aec4d9f209042f48275de9bbe');
  const reference = (await json(env.LOCI_QA_TISSUE_REFERENCE_RECEIPT)).backend;
  assert.deepEqual(reference.request.context_selection, context); assert.deepEqual(reference.request.output_selection, region);
  assert.equal(reference.request.source_sha256, SOURCE);
  await fs.copyFile(env.LOCI_QA_TISSUE_SOURCE, source); assert.equal(await sha(source), SOURCE);
  await launch(1); await createEmptyStudy(page);
  // Study creation is asynchronous: wait for the header action instead of racing into the File menu.
  await page.getByRole('button', { name: 'Add images…', exact: true }).filter({ visible: true }).first().waitFor();
  await fileMenuAction(page, 'Add images…');
  const imported = await wait(snapshot, value => value?.sources.length === 1, 'native public source import');
  const sourceRecord = imported.sources[0]; assert.equal(sourceRecord.sha256, SOURCE);
  assert.equal(sourceRecord.source_kind, 'native'); assert.equal(sourceRecord.metadata.sample_semantics, 'RGBA');
  assert.deepEqual(sourceRecord.metadata.channel_dtypes, ['uint8']);
  assert.equal(sourceRecord.metadata.dimensions.x, 1024); assert.equal(sourceRecord.metadata.dimensions.y, 1024);
  await page.locator(`button[data-source-id="${sourceRecord.id}"]`).click();
  await selectWorkbenchTool(page, 'Display');
  for (const [label, key] of [['Width', 'width'], ['Height', 'height'], ['X', 'x'], ['Y', 'y'], ['C', 'c']]) await setSelectionField(page, label, region[key]);
  if (originalMode) await openAtlasAction(page, 'puma-tissue-cpu', 'Open Epidermis model');
  else await tissueTool();
  let panel = page.getByRole('region', { name: 'Epidermis tissue model', exact: true });
  await panel.getByText('Exact model files not imported', { exact: true }).waitFor();
  const initial = await execute('tissue_model_profiles'); receipt.profiles_before_import = initial;
  assert.equal(initial.profiles.length, 1); assert.equal(initial.profiles[0].store.state, 'missing');
  assert.equal(await panel.getByRole('button', { name: 'Preview candidate mask', exact: true }).isEnabled(), false);
  await panel.getByLabel('Tissue preparation', { exact: true }).selectOption('hematoxylin-eosin');
  assert.equal(await panel.getByRole('button', { name: 'Preview candidate mask', exact: true }).isEnabled(), false);
  const profile = initial.profiles[0].profile;
  assert.equal(profile.contract_sha256, reference.profile.contract_sha256);
  if (originalMode) {
    if (!downloadMode) {
      assert.equal((await fs.stat(originalArchive)).size, 2_515_424_261);
      assert.equal(receipt.inputs.LOCI_QA_TISSUE_ORIGINAL_ARCHIVE.sha256, 'fc5646e77754f44c254aa45a1f2ac2aadc0355922a39b7eb6e90b6388aa88f53');
    }
    assert.equal(profile.model.sha256, 'f32a81e49ff3fc60e0831fcb4e6c1bce311586151ef2257c0f1ddcf7792804ad');
    assert.equal(profile.model.conversion_receipt_sha256, '9383634f6840b382e343a9bdc8b73fa92e606ce05e251508ddb904aebe31c486');
  } else {
    assert.equal(await sha(env.LOCI_QA_TISSUE_WEIGHTS), profile.model.sha256);
    assert.equal(await sha(env.LOCI_QA_TISSUE_CONVERSION_RECEIPT), profile.model.conversion_receipt_sha256);
  }
  await shot('01-unavailable-explicit-preparation');
  await panel.getByRole('button', { name: installButton, exact: true }).click();
  if (downloadMode) {
    await panel.getByRole('button', { name: 'Cancel download', exact: true }).waitFor();
    await shot('02-publisher-transfer');
  }
  await wait(() => execute('tissue_model_profiles'), value => value.profiles[0].store.provisioned,
    'native exact model import', downloadMode ? 1_800_000 : undefined);
  await wait(() => panel.getByRole('button', { name: 'Import weights & receipt…', exact: true }).isEnabled(), Boolean, 'native import UI settled');
  const ready = await execute('tissue_model_profiles'); receipt.profiles_after_import = ready;
  assert.ok(['verified', 'provisioned-unverified'].includes(ready.profiles[0].store.state));
  assert.equal(ready.profiles[0].runtime.status, 'metadata-matches-unverified', 'Packaged exact optional runtime unavailable; inference must remain disabled');
  if (downloadMode) {
    await shot('03-publisher-archive-imported');
    receipt.dialogs.push(...await app.evaluate(() => globalThis.__tissueQAPickerSimulation));
    assert.deepEqual(receipt.dialogs.filter(item => item.title.includes('PUMA')), []);
    const store = path.join(output, 'profile-1', 'models', 'puma-tissue-store-v1');
    const publication = await json(path.join(store, profile.model.sha256 + '.json'));
    assert.match(publication.entry, /^entry-[0-9a-f]{32}$/u);
    const installedDirectory = path.join(store, publication.entry);
    const weightsSha = await sha(path.join(installedDirectory, 'network_weights.pth'));
    const conversionSha = await sha(path.join(installedDirectory, 'conversion-receipt.json'));
    assert.equal(weightsSha, profile.model.sha256);
    assert.equal(conversionSha, profile.model.conversion_receipt_sha256);
    assert.equal((await fs.readdir(path.join(output, 'profile-1'))).some(name => name.startsWith('.model-download-')), false);
    const installedSnapshot = await snapshot();
    assert.deepEqual(installedSnapshot.results, []);
    assert.deepEqual(installedSnapshot.jobs, []);
    assert.deepEqual(receipt.renderer_errors, []);
    assert.deepEqual(receipt.network_requests, []);
    assert.equal(await sha(env.LOCI_QA_TISSUE_SOURCE), SOURCE);
    receipt.publisher_install = {
      publisher: 'https://zenodo.org/records/14651631',
      archive_bytes: 2_515_424_261,
      archive_sha256: 'fc5646e77754f44c254aa45a1f2ac2aadc0355922a39b7eb6e90b6388aa88f53',
      installed_weights_sha256: weightsSha,
      installed_conversion_receipt_sha256: conversionSha,
    };
    receipt.checks.push('explicit-publisher-download-without-PUMA-picker', 'exact-installed-pair-and-archive-staging-cleanup');
    await close();
    assert.deepEqual(await identity(), receipt.build);
    receipt.status = 'passed-packaged-publisher-setup-only';
    break journey;
  }
  await panel.getByText('Full native image, 1024 × 1024 pixels', { exact: true }).waitFor();
  await panel.getByText('64 × 64 pixels at x 960, y 0', { exact: true }).waitFor();
  assert.equal((await snapshot()).results.length, 0);
  receipt.memory = await selectTissueMemory(panel, ready.profiles[0], process.platform, env.LOCI_QA_TISSUE_MEMORY_GIB);
  await cancelActualPreview(panel);
  await panel.getByRole('button', { name: 'Preview candidate mask', exact: true }).click();
  const overlay = panel.getByRole('img', { name: 'Exact source-region preview with candidate epidermis overlay', exact: true });
  await overlay.waitFor({ timeout: 180000 });
  const previewState = await snapshot(); assert.equal(previewState.results.length, 0);
  const preview = previewState.jobs.find(job => job.operation === 'tissue_model_preview' && job.state === 'succeeded');
  assert.equal(preview.state, 'succeeded'); assert.deepEqual(preview.result_ids, []);
  assert.deepEqual(preview.request.task_request.context_selection, context); assert.deepEqual(preview.request.task_request.output_selection, region);
  assert.equal(preview.request.task_request.declared_stain, 'hematoxylin-eosin');
  assert.deepEqual(preview.request, receipt.cancellation.cancelled_job.request);
  const { preview: cached } = await execute('task_preview_get', { job_id: preview.id });
  assert.equal(cached.job_id, preview.id); assert.equal(cached.request_sha256, preview.request_hash);
  assert.equal(cached.operation, 'tissue_model_preview'); assert.equal(cached.source_sha256, SOURCE);
  assert.equal(cached.output.adopted, false); assert.equal(cached.output.selected_class, 4);
  assert.equal(await overlay.getAttribute('src'), cached.output.overlay_png);
  receipt.preview = { job_id: preview.id, request: preview.request.task_request, region_count: cached.output.region_count,
    token: { preview_id: cached.output.preview_id, preview_hash: cached.output.preview_hash },
    overlay_sha256: createHash('sha256').update(cached.output.overlay_png).digest('hex') };
  await shot('02-disposable-preview');
  await panel.getByRole('button', { name: 'Create result from preview', exact: true }).click();
  const adopted = await wait(snapshot, value => value?.results.length === 1, 'durable exact preview adoption');
  const result = adopted.results[0]; receipt.result = result;
  assert.equal(result.kind, 'tissue-model-regions'); assert.equal(result.tissue_model.label_semantics, 'original_selected_compartment');
  const run = adopted.jobs.find(job => job.operation === 'tissue_model_run'); assert.equal(run.state, 'succeeded'); assert.deepEqual(run.result_ids, [result.id]);
  assert.deepEqual(run.request.task_request, receipt.preview.token);
  assert.deepEqual(run.request.task_request, result.tissue_model.preview);
  receipt.original = await verifyResult(result, 'original');
  await chooseResult(result); await tissueTool();
  for (const [mode, title] of [['compartments', 'Original epidermis regions'], ['tissue_classes', 'Original tissue classes'], ['score', 'Original epidermis score']]) {
    await panel.getByLabel('Tissue result field', { exact: true }).selectOption(mode);
    await panel.getByRole('button', { name: 'Inspect saved field', exact: true }).click();
    await panel.getByRole('img', { name: title, exact: true }).waitFor(); await shot('03-field-' + mode);
  }
  receipt.checks.push('native-source-import-and-exact-RGBA-fingerprint', originalMode ? 'empty-isolated-model-store-and-original-publisher-archive-import' : 'empty-isolated-model-store-and-explicit-two-file-native-import',
    'declared-HE-and-full1024-context-exact64-output-ROI', 'disposable-preview-and-durable-adoption-native-jobs',
    windows ? 'pinned-Windows-probabilities-and-bounded-comparison-with-Mac-CPU' : 'bitwise-Mac-CPU-reference-arrays',
    'exact-classes-region-labels-and-independent-geometry-measurements', 'independent-native-PNG-pixels', 'visible-retained-fields-and-exact-view-identity');
  await panel.getByRole('button', { name: 'Details & export', exact: true }).click();
  await selectWorkbenchTool(page, 'Info'); await selectResultSection(page, 'Details');
  await page.getByRole('button', { name: 'Mark reviewed', exact: true }).click();
  await wait(snapshot, value => value.results.find(item => item.id === result.id)?.review?.disposition === 'reviewed', 'automated QA review transition');
  await selectResultSection(page, 'Export'); await page.getByRole('button', { name: 'Export result', exact: true }).click();
  await wait(async () => { try { return await json(path.join(exported, 'manifest.json')); } catch (error) { if (error.code === 'ENOENT') return null; throw error; } }, Boolean, 'atomic native export');
  const exportRecord = await json(path.join(exported, 'result.json'));
  assert.equal(exportRecord.result.id, result.id); assert.equal(exportRecord.result.revision_hash, result.revision_hash);
  assert.deepEqual(exportRecord.result.arrays, result.arrays);
  assert.deepEqual(exportRecord.result.provenance, { ...receipt.original.record.provenance, measurements: receipt.original.record.measurements });
  for (const [key, descriptor] of Object.entries(result.arrays)) assert.equal(await sha(path.join(exported, key + '.npy')), descriptor.sha256);
  receipt.export_manifest_sha256 = await sha(path.join(exported, 'manifest.json'));
  await shot('04-automated-review-export'); await close();
  const offline = await exec(python, ['-I', '-B', '-c', tissueExportCheck, exported, receipt.preview.token.preview_hash],
    { env: toolsEnv, windowsHide: true, timeout: 30000 });
  receipt.offline_export = JSON.parse(offline.stdout);
  receipt.checks.push('offline-preview-receipt-hash-and-exact-NPY-OME-TIFF-and-CSV-export');
  await launch(2); await page.getByRole('button', { name: 'Open study', exact: true }).click();
  await wait(snapshot, value => value?.results.some(item => item.id === result.id), 'fresh-profile retained study');
  assert.equal((await execute('tissue_model_profiles')).profiles[0].store.state, 'missing');
  const cold = (await snapshot()).results.find(item => item.id === result.id);
  assert.deepEqual(cold.arrays, result.arrays); assert.equal(cold.revision_hash, result.revision_hash);
  await chooseResult(cold); await tissueTool();
  panel = page.getByRole('region', { name: 'Epidermis tissue model', exact: true });
  await panel.getByLabel('Tissue result field', { exact: true }).selectOption('score');
  await panel.getByRole('button', { name: 'Inspect saved field', exact: true }).click();
  await panel.getByRole('img', { name: 'Original epidermis score', exact: true }).waitFor();
  receipt.cold = await verifyResult(cold, 'cold');
  assert.deepEqual(receipt.cold.numerical, receipt.original.numerical);
  assert.deepEqual(receipt.cold.record.measurements, receipt.original.record.measurements);
  assert.deepEqual(receipt.cold.record.provenance, receipt.original.record.provenance);
  assert.equal((await snapshot()).jobs.length, adopted.jobs.length);
  await shot('05-fresh-profile-retained-without-model'); await close();
  receipt.checks.push('native-memory-choice-and-preview-token-retained-through-export-and-cold-reopen',
    'automated-review-native-export-exact-retained-NPY-hashes', 'fresh-profile-cold-reopen-empty-model-cache-no-new-jobs');
  assert.deepEqual(await identity(), receipt.build); assert.equal(await sha(env.LOCI_QA_TISSUE_SOURCE), SOURCE);
  for (const [key, value] of Object.entries(receipt.inputs)) assert.equal(await sha(await fs.realpath(env[key])), value.sha256, `Input changed: ${key}`);
  assert.deepEqual(receipt.renderer_errors, []); assert.deepEqual(receipt.network_requests, []); assert.ok(!receipt.process_tracking_error);
  assert.deepEqual(receipt.dialogs.filter(item => item.title.includes('PUMA')).map(item => item.title), originalMode ? ['Choose original PUMA checkpoints archive'] : ['Import exact PUMA network weights', 'Select the exact PUMA conversion receipt']);
  receipt.status = 'passed-packaged-engineering-qa-only';
} catch (error) {
  failure = error; receipt.status = 'failed'; receipt.error = { message: error.message, stack: error.stack, stdout: error.stdout, stderr: error.stderr };
  if (page) {
    await shot('failure').catch(() => {});
    await page.evaluate(() => {
      document.querySelectorAll('details').forEach(d => { d.open = true; });
    }).catch(() => {});
    await fs.writeFile(path.join(output, 'failure-ui.txt'), await page.locator('body').innerText().catch(() => 'unavailable'));
  }
} finally {
  await close().catch(error => { receipt.cleanup_error = error.message; receipt.status = 'failed'; failure ??= error; });
  receipt.finished_at = new Date().toISOString(); await fs.writeFile(path.join(output, 'receipt.json'), JSON.stringify(receipt, null, 2) + '\n');
  process.stdout.write(JSON.stringify({ status: receipt.status, output, error: receipt.error?.message }) + '\n');
}
if (failure) throw failure;
