import assert from "node:assert/strict";
import test from "node:test";
import { detachedConfiguration, resizeDetachedControls, verifyDetachedBuild } from "../../desktop/tests/detached-windows.qa.mjs";
import { adjustWindowsClient } from "../packaged-qa-platform.mjs";

const build = {
  schema: "loci.development-build/v1", channel: "development", buildNumber: 116, bundleVersion: "116.0.0",
  compatibilityVersion: "0.2.0", sourceRevision: "a".repeat(40), sourceTree: "b".repeat(40), sourceDirty: false,
};
const windows = { platform: "win32", arch: "x64" };
const env = {
  LOCI_PACKAGED_APP: "C:\\Private Apps\\Loci\\app-0.2.0",
  LOCI_QA_SOURCE_COMMIT: build.sourceRevision,
  LOCI_QA_OUTPUT_ROOT: "D:\\Loci QA\\detached",
};
const config = changes => detachedConfiguration({ ...env, ...changes }, windows, "D:\\Loci");

test("detached Windows QA selects an installed or unpacked worker and a separate fixture interpreter", () => {
  for (const app of [env.LOCI_PACKAGED_APP, "D:\\Loci\\desktop\\out\\Loci-win32-x64"]) {
    const result = config({ LOCI_PACKAGED_APP: app });
    assert.equal(result.executable, app + "\\Loci.exe");
    assert.equal(result.worker, app + "\\resources\\loci-engine\\loci-engine.exe");
    assert.equal(result.python, "D:\\Loci\\engine\\.venv\\Scripts\\python.exe");
    assert.equal(result.root, env.LOCI_QA_OUTPUT_ROOT);
  }
  const python = "D:\\QA Tools\\.venv\\Scripts\\python.exe";
  assert.equal(config({ LOCI_QA_PYTHON: python }).python, python);
});

test("detached QA requires a foreground run, external Windows evidence and a full revision", () => {
  for (const root of [undefined, ".\\detached", "D:\\LOCI\\.loci", "C:\\Private Apps\\Loci\\output"]) {
    assert.throws(() => config({ LOCI_QA_OUTPUT_ROOT: root }));
  }
  assert.throws(() => config({ LOCI_QA_BACKGROUND: "1" }), /foreground/);
  assert.throws(() => config({ LOCI_QA_SOURCE_COMMIT: "abcde" }), /exact LOCI_QA_SOURCE_COMMIT/);
  assert.throws(() => detachedConfiguration(env, { ...windows, arch: "arm64" }), /Windows x64/);
});

test("detached macOS arm64 QA preserves bundle paths and the private default output", () => {
  const target = { platform: "darwin", arch: "arm64" };
  const mac = { LOCI_PACKAGED_APP: "/QA/Loci.app", LOCI_QA_SOURCE_COMMIT: build.sourceRevision };
  const result = detachedConfiguration(mac, target, "/repo");
  assert.equal(result.worker, "/QA/Loci.app/Contents/Resources/loci-engine/loci-engine");
  assert.equal(result.python, "/repo/engine/.venv/bin/python");
  assert.equal(result.root, "/repo/.loci/evidence/qa/detached");
  assert.throws(() => detachedConfiguration(mac, { ...target, arch: "x64" }, "/repo"), /macOS arm64/);
});

test("the compact control panel keeps 1024 logical pixels inside Windows chrome and the original macOS bounds", () => {
  const calls = [];
  const win = {
    setContentSize: (width, height) => calls.push(["content", width, height]),
    setBounds: ({ width, height }) => calls.push(["frame", width, height]),
  };
  resizeDetachedControls(win, true);
  resizeDetachedControls(win, false);
  assert.deepEqual(calls, [["content", 1024, 720], ["frame", 1024, 720]]);
});

test("only compensate a measured Windows DPI offset and reject a different layout", () => {
  const calls = [];
  const win = { setContentSize: (...args) => calls.push(args) };
  const target = [1024, 720];
  adjustWindowsClient(win, { target, width: 1024, height: 720 });
  adjustWindowsClient(win, { target, width: 1025, height: 721 });
  adjustWindowsClient(win, { target, width: 1023, height: 720 });
  assert.throws(() => adjustWindowsClient(win, { target, width: 1008, height: 680 }), /1008x680/);
  adjustWindowsClient(win, { target: [1280, 800], width: 1281, height: 801 });
  adjustWindowsClient(win, { target: [1152, 768], width: 1152, height: 769 });
  assert.deepEqual(calls, [[1023, 719], [1025, 720], [1279, 799], [1152, 767]]);
});

test("detached QA binds the clean packaged revision and its tree independently of the harness checkout", () => {
  const check = changes => verifyDetachedBuild({ ...build, ...changes }, build.sourceRevision, build.sourceTree);
  assert.deepEqual(check({}), build);
  assert.throws(() => check({ sourceDirty: true }), /clean build/);
  assert.throws(() => check({ sourceRevision: "c".repeat(40) }), /revision differs/);
  assert.throws(() => check({ sourceTree: "d".repeat(40) }), /tree differs/);
  assert.throws(() => check({ bundleVersion: "115.0.0" }), /Malformed/);
});
