import { CELLPOSE_ZOO_FAMILY } from "../../shared/cellpose-zoo-family";
import type { LociDesktopApi } from "../../shared/contracts";
import type { ManagedRuntimeInstallPlan, ManagedRuntimeInstallProgress } from "../../shared/managed-runtime-install";
import { isSpecialist, specialistStatus } from "../../shared/specialists";
import { checkedMicrosamStatus, isMicrosamId } from "../../shared/microsam";
import type { ModelLibrarySelectionId } from "../../shared/model-library";
import type { ResearchDesktopApi } from "../../shared/research-contracts";
import { checkedSpotiflow3DStatus, isSpotiflow3D } from "../../shared/spotiflow3d";
import { checkedSpotiflowStatus } from "../../shared/spotiflow";
import { checkedStarDist2DStatus } from "../../shared/stardist2d";
import { checkedProfile } from "../TissueModelPanel";

interface Files {
  platform_supported?: boolean;
  runtime_ready: boolean;
  model_ready: boolean;
  ready: boolean;
  installing?: boolean;
}

interface Step {
  install: () => Promise<unknown>;
  cancel: () => Promise<boolean>;
  progress?: () => Promise<ManagedRuntimeInstallProgress | null>;
}

export interface ZooInstaller {
  status: () => Promise<Files>;
  model: Step;
  runtime?: Step & { plan: () => Promise<ManagedRuntimeInstallPlan> };
}

const unknownSetup = "Couldn’t confirm the local model identity. Check again.";

function archiveStatus(state: string): Files {
  if (!["unsupported", "ready", "installing", "damaged", "missing"].includes(state)) throw Error(unknownSetup);
  return {
    platform_supported: state !== "unsupported", installing: state === "installing",
    runtime_ready: state !== "unsupported", model_ready: state === "ready", ready: state === "ready",
  };
}

// Only bind reviewed, profile-specific preload actions. Catalog metadata, links and
// files imported by the researcher never determine a URL, command or destination.
export function zooInstaller(
  id: ModelLibrarySelectionId, api: ResearchDesktopApi, native?: LociDesktopApi,
): ZooInstaller | null {
  if (isSpotiflow3D(id)) {
    const { spotiflow3DStatus: read, installSpotiflow3D: install, cancelSpotiflow3DDownload: cancel } = api;
    if (!read || !install || !cancel) return null;
    return {
      status: async () => checkedSpotiflow3DStatus(id, await read(id)),
      model: { install: async () => checkedSpotiflow3DStatus(id, await install(id)), cancel: () => cancel(id) },
    };
  }
  if (isSpecialist(id)) {
    const { specialistStatus: read, setupSpecialist: install, cancelSpecialistDownload: cancel } = api;
    if (!read || !install || !cancel) return null;
    return {
      status: async () => specialistStatus(id, await read(id)),
      model: { install: async () => specialistStatus(id, await install(id)), cancel: () => cancel(id) },
    };
  }
  if (isMicrosamId(id) && api.microsamStatus && api.setupMicrosam && api.cancelMicrosamDownload) {
    return {
      status: async () => checkedMicrosamStatus(await api.microsamStatus!(id), id),
      model: { install: () => api.setupMicrosam!("download", id), cancel: () => api.cancelMicrosamDownload!(id) },
    };
  }
  const shared = api.stardistInstallPlan && api.installStarDistRuntime && api.cancelStarDistInstall ? {
    plan: api.stardistInstallPlan, install: api.installStarDistRuntime,
    cancel: api.cancelStarDistInstall, progress: api.stardistInstallProgress,
  } : undefined;
  switch (id) {
    case "cellpose-sam":
    case "cellpose-sam-v2":
      if (!native?.getCellposeStatus || !native.downloadCellposeModel || !native.cancelCellposeDownload) break;
      return {
        status: async () => {
          const s = await native.getCellposeStatus(id);
          const expected = CELLPOSE_ZOO_FAMILY[id];
          if (s.profileId !== id || s.model.expectedSha256 !== expected.sha256 ||
              s.model.expectedSizeBytes !== expected.bytes) throw Error(unknownSetup);
          return { runtime_ready: s.package.exact, model_ready: s.model.verified, ready: s.ready };
        },
        model: { install: () => native.downloadCellposeModel(id), cancel: () => native.cancelCellposeDownload(id) },
      };
    case "livecell-phase-contrast":
    case "mouse-embryo-live-3d": {
      if (!api.nativeZooStatus || !api.setupNativeZoo || !api.cancelNativeZooDownload) break;
      const key = id === "livecell-phase-contrast" ? "livecell" : "embryo";
      return {
        status: () => api.nativeZooStatus!(key),
        model: { install: () => api.setupNativeZoo!(key, "download"), cancel: () => api.cancelNativeZooDownload!(key) },
      };
    }
    case "instanseg-fluorescence":
      if (!api.instansegStatus || !api.setupInstanSeg || !api.cancelInstanSegDownload) break;
      return { status: api.instansegStatus, model: {
        install: () => api.setupInstanSeg!("download"), cancel: api.cancelInstanSegDownload,
      } };
    case "organoidtracker-2":
      if (!api.organoidPositionsStatus || !api.setupOrganoidPositions || !api.cancelOrganoidPositionsDownload) break;
      return { status: api.organoidPositionsStatus, model: {
        install: () => api.setupOrganoidPositions!("download"), cancel: api.cancelOrganoidPositionsDownload,
      } };
    case "care-planaria-3d":
      if (!api.carePlanariaStatus || !api.downloadCarePlanariaArchive || !api.cancelCarePlanariaDownload) break;
      return { status: api.carePlanariaStatus, runtime: shared, model: {
        install: api.downloadCarePlanariaArchive, cancel: api.cancelCarePlanariaDownload,
      } };
    case "stardist-2d-versatile-fluo":
    case "stardist-2d-paper-dsb2018":
      if (!api.stardist2dStatus || !api.installStarDist2DModel || !api.cancelStarDistInstall) break;
      return {
        status: async () => checkedStarDist2DStatus(await api.stardist2dStatus!(id), id), runtime: shared,
        model: { install: () => api.installStarDist2DModel!(id), cancel: api.cancelStarDistInstall, progress: api.stardistInstallProgress },
      };
    case "stardist-tapenade-3d": {
      const status = api.tapenadeStatus;
      const install = api.installTapenadeModel;
      if (!status || !install || !api.cancelStarDistInstall) break;
      return { status, runtime: shared, model: {
        install, cancel: api.cancelStarDistInstall, progress: api.stardistInstallProgress,
      } };
    }
    case "plantseg-ovules-ds1x":
      if (!api.plantsegStatus || !api.installPlantSegModel || !api.cancelPlantSegInstall) break;
      return {
        status: api.plantsegStatus,
        model: { install: api.installPlantSegModel, cancel: api.cancelPlantSegInstall, progress: api.plantsegInstallProgress },
        runtime: api.plantsegInstallPlan && api.installPlantSegRuntime ? {
          plan: api.plantsegInstallPlan, install: api.installPlantSegRuntime,
          cancel: api.cancelPlantSegInstall, progress: api.plantsegInstallProgress,
        } : undefined,
      };
    case "spotiflow-fluo-live":
    case "spotiflow-general":
    case "spotiflow-hybiss":
    case "spotiflow-synth-complex":
      if (!api.spotiflowStatus || !api.installSpotiflowModel || !api.cancelSpotiflowInstall) break;
      return {
        status: async () => checkedSpotiflowStatus(await api.spotiflowStatus!(id), id),
        model: { install: () => api.installSpotiflowModel!(id), cancel: api.cancelSpotiflowInstall, progress: api.spotiflowInstallProgress },
        runtime: api.spotiflowInstallPlan && api.installSpotiflowRuntime ? {
          plan: api.spotiflowInstallPlan, install: api.installSpotiflowRuntime,
          cancel: api.cancelSpotiflowInstall, progress: api.spotiflowInstallProgress,
        } : undefined,
      };
    case "dynacell-ipsc-nucleus":
      if (!api.dynacellStatus || !api.installDynacell || !api.cancelDynacellInstall) break;
      return { status: async () => archiveStatus(await api.dynacellStatus!()), model: {
        install: () => api.installDynacell!("publisher"), cancel: api.cancelDynacellInstall,
      } };
    case "mindgrab":
      if (!api.mindGrabRuntimeStatus || !api.installMindGrabRuntime || !api.cancelMindGrabDownload) break;
      return {
        status: async () => archiveStatus(api.mindGrabSupported ? await api.mindGrabRuntimeStatus!() : "unsupported"),
        model: { install: api.installMindGrabRuntime, cancel: api.cancelMindGrabDownload },
      };
    case "puma-tissue-cpu":
      if (!api.tissueModelProfiles || !api.downloadOriginalTissueModel || !api.cancelTissueModelImport) break;
      return {
        status: async () => {
          const p = await checkedProfile(await api.tissueModelProfiles!(), id);
          const runtime = p.runtime.status === "metadata-matches-unverified";
          return { runtime_ready: runtime, model_ready: p.store.provisioned, ready: runtime && p.store.provisioned };
        },
        model: {
          install: () => api.downloadOriginalTissueModel!(id),
          cancel: async () => (await api.cancelTissueModelImport!(id)).cancelled,
        },
      };
    default:
      // The ONNX nuclei package is study-bound and has its own install controller.
      // Import-only entries must never acquire a download action.
      break;
  }
  return null;
}

export interface ZooPlan {
  state: "unsupported" | "installing" | "runtime" | "space" | "available" | "ready";
  runtime?: ManagedRuntimeInstallPlan;
  weights: boolean;
  bytes: number;
}

export async function inspectInstall(installer: ZooInstaller, size: number): Promise<ZooPlan> {
  const s = await installer.status();
  if (!Number.isSafeInteger(size) || size < 1 ||
      (s.platform_supported !== undefined && typeof s.platform_supported !== "boolean") ||
      typeof s.model_ready !== "boolean" || typeof s.runtime_ready !== "boolean" ||
      s.ready !== (s.platform_supported !== false && s.runtime_ready && s.model_ready)) throw Error(unknownSetup);
  const weights = !s.model_ready;
  const bytes = weights ? size : 0;
  if (s.platform_supported === false) return { state: "unsupported", weights, bytes };
  if (s.installing) return { state: "installing", weights, bytes };
  if (s.ready) return { state: "ready", weights, bytes };
  if (s.runtime_ready) return { state: "available", weights, bytes };
  if (!installer.runtime) return { state: "runtime", weights, bytes };
  const runtime = await installer.runtime.plan();
  if (typeof runtime.platform_supported !== "boolean" || !Number.isSafeInteger(runtime.required_free_bytes + bytes) ||
      ![runtime.available_bytes, runtime.download_bytes, runtime.required_free_bytes, runtime.download_bytes + bytes]
        .every(n => Number.isSafeInteger(n) && n >= 0)) throw Error(unknownSetup);
  const state = !runtime.platform_supported ? "unsupported"
    : runtime.available_bytes < runtime.required_free_bytes + bytes ? "space" : "available";
  return { state, weights, runtime, bytes: runtime.download_bytes + bytes };
}

// Recheck the exact selection before each step. Never extend consent to an
// extra checkpoint or a runtime that wasn't included in the displayed plan.
export async function provision(
  installer: ZooInstaller, size: number, approved: ZooPlan, signal: AbortSignal,
  onStep: (part: "runtime" | "model", step: Step) => (() => void) | void,
): Promise<"ready" | "stopped"> {
  const changed = "Local setup changed. Check the updated download before trying again.";
  let plan = await inspectInstall(installer, size);
  if (plan.state === "ready") return "ready";
  if (signal.aborted) return "stopped";
  if (plan.state !== "available" || approved.state !== "available" ||
      (plan.weights && !approved.weights) || plan.bytes > approved.bytes) throw Error(changed);
  if (plan.runtime) {
    if (!approved.runtime || !installer.runtime || plan.runtime.download_bytes > approved.runtime.download_bytes) throw Error(changed);
    const finish = onStep("runtime", installer.runtime);
    try { await installer.runtime.install(); } finally { finish?.(); }
    // Even after a stop request the running step may have committed. Check
    // what is actually ready, but never start another step after a stop.
    plan = await inspectInstall(installer, size);
    if (plan.state === "ready") return "ready";
    if (signal.aborted) return "stopped";
    if (plan.state !== "available" || plan.runtime) throw Error("The local runtime did not finish setup. Check again.");
  }
  if (!plan.weights || !approved.weights) throw Error(changed);
  const finish = onStep("model", installer.model);
  try { await installer.model.install(); } finally { finish?.(); }
  if ((await inspectInstall(installer, size)).state !== "ready") {
    throw Error("The model did not finish setup. Check the local files and try again.");
  }
  return "ready";
}
