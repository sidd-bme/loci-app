import { isSpecialist, specialistStatus } from "../shared/specialists";
import { isMicrosamId, MICROSAM_ID } from "../shared/microsam";
import { MICROSAM_OPTIONS, microsamZooEntry } from "../shared/microsam-zoo-family";
import { CELLPOSE_ZOO_FAMILY, cellposeZooEntry } from "../shared/cellpose-zoo-family";
import type { CellposeStatus, LociDesktopApi } from "../shared/contracts";
import { MODEL_LIBRARY_ENTRIES, PUMA_CONVERSION_RECEIPT_SHA256, type ModelLibrarySelectionId } from "../shared/model-library";
import { CELLPOSE_RUNTIME_VERSION } from "../shared/model-registry";
import { checkedNativeZooStatus } from "../shared/native-zoo";
import { NUCLEI_MODEL_INSTALL } from "../shared/nuclei-model-install";
import { ORGANOID_POSITIONS_MODEL_ID } from "../shared/organoid-positions";
import type { ResearchDesktopApi, ResearchTissueProfiles } from "../shared/research-contracts";
import { findInstalledNucleiModel } from "./NucleiModelInstallControl";

export type CapabilityApi = Partial<Pick<ResearchDesktopApi,
  "openImages" | "openVolumeImage" | "inspectVendor" | "convertVendor" | "execute" | "computeTargets" |
  "plantsegStatus" | "plantsegSupported" | "tapenadeStatus" | "tapenadeSupported" |
  "stardist2dStatus" | "stardist2dSupported" | "spotiflowStatus" | "organoidPositionsStatus" |
  "microsamStatus" | "instansegStatus" | "carePlanariaStatus" | "nativeZooStatus" | "specialistStatus" |
  "mindGrabSupported" | "mindGrabRuntimeStatus" | "dynacellStatus"
>>;

export interface Availability {
  label: string;
  note?: string;
}
export type ModelCheck = Availability | (() => Promise<Availability>);
export const checkFailed = { label: "Check failed", note: "Try again or review setup in the tool." };
const disabled = { label: "Disabled", note: "Setup is unavailable in this window." };
const incompatible = { label: "Incompatible", note: "Local execution is unsupported on this platform." };
const repair = { label: "Repair needed", note: "Check the local files before using this model." };
const missing = { label: "Missing weights" };
const installed = { label: "Installed here" };
const runtime = { label: "Runtime needed" };

// Each selectable checkpoint has independent files even when the gallery shares one family.
export const profiles = MODEL_LIBRARY_ENTRIES.flatMap(entry => {
  const ids: ModelLibrarySelectionId[] = entry.id === "cellpose-sam-v2"
    ? [entry.id, "cellpose-sam"] : entry.id === MICROSAM_ID ? MICROSAM_OPTIONS.map(item => item.id) : [entry.id];
  return ids.map(id => ({ id, entry: id === "cellpose-sam" ? cellposeZooEntry(entry, id) : isMicrosamId(id) ? microsamZooEntry(entry, id) : entry }));
});

type LocalSetup = {
  platform_supported?: boolean; model_present?: boolean; model_id?: string;
  model_ready: boolean; runtime_ready: boolean; ready: boolean;
};

// The desktop bridge has already checked each model-specific identity and reduced
// several responses to booleans. A false verification alone cannot prove absence.
function localSetup(s: LocalSetup, expectedId?: string): Availability {
  if ((expectedId && s.model_id !== expectedId) ||
      typeof s.runtime_ready !== "boolean" || typeof s.model_ready !== "boolean" ||
      (s.platform_supported !== undefined && typeof s.platform_supported !== "boolean") ||
      (s.model_present === false && s.model_ready)) return checkFailed;
  if (s.platform_supported === false) return incompatible;
  if (s.ready !== (s.runtime_ready && s.model_ready)) return checkFailed;
  if (s.ready) return installed;
  if (s.model_present && !s.model_ready) return repair;
  if (!s.model_ready) return {
    label: s.model_present === false ? missing.label : "Weights needed",
    note: s.runtime_ready ? "Supply verified weights." : "Check both the runtime and weights.",
  };
  return runtime;
}

function cellpose(id: CellposeStatus["profileId"], s: CellposeStatus): Availability {
  const expected = CELLPOSE_ZOO_FAMILY[id];
  if (s.profileId !== id || s.model.artifactId !== expected.checkpoint ||
      s.model.expectedSha256 !== expected.sha256 || s.model.expectedSizeBytes !== expected.bytes ||
      s.package.requiredVersion !== CELLPOSE_RUNTIME_VERSION || s.ready !== (s.code === "ready")) return checkFailed;
  switch (s.code) {
    case "ready": return s.package.exact && s.package.installedVersion === CELLPOSE_RUNTIME_VERSION &&
      s.model.present && s.model.verified ? installed : checkFailed;
    case "package-version-mismatch": return { label: "Incompatible", note: `Requires Cellpose ${CELLPOSE_RUNTIME_VERSION}.` };
    case "package-missing": return runtime;
    case "model-missing": return !s.model.present && !s.model.verified ? missing : checkFailed;
    case "runtime-import-failed": return { label: "Repair needed", note: "The Cellpose runtime failed to load." };
    case "model-size-mismatch": case "model-hash-mismatch": case "model-invalid": case "model-unverified": return repair;
    default: return checkFailed;
  }
}

function nuclei(value: unknown): Availability {
  const models = (value as { models?: Record<string, unknown>[] })?.models;
  if (!Array.isArray(models) || models.some(item =>
    !item || typeof item.model_id !== "string" || !item.model_id ||
    typeof (item.package as { package_sha256?: string })?.package_sha256 !== "string")) return checkFailed;
  const match = findInstalledNucleiModel(models);
  if (match?.state === "ready") return { ...installed, note: "Available in this study." };
  if (match?.state === "reimport-required") return { label: "Repair needed", note: "Reimport the package in this study." };
  if (models.some(item => (item.package as { package_sha256: string }).package_sha256 === NUCLEI_MODEL_INSTALL.packageSha256))
    return checkFailed;
  return { label: "Package needed", note: "Add the ONNX package to this study." };
}

function tissue(value: unknown, expectedHash: string | null): Availability {
  const entries = (value as ResearchTissueProfiles)?.profiles;
  if (!Array.isArray(entries) || entries.length !== 1) return checkFailed;
  const { profile, store, runtime: environment } = entries[0];
  if (profile.schema !== "loci.tissue-model-profile/v1" || store.schema !== "loci.puma-store-status/v1" ||
      profile.id !== "puma-tissue-cpu" || store.profile_id !== profile.id || !/^[0-9a-f]{64}$/.test(profile.contract_sha256) ||
      store.profile_contract_sha256 !== profile.contract_sha256 || !expectedHash ||
      profile.model.sha256 !== expectedHash || store.weights_sha256 !== expectedHash ||
      profile.model.conversion_receipt_sha256 !== PUMA_CONVERSION_RECEIPT_SHA256 ||
      store.conversion_receipt_sha256 !== PUMA_CONVERSION_RECEIPT_SHA256 ||
      store.provisioned !== ["provisioned-unverified", "verified"].includes(store.state) ||
      store.files_verified !== (store.state === "verified")) return checkFailed;
  if (store.state === "invalid") return repair;
  if (environment.status === "mismatch") return { label: "Incompatible", note: "Runtime versions differ from the profile." };
  if (store.state === "missing") return missing;
  if (environment.status === "missing") return runtime;
  if (environment.status !== "metadata-matches-unverified") return checkFailed;
  if (store.provisioned)
    return { label: "Files present", note: "Verify compatibility in the epidermis tool." };
  return checkFailed;
}

function fileStatus(value: string, component: "Weights" | "Runtime"): Availability {
  switch (value) {
    case "unsupported": return incompatible;
    case "installing": return { label: "Installing" };
    case "damaged": return repair;
    case "missing": return component === "Weights" ? missing : runtime;
    case "ready": return { ...installed, note: `${component} verified.` };
    default: return checkFailed;
  }
}

export function modelCheck({ id, entry }: typeof profiles[number], api: CapabilityApi,
  getCellposeStatus?: LociDesktopApi["getCellposeStatus"]): ModelCheck {
  if (entry.filterGroup === "external") return { label: "External result" };
  const local = (read?: () => Promise<LocalSetup>, supported?: boolean, expectedId?: string): ModelCheck =>
    supported === false ? incompatible : read ? async () => localSetup(await read(), expectedId) : disabled;
  if (isSpecialist(id)) {
    const read = api.specialistStatus;
    return read ? local(async () => specialistStatus(id, await read(id)), undefined, id) : disabled;
  }
  const { execute, nativeZooStatus, mindGrabRuntimeStatus, dynacellStatus } = api;
  if (isMicrosamId(id)) {
    const read = api.microsamStatus;
    return local(read && id !== MICROSAM_ID ? () => read(id) : read, undefined, id);
  }
  switch (id) {
    case "cellpose-sam": case "cellpose-sam-v2":
      return getCellposeStatus ? async () => cellpose(id, await getCellposeStatus(id)) : disabled;
    case "bioimageio-nuclei-boundary-onnx":
      return execute ? async () => nuclei(await execute("model_list", {})) : disabled;
    case "puma-tissue-cpu":
      return execute ? async () => tissue(await execute("tissue_model_profiles", {}), entry.artifact.sha256) : disabled;
    case "livecell-phase-contrast": case "mouse-embryo-live-3d": {
      const key = id === "livecell-phase-contrast" ? "livecell" : "embryo";
      return nativeZooStatus ? async () => localSetup(checkedNativeZooStatus(key, await nativeZooStatus(key))) : disabled;
    }
    case "instanseg-fluorescence": return local(api.instansegStatus);
    case "stardist-2d-versatile-fluo": return local(api.stardist2dStatus, api.stardist2dSupported);
    case "stardist-tapenade-3d": return local(api.tapenadeStatus, api.tapenadeSupported);
    case "plantseg-ovules-ds1x": return local(api.plantsegStatus, api.plantsegSupported, id);
    case "spotiflow-fluo-live": return local(api.spotiflowStatus);
    case "care-planaria-3d": return local(api.carePlanariaStatus, undefined, id);
    case "organoidtracker-2": return local(api.organoidPositionsStatus, undefined, ORGANOID_POSITIONS_MODEL_ID);
    case "dynacell-ipsc-nucleus":
      return dynacellStatus ? async () => fileStatus(await dynacellStatus(), "Weights") : disabled;
    case "mindgrab":
      if (api.mindGrabSupported === false) return incompatible;
      return mindGrabRuntimeStatus ? async () => fileStatus(await mindGrabRuntimeStatus(), "Runtime") : disabled;
    default: return disabled;
  }
}

/** Only summarize application targets. Study profiles may describe different
 * revisions of the same host. A saved worker check says nothing about a queue. */
export function savedWorkers(value: unknown): Availability {
  const targets = (value as { targets?: unknown[] })?.targets;
  if (!Array.isArray(targets)) return checkFailed;
  if (!targets.length) return { label: "No saved targets", note: "Set up a target in Compute." };
  const checked: number[] = [];
  const ids = new Set<string>();
  for (const target of targets) {
    if (!target || typeof target !== "object") return checkFailed;
    const { id, revision, runtime_ready, readiness_checked_at } = target as Record<string, unknown>;
    if (typeof id !== "string" || !/^[a-f0-9]{32}$/.test(id) || ids.has(id) ||
        typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 1) return checkFailed;
    ids.add(id);
    if (runtime_ready === false && readiness_checked_at === null) continue;
    if (runtime_ready !== true || typeof readiness_checked_at !== "string" ||
        !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|\+00:00)$/.test(readiness_checked_at)) return checkFailed;
    const time = Date.parse(readiness_checked_at);
    if (!Number.isFinite(time) || time > Date.now() ||
        new Date(time).toISOString().slice(0, 19) !== readiness_checked_at.slice(0, 19)) return checkFailed;
    checked.push(time);
  }
  if (!checked.length) return { label: "Needs a check", note: "Test a saved worker in Compute." };
  const latest = new Date(Math.max(...checked)).toLocaleString();
  return {
    label: "Ready remotely",
    note: `Worker check passed on ${checked.length} of ${targets.length} saved targets. Last success on ${latest}. This check excludes queues and GPUs.`,
  };
}
