#!/usr/bin/env node
/**
 * Local macOS free-space preflight for heavy Loci build, packaging, and
 * packaged-regression workflows.
 *
 * Inspects immediately available space via statfs (excluding speculative
 * purgeable reclamation), groups paths sharing the same filesystem device so
 * combined peak demand is never double-counted, and applies conservative
 * capacity-aware reserves. Never deletes files, changes retention, or touches
 * the network.
 */

import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const GIB = 1024 ** 3;
export const MIB = 1024 ** 2;

export const LARGE_VOLUME_THRESHOLD_BYTES = 500 * GIB;
export const MEDIUM_VOLUME_THRESHOLD_BYTES = 100 * GIB;

export const WORKFLOW_PROFILES = Object.freeze({
  "build-engine": Object.freeze({
    full: Object.freeze({
      targetPeakBytes: 12 * GIB,
      tempPeakBytes: 2 * GIB,
    }),
    core: Object.freeze({
      // The core profile builds an isolated venv inside TMPDIR.
      targetPeakBytes: 4 * GIB,
      tempPeakBytes: 4 * GIB,
    }),
  }),
  "package-local": Object.freeze({
    default: Object.freeze({
      targetPeakBytes: 6 * GIB,
      tempPeakBytes: 3 * GIB,
    }),
  }),
  // Standalone Zoo QA uses fresh profiles under its output root. Check
  // additional peak space at each opt-in, including expanded runtime files.
  "model-zoo-qa": Object.freeze({
    full: Object.freeze({ targetPeakBytes: 5 * GIB, tempPeakBytes: 2 * GIB }),
    checkpoint: Object.freeze({ targetPeakBytes: 2 * GIB, tempPeakBytes: GIB }),
  }),
  "core-regressions-packaged": Object.freeze({
    default: Object.freeze({
      targetPeakBytes: 4 * GIB,
      tempPeakBytes: 2 * GIB,
    }),
  }),
});

export class StoragePreflightError extends Error {
  constructor(message, result) {
    super(message);
    this.name = "StoragePreflightError";
    this.code = result?.status === "unavailable"
      ? "LOCI_STORAGE_PREFLIGHT_UNAVAILABLE"
      : "LOCI_STORAGE_PREFLIGHT_BLOCKED";
    this.result = result;
  }
}

function isTruthyEnv(value) {
  if (typeof value !== "string") return false;
  const normalized = value.trim().toLowerCase();
  return normalized !== "" && normalized !== "0" && normalized !== "false";
}

function parseOptionalNonNegativeGib(env, name) {
  const raw = env[name];
  if (raw === undefined) return undefined;
  const trimmed = String(raw).trim();
  if (trimmed === "") {
    throw new Error(`${name} must be a non-negative finite number of GiB when set (got empty string).`);
  }
  const value = Number(trimmed);
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`${name} must be a non-negative finite number of GiB (got ${JSON.stringify(raw)}).`);
  }
  return value * GIB;
}

export function resolvePreflightMode(env = process.env, platform = process.platform) {
  const raw = env.LOCI_DISK_PREFLIGHT;
  if (raw !== undefined && String(raw).trim() !== "") {
    const normalized = String(raw).trim().toLowerCase();
    if (normalized === "off" || normalized === "0" || normalized === "false") {
      return { mode: "off", source: "env" };
    }
    if (normalized === "warn") {
      return { mode: "warn", source: "env" };
    }
    if (normalized === "enforce" || normalized === "1" || normalized === "true") {
      return { mode: "enforce", source: "env" };
    }
    throw new Error(
      `Invalid LOCI_DISK_PREFLIGHT value ${JSON.stringify(raw)}: expected off, warn, enforce, 0, or 1.`,
    );
  }
  if (platform !== "darwin") {
    return { mode: "off", source: "non-darwin" };
  }
  if (isTruthyEnv(env.CI) || isTruthyEnv(env.GITHUB_ACTIONS)) {
    return { mode: "off", source: "ci" };
  }
  return { mode: "warn", source: "default-darwin" };
}

export function resolveThresholdOverrides(env = process.env) {
  const reserveBytes = parseOptionalNonNegativeGib(env, "LOCI_DISK_RESERVE_GIB");
  const warnBytes = parseOptionalNonNegativeGib(env, "LOCI_DISK_WARN_GIB");
  if (reserveBytes !== undefined && warnBytes !== undefined && warnBytes < reserveBytes) {
    throw new Error(
      `LOCI_DISK_WARN_GIB (${formatBytes(warnBytes)}) must be at least LOCI_DISK_RESERVE_GIB (${formatBytes(reserveBytes)}).`,
    );
  }
  return { reserveBytes, warnBytes };
}

export function resolveWorkflowPeaks(workflow, profile) {
  if (!Object.hasOwn(WORKFLOW_PROFILES, workflow)) {
    throw new Error(
      `Unknown storage preflight workflow ${JSON.stringify(workflow)}: expected ${Object.keys(WORKFLOW_PROFILES).join(", ")}.`,
    );
  }
  const profiles = WORKFLOW_PROFILES[workflow];
  const selectedProfile = profile ?? (Object.hasOwn(profiles, "default") ? "default" : "full");
  if (!Object.hasOwn(profiles, selectedProfile)) {
    throw new Error(
      `Unknown profile ${JSON.stringify(selectedProfile)} for workflow ${workflow}: expected ${Object.keys(profiles).join(", ")}.`,
    );
  }
  return { profile: selectedProfile, ...profiles[selectedProfile] };
}

export function computeThresholds({ totalBytes, role, overrides = {} }) {
  if (!Number.isFinite(totalBytes) || totalBytes <= 0) {
    throw new Error(`Volume capacity must be a positive finite number (got ${totalBytes}).`);
  }
  if (role !== "target" && role !== "temp") {
    throw new Error(`Volume role must be "target" or "temp" (got ${JSON.stringify(role)}).`);
  }

  let reserveBytes;
  let warnBytes;
  if (totalBytes >= LARGE_VOLUME_THRESHOLD_BYTES) {
    reserveBytes = 50 * GIB;
    warnBytes = 100 * GIB;
  } else if (totalBytes >= MEDIUM_VOLUME_THRESHOLD_BYTES) {
    if (role === "target") {
      reserveBytes = 20 * GIB;
      warnBytes = 40 * GIB;
    } else {
      reserveBytes = 15 * GIB;
      warnBytes = 30 * GIB;
    }
  } else if (role === "target") {
    reserveBytes = Math.min(10 * GIB, Math.floor(totalBytes * 0.15));
    warnBytes = Math.min(20 * GIB, Math.floor(totalBytes * 0.30));
  } else {
    reserveBytes = Math.min(8 * GIB, Math.floor(totalBytes * 0.10));
    warnBytes = Math.min(16 * GIB, Math.floor(totalBytes * 0.25));
  }

  if (role === "target") {
    if (overrides.reserveBytes !== undefined) reserveBytes = overrides.reserveBytes;
    if (overrides.warnBytes !== undefined) warnBytes = overrides.warnBytes;
    if (warnBytes < reserveBytes) warnBytes = reserveBytes;
  }

  return { reserveBytes, warnBytes };
}

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes)) return "unknown";
  const sign = bytes < 0 ? "-" : "";
  const abs = Math.abs(bytes);
  if (abs >= GIB) {
    return `${sign}${(abs / GIB).toFixed(1)} GiB`;
  }
  return `${sign}${(abs / MIB).toFixed(0)} MiB`;
}

export async function probeVolume(targetPath, fsImpl = fs) {
  if (typeof targetPath !== "string" || targetPath.trim() === "") {
    throw new Error("Storage preflight target path must be a non-empty string.");
  }
  let current = path.resolve(targetPath);
  while (true) {
    let resolved;
    try {
      resolved = await fsImpl.realpath(current);
    } catch (error) {
      if (error?.code === "ENOENT") {
        const parent = path.dirname(current);
        if (parent === current) {
          return {
            ok: false,
            targetPath,
            error: `No existing ancestor directory found for ${targetPath}.`,
          };
        }
        current = parent;
        continue;
      }
      return {
        ok: false,
        targetPath,
        error: `Unable to resolve ${current}: ${error instanceof Error ? error.message : String(error)}`,
      };
    }

    if (typeof fsImpl.statfs !== "function") {
      return {
        ok: false,
        targetPath,
        resolvedPath: resolved,
        error: "Filesystem capacity probe (fs.statfs) is unavailable in this runtime.",
      };
    }

    try {
      const [stat, statfs] = await Promise.all([
        fsImpl.stat(resolved),
        fsImpl.statfs(resolved),
      ]);
      const bsize = Number(statfs?.bsize);
      const blocks = Number(statfs?.blocks);
      const bavail = Number(statfs?.bavail);
      if (
        stat?.dev === undefined ||
        stat?.dev === null ||
        !Number.isFinite(Number(stat.dev)) ||
        !Number.isFinite(bsize) ||
        !Number.isFinite(blocks) ||
        !Number.isFinite(bavail) ||
        bsize <= 0 ||
        blocks <= 0 ||
        bavail < 0 ||
        bavail > blocks
      ) {
        return {
          ok: false,
          targetPath,
          resolvedPath: resolved,
          error: `Filesystem capacity probe returned invalid metrics for ${resolved}.`,
        };
      }
      const totalBytes = bsize * blocks;
      const availableBytes = bsize * bavail;
      if (!Number.isFinite(totalBytes) || !Number.isFinite(availableBytes)) {
        return {
          ok: false,
          targetPath,
          resolvedPath: resolved,
          error: `Filesystem capacity probe overflowed for ${resolved}.`,
        };
      }
      return {
        ok: true,
        targetPath,
        resolvedPath: resolved,
        deviceId: String(stat.dev),
        totalBytes,
        availableBytes,
      };
    } catch (error) {
      return {
        ok: false,
        targetPath,
        resolvedPath: resolved,
        error: `Unable to inspect free space for ${resolved}: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }
}

function validateByteInput(value, label) {
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`${label} must be a non-negative finite byte count (got ${value}).`);
  }
}

function describeVolumeLine(volume) {
  const roleLabel = volume.roles.includes("target") && volume.roles.includes("temp")
    ? "target+temp (same volume)"
    : volume.roles[0];
  const paths = volume.entries.map((entry) => entry.resolvedPath).join(", ");
  const shortfall = Math.max(0, volume.reserveBytes - volume.projectedFreeBytes);
  const parts = [
    `${roleLabel} [${paths}]`,
    `available ${formatBytes(volume.availableBytes)}`,
    `expected peak ${formatBytes(volume.expectedPeakBytes)}`,
    `projected ${formatBytes(volume.projectedFreeBytes)}`,
    `reserve ${formatBytes(volume.reserveBytes)}`,
    `warn ${formatBytes(volume.warnBytes)}`,
    `capacity ${formatBytes(volume.totalBytes)}`,
  ];
  if (shortfall > 0) {
    parts.push(`shortfall ${formatBytes(shortfall)}`);
  }
  return parts.join("; ");
}

function remediationHint(mode) {
  const modeHint = mode === "enforce"
    ? "Set LOCI_DISK_PREFLIGHT=warn to continue with warnings or LOCI_DISK_PREFLIGHT=off to bypass."
    : "Set LOCI_DISK_PREFLIGHT=enforce to block runs that fall below reserve, or LOCI_DISK_PREFLIGHT=off to silence.";
  return (
    "Free disk space manually (for example old build outputs, caches, or unused worktrees) " +
    "or point TMPDIR / --output-root to a volume with more headroom. " +
    "statfs reports immediately available space without relying on purgeable reclamation. " +
    `Loci never deletes files automatically. ${modeHint}`
  );
}

export async function checkMacStoragePreflight({
  workflow,
  profile,
  targetPath,
  tempPath,
  targetPeakBytes,
  tempPeakBytes,
  env = process.env,
  platform = process.platform,
  fsImpl = fs,
  throwOnBlock = true,
} = {}) {
  const { mode, source } = resolvePreflightMode(env, platform);
  const overrides = resolveThresholdOverrides(env);
  const workflowPeaks = resolveWorkflowPeaks(workflow, profile);
  const resolvedTargetPeak = targetPeakBytes ?? workflowPeaks.targetPeakBytes;
  const resolvedTempPeak = tempPeakBytes ?? workflowPeaks.tempPeakBytes;
  validateByteInput(resolvedTargetPeak, "targetPeakBytes");
  validateByteInput(resolvedTempPeak, "tempPeakBytes");

  const effectiveTarget = targetPath;
  const effectiveTemp = tempPath ?? (env.TMPDIR && String(env.TMPDIR).trim() !== "" ? env.TMPDIR : os.tmpdir());
  if (typeof effectiveTarget !== "string" || effectiveTarget.trim() === "") {
    throw new Error("targetPath must be a non-empty string.");
  }
  if (typeof effectiveTemp !== "string" || effectiveTemp.trim() === "") {
    throw new Error("tempPath must be a non-empty string.");
  }

  if (mode === "off" || platform !== "darwin") {
    return {
      ok: true,
      status: "skipped",
      mode,
      reason: platform !== "darwin" ? "non-darwin" : source,
      workflow,
      profile: workflowPeaks.profile,
      volumes: [],
      unavailable: [],
      messages: [],
    };
  }

  const specs = [
    { role: "target", path: effectiveTarget, expectedPeakBytes: resolvedTargetPeak },
    { role: "temp", path: effectiveTemp, expectedPeakBytes: resolvedTempPeak },
  ];

  const probes = await Promise.all(specs.map(async (spec) => ({
    ...spec,
    probe: await probeVolume(spec.path, fsImpl),
  })));

  const groups = new Map();
  const unavailable = [];
  for (const item of probes) {
    if (!item.probe.ok) {
      unavailable.push({
        role: item.role,
        path: item.path,
        error: item.probe.error,
      });
      continue;
    }
    const dev = item.probe.deviceId;
    const entry = {
      role: item.role,
      path: item.path,
      resolvedPath: item.probe.resolvedPath,
      expectedPeakBytes: item.expectedPeakBytes,
    };
    if (!groups.has(dev)) {
      groups.set(dev, {
        deviceId: dev,
        roles: [item.role],
        totalBytes: item.probe.totalBytes,
        availableBytes: item.probe.availableBytes,
        expectedPeakBytes: item.expectedPeakBytes,
        entries: [entry],
      });
    } else {
      const group = groups.get(dev);
      if (!group.roles.includes(item.role)) group.roles.push(item.role);
      group.availableBytes = Math.min(group.availableBytes, item.probe.availableBytes);
      group.totalBytes = Math.min(group.totalBytes, item.probe.totalBytes);
      group.expectedPeakBytes += item.expectedPeakBytes;
      group.entries.push(entry);
    }
  }

  const volumes = [];
  for (const group of groups.values()) {
    const effectiveRole = group.roles.includes("target") ? "target" : "temp";
    const { reserveBytes, warnBytes } = computeThresholds({
      totalBytes: group.totalBytes,
      role: effectiveRole,
      overrides,
    });
    const projectedFreeBytes = group.availableBytes - group.expectedPeakBytes;
    const status = projectedFreeBytes < reserveBytes
      ? "blocked"
      : projectedFreeBytes < warnBytes
        ? "warning"
        : "ok";
    volumes.push({
      ...group,
      effectiveRole,
      reserveBytes,
      warnBytes,
      projectedFreeBytes,
      status,
    });
  }

  const blockedVolumes = volumes.filter((v) => v.status === "blocked");
  const warningVolumes = volumes.filter((v) => v.status === "warning");
  const messages = [];

  for (const volume of blockedVolumes) {
    const prefix = mode === "enforce" ? "ERROR" : "WARNING";
    messages.push(
      `[${prefix}] Insufficient free space for ${workflow} (${workflowPeaks.profile}): ${describeVolumeLine(volume)}.`,
    );
  }
  for (const volume of warningVolumes) {
    messages.push(
      `[WARNING] Low projected free space for ${workflow} (${workflowPeaks.profile}): ${describeVolumeLine(volume)}.`,
    );
  }
  for (const miss of unavailable) {
    const prefix = mode === "enforce" ? "ERROR" : "WARNING";
    messages.push(
      `[${prefix}] Could not verify free space for ${miss.role} (${miss.path}): ${miss.error}`,
    );
  }

  let status = "ok";
  let ok = true;
  if (mode === "enforce" && blockedVolumes.length > 0) {
    status = "blocked";
    ok = false;
  } else if (mode === "enforce" && unavailable.length > 0) {
    status = "unavailable";
    ok = false;
  } else if (blockedVolumes.length > 0 || warningVolumes.length > 0 || unavailable.length > 0) {
    status = "warning";
    ok = true;
  }

  if (messages.length > 0) {
    messages.push(remediationHint(mode));
  }

  const result = {
    ok,
    status,
    mode,
    reason: source,
    workflow,
    profile: workflowPeaks.profile,
    volumes,
    unavailable,
    messages,
  };

  if (!ok && throwOnBlock) {
    throw new StoragePreflightError(messages.join("\n"), result);
  }
  return result;
}

export function parseCliArgs(args) {
  const parsed = {
    workflow: null,
    profile: undefined,
    targetPath: null,
    tempPath: undefined,
    json: false,
    help: false,
  };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    const readValue = (flag) => {
      if (arg === flag) {
        if (i + 1 >= args.length) throw new Error(`${flag} requires a value.`);
        return args[++i];
      }
      return arg.slice(flag.length + 1);
    };
    if (arg === "--help" || arg === "-h") {
      parsed.help = true;
    } else if (arg === "--json") {
      parsed.json = true;
    } else if (arg === "--workflow" || arg.startsWith("--workflow=")) {
      parsed.workflow = readValue("--workflow");
    } else if (arg === "--profile" || arg.startsWith("--profile=")) {
      parsed.profile = readValue("--profile");
    } else if (arg === "--target" || arg.startsWith("--target=")) {
      parsed.targetPath = readValue("--target");
    } else if (arg === "--temp" || arg.startsWith("--temp=")) {
      parsed.tempPath = readValue("--temp");
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return parsed;
}

async function main(cliArgs = process.argv.slice(2)) {
  let options;
  try {
    options = parseCliArgs(cliArgs);
    if (options.help) {
      console.log(`Usage: node scripts/mac-storage-preflight.mjs --workflow=<name> --target=<path> [--temp=<path>] [--profile=<name>] [--json]

Workflows:
  build-engine              profiles: full (default), core
  package-local             default profile
  core-regressions-packaged default profile
  model-zoo-qa              profiles: full (runtime and model, default), checkpoint

Environment:
  LOCI_DISK_PREFLIGHT       off|0|false, warn (default on local non-CI macOS), or enforce|1|true
  LOCI_DISK_RESERVE_GIB     optional non-negative target reserve override in GiB
  LOCI_DISK_WARN_GIB        optional non-negative target warning threshold override in GiB
`);
      return 0;
    }
    if (!options.workflow || !options.targetPath) {
      throw new Error("--workflow and --target are required.");
    }
  } catch (error) {
    console.error(`[ERROR] ${error instanceof Error ? error.message : String(error)}`);
    return 2;
  }

  try {
    const result = await checkMacStoragePreflight({
      workflow: options.workflow,
      profile: options.profile,
      targetPath: options.targetPath,
      tempPath: options.tempPath,
      throwOnBlock: false,
    });
    if (options.json) {
      console.log(JSON.stringify(result, null, 2));
    } else if (result.messages.length > 0) {
      for (const line of result.messages) console.error(line);
    }
    return result.ok ? 0 : 1;
  } catch (error) {
    console.error(`[ERROR] ${error instanceof Error ? error.message : String(error)}`);
    return 2;
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  main().then((code) => {
    process.exitCode = code;
  });
}
