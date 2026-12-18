import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const SUPPORTED_PACKAGED_PLATFORMS = Object.freeze(["darwin", "win32"]);

// Runs in the Electron main process. A Windows frame can round the requested
// client size at high DPI. Correct the measured offset once, then check CSS pixels.
export function adjustWindowsClient(win, { target, width, height }) {
  const [w, h] = target;
  if (Math.abs(width - w) > 2 || Math.abs(height - h) > 2) {
    throw new Error(`Unexpected client size ${width}x${height}`);
  }
  if (width !== w || height !== h) win.setContentSize(w + (w - width), h + (h - height));
}

export async function verifyWindowsClient(native, page, target) {
  await page.waitForFunction(([w, h]) => Math.abs(innerWidth - w) <= 2 && Math.abs(innerHeight - h) <= 2, target);
  const measured = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  await native.evaluate(adjustWindowsClient, { target, ...measured });
  await page.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, target);
}

function resolveTargetPlatform(options = {}) {
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? (options.platform === undefined ? process.arch : platform === "win32" ? "x64" : process.arch);
  return { platform, arch };
}

export function assertSupportedQaPlatform(options = {}) {
  const { platform, arch } = resolveTargetPlatform(options);
  const label = options.label ?? "Packaged QA";
  if (platform === "darwin") {
    return { platform, arch };
  }
  if (platform === "win32") {
    if (arch !== "x64") {
      throw new Error(`${label} requires Windows x64 (got ${platform}/${arch}).`);
    }
    return { platform, arch };
  }
  throw new Error(`${label} supports macOS and Windows x64 only (got ${platform}/${arch}).`);
}

export function resolvePackagedAppLayout(appPath, options = {}) {
  const { platform, arch } = assertSupportedQaPlatform({
    ...options,
    label: options.label ?? "Packaged app verification",
  });
  const pathApi = options.pathApi ?? path;
  const resolved = pathApi.resolve(appPath);
  if (platform === "darwin") {
    const resourcesDir = pathApi.join(resolved, "Contents", "Resources");
    return {
      platform,
      arch,
      appPath: resolved,
      resourcesDir,
      executable: pathApi.join(resolved, "Contents", "MacOS", "Loci"),
      worker: pathApi.join(resourcesDir, "loci-engine", "loci-engine"),
      asar: pathApi.join(resourcesDir, "app.asar"),
    };
  }
  const resourcesDir = pathApi.join(resolved, "resources");
  return {
    platform,
    arch,
    appPath: resolved,
    resourcesDir,
    executable: pathApi.join(resolved, "Loci.exe"),
    worker: pathApi.join(resourcesDir, "loci-engine", "loci-engine.exe"),
    asar: pathApi.join(resourcesDir, "app.asar"),
  };
}

export function resolveDefaultPackagedApp(desktopRoot, options = {}) {
  const { platform } = assertSupportedQaPlatform(options);
  const pathApi = options.pathApi ?? path;
  if (platform === "darwin") {
    return pathApi.join(desktopRoot, "..", ".loci", "builds", "current", "Loci.app");
  }
  return pathApi.join(desktopRoot, "out", "local-unsigned", "Loci-win32-x64");
}

export function resolveDevPython(projectRoot, options = {}) {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const pathApi = options.pathApi ?? path;
  if (env?.LOCI_QA_PYTHON) {
    return env.LOCI_QA_PYTHON;
  }
  return platform === "win32"
    ? pathApi.join(projectRoot, "engine", ".venv", "Scripts", "python.exe")
    : pathApi.join(projectRoot, "engine", ".venv", "bin", "python");
}

export function resolveQaRuntimeLayout({
  projectRoot,
  desktopRoot,
  packagedApp = null,
  platform = process.platform,
  arch,
  env = process.env,
  pathApi = path,
  label,
}) {
  const target = assertSupportedQaPlatform({ platform, arch, label });
  const python = resolveDevPython(projectRoot, { platform: target.platform, env, pathApi });
  if (packagedApp) {
    const layout = resolvePackagedAppLayout(packagedApp, {
      platform: target.platform,
      arch: target.arch,
      pathApi,
      label,
    });
    return {
      ...layout,
      packaged: true,
      mainArtifact: layout.asar,
      python,
    };
  }
  const executable = target.platform === "win32"
    ? pathApi.join(desktopRoot, "node_modules", "electron", "dist", "electron.exe")
    : pathApi.join(desktopRoot, "node_modules", "electron", "dist", "Electron.app", "Contents", "MacOS", "Electron");
  return {
    platform: target.platform,
    arch: target.arch,
    packaged: false,
    appPath: null,
    resourcesDir: null,
    executable,
    worker: python,
    asar: null,
    mainArtifact: pathApi.join(desktopRoot, ".vite", "build", "main.cjs"),
    python,
  };
}

const SAFE_CMD_TOKEN = /^[A-Za-z0-9_./:=+-]+$/u;
const UNSAFE_CMD_CHARS = /[\r\n\0&|<>^%!"]/u;

function quoteCmdToken(token) {
  const value = String(token);
  if (UNSAFE_CMD_CHARS.test(value)) {
    throw new Error(`Unsafe character in Windows batch command argument: ${JSON.stringify(value)}`);
  }
  return SAFE_CMD_TOKEN.test(value) ? value : `"${value}"`;
}

export function resolveSpawnInvocation(command, args = [], options = {}) {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const execPath = options.execPath ?? process.execPath;
  if (platform !== "win32") {
    return { command, args, spawnOptions: {} };
  }
  const spawnOptions = { windowsHide: true };
  if (command === "node") {
    const resolvedNode = path.win32.basename(execPath).toLowerCase() === "node.exe"
      ? execPath
      : "node.exe";
    return { command: resolvedNode, args, spawnOptions };
  }
  if (command === "uv") {
    return { command: "uv.exe", args, spawnOptions };
  }
  if (command === "npm" || /\.(cmd|bat)$/iu.test(command)) {
    const batchCommand = command === "npm" ? "npm.cmd" : command;
    const comspec = env?.ComSpec || env?.COMSPEC || "cmd.exe";
    const commandLine = [batchCommand, ...args].map(quoteCmdToken).join(" ");
    return {
      command: comspec,
      args: ["/d", "/s", "/c", `"${commandLine}"`],
      spawnOptions: { ...spawnOptions, windowsVerbatimArguments: true },
    };
  }
  return { command, args, spawnOptions };
}

export function prepareElectronLaunchEnv(baseEnv = process.env) {
  const env = { ...baseEnv };
  delete env.ELECTRON_RUN_AS_NODE;
  return env;
}

export function preparePythonEnv(baseEnv = process.env) {
  return {
    ...baseEnv,
    PYTHONDONTWRITEBYTECODE: "1",
    PYTHONUTF8: "1",
  };
}

export function primaryModifierKey(platform = process.platform) {
  return platform === "darwin" ? "Meta" : "Control";
}

export async function applyBackgroundQaWindow(electronApp, env = process.env) {
  if (env?.LOCI_QA_BACKGROUND !== "1") return;
  await electronApp.evaluate(({ app, BrowserWindow }) => {
    for (const window of BrowserWindow.getAllWindows()) {
      window.setFocusable(false);
      window.blur();
    }
    if (typeof app.hide === "function") {
      app.hide();
    }
  });
}

export function isPathInside(parent, candidate, options = {}) {
  const platform = options.platform ?? process.platform;
  const pathApi = options.pathApi ?? path;
  const resolvedParent = pathApi.resolve(parent);
  const resolvedCandidate = pathApi.resolve(candidate);
  const left = platform === "win32" ? resolvedParent.toLowerCase() : resolvedParent;
  const right = platform === "win32" ? resolvedCandidate.toLowerCase() : resolvedCandidate;
  const relative = pathApi.relative(left, right);
  return relative === "" || (
    !pathApi.isAbsolute(relative) &&
    relative !== ".." &&
    !relative.startsWith(`..${pathApi.sep}`)
  );
}

export function isIsolatedEvidencePath(projectRoot, outputRoot, options = {}) {
  const pathApi = options.pathApi ?? path;
  if (!isPathInside(projectRoot, outputRoot, options)) return true;
  return isPathInside(pathApi.join(projectRoot, ".loci"), outputRoot, options);
}

export function isDirectExecution(argvPath, moduleUrl, options = {}) {
  if (!argvPath) return false;
  const platform = options.platform ?? process.platform;
  const pathApi = options.pathApi ?? path;
  const left = pathApi.resolve(argvPath);
  const right = pathApi.resolve(fileURLToPath(moduleUrl, { windows: platform === "win32" }));
  return platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right;
}

export function canonicalJson(value) {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item === undefined ? null : item)).join(",")}]`;
  }
  const entries = Object.keys(value)
    .filter((key) => value[key] !== undefined)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`);
  return `{${entries.join(",")}}`;
}

export function computeReceiptSha256(receipt) {
  const { receipt_sha256: _sha, receipt_path: _path, ...payload } = receipt;
  return createHash("sha256").update(canonicalJson(payload)).digest("hex");
}

export function qaPlatformLabel(platform = process.platform, arch = process.arch) {
  if (platform === "win32") return `Windows ${arch}`;
  if (platform === "darwin") return "macOS";
  return `${platform}/${arch}`;
}

// Build from an allowlist. Packaged workers get their actual model root from
// Electron's isolated userData directory, independent of inherited model paths.
export function modelQaEnvironment(profile, platform, base = process.env) {
  const windows = platform === "win32";
  const paths = windows ? path.win32 : path.posix;
  const home = paths.join(profile, "home");
  const temp = paths.join(profile, "tmp");
  const cache = paths.join(profile, "cache");
  const env = preparePythonEnv({
    HOME: home, TMP: temp, TEMP: temp, TMPDIR: temp, XDG_CACHE_HOME: cache,
    PATH: "/usr/bin:/bin:/usr/sbin:/sbin", LOCI_QA_SKIP_SETUP: "1",
    HF_HUB_OFFLINE: "1", TRANSFORMERS_OFFLINE: "1", ORT_DISABLE_TELEMETRY: "1",
  });
  const directories = [home, temp, cache];
  if (windows) {
    const systemRoot = Object.entries(base).find(([key]) => key.toUpperCase() === "SYSTEMROOT")?.[1];
    assert.ok(systemRoot && paths.isAbsolute(systemRoot), "Set Windows SystemRoot before running packaged model QA.");
    const system32 = paths.join(systemRoot, "System32");
    Object.assign(env, {
      SystemRoot: systemRoot, WINDIR: systemRoot, ComSpec: paths.join(system32, "cmd.exe"),
      PATH: [system32, systemRoot, paths.join(system32, "Wbem")].join(";"),
      USERPROFILE: home, APPDATA: paths.join(home, "Roaming"), LOCALAPPDATA: paths.join(home, "Local"),
    });
    // Preserve only a deliberate loopback refusal, never a credentials-bearing system proxy.
    if (base.HTTPS_PROXY === "http://127.0.0.1:9") {
      env.HTTP_PROXY = env.HTTPS_PROXY = env.ALL_PROXY = base.HTTPS_PROXY;
      env.NO_PROXY = "";
    }
    directories.push(env.APPDATA, env.LOCALAPPDATA);
  } else {
    for (const key of ["LOCI_QA_SECONDARY_DISPLAY", "LOCI_QA_SECONDARY_DISPLAY_ID"]) {
      if (base[key]) env[key] = base[key];
    }
  }
  return { env, directories };
}

// Separate from the app's install plan. The regression test checks these totals
// against the corresponding interpreter, uv archive and all locked wheels.
export function optionalRuntimeBytes(profile, options = {}) {
  const { platform } = assertSupportedQaPlatform(options);
  const windows = platform === "win32";
  switch (profile) {
    case "stardist": return windows ? 602_978_828 : 432_214_228;
    case "spotiflow": return windows ? 327_643_356 : 288_728_715;
    case "plantseg": return windows ? 203_843_515 : 171_476_687;
    default: throw new Error("Unknown optional CPU runtime");
  }
}

export function optionalRuntimePython(directory, platform = process.platform) {
  return platform === "win32" ? path.win32.join(directory, "python", "python.exe")
    : path.posix.join(directory, "bin", "python");
}
