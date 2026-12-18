import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";

import {
  assertSupportedQaPlatform,
  isPathInside,
  prepareElectronLaunchEnv,
  preparePythonEnv,
  resolveDevPython,
  resolvePackagedAppLayout,
} from "../../scripts/packaged-qa-platform.mjs";

export const CELLPOSE_RUNTIME_VERSION = "4.2.1.1";
const SHA256_RE = /^[a-f0-9]{64}$/u;

export const CELLPOSE_PROFILE_PINS = Object.freeze({
  "cellpose-sam": Object.freeze({
    profileId: "cellpose-sam",
    artifactId: "cpsam",
    dialogLabel: "Cellpose-SAM website-compatible",
    sha256: "e1440429eb384f95afe32bcba6510f90d518eaedc917ede549bed6804004abe2",
    sizeBytes: 1_233_587_898,
  }),
  "cellpose-sam-v2": Object.freeze({
    profileId: "cellpose-sam-v2",
    artifactId: "cpsam_v2",
    dialogLabel: "Cellpose-SAM v2",
    sha256: "0f1cc3f7ecdd8a037a57c6c48d9d8921391be4cbce3fa9f13c3e3a2e1253c667",
    sizeBytes: 1_233_586_851,
  }),
});

export const HISTORICAL_MACOS_DEFAULTS = Object.freeze({
  profileId: "cellpose-sam",
  device: "cpu",
  sourceSha256: "2b086faa8e3b55202ea40604da32aec01aa7e99c7a7df861d03e773430730539",
  labelReferenceSha256: "9f2d248fe1ded0b1d7963692dcf87c0ffcd6aa94799d45f9746d7a8324e5adf2",
  objectCount: 46,
  dimensions: Object.freeze({ t: 1, c: 1, s: 1, z: 1, y: 256, x: 256 }),
  labelsShape: Object.freeze([256, 256]),
});

const SUPPORTED_DEVICES_BY_PLATFORM = Object.freeze({
  darwin: Object.freeze(["cpu", "mps"]),
  win32: Object.freeze(["cpu", "cuda"]),
});

const WORKFLOW_MODES = Object.freeze(["direct", "preview-adopt"]);

const STRIPPED_CREDENTIAL_ENV_KEYS = Object.freeze([
  "HF_TOKEN",
  "HUGGING_FACE_HUB_TOKEN",
  "HUGGINGFACE_HUB_TOKEN",
  "HF_HUB_TOKEN",
  "OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "GITHUB_TOKEN",
  "GH_TOKEN",
  "AWS_ACCESS_KEY_ID",
  "AWS_SECRET_ACCESS_KEY",
  "AWS_SESSION_TOKEN",
  "AWS_SHARED_CREDENTIALS_FILE",
  "AWS_CONFIG_FILE",
  "AZURE_CLIENT_SECRET",
  "GOOGLE_APPLICATION_CREDENTIALS",
  "SSH_AUTH_SOCK",
  "SSH_AGENT_PID",
  "GIT_ASKPASS",
  "SSH_ASKPASS",
  "NETRC",
  "NPM_TOKEN",
  "NODE_AUTH_TOKEN",
  "UV_PUBLISH_TOKEN",
  "PIP_INDEX_URL",
  "PIP_EXTRA_INDEX_URL",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
]);

const STRIPPED_FROZEN_RUNTIME_ENV_KEYS = Object.freeze([
  "PYTHONHOME",
  "PYTHONPATH",
  "PYTHONSTARTUP",
  "PYTHONUSERBASE",
  "PYTHONEXECUTABLE",
  "PYTHONWARNINGS",
  "VIRTUAL_ENV",
  "CONDA_PREFIX",
  "CONDA_DEFAULT_ENV",
  "UV_PROJECT_ENVIRONMENT",
  "UV_PYTHON",
  "LOCI_QA_DEV",
  "LOCI_QA_APP",
  "LOCI_RUNTIME_DIR",
  "LOCI_ENGINE_WORKER",
  "ELECTRON_RUN_AS_NODE",
]);

function pathApiFor(platform, override) {
  if (override) return override;
  return platform === "win32" ? path.win32 : path.posix;
}

function assertSha256(value, label) {
  assert.ok(
    typeof value === "string" && SHA256_RE.test(value),
    `${label} must be a lowercase 64-character SHA-256 hex digest`,
  );
  return value;
}

function parseOptionalInt(raw, label, { min = 0 } = {}) {
  if (raw === undefined || raw === null || raw === "") return null;
  const text = String(raw).trim();
  assert.match(text, /^\d+$/u, `${label} must be an integer >= ${min}`);
  const parsed = Number(text);
  assert.ok(Number.isSafeInteger(parsed) && parsed >= min, `${label} must be an integer >= ${min}`);
  return parsed;
}

export function parseSelectionSpec(raw, label = "LOCI_QA_CELLPOSE_REGION") {
  if (raw === undefined || raw === null || raw === "") return null;
  let value = raw;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (trimmed.startsWith("{")) {
      value = JSON.parse(trimmed);
    } else {
      const parts = trimmed.split(",").map((part) => part.trim());
      assert.ok(
        parts.length === 4 || parts.length === 7,
        `${label} must be JSON or x,y,width,height[,c,z,t]`,
      );
      const numbers = parts.map((part, index) => parseOptionalInt(part, `${label}[${index}]`, { min: 0 }));
      value = {
        x: numbers[0],
        y: numbers[1],
        width: numbers[2],
        height: numbers[3],
        c: numbers[4] ?? 0,
        z: numbers[5] ?? 0,
        t: numbers[6] ?? 0,
        level: 0,
      };
    }
  }
  assert.ok(value && typeof value === "object" && !Array.isArray(value), `${label} must be an object`);
  const x = parseOptionalInt(value.x, `${label}.x`, { min: 0 });
  const y = parseOptionalInt(value.y, `${label}.y`, { min: 0 });
  const width = parseOptionalInt(value.width, `${label}.width`, { min: 1 });
  const height = parseOptionalInt(value.height, `${label}.height`, { min: 1 });
  const c = parseOptionalInt(value.c ?? 0, `${label}.c`, { min: 0 });
  const z = parseOptionalInt(value.z ?? 0, `${label}.z`, { min: 0 });
  const t = parseOptionalInt(value.t ?? 0, `${label}.t`, { min: 0 });
  const level = parseOptionalInt(value.level ?? 0, `${label}.level`, { min: 0 });
  assert.equal(level, 0, `${label}.level must be 0 for native Cellpose inference`);
  assert.equal(value.z_stop, undefined, `${label} must select a single Z plane without z_stop`);
  return { x, y, width, height, c, z, t, level: 0 };
}

export function parseDimensionsSpec(raw, label = "LOCI_QA_EXPECTED_DIMENSIONS") {
  if (raw === undefined || raw === null || raw === "") return null;
  const value = typeof raw === "string" ? JSON.parse(raw) : raw;
  assert.ok(value && typeof value === "object" && !Array.isArray(value), `${label} must be an object`);
  const result = {};
  for (const axis of ["t", "c", "s", "z", "y", "x"]) {
    result[axis] = parseOptionalInt(value[axis], `${label}.${axis}`, { min: 1 });
  }
  return result;
}

export function resolveCellposePin(profileId) {
  assert.ok(
    typeof profileId === "string" && Object.hasOwn(CELLPOSE_PROFILE_PINS, profileId),
    `Unsupported Cellpose profile: ${String(profileId)}. Expected one of: ${Object.keys(CELLPOSE_PROFILE_PINS).join(", ")}`,
  );
  return CELLPOSE_PROFILE_PINS[profileId];
}

async function statPlain(fsApi, targetPath, expectedKind, label) {
  let entry;
  try {
    entry = await fsApi.lstat(targetPath);
  } catch (error) {
    throw new Error(`${label} is missing or inaccessible: ${targetPath} (${error.message})`);
  }
  if (typeof entry.isSymbolicLink === "function" && entry.isSymbolicLink()) {
    throw new Error(`${label} must not be a symlink or reparse point: ${targetPath}`);
  }
  if (expectedKind === "file" && !entry.isFile()) {
    throw new Error(`${label} must be a regular file: ${targetPath}`);
  }
  if (expectedKind === "directory" && !entry.isDirectory()) {
    throw new Error(`${label} must be a directory: ${targetPath}`);
  }
  return entry;
}

async function isRegularFile(fsApi, targetPath) {
  try {
    const entry = await fsApi.lstat(targetPath);
    if (typeof entry.isSymbolicLink === "function" && entry.isSymbolicLink()) return false;
    return entry.isFile();
  } catch {
    return false;
  }
}

export async function resolveInstalledAppLayout(appPath, options = {}) {
  const target = assertSupportedQaPlatform({
    platform: options.platform,
    arch: options.arch,
    label: options.label ?? "Cellpose packaged QA",
  });
  const pathApi = pathApiFor(target.platform, options.pathApi);
  const fsApi = options.fsApi ?? fs;

  assert.ok(
    typeof appPath === "string" && pathApi.isAbsolute(appPath),
    "LOCI_PACKAGED_APP must be an explicit absolute path",
  );
  const resolvedInput = pathApi.resolve(appPath);
  await statPlain(fsApi, resolvedInput, "directory", "Packaged application root");

  if (target.platform === "darwin") {
    const layout = resolvePackagedAppLayout(resolvedInput, {
      platform: target.platform,
      arch: target.arch,
      pathApi,
      label: options.label ?? "Cellpose packaged QA",
    });
    await Promise.all([
      statPlain(fsApi, layout.executable, "file", "Packaged macOS executable"),
      statPlain(fsApi, layout.worker, "file", "Packaged macOS bundled worker"),
      statPlain(fsApi, layout.asar, "file", "Packaged macOS app.asar"),
    ]);
    return {
      ...layout,
      installRoot: layout.appPath,
      layoutKind: "macos-bundle",
    };
  }

  // Windows x64 supports either a direct unpacked/version directory (Loci-win32-x64 or app-0.2.x)
  // or a Squirrel per-user install root containing Update.exe and exactly one app-* version dir.
  const direct = resolvePackagedAppLayout(resolvedInput, {
    platform: target.platform,
    arch: target.arch,
    pathApi,
    label: options.label ?? "Cellpose packaged QA",
  });
  const directHasPayload = (
    await Promise.all([
      isRegularFile(fsApi, direct.executable),
      isRegularFile(fsApi, direct.worker),
      isRegularFile(fsApi, direct.asar),
    ])
  ).every(Boolean);

  if (directHasPayload) {
    return {
      ...direct,
      installRoot: direct.appPath,
      layoutKind: /^app-/iu.test(pathApi.basename(direct.appPath))
        ? "windows-version-dir"
        : "windows-unpacked-dir",
    };
  }

  const entries = await fsApi.readdir(resolvedInput, { withFileTypes: true });
  const versionDirs = [];
  for (const entry of entries) {
    if (!/^app-/iu.test(entry.name)) continue;
    const candidate = pathApi.join(resolvedInput, entry.name);
    const stat = await fsApi.lstat(candidate);
    if (typeof stat.isSymbolicLink === "function" && stat.isSymbolicLink()) {
      throw new Error(`Installed Windows version directory must not be a symlink: ${candidate}`);
    }
    if (stat.isDirectory()) versionDirs.push(candidate);
  }

  if (versionDirs.length === 1) {
    const versionLayout = resolvePackagedAppLayout(versionDirs[0], {
      platform: target.platform,
      arch: target.arch,
      pathApi,
      label: options.label ?? "Cellpose packaged QA",
    });
    await Promise.all([
      statPlain(fsApi, versionLayout.executable, "file", "Installed Windows executable"),
      statPlain(fsApi, versionLayout.worker, "file", "Installed Windows bundled worker"),
      statPlain(fsApi, versionLayout.asar, "file", "Installed Windows app.asar"),
    ]);
    return {
      ...versionLayout,
      installRoot: resolvedInput,
      layoutKind: "windows-squirrel-install",
    };
  }

  if (versionDirs.length > 1) {
    throw new Error(
      `Ambiguous Windows installation root (${versionDirs.length} app-* directories in ${resolvedInput}). Pass the exact app-* version directory in LOCI_PACKAGED_APP.`,
    );
  }

  throw new Error(
    `Windows packaged app payload missing in ${resolvedInput} (expected Loci.exe, resources\\app.asar, and resources\\loci-engine\\loci-engine.exe, or a single app-* version directory).`,
  );
}

export function validateIsolatedOutputRoot(outputRoot, {
  projectRoot,
  appRoot,
  installRoot = appRoot,
  platform = process.platform,
  pathApi = pathApiFor(platform),
  allowMacIgnoredEvidence = platform === "darwin",
} = {}) {
  assert.ok(
    typeof outputRoot === "string" && pathApi.isAbsolute(outputRoot),
    "LOCI_QA_OUTPUT_ROOT must be an explicit absolute path",
  );
  const resolvedOutput = pathApi.resolve(outputRoot);
  const resolvedRepo = pathApi.resolve(projectRoot);
  const resolvedApp = pathApi.resolve(appRoot);
  const resolvedInstall = pathApi.resolve(installRoot);
  const opts = { platform, pathApi };

  for (const [label, boundary] of [
    ["packaged app", resolvedApp],
    ["installed app root", resolvedInstall],
  ]) {
    assert.equal(
      isPathInside(boundary, resolvedOutput, opts),
      false,
      `LOCI_QA_OUTPUT_ROOT must be outside the ${label}`,
    );
    assert.equal(
      isPathInside(resolvedOutput, boundary, opts),
      false,
      `LOCI_QA_OUTPUT_ROOT must not enclose the ${label}`,
    );
  }

  assert.equal(
    isPathInside(resolvedOutput, resolvedRepo, opts),
    false,
    "LOCI_QA_OUTPUT_ROOT must not enclose the repository checkout",
  );

  if (isPathInside(resolvedRepo, resolvedOutput, opts)) {
    const macEvidenceRoot = pathApi.join(resolvedRepo, ".loci", "evidence");
    const insideMacEvidence = allowMacIgnoredEvidence &&
      platform === "darwin" &&
      isPathInside(macEvidenceRoot, resolvedOutput, opts) &&
      resolvedOutput !== macEvidenceRoot;
    assert.ok(
      insideMacEvidence,
      platform === "win32"
        ? "LOCI_QA_OUTPUT_ROOT must be strictly outside the repository checkout and installed app on Windows"
        : "LOCI_QA_OUTPUT_ROOT must be outside the repository checkout (or a fresh subdirectory inside ignored .loci/evidence on macOS)",
    );
  }

  return resolvedOutput;
}

export function planIsolatedQaDirectories(outputRoot, options = {}) {
  const platform = options.platform ?? process.platform;
  const pathApi = pathApiFor(platform, options.pathApi);
  const output = pathApi.resolve(outputRoot);
  const userData = pathApi.join(output, "user-data");
  const coldUserData = pathApi.join(output, "cold-user-data");
  const dirs = {
    output,
    home: pathApi.join(output, "home"),
    temp: pathApi.join(output, "temp"),
    cache: pathApi.join(output, "cache"),
    config: pathApi.join(output, "config"),
    xdgData: pathApi.join(output, "xdg-data"),
    xdgState: pathApi.join(output, "xdg-state"),
    appData: pathApi.join(output, "appdata-roaming"),
    localAppData: pathApi.join(output, "appdata-local"),
    userData,
    modelHome: pathApi.join(userData, "models"),
    coldUserData,
    coldModelHome: pathApi.join(coldUserData, "models"),
    project: pathApi.join(output, "cellpose-qualification.loci-study"),
    exportDirectory: pathApi.join(output, "export"),
  };
  for (const [key, value] of Object.entries(dirs)) {
    assert.ok(
      isPathInside(output, value, { platform, pathApi }),
      `Isolated QA directory ${key} escapes output root`,
    );
  }
  return dirs;
}

function stripEnvKeys(env, keys, platform) {
  if (platform !== "win32") {
    for (const key of keys) {
      delete env[key];
      delete env[key.toLowerCase()];
    }
    return;
  }
  const blocked = new Set(keys.map((key) => key.toLowerCase()));
  for (const existing of Object.keys(env)) {
    if (blocked.has(existing.toLowerCase())) {
      delete env[existing];
    }
  }
}

function readCaseInsensitiveEnv(env, targetKey) {
  const needle = targetKey.toLowerCase();
  for (const [key, value] of Object.entries(env)) {
    if (key.toLowerCase() === needle && value) return value;
  }
  return null;
}

function setNormalizedEnv(env, key, value, platform) {
  if (platform === "win32") {
    const needle = key.toLowerCase();
    for (const existing of Object.keys(env)) {
      if (existing.toLowerCase() === needle && existing !== key) {
        delete env[existing];
      }
    }
  }
  env[key] = value;
}

export function buildIsolatedQaEnv(baseEnv, dirs, options = {}) {
  const platform = options.platform ?? process.platform;
  const pathApi = pathApiFor(platform, options.pathApi);
  const target = options.target ?? "electron";
  const profile = options.profile ?? "active";
  assert.ok(["electron", "worker", "reference-python"].includes(target), `Unknown env target: ${target}`);
  assert.ok(["active", "cold"].includes(profile), `Unknown QA profile: ${profile}`);

  const activeModelHome = profile === "cold" ? dirs.coldModelHome : dirs.modelHome;
  const env = target === "reference-python"
    ? preparePythonEnv(baseEnv)
    : prepareElectronLaunchEnv(preparePythonEnv(baseEnv));

  stripEnvKeys(env, STRIPPED_CREDENTIAL_ENV_KEYS, platform);
  if (target !== "reference-python") {
    stripEnvKeys(env, STRIPPED_FROZEN_RUNTIME_ENV_KEYS, platform);
  }

  // Isolate temp, caches, model homes, and offline guards across every subprocess.
  setNormalizedEnv(env, "TEMP", dirs.temp, platform);
  setNormalizedEnv(env, "TMP", dirs.temp, platform);
  setNormalizedEnv(env, "TMPDIR", dirs.temp, platform);
  setNormalizedEnv(env, "XDG_CACHE_HOME", dirs.cache, platform);
  setNormalizedEnv(env, "XDG_CONFIG_HOME", dirs.config, platform);
  setNormalizedEnv(env, "XDG_DATA_HOME", dirs.xdgData, platform);
  setNormalizedEnv(env, "XDG_STATE_HOME", dirs.xdgState, platform);
  setNormalizedEnv(env, "LOCI_MODEL_HOME", activeModelHome, platform);
  setNormalizedEnv(env, "CELLPOSE_LOCAL_MODELS_PATH", activeModelHome, platform);
  setNormalizedEnv(env, "HF_HOME", pathApi.join(dirs.cache, "hf"), platform);
  setNormalizedEnv(env, "HUGGINGFACE_HUB_CACHE", pathApi.join(dirs.cache, "hf", "hub"), platform);
  setNormalizedEnv(env, "TORCH_HOME", pathApi.join(dirs.cache, "torch"), platform);
  setNormalizedEnv(env, "TIMM_CACHE_DIR", pathApi.join(dirs.cache, "timm"), platform);
  setNormalizedEnv(env, "HF_HUB_OFFLINE", "1", platform);
  setNormalizedEnv(env, "TRANSFORMERS_OFFLINE", "1", platform);
  setNormalizedEnv(env, "ORT_DISABLE_TELEMETRY", "1", platform);
  setNormalizedEnv(env, "DO_NOT_TRACK", "1", platform);

  // Isolate OS user profile paths so credentials, caches, and user settings never leak.
  setNormalizedEnv(env, "HOME", dirs.home, platform);
  if (platform === "win32") {
    setNormalizedEnv(env, "USERPROFILE", dirs.home, platform);
    setNormalizedEnv(env, "APPDATA", dirs.appData, platform);
    setNormalizedEnv(env, "LOCALAPPDATA", dirs.localAppData, platform);
    if (/^[A-Za-z]:/u.test(dirs.home)) {
      setNormalizedEnv(env, "HOMEDRIVE", dirs.home.slice(0, 2), platform);
      setNormalizedEnv(env, "HOMEPATH", dirs.home.slice(2), platform);
    } else {
      stripEnvKeys(env, ["HOMEDRIVE", "HOMEPATH"], platform);
    }
    if (target !== "reference-python") {
      const systemRoot = readCaseInsensitiveEnv(baseEnv, "SystemRoot") ?? "C:\\Windows";
      const systemPath = [
        pathApi.join(systemRoot, "System32"),
        systemRoot,
        pathApi.join(systemRoot, "System32", "Wbem"),
      ].join(";");
      setNormalizedEnv(env, "PATH", systemPath, platform);
    }
  }

  if (target === "electron") {
    const skipSetup = baseEnv.LOCI_QA_SKIP_SETUP ?? "1";
    setNormalizedEnv(env, "LOCI_QA_SKIP_SETUP", skipSetup, platform);
  }

  return env;
}

export function resolveCellposeQaConfig({
  env = process.env,
  projectRoot,
  platform = process.platform,
  arch = process.arch,
  pathApi = pathApiFor(platform),
  publicationReceipt = null,
} = {}) {
  const target = assertSupportedQaPlatform({
    platform,
    arch,
    label: "The packaged Cellpose GUI journey",
  });
  assert.ok(projectRoot && pathApi.isAbsolute(projectRoot), "projectRoot must be an explicit absolute path");

  if (publicationReceipt) {
    assert.equal(publicationReceipt.status, "passed", "Publication receipt must have status 'passed'");
  }
  const publicationCase = publicationReceipt?.cases?.find((item) => item.name === "cellpose") ?? null;

  const receiptProfile = publicationReceipt?.cellpose_request?.profile_id ?? null;
  const envProfile = env.LOCI_QA_CELLPOSE_PROFILE || env.LOCI_QA_EXPECTED_PROFILE || null;
  if (receiptProfile && envProfile) {
    assert.equal(
      envProfile,
      receiptProfile,
      `Profile override (${envProfile}) disagrees with receipt profile (${receiptProfile})`,
    );
  }
  const expectedProfile = receiptProfile ?? envProfile ?? HISTORICAL_MACOS_DEFAULTS.profileId;
  const pin = resolveCellposePin(expectedProfile);

  if (publicationReceipt?.cellpose_checkpoint?.sha256) {
    assert.equal(
      publicationReceipt.cellpose_checkpoint.sha256,
      pin.sha256,
      `Receipt checkpoint SHA-256 disagrees with pinned ${pin.profileId} (${pin.artifactId}) digest`,
    );
  }

  const receiptDevice = publicationReceipt?.cellpose_request?.settings?.device ?? null;
  const envDevice = env.LOCI_QA_CELLPOSE_DEVICE || null;
  if (receiptDevice && envDevice) {
    assert.equal(
      envDevice,
      receiptDevice,
      `Device override (${envDevice}) disagrees with receipt device (${receiptDevice})`,
    );
  }
  const expectedDevice = receiptDevice ?? envDevice ?? HISTORICAL_MACOS_DEFAULTS.device;
  const allowedDevices = SUPPORTED_DEVICES_BY_PLATFORM[target.platform];
  assert.ok(
    allowedDevices.includes(expectedDevice),
    `Compute device '${expectedDevice}' is not supported for ${target.platform} packaged qualification (allowed: ${allowedDevices.join(", ")})`,
  );

  if (publicationCase?.requested_device !== undefined) {
    assert.equal(publicationCase.requested_device, expectedDevice);
  }
  if (publicationCase?.resolved_device !== undefined) {
    assert.equal(publicationCase.resolved_device, expectedDevice);
  }
  if (expectedDevice !== "cpu" && publicationReceipt) {
    assert.ok(
      publicationCase?.label_reference_path && publicationCase?.label_reference_sha256,
      `${expectedDevice.toUpperCase()} needs its own device-neutral reference; a CPU reference is not interchangeable`,
    );
    assert.equal(publicationCase.requested_device, expectedDevice);
    assert.equal(publicationCase.resolved_device, expectedDevice);
    assert.equal(publicationReceipt.cellpose_device?.requested_device, expectedDevice);
    assert.equal(publicationReceipt.cellpose_device?.resolved_device, expectedDevice);
    assert.equal(publicationReceipt.cellpose_device?.fallback_reason, null);
  }

  const requiredPath = (name) => {
    assert.ok(
      env[name] && pathApi.isAbsolute(env[name]),
      `${name} must be an explicit absolute path`,
    );
    return pathApi.resolve(env[name]);
  };

  const appBundle = requiredPath("LOCI_PACKAGED_APP");
  const source = requiredPath("LOCI_QA_IMAGE");
  const checkpoint = requiredPath("LOCI_QA_CELLPOSE_CHECKPOINT");
  const outputRoot = requiredPath("LOCI_QA_OUTPUT_ROOT");

  const selection = parseSelectionSpec(
    publicationReceipt?.cellpose_request?.selection ?? env.LOCI_QA_CELLPOSE_REGION,
  );
  const inferenceChannel = selection?.c ?? parseOptionalInt(env.LOCI_QA_INFERENCE_CHANNEL, "LOCI_QA_INFERENCE_CHANNEL", { min: 0 }) ?? 0;

  let measurementChannel = null;
  if (Array.isArray(publicationReceipt?.cellpose_request?.measurement_channels)) {
    const channels = publicationReceipt.cellpose_request.measurement_channels;
    assert.equal(channels.length, 1, "Cellpose receipt measurement_channels must specify exactly one raw channel");
    measurementChannel = parseOptionalInt(channels[0], "receipt.cellpose_request.measurement_channels[0]", { min: 0 });
  } else if (env.LOCI_QA_MEASUREMENT_CHANNEL !== undefined && env.LOCI_QA_MEASUREMENT_CHANNEL !== "") {
    measurementChannel = parseOptionalInt(env.LOCI_QA_MEASUREMENT_CHANNEL, "LOCI_QA_MEASUREMENT_CHANNEL", { min: 0 });
  }
  const hasSecondRawChannel = measurementChannel !== null && measurementChannel !== inferenceChannel;

  let workflowMode = env.LOCI_QA_CELLPOSE_WORKFLOW || null;
  if (!workflowMode) {
    if (env.LOCI_QA_CELLPOSE_PREVIEW === "1") {
      workflowMode = "preview-adopt";
    } else if (expectedDevice !== "cpu") {
      workflowMode = "direct";
    } else if (expectedProfile === "cellpose-sam-v2" || hasSecondRawChannel) {
      workflowMode = "preview-adopt";
    } else {
      workflowMode = "direct";
    }
  }
  assert.ok(
    WORKFLOW_MODES.includes(workflowMode),
    `LOCI_QA_CELLPOSE_WORKFLOW must be one of ${WORKFLOW_MODES.join(", ")} (got ${workflowMode})`,
  );
  if (workflowMode === "preview-adopt") {
    assert.equal(
      expectedDevice,
      "cpu",
      "Real UI Cellpose preview/adoption runs strictly on CPU; use LOCI_QA_CELLPOSE_WORKFLOW=direct for accelerator runs",
    );
  }

  const workingBytes = parseOptionalInt(
    publicationReceipt?.cellpose_request?.working_bytes ?? env.LOCI_QA_CELLPOSE_WORKING_BYTES,
    "LOCI_QA_CELLPOSE_WORKING_BYTES",
    { min: 1 },
  );
  const batchSize = parseOptionalInt(
    publicationReceipt?.cellpose_request?.settings?.batch_size ?? env.LOCI_QA_CELLPOSE_BATCH_SIZE,
    "LOCI_QA_CELLPOSE_BATCH_SIZE",
    { min: 1 },
  );

  const historicalMode = !publicationReceipt &&
    expectedProfile === HISTORICAL_MACOS_DEFAULTS.profileId &&
    expectedDevice === HISTORICAL_MACOS_DEFAULTS.device &&
    !selection &&
    measurementChannel === null &&
    !env.LOCI_QA_IMAGE_SHA256 &&
    !env.LOCI_QA_EXPECTED_COUNT &&
    !env.LOCI_QA_EXPECTED_LABELS_DIGEST &&
    !env.LOCI_QA_EXPECTED_DIMENSIONS;

  const expectedSourceSha256 = assertSha256(
    publicationReceipt?.source?.sha256 ??
      env.LOCI_QA_IMAGE_SHA256 ??
      (historicalMode ? HISTORICAL_MACOS_DEFAULTS.sourceSha256 : null),
    "Expected source SHA-256 (set LOCI_QA_IMAGE_SHA256 or LOCI_QA_LEARNED_RECEIPT)",
  );

  const expectedCount = parseOptionalInt(
    publicationCase?.object_count ??
      env.LOCI_QA_EXPECTED_COUNT ??
      (historicalMode ? HISTORICAL_MACOS_DEFAULTS.objectCount : null),
    "Expected object count (set LOCI_QA_EXPECTED_COUNT or LOCI_QA_LEARNED_RECEIPT)",
    { min: 1 },
  );
  assert.ok(expectedCount !== null, "Expected object count must be explicitly pinned");

  const referenceVariable = env.LOCI_QA_LABEL_REFERENCE
    ? "LOCI_QA_LABEL_REFERENCE"
    : env.LOCI_QA_CPU_REFERENCE
      ? "LOCI_QA_CPU_REFERENCE"
      : null;

  if (expectedDevice !== "cpu") {
    assert.equal(
      referenceVariable,
      "LOCI_QA_LABEL_REFERENCE",
      `${expectedDevice.toUpperCase()} requires explicit LOCI_QA_LABEL_REFERENCE; LOCI_QA_CPU_REFERENCE is not interchangeable`,
    );
  }

  const labelReference = referenceVariable ? requiredPath(referenceVariable) : null;
  const expectedLabelReferenceSha256 = labelReference
    ? assertSha256(
        publicationCase?.label_reference_sha256 ??
          publicationCase?.cpu_labels_sha256 ??
          env.LOCI_QA_LABEL_REFERENCE_SHA256 ??
          (historicalMode ? HISTORICAL_MACOS_DEFAULTS.labelReferenceSha256 : null),
        "Expected label reference SHA-256 (set LOCI_QA_LABEL_REFERENCE_SHA256 or LOCI_QA_LEARNED_RECEIPT)",
      )
    : null;

  const expectedLabelsDigest = (publicationCase?.labels_sha256 ?? env.LOCI_QA_EXPECTED_LABELS_DIGEST)
    ? assertSha256(
        publicationCase?.labels_sha256 ?? env.LOCI_QA_EXPECTED_LABELS_DIGEST,
        "LOCI_QA_EXPECTED_LABELS_DIGEST",
      )
    : null;

  assert.ok(
    Boolean(labelReference || expectedLabelsDigest),
    "Provide a pinned label oracle via LOCI_QA_LABEL_REFERENCE / LOCI_QA_CPU_REFERENCE or LOCI_QA_EXPECTED_LABELS_DIGEST",
  );

  const expectedDimensions = parseDimensionsSpec(
    publicationReceipt?.source?.dimensions ??
      env.LOCI_QA_EXPECTED_DIMENSIONS ??
      (historicalMode ? HISTORICAL_MACOS_DEFAULTS.dimensions : null),
  );

  const expectedLabelsShape = selection
    ? [selection.height, selection.width]
    : expectedDimensions
      ? [expectedDimensions.y, expectedDimensions.x]
      : null;

  const referencePython = env.LOCI_QA_REFERENCE_PYTHON
    ? env.LOCI_QA_REFERENCE_PYTHON
    : resolveDevPython(projectRoot, { platform: target.platform, env, pathApi });

  return {
    platform: target.platform,
    arch: target.arch,
    appBundle,
    source,
    checkpoint,
    outputRoot,
    expectedProfile,
    pin,
    expectedDevice,
    workflowMode,
    selection,
    inferenceChannel,
    measurementChannel,
    hasSecondRawChannel,
    workingBytes,
    batchSize,
    historicalMode,
    expectedSourceSha256,
    expectedCount,
    referenceVariable,
    labelReference,
    expectedLabelReferenceSha256,
    expectedLabelsDigest,
    expectedDimensions,
    expectedLabelsShape,
    referencePython,
    publicationReceiptPath: env.LOCI_QA_LEARNED_RECEIPT ?? null,
    requireColdOfflineReopen: true,
  };
}

export function validateBundledWorkerCellposeStatus(status, {
  pin,
  expectedDevice,
  modelHome,
  expectReady = false,
  platform = process.platform,
  pathApi = pathApiFor(platform),
}) {
  assert.ok(status && typeof status === "object", "Bundled worker cellpose_status returned an empty payload");
  assert.equal(status.profile_id, pin.profileId, "Bundled worker reported status for a different Cellpose profile");
  assert.equal(status.package?.required_version, CELLPOSE_RUNTIME_VERSION);
  assert.equal(
    status.package?.installed_version,
    CELLPOSE_RUNTIME_VERSION,
    `Bundled worker Cellpose version must be exact ${CELLPOSE_RUNTIME_VERSION}`,
  );
  assert.equal(status.package?.exact, true, "Bundled worker Cellpose package version is not exact");
  assert.equal(status.model?.artifact_id, pin.artifactId);
  assert.equal(status.model?.expected_sha256, pin.sha256);
  assert.equal(status.model?.expected_size_bytes, pin.sizeBytes);
  assert.equal(status.ready, expectReady, expectReady ? "Expected bundled worker model ready" : "Isolated model home unexpectedly started ready");
  assert.equal(status.model?.present, expectReady, expectReady ? "Expected imported checkpoint present" : "Isolated model home already contains a checkpoint");
  assert.equal(status.model?.verified, expectReady, expectReady ? "Expected imported checkpoint verified" : "Isolated model home already reports a verified checkpoint");
  assert.equal(
    status.devices?.[expectedDevice],
    true,
    `Bundled worker does not report requested compute device '${expectedDevice}' as available`,
  );
  assert.ok(
    typeof status.model?.managed_path === "string" &&
      isPathInside(modelHome, status.model.managed_path, { platform, pathApi }),
    `Bundled worker managed_path (${status.model?.managed_path}) escaped isolated model home (${modelHome})`,
  );
  return {
    profile_id: status.profile_id,
    package_version: status.package.installed_version,
    artifact_id: status.model.artifact_id,
    expected_sha256: status.model.expected_sha256,
    ready: status.ready,
    devices: {
      cpu: status.devices?.cpu ?? null,
      mps: status.devices?.mps ?? null,
      cuda: status.devices?.cuda ?? null,
    },
  };
}

export function verifyWindowsCudaReceipt(provenance) {
  const runtime = provenance.runtime;
  const detail = runtime.cellpose;
  const gpu = detail.windows_cuda;
  assert.equal(runtime.torch_version, "2.13.0+cu130");
  assert.equal(runtime.cuda_runtime, "13.0");
  assert.equal(runtime.python_version, "3.12.13");
  assert.equal(detail.use_bfloat16, false);
  assert.equal(detail.requested_device, "cuda");
  assert.equal(detail.resolved_device, "cuda");
  assert.equal(detail.fallback_reason, null);
  assert.equal(gpu.torch, runtime.torch_version);
  assert.equal(gpu.cuda, runtime.cuda_runtime);
  assert.equal(gpu.precision, "float32");
  assert.equal(gpu.wheel_lock_sha256, "612a6213e05a5808f7ede74c33c4cd3490111d3da1245f8da0f9cd25b4b85fdd");
  assert.equal(gpu.runtime_files_sha256, "edb810e740b7b9a5e9a27634a3be82d446eb1bfdecafd496ac34c557724b4aa2");
  assert.equal(gpu.python_sha256, "0dfbe445df3da9f94456d4e91d8feda5af587fe3cfb748e4c9fb62544909d385");
  assert.ok(Number.isSafeInteger(gpu.cuda_tiles) && gpu.cuda_tiles > 0);
  assert.ok(gpu.peak_allocated_bytes > 0 && gpu.peak_allocated_bytes <= gpu.peak_reserved_bytes &&
    gpu.peak_reserved_bytes <= gpu.total_bytes);
}

export function validateCellposeResultRecord(computed, {
  pin,
  expectedProfile,
  expectedDevice,
  sourceHash,
  expectedLabelsShape = null,
  workflowMode = "direct",
  inferenceChannel = 0,
  measurementChannel = null,
  expectedLabelsDigest = null,
  isRgb = false,
}) {
  assert.ok(computed?.provenance?.runtime?.cellpose, "Missing Cellpose runtime provenance");
  const runtime = computed.provenance.runtime.cellpose;
  assert.equal(runtime.package?.version, CELLPOSE_RUNTIME_VERSION);
  assert.equal(runtime.model?.sha256, pin.sha256);
  assert.equal(runtime.requested_device, expectedDevice);
  assert.equal(runtime.resolved_device, expectedDevice);
  assert.equal(runtime.fallback_reason, null);
  assert.equal(computed.provenance.profile?.id, expectedProfile);
  assert.equal(computed.result?.source_sha256, sourceHash);

  if (expectedLabelsShape) {
    assert.deepEqual(computed.result?.arrays?.labels?.shape, expectedLabelsShape);
  }

  const effectiveMeasurementChannel = measurementChannel ?? inferenceChannel;
  if (!isRgb) {
    assert.deepEqual(
      computed.provenance.measurement_channels,
      [effectiveMeasurementChannel],
      "Recorded measurement_channels did not match selected raw channel",
    );
  }

  if (workflowMode === "preview-adopt") {
    const previewProv = computed.provenance.cellpose_preview;
    assert.ok(previewProv && typeof previewProv === "object", "Adopted preview result must record provenance.cellpose_preview");
    assert.ok(typeof previewProv.id === "string" && previewProv.id.length > 0, "Missing preview id");
    assertSha256(previewProv.sha256, "provenance.cellpose_preview.sha256");
    assertSha256(previewProv.labels_sha256, "provenance.cellpose_preview.labels_sha256");
    assertSha256(previewProv.input_sha256, "provenance.cellpose_preview.input_sha256");
    assertSha256(previewProv.normalized_sha256, "provenance.cellpose_preview.normalized_sha256");
    assertSha256(previewProv.measurements_sha256, "provenance.cellpose_preview.measurements_sha256");
    assertSha256(previewProv.channel_metadata_sha256, "provenance.cellpose_preview.channel_metadata_sha256");
    if (!isRgb) {
      const channelKey = `source_channel_${effectiveMeasurementChannel}`;
      assertSha256(
        previewProv.raw_channel_sha256s?.[channelKey],
        `provenance.cellpose_preview.raw_channel_sha256s.${channelKey}`,
      );
    }
    if (expectedLabelsDigest) {
      assert.equal(
        previewProv.labels_sha256,
        expectedLabelsDigest,
        "Adopted preview label digest disagrees with pinned expected digest",
      );
    }
  }

  return runtime;
}

export function validateExportedBundleMetadata(exported, manifest, {
  summary,
  savedRecord,
  sourceHash,
  expectedCount,
  inferenceChannel = 0,
  measurementChannel = null,
  isRgb = false,
  pathApi = path,
}) {
  assert.equal(exported.review?.disposition, "reviewed");
  assert.equal(exported.result?.revision_hash, summary.revision_hash);
  const { measurements, ...exportedProvenance } = exported.result.provenance;
  assert.ok(Array.isArray(measurements), "Exported result.json must include measurements");
  assert.equal(measurements.length, expectedCount);
  assert.deepEqual(exportedProvenance, savedRecord.provenance);
  assert.equal(exported.source?.sha256, sourceHash);
  assert.equal("path" in exported.source, false, "Exported source metadata must not leak canonical host paths");

  if (!isRgb) {
    const effectiveMeasurementChannel = measurementChannel ?? inferenceChannel;
    const channelKey = `source_channel_${effectiveMeasurementChannel}`;
    assert.deepEqual(exportedProvenance.measurement_channels, [effectiveMeasurementChannel]);
    for (const row of measurements) {
      assert.deepEqual(
        Object.keys(row.intensity ?? {}),
        [channelKey],
        `Exported measurement row ${row.label} must record raw intensity for ${channelKey}`,
      );
    }
  }

  assert.ok(Array.isArray(manifest?.files) && manifest.files.length > 0, "Export manifest must list published artifacts");
  const names = new Set();
  for (const artifact of manifest.files) {
    assert.equal(pathApi.basename(artifact.name), artifact.name, "Export name escapes its bundle");
    assert.equal(artifact.name.includes("/") || artifact.name.includes("\\"), false, "Export name must be a plain filename");
    assertSha256(artifact.sha256, `manifest.files[${artifact.name}].sha256`);
    names.add(artifact.name);
  }
  for (const requiredFile of ["result.json", "labels.npy", "labels.ome.tif"]) {
    assert.ok(names.has(requiredFile), `Export manifest missing required artifact: ${requiredFile}`);
  }
  return { measurements, exportedProvenance };
}

export function buildNumericVerificationScript() {
  return String.raw`
import hashlib, json, sys
from pathlib import Path
import numpy as np
import tifffile

def grid_digest(grid):
    contiguous = np.ascontiguousarray(grid)
    header = json.dumps(
        {"shape": list(contiguous.shape), "dtype": str(contiguous.dtype)},
        sort_keys=True,
        separators=(",", ":"),
    ).encode()
    return hashlib.sha256(header + contiguous.tobytes(order="C")).hexdigest()

def read_raw_channel_plane(source_path, selection, channel_index):
    path_obj = Path(source_path)
    try:
        with tifffile.TiffFile(path_obj) as tf:
            series = tf.series[0]
            axes = series.axes
            arr = series.asarray()
    except Exception:
        from PIL import Image
        arr = np.asarray(Image.open(path_obj))
        axes = "YX" if arr.ndim == 2 else "YXS"

    if axes == "YX":
        assert channel_index == 0, f"Single-channel YX source cannot measure channel {channel_index}"
        plane = arr
    elif axes == "CYX":
        plane = arr[channel_index]
    elif axes == "ZYX":
        assert channel_index == 0
        plane = arr[selection["z"]]
    elif axes == "CZYX":
        plane = arr[channel_index, selection["z"]]
    elif axes == "ZCYX":
        plane = arr[selection["z"], channel_index]
    elif axes == "TCZYX":
        plane = arr[selection["t"], channel_index, selection["z"]]
    elif axes == "TZCYX":
        plane = arr[selection["t"], selection["z"], channel_index]
    elif axes == "TCYX":
        plane = arr[selection["t"], channel_index]
    elif axes == "TYX":
        assert channel_index == 0
        plane = arr[selection["t"]]
    elif axes == "YXC":
        plane = arr[:, :, channel_index]
    else:
        raise ValueError(f"Unsupported source axes for independent channel verification: {axes}")

    x = int(selection["x"])
    y = int(selection["y"])
    w = int(selection["width"])
    h = int(selection["height"])
    return np.ascontiguousarray(plane[y:y + h, x:x + w])

spec = json.loads(sys.argv[1])
labels_npy = np.load(spec["labels_npy"], allow_pickle=False)
labels_ome = tifffile.imread(spec["labels_ome_tif"])
assert labels_npy.dtype.kind == "u", f"Expected unsigned integer labels, got {labels_npy.dtype}"
np.testing.assert_array_equal(labels_npy, labels_ome)

expected_shape = spec.get("expected_shape")
if expected_shape is not None:
    assert list(labels_npy.shape) == expected_shape, f"Shape mismatch: {list(labels_npy.shape)} != {expected_shape}"

label_reference = spec.get("label_reference")
all_voxels_equal = None
ome_tiff_equal = True
if label_reference:
    ref = np.load(label_reference, allow_pickle=False)
    np.testing.assert_array_equal(labels_npy, ref)
    np.testing.assert_array_equal(labels_ome, ref)
    all_voxels_equal = True

actual_digest = grid_digest(labels_npy)
expected_digest = spec.get("expected_labels_digest")
if expected_digest:
    assert actual_digest == expected_digest, f"Label grid digest mismatch: {actual_digest} != {expected_digest}"

objects = int(np.unique(labels_npy[labels_npy > 0]).size)
assert objects == int(spec["expected_count"]), f"Object count mismatch: {objects} != {spec['expected_count']}"

raw_channel_verified = False
raw_channel_digest = None
measured_channel = spec.get("verify_raw_channel")
if measured_channel is not None:
    exported = json.loads(Path(spec["result_json"]).read_text(encoding="utf-8"))
    provenance = exported["result"]["provenance"]
    selection = provenance["selection"]
    raw_crop = read_raw_channel_plane(spec["source"], selection, int(measured_channel))
    assert list(raw_crop.shape) == list(labels_npy.shape), f"Raw channel crop shape mismatch: {raw_crop.shape} != {labels_npy.shape}"
    raw_channel_digest = grid_digest(raw_crop)
    preview_raw = provenance.get("cellpose_preview", {}).get("raw_channel_sha256s", {})
    channel_key = f"source_channel_{int(measured_channel)}"
    if channel_key in preview_raw:
        assert raw_channel_digest == preview_raw[channel_key], "Raw channel digest mismatch against cellpose_preview provenance"
    rows = provenance["measurements"]
    assert len(rows) == objects
    for row in rows:
        mask = labels_npy == int(row["label"])
        values = raw_crop[mask].astype(np.float64)
        assert int(values.size) == int(row["voxel_count"])
        intensity = row["intensity"][channel_key]
        expected_stats = {
            "mean": float(values.mean()),
            "sum": float(values.sum()),
            "min": float(values.min()),
            "max": float(values.max()),
            "std_population": float(values.std(ddof=0)),
        }
        for key, expected_val in expected_stats.items():
            np.testing.assert_allclose(float(intensity[key]), expected_val, rtol=1e-12, atol=1e-9)
    raw_channel_verified = True

print(json.dumps({
    "shape": list(labels_npy.shape),
    "dtype": str(labels_npy.dtype),
    "all_voxels_equal": all_voxels_equal if all_voxels_equal is not None else True,
    "ome_tiff_equal": ome_tiff_equal,
    "objects": objects,
    "labels_sha256": actual_digest,
    "measured_channel": measured_channel,
    "raw_channel_verified": raw_channel_verified,
    "raw_channel_sha256": raw_channel_digest,
}))
`.trim();
}
