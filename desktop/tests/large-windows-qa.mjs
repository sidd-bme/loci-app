/** Windows-specific preflight and process evidence shared by the two large-image journeys. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { isPathInside, resolvePackagedAppLayout } from "../../scripts/packaged-qa-platform.mjs";
import { placeQaWindow } from "../../scripts/qa/display-placement.mjs";
import { parseDevelopmentBuildIdentity } from "../src/main/build-identity.ts";
import { checkWindowsDirectory, sessionEnvironment } from "./agent-sessions.qa.mjs";
import { plainDirectory, plainFile, projectRoot, run } from "./research-model-workbench.qa.mjs";
import { descendants, windowsTable } from "./tissue-model-qa-helpers.mjs";

export function largeWindowsLayout(env, fixtureKey, checkout = projectRoot, arch = process.arch) {
  const paths = path.win32;
  const options = { platform: "win32", arch, pathApi: paths };
  const local = key => {
    const value = env[key] ?? "";
    assert.match(value, /^[A-Za-z]:[\\/]/u, `Set ${key} to an absolute local drive path`);
    // Playwright invokes Electron via cmd.exe on Windows, even for an .exe.
    assert.doesNotMatch(value.slice(2), /[%!"\r\n:<>|?*]|[. ](?:[\\/]|$)/u, `Use literal local paths for ${key}`);
    return paths.resolve(value);
  };
  const layout = resolvePackagedAppLayout(local("LOCI_PACKAGED_APP"), options);
  assert.notEqual(paths.basename(layout.appPath).toLowerCase(), "loci.exe", "Select the directory containing Loci.exe");
  const install = /^app-/iu.test(paths.basename(layout.appPath)) ? paths.dirname(layout.appPath) : layout.appPath;
  const root = local("LOCI_QA_OUTPUT_ROOT");
  const input = local(fixtureKey);
  const profiles = [env.APPDATA, env.LOCALAPPDATA].filter(Boolean).map(p => paths.join(p, "Loci"));
  for (const dir of [input, root]) {
    for (const parent of [checkout, install, ...profiles]) {
      assert.ok(!isPathInside(parent, dir, options), "Keep fixtures and evidence outside the checkout, installation and Loci profile");
    }
  }
  assert.ok(!isPathInside(input, root, options), "Keep evidence outside the fixture");
  assert.match(env.LOCI_QA_SOURCE_COMMIT ?? "", /^[a-f0-9]{40}$/u, "Pin LOCI_QA_SOURCE_COMMIT");
  assert.ok(env.LOCI_QA_BACKGROUND !== "1" && !env.LOCI_QA_SECONDARY_DISPLAY && !env.LOCI_QA_SECONDARY_DISPLAY_ID,
    "Use one foreground Windows display");
  const python = fixtureKey === "LOCI_QA_WSI_FIXTURES" ? local("LOCI_QA_PYTHON") : null;
  if (python) assert.match(python, /\.exe$/iu, "Select the locked engine Python interpreter");
  return { ...layout, root, input, python, commit: env.LOCI_QA_SOURCE_COMMIT,
    buildFile: paths.join(layout.resourcesDir, "loci-build-identity.json") };
}

export async function verifyLargeWindowsPackage(config, files = []) {
  const { appPath, executable, worker, asar, root, input, buildFile, python, commit } = config;
  assert.match(process.versions.node, /^24\./u, "Use Node 24 on Windows");
  const artifacts = [executable, worker, asar, buildFile, ...files];
  if (python) artifacts.push(python);
  await Promise.all([appPath, root, input, ...artifacts].map(checkWindowsDirectory));
  await plainDirectory(input, "Public fixture directory");
  await Promise.all(artifacts.map(file => plainFile(file, path.basename(file))));
  const build = parseDevelopmentBuildIdentity(JSON.parse(await fs.readFile(buildFile, "utf8")));
  assert.equal(build.sourceDirty, false);
  assert.equal(build.sourceRevision, commit);
  const { stdout } = await run("git", ["rev-parse", commit + "^{tree}"], { cwd: projectRoot, windowsHide: true });
  assert.equal(build.sourceTree, stdout.trim(), "The packaged tree must match the pinned revision");
  return build;
}

export async function largeLaunchOptions(directory, profile) {
  // Keep temporary and model files outside the measured Chromium profile on Mac.
  const { env, directories } = sessionEnvironment(process.platform === "win32" ? profile : directory, process.platform);
  await Promise.all([profile, ...directories, env.LOCI_MODEL_HOME].map(dir => fs.mkdir(dir, { recursive: true, mode: 0o700 })));
  return { env, cwd: directory, artifactsDir: directory, args: [`--user-data-dir=${profile}`], timeout: 120_000 };
}

export async function verifyLargeWindowsLaunch(app, page, config, profile, report) {
  const actual = await app.evaluate(({ app }) => ({
    pid: process.pid, packaged: app.isPackaged, platform: process.platform, arch: process.arch,
    profile: app.getPath("userData"), session: app.getPath("sessionData"), executable: app.getPath("exe"),
    asar: app.getAppPath(), home: process.env.USERPROFILE, models: process.env.LOCI_MODEL_HOME,
    roaming: process.env.APPDATA, local: process.env.LOCALAPPDATA, temp: process.env.TEMP,
  }));
  assert.ok(actual.packaged && actual.platform === "win32" && actual.arch === "x64");
  for (const [key, expected] of Object.entries({ profile, session: profile, executable: config.executable,
    asar: config.asar, home: path.join(profile, "home"), models: path.join(profile, "models"),
    roaming: path.join(profile, "home", "Roaming"), local: path.join(profile, "home", "Local"),
    temp: path.join(profile, "tmp") })) {
    assert.equal(path.relative(await fs.realpath(expected), await fs.realpath(actual[key])), "", `Unexpected ${key}`);
  }
  await placeQaWindow(app, { launch: 1 }, report);
  assert.equal(report.display_inventory.displays.length, 1, "Use one Windows display");
  await page.waitForFunction(() => document.visibilityState === "visible" && document.hasFocus());
  report.viewport_css = await page.evaluate(() => [innerWidth, innerHeight]);
  report.device_pixel_ratio = await page.evaluate(() => devicePixelRatio);
  report.isolated_paths_verified = true;
  return actual.pid; // Playwright's own process() can be the Windows shell.
}

// Keep one PowerShell process open across samples. Never request command lines or
// retain unrelated paths. Creation times guard against recycled parent PIDs.
const scan = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
while ([Console]::ReadLine() -eq 'sample') {
  $rows = @(foreach ($p in Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,CreationDate,ExecutablePath,WorkingSetSize,PrivatePageCount) {
    if ($p.ProcessId -eq 0) { continue }
    @{pid=$p.ProcessId; parent=$p.ParentProcessId; start=$p.CreationDate.ToUniversalTime().Ticks.ToString()
      worker=($p.ExecutablePath -eq $env:LOCI_QA_WORKER); rss=$p.WorkingSetSize; privateBytes=$p.PrivatePageCount}
  })
  [Console]::WriteLine((ConvertTo-Json -InputObject $rows -Compress))
}
`;

export function windowsMemorySample(rows, rootPid, rootStart) {
  assert.ok(rows.has(rootPid) && (!rootStart || rows.get(rootPid).start === rootStart), "Lost the Electron launch process");
  const tree = [...descendants(rows, [rootPid])].map(pid => rows.get(pid));
  const workers = tree.filter(row => row.worker);
  const sum = (group, key) => group.reduce((total, row) => {
    assert.ok(Number.isSafeInteger(row[key]) && row[key] >= 0, "Invalid CIM memory counters");
    return total + row[key];
  }, 0);
  const treeBytes = sum(tree, "rss"), workerBytes = sum(workers, "rss");
  return {
    at_ms: Date.now(), process_count: tree.length, tree_rss_bytes: treeBytes, worker_rss_bytes: workerBytes,
    tree_private_bytes: sum(tree, "privateBytes"), worker_private_bytes: sum(workers, "privateBytes"),
    process_tree_rss_kb: treeBytes / 1024, descendant_rss_kb: (treeBytes - rows.get(rootPid).rss) / 1024,
    matching_worker_rss_kb: workerBytes / 1024, matching_worker_count: workers.length,
    matching_worker_pids: workers.map(row => row.pid),
  };
}

export function windowsMemorySummary(samples, intervalMs) {
  assert.ok(samples.some(s => s.worker_rss_bytes > 0), "No packaged worker observed in the Windows process tree");
  const stats = field => {
    const values = samples.map(sample => sample[field]).sort((a, b) => a - b);
    const rank = fraction => values[Math.ceil(fraction * values.length) - 1];
    return { p50_kb: rank(0.5), p95_kb: rank(0.95), peak_kb: values.at(-1) };
  };
  return {
    method: "Windows CIM working sets (RSS, shared pages can repeat) and private committed bytes. _kb fields use KiB.",
    interval_ms: intervalMs, sampling_interval_ms: intervalMs, sample_count: samples.length,
    sample_duration_ms: samples.at(-1).elapsed_ms - samples[0].elapsed_ms,
    peak_tree_rss_bytes: Math.max(...samples.map(s => s.tree_rss_bytes)),
    peak_worker_rss_bytes: Math.max(...samples.map(s => s.worker_rss_bytes)), final: samples.at(-1),
    launch_process_tree: stats("process_tree_rss_kb"), descendants: stats("descendant_rss_kb"),
    matching_workers_aggregate: stats("matching_worker_rss_kb"), samples,
  };
}

export async function startWindowsMemory(rootPid, worker, env, intervalMs, launch = spawn) {
  const powershell = path.join(env.SystemRoot, "System32/WindowsPowerShell/v1.0/powershell.exe");
  const child = launch(powershell, ["-NoProfile", "-NonInteractive", "-Command", scan], {
    env: { ...env, LOCI_QA_WORKER: worker }, windowsHide: true, stdio: ["pipe", "pipe", "inherit"],
  });
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })[Symbol.asyncIterator]();
  const closed = new Promise(resolve => child.once("close", resolve));
  const samples = [];
  let error, rootStart, started, inFlight;
  const failed = cause => { error ??= cause; };
  child.on("error", failed);
  child.stdin.on("error", failed);
  async function sample() {
    const timeout = setTimeout(() => child.kill(), 5000);
    try {
      child.stdin.write("sample\n");
      const { value, done } = await lines.next();
      assert.ok(!done && !error, "The Windows memory sampler stopped unexpectedly");
      const rows = windowsTable(value);
      const result = windowsMemorySample(rows, rootPid, rootStart);
      rootStart ??= rows.get(rootPid).start;
      started ??= performance.now();
      result.elapsed_ms = performance.now() - started;
      samples.push(result);
    } finally {
      clearTimeout(timeout);
    }
  }
  async function checkpoint() {
    if (!inFlight && !error) inFlight = sample().catch(failed).finally(() => { inFlight = null; });
    await inFlight;
    if (error) throw error;
    return samples.at(-1);
  }
  try { await checkpoint(); } catch (cause) { child.kill(); throw cause; }
  const timer = setInterval(() => checkpoint().catch(failed), intervalMs);
  async function finish() {
    clearInterval(timer);
    try {
      await checkpoint();
    } finally {
      child.stdin.end();
      const timeout = setTimeout(() => child.kill(), 5000);
      await closed;
      clearTimeout(timeout);
    }
    assert.equal(await closed, 0, "Windows memory sampler did not exit normally");
    return windowsMemorySummary(samples, intervalMs);
  }
  let stopped;
  return { checkpoint, stop: () => stopped ??= finish() };
}
