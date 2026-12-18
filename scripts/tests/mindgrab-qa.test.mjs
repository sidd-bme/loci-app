import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { mindGrabQaEnvironment, mindGrabQaRuntime } from "../../desktop/tests/mindgrab-qa-helpers.mjs";
import { resolvePackagedAppLayout } from "../packaged-qa-platform.mjs";

test("MindGrab QA selects the native archive and Windows unpacked package", () => {
  const target = { platform: "win32", arch: "x64", pathApi: path.win32 };
  const runtime = mindGrabQaRuntime(target);
  assert.equal(runtime.archiveName, "brainchop-1.1.3-windows-x86_64.zip");
  assert.equal(runtime.archiveTitle, "Choose the BrainChop Core 1.1.3 Windows x64 archive");
  assert.equal(runtime.downloadLabel, "Download BrainChop (12.4 MB)");
  assert.equal(runtime.provenance.member, "brainchop-1.1.3-windows-x86_64/brainchop-mindgrab.exe");
  const layout = resolvePackagedAppLayout("C:\\QA Files\\Loci-win32-x64", target);
  assert.equal(layout.executable, "C:\\QA Files\\Loci-win32-x64\\Loci.exe");
  assert.equal(layout.worker, "C:\\QA Files\\Loci-win32-x64\\resources\\loci-engine\\loci-engine.exe");
});

test("MindGrab QA retains the Apple silicon runtime and rejects unsupported hosts", () => {
  const runtime = mindGrabQaRuntime({ platform: "darwin", arch: "arm64" });
  assert.equal(runtime.archiveName, "brainchop-1.1.3-macos-arm64.tar.gz");
  assert.equal(runtime.archiveTitle, "Choose the BrainChop Core 1.1.3 Apple silicon archive");
  assert.equal(runtime.downloadLabel, "Download BrainChop (2.8 MB)");
  assert.equal(runtime.provenance.member, "brainchop-1.1.3-macos-arm64/brainchop-mindgrab");
  assert.throws(() => mindGrabQaRuntime({ platform: "darwin", arch: "x64" }), /Apple silicon/);
  assert.throws(() => mindGrabQaRuntime({ platform: "win32", arch: "arm64" }), /requires Windows x64/);
  assert.throws(() => mindGrabQaRuntime({ platform: "linux", arch: "x64" }), /supports macOS and Windows x64/);
});

test("MindGrab QA isolates both profiles from Windows user and runtime overrides", () => {
  const base = {
    systemroot: "C:\\Windows", appdata: "C:\\user\\Roaming", UserProfile: "C:\\user",
    TEMP: "C:\\user\\Temp", Path: "C:\\untrusted", HF_TOKEN: "token", ELECTRON_RUN_AS_NODE: "1",
    PYTHONPATH: "C:\\untrusted", LOCI_QA_SECONDARY_DISPLAY: "Sidecar",
  };
  const initial = mindGrabQaEnvironment("C:\\QA Files\\initial-profile", "win32", base);
  const cold = mindGrabQaEnvironment("C:\\QA Files\\cold-profile", "win32", base);
  assert.equal(initial.env.SystemRoot, "C:\\Windows");
  assert.equal(initial.env.APPDATA, "C:\\QA Files\\initial-profile\\home\\Roaming");
  assert.equal(cold.env.TEMP, "C:\\QA Files\\cold-profile\\tmp");
  assert.ok(initial.directories.every(dir => !cold.directories.includes(dir)));
  assert.equal(initial.env.USERPROFILE, "C:\\QA Files\\initial-profile\\home");
  assert.equal(initial.env.PATH, "C:\\Windows\\System32;C:\\Windows;C:\\Windows\\System32\\Wbem");
  for (const key of ["HF_TOKEN", "ELECTRON_RUN_AS_NODE", "PYTHONPATH", "LOCI_QA_SECONDARY_DISPLAY"]) {
    assert.equal(initial.env[key], undefined);
  }
  assert.equal(initial.env.LOCI_QA_SKIP_SETUP, "1");
  assert.equal(initial.env.HF_HUB_OFFLINE, "1");
  assert.throws(() => mindGrabQaEnvironment("C:\\QA", "win32", {}), /SystemRoot/);

  const mac = mindGrabQaEnvironment("/tmp/QA/initial-profile", "darwin", base);
  assert.equal(mac.env.HOME, "/tmp/QA/initial-profile/home");
  assert.equal(mac.env.LOCI_QA_SECONDARY_DISPLAY, "Sidecar");
  assert.equal(mac.env.APPDATA, undefined);
});

test("Windows model journeys use verified runtime layouts and isolate proxies", async () => {
  const { optionalRuntimePython, modelQaEnvironment } = await import("../packaged-qa-platform.mjs");
  assert.equal(optionalRuntimePython("C:\\Public site", "win32"), "C:\\Public site\\python\\python.exe");
  assert.equal(optionalRuntimePython("/tmp/Public site", "darwin"), "/tmp/Public site/bin/python");
  const root = "C:\\QA Files\\test";
  const base = { SystemRoot: "C:\\Windows", HTTPS_PROXY: "https://user:pass@unintended.invalid", LOCI_MODEL_HOME: "C:\\secret" };
  const clean = modelQaEnvironment(root, "win32", base);
  assert.equal(clean.env.HTTPS_PROXY, undefined);
  assert.equal(clean.env.LOCI_MODEL_HOME, undefined);
  const offline = modelQaEnvironment(root, "win32", { ...base, HTTPS_PROXY: "http://127.0.0.1:9" });
  assert.equal(offline.env.HTTP_PROXY, "http://127.0.0.1:9");
  assert.equal(offline.env.NO_PROXY, "");
});
