import { checkedCatalogue, checkedChoice, checkedSamples, type Acquisition, type AcquisitionRequest } from "../shared/acquisition";
import { checkedLifScan, validLifRegion, type LifRegionRequest } from "../shared/lif-emission";
import { checkedFit, validAreas, type ExportLifRequest } from "../shared/lif-unmix";
import { checkZarrGroup, checkedTileImages } from "../shared/zarr-display-tiles";
import { ResultSearchReader } from "./result-search-reader";
import { checkedReceipt as checkedLineageReceipt, checkedReview as checkedLineageReview,
  reviewAction, reviewBinding, reviewTip } from "../shared/lineage-review";
import {
  checkedOrganoidPositionsBinding, checkedOrganoidPositionsList, checkedOrganoidPositionsPreview,
  checkedOrganoidPositionsRequest, checkedOrganoidPositionsSet, checkedOrganoidPositionsStatus,
  isOrganoidPositionsDigest, isOrganoidPositionsId, matchesOrganoidPositionsRequest,
  ORGANOID_POSITIONS_OPERATION, ORGANOID_POSITIONS_TASK_PREFIX, ORGANOID_POSITIONS_ARCHIVE,
  organoidPositionsTarget,
  type OrganoidPositionsBinding, type OrganoidPositionsPreview,
} from "../shared/organoid-positions";
import { checkedVolumePreview } from "../shared/volume-model-preview";
import { assertSpotiflow3DRequest, checkedSpotiflow3DStatus, requireSpotiflow3D, SPOTIFLOW_3D,
  SPOTIFLOW_3D_RUN, type Spotiflow3DId } from "../shared/spotiflow3d";
import { assertSpecialistRequest, requireSpecialist, specialist, specialistDownloadArtifact, specialistStatus, type SpecialistId } from "../shared/specialists";
import { nativeZooModels, checkedNativeZooStatus, assertNativeZooRequest, type NativeZooModel } from "../shared/native-zoo";
import {
  assertMicrosamRequest, checkedMicrosamStatus, isMicrosamId, microsamIsEM, MICROSAM_ID, MICROSAM_VARIANTS,
  type MicrosamId,
} from "../shared/microsam";
import { CARE_PLANARIA_DEMO, assertCarePlanariaRequest, checkedCarePlanariaStatus } from "../shared/care-planaria";
import { assertInstanSegRequest, checkedInstanSegStatus, INSTANSEG_ARCHIVE, INSTANSEG_ARCHIVE_BYTES,
  INSTANSEG_ARCHIVE_SHA256, INSTANSEG_ARCHIVE_URL } from "../shared/instanseg";
import { CheckpointDownload } from "./checkpoint-download";
import { TrainingPackages } from "./training-packages";
import { AnnotationDraftStore } from "./annotation-draft-store";
import { annotationDraftDimensions, isAnnotationDraftRequest, isDraftIndex } from "../shared/annotation-drafts";
import { PUMA_PUBLISHER_ARCHIVE } from "../shared/puma-archive";
import { assertTapenadeRequest, checkedTapenadeStatus } from "../shared/tapenade";
import {
  checkedSavedDetections, checkedSpotiflowPreview, checkedSpotiflowStatus, checkedSpotPlane,
  isSpotiflowId, SPOT_MODEL_NAME, type SpotiflowId,
} from "../shared/spotiflow";
import { SpotiflowInstaller } from "./spotiflow-install";
import { ManagedRuntimeInstaller } from "./managed-runtime-install";
import { checkedWindowsCudaStatus, WINDOWS_CUDA_ID, WINDOWS_CUDA_SITE_SHA256 } from "../shared/windows-cuda";
import { assertPlantSegRequest, checkedPlantSegStatus, PLANTSEG_ID, PLANTSEG_FILE, PLANTSEG_WEIGHTS } from "../shared/plantseg";
import { StarDistInstaller } from "./stardist-install";
import {
  assertStarDist2DRequest,
  checkedStarDist2DWorkerStatus,
  isStarDist2DId,
  type StarDist2DId,
} from "../shared/stardist2d";
import { StarDist2DDownloads } from "./stardist2d-downloads";
import { mindGrabArchive, mindGrabDownload, checkedMindGrabReceipt, isMindGrabSelection, mindGrabUnavailable } from "../shared/mindgrab";
import { checkContrastExportBinding, checkContrastExportReceipt, checkContrastRequest, contrastPrefix } from "../shared/paired-replicate-contracts";
import { isDeepStrictEqual } from "node:util";
import { checkedImageConversion, checkedImageConversionPlan, checkedImageConversionReceipt } from "../shared/image-conversion";
import {
  checkedCytAssistFeatures,
  checkedCytAssistGenePage,
  checkedCytAssistViewDocument,
  checkedCytAssistViewSave,
  checkCytAssistQueryIdentity,
  checkedCytAssistGeneRequest,
  checkedCytAssistImportRequest,
  checkedCytAssistLookupRequest,
  checkedCytAssistSearchRequest,
  checkedCytAssistSection,
  checkedCytAssistSections,
  checkedCytAssistSpotLookup,
  type CytAssistReadScope,
} from "../shared/cytassist";
import {
  checkedCytAssistRegionEvaluation,
  checkedCytAssistRegionExportReceipt,
  checkedCytAssistRegionExportRequest,
  checkedCytAssistRegionRequest,
  checkedCytAssistRegionsRequest,
  checkedCytAssistRegionsResponse,
} from "../shared/cytassist-region";
import { checkedMeasuredRegionRequest, checkedMeasuredRegionSearch } from "../shared/cytassist-measured-regions";
import type { ComparisonReceipt, InstrumentPin, RunCatalog, RunKey, SavedRun, InstrumentPage } from "../shared/instrument";
import type { InstrumentRead, InstrumentChange } from "./instrument-window";
import { MolecularReader } from "./molecular-reader";
import { comparisonCatalog } from "./boundary-session";
import type { StudyComparisons } from "../shared/molecular";
import { CytAssistRelink } from "./cytassist-relink";
import { resolveCytAssistMatrixFile, resolveCytAssistSpatialDirectory } from "./cytassist-files";
import { CYTASSIST_CANCELED, CytAssistOperation } from "./cytassist-operation";
import { checkedMethodInput, checkedMethodRights } from "../shared/controlled-method-contracts";
import {
  checkedObservationCatalogRequest,
  checkedObservationCreateRequest,
  checkedObservationGetRequest,
  checkedObservationListRequest,
  checkedObservationPlotRequest,
  checkedObservationPairRequest,
} from "../shared/observation-contracts";
import {
  CELL_POPULATION_PREFIX,
  checkedCellPopulationExportBinding,
  checkedCellPopulationExportReceipt,
} from "../shared/observation-population-contracts";
import type { ScientificExportPreview, ScientificExportReceipt } from "../shared/scientific-export-contracts";
import { app, clipboard, dialog, ipcMain, shell } from "electron";
import type { IpcMainInvokeEvent } from "electron";
import { findCodexDesktop, openCodexDesktop } from "./agent-host-handoff";
import { bindAgentSetup, checkAgentSetup, type AgentSetupBinding, type PublishedAgentSetupReceipt } from "./agent-setup-binding";
import { openModelLibraryLink } from "./model-library-links";
import { NUCLEI_MODEL_INSTALL } from "../shared/nuclei-model-install";
import { withNucleiModelPackage } from "./nuclei-model-download";
import { ManagedCheckpointFile } from "./managed-checkpoint-file";
import { DYNACELL_NUCLEUS, isVirtualStainRequest } from "../shared/dynacell";
import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { freemem, release, totalmem } from "node:os";
import { checkedVisionRequest, checkedVisionReceipt } from "../shared/vision-handoff";
import {
  checkedLabelsBinding,
  checkedUsamHandoffReceipt,
  checkedUsamHandoffRecords,
} from "../shared/usam-handoff";
import { recipeResources } from "../shared/recipe-resources";
import {
  ManagedResearchSessionStore,
  type ManagedSessionState,
} from "./managed-research-session";
import { checkedGraphStatus, graphJson } from "../shared/workflow-graph-contracts";
import { assertResearchRequestBound } from "./research-request-limits";
import { prepareLegacyProjectImport } from "./legacy-project-adapter";
import { rememberedDialogDirectory, rememberDialogDirectory } from "./dialog-history";
import {
  assertExportReceiptContained,
  canonicalizeBatchRoot,
  containedBatchDirectoryPath,
  createContainedBatchDirectory,
  isLociExportBundleDirectory,
} from "./batch-safety";
import { serializeCountSummaryCsv } from "./count-csv";
import { researchBatchFields } from "../shared/research-batch-fields";
import {
  assertMappedBatchPreflight,
  createResearchBatchId,
  createResearchBatchKey,
  originalResearchBatchTask,
  originalResearchBatchTasks,
  requireResearchBatchId,
  requireResearchJobId,
  researchBatchRetryCandidates,
  researchJobsForBatch,
  validateResearchBatchTasks,
} from "./research-batch";
import { exportStatisticsFigureBundle } from "./statistics-figure-export";
import { exportDirectoryIdentity } from "./export-directory-identity";
import { publishVolumeFigureBundle, checkedVolumeFigureRequest } from "./volume-figure-export";
import { QUEUED_VIEW_OPERATIONS, ViewerRequestQueue } from "./viewer-request-queue";
import {
  ResearchViewAccess,
  type ImageViewAccess,
} from "./research-view-access";
import type { ImageViewTargetSnapshot } from "../shared/image-view-contracts";
import {
  isVolumeOpeningPreviewRequestId,
  VOLUME_OPENING_PREVIEW_MAX_BYTES,
  VOLUME_OPENING_PREVIEW_MAX_EDGE,
  type VolumeOpeningPreviewEvent,
  type VolumeOpeningPreviewPayload,
} from "../shared/volume-opening-preview";
import type {
  ResearchActivity,
  ResearchBatchReceipt,
  ResearchBatchTask,
  ResearchImageImportReceipt,
  ResearchJob,
  ResearchResult,
  ResearchSnapshot,
  ResearchTissueImportPhase,
  ResearchTissueProfiles,
} from "../shared/research-contracts";

import {
  EngineWorkerClient,
  EngineWorkerInterruptedError,
  sanitizedWorkerErrorMessage,
} from "./worker-client";

const CONTROL_CHARACTER = /[\u0000-\u001f\u007f]/u;

function shellLiteral(value: string, windows: boolean) {
  if (CONTROL_CHARACTER.test(value)) throw new Error("Unsupported setup location.");
  // PowerShell recognizes typographic single quotes as delimiters too.
  const escaped = windows
    ? value.replace(/['\u2018-\u201b]/gu, ch => "'" + ch)
    : value.replaceAll("'", "'\\''");
  return "'" + escaped + "'";
}

export function computeSetupCommand(args: readonly string[], platform = process.platform) {
  const windows = platform === "win32";
  return (windows ? "& " : "") + args.map(arg => shellLiteral(arg, windows)).join(" ");
}
const MAX_FOLDER_SOURCES = 10_000;
const MAX_FOLDER_ENTRIES = 50_000;
const MAX_FOLDER_DEPTH = 64;
const MAX_FOLDER_PATH_BYTES = 4 * 1024 * 1024;
const BOUND_VIEW_OPERATIONS = new Set([
  "viewer_defaults", "viewer_tile", "viewer_histogram", "source_annotations", "source_view", "save_source_view",
]);
// Only operations whose UI follows and cancels a particular job may supply its key.
const KEYED_TASK_PREFIXES = new Map<string, string>([
  ["training_start", "training-start"],
  ["training_resume", "training-resume"],
  ["training_compare", "training-compare"],
  ["training_save", "training-save"],
  ["training_evaluate", "training-evaluate"],
  ["training_calibrate", "training-calibrate"],
  ["exploration_preview", "exploration"],
  ["exploration_compare", "exploration"],
  ["exploration_run", "exploration"],
  ["stardist2d_preview", "stardist2d-preview"],
  ["stardist2d_segment", "stardist2d-run"],
  ["tapenade_preview", "tapenade-preview"],
  ["instanseg_preview", "instanseg-preview"],
  ["plantseg_preview", "plantseg-preview"],
  ["microsam_preview", "microsam-preview"],
  ["instanseg_segment", "instanseg-run"],
  ["plantseg_segment", "plantseg-run"],
  ["microsam_segment", "microsam-run"],
  [SPOTIFLOW_3D_RUN, "spotiflow3d-run"],
  ["specialist_predict", "specialist-run"],
  [nativeZooModels.livecell.preview, nativeZooModels.livecell.previewKey],
  [nativeZooModels.livecell.run, nativeZooModels.livecell.runKey],
  [nativeZooModels.embryo.preview, nativeZooModels.embryo.previewKey],
  [nativeZooModels.embryo.run, nativeZooModels.embryo.runKey],
  ["care_planaria_preview", "care-planaria-preview"],
  [ORGANOID_POSITIONS_OPERATION, ORGANOID_POSITIONS_TASK_PREFIX],
  ["care_planaria_restore", "care-planaria-run"],
]);
const TASK_UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;
const VOLUME_PREVIEW_CHANNEL = "loci-research:volume-opening-preview";
const VOLUME_PREVIEW_DELAY_MS = 250;
const VOLUME_PREVIEW_HEAD_START_MS = 1_500;
const dynacellPlatformSupported = process.platform === "darwin" || process.platform === "linux" ||
  (process.platform === "win32" && process.arch === "x64");
const mindgrabRuntime = mindGrabArchive(process.platform);
const mindgrabDownload = mindGrabDownload(process.platform);
function optionalStarDist2DId(args: unknown[]): StarDist2DId | undefined {
  if (!args.length) return undefined;
  if (args.length !== 1 || !isStarDist2DId(args[0])) {
    throw new Error("Invalid StarDist 2D setup component or model.");
  }
  return args[0];
}

function optionalSpotiflowId(args: unknown[]): SpotiflowId | undefined {
  if (!args.length) return undefined;
  if (args.length !== 1 || !isSpotiflowId(args[0])) {
    throw new Error("Invalid Spotiflow setup component or preview model.");
  }
  return args[0];
}

function spotiflowTarget(request: object) {
  const { model_id, ...plane } = request as Record<string, unknown>;
  return {
    binding: checkedSpotPlane(plane),
    modelId: Object.hasOwn(request, "model_id") ? optionalSpotiflowId([model_id]) : undefined,
  } as const;
}

function checkpointParams(modelId?: StarDist2DId | SpotiflowId) {
  return modelId === undefined ? {} : { model_id: modelId };
}

function requireMindGrabPlatform(): void {
  if (process.platform === "win32" && process.arch === "x64") return;
  // macOS Ventura 13.2 uses Darwin 22.3, the earliest release supported by this archive.
  const [major, minor] = release().split(".").map(Number);
  if (process.platform !== "darwin" || process.arch !== "arm64" || !(major > 22 || (major === 22 && minor >= 3)))
    throw new Error("MindGrab requires Windows x64 with x86-64-v3 CPU support or macOS 13.2 or later on Apple silicon.");
}
const checkOrganoidPositionsSetup = (value: unknown) =>
  checkedOrganoidPositionsStatus(value, (process.platform === "darwin" && process.arch === "arm64") ||
    (process.platform === "win32" && process.arch === "x64"));
const VOLUME_PREVIEW_PRIORITY_MIN_BYTES = 1024 ** 3;
const VOLUME_PREVIEW_TIMEOUT_MS = 15_000;
const VOLUME_PREVIEW_RESPONSE_BYTES = 4 * Math.ceil(VOLUME_OPENING_PREVIEW_MAX_BYTES / 3) + 64 * 1024;
const VOLUME_PREVIEW_SCALAR_BYTES: Record<VolumeOpeningPreviewPayload["context"]["scalar_type"], number> = {
  uint8: 1, int8: 1, uint16: 2, int16: 2, uint32: 4, int32: 4, float32: 4,
};
const FOLDER_IMAGE_EXTENSIONS = new Set([
  ".tif", ".tiff", ".ims", ".png", ".jpg", ".jpeg", ".nii", ".nrrd",
  ".nhdr", ".svs", ".ndpi",
]);

interface VolumePreviewRequest {
  event: IpcMainInvokeEvent;
  requestId: string;
  trusted: (event: IpcMainInvokeEvent) => void;
}

interface VolumePreviewOpening {
  epoch: number | null;
  readonly published: boolean;
  start: (path: string, prioritize: boolean) => Promise<void> | void;
  publish: (preview: VolumeOpeningPreviewPayload | null) => void;
  stop: () => void;
}

function exactRecordKeys(value: unknown, expected: string): boolean {
  return Boolean(value && typeof value === "object" && Object.keys(value).sort().join(",") === expected);
}

function numbers(value: unknown, length: number): value is number[] {
  return Array.isArray(value) && value.length === length && value.every(Number.isFinite);
}

function previewPayload(value: unknown, requestId: string): VolumeOpeningPreviewPayload | null {
  if (!exactRecordKeys(value, "context,opening_id,schema_version,source_inventory_sha256")) return null;
  const preview = value as VolumeOpeningPreviewPayload;
  const { context } = preview;
  if (preview.schema_version !== "loci.volume-opening-preview/v1" || preview.opening_id !== requestId ||
      typeof preview.source_inventory_sha256 !== "string" || !/^[a-f0-9]{64}$/u.test(preview.source_inventory_sha256) ||
      !exactRecordKeys(context, "affine_4x4,byte_length,components,data_base64,data_sha256,dimensions_xyz,direction_3x3,encoding_basis,frame,interleave,level,native_level_dimensions_xyz,origin_xyz,scalar_type,source_dimensions_xyz,source_dtypes,spacing_xyz,t,unit")) return null;

  const { dimensions_xyz: dimensions, byte_length: bytes, data_base64: data } = context;
  const isGrid = (grid: unknown) => numbers(grid, 3) && grid.every(v => Number.isSafeInteger(v) && v > 0);
  if (!isGrid(dimensions) || dimensions.some(v => v > VOLUME_OPENING_PREVIEW_MAX_EDGE) ||
      !isGrid(context.native_level_dimensions_xyz) || !isGrid(context.source_dimensions_xyz) ||
      !Object.hasOwn(VOLUME_PREVIEW_SCALAR_BYTES, context.scalar_type) ||
      bytes !== dimensions.reduce((total, v) => total * v, VOLUME_PREVIEW_SCALAR_BYTES[context.scalar_type]) ||
      typeof data !== "string" || data.length !== 4 * Math.ceil(bytes / 3) || !/^[A-Za-z0-9+/]+={0,2}$/u.test(data) ||
      typeof context.data_sha256 !== "string" || !/^[a-f0-9]{64}$/u.test(context.data_sha256) ||
      !numbers(context.origin_xyz, 3) || !numbers(context.spacing_xyz, 3) || context.spacing_xyz.some(v => v <= 0) ||
      !numbers(context.direction_3x3, 9) || !Array.isArray(context.affine_4x4) ||
      context.affine_4x4.length !== 4 || !context.affine_4x4.every(row => numbers(row, 4)) ||
      !Number.isSafeInteger(context.level) || context.level < 0 || context.t !== 0 || context.frame !== "image" ||
      (context.unit !== "pixel" && context.unit !== "um") || context.interleave !== "voxel-major" ||
      !Array.isArray(context.source_dtypes) || context.source_dtypes.length !== 1 ||
      typeof context.source_dtypes[0] !== "string" || !/^[A-Za-z0-9<>|=._-]{1,24}$/u.test(context.source_dtypes[0]) ||
      typeof context.encoding_basis !== "string" || !/^[a-z0-9-]{1,64}$/u.test(context.encoding_basis) ||
      !Array.isArray(context.components) || context.components.length !== 1) return null;

  const [channel] = context.components;
  if (!exactRecordKeys(channel, "channel_index,color_rgb,name,opacity,opacity_points,provenance,visible,window") ||
      channel.channel_index !== 0 || channel.name !== "Channel 1" || !numbers(channel.color_rgb, 3) ||
      !Number.isFinite(channel.opacity) || typeof channel.visible !== "boolean" ||
      !Array.isArray(channel.opacity_points) || channel.opacity_points.length !== 2 ||
      !channel.opacity_points.every(point => numbers(point, 2)) ||
      !exactRecordKeys(channel.window, "gamma,high,low") || !Object.values(channel.window).every(Number.isFinite) ||
      !exactRecordKeys(channel.provenance, "color,gamma,opacity,range,visibility") ||
      !Object.values(channel.provenance).every(basis => typeof basis === "string" && /^[a-z0-9-]{1,64}$/u.test(basis))) return null;
  return preview;
}

interface SourceAnnotationBinding {
  source_id: string;
  source_sha256: string;
  expected_revision: number;
}

interface TissueSetupOperation {
  id: string;
  profileId: "puma-tissue-cpu";
  project: string | null;
  epoch: number;
  phase: Exclude<ResearchTissueImportPhase["phase"], "idle">;
  cancelled: boolean;
  cancelDownload?: () => boolean;
  resumeAfterSwitch?: () => void;
  finished: Promise<void>;
  finish: () => void;
}

function requireTissueProfile(value: unknown): "puma-tissue-cpu" {
  if (value !== "puma-tissue-cpu") throw new Error("Choose the registered PUMA tissue profile.");
  return value;
}

interface PickedResearchSources {
  paths: string[];
  relativePaths: string[];
  /** Native-only picker grant; never returned to renderer state. */
  importRoot?: string;
  acquisition?: { series: number; identity: string };
}

interface NativePickedResearchSources extends PickedResearchSources {
  dialogDirectory: string;
}

// Volume openings expose the binding for handoff. The 2D picker returns the snapshot only.
type ViewerImport = "volume" | "store" | "acquisition";

type DroppedResearchSelection =
  | { route: "files"; picked: PickedResearchSources }
  | { route: "ome_zarr"; picked: PickedResearchSources }
  | { route: "acquisition"; picked: NativePickedResearchSources }
  | { route: "study"; path: string }
  | { route: "legacy"; path: string };

interface ResearchBatchExportBinding {
  source_id: string;
  source_sha256: string;
  result_id: string;
  revision_hash: string;
}

interface ResearchBatchExportPlanItem {
  source_id: string;
  result_id: string;
  revision_hash: string;
  source_relative_path: string;
  export_basename: string;
  object_count: number;
}

function checkedBatchExportBindings(value: unknown): ResearchBatchExportBinding[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_FOLDER_SOURCES)
    throw new Error("Choose between 1 and 10000 reviewed result revisions.");
  return value.map((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item) ||
        Object.keys(item).sort().join(",") !== "result_id,revision_hash,source_id,source_sha256")
      throw new Error("The reviewed batch export selection is invalid.");
    const binding = item as Record<string, unknown>;
    if (typeof binding.source_id !== "string" || !/^[a-f0-9]{32}$/u.test(binding.source_id) ||
        typeof binding.result_id !== "string" || !/^[a-f0-9]{32}$/u.test(binding.result_id) ||
        typeof binding.source_sha256 !== "string" || !/^[a-f0-9]{64}$/u.test(binding.source_sha256) ||
        typeof binding.revision_hash !== "string" || !/^[a-f0-9]{64}$/u.test(binding.revision_hash))
      throw new Error("The reviewed batch export selection is invalid.");
    return binding as unknown as ResearchBatchExportBinding;
  });
}

function requireSourceAnnotationBinding(value: unknown): SourceAnnotationBinding {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).sort().join(",") !==
        "expected_revision,source_id,source_sha256")
    throw new Error("Choose the current source annotation revision.");
  const binding = value as Record<string, unknown>;
  if (typeof binding.source_id !== "string" || !/^[a-f0-9]{32}$/.test(binding.source_id) ||
      typeof binding.source_sha256 !== "string" ||
      !/^[a-f0-9]{64}$/.test(binding.source_sha256) ||
      typeof binding.expected_revision !== "number" ||
      !Number.isSafeInteger(binding.expected_revision) || binding.expected_revision < 0)
    throw new Error("Choose the current source annotation revision.");
  return binding as unknown as SourceAnnotationBinding;
}

function isFolderImage(filePath: string): boolean {
  const lower = filePath.toLocaleLowerCase("en-US");
  return FOLDER_IMAGE_EXTENSIONS.has(path.extname(lower)) || lower.endsWith(".nii.gz");
}

async function collectImageFolder(rootPath: string): Promise<string[]> {
  const root = await fs.lstat(rootPath).catch(() => null);
  if (!root || root.isSymbolicLink() || !root.isDirectory()) {
    throw new Error("The selected image folder is unavailable or is not a plain directory.");
  }
  if (path.extname(rootPath).toLocaleLowerCase("en-US") === ".zarr") {
    throw new Error("Choose the OME-Zarr import route for a Zarr image directory.");
  }

  let entriesSeen = 0;
  let pathBytes = 0;
  let containsDicom = false;
  const images: string[] = [];
  const visit = async (directory: string, depth: number): Promise<void> => {
    if (depth > MAX_FOLDER_DEPTH) {
      throw new Error("The selected image folder exceeds the supported nesting depth.");
    }
    const entries = await fs.readdir(directory, { withFileTypes: true });
    entries.sort((left, right) => left.name.localeCompare(right.name, "en-US", { numeric: true }));
    if (entries.some((entry) => entry.name === ".zgroup" || entry.name === "zarr.json")) {
      throw new Error("The folder contains an OME-Zarr image. Import that directory with the OME-Zarr route.");
    }
    for (const entry of entries) {
      entriesSeen += 1;
      if (entriesSeen > MAX_FOLDER_ENTRIES) {
        throw new Error("The selected image folder contains too many entries to inspect safely.");
      }
      if (entry.name.startsWith(".") || entry.isSymbolicLink()) continue;
      const candidate = path.join(directory, entry.name);
      pathBytes += Buffer.byteLength(candidate, "utf8");
      if (pathBytes > MAX_FOLDER_PATH_BYTES) {
        throw new Error("The selected image folder contains too much path metadata to inspect safely.");
      }
      if (entry.isDirectory()) {
        if (path.extname(entry.name).toLocaleLowerCase("en-US") === ".zarr") {
          throw new Error("The folder contains an OME-Zarr image. Import that directory with the OME-Zarr route.");
        }
        if (!(await isLociExportBundleDirectory(candidate))) {
          await visit(candidate, depth + 1);
        }
      } else if (entry.isFile()) {
        const extension = path.extname(entry.name).toLocaleLowerCase("en-US");
        if (extension === ".dcm" || extension === ".ima") containsDicom = true;
        if (isFolderImage(candidate)) {
          images.push(candidate);
          if (images.length > MAX_FOLDER_SOURCES) {
            throw new Error("The selected folder contains more than 10,000 supported images. Choose a smaller folder.");
          }
        }
      }
    }
  };
  await visit(rootPath, 0);
  if (containsDicom) {
    throw new Error("The folder contains DICOM files. Select one series with the DICOM import route.");
  }
  if (images.length === 0) {
    throw new Error("No supported research images were found in the selected folder.");
  }
  return images;
}

// Retire infrequently-used auxiliary workers when completely idle to bound
// resident memory on 8 GB hosts while keeping control and viewer warm.
const IDLE_COMPUTE_WORKER_MS = 60_000;
const IDLE_SECTION_WORKER_MS = 60_000;
const IDLE_BACKGROUND_WORKER_MS = 180_000;
// Matches LIFETIME = 15 * 60 in engine/src/loci_engine/training_preview.py.
const TRAINING_DISPLAY_LIFETIME_MS = 15 * 60_000;
const TRAINING_DETAIL_PRODUCERS = new Set(["training_field", "training_predict", "training_view"]);
const TRAINING_DISPLAY_EXPIRED_MESSAGE =
  "This preview expired. Preview the same field again to inspect it.";
const TRAINING_DISPLAY_TOKEN = /^[a-f0-9]{32}$/u;

/** Only the trusted main process chooses study, input and export paths. */
export class ResearchBridge {
  private readonly worker = new EngineWorkerClient(undefined, { idleTimeoutMs: IDLE_BACKGROUND_WORKER_MS });
  private readonly control = new EngineWorkerClient();
  private readonly resultSearch = new ResultSearchReader();
  private readonly spotiflowInstaller = new SpotiflowInstaller(this.control, () => app.getPath("temp"));
  private readonly plantsegInstaller = new ManagedRuntimeInstaller(this.control, () => app.getPath("temp"), {
    label: "PlantSeg", modelId: PLANTSEG_ID, planRpc: "research_plantseg_provision_plan",
    provisionRpc: "research_plantseg_provision", progressRpc: "research_plantseg_provision_progress",
    cancelRpc: "research_plantseg_provision_cancel", checkRuntimeStatus: checkedPlantSegStatus,
  });
  private readonly windowsCudaInstaller = new ManagedRuntimeInstaller(this.control, () => app.getPath("temp"), {
    label: "Windows CUDA", modelId: WINDOWS_CUDA_ID, planRpc: "research_cuda_provision_plan",
    provisionRpc: "research_cuda_provision", progressRpc: "research_cuda_provision_progress",
    cancelRpc: "research_cuda_provision_cancel", checkRuntimeStatus: checkedWindowsCudaStatus,
  });
  private readonly stardistInstaller = new StarDistInstaller(this.control, () => app.getPath("temp"));
  private viewer = new EngineWorkerClient();
  private readonly compute = new EngineWorkerClient(undefined, { idleTimeoutMs: IDLE_COMPUTE_WORKER_MS });
  private readonly trainingPackages = new TrainingPackages();
  private viewerQueue = this.createViewerQueue();
  private cytassistImport: CytAssistOperation | null = null;
  private readonly cytassistReads = new Map<string, { id?: string; operation: CytAssistOperation }>();
  private readonly cytassistQueue = new ViewerRequestQueue(
    async (_kind, request) => (request as () => Promise<unknown>)(),
    new Set(["cytassist-read"]),
  );
  private readonly sessions = new ManagedResearchSessionStore(app.getPath("userData"));
  private readonly annotationDrafts = new AnnotationDraftStore(app.getPath("userData"));
  private project: string | null = null;
  private sessionId: string | null = null;
  private agentSetup: AgentSetupBinding | null = null;
  private agentHostOpening = false;
  private agentPolicyRevocation = 0;
  private running: { id: string; project: string; graphRunId?: string }
    | { id: "tissue-model-import"; project: null; graphRunId?: never } | null = null;
  // An instrument operation on an existing study holds the write lock but
  // leaves the document identity intact. Navigation can still take a snapshot.
  private studySwitching: boolean | "instrument" = false;
  private get switching(): boolean { return this.studySwitching !== false; }
  private set switching(value: boolean | "instrument") {
    this.studySwitching = value;
    if (!value) {
      this.publicationView = null;
      this.tissueSetup?.resumeAfterSwitch?.();
    }
  }
  // An image-bound picker can finish painting its image. Multi-image reports
  // only permit a revision-checked view save in the original document.
  private publicationView: {
    project: string; epoch: number; image: { id: string; sha256: string } | null;
  } | null = null;
  private reserveReport(project: string) {
    this.publicationView = { project, epoch: this.viewDocumentEpoch, image: null };
    this.switching = true;
  }
  private closing = false;
  private viewerImport: Promise<unknown> | null = null;
  private viewerSource: { project: string; epoch: number; id: string; sha256: string } | null = null;
  private volumePreview: VolumePreviewOpening | null = null;
  private prioritizedVolumePreviewPath: string | null = null;
  private tissueSetup: TissueSetupOperation | null = null;
  private nucleiInstall: { controller: AbortController; qualifying: boolean; finished: Promise<unknown> } | null = null;
  private readonly dynacell = new ManagedCheckpointFile(() => app.getPath("userData"),
    DYNACELL_NUCLEUS, "dynacell-ipsc-nucleus", "nucleus.ckpt");
  private readonly mindgrab = new ManagedCheckpointFile(() => app.getPath("userData"),
    mindgrabDownload, `mindgrab-core-1.1.3-${mindgrabRuntime.platform}`, mindgrabDownload.id);
  private mindgrabInstall: Promise<void> | null = null;
  private dynacellInstall: Promise<boolean> | null = null;
  private readonly stardist2dDownloads = new StarDist2DDownloads(
    async () => {
      const root = path.join(await fs.realpath(app.getPath("userData")), "stardist2d-downloads");
      await fs.mkdir(root, { mode: 0o700, recursive: true });
      return root;
    },
    (filename, modelId) =>
      this.control.request("research_stardist2d_install", { path: filename, ...checkpointParams(modelId) }, 0),
  );
  private async starDist2DStatus(modelId?: StarDist2DId) {
    const status = await this.control.request("research_stardist2d_status", checkpointParams(modelId), 0);
    return checkedStarDist2DWorkerStatus(status, modelId);
  }

  private stardist2dInstall: Promise<unknown> | null = null;
  private nativeZooDownload(model: NativeZooModel, pathField: string) {
    const profile = nativeZooModels[model];
    return new CheckpointDownload(profile.name, profile.artifact, () => fs.realpath(app.getPath("userData")),
      async file => checkedNativeZooStatus(model, await this.control.request(`research_${model}_install`, { [pathField]: file }, 0)));
  }
  private readonly livecellDownload = this.nativeZooDownload("livecell", "path");
  private readonly embryoDownload = this.nativeZooDownload("embryo", "checkpoint_path");
  private readonly organoidPositionsDownload = new CheckpointDownload(
    "OrganoidTracker", ORGANOID_POSITIONS_ARCHIVE, () => fs.realpath(app.getPath("userData")),
    async filename => checkOrganoidPositionsSetup(await this.control.request("research_organoid_positions_install", { path: filename }, 0)),
  );
  private organoidPositionsPreview: {
    key: string; project: string; epoch: number; preview: OrganoidPositionsPreview | null;
  } | null = null;
  private readonly careDownload = new CheckpointDownload(
    "CARE", CARE_PLANARIA_DEMO, () => fs.realpath(app.getPath("userData")),
    async file => checkedCarePlanariaStatus(await this.control.request("research_care_planaria_install", { archive_path: file }, 0)),
  );
  private readonly instansegDownloads = new CheckpointDownload(
    "InstanSeg",
    { id: INSTANSEG_ARCHIVE, url: INSTANSEG_ARCHIVE_URL, sha256: INSTANSEG_ARCHIVE_SHA256,
      sizeBytes: INSTANSEG_ARCHIVE_BYTES, redirectOrigins: ["https://release-assets.githubusercontent.com", "https://objects.githubusercontent.com"] },
    () => fs.realpath(app.getPath("userData")),
    async filename => checkedInstanSegStatus(await this.control.request("research_instanseg_install", { path: filename }, 0)),
  );
  private microsamDownload(modelId: MicrosamId) {
    const variant = MICROSAM_VARIANTS[modelId];
    const label = modelId === MICROSAM_ID ? "µSAM" : `µSAM ${microsamIsEM(modelId) ? "EM " : ""}${variant.name}`;
    return new CheckpointDownload(
      label, variant, () => fs.realpath(app.getPath("userData")),
      filename => this.control.request(
        "research_microsam_install",
        modelId === MICROSAM_ID ? { checkpoint_path: filename } : { checkpoint_path: filename, model_id: modelId },
        0,
      ).then(value => checkedMicrosamStatus(value, modelId)),
    );
  }
  private checkpointSetup: { finished: Promise<unknown>; cancel: () => boolean; microsamId?: MicrosamId } | null = null;
  private async installProfileCheckpoint(finished: Promise<unknown>, cancel: () => boolean, microsamId?: MicrosamId) {
    // The publisher checkpoint belongs to this profile even when the user opens another study.
    const setup = { finished, cancel, microsamId };
    this.checkpointSetup = setup;
    try {
      const status = await finished;
      if (this.closing || this.checkpointSetup !== setup) throw new Error("The checkpoint setup is no longer active.");
      return status;
    } finally {
      if (this.checkpointSetup === setup) this.checkpointSetup = null;
    }
  }
  private mindGrabRun: Promise<unknown> | null = null;
  private virtualStainRun: Promise<unknown> | null = null;
  private dataExportActive: { key: string; project: string; stage: "plan" | "export"; cancelled: boolean; jobId?: string; finished: Promise<void>; finish: () => void } | null = null;
  private viewDocumentEpoch = 0;
  private computeStudyBinding: string | null = null;
  private trainingDisplay: {
    token: string;
    project: string;
    epoch: number;
    generation: number;
    expiresAt: number;
  } | null = null;
  private trainingDisplayRequestSeq = 0;
  private readonly viewDocumentListeners = new Set<(reason?: "copy" | "instrument") => void>();

  constructor() {
    this.compute.onInvalidated?.(({ generation }) => {
      if (this.trainingDisplay?.generation === generation) {
        this.trainingDisplay = null;
      }
    });
  }

  private clearTrainingDisplay(retireIdle = false): void {
    const previous = this.trainingDisplay;
    this.trainingDisplay = null;
    if (!previous) return;
    this.compute.clearIdleHold?.(previous.generation);
    if (retireIdle) this.compute.retireIfIdle?.(previous.generation);
  }
  private acquisition: {
    grant: Acquisition; epoch: number; picked: NativePickedResearchSources; identity: string;
  } | null = null;
  private lifPreview: {
    project: string | null; source: string; sha: string; id: string; width: number; height: number;
    bands: number; lastFit?: string;
  } | null = null;
  private vendorGrants = new Map<string, {
    project: string; source: string; jar: string; java: string; sourceSha256: string; javaSha256: string;
  }>();
  private readonly viewAccess = new ResearchViewAccess({
    documentState: purpose => ({
      project: this.project,
      epoch: this.viewDocumentEpoch,
      switching: this.closing || (purpose === "snapshot" ? this.studySwitching === true : this.switching),
    }),
    snapshot: (project) => this.engineSnapshot(project),
    executeControl: (project, operation, request) =>
      this.control.request("research_execute", { project, operation, request }),
    executeViewer: (project, operation, request, lane, scope) =>
      this.queueViewerRead(project, operation, request, lane, scope),
    executeViewerVerified: (project, target, operation, request, lane, scope) =>
      this.queueViewerRead(project, operation, request, lane, scope, {
        source_id: target.sourceId,
        source_sha256: target.sourceSha256,
        result_id: target.resultId,
        result_revision_hash: target.resultRevisionHash,
      }),
    executeViewerZarrTiles: (project, target, group, lane, scope) =>
      this.viewerQueue.request(
        "viewer_tile",
        {
          project,
          epoch: this.viewDocumentEpoch,
          request: group,
          grouped: true,
          verifyTarget: {
            source_id: target.sourceId,
            source_sha256: target.sourceSha256,
            result_id: target.resultId,
            result_revision_hash: target.resultRevisionHash,
          },
        },
        lane,
        scope,
      ) as Promise<string[]>,
    cancelViewerScope: (scope, error) => this.viewerQueue.cancelScope(scope, error),
  });

  private readonly molecular = new MolecularReader();
  private sectionWorker?: EngineWorkerClient;
  private readonly drainingSections = new Set<EngineWorkerClient>();
  private readonly cytAssistRelink = new CytAssistRelink();

  private requireProject(): string {
    if (!this.project) throw new Error("Create or open a study first.");
    return this.project;
  }

  private readCytAssist(method: "gene" | "search" | "lookup" | "measured_regions", params: object,
    scope?: CytAssistReadScope | { lane: "molecular"; id?: undefined } | { lane: "measured_regions"; id: string }) {
    const project = this.requireProject();
    const epoch = this.viewDocumentEpoch;
    const lane = scope?.lane ?? method;
    const assertCurrent = () => {
      if (this.closing || this.project !== project || this.viewDocumentEpoch !== epoch) {
        throw new Error("The active study changed while reading CytAssist values.");
      }
    };
    this.cytassistReads.get(lane)?.operation.cancel();
    const operation = new CytAssistOperation();
    this.cytassistReads.set(lane, { id: scope?.id, operation });
    return this.cytassistQueue.request("cytassist-read", async () => {
      assertCurrent();
      const result = await operation.run(marker =>
        this.control.request(`research_cytassist_${method}`, { project, ...params, _cancel_marker: marker }, 0),
      );
      assertCurrent();
      operation.check();
      return result;
    }, "default", lane).finally(() => {
      if (this.cytassistReads.get(lane)?.operation === operation) this.cytassistReads.delete(lane);
    });
  }

  private cancelCytAssistReads(): void {
    for (const { operation } of this.cytassistReads.values()) operation.cancel();
    this.cytassistQueue.cancelPending();
  }

  private createViewerQueue(): ViewerRequestQueue {
    const viewer = this.viewer;
    return new ViewerRequestQueue(async (operation, params) => {
      const { project, epoch, request, grouped, verifyTarget } = params as {
        project: string;
        epoch: number;
        request: object;
        grouped?: boolean;
        verifyTarget?: Record<string, unknown>;
      };
      const assertCurrent = () => {
        if (this.closing || this.viewer !== viewer || this.project !== project || this.viewDocumentEpoch !== epoch)
          throw new Error("The image view is no longer current.");
      };
      assertCurrent();
      if (grouped) {
        checkZarrGroup(request);
        const batch = await viewer.request(
          "research_zarr_display_tiles",
          verifyTarget ? { project, request, verify_view_target: verifyTarget } : { project, request },
          0,
        );
        assertCurrent();
        return checkedTileImages(batch, request);
      }
      const output = await viewer.request(
        "research_execute",
        verifyTarget
          ? { project, operation, request, verify_view_target: verifyTarget }
          : { project, operation, request },
        0,
      );
      assertCurrent();
      return output;
    });
  }

  private queueViewerRead(
    project: string,
    operation: string,
    request: object,
    lane: string,
    scope?: string,
    verifyTarget?: Record<string, unknown>,
  ): Promise<unknown> {
    return this.viewerQueue.request(
      operation,
      { project, epoch: this.viewDocumentEpoch, request, ...(verifyTarget ? { verifyTarget } : {}) },
      lane,
      scope,
    );
  }

  private async directSourceRead(project: string, operation: "viewer_defaults" | "source_annotations", request: object): Promise<unknown> {
    const params = { project, operation, request };
    const source = this.viewerSource;
    if (!source || source.project !== project || source.epoch !== this.viewDocumentEpoch ||
        source.id !== (request as { source_id?: unknown }).source_id)
      return this.control.request("research_execute", params);

    // The engine serializes this read with queued decoding and rechecks source
    // identity itself. The import receipt only selects the worker.
    const output = await this.viewer.request<{ source_id: string; source_sha256: string }>("research_execute", params);
    if (this.closing || this.switching || this.viewerSource !== source)
      throw new Error("The image is no longer current.");
    if (output?.source_id !== source.id || output.source_sha256 !== source.sha256) {
      const label = operation === "viewer_defaults" ? "Display defaults" : "Source annotations";
      throw new Error(`${label} do not match the imported image.`);
    }
    return output;
  }

  private replaceViewDocument(project: string | null, sessionId: string | null, reason?: "copy" | "instrument"): void {
    // Creating the initial managed study precedes preview launch. A later
    // document replacement revokes the bound opening immediately.
    if (this.volumePreview && this.volumePreview.epoch !== null) this.volumePreview.stop();
    this.cancelNucleiModelInstall();
    this.organoidPositionsPreview = null;
    this.project = project;
    this.sessionId = sessionId;
    this.agentSetup = null;
    this.acquisition = null;
    this.vendorGrants.clear();
    this.lifPreview = null;
    this.viewerSource = null;
    this.viewerQueue.cancelPending(new Error("The image study changed."));
    this.cancelCytAssistReads();
    this.resultSearch.reset();
    this.cytAssistRelink.clear();
    // A standalone boundary comparison has no study source or image grant.
    // Keep its local strokes while revoking every study-bound reader.
    const molecular = this.molecular.boundary?.data;
    if (!molecular || (molecular.kind === "comparison" && molecular.study_id)) this.molecular.clear();
    this.viewDocumentEpoch += 1;
    this.trainingPackages.reset();
    this.trainingDisplayRequestSeq += 1;
    this.clearTrainingDisplay(true);
    this.computeStudyBinding = project ? randomUUID() : null;
    for (const listener of [...this.viewDocumentListeners]) {
      if (reason === undefined) listener();
      else listener(reason);
    }
  }

  private async remember(project: string): Promise<void> {
    const state = await this.sessions.rememberOpened(
      project,
      path.basename(project, ".loci-study"),
    );
    this.replaceViewDocument(project, state.sessionId);
  }

  private async snapshot(): Promise<unknown> {
    if (!this.project) {
      const epoch = this.viewDocumentEpoch;
      const resolved = await this.sessions.resolveActive();
      if (!resolved.projectPath || resolved.state.status !== "ready") return null;
      const candidate = await this.engineSnapshot(resolved.projectPath);
      const hasQueuedJobs = Boolean(
        candidate?.jobs?.some((j) => j.state === "queued" || j.state === "running"),
      );
      if (!hasQueuedJobs || this.switching || this.project || this.viewDocumentEpoch !== epoch) {
        return null;
      }
      this.replaceViewDocument(resolved.projectPath, resolved.state.sessionId);
      return candidate;
    }
    return this.engineSnapshot(this.requireProject());
  }

  /** Private main-process identity for layout scoping; never expose it to a renderer. */
  getViewDocumentIdentity(): string | null {
    return this.project;
  }

  /** Subscribe the main coordinator to synchronous study replacement invalidation. */
  onViewDocumentChanged(listener: (reason?: "copy" | "instrument") => void): () => void {
    if (typeof listener !== "function") throw new Error("Document listener must be a function.");
    this.viewDocumentListeners.add(listener);
    return () => this.viewDocumentListeners.delete(listener);
  }

  getViewSnapshot(): Promise<ResearchSnapshot> {
    return this.viewAccess.getSnapshot();
  }

  executeImageView(
    target: ImageViewTargetSnapshot,
    operation: unknown,
    request: unknown,
    options?: unknown,
    access: ImageViewAccess = "read",
    assertTargetCurrent?: () => void,
  ): Promise<unknown> {
    return this.viewAccess.execute(
      target,
      operation,
      request,
      options,
      access,
      assertTargetCurrent,
    );
  }

  executeImageViewZarrTiles(
    target: ImageViewTargetSnapshot,
    group: unknown,
    lane?: unknown,
    assertTargetCurrent?: () => void,
  ): Promise<string[]> {
    return this.viewAccess.executeZarrTiles(target, group, lane, assertTargetCurrent);
  }

  cancelImageView(viewId: string): void {
    this.viewAccess.cancel(viewId);
  }

  async savedComparisons(): Promise<StudyComparisons | null> {
    if (!this.project) return null;
    const { project, viewDocumentEpoch } = this;
    const result = await this.control.request<StudyComparisons>("research_boundary_list", { project }, 0);
    if (this.project !== project || viewDocumentEpoch !== this.viewDocumentEpoch || this.closing)
      throw new Error("Reopen molecular data in the current study.");
    return comparisonCatalog(result);
  }

  async openComparison(catalog: StudyComparisons, sha: string) {
    return this.withBoundaryStudy(async project => {
      const data = await this.molecular.openStored(this.control, project, catalog, sha);
      this.sectionWorker ??= new EngineWorkerClient(undefined, { idleTimeoutMs: IDLE_SECTION_WORKER_MS });
      return data;
    });
  }

  async withBoundaryStudy<T>(run: (project: string) => Promise<T>): Promise<T> {
    if (this.switching || this.running || this.closing) throw new Error("Finish the current study operation first.");
    const project = this.requireProject();
    this.switching = true;
    try { return await run(project); }
    finally { this.switching = false; }
  }

  async chooseMolecular(annDataOnly = false, onSectionRead?: () => void) {
    if (this.switching || this.running || this.closing)
      throw new Error("Finish the active operation before opening molecular data.");
    const result = await this.molecular.open(this.control, annDataOnly,
      () => {
        onSectionRead?.();
        return this.sectionWorker ??= new EngineWorkerClient(undefined, { idleTimeoutMs: IDLE_SECTION_WORKER_MS });
      });
    if (result && !this.molecular.boundary && !this.molecular.visium) this.releaseSectionWorker();
    return result;
  }

  private releaseSectionWorker() {
    const worker = this.sectionWorker;
    if (!worker) return;
    this.sectionWorker = undefined;
    this.drainingSections.add(worker);
    void worker.dispose().finally(() => this.drainingSections.delete(worker));
  }

  cancelSectionRead() {
    return this.sectionWorker?.cancelCurrent() ?? false;
  }

  visiumAccess() {
    const session = this.molecular.visium;
    if (this.closing || !session || !this.sectionWorker) throw new Error("Reopen the Visium HD file.");
    return { session, worker: this.sectionWorker, current: () => !this.closing && this.molecular.visium === session };
  }

  boundaryAccess() {
    const session = this.molecular.boundary;
    if (this.closing || !session || !this.sectionWorker) throw new Error("Reopen the molecular file.");
    return { session, worker: this.sectionWorker, current: () => !this.closing && this.molecular.boundary === session };
  }

  clearMolecular() {
    this.molecular.clear();
    this.releaseSectionWorker();
    this.cytassistReads.get("molecular")?.operation.cancel();
  }

  async readMarker(request: unknown) {
    if (this.switching || this.closing) throw new Error("Reopen the AnnData file.");
    return this.molecular.marker(this.control, request);
  }

  private async listCytAssistSections() {
    const project = this.requireProject();
    const epoch = this.viewDocumentEpoch;
    const result = await this.control.request("research_cytassist_list", { project }, 0);
    if (this.project !== project || this.viewDocumentEpoch !== epoch || this.closing)
      throw new Error("The active study changed while reading CytAssist sections.");
    return checkedCytAssistSections(result);
  }

  async instrumentCatalog(): Promise<RunCatalog> {
    const project = this.project, epoch = this.viewDocumentEpoch;
    if (!project) return { project: null, runs: [] };
    const [{ project: meta }, session] = await Promise.all([this.engineSnapshot(project), this.sessionState()]);
    if (!meta.project_id) throw new Error("Reopen the study to read its instrument runs.");
    const { runs } = await this.control.request<Pick<RunCatalog, "runs">>("research_instrument_list",
      { project, project_id: meta.project_id });
    if (this.closing || epoch !== this.viewDocumentEpoch) throw new Error("The active study changed.");
    return {
      project: { project_id: meta.project_id, title: meta.title,
        saved: session.status === "ready" && session.sessionId === this.sessionId && session.saved },
      runs,
    };
  }

  readInstrument(request: InstrumentRead) {
    if (this.closing || this.switching) throw new Error("Wait for the study operation to finish.");
    if ("paths" in request) return this.control.request<InstrumentPage>("research_instrument_preview", request);
    return this.control.request<InstrumentPage>("research_instrument_read", { project: this.requireProject(), ...request });
  }

  async instrumentComparison(projectId: string, key: RunKey,
    operation: { destination: string; view_sha256: string } | { source: string }) {
    if (this.closing || this.switching) throw new Error("Wait for the study operation to finish.");
    const project = this.requireProject();
    const method = "source" in operation ? "research_instrument_verify" : "research_instrument_export";
    this.switching = "instrument";
    try {
      return await this.control.request<ComparisonReceipt>(method, { project, project_id: projectId, ...key, ...operation });
    } finally { this.switching = false; }
  }

  async shareInstrument(projectId: string, instrument_view: InstrumentPin, expires_at: string, destination: string) {
    if (this.closing || this.running || this.switching) throw new Error("Finish the current study operation first.");
    const project = this.requireProject();
    this.switching = "instrument";
    const method = instrument_view.scope === "plate-assay" ? "research_share_plate_assay"
      : instrument_view.scope === "plate-groups" ? "research_share_plate_groups" : "research_share_instrument";
    try {
      return await this.control.request<{
        schema: string; project_id: string; instrument_view: InstrumentPin; policy_sha256: string;
        expires_at: string; disclosures: string[]; operations: string[];
      }>(method, { project, project_id: projectId, instrument_view, expires_at, destination }, 0);
    } finally { this.switching = false; }
  }

  /** Publishing the first run is the only data action that can create a study. */
  async saveInstrument(projectId: string | null, command: InstrumentChange, assertCurrent: () => void) {
    if (this.closing || this.running || this.switching)
      throw new Error("Finish or cancel the active study operation first.");
    assertCurrent();
    const project = this.project;
    if (!!project !== !!projectId) throw new Error("The study changed. Open the run again.");
    this.switching = project ? "instrument" : true;
    try {
      const { action, ...payload } = command;
      if (project) {
        const receipt = await this.control.request<SavedRun>("research_instrument_" + action,
          { project, project_id: projectId, ...payload });
        return { receipt, created: null };
      }
      if (command.action !== "add") throw new Error("Select an export first.");
      const title = path.basename(command.paths[0]).replace(/\.[^.]+$/u, "") || "Instrument study";
      const reservation = await this.sessions.reserve(title);
      try {
        assertCurrent();
        const folder = reservation.projectPath;
        const { project_id, receipt } = await this.control.request<{ project_id: string; receipt: SavedRun }>(
          "research_instrument_create", { path: folder, title, ...payload });
        if (!project_id || receipt.sha256 !== command.sha256) throw new Error("Could not verify the new study.");
        const session = await this.sessions.adopt(reservation);
        this.replaceViewDocument(folder, session.sessionId, "instrument");
        return { receipt, created: { project_id, title, saved: false } };
      } catch (error) {
        this.sessions.release(reservation);
        throw error;
      }
    } finally {
      this.switching = false;
    }
  }

  async molecularStudy(): Promise<import("../shared/molecular").MolecularStudy | null> {
    if (!this.project) return null;
    const [sections, { project, sources }] = await Promise.all([this.listCytAssistSections(), this.getViewSnapshot()]);
    return {
      project: { project_id: project.project_id, title: project.title }, sections,
      sources: sources.filter(s => sections.some(row => row.source_id === s.id && row.source_sha256 === s.sha256)),
    };
  }

  async molecularGene(value: unknown) {
    return this.cytAssistGene(value, { lane: "molecular" });
  }

  private async cytAssistGene(value: unknown, scope?: CytAssistReadScope | { lane: "molecular"; id?: undefined }) {
    const validated = checkedCytAssistGeneRequest(value);
    const result = await this.readCytAssist("gene", validated, scope);
    checkCytAssistQueryIdentity(result, validated);
    return checkedCytAssistGenePage(result, validated.feature_id, validated.limit);
  }

  private async sessionState(): Promise<ManagedSessionState> {
    return (await this.sessions.resolveActive()).state;
  }

  private pickerOptions(kind: unknown): Parameters<typeof dialog.showOpenDialog>[0] {
    if (kind !== "files" && kind !== "folder" && kind !== "dicom" && kind !== "ome_zarr")
      throw new Error("Choose a supported image import route.");
    return {
      title:
        kind === "dicom"
          ? "Select all files from one DICOM image series"
          : kind === "ome_zarr"
            ? "Select an OME-Zarr image directory"
            : kind === "folder"
              ? "Select a folder of research images"
              : "Add microscopy or medical images",
      properties:
        kind === "ome_zarr" || kind === "folder"
          ? ["openDirectory"]
          : ["openFile", "multiSelections"],
      filters:
        kind === "dicom"
          ? [
              { name: "DICOM series files", extensions: ["dcm", "ima"] },
              { name: "All files", extensions: ["*"] },
            ]
          : kind === "ome_zarr" || kind === "folder"
            ? undefined
            : [
                {
                  name: "Research images",
                  extensions: [
                    "tif", "tiff", "ims", "png", "jpg", "jpeg", "nii",
                    "gz", "nrrd", "nhdr", "svs", "ndpi",
                  ],
                },
              ],
    };
  }

  private async pickedSources(kind: unknown, singleVolume = false, allowScan = false): Promise<NativePickedResearchSources | null> {
    const options = this.pickerOptions(kind);
    if (allowScan) options.filters?.[0]?.extensions.push("lif", "czi");
    if (singleVolume) {
      const acceptsDirectories = process.platform === "darwin";
      options.title = acceptsDirectories
        ? "Choose one image file or OME-Zarr store to open in 3D"
        : "Choose one image file to open in 3D";
      // Only macOS can select both files and directories in one native dialog.
      options.properties = acceptsDirectories ? ["openFile", "openDirectory"] : ["openFile"];
      if (acceptsDirectories) options.filters?.[0]?.extensions.push("zarr");
    }
    const defaultPath = await rememberedDialogDirectory("imageOpen");
    if (defaultPath) options.defaultPath = defaultPath;
    const picked = await dialog.showOpenDialog(options);
    if (picked.canceled || picked.filePaths.length === 0) return null;
    if (singleVolume && picked.filePaths.length !== 1)
      throw new Error("Choose one image file or OME-Zarr store to open in 3D.");
    const firstPath = picked.filePaths[0];
    if (kind === "folder") {
      const paths = await collectImageFolder(firstPath);
      return { paths, importRoot: firstPath, dialogDirectory: firstPath, relativePaths: paths.map((item) =>
        path.relative(firstPath, item).split(path.sep).join("/")) };
    }
    // A store is an image source too. Start beside it, outside its internal arrays.
    return { paths: picked.filePaths, dialogDirectory: path.dirname(firstPath),
      relativePaths: picked.filePaths.map((item) => path.basename(item)) };
  }

  private async choose(create: boolean): Promise<unknown> {
    if (this.running || this.switching)
      throw new Error("Finish or cancel the active study operation first.");
    this.switching = true;
    try {
      let candidate: string;
      if (create) {
        const picked = await dialog.showSaveDialog({
          title: "Create research study",
          defaultPath: "Untitled study.loci-study",
          buttonLabel: "Create study",
          filters: [{ name: "Loci study", extensions: ["loci-study"] }],
        });
        if (picked.canceled || !picked.filePath) return null;
        candidate = picked.filePath.endsWith(".loci-study")
          ? picked.filePath
          : picked.filePath + ".loci-study";
        const created = await this.control.request("research_create", {
          path: candidate,
          title: path.basename(candidate, ".loci-study"),
        });
        try {
          await this.remember(candidate);
        } catch {
          throw new Error("The study was created, but Recent work could not be updated. Choose Open study and select the folder you just created.");
        }
        return created;
      }
      const picked = await dialog.showOpenDialog({
        title: "Open research study",
        properties: ["openDirectory"],
      });
      if (picked.canceled || !picked.filePaths[0]) return null;
      candidate = picked.filePaths[0];
      const snapshot = await this.engineSnapshot(candidate);
      await this.remember(candidate);
      return snapshot;
    } finally {
      this.switching = false;
    }
  }

  private async addSources(kind: unknown = "files"): Promise<unknown> {
    if (this.closing) throw new Error("Loci is closing.");
    this.requireProject();
    if (this.switching)
      throw new Error("Wait for the study to finish opening.");
    this.switching = true;
    try {
      const picked = await this.pickedSources(kind);
      if (!picked) return await this.snapshot();
      return await this.importNativeSelection(picked, kind);
    } finally {
      this.switching = false;
    }
  }

  private async openLifPreview(file: string, epoch: number) {
    const result = await this.control.request<{ scan: unknown }>("research_lif_spectrum", {
      source: file, expected_sha256: null, roi: null,
    }, 0);
    if (this.closing || epoch !== this.viewDocumentEpoch) throw new Error("Choose the file again.");
    if (result.scan === null) return null;
    const scan = checkedLifScan(result.scan);
    const id = randomUUID();
    this.lifPreview = { id, project: this.project, source: file, sha: scan.source_sha256,
      width: scan.width, height: scan.height, bands: scan.bands.length };
    return { source_name: path.basename(file), preview_id: id, scan };
  }

  private async browseAcquisition(picked: NativePickedResearchSources, epoch: number) {
    if (picked.paths.length !== 1) throw new Error("Choose one Leica LIF or Zeiss CZI at a time.");
    this.acquisition = null;
    this.lifPreview = null;
    const file = picked.paths[0];
    if (path.extname(file).toLowerCase() === ".lif") {
      const emission = await this.openLifPreview(file, epoch);
      if (emission) return emission;
    }
    const { identity, ...catalogue } = checkedCatalogue(
      await this.control.request("research_acquisition", { source: file }, 0));
    if (this.closing || this.viewDocumentEpoch !== epoch) throw new Error("Choose the file again.");
    const grant = { ...catalogue, acquisition_id: randomUUID(), source_name: path.basename(file) };
    this.acquisition = { grant, picked, epoch, identity };
    return grant;
  }

  private async openImages(kind: unknown = "files", singleVolume = false, previewRequest?: VolumePreviewRequest): Promise<unknown> {
    if (this.closing) throw new Error("Loci is closing.");
    if (this.running || this.switching)
      throw new Error("Finish or cancel the active study operation first.");
    this.switching = true;
    const epoch = this.viewDocumentEpoch;
    let preview: VolumePreviewOpening | null = null;
    try {
      if (previewRequest) preview = this.watchVolumePreview(previewRequest);
      const allowScan = !singleVolume && kind === "files";
      const picked = await this.pickedSources(kind, singleVolume, allowScan);
      if (!picked) return null;
      const route = singleVolume ? await this.volumeImportKind(picked.paths[0]) : kind;
      if (this.closing || this.viewDocumentEpoch !== epoch)
        throw new Error("The selected image no longer belongs to the active opening request.");
      if (allowScan && picked.paths.some(file => /\.(?:lif|czi)$/iu.test(file)))
        return await this.browseAcquisition(picked, epoch);
      if (!singleVolume && route !== "ome_zarr") return await this.importNativeSelection(picked, route);
      // Single-store 2D opens can use the same verified reader for registration,
      // display defaults and tiles. Keep the write protected behind pending reads.
      const pending = this.importNativeSelection(picked, route, singleVolume ? "volume" : "store", preview);
      this.viewerImport = pending;
      return await pending;
    } catch (error) {
      preview?.publish(null);
      throw error;
    } finally {
      preview?.stop();
      this.viewerImport = null;
      this.switching = false;
    }
  }

  private watchVolumePreview({ event, requestId, trusted }: VolumePreviewRequest): VolumePreviewOpening | null {
    const { sender, senderFrame: frame } = event;
    if (!frame || sender.isDestroyed() || frame.isDestroyed() || frame.detached || sender.mainFrame !== frame) return null;

    let scheduled: ReturnType<typeof setTimeout> | null = null;
    let releaseHeadStart: (() => void) | null = null;
    let reader: EngineWorkerClient | null = null;
    let cleared = false;
    let published = false;
    const closeReader = () => {
      const worker = reader;
      reader = null;
      worker?.forceDispose(new Error("The provisional volume reader has finished."));
    };
    const current = () => {
      if (this.volumePreview !== opening || this.closing || opening.epoch !== this.viewDocumentEpoch ||
          sender.isDestroyed() || frame.isDestroyed() || frame.detached || sender.mainFrame !== frame) return false;
      try { trusted(event); return true; } catch { return false; }
    };
    const onNavigation = (details: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>) => {
      if (details.isMainFrame) opening.stop();
    };
    const onSenderGone = () => opening.stop();
    const readPreview = async (path: string) => {
      if (!current()) { opening.stop(); return; }
      try {
        reader = new EngineWorkerClient(VOLUME_PREVIEW_RESPONSE_BYTES);
        const result = await reader.request<unknown>("research_zarr_opening_overview", { path, opening_id: requestId }, VOLUME_PREVIEW_TIMEOUT_MS);
        if (current()) opening.publish(previewPayload(result, requestId));
      } catch { opening.publish(null); }
      finally {
        releaseHeadStart?.();
        closeReader();
      }
    };
    const opening: VolumePreviewOpening = {
      epoch: null,
      get published() { return published; },
      start: (path, prioritize) => {
        if (this.volumePreview !== opening || this.closing) return;
        opening.epoch = this.viewDocumentEpoch;
        if (prioritize) {
          return new Promise<void>(resolve => {
            const deadline = setTimeout(() => releaseHeadStart?.(), VOLUME_PREVIEW_HEAD_START_MS);
            releaseHeadStart = () => {
              clearTimeout(deadline);
              releaseHeadStart = null;
              resolve();
            };
            void readPreview(path);
          });
        }
        scheduled = setTimeout(() => {
          scheduled = null;
          void readPreview(path);
        }, VOLUME_PREVIEW_DELAY_MS);
      },
      publish: (preview) => {
        if ((preview === null && cleared) || !current()) return;
        const payload: VolumeOpeningPreviewEvent = { request_id: requestId, preview };
        try {
          frame.send(VOLUME_PREVIEW_CHANNEL, payload);
          cleared = preview === null;
          published ||= preview !== null;
        } catch { opening.stop(); }
      },
      stop: () => {
        if (this.volumePreview !== opening) return;
        this.volumePreview = null;
        if (scheduled !== null) clearTimeout(scheduled);
        releaseHeadStart?.();
        closeReader();
        sender.removeListener("did-start-navigation", onNavigation);
        sender.removeListener("render-process-gone", onSenderGone);
        sender.removeListener("destroyed", onSenderGone);
      },
    };
    this.volumePreview = opening;
    sender.on("did-start-navigation", onNavigation);
    sender.once("render-process-gone", onSenderGone);
    sender.once("destroyed", onSenderGone);
    return opening;
  }

  private async volumeImportKind(selected: string): Promise<"files" | "ome_zarr"> {
    const stat = await fs.lstat(selected).catch(() => null);
    if (stat?.isFile()) return "files";
    if (stat?.isDirectory() && path.extname(selected).toLowerCase() === ".zarr") return "ome_zarr";
    throw new Error("Choose an image file or an OME-Zarr directory ending in .zarr.");
  }

  private async importNativeSelection(
    picked: NativePickedResearchSources, kind: unknown, direct?: ViewerImport, preview?: VolumePreviewOpening | null,
  ): Promise<unknown> {
    const result = await this.importSelectedPaths(picked, kind, direct, preview);
    // Preference I/O cannot turn a completed import into a failure.
    await rememberDialogDirectory("imageOpen", picked.dialogDirectory).catch(() => undefined);
    return result;
  }

  private async importSelectedPaths(picked: PickedResearchSources, kind: unknown, direct?: ViewerImport, preview?: VolumePreviewOpening | null): Promise<unknown> {
    const { paths, relativePaths } = picked;
    if (direct && (!this.switching || paths.length !== 1 || picked.importRoot ||
        (kind !== "ome_zarr" && !((direct === "volume" || direct === "acquisition") && kind === "files"))))
      throw new Error("Choose one image from the native picker.");
    let project = this.project;
    if (!project) {
      const title = path.basename(paths[0]).replace(/\.[^.]+$/u, "") || "Untitled study";
      const reservation = await this.sessions.reserve(title);
      try {
        await this.control.request("research_create", {
          path: reservation.projectPath,
          title,
        });
      } catch (error) {
        this.sessions.release(reservation);
        throw error;
      }
      const state = await this.sessions.adopt(reservation);
      project = reservation.projectPath;
      this.replaceViewDocument(project, state.sessionId);
    }
    const params = {
      project, paths, relative_paths: relativePaths,
      ...(picked.acquisition ? { acquisition: picked.acquisition } : {}),
      ...(picked.importRoot ? { import_root: picked.importRoot } : {}),
      kind: kind === "dicom" ? "dicom" : kind === "ome_zarr" ? "ome_zarr" : "files",
    };
    if (!direct) return this.control.request("research_import", params, 0);

    // Only the locked, single-source native picker may send a durable import
    // to the viewer. Keeping it on this worker retains the verified reader.
    const epoch = this.viewDocumentEpoch;
    this.viewerQueue.cancelPending();
    if (direct === "volume" && kind === "ome_zarr") {
      const prioritize = this.prioritizedVolumePreviewPath === paths[0];
      if (prioritize) this.prioritizedVolumePreviewPath = null;
      // This in-memory hint only schedules a fresh provisional read. Durable
      // registration always runs with the original picker grant and strict checks.
      const headStart = preview?.start(paths[0], prioritize);
      if (headStart) await headStart;
    }
    const receipt = await this.viewer.request<ResearchImageImportReceipt>(
      "research_import", { ...params, include_import_receipt: true }, 0);
    if (this.project !== project || this.viewDocumentEpoch !== epoch)
      throw new Error("The study changed while opening the image.");
    const bindings = receipt?.imported_sources;
    const binding = Array.isArray(bindings) && bindings.length === 1 ? bindings[0] : null;
    const matches = receipt?.snapshot?.sources?.filter(source => source.id === binding?.id);
    if (!binding || !/^[a-f0-9]{32}$/u.test(binding.id) || !/^[a-f0-9]{64}$/u.test(binding.sha256) ||
        matches?.length !== 1 || matches[0].sha256 !== binding.sha256 || matches[0].locator_state === "relink-required")
      throw new Error("The import did not return an exact source binding.");
    const [source] = matches;
    const bytes = source.size_bytes ?? 0;
    if (kind === "ome_zarr" && source.source_kind === "ome_zarr" && preview?.published &&
        Number.isSafeInteger(bytes) && bytes >= VOLUME_PREVIEW_PRIORITY_MIN_BYTES)
      this.prioritizedVolumePreviewPath = paths[0];
    if (picked.acquisition && (source.source_kind !== "native" ||
        source.metadata?.selected_series !== picked.acquisition.series))
      throw new Error("The import did not return the selected acquisition series.");
    this.viewerSource = { project, epoch, id: binding.id, sha256: binding.sha256 };
    return direct === "store" ? receipt.snapshot : receipt;
  }

  private async checkedDroppedPaths(value: unknown): Promise<DroppedResearchSelection> {
    // These strings are produced by Electron webUtils.getPathForFile in the
    // isolated preload. They are still bounded and rechecked here before main
    // grants them to the engine.
    if (!Array.isArray(value) || value.length < 1 || value.length > 10_000 ||
        Buffer.byteLength(JSON.stringify(value), "utf8") > 1024 * 1024) {
      throw new Error("Drop between 1 and 10000 local images.");
    }
    const paths: string[] = [];
    for (const candidate of value) {
      if (typeof candidate !== "string" || CONTROL_CHARACTER.test(candidate) ||
          !path.isAbsolute(candidate) || path.normalize(candidate) !== candidate) {
        throw new Error("A dropped image location is invalid.");
      }
      const stat = await fs.lstat(candidate).catch(() => null);
      if (!stat || stat.isSymbolicLink() || (!stat.isDirectory() && !stat.isFile()))
        throw new Error("Dropped items must be plain local files or directories.");
      paths.push(candidate);
    }
    if (paths.length > 1) {
      for (const item of paths) {
        const stat = await fs.lstat(item);
        if (!stat.isFile() || !isFolderImage(item))
          throw new Error("Drop multiple items only when every item is a supported image file.");
      }
      return { route: "files", picked: {
        paths,
        relativePaths: paths.map((item) => path.basename(item)),
      } };
    }
    const selected = paths[0];
    const stat = await fs.lstat(selected);
    const lower = selected.toLocaleLowerCase("en-US");
    if (stat.isDirectory()) {
      if (lower.endsWith(".loci-study")) return { route: "study", path: selected };
      if (lower.endsWith(".zarr")) return { route: "ome_zarr", picked: {
        paths: [selected], relativePaths: [path.basename(selected)],
      } };
      const sources = await collectImageFolder(selected);
      return { route: "files", picked: {
        paths: sources,
        importRoot: selected,
        relativePaths: sources.map((item) => path.relative(selected, item).split(path.sep).join("/")),
      } };
    }
    if (lower.endsWith(".loci-project")) return { route: "legacy", path: selected };
    if (lower.endsWith(".lif") || lower.endsWith(".czi"))
      return { route: "acquisition", picked: {
        paths: [selected], relativePaths: [path.basename(selected)], dialogDirectory: path.dirname(selected),
      } };
    if (!isFolderImage(selected))
      throw new Error("Drop a supported image, image folder, Loci study, or legacy Loci project.");
    return { route: "files", picked: {
      paths: [selected], relativePaths: [path.basename(selected)],
    } };
  }

  private async importLegacyPath(selected: string): Promise<unknown> {
    const prepared = await prepareLegacyProjectImport(
      selected,
      path.join(app.getPath("userData"), "working-results"),
    );
    let project = this.project;
    if (!project) {
      const reservation = await this.sessions.reserve(prepared.legacy_project.title);
      try {
        await this.control.request("research_create", {
          path: reservation.projectPath,
          title: prepared.legacy_project.title,
        });
      } catch (error) {
        this.sessions.release(reservation);
        throw error;
      }
      const state = await this.sessions.adopt(reservation);
      project = reservation.projectPath;
      this.replaceViewDocument(project, state.sessionId);
    }
    return this.control.request("research_import_legacy_project", {
      project,
      ...prepared,
    }, 0);
  }

  private tissueImportPhase(profileValue: unknown): ResearchTissueImportPhase {
    const profileId = requireTissueProfile(profileValue), active = this.tissueSetup;
    return { profile_id: profileId, operation_id: active?.profileId === profileId ? active.id : null,
      phase: active?.profileId === profileId ? active.phase : "idle",
      cancel_requested: active?.profileId === profileId ? active.cancelled : false };
  }

  private cancelTissueImport(profileValue: unknown): { cancelled: boolean; phase: ResearchTissueImportPhase["phase"] } {
    const profileId = requireTissueProfile(profileValue), active = this.tissueSetup;
    if (!active || active.profileId !== profileId) return { cancelled: false, phase: "idle" };
    if (active.phase === "importing") return { cancelled: false, phase: "importing" };
    if (!active.resumeAfterSwitch && active.cancelDownload && !active.cancelDownload())
      return { cancelled: active.cancelled, phase: active.phase };
    active.cancelled = true;
    active.resumeAfterSwitch?.();
    return { cancelled: true, phase: active.phase };
  }

  private cancelNucleiModelInstall(): boolean {
    const active = this.nucleiInstall;
    if (!active || active.qualifying || active.controller.signal.aborted) return false;
    active.controller.abort();
    return true;
  }

  /** Only called after a separate library check and an explicit study action. */
  async adoptSetupModel(directory: string, digest: string): Promise<void> {
    if (this.running || this.switching || this.closing || this.nucleiInstall || !/^[0-9a-f]{64}$/.test(digest))
      throw new Error("Finish the active study operation before adding a model.");
    const project = this.requireProject();
    const reservation = { id: "import-library-model", project };
    this.running = reservation;
    try {
      await this.worker.request("research_import_model", {
        project, path: directory, working_bytes: 2 * 1024 ** 3, expected_package_sha256: digest,
      }, 0);
    } finally {
      if (this.running === reservation) this.running = null;
    }
  }

  private async installNucleiModel(workingBytes: unknown): Promise<unknown> {
    if (typeof workingBytes !== "number" || !Number.isSafeInteger(workingBytes) ||
        workingBytes < 1024 ** 2 || workingBytes > 8 * 1024 ** 3)
      throw new Error("Choose a model working-memory budget between 1 MiB and 8 GiB.");
    if (this.nucleiInstall || this.running || this.switching || this.closing)
      throw new Error("Finish or cancel the active study operation first.");
    const project = this.requireProject(), epoch = this.viewDocumentEpoch;
    const active = { controller: new AbortController(), qualifying: false, finished: Promise.resolve<unknown>(undefined) };
    this.nucleiInstall = active;
    try {
      active.finished = withNucleiModelPackage(app.getPath("temp"), active.controller.signal, async (directory) => {
        if (this.project !== project || this.viewDocumentEpoch !== epoch || this.switching ||
            this.closing || active.controller.signal.aborted)
          throw new Error("The study changed. Open the Model Zoo in the intended study.");
        if (this.running) throw new Error("Finish the active study operation before installing the model.");
        const reservation = { id: "qualify-nuclei-model", project };
        active.qualifying = true;
        this.running = reservation;
        try {
          return await this.worker.request("research_import_model", {
            project, path: directory, working_bytes: workingBytes,
            expected_package_sha256: NUCLEI_MODEL_INSTALL.packageSha256,
          }, 0);
        } finally {
          if (this.running === reservation) this.running = null;
        }
      });
      return await active.finished;
    } catch (error) {
      if (active.controller.signal.aborted) throw new Error("Model download cancelled.");
      throw error;
    } finally {
      this.nucleiInstall = null;
    }
  }

  private async mindGrabArchive(): Promise<string | null> {
    if (await this.mindgrab.status() === "ready") return this.mindgrab.pathForRun();
    const picked = await dialog.showOpenDialog({
      title: process.platform === "win32" ? "Choose the BrainChop Core 1.1.3 Windows x64 archive"
        : "Choose the BrainChop Core 1.1.3 Apple silicon archive",
      properties: ["openFile"],
      filters: [process.platform === "win32" ? { name: "ZIP archive", extensions: ["zip"] }
        : { name: "Gzip archive (.tar.gz)", extensions: ["gz"] }],
    });
    if (picked.canceled) return null;
    if (picked.filePaths.length !== 1 || !path.isAbsolute(picked.filePaths[0]))
      throw new Error("Choose one local MindGrab runtime archive.");
    return picked.filePaths[0];
  }

  private async tissueModelProfiles(): Promise<ResearchTissueProfiles> {
    const output = await this.control.request<ResearchTissueProfiles>("tissue_model_profiles", {});
    if (!Array.isArray(output?.profiles) || output.profiles.length !== 1 ||
        output.profiles[0]?.profile?.id !== "puma-tissue-cpu" ||
        output.profiles[0]?.store?.profile_id !== "puma-tissue-cpu" ||
        typeof output.profiles[0].store.provisioned !== "boolean") {
      throw new Error("Could not verify the managed tissue-model profile.");
    }
    return output;
  }

  private async importTissueModel(profileValue: unknown, mode: "pair" | "archive" | "download" = "pair"): Promise<ResearchTissueProfiles | null> {
    const profileId = requireTissueProfile(profileValue);
    if (this.tissueSetup || this.running || this.switching || this.closing)
      throw new Error("Finish the active study operation or model setup first.");
    const project = mode === "download" ? this.project : this.requireProject(), epoch = this.viewDocumentEpoch;
    let finish!: () => void;
    const finished = new Promise<void>((resolve) => { finish = resolve; });
    const active: TissueSetupOperation = { id: randomUUID(), profileId, project, epoch,
      phase: mode === "download" ? "downloading" : "choosing-weights", cancelled: false, finished, finish };
    this.tissueSetup = active;
    let reservation: { id: "tissue-model-import"; project: string | null } | null = null;
    const sameStudy = () => this.project === project && this.viewDocumentEpoch === epoch;
    const current = () => this.tissueSetup === active && (mode === "download" || sameStudy());
    const adopt = async (request: { archive_path: string } | { weights_path: string; receipt_path: string }) => {
      // A study may still be opening when the publisher transfer finishes. Keep the
      // staged file cancellable until the worker can be reserved for extraction.
      while (mode === "download" && this.switching && current() && !this.closing && !active.cancelled) {
        await new Promise<void>(resolve => { active.resumeAfterSwitch = resolve; });
        active.resumeAfterSwitch = undefined;
      }
      if (!current()) throw new Error("The study changed before the tissue-model import. Start setup again.");
      if (active.cancelled || this.running || this.switching || this.closing)
        throw new Error("Finish the active study operation before importing the model.");
      // Only the pinned publisher archive can complete outside its original study.
      // Never forward it via a replacement study, even if the path is unchanged.
      const importProject = sameStudy() ? project : null;
      reservation = { id: "tissue-model-import", project: importProject };
      this.running = reservation;
      active.phase = "importing";
      // Once extraction starts the exact local import drains on ordinary shutdown.
      const params = { profile_id: profileId, ...request };
      let output: ResearchTissueProfiles;
      if (importProject === null) {
        await this.worker.request("tissue_model_import", params, 0);
        output = await this.tissueModelProfiles();
      } else {
        await this.worker.request("research_execute", { project: importProject, operation: "tissue_model_import", request: params }, 0);
        output = await this.control.request<ResearchTissueProfiles>("research_execute", {
          project: importProject, operation: "tissue_model_profiles", request: {},
        });
      }
      if (!current()) throw new Error("The study changed during model import. Refresh model status in the current study.");
      if (!output || !Array.isArray(output.profiles) || output.profiles.length !== 1 ||
          output.profiles[0]?.profile?.id !== profileId || output.profiles[0]?.store?.profile_id !== profileId ||
          output.profiles[0].store.provisioned !== true)
        throw new Error("Tissue-model import did not return its exact managed profile. Refresh model status.");
      return output;
    };
    try {
      if (mode === "download") {
        const download = new CheckpointDownload("PUMA", PUMA_PUBLISHER_ARCHIVE,
          () => fs.realpath(app.getPath("userData")),
          async filename => ({ model_ready: true, profiles: await adopt({ archive_path: filename }) }));
        active.cancelDownload = () => download.cancel();
        try {
          return (await download.install()).profiles;
        } catch (error) {
          if (active.cancelled) return null;
          throw error;
        }
      }
      const selection = await dialog.showOpenDialog(mode === "archive" ? {
        title: "Choose original PUMA checkpoints archive", properties: ["openFile"],
        filters: [{ name: "PUMA checkpoints archive", extensions: ["zip"] }],
      } : { title: "Import exact PUMA network weights", properties: ["openFile"],
        filters: [{ name: "Converted PUMA network weights", extensions: ["pth"] }] });
      if (active.cancelled || selection.canceled || !selection.filePaths[0]) return null;
      if (!current()) throw new Error("The study changed while choosing tissue-model files. Start import again.");
      if (selection.filePaths.length !== 1 || !path.isAbsolute(selection.filePaths[0]))
        throw new Error("Choose one exact local model file.");
      if (mode === "archive") return await adopt({ archive_path: selection.filePaths[0] });
      active.phase = "choosing-receipt";
      const receipt = await dialog.showOpenDialog({ title: "Select the exact PUMA conversion receipt",
        properties: ["openFile"], filters: [{ name: "PUMA conversion receipt", extensions: ["json"] }] });
      if (active.cancelled || receipt.canceled || !receipt.filePaths[0]) return null;
      if (!current()) throw new Error("The study changed while choosing tissue-model files. Start import again.");
      if (receipt.filePaths.length !== 1 || !path.isAbsolute(receipt.filePaths[0]))
        throw new Error("Choose one exact local conversion receipt.");
      return await adopt({ weights_path: selection.filePaths[0], receipt_path: receipt.filePaths[0] });
    } finally {
      if (this.tissueSetup === active) this.tissueSetup = null;
      if (reservation && this.running === reservation) this.running = null;
      active.finish();
    }
  }

  private async execute(
    operation: unknown,
    request: unknown,
    options?: unknown,
  ): Promise<unknown> {
    if (this.closing) throw new Error("Loci is closing.");
    const project = this.requireProject();
    if (
      typeof operation !== "string" ||
      !request ||
      typeof request !== "object" ||
      Array.isArray(request)
    ) {
      throw new Error("Invalid research operation.");
    }
    if (this.switching) {
      const pin = this.publicationView;
      const binding = request as Record<string, unknown>;
      const permitted = pin?.project === project && pin.epoch === this.viewDocumentEpoch &&
        (pin.image === null ? operation === "save_source_view" :
          pin.image.id === binding.source_id && BOUND_VIEW_OPERATIONS.has(operation) &&
          (operation !== "save_source_view" || pin.image.sha256 === binding.source_sha256));
      if (!permitted) throw new Error("Wait for the study to finish opening.");
    }
    let viewerLane = "default";
    let taskKey: string | undefined;
    if (options !== undefined) {
      const prefix = KEYED_TASK_PREFIXES.get(operation);
      if (prefix && options && typeof options === "object" && !Array.isArray(options) && Object.keys(options).join(",") === "request_key") {
        const key = (options as Record<string, unknown>).request_key;
        if (typeof key !== "string" || !key.startsWith(prefix + ":") || !TASK_UUID.test(key.slice(prefix.length + 1))) {
          throw new Error(`Invalid ${prefix} task key.`);
        }
        taskKey = key;
      } else {
        if (!QUEUED_VIEW_OPERATIONS.has(operation) || !options || typeof options !== "object" ||
            Array.isArray(options) || Object.keys(options).join(",") !== "viewer_lane")
          throw new Error("Invalid viewer scheduling options.");
        const lane = (options as Record<string, unknown>).viewer_lane;
        if (typeof lane !== "string" || !/^[a-z0-9][a-z0-9_-]{0,63}$/u.test(lane)) throw new Error("Invalid viewer scheduling lane.");
        viewerLane = lane;
      }
    }
    assertResearchRequestBound(operation, request);
    if (operation === "tissue_model_import")
      throw new Error("Tissue model import requires the native file pickers.");
    if (operation === "tissue_model_profiles" && Object.keys(request).length !== 0)
      throw new Error("Tissue model profiles do not accept paths or settings.");
    if (operation.startsWith("workflow_graph_")) {
      const epoch = this.viewDocumentEpoch;
      const current = () => this.project === project && this.viewDocumentEpoch === epoch;
      if (operation !== "workflow_graph_advance") {
        const output = await this.control.request("research_execute", { project, operation, request });
        if (!current()) throw new Error("The composed workflow study changed. Its saved state remains in the original study.");
        if (operation === "workflow_graph_cancel" && this.running?.graphRunId === (request as { run_id?: string }).run_id) this.worker.cancelCurrent();
        return output;
      }
      if (this.running) throw new Error("A local study job is already running.");
      const runId = (request as { run_id?: unknown }).run_id;
      if (typeof runId !== "string" || !/^[a-f0-9]{32}$/u.test(runId) || Object.keys(request).join(",") !== "run_id") throw new Error("Choose one exact composed workflow run.");
      this.running = { id: "graph-advance", project, graphRunId: runId };
      try {
        const output = checkedGraphStatus(await this.control.request("research_execute", { project, operation, request }));
        if (!current()) throw new Error("The composed workflow study changed before execution.");
        if (output.run.id !== runId || output.run.data.owner !== null) throw new Error("Agent-owned runs must remain with their authorized agent session.");
        const queued = Object.entries(output.run.data.nodes).find(([, node]) => node.state === "queued");
        if (!queued || output.run.data.cancel_requested || ["succeeded", "failed", "cancelled"].includes(output.state)) return output;
        const [nodeId, node] = queued;
        const intent = node.intent;
        if (!intent?.job_id || intent.job_id === runId) throw new Error("The composed workflow child job identity is invalid.");
        const snapshot = await this.engineSnapshot(project);
        const job = snapshot.jobs.find((item) => item.id === intent.job_id);
        const nativeRequest = job?.operation === "run_recipe" ? job.request : job?.request.task_request;
        if (!job || job.owner || job.state !== "queued" || job.operation !== intent.operation || job.request_key !== `graph-v2:${runId}:${nodeId}` || graphJson(nativeRequest) !== graphJson(intent.request)) throw new Error("The queued native job does not match the exact composed workflow node.");
        if (!current()) throw new Error("The composed workflow study changed before execution.");
        this.running.id = job.id;
        try {
          await this.worker.request("research_run", { project, job_id: job.id }, 0);
        } catch (error) {
          await this.engineSnapshot(project);
          const stopped = checkedGraphStatus(await this.control.request("research_execute", { project, operation: "workflow_graph_status", request }));
          if (current() && ["failed", "cancelled", "cancelling"].includes(stopped.state)) return stopped;
          throw error;
        }
        const status = checkedGraphStatus(await this.control.request("research_execute", { project, operation: "workflow_graph_status", request }));
        if (!current() || status.run.id !== runId || status.run.data.owner !== null) throw new Error("The composed workflow result belongs to a different study or owner.");
        return status;
      } finally { this.running = null; }
    }
    if (operation.startsWith("training_package_")) {
      if (this.running) throw new Error("Finish the active study task before exchanging a model.");
      const epoch = this.viewDocumentEpoch;
      this.switching = true;
      try {
        return await this.trainingPackages.transfer(this.compute, project, epoch,
          () => !this.closing && this.project === project && this.viewDocumentEpoch === epoch,
          operation, request as Record<string, unknown>);
      } finally { this.switching = false; }
    }
    if (operation === "cell_painting_profile" || operation === "nimbus_score" || operation === "trackastra_compare") {
      const body = request as Record<string, unknown>;
      const marker = operation === "nimbus_score";
      const painting = operation === "cell_painting_profile";
      const order = body.channel_indices;
      const keys = painting ? "channel_indices,result_id,revision_hash" :
        marker ? "channel,result_id,revision_hash,single_field_dataset" : "limit,offset,result_id,revision_hash";
      if (Object.keys(body).sort().join(",") !== keys ||
          typeof body.result_id !== "string" || !/^[a-f0-9]{32}$/u.test(body.result_id) ||
          typeof body.revision_hash !== "string" || !/^[a-f0-9]{64}$/u.test(body.revision_hash) ||
          (painting ? !Array.isArray(order) || order.length !== 5 || ![0,1,2,3,4].every(i => order.includes(i)) :
            marker ? !Number.isSafeInteger(body.channel) || Number(body.channel) < 0 || body.single_field_dataset !== true :
            !Number.isSafeInteger(body.offset) || Number(body.offset) < 0 || body.limit !== 25)) {
        if (painting) throw new Error("Choose a nuclear mask and five distinct Cell Painting channels.");
        throw new Error(marker ? "Choose a saved mask and marker channel for this field." : "Select saved tracks and a valid page.");
      }
      if (this.running || this.checkpointSetup) throw new Error("Wait for the current job or model setup.");
      const epoch = this.viewDocumentEpoch;
      const output = await this.compute.request("research_execute", { project, operation, request }, 0);
      if (this.project !== project || this.viewDocumentEpoch !== epoch) throw new Error(painting ? "The Cell Painting study changed." : marker ? "The marker study changed." : "The tracking study changed.");
      return output;
    }
    if (operation.startsWith("remote_") || [
      "training_remote", "training_view", "training_field", "training_freeze", "training_original",
      "training_predict", "training_adopt", "training_review", "training_detail", "training_release",
    ].includes(operation)) {
      const epoch = this.viewDocumentEpoch;
      const body = request as Record<string, unknown>;
      const active = this.trainingDisplay;
      if (operation === "training_detail" || operation === "training_release") {
        const release = operation === "training_release";
        const token = body.token;
        if (release && (Object.keys(body).length !== 1 || typeof token !== "string" || !TRAINING_DISPLAY_TOKEN.test(token))) {
          throw new Error("Cell inspection requires a valid token.");
        }
        const current = active && active.project === project && active.epoch === epoch &&
          this.compute.activeGeneration() === active.generation && Date.now() < active.expiresAt;
        if (!current) this.clearTrainingDisplay();
        if (!current || active.token !== token) {
          if (release) return { released: false };
          throw new Error(TRAINING_DISPLAY_EXPIRED_MESSAGE);
        }
        if (release) {
          this.clearTrainingDisplay();
          // Dropping the hold can retire an idle worker, releasing its image.
          if (this.compute.activeGeneration() !== active.generation) return { released: true };
        }
      }

      const preparesDetail = TRAINING_DETAIL_PRODUCERS.has(operation) && body.include_detail === true;
      const detailSeq = preparesDetail ? ++this.trainingDisplayRequestSeq : null;
      if (preparesDetail) this.clearTrainingDisplay();
      let output: unknown;
      try {
        output = await this.compute.request("research_execute", { project, operation, request }, 0);
      } catch (error) {
        if (operation === "training_detail" && active && this.trainingDisplay === active &&
            (this.compute.activeGeneration() !== active.generation || (error instanceof Error && /expired/iu.test(error.message)))) {
          this.clearTrainingDisplay();
        }
        throw error;
      }
      if (this.project !== project || this.viewDocumentEpoch !== epoch) {
        // A later preview in the new study owns its own hold.
        if (preparesDetail && !this.trainingDisplay) this.compute.retireIfIdle();
        throw new Error("The compute request belongs to a study that is no longer open. Its progress is saved in that study.");
      }
      if (preparesDetail && detailSeq === this.trainingDisplayRequestSeq) {
        const detail =
          output && typeof output === "object" && !Array.isArray(output)
            ? (output as Record<string, unknown>).detail
            : null;
        const token =
          detail && typeof detail === "object" && !Array.isArray(detail)
            ? (detail as Record<string, unknown>).token
            : null;
        const generation = this.compute.activeGeneration();
        if (typeof token === "string" && TRAINING_DISPLAY_TOKEN.test(token) && generation !== null) {
          const expiresAt = Date.now() + TRAINING_DISPLAY_LIFETIME_MS;
          this.trainingDisplay = { token, project, epoch, generation, expiresAt };
          this.compute.holdIdleUntil(expiresAt, generation);
        }
      }
      return output;
    }
    if (operation === "sample_sheet_source_design") {
      const binding = request as Record<string, unknown>;
      if (Object.keys(binding).sort().join(",") !== "source_id,source_sha256,study_id" ||
          typeof binding.study_id !== "string" || !/^[a-f0-9]{32}$/u.test(binding.study_id) ||
          typeof binding.source_id !== "string" || !/^[a-f0-9]{32}$/u.test(binding.source_id) ||
          typeof binding.source_sha256 !== "string" || !/^[a-f0-9]{64}$/u.test(binding.source_sha256))
        throw new Error("Study design requires the exact study and image identity.");
      const epoch = this.viewDocumentEpoch;
      const output = await this.control.request("research_execute", { project, operation, request });
      if (this.project !== project || this.viewDocumentEpoch !== epoch)
        throw new Error("The study changed while reading this image's design.");
      return output;
    }
    if (operation === "describe_result") {
      const binding = request as Record<string, unknown>;
      if (Object.keys(binding).sort().join(",") !== "result_id,revision_hash" ||
          typeof binding.result_id !== "string" || !/^[a-f0-9]{32}$/u.test(binding.result_id) ||
          typeof binding.revision_hash !== "string" || !/^[a-f0-9]{64}$/u.test(binding.revision_hash))
        throw new Error("Result description needs an exact result and revision binding.");
      const epoch = this.viewDocumentEpoch;
      const output = await this.control.request("research_execute", { project, operation, request });
      if (this.project !== project || this.viewDocumentEpoch !== epoch)
        throw new Error("The result-description study changed during inspection.");
      return output;
    }
    if (operation.startsWith(contrastPrefix)) {
      checkContrastRequest(operation, request);
      const epoch = this.viewDocumentEpoch;
      const output = await this.control.request("research_execute", { project, operation, request });
      if (this.project !== project || this.viewDocumentEpoch !== epoch)
        throw new Error("The study changed during the paired comparison.");
      return output;
    }
    if (operation.startsWith(CELL_POPULATION_PREFIX) ||
        operation.startsWith("experiment_observations_polygon_") ||
        operation.startsWith("experiment_observations_pca_")) {
      const epoch = this.viewDocumentEpoch;
      const output = await this.control.request("research_execute", { project, operation, request });
      if (this.project !== project || this.viewDocumentEpoch !== epoch)
        throw new Error("The study changed during the cell analysis.");
      return output;
    }
    if (operation === "experiment_observations_catalog" || operation === "experiment_observations_create" ||
        operation === "experiment_observations_get" ||
        operation === "experiment_observations_list" ||
        operation === "experiment_observations_pair" ||
        operation === "experiment_observations_plot") {
      const validated = operation === "experiment_observations_catalog" ? checkedObservationCatalogRequest(request)
        : operation === "experiment_observations_create"
        ? checkedObservationCreateRequest(request)
        : operation === "experiment_observations_get"
          ? checkedObservationGetRequest(request)
          : operation === "experiment_observations_plot"
            ? checkedObservationPlotRequest(request)
            : operation === "experiment_observations_pair"
              ? checkedObservationPairRequest(request)
              : checkedObservationListRequest(request);
      const epoch = this.viewDocumentEpoch;
      const output = await this.control.request("research_execute", { project, operation, request: validated });
      if (this.project !== project || this.viewDocumentEpoch !== epoch)
        throw new Error("The study changed during the cell-table operation.");
      return output;
    }
    if (operation === "viewer_defaults" || operation === "source_annotations") {
      return this.directSourceRead(project, operation, request);
    }
    if (operation === "radial_profile_export" || operation === "particle_motion_export") {
      const motion = operation === "particle_motion_export";
      const input = request as Record<string, unknown>;
      const settings = (motion ? input.particle_motion : input.radial_profile) as Record<string, unknown>;
      const id = (v: unknown) => typeof v === "string" && /^[a-f0-9]{32}$/u.test(v);
      const digest = (v: unknown) => typeof v === "string" && /^[a-f0-9]{64}$/u.test(v);
      const integer = (v: unknown, min: number, max: number): v is number =>
        typeof v === "number" && Number.isSafeInteger(v) && v >= min && v <= max;
      const keys = motion ? "motion_sha256,particle_motion,result_id,revision_hash" : "profile_sha256,radial_profile,result_id,revision_hash";
      if (Object.keys(input).sort().join() !== keys || !id(input.result_id) || !digest(input.revision_hash) ||
          !digest(motion ? input.motion_sha256 : input.profile_sha256) ||
          !settings || typeof settings !== "object" || Array.isArray(settings) ||
          !id(settings.start_frame_id) || !integer(settings.start_label, 1, 0xffffffff) ||
          typeof settings.unit !== "string" || !["nm", "um", "mm", "m", "pixel"].includes(settings.unit))
        throw new Error(motion ? "Measure particle motion before exporting." : "Measure an exact radial profile before exporting.");
      if (motion && (Object.keys(settings).sort().join() !== "lag_by,start_frame_id,start_label,unit" ||
          (settings.lag_by !== "seconds" && settings.lag_by !== "schedule")))
        throw new Error("Measure particle motion before exporting.");
      const rings = settings.rings;
      if (!motion && (Object.keys(settings).sort().join() !== "channel,rings,start_frame_id,start_label,unit,width" ||
          !integer(settings.channel, 0, 255) || !integer(rings, 2, 32) ||
          typeof settings.width !== "number" || !Number.isFinite(settings.width) ||
          settings.width < 1e-12 || settings.width > 1e9))
        throw new Error("Measure an exact radial profile before exporting.");
      if (this.running) throw new Error("Finish the active study operation first.");
      const epoch = this.viewDocumentEpoch;
      const changed = () => this.project !== project || this.viewDocumentEpoch !== epoch;
      this.switching = true;
      try {
        const picked = await dialog.showSaveDialog(motion ? {
          title: "Export particle motion", defaultPath: "Particle motion.zip",
          filters: [{ name: "Displacements, MSD and tracking review", extensions: ["zip"] }],
        } : {
          title: "Export radial intensity profile", defaultPath: "Radial profile.zip",
          filters: [{ name: "Radial table, settings and tracking review", extensions: ["zip"] }],
        });
        if (picked.canceled || !picked.filePath) return null;
        if (changed()) throw new Error("The study changed before track export.");
        if (motion) {
          const receipt = await this.control.request<{ motion_sha256: string; sha256: string; frames: number; lags: number }>(
            "research_particle_motion_export", { project, request: input, destination: picked.filePath }, 0);
          if (changed() || receipt?.motion_sha256 !== input.motion_sha256 || !digest(receipt.sha256) ||
              !integer(receipt.frames, 2, 1000) || !integer(receipt.lags, 1, settings.lag_by === "schedule"
                ? receipt.frames - 1 : Math.min(4096, receipt.frames * (receipt.frames - 1) / 2)))
            throw new Error("The export receipt does not match this motion measurement.");
          return { motion_sha256: receipt.motion_sha256, sha256: receipt.sha256, frames: receipt.frames, lags: receipt.lags };
        }
        const receipt = await this.control.request<{ profile_sha256: string; sha256: string; rows: number }>(
          "research_radial_profile_export", { project, request: input, destination: picked.filePath }, 0);
        if (changed() || receipt?.profile_sha256 !== input.profile_sha256 || !digest(receipt.sha256) ||
            !integer(rings, 2, 32) || !integer(receipt.rows, 2 * rings, 1000 * rings) || receipt.rows % rings !== 0)
          throw new Error("The export receipt does not match this radial profile.");
        return { profile_sha256: receipt.profile_sha256, sha256: receipt.sha256, rows: receipt.rows };
      } finally { this.switching = false; }
    }
    if (operation === "volume_contacts_export") {
      const input = request as Record<string, unknown>;
      const fields = ["label_sha256", "result_id", "revision_hash", "source_id", "source_sha256", "t"];
      const digest = (v: unknown) => typeof v === "string" && /^[a-f0-9]{64}$/u.test(v);
      if (Object.keys(input).sort().join() !== fields.join() ||
          !["source_id", "result_id"].every(k => typeof input[k] === "string" && /^[a-f0-9]{32}$/u.test(input[k])) ||
          !["source_sha256", "revision_hash", "label_sha256"].every(k => digest(input[k])) ||
          !Number.isSafeInteger(input.t) || (input.t as number) < 0)
        throw new Error("Choose an exact volume revision before exporting contacts.");
      if (this.running) throw new Error("Finish the active study operation first.");
      const epoch = this.viewDocumentEpoch;
      const changed = () => this.project !== project || this.viewDocumentEpoch !== epoch;
      this.switching = true;
      try {
        const picked = await dialog.showSaveDialog({
          title: "Export object contacts", defaultPath: "Loci-object-contacts.csv",
          filters: [{ name: "Shared voxel faces CSV", extensions: ["csv"] }],
        });
        if (picked.canceled || !picked.filePath) return { cancelled: true };
        if (changed()) throw new Error("The study changed before contact export.");
        const receipt = await this.control.request<{
          schema: string; sha256: string; binding: Record<string, unknown>; rows: number;
        }>("research_volume_contacts_export", { project, request: input, destination: picked.filePath }, 0);
        if (changed() || receipt?.schema !== "loci.volume-contacts/v1" || !digest(receipt.sha256) ||
            !fields.every(k => receipt.binding?.[k] === input[k]) ||
            !Number.isSafeInteger(receipt.rows) || receipt.rows < 1 || receipt.rows > 12288)
          throw new Error("The export receipt does not match this volume.");
        return { cancelled: false, filename: path.basename(picked.filePath) };
      } finally { this.switching = false; }
    }
    if (operation === "stack_spots_compare" || operation === "stack_spots_export" ||
        operation === "stack_spots_count" || operation === "stack_spots_counts_export" ||
        operation === "stack_spots_outline") {
      const input = request as Record<string, unknown>;
      const counting = operation === "stack_spots_count" || operation === "stack_spots_counts_export";
      const exporting = operation === "stack_spots_export" || operation === "stack_spots_counts_export";
      const digest = (v: unknown) => typeof v === "string" && /^[a-f0-9]{64}$/u.test(v);
      const valid = (v: unknown): v is { result_id: string; revision_hash: string } => {
        const binding = v as Record<string, unknown>;
        return !!v && typeof v === "object" && Object.keys(v).sort().join() === "result_id,revision_hash" &&
          typeof binding.result_id === "string" && /^[a-f0-9]{32}$/u.test(binding.result_id) && digest(binding.revision_hash);
      };
      const keys = Object.keys(input).sort().join();
      if (operation === "stack_spots_outline") {
        if (keys !== "label_sha256,labels,object_id,z_index" || !valid(input.labels) || !digest(input.label_sha256) ||
            !Number.isSafeInteger(input.object_id) || Number(input.object_id) < 1 || Number(input.object_id) > 0xffffffff ||
            (input.z_index !== null && (!Number.isSafeInteger(input.z_index) || Number(input.z_index) < 0)))
          throw new Error("Choose a counted object and a native plane.");
      } else if (counting) {
        if (keys !== (exporting ? "counts_sha256,labels,mode,spots" : "labels,mode,spots") ||
            !valid(input.spots) || !valid(input.labels) || input.spots.result_id === input.labels.result_id ||
            (input.mode !== "volume" && input.mode !== "footprint") || (exporting && !digest(input.counts_sha256)))
          throw new Error("Choose a saved detection and a matching object grid.");
      } else if (keys !== (exporting ? "a,b,comparison_sha256,radius,unit" : "a,b,radius,unit") ||
          !valid(input.a) || !valid(input.b) || input.a.result_id === input.b.result_id ||
          typeof input.radius !== "number" || !Number.isFinite(input.radius) || input.radius < 0 || input.radius > 1e9 ||
          typeof input.unit !== "string" || !["pixel", "nm", "um", "mm", "m"].includes(input.unit) ||
          (exporting && !digest(input.comparison_sha256)))
        throw new Error("Choose two saved spot detections and a radius in the source units.");
      const epoch = this.viewDocumentEpoch;
      const changed = () => this.project !== project || this.viewDocumentEpoch !== epoch;
      if (!exporting) {
        const view = await this.control.request("research_execute", { project, operation, request });
        if (changed()) throw new Error("The study changed while comparing spots.");
        return view;
      }
      if (this.running || this.switching) throw new Error("Finish the active study operation first.");
      this.switching = true;
      try {
        const picked = await dialog.showSaveDialog({
          title: counting ? "Export reviewed spot counts" : "Export reviewed spot comparison",
          defaultPath: counting ? "Spot counts.zip" : "Spot comparison.zip",
          filters: [{ name: "Spot table, settings and review history", extensions: ["zip"] }],
        });
        if (picked.canceled || !picked.filePath) return null;
        if (changed()) throw new Error("The study changed before spot export.");
        if (counting) {
          const result = await this.control.request<{ counts_sha256: string; sha256: string; objects: number; peaks: number }>(
            "research_stack_spots_counts_export", { project, request: input, destination: picked.filePath }, 0);
          if (changed() || result?.counts_sha256 !== input.counts_sha256 || !digest(result.sha256) ||
              !Number.isSafeInteger(result.objects) || result.objects < 0 || result.objects > 100000 ||
              !Number.isSafeInteger(result.peaks) || result.peaks < 0 || result.peaks > 4096)
            throw new Error("The export receipt does not match these spot counts.");
          return { counts_sha256: result.counts_sha256, sha256: result.sha256, objects: result.objects, peaks: result.peaks };
        }
        const result = await this.control.request<{ comparison_sha256: string; sha256: string; rows: number }>(
          "research_stack_spots_export", { project, request: input, destination: picked.filePath }, 0);
        if (changed() || result?.comparison_sha256 !== input.comparison_sha256 || !digest(result.sha256) ||
            !Number.isSafeInteger(result.rows) || result.rows < 0 || result.rows > 8192)
          throw new Error("The export receipt does not match this spot comparison.");
        return { comparison_sha256: result.comparison_sha256, sha256: result.sha256, rows: result.rows };
      } finally { this.switching = false; }
    }
    if (operation === "volume_region_export") {
      const input = request as Record<string, unknown>;
      const shape = "sphere" in input ? "sphere" : "box";
      const region = input[shape];
      const fields = ["source_id", "source_sha256", "result_id", "revision_hash", "label_sha256", "t",
        shape, "expected_revision", "saved_region_sha256"];
      const regionFields = shape === "sphere" ? "center_source_xyz,name,radius,rule,unit" : "name,rule,start_xyz,stop_xyz";
      if (Object.keys(input).sort().join() !== fields.sort().join() ||
          !region || typeof region !== "object" || Object.keys(region).sort().join() !== regionFields ||
          Buffer.byteLength(JSON.stringify(input)) > 4096 ||
          !["source_id", "result_id"].every(k => typeof input[k] === "string" && /^[a-f0-9]{32}$/u.test(input[k])) ||
          !["source_sha256", "revision_hash", "label_sha256", "saved_region_sha256"].every(k =>
            typeof input[k] === "string" && /^[a-f0-9]{64}$/u.test(input[k])) ||
          !Number.isSafeInteger(input.t) || (input.t as number) < 0 ||
          !Number.isSafeInteger(input.expected_revision) || (input.expected_revision as number) < 1 ||
          (input.expected_revision as number) > 64)
        throw new Error("Choose an exact saved 3D region for export.");
      if (this.running) throw new Error("Finish the active study operation first.");
      const epoch = this.viewDocumentEpoch;
      this.switching = true;
      try {
        const picked = await dialog.showSaveDialog({
          title: "Export saved 3D region membership", defaultPath: `Loci-${shape}-membership.json`,
          filters: [{ name: "Region membership JSON", extensions: ["json"] }],
        });
        if (picked.canceled || !picked.filePath) return null;
        if (this.project !== project || this.viewDocumentEpoch !== epoch)
          throw new Error("The study changed before region export.");
        const receipt = await this.control.request<{ schema: string; sha256: string; saved_region_sha256: string; rows: number }>(
          "research_volume_region_export", { project, request: input, destination: picked.filePath }, 0);
        if (this.project !== project || this.viewDocumentEpoch !== epoch ||
            receipt?.schema !== "loci.volume-region-membership/v1" || receipt.saved_region_sha256 !== input.saved_region_sha256 ||
            typeof receipt.sha256 !== "string" || !/^[a-f0-9]{64}$/u.test(receipt.sha256) ||
            !Number.isSafeInteger(receipt.rows) || receipt.rows < 0 || receipt.rows > 4096)
          throw new Error("The export receipt does not match this saved region.");
        return { sha256: receipt.sha256, rows: receipt.rows };
      } finally { this.switching = false; }
    }
    if (["volume_contacts", "volume_relabel_preview", "volume_relabel"].includes(operation)) {
      const epoch = this.viewDocumentEpoch;
      const writing = operation === "volume_relabel";
      if (writing && this.running) throw new Error("Finish the active study operation first.");
      if (writing) this.switching = true;
      try {
        const output = await this.control.request("research_execute", { project, operation, request }, 0);
        if (this.project !== project || this.viewDocumentEpoch !== epoch)
          throw new Error("The study changed during the volume operation.");
        return output;
      } finally { if (writing) this.switching = false; }
    }
    if (["volume_sphere_list", "volume_sphere_inspect", "volume_sphere_save", "volume_region_inspect", "volume_region_list", "volume_region_save", "save_volume_view"].includes(operation) ||
        operation.startsWith("volume_view_")) {
      const epoch = this.viewDocumentEpoch;
      const output = await this.control.request("research_execute", { project, operation, request });
      if (this.project !== project || this.viewDocumentEpoch !== epoch)
        throw new Error("The study changed during the shared volume operation.");
      return output;
    }
    if (QUEUED_VIEW_OPERATIONS.has(operation)) {
      return this.queueViewerRead(project, operation, request, viewerLane);
    }
    const taskOperations = new Set([
      "training_start", "training_resume", "training_compare", "training_save", "training_evaluate", "training_calibrate",
      "workflow_run",
      "exploration_preview",
      "exploration_compare",
      "exploration_run",
      "workflow_preview",
      "run_recipe",
      "large_components_run",
      "large_result_delete",
      "large_result_adopt",
      "large_result_export",
      "preview_recipe",
      "histology_run",
      "histology_preview",
      "tissue_preview",
      "tissue_run",
      "tissue_model_preview",
      "tissue_model_run",
      "model_run",
      "model_preview",
      "classical_run",
      "cellpose_run",
      "plantseg_preview",
      "plantseg_segment",
      "tapenade_preview",
      "tapenade_segment",
      "spotiflow_preview",
      ORGANOID_POSITIONS_OPERATION,
      "stardist2d_preview",
      "stardist2d_segment",
      "instanseg_preview",
      "instanseg_segment",
      "microsam_preview",
      "microsam_segment",
      "specialist_predict",
      nativeZooModels.livecell.preview, nativeZooModels.livecell.run,
      nativeZooModels.embryo.preview, nativeZooModels.embryo.run,
      "care_planaria_preview",
      "care_planaria_restore",
      "cellpose_preview",
      "cellpose_adopt",
      "correct_result",
      "remeasure_labels",
      "labels_import",
      "roi_add",
      "roi_import",
      "track_results",
      "correct_tracks",
      "registration_preview",
      "registration_run",
      "resample_grid",
      SPOTIFLOW_3D_RUN,
      "puncta_preview",
      "puncta_run",
      "field_assay_preview",
      "field_assay_run",
      "perinuclear_run",
      "spatial_distance_run",
      "spatial_density_save",
      "morphometrics_run",
      "annotation_evaluation_run",
      "annotation_reference_run",
      "method_run",
      "wound_closure_save",
      "associate_results",
      "colocalisation_run",
    ]);
    if (operation === SPOTIFLOW_3D_RUN) {
      if (!taskKey) throw new Error("Start an explicit Spotiflow 3D detection.");
      assertSpotiflow3DRequest(request);
    }
    if (operation === "specialist_predict") assertSpecialistRequest(request);
    if (operation === nativeZooModels.livecell.preview || operation === nativeZooModels.livecell.run) assertNativeZooRequest("livecell", request);
    if (operation === nativeZooModels.embryo.preview || operation === nativeZooModels.embryo.run) assertNativeZooRequest("embryo", request);
    if (operation === "plantseg_segment" || operation === "plantseg_preview") assertPlantSegRequest(request);
    if (operation === "tapenade_segment" || operation === "tapenade_preview") assertTapenadeRequest(request as Record<string, unknown>);
    if (operation === "instanseg_segment" || operation === "instanseg_preview") assertInstanSegRequest(request);
    if (operation === "microsam_segment" || operation === "microsam_preview") {
      assertMicrosamRequest(request, operation === "microsam_segment");
    }
    if (operation === "care_planaria_restore" || operation === "care_planaria_preview") assertCarePlanariaRequest(request);
    const detector = operation === "spotiflow_preview" ? spotiflowTarget(request) : null;
    const positionsRequest = operation === ORGANOID_POSITIONS_OPERATION ? checkedOrganoidPositionsRequest(request) : null;
    if (positionsRequest && !taskKey) throw new Error("Start an explicit OrganoidTracker preview.");
    if (operation === "stardist2d_preview" || operation === "stardist2d_segment") {
      assertStarDist2DRequest(request as Record<string, unknown>);
    }
    if (!taskOperations.has(operation)) {
      return this.control.request("research_execute", {
        project,
        operation,
        request,
      });
    }
    if (this.running) throw new Error("A local study job is already running.");
    // Reserve before awaiting submission so two renderer calls cannot share the worker.
    this.running = { id: "submitting", project };
    const positionsScope = positionsRequest && taskKey
      ? { project, epoch: this.viewDocumentEpoch, key: taskKey, preview: null as OrganoidPositionsPreview | null } : null;
    if (positionsScope) this.organoidPositionsPreview = positionsScope;
    try {
      if (positionsRequest && positionsScope) {
        const source = await this.requireOrganoidSource(project, positionsScope.epoch, positionsRequest);
        const s = positionsRequest.selection;
        const target = organoidPositionsTarget(source, s);
        const d = source.metadata.dimensions!;
        if (typeof target === "string") throw new Error(target);
        if (this.organoidPositionsPreview !== positionsScope || target.series !== positionsRequest.series ||
            s.x + s.width > d.x || s.y + s.height > d.y || s.z_stop > d.z)
          throw new Error("The OrganoidTracker region or source changed before preview.");
      }
      const job = await this.control.request<{ id: string }>(
        "research_submit",
        {
          project,
          request,
          request_key: taskKey ?? randomUUID(),
          operation,
        },
      );
      this.running.id = job.id;
      const result = await this.worker.request(
        "research_run",
        { project, job_id: job.id },
        0,
      );
      if (positionsScope && positionsRequest) {
        const preview = checkedOrganoidPositionsPreview(result, positionsRequest, job.id, positionsScope.key);
        if (!preview || this.organoidPositionsPreview !== positionsScope) return null;
        const source = await this.requireOrganoidSource(project, positionsScope.epoch, positionsRequest);
        const d = source.metadata.dimensions!;
        if (preview.context_frames[1] !== Math.min(positionsRequest.selection.t + 1, d.t - 1) ||
            preview.interval_s !== source.metadata.timing?.uniform_interval ||
            !preview.spacing_zyx_um.every((n, i) => n === source.metadata.physical_calibration?.spacing?.[i]))
          throw new Error("The OrganoidTracker preview does not match the source calibration and timing.");
        if (this.organoidPositionsPreview !== positionsScope) return null;
        positionsScope.preview = preview;
        return preview;
      }
      if (detector) {
        if ((result as { job?: { state?: string } })?.job?.state === "cancelled") throw new Error("Spot detection was cancelled.");
        return checkedSpotiflowPreview(result, detector.binding, job.id, detector.modelId);
      }
      return result;
    } finally {
      this.running = null;
    }
  }

  private async requireOrganoidSource(project: string, epoch: number, binding: OrganoidPositionsBinding) {
    const snapshot = await this.engineSnapshot(project);
    const source = snapshot.sources.find(item => item.id === binding.source_id && item.sha256 === binding.source_sha256);
    if (this.closing || this.project !== project || this.viewDocumentEpoch !== epoch || !source || source.locator_state)
      throw new Error("The selected OrganoidTracker source is no longer open and linked in this study.");
    return source;
  }

  private async engineSnapshot(project: string): Promise<ResearchSnapshot> {
    return this.control.request<ResearchSnapshot>("research_navigation_snapshot", { project });
  }

  // A queued ID alone cannot prove that all remaining mapped fields passed
  // preflight in this open study. Keep only the active command's identities.
  private preparedMappedBatch: { epoch: number; batchId: string; attempts: Map<string, string> } | null = null;

  private batchReceipt(batchId: string, jobs: ResearchJob[], tasks: ResearchBatchTask[]): ResearchBatchReceipt {
    if (tasks.some(task => "channel_roles" in task.request)) {
      this.preparedMappedBatch = {
        epoch: this.viewDocumentEpoch, batchId,
        attempts: new Map(jobs.map(job => [job.id, job.request_hash])),
      };
    }
    return { batch_id: batchId, jobs };
  }

  private async preflightBatch(project: string, tasks: ResearchBatchTask[], prior?: ResearchJob[]): Promise<void> {
    for (const task of tasks) assertResearchRequestBound(task.operation, task.request);
    for (const [index, task] of tasks.entries()) {
      if (task.operation !== "workflow_run") continue;
      const resolved = await this.control.request("research_execute", {
        project, operation: "workflow_preflight", request: task.request,
      });
      assertMappedBatchPreflight(task, resolved, prior?.[index]);
    }
  }

  private async submitBatch(value: unknown): Promise<ResearchBatchReceipt> {
    if (this.running || this.switching) {
      throw new Error("Finish or cancel the active study operation first.");
    }
    const project = this.requireProject();
    this.switching = true;
    try {
      const snapshot = await this.engineSnapshot(project);
      const tasks = validateResearchBatchTasks(value, snapshot.sources);
      // Validate every workflow target before publishing any queued job. A
      // later incompatible image must not leave a partially submitted batch.
      await this.preflightBatch(project, tasks);

      const batchId = createResearchBatchId();
      // Register the entire preflighted set in one SQLite transaction. A
      // broken reply can leave a full recoverable plate, never a short one.
      const receipt = await this.control.request<ResearchBatchReceipt>("research_submit_batch", {
        project, batch_id: batchId, tasks,
      });
      const jobs = receipt?.jobs;
      if (receipt?.batch_id !== batchId || !Array.isArray(jobs) || jobs.length !== tasks.length ||
          new Set(jobs.map(job => job.id)).size !== tasks.length)
        throw new Error("The saved batch is incomplete. Check the study before continuing.");
      for (const [index, task] of tasks.entries()) {
        const job = jobs[index];
        const field = job.batch_field;
        if (job.request_key !== createResearchBatchKey(batchId, "initial", index) || job.owner ||
            job.operation !== task.operation || job.request.source_id !== task.source.id ||
            field?.schema !== "loci.batch-field/v1" || field.index !== index || field.count !== tasks.length ||
            !/^[0-9a-f]{64}$/u.test(field.field_sha256) || !/^[0-9a-f]{64}$/u.test(field.plan_sha256) ||
            field.plan_sha256 !== jobs[0].batch_field?.plan_sha256 ||
            ("channel_roles" in task.request && !isDeepStrictEqual(job.request.task_request, task.request)))
          throw new Error("The queued field does not match its mapped request. Check the study before continuing.");
      }
      return this.batchReceipt(batchId, jobs, tasks);
    } finally {
      this.switching = false;
    }
  }

  private async prepareExistingBatch(
    batchIdValue: unknown,
    phase: "resume" | "retry",
  ): Promise<ResearchBatchReceipt> {
    if (this.running || this.switching) {
      throw new Error("Finish or cancel the active study operation first.");
    }
    const batchId = requireResearchBatchId(batchIdValue);
    const project = this.requireProject();
    this.switching = true;
    try {
      // Snapshot reconciliation turns a lost executor into an honest
      // interrupted state before a researcher explicitly resumes it.
      const snapshot = await this.engineSnapshot(project);
      const fields = researchBatchFields(snapshot.jobs, batchId);
      if (!fields.length) throw new Error("The durable batch is not part of this study.");
      const replacements = researchBatchRetryCandidates(snapshot.jobs, batchId, phase);
      const waiting = phase === "resume" ? fields.map(field => field.job).filter(job => job.state === "queued") : [];
      // An untouched field may have changed since submission. Check all fields
      // this command may execute before creating even the first replacement.
      const plan = [...replacements, ...waiting];
      if (!plan.length) return { batch_id: batchId, jobs: [] };
      if (this.preparedMappedBatch?.batchId === batchId) this.preparedMappedBatch = null;
      const tasks = originalResearchBatchTasks(plan, snapshot.sources);
      await this.preflightBatch(project, tasks, plan);

      const expected = new Map(waiting.map(job => [job.request_hash, job.id]));
      for (const [index, prior] of replacements.entries()) {
        const task = tasks[index];
        const key = createResearchBatchKey(batchId, phase, prior.id);
        const submitted = await this.control.request<ResearchJob>("research_submit", {
          project, request: task.request, request_key: key, operation: task.operation,
        });
        if (submitted.request_key !== key || submitted.request_hash !== prior.request_hash ||
            submitted.operation !== prior.operation || submitted.owner ||
            !isDeepStrictEqual(submitted.batch_field, prior.batch_field) ||
            ("channel_roles" in task.request && !isDeepStrictEqual(submitted.request, prior.request)))
          throw new Error("The replacement does not match the exact batch request. Check the study before continuing.");
        expected.set(prior.request_hash, submitted.id);
      }
      // History stays in the snapshot. A receipt only grants this command's
      // exact queued attempts, even if other jobs arrived during preflight.
      const refreshed = await this.engineSnapshot(project);
      const jobs = researchBatchFields(refreshed.jobs, batchId).map(field => field.job)
        .filter(job => job.state === "queued" && expected.get(job.request_hash) === job.id);
      return this.batchReceipt(batchId, jobs, tasks);
    } finally {
      this.switching = false;
    }
  }

  private async runBatchJob(batchIdValue: unknown, jobIdValue: unknown): Promise<unknown> {
    if (this.running || this.switching) {
      throw new Error("Finish or cancel the active study operation first.");
    }
    const batchId = requireResearchBatchId(batchIdValue);
    const jobId = requireResearchJobId(jobIdValue);
    const project = this.requireProject();
    // Reserve before the first await so concurrent deliveries cannot both
    // observe a queued attempt and start the same worker.
    this.running = { id: jobId, project };
    try {
      const snapshot = await this.engineSnapshot(project);
      const batch = researchJobsForBatch(snapshot.jobs, batchId);
      const job = batch.find(item => item.id === jobId);
      if (!job || job.owner) throw new Error("The selected job does not belong to this local batch.");
      if (job.state !== "queued") return { job };
      if (!researchBatchFields(batch, batchId).some(field => field.job.id === jobId))
        throw new Error("Another attempt already owns this batch field. Refresh the study before continuing.");
      if (job.operation === "workflow_run" && "channel_roles" in originalResearchBatchTask(job, snapshot.sources).request) {
        const prepared = this.preparedMappedBatch;
        if (prepared?.epoch !== this.viewDocumentEpoch || prepared.batchId !== batchId ||
            prepared.attempts.get(job.id) !== job.request_hash)
          throw new Error("Resume the mapped batch to check all remaining fields before execution.");
      }
      return await this.worker.request(
        "research_run",
        { project, job_id: job.id },
        0,
      );
    } finally {
      this.running = null;
    }
  }

  private async exportReviewedBatch(bindingsValue: unknown, optionsValue: unknown): Promise<unknown> {
    if (this.running || this.switching)
      throw new Error("Finish or cancel the active study operation first.");
    const bindings = checkedBatchExportBindings(bindingsValue);
    if (!optionsValue || typeof optionsValue !== "object" || Array.isArray(optionsValue) ||
        Object.keys(optionsValue).join(",") !== "mode" ||
        !["bundles", "bundles+summary", "summary-only"].includes(
          String((optionsValue as { mode?: unknown }).mode),
        ))
      throw new Error("Choose exact reviewed batch export contents.");
    const mode = (optionsValue as {
      mode: "bundles" | "bundles+summary" | "summary-only";
    }).mode;
    const project = this.requireProject();
    this.switching = true;
    try {
      const plan = await this.control.request<{ items: ResearchBatchExportPlanItem[] }>(
        "research_batch_export_plan", { project, bindings }, 0,
      );
      const picked = await dialog.showOpenDialog({
        title: "Choose a destination for reviewed batch results",
        buttonLabel: "Export reviewed batch",
        properties: ["openDirectory", "createDirectory"],
      });
      if (picked.canceled || !picked.filePaths[0]) return null;

      const root = await canonicalizeBatchRoot(picked.filePaths[0]);
      const rootStat = await fs.stat(root, { bigint: true });
      const rootIdentity = await exportDirectoryIdentity(this.control, root, rootStat);
      const targets = [] as Array<{ item: ResearchBatchExportPlanItem; target: string }>;
      const targetKeys = new Set<string>();
      if (mode !== "summary-only") {
        for (const item of plan.items) {
          // The engine owns portable filename normalization. Preflight and
          // publication must use its exact bounded basename, including suffix.
          if (typeof item.export_basename !== "string" || item.export_basename.length > 80 ||
              !/^[A-Za-z0-9][A-Za-z0-9._-]*_loci$/u.test(item.export_basename))
            throw new Error("The engine returned an invalid reviewed bundle name.");
          const parent = containedBatchDirectoryPath(root, item.source_relative_path);
          const target = path.join(parent, item.export_basename);
          const targetKey = target.normalize("NFC").toLocaleLowerCase("en-US");
          if (targetKeys.has(targetKey))
            throw new Error("Selected sources resolve to the same mirrored batch output.");
          targetKeys.add(targetKey);
          if (await fs.lstat(target).then(() => true, () => false))
            throw new Error(`A reviewed bundle already exists for ${path.basename(item.source_relative_path)}.`);
          targets.push({ item, target });
        }
      }

      const startedAt = new Date().toISOString();
      const outputs = [] as Array<Record<string, unknown>>;
      for (const { item, target } of targets) {
        await createContainedBatchDirectory(root, item.source_relative_path);
        const receipt = await this.control.request<{
          export_name: string;
          manifest_sha256: string;
          files: Array<{ name: string; sha256: string; size_bytes: number }>;
          result_id: string;
          revision_hash: string;
        }>("research_export", {
          project,
          result_id: item.result_id,
          revision_hash: item.revision_hash,
          destination: target,
        }, 0);
        if (receipt.result_id !== item.result_id || receipt.revision_hash !== item.revision_hash ||
            receipt.export_name !== item.export_basename)
          throw new Error("The engine exported a different result revision or bundle name.");
        await assertExportReceiptContained(
          root,
          target,
          receipt.files.map((file) => path.join(target, file.name)),
        );
        outputs.push({
          source_id: item.source_id,
          source_relative_path: item.source_relative_path,
          result_id: item.result_id,
          revision_hash: item.revision_hash,
          output_directory: path.relative(root, target).split(path.sep).join("/"),
          manifest_sha256: receipt.manifest_sha256,
          files: receipt.files,
        });
      }

      const completedAt = new Date().toISOString();
      const finalPlan = await this.control.request<{ items: ResearchBatchExportPlanItem[] }>(
        "research_batch_export_plan", { project, bindings }, 0,
      );
      if (JSON.stringify(finalPlan.items) !== JSON.stringify(plan.items))
        throw new Error("The reviewed batch selection changed during export.");
      const batchId = randomUUID();
      const stamp = completedAt.replaceAll(/[:.]/gu, "-");
      const summaryName = mode === "bundles" ? null : `loci_count_summary_${stamp}_${batchId.slice(0, 8)}.csv`;
      const manifestName = `loci_batch_manifest_${stamp}_${batchId.slice(0, 8)}.json`;
      const files: Record<string, string> = {};
      if (summaryName) {
        files[summaryName] = serializeCountSummaryCsv(plan.items.map((item) => ({
          imageName: item.source_relative_path,
          cellCount: item.object_count,
        })));
      }
      files[manifestName] = `${JSON.stringify({
        schema: "loci.research-batch-export/v1",
        product: "Loci",
        status: "completed",
        started_at: startedAt,
        completed_at: completedAt,
        exported_count: outputs.length,
        selected_results: plan.items,
        outputs,
        count_summary: summaryName,
      }, null, 2)}\n`;
      await this.control.request("publish_batch_metadata", {
        allowed_root: root,
        allowed_root_identity: rootIdentity,
        files,
      }, 0);
      return {
        exportedCount: outputs.length,
        selectedCount: plan.items.length,
        mode,
        manifestName,
        summaryName,
      };
    } finally {
      this.switching = false;
    }
  }

  private async exportReviewPackage(bindingsValue: unknown, optionsValue: unknown): Promise<unknown> {
    if (this.running || this.switching)
      throw new Error("Finish or cancel the active study operation first.");
    const bindings = checkedBatchExportBindings(bindingsValue);
    if (!optionsValue || typeof optionsValue !== "object" || Array.isArray(optionsValue) ||
        Object.keys(optionsValue).join(",") !== "rootLabel")
      throw new Error("Choose an explicit review package name.");
    const label = (optionsValue as { rootLabel?: unknown }).rootLabel;
    if (typeof label !== "string" || !label.trim() || label !== label.trim() ||
        Buffer.byteLength(label, "utf8") > 120 || label.startsWith(".") || label.endsWith(".") ||
        /[\u0000-\u001f\u007f/\\:<>"|?*]/u.test(label) || label.normalize("NFC") !== label ||
        /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\..*)?$/iu.test(label))
      throw new Error("Choose a portable review package name of 1-120 UTF-8 bytes.");
    const project = this.requireProject();
    const epoch = this.viewDocumentEpoch;
    this.switching = true;
    try {
      const picked = await dialog.showOpenDialog({
        title: "Choose a folder for counts and outlines",
        buttonLabel: "Export counts & outlines",
        properties: ["openDirectory", "createDirectory"],
      });
      if (picked.canceled || !picked.filePaths[0]) return null;
      if (!path.isAbsolute(picked.filePaths[0]) || this.project !== project ||
          this.viewDocumentEpoch !== epoch)
        throw new Error("The review package study or destination changed.");
      return await this.control.request("research_review_package_export", {
        project,
        request: { bindings, root_label: label },
        destination: path.join(picked.filePaths[0], label),
      }, 0);
    } finally {
      this.switching = false;
    }
  }

  private dataExportKey(value: unknown): string {
    if (typeof value !== "string" || !/^scientific-export:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u.test(value))
      throw new Error("Choose a unique scientific export request key.");
    return value;
  }

  private beginDataExport(key: string, project: string, stage: "plan" | "export"): NonNullable<ResearchBridge["dataExportActive"]> {
    let finish!: () => void;
    const finished = new Promise<void>((resolve) => { finish = resolve; });
    const active = { key, project, stage, cancelled: false, finished, finish };
    this.dataExportActive = active;
    return active;
  }

  async planDataExport(request: unknown, keyValue: unknown): Promise<ScientificExportPreview> {
    const key = this.dataExportKey(keyValue);
    if (this.running || this.switching) throw new Error("Finish or cancel the active study operation first.");
    const project = this.requireProject(), epoch = this.viewDocumentEpoch;
    const active = this.beginDataExport(key, project, "plan");
    this.running = { id: "scientific-data-plan", project };
    try {
      const response = await this.worker.request<ScientificExportPreview>("research_data_export_plan", { project, request }, 0);
      if (active.cancelled) throw new Error("Scientific export preparation cancelled.");
      if (this.project !== project || this.viewDocumentEpoch !== epoch)
        throw new Error("The study changed during export preparation.");
      if (!response || typeof response.plan_json !== "string" || response.plan_json.length > 8 * 1024 ** 2 ||
          !response.plan || !/^[0-9a-f]{64}$/u.test(response.plan.plan_sha256))
        throw new Error("The engine returned an invalid scientific export plan.");
      return response;
    } catch (error) {
      if (active.cancelled) throw new Error("Scientific export preparation cancelled.");
      throw error;
    } finally {
      if (this.dataExportActive === active) { this.dataExportActive = null; this.running = null; }
      active.finish();
    }
  }

  async exportDataPackage(planJson: unknown, keyValue: unknown): Promise<ScientificExportReceipt | null> {
    const key = this.dataExportKey(keyValue);
    if (typeof planJson !== "string" || !planJson || Buffer.byteLength(planJson, "utf8") > 8 * 1024 ** 2)
      throw new Error("Prepare a current scientific export plan first.");
    if (this.running || this.switching) throw new Error("Finish or cancel the active study operation first.");
    const project = this.requireProject(), epoch = this.viewDocumentEpoch;
    const active = this.beginDataExport(key, project, "export");
    this.running = { id: "scientific-data-export", project };
    this.reserveReport(project);
    try {
      const picked = await dialog.showSaveDialog({ title: "Export scientific data package", defaultPath: "Loci-data", buttonLabel: "Export data" });
      if (active.cancelled) throw new Error("Scientific data export cancelled.");
      if (picked.canceled || !picked.filePath) return null;
      if (!path.isAbsolute(picked.filePath) || this.project !== project || this.viewDocumentEpoch !== epoch)
        throw new Error("The export study or destination changed.");
      const grant = await this.control.request<{ grant_id: string; plan_sha256: string; source_id: string; export_name: string }>(
        "research_data_export_grant", { project, plan_json: planJson, destination: picked.filePath }, 0);
      if (active.cancelled) throw new Error("Scientific data export cancelled before submission.");
      const job = await this.control.request<{ id: string }>("research_submit", {
        project, operation: "scientific_data_export", request: { grant_id: grant.grant_id, plan_sha256: grant.plan_sha256 }, request_key: key,
      });
      active.jobId = job.id;
      this.running.id = job.id;
      this.switching = false;
      if (active.cancelled) { await this.cancel(job.id); throw new Error("Scientific data export cancelled before execution."); }
      const receipt = await this.worker.request<ScientificExportReceipt>("research_run", { project, job_id: job.id }, 0);
      if (receipt.basename !== grant.export_name || !/^[0-9a-f]{64}$/u.test(receipt.manifest_sha256))
        throw new Error("The engine returned an invalid scientific export receipt.");
      // Private native paths and the grant never cross into renderer state.
      return { schema: receipt.schema, basename: receipt.basename, purpose: receipt.purpose,
        manifest_sha256: receipt.manifest_sha256, result_count: receipt.result_count,
        source_count: receipt.source_count, selected_count: receipt.selected_count };
    } finally {
      if (this.dataExportActive === active) { this.dataExportActive = null; this.running = null; this.switching = false; }
      active.finish();
    }
  }

  async cancelDataExport(keyValue: unknown): Promise<{ cancelled: boolean }> {
    const key = this.dataExportKey(keyValue), active = this.dataExportActive;
    if (!active || active.key !== key || active.project !== this.project) return { cancelled: false };
    if (active.jobId) {
      const job = await this.cancel(active.jobId);
      // A completed publication must retain its receipt even if Cancel arrives late.
      if (!job.cancel_requested || !["running", "cancelled"].includes(job.state)) return { cancelled: false };
      active.cancelled = true;
      // The bounded exporter polls this durable flag and removes its owned stage.
      // Killing the worker would prevent that cleanup or lose a published receipt.
    } else {
      active.cancelled = true;
      if (active.stage === "plan") this.worker.cancelCurrent();
    }
    return { cancelled: true };
  }

  async planIntensityExport(reportId: unknown, keyValue: unknown): Promise<unknown> {
    return this.planReportExport("intensity", reportId, keyValue);
  }

  async planSpatialDensityExport(reportId: unknown, keyValue: unknown): Promise<unknown> {
    return this.planReportExport("spatial_density", reportId, keyValue);
  }

  async planWoundClosureExport(reportId: unknown, keyValue: unknown): Promise<unknown> {
    return this.planReportExport("wound_closure", reportId, keyValue);
  }

  private async planReportExport(kind: "intensity" | "spatial_density" | "wound_closure", reportId: unknown, keyValue: unknown, inputKind?: "observation_table"): Promise<unknown> {
    const schema = kind.replaceAll("_", "-");
    const label = kind.replaceAll("_", " ");
    const identityKey = kind === "wound_closure" ? "source_id" : "result_id";
    const key = this.dataExportKey(keyValue);
    if (typeof reportId !== "string" || !/^[a-f0-9]{32}$/u.test(reportId))
      throw new Error(`Choose an exact saved ${label} comparison.`);
    if (this.running || this.switching) throw new Error("Finish or cancel the active study operation first.");
    const project = this.requireProject(), epoch = this.viewDocumentEpoch;
    const active = this.beginDataExport(key, project, "plan");
    this.running = { id: `${schema}-report-plan`, project };
    try {
      const response = await this.worker.request<{ schema: string; report_id: string; report_hash: string; plan_hash: string;
        input_kind?: unknown; status: { current: boolean; changes: Array<Record<string, unknown>> } }>(`research_${kind}_export_plan`, { project, report_id: reportId, ...(inputKind && { input_kind: inputKind }) }, 0);
      if (active.cancelled) throw new Error(`${label} export preparation cancelled.`);
      if (this.project !== project || this.viewDocumentEpoch !== epoch) throw new Error("The study changed during preparation.");
      if (!response || response.schema !== `loci.${schema}-export-plan/v1` ||
          response.input_kind !== inputKind || response.report_id !== reportId || typeof response.report_hash !== "string" ||
          !/^[a-f0-9]{64}$/u.test(response.report_hash) || response.report_hash.slice(0, 32) !== reportId ||
          typeof response.plan_hash !== "string" || !/^[a-f0-9]{64}$/u.test(response.plan_hash) ||
          !response.status || typeof response.status.current !== "boolean" ||
          !Array.isArray(response.status.changes) || response.status.changes.length > (kind === "intensity" ? 100 : kind === "wound_closure" ? 1000 : 256) ||
          response.status.changes.some(row => !row || typeof row[identityKey] !== "string" ||
            !/^[a-f0-9]{32}$/u.test(row[identityKey] as string) || typeof row.reason !== "string" || row.reason.length > 2048) ||
          kind === "wound_closure" && response.status.current !== (response.status.changes.length === 0))
        throw new Error(`The engine returned an invalid ${label} export preview.`);
      return { ...(inputKind && { input_kind: inputKind }), schema: response.schema, report_id: response.report_id, report_hash: response.report_hash,
        plan_hash: response.plan_hash, status: { current: response.status.current,
          changes: response.status.changes.map(row => ({ [identityKey]: row[identityKey], reason: row.reason })) } };
    } finally {
      if (this.dataExportActive === active) { this.dataExportActive = null; this.running = null; }
      active.finish();
    }
  }

  async exportIntensityReport(reportId: unknown, planHash: unknown, keyValue: unknown): Promise<unknown> {
    return this.exportSavedReport("intensity", reportId, planHash, keyValue);
  }

  async exportSpatialDensityReport(reportId: unknown, planHash: unknown, keyValue: unknown): Promise<unknown> {
    return this.exportSavedReport("spatial_density", reportId, planHash, keyValue);
  }

  async exportWoundClosureReport(reportId: unknown, planHash: unknown, keyValue: unknown): Promise<unknown> {
    return this.exportSavedReport("wound_closure", reportId, planHash, keyValue);
  }

  private async exportSavedReport(kind: "intensity" | "spatial_density" | "wound_closure", reportId: unknown, planHash: unknown, keyValue: unknown, inputKind?: "observation_table"): Promise<unknown> {
    const schema = kind.replaceAll("_", "-");
    const label = kind === "intensity" ? "Intensity" : kind === "spatial_density" ? "Spatial density" : "Wound closure";
    const key = this.dataExportKey(keyValue);
    if (typeof reportId !== "string" || !/^[a-f0-9]{32}$/u.test(reportId) ||
        typeof planHash !== "string" || !/^[a-f0-9]{64}$/u.test(planHash))
      throw new Error("Preview an exact saved comparison before exporting.");
    if (this.running || this.switching) throw new Error("Finish or cancel the active study operation first.");
    const project = this.requireProject(), epoch = this.viewDocumentEpoch;
    const active = this.beginDataExport(key, project, "export");
    this.running = { id: `${schema}-report-export`, project };
    this.reserveReport(project);
    try {
      const picked = await dialog.showSaveDialog({ title: inputKind ? "Export cell table" : kind === "intensity" ? "Export intensity comparison" : kind === "spatial_density" ? "Export spatial donor density" : "Export wound closure report", defaultPath: inputKind ? "Loci-cell-table" : `Loci-${schema}`, buttonLabel: inputKind ? "Export cell table" : "Export report" });
      if (active.cancelled) throw new Error(`${label} report export cancelled.`);
      if (picked.canceled || !picked.filePath) return null;
      if (!path.isAbsolute(picked.filePath) || this.project !== project || this.viewDocumentEpoch !== epoch)
        throw new Error("The report study or destination changed.");
      const grant = await this.control.request<{ grant_id: string; plan_hash: string; basename: string }>(
        `research_${kind}_export_grant`, { project, report_id: reportId, plan_hash: planHash, destination: picked.filePath, ...(inputKind && { input_kind: inputKind }) }, 0);
      if (active.cancelled) throw new Error(`${label} report export cancelled before submission.`);
      if (!grant || typeof grant.grant_id !== "string" || !/^[a-f0-9]{32}$/u.test(grant.grant_id) ||
          grant.plan_hash !== planHash || grant.basename !== path.basename(picked.filePath))
        throw new Error("The engine returned an invalid report export grant.");
      const job = await this.control.request<{ id: string }>("research_submit", {
        project, operation: `${kind}_export`, request: { grant_id: grant.grant_id, plan_hash: grant.plan_hash }, request_key: key,
      });
      active.jobId = job.id; this.running.id = job.id; this.switching = false;
      if (active.cancelled) { await this.cancel(job.id); throw new Error(`${label} report export cancelled before execution.`); }
      const receipt = await this.worker.request<{ schema: string; basename: string; report_hash: string; manifest_sha256: string }>("research_run", { project, job_id: job.id }, 0);
      if (receipt.schema !== `loci.${schema}-export-receipt/v1` || receipt.basename !== grant.basename ||
          !/^[a-f0-9]{64}$/u.test(receipt.manifest_sha256) || typeof receipt.report_hash !== "string" ||
          !/^[a-f0-9]{64}$/u.test(receipt.report_hash) || receipt.report_hash.slice(0, 32) !== reportId)
        throw new Error(`The engine returned an invalid ${label.toLowerCase()} export receipt.`);
      return { schema: receipt.schema, basename: receipt.basename, report_hash: receipt.report_hash, manifest_sha256: receipt.manifest_sha256 };
    } finally {
      if (this.dataExportActive === active) { this.dataExportActive = null; this.running = null; this.switching = false; }
      active.finish();
    }
  }

  private async cancel(id: unknown): Promise<ResearchJob> {
    if (typeof id !== "string" || !/^[0-9a-f]{32}$/.test(id))
      throw new Error("Invalid job identity.");
    const project = this.requireProject();
    const result = await this.control.request<ResearchJob>("research_cancel", {
      project,
      job_id: id,
    });
    const active = this.dataExportActive;
    if (active?.jobId === id && active.project === project) {
      // Every job entrypoint must let export cleanup and receipt recording finish.
      if (result.cancel_requested && ["running", "cancelled"].includes(result.state))
        active.cancelled = true;
    } else if (this.running?.id === id && this.running.project === project) {
      this.worker.cancelCurrent();
    }
    return result;
  }

  /** Identity/options only: canonical measurements and artwork stay in the worker. */
  async exportStatisticsFigure(value: unknown): Promise<unknown> {
    const project = this.requireProject();
    if (this.running || this.switching) throw new Error("Wait for the active study operation to finish.");
    this.switching = true;
    try {
      return await exportStatisticsFigureBundle({
        request: value,
        applicationVersion: app.getVersion(),
        verifyPopulation: (request) => {
          // The user can open the picker before the last pan or locate has
          // autosaved. Keep the validated image bound across both queries.
          this.publicationView ??= { project, epoch: this.viewDocumentEpoch, image: { id: request.source_id, sha256: request.source_sha256 } };
          return this.control.request("research_execute", {
            project, operation: "population_query",
            request: { ...request.query, result_id: request.result_id, revision_hash: request.revision_hash },
          }, 0);
        },
        pickDestination: async () => {
          const picked = await dialog.showSaveDialog({
            title: "Export statistics figure", defaultPath: "Statistics figure.loci-figure",
            filters: [{ name: "Loci figure bundle", extensions: ["loci-figure"] }],
          });
          return picked.canceled || !picked.filePath ? null : picked.filePath;
        },
        publish: (request, destination, application_version) => this.control.request(
          "research_statistics_figure_export", { project, request, destination, application_version }, 0,
        ),
      });
    } finally { this.switching = false; }
  }

  /** Main-only figure publication; detached callers add their captured-view guard. */
  async exportVolumeFigure(value: unknown, assertTargetCurrent?: () => void): Promise<unknown> {
      assertTargetCurrent?.();
      const project = this.requireProject();
      if (this.running || this.switching) throw new Error("Wait for the active study operation to finish.");
      const record = value as { source_id?: unknown; source_sha256?: unknown } | null;
      if (!record || typeof record.source_id !== "string" || !/^[a-f0-9]{32}$/.test(record.source_id) ||
          typeof record.source_sha256 !== "string" || !/^[a-f0-9]{64}$/.test(record.source_sha256))
        throw new Error("Volume figure export needs an exact source binding.");
      const expected = { source_id: record.source_id, source_sha256: record.source_sha256 };
      this.publicationView = { project, epoch: this.viewDocumentEpoch, image: { id: expected.source_id, sha256: expected.source_sha256 } };
      this.switching = true;
      try {
        const registeredSource = await this.control.request("research_execute", {
          project, operation: "source_view", request: { source_id: expected.source_id },
        }, 0) as typeof expected;
        assertTargetCurrent?.();
        const request = checkedVolumeFigureRequest(value, registeredSource);
        const picked = await dialog.showSaveDialog({
          title: "Export volume figure",
          defaultPath: "Volume figure.loci-figure",
          filters: [{ name: "Loci figure bundle", extensions: ["loci-figure"] }],
        });
        if (picked.canceled || !picked.filePath) return null;
        assertTargetCurrent?.();
        // Verify the original bytes after the picker before publishing the
        // captured display and manifest. Saved preferences are not a source check.
        const verifiedSource = await this.control.request("research_execute", {
          project, operation: "verify_source", request: { source_id: expected.source_id },
        }, 0) as typeof expected;
        assertTargetCurrent?.();
        return await publishVolumeFigureBundle({
          destination: picked.filePath,
          request,
          verifiedSource,
          applicationVersion: app.getVersion(),
          identifyDirectory: (folder, stat) => exportDirectoryIdentity(this.control, folder, stat),
          publishStagedBundle: async (publication) => {
            assertTargetCurrent?.();
            const result = await this.control.request(
              "publish_volume_figure", { ...publication }, 0,
            );
            if (!result || typeof result !== "object" ||
                (result as Record<string, unknown>).published !== true)
              throw new Error("The engine did not confirm volume figure publication.");
          },
        });
      } finally { this.switching = false; }
  }

  async computeTargets(operation: unknown, request: unknown): Promise<unknown> {
    if (typeof operation !== "string" ||
        !["list", "import_ssh", "save", "test", "resources", "remember", "use", "forget",
          "inspect_host", "plan_setup", "apply_setup", "setup_status", "cancel_setup",
          "worker_offer", "worker_download", "worker_clear", "plan_downloaded",
          "setup_grant", "setup_pause", "setup_resume", "setup_revoke", "copy_setup_command"].includes(operation) ||
        !request || typeof request !== "object" || Array.isArray(request))
      throw new Error("Invalid compute settings request.");
    assertResearchRequestBound("compute-targets", request);
    if (this.switching) throw new Error("Wait for the study to finish opening.");
    const project = this.project, epoch = this.viewDocumentEpoch;
    let workerRequest = request;
    const directory = path.join(app.getPath("userData"), "compute-targets-v1.loci-study");
    if (operation === "copy_setup_command") {
      const { id, plan_sha256, grant_id } = request as Record<string, unknown>;
      if (Object.keys(request).length !== 3 ||
          typeof grant_id !== "string" || !/^[0-9a-f]{32}$/.test(grant_id))
        throw new Error("Select the current setup permission.");
      const state = await this.compute.request<{ setup_grants?: import("../shared/compute-provision").SetupGrant[];
        setup_plans?: import("../shared/compute-provision").ProvisionPlan[] }>("research_compute_targets",
        { directory, operation: "list", request: {}, project: null }, 0);
      const grant = state.setup_grants?.find(g => g.id === id && g.grant_id === grant_id &&
        g.plan_sha256 === plan_sha256 && g.state === "active" && Date.parse(g.expires_at) > Date.now());
      if (!grant || !state.setup_plans?.some(p => p.id === id && p.plan_sha256 === plan_sha256))
        throw new Error("The assistant setup permission is no longer active.");
      const args = this.compute.computeSetupServer(path.join(directory, "setup-agent-" + grant_id + ".json"));
      clipboard.writeText(computeSetupCommand(args));
      return { copied: true };
    }
    if (Object.hasOwn(request, "bundle_directory")) throw new Error("Choose a worker bundle in Loci.");
    if (operation === "plan_setup") {
      const data = request as Record<string, unknown>;
      if (typeof data.bundle_sha256 !== "string" || !/^[0-9a-f]{64}$/.test(data.bundle_sha256))
        throw new Error("Enter the SHA-256 from the bundle provider.");
      const picked = await dialog.showOpenDialog({
        title: "Choose the verified Loci worker bundle", properties: ["openDirectory"],
        buttonLabel: "Review bundle",
      });
      if (picked.canceled || picked.filePaths.length !== 1) return null;
      workerRequest = { ...data, bundle_directory: picked.filePaths[0] };
    }
    if (operation === "remember") {
      const { study_binding, ...profile } = request as Record<string, unknown>;
      if (!project || study_binding !== this.computeStudyBinding)
        throw new Error("The study changed. Refresh Settings and select the target again.");
      workerRequest = profile;
    }
    if (operation === "use") this.requireProject();
    const output = await this.compute.request<Record<string, unknown>>("research_compute_targets", {
      directory, operation, request: workerRequest,
      project: ["list", "use", "remember"].includes(operation) ? project : null,
    }, 0);
    if (["use", "list"].includes(operation) &&
        (this.project !== project || this.viewDocumentEpoch !== epoch))
      throw new Error("The study changed during compute setup. Reload the target list.");
    return operation === "list" ? { ...output, study_binding: this.computeStudyBinding } : output;
  }

  register(trusted: (event: IpcMainInvokeEvent) => void): void {
    const handleFromFrame = (
      name: string,
      operation: (event: IpcMainInvokeEvent, ...args: unknown[]) => Promise<unknown>,
    ) => {
      ipcMain.handle(
        "loci-research:" + name,
        async (event, ...args: unknown[]) => {
          trusted(event);
          try {
            return await operation(event, ...args);
          } catch (error) {
            throw new Error(
              sanitizedWorkerErrorMessage(
                error instanceof Error ? error.message : error,
              ),
            );
          }
        },
      );
    };
    const handle = (name: string, operation: (...args: unknown[]) => Promise<unknown>) =>
      handleFromFrame(name, (_event, ...args) => operation(...args));
    handle("recipe-resources", async () => recipeResources(totalmem(), freemem()));
    // Runtime plans and pinned checkpoint transfers belong to the local profile.
    // Inference, file pickers and study-specific model adoption remain study-bound.
    for (const step of ["plan", "runtime", "weights", "progress", "cancel"] as const) {
      handle("spotiflow-install-" + step, async (...args) => {
        if ((step !== "weights" && args.length) || this.closing) throw new Error("Invalid Spotiflow installation request.");
        if (step === "plan") return this.spotiflowInstaller.plan();
        if (step === "progress") return this.spotiflowInstaller.progress();
        if (step === "cancel") return this.spotiflowInstaller.cancel();
        if (this.switching || this.running) throw new Error("Finish the active study operation before installing Spotiflow.");
        return this.spotiflowInstaller.install(step, optionalSpotiflowId(args));
      });
    }
    for (const step of ["plan", "runtime", "weights", "progress", "cancel"] as const) {
      handle("plantseg-install-" + step, async (...args) => {
        if (args.length || this.closing) throw new Error("Invalid PlantSeg installation request.");
        if (step === "plan") return this.plantsegInstaller.plan();
        if (step === "progress") return this.plantsegInstaller.progress();
        if (step === "cancel") return this.plantsegInstaller.cancel();
        if (this.switching || this.running) throw new Error("Finish the active study operation first.");
        if (step === "runtime") return this.plantsegInstaller.installRuntime();
        return this.plantsegInstaller.installWeights({
          label: "PlantSeg", tempPrefix: "loci-plantseg-", fileName: PLANTSEG_FILE,
          artifact: PLANTSEG_WEIGHTS, installRpc: "research_plantseg_install", checkStatus: checkedPlantSegStatus,
        });
      });
    }
    for (const step of ["status", "plan", "install", "progress", "cancel"] as const) {
      handle("windows-cuda-" + step, async (...args) => {
        if (args.length || this.closing) throw new Error("Invalid Windows CUDA setup request.");
        this.requireProject();
        if (process.platform !== "win32" || process.arch !== "x64") {
          if (step === "status") return {
            model_id: WINDOWS_CUDA_ID, site_sha256: WINDOWS_CUDA_SITE_SHA256,
            platform_supported: false, driver_supported: false, runtime_ready: false,
          };
          if (step === "plan") return {
            platform_supported: false, download_bytes: 0, required_free_bytes: 0, available_bytes: 0,
          };
          if (step === "progress") return null;
          if (step === "cancel") return false;
          throw new Error("CUDA setup requires Windows x64.");
        }
        if (step === "status") return checkedWindowsCudaStatus(await this.control.request("research_cuda_status", {}, 0));
        if (step === "plan") return this.windowsCudaInstaller.plan();
        if (step === "progress") return this.windowsCudaInstaller.progress();
        if (step === "cancel") return this.windowsCudaInstaller.cancel();
        if (this.switching || this.running) throw new Error("Finish the active study operation before installing CUDA.");
        return this.windowsCudaInstaller.installRuntime();
      });
    }
    for (const step of ["plan", "runtime", "tapenade-weights", "stardist2d-weights", "progress", "cancel"] as const) {
      handle("stardist-install-" + step, async (...args) => {
        if ((step !== "stardist2d-weights" && args.length) || this.closing) throw new Error("Invalid StarDist installation request.");
        if (step === "plan") return this.stardistInstaller.plan();
        if (step === "progress") return this.stardistInstaller.progress();
        if (step === "cancel") return this.stardistInstaller.cancel();
        if (this.switching || this.running || this.stardist2dInstall) {
          throw new Error("Finish the active study operation before installing StarDist.");
        }
        return step === "stardist2d-weights"
          ? this.stardistInstaller.install(step, optionalStarDist2DId(args))
          : this.stardistInstaller.install(step);
      });
    }
    for (const action of ["import", "adopt", "list", "points", "counts"] as const) {
      handle("spotiflow-" + action, async (plane, ...args) => {
        const binding = checkedSpotPlane(plane);
        const project = this.requireProject();
        const epoch = this.viewDocumentEpoch;
        const current = () => {
          if (this.project !== project || this.viewDocumentEpoch !== epoch || this.closing)
            throw new Error("The active study changed while accessing detected points.");
        };
        if (action === "adopt") {
          const [id, sha256, ...extra] = args;
          const modelId = optionalSpotiflowId(extra);
          if (typeof id !== "string" || !/^[a-f0-9]{32}$/.test(id) ||
              typeof sha256 !== "string" || !/^[a-f0-9]{64}$/.test(sha256)) throw new Error("Choose a saved Spotiflow preview.");
          if (this.running || this.switching) throw new Error("Finish the active study operation first.");
          this.switching = true;
          try {
            const saved = await this.control.request("research_spotiflow_adopt", {
              project, binding, preview_id: id, preview_sha256: sha256, ...checkpointParams(modelId),
            }, 0);
            current();
            return checkedSavedDetections(saved, binding, id, sha256, modelId);
          } finally { this.switching = false; }
        }
        if (action === "import") {
          const [model] = args;
          if (args.length !== 1 || typeof model !== "string" || !SPOT_MODEL_NAME.test(model))
            throw new Error("Choose a short Spotiflow model name.");
          if (this.running || this.switching) throw new Error("Finish the active study operation first.");
          this.switching = true;
          try {
            const picked = await dialog.showOpenDialog({ title: "Import Spotiflow detections", properties: ["openFile"],
              filters: [{ name: "Spotiflow CLI CSV", extensions: ["csv"] }] });
            if (picked.canceled || !picked.filePaths[0]) return null;
            current();
            const receipt = await this.control.request("research_spotiflow_import", { project, binding, model, path: picked.filePaths[0] }, 0);
            current();
            return receipt;
          } finally { this.switching = false; }
        }
        let request: Record<string, unknown> = { project, binding };
        if (action === "list") {
          if (args.length) throw new Error("Invalid point table request.");
        } else {
          const [id] = args;
          const [offset, limit] = args.slice(-2);
          if (typeof id !== "string" || !/^[a-f0-9]{32}$/.test(id) || args.length !== (action === "points" ? 3 : 5) ||
              typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0 ||
              typeof limit !== "number" || !Number.isSafeInteger(limit) || limit < 1 || limit > 1000)
            throw new Error("Choose an exact point table and a bounded page.");
          request = { ...request, id, offset, limit };
          if (action === "counts") {
            const [, result_id, revision_hash] = args;
            if (typeof result_id !== "string" || !/^[a-f0-9]{32}$/.test(result_id) ||
                typeof revision_hash !== "string" || !/^[a-f0-9]{64}$/.test(revision_hash)) throw new Error("Choose a reviewed mask revision.");
            request = { ...request, result_id, revision_hash };
          }
        }
        const output = await this.control.request("research_spotiflow_" + action, request, 0);
        current();
        return output;
      });
    }
    handle("organoid-positions-revoke", async (key, ...extra) => {
      if (extra.length || typeof key !== "string" || !key.startsWith(ORGANOID_POSITIONS_TASK_PREFIX + ":") ||
          !TASK_UUID.test(key.slice(ORGANOID_POSITIONS_TASK_PREFIX.length + 1)))
        throw new Error("Choose an exact OrganoidTracker preview key.");
      if (this.organoidPositionsPreview?.key === key) this.organoidPositionsPreview = null;
    });
    handle("organoid-positions-adopt", async (target, id, sha256, ...extra) => {
      const request = checkedOrganoidPositionsRequest(target);
      if (extra.length || !isOrganoidPositionsId(id) || !isOrganoidPositionsDigest(sha256))
        throw new Error("Choose an exact OrganoidTracker preview.");
      const project = this.requireProject();
      const epoch = this.viewDocumentEpoch;
      const scope = this.organoidPositionsPreview;
      const preview = scope?.preview;
      if (!preview || scope.project !== project || scope.epoch !== epoch ||
          preview.preview_id !== id || preview.preview_sha256 !== sha256 || !matchesOrganoidPositionsRequest(preview, request))
        throw new Error("Preview positions on the current source region before saving.");
      if (this.running || this.switching || this.closing) throw new Error("Finish the active study operation first.");
      this.switching = true;
      try {
        await this.requireOrganoidSource(project, epoch, request);
        if (this.organoidPositionsPreview !== scope) throw new Error("The OrganoidTracker preview was cleared.");
        const output = await this.control.request("research_organoid_positions_adopt", {
          project, request, preview_id: id, preview_sha256: sha256,
        }, 0);
        await this.requireOrganoidSource(project, epoch, request);
        const saved = checkedOrganoidPositionsSet(output, request);
        if (!matchesOrganoidPositionsRequest(saved, preview) || saved.model_id !== preview.model_id ||
            saved.checkpoint_sha256 !== preview.checkpoint_sha256 || saved.interval_s !== preview.interval_s ||
            !isDeepStrictEqual(saved.spacing_zyx_um, preview.spacing_zyx_um) ||
            !isDeepStrictEqual(saved.context_frames, preview.context_frames) || !isDeepStrictEqual(saved.points, preview.points))
          throw new Error("The saved positions differ from the reviewed native preview.");
        if (this.organoidPositionsPreview === scope) this.organoidPositionsPreview = null;
        return saved;
      } finally { this.switching = false; }
    });
    for (const action of ["list", "load"] as const) {
      handle("organoid-positions-" + action, async (value, ...args) => {
        const binding = checkedOrganoidPositionsBinding(value);
        const project = this.requireProject();
        const epoch = this.viewDocumentEpoch;
        const [id] = args;
        if (action === "list" ? args.length !== 0 : args.length !== 1 || !isOrganoidPositionsId(id))
          throw new Error("Choose an exact saved OrganoidTracker set.");
        if (this.switching || this.closing) throw new Error("Wait for the active study.");
        await this.requireOrganoidSource(project, epoch, binding);
        const result = await this.control.request("research_organoid_positions_" + action,
          action === "list" ? { project, binding } : { project, binding, id }, 0);
        await this.requireOrganoidSource(project, epoch, binding);
        return action === "list" ? checkedOrganoidPositionsList(result) : checkedOrganoidPositionsSet(result, binding, id as string);
      });
    }
    for (const op of ["list", "load", "import"] as const) {
      handle("organoidtracker-" + op, async (value, ...args) => {
        const project = this.requireProject();
        const epoch = this.viewDocumentEpoch;
        if (!value || typeof value !== "object" || Object.keys(value).sort().join(",") !== "id,sha256" ||
            !("id" in value) || typeof value.id !== "string" || !/^[a-f0-9]{32}$/.test(value.id) ||
            !("sha256" in value) || typeof value.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(value.sha256))
          throw new Error("Choose an exact study image.");
        const binding = { source_id: value.id, source_sha256: value.sha256 };
        const current = () => {
          if (this.project !== project || this.viewDocumentEpoch !== epoch)
            throw new Error("The OrganoidTracker study changed.");
        };
        if (op === "import") {
          const [first, origin] = args;
          if (args.length !== 2 || !Number.isSafeInteger(first) || typeof origin !== "string" ||
              !["unspecified", "model-output", "manually-annotated", "synthetic"].includes(origin))
            throw new Error("Choose the time origin and graph provenance.");
          if (this.running || this.switching) throw new Error("Finish the active study operation first.");
          this.switching = true;
          try {
            const picked = await dialog.showOpenDialog({ title: "Choose an OrganoidTracker v1 graph",
              properties: ["openFile"], filters: [{ name: "OrganoidTracker graph", extensions: ["aut"] }] });
            if (picked.canceled || !picked.filePaths[0]) return null;
            current();
            const result = await this.control.request("research_organoidtracker_import", {
              project, binding, first, origin, path: picked.filePaths[0],
            }, 0);
            current();
            return result;
          } finally { this.switching = false; }
        }
        if (op === "list" ? args.length !== 0 : args.length !== 1 || typeof args[0] !== "string" || !/^[a-f0-9]{32}$/.test(args[0]))
          throw new Error("Invalid OrganoidTracker graph selection.");
        const result = await this.control.request("research_organoidtracker_" + op,
          op === "list" ? { project, binding } : { project, binding, id: args[0] }, 0);
        current();
        return result;
      });
    }
    for (const op of ["review", "append", "export"] as const) {
      handle("lineage-" + op, async (...args) => {
        const [binding, expected, action] = args;
        reviewBinding(binding);
        if (args.length !== ({ review: 1, append: 3, export: 2 })[op])
          throw new Error("Unexpected lineage review arguments.");
        if (this.closing || this.switching || (op !== "review" && this.running))
          throw new Error("Finish the active study operation before reviewing links.");
        const project = this.requireProject();
        const epoch = this.viewDocumentEpoch;
        const check = () => this.requireOrganoidSource(project, epoch, {
          source_id: binding.source_id, source_sha256: binding.source_sha256,
        });
        if (op === "review") {
          await check();
          const value = await this.control.request("research_lineage_review", { project, binding }, 0);
          await check();
          return checkedLineageReview(value, binding);
        }
        reviewTip(expected);
        this.publicationView = { project, epoch, image: { id: binding.source_id, sha256: binding.source_sha256 } };
        this.switching = true;
        try {
          await check();
          if (op === "append") {
            reviewAction(action);
            const value = await this.control.request("research_lineage_append", { project, binding, expected, action }, 0);
            await check();
            return checkedLineageReview(value, binding, expected, action);
          }
          const pick = await dialog.showSaveDialog({
            title: "Export lineage audit", defaultPath: "lineage-review.json",
            filters: [{ name: "Lineage history and graph", extensions: ["json"] }],
          });
          if (pick.canceled || !pick.filePath) return null;
          await check();
          const receipt = await this.control.request("research_lineage_export", {
            project, binding, expected, destination: pick.filePath,
          }, 0);
          await check();
          return checkedLineageReceipt(receipt, expected);
        } finally {
          this.switching = false;
        }
      });
    }
    const assertCytAssistPngSource = async (
      project: string,
      epoch: number,
      sourceId: string,
      sourceSha256: string,
    ): Promise<void> => {
      const snapshot = await this.engineSnapshot(project);
      if (this.project !== project || this.viewDocumentEpoch !== epoch || this.closing) {
        throw new Error("The active study changed while validating the CytAssist image.");
      }
      const match = snapshot?.sources?.find((item) => item.id === sourceId);
      if (!match || match.sha256 !== sourceSha256) {
        throw new Error("The selected hires H&E PNG image changed or is no longer open in this study.");
      }
      if (match.locator_state === "relink-required") {
        throw new Error("Relink the selected hires H&E PNG image before importing a CytAssist section.");
      }
      if (match.source_kind !== undefined && match.source_kind !== "native") {
        throw new Error("10x CytAssist FFPE Space Ranger 2 import requires a normal registered native hires H&E PNG source.");
      }
      if (match.metadata?.format?.trim().toUpperCase() !== "PNG") {
        throw new Error("10x CytAssist FFPE Space Ranger 2 import requires an open native hires H&E PNG source.");
      }
    };
    handle("cytassist-list", async (...args) => {
      if (args.length) throw new Error("Invalid CytAssist section list request.");
      return this.listCytAssistSections();
    });
    handle("cytassist-get-view", async (...args) => {
      if (args.length) throw new Error("The spatial view is read from the current study.");
      const project = this.requireProject();
      const epoch = this.viewDocumentEpoch;
      const result = await this.control.request("research_cytassist_get_view", { project }, 0);
      if (this.project !== project || this.viewDocumentEpoch !== epoch || this.closing) {
        throw new Error("The active study changed while reading the spatial view.");
      }
      return checkedCytAssistViewDocument(result);
    });
    handle("cytassist-save-view", async (value, ...extra) => {
      if (extra.length) throw new Error("Provide only the selected spatial view and its revision.");
      const request = checkedCytAssistViewSave(value);
      const project = this.requireProject();
      const epoch = this.viewDocumentEpoch;
      if (this.switching || this.closing) throw new Error("Finish switching studies first.");
      const result = await this.control.request("research_cytassist_save_view", { project, ...request }, 0);
      if (this.project !== project || this.viewDocumentEpoch !== epoch || this.closing) {
        throw new Error("The active study changed while saving the spatial view.");
      }
      const saved = checkedCytAssistViewDocument(result);
      if (saved.revision !== request.expected_revision + 1 || !isDeepStrictEqual(saved.view, request.view)) {
        throw new Error("The saved spatial view does not match the selection.");
      }
      return saved;
    });
    handle("cytassist-import", async (value, ...extra) => {
      if (extra.length) {
        throw new Error("Provide only the image identity and CytAssist section labels.");
      }
      const validated = checkedCytAssistImportRequest(value);
      const project = this.requireProject();
      const epoch = this.viewDocumentEpoch;
      if (this.running || this.switching || this.closing) {
        throw new Error("Finish the active study operation first.");
      }
      const operation = new CytAssistOperation();
      const ensureCurrent = (stage: string) => {
        operation.check();
        if (this.project !== project || this.viewDocumentEpoch !== epoch || this.closing) {
          throw new Error(`The active study changed ${stage}.`);
        }
      };
      this.publicationView = { project, epoch, image: { id: validated.source_id, sha256: validated.source_sha256 } };
      this.cytassistImport = operation;
      this.switching = true;
      try {
        await assertCytAssistPngSource(project, epoch, validated.source_id, validated.source_sha256);
        ensureCurrent("before choosing the CytAssist inputs");

        const spatialPicked = await dialog.showOpenDialog({
          title: "Choose 10x Space Ranger 2 spatial folder",
          properties: ["openDirectory"],
          buttonLabel: "Choose spatial folder",
        });
        if (spatialPicked.canceled || !spatialPicked.filePaths?.[0]) return null;
        ensureCurrent("while choosing the CytAssist spatial folder");
        const resolvedSpatial = await resolveCytAssistSpatialDirectory(spatialPicked.filePaths[0]);
        ensureCurrent("while inspecting the CytAssist spatial folder");

        const matrixPicked = await dialog.showOpenDialog({
          title: "Choose 10x filtered feature-barcode matrix (.h5)",
          properties: ["openFile"],
          filters: [{ name: "10x HDF5 matrix", extensions: ["h5"] }],
          buttonLabel: "Choose H5 matrix",
        });
        if (matrixPicked.canceled || !matrixPicked.filePaths?.[0]) return null;
        ensureCurrent("while choosing the CytAssist H5 matrix");
        const resolvedMatrix = await resolveCytAssistMatrixFile(matrixPicked.filePaths[0]);
        ensureCurrent("while inspecting the CytAssist H5 matrix");

        await assertCytAssistPngSource(project, epoch, validated.source_id, validated.source_sha256);

        const response = await operation.run(marker => this.control.request<{ section?: unknown }>(
          "research_cytassist_import",
          {
            project,
            source_id: validated.source_id,
            library_id: validated.library_id,
            section_id: validated.section_id,
            sample_id: validated.sample_id,
            space_ranger_version: validated.space_ranger_version,
            matrix_path: resolvedMatrix,
            positions_path: resolvedSpatial.positionsPath,
            scalefactors_path: resolvedSpatial.scalefactorsPath,
            _cancel_marker: marker,
          },
          0,
        ));
        // A response after the worker's commit point is still a successful import.
        if (this.project !== project || this.viewDocumentEpoch !== epoch || this.closing) {
          throw new Error("The active study changed during CytAssist import.");
        }
        const section = checkedCytAssistSection(response?.section);
        if (section.source_id !== validated.source_id || section.source_sha256 !== validated.source_sha256) {
          throw new Error("The imported CytAssist section did not match the bound hires H&E PNG image.");
        }
        return section;
      } catch (error) {
        if (error instanceof Error && error.message === CYTASSIST_CANCELED) return null;
        throw error;
      } finally {
        this.cytassistImport = null;
        this.switching = false;
      }
    });
    handle("cytassist-cancel-import", async (...args) => {
      if (args.length) throw new Error("Invalid CytAssist import cancellation.");
      this.cytassistImport?.cancel();
    });
    for (const operation of ["preview", "apply"] as const) {
      handle("cytassist-relink-" + operation, async (value, ...extra) => {
        if (extra.length) throw new Error("Provide only the spatial relink selection.");
        const project = this.requireProject();
        const epoch = this.viewDocumentEpoch;
        if (this.running || this.switching || this.closing) {
          throw new Error("Finish the active study operation first.");
        }
        const assertCurrent = () => {
          if (this.project !== project || this.viewDocumentEpoch !== epoch || this.closing) {
            throw new Error("The active study changed during spatial relink.");
          }
        };
        this.switching = true;
        try {
          return await this.cytAssistRelink[operation](this.control, { project, epoch, assertCurrent }, value);
        } finally {
          this.switching = false;
        }
      });
    }
    handle("cytassist-search", async (value, ...extra) => {
      if (extra.length) throw new Error("Invalid CytAssist feature search request.");
      const validated = checkedCytAssistSearchRequest(value);
      const result = await this.readCytAssist("search", validated);
      return checkedCytAssistFeatures(result);
    });
    const checkedReadScope = (value: unknown): CytAssistReadScope => {
      const scope = value as Partial<CytAssistReadScope> | null;
      if (!scope || typeof scope !== "object" || Object.keys(scope).sort().join(",") !== "id,lane" ||
          (scope.lane !== "active" && scope.lane !== "comparison") ||
          typeof scope.id !== "string" || !/^[0-9a-f-]{36}$/u.test(scope.id)) {
        throw new Error("Invalid CytAssist read scope.");
      }
      return { lane: scope.lane, id: scope.id };
    };
    handle("cytassist-cancel-gene", async (value, ...extra) => {
      if (extra.length) throw new Error("Invalid CytAssist gene cancellation.");
      const { lane, id } = checkedReadScope(value);
      const read = this.cytassistReads.get(lane);
      if (read?.id === id) read.operation.cancel();
    });
    handle("cytassist-gene", async (value, scope, ...extra) => {
      if (extra.length) throw new Error("Invalid CytAssist gene request.");
      return this.cytAssistGene(value, scope === undefined ? undefined : checkedReadScope(scope));
    });
    handle("cytassist-find-regions", async (value, id, ...extra) => {
      if (extra.length || typeof id !== "string" || !/^[0-9a-f-]{36}$/u.test(id)) {
        throw new Error("Invalid CytAssist region search.");
      }
      const request = checkedMeasuredRegionRequest(value);
      const response = await this.readCytAssist("measured_regions", request, { lane: "measured_regions", id });
      return checkedMeasuredRegionSearch(response, request);
    });
    handle("cytassist-cancel-region-search", async (id, ...extra) => {
      if (extra.length || typeof id !== "string" || !/^[0-9a-f-]{36}$/u.test(id)) {
        throw new Error("Invalid CytAssist region search cancellation.");
      }
      const read = this.cytassistReads.get("measured_regions");
      if (read?.id === id) read.operation.cancel();
    });
    handle("cytassist-lookup", async (value, ...extra) => {
      if (extra.length) throw new Error("Invalid CytAssist spot lookup request.");
      const validated = checkedCytAssistLookupRequest(value);
      const result = await this.readCytAssist("lookup", validated);
      checkCytAssistQueryIdentity(result, validated);
      return checkedCytAssistSpotLookup(result);
    });
    handle("cytassist-regions", async (value, ...extra) => {
      if (extra.length) throw new Error("Invalid CytAssist region list request.");
      const validated = checkedCytAssistRegionsRequest(value);
      const project = this.requireProject();
      const epoch = this.viewDocumentEpoch;
      const result = await this.control.request("research_cytassist_regions", {
        project,
        id: validated.id,
      }, 0);
      if (this.project !== project || this.viewDocumentEpoch !== epoch || this.closing) {
        throw new Error("The active study changed while listing CytAssist regions.");
      }
      return checkedCytAssistRegionsResponse(result, validated.id);
    });
    handle("cytassist-region", async (value, ...extra) => {
      if (extra.length) throw new Error("Invalid CytAssist region query request.");
      const validated = checkedCytAssistRegionRequest(value);
      const project = this.requireProject();
      const epoch = this.viewDocumentEpoch;
      const result = await this.control.request("research_cytassist_region", {
        project,
        ...validated,
      }, 0);
      if (this.project !== project || this.viewDocumentEpoch !== epoch || this.closing) {
        throw new Error("The active study changed while evaluating the CytAssist region.");
      }
      return checkedCytAssistRegionEvaluation(result, validated);
    });
    handle("cytassist-region-export", async (value, ...extra) => {
      if (extra.length) {
        throw new Error("Provide only the verified section, feature, and region provenance.");
      }
      const validated = checkedCytAssistRegionExportRequest(value);
      const project = this.requireProject();
      const epoch = this.viewDocumentEpoch;
      if (this.running || this.switching || this.closing) {
        throw new Error("Finish the active study operation first.");
      }
      const ensureCurrent = (stage: string) => {
        if (this.project !== project || this.viewDocumentEpoch !== epoch || this.closing) {
          throw new Error(`The active study changed ${stage}.`);
        }
      };
      this.publicationView = { project, epoch, image: { id: validated.source_id, sha256: validated.source_sha256 } };
      this.switching = true;
      try {
        await assertCytAssistPngSource(project, epoch, validated.source_id, validated.source_sha256);
        const picked = await dialog.showSaveDialog({
          title: "Export CytAssist region counts",
          defaultPath: "cytassist-region-counts.json",
          filters: [{ name: "Loci CytAssist region counts", extensions: ["json"] }],
          buttonLabel: "Export region counts",
        });
        if (picked.canceled || !picked.filePath) return null;
        if (!path.isAbsolute(picked.filePath)) {
          throw new Error("Choose an absolute destination for CytAssist region counts.");
        }
        ensureCurrent("while choosing the CytAssist region export destination");
        await assertCytAssistPngSource(project, epoch, validated.source_id, validated.source_sha256);
        const result = await this.control.request(
          "research_cytassist_region_export",
          {
            project,
            ...validated,
            destination: picked.filePath,
          },
          0,
        );
        ensureCurrent("during CytAssist region export");
        const receipt = checkedCytAssistRegionExportReceipt(result, validated);
        if (receipt.basename !== path.basename(picked.filePath)) {
          throw new Error("The CytAssist region export receipt did not match the chosen destination.");
        }
        return receipt;
      } finally {
        this.switching = false;
      }
    });
    handle("dynacell-status", async (...args) => {
      if (args.length) throw new Error("Choose the registered DynaCell model.");
      if (!dynacellPlatformSupported) return "unsupported";
      return this.dynacellInstall ? "installing" : this.dynacell.status();
    });
    handle("dynacell-install", async (source, ...extra) => {
      if (extra.length || (source !== "local" && source !== "publisher")) throw new Error("Choose a DynaCell checkpoint source.");
      if (source === "local") this.requireProject();
      if (!dynacellPlatformSupported) throw new Error("DynaCell needs a platform with atomic directory publication.");
      if (this.closing || this.dynacellInstall) throw new Error("Finish the current installation first.");
      const install = async () => {
        let file: string | undefined;
        if (source === "local") {
          const selection = await dialog.showOpenDialog({
            title: "Choose the DynaCell iPSC nuclear checkpoint", properties: ["openFile"],
            filters: [{ name: "UNeXt2 checkpoint", extensions: ["ckpt"] }],
          });
          if (selection.canceled || !selection.filePaths[0]) return false;
          file = selection.filePaths[0];
        }
        if (this.closing) return false;
        await this.dynacell.install(file);
        return true;
      };
      this.dynacellInstall = install();
      try { return await this.dynacellInstall; }
      finally { this.dynacellInstall = null; }
    });
    handle("dynacell-cancel-install", async (...args) => {
      if (args.length) throw new Error("Choose the registered DynaCell model.");
      return this.dynacell.cancel();
    });
    handle("mindgrab-runtime-status", async (...args) => {
      if (args.length) throw new Error("Choose the registered MindGrab runtime.");
      requireMindGrabPlatform();
      return this.mindgrabInstall ? "installing" : this.mindgrab.status();
    });
    handle("mindgrab-install-runtime", async (...args) => {
      if (args.length) throw new Error("Choose the registered MindGrab runtime.");
      requireMindGrabPlatform();
      if (this.closing || this.mindgrabInstall) throw new Error("Finish the current installation first.");
      this.mindgrabInstall = this.mindgrab.install();
      try { return await this.mindgrabInstall; }
      finally { this.mindgrabInstall = null; }
    });
    handle("mindgrab-cancel-download", async (...args) => {
      if (args.length) throw new Error("Choose the registered MindGrab runtime.");
      return this.mindgrab.cancel();
    });
    handle("mindgrab-extract", async (selection, ...extra) => {
      if (extra.length || !isMindGrabSelection(selection)) throw new Error("Confirm a registered structural head MRI.");
      requireMindGrabPlatform();
      if (this.running || this.switching || this.closing) throw new Error("Finish the active study operation first.");
      const project = this.requireProject();
      const epoch = this.viewDocumentEpoch;
      const current = () => this.project === project && this.viewDocumentEpoch === epoch && !this.closing;
      this.running = { id: "mindgrab-extract", project };
      const run = async () => {
        const snapshot = await this.engineSnapshot(project);
        const source = snapshot.sources.find(s => s.id === selection.source_id && s.sha256 === selection.source_sha256);
        if (!current() || snapshot.project.project_id !== selection.project_id || !source)
          throw new Error("Select the MRI again in the current study.");
        const unavailable = mindGrabUnavailable(source);
        if (unavailable) throw new Error(unavailable);
        const archive = await this.mindGrabArchive();
        if (!archive || !current()) return null;
        const output = await dialog.showSaveDialog({
          title: "Choose a new folder for the brain mask and stripped MRI",
          defaultPath: "MindGrab extraction", buttonLabel: "Run extraction",
        });
        if (output.canceled || !current()) return null;
        if (!output.filePath || !path.isAbsolute(output.filePath)) throw new Error("Choose a new export folder.");
        const result = await this.worker.request("research_mindgrab_extract", {
          project, source_id: source.id, source_sha256: source.sha256,
          runtime_archive: archive, destination: output.filePath,
        }, 0);
        return current() ? checkedMindGrabReceipt(result, source) : null;
      };
      this.mindGrabRun = run();
      try { return await this.mindGrabRun; }
      finally { this.mindGrabRun = null; this.running = null; }
    });
    handle("volume-model-preview", async (model, request, key, ...extra) => {
      const selection = model === "dynacell" && isVirtualStainRequest(request) ? request :
        model === "mindgrab" && isMindGrabSelection(request) ? request : null;
      const prefix = model + "-preview:";
      if (!selection || extra.length || typeof key !== "string" || (model !== "dynacell" && model !== "mindgrab") ||
          !key.startsWith(prefix) || !TASK_UUID.test(key.slice(prefix.length)))
        throw new Error("Confirm the original source and model for this preview.");
      if (model === "mindgrab") requireMindGrabPlatform();
      if (model === "dynacell" && !dynacellPlatformSupported)
        throw new Error("This platform does not support the verified DynaCell runtime.");

      const project = this.requireProject(), epoch = this.viewDocumentEpoch;
      const current = () => this.project === project && this.viewDocumentEpoch === epoch && !this.closing;
      if (this.running || this.switching || !current()) throw new Error("Finish the current study operation first.");
      this.running = { id: "submitting", project };
      let jobId: string | null = null;
      try {
        if ("project_id" in selection) {
          const snapshot = await this.engineSnapshot(project);
          const source = snapshot.sources.find(s => s.id === selection.source_id && s.sha256 === selection.source_sha256);
          if (!current() || snapshot.project.project_id !== selection.project_id || !source || mindGrabUnavailable(source))
            throw new Error("Select the uncropped structural MRI in this study.");
        }
        const job = await this.control.request<ResearchJob>("research_submit", {
          project, operation: model + "_preview", request: selection, request_key: key,
        });
        jobId = requireResearchJobId(job.id);
        this.running = { id: jobId, project };
        let asset: string;
        if (model === "dynacell") {
          asset = await this.dynacell.pathForRun();
        } else {
          const archive = await this.mindGrabArchive();
          if (!archive) { await this.cancel(jobId); return null; }
          asset = archive;
        }
        if (!current()) { await this.cancel(jobId); return null; }
        const output = await this.worker.request("research_volume_model_preview", { project, job_id: jobId, asset }, 0);
        return current() ? checkedVolumePreview(model, selection, key, jobId, output, process.platform) : null;
      } catch (error) {
        if (jobId && this.project === project) await this.cancel(jobId).catch(() => undefined);
        throw error;
      } finally {
        this.running = null;
      }
    });
    handle("virtual-stain", async (request, ...extra) => {
      if (extra.length || !isVirtualStainRequest(request)) throw new Error("Confirm the reconstructed phase channel and source time point.");
      if (!dynacellPlatformSupported) throw new Error("DynaCell needs a platform with atomic directory publication.");
      const project = this.requireProject();
      if (this.running || this.switching || this.closing) throw new Error("Finish the active study operation first.");
      this.running = { id: "virtual-stain", project };
      const run = async () => {
        const checkpoint = await this.dynacell.pathForRun();
        const picked = await dialog.showSaveDialog({
          title: process.platform === "win32" ? "Create a virtual stain folder on a fixed local NTFS drive" : "Create a new folder for the virtual stain",
          defaultPath: "DynaCell nuclear prediction", buttonLabel: "Predict and add to study",
        });
        if (picked.canceled || !picked.filePath || this.closing) return null;
        return this.worker.request("research_virtual_stain", { project, checkpoint, request, destination: picked.filePath }, 0);
      };
      this.virtualStainRun = run();
      try { return await this.virtualStainRun; }
      finally { this.running = null; this.virtualStainRun = null; }
    });
    handle("model-library-link", async (...args) => {
      if (args.length !== 1) throw new Error("Choose a registered official model-library source.");
      await openModelLibraryLink(args[0], (url) => shell.openExternal(url));
    });
    handle("compute-targets", (operation, request) => this.computeTargets(operation, request));
    handle("create", () => this.choose(true));
    handle("open", () => this.choose(false));
    handle("zarr-display-tiles", async (group, lane, ...extra) => {
      if (this.closing || this.switching) throw new Error("Wait for the study to finish opening.");
      if (extra.length || typeof lane !== "string" || !/^[a-z0-9][a-z0-9_-]{0,63}$/u.test(lane))
        throw new Error("Invalid display tile lane.");
      checkZarrGroup(group);
      assertResearchRequestBound("viewer_tile", group);
      return this.viewerQueue.request("viewer_tile", {
        project: this.requireProject(), epoch: this.viewDocumentEpoch, request: group, grouped: true,
      }, lane);
    });
    handle("result-search", async (id, request, ...extra) => {
      if (extra.length) throw new Error("Unexpected result search arguments.");
      if (this.closing || this.switching) throw new Error("Wait for the study to finish opening.");
      const project = this.requireProject();
      const epoch = this.viewDocumentEpoch;
      return this.resultSearch.read(project, id, request, () =>
        !this.closing && this.project === project && this.viewDocumentEpoch === epoch,
      );
    });
    handle("result-search-cancel", async (id, ...extra) => {
      if (extra.length) throw new Error("Unexpected result search arguments.");
      this.resultSearch.cancel(id);
    });
    handle("snapshot", () => this.snapshot());
    handle("activity", async (projectId, cursor, ...extra) => {
      const validId = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{32}$/.test(value);
      if (extra.length || !validId(projectId) || (cursor !== null && !validId(cursor)))
        throw new Error("Choose the active study and an exact activity cursor.");
      if (this.switching || this.closing) return null;
      const project = this.requireProject(), epoch = this.viewDocumentEpoch;
      const update = await this.control.request<ResearchActivity>("research_activity", {
        project, project_id: projectId, cursor,
      });
      if (this.switching || this.closing || this.project !== project || this.viewDocumentEpoch !== epoch) return null;
      if (update.project_id !== projectId ||
          (update.kind === "snapshot" && update.snapshot.project.project_id !== projectId))
        throw new Error("The activity response belongs to a different study.");
      return update;
    });
    handle("study-storage", async (projectId, ...extra) => {
      if (extra.length || typeof projectId !== "string" || !/^[a-f0-9]{32}$/.test(projectId))
        throw new Error("Choose the active study to inspect its storage.");
      const project = this.requireProject(), epoch = this.viewDocumentEpoch;
      const inventory = await this.control.request<import("../shared/study-storage").StudyStorageInventory>(
        "research_study_storage", { project, project_id: projectId },
      );
      if (this.project !== project || this.viewDocumentEpoch !== epoch || inventory.project_id !== projectId)
        throw new Error("The active study changed. Refresh storage.");
      return inventory;
    });
    handle("workspace-visibility", async (request) => {
      if (!request || typeof request !== "object" || Array.isArray(request))
        throw new Error("Choose exact images or results to close or restore.");
      assertResearchRequestBound("workspace-visibility", request);
      const project = this.requireProject();
      if (this.running || this.switching)
        throw new Error("Finish or cancel the active study operation first.");
      this.switching = true;
      try {
        const snapshot = await this.control.request<ResearchSnapshot>("research_workspace_visibility", { project, request });
        const pendingPositions = this.organoidPositionsPreview?.preview;
        if (pendingPositions && !snapshot.sources.some(item => item.id === pendingPositions.source_id && item.sha256 === pendingPositions.source_sha256))
          this.organoidPositionsPreview = null;
        const source = this.viewerSource;
        if (source && !snapshot.sources.some(item => item.id === source.id && item.sha256 === source.sha256))
          this.viewerSource = null;
        return snapshot;
      } finally { this.switching = false; }
    });
    handle("source-order", async (request) => {
      if (!request || typeof request !== "object" || Array.isArray(request))
        throw new Error("Choose an exact image order.");
      assertResearchRequestBound("source-order", request);
      const project = this.requireProject();
      if (this.running || this.switching)
        throw new Error("Finish or cancel the active study operation first.");
      return await this.control.request("research_source_order", { project, request });
    });
    handle("session-state", () => this.sessionState());
    handle("new-session", async () => {
      if (this.running || this.switching)
        throw new Error("Finish or cancel the active study operation first.");
      this.switching = true;
      try {
        await this.sessions.leaveActive();
        this.replaceViewDocument(null, null);
        return { status: "empty" };
      } finally {
        this.switching = false;
      }
    });
    handle("try-example", async (...args) => {
      if (args.length) throw new Error("The offline example does not accept source paths or settings.");
      if (this.running || this.switching)
        throw new Error("Finish or cancel the active study operation first.");
      this.switching = true;
      const reservation = await this.sessions.reserve("Synthetic shapes practice").catch((error) => {
        this.switching = false;
        throw error;
      });
      try {
        const snapshot = await this.control.request("research_create_example", { path: reservation.projectPath }, 0);
        const state = await this.sessions.adopt(reservation);
        this.replaceViewDocument(reservation.projectPath, state.sessionId);
        return snapshot;
      } catch (error) {
        this.sessions.release(reservation);
        throw error;
      } finally { this.switching = false; }
    });
    handle("open-images", (kind) => this.openImages(kind));
    handleFromFrame("open-volume-image", (event, ...args) => {
      if (!args.length) return this.openImages("files", true);
      if (args.length !== 1 || !isVolumeOpeningPreviewRequestId(args[0]))
        throw new Error("Use the image picker to choose a source for 3D.");
      return this.openImages("files", true, { event, requestId: args[0], trusted });
    });
    handle("open-dropped", async (paths, legacyKind = "files") => {
      if (this.running || this.switching)
        throw new Error("Finish or cancel the active study operation first.");
      if (legacyKind !== "files") throw new Error("Dropped items choose their route from exact local type.");
      this.switching = true;
      try {
        const epoch = this.viewDocumentEpoch;
        const selected = await this.checkedDroppedPaths(paths);
        if (this.closing || this.viewDocumentEpoch !== epoch) throw new Error("Drop the file again.");
        if (selected.route === "acquisition") return await this.browseAcquisition(selected.picked, epoch);
        if (selected.route === "study") {
          const snapshot = await this.engineSnapshot(selected.path);
          await this.remember(selected.path);
          return snapshot;
        }
        if (selected.route === "legacy") return await this.importLegacyPath(selected.path);
        return await this.importSelectedPaths(selected.picked, selected.route);
      } finally {
        this.switching = false;
      }
    });
    const saveStudyCopy = async (upgrade: boolean) => {
      const project = this.requireProject();
      if (!this.sessionId) throw new Error("Open the active study again before saving a copy.");
      if (this.running || this.switching)
        throw new Error("Finish or cancel the active study operation first.");
      this.switching = true;
      try {
        const state = await this.sessionState();
        const title = state.status === "empty" ? "Study" : state.title;
        const picked = await dialog.showSaveDialog({
          title: upgrade ? "Create upgraded study copy" : "Save research study as",
          defaultPath: `${title}${upgrade ? " (upgraded)" : ""}.loci-study`,
          buttonLabel: "Save study",
          filters: [{ name: "Loci study", extensions: ["loci-study"] }],
        });
        if (picked.canceled || !picked.filePath) return null;
        const candidate = picked.filePath.toLocaleLowerCase("en-US").endsWith(".loci-study")
          ? picked.filePath : `${picked.filePath}.loci-study`;
        const method = upgrade ? "research_project_upgrade_copy" : "research_project_clone";
        const result = await this.control.request(method, { project, destination: candidate }, 0).catch((error: unknown) => {
          if (error instanceof EngineWorkerInterruptedError) {
            throw new Error("The original study is still open. Loci lost the save response. Check the chosen folder. If a study copy exists, use Open study to verify it before retrying.", { cause: error });
          }
          throw error;
        });
        if (upgrade) return true;
        const remembered = await this.sessions.rememberSaved(this.sessionId, candidate).catch((error: unknown) => {
          throw new Error("The study copy was saved. The original is still open because Recent work could not be updated. Use Open study to select the saved copy after restoring access.", { cause: error });
        });
        this.replaceViewDocument(candidate, remembered.sessionId, "copy");
        return result;
      } finally {
        this.switching = false;
      }
    };
    handle("save-as", () => saveStudyCopy(false));
    handle("upgrade-study-copy", () => saveStudyCopy(true));
    handle("import-legacy-project", async () => {
      if (this.running || this.switching)
        throw new Error("Finish or cancel the active study operation first.");
      this.switching = true;
      try {
        const picked = await dialog.showOpenDialog({
          title: "Import a legacy Loci project",
          buttonLabel: "Import project",
          properties: ["openFile"],
          filters: [{ name: "Legacy Loci project", extensions: ["loci-project"] }],
        });
        if (picked.canceled || !picked.filePaths[0]) return null;
        return await this.importLegacyPath(picked.filePaths[0]);
      } finally {
        this.switching = false;
      }
    });
    handle("recovery-list", () => this.sessions.listRecovery());
    handle("recovery-keep", async (sessionId, copy) => {
      if (this.running || this.switching)
        throw new Error("Finish or cancel the active study operation first.");
      if (typeof sessionId !== "string" || (copy !== undefined && copy !== "earlier"))
        throw new Error("Select a valid recovery session.");
      this.switching = true;
      try {
        const kept = await this.sessions.keep(sessionId, (folder) => this.engineSnapshot(folder), copy);
        this.replaceViewDocument(kept.projectPath, sessionId);
        return kept.result;
      } finally {
        this.switching = false;
      }
    });
    handle("recovery-discard", async (sessionId) => {
      if (this.running || this.switching)
        throw new Error("Finish or cancel the active study operation first.");
      if (typeof sessionId !== "string") throw new Error("Select a valid recovery session.");
      this.switching = true;
      try {
        const receipt = await this.sessions.discard(sessionId);
        if (this.sessionId === sessionId) this.replaceViewDocument(null, null);
        return { discarded: true, undoToken: receipt.undoToken };
      } finally { this.switching = false; }
    });
    handle("recovery-undo", async (token) => {
      if (this.running || this.switching)
        throw new Error("Finish or cancel the active study operation first.");
      this.switching = true;
      try {
        const state = await this.sessions.undoDiscard(token);
        const resolved = await this.sessions.resolveActive();
        this.replaceViewDocument(resolved.projectPath, state.sessionId);
        return state;
      } finally { this.switching = false; }
    });
    handle("cancel-view", async () => {
      this.volumePreview?.publish(null);
      this.volumePreview?.stop();
      this.viewerQueue.cancelPending();
      if (this.viewerImport || this.closing) {
        this.viewerQueue.cancelScope("main");
      } else {
        this.viewerSource = null;
        this.viewer.forceDispose(new Error("View cancelled."));
        this.viewer = new EngineWorkerClient();
        this.viewerQueue = this.createViewerQueue();
      }
      return { cancelled: true };
    });
    handle("close-acquisition", async (id) => {
      if (this.acquisition?.grant.acquisition_id === id) this.acquisition = null;
    });
    handle("acquisition-preview", async (input) => {
      const active = this.acquisition;
      const field = checkedChoice(active?.grant, input, true);
      if (!active || this.closing || active.epoch !== this.viewDocumentEpoch || this.switching)
        throw new Error("Open the acquisition again.");
      const request = input as AcquisitionRequest;
      const { c, z, t, series, thumbnail, detail } = request;
      const result = await this.control.request("research_acquisition_preview", {
        source: active.picked.paths[0], identity: active.identity, series, c, z, t, thumbnail,
        ...(detail && { detail }),
      });
      if (active !== this.acquisition || this.closing) throw new Error("The acquisition was closed.");
      return checkedSamples(result, request, field);
    });
    handle("open-acquisition", async (input) => {
      const active = this.acquisition;
      const field = checkedChoice(active?.grant, input, false);
      if (!active || this.closing || active.epoch !== this.viewDocumentEpoch || this.switching || this.running)
        throw new Error("Finish the current operation and choose the acquisition again.");
      this.switching = true;
      try {
        const listed = checkedCatalogue(await this.control.request("research_acquisition",
          { source: active.picked.paths[0] }, 0));
        if (this.closing || active !== this.acquisition || active.identity !== listed.identity)
          throw new Error("The file changed. Open it again to refresh the series.");
        const picked = { ...active.picked, acquisition: { series: field.index, identity: active.identity } };
        const receipt = await this.importNativeSelection(picked, "files", "acquisition");
        this.acquisition = null;
        return receipt;
      } finally { this.switching = false; }
    });
    handle("close-lif-preview", async (id) => {
      if (id === this.lifPreview?.id) this.lifPreview = null;
    });
    handle("measure-lif-region", async (request) => {
      const preview = this.lifPreview;
      const region = request as LifRegionRequest;
      if (!preview || preview.project !== this.project || !exactRecordKeys(request, "preview_id,roi")
        || region.preview_id !== preview.id || !validLifRegion(region.roi, preview.width, preview.height))
        throw new Error("Choose a valid region in the current Leica scan.");
      if (this.running || this.switching || this.closing) throw new Error("Finish the active study operation first.");
      this.switching = true;
      try {
        const result = await this.control.request<{ scan: unknown }>("research_lif_spectrum", {
          source: preview.source, expected_sha256: preview.sha, roi: region.roi,
        }, 0);
        const scan = checkedLifScan(result.scan, { sha: preview.sha, roi: region.roi });
        if (this.closing || preview !== this.lifPreview || scan.width !== preview.width || scan.height !== preview.height)
          throw new Error("The Leica scan changed. Choose the file again.");
        return scan;
      } finally { this.switching = false; }
    });
    const lifMaps = async (input: unknown, save: boolean) => {
      const preview = this.lifPreview;
      const request = input as ExportLifRequest;
      if (!preview || preview.project !== this.project || this.closing
        || !exactRecordKeys(input, save ? "areas,preview_id,result_sha256" : "areas,preview_id")
        || request.preview_id !== preview.id || !validAreas(request.areas, preview.width, preview.height)
        || (save && (!preview.lastFit || preview.lastFit !== request.result_sha256)))
        throw new Error("Choose regions in the current Leica scan and unmix again.");
      if (this.running || this.switching) throw new Error("Finish the active study operation first.");
      const current = () => {
        if (this.closing || preview !== this.lifPreview || preview.project !== this.project)
          throw new Error("The Leica scan changed. Choose the file again.");
      };
      this.switching = true;
      try {
        const params = { source: preview.source, expected_sha256: preview.sha, areas: request.areas };
        if (!save) {
          const raw = await this.control.request<unknown>("research_lif_unmix", params, 0);
          current();
          const fit = checkedFit(raw, request.areas, preview);
          if (!("unresolved" in fit)) preview.lastFit = fit.result_sha256;
          return fit;
        }
        const picked = await dialog.showSaveDialog({
          title: "Export spectral maps", defaultPath: "Loci-spectral-maps.zip",
          filters: [{ name: "TIFF maps and spectra", extensions: ["zip"] }],
        });
        if (picked.canceled || !picked.filePath) return null;
        current();
        const receipt = await this.control.request<{ result_sha256: string; archive_sha256: string }>(
          "research_lif_unmix_export", { ...params, destination: picked.filePath, result_sha256: request.result_sha256 }, 0);
        if (!exactRecordKeys(receipt, "archive_sha256,result_sha256") || receipt.result_sha256 !== preview.lastFit
          || typeof receipt.archive_sha256 !== "string" || !/^[0-9a-f]{64}$/u.test(receipt.archive_sha256))
          throw new Error("Couldn’t verify the exported spectral maps.");
        return { archive_sha256: receipt.archive_sha256 };
      } finally { this.switching = false; }
    };
    handle("unmix-lif", request => lifMaps(request, false));
    handle("export-lif-maps", request => lifMaps(request, true));
    handle("vendor-inspect", async () => {
      const project = this.requireProject();
      if (this.running || this.switching) throw new Error("Finish the active study operation first.");
      const epoch = this.viewDocumentEpoch;
      const current = () => {
        if (this.closing || this.project !== project || epoch !== this.viewDocumentEpoch)
          throw new Error("The study changed. Choose the file again.");
      };
      this.switching = true;
      try {
        this.lifPreview = null;
        this.vendorGrants.clear();
        const source = await dialog.showOpenDialog({
          title: "Choose a vendor image",
          properties: ["openFile"],
          filters: [{ name: "Vendor microscopy", extensions: ["czi", "nd2", "lif"] }],
        });
        if (source.canceled || !source.filePaths[0]) return null;
        current();
        const file = source.filePaths[0];
        if (path.extname(file).toLowerCase() === ".lif") {
          const preview = await this.openLifPreview(file, epoch);
          if (preview) return preview;
        }
        if (!project) throw new Error("Create or open a study before conversion.");
        const jar = await dialog.showOpenDialog({
          title: "Select the verified Bio-Formats 8.5.0 package JAR",
          properties: ["openFile"],
          filters: [{ name: "Bio-Formats package", extensions: ["jar"] }],
        });
        if (jar.canceled || !jar.filePaths[0]) return null;
        const java = await dialog.showOpenDialog({
          title: "Select your installed Java executable",
          defaultPath: process.platform === "darwin" ? "/usr/bin/java" : undefined,
          ...(process.platform === "win32" ? { filters: [{ name: "Java (java.exe)", extensions: ["exe"] }] } : {}),
          properties: ["openFile", "showHiddenFiles"],
        });
        if (java.canceled || !java.filePaths[0]) return null;
        const inspection = await this.control.request<{ source_sha256: string; runtime: { java_sha256: string } }>(
          "research_vendor_inspect", {
            source: source.filePaths[0], jar: jar.filePaths[0], java: java.filePaths[0],
          }, 0,
        );
        current();
        if (!/^[a-f0-9]{64}$/.test(inspection.source_sha256) || !/^[a-f0-9]{64}$/.test(inspection.runtime?.java_sha256))
          throw new Error("Vendor inspection returned an invalid fingerprint.");
        const grantId = randomUUID();
        this.vendorGrants.set(grantId, {
          project, source: source.filePaths[0], jar: jar.filePaths[0],
          java: java.filePaths[0], sourceSha256: inspection.source_sha256, javaSha256: inspection.runtime.java_sha256,
        });
        return { grant_id: grantId, source_name: path.basename(source.filePaths[0]),
          source_sha256: inspection.source_sha256, inspection };
      } finally { this.switching = false; }
    });
    handle("vendor-convert", async (request) => {
      const project = this.requireProject();
      if (this.running || this.switching) throw new Error("Finish the active study operation first.");
      if (!request || typeof request !== "object" || Array.isArray(request) ||
          Buffer.byteLength(JSON.stringify(request), "utf8") > 4096)
        throw new Error("Invalid vendor conversion request.");
      const { grant_id, ...selection } = request as Record<string, unknown>;
      const grant = typeof grant_id === "string" ? this.vendorGrants.get(grant_id) : null;
      if (!grant || grant.project !== project)
        throw new Error("Inspect the selected vendor file again before conversion.");
      this.switching = true;
      try {
        const destination = await dialog.showSaveDialog({
          title: "Create a new derived OME-TIFF conversion folder",
          defaultPath: "Vendor conversion", buttonLabel: "Convert and add source",
        });
        if (destination.canceled || !destination.filePath) return null;
        return await this.control.request("research_vendor_convert", {
          project, source: grant.source, jar: grant.jar, java: grant.java,
          destination: destination.filePath, request: selection,
          expected_source_sha256: grant.sourceSha256, expected_java_sha256: grant.javaSha256,
        }, 0);
      } finally { this.switching = false; }
    });
    handle("export-study", async (includeCytAssist = false, includeIndexed = false) => {
      if (typeof includeCytAssist !== "boolean" || typeof includeIndexed !== "boolean") throw new Error("Invalid original inclusion choice.");
      const project = this.requireProject();
      if (this.running || this.switching) throw new Error("Finish the active study operation first.");
      this.switching = true;
      try {
        const fields = (await this.savedComparisons())?.items.length ?? 0;
        if (fields) {
          const choice = await dialog.showMessageBox({
            type: "question", title: "Include saved molecular fields?",
            message: `Include ${fields === 1 ? "one saved field" : fields + " saved fields"} in this portable study?`,
            detail: "Anyone with the archive can read saved images, masks, detections, counts, coordinates, cell IDs and notes. Whole Xenium and Visium HD sections and assistant permissions stay on this computer.",
            buttons: ["Cancel", "Include saved fields"], defaultId: 0, cancelId: 0, noLink: true,
          });
          if (choice.response !== 1) return null;
        }
        const picked = await dialog.showSaveDialog({
          title: fields ? "Export portable study with saved molecular fields" : includeCytAssist
            ? "Export study with all registered CytAssist originals"
            : "Export portable study with derived results",
          defaultPath: "Study.loci-study.zip",
          filters: [{ name: "Loci study archive", extensions: ["zip"] }],
        });
        if (picked.canceled || !picked.filePath) return null;
        return await this.control.request("research_project_export", {
          project, destination: picked.filePath,
          ...(includeCytAssist ? { include_cytassist: true } : {}),
          ...(includeIndexed ? { include_indexed: true } : {}),
          ...(fields ? { include_boundary_fields: true } : {}),
        }, 0);
      } finally { this.switching = false; }
    });
    handle("import-study", async () => {
      if (this.running || this.switching) throw new Error("Finish the active study operation first.");
      this.switching = true;
      try {
        const archive = await dialog.showOpenDialog({
          title: "Import portable Loci study",
          properties: ["openFile"],
          filters: [{ name: "Loci study archive", extensions: ["zip"] }],
        });
        if (archive.canceled || !archive.filePaths[0]) return null;
        const destination = await dialog.showSaveDialog({
          title: "Choose a new study directory",
          defaultPath: "Imported study.loci-study",
          filters: [{ name: "Loci study", extensions: ["loci-study"] }],
        });
        if (destination.canceled || !destination.filePath) return null;
        const candidate = destination.filePath.endsWith(".loci-study")
          ? destination.filePath : destination.filePath + ".loci-study";
        const snapshot = await this.control.request("research_project_import", {
          archive: archive.filePaths[0], destination: candidate,
        }, 0);
        await this.remember(candidate);
        return snapshot;
      } finally { this.switching = false; }
    });
    handle("relink-source", async (source_id, kind) => {
      const project = this.requireProject();
      if (this.running || this.switching) throw new Error("Finish the active study operation first.");
      if (typeof source_id !== "string" || !/^[a-f0-9]{32}$/.test(source_id) ||
          (kind !== "file" && kind !== "dicom" && kind !== "ome_zarr"))
        throw new Error("Choose a supported source to relink.");
      this.switching = true;
      try {
        const picked = await dialog.showOpenDialog({
          title: "Relink an exact local copy of the source",
          properties: kind === "ome_zarr" ? ["openDirectory"] :
            kind === "dicom" ? ["openFile", "multiSelections"] : ["openFile"],
        });
        if (picked.canceled || !picked.filePaths[0]) return null;
        await this.control.request("research_relink", {
          project, source_id, candidate: kind === "dicom" ? picked.filePaths : picked.filePaths[0],
        }, 0);
        if (this.viewerSource?.id === source_id) this.viewerSource = null;
        return this.engineSnapshot(project);
      } finally { this.switching = false; }
    });
    handle("export-recipe", async (recipe_id, source_id) => {
      const project = this.requireProject();
      const picked = await dialog.showSaveDialog({
        title: "Export reusable recipe template",
        defaultPath: "Recipe.loci-recipe.json",
        filters: [{ name: "Loci recipe", extensions: ["json"] }],
      });
      if (picked.canceled || !picked.filePath) return null;
      return this.control.request("research_recipe_export", { project, recipe_id, source_id, destination: picked.filePath }, 0);
    });
    handle("import-recipe", async (bindings) => {
      const project = this.requireProject();
      if (!bindings || typeof bindings !== "object" || Array.isArray(bindings) || JSON.stringify(bindings).length > 4096)
        throw new Error("Map the recipe source roles to this study.");
      const picked = await dialog.showOpenDialog({
        title: "Import reusable recipe template",
        properties: ["openFile"],
        filters: [{ name: "Loci recipe", extensions: ["json"] }],
      });
      if (picked.canceled || !picked.filePaths[0]) return null;
      return this.control.request("research_recipe_import", {
        project, path: picked.filePaths[0], bindings, recipe_id: randomUUID().replaceAll("-", ""),
        expected_revision: 0, require_exact_sources: false,
      }, 0);
    });
    handle("export-source-view", async (value) => {
      const project = this.requireProject();
      if (!value || typeof value !== "object" || Array.isArray(value) || JSON.stringify(value).length > 16384)
        throw new Error("Choose a bounded source view to export.");
      const request = value as Record<string, unknown>;
      if (Object.keys(request).some((key) => !["source_id", "source_sha256", "view", "format"].includes(key)) ||
          typeof request.source_id !== "string" || !/^[a-f0-9]{32}$/.test(request.source_id) ||
          typeof request.source_sha256 !== "string" || !/^[a-f0-9]{64}$/.test(request.source_sha256) ||
          (request.format !== "png" && request.format !== "tiff"))
        throw new Error("Rendered export needs an exact source binding.");
      if (!request.view || typeof request.view !== "object" || Array.isArray(request.view))
        throw new Error("Choose a valid source rendering request.");
      assertResearchRequestBound("viewer_tile", request.view);
      if (this.running || this.switching) throw new Error("Wait for the active study operation to finish.");
      this.switching = true;
      try {
        const tiff = request.format === "tiff";
        const picked = await dialog.showSaveDialog({
          title: tiff ? "Export rendered source TIFF" : "Export rendered source PNG",
          defaultPath: tiff ? "Rendered source.tiff" : "Rendered source.png",
          filters: [{ name: tiff ? "Rendered TIFF" : "Rendered PNG", extensions: [tiff ? "tiff" : "png"] }],
        });
        if (picked.canceled || !picked.filePath) return null;
        return await this.control.request("research_source_rendered_export", { project, request, destination: picked.filePath }, 0);
      } finally { this.switching = false; }
    });
    handle("export-statistics-figure", (value) => this.exportStatisticsFigure(value));
    handle("export-correction-effect", async (receipt_sha256) => {
      const project = this.requireProject();
      if (typeof receipt_sha256 !== "string" || !/^[a-f0-9]{64}$/u.test(receipt_sha256))
        throw new Error("Choose an exact saved correction-effect receipt.");
      if (this.running || this.switching) throw new Error("Finish the active study operation first.");
      this.reserveReport(project);
      try {
        const picked = await dialog.showSaveDialog({
          title: "Export reviewed experiment effect report",
          defaultPath: "Experiment effect", buttonLabel: "Export report",
        });
        if (picked.canceled || !picked.filePath) return null;
        if (this.requireProject() !== project) throw new Error("The active study changed.");
        const receipt = await this.control.request<{
          receipt_sha256: string; files: string[]; manifest_sha256: string;
        }>("research_export_correction_effect", { project, receipt_sha256, destination: picked.filePath }, 0);
        if (receipt.receipt_sha256 !== receipt_sha256 || !/^[a-f0-9]{64}$/u.test(receipt.manifest_sha256) ||
            !Array.isArray(receipt.files) || !receipt.files.length || receipt.files.length > 32 ||
            !receipt.files.every(file => typeof file === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.test(file)))
          throw new Error("The engine returned an invalid experiment-effect export receipt.");
        return { receipt_sha256: receipt.receipt_sha256, files: receipt.files, manifest_sha256: receipt.manifest_sha256 };
      } finally { this.switching = false; }
    });
    handle("export-volume-figure", (value) => this.exportVolumeFigure(value));
    handle("annotation-drafts", async (value) => {
      if (!isAnnotationDraftRequest(value)) throw new Error("Invalid annotation draft request.");
      const project = this.requireProject(), owner = this.computeStudyBinding;
      if (!owner || (value.action !== "list" && value.owner !== owner))
        throw new Error("The active study changed. Reopen the annotation panel.");
      const assertCurrent = () => {
        if (this.closing || this.switching || this.project !== project || this.computeStudyBinding !== owner)
          throw new Error("The active study changed. Reopen the annotation panel.");
      };
      assertCurrent();
      const snapshot = await this.engineSnapshot(project);
      const source = snapshot.sources.find((item) => item.id === value.sourceId && item.sha256 === value.sourceSha256);
      assertCurrent();
      if (snapshot.project.project_id !== value.projectId || !source || source.locator_state || !annotationDraftDimensions(source))
        throw new Error("The draft image is no longer open and linked in this study.");
      const receipt = await this.directSourceRead(project, "source_annotations", { source_id: source.id }) as {
        source_id: string; source_sha256: string; revision: number;
      };
      assertCurrent();
      if (receipt?.source_id !== source.id || receipt.source_sha256 !== source.sha256 || !isDraftIndex(receipt.revision))
        throw new Error("Current source annotations could not be verified for draft recovery.");
      const study = createHash("sha256").update(JSON.stringify([project, value.projectId])).digest("hex");
      return this.annotationDrafts.access(value, study, owner, source, receipt.revision, assertCurrent);
    });
    handle("export-source-annotations", async (value) => {
      const project = this.requireProject();
      const binding = requireSourceAnnotationBinding(value);
      const picked = await dialog.showSaveDialog({
        title: "Export raw source annotations",
        defaultPath: "Annotations.loci-annotations.json",
        filters: [{ name: "Loci source annotations", extensions: ["json"] }],
      });
      if (picked.canceled || !picked.filePath) return null;
      return this.control.request("research_source_annotations_export", {
        project,
        ...binding,
        destination: picked.filePath,
      }, 0);
    });
    handle("export-paired-comparison", async (binding, ...extra) => {
      if (extra.length) throw new Error("Provide only the saved comparison binding.");
      checkContrastExportBinding(binding);
      const project = this.requireProject(), epoch = this.viewDocumentEpoch;
      if (this.running || this.switching || this.closing) throw new Error("Finish the active study operation first.");
      const ensureCurrent = () => {
        if (this.project !== project || this.viewDocumentEpoch !== epoch || this.closing)
          throw new Error("The active study changed during comparison export.");
      };
      this.reserveReport(project);
      try {
        const picked = await dialog.showSaveDialog(binding.format === "svg" ? {
          title: "Export paired figure",
          defaultPath: "Loci-paired-comparison.svg",
          filters: [{ name: "Editable paired figure", extensions: ["svg"] }],
        } : {
          title: "Export paired comparison",
          defaultPath: "Loci-paired-comparison.json",
          filters: [{ name: "Loci paired comparison", extensions: ["json"] }],
        });
        if (picked.canceled || !picked.filePath) return null;
        ensureCurrent();
        if (!path.isAbsolute(picked.filePath)) throw new Error("Choose an absolute export destination.");
        const receipt = await this.control.request("research_observation_contrast_export", {
          project, request: binding, destination: picked.filePath,
        }, 0);
        ensureCurrent();
        return checkContrastExportReceipt(receipt, binding, path.basename(picked.filePath));
      } finally {
        this.switching = false;
      }
    });
    handle("export-cell-population", async (value) => {
      const request = checkedCellPopulationExportBinding(value);
      const project = this.requireProject(), epoch = this.viewDocumentEpoch;
      if (this.running || this.switching) throw new Error("Finish the active study operation first.");
      this.reserveReport(project);
      try {
        const picked = await dialog.showSaveDialog({
          title: "Export cell population membership",
          defaultPath: "Loci-cell-population.json",
          filters: [{ name: "Loci cell population membership", extensions: ["json"] }],
        });
        if (picked.canceled || !picked.filePath) return null;
        if (this.project !== project || this.viewDocumentEpoch !== epoch || this.closing ||
            !path.isAbsolute(picked.filePath))
          throw new Error("The study or membership export destination changed.");
        const receipt = await this.control.request("research_observation_population_export", {
          project, request, destination: picked.filePath,
        }, 0);
        return checkedCellPopulationExportReceipt(receipt, request, path.basename(picked.filePath));
      } finally {
        this.switching = false;
      }
    });
    handle("import-source-annotations", async (value) => {
      const project = this.requireProject();
      const binding = requireSourceAnnotationBinding(value);
      const picked = await dialog.showOpenDialog({
        title: "Import raw source annotations",
        properties: ["openFile"],
        filters: [{ name: "Loci source annotations", extensions: ["json"] }],
      });
      if (picked.canceled || !picked.filePaths[0]) return null;
      return this.control.request("research_source_annotations_import", {
        project,
        ...binding,
        path: picked.filePaths[0],
      }, 0);
    });
    handle("vision-handoff", async (value, sourceSha256) => {
      const project = this.requireProject();
      const request = checkedVisionRequest(value);
      if (typeof sourceSha256 !== "string" || !/^[a-f0-9]{64}$/.test(sourceSha256))
        throw new Error("Choose the exact source for this vision handoff.");
      if (this.running || this.switching) throw new Error("Finish the active study operation first.");
      this.switching = true;
      try {
        const picked = await dialog.showSaveDialog({
          title: "Export image for a vision assistant",
          defaultPath: "Loci image.loci-vision",
          buttonLabel: "Export image and context",
        });
        if (picked.canceled || !picked.filePath) return null;
        if (this.requireProject() !== project) throw new Error("The active study changed.");
        const result = await this.control.request("research_vision_handoff", {
          project, request, source_sha256: sourceSha256, destination: picked.filePath,
        }, 0);
        return checkedVisionReceipt(result, request.source_id, sourceSha256);
      } finally { this.switching = false; }
    });
    handle("agent-access", async (value) => {
      const project = this.requireProject();
      if (!value || typeof value !== "object" || Array.isArray(value) ||
          JSON.stringify(value).length > 1024 * 1024)
        throw new Error("Invalid agent access request.");
      if (this.running || this.switching)
        throw new Error("Finish or cancel the active study operation first.");
      const request = structuredClone(value) as Record<string, unknown>;
      this.switching = true;
      try {
        let exportRoot: string | null = null;
        if (request.allow_export === true || (request.interactive as Record<string, unknown> | undefined)?.allow_handoff === true) {
          const folder = await dialog.showOpenDialog({
            title: "Choose the permitted agent export folder",
            properties: ["openDirectory"],
          });
          if (folder.canceled || !folder.filePaths[0]) return null;
          exportRoot = folder.filePaths[0];
        }
        const picked = await dialog.showSaveDialog({
          title: "Create private MCP access bundle",
          defaultPath: "Loci agent access",
          buttonLabel: "Create access bundle",
        });
        if (picked.canceled || !picked.filePath) return null;
        if (this.requireProject() !== project) throw new Error("The active study changed.");
        const receipt = await this.control.request<PublishedAgentSetupReceipt>("research_agent_access", {
          project, request, destination: picked.filePath, export_root: exportRoot,
        }, 0);
        this.agentSetup = await bindAgentSetup(picked.filePath, project, request.client, receipt).catch(() => null);
        if (!receipt) return receipt;
        const { workspace_config_sha256: _configDigest, ...publicReceipt } = receipt;
        return publicReceipt;
      } finally { this.switching = false; }
    });
    const selectedAgentSetup = (policy: unknown, extra: unknown[]) => {
      if (extra.length) throw new Error("Choose an exact assistant grant.");
      const setup = this.agentSetup;
      if (!setup || setup.policy !== policy || setup.project !== this.project || this.switching || this.closing)
        throw new Error("This setup folder is no longer selected.");
      return setup;
    };
    const assertCurrentSetup = (setup: AgentSetupBinding) => {
      if (selectedAgentSetup(setup.policy, []) !== setup) throw new Error("The active assistant setup changed.");
    };
    const checkedAgentWorkspace = async (setup: AgentSetupBinding) => {
      assertCurrentSetup(setup);
      if (!setup.workspace) throw new Error("This setup has no assistant workspace.");
      const revocation = this.agentPolicyRevocation;
      const snapshot = await this.engineSnapshot(setup.project);
      const grant = snapshot.agent_sessions?.policies.find(item => item.policy_sha256 === setup.policy && item.project_id === setup.projectId);
      if (grant?.revoked !== false)
        throw new Error("This assistant grant is no longer available. Check access in Loci.");
      const directory = await checkAgentSetup(setup, true);
      if (this.agentPolicyRevocation !== revocation)
        throw new Error("This assistant grant is no longer available. Check access in Loci.");
      assertCurrentSetup(setup);
      return directory;
    };
    handle("reveal-agent-setup", async (policy, ...extra) => {
      const setup = selectedAgentSetup(policy, extra);
      const directory = await checkAgentSetup(setup, false);
      assertCurrentSetup(setup);
      shell.showItemInFolder(directory);
    });
    handle("copy-agent-launch", async (policy, ...extra) => {
      const setup = selectedAgentSetup(policy, extra);
      const directory = await checkedAgentWorkspace(setup);
      if (CONTROL_CHARACTER.test(directory)) throw new Error("Open the setup folder to connect this assistant.");
      const windows = process.platform === "win32";
      const quoted = shellLiteral(directory, windows);
      const command = setup.workspace?.client === "codex" ? `codex -C ${quoted}`
        : windows ? `Set-Location -LiteralPath ${quoted} -ErrorAction Stop; agy` : `cd -- ${quoted} && agy`;
      clipboard.writeText(command);
    });
    handle("copy-agent-workspace-path", async (policy, ...extra) => {
      const directory = await checkedAgentWorkspace(selectedAgentSetup(policy, extra));
      if (CONTROL_CHARACTER.test(directory)) throw new Error("Use Show setup folder to find this workspace.");
      clipboard.writeText(directory);
    });
    handle("can-open-agent-host", async (policy, ...extra) => {
      const setup = selectedAgentSetup(policy, extra);
      if (setup.workspace?.client !== "codex") return false;
      const bundle = await findCodexDesktop();
      if (!bundle) return false;
      await checkedAgentWorkspace(setup);
      return true;
    });
    handle("open-agent-host", async (policy, ...extra) => {
      const setup = selectedAgentSetup(policy, extra);
      if (setup.workspace?.client !== "codex") return false;
      if (this.agentHostOpening) throw new Error("This assistant workspace is already opening.");
      this.agentHostOpening = true;
      try {
        const bundle = await findCodexDesktop(true);
        if (!bundle) return false;
        const directory = await checkedAgentWorkspace(setup);
        await openCodexDesktop(bundle, directory);
        return true;
      } finally { this.agentHostOpening = false; }
    });
    handle("agent-session-control", async (value) => {
      const project = this.requireProject();
      if (!value || typeof value !== "object" || Array.isArray(value) ||
          JSON.stringify(value).length > 32 * 1024)
        throw new Error("Invalid agent session control request.");
      const request = structuredClone(value) as Record<string, unknown>;
      const validActions = new Set([
        "edit_task",
        "cancel_task",
        "approve_request",
        "deny_request",
        "set_permission_mode",
        "pause_session",
        "resume_session",
        "stop_job",
        "disconnect_session",
        "revoke_policy",
      ]);
      if (typeof request.action !== "string" || !validActions.has(request.action))
        throw new Error("Invalid agent session control action.");
      if (request.action === "revoke_policy" && request.policy_sha256 === this.agentSetup?.policy)
        this.agentPolicyRevocation += 1;
      return await this.control.request("research_agent_session_control", {
        project,
        request,
      }, 0);
    });
    handle("import", (kind) => this.addSources(kind));
    handle("install-nuclei-model", async (workingBytes, ...extra) => {
      if (extra.length) throw new Error("Choose a working-memory budget for the registered model.");
      return this.installNucleiModel(workingBytes);
    });
    handle("cancel-nuclei-model-install", async (...args) => {
      if (args.length) throw new Error("Cancel accepts no model or source override.");
      return this.cancelNucleiModelInstall();
    });
    handle("import-model", async (working_bytes, recovery_model_id) => {
      if (recovery_model_id !== undefined &&
          (typeof recovery_model_id !== "string" || !/^[a-f0-9]{32}$/.test(recovery_model_id)))
        throw new Error("Select the exact managed model to recover.");
      if (
        typeof working_bytes !== "number" ||
        !Number.isSafeInteger(working_bytes) ||
        working_bytes < 1024 ** 2 ||
        working_bytes > 8 * 1024 ** 3
      )
        throw new Error(
          "Choose a model working-memory budget between 1 MiB and 8 GiB.",
        );
      const project = this.requireProject();
      const picked = await dialog.showOpenDialog({
        title: "Import a local model package",
        properties: ["openDirectory"],
      });
      if (picked.canceled || !picked.filePaths[0]) return null;
      return this.control.request(
        "research_import_model",
        { project, path: picked.filePaths[0], working_bytes,
          ...(recovery_model_id ? { recovery_model_id } : {}) },
        0,
      );
    });
    handle("tissue-model-profiles", async (...args) => {
      if (args.length || this.closing) throw new Error("Invalid tissue model setup query.");
      return this.tissueModelProfiles();
    });
    handle("import-tissue-model", async (profileId, ...extra) => {
      if (extra.length) throw new Error("Tissue model setup accepts only a registered profile.");
      return this.importTissueModel(profileId);
    });
    handle("import-original-tissue-model", async (profileId, ...extra) => {
      if (extra.length) throw new Error("Tissue model setup accepts only a registered profile.");
      return this.importTissueModel(profileId, "archive");
    });
    handle("download-original-tissue-model", async (profileId, ...extra) => {
      if (extra.length) throw new Error("Tissue model setup accepts only a registered profile.");
      return this.importTissueModel(profileId, "download");
    });
    handle("tissue-model-import-status", async (profileId, ...extra) => {
      if (extra.length) throw new Error("Tissue model setup accepts only a registered profile.");
      return this.tissueImportPhase(profileId);
    });
    handle("cancel-tissue-model-import", async (profileId, ...extra) => {
      if (extra.length) throw new Error("Tissue model setup accepts only a registered profile.");
      return this.cancelTissueImport(profileId);
    });
    handle("execute", (operation, request, options) => this.execute(operation, request, options));
    for (const operation of ["method-import", "method-rights-review", "method-output-grant", "method-input-export"] as const) {
      handle(operation, async (value, ...extra) => {
        if (extra.length || (operation === "method-import" && value !== undefined))
          throw new Error("Use the native method controls with one exact input binding.");
        const request = operation === "method-import" ? null : operation === "method-rights-review" ?
          checkedMethodRights(value) : checkedMethodInput(value);
        const project = this.requireProject();
        if (this.running || this.switching) throw new Error("Finish the active study operation first.");
        const epoch = this.viewDocumentEpoch;
        const current = () => {
          if (this.project !== project || this.viewDocumentEpoch !== epoch)
            throw new Error("The controlled-method study changed during the native operation.");
        };
        this.switching = true;
        try {
          let output: unknown;
          if (operation === "method-import") {
            const picked = await dialog.showOpenDialog({ title: "Import a controlled method", properties: ["openFile"],
              filters: [{ name: "Loci controlled method package", extensions: ["json"] }] });
            if (picked.canceled || !picked.filePaths[0]) return null;
            current();
            output = await this.control.request("research_method_import", { project, path: picked.filePaths[0] }, 0);
          } else if (operation === "method-rights-review") {
            const review = checkedMethodRights(request);
            const picked = await dialog.showMessageBox({ type: "question",
              message: review.decision === "approved" ? "Approve rights for this exact method?" : "Revoke this method's execution rights?",
              detail: `Method ${review.method_id}\nManifest ${review.manifest_sha256}\nModule ${review.module_sha256}\nReviewer: ${review.reviewer}\n\nEvidence: ${review.evidence}\n\nThis records a rights decision. Scientific review remains separate.`,
              buttons: ["Cancel", review.decision === "approved" ? "Record approval" : "Revoke rights"], defaultId: 0, cancelId: 0 });
            if (picked.response !== 1) return null;
            current();
            output = await this.control.request("research_method_rights_review", { project, request: review }, 0);
          } else if (operation === "method-output-grant") {
            const picked = await dialog.showOpenDialog({ title: "Choose external method output", properties: ["openFile"],
              filters: [{ name: "Method output buffer", extensions: ["bin"] }] });
            if (picked.canceled || !picked.filePaths[0]) return null;
            current();
            output = await this.control.request("research_method_output_grant", { project, request, path: picked.filePaths[0] }, 0);
          } else {
            const picked = await dialog.showSaveDialog({ title: "Export exact method inputs", defaultPath: "Method inputs.zip",
              filters: [{ name: "Controlled method input package", extensions: ["zip"] }] });
            if (picked.canceled || !picked.filePath) return null;
            current();
            output = await this.control.request("research_method_input_export", { project, request, destination: picked.filePath }, 0);
          }
          current();
          return output;
        } finally { this.switching = false; }
      });
    }
    for (const [model, title, checkStatus] of [
      ["plantseg", "PlantSeg", checkedPlantSegStatus],
      ["tapenade", "Tapenade", checkedTapenadeStatus],
      ["spotiflow", "Spotiflow", checkedSpotiflowStatus],
    ] as const) {
      handle(model + "-status", async (...args) => {
        if ((model !== "spotiflow" && args.length) || this.closing) throw new Error(`Invalid ${title} setup query.`);
        const modelId = optionalSpotiflowId(args);
        return checkStatus(await this.control.request(`research_${model}_status`, checkpointParams(modelId), 0), modelId);
      });
      handle(model + "-setup", async (part, ...extra) => {
        if ((model !== "spotiflow" && extra.length) || (part !== "runtime" && part !== "weights"))
          throw new Error(`Choose a ${title} setup component.`);
        const modelId = optionalSpotiflowId(extra);
        const project = this.requireProject(), epoch = this.viewDocumentEpoch;
        if (
          this.closing ||
          this.running ||
          this.switching ||
          (model === "plantseg" && this.plantsegInstaller.isActive()) ||
          (model === "tapenade" && (this.stardistInstaller.isActive() || Boolean(this.stardist2dInstall))) ||
          (model === "spotiflow" && this.spotiflowInstaller.isActive())
        ) throw new Error("Finish the active study operation first.");
        this.switching = true;
        const current = () => {
          if (this.closing || this.project !== project || this.viewDocumentEpoch !== epoch) throw new Error(`The active study changed during ${title} setup.`);
        };
        try {
          const picked = await dialog.showOpenDialog(part === "runtime" ?
            { title: `Choose ${title} CPU environment`, properties: ["openDirectory"] } :
            { title: model === "plantseg" ? "Choose PlantSeg checkpoint" : `Choose ${title} model archive`, properties: ["openFile"], filters: [{ name: model === "plantseg" ? "PlantSeg checkpoint" : `${title} checkpoint ZIP`, extensions: [model === "plantseg" ? "pytorch" : "zip"] }] });
          if (picked.canceled || !picked.filePaths[0]) return null;
          current();
          const params = { path: picked.filePaths[0], ...(part === "weights" ? checkpointParams(modelId) : {}) };
          const result = await this.control.request(`research_${model}_${part === "runtime" ? "register" : "install"}`, params, 0);
          current();
          if (part === "runtime" && modelId !== undefined) {
            // Shared runtime registration returns the original detector's status.
            checkedSpotiflowStatus(result);
            const selected = await this.control.request("research_spotiflow_status", checkpointParams(modelId), 0);
            current();
            return checkedSpotiflowStatus(selected, modelId);
          }
          return checkStatus(result, modelId);
        } finally { this.switching = false; }
      });
    }
    handle("stardist2d-status", async (...args) => {
      if (this.closing) throw new Error("Loci is closing.");
      return this.starDist2DStatus(optionalStarDist2DId(args));
    });
    handle("stardist2d-download-cancel", async (...args) => {
      if (args.length) throw new Error("Invalid StarDist 2D download cancellation.");
      return this.stardist2dDownloads.cancel();
    });
    handle("stardist2d-setup", async (part, ...extra) => {
      const modelId = optionalStarDist2DId(extra);
      if (part !== "runtime" && part !== "weights" && part !== "download") {
        throw new Error("Choose a StarDist 2D setup component.");
      }
      if (this.closing || this.running || this.switching || this.stardist2dInstall || this.stardistInstaller.isActive()) {
        throw new Error("Finish the active study operation first.");
      }
      if (part === "download") {
        const pending = this.stardist2dDownloads.install(modelId);
        this.stardist2dInstall = pending;
        try {
          const result = await pending;
          if (this.closing || this.stardist2dInstall !== pending) throw new Error("The StarDist 2D setup is no longer active.");
          return result;
        } finally {
          if (this.stardist2dInstall === pending) this.stardist2dInstall = null;
        }
      }
      const project = this.requireProject(), epoch = this.viewDocumentEpoch;
      const current = () => {
        if (this.closing || this.project !== project || this.viewDocumentEpoch !== epoch) {
          throw new Error("The active study changed during StarDist 2D setup.");
        }
      };
      this.switching = true;
      try {
        const picked = await dialog.showOpenDialog(
          part === "runtime"
            ? { title: "Choose StarDist CPU environment", properties: ["openDirectory"] }
            : {
                title: "Choose StarDist 2D model archive",
                properties: ["openFile"],
                filters: [{ name: "StarDist 2D checkpoint ZIP", extensions: ["zip"] }],
              },
        );
        if (picked.canceled || !picked.filePaths[0]) return null;
        current();
        const result = await this.control.request(
          part === "runtime" ? "research_stardist2d_register" : "research_stardist2d_install",
          { path: picked.filePaths[0], ...(part === "runtime" ? {} : checkpointParams(modelId)) },
          0,
        );
        current();
        if (part === "weights") return checkedStarDist2DWorkerStatus(result, modelId);
        // Shared runtime registration always replies with the original model's status.
        const runtime = checkedStarDist2DWorkerStatus(result);
        if (modelId === undefined) return runtime;
        const selected = await this.starDist2DStatus(modelId);
        current();
        return selected;
      } finally {
        this.switching = false;
      }
    });
    for (const [id, name, downloads, checkStatus, fileTitle, extension, pathField, cancelChannel] of [
      ["care-planaria", "CARE", this.careDownload, checkedCarePlanariaStatus,
        "Choose CARE Planaria checkpoint", "zip", "archive_path", "care-planaria-cancel-download"],
      ["organoid-positions", "OrganoidTracker", this.organoidPositionsDownload, checkOrganoidPositionsSetup,
        "Choose the OrganoidTracker v3 archive or checkpoint", ["zip", "keras"], "path", "organoid-positions-cancel-download"],
      ["livecell", "LIVECell", this.livecellDownload, (value: unknown) => checkedNativeZooStatus("livecell", value),
        "Choose LIVECell checkpoint", "pt", "path", "livecell-cancel-download"],
      ["embryo", "Mouse embryo", this.embryoDownload, (value: unknown) => checkedNativeZooStatus("embryo", value),
        "Choose mouse embryo checkpoint", "pytorch", "checkpoint_path", "embryo-cancel-download"],
      ["instanseg", "InstanSeg", this.instansegDownloads, checkedInstanSegStatus,
        "Choose InstanSeg fluorescence model archive", "zip", "path", "instanseg-download-cancel"],
    ] as const) {
      const rpcId = id.replaceAll("-", "_");
      handle(`${id}-status`, async (...args) => {
        if (args.length || this.closing) throw new Error("Invalid model setup query.");
        return checkStatus(await this.control.request(`research_${rpcId}_status`, {}, 0));
      });
      handle(cancelChannel, async (...args) => {
        if (args.length) throw new Error("Invalid model download cancellation.");
        return downloads.cancel();
      });
      handle(`${id}-setup`, async (mode, ...extra) => {
        if (extra.length || (mode !== "download" && mode !== "weights")) throw new Error("Choose a model setup method.");
        if (this.closing || this.switching || this.running || this.checkpointSetup) throw new Error("Finish the active study operation first.");
        if (mode === "download") return this.installProfileCheckpoint(downloads.install(), () => downloads.cancel());
        const project = this.requireProject(), epoch = this.viewDocumentEpoch;
        const checkStudy = () => {
          if (this.closing || this.project !== project || this.viewDocumentEpoch !== epoch) {
            throw new Error(`The active study changed during ${name} setup.`);
          }
        };
        this.switching = true;
        try {
          const choice = await dialog.showOpenDialog({
            title: fileTitle, properties: ["openFile"],
            filters: [{ name: `${name} checkpoint`, extensions: typeof extension === "string" ? [extension] : [...extension] }],
          });
          if (choice.canceled || !choice.filePaths[0]) return null;
          checkStudy();
          const result = await this.control.request(`research_${rpcId}_install`, { [pathField]: choice.filePaths[0] }, 0);
          checkStudy();
          return checkStatus(result);
        } finally { this.switching = false; }
      });
    }
    const stackModel = (args: unknown[]) => {
      if (args.length !== 1 || this.closing) throw new Error("Invalid stack model request.");
      return requireSpotiflow3D(args[0]);
    };
    let stackDownload: { id: Spotiflow3DId; cancel: () => boolean } | null = null;
    handle("spotiflow3d-status", async (...args) => {
      const id = stackModel(args);
      return checkedSpotiflow3DStatus(id, await this.control.request("research_spotiflow3d_status", { model_id: id }, 0));
    });
    handle("spotiflow3d-cancel-download", async (...args) => {
      const id = stackModel(args);
      return stackDownload?.id === id ? stackDownload.cancel() : false;
    });
    handle("spotiflow3d-install", async (...args) => {
      const id = stackModel(args);
      if (this.switching || this.running || this.checkpointSetup || stackDownload) {
        throw new Error("Finish the active study operation first.");
      }
      const { url, sha256, sizeBytes, label } = SPOTIFLOW_3D[id];
      const download = new CheckpointDownload(
        "Spotiflow " + label, { id, url, sha256, sizeBytes, redirectOrigins: ["https://release-assets.githubusercontent.com"] },
        () => fs.realpath(app.getPath("userData")),
        async file => checkedSpotiflow3DStatus(id, await this.control.request("research_spotiflow3d_install", {
          model_id: id, checkpoint_path: file,
        }, 0)),
      );
      stackDownload = { id, cancel: () => download.cancel() };
      try {
        return await this.installProfileCheckpoint(download.install(), stackDownload.cancel);
      } finally { stackDownload = null; }
    });
    const specialistArg = (args: unknown[]) => {
      if (args.length !== 1 || this.closing) throw new Error("Invalid model request.");
      return requireSpecialist(args[0]);
    };
    let specialistDownload: { id: SpecialistId; cancel: () => boolean } | null = null;
    handle("specialist-status", async (...args) => {
      const id = specialistArg(args);
      return specialistStatus(id, await this.control.request("research_specialist_status", { model_id: id }, 0));
    });
    handle("specialist-cancel-download", async (...args) => {
      const id = specialistArg(args);
      return specialistDownload?.id === id ? specialistDownload.cancel() : false;
    });
    handle("specialist-setup", async (...args) => {
      const id = specialistArg(args);
      if (this.switching || this.running || this.checkpointSetup || specialistDownload) {
        throw new Error("Finish the active study operation first.");
      }
      const m = specialist(id);
      const downloads = new CheckpointDownload(
        m.name, specialistDownloadArtifact(id),
        () => fs.realpath(app.getPath("userData")),
        async file => specialistStatus(id, await this.control.request("research_specialist_install", {
          model_id: id, checkpoint_path: file,
        }, 0)),
      );
      specialistDownload = { id, cancel: () => downloads.cancel() };
      try {
        return await this.installProfileCheckpoint(downloads.install(), specialistDownload.cancel);
      } finally { specialistDownload = null; }
    });
    const microsamModelArg = (args: unknown[], message: string): MicrosamId => {
      if (args.length === 0) return MICROSAM_ID;
      if (args.length === 1 && isMicrosamId(args[0])) return args[0];
      throw new Error(message);
    };
    handle("microsam-status", async (...args) => {
      const modelId = microsamModelArg(args, "Invalid µSAM setup query.");
      if (this.closing) throw new Error("Loci is closing.");
      const params = modelId === MICROSAM_ID ? {} : { model_id: modelId };
      return checkedMicrosamStatus(await this.control.request("research_microsam_status", params, 0), modelId);
    });
    handle("microsam-cancel-download", async (...args) => {
      const modelId = microsamModelArg(args, "Invalid µSAM download cancellation.");
      return this.checkpointSetup?.microsamId === modelId ? this.checkpointSetup.cancel() : false;
    });
    handle("microsam-setup", async (mode, ...rest) => {
      if ((mode !== "download" && mode !== "weights") || rest.length > 1 || (rest.length === 1 && !isMicrosamId(rest[0]))) {
        throw new Error("Choose a supported µSAM setup method and model.");
      }
      const modelId: MicrosamId = rest.length === 1 ? (rest[0] as MicrosamId) : MICROSAM_ID;
      if (this.closing || this.switching || this.running || this.checkpointSetup) {
        throw new Error("Finish the active study operation first.");
      }
      if (mode === "download") {
        const downloads = this.microsamDownload(modelId);
        return this.installProfileCheckpoint(downloads.install(), () => downloads.cancel(), modelId);
      }
      const project = this.requireProject(), epoch = this.viewDocumentEpoch;
      const checkStudy = () => {
        if (this.closing || this.project !== project || this.viewDocumentEpoch !== epoch) {
          throw new Error("The active study changed during µSAM setup.");
        }
      };
      this.switching = true;
      try {
        const choice = await dialog.showOpenDialog({
          title: modelId === MICROSAM_ID ? "Choose µSAM checkpoint" : `Choose µSAM ${microsamIsEM(modelId) ? "EM " : ""}${MICROSAM_VARIANTS[modelId].name} checkpoint`,
          properties: ["openFile"],
          filters: [{ name: "µSAM checkpoint", extensions: ["pt"] }],
        });
        if (choice.canceled || !choice.filePaths[0]) return null;
        checkStudy();
        const params = modelId === MICROSAM_ID
          ? { checkpoint_path: choice.filePaths[0] }
          : { checkpoint_path: choice.filePaths[0], model_id: modelId };
        const result = await this.control.request("research_microsam_install", params, 0);
        checkStudy();
        return checkedMicrosamStatus(result, modelId);
      } finally { this.switching = false; }
    });
    handle("labels-import-preview", async (binding, ...extra) => {
      if (extra.length) throw new Error("Invalid label-import binding or memory budget.");
      const project = this.requireProject();
      if (this.running || this.switching) throw new Error("Finish the active study operation first.");
      const input = checkedLabelsBinding(binding, { allowHandoff: true });
      const { handoff_id, use_handoff_manifest, ...baseBinding } = input;
      // Reserve the captured document before awaiting the native picker or engine.
      this.switching = true;
      const epoch = this.viewDocumentEpoch;
      try {
        let manifestPath: string | undefined;
        if (use_handoff_manifest) {
          const pickedManifest = await dialog.showOpenDialog({
            title: "Select μSAM handoff manifest.json",
            properties: ["openFile"],
            filters: [{ name: "μSAM handoff manifest", extensions: ["json"] }],
          });
          if (pickedManifest.canceled || !pickedManifest.filePaths[0]) return null;
          if (this.project !== project || this.viewDocumentEpoch !== epoch)
            throw new Error("The label-import study changed while choosing the manifest.");
          manifestPath = pickedManifest.filePaths[0];
        }
        const picked = await dialog.showOpenDialog({
          title: input.selection.z_stop === undefined ? "Import labels on this plane" : "Import labels on this volume",
          properties: ["openFile"],
          filters: [{ name: "Integer label TIFF", extensions: ["tif", "tiff"] }],
        });
        if (picked.canceled || !picked.filePaths[0]) return null;
        if (this.project !== project || this.viewDocumentEpoch !== epoch)
          throw new Error("The label-import study changed while choosing the file.");
        const output = await this.control.request("research_labels_import_grant", {
          project,
          path: picked.filePaths[0],
          ...baseBinding,
          ...(handoff_id ? { handoff_id } : {}),
          ...(manifestPath ? { handoff_manifest_path: manifestPath } : {}),
        }, 0);
        if (this.project !== project || this.viewDocumentEpoch !== epoch)
          throw new Error("The label-import study changed while checking the file.");
        return output;
      } finally {
        this.switching = false;
      }
    });
    handle("plan-study-image", async (binding, ...extra) => {
      if (extra.length) throw new Error("Invalid conversion request.");
      const project = this.requireProject();
      if (this.switching) throw new Error("Finish the active study operation first.");
      const input = checkedImageConversion(binding, true);
      const epoch = this.viewDocumentEpoch;
      const output = await this.control.request("research_image_conversion_plan", { ...input, project });
      if (this.project !== project || this.viewDocumentEpoch !== epoch)
        throw new Error("The study changed while preparing this conversion.");
      return checkedImageConversionPlan(output, input);
    });
    handle("convert-study-image", async (binding, ...extra) => {
      if (extra.length) throw new Error("Invalid conversion request.");
      const project = this.requireProject();
      if (this.running || this.switching) throw new Error("Finish the active study operation first.");
      const input = checkedImageConversion(binding);
      const epoch = this.viewDocumentEpoch;
      const current = () => {
        if (this.project !== project || this.viewDocumentEpoch !== epoch)
          throw new Error("The active study changed during image conversion.");
      };
      this.switching = true;
      try {
        const picked = await dialog.showSaveDialog({
          title: "Save converted image", defaultPath: "Converted image", buttonLabel: "Convert",
        });
        if (picked.canceled || !picked.filePath) return null;
        current();
        const output = await this.control.request("research_image_convert", {
          ...input, project, destination: picked.filePath,
        }, 0);
        current();
        return checkedImageConversionReceipt(output, input.format);
      } finally {
        this.switching = false;
      }
    });
    handle("usam-handoff-export", async (binding, ...extra) => {
      if (extra.length) throw new Error("Invalid label-import binding or memory budget.");
      const project = this.requireProject();
      if (this.running || this.switching) throw new Error("Finish the active study operation first.");
      const input = checkedLabelsBinding(binding, { allowHandoff: false });
      this.switching = true;
      const epoch = this.viewDocumentEpoch;
      try {
        const picked = await dialog.showSaveDialog({
          title: input.selection.z_stop === undefined ? "Export native TIFF for μSAM" : "Export native ZYX TIFF for μSAM",
          defaultPath: input.selection.z_stop === undefined ? "Loci-uSAM-plane" : "Loci-uSAM-volume",
          buttonLabel: "Export handoff",
        });
        if (picked.canceled || !picked.filePath) return null;
        if (this.project !== project || this.viewDocumentEpoch !== epoch)
          throw new Error("The active study changed before exporting the μSAM handoff.");
        const output = await this.control.request("research_usam_handoff_export", {
          project,
          destination: picked.filePath,
          ...input,
        }, 0);
        if (this.project !== project || this.viewDocumentEpoch !== epoch)
          throw new Error("The active study changed while exporting the μSAM handoff.");
        return checkedUsamHandoffReceipt(output, input.source_id, input.source_sha256, input.selection);
      } finally {
        this.switching = false;
      }
    });
    handle("usam-handoffs", async (...extra) => {
      if (extra.length) throw new Error("Invalid μSAM handoff query.");
      const project = this.requireProject();
      if (this.switching) throw new Error("Wait for the active study operation to finish.");
      const epoch = this.viewDocumentEpoch;
      const output = await this.control.request("research_usam_handoffs", { project }, 0);
      if (this.project !== project || this.viewDocumentEpoch !== epoch)
        throw new Error("The active study changed while reading μSAM handoffs.");
      return checkedUsamHandoffRecords(output);
    });
    handle("batch-submit", (tasks) => this.submitBatch(tasks));
    handle("batch-run", (batchId, jobId) => this.runBatchJob(batchId, jobId));
    handle("batch-resume", (batchId) => this.prepareExistingBatch(batchId, "resume"));
    handle("batch-retry", (batchId) => this.prepareExistingBatch(batchId, "retry"));
    handle("batch-export", (bindings, options) => this.exportReviewedBatch(bindings, options));
    handle("review-package-export", (bindings, options) => this.exportReviewPackage(bindings, options));
    handle("data-export-plan", (request, key) => this.planDataExport(request, key));
    handle("data-export-package", (planJson, key) => this.exportDataPackage(planJson, key));
    handle("data-export-cancel", (key) => this.cancelDataExport(key));
    handle("cell-table-export-plan", (id, key) => this.planReportExport("intensity", id, key, "observation_table"));
    handle("cell-table-export-package", (id, hash, key) => this.exportSavedReport("intensity", id, hash, key, "observation_table"));
    handle("intensity-export-plan", (reportId, key) => this.planIntensityExport(reportId, key));
    handle("intensity-export-package", (reportId, planHash, key) => this.exportIntensityReport(reportId, planHash, key));
    handle("spatial-density-export-plan", (reportId, key) => this.planSpatialDensityExport(reportId, key));
    handle("spatial-density-export-package", (reportId, planHash, key) => this.exportSpatialDensityReport(reportId, planHash, key));
    handle("wound-closure-export-plan", (reportId, key) => this.planWoundClosureExport(reportId, key));
    handle("wound-closure-export-package", (reportId, planHash, key) => this.exportWoundClosureReport(reportId, planHash, key));
    handle("cancel", (id) => this.cancel(id));
    handle("review", (result_id, revision_hash, disposition) =>
      this.control.request("research_review", {
        project: this.requireProject(),
        result_id,
        revision_hash,
        disposition,
      }),
    );
    handle("import-large-result", async (source_id) => {
      const project = this.requireProject();
      if (this.running || this.switching) {
        throw new Error("Finish the active study operation first.");
      }
      this.switching = true;
      try {
        const picked = await dialog.showOpenDialog({
          title: "Choose exported large result bundle directory",
          properties: ["openDirectory"],
        });
        if (picked.canceled || !picked.filePaths || picked.filePaths.length === 0) {
          return null;
        }
        const grant = await this.control.request<{
          grant_id: string;
          source_id: string;
          source_sha256: string;
          manifest_sha256: string;
          bundle_name: string;
        }>(
          "research_large_exchange_grant",
          {
            project,
            source_id,
            directory: picked.filePaths[0],
          },
          0,
        );
        this.running = { id: "submitting", project };
        this.switching = false;
        try {
          const job = await this.control.request<{ id: string }>(
            "research_submit",
            {
              project,
              request: {
                source_id,
                grant_id: grant.grant_id,
                manifest_sha256: grant.manifest_sha256,
              },
              request_key: randomUUID(),
              operation: "large_result_adopt",
            },
          );
          this.running.id = job.id;
          const outcome = await this.worker.request<{
            result: ResearchResult;
            measurements: Array<Record<string, unknown>>;
          }>(
            "research_run",
            { project, job_id: job.id },
            0,
          );
          const snapshot = await this.engineSnapshot(project);
          return {
            snapshot,
            result: outcome.result,
            measurements: outcome.measurements,
          };
        } finally {
          this.running = null;
        }
      } finally {
        this.switching = false;
      }
    });
    handle("export-working-layers", async (result_id, revision_hash, ...extra) => {
      const project = this.requireProject();
      if (extra.length || typeof result_id !== "string" || !/^[a-f0-9]{32}$/u.test(result_id) ||
          typeof revision_hash !== "string" || !/^[a-f0-9]{64}$/u.test(revision_hash))
        throw new Error("Select an exact saved image result.");
      if (this.running || this.switching) throw new Error("Finish the active study operation first.");
      this.reserveReport(project);
      try {
        const picked = await dialog.showSaveDialog({
          title: "Export OME-TIFF layers to a new folder",
          defaultPath: "Loci image layers",
          buttonLabel: "Export layers",
        });
        if (picked.canceled || !picked.filePath) return null;
        if (this.requireProject() !== project) throw new Error("The active study changed.");
        const receipt = await this.control.request<{
          result_id: string; revision_hash: string; manifest_sha256: string; files: { name: string }[];
        }>("research_export_working_layers", { project, result_id, revision_hash, destination: picked.filePath }, 0);
        const layers = Array.isArray(receipt.files) && receipt.files.length <= 32
          ? receipt.files.filter(f => typeof f?.name === "string" && /^[a-z][a-z0-9_]*\.ome\.tif$/u.test(f.name))
          : [];
        if (receipt.result_id !== result_id || receipt.revision_hash !== revision_hash ||
            !/^[a-f0-9]{64}$/u.test(receipt.manifest_sha256) || layers.length < 2 ||
            new Set(layers.map(f => f.name)).size !== layers.length ||
            layers.filter(f => f.name === "raw.ome.tif" || f.name === "rgb.ome.tif").length !== 1)
          throw new Error("The engine returned an invalid layer export receipt.");
        return { layerCount: layers.length, manifestSha256: receipt.manifest_sha256 };
      } finally { this.switching = false; }
    });
    handle("export", async (result_id, revision_hash, workflow_run_id) => {
      const project = this.requireProject();
      if (workflow_run_id !== undefined &&
          (typeof workflow_run_id !== "string" || !/^[a-f0-9]{32}$/u.test(workflow_run_id))) {
        throw new Error("Choose an exact saved workflow run to export.");
      }
      if (this.running || this.switching) {
        throw new Error("Finish the active study operation first.");
      }
      this.switching = true;
      try {
        const snapshot = await this.engineSnapshot(project);
        const res = snapshot.results?.find((r) => r.id === result_id);
        if (workflow_run_id !== undefined && res?.schema === "loci.research-result/v2") {
          throw new Error("This workflow version exports ordinary quantitative results only.");
        }
        if (res?.schema === "loci.research-result/v2") {
          const picked = await dialog.showSaveDialog({
            title: "Export reviewed result bundle",
            defaultPath: "Loci result",
            buttonLabel: "Export bundle",
          });
          if (picked.canceled || !picked.filePath) return null;
          const grant = await this.control.request<{
            grant_id: string;
            result_id: string;
            revision_hash: string;
            export_name: string;
          }>(
            "research_large_export_grant",
            {
              project,
              result_id,
              revision_hash,
              destination: picked.filePath,
            },
            0,
          );
          this.running = { id: "submitting", project };
          this.switching = false;
          try {
            const job = await this.control.request<{ id: string }>(
              "research_submit",
              {
                project,
                request: {
                  result_id,
                  revision_hash,
                  grant_id: grant.grant_id,
                },
                request_key: randomUUID(),
                operation: "large_result_export",
              },
            );
            this.running.id = job.id;
            const receipt = await this.worker.request<Record<string, unknown>>(
              "research_run",
              { project, job_id: job.id },
              0,
            );
            return {
              ...receipt,
              destination: undefined,
              output_directory: undefined,
              name: grant.export_name,
            };
          } finally {
            this.running = null;
          }
        }
        const picked = await dialog.showSaveDialog({
          title: "Export reviewed result bundle",
          defaultPath: "Loci result",
          buttonLabel: "Export bundle",
        });
        if (picked.canceled || !picked.filePath) return null;
        const receipt = await this.control.request<Record<string, unknown>>(
          workflow_run_id === undefined ? "research_export" : "research_workflow_export",
          {
            project,
            result_id,
            revision_hash,
            destination: picked.filePath,
            ...(workflow_run_id === undefined ? {} : { run_id: workflow_run_id }),
          },
          0,
        );
        // Full output locators stay in main; the renderer receives a basename receipt.
        return {
          ...receipt,
          destination: undefined,
          output_directory: undefined,
          name: path.basename(picked.filePath),
        };
      } finally {
        this.switching = false;
      }
    });
  }

  async dispose(): Promise<void> {
    this.closing = true;
    this.trainingDisplayRequestSeq += 1;
    this.trainingDisplay = null;
    const spotiflowShutdown = this.spotiflowInstaller.dispose();
    const plantsegShutdown = this.plantsegInstaller.dispose();
    const windowsCudaShutdown = this.windowsCudaInstaller.dispose();
    const stardistShutdown = this.stardistInstaller.dispose();
    this.cytassistImport?.cancel();
    this.cancelCytAssistReads();
    this.resultSearch.reset();
    this.volumePreview?.stop();
    this.viewerQueue.cancelPending(new Error("Loci is closing."));
    if (this.dynacellInstall) {
      this.dynacell.cancel();
      await this.dynacellInstall.catch(() => undefined);
    }
    if (this.stardist2dInstall) {
      this.stardist2dDownloads.cancel();
      await this.stardist2dInstall.catch(() => undefined);
    }
    if (this.checkpointSetup) {
      this.checkpointSetup.cancel();
      await this.checkpointSetup.finished.catch(() => undefined);
    }
    if (this.mindgrabInstall) {
      this.mindgrab.cancel();
      await this.mindgrabInstall.catch(() => undefined);
    }
    if (this.mindGrabRun) await this.mindGrabRun.catch(() => undefined);
    if (this.virtualStainRun) await this.virtualStainRun.catch(() => undefined);
    // The import may have been posted behind a read. Drain it explicitly rather
    // than relying on the worker's protection for its head-of-queue write.
    await this.viewerImport?.catch(() => undefined);
    if (this.nucleiInstall) {
      this.cancelNucleiModelInstall();
      await this.nucleiInstall.finished.catch(() => undefined);
    }
    const setup = this.tissueSetup;
    if (setup) {
      if (setup.phase !== "importing") this.cancelTissueImport(setup.profileId);
      await setup.finished;
    }
    const active = this.dataExportActive;
    if (active) {
      await this.cancelDataExport(active.key);
      // research_run also serves interruptible analyses. Drain this export here,
      // before disposing its worker/control, including picker/submission races.
      await active.finished;
    } else if (this.running && this.running.id !== "submitting") {
      await this.cancel(this.running.id);
    }
    await Promise.all([spotiflowShutdown, stardistShutdown, plantsegShutdown, windowsCudaShutdown]);
    await this.annotationDrafts.drain();
    this.releaseSectionWorker();
    await Promise.all([this.worker.dispose(), this.control.dispose(), this.viewer.dispose(), this.compute.dispose(),
      ...Array.from(this.drainingSections, worker => worker.dispose())]);
  }

  forceDispose(): void {
    this.closing = true;
    this.trainingDisplayRequestSeq += 1;
    this.trainingDisplay = null;
    this.mindgrab.cancel();
    this.spotiflowInstaller.forceDispose();
    this.stardistInstaller.forceDispose();
    this.plantsegInstaller.forceDispose();
    this.windowsCudaInstaller.forceDispose();
    this.cytassistImport?.cancel();
    this.cancelCytAssistReads();
    this.resultSearch.reset();
    this.dynacell.cancel();
    this.stardist2dDownloads.cancel();
    this.checkpointSetup?.cancel();
    this.cancelNucleiModelInstall();
    this.organoidPositionsPreview = null;
    if (this.tissueSetup) this.cancelTissueImport(this.tissueSetup.profileId);
    this.volumePreview?.stop();
    this.viewerQueue.cancelPending(new Error("Loci is closing."));
    this.worker.forceDispose();
    this.control.forceDispose();
    this.viewer.forceDispose();
    this.compute.forceDispose();
    this.sectionWorker?.forceDispose();
    for (const worker of this.drainingSections) worker.forceDispose();
  }
}
