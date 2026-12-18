import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  DEFAULT_MODEL_ID,
  MICROSAM_BOX_XYXY,
  MICROSAM_SELECTION,
  MICROSAM_SOURCE_PINS,
  MICROSAM_VARIANTS,
  assertMicrosamScore,
  assertRowsMatch,
  buildMicrosamLaunchEnv,
  buildMicrosamTaskRequest,
  parseMicrosamArgs,
  resolveMicrosamAppLayout,
  resolveMicrosamCheckpointPath,
  resolveMicrosamVariant,
  runMicrosamNativeQa,
  validateMicrosamOutputRoot,
  validateMicrosamPreviewReceipt,
  validateMicrosamRecord,
} from "../../desktop/tests/microsam-native-run.qa.mjs";

function createMockWin32Fs(tree) {
  const normalized = new Map();
  for (const [rawPath, kind] of Object.entries(tree)) {
    const resolved = path.win32.resolve(rawPath);
    normalized.set(resolved.toLowerCase(), { rawPath: resolved, kind });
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

function makeReceipt(variant, overrides = {}) {
  return {
    model: variant.id,
    weights_sha256: variant.weightsSha256,
    bioimageio_artifact: variant.bioimageioArtifact,
    registry_xxh128: variant.registryXxh128,
    source_sha256: MICROSAM_SOURCE_PINS.rawSha256,
    mask_sha256: variant.maskSha256,
    foreground_pixels: variant.foregroundPixels,
    predicted_iou: variant.score,
    prompt: { kind: "box", frame: "zero-based native pixel centres", xyxy: [...MICROSAM_BOX_XYXY] },
    runtime: { device: "cpu", threads: 1, torch: "2.13.0", torchvision: "0.28.0", torch_git: "cf30153c4c131c8164ee7798e5022d810682e2cb" },
    ...overrides,
  };
}

function makeRow(variant, overrides = {}) {
  return {
    label: 1,
    voxel_count: variant.foregroundPixels,
    measure: variant.foregroundPixels,
    measure_kind: "area",
    measure_unit: "pixel^2",
    index_axes: "YX",
    centroid_index: [904.3, 482.2],
    centroid_world_xyz: [482.2, 904.3, 0.0],
    world_frame: "image",
    distance_unit: "pixel",
    bbox_start: [820, 414],
    bbox_stop_exclusive: [996, 556],
    principal_rms_radii: [41.2, 30.1, 0.0],
    touches_crop_border: false,
    nearest_centroid_distance: null,
    intensity: {
      "1: Channel 1": {
        sum: variant.intensitySum,
        mean: 740.0,
        min: 100.0,
        max: 4000.0,
        std_population: 250.0,
      },
    },
    ...overrides,
  };
}

test("importing microsam-native-run.qa.mjs does not execute or require playwright", () => {
  assert.equal(typeof runMicrosamNativeQa, "function");
  assert.equal(DEFAULT_MODEL_ID, "micro-sam-vit-b-lm");
});

test("resolveMicrosamVariant and parseMicrosamArgs cover Tiny/Base/Large and reject invalid inputs", () => {
  assert.equal(resolveMicrosamVariant("tiny").id, "micro-sam-vit-t-lm");
  assert.equal(resolveMicrosamVariant("vit_t").filename, "vit_t.pt");
  assert.equal(resolveMicrosamVariant("base").id, "micro-sam-vit-b-lm");
  assert.equal(resolveMicrosamVariant("vit_b").chooseTitle, "Choose µSAM checkpoint");
  assert.equal(resolveMicrosamVariant("large").id, "micro-sam-vit-l-lm");
  assert.equal(resolveMicrosamVariant("L").downloadButton, "Download checkpoint (1.25 GB)");
  assert.throws(() => resolveMicrosamVariant("vit_h"), /Unsupported µSAM model variant/);

  const legacy = parseMicrosamArgs([], {});
  assert.equal(legacy.variant.id, "micro-sam-vit-b-lm");
  assert.equal(legacy.fixturePreflight, false);

  const fromEnv = parseMicrosamArgs(["--fixture-preflight", "--cancel-first"], { LOCI_QA_MICROSAM_MODEL: "tiny" });
  assert.equal(fromEnv.variant.id, "micro-sam-vit-t-lm");
  assert.equal(fromEnv.fixturePreflight, true);
  assert.equal(fromEnv.cancelFirst, true);

  const fromCli = parseMicrosamArgs(["--model=large", "--require-npy"], { LOCI_QA_MICROSAM_MODEL: "micro-sam-vit-l-lm" });
  assert.equal(fromCli.variant.id, "micro-sam-vit-l-lm");
  assert.equal(fromCli.requireNpy, true);

  assert.throws(() => parseMicrosamArgs(["--model", "tiny"], { LOCI_QA_MICROSAM_MODEL: "large" }), /disagrees/);
  assert.throws(() => parseMicrosamArgs(["--bogus"]), /Unknown µSAM QA argument/);
});

test("resolveMicrosamAppLayout handles macOS bundle, Windows unpacked/Squirrel install, and rejects invalid layouts", async (t) => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), "loci-microsam-layout-"));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const macApp = path.join(tmp, "Loci.app");
  await mkdir(path.join(macApp, "Contents", "MacOS"), { recursive: true });
  await mkdir(path.join(macApp, "Contents", "Resources", "loci-engine"), { recursive: true });
  await writeFile(path.join(macApp, "Contents", "MacOS", "Loci"), "bin");
  await writeFile(path.join(macApp, "Contents", "Resources", "loci-engine", "loci-engine"), "worker");
  await writeFile(path.join(macApp, "Contents", "Resources", "app.asar"), "asar");

  const macLayout = await resolveMicrosamAppLayout(macApp, { platform: "darwin", arch: "arm64", pathApi: path });
  assert.equal(macLayout.layoutKind, "macos-bundle");
  assert.equal(macLayout.worker, path.join(macApp, "Contents", "Resources", "loci-engine", "loci-engine"));

  const badMac = path.join(tmp, "Bad.app");
  await mkdir(path.join(badMac, "Contents", "MacOS"), { recursive: true });
  await mkdir(path.join(badMac, "Contents", "Resources", "loci-engine"), { recursive: true });
  await writeFile(path.join(badMac, "Contents", "MacOS", "Loci"), "bin");
  await writeFile(path.join(badMac, "Contents", "Resources", "app.asar"), "asar");
  await symlink(
    process.platform === "win32" ? macApp : path.join(macApp, "Contents", "Resources", "loci-engine", "loci-engine"),
    path.join(badMac, "Contents", "Resources", "loci-engine", "loci-engine"),
    process.platform === "win32" ? "junction" : "file",
  );
  await assert.rejects(resolveMicrosamAppLayout(badMac, { platform: "darwin", arch: "arm64", pathApi: path }), /must not be a symlink/);

  const unpackedFs = createMockWin32Fs({
    "C:\\Loci\\Loci-win32-x64": "dir",
    "C:\\Loci\\Loci-win32-x64\\Loci.exe": "file",
    "C:\\Loci\\Loci-win32-x64\\resources": "dir",
    "C:\\Loci\\Loci-win32-x64\\resources\\app.asar": "file",
    "C:\\Loci\\Loci-win32-x64\\resources\\loci-engine": "dir",
    "C:\\Loci\\Loci-win32-x64\\resources\\loci-engine\\loci-engine.exe": "file",
  });
  const unpacked = await resolveMicrosamAppLayout("C:\\Loci\\Loci-win32-x64", {
    platform: "win32", arch: "x64", fsApi: unpackedFs,
  });
  assert.equal(unpacked.layoutKind, "windows-unpacked-dir");
  assert.equal(unpacked.executable, "C:\\Loci\\Loci-win32-x64\\Loci.exe");
  assert.equal(unpacked.worker, "C:\\Loci\\Loci-win32-x64\\resources\\loci-engine\\loci-engine.exe");

  const squirrelFs = createMockWin32Fs({
    "C:\\Users\\qa\\AppData\\Local\\Loci": "dir",
    "C:\\Users\\qa\\AppData\\Local\\Loci\\app-0.2.116": "dir",
    "C:\\Users\\qa\\AppData\\Local\\Loci\\app-0.2.116\\Loci.exe": "file",
    "C:\\Users\\qa\\AppData\\Local\\Loci\\app-0.2.116\\resources": "dir",
    "C:\\Users\\qa\\AppData\\Local\\Loci\\app-0.2.116\\resources\\app.asar": "file",
    "C:\\Users\\qa\\AppData\\Local\\Loci\\app-0.2.116\\resources\\loci-engine": "dir",
    "C:\\Users\\qa\\AppData\\Local\\Loci\\app-0.2.116\\resources\\loci-engine\\loci-engine.exe": "file",
  });
  const installed = await resolveMicrosamAppLayout("C:\\Users\\qa\\AppData\\Local\\Loci", {
    platform: "win32", arch: "x64", fsApi: squirrelFs,
  });
  assert.equal(installed.layoutKind, "windows-squirrel-install");
  assert.equal(installed.appPath, "C:\\Users\\qa\\AppData\\Local\\Loci\\app-0.2.116");
  assert.equal(installed.installRoot, "C:\\Users\\qa\\AppData\\Local\\Loci");

  const ambiguousFs = createMockWin32Fs({
    "C:\\Users\\qa\\AppData\\Local\\Loci": "dir",
    "C:\\Users\\qa\\AppData\\Local\\Loci\\app-0.2.115": "dir",
    "C:\\Users\\qa\\AppData\\Local\\Loci\\app-0.2.116": "dir",
  });
  await assert.rejects(
    resolveMicrosamAppLayout("C:\\Users\\qa\\AppData\\Local\\Loci", { platform: "win32", arch: "x64", fsApi: ambiguousFs }),
    /Ambiguous Windows installation root/,
  );
  await assert.rejects(
    resolveMicrosamAppLayout("C:\\Loci\\Loci-win32-x64", { platform: "win32", arch: "arm64", fsApi: unpackedFs }),
    /Windows x64/,
  );
});

test("validateMicrosamOutputRoot enforces Windows outside-checkout isolation and macOS .loci/evidence compatibility", () => {
  const winOpts = {
    platform: "win32",
    projectRoot: "C:\\Work\\Loci",
    appRoot: "C:\\Users\\qa\\AppData\\Local\\Loci\\app-0.2.116",
    installRoot: "C:\\Users\\qa\\AppData\\Local\\Loci",
    referenceRoot: "C:\\Loci-QA\\weights",
  };
  assert.equal(validateMicrosamOutputRoot("C:\\Loci-QA\\runs\\vit-b-01", winOpts), "C:\\Loci-QA\\runs\\vit-b-01");
  assert.throws(() => validateMicrosamOutputRoot("c:\\work\\loci\\.loci\\evidence\\run-1", winOpts), /strictly outside/);
  assert.throws(() => validateMicrosamOutputRoot("C:\\Loci-QA\\weights\\run-1", winOpts), /outside reference root/);
  assert.throws(() => validateMicrosamOutputRoot("C:\\Users\\qa\\AppData\\Local\\Loci\\run-1", winOpts), /outside installed app root/);

  const macOpts = {
    platform: "darwin",
    projectRoot: "/repo/Loci",
    appRoot: "/apps/Loci.app",
    referenceRoot: "/refs/microsam",
  };
  assert.equal(validateMicrosamOutputRoot("/repo/Loci/.loci/evidence/run-1", macOpts), "/repo/Loci/.loci/evidence/run-1");
  assert.throws(() => validateMicrosamOutputRoot("/repo/Loci/desktop/out", macOpts), /outside the repository checkout/);
});

test("resolveMicrosamCheckpointPath supports flat, repository-nested, and explicit checkpoint paths", async () => {
  const winFs = createMockWin32Fs({
    "C:\\Loci-QA\\refs": "dir",
    "C:\\Loci-QA\\refs\\vit_b.pt": "file",
    "C:\\Loci-QA\\refs\\faithful-chicken": "dir",
    "C:\\Loci-QA\\refs\\faithful-chicken\\vit_t.pt": "file",
    "C:\\Loci-QA\\refs\\idealistic-rat": "dir",
    "C:\\Loci-QA\\refs\\idealistic-rat\\vit_l.pt": "symlink",
  });
  assert.equal(
    await resolveMicrosamCheckpointPath({
      variant: MICROSAM_VARIANTS["micro-sam-vit-b-lm"],
      referenceDir: "C:\\Loci-QA\\refs",
      platform: "win32",
      fsApi: winFs,
    }),
    "C:\\Loci-QA\\refs\\vit_b.pt",
  );
  assert.equal(
    await resolveMicrosamCheckpointPath({
      variant: MICROSAM_VARIANTS["micro-sam-vit-t-lm"],
      referenceDir: "C:\\Loci-QA\\refs",
      platform: "win32",
      fsApi: winFs,
    }),
    "C:\\Loci-QA\\refs\\faithful-chicken\\vit_t.pt",
  );
  await assert.rejects(
    resolveMicrosamCheckpointPath({
      variant: MICROSAM_VARIANTS["micro-sam-vit-l-lm"],
      referenceDir: "C:\\Loci-QA\\refs",
      platform: "win32",
      fsApi: winFs,
    }),
    /Missing official idealistic-rat v3 checkpoint vit_l\.pt/,
  );
  await assert.rejects(
    resolveMicrosamCheckpointPath({
      variant: MICROSAM_VARIANTS["micro-sam-vit-t-lm"],
      checkpointPath: "C:\\Loci-QA\\refs\\vit_b.pt",
      platform: "win32",
      fsApi: winFs,
    }),
    /must be named vit_t\.pt/,
  );
});

test("buildMicrosamLaunchEnv isolates Windows profile, strips leaked env vars, and sets offline guards", () => {
  const env = buildMicrosamLaunchEnv(
    {
      SystemRoot: "C:\\Windows",
      PATH: "C:\\Python312;C:\\Tools",
      pythonpath: "C:\\bad\\site-packages",
      VIRTUAL_ENV: "C:\\Work\\Loci\\engine\\.venv",
      ELECTRON_RUN_AS_NODE: "1",
      HTTP_PROXY: "http://127.0.0.1:9999",
      HF_TOKEN: "secret",
    },
    "C:\\Loci-QA\\run-01\\cold-profile",
    { platform: "win32", download: false },
  );
  assert.equal(env.LOCI_MODEL_HOME, "C:\\Loci-QA\\run-01\\cold-profile\\user-data\\models");
  assert.equal(env.APPDATA, "C:\\Loci-QA\\run-01\\cold-profile\\appdata-roaming");
  assert.equal(env.LOCALAPPDATA, "C:\\Loci-QA\\run-01\\cold-profile\\appdata-local");
  assert.equal(env.HOMEDRIVE, "C:");
  assert.equal(env.HOMEPATH, "\\Loci-QA\\run-01\\cold-profile\\home");
  assert.equal(env.PATH, "C:\\Windows\\System32;C:\\Windows;C:\\Windows\\System32\\Wbem");
  assert.equal(env.HF_HUB_OFFLINE, "1");
  assert.equal(env.TRANSFORMERS_OFFLINE, "1");
  assert.equal(env.ORT_DISABLE_TELEMETRY, "1");
  assert.equal(env.LOCI_QA_SKIP_SETUP, "1");
  assert.equal(env.PYTHONPATH, undefined);
  assert.equal(env.pythonpath, undefined);
  assert.equal(env.VIRTUAL_ENV, undefined);
  assert.equal(env.ELECTRON_RUN_AS_NODE, undefined);
  assert.equal(env.HTTP_PROXY, undefined);
  assert.equal(env.HF_TOKEN, undefined);
});

test("task requests, variant pins, score tolerances, and record validation fail closed on mismatches", () => {
  const sourceId = "a".repeat(32);
  const baseReq = buildMicrosamTaskRequest({
    sourceId, sourceSha: MICROSAM_SOURCE_PINS.pngSha256, variant: MICROSAM_VARIANTS["micro-sam-vit-b-lm"],
  });
  assert.equal("model_id" in baseReq, false);

  const tinyReq = buildMicrosamTaskRequest({
    sourceId, sourceSha: MICROSAM_SOURCE_PINS.pngSha256, variant: MICROSAM_VARIANTS["micro-sam-vit-t-lm"],
  });
  assert.equal(tinyReq.model_id, "micro-sam-vit-t-lm");

  // Tiny accepts its documented 1-ULP float32 pair; Base/Large require exact match.
  const tiny = MICROSAM_VARIANTS["micro-sam-vit-t-lm"];
  const base = MICROSAM_VARIANTS["micro-sam-vit-b-lm"];
  assertMicrosamScore(0.925055742263794, tiny);
  assertMicrosamScore(0.9250558018684387, tiny);
  assert.throws(() => assertMicrosamScore(0.9250559, tiny), /predicted_iou mismatch/);
  assert.throws(() => assertMicrosamScore(base.score + 2 ** -24, base), /predicted_iou mismatch/);

  for (const variant of Object.values(MICROSAM_VARIANTS)) {
    const receipt = makeReceipt(variant);
    const oracle = {
      raw_sha256: MICROSAM_SOURCE_PINS.rawSha256,
      mask_sha256: variant.maskSha256,
      score: variant.score,
      row: null,
    };
    validateMicrosamPreviewReceipt(receipt, variant, oracle, "darwin");
    const windows = makeReceipt(variant, {
      predicted_iou: variant.windowsScore,
      runtime: { ...receipt.runtime, torch: "2.13.0+cpu", torchvision: "0.28.0+cpu" },
    });
    validateMicrosamPreviewReceipt(windows, variant, oracle, "win32");
    assert.throws(() => validateMicrosamPreviewReceipt(receipt, variant, oracle, "win32"));
    assert.throws(() => validateMicrosamPreviewReceipt(windows, variant, oracle, "darwin"));
    for (const score of [variant.score, variant.windowsScore + 2 ** -24]) {
      assert.throws(() => validateMicrosamPreviewReceipt(
        { ...windows, predicted_iou: score }, variant, oracle, "win32",
      ), /predicted_iou mismatch/);
    }
    const row = makeRow(variant);
    const result = {
      id: "b".repeat(32),
      revision_hash: "c".repeat(64),
      source_id: sourceId,
      source_sha256: MICROSAM_SOURCE_PINS.pngSha256,
      schema: "loci.research-result/v1",
      kind: "microsam-box-2d",
      object_count: 1,
      selection: { ...MICROSAM_SELECTION },
      microsam: receipt,
      arrays: {
        labels: { shape: [1020, 1360], dtype: "uint32", sha256: "d".repeat(64) },
        image: { shape: [1020, 1360], dtype: "uint16", sha256: "e".repeat(64) },
      },
    };
    const record = {
      result: { revision_hash: result.revision_hash },
      provenance: {
        series: 0,
        selection: { ...MICROSAM_SELECTION },
        measurement_channels: [0],
        measurement_basis: "raw-selected-channel-values-on-result-grid",
        box_xyxy: [...MICROSAM_BOX_XYXY],
        microsam: receipt,
      },
      total_rows: 1,
      measurements: [row],
    };
    const verified = validateMicrosamRecord(record, result, sourceId, variant, oracle, MICROSAM_SOURCE_PINS.pngSha256, "darwin");
    assert.equal(verified.row.voxel_count, variant.foregroundPixels);
    assertRowsMatch(verified.row, makeRow(variant));
    assert.throws(() => assertRowsMatch(verified.row, makeRow(variant, { voxel_count: variant.foregroundPixels + 1 })), /voxel_count/);
  }

  // Wrong variant receipt rejected.
  assert.throws(
    () => validateMicrosamPreviewReceipt(
      makeReceipt(MICROSAM_VARIANTS["micro-sam-vit-b-lm"]),
      MICROSAM_VARIANTS["micro-sam-vit-l-lm"],
      {
        raw_sha256: MICROSAM_SOURCE_PINS.rawSha256,
        mask_sha256: MICROSAM_VARIANTS["micro-sam-vit-l-lm"].maskSha256,
        score: MICROSAM_VARIANTS["micro-sam-vit-l-lm"].score,
      },
    ),
  );
});
