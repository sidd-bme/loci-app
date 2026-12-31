/**
 * Installed GUI + native measurement QA for µSAM Tiny, Base, and Large.
 * The DAPI reference covers macOS and Windows x64. EM has an Apple silicon reference only.
 *
 * Inputs:
 * - LOCI_QA_MICROSAM_COMPARE=1 with LM Base and a local reference holding all three checkpoints
 *   verifies the painted mask differences in the viewer and saves a guarded Base mask.
 * - LOCI_QA_MICROSAM_MODEL or --model with an exact ID (e.g. micro-sam-vit-b-em-organelles).
 *   Short names tiny, base, large and the default Base refer to light microscopy.
 * - LOCI_QA_MICROSAM_REFERENCE (directory containing vit_t.pt / vit_b.pt / vit_l.pt or
 *   <repository>/<filename>, and optionally the independent Meta SAM .npy arrays)
 *   and/or LOCI_QA_MICROSAM_CHECKPOINT (explicit path to the matching vit_{t,b,l}.pt)
 * - LOCI_QA_MICROSAM_PYTHON (optional; falls back to LOCI_QA_PYTHON or engine/.venv Python)
 * - LOCI_QA_MICROSAM_SOURCE (defaults to the matching DAPI or U2-OS FIB-SEM source.png)
 * - LOCI_QA_RUNTIME_PACK (optional offline .locipack installed before opening the study)
 * - --fixture-preflight opens no app; --cancel-first cancels a running box prompt first;
 *   --download uses in-app checkpoint download; --require-npy forbids portable digest mode.
 * - A packaged run needs LOCI_PACKAGED_APP, LOCI_QA_SOURCE_COMMIT, and a fresh
 *   LOCI_QA_OUTPUT_ROOT strictly outside the checkout on Windows.
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { constants, createReadStream, promises as fs, readFileSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

import {
  applyBackgroundQaWindow,
  assertSupportedQaPlatform,
  isDirectExecution,
  isPathInside,
  prepareElectronLaunchEnv,
  preparePythonEnv,
  qaPlatformLabel,
  resolveDevPython,
  resolvePackagedAppLayout,
} from "../../scripts/packaged-qa-platform.mjs";

const runExec = promisify(execFile);
const desktopRoot = path.resolve(import.meta.dirname, "..");
const projectRoot = path.resolve(desktopRoot, "..");

export const DEFAULT_MODEL_ID = "micro-sam-vit-b-lm";
export const MICROSAM_SOURCE_PINS = Object.freeze({
  pngSha256: "aab4b392fb41704e30187c0a9fd64264e0a584764f5ba53760af8faeadab0381",
  tiffSha256: "2d847b40c526414d08903f986240342fbe26e0cdbc28a652df8f46b1fff811e6",
  rawSha256: "a5ee5026c3c4f4976c224b366e46b861ce1590ff471570704569853f33fe202a",
});
export const MICROSAM_SELECTION = Object.freeze({
  t: 0, c: 0, z: 0, level: 0, x: 0, y: 0, width: 1360, height: 1020,
});
export const MICROSAM_BOX_XYXY = Object.freeze([414, 820, 555, 995]);
const OPERATION = "microsam_segment";
const SHA256_RE = /^[0-9a-f]{64}$/u;

const LM_VARIANTS = Object.freeze({
  "micro-sam-vit-t-lm": Object.freeze({
    id: "micro-sam-vit-t-lm",
    short: "t",
    name: "ViT-T",
    architecture: "vit_t",
    radioLabel: "Tiny",
    altRadioLabel: "Base",
    repository: "faithful-chicken",
    bioimageioArtifact: "faithful-chicken/v3",
    registryXxh128: "72ec5074774761a6e5c05a08942f981e",
    filename: "vit_t.pt",
    sizeBytes: 40_677_198,
    weightsSha256: "32b92ab64959088878a1cc3e52b9b64aaa0ba4b24c98e9959746d7390bec7b7a",
    chooseTitle: "Choose µSAM ViT-T checkpoint",
    downloadButton: "Download checkpoint (40.7 MB)",
    readyText: "ViT-T light microscopy checkpoint (vit_t.pt) ready.",
    includeModelIdInRequest: true,
    maskSha256: "ccc713a818e671b24f86c417606bdc7c39e9773a6861f9be358722de8aceaa70",
    labelsSha256: "5720c228b1186bf70440370aef1abfb07c81ac7a97610ac77ec77c31fb231cc3",
    foregroundPixels: 13_503,
    intensitySum: 9_570_918,
    score: 0.925055742263794,
    windowsScore: 0.9250556230545044,
    allowedScores: Object.freeze([0.925055742263794, 0.9250558018684387]),
    scoreAtol: 2 ** -24,
    runTimeoutMs: 180_000,
  }),
  "micro-sam-vit-b-lm": Object.freeze({
    id: "micro-sam-vit-b-lm",
    short: "b",
    name: "ViT-B",
    architecture: "vit_b",
    radioLabel: "Base",
    altRadioLabel: "Tiny",
    repository: "diplomatic-bug",
    bioimageioArtifact: "diplomatic-bug/v3",
    registryXxh128: "fe9252a29f3f4ea53c15a06de471e186",
    filename: "vit_b.pt",
    sizeBytes: 375_023_499,
    weightsSha256: "ffe862fa5b58d78375506041faf0eb3927ced5b5391e8be383e6d7ac07aed924",
    chooseTitle: "Choose µSAM checkpoint",
    downloadButton: "Download checkpoint (375 MB)",
    readyText: "Light microscopy checkpoint ready.",
    includeModelIdInRequest: false,
    maskSha256: "f0a33acf4e966dfb4fe43d52f585851e9a956af5416bc2911d166241b8544614",
    labelsSha256: "daeda404f8b659660da815552a1f973bd3e71b77be4574c0651ee02cd4506edd",
    foregroundPixels: 12_759,
    intensitySum: 9_492_608,
    score: 0.9160588979721069,
    windowsScore: 0.9160585403442383,
    allowedScores: Object.freeze([0.9160588979721069]),
    scoreAtol: 0,
    runTimeoutMs: 180_000,
  }),
  "micro-sam-vit-l-lm": Object.freeze({
    id: "micro-sam-vit-l-lm",
    short: "l",
    name: "ViT-L",
    architecture: "vit_l",
    radioLabel: "Large",
    altRadioLabel: "Base",
    repository: "idealistic-rat",
    bioimageioArtifact: "idealistic-rat/v3",
    registryXxh128: "017f20677997d628426dec80a8018f9d",
    filename: "vit_l.pt",
    sizeBytes: 1_249_494_635,
    weightsSha256: "cf8dfed81398808d2463e40f1520e8f285a1822bff1fe2f5517a0c35aedbe9e0",
    chooseTitle: "Choose µSAM ViT-L checkpoint",
    downloadButton: "Download checkpoint (1.25 GB)",
    readyText: "ViT-L light microscopy checkpoint (vit_l.pt) ready.",
    includeModelIdInRequest: true,
    maskSha256: "c69a946eadad1e5d6bf6b1e46b1b522011e79600251d156988d8de2b408f972b",
    labelsSha256: "b3c79e83b065acbea20db9e9bb7dc6f8ef85f22036f425dd835c9f83c0845cd3",
    foregroundPixels: 13_249,
    intensitySum: 9_544_216,
    score: 0.9099079966545105,
    windowsScore: 0.9099077582359314,
    allowedScores: Object.freeze([0.9099079966545105]),
    scoreAtol: 0,
    runTimeoutMs: 360_000,
  }),
});

const emPins = JSON.parse(readFileSync(new URL("../../scripts/qa/microsam_em_references.json", import.meta.url), "utf8"));
const EM_VARIANTS = Object.fromEntries(emPins.variants.map(pin => {
  const short = pin.architecture.at(-1);
  const { name, radioLabel, altRadioLabel, downloadButton, runTimeoutMs } = LM_VARIANTS[`micro-sam-vit-${short}-lm`];
  return [pin.id, Object.freeze({
    ...pin, short, name, radioLabel, altRadioLabel, downloadButton, runTimeoutMs,
    em: true, includeModelIdInRequest: true, bioimageioArtifact: pin.repository + "/v3",
    chooseTitle: `Choose µSAM EM ${name} checkpoint`,
    readyText: `${name} electron microscopy checkpoint (${pin.filename}) ready.`,
    allowedScores: Object.freeze([pin.score]), scoreAtol: 0,
  })];
}));
export const MICROSAM_VARIANTS = Object.freeze({ ...LM_VARIANTS, ...EM_VARIANTS });

const emField = Object.freeze({
  selection: Object.freeze({ ...MICROSAM_SELECTION, width: emPins.width, height: emPins.height }),
  box: Object.freeze(emPins.boxXYXY),
  sourceId: emPins.sourceProfile, sourceHashes: [emPins.pngSha256], rawSha256: emPins.rawSha256,
  dtype: "uint8", name: "FIB-SEM",
});
const lmField = Object.freeze({
  selection: MICROSAM_SELECTION, box: MICROSAM_BOX_XYXY,
  sourceId: DEFAULT_MODEL_ID, sourceHashes: [MICROSAM_SOURCE_PINS.pngSha256, MICROSAM_SOURCE_PINS.tiffSha256],
  rawSha256: MICROSAM_SOURCE_PINS.rawSha256, dtype: "uint16", name: "DAPI",
});
const fieldFor = variant => variant.em ? emField : lmField;

const MODEL_ALIASES = Object.freeze({
  ...Object.fromEntries(Object.keys(EM_VARIANTS).map(id => [id, id])),
  t: "micro-sam-vit-t-lm",
  tiny: "micro-sam-vit-t-lm",
  vit_t: "micro-sam-vit-t-lm",
  "vit-t": "micro-sam-vit-t-lm",
  "micro-sam-vit-t-lm": "micro-sam-vit-t-lm",
  b: "micro-sam-vit-b-lm",
  base: "micro-sam-vit-b-lm",
  vit_b: "micro-sam-vit-b-lm",
  "vit-b": "micro-sam-vit-b-lm",
  "micro-sam-vit-b-lm": "micro-sam-vit-b-lm",
  l: "micro-sam-vit-l-lm",
  large: "micro-sam-vit-l-lm",
  vit_l: "micro-sam-vit-l-lm",
  "vit-l": "micro-sam-vit-l-lm",
  "micro-sam-vit-l-lm": "micro-sam-vit-l-lm",
});

const STRIPPED_ENV_KEYS = Object.freeze([
  "PYTHONHOME", "PYTHONPATH", "PYTHONSTARTUP", "PYTHONUSERBASE", "PYTHONEXECUTABLE",
  "PYTHONWARNINGS", "VIRTUAL_ENV", "CONDA_PREFIX", "CONDA_DEFAULT_ENV",
  "UV_PROJECT_ENVIRONMENT", "UV_PYTHON", "LOCI_QA_DEV", "LOCI_QA_APP",
  "LOCI_RUNTIME_DIR", "LOCI_ENGINE_WORKER", "ELECTRON_RUN_AS_NODE",
  "HF_TOKEN", "HUGGING_FACE_HUB_TOKEN", "HUGGINGFACE_HUB_TOKEN", "HF_HUB_TOKEN",
  "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY",
]);

function pathApiFor(platform, override) {
  return override ?? (platform === "win32" ? path.win32 : path.posix);
}

export function resolveMicrosamVariant(value = DEFAULT_MODEL_ID) {
  assert.ok(typeof value === "string" && value.trim(), "µSAM model variant must be a non-empty string.");
  const id = MODEL_ALIASES[value.trim().toLowerCase()];
  assert.ok(
    id && Object.hasOwn(MICROSAM_VARIANTS, id),
    `Unsupported µSAM model variant: ${JSON.stringify(value)}. Expected one of: ${Object.keys(MICROSAM_VARIANTS).join(", ")}`,
  );
  return MICROSAM_VARIANTS[id];
}

export function parseMicrosamArgs(argv = process.argv.slice(2), env = process.env) {
  let cliModel = null;
  let fixturePreflight = false;
  let cancelFirst = false;
  let download = false;
  let requireNpy = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--fixture-preflight") fixturePreflight = true;
    else if (arg === "--cancel-first") cancelFirst = true;
    else if (arg === "--download") download = true;
    else if (arg === "--require-npy") requireNpy = true;
    else if (arg === "--model") {
      assert.ok(i + 1 < argv.length, "--model requires a variant argument.");
      cliModel = argv[++i];
    } else if (arg.startsWith("--model=")) {
      cliModel = arg.slice("--model=".length);
    } else {
      throw new Error(`Unknown µSAM QA argument: ${arg}`);
    }
  }
  const envModel = env?.LOCI_QA_MICROSAM_MODEL || null;
  const resolvedCli = cliModel ? resolveMicrosamVariant(cliModel) : null;
  const resolvedEnv = envModel ? resolveMicrosamVariant(envModel) : null;
  if (resolvedCli && resolvedEnv) {
    assert.equal(
      resolvedCli.id,
      resolvedEnv.id,
      `--model (${resolvedCli.id}) disagrees with LOCI_QA_MICROSAM_MODEL (${resolvedEnv.id}).`,
    );
  }
  const variant = resolvedCli ?? resolvedEnv ?? MICROSAM_VARIANTS[DEFAULT_MODEL_ID];
  return { variant, fixturePreflight, cancelFirst, download, requireNpy };
}

async function sha256File(file) {
  const digest = createHash("sha256");
  for await (const chunk of createReadStream(file)) digest.update(chunk);
  return digest.digest("hex");
}

async function statPlain(fsApi, targetPath, expectedKind, label) {
  const stat = await fsApi.lstat(targetPath);
  assert.equal(stat.isSymbolicLink?.() ?? false, false, `${label} must not be a symlink: ${targetPath}`);
  if (expectedKind === "file") assert.equal(stat.isFile(), true, `${label} must be a regular file: ${targetPath}`);
  if (expectedKind === "dir") assert.equal(stat.isDirectory(), true, `${label} must be a directory: ${targetPath}`);
  return stat;
}

async function isRegularFile(fsApi, targetPath) {
  try {
    const stat = await fsApi.lstat(targetPath);
    return !(stat.isSymbolicLink?.() ?? false) && stat.isFile();
  } catch {
    return false;
  }
}

async function assertExecutableFile(file, label, platform = process.platform) {
  const stat = await fs.stat(file);
  assert.equal(stat.isFile(), true, `${label} must resolve to a file: ${file}`);
  if (platform !== "win32") await fs.access(file, constants.X_OK);
  return stat;
}

export async function resolveMicrosamAppLayout(appPath, options = {}) {
  const target = assertSupportedQaPlatform({
    platform: options.platform,
    arch: options.arch,
    label: "µSAM packaged QA",
  });
  const pathApi = pathApiFor(target.platform, options.pathApi);
  const fsApi = options.fsApi ?? fs;
  assert.ok(typeof appPath === "string" && pathApi.isAbsolute(appPath), "LOCI_PACKAGED_APP must be an explicit absolute path.");
  const resolved = pathApi.resolve(appPath);
  await statPlain(fsApi, resolved, "dir", "Packaged application root");

  if (target.platform === "darwin") {
    const layout = resolvePackagedAppLayout(resolved, { ...target, pathApi, label: "µSAM packaged QA" });
    await Promise.all([
      statPlain(fsApi, layout.executable, "file", "Packaged macOS executable"),
      statPlain(fsApi, layout.worker, "file", "Packaged macOS worker"),
      statPlain(fsApi, layout.asar, "file", "Packaged macOS app.asar"),
    ]);
    return { ...layout, installRoot: layout.appPath, layoutKind: "macos-bundle" };
  }

  const direct = resolvePackagedAppLayout(resolved, { ...target, pathApi, label: "µSAM packaged QA" });
  const hasDirect = (await Promise.all([
    isRegularFile(fsApi, direct.executable),
    isRegularFile(fsApi, direct.worker),
    isRegularFile(fsApi, direct.asar),
  ])).every(Boolean);
  if (hasDirect) {
    return {
      ...direct,
      installRoot: direct.appPath,
      layoutKind: /^app-/iu.test(pathApi.basename(direct.appPath)) ? "windows-version-dir" : "windows-unpacked-dir",
    };
  }

  const entries = await fsApi.readdir(resolved, { withFileTypes: true });
  const versionDirs = [];
  for (const entry of entries) {
    if (!/^app-/iu.test(entry.name)) continue;
    const candidate = pathApi.join(resolved, entry.name);
    const stat = await fsApi.lstat(candidate);
    assert.equal(stat.isSymbolicLink?.() ?? false, false, `Installed Windows version directory must not be a symlink: ${candidate}`);
    if (stat.isDirectory()) versionDirs.push(candidate);
  }
  assert.equal(
    versionDirs.length,
    1,
    versionDirs.length > 1
      ? `Ambiguous Windows installation root (${versionDirs.length} app-* directories in ${resolved}); pass the exact app-* directory.`
      : `Windows packaged app payload missing in ${resolved} (expected Loci.exe, resources\\app.asar, and resources\\loci-engine\\loci-engine.exe).`,
  );
  const layout = resolvePackagedAppLayout(versionDirs[0], { ...target, pathApi, label: "µSAM packaged QA" });
  await Promise.all([
    statPlain(fsApi, layout.executable, "file", "Installed Windows executable"),
    statPlain(fsApi, layout.worker, "file", "Installed Windows worker"),
    statPlain(fsApi, layout.asar, "file", "Installed Windows app.asar"),
  ]);
  return { ...layout, installRoot: resolved, layoutKind: "windows-squirrel-install" };
}

export function validateMicrosamOutputRoot(outputRoot, {
  projectRoot: repoRoot = projectRoot,
  appRoot,
  installRoot = appRoot,
  referenceRoot = null,
  checkpointPath = null,
  sourcePath = null,
  platform = process.platform,
  pathApi = pathApiFor(platform),
} = {}) {
  assert.ok(typeof outputRoot === "string" && pathApi.isAbsolute(outputRoot), "LOCI_QA_OUTPUT_ROOT must be an explicit absolute path.");
  const output = pathApi.resolve(outputRoot);
  const repo = pathApi.resolve(repoRoot);
  const opts = { platform, pathApi };

  const boundaries = [
    ["packaged app", appRoot],
    ["installed app root", installRoot],
    ["reference root", referenceRoot],
    ["checkpoint directory", checkpointPath ? pathApi.dirname(checkpointPath) : null],
  ];
  if (sourcePath && !isPathInside(repo, sourcePath, opts)) {
    boundaries.push(["external source directory", pathApi.dirname(sourcePath)]);
  }
  for (const [label, boundary] of boundaries) {
    if (!boundary) continue;
    const resolvedBoundary = pathApi.resolve(boundary);
    assert.equal(isPathInside(resolvedBoundary, output, opts), false, `LOCI_QA_OUTPUT_ROOT must be outside ${label}.`);
    assert.equal(isPathInside(output, resolvedBoundary, opts), false, `LOCI_QA_OUTPUT_ROOT must not enclose ${label}.`);
  }
  assert.equal(isPathInside(output, repo, opts), false, "LOCI_QA_OUTPUT_ROOT must not enclose the repository checkout.");

  if (isPathInside(repo, output, opts)) {
    const macEvidence = pathApi.join(repo, ".loci", "evidence");
    const allowed = platform === "darwin" && isPathInside(macEvidence, output, opts) && output !== macEvidence;
    assert.ok(
      allowed,
      platform === "win32"
        ? "LOCI_QA_OUTPUT_ROOT must be strictly outside the repository checkout on Windows."
        : "LOCI_QA_OUTPUT_ROOT must be outside the repository checkout or in a fresh subdirectory of .loci/evidence.",
    );
  }
  return output;
}

export async function resolveMicrosamCheckpointPath({
  variant,
  referenceDir = null,
  checkpointPath = null,
  download = false,
  platform = process.platform,
  pathApi = pathApiFor(platform),
  fsApi = fs,
} = {}) {
  if (checkpointPath) {
    assert.ok(pathApi.isAbsolute(checkpointPath), "LOCI_QA_MICROSAM_CHECKPOINT must be an explicit absolute path.");
    const resolved = pathApi.resolve(checkpointPath);
    assert.equal(
      pathApi.basename(resolved).toLowerCase(),
      variant.filename.toLowerCase(),
      `Checkpoint file must be named ${variant.filename} for ${variant.id}.`,
    );
    await statPlain(fsApi, resolved, "file", `Official ${variant.repository} v3 checkpoint`);
    return resolved;
  }
  if (referenceDir) {
    const candidates = [
      pathApi.join(referenceDir, variant.filename),
      pathApi.join(referenceDir, variant.repository, variant.filename),
    ];
    for (const candidate of candidates) {
      if (await isRegularFile(fsApi, candidate)) return candidate;
    }
    if (!download) {
      throw new Error(
        `Missing official ${variant.repository} v3 checkpoint ${variant.filename} in ${referenceDir} (checked flat and ${variant.repository}/ layout).`,
      );
    }
  }
  if (!download) {
    throw new Error(
      `Set LOCI_QA_MICROSAM_CHECKPOINT or LOCI_QA_MICROSAM_REFERENCE containing ${variant.filename} for ${variant.id}.`,
    );
  }
  return null;
}

function setNormalizedEnv(env, key, value, platform) {
  if (platform === "win32") {
    const needle = key.toLowerCase();
    for (const existing of Object.keys(env)) {
      if (existing.toLowerCase() === needle && existing !== key) delete env[existing];
    }
  }
  env[key] = value;
}

function readCaseInsensitiveEnv(env, targetKey) {
  const needle = targetKey.toLowerCase();
  for (const [key, value] of Object.entries(env ?? {})) {
    if (key.toLowerCase() === needle && value) return value;
  }
  return null;
}

export function buildMicrosamLaunchEnv(baseEnv, profileRoot, {
  platform = process.platform,
  pathApi = pathApiFor(platform),
  download = false,
} = {}) {
  const root = pathApi.resolve(profileRoot);
  const env = prepareElectronLaunchEnv(preparePythonEnv(baseEnv));
  const blocked = new Set(STRIPPED_ENV_KEYS.map((k) => k.toLowerCase()));
  for (const key of Object.keys(env)) {
    if (platform === "win32" ? blocked.has(key.toLowerCase()) : STRIPPED_ENV_KEYS.includes(key)) {
      delete env[key];
    }
  }
  const home = pathApi.join(root, "home");
  const temp = pathApi.join(root, "temp");
  const cache = pathApi.join(root, "cache");
  setNormalizedEnv(env, "LOCI_MODEL_HOME", pathApi.join(root, "user-data", "models"), platform);
  setNormalizedEnv(env, "HOME", home, platform);
  setNormalizedEnv(env, "TEMP", temp, platform);
  setNormalizedEnv(env, "TMP", temp, platform);
  setNormalizedEnv(env, "TMPDIR", temp, platform);
  setNormalizedEnv(env, "XDG_CACHE_HOME", cache, platform);
  setNormalizedEnv(env, "XDG_CONFIG_HOME", pathApi.join(root, "config"), platform);
  setNormalizedEnv(env, "XDG_DATA_HOME", pathApi.join(root, "xdg-data"), platform);
  setNormalizedEnv(env, "XDG_STATE_HOME", pathApi.join(root, "xdg-state"), platform);
  setNormalizedEnv(env, "TORCH_HOME", pathApi.join(cache, "torch"), platform);
  setNormalizedEnv(env, "ORT_DISABLE_TELEMETRY", "1", platform);
  setNormalizedEnv(env, "DO_NOT_TRACK", "1", platform);
  if (!download) {
    setNormalizedEnv(env, "HF_HUB_OFFLINE", "1", platform);
    setNormalizedEnv(env, "TRANSFORMERS_OFFLINE", "1", platform);
  }
  if (platform === "win32") {
    setNormalizedEnv(env, "USERPROFILE", home, platform);
    setNormalizedEnv(env, "APPDATA", pathApi.join(root, "appdata-roaming"), platform);
    setNormalizedEnv(env, "LOCALAPPDATA", pathApi.join(root, "appdata-local"), platform);
    if (/^[A-Za-z]:/u.test(home)) {
      setNormalizedEnv(env, "HOMEDRIVE", home.slice(0, 2), platform);
      setNormalizedEnv(env, "HOMEPATH", home.slice(2), platform);
    }
    const systemRoot = readCaseInsensitiveEnv(baseEnv, "SystemRoot") ?? "C:\\Windows";
    setNormalizedEnv(
      env,
      "PATH",
      [pathApi.join(systemRoot, "System32"), systemRoot, pathApi.join(systemRoot, "System32", "Wbem")].join(";"),
      platform,
    );
  }
  setNormalizedEnv(env, "LOCI_QA_SKIP_SETUP", baseEnv?.LOCI_QA_SKIP_SETUP ?? "1", platform);
  return env;
}

export function buildMicrosamTaskRequest({
  sourceId,
  sourceSha,
  variant,
  selection = fieldFor(variant).selection,
  box = fieldFor(variant).box,
}) {
  const base = {
    source_id: sourceId,
    source_sha256: sourceSha,
    selection: { ...selection },
    box_xyxy: [...box],
  };
  return variant.includeModelIdInRequest ? { model_id: variant.id, ...base } : base;
}

export function assertMicrosamScore(observed, variant, expectedScore = variant.score, platform = "darwin") {
  assert.equal(typeof observed, "number", "predicted_iou must be a finite number");
  assert.ok(Number.isFinite(observed), "predicted_iou must be finite");
  assert.equal(expectedScore, variant.score, `Oracle score disagrees with pinned ${variant.id} score`);
  // The on-disk score oracle remains the original Mac array. The Windows
  // reference used the same weights, crop and prompt in the upstream runner.
  if (platform === "win32") {
    assert.ok(!variant.em, "No Windows reference for this EM checkpoint.");
    assert.equal(observed, variant.windowsScore, "Windows predicted_iou mismatch for " + variant.id);
    return;
  }
  assert.equal(platform, "darwin");
  assert.ok(
    variant.allowedScores.includes(observed) && Math.abs(observed - expectedScore) <= variant.scoreAtol,
    `predicted_iou mismatch for ${variant.id}: observed=${observed}, expected=${expectedScore}, atol=${variant.scoreAtol}`,
  );
}

export function validateMicrosamPreviewReceipt(receipt, variant, oracle, platform = process.platform) {
  assert.ok(receipt && typeof receipt === "object", "Preview receipt missing.");
  assert.equal(receipt.model, variant.id);
  assert.equal(receipt.weights_sha256, variant.weightsSha256);
  assert.equal(receipt.bioimageio_artifact, variant.bioimageioArtifact);
  assert.equal(receipt.registry_xxh128, variant.registryXxh128);
  const field = fieldFor(variant);
  assert.equal(oracle.raw_sha256, field.rawSha256);
  if (variant.em) {
    assert.equal(receipt.registry_name, variant.architecture + "_em_organelles");
    assert.equal(receipt.model_modality, "electron microscopy");
  }
  assert.equal(receipt.source_sha256, oracle.raw_sha256);
  assert.equal(receipt.mask_sha256, oracle.mask_sha256);
  assert.equal(receipt.foreground_pixels, variant.foregroundPixels);
  const suffix = platform === "win32" ? "+cpu" : "";
  assert.equal(receipt.runtime?.torch, "2.13.0" + suffix);
  assert.equal(receipt.runtime?.torchvision, "0.28.0" + suffix);
  assert.equal(receipt.runtime?.torch_git, "cf30153c4c131c8164ee7798e5022d810682e2cb");
  assertMicrosamScore(receipt.predicted_iou, variant, oracle.score, platform);
  assert.deepEqual(receipt.prompt, {
    kind: "box",
    frame: "zero-based native pixel centres",
    xyxy: [...field.box],
  });
  assert.equal(receipt.runtime?.device, "cpu");
  assert.equal(receipt.runtime?.threads, 1);
}

export function assertRowsMatch(observed, expected) {
  assert.deepEqual(Object.keys(observed).sort(), Object.keys(expected).sort());
  for (const [key, value] of Object.entries(expected)) {
    if (["principal_rms_radii", "centroid_index", "centroid_world_xyz"].includes(key)) {
      assert.equal(observed[key].length, value.length, `${key} length mismatch`);
      for (let i = 0; i < value.length; i += 1) {
        assert.ok(Math.abs(observed[key][i] - value[i]) <= 1e-9, `${key}[${i}] mismatch`);
      }
    } else if (key === "intensity") {
      assert.deepEqual(Object.keys(observed.intensity), Object.keys(value));
      for (const [stat, number] of Object.entries(value["1: Channel 1"])) {
        assert.ok(Math.abs(observed.intensity["1: Channel 1"][stat] - number) <= 1e-10, `intensity.${stat} mismatch`);
      }
    } else {
      assert.deepEqual(observed[key], value, `${key} mismatch`);
    }
  }
}

export function validateMicrosamRecord(record, result, sourceId, variant, oracle, sourceSha, platform = process.platform) {
  const field = fieldFor(variant);
  assert.equal(result.source_id, sourceId);
  assert.equal(result.source_sha256, sourceSha);
  assert.equal(result.schema, "loci.research-result/v1");
  assert.equal(result.kind, "microsam-box-2d");
  assert.equal(result.object_count, 1);
  assert.deepEqual(result.selection, field.selection);
  assert.equal(record.result.revision_hash, result.revision_hash);
  const p = record.provenance;
  assert.equal(p.series, 0);
  assert.deepEqual(p.selection, field.selection);
  assert.deepEqual(p.measurement_channels, [0]);
  assert.equal(p.measurement_basis, "raw-selected-channel-values-on-result-grid");
  assert.deepEqual(p.box_xyxy, field.box);
  const receipt = p.microsam;
  assert.deepEqual(receipt, result.microsam);
  validateMicrosamPreviewReceipt(receipt, variant, oracle, platform);
  assert.equal(record.total_rows, 1);
  assert.equal(record.measurements.length, 1);
  const [row] = record.measurements;
  assert.equal(row.label, 1);
  assert.equal(row.voxel_count, variant.foregroundPixels);
  assert.equal(row.measure, variant.foregroundPixels);
  assert.equal(row.measure_unit, "pixel^2");
  assert.deepEqual(Object.keys(row.intensity), ["1: Channel 1"]);
  assert.equal(row.intensity["1: Channel 1"].sum, variant.intensitySum);
  if (oracle.row) assertRowsMatch(row, oracle.row);
  for (const [key, dtype] of [["labels", "uint32"], ["image", field.dtype]]) {
    assert.deepEqual(result.arrays[key].shape, [field.selection.height, field.selection.width]);
    assert.equal(result.arrays[key].dtype, dtype);
    assert.match(result.arrays[key].sha256, SHA256_RE);
  }
  return { id: result.id, revision_hash: result.revision_hash, arrays: result.arrays, receipt, row };
}

function optionalAbsoluteEnv(env, name, pathApi) {
  const value = env?.[name];
  if (!value) return null;
  assert.equal(pathApi.isAbsolute(value), true, `${name} must be an explicit absolute path.`);
  return pathApi.resolve(value);
}

export async function runMicrosamNativeQa(options = {}) {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const pathApi = pathApiFor(platform);
  assertSupportedQaPlatform({ platform, arch, label: "µSAM packaged QA" });

  const { variant, fixturePreflight, cancelFirst, download, requireNpy } = parseMicrosamArgs(
    options.argv ?? process.argv.slice(2),
    env,
  );
  const field = fieldFor(variant);
  if (variant.em && !fixturePreflight) assert.equal(platform, "darwin", "No Windows reference for EM.");
  const reference = optionalAbsoluteEnv(env, "LOCI_QA_MICROSAM_REFERENCE", pathApi);
  const explicitCheckpoint = optionalAbsoluteEnv(env, "LOCI_QA_MICROSAM_CHECKPOINT", pathApi);
  const runtimePack = optionalAbsoluteEnv(env, "LOCI_QA_RUNTIME_PACK", pathApi);
  const python = optionalAbsoluteEnv(env, "LOCI_QA_MICROSAM_PYTHON", pathApi)
    ?? optionalAbsoluteEnv(env, "LOCI_QA_PYTHON", pathApi)
    ?? resolveDevPython(projectRoot, { platform, env, pathApi });
  const source = optionalAbsoluteEnv(env, "LOCI_QA_MICROSAM_SOURCE", pathApi)
    ?? path.join(projectRoot, "desktop/src/renderer/model-zoo/examples", field.sourceId, "source.png");

  await assertExecutableFile(python, "Independent source and NPY decoder", platform);
  await statPlain(fs, source, "file", `Original scalar ${field.name} plane`);
  if (runtimePack) await statPlain(fs, runtimePack, "file", "Offline Loci runtime pack");
  const sourceSha = await sha256File(source);
  assert.ok(
    field.sourceHashes.includes(sourceSha),
    `Unexpected ${field.name} source SHA-256: ${sourceSha}`,
  );
  const weights = await resolveMicrosamCheckpointPath({
    variant, referenceDir: reference, checkpointPath: explicitCheckpoint, download, platform, pathApi,
  });
  if (weights) {
    const stat = await statPlain(fs, weights, "file", `Official ${variant.repository} v3 checkpoint`);
    assert.equal(stat.size, variant.sizeBytes);
    assert.equal(await sha256File(weights), variant.weightsSha256);
  }

  async function readOracle(study, size = variant) {
    const args = [
      "-I",
      path.join(projectRoot, "scripts/qa/verify_microsam_native.py"),
      "--model", size.id,
      "--source", source,
      ...(reference ? ["--reference", reference] : []),
      ...(requireNpy ? ["--require-npy"] : []),
      ...(study ? ["--study", study] : []),
    ];
    const { stdout } = await runExec(python, args, {
      timeout: 60_000,
      windowsHide: true,
      env: preparePythonEnv(env),
    });
    return JSON.parse(stdout);
  }

  const compare = env.LOCI_QA_MICROSAM_COMPARE === "1";
  const others = [];
  if (compare) {
    assert.ok(reference && variant.id === DEFAULT_MODEL_ID && !cancelFirst && !download,
      "Select Base and provide three local checkpoints for the comparison journey.");
    for (const size of [resolveMicrosamVariant("tiny"), resolveMicrosamVariant("large")]) {
      const file = await resolveMicrosamCheckpointPath({ variant: size, referenceDir: reference, platform, pathApi });
      assert.equal((await statPlain(fs, file, "file", size.filename)).size, size.sizeBytes);
      assert.equal(await sha256File(file), size.weightsSha256);
      const independent = await readOracle(undefined, size);
      assert.equal(independent.model, size.id);
      assert.equal(independent.source_file_sha256, sourceSha);
      assert.equal(independent.mask_sha256, size.maskSha256);
      assert.equal(independent.labels_sha256, size.labelsSha256);
      others.push({ size, file, oracle: independent });
    }
  }
  const oracle = await readOracle();
  assert.equal(oracle.model, variant.id);
  assert.equal(oracle.source_file_sha256, sourceSha);
  assert.equal(oracle.mask_sha256, variant.maskSha256);
  assert.equal(oracle.labels_sha256, variant.labelsSha256);
  assert.equal(oracle.foreground_pixels, variant.foregroundPixels);
  if (fixturePreflight) {
    const summary = { weights_sha256: variant.weightsSha256, ...oracle };
    console.log(JSON.stringify(summary));
    return summary;
  }

  const [
    { inspectNativePreview, compareNativePreview },
    { installAtlasPickers },
    { close, dialogCalls, launch, waitForSavedStudyCopy },
    { fileMenuAction, waitForSnapshot },
  ] = await Promise.all([
    import("./native-model-preview-qa.mjs"),
    import("./model-atlas-qa-helpers.mjs"),
    import("./research-model-workbench.qa.mjs"),
    import("./workbench-qa-helpers.mjs"),
  ]);

  const appInput = optionalAbsoluteEnv(env, "LOCI_PACKAGED_APP", pathApi);
  assert.ok(appInput, "Set LOCI_PACKAGED_APP to an explicit absolute path.");
  const layout = await resolveMicrosamAppLayout(await fs.realpath(appInput), { platform, arch, pathApi });
  const requestedOutput = optionalAbsoluteEnv(env, "LOCI_QA_OUTPUT_ROOT", pathApi);
  assert.ok(requestedOutput, "Set LOCI_QA_OUTPUT_ROOT to an explicit absolute path.");
  const output = validateMicrosamOutputRoot(
    path.join(await fs.realpath(path.dirname(requestedOutput)), path.basename(requestedOutput)),
    {
      projectRoot,
      appRoot: layout.appPath,
      installRoot: layout.installRoot,
      referenceRoot: reference,
      checkpointPath: weights,
      sourcePath: source,
      platform,
      pathApi,
    },
  );
  const build = JSON.parse(await fs.readFile(path.join(layout.resourcesDir, "loci-build-identity.json"), "utf8"));
  assert.match(env.LOCI_QA_SOURCE_COMMIT ?? "", /^[0-9a-f]{7,40}$/u);
  assert.equal(build.sourceRevision, env.LOCI_QA_SOURCE_COMMIT);
  assert.equal(build.sourceDirty, false);
  await fs.mkdir(output, { recursive: false, mode: 0o700 });

  const saved = path.join(output, `Native ${field.name} box.loci-study`);
  const report = {
    status: "running",
    stage: "launch",
    platform: qaPlatformLabel(platform, arch),
    layout_kind: layout.layoutKind,
    model: variant.id,
    reference_mode: oracle.reference_mode,
    build,
    source_sha256: sourceSha,
    weights_sha256: variant.weightsSha256,
    box_xyxy: [...field.box],
    checkpoint_setup: download ? "in-app download" : "local file selection",
    runtime_pack_installed: false,
    executable_sha256: await sha256File(layout.executable),
    asar_sha256: await sha256File(layout.asar),
    worker_sha256: await sha256File(layout.worker),
  };

  const add = "Add microscopy or medical images";
  const open = "Open research study";
  let app;

  async function inspectRecord(page, result, sourceId) {
    const record = await page.evaluate(
      (id) => window.lociResearch.execute("result", { result_id: id, offset: 0, limit: 10 }),
      result.id,
    );
    return validateMicrosamRecord(record, result, sourceId, variant, oracle, sourceSha);
  }

  async function waitForOverlay(page, result, sourceId) {
    const overlay = page.locator(
      `[data-viewer-source="${sourceId}"][data-result-overlay="${result.id}:${result.revision_hash}"]`,
    );
    await overlay.waitFor({ state: "visible" });
  }

  async function start(profile, pickers, savePath, { allowDownload = download } = {}) {
    const profileRoot = path.join(output, profile);
    const userData = path.join(profileRoot, "user-data");
    const subdirs = [
      userData, path.join(userData, "models"), "home", "temp", "cache", "config", "xdg-data", "xdg-state",
      ...(platform === "win32" ? ["appdata-roaming", "appdata-local"] : []),
    ];
    await Promise.all(
      subdirs.map((sub) => fs.mkdir(path.isAbsolute(sub) ? sub : path.join(profileRoot, sub), { recursive: true })),
    );
    const launchEnv = buildMicrosamLaunchEnv(env, profileRoot, { platform, pathApi, download: allowDownload });
    const launched = await launch(userData, [], {
      executablePath: layout.executable,
      cwd: output,
      env: launchEnv,
    });
    app = launched.app;
    await applyBackgroundQaWindow(app, env);
    launched.page.setDefaultTimeout(60_000);
    await installAtlasPickers(app, pickers, savePath);
    return launched.page;
  }

  try {
    if (runtimePack) {
      report.stage = "Install offline runtime pack";
      const setupPage = await start("first-profile", [{ title: "Choose a Loci runtime pack", file: runtimePack }]);
      const installed = await setupPage.evaluate(async () => {
        const reply = await window.lociSetup.runtime("offline");
        return Boolean(reply?.installed && reply.enabled);
      });
      assert.equal(installed, true, "Offline runtime pack failed to install and activate.");
      assert.deepEqual((await dialogCalls(app)).map((c) => c.title), ["Choose a Loci runtime pack"]);
      report.runtime_pack_installed = true;
      await close(app);
      app = undefined;
    }

    report.stage = `Open original ${field.name} source`;
    const pickers = [{ title: add, file: source }];
    if (!download) pickers.push({ title: variant.chooseTitle, file: weights });
    for (const { size, file } of others) pickers.push({ title: size.chooseTitle, file });
    const page = await start("first-profile", pickers, saved);
    const fromZoo = download && process.env.LOCI_QA_ZOO_DOWNLOAD === "1";
    const whileOpening = process.env.LOCI_QA_ZOO_BACKGROUND_OPEN === "1";
    if (whileOpening) assert.ok(fromZoo, "Background open requires a managed Model Zoo download");
    async function openImage() {
      await page.getByRole("button", { name: "Open images", exact: true }).click();
      const before = await waitForSnapshot(page, (s) => s?.sources.length === 1, `original ${field.name} plane`);
      const [src] = before.sources;
      assert.equal(src.source_kind, "native");
      assert.equal(src.sha256, sourceSha);
      assert.equal(src.metadata.selected_series, 0);
      assert.deepEqual(src.metadata.channel_dtypes, [field.dtype]);
      assert.deepEqual(before.results, []);
      await page.locator(`[data-viewer-source="${src.id}"][data-prepared="true"]`).waitFor();
      return before;
    }
    let before = whileOpening ? null : await openImage();

    report.stage = `Open Model Zoo and set up ${variant.id}`;
    if (whileOpening) await page.getByRole("button", { name: /Model Zoo/ }).first().click();
    else await fileMenuAction(page, "Model Zoo…");
    const zoo = page.getByRole("dialog", { name: "Model Zoo", exact: true });
    await zoo.locator(`article[data-model-id="${DEFAULT_MODEL_ID}"] .model-zoo-card__select`).click();
    const launchAction = zoo.getByRole("button", { name: "Segment with a box", exact: true });
    if (!(await launchAction.isVisible())) await zoo.getByText("Setup & workflow", { exact: true }).click();
    const selector = zoo.getByRole("combobox", { name: "µSAM checkpoint" });
    await selector.selectOption(variant.id);
    assert.equal(await selector.inputValue(), variant.id);
    await page.screenshot({ path: path.join(output, "00-model-zoo.png"), animations: "disabled" });
    if (fromZoo) {
      const { downloadFromZoo } = await import("./model-atlas-qa-helpers.mjs");
      report.catalog = await downloadFromZoo(page, zoo, output, {
        variant: { label: "µSAM checkpoint", id: variant.id }, storage: /µSAM/,
        whileInBackground: whileOpening ? async activity => {
          assert.equal(await activity.getAttribute("data-state"), "running");
          before = await openImage();
          report.opened_during_setup = await activity.getAttribute("data-state");
          await page.screenshot({ path: path.join(output, "opening-during-setup.png"), animations: "disabled" });
        } : undefined,
      });
    }
    assert.ok(before, `The original ${field.name} image must open before inference`);
    const [src] = before.sources;
    await launchAction.click();
    await zoo.waitFor({ state: "hidden" });

    const panel = page.getByRole("region", { name: "µSAM box prompt", exact: true });
    await panel.getByText(/Channel 1.*Z 1, T 1/).waitFor();
    assert.equal(await panel.getByRole("combobox", { name: "Microscopy", exact: true }).inputValue(), variant.em ? "em" : "lm");
    const sizeRadio = panel.getByRole("radio", { name: variant.radioLabel, exact: true });
    await sizeRadio.waitFor();
    assert.equal(await sizeRadio.getAttribute("aria-checked"), "true");
    const predict = panel.getByRole("button", { name: "Run box prompt", exact: true });
    assert.equal(await predict.isEnabled(), false);
    if (!fromZoo) await panel.getByRole("button", { name: download ? variant.downloadButton : "Choose checkpoint", exact: true }).click();
    await panel.getByText(variant.readyText, { exact: true }).waitFor({ timeout: download ? 300_000 : 120_000 });
    assert.equal(await predict.isEnabled(), false);

    report.stage = "Choose the frozen native XYXY box";
    await panel.getByText("Enter box coordinates", { exact: true }).click();
    for (const [i, name] of ["X start", "Y start", "X end", "Y end"].entries()) {
      await panel.getByLabel(name, { exact: true }).fill(String(field.box[i]));
    }
    await panel.getByRole("button", { name: "Apply box", exact: true }).click();
    assert.equal(await panel.getByLabel("X start", { exact: true }).isVisible(), false);
    const boxSummary = `XYXY [${field.box.join(", ")}], zero-based pixel centres`;
    await panel.getByText(boxSummary, { exact: true }).waitFor();
    await page.screenshot({ path: path.join(output, "01-box-on-source.png") });

    const taskRequest = buildMicrosamTaskRequest({ sourceId: src.id, sourceSha, variant });
    const request = { source_id: src.id, task_request: taskRequest };

    report.stage = "Preview segmentation and verify stale preview clearing";
    report.preview = await inspectNativePreview(page, panel, "microsam", output);
    const previewRecord = await page.evaluate(
      (job_id) => window.lociResearch.execute("task_preview_get", { job_id }),
      report.preview.job_id,
    );
    validateMicrosamPreviewReceipt(previewRecord.preview.output.receipt, variant, oracle);
    const previewRegion = panel.getByRole("region", { name: "Segmentation preview", exact: true });
    await previewRegion.waitFor({ state: "visible" });

    // Switching variant must preserve the box, clear the stale preview, and isolate checkpoints.
    await panel.getByRole("radio", { name: variant.altRadioLabel, exact: true }).click();
    await panel.getByText(boxSummary, { exact: true }).waitFor();
    assert.equal(await previewRegion.count(), 0, "Stale preview was not cleared on variant switch.");
    assert.equal(await predict.isEnabled(), false, "Uninstalled alternate variant must not enable Run box prompt.");
    assert.equal(
      await panel.getByRole("button", { name: "Preview segmentation", exact: true }).isEnabled(),
      false,
      "Uninstalled alternate variant must not enable Preview segmentation.",
    );
    await sizeRadio.click();
    await panel.getByText(boxSummary, { exact: true }).waitFor();
    await panel.getByText(variant.readyText, { exact: true }).waitFor();
    assert.equal(await previewRegion.count(), 0, "Stale preview reappeared after returning to target variant.");
    assert.equal(await predict.isEnabled(), true);
    report.preserved_box = true;
    report.stale_preview_cleared = true;
    report.variant_isolated = true;

    if (cancelFirst) {
      report.stage = "Cancel the first running box prompt";
      await predict.click();
      const active = await waitForSnapshot(
        page,
        (s) => s?.jobs.some((j) => j.operation === OPERATION && j.state === "running"),
        "running µSAM box prompt",
      );
      const job = active.jobs.find((j) => j.operation === OPERATION && j.state === "running");
      assert.deepEqual(job.request, request);
      await panel.getByRole("button", { name: "Cancel box prompt", exact: true }).click();
      const stopped = await waitForSnapshot(
        page,
        (s) => s?.jobs.some((j) => j.id === job.id && j.state === "cancelled"),
        "cancelled µSAM job",
        120_000,
      );
      report.cancelled_job = stopped.jobs.find((j) => j.id === job.id);
      assert.equal(report.cancelled_job.cancel_requested, true);
      assert.deepEqual(report.cancelled_job.result_ids, []);
      assert.deepEqual(stopped.results, []);
      await panel.getByText("Box prompt cancelled.", { exact: true }).waitFor();
    }

    if (compare) {
      const { inspectMaskPair } = await import("./microsam-overlay.qa.mjs");
      const viewer = page.locator(`[data-viewer-source="${src.id}"]`);
      const act = name => panel.getByRole("button", { name, exact: true }).click();
      const choose = size => panel.getByRole("radio", { name: size.radioLabel, exact: true }).click();
      const [tiny, large] = others.map(item => item.size);
      const comparisons = report.comparisons = [];
      const preview = async (size, tag) => {
        report.stage = `Compare ${size.radioLabel} on the native grid`;
        await panel.getByText(size.readyText, { exact: true }).waitFor({ timeout: 120_000 });
        await panel.getByText(boxSummary, { exact: true }).waitFor();
        const folder = path.join(output, tag);
        await fs.mkdir(folder);
        const observed = await inspectNativePreview(page, panel, "microsam", folder);
        const stored = await page.evaluate(id => window.lociResearch.execute("task_preview_get", { job_id: id }), observed.job_id);
        assert.ok(!("mask_yx_lsb" in stored.preview.output));
        validateMicrosamPreviewReceipt(stored.preview.output.receipt, size,
          size === variant ? oracle : others.find(i => i.size === size).oracle);
        await panel.getByRole("button", { name: `Save ${size.radioLabel} mask`, exact: true }).waitFor();
      };
      await act("Focus box");
      await preview(variant, "pin");
      await act("Pin Base for comparison");
      for (const active of [tiny, large]) {
        await choose(active);
        assert.equal(await previewRegion.count(), 0);
        await act("Choose checkpoint");
        await preview(active, active.short);
        comparisons.push(await inspectMaskPair({ page, panel, viewer, output, ref: variant, active }));
      }
      await act("Unpin Base");
      await act("Pin Large for comparison");
      await choose(tiny);
      await preview(tiny, "lt");
      comparisons.push(await inspectMaskPair({ page, panel, viewer, output, ref: large, active: tiny }));
      await choose(variant);
      await preview(variant, "lb");
      comparisons.push(await inspectMaskPair({ page, panel, viewer, output, ref: large, active: variant }));
      // Also test saving the chosen checkpoint while the other one is visible.
      await panel.getByRole("region", { name: "Mask comparison" }).getByRole("button", { name: "Large", exact: true }).click();
      taskRequest.expected_mask_sha256 = variant.maskSha256;
    }

    report.stage = "Run and inspect the native mask";
    if (compare) await panel.getByRole("button", { name: "Save Base mask", exact: true }).click();
    else await predict.click();
    const after = await waitForSnapshot(
      page,
      (s) => s?.results.length === 1 && s.jobs.some((j) => j.operation === OPERATION && j.state === "succeeded"),
      "saved µSAM mask",
      variant.runTimeoutMs,
    );
    const [result] = after.results;
    report.job = after.jobs.find((j) => j.operation === OPERATION && j.state === "succeeded");
    assert.deepEqual(report.job.request, request);
    assert.deepEqual(report.job.result_ids, [result.id]);
    assert.match(report.job.request_key, /^microsam-run:[a-f0-9-]{36}$/u);
    if (cancelFirst) {
      assert.equal(report.job.request_hash, report.cancelled_job.request_hash);
      assert.notEqual(report.job.request_key, report.cancelled_job.request_key);
    }
    await panel.getByRole("button", { name: "Open saved mask", exact: true }).click();
    await waitForOverlay(page, result, src.id);
    report.result = await inspectRecord(page, result, src.id);
    await page.screenshot({ path: path.join(output, "02-saved-mask.png") });

    report.stage = "Save study and verify retained pixels, preview contour, and measurements";
    const session = await page.evaluate(() => window.lociResearch.sessionState());
    await fileMenuAction(page, "Save study");
    await waitForSavedStudyCopy(page, saved, session);
    report.preview.comparison = await compareNativePreview(python, "microsam", saved, output, report.preview);
    const verified = await readOracle(saved);
    report.saved = verified.study;
    assert.equal(report.saved.id, result.id);
    assert.equal(report.saved.revision_hash, result.revision_hash);
    assert.deepEqual(report.saved.arrays, result.arrays);
    assert.deepEqual(report.saved.receipt, report.result.receipt);
    assertRowsMatch(report.result.row, verified.row);
    assert.deepEqual((await dialogCalls(app)).map((c) => c.title), [...pickers.map((p) => p.title), "Save research study as"]);
    await close(app);
    app = undefined;

    report.stage = "Cold offline reopen from an isolated profile without checkpoints";
    const cold = await start("cold-profile", [{ title: open, property: "openDirectory", file: saved }], undefined, {
      allowDownload: false,
    });
    await cold.getByRole("button", { name: "Open study", exact: true }).click();
    const reopened = await waitForSnapshot(
      cold,
      (s) => s?.project.project_id === before.project.project_id && s.results.length === 1,
      `cold-reopened ${field.name} study`,
    );
    const [restored] = reopened.results;
    const savedSelection = reopened.selections.find((item) => item.id === src.id);
    assert.equal(savedSelection?.data?.result_id, result.id);
    assert.equal(savedSelection?.data?.revision_hash, result.revision_hash);
    const layers = cold.getByRole("button", { name: "Layers & results", exact: true });
    if (await layers.getAttribute("aria-expanded") !== "true") await layers.click();
    await cold.locator(`button[data-result-id="${restored.id}"]`).click();
    await waitForOverlay(cold, restored, src.id);
    assert.deepEqual(await inspectRecord(cold, restored, src.id), report.result);
    assert.deepEqual(
      reopened.jobs.filter((j) => j.operation === OPERATION),
      after.jobs.filter((j) => j.operation === OPERATION),
    );
    assert.deepEqual((await dialogCalls(app)).map((c) => c.title), [open]);
    const coldStatus = await cold.evaluate((id) => window.lociResearch.microsamStatus(id), variant.id);
    assert.equal(coldStatus.model_id, variant.id);
    assert.equal(coldStatus.model_ready, false, "Cold offline profile must not have µSAM weights installed.");
    assert.equal(coldStatus.ready, false);
    assert.deepEqual(await fs.readdir(path.join(output, "cold-profile", "user-data", "models")), []);
    assert.equal(await sha256File(source), sourceSha);
    report.cold_reopened = true;
    report.offline_verified = true;
    report.status = "passed";
    return report;
  } catch (error) {
    if (app) {
      const p = await app.firstWindow().catch(() => null);
      if (p) await p.screenshot({ path: path.join(output, "error.png"), timeout: 3000 }).catch(() => {});
    }
    report.status = "failed";
    report.error = String(error);
    throw error;
  } finally {
    await fs.writeFile(path.join(output, "report.json"), JSON.stringify(report, null, 2));
    if (app) await close(app);
  }
}

if (isDirectExecution(process.argv[1], import.meta.url)) {
  await runMicrosamNativeQa();
}
