// macOS: LOCI_QA_SECONDARY_DISPLAY='<exact iPad name>' node --import
// ./scripts/qa/secondary-display-loader.mjs desktop/tests/<case>.qa.mjs
// The matching packaged app installs its guard before creating any windows.
// Native open/save pickers must be simulated by the case, never exercised here.
import { createRequire } from 'node:module';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const DISPLAY_NAME = process.env.LOCI_QA_SECONDARY_DISPLAY;
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

export function guardedLaunchEnvironment(parent, display) {
  const env = { ...parent, LOCI_QA_SECONDARY_DISPLAY: display.name,
    LOCI_QA_SECONDARY_DISPLAY_ID: String(display.id) };
  // Electron-based terminals can pass their own Node mode to child apps.
  // The real Loci binary must boot Electron for its window guard to run.
  delete env.ELECTRON_RUN_AS_NODE;
  return env;
}

export function extractUserDataDir(args = []) {
  const profiles = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (typeof arg !== 'string') continue;
    if (arg.startsWith('--user-data-dir=')) profiles.push(arg.slice('--user-data-dir='.length));
    if (arg === '--user-data-dir') profiles.push(args[++index]);
  }
  if (profiles.length !== 1 || typeof profiles[0] !== 'string' || !path.isAbsolute(profiles[0])) {
    throw new Error('Secondary-display QA requires one exact --user-data-dir argument with an absolute path.');
  }
  return path.resolve(profiles[0]);
}

export function cocoaScreenToElectron(screen, primaryTop) {
  const { x, y, width, height } = screen.frame;
  const visible = screen.visibleFrame;
  return {
    id: Number(screen.id),
    name: screen.name,
    primary: Boolean(screen.primary),
    bounds: { x, y: primaryTop - (y + height), width, height },
    workArea: { x: visible.x, y: primaryTop - (visible.y + visible.height), width: visible.width, height: visible.height },
  };
}

export function selectSecondaryDisplay(displays, name) {
  if (!/sidecar|ipad/iu.test(name)) throw new Error('Expected the exact name of a Sidecar or iPad display.');
  const matches = displays.filter(({ name: displayName }) => displayName === name);
  if (matches.length !== 1) throw new Error(`Expected one display named ${JSON.stringify(name)}; found ${matches.length}.`);
  const display = matches[0];
  if (!Number.isSafeInteger(display.id)) throw new Error('The selected display has no usable identity.');
  if (display.primary) throw new Error(`Display ${JSON.stringify(name)} is the primary display.`);
  if (display.bounds.width < 1024 || display.bounds.height < 720) throw new Error(`Display ${JSON.stringify(name)} is below the 1024x720 minimum.`);
  windowBoundsFor(display);
  return display;
}

export function windowBoundsFor(display) {
  const area = display.workArea;
  const width = Math.min(1366, area.width);
  const height = Math.min(1024, area.height);
  if (width < 1024 || height < 720) throw new Error(`Display ${JSON.stringify(display.name)} has less than 1024x720 usable area.`);
  return { x: area.x + Math.floor((area.width - width) / 2), y: area.y + Math.floor((area.height - height) / 2), width, height };
}

// JXA reads AppKit without compiling a Swift program at every QA launch.
const screenQuery = String.raw`
ObjC.import('AppKit');
const screens = $.NSScreen.screens.js;
if (!screens.length) throw new Error('No NSScreen available');
const primary = screens.findIndex(s => s.frame.origin.x === 0 && s.frame.origin.y === 0);
if (primary < 0) throw new Error('No primary NSScreen origin');
const primaryTop = screens[primary].frame.size.height;
const rect = r => ({x:r.origin.x, y:r.origin.y, width:r.size.width, height:r.size.height});
JSON.stringify(screens.map((s, i) => ({
  id: s.deviceDescription.objectForKey('NSScreenNumber').js,
  name: s.localizedName.js, primary: i === primary,
  frame: rect(s.frame), visibleFrame: rect(s.visibleFrame), primaryTop
})));
`;

export function queryDisplays() {
  const result = spawnSync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', screenQuery], { encoding: 'utf8', timeout: 10000, maxBuffer: 1024 * 1024 });
  if (result.error || result.status !== 0) throw new Error(`NSScreen query failed: ${(result.stderr || result.error?.message || `exit ${result.status}`).trim()}`);
  let raw;
  try { raw = JSON.parse(result.stdout); } catch { throw new Error(`NSScreen query returned invalid JSON: ${result.stdout.slice(0, 300)}`); }
  const primaryTop = raw.find((screen) => screen.primary)?.primaryTop ?? raw[0]?.primaryTop;
  return raw.map((screen) => cocoaScreenToElectron(screen, primaryTop));
}

function trace(event, values = {}) {
  process.stdout.write(`${JSON.stringify({ qa: 'secondary-display', event, ...values })}\n`);
}

// An older candidate would otherwise be rejected only after its first show.
// This is a compatibility check. Each driver still verifies the build identity.
export function requireGuardedPackage(executablePath, extractFile) {
  if (!executablePath || !path.isAbsolute(executablePath)) throw new Error('Expected an absolute packaged executable path.');
  const archive = path.resolve(path.dirname(executablePath), '../Resources/app.asar');
  const main = extractFile(archive, '.vite/build/main.cjs');
  if (!main.includes('loci.qa.sidecar') || !main.includes('LOCI_QA_SECONDARY_DISPLAY_ID')) {
    throw new Error('This package predates pre-show Sidecar protection. Launch blocked.');
  }
}

// Do not reposition an already visible window or overwrite the profile.
// Verify that the main process actually guarded startup, including relaunch.
export async function verifyLaunchedApp(app, selected) {
  await app.firstWindow();
  const state = await app.evaluate(({ BrowserWindow, screen }, id) => {
    const display = screen.getAllDisplays().find(candidate => candidate.id === id);
    return {
      display: display && { label: display.label, workArea: display.workArea },
      primary: screen.getPrimaryDisplay().id,
      windows: BrowserWindow.getAllWindows().map(window => {
        const bounds = window.getBounds();
        return { bounds, display: screen.getDisplayMatching(bounds).id,
          minimum: window.getMinimumSize(), guard: window[Symbol.for('loci.qa.sidecar')] };
      }),
    };
  }, selected.id);
  if (!state.display || state.display.label !== selected.name || state.primary === selected.id || !state.windows.length) {
    throw new Error('Electron could not verify the non-primary Sidecar display and first window.');
  }
  const area = state.display.workArea;
  windowBoundsFor({ ...selected, workArea: area });
  for (const { bounds, display, minimum, guard } of state.windows) {
    if (guard !== String(selected.id)) throw new Error('This app does not confirm a pre-show Sidecar guard.');
    if (display !== selected.id || bounds.width < minimum[0] || bounds.height < minimum[1] ||
        bounds.x < area.x || bounds.y < area.y || bounds.x + bounds.width > area.x + area.width ||
        bounds.y + bounds.height > area.y + area.height) throw new Error('A QA window is outside the selected work area.');
  }
  trace('launch-placed', { display: { id: selected.id, name: selected.name },
    bounds: state.windows[0].bounds, guarded_windows: state.windows.length, pickers: 'simulation-only' });
}

if (DISPLAY_NAME) {
  if (process.platform !== 'darwin') throw new Error('Secondary-display QA loader supports macOS only.');
  const displays = queryDisplays();
  const selected = selectSecondaryDisplay(displays, DISPLAY_NAME);
  const requireFromDesktop = createRequire(path.join(root, 'desktop', 'package.json'));
  const { _electron } = requireFromDesktop('playwright');
  const { extractFile } = requireFromDesktop('@electron/asar');
  const originalLaunch = _electron.launch.bind(_electron);
  _electron.launch = async (options = {}) => {
    extractUserDataDir(options.args ?? []);
    requireGuardedPackage(options.executablePath, extractFile);
    const current = selectSecondaryDisplay(queryDisplays(), DISPLAY_NAME);
    if (current.id !== selected.id) throw new Error('Sidecar changed between launches.');
    const env = guardedLaunchEnvironment(options.env ?? process.env, selected);
    // Legacy journeys own a disposable profile and begin at the launcher.
    if (process.env.LOCI_QA_WITH_SETUP !== "1") env.LOCI_QA_SKIP_SETUP = "1";
    trace('launch-request', { display: { id: current.id, name: current.name }, work_area: current.workArea });
    let app;
    try {
      app = await originalLaunch({ ...options, env });
      await verifyLaunchedApp(app, selected);
      return app;
    } catch (error) {
      trace('blocked', { display_id: selected.id });
      if (app) {
        try { await app.evaluate(({ app: electronApp, BrowserWindow }) => { for (const window of BrowserWindow.getAllWindows()) window.hide(); electronApp.exit(1); }); } catch {}
      }
      throw error;
    }
  };
  trace('enabled', { display: { id: selected.id, name: selected.name }, displays });
}
