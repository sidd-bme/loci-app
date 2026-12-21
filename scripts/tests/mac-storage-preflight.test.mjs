import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { access, mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";

import {
  GIB,
  StoragePreflightError,
  checkMacStoragePreflight,
  computeThresholds,
  formatBytes,
  probeVolume,
  resolvePreflightMode,
  resolveThresholdOverrides,
  resolveWorkflowPeaks,
} from "../mac-storage-preflight.mjs";
import { packageLocalMac, packagingPaths } from "../../desktop/scripts/package-local.mjs";
import { runCoreRegressions } from "../run-core-regressions.mjs";

const runExec = promisify(execFile);
const repoRoot = path.resolve(import.meta.dirname, "..", "..");
const preflightScript = path.join(repoRoot, "scripts", "mac-storage-preflight.mjs");
const buildEngineScript = path.join(repoRoot, "scripts", "build-engine.sh");

function createMockFs(entries) {
  const map = new Map();
  for (const [key, value] of Object.entries(entries)) {
    map.set(path.resolve(key), value);
  }
  return {
    async realpath(candidate) {
      const resolved = path.resolve(candidate);
      if (!map.has(resolved)) {
        const error = new Error(`ENOENT: no such file or directory, lstat '${resolved}'`);
        error.code = "ENOENT";
        throw error;
      }
      const entry = map.get(resolved);
      if (entry.realpathError) throw entry.realpathError;
      return entry.realpath ?? resolved;
    },
    async stat(resolved) {
      const entry = map.get(path.resolve(resolved));
      if (!entry) {
        const error = new Error(`ENOENT: ${resolved}`);
        error.code = "ENOENT";
        throw error;
      }
      if (entry.statError) throw entry.statError;
      return { dev: entry.dev };
    },
    async statfs(resolved) {
      const entry = map.get(path.resolve(resolved));
      if (!entry) {
        const error = new Error(`ENOENT: ${resolved}`);
        error.code = "ENOENT";
        throw error;
      }
      if (entry.statfsError) throw entry.statfsError;
      const bsize = entry.bsize ?? 4096;
      return entry.rawStatfs ?? {
        bsize,
        blocks: Math.round((entry.totalGib * GIB) / bsize),
        bavail: Math.round((entry.availGib * GIB) / bsize),
      };
    },
  };
}

test("resolves mode across defaults, CI, platforms, explicit opt-in, and invalid values", () => {
  assert.deepEqual(resolvePreflightMode({}, "darwin"), { mode: "warn", source: "default-darwin" });
  assert.deepEqual(resolvePreflightMode({}, "win32"), { mode: "off", source: "non-darwin" });
  assert.deepEqual(resolvePreflightMode({}, "linux"), { mode: "off", source: "non-darwin" });
  assert.deepEqual(resolvePreflightMode({ CI: "true" }, "darwin"), { mode: "off", source: "ci" });
  assert.deepEqual(resolvePreflightMode({ GITHUB_ACTIONS: "true" }, "darwin"), { mode: "off", source: "ci" });
  assert.deepEqual(resolvePreflightMode({ CI: "false" }, "darwin"), { mode: "warn", source: "default-darwin" });
  assert.deepEqual(resolvePreflightMode({ CI: "0" }, "darwin"), { mode: "warn", source: "default-darwin" });
  assert.deepEqual(resolvePreflightMode({ CI: "true", LOCI_DISK_PREFLIGHT: "enforce" }, "darwin"), {
    mode: "enforce",
    source: "env",
  });
  for (const val of ["off", "0", "false", "OFF"]) {
    assert.equal(resolvePreflightMode({ LOCI_DISK_PREFLIGHT: val }, "darwin").mode, "off");
  }
  for (const val of ["enforce", "1", "true", "Enforce"]) {
    assert.equal(resolvePreflightMode({ LOCI_DISK_PREFLIGHT: val }, "darwin").mode, "enforce");
  }
  assert.equal(resolvePreflightMode({ LOCI_DISK_PREFLIGHT: "warn" }, "darwin").mode, "warn");
  assert.throws(() => resolvePreflightMode({ LOCI_DISK_PREFLIGHT: "maybe" }, "darwin"), /Invalid LOCI_DISK_PREFLIGHT/);
});

test("skips on non-macOS and CI without touching fs", async () => {
  const boomFs = {
    async realpath() {
      assert.fail("Should not probe filesystem when skipped");
    },
  };
  const winResult = await checkMacStoragePreflight({
    workflow: "package-local",
    targetPath: "/tmp/out",
    tempPath: "/tmp",
    platform: "win32",
    env: { LOCI_DISK_PREFLIGHT: "enforce" },
    fsImpl: boomFs,
  });
  assert.equal(winResult.status, "skipped");
  assert.equal(winResult.reason, "non-darwin");

  const ciResult = await checkMacStoragePreflight({
    workflow: "build-engine",
    targetPath: "/tmp/engine",
    tempPath: "/tmp",
    platform: "darwin",
    env: { CI: "true" },
    fsImpl: boomFs,
  });
  assert.equal(ciResult.status, "skipped");
  assert.equal(ciResult.reason, "ci");
});

test("model QA budgets the runtime once and rechecks each checkpoint on the profile volume", async () => {
  const fsImpl = createMockFs({
    "/profiles": { dev: 1, totalGib: 745, availGib: 54 },
    "/scratch": { dev: 1, totalGib: 745, availGib: 54 },
  });
  const probe = {
    env: { LOCI_DISK_PREFLIGHT: "enforce" }, platform: "darwin", fsImpl,
    workflow: "model-zoo-qa", targetPath: "/profiles", tempPath: "/scratch",
  };
  await assert.rejects(checkMacStoragePreflight(probe), (error) => {
    assert.ok(error instanceof StoragePreflightError);
    assert.equal(error.result.status, "blocked");
    assert.equal(error.result.volumes[0].expectedPeakBytes, 7 * GIB);
    return true;
  });
  const weights = await checkMacStoragePreflight({ ...probe, profile: "checkpoint" });
  assert.equal(weights.ok, true);
  assert.equal(weights.volumes[0].expectedPeakBytes, 3 * GIB);
  assert.equal(weights.status, "warning");
});

test("enforced Zoo preflight stops before the QA helper touches the download dialog", { skip: process.platform !== "darwin" }, async () => {
  await runExec(process.execPath, ["--input-type=module", "-e", `
    import assert from "node:assert/strict";
    import { downloadFromZoo } from "./desktop/tests/model-atlas-qa-helpers.mjs";
    for (const runtime of [true, false]) {
      await assert.rejects(downloadFromZoo(null, null, process.cwd(), { runtime }), (error) => {
        assert.equal(error.code, "LOCI_STORAGE_PREFLIGHT_BLOCKED");
        assert.equal(error.result.profile, runtime ? "full" : "checkpoint");
        return true;
      });
    }
  `], {
    cwd: repoRoot,
    env: { ...process.env, LOCI_DISK_PREFLIGHT: "enforce", LOCI_DISK_RESERVE_GIB: "1000000", LOCI_DISK_WARN_GIB: "1000000" },
  });
});

test("computes capacity-aware thresholds for large, medium, and small target/temp volumes", () => {
  assert.deepEqual(computeThresholds({ totalBytes: 745 * GIB, role: "target" }), {
    reserveBytes: 50 * GIB,
    warnBytes: 100 * GIB,
  });
  assert.deepEqual(computeThresholds({ totalBytes: 745 * GIB, role: "temp" }), {
    reserveBytes: 50 * GIB,
    warnBytes: 100 * GIB,
  });
  assert.deepEqual(computeThresholds({ totalBytes: 228 * GIB, role: "target" }), {
    reserveBytes: 20 * GIB,
    warnBytes: 40 * GIB,
  });
  assert.deepEqual(computeThresholds({ totalBytes: 228 * GIB, role: "temp" }), {
    reserveBytes: 15 * GIB,
    warnBytes: 30 * GIB,
  });
  assert.deepEqual(computeThresholds({ totalBytes: 32 * GIB, role: "target" }), {
    reserveBytes: Math.floor(32 * GIB * 0.15),
    warnBytes: Math.floor(32 * GIB * 0.30),
  });
  assert.deepEqual(computeThresholds({ totalBytes: 32 * GIB, role: "temp" }), {
    reserveBytes: Math.floor(32 * GIB * 0.10),
    warnBytes: Math.floor(32 * GIB * 0.25),
  });
  // Explicit reserve override clamps warn upward when warn isn't supplied.
  assert.deepEqual(
    computeThresholds({ totalBytes: 228 * GIB, role: "target", overrides: { reserveBytes: 60 * GIB } }),
    { reserveBytes: 60 * GIB, warnBytes: 60 * GIB },
  );
  assert.deepEqual(
    computeThresholds({ totalBytes: 228 * GIB, role: "temp", overrides: { reserveBytes: 60 * GIB } }),
    { reserveBytes: 15 * GIB, warnBytes: 30 * GIB },
  );
});

test("passes silently when large build volume and separate temp disk have headroom", async () => {
  const fsImpl = createMockFs({
    "/mock/build": { dev: 100, totalGib: 745, availGib: 320 },
    "/mock/tmp": { dev: 200, totalGib: 228, availGib: 48 },
  });
  const result = await checkMacStoragePreflight({
    workflow: "build-engine",
    profile: "full",
    targetPath: "/mock/build",
    tempPath: "/mock/tmp",
    platform: "darwin",
    env: { LOCI_DISK_PREFLIGHT: "enforce" },
    fsImpl,
  });
  assert.equal(result.ok, true);
  assert.equal(result.status, "ok");
  assert.equal(result.volumes.length, 2);
  assert.deepEqual(result.messages, []);
  const target = result.volumes.find((v) => v.effectiveRole === "target");
  assert.equal(target.expectedPeakBytes, 12 * GIB);
  assert.equal(target.projectedFreeBytes, 308 * GIB);
  const temp = result.volumes.find((v) => v.effectiveRole === "temp");
  assert.equal(temp.expectedPeakBytes, 2 * GIB);
  assert.equal(temp.projectedFreeBytes, 46 * GIB);
});

test("warns below 100 GiB projected on a 745 GiB drive without blocking even under enforce", async () => {
  const fsImpl = createMockFs({
    "/mock/build": { dev: 100, totalGib: 745, availGib: 105 },
    "/mock/tmp": { dev: 200, totalGib: 228, availGib: 50 },
  });
  const result = await checkMacStoragePreflight({
    workflow: "build-engine",
    profile: "full",
    targetPath: "/mock/build",
    tempPath: "/mock/tmp",
    platform: "darwin",
    env: { LOCI_DISK_PREFLIGHT: "enforce" },
    fsImpl,
  });
  assert.equal(result.ok, true);
  assert.equal(result.status, "warning");
  assert.equal(result.volumes[0].projectedFreeBytes, 93 * GIB);
  assert.match(result.messages[0], /Low projected free space/);
  assert.match(result.messages[0], /projected 93\.0 GiB/);
  assert.match(result.messages[0], /warn 100\.0 GiB/);
  assert.match(result.messages[0], /reserve 50\.0 GiB/);
});

test("blocks below 50 GiB reserve under enforce and warns under default warn mode", async () => {
  const fsImpl = createMockFs({
    "/mock/build": { dev: 100, totalGib: 745, availGib: 58 },
    "/mock/tmp": { dev: 200, totalGib: 228, availGib: 50 },
  });

  // Default warn mode does not block
  const warned = await checkMacStoragePreflight({
    workflow: "build-engine",
    profile: "full",
    targetPath: "/mock/build",
    tempPath: "/mock/tmp",
    platform: "darwin",
    env: {},
    fsImpl,
  });
  assert.equal(warned.ok, true);
  assert.equal(warned.status, "warning");
  assert.match(warned.messages[0], /shortfall 4\.0 GiB/);
  assert.match(warned.messages.at(-1), /never deletes files automatically/i);
  assert.match(warned.messages.at(-1), /LOCI_DISK_PREFLIGHT=enforce/);

  // Enforce mode throws StoragePreflightError with actionable guidance
  await assert.rejects(
    checkMacStoragePreflight({
      workflow: "build-engine",
      profile: "full",
      targetPath: "/mock/build",
      tempPath: "/mock/tmp",
      platform: "darwin",
      env: { LOCI_DISK_PREFLIGHT: "enforce" },
      fsImpl,
    }),
    (err) => {
      assert.ok(err instanceof StoragePreflightError);
      assert.equal(err.code, "LOCI_STORAGE_PREFLIGHT_BLOCKED");
      assert.match(err.message, /Insufficient free space/);
      assert.match(err.message, /projected 46\.0 GiB/);
      assert.match(err.message, /shortfall 4\.0 GiB/);
      assert.match(err.message, /never deletes files automatically/i);
      return true;
    },
  );
});

test("combines target and temp peak demand when both resolve to the same volume", async () => {
  // 60 GiB available on 745 GiB drive:
  //   build-engine/full target peak (12 GiB) alone -> 48 GiB (blocks),
  //   package-local target peak (6 GiB) alone -> 54 GiB (above 50 GiB reserve),
  //   package-local target+temp combined (6 + 3 = 9 GiB) -> 51 GiB (warning).
  // Use 57 GiB available: 57 - 6 = 51 GiB (would pass reserve alone),
  // but 57 - (6 + 3) = 48 GiB -> BLOCKED on same volume!
  const fsImpl = createMockFs({
    "/mock/work": { dev: 777, totalGib: 745, availGib: 57 },
    "/mock/work/tmp": { dev: 777, totalGib: 745, availGib: 57 },
  });
  await assert.rejects(
    checkMacStoragePreflight({
      workflow: "package-local",
      targetPath: "/mock/work/missing/staging",
      tempPath: "/mock/work/tmp",
      platform: "darwin",
      env: { LOCI_DISK_PREFLIGHT: "enforce" },
      fsImpl,
    }),
    (err) => {
      assert.ok(err instanceof StoragePreflightError);
      assert.equal(err.result.volumes.length, 1);
      const vol = err.result.volumes[0];
      assert.deepEqual(vol.roles, ["target", "temp"]);
      assert.equal(vol.expectedPeakBytes, 9 * GIB);
      assert.equal(vol.projectedFreeBytes, 48 * GIB);
      assert.match(err.message, /target\+temp \(same volume\)/);
      assert.match(err.message, /shortfall 2\.0 GiB/);
      return true;
    },
  );
});

test("separate temp disk applies its own floor and core profile accounts for isolated venv", async () => {
  const fsImpl = createMockFs({
    "/mock/build": { dev: 100, totalGib: 745, availGib: 300 },
    "/mock/tmp": { dev: 200, totalGib: 228, availGib: 18 },
  });
  // full profile: temp peak is 2 GiB -> 16 GiB projected >= 15 GiB reserve (warning)
  const fullResult = await checkMacStoragePreflight({
    workflow: "build-engine",
    profile: "full",
    targetPath: "/mock/build",
    tempPath: "/mock/tmp",
    platform: "darwin",
    env: { LOCI_DISK_PREFLIGHT: "enforce" },
    fsImpl,
  });
  assert.equal(fullResult.ok, true);
  assert.equal(fullResult.status, "warning");

  // core profile: temp peak is 4 GiB -> 14 GiB projected < 15 GiB reserve (blocked)
  const coreResult = await checkMacStoragePreflight({
    workflow: "build-engine",
    profile: "core",
    targetPath: "/mock/build",
    tempPath: "/mock/tmp",
    platform: "darwin",
    env: { LOCI_DISK_PREFLIGHT: "enforce" },
    fsImpl,
    throwOnBlock: false,
  });
  assert.equal(coreResult.ok, false);
  assert.equal(coreResult.status, "blocked");
  assert.match(coreResult.messages[0], /build-engine \(core\)/);
  assert.match(coreResult.messages[0], /projected 14\.0 GiB/);
  assert.match(coreResult.messages[0], /reserve 15\.0 GiB/);
});

test("handles unavailable statfs, permission errors, and invalid probe metrics", async () => {
  const eacces = Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
  const cases = [
    {
      expectedUnavailable: 1,
      fsImpl: createMockFs({
        "/mock/target": { dev: 1, statfsError: new Error("EIO: I/O error") },
        "/mock/tmp": { dev: 2, totalGib: 228, availGib: 80 },
      }),
    },
    {
      expectedUnavailable: 1,
      fsImpl: createMockFs({
        "/mock/target": { dev: 1, realpathError: eacces },
        "/mock/tmp": { dev: 2, totalGib: 228, availGib: 80 },
      }),
    },
    {
      expectedUnavailable: 1,
      fsImpl: createMockFs({
        "/mock/target": { dev: 1, rawStatfs: { bsize: 0, blocks: 100, bavail: 50 } },
        "/mock/tmp": { dev: 2, totalGib: 228, availGib: 80 },
      }),
    },
    {
      expectedUnavailable: 1,
      fsImpl: createMockFs({
        "/mock/target": { dev: 1, rawStatfs: { bsize: 4096, blocks: 100, bavail: 101 } },
        "/mock/tmp": { dev: 2, totalGib: 228, availGib: 80 },
      }),
    },
    {
      expectedUnavailable: 2,
      fsImpl: {
        async realpath(p) { return p; },
        async stat() { return { dev: 1 }; },
        // statfs intentionally missing
      },
    },
  ];

  for (const { fsImpl, expectedUnavailable } of cases) {
    const warned = await checkMacStoragePreflight({
      workflow: "package-local",
      targetPath: "/mock/target",
      tempPath: "/mock/tmp",
      platform: "darwin",
      env: { LOCI_DISK_PREFLIGHT: "warn" },
      fsImpl,
    });
    assert.equal(warned.ok, true);
    assert.equal(warned.status, "warning");
    assert.equal(warned.unavailable.length, expectedUnavailable);
    assert.match(warned.messages[0], /Could not verify free space/);

    await assert.rejects(
      checkMacStoragePreflight({
        workflow: "package-local",
        targetPath: "/mock/target",
        tempPath: "/mock/tmp",
        platform: "darwin",
        env: { LOCI_DISK_PREFLIGHT: "enforce" },
        fsImpl,
      }),
      (err) => {
        assert.ok(err instanceof StoragePreflightError);
        assert.equal(err.code, "LOCI_STORAGE_PREFLIGHT_UNAVAILABLE");
        return true;
      },
    );
  }
});

test("walks upward to the nearest existing ancestor when target path does not yet exist", async () => {
  const fsImpl = createMockFs({
    "/mock/mount": { dev: 42, totalGib: 745, availGib: 250, realpath: "/mock/mount" },
  });
  const probed = await probeVolume("/mock/mount/deep/nested/staging", fsImpl);
  assert.equal(probed.ok, true);
  assert.equal(probed.resolvedPath, "/mock/mount");
  assert.equal(probed.deviceId, "42");
});

test("rejects invalid overrides, workflows, profiles, paths, and byte inputs", async () => {
  assert.throws(() => resolveThresholdOverrides({ LOCI_DISK_RESERVE_GIB: "" }), /empty string/);
  assert.throws(() => resolveThresholdOverrides({ LOCI_DISK_RESERVE_GIB: "-5" }), /non-negative finite/);
  assert.throws(() => resolveThresholdOverrides({ LOCI_DISK_WARN_GIB: "NaN" }), /non-negative finite/);
  assert.throws(
    () => resolveThresholdOverrides({ LOCI_DISK_RESERVE_GIB: "80", LOCI_DISK_WARN_GIB: "40" }),
    /must be at least/,
  );
  assert.throws(() => resolveWorkflowPeaks("unknown"), /Unknown storage preflight workflow/);
  assert.throws(() => resolveWorkflowPeaks("build-engine", "turbo"), /Unknown profile/);
  assert.equal(formatBytes(512 * 1024 ** 2), "512 MiB");

  await assert.rejects(
    checkMacStoragePreflight({ workflow: "package-local", targetPath: "", platform: "darwin" }),
    /non-empty string/,
  );
  await assert.rejects(
    checkMacStoragePreflight({
      workflow: "package-local",
      targetPath: "/mock/a",
      targetPeakBytes: -1,
      platform: "darwin",
    }),
    /non-negative finite byte count/,
  );
});

test("CLI reports JSON, handles help, and exits 2 on invalid arguments", async () => {
  const help = await runExec(process.execPath, [preflightScript, "--help"]);
  assert.match(help.stdout, /LOCI_DISK_PREFLIGHT/);

  await assert.rejects(
    runExec(process.execPath, [preflightScript, "--unknown"]),
    (err) => err.code === 2 && /Unknown argument/.test(err.stderr),
  );
  await assert.rejects(
    runExec(process.execPath, [preflightScript]),
    (err) => err.code === 2 && /required/.test(err.stderr),
  );

  const tmp = await mkdtemp(path.join(os.tmpdir(), "loci-storage-cli-"));
  try {
    const skipped = await runExec(
      process.execPath,
      [preflightScript, "--workflow=package-local", `--target=${tmp}`, `--temp=${tmp}`, "--json"],
      { env: { ...process.env, LOCI_DISK_PREFLIGHT: "off" } },
    );
    const parsed = JSON.parse(skipped.stdout);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.status, "skipped");
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test("packageLocalMac runs preflight before acquiring lock or invoking Forge", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "loci-pkg-preflight-"));
  await mkdir(path.join(root, "desktop"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const paths = packagingPaths(root);
  let called = false;

  await assert.rejects(
    packageLocalMac({
      repositoryRoot: root,
      platform: "darwin",
      env: { LOCI_DISK_PREFLIGHT: "enforce" },
      storagePreflight: async ({ workflow, targetPath }) => {
        assert.equal(workflow, "package-local");
        assert.equal(targetPath, paths.staging);
        throw new StoragePreflightError("blocked mock", { status: "blocked" });
      },
      packageApi: async () => { called = true; },
    }),
    /blocked mock/,
  );
  assert.equal(called, false);
  await assert.rejects(access(paths.lock), /ENOENT/);

  const warnings = [];
  await packageLocalMac({
    repositoryRoot: root,
    platform: "darwin",
    logger: { warn(msg) { warnings.push(msg); }, error(msg) { warnings.push(msg); } },
    storagePreflight: async () => ({ ok: true, status: "warning", messages: ["low space warning"] }),
    packageApi: async ({ outDir }) => {
      called = true;
      await mkdir(outDir, { recursive: true });
      return [];
    },
  });
  assert.equal(called, true);
  assert.deepEqual(warnings, ["low space warning"]);
});

test("runCoreRegressions packaged mode checks storage before creating logsDir", async (t) => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), "loci-reg-preflight-"));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const outRoot = path.join(tmp, "out");
  const fakeApp = path.join(tmp, "Loci.app");
  const warnings = [];

  const blocked = await runCoreRegressions(
    { mode: "packaged", app: fakeApp, outputRoot: outRoot },
    {
      platform: "darwin",
      arch: "arm64",
      env: { LOCI_DISK_PREFLIGHT: "enforce" },
      logger: { log() {}, error(msg) { warnings.push(msg); } },
      storagePreflight: async ({ workflow, targetPath }) => {
        assert.equal(workflow, "core-regressions-packaged");
        assert.equal(targetPath, outRoot);
        return {
          ok: false,
          status: "blocked",
          mode: "enforce",
          volumes: [
            {
              roles: ["target"],
              deviceId: "1",
              entries: [{ resolvedPath: tmp }],
              totalBytes: 745 * GIB,
              availableBytes: 40 * GIB,
              expectedPeakBytes: 4 * GIB,
              projectedFreeBytes: 36 * GIB,
              reserveBytes: 50 * GIB,
              warnBytes: 100 * GIB,
              status: "blocked",
            },
          ],
          unavailable: [],
          messages: ["[ERROR] Insufficient free space"],
        };
      },
      executor: async () => { assert.fail("Must not launch subprocess when storage preflight fails"); },
    },
  );
  assert.equal(blocked.overall_status, "failed");
  assert.equal(blocked.prerequisites.storage.status, "missing");
  assert.equal(blocked.prerequisites.storage.volumes.length, 1);
  assert.deepEqual(warnings, ["[ERROR] Insufficient free space"]);
  await assert.rejects(access(outRoot), /ENOENT/);

  // Invalid config fails cleanly under storage prerequisite before creating outputRoot.
  const invalid = await runCoreRegressions(
    { mode: "packaged", app: fakeApp, outputRoot: outRoot },
    {
      platform: "darwin",
      arch: "arm64",
      env: { LOCI_DISK_PREFLIGHT: "bogus" },
      logger: { log() {}, error() {} },
    },
  );
  assert.equal(invalid.overall_status, "failed");
  assert.equal(invalid.prerequisites.storage.status, "missing");
  assert.match(invalid.error, /Invalid LOCI_DISK_PREFLIGHT/);
  await assert.rejects(access(outRoot), /ENOENT/);
});

test("build-engine.sh fails before creating temp dirs or running uv when preflight rejects", { skip: process.platform !== "darwin" }, async (t) => {
  const isolatedTmp = await mkdtemp(path.join(os.tmpdir(), "loci-build-engine-preflight-"));
  t.after(() => rm(isolatedTmp, { recursive: true, force: true }));

  await assert.rejects(
    runExec("bash", [buildEngineScript], {
      env: { ...process.env, TMPDIR: isolatedTmp, LOCI_ENGINE_PROFILE: "invalid" },
    }),
    (err) => err.code === 2 && /must be full or core/.test(err.stderr),
  );
  assert.deepEqual(await readdir(isolatedTmp), []);

  await assert.rejects(
    runExec("bash", [buildEngineScript], {
      env: { ...process.env, TMPDIR: isolatedTmp, LOCI_DISK_PREFLIGHT: "invalid" },
    }),
    (err) => err.code === 2 && /Invalid LOCI_DISK_PREFLIGHT/.test(err.stderr),
  );
  assert.deepEqual(await readdir(isolatedTmp), []);

  await assert.rejects(
    runExec("bash", [buildEngineScript], {
      env: {
        ...process.env,
        TMPDIR: isolatedTmp,
        LOCI_DISK_PREFLIGHT: "enforce",
        LOCI_DISK_RESERVE_GIB: "999999",
      },
    }),
    (err) => err.code === 1 && /Insufficient free space/.test(err.stderr),
  );
  assert.deepEqual(await readdir(isolatedTmp), []);

  // Missing node fails closed under LOCI_DISK_PREFLIGHT=enforce.
  await assert.rejects(
    runExec("/bin/bash", [buildEngineScript], {
      env: {
        PATH: "/usr/bin:/bin",
        TMPDIR: isolatedTmp,
        LOCI_DISK_PREFLIGHT: "enforce",
      },
    }),
    (err) => err.code === 1 && /node is required/.test(err.stderr),
  );
  assert.deepEqual(await readdir(isolatedTmp), []);
});
