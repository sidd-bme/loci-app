import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import path from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import {
  largeWindowsLayout, startWindowsMemory, windowsMemorySample, windowsMemorySummary,
} from "../../desktop/tests/large-windows-qa.mjs";
import { sessionEnvironment } from "../../desktop/tests/agent-sessions.qa.mjs";
import { windowsTable } from "../../desktop/tests/tissue-model-qa-helpers.mjs";
import { selectQaDisplay } from "../qa/display-placement.mjs";

const env = {
  LOCI_PACKAGED_APP: "D:\\Installed QA\\app-0.2.116",
  LOCI_QA_WSI_FIXTURES: "D:\\Public fixtures\\CMU 一",
  LOCI_QA_ZARR: "D:/Public fixtures/IDR/4007801.ome.zarr",
  LOCI_QA_PYTHON: "D:/checkout/engine/.venv/Scripts/python.exe",
  LOCI_QA_SOURCE_COMMIT: "a".repeat(40),
  LOCI_QA_OUTPUT_ROOT: "D:\\QA\\évidence\\" + "Long folder 一\\".repeat(20) + "run",
  APPDATA: "C:\\User\\Roaming",
  LOCALAPPDATA: "C:\\User\\Local",
  SystemRoot: "C:\\Windows",
};
const layout = (changes = {}, key = "LOCI_QA_WSI_FIXTURES", arch = "x64") =>
  largeWindowsLayout({ ...env, ...changes }, key, "D:\\checkout", arch);

test("Windows slide and store QA bind the explicit package and preserve long local Unicode paths", () => {
  const slide = layout();
  assert.equal(slide.executable, env.LOCI_PACKAGED_APP + "\\Loci.exe");
  assert.equal(slide.worker, env.LOCI_PACKAGED_APP + "\\resources\\loci-engine\\loci-engine.exe");
  assert.equal(slide.asar, env.LOCI_PACKAGED_APP + "\\resources\\app.asar");
  assert.equal(slide.input, env.LOCI_QA_WSI_FIXTURES);
  assert.equal(slide.python, "D:\\checkout\\engine\\.venv\\Scripts\\python.exe");
  assert.equal(slide.root, env.LOCI_QA_OUTPUT_ROOT);
  assert.ok(slide.root.length > 260);
  const store = layout({ LOCI_PACKAGED_APP: "D:\\checkout\\desktop\\out\\Loci-win32-x64", LOCI_QA_PYTHON: undefined }, "LOCI_QA_ZARR");
  assert.equal(store.input, "D:\\Public fixtures\\IDR\\4007801.ome.zarr");
  assert.equal(store.python, null);
  assert.equal(store.executable, "D:\\checkout\\desktop\\out\\Loci-win32-x64\\Loci.exe");
});

test("reject an unpinned, unsafe, unsupported or background Windows invocation", () => {
  for (const key of ["LOCI_PACKAGED_APP", "LOCI_QA_OUTPUT_ROOT", "LOCI_QA_PYTHON", "LOCI_QA_WSI_FIXTURES"]) {
    for (const value of [undefined, "C:relative", "\\\\server\\share", "D:\\%TEMP%\\path", "C:\\data:stream"]) {
      assert.throws(() => layout({ [key]: value }), /local/);
    }
  }
  for (const root of ["D:\\CHECKOUT\\.loci", "d:\\installed qa\\profile", "C:\\User\\ROAMING\\Loci", "D:\\Public fixtures\\CMU 一\\runs"]) {
    assert.throws(() => layout({ LOCI_QA_OUTPUT_ROOT: root }), /outside/);
  }
  assert.throws(() => layout({ LOCI_QA_OUTPUT_ROOT: "D:\\Public fixtures\\IDR\\4007801.ome.zarr\\a" }, "LOCI_QA_ZARR"), /fixture/);
  assert.throws(() => layout({ LOCI_PACKAGED_APP: "D:\\app\\Loci.exe" }), /directory/);
  assert.throws(() => layout({ LOCI_QA_PYTHON: "D:\\tool.cmd" }), /interpreter/);
  assert.throws(() => layout({ LOCI_QA_SOURCE_COMMIT: "f".repeat(39) }), /COMMIT/);
  assert.throws(() => layout({}, "LOCI_QA_ZARR", "arm64"), /x64/);
  assert.throws(() => layout({ LOCI_QA_BACKGROUND: "1" }), /foreground/);
  assert.throws(() => layout({ LOCI_QA_SECONDARY_DISPLAY: "Sidecar" }), /foreground/);
});

test("the isolated profile excludes credentials and fits a foreground 200% Windows display", () => {
  const profile = path.win32.join(layout().root, "profile");
  const { env: actual } = sessionEnvironment(profile, "win32", { ...env, TOKEN: "private", ELECTRON_RUN_AS_NODE: "1" });
  assert.equal(actual.TOKEN, undefined);
  assert.equal(actual.ELECTRON_RUN_AS_NODE, undefined);
  assert.equal(actual.USERPROFILE, profile + "\\home");
  assert.equal(actual.APPDATA, profile + "\\home\\Roaming");
  assert.equal(actual.LOCALAPPDATA, profile + "\\home\\Local");
  assert.equal(actual.LOCI_MODEL_HOME, profile + "\\models");
  const workArea = { x: 0, y: 0, width: 1440, height: 852 };
  const inventory = { primary_id: 1, displays: [{ id: 1, scaleFactor: 2, workArea }], minimum_size: [640, 600] };
  assert.deepEqual(selectQaDisplay(inventory).requested_bounds, { x: 15, y: 15, width: 1410, height: 822 });
});

test("Windows memory covers only the live Electron tree and distinguishes working set from private bytes", () => {
  const started = "639000000000000000";
  const row = (pid, parent, rss, privateBytes, worker = false, start = started) =>
    ({ pid, parent, start, rss, privateBytes, worker });
  const snapshot = [
    row(20, 5, 8192, 14000), row(21, 20, 4096, 9000), row(22, 21, 5120, 10000, true),
    row(23, 20, 2048, 4000, true), row(5, 4, 100000, 100000),
    row(24, 20, 100000, 100000, true, "638999999999999999"), row(25, 24, 100000, 100000),
  ];
  const read = () => windowsMemorySample(windowsTable(JSON.stringify(snapshot) + "\r\n"), 20, started);
  const first = { ...read(), elapsed_ms: 5 };
  assert.equal(first.process_count, 4);
  assert.equal(first.tree_rss_bytes, 19456);
  assert.equal(first.worker_rss_bytes, 7168);
  assert.equal(first.tree_private_bytes, 37000);
  assert.equal(first.worker_private_bytes, 14000);
  assert.deepEqual(first.matching_worker_pids, [22, 23]);
  assert.equal(first.descendant_rss_kb, 11);
  snapshot[0].rss = 10240;
  const summary = windowsMemorySummary([first, { ...read(), elapsed_ms: 107 }], 100);
  assert.equal(summary.sample_duration_ms, 102);
  assert.deepEqual(summary.launch_process_tree, { p50_kb: 19, p95_kb: 21, peak_kb: 21 });
  assert.equal(summary.peak_worker_rss_bytes, 7168);
  assert.equal(summary.matching_workers_aggregate.peak_kb, 7);
  assert.throws(() => windowsMemorySummary([{ worker_rss_bytes: 0 }], 200), /No packaged worker/);
  snapshot[1].privateBytes = null;
  assert.throws(read, /memory counters/);
  snapshot[0].start = "640000000000000000";
  assert.throws(read, /launch process/);
  snapshot.shift();
  assert.throws(read, /launch process/);
});

test("the sampler reuses one child, handles split CRLF output, and closes even on missing workers", async () => {
  const { worker, root } = layout();
  const isolated = sessionEnvironment(root, "win32", env);
  for (const observed of [true, false]) {
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough() });
    const start = "639000000000000000";
    const response = JSON.stringify([
      { pid: 42, parent: 3, rss: 8192, privateBytes: 2048, start },
      { pid: 43, parent: 42, rss: 4096, privateBytes: 1024, worker: observed, start },
    ]);
    child.stdin.on("data", input => {
      assert.equal(input.toString(), "sample\n");
      child.stdout.write(response.slice(0, 10));
      child.stdout.write(response.slice(10) + "\r\n");
    });
    child.stdin.once("end", () => { child.stdout.end(); child.emit("close", 0); });
    const sampler = await startWindowsMemory(42, worker, isolated.env, 100, (command, args, options) => {
      assert.match(command, /powershell\.exe$/iu);
      assert.deepEqual(args.slice(0, 3), ["-NoProfile", "-NonInteractive", "-Command"]);
      assert.equal(options.env.LOCI_QA_WORKER, worker);
      assert.ok(!args.at(-1).includes("CommandLine"));
      return child;
    });
    assert.equal((await sampler.checkpoint()).tree_rss_bytes, 12288);
    const result = sampler.stop();
    assert.equal(result, sampler.stop());
    if (observed) assert.ok((await result).sample_count >= 3);
    else await assert.rejects(result, /No packaged worker/);
    assert.equal(child.stdin.writableEnded, true);
  }
});
