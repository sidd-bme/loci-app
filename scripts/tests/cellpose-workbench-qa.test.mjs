import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  CELLPOSE_PROFILE_PINS,
  CELLPOSE_RUNTIME_VERSION,
  HISTORICAL_MACOS_DEFAULTS,
  buildIsolatedQaEnv,
  buildNumericVerificationScript,
  parseDimensionsSpec,
  parseSelectionSpec,
  planIsolatedQaDirectories,
  resolveCellposePin,
  resolveCellposeQaConfig,
  resolveInstalledAppLayout,
  validateBundledWorkerCellposeStatus,
  validateCellposeResultRecord,
  validateExportedBundleMetadata,
  validateIsolatedOutputRoot,
  verifyWindowsCudaReceipt,
} from "../../desktop/tests/cellpose-workbench-qa-helpers.mjs";
import { runCellposeWorkbenchQa } from "../../desktop/tests/cellpose-workbench.qa.mjs";

const MOCK_SHA_A = "a".repeat(64);
const MOCK_SHA_B = "b".repeat(64);
const MOCK_SHA_C = "c".repeat(64);
const MOCK_SHA_D = "d".repeat(64);
const MOCK_SHA_E = "e".repeat(64);
const MOCK_SHA_F = "f".repeat(64);

function createMockWin32Fs(tree) {
  const normalized = new Map();
  for (const [rawPath, kind] of Object.entries(tree)) {
    normalized.set(path.win32.resolve(rawPath).toLowerCase(), { rawPath: path.win32.resolve(rawPath), kind });
  }
  const makeStat = (kind) => ({
    isFile: () => kind === "file",
    isDirectory: () => kind === "dir",
    isSymbolicLink: () => kind === "symlink",
  });
  return {
    async lstat(target) {
      const entry = normalized.get(path.win32.resolve(target).toLowerCase());
      if (!entry) {
        const err = new Error(`ENOENT: ${target}`);
        err.code = "ENOENT";
        throw err;
      }
      return makeStat(entry.kind);
    },
    async readdir(target) {
      const parent = path.win32.resolve(target).toLowerCase();
      const entries = [];
      for (const { rawPath, kind } of normalized.values()) {
        if (path.win32.dirname(rawPath).toLowerCase() === parent && rawPath.toLowerCase() !== parent) {
          entries.push({
            name: path.win32.basename(rawPath),
            isDirectory: () => kind === "dir",
            isFile: () => kind === "file",
            isSymbolicLink: () => kind === "symlink",
          });
        }
      }
      return entries;
    },
  };
}

test("importing cellpose-workbench.qa.mjs does not execute on import and exports its runner", () => {
  assert.equal(typeof runCellposeWorkbenchQa, "function");
});

test("resolveCellposePin exposes exact original and v2 pins and rejects unknown profiles", () => {
  const original = resolveCellposePin("cellpose-sam");
  assert.equal(original.artifactId, "cpsam");
  assert.equal(original.sha256, "e1440429eb384f95afe32bcba6510f90d518eaedc917ede549bed6804004abe2");
  assert.equal(original.sizeBytes, 1_233_587_898);
  assert.equal(original.dialogLabel, "Cellpose-SAM website-compatible");

  const v2 = resolveCellposePin("cellpose-sam-v2");
  assert.equal(v2.artifactId, "cpsam_v2");
  assert.equal(v2.sha256, "0f1cc3f7ecdd8a037a57c6c48d9d8921391be4cbce3fa9f13c3e3a2e1253c667");
  assert.equal(v2.sizeBytes, 1_233_586_851);
  assert.equal(v2.dialogLabel, "Cellpose-SAM v2");

  assert.throws(() => resolveCellposePin("cellpose-sam-v3"), /Unsupported Cellpose profile/);
  assert.throws(() => resolveCellposePin(""), /Unsupported Cellpose profile/);
});

test("resolveInstalledAppLayout handles macOS bundle, Windows version/unpacked dir, and Windows Squirrel install root", async (t) => {
  // Real temporary filesystem check for macOS bundle layout.
  const tmp = await mkdtemp(path.join(os.tmpdir(), "loci-cellpose-qa-layout-"));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const macApp = path.join(tmp, "Loci.app");
  await mkdir(path.join(macApp, "Contents", "MacOS"), { recursive: true });
  await mkdir(path.join(macApp, "Contents", "Resources", "loci-engine"), { recursive: true });
  await writeFile(path.join(macApp, "Contents", "MacOS", "Loci"), "bin");
  await writeFile(path.join(macApp, "Contents", "Resources", "loci-engine", "loci-engine"), "worker");
  await writeFile(path.join(macApp, "Contents", "Resources", "app.asar"), "asar");

  const macLayout = await resolveInstalledAppLayout(macApp, { platform: "darwin", arch: "arm64", pathApi: path });
  assert.equal(macLayout.layoutKind, "macos-bundle");
  assert.equal(macLayout.executable, path.join(macApp, "Contents", "MacOS", "Loci"));
  assert.equal(macLayout.worker, path.join(macApp, "Contents", "Resources", "loci-engine", "loci-engine"));
  assert.equal(macLayout.asar, path.join(macApp, "Contents", "Resources", "app.asar"));

  // Symlinked worker inside macOS bundle must fail closed.
  const badMacApp = path.join(tmp, "BadLoci.app");
  await mkdir(path.join(badMacApp, "Contents", "MacOS"), { recursive: true });
  await mkdir(path.join(badMacApp, "Contents", "Resources", "loci-engine"), { recursive: true });
  await writeFile(path.join(badMacApp, "Contents", "MacOS", "Loci"), "bin");
  await writeFile(path.join(badMacApp, "Contents", "Resources", "app.asar"), "asar");
  await symlink(
    process.platform === "win32" ? macApp : path.join(macApp, "Contents", "Resources", "loci-engine", "loci-engine"),
    path.join(badMacApp, "Contents", "Resources", "loci-engine", "loci-engine"),
    process.platform === "win32" ? "junction" : "file",
  );
  await assert.rejects(
    resolveInstalledAppLayout(badMacApp, { platform: "darwin", arch: "arm64", pathApi: path }),
    /must not be a symlink/,
  );

  // Mocked Windows x64 direct version directory layout.
  const winVersionDir = "C:\\Users\\qa\\AppData\\Local\\Loci\\app-0.2.116";
  const winDirectFs = createMockWin32Fs({
    [winVersionDir]: "dir",
    [`${winVersionDir}\\Loci.exe`]: "file",
    [`${winVersionDir}\\resources`]: "dir",
    [`${winVersionDir}\\resources\\app.asar`]: "file",
    [`${winVersionDir}\\resources\\loci-engine`]: "dir",
    [`${winVersionDir}\\resources\\loci-engine\\loci-engine.exe`]: "file",
  });
  const winVersionLayout = await resolveInstalledAppLayout(winVersionDir, {
    platform: "win32",
    arch: "x64",
    pathApi: path.win32,
    fsApi: winDirectFs,
  });
  assert.equal(winVersionLayout.layoutKind, "windows-version-dir");
  assert.equal(winVersionLayout.installRoot, winVersionDir);
  assert.equal(winVersionLayout.executable, `${winVersionDir}\\Loci.exe`);
  assert.equal(winVersionLayout.worker, `${winVersionDir}\\resources\\loci-engine\\loci-engine.exe`);
  assert.equal(winVersionLayout.asar, `${winVersionDir}\\resources\\app.asar`);

  // Mocked Windows x64 Squirrel per-user install root with one app-* version dir.
  const squirrelRoot = "C:\\Users\\qa\\AppData\\Local\\Loci";
  const squirrelFs = createMockWin32Fs({
    [squirrelRoot]: "dir",
    [`${squirrelRoot}\\Update.exe`]: "file",
    [`${squirrelRoot}\\Loci.exe`]: "file",
    [`${squirrelRoot}\\app-0.2.116`]: "dir",
    [`${squirrelRoot}\\app-0.2.116\\Loci.exe`]: "file",
    [`${squirrelRoot}\\app-0.2.116\\resources`]: "dir",
    [`${squirrelRoot}\\app-0.2.116\\resources\\app.asar`]: "file",
    [`${squirrelRoot}\\app-0.2.116\\resources\\loci-engine`]: "dir",
    [`${squirrelRoot}\\app-0.2.116\\resources\\loci-engine\\loci-engine.exe`]: "file",
  });
  const squirrelLayout = await resolveInstalledAppLayout(squirrelRoot, {
    platform: "win32",
    arch: "x64",
    pathApi: path.win32,
    fsApi: squirrelFs,
  });
  assert.equal(squirrelLayout.layoutKind, "windows-squirrel-install");
  assert.equal(squirrelLayout.installRoot, squirrelRoot);
  assert.equal(squirrelLayout.appPath, `${squirrelRoot}\\app-0.2.116`);
  assert.equal(squirrelLayout.executable, `${squirrelRoot}\\app-0.2.116\\Loci.exe`);
  assert.equal(squirrelLayout.worker, `${squirrelRoot}\\app-0.2.116\\resources\\loci-engine\\loci-engine.exe`);

  // Ambiguous Squirrel install root with two app-* directories must fail closed.
  const ambiguousFs = createMockWin32Fs({
    [squirrelRoot]: "dir",
    [`${squirrelRoot}\\app-0.2.115`]: "dir",
    [`${squirrelRoot}\\app-0.2.116`]: "dir",
  });
  await assert.rejects(
    resolveInstalledAppLayout(squirrelRoot, {
      platform: "win32",
      arch: "x64",
      pathApi: path.win32,
      fsApi: ambiguousFs,
    }),
    /Ambiguous Windows installation root/,
  );

  // Unsupported architecture/OS fails closed via packaged-qa-platform.
  await assert.rejects(
    resolveInstalledAppLayout(winVersionDir, {
      platform: "win32",
      arch: "arm64",
      pathApi: path.win32,
      fsApi: winDirectFs,
    }),
    /requires Windows x64/,
  );
  await assert.rejects(
    resolveInstalledAppLayout("/opt/loci", {
      platform: "linux",
      arch: "x64",
      pathApi: path.posix,
    }),
    /supports macOS and Windows x64 only/,
  );
});

test("validateIsolatedOutputRoot enforces fresh output outside app and repo with macOS historical evidence continuity", () => {
  // Windows: strictly outside repo AND outside app/install root.
  const winBounds = {
    projectRoot: "C:\\work\\Loci",
    appRoot: "C:\\Users\\qa\\AppData\\Local\\Loci\\app-0.2.116",
    installRoot: "C:\\Users\\qa\\AppData\\Local\\Loci",
    platform: "win32",
    pathApi: path.win32,
  };
  assert.equal(
    validateIsolatedOutputRoot("C:\\Loci-QA\\cellpose-run-01", winBounds),
    "C:\\Loci-QA\\cellpose-run-01",
  );
  assert.throws(
    () => validateIsolatedOutputRoot("C:\\work\\Loci\\.loci\\evidence\\run-01", winBounds),
    /strictly outside the repository checkout/,
  );
  assert.throws(
    () => validateIsolatedOutputRoot("C:\\Users\\qa\\AppData\\Local\\Loci\\qa-run", winBounds),
    /outside the installed app root/,
  );
  assert.throws(
    () => validateIsolatedOutputRoot("C:\\Users\\qa\\AppData\\Local", winBounds),
    /must not enclose/,
  );
  assert.throws(
    () => validateIsolatedOutputRoot("relative\\out", winBounds),
    /explicit absolute path/,
  );

  // macOS: outside repo and app allowed; historical ignored .loci/evidence/<run> allowed; tracked repo or app rejected.
  const macBounds = {
    projectRoot: "/Volumes/work/Loci",
    appRoot: "/Volumes/work/Loci/.loci/builds/current/Loci.app",
    installRoot: "/Volumes/work/Loci/.loci/builds/current/Loci.app",
    platform: "darwin",
    pathApi: path.posix,
  };
  assert.equal(
    validateIsolatedOutputRoot("/tmp/loci-cellpose-run-01", macBounds),
    "/tmp/loci-cellpose-run-01",
  );
  assert.equal(
    validateIsolatedOutputRoot("/Volumes/work/Loci/.loci/evidence/2026-12-18/cellpose-01", macBounds),
    "/Volumes/work/Loci/.loci/evidence/2026-12-18/cellpose-01",
  );
  assert.throws(
    () => validateIsolatedOutputRoot("/Volumes/work/Loci/.loci/evidence", macBounds),
    /outside the repository checkout/,
  );
  assert.throws(
    () => validateIsolatedOutputRoot("/Volumes/work/Loci/desktop/qa-out", macBounds),
    /outside the repository checkout/,
  );
  assert.throws(
    () => validateIsolatedOutputRoot("/Volumes/work/Loci/.loci/builds/current/Loci.app/out", macBounds),
    /outside the packaged app/,
  );
});

test("buildIsolatedQaEnv isolates profiles, model homes, temp, and strips credentials and dev runtimes", () => {
  const dirs = planIsolatedQaDirectories("C:\\Loci-QA\\run-01", {
    platform: "win32",
    pathApi: path.win32,
  });
  const pollutedWinEnv = {
    SystemRoot: "C:\\Windows",
    Path: "C:\\Python312;C:\\work\\Loci\\engine\\.venv\\Scripts;C:\\Windows\\System32;C:\\Program Files\\nodejs",
    ELECTRON_RUN_AS_NODE: "1",
    PYTHONPATH: "C:\\work\\Loci\\engine\\src",
    PYTHONHOME: "C:\\Python312",
    VIRTUAL_ENV: "C:\\work\\Loci\\engine\\.venv",
    CONDA_PREFIX: "C:\\Miniconda3",
    UV_PYTHON: "3.12",
    LOCI_QA_DEV: "1",
    LOCI_RUNTIME_DIR: "C:\\other\\runtime",
    LOCI_MODEL_HOME: "C:\\Users\\real\\.loci\\models",
    USERPROFILE: "C:\\Users\\real",
    APPDATA: "C:\\Users\\real\\AppData\\Roaming",
    LOCALAPPDATA: "C:\\Users\\real\\AppData\\Local",
    TEMP: "C:\\Users\\real\\AppData\\Local\\Temp",
    HF_TOKEN: "hf_secret_token",
    OPENAI_API_KEY: "sk-secret",
    GITHUB_TOKEN: "ghp_secret",
    AWS_SECRET_ACCESS_KEY: "aws_secret",
    SSH_AUTH_SOCK: "\\\\.\\pipe\\openssh-ssh-agent",
    HTTPS_PROXY: "http://user:pass@proxy.local:8080",
  };

  const electronEnv = buildIsolatedQaEnv(pollutedWinEnv, dirs, {
    platform: "win32",
    pathApi: path.win32,
    target: "electron",
    profile: "active",
  });
  for (const forbidden of [
    "ELECTRON_RUN_AS_NODE",
    "PYTHONPATH",
    "PYTHONHOME",
    "VIRTUAL_ENV",
    "CONDA_PREFIX",
    "UV_PYTHON",
    "LOCI_QA_DEV",
    "LOCI_RUNTIME_DIR",
    "HF_TOKEN",
    "OPENAI_API_KEY",
    "GITHUB_TOKEN",
    "AWS_SECRET_ACCESS_KEY",
    "SSH_AUTH_SOCK",
    "HTTPS_PROXY",
    "Path",
  ]) {
    assert.equal(forbidden in electronEnv, false, `Expected ${forbidden} to be stripped`);
  }
  assert.equal(electronEnv.PATH, "C:\\Windows\\System32;C:\\Windows;C:\\Windows\\System32\\Wbem");
  assert.equal(electronEnv.USERPROFILE, "C:\\Loci-QA\\run-01\\home");
  assert.equal(electronEnv.HOME, "C:\\Loci-QA\\run-01\\home");
  assert.equal(electronEnv.HOMEDRIVE, "C:");
  assert.equal(electronEnv.HOMEPATH, "\\Loci-QA\\run-01\\home");
  assert.equal(electronEnv.APPDATA, "C:\\Loci-QA\\run-01\\appdata-roaming");
  assert.equal(electronEnv.LOCALAPPDATA, "C:\\Loci-QA\\run-01\\appdata-local");
  assert.equal(electronEnv.TEMP, "C:\\Loci-QA\\run-01\\temp");
  assert.equal(electronEnv.TMP, "C:\\Loci-QA\\run-01\\temp");
  assert.equal(electronEnv.LOCI_MODEL_HOME, "C:\\Loci-QA\\run-01\\user-data\\models");
  assert.equal(electronEnv.CELLPOSE_LOCAL_MODELS_PATH, "C:\\Loci-QA\\run-01\\user-data\\models");
  assert.equal(electronEnv.HF_HOME, "C:\\Loci-QA\\run-01\\cache\\hf");
  assert.equal(electronEnv.TORCH_HOME, "C:\\Loci-QA\\run-01\\cache\\torch");
  assert.equal(electronEnv.HF_HUB_OFFLINE, "1");
  assert.equal(electronEnv.TRANSFORMERS_OFFLINE, "1");
  assert.equal(electronEnv.ORT_DISABLE_TELEMETRY, "1");
  assert.equal(electronEnv.LOCI_QA_SKIP_SETUP, "1");

  // Cold profile switches model home to isolated cold-user-data/models.
  const coldWorkerEnv = buildIsolatedQaEnv(pollutedWinEnv, dirs, {
    platform: "win32",
    pathApi: path.win32,
    target: "worker",
    profile: "cold",
  });
  assert.equal(coldWorkerEnv.LOCI_MODEL_HOME, "C:\\Loci-QA\\run-01\\cold-user-data\\models");
  assert.equal(coldWorkerEnv.CELLPOSE_LOCAL_MODELS_PATH, "C:\\Loci-QA\\run-01\\cold-user-data\\models");
  assert.equal("LOCI_QA_SKIP_SETUP" in coldWorkerEnv, false);

  // Reference host Python keeps host PATH/PYTHONPATH while isolating temp and stripping credentials.
  const refPyEnv = buildIsolatedQaEnv(pollutedWinEnv, dirs, {
    platform: "win32",
    pathApi: path.win32,
    target: "reference-python",
    profile: "active",
  });
  assert.equal(refPyEnv.PYTHONPATH, pollutedWinEnv.PYTHONPATH);
  assert.equal(refPyEnv.TEMP, "C:\\Loci-QA\\run-01\\temp");
  assert.equal("HF_TOKEN" in refPyEnv, false);
  assert.equal(refPyEnv.PYTHONUTF8, "1");
  assert.equal(refPyEnv.PYTHONDONTWRITEBYTECODE, "1");

  // macOS isolation sets HOME/TMPDIR/model homes, strips credentials & Python overrides, and keeps system PATH.
  const macDirs = planIsolatedQaDirectories("/tmp/loci-qa-mac-01", {
    platform: "darwin",
    pathApi: path.posix,
  });
  const macEnv = buildIsolatedQaEnv(
    {
      PATH: "/usr/bin:/bin",
      HOME: "/Users/real",
      TMPDIR: "/var/folders/real",
      HF_TOKEN: "hf_secret",
      OPENAI_API_KEY: "sk-secret",
      SSH_AUTH_SOCK: "/tmp/real-ssh-agent",
      PYTHONPATH: "/repo/engine/src",
      ELECTRON_RUN_AS_NODE: "1",
    },
    macDirs,
    { platform: "darwin", pathApi: path.posix, target: "electron", profile: "active" },
  );
  assert.equal(macEnv.PATH, "/usr/bin:/bin");
  assert.equal(macEnv.HOME, "/tmp/loci-qa-mac-01/home");
  assert.equal(macEnv.TMPDIR, "/tmp/loci-qa-mac-01/temp");
  assert.equal(macEnv.LOCI_MODEL_HOME, "/tmp/loci-qa-mac-01/user-data/models");
  assert.equal(macEnv.CELLPOSE_LOCAL_MODELS_PATH, "/tmp/loci-qa-mac-01/user-data/models");
  assert.equal(macEnv.LOCI_QA_SKIP_SETUP, "1");
  for (const forbidden of ["HF_TOKEN", "OPENAI_API_KEY", "SSH_AUTH_SOCK", "PYTHONPATH", "ELECTRON_RUN_AS_NODE"]) {
    assert.equal(forbidden in macEnv, false, `Expected ${forbidden} to be stripped on macOS`);
  }
});

test("resolveCellposeQaConfig preserves historical macOS CPU and MPS journey defaults and assertions", () => {
  const macHistorical = resolveCellposeQaConfig({
    platform: "darwin",
    arch: "arm64",
    pathApi: path.posix,
    projectRoot: "/Volumes/work/Loci",
    env: {
      LOCI_PACKAGED_APP: "/Volumes/work/Loci/.loci/builds/current/Loci.app",
      LOCI_QA_IMAGE: "/tmp/fixtures/supplier.png",
      LOCI_QA_CELLPOSE_CHECKPOINT: "/tmp/models/cpsam",
      LOCI_QA_CPU_REFERENCE: "/tmp/fixtures/cpu-labels.npy",
      LOCI_QA_OUTPUT_ROOT: "/tmp/qa-out/mac-cellpose-01",
    },
  });
  assert.equal(macHistorical.historicalMode, true);
  assert.equal(macHistorical.expectedProfile, "cellpose-sam");
  assert.equal(macHistorical.pin.artifactId, "cpsam");
  assert.equal(macHistorical.expectedDevice, "cpu");
  assert.equal(macHistorical.workflowMode, "direct");
  assert.equal(macHistorical.expectedCount, HISTORICAL_MACOS_DEFAULTS.objectCount);
  assert.equal(macHistorical.expectedSourceSha256, HISTORICAL_MACOS_DEFAULTS.sourceSha256);
  assert.equal(macHistorical.expectedLabelReferenceSha256, HISTORICAL_MACOS_DEFAULTS.labelReferenceSha256);
  assert.deepEqual(macHistorical.expectedDimensions, { t: 1, c: 1, s: 1, z: 1, y: 256, x: 256 });
  assert.deepEqual(macHistorical.expectedLabelsShape, [256, 256]);
  assert.equal(macHistorical.referencePython, "/Volumes/work/Loci/engine/.venv/bin/python");

  // Historical macOS MPS receipt requires device-neutral LOCI_QA_LABEL_REFERENCE and rejects CPU reference.
  const mpsReceipt = {
    status: "passed",
    source: { sha256: MOCK_SHA_A },
    cellpose_checkpoint: { sha256: CELLPOSE_PROFILE_PINS["cellpose-sam"].sha256 },
    cellpose_request: { profile_id: "cellpose-sam", settings: { device: "mps" } },
    cellpose_device: { requested_device: "mps", resolved_device: "mps", fallback_reason: null },
    cases: [
      {
        name: "cellpose",
        object_count: 46,
        requested_device: "mps",
        resolved_device: "mps",
        label_reference_path: "/tmp/fixtures/mps-labels.npy",
        label_reference_sha256: MOCK_SHA_B,
      },
    ],
  };
  assert.throws(
    () => resolveCellposeQaConfig({
      platform: "darwin",
      arch: "arm64",
      pathApi: path.posix,
      projectRoot: "/Volumes/work/Loci",
      publicationReceipt: mpsReceipt,
      env: {
        LOCI_PACKAGED_APP: "/Volumes/work/Loci/.loci/builds/current/Loci.app",
        LOCI_QA_IMAGE: "/tmp/fixtures/supplier.png",
        LOCI_QA_CELLPOSE_CHECKPOINT: "/tmp/models/cpsam",
        LOCI_QA_CPU_REFERENCE: "/tmp/fixtures/cpu-labels.npy",
        LOCI_QA_OUTPUT_ROOT: "/tmp/qa-out/mac-mps-01",
      },
    }),
    /requires explicit LOCI_QA_LABEL_REFERENCE/,
  );

  const macMps = resolveCellposeQaConfig({
    platform: "darwin",
    arch: "arm64",
    pathApi: path.posix,
    projectRoot: "/Volumes/work/Loci",
    publicationReceipt: mpsReceipt,
    env: {
      LOCI_PACKAGED_APP: "/Volumes/work/Loci/.loci/builds/current/Loci.app",
      LOCI_QA_IMAGE: "/tmp/fixtures/supplier.png",
      LOCI_QA_CELLPOSE_CHECKPOINT: "/tmp/models/cpsam",
      LOCI_QA_LABEL_REFERENCE: "/tmp/fixtures/mps-labels.npy",
      LOCI_QA_OUTPUT_ROOT: "/tmp/qa-out/mac-mps-01",
    },
  });
  assert.equal(macMps.expectedDevice, "mps");
  assert.equal(macMps.workflowMode, "direct");
  assert.equal(macMps.expectedLabelReferenceSha256, MOCK_SHA_B);
});

test("resolveCellposeQaConfig supports Windows v2 preview-adopt with second raw channel and original pins", () => {
  const winV2 = resolveCellposeQaConfig({
    platform: "win32",
    arch: "x64",
    pathApi: path.win32,
    projectRoot: "C:\\work\\Loci",
    env: {
      LOCI_PACKAGED_APP: "C:\\Users\\qa\\AppData\\Local\\Loci\\app-0.2.116",
      LOCI_QA_IMAGE: "C:\\Loci-Fixtures\\bbbc034-public.ome.tif",
      LOCI_QA_IMAGE_SHA256: MOCK_SHA_A,
      LOCI_QA_CELLPOSE_PROFILE: "cellpose-sam-v2",
      LOCI_QA_CELLPOSE_CHECKPOINT: "C:\\Loci-Models\\cpsam_v2",
      LOCI_QA_CELLPOSE_REGION: "320,192,256,256,0,0,0",
      LOCI_QA_MEASUREMENT_CHANNEL: "1",
      LOCI_QA_CELLPOSE_WORKING_BYTES: String(2 * 1024 ** 3),
      LOCI_QA_CELLPOSE_BATCH_SIZE: "1",
      LOCI_QA_EXPECTED_COUNT: "6",
      LOCI_QA_EXPECTED_LABELS_DIGEST: MOCK_SHA_B,
      LOCI_QA_OUTPUT_ROOT: "C:\\Loci-QA\\win-v2-run-01",
    },
  });
  assert.equal(winV2.platform, "win32");
  assert.equal(winV2.arch, "x64");
  assert.equal(winV2.historicalMode, false);
  assert.equal(winV2.expectedProfile, "cellpose-sam-v2");
  assert.equal(winV2.pin.artifactId, "cpsam_v2");
  assert.equal(winV2.pin.sha256, CELLPOSE_PROFILE_PINS["cellpose-sam-v2"].sha256);
  assert.equal(winV2.workflowMode, "preview-adopt");
  assert.equal(winV2.expectedDevice, "cpu");
  assert.equal(winV2.inferenceChannel, 0);
  assert.equal(winV2.measurementChannel, 1);
  assert.equal(winV2.hasSecondRawChannel, true);
  assert.deepEqual(winV2.selection, { x: 320, y: 192, width: 256, height: 256, c: 0, z: 0, t: 0, level: 0 });
  assert.deepEqual(winV2.expectedLabelsShape, [256, 256]);
  assert.equal(winV2.workingBytes, 2 * 1024 ** 3);
  assert.equal(winV2.batchSize, 1);
  assert.equal(winV2.referencePython, "C:\\work\\Loci\\engine\\.venv\\Scripts\\python.exe");

  // Windows original pin with preview-adopt and explicit second raw channel.
  const winOriginal = resolveCellposeQaConfig({
    platform: "win32",
    arch: "x64",
    pathApi: path.win32,
    projectRoot: "C:\\work\\Loci",
    env: {
      LOCI_PACKAGED_APP: "C:\\Users\\qa\\AppData\\Local\\Loci",
      LOCI_QA_IMAGE: "C:\\Loci-Fixtures\\multichannel.ome.tif",
      LOCI_QA_IMAGE_SHA256: MOCK_SHA_C,
      LOCI_QA_CELLPOSE_PROFILE: "cellpose-sam",
      LOCI_QA_CELLPOSE_CHECKPOINT: "C:\\Loci-Models\\cpsam",
      LOCI_QA_MEASUREMENT_CHANNEL: "1",
      LOCI_QA_EXPECTED_COUNT: "12",
      LOCI_QA_LABEL_REFERENCE: "C:\\Loci-Fixtures\\orig-labels.npy",
      LOCI_QA_LABEL_REFERENCE_SHA256: MOCK_SHA_D,
      LOCI_QA_OUTPUT_ROOT: "C:\\Loci-QA\\win-orig-run-01",
    },
  });
  assert.equal(winOriginal.pin.artifactId, "cpsam");
  assert.equal(winOriginal.workflowMode, "preview-adopt");
  assert.equal(winOriginal.hasSecondRawChannel, true);

  // Preview/adopt must fail closed when combined with CUDA or MPS (UI preview is CPU-only).
  assert.throws(
    () => resolveCellposeQaConfig({
      platform: "win32",
      arch: "x64",
      pathApi: path.win32,
      projectRoot: "C:\\work\\Loci",
      env: {
        LOCI_PACKAGED_APP: "C:\\Users\\qa\\AppData\\Local\\Loci\\app-0.2.116",
        LOCI_QA_IMAGE: "C:\\Loci-Fixtures\\field.ome.tif",
        LOCI_QA_IMAGE_SHA256: MOCK_SHA_A,
        LOCI_QA_CELLPOSE_PROFILE: "cellpose-sam-v2",
        LOCI_QA_CELLPOSE_CHECKPOINT: "C:\\Loci-Models\\cpsam_v2",
        LOCI_QA_CELLPOSE_DEVICE: "cuda",
        LOCI_QA_CELLPOSE_WORKFLOW: "preview-adopt",
        LOCI_QA_EXPECTED_COUNT: "6",
        LOCI_QA_LABEL_REFERENCE: "C:\\Loci-Fixtures\\cuda-labels.npy",
        LOCI_QA_LABEL_REFERENCE_SHA256: MOCK_SHA_B,
        LOCI_QA_OUTPUT_ROOT: "C:\\Loci-QA\\win-cuda-bad",
      },
    }),
    /strictly on CPU/,
  );

  // Receipt checkpoint digest conflicting with selected profile pin fails closed.
  assert.throws(
    () => resolveCellposeQaConfig({
      platform: "win32",
      arch: "x64",
      pathApi: path.win32,
      projectRoot: "C:\\work\\Loci",
      publicationReceipt: {
        status: "passed",
        source: { sha256: MOCK_SHA_A },
        cellpose_checkpoint: { sha256: CELLPOSE_PROFILE_PINS["cellpose-sam"].sha256 },
        cellpose_request: { profile_id: "cellpose-sam-v2", settings: { device: "cpu" } },
        cases: [{ name: "cellpose", object_count: 6, labels_sha256: MOCK_SHA_B }],
      },
      env: {
        LOCI_PACKAGED_APP: "C:\\Users\\qa\\AppData\\Local\\Loci\\app-0.2.116",
        LOCI_QA_IMAGE: "C:\\Loci-Fixtures\\field.ome.tif",
        LOCI_QA_CELLPOSE_CHECKPOINT: "C:\\Loci-Models\\cpsam_v2",
        LOCI_QA_OUTPUT_ROOT: "C:\\Loci-QA\\win-conflict",
      },
    }),
    /disagrees with pinned cellpose-sam-v2/,
  );

  // Non-historical v2 run without an explicit label oracle fails closed.
  assert.throws(
    () => resolveCellposeQaConfig({
      platform: "win32",
      arch: "x64",
      pathApi: path.win32,
      projectRoot: "C:\\work\\Loci",
      env: {
        LOCI_PACKAGED_APP: "C:\\Users\\qa\\AppData\\Local\\Loci\\app-0.2.116",
        LOCI_QA_IMAGE: "C:\\Loci-Fixtures\\field.ome.tif",
        LOCI_QA_IMAGE_SHA256: MOCK_SHA_A,
        LOCI_QA_CELLPOSE_PROFILE: "cellpose-sam-v2",
        LOCI_QA_CELLPOSE_CHECKPOINT: "C:\\Loci-Models\\cpsam_v2",
        LOCI_QA_EXPECTED_COUNT: "6",
        LOCI_QA_OUTPUT_ROOT: "C:\\Loci-QA\\win-no-oracle",
      },
    }),
    /pinned label oracle/,
  );

  // Platform-incompatible device fails closed (MPS on Windows, CUDA on macOS).
  assert.throws(
    () => resolveCellposeQaConfig({
      platform: "win32",
      arch: "x64",
      pathApi: path.win32,
      projectRoot: "C:\\work\\Loci",
      env: {
        LOCI_PACKAGED_APP: "C:\\Users\\qa\\AppData\\Local\\Loci\\app-0.2.116",
        LOCI_QA_IMAGE: "C:\\Loci-Fixtures\\field.ome.tif",
        LOCI_QA_IMAGE_SHA256: MOCK_SHA_A,
        LOCI_QA_CELLPOSE_DEVICE: "mps",
        LOCI_QA_CELLPOSE_CHECKPOINT: "C:\\Loci-Models\\cpsam",
        LOCI_QA_EXPECTED_COUNT: "6",
        LOCI_QA_LABEL_REFERENCE: "C:\\Loci-Fixtures\\ref.npy",
        LOCI_QA_LABEL_REFERENCE_SHA256: MOCK_SHA_B,
        LOCI_QA_OUTPUT_ROOT: "C:\\Loci-QA\\win-bad-dev",
      },
    }),
    /not supported for win32/,
  );
});

test("validateBundledWorkerCellposeStatus enforces exact version, checkpoint pin, isolation, and device readiness", () => {
  const pin = resolveCellposePin("cellpose-sam-v2");
  const modelHome = "C:\\Loci-QA\\run-01\\user-data\\models";
  const goodStatus = {
    profile_id: "cellpose-sam-v2",
    ready: false,
    package: { required_version: CELLPOSE_RUNTIME_VERSION, installed_version: CELLPOSE_RUNTIME_VERSION, exact: true },
    model: {
      artifact_id: "cpsam_v2",
      expected_sha256: pin.sha256,
      expected_size_bytes: pin.sizeBytes,
      managed_path: "C:\\Loci-QA\\run-01\\user-data\\models\\cellpose\\cpsam_v2",
      present: false,
      verified: false,
    },
    devices: { cpu: true, mps: false, cuda: false },
  };
  const verified = validateBundledWorkerCellposeStatus(goodStatus, {
    pin,
    expectedDevice: "cpu",
    modelHome,
    expectReady: false,
    platform: "win32",
    pathApi: path.win32,
  });
  assert.equal(verified.package_version, CELLPOSE_RUNTIME_VERSION);
  assert.equal(verified.artifact_id, "cpsam_v2");
  assert.equal(verified.ready, false);

  // Reject managed_path escaping the isolated model home.
  assert.throws(
    () => validateBundledWorkerCellposeStatus(
      { ...goodStatus, model: { ...goodStatus.model, managed_path: "C:\\Users\\real\\AppData\\Local\\Loci\\models\\cellpose\\cpsam_v2" } },
      { pin, expectedDevice: "cpu", modelHome, expectReady: false, platform: "win32", pathApi: path.win32 },
    ),
    /escaped isolated model home/,
  );

  // Reject pre-existing leaked checkpoint in fresh/cold model home.
  assert.throws(
    () => validateBundledWorkerCellposeStatus(
      { ...goodStatus, ready: true, model: { ...goodStatus.model, present: true, verified: true } },
      { pin, expectedDevice: "cpu", modelHome, expectReady: false, platform: "win32", pathApi: path.win32 },
    ),
    /unexpectedly started ready/,
  );

  // Reject unavailable requested accelerator.
  assert.throws(
    () => validateBundledWorkerCellposeStatus(
      goodStatus,
      { pin, expectedDevice: "cuda", modelHome, expectReady: false, platform: "win32", pathApi: path.win32 },
    ),
    /requested compute device 'cuda'/,
  );
});

test("validateCellposeResultRecord and validateExportedBundleMetadata enforce preview/adoption, second raw channel, and path-free exports", () => {
  const pin = resolveCellposePin("cellpose-sam-v2");
  const computed = {
    result: {
      source_sha256: MOCK_SHA_A,
      arrays: { labels: { shape: [256, 256] } },
    },
    provenance: {
      profile: { id: "cellpose-sam-v2" },
      measurement_channels: [1],
      runtime: {
        cellpose: {
          package: { version: CELLPOSE_RUNTIME_VERSION },
          model: { sha256: pin.sha256 },
          requested_device: "cpu",
          resolved_device: "cpu",
          fallback_reason: null,
        },
      },
      cellpose_preview: {
        id: "preview-job-01",
        sha256: MOCK_SHA_B,
        labels_sha256: MOCK_SHA_C,
        input_sha256: MOCK_SHA_D,
        normalized_sha256: MOCK_SHA_E,
        measurements_sha256: MOCK_SHA_F,
        channel_metadata_sha256: MOCK_SHA_A,
        raw_channel_sha256s: { source_channel_1: MOCK_SHA_B },
      },
    },
  };

  const runtime = validateCellposeResultRecord(computed, {
    pin,
    expectedProfile: "cellpose-sam-v2",
    expectedDevice: "cpu",
    sourceHash: MOCK_SHA_A,
    expectedLabelsShape: [256, 256],
    workflowMode: "preview-adopt",
    inferenceChannel: 0,
    measurementChannel: 1,
    expectedLabelsDigest: MOCK_SHA_C,
  });
  assert.equal(runtime.resolved_device, "cpu");

  // Missing cellpose_preview fails in preview-adopt mode.
  const withoutPreview = structuredClone(computed);
  delete withoutPreview.provenance.cellpose_preview;
  assert.throws(
    () => validateCellposeResultRecord(withoutPreview, {
      pin,
      expectedProfile: "cellpose-sam-v2",
      expectedDevice: "cpu",
      sourceHash: MOCK_SHA_A,
      expectedLabelsShape: [256, 256],
      workflowMode: "preview-adopt",
      inferenceChannel: 0,
      measurementChannel: 1,
    }),
    /must record provenance\.cellpose_preview/,
  );

  // Wrong measurement channel fails.
  const wrongChannel = structuredClone(computed);
  wrongChannel.provenance.measurement_channels = [0];
  assert.throws(
    () => validateCellposeResultRecord(wrongChannel, {
      pin,
      expectedProfile: "cellpose-sam-v2",
      expectedDevice: "cpu",
      sourceHash: MOCK_SHA_A,
      workflowMode: "preview-adopt",
      inferenceChannel: 0,
      measurementChannel: 1,
    }),
    /measurement_channels/,
  );

  // Export validation checks second raw channel keys, path-free source metadata, and safe manifest names.
  const summary = { revision_hash: MOCK_SHA_D };
  const exported = {
    review: { disposition: "reviewed" },
    source: { sha256: MOCK_SHA_A },
    result: {
      revision_hash: MOCK_SHA_D,
      provenance: {
        ...computed.provenance,
        measurements: [
          { label: 1, voxel_count: 100, intensity: { source_channel_1: { sum: 1234 } } },
          { label: 2, voxel_count: 200, intensity: { source_channel_1: { sum: 5678 } } },
        ],
      },
    },
  };
  const manifest = {
    files: [
      { name: "result.json", sha256: MOCK_SHA_A },
      { name: "labels.npy", sha256: MOCK_SHA_B },
      { name: "labels.ome.tif", sha256: MOCK_SHA_C },
    ],
  };
  validateExportedBundleMetadata(exported, manifest, {
    summary,
    savedRecord: computed,
    sourceHash: MOCK_SHA_A,
    expectedCount: 2,
    inferenceChannel: 0,
    measurementChannel: 1,
  });

  // Leaked source path in export fails closed.
  const leakyExport = structuredClone(exported);
  leakyExport.source.path = "C:\\Users\\real\\secret.ome.tif";
  assert.throws(
    () => validateExportedBundleMetadata(leakyExport, manifest, {
      summary,
      savedRecord: computed,
      sourceHash: MOCK_SHA_A,
      expectedCount: 2,
      inferenceChannel: 0,
      measurementChannel: 1,
    }),
    /must not leak canonical host paths/,
  );

  // Manifest path traversal fails closed.
  const badManifest = {
    files: [
      ...manifest.files,
      { name: "..\\outside.txt", sha256: MOCK_SHA_E },
    ],
  };
  assert.throws(
    () => validateExportedBundleMetadata(exported, badManifest, {
      summary,
      savedRecord: computed,
      sourceHash: MOCK_SHA_A,
      expectedCount: 2,
      inferenceChannel: 0,
      measurementChannel: 1,
    }),
    /Export name/,
  );
});

test("parseSelectionSpec, parseDimensionsSpec, and buildNumericVerificationScript validate inputs cleanly", () => {
  assert.deepEqual(parseSelectionSpec("320,192,256,256"), {
    x: 320, y: 192, width: 256, height: 256, c: 0, z: 0, t: 0, level: 0,
  });
  assert.deepEqual(
    parseSelectionSpec(JSON.stringify({ x: 10, y: 20, width: 64, height: 64, c: 0, z: 2, t: 1, level: 0 })),
    { x: 10, y: 20, width: 64, height: 64, c: 0, z: 2, t: 1, level: 0 },
  );
  assert.throws(() => parseSelectionSpec({ x: 0, y: 0, width: 64, height: 64, z_stop: 2 }), /single Z plane/);
  assert.throws(() => parseSelectionSpec("0,0,0,64"), /integer >= 1/);

  assert.deepEqual(
    parseDimensionsSpec(JSON.stringify({ t: 1, c: 3, s: 1, z: 1, y: 624, x: 924 })),
    { t: 1, c: 3, s: 1, z: 1, y: 624, x: 924 },
  );

  const script = buildNumericVerificationScript();
  assert.match(script, /allow_pickle=False/);
  assert.match(script, /verify_raw_channel/);
  assert.match(script, /std_population/);
});

test("the Windows CUDA journey requires the exact GPU files, actual tile execution and device", () => {
  const windows_cuda = {
    cuda: "13.0", torch: "2.13.0+cu130", precision: "float32", cuda_tiles: 4,
    wheel_lock_sha256: "612a6213e05a5808f7ede74c33c4cd3490111d3da1245f8da0f9cd25b4b85fdd",
    runtime_files_sha256: "edb810e740b7b9a5e9a27634a3be82d446eb1bfdecafd496ac34c557724b4aa2",
    python_sha256: "0dfbe445df3da9f94456d4e91d8feda5af587fe3cfb748e4c9fb62544909d385",
    peak_allocated_bytes: 150, peak_reserved_bytes: 200, total_bytes: 250,
  };
  const cellpose = { requested_device: "cuda", resolved_device: "cuda", fallback_reason: null,
    use_bfloat16: false, windows_cuda };
  const runtime = { cellpose, torch_version: windows_cuda.torch, cuda_runtime: "13.0", python_version: "3.12.13" };
  verifyWindowsCudaReceipt({runtime});
  for (const change of [{cuda_tiles:0}, {torch:"2.13.0+cpu"}, {precision:"bfloat16"},
    {peak_reserved_bytes:300}, {wheel_lock_sha256:""}, {runtime_files_sha256:MOCK_SHA_A}, {python_sha256:MOCK_SHA_A}]) {
    assert.throws(() => verifyWindowsCudaReceipt({runtime:{...runtime, cellpose:{...cellpose,
      windows_cuda:{...windows_cuda,...change}}}}));
  }
  assert.throws(() => verifyWindowsCudaReceipt({runtime:{...runtime, cellpose:{...cellpose, resolved_device:"cpu"}}}));
});
