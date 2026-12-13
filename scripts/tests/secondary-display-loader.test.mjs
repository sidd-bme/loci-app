import test from 'node:test';
import path from 'node:path';
import assert from 'node:assert/strict';
import {
  cocoaScreenToElectron,
  extractUserDataDir,
  guardedLaunchEnvironment,
  selectSecondaryDisplay,
  windowBoundsFor,
  verifyLaunchedApp,
  requireGuardedPackage,
} from '../qa/secondary-display-loader.mjs';

test('boots Electron when a terminal runs as Node and pins the chosen display without mutating the parent', () => {
  const parent = Object.freeze({ ELECTRON_RUN_AS_NODE: '1', PATH: '/usr/bin', LOCI_QA_SECONDARY_DISPLAY_ID: '1' });
  assert.deepEqual(guardedLaunchEnvironment(parent, { id: 4, name: 'Sidecar Display' }), {
    PATH: '/usr/bin', LOCI_QA_SECONDARY_DISPLAY: 'Sidecar Display', LOCI_QA_SECONDARY_DISPLAY_ID: '4',
  });
});

test('extracts only an explicit user-data-dir argument', () => {
  assert.equal(extractUserDataDir(['--foo', '--user-data-dir=/tmp/qa-profile']), path.resolve('/tmp/qa-profile'));
  assert.equal(extractUserDataDir(['--user-data-dir', '/tmp/qa-profile']), path.resolve('/tmp/qa-profile'));
  for (const args of [['--user-data-dirx=/tmp/nope'], ['--user-data-dir='], ['--user-data-dir'],
    ['--user-data-dir=tmp/profile'], ['--user-data-dir=/tmp/profile', '--user-data-dir=/tmp/other']]) {
    assert.throws(() => extractUserDataDir(args), /exact --user-data-dir/);
  }
});

test('converts Cocoa bottom-origin display coordinates to Electron top-origin coordinates', () => {
  const display = cocoaScreenToElectron({
    id: 42,
    name: 'Sidecar Display',
    primary: false,
    frame: { x: 1440, y: -200, width: 1366, height: 1024 },
    visibleFrame: { x: 1440, y: -200, width: 1366, height: 1000 },
  }, 900);
  assert.deepEqual(display.bounds, { x: 1440, y: 76, width: 1366, height: 1024 });
  assert.deepEqual(display.workArea, { x: 1440, y: 100, width: 1366, height: 1000 });
});

test('requires exactly one non-primary named display with adequate dimensions', () => {
  const display = { id: 7, name: 'Sidecar Display', primary: false, bounds: { x: 0, y: 0, width: 1366, height: 1024 }, workArea: { x: 0, y: 24, width: 1366, height: 1000 } };
  assert.equal(selectSecondaryDisplay([display], 'Sidecar Display'), display);
  assert.throws(() => selectSecondaryDisplay([display, display], 'Sidecar Display'), /found 2/);
  assert.throws(() => selectSecondaryDisplay([{ ...display, primary: true }], 'Sidecar Display'), /primary/);
  assert.throws(() => selectSecondaryDisplay([{ ...display, bounds: { width: 1000, height: 800 } }], 'Sidecar Display'), /below the 1024x720 minimum/);
});

test('clamps launch size to the selected work area while respecting the QA range', () => {
  const display = { name: 'Sidecar Display', workArea: { x: 1400, y: 30, width: 1280, height: 900 } };
  assert.deepEqual(windowBoundsFor(display), { x: 1400, y: 30, width: 1280, height: 900 });
  assert.deepEqual(windowBoundsFor({ name: 'large', workArea: { x: 200, y: 10, width: 1800, height: 1200 } }), { x: 417, y: 98, width: 1366, height: 1024 });
  assert.throws(() => windowBoundsFor({ name: 'small', workArea: { x: 0, y: 0, width: 1000, height: 700 } }), /less than 1024x720/);
});

test('rejects a non-iPad display, an unusable visible area, or a missing identity before launch', () => {
  const area = { x: -1366, y: 50, width: 1366, height: 1024 };
  const display = { id: 2, name: 'iPad', primary: false, bounds: area, workArea: area };
  assert.throws(() => selectSecondaryDisplay([{ ...display, name: 'TV' }], 'TV'), /Sidecar or iPad/);
  assert.throws(() => selectSecondaryDisplay([{ ...display, id: undefined }], 'iPad'), /identity/);
  assert.throws(() => selectSecondaryDisplay([{ ...display, workArea: { ...area, height: 680 } }], 'iPad'), /usable area/);
});

test('requires pre-show proof on every launch and every window without repositioning after launch', async () => {
  const workArea = { x: -1366, y: 24, width: 1366, height: 1000 };
  const selected = { id: 42, name: 'Sidecar Display' };
  const display = { ...selected, label: selected.name, workArea };
  const window = {
    getBounds: () => workArea, getMinimumSize: () => [1024, 720], [Symbol.for('loci.qa.sidecar')]: '42',
  };
  const windows = [window];
  const electron = {
    BrowserWindow: { getAllWindows: () => windows },
    screen: { getAllDisplays: () => [display], getDisplayMatching: () => display, getPrimaryDisplay: () => ({ id: 1 }) },
  };
  const app = { firstWindow: async () => window, evaluate: async (callback, value) => callback(electron, value) };
  await verifyLaunchedApp(app, selected);
  windows.push({ ...window, [Symbol.for('loci.qa.sidecar')]: undefined });
  await assert.rejects(verifyLaunchedApp(app, selected), /pre-show Sidecar guard/);
  windows[1] = { ...window, getBounds: () => ({ ...workArea, x: -1300 }) };
  await assert.rejects(verifyLaunchedApp(app, selected), /outside/);
  windows.pop();
  electron.screen.getPrimaryDisplay = () => display;
  await assert.rejects(verifyLaunchedApp(app, selected), /non-primary/);
});

test('rejects a pre-guard candidate before its first window could appear', () => {
  const executable = path.resolve('Loci.app/Contents/MacOS/Loci');
  assert.throws(() => requireGuardedPackage(executable, () => Buffer.from('old entry')), /Launch blocked/);
  assert.throws(() => requireGuardedPackage(undefined), /absolute/);
  requireGuardedPackage(executable, (archive, entry) => {
    assert.equal(archive, path.resolve('Loci.app/Contents/Resources/app.asar'));
    assert.equal(entry, '.vite/build/main.cjs');
    return Buffer.from('const id = process.env.LOCI_QA_SECONDARY_DISPLAY_ID, key = Symbol.for("loci.qa.sidecar");');
  });
});
