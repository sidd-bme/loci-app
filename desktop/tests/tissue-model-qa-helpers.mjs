import assert from 'node:assert/strict';
import path from 'node:path';
import { preparePythonEnv } from '../../scripts/packaged-qa-platform.mjs';

const GiB = 1024 ** 3;
// Windows x64, Torch 2.13.0+cpu, TRAINING004 corner ROI. The half-precision
// Gaussian on this build rounds through float32. See the analytic test.
const windowsGaussian = 'e64274f6de328a927c49c228f9bd0769e781d09034ae7545999ff105e1154c0a';
const windowsLogits = '987f4885b6b53557b884d6fcbf6f840dfc6c7325cbd3a5a6c1756eea68a356b5';
const windowsProbabilities = '99bf793a4716e6043ace0cfc1fb255f459979bbd140161ef64fe6f898cb9231c';
const extendedProfile = '06eac0f23885af158bd27352ee9f0ef68f4511ed7d706ddb05f3e978a78e51f5';

export async function selectTissueMemory(panel, profileEntry, platform, requestedGiB) {
  assert.ok(requestedGiB === undefined || requestedGiB === '12', 'LOCI_QA_TISSUE_MEMORY_GIB must be omitted or 12');
  const control = panel.getByLabel('Tissue model memory allowance', { exact: true });
  const initial = (platform === 'win32' ? 4 : 2) * GiB;
  assert.equal(await control.inputValue(), String(initial), 'Unexpected initial tissue memory allowance');
  const selected = requestedGiB === undefined ? initial : 12 * GiB;
  if (selected !== initial) await control.selectOption(String(selected));
  assert.equal(await control.inputValue(), String(selected), 'Tissue allowance selection did not persist');
  const extended = selected > 8 * GiB;
  if (extended) assert.equal(profileEntry.extended_profile_contract_sha256, extendedProfile);
  return { initial_bytes: initial, working_bytes: selected,
    profile_contract_sha256: extended ? extendedProfile : profileEntry.profile.contract_sha256 };
}

export function checkTissueInference(inference, reference, platform, memory) {
  const windows = platform === 'win32';
  for (const key of ['request', 'decoding', 'preprocessing', 'tiles'])
    assert.deepEqual(inference[key], reference[key], `Reference applicability: ${key}`);
  assert.deepEqual(inference.execution, windows
    ? { ...reference.execution, gaussian_sha256: windowsGaussian }
    : reference.execution, 'Tissue forward pass and Gaussian weights');
  const profile = memory.working_bytes > 8 * GiB ? {
    ...reference.profile, version: '0.2.0', contract_sha256: extendedProfile,
    resources: { ...reference.profile.resources, maximum_working_bytes: 2 ** 40 },
  } : reference.profile;
  assert.deepEqual(inference.profile, profile, 'Unexpected tissue inference profile');
  assert.equal(inference.profile.contract_sha256, memory.profile_contract_sha256);
  assert.deepEqual(inference.resource_preflight, { ...reference.resource_preflight, working_memory_limit_bytes: memory.working_bytes });
  assert.deepEqual(inference.runtime.versions, { numpy: '2.4.6', scipy: '1.18.1', torch: windows ? '2.13.0+cpu' : '2.13.0' });
  assert.equal(inference.runtime.torch_git_version, reference.runtime.torch_git_version);
  assert.equal(inference.runtime.device, 'cpu');
  assert.equal(inference.runtime.runtime_import_verified, true);
  const expected = reference.artifacts;
  assert.deepEqual(inference.artifacts, windows ? {
    ...expected,
    logits: { ...expected.logits, sha256: windowsLogits },
    probabilities: { ...expected.probabilities, sha256: windowsProbabilities },
  } : expected, 'Raw tissue inference identities');
}

// The platform digest is mandatory even if the numerical difference is tiny.
// These independent comparisons use the original Mac arrays on both platforms.
export const tissueArrayChecks = String.raw`
def compare_predictions(actual, expected, windows):
    classes, scores = actual['class_labels'], actual['probabilities']
    assert classes.shape == (64, 64) and classes.dtype == np.uint8
    assert scores.shape == (6, 64, 64) and scores.dtype == np.float32
    checks = {}
    for key, reference in expected.items():
        observed = actual[key]
        assert observed.shape == reference.shape and observed.dtype == reference.dtype
        assert np.isfinite(observed).all() and np.isfinite(reference).all()
        delta = np.abs(observed.astype(np.float64) - reference.astype(np.float64))
        checks[key] = {
            'shape': list(observed.shape), 'dtype': str(observed.dtype), 'entries': observed.size,
            'bitwise_equal': observed.tobytes() == reference.tobytes(),
            'raw_sha256': hashlib.sha256(observed.tobytes()).hexdigest(),
            'reference_raw_sha256': hashlib.sha256(reference.tobytes()).hexdigest(),
            'changed_entries': int(np.count_nonzero(delta)),
            'maximum_absolute_difference': float(delta.max()),
        }
        if key != 'probabilities' or not windows:
            assert checks[key]['bitwise_equal'], key
    reference = expected['probabilities']
    stats = checks['probabilities']
    stats['changed_vectors'] = int(np.count_nonzero(np.any(scores != reference, axis=0)))
    stats['argmax_changes'] = int(np.count_nonzero(scores.argmax(0) != reference.argmax(0)))
    assert stats['changed_entries'] <= 5 and stats['maximum_absolute_difference'] < 2.3e-8
    assert stats['argmax_changes'] == 0
    np.testing.assert_array_equal(classes, scores.argmax(0))
    return checks

def check_tissue_regions(arrays, rows):
    # This exact reference has one face-connected region. Derive all geometry
    # independently in YX indices and the source XYZ pixel frame.
    mask = arrays['class_labels'] == 4
    assert arrays['labels'].dtype == np.uint32 and arrays['image'].dtype == np.float32
    np.testing.assert_array_equal(arrays['labels'], mask.astype(np.uint32))
    assert arrays['image'].shape == mask.shape and arrays['image'].tobytes() == arrays['probabilities'][4].tobytes()
    yx = np.argwhere(mask)
    assert len(yx) == 2907 and len(rows) == 1
    center = yx.mean(axis=0)
    start, stop = yx.min(axis=0), yx.max(axis=0) + 1
    expected = {
        'label': 1, 'voxel_count': len(yx), 'measure': len(yx), 'measure_kind': 'area',
        'measure_unit': 'pixel^2', 'centroid_index': center.tolist(), 'index_axes': 'YX',
        'centroid_world_xyz': [(yx[:, 1] + 960).mean(), center[0], 0],
        'world_frame': 'image', 'distance_unit': 'pixel', 'bbox_start': start.tolist(),
        'bbox_stop_exclusive': stop.tolist(), 'touches_crop_border': bool(np.any(start == 0) or np.any(stop == 64)),
        'intensity': {}, 'nearest_centroid_distance': None,
    }
    row = dict(rows[0])
    radii = row.pop('principal_rms_radii')
    assert row == expected, 'Tissue region measurements differ from the reference grid'
    # SVD of centered coordinates is independent of the worker's covariance eigensolver.
    rms = np.linalg.svd(yx - center, compute_uv=False) / np.sqrt(len(yx))
    np.testing.assert_allclose(radii, [*rms, 0.0], rtol=0, atol=1e-12)
    return {'region_count': 1, 'pixel_count': len(yx), 'all_measurement_fields_verified': True}
`;

// Read only the exported bundle, after the app exits. Decode canonical Python
// numbers here because a JS round-trip would change 1.0 to 1 in the receipt.
export const tissueExportCheck = String.raw`
import csv, hashlib, json, pathlib, sys
import numpy as np
import tifffile
root = pathlib.Path(sys.argv[1])
def bounded(name):
    path = root / name
    assert not path.is_symlink() and path.is_file() and path.stat().st_size < 2 * 1024**2
    return path

def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(',', ':'), allow_nan=False).encode()).hexdigest()

result = json.loads(bounded('result.json').read_text(encoding='utf-8'))['result']
model = result['provenance']['tissue_model']
rows = result['provenance']['measurements']
assert digest(model['receipt']) == model['preview']['preview_hash'] == sys.argv[2]
assert digest(rows) == model['receipt']['measurements_sha256']
assert len(rows) == 1 and rows[0]['intensity'] == {}
flat = {}
for key, value in rows[0].items():
    if isinstance(value, list):
        flat.update({f'{key}:{axis}': str(number) for axis, number in enumerate(value)})
    elif key != 'intensity':
        flat[key] = '' if value is None else str(value)
with bounded('objects.csv').open(encoding='utf-8', newline='') as stream:
    reader = csv.DictReader(stream)
    assert reader.fieldnames == sorted(flat) and list(reader) == [flat]
assert set(result['arrays']) == {'labels','image','class_labels','probabilities'}
for key, descriptor in result['arrays'].items():
    path = bounded(key + '.npy')
    assert hashlib.sha256(path.read_bytes()).hexdigest() == descriptor['sha256']
    array = np.load(path, allow_pickle=False)
    raw = model['receipt']['artifacts'][key]
    assert hashlib.sha256(array.tobytes()).hexdigest() == raw['sha256']
    with tifffile.TiffFile(bounded(key + '.ome.tif')) as file:
        assert file.is_ome and len(file.series) == 1 and file.series[0].axes == raw['axes']
        assert file.series[0].shape == array.shape and file.series[0].dtype == array.dtype
        image = file.asarray()
    assert image.shape == array.shape and image.dtype == array.dtype and image.tobytes() == array.tobytes()
print(json.dumps({'preview_hash': sys.argv[2], 'measurements_sha256': digest(rows),
                  'objects_csv_equal': True, 'exact_npy_and_ome_tiff': sorted(result['arrays'])}))
`;

export function tissueEnvironment(profile, platform, base = process.env) {
  const windows = platform === 'win32';
  const paths = windows ? path.win32 : path.posix;
  const home = paths.join(profile, 'home'), temp = paths.join(profile, 'tmp');
  // Allowlist only. Never inherit caller credentials, model paths or interpreter overrides.
  const env = preparePythonEnv({
    HOME: home, TEMP: temp, TMP: temp, TMPDIR: temp, XDG_CACHE_HOME: paths.join(home, '.cache'),
    LOCI_MODEL_HOME: paths.join(profile, 'models'), LOCI_QA_SKIP_SETUP: '1',
    PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
  });
  const directories = [home, temp, env.XDG_CACHE_HOME];
  if (windows) {
    const root = Object.entries(base).find(([key]) => key.toUpperCase() === 'SYSTEMROOT')?.[1];
    assert.ok(root && paths.isAbsolute(root), 'Missing Windows SystemRoot');
    const system = paths.join(root, 'System32');
    Object.assign(env, {
      SystemRoot: root, WINDIR: root, ComSpec: paths.join(system, 'cmd.exe'),
      PATH: [system, root, paths.join(system, 'Wbem')].join(';'),
      USERPROFILE: home, APPDATA: paths.join(home, 'Roaming'), LOCALAPPDATA: paths.join(home, 'Local'),
    });
    directories.push(env.APPDATA, env.LOCALAPPDATA);
  }
  for (const key of ['LOCI_QA_SECONDARY_DISPLAY', 'LOCI_QA_SECONDARY_DISPLAY_ID']) {
    if (base[key]) env[key] = base[key];
  }
  return { env, directories };
}

// CIM creation times distinguish recycled PIDs. Only return command lines for this build's worker.
export const windowsScan = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$rows = @(foreach ($p in Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,CreationDate,ExecutablePath,CommandLine) {
  if ($p.ProcessId -eq 0) { continue }
  $row = @{pid=$p.ProcessId; parent=$p.ParentProcessId; start=$p.CreationDate.ToUniversalTime().Ticks.ToString()}
  if ($p.ExecutablePath -eq $env:LOCI_QA_WORKER) { $row.command = $p.CommandLine }
  $row
})
ConvertTo-Json -InputObject $rows -Compress
`;

export function windowsTable(stdout) {
  const rows = new Map();
  for (const row of JSON.parse(stdout)) {
    assert.ok(Number.isSafeInteger(row.pid) && row.pid > 0 && !rows.has(row.pid));
    assert.ok(Number.isSafeInteger(row.parent) && row.parent >= 0);
    assert.match(row.start, /^\d{18}$/u);
    rows.set(row.pid, row);
  }
  assert.ok(rows.size, 'Empty CIM process snapshot');
  return rows;
}

export function descendants(rows, roots) {
  const members = new Set(roots);
  for (;;) {
    const before = members.size;
    for (const [pid, row] of rows) {
      if (members.has(row.parent) && rows.get(row.parent).start <= row.start) members.add(pid);
    }
    if (members.size === before) return members;
  }
}

export function windowsPreview(row, study, jobId, workingBytes) {
  // Frozen research_command uses Python list2cmdline. The project is the only
  // potentially quoted argument after --cli, and file names cannot contain ".
  const match = /^(?:"[^"]+"|\S+) --cli run --project (?:"([^"]+)"|(\S+)) --job (\S+) --cpu-seconds 600 --memory-bytes (\d+) --supervisor-pid (\d+)$/u.exec(row.command ?? '');
  return Boolean(match && path.win32.relative(study, match[1] ?? match[2]) === '' &&
    match[3] === jobId && match[4] === String(workingBytes) && match[5] === String(row.parent));
}
