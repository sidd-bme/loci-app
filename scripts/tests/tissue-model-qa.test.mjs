import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { checkTissueInference, descendants, selectTissueMemory, tissueArrayChecks, tissueEnvironment,
  windowsPreview, windowsTable } from '../../desktop/tests/tissue-model-qa-helpers.mjs';

const GiB = 1024 ** 3;
const profile = { version: '0.1.0', resources: { maximum_working_bytes: 8 * GiB },
  contract_sha256: '01f360cb2ed0292832ac6fe6095881596b4c103ca12a804d6b6ab2b684b5181c' };
const entry = { profile, extended_profile_contract_sha256: '06eac0f23885af158bd27352ee9f0ef68f4511ed7d706ddb05f3e978a78e51f5' };

test('fresh QA homes isolate app, model, credentials and temporary data', () => {
  const base = { SystemRoot: 'C:\\Windows', Path: 'caller', AWS_PROFILE: 'secret', HF_TOKEN: 'secret',
    LOCI_MODEL_HOME: 'caller', ELECTRON_RUN_AS_NODE: '1', PYTHONPATH: 'caller', LOCI_QA_SECONDARY_DISPLAY: '1' };
  for (const [platform, profile] of [['win32', 'C:\\QA Files\\one'], ['darwin', '/tmp/qa/one']]) {
    const { env, directories } = tissueEnvironment(profile, platform, base);
    assert.ok([...directories, env.HOME, env.TEMP, env.TMP, env.TMPDIR, env.LOCI_MODEL_HOME].every(p => p.startsWith(profile)));
    assert.ok(!Object.values(env).some(v => ['caller', 'secret'].includes(v)));
    assert.equal(env.ELECTRON_RUN_AS_NODE, undefined);
    assert.equal(env.LOCI_QA_SECONDARY_DISPLAY, '1');
    if (platform === 'win32') {
      assert.equal(env.USERPROFILE, env.HOME);
      assert.ok(directories.includes(env.APPDATA) && directories.includes(env.LOCALAPPDATA));
    }
  }
  assert.throws(() => tissueEnvironment('C:\\test', 'win32', {}), /SystemRoot/u);
});

test('Windows ownership rejects recycled parents and ambiguous or empty CIM snapshots', () => {
  const processes = [
    { pid: 3, parent: 2, start: '639000000000000030' },
    { pid: 1, parent: 0, start: '639000000000000010' },
    { pid: 2, parent: 1, start: '639000000000000020' },
    { pid: 4, parent: 1, start: '639000000000000009' },
    { pid: 5, parent: 0, start: '639000000000000040' },
  ];
  const rows = windowsTable(JSON.stringify(processes));
  assert.deepEqual([...descendants(rows, [1])], [1, 2, 3]);
  assert.deepEqual([...descendants(rows, [2])], [2, 3]);
  assert.throws(() => windowsTable('[]'));
  assert.throws(() => windowsTable(JSON.stringify([...processes, processes[0]])));
  assert.throws(() => windowsTable('[{"pid":2,"parent":1,"start":null}]'));
});

test('Windows preview requires the exact frozen CLI job, project, allowance and supervisor', () => {
  for (const study of ['C:\\QA\\t.loci-study', 'C:\\QA µ files\\t.loci-study']) {
    const project = study.includes(' ') ? '"' + study + '"' : study;
    const command = '"C:\\Program Files\\loci-engine.exe" --cli run --project ' + project +
      ' --job job-1 --cpu-seconds 600 --memory-bytes 12884901888 --supervisor-pid 42';
    const row = { command, parent: 42 };
    assert.equal(windowsPreview(row, study, 'job-1', 12 * GiB), true);
    assert.equal(windowsPreview(row, study, 'job-1', 4 * GiB), false);
    assert.equal(windowsPreview(row, study + '2', 'job-1', 12 * GiB), false);
    assert.equal(windowsPreview(row, study, 'job', 12 * GiB), false);
    assert.equal(windowsPreview({ ...row, parent: 4 }, study, 'job-1', 12 * GiB), false);
    assert.equal(windowsPreview({ ...row, command: command + ' --job other' }, study, 'job-1', 12 * GiB), false);
  }
});

test('PUMA QA checks the untouched native default before opting into the 12 GiB contract', async () => {
  let value;
  const selections = [];
  const panel = { getByLabel(name, options) {
    assert.equal(name, 'Tissue model memory allowance');
    assert.deepEqual(options, { exact: true });
    return { inputValue: async () => value, selectOption: async bytes => { selections.push(bytes); value = bytes; } };
  } };
  for (const [platform, initial] of [['darwin', 2 * GiB], ['win32', 4 * GiB]]) {
    value = String(initial);
    assert.deepEqual(await selectTissueMemory(panel, entry, platform), {
      initial_bytes: initial, working_bytes: initial, profile_contract_sha256: profile.contract_sha256,
    });
  }
  assert.deepEqual(selections, []);
  assert.deepEqual(await selectTissueMemory(panel, entry, 'win32', '12'), {
    initial_bytes: 4 * GiB, working_bytes: 12 * GiB, profile_contract_sha256: entry.extended_profile_contract_sha256,
  });
  assert.deepEqual(selections, [String(12 * GiB)]);
  await assert.rejects(selectTissueMemory(panel, entry, 'win32'), /initial tissue/);
  value = String(4 * GiB);
  await assert.rejects(selectTissueMemory(panel, entry, 'win32', '12 GB'), /LOCI_QA_TISSUE_MEMORY_GIB/);
  await assert.rejects(selectTissueMemory(panel, { profile }, 'win32', '12'), assert.AssertionError);
});

test('platform-specific prediction digests are mandatory and independent of the memory contract', () => {
  // Construct the Gaussian from the radial equation, independently of the
  // engine's filtered impulse and the checksums observed on either platform.
  const direct = new Float16Array(512 * 512);
  const viaSingle = new Float16Array(direct.length);
  let changed = 0;
  for (let i = 0; i < direct.length; i++) {
    const dx = i % 512 - 256, dy = Math.floor(i / 512) - 256;
    const weight = 10 * Math.exp(-(dx * dx + dy * dy) / (2 * 64 ** 2));
    direct[i] = weight;
    viaSingle[i] = Math.fround(weight);
    if (direct[i] !== viaSingle[i]) changed++;
  }
  assert.equal(changed, 24);
  const digest = a => createHash('sha256').update(a).digest('hex');
  const macWeights = digest(direct), windowsWeights = digest(viaSingle);
  assert.equal(macWeights, '4eab98d94cb52c65707348c7a5694c80ab6dabe7e4a556b88f0df635336dcb9d');
  const reference = {
    profile, request: { series: 0 }, decoding: { shape: [1024, 1024, 4] }, preprocessing: {}, tiles: {},
    execution: { gaussian_sha256: macWeights, network_calls: 4 },
    resource_preflight: { working_memory_limit_bytes: 2 * GiB },
    runtime: { versions: { torch: '2.13.0', numpy: '2.4.6', scipy: '1.18.1' }, device: 'cpu',
      runtime_import_verified: true, torch_git_version: 'cf30153c4c131c8164ee7798e5022d810682e2cb' },
    artifacts: {
      logits: { axes: 'CYX', shape: [6, 64, 64], dtype: 'float16', sha256: 'a77ec7588c40e4658be290b97199a527ce1e63a1a872dab50dee39dce1317ff5' },
      weight_sum: { axes: 'YX', shape: [64, 64], dtype: 'float16', sha256: '52b20b92c41803884161b0a79f6005ba36fd6eef0390a0d4354252d48e3015a8' },
      class_labels: { axes: 'YX', shape: [64, 64], dtype: 'uint8', sha256: '155ab3509f1374519a2bc3887472b006ea0f68c12b1a40fab4446cf988f0c37c' },
      probabilities: { axes: 'CYX', shape: [6, 64, 64], dtype: 'float32', sha256: '3833cada4c4c28081706e6e109059927eae232b0da0a03daef87a7f4054585da' },
    },
  };
  const windowsSha = '99bf793a4716e6043ace0cfc1fb255f459979bbd140161ef64fe6f898cb9231c';
  for (const [platform, gib] of [['darwin', 2], ['win32', 4], ['win32', 12]]) {
    const inference = structuredClone(reference);
    if (platform === 'win32') {
      inference.execution.gaussian_sha256 = windowsWeights;
      inference.artifacts.logits.sha256 = '987f4885b6b53557b884d6fcbf6f840dfc6c7325cbd3a5a6c1756eea68a356b5';
      inference.artifacts.probabilities.sha256 = windowsSha;
      inference.runtime.versions.torch = '2.13.0+cpu';
    }
    if (gib === 12) {
      inference.profile.version = '0.2.0';
      inference.profile.resources.maximum_working_bytes = 2 ** 40;
      inference.profile.contract_sha256 = entry.extended_profile_contract_sha256;
    }
    inference.resource_preflight.working_memory_limit_bytes = gib * GiB;
    const memory = { working_bytes: gib * GiB, profile_contract_sha256: inference.profile.contract_sha256 };
    const check = observed => checkTissueInference(observed, reference, platform, memory);
    check(inference);
    for (const alter of [
      value => { value.execution.gaussian_sha256 = platform === 'win32' ? macWeights : windowsWeights; },
      value => { value.execution.network_calls--; },
      value => { value.artifacts.logits.sha256 = '0'.repeat(64); },
      value => { delete value.artifacts.weight_sum; },
      value => { value.artifacts.probabilities.sha256 = platform === 'win32' ? reference.artifacts.probabilities.sha256 : windowsSha; },
      value => { value.artifacts.class_labels.sha256 = 'f'.repeat(64); },
      value => { value.artifacts.probabilities.axes = 'YXC'; },
      value => { value.runtime.versions.torch = platform === 'win32' ? '2.13.0' : '2.13.0+cpu'; },
      value => { value.profile.contract_sha256 = '0'.repeat(64); },
      value => { value.resource_preflight.working_memory_limit_bytes += 1; },
      value => { value.tiles.planned_network_calls = 1; },
    ]) {
      const changed = structuredClone(inference);
      alter(changed);
      assert.throws(() => check(changed), assert.AssertionError);
    }
  }
});

test('decoded CYX comparison rejects extra values, larger errors, changed argmax, non-finite scores and any Mac drift', {
  skip: !process.env.LOCI_QA_PYTHON && 'Set LOCI_QA_PYTHON to the checkout engine Python',
}, async () => {
  const python = process.env.LOCI_QA_PYTHON;
  assert.ok(path.isAbsolute(python));
  const script = String.raw`
import hashlib, json
import numpy as np
${tissueArrayChecks}
scores = np.zeros((6,64,64), np.float32)
scores[0] = 1
classes = np.zeros((64,64), np.uint8)
expected = dict(probabilities=scores, class_labels=classes)
def check(changed, windows=True, labels=classes):
    return compare_predictions(dict(probabilities=changed, class_labels=labels), expected, windows)
def reject(*args):
    try:
        check(*args)
    except AssertionError:
        return
    raise AssertionError('Accepted an invalid probability or label grid')
assert check(scores, False)['probabilities']['bitwise_equal']
changed = scores.copy()
changed[1,0,:5] = 2.29e-8
stats = check(changed)['probabilities']
reject(changed, False)
reject(changed, True, classes + 1)
changed[1,0,5] = 1e-12
reject(changed)
for value in [2.31e-8, np.nan, np.inf]:
    changed[1,0,5] = 0
    changed[1,0,0] = value
    reject(changed)
scores[:,0,0] = np.float32(1/6)
changed = scores.copy()
changed[1,0,0] = np.nextafter(changed[1,0,0], np.float32(1))
reject(changed)
print(json.dumps(stats))
`;
  const { stdout } = await promisify(execFile)(python, ['-I', '-B', '-c', script]);
  const stats = JSON.parse(stdout);
  assert.equal(stats.entries, 24576);
  assert.equal(stats.changed_entries, 5);
  assert.equal(stats.changed_vectors, 5);
  assert.equal(stats.argmax_changes, 0);
  assert.equal(stats.bitwise_equal, false);
  assert.equal(stats.maximum_absolute_difference, Math.fround(2.29e-8));
});

test('independent region readback catches relabeling, source offsets, invented intensity and score-plane changes', {
  skip: !process.env.LOCI_QA_PYTHON && 'Set LOCI_QA_PYTHON to the checkout engine Python',
}, async () => {
  const python = process.env.LOCI_QA_PYTHON;
  assert.ok(path.isAbsolute(python));
  const script = String.raw`
import numpy as np
${tissueArrayChecks}
# 51 by 57 rectangle with the fixture's pixel count and independently known moments.
classes = np.zeros((64,64), np.uint8)
classes[1:52, 7:] = 4
scores = np.eye(6, dtype=np.float32)[classes].transpose(2,0,1)
arrays = dict(class_labels=classes, probabilities=scores, labels=(classes==4).astype(np.uint32), image=scores[4].copy())
row = dict(label=1, voxel_count=2907, measure=2907., measure_kind='area', measure_unit='pixel^2',
           centroid_index=[26,35], index_axes='YX', centroid_world_xyz=[995,26,0], world_frame='image',
           distance_unit='pixel', bbox_start=[1,7], bbox_stop_exclusive=[52,64], touches_crop_border=True,
           intensity={}, nearest_centroid_distance=None, principal_rms_radii=[np.sqrt((n*n-1)/12) for n in (57,51,1)])
assert check_tissue_regions(arrays, [row])['pixel_count'] == 2907
for state, measurement in (
    (dict(arrays, labels=arrays['labels']*2), row),
    (dict(arrays, image=scores[0]), row),
    (arrays, dict(row, centroid_world_xyz=[35,26,0])),
    (arrays, dict(row, intensity={'red': 0})),
    (arrays, dict(row, principal_rms_radii=[0,0,0])),
):
    try:
        check_tissue_regions(state, [measurement])
    except AssertionError:
        continue
    raise AssertionError('Accepted invalid retained region data')
`;
  await promisify(execFile)(python, ['-I', '-B', '-c', script]);
});
