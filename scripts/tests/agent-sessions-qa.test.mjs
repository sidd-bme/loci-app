import assert from 'node:assert/strict';
import test from 'node:test';
import { sessionConfiguration, sessionEnvironment } from '../../desktop/tests/agent-sessions.qa.mjs';

const windows = { platform: 'win32', arch: 'x64' };
const checkout = 'D:\\Loci';
const base = {
  LOCI_PACKAGED_APP: 'C:\\Private Apps\\Loci\\app-0.2.0',
  LOCI_QA_PYTHON: 'D:\\Loci\\engine\\.venv\\Scripts\\python.exe',
  LOCI_QA_OUTPUT_ROOT: 'D:\\Loci QA\\助手 sessions',
  LOCI_QA_SOURCE_COMMIT: 'a'.repeat(40),
};

test('session QA uses the selected Windows version or unpacked directory and the same macOS bundle layout', () => {
  for (const app of [base.LOCI_PACKAGED_APP, 'D:\\Loci\\desktop\\out\\Loci-win32-x64']) {
    const config = sessionConfiguration({ ...base, LOCI_PACKAGED_APP: app }, windows, checkout);
    assert.equal(config.executable, app + '\\Loci.exe');
    assert.equal(config.worker, app + '\\resources\\loci-engine\\loci-engine.exe');
    assert.equal(config.asar, app + '\\resources\\app.asar');
    assert.equal(config.buildFile, app + '\\resources\\loci-build-identity.json');
    assert.equal(config.root, base.LOCI_QA_OUTPUT_ROOT);
  }
  const mac = sessionConfiguration({
    LOCI_PACKAGED_APP: '/QA/Loci.app', LOCI_QA_PYTHON: '/repo/engine/.venv/bin/python',
    LOCI_QA_SOURCE_COMMIT: base.LOCI_QA_SOURCE_COMMIT,
  }, { platform: 'darwin', arch: 'arm64' }, '/repo');
  assert.equal(mac.executable, '/QA/Loci.app/Contents/MacOS/Loci');
  assert.equal(mac.worker, '/QA/Loci.app/Contents/Resources/loci-engine/loci-engine');
  assert.equal(mac.root, '/repo/.loci/evidence/qa/agent-sessions');
});

test('session QA rejects missing, shared or shell-expanded Windows paths and unsupported builds', () => {
  const config = overrides => sessionConfiguration({ ...base, ...overrides }, windows, checkout);
  for (const root of [undefined, '.\\agent', '\\\\remote\\share', 'D:\\%USERPROFILE%', 'D:\\bad!name',
    'D:\\LOCI\\.loci\\evidence', 'D:\\qa\\..\\Loci', 'C:\\PRIVATE APPS\\Loci\\new', base.LOCI_PACKAGED_APP]) {
    assert.throws(() => config({ LOCI_QA_OUTPUT_ROOT: root }));
  }
  assert.throws(() => config({ LOCI_PACKAGED_APP: 'C:\\%APPDATA%\\Loci' }), /literal/);
  assert.throws(() => config({ LOCI_QA_PYTHON: 'D:\\python.cmd' }), /interpreter/);
  assert.throws(() => config({ LOCI_QA_SOURCE_COMMIT: 'abcdef0' }), /exact LOCI_QA_SOURCE_COMMIT/);
  assert.throws(() => sessionConfiguration(base, { ...windows, arch: 'arm64' }, checkout), /Windows x64/);
  assert.throws(() => sessionConfiguration(base, { platform: 'linux', arch: 'x64' }, checkout), /supports macOS/);
});

test('session QA confines the SDK, CLI and Electron settings to the fresh run and strips inherited credentials', () => {
  const profile = base.LOCI_QA_OUTPUT_ROOT + '\\run-unique\\user-data';
  const host = {
    SystemRoot: 'C:\\Windows', APPDATA: 'C:\\user', USERPROFILE: 'C:\\user', Path: 'C:\\dev', PYTHONPATH: 'D:\\local',
    LOCI_MODEL_HOME: 'C:\\real-models', ELECTRON_RUN_AS_NODE: '1', HF_TOKEN: 'secret', SSH_AUTH_SOCK: 'socket',
    HTTPS_PROXY: 'https://secret@example.invalid', OPENAI_API_KEY: 'private', LOCI_QA_SECONDARY_DISPLAY: 'iPad',
  };
  const isolated = sessionEnvironment(profile, 'win32', host);
  assert.deepEqual(isolated, sessionEnvironment(profile, 'win32', { SYSTEMROOT: host.SystemRoot }));
  assert.ok(isolated.directories.every(directory => directory.startsWith(profile + '\\')));
  for (const key of ['APPDATA', 'LOCALAPPDATA', 'HOME', 'USERPROFILE', 'TEMP', 'TMP', 'XDG_CACHE_HOME', 'LOCI_MODEL_HOME']) {
    assert.ok(isolated.env[key].startsWith(profile + '\\'), key);
  }
  assert.equal(isolated.env.LOCI_MODEL_HOME, profile + '\\models');
  assert.equal(isolated.env.PYTHONNOUSERSITE, '1');
  assert.equal(isolated.env.LOCI_QA_SKIP_SETUP, '1');
  const mac = sessionEnvironment('/qa/user-data', 'darwin', host);
  assert.equal(mac.env.LOCI_QA_SECONDARY_DISPLAY, 'iPad');
  assert.equal(mac.env.LOCI_MODEL_HOME, '/qa/user-data/models');
  assert.equal(mac.env.OPENAI_API_KEY, undefined);
});
