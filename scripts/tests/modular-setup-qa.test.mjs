import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { packRuntime } from "../../desktop/scripts/pack-runtime.mjs";
import {
  checkOutput, identify, setupEnvironment, verifyProgress, verifySlot, verifySnapshot, verifyWindowsDisplay,
} from "../../desktop/tests/modular-setup.qa.mjs";

test("Windows setup keeps the same isolated profile and never inherits the bypass or credentials", () => {
  const profile = "D:\\QA folder\\profiles\\installer";
  const base = {
    SYSTEMROOT: "C:\\Windows", USERPROFILE: "C:\\personal", Path: "C:\\dev", LOCI_QA_SKIP_SETUP: "1",
    PYTHONPATH: "local", ELECTRON_RUN_AS_NODE: "1", GITHUB_TOKEN: "private", LOCI_QA_SECONDARY_DISPLAY: "iPad",
    HTTPS_PROXY: "https://secret@example.invalid",
  };
  const first = setupEnvironment(profile, "win32", base);
  assert.deepEqual(setupEnvironment(profile, "win32", { SystemRoot: base.SYSTEMROOT }), first);
  assert.equal(first.env.LOCI_QA_WITH_SETUP, "1");
  assert.equal(first.env.LOCI_QA_SKIP_SETUP, undefined);
  assert.equal(first.env.USERPROFILE, profile + "\\home");
  assert.equal(first.env.HOME, first.env.USERPROFILE);
  assert.equal(first.env.APPDATA, profile + "\\home\\Roaming");
  assert.equal(first.env.LOCALAPPDATA, profile + "\\home\\Local");
  assert.ok(first.directories.every(dir => dir.startsWith(profile + "\\")));
  assert.equal(first.env.LOCI_QA_SECONDARY_DISPLAY, undefined);
  assert.equal(setupEnvironment("/qa/mac", "darwin", base).env.LOCI_QA_SECONDARY_DISPLAY, "iPad");
});

test("Windows setup enforces a separate output location and the actual single HiDPI display", () => {
  const check = dir => checkOutput("C:\\App", dir, "D:\\repo", "win32");
  assert.throws(() => check("c:\\APP\\data"), /outside the packaged app/);
  assert.throws(() => check("d:\\REPO\\.loci"), /outside the checkout/);
  assert.throws(() => check("\\\\server\\share"), /local drive/);
  assert.throws(() => check("D:\\%APPDATA%"), /literal/);
  check("D:\\repo-qa");
  const display = {
    screens: 1, windows: 1, primary: true, width: 1440, height: 900, scale: 2, workWidth: 1440, workHeight: 852,
  };
  verifyWindowsDisplay(display);
  for (const drift of [{ screens: 2 }, { windows: 2 }, { primary: false }, { scale: 1 }, { workHeight: 900 }]) {
    assert.throws(() => verifyWindowsDisplay({ ...display, ...drift }), /primary panel/);
  }
});

test("repair uses only the verified cache and install still requires the complete offline read", () => {
  const sizes = { sizeBytes: 40, installedBytes: 100 };
  const complete = (phase, total) => ({ phase, total, received: total });
  const repair = [complete("checking", 40), complete("installing", 100), complete("checking", 100)];
  const install = [complete("reading", 40), ...repair];
  assert.deepEqual(verifyProgress(install, sizes), install);
  assert.deepEqual(verifyProgress(repair, sizes, "repair"), repair);
  assert.throws(() => verifyProgress(repair, sizes));
  assert.throws(() => verifyProgress(install, sizes, "repair"));
  assert.throws(() => verifyProgress(repair.slice(0, -1), sizes, "repair"));
});

test("Windows core, signed pack and selected .exe must match the claimed build and each other", async t => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "modular-setup-test-")));
  t.after(() => fs.rm(root, { recursive: true }));
  const app = path.join(root, "app-1.0.0");
  const resources = path.join(app, "resources");
  const target = { platform: "win32", arch: "x64", build: 116 };
  const components = path.join(root, "components-v1");
  const slot = randomUUID();
  const worker = path.join(components, "worker-" + slot);
  const exe = path.join(worker, "loci-engine.exe");
  const sourceRevision = "a".repeat(40);
  // Only placeholders are hashed here. Nothing from the synthetic app is executed.
  await fs.mkdir(worker, { recursive: true });
  await fs.mkdir(app);
  await fs.writeFile(exe, "optional", { mode: 0o700 });
  const release = await packRuntime(worker, resources, target, new Date(Date.now() + 86_400_000).toISOString());
  await fs.writeFile(path.join(components, "selection.json"), JSON.stringify({
    schema: "loci.runtime-selection/v1", generation: 116, digest: release.artifact.sha256, slot, enabled: true, pinned: false,
  }));
  await fs.mkdir(path.join(resources, "loci-engine"));
  await fs.writeFile(path.join(resources, "loci-engine", "loci-engine.exe"), "core", { mode: 0o700 });
  await fs.writeFile(path.join(resources, "app.asar"), "archive");
  await fs.writeFile(path.join(app, "Loci.exe"), "app", { mode: 0o700 });
  await fs.writeFile(path.join(resources, "loci-build-identity.json"), JSON.stringify({
    schema: "loci.development-build/v1", channel: "development", buildNumber: 116, bundleVersion: "116.0.0",
    compatibilityVersion: "1.0.0", sourceRevision, sourceTree: "b".repeat(40), sourceDirty: false,
  }));
  const pack = path.join(resources, "local-torch.locipack");
  const result = await identify(app, pack, sourceRevision, target);
  assert.equal(result.executablePath, path.join(app, "Loci.exe"));
  assert.deepEqual(result.release, release);
  assert.equal(await verifySlot(root, release), release.entries[0].sha256);
  await assert.rejects(identify(app, pack, "c".repeat(40), target));
  await assert.rejects(identify(app, pack, sourceRevision, { ...target, arch: "arm64" }), /Windows x64/);
  await fs.writeFile(exe, "modified");
  await assert.rejects(verifySlot(root, release));
  await fs.writeFile(pack, Buffer.alloc(release.artifact.sizeBytes));
  await assert.rejects(identify(app, pack, sourceRevision, target), /matching signed catalog/);
});

test("a disabled or removed worker must stop running after restart and cache removal is independent", () => {
  const release = { generation: 116, licenses: ["terms"], artifact: { sizeBytes: 40, installedBytes: 100 } };
  const runtime = {
    issue: null, bundled: false, version: 116, downloadBytes: 40, installedBytes: 100,
    licenses: release.licenses, installed: true, enabled: false, cached: true, running: false,
  };
  const capabilities = ["core", "cell-analysis", "pathology-large-2d", "scientific-volumes", "onnx", "remote-compute"]
    .map(id => ({ id, installed: true }));
  for (const id of ["livecell", "local-torch"]) capabilities.push({ id, installed: false, execution: "unavailable" });
  const inventory = { schema: "loci.capability-inventory/v1", variant: "core", capabilities };
  const verify = state => verifySnapshot({ runtime, inventory }, release, state);
  verify("disabled");
  assert.throws(() => verify("disabling"));
  runtime.installed = false;
  verify("removed");
  assert.throws(() => verify("core"));
  assert.throws(() => verify("broken"));
  runtime.cached = false;
  verify("core");
  assert.throws(() => verify("removed"));
});
