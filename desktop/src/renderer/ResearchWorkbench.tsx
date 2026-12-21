import { useWorkbenchPanels } from "./use-workbench-panels";
import type { TrainingEntry } from "./training/TrainingWorkspace";
import type { VolumePreviewJobs } from "./VolumeModelPreview";
import type { SegmentationPreviewJobs } from "./SegmentationPreview";
import { NativeZooPanel } from "./NativeZooPanel";
import { nativeZooModels, readNativeZooJob } from "../shared/native-zoo";
import { MicrosamPanel } from "./MicrosamPanel";
import { CarePlanariaWorkflow, IntensityResultControls, checkIntensityPlane } from "./CarePlanariaControls";
import { checkedCarePlanariaPreview, checkedCarePlanariaRun, type CareLayerField } from "../shared/care-planaria";
import { isMicrosamId, MICROSAM_ID, MICROSAM_VARIANTS, type MicrosamId, checkedMicrosamResult, microsamPlane, microsamBoxFromRegion, microsamRegionFromBox, validMicrosamBox, type MicrosamBox } from "../shared/microsam";
import { InstanSegPanel } from "./InstanSegPanel";
import { checkedInstanSegPair } from "../shared/instanseg";
import { PlantSegPanel } from "./PlantSegPanel";
import { checkedPlantSegResult, checkedPlantSegRun, plantSegTarget } from "../shared/plantseg";
import { TapenadePanel } from "./TapenadePanel";
import { checkedTapenadeResult, tapenadeTarget } from "../shared/tapenade";
import { StarDist2DPanel } from "./StarDist2DPanel";
import {
  isStarDist2DId, STARDIST2D_DEFAULT_ID, type StarDist2DId,
  checkedStarDist2DPreview,
  checkedStarDist2DResult,
  stardist2DTarget,
} from "../shared/stardist2d";
import { SpotiflowPanel } from "./SpotiflowPanel";
import { isSpotiflowId, SPOTIFLOW_DEFAULT_ID, sameSpotPlane, spotPlane, spotiflowInputIssue, type SpotiflowId, type SpotiflowPreview, type SpotPlane, type SpotPointOverlay } from "../shared/spotiflow";
import { ResearchControlledMethodsPanel, ControlledMethodSummary } from "./ResearchControlledMethodsPanel";
import {
  ResearchAnnotationEvaluationPanel,
  AnnotationAgreementSummary,
  resolveAgreementParents,
  validateAgreementLocateResponse,
  type AgreementDifferenceRole,
  type AgreementDifferenceTarget,
  type AgreementLocateRequest,
} from "./ResearchAnnotationEvaluationPanel";
import { StudyWorkspace, type StudySection } from "./StudyWorkspace";
import { StudyStoragePanel } from "./StudyStoragePanel";
import { ResearchWorkflowGraphPanel } from "./ResearchWorkflowGraphPanel";
import { SpatialDensityPanel } from "./SpatialDensityPanel";
import { WoundClosureTool } from "./WoundClosureTool";
import { ResearchMorphometricsPanel } from "./ResearchMorphometricsPanel";
import { TissueModelPanel } from "./TissueModelPanel";
import { modelBindings, modelOverrideUnits, modelScaleIssue, scaleText, sourceModelScale } from "./model-package-bindings";
import { ResearchCytAssistPanel, type CytAssistCanvasClickEvent } from "./ResearchCytAssistPanel";
import type { ViewportSpotItem, ViewportSpotOverlay } from "./cytassist-overlay";
import { ExperimentIntensityPanel } from "./ExperimentIntensityPanel";
import { StudyCellsPanel, type ActiveImageObjectRef, type CellFindRequest } from "./StudyCellsPanel";
import { SampleSheetPanel } from "./SampleSheetPanel";
import {
  isObservationResultCandidate,
  resolveObservationNavigationTarget,
  type ObservationFindTarget,
  type ObservationRow,
  type ObservationTablePage,
} from "../shared/observation-contracts";
import { resolveReturnedResult, resolveStudyResult, resolveStudySource } from "./study-sample-navigation";
import { ScientificDataExportPanel, type ScientificDataExportDraft, type ScientificDataExportDraftControl } from "./ScientificDataExportPanel";
import { GroupCentroidOverlay } from "./GroupCentroidOverlay";
import type { PopulationHighlight } from "./PopulationGroups";
import { CompactChannelControls } from "./CompactChannelControls";
import { GuidedExplorationPanel } from "./GuidedExplorationPanel";
import { DetachablePanelHandle } from "./DetachablePanelHandle";
import type { ImageWindowPlacement, ImageWindowPresentation } from "../shared/image-window-api";
import { RecipeResourcePanel } from "./RecipeResourcePanel";
import { PreprocessingPanel, PreprocessingScopeControl } from "./PreprocessingPanel";
import { usePreprocessingEditor } from "./use-preprocessing-editor";
import { punctaDistanceUnit, UNVERIFIED_DISTANCE_UNIT } from "./puncta-distance-unit";
import type { PreprocessInspectorEdit, PreprocessInspectorSnapshot } from "../shared/preprocess-inspector-api";
import { ResearchLabelsImportPanel, atlasLabelTarget } from "./ResearchLabelsImportPanel";
import { ResearchCorrectionEffectPanel, type CorrectionEffectSeed } from "./ResearchCorrectionEffectPanel";
import { SegmentationInputControl } from "./SegmentationInputControl";
import { selectionKey as transmittedPlaneKey } from "./TransmittedLightPreview";
import { TransmittedLightPanel } from "./TransmittedLightPanel";
import { ResearchAdaptivePanel, type ResearchAdaptiveBatchConfiguration } from "./ResearchAdaptivePanel";
import { ResultHistoryPage } from "./ResultHistoryPage";
import { WorkspaceRecordActions } from "./WorkspaceRecordActions";
import { SourceTree } from "./SourceTree";
import { BatchSourcePicker } from "./BatchSourcePicker";
import { sourceDisplayPath, sourceLabelForId } from "./source-browser";
import {
  ArrowLeftToLine,
  ChartNoAxesColumn,
  Columns2,
  Layers3,
  ChevronDown,
  ChevronLeft,
  FolderOpen,
  LayoutGrid,
  PanelsTopLeft,
  Search as FindResults,
  MonitorUp,
  PanelLeft,
  PanelRight,
  Maximize2,
  Minimize2,
  ChevronRight,
  Layers,
  PictureInPicture2,
  ImagePlus,
  Lightbulb,
  Play,
  Plus,
  Save,
  Settings,
  SlidersHorizontal,
  Trash2,
  Box,
  Activity,
  X,
  LoaderCircle,
  Clock3,
  CheckCircle2,
  XCircle,
  Ban,
  Laptop,
} from "lucide-react";
import { Activity as ReactActivity, lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type SetStateAction } from "react";
import { flushSync } from "react-dom";
import { InspectorResizeHandle, loadInspectorWidth } from "./InspectorResizeHandle";
import { rawVolumeUnavailableReason } from "./raw-volume-eligibility";
import { VolumeOpeningPreview } from "./VolumeOpeningPreview";
import { useVolumeOpeningPreview, type VolumeOpeningDesktopApi, type VolumeOpeningTarget } from "./useVolumeOpeningPreview";
import type {
  ResearchDesktopApi,
  BatchChannelColorsResponse,
  ResearchBatchReceipt,
  ResearchBatchTask,
  ResearchJob,
  ResearchRecipe,
  ResearchResult,
  ResearchSampleData,
  ResearchSelection,
  ResearchSnapshot,
  ResearchSource,
  ResearchAgentTargetReference,
  ResearchWorkspaceChange,
  ManagedSessionState,
} from "../shared/research-contracts";
import { UpdateAvailable } from "./UpdateAvailable";
import "./ResearchWorkbench.css";
import "./ResearchPropertyGrid.css";
import { firstStudyDisplayChannels } from "./first-study-display";
import { initialSourceDisplay, rgbChannelsForPlane, type SourceDisplayDefaults } from "./initial-source-display";
import { ResultContextPanel } from "./ResultContextPanel";
import { ResearchReviewHistory, researcherReviewed, reviewLabel } from "./ResearchReviewHistory";
import { resultTitle } from "./result-title";
import { isContinuousVolume, resultParentRelation, resultSummary } from "./result-presentation";
import { LargeAnalysisPanel, LargeResultViewport, LargeResultInspector, isLargeResult } from "./LargeResultWorkspace";
import {
  ResearchCorrectionPanel,
  type CorrectionPreview,
  type Plane,
  type Point,
  type CorrectionObjectTarget,
} from "./ResearchCorrectionPanel";
import { ResearchRegistrationPanel } from "./ResearchRegistrationPanel";
import { ResearchPopulationExplorer } from "./ResearchPopulationExplorer";
import { populationDisplayUnit } from "./PopulationChart";
import { ResearchWorkflowPanel } from "./ResearchWorkflowPanel";
import { ResearchQuantificationPanel } from "./ResearchQuantificationPanel";
import { SpatialSummary } from "./ResearchSpatialPanel";
import { PerinuclearResultSummary } from "./ResearchPerinuclearPanel";
import { AgentImagePanel } from "./AgentImagePanel";
import { SourceDisplayFollower } from "./source-display-follower";
import type { SettingsWorkbench } from "./WorkspaceSettings";
import { ResearchAgentPanel } from "./ResearchAgentPanel";
import { AgentSessionIndicator } from "./AgentSessionIndicator";
import SystemUsageIndicator from "./SystemUsageIndicator";
import type { AgentWorkspaceNavigationRequest } from "../shared/agent-workspace-api";
import { AgentSnapshotFence, waitForAgentNavigation } from "./agent-workspace-host";
import { useAgentWorkspaceHost } from "./use-agent-workspace-host";
import { useAgentWorkflowTargets, type AgentWorkflowNavigation } from "./agent-workspace-workflows";
import { isModelPreview, modelApprovalTarget, requiresModelInspection } from "./agent-model-approval";
import { AgentPreviewComparison, matchesModelApproval, type SharedTaskPreview } from "./AgentPreviewComparison";
import { AgentResultTracker, useWorkspaceSnapshotPolling } from "./agent-session-refresh";
import { AgentSourceActivityTracker, agentResultTarget, agentSourceTarget, agentSourceView } from "./agent-navigation";
import { ResearchPortabilityPanel } from "./ResearchPortabilityPanel";
import { ImageConversionPanel } from "./ImageConversionPanel";
import { ResearchRemotePanel } from "./ResearchRemotePanel";
import { activeComputeRun, ResearchComputeControl, ResearchComputeJobs, useResearchCompute, type ResearchComputeController } from "./ResearchCompute";
import { ResearchSurfaceView } from "./ResearchSurfaceView";
import { OrganoidTrackerPanel } from "./OrganoidTrackerPanel";
import { OrganoidPositionsPanel } from "./OrganoidPositionsPanel";
import { ORGANOID_POSITIONS_OPERATION, type OrganoidPositionsPreview } from "../shared/organoid-positions";
import { ResearchTemporalPanel } from "./ResearchTemporalPanel";
import {
  clampNativeSelection,
  maxNativeViewPixels,
} from "./ResearchNativeViewport";
import { ResearchHistologyPanel } from "./ResearchHistologyPanel";
import { ImageViewport, type DisplaySamplingMode, type ImageAnnotation, type ImagePoint, type ViewerChannel } from "./ImageViewport";
import { resolveResultPlaneOverlay, resultPixelToSourcePoint, sourcePointToResultPixel } from "./result-plane-overlay";
import { SourceAnnotationPanel } from "./SourceAnnotationPanel";
import { useAnnotationDrafts } from "./annotation-draft";
import { subscribeWorkbenchCommands, type WorkbenchCommand } from "./workbench-commands";
import { ValidatedNumberInput, useNumericValidity } from "./ValidatedNumberInput";
import { WorkbenchFilename } from "./WorkbenchFilename";
import { ImageWelcome, WorkbenchTools, workbenchModifier, workbenchShortcutAvailable, recentRegistryError, type WorkbenchTab } from "./WorkbenchChrome";
import { imageTask } from "./workbench-discovery";
import { FirstStudyGuide } from "./FirstStudyGuide";
import { sourceRelinkKind } from "../shared/source-relink";
import { RawVolumeViewport, type RawVolumeResponse, type RawVolumeRefinementRequest, type RawVolumeOpeningRenderStatus } from "./RawVolumeViewport";
import { useVolumeLabelRead } from "./useVolumeLabelRead";
import { VolumeSceneBridge, VolumeSceneSupersededError } from "./volume-scene-bridge";
import type { VolumeSceneAdapter, VolumeViewDocument, VolumeViewState } from "./volume-scene-types";
import BrandMark from "./BrandMark";
import { SourceDisplayPanel, type SourceInterpretation } from "./SourceDisplayPanel";
import type { DisplayInspectorAction, DisplayInspectorSnapshot, DisplayInspectorTarget } from "../shared/display-inspector-api";
import { applyDisplayChannelEdit } from "./display-channel-edit";
import { useDisplayInspectorOwner } from "./use-display-inspector-owner";
import {
  trimStudyNavigatorSource,
  type StudyNavigatorAction,
  type StudyNavigatorSnapshot,
  type StudyNavigatorTarget,
} from "../shared/study-navigator-api";
import { useStudyNavigatorOwner } from "./use-study-navigator-owner";
import { SourceExportPanel } from "./SourceExportPanel";
import { SourceViewStore, type SavedSourceView } from "./source-view-store";
import { type Camera, viewerPlaneKey } from "./viewer-camera";
import { ContextHelp, ResearchError, sanitizeRendererError } from "./ContextHelp";
import { DEFAULT_PREFERENCES, type UserPreferences } from "./preferences";
import {
  ResearchCellposePanel,
  type ResearchCellposeBatchConfiguration,
} from "./ResearchCellposePanel";
import ModelLibraryDialog from "./ModelLibraryDialog";
import { useZooTransfer, ZooActivity } from "./model-zoo/ZooSetup";
import { findReadyPackage, importedPackageId } from "./model-zoo/study-package";
import type { LocalModel } from "../shared/setup";
import { MindGrabPanel } from "./MindGrabPanel";
import { isAtlasLabelRoute, modelDestinations } from "./model-destinations";
import { VirtualStainPanel } from "./VirtualStainPanel";
import {
  NUCLEI_INSTALL_DOWNLOADING_STATUS,
  NucleiModelInstallControl,
  findInstalledNucleiModel,
  type NucleiInstallState,
  type NucleiModelInstallController,
} from "./NucleiModelInstallControl";
import type {
  ModelLibrarySelectionId,
  ModelLibraryWorkbenchRouteKind,
} from "../shared/model-library";
import { NUCLEI_MODEL_INSTALL } from "../shared/nuclei-model-install";

export type WorkbenchReturn = {
  target: { sourceId: string; sourceSha256: string } | null;
};

type Props = {
  otherDisplayAvailable?: boolean;
  initialSourceId?: string | null;
  visible?: boolean;
  returnRequest?: WorkbenchReturn | null;
  preferences?: UserPreferences;
  api: ResearchDesktopApi;
  onBack: () => void;
  onSettingsContext?: (context: SettingsWorkbench | null) => void;
  onOpenSettings?: () => void;
  onOpenUpdates?: () => void;
  onOpenGuide?: () => void;
  onOpenCompute?: () => void;
  onSourcesReorder?: (sources: ResearchSource[]) => void;
};
type Tab = WorkbenchTab;
const TrainingWorkspace = lazy(() => import("./training/TrainingWorkspace")
  .then(module => ({ default: module.TrainingWorkspace })));

function requiresVolumeLabelRegion(result: ResearchResult | null) {
  const shape = result?.arrays?.labels?.shape;
  return shape?.length === 3 && shape.reduce((bytes, n) => bytes * n, 4) > 32 * 1024 ** 2;
}

function resultReviewState(result: ResearchResult): "pending" | "reviewed" | "excluded" {
  // The engine binds summary review state to this exact result. If a full receipt
  // is supplied, reject contradictory identities rather than displaying approval.
  const review = result.review as (NonNullable<ResearchResult["review"]> & { result_id?: string; revision_hash?: string }) | null | undefined;
  if (!review || (review.result_id !== undefined && review.result_id !== result.id)
    || (review.revision_hash !== undefined && review.revision_hash !== result.revision_hash)) return "pending";
  return review.disposition === "reviewed" || review.disposition === "excluded" ? review.disposition : "pending";
}
// Human labels only: selection and loading continue to use exact result identities.
function resultRowDiscriminators(results: ResearchResult[]): Map<string, string> {
  const groups = new Map<string, ResearchResult[]>();
  for (const result of results) {
    const key = JSON.stringify([resultTitle(result), resultSummary(result, false), resultReviewState(result)]);
    const group = groups.get(key) ?? [];
    group.push(result);
    groups.set(key, group);
  }
  const labels = new Map<string, string>();
  const formatter = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const byTime = new Map<string, ResearchResult[]>();
    for (const result of group) {
      const date = new Date(result.created_at);
      const time = Number.isFinite(date.getTime()) ? formatter.format(date) : "";
      const peers = byTime.get(time) ?? [];
      peers.push(result);
      byTime.set(time, peers);
    }
    for (const [time, peers] of byTime) {
      // A deterministic ordinal also covers missing timestamps and equal displayed seconds.
      peers.sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
      peers.forEach((result, index) => labels.set(result.id,
        peers.length > 1 || !time ? `Result ${index + 1}${time ? `, ${time}` : ""}` : `Created ${time}`));
    }
  }
  return labels;
}
type Channel = ViewerChannel;
const EMPTY_IMAGE_POINTS: ImagePoint[] = [];
const EMPTY_GROUP_CENTROIDS: Array<{ u: number; v: number }> = [];
type Volume = {
  shape: [number, number, number];
  planes: Record<"xy" | "xz" | "yz", string>;
  crosshair: [number, number, number];
  world_xyz: number[];
  value: number;
};
type ResultGeometry = {
  axes: string;
  affine: number[][];
  unit: string;
  frame?: string;
};
type ResultView = {
  intensityField?: CareLayerField;
  image: string;
  labelImage?: string | null;
  shape: number[];
  resultId: string;
  revisionHash: string;
  axis: "x" | "y" | "z";
  index: number;
  geometry: ResultGeometry;
};
const PREPROCESS_INTERRUPTED = "Preprocess was interrupted. Review the pipeline and restore applied numbers before previewing or running a recipe.";
const microsamUnavailable = async (): Promise<never> => {
  throw new Error("µSAM setup is unavailable in this version of Loci.");
};
const PLANTSEG_RUN_BUSY = "Segmenting plant cells on CPU";
const TAPENADE_RUN_BUSY = "Segmenting nuclei on CPU";
const SPOTIFLOW_RUN_BUSY = "Detecting spots on CPU";
const STARDIST2D_PREVIEW_BUSY = "Previewing nuclei on CPU";
const STARDIST2D_RUN_BUSY = "Segmenting 2D nuclei on CPU";
const DEFAULT_SELECTION: ResearchSelection = {
  x: 0,
  y: 0,
  width: 512,
  height: 512,
  t: 0,
  c: 0,
  z: 0,
  level: 0,
};
// Imported study documents can predate the reusable recipe checks. Keep
// plane-specific edits out of forms that can retarget their source or crop.
function reusablePreset(item: unknown) {
  const data = (item as { data?: { recipe?: { segmentation?: { method?: unknown } } } } | null)?.data;
  return data?.recipe?.segmentation?.method !== "transmitted_light";
}

const DEFAULT_RECIPE: ResearchRecipe = {
  steps: [] as Array<Record<string, unknown>>,
  segmentation: {
    method: "components",
    threshold: 0,
    polarity: "bright",
    min_size: 10,
    exclude_border: false,
  },
  measurement_channels: [0],
  gates: [],
  working_bytes: 512 * 1024 ** 2,
};
const WORKING_BYTES = [
  512 * 1024 ** 2,
  1024 ** 3,
  2 * 1024 ** 3,
  4 * 1024 ** 3,
  8 * 1024 ** 3,
];
type PendingModelPreview = { id: string; sha256: string; overlay: string };
type ModelRecord = Record<string, unknown>;
type StudyComparisonGroup = {
  bindings: Array<{
    result_id: string;
    revision_hash: string;
    source_id: string;
    source_sha256: string;
    review: { disposition: string };
    scope?: {
      selection: Record<string, unknown> | null;
      geometry: Record<string, unknown>;
    };
  }>;
};
type StudyComparisonReceipt = {
  schema: "loci.study-run-comparison/v1";
  value: string;
  unit: string | null;
  method: string | null;
  run_scope: string | null;
  independent_n_basis: string;
  left: StudyComparisonGroup;
  right: StudyComparisonGroup;
  comparisons: Array<{
    condition: string;
    left_mean: number | null;
    right_mean: number | null;
    difference: number | null;
    left_n_biological_replicates: number;
    right_n_biological_replicates: number;
  }>;
  p_values: null;
  interpretation: string;
  receipt_sha256: string;
  comparison_document?: { id: string; revision: number };
};

function savedStudyComparison(snapshot: ResearchSnapshot): StudyComparisonReceipt | null {
  const documents = [...(snapshot.comparisons ?? [])].filter(document =>
    (document.data.receipt as { schema?: unknown } | null)?.schema === "loci.study-run-comparison/v1").sort((left, right) =>
    left.updated_at.localeCompare(right.updated_at),
  );
  const document = documents.at(-1);
  const data = document?.data;
  const receipt =
    data && typeof data.receipt === "object" && data.receipt !== null
      ? (data.receipt as Partial<StudyComparisonReceipt>)
      : null;
  return receipt?.schema === "loci.study-run-comparison/v1" &&
    Array.isArray(receipt.left?.bindings) &&
    Array.isArray(receipt.right?.bindings) &&
    Array.isArray(receipt.comparisons) &&
    typeof receipt.receipt_sha256 === "string"
    ? {
        ...(receipt as StudyComparisonReceipt),
        comparison_document: document
          ? { id: document.id, revision: document.revision }
          : undefined,
      }
    : null;
}

function message(error: unknown, fallback: string): string {
  const value = error instanceof Error ? error.message : typeof error === "string" ? error : fallback;
  return sanitizeRendererError(value);
}
function meta(source: ResearchSource) {
  const value = source.metadata ?? {};
  const shape = value.shape ?? [];
  return {
    ...value,
    dimensions: value.dimensions ?? {
      t: 1,
      c: 1,
      z: shape.length === 3 ? shape[0] : 1,
      y: shape.at(-2) ?? 1,
      x: shape.at(-1) ?? 1,
    },
  };
}
function clamp(
  value: ResearchSelection,
  d: { t: number; c: number; z: number; y: number; x: number },
): ResearchSelection {
  const x = Math.min(Math.max(0, Math.round(value.x)), d.x - 1),
    y = Math.min(Math.max(0, Math.round(value.y)), d.y - 1),
    z = Math.min(Math.max(0, value.z), d.z - 1),
    zStop =
      value.z_stop === undefined
        ? undefined
        : Math.min(d.z, Math.max(z + 1, Math.round(value.z_stop)));
  return {
    ...value,
    x,
    y,
    c: Math.min(Math.max(0, value.c), d.c - 1),
    z,
    t: Math.min(Math.max(0, value.t), d.t - 1),
    width: Math.max(1, Math.min(value.width, d.x - x)),
    height: Math.max(1, Math.min(value.height, d.y - y)),
    ...(zStop === undefined ? {} : { z_stop: zStop }),
  };
}

type ComparisonPaneView = {
  sourceId: string;
  sourceSha256: string;
  selection: ResearchSelection;
  channels: Channel[];
  initialCamera: Camera | null;
  loading: boolean;
};

function comparisonSelection(source: ResearchSource): ResearchSelection {
  const dimensions = meta(source).dimensions;
  return {
    ...DEFAULT_SELECTION,
    width: dimensions.x,
    height: dimensions.y,
    z: Math.floor(dimensions.z / 2),
  };
}

function comparisonChannels(value: unknown, source: ResearchSource): Channel[] {
  const dimensions = meta(source).dimensions;
  if (!Array.isArray(value) || value.length < 1 || value.some((item) => {
    if (!item || typeof item !== "object") return true;
    const channel = item as Partial<Channel>;
    return !Number.isInteger(channel.channel) || channel.channel! < 0 || channel.channel! >= dimensions.c ||
      typeof channel.low !== "number" || !Number.isFinite(channel.low) ||
      typeof channel.high !== "number" || !Number.isFinite(channel.high) || channel.high <= channel.low ||
      typeof channel.gamma !== "number" || !Number.isFinite(channel.gamma) ||
      typeof channel.visible !== "boolean" || typeof channel.color !== "string";
  })) throw new Error("Comparison display settings do not match this source's channels.");
  return value.map((item) => ({ ...(item as Channel) }));
}

function comparisonCamera(value: unknown): Camera | null {
  if (value === null || value === undefined) return null;
  if (!value || typeof value !== "object") throw new Error("Comparison camera is invalid.");
  const camera = value as Partial<Camera>;
  if (![camera.x, camera.y, camera.scale].every((item) => typeof item === "number" && Number.isFinite(item)) ||
    camera.scale! <= 0) throw new Error("Comparison camera is invalid.");
  return { x: camera.x!, y: camera.y!, scale: camera.scale! };
}

function useComparisonPane(
  api: ResearchDesktopApi,
  source: ResearchSource,
  onError: (value: string) => void,
) {
  const token = useRef(0);
  const observedCamera = useRef<Camera | null>(null);
  const observeCamera = useCallback((camera: Camera) => { observedCamera.current = camera; }, []);
  const dimensions = useMemo(() => meta(source).dimensions, [source.id, source.sha256]);
  const [view, setView] = useState<ComparisonPaneView>(() => ({
    sourceId: source.id,
    sourceSha256: source.sha256,
    selection: comparisonSelection(source),
    channels: [],
    initialCamera: null,
    loading: true,
  }));

  useEffect(() => {
    const currentToken = ++token.current;
    observedCamera.current = null;
    setView({
      sourceId: source.id,
      sourceSha256: source.sha256,
      selection: comparisonSelection(source),
      channels: [],
      initialCamera: null,
      loading: true,
    });
    void Promise.all([
      api.execute("viewer_defaults", { source_id: source.id, t: 0, z: 0, auto: false }),
      api.execute("source_view", { source_id: source.id }),
    ]).then(async ([defaultsValue, savedValue]) => {
      if (token.current !== currentToken) return;
      const defaults = defaultsValue as {
        source_id?: string;
        source_sha256?: string;
        channels?: unknown;
      };
      const saved = savedValue as Partial<SavedSourceView>;
      if (defaults.source_id !== source.id || defaults.source_sha256 !== source.sha256)
        throw new Error("Comparison defaults do not match the selected source.");
      if (saved.source_id !== source.id || saved.source_sha256 !== source.sha256 || !Number.isInteger(saved.revision))
        throw new Error("Saved comparison display does not match the selected source.");
      const initial = await initialSourceDisplay(api, source, defaultsValue as SourceDisplayDefaults, Boolean(saved.state), comparisonSelection(source).z);
      if (token.current !== currentToken) return;
      const channels = comparisonChannels(saved.state?.channels ?? initial.channels, source);
      const selection = clamp(saved.state?.selection ?? comparisonSelection(source), dimensions);
      const initialCamera = comparisonCamera(saved.state?.camera);
      setView({
        sourceId: source.id,
        sourceSha256: source.sha256,
        selection,
        channels,
        initialCamera,
        loading: false,
      });
    }).catch((caught) => {
      if (token.current !== currentToken) return;
      setView((previous) => ({ ...previous, loading: false }));
      onError(message(caught, "Could not prepare the comparison display."));
    });
    return () => { if (token.current === currentToken) token.current++; };
  }, [api, dimensions, onError, source.id, source.sha256]);

  const ready = view.sourceId === source.id && view.sourceSha256 === source.sha256 &&
    !view.loading && view.channels.length > 0;
  const setSelection = useCallback((selection: ResearchSelection) => {
    setView((previous) => previous.sourceId === source.id && previous.sourceSha256 === source.sha256
      ? { ...previous, selection: clamp(selection, dimensions),
        channels: rgbChannelsForPlane(previous.channels, ["RGB", "RGBA"].includes(source.metadata.sample_semantics ?? ""), selection.c) }
      : previous);
  }, [dimensions, source.id, source.sha256]);
  const setChannels = useCallback((channels: Channel[]) => {
    setView((previous) => previous.sourceId === source.id && previous.sourceSha256 === source.sha256
      ? { ...previous, channels }
      : previous);
  }, [source.id, source.sha256]);
  return { ...view, ready, setSelection, setChannels, observedCamera, observeCamera };
}

function displayMatchCompatibility(
  sourceA: ResearchSource,
  sourceB: ResearchSource,
  channelsA: Channel[],
  channelsB: Channel[],
): { compatible: true } | { compatible: false; reason: string } {
  const dimensionsA = meta(sourceA).dimensions;
  const dimensionsB = meta(sourceB).dimensions;
  if (dimensionsA.c !== dimensionsB.c)
    return { compatible: false, reason: "source channel counts differ" };
  const semanticsA = sourceA.metadata.sample_semantics ?? "none";
  const semanticsB = sourceB.metadata.sample_semantics ?? "none";
  if (semanticsA !== semanticsB)
    return { compatible: false, reason: "sample layouts differ" };
  const namesA = sourceA.metadata.channel_names;
  const namesB = sourceB.metadata.channel_names;
  if (Boolean(namesA) !== Boolean(namesB) || namesA?.length !== namesB?.length ||
    namesA?.some((name, index) => name !== namesB?.[index]))
    return { compatible: false, reason: "declared channel mappings differ" };
  const dtypesA = sourceA.metadata.channel_dtypes;
  const dtypesB = sourceB.metadata.channel_dtypes;
  if (Boolean(dtypesA) !== Boolean(dtypesB) || dtypesA?.length !== dtypesB?.length ||
    dtypesA?.some((dtype, index) => dtype !== dtypesB?.[index]))
    return { compatible: false, reason: "channel data types differ" };
  const indicesA = channelsA.map((item) => item.channel).sort((left, right) => left - right);
  const indicesB = channelsB.map((item) => item.channel).sort((left, right) => left - right);
  if (indicesA.length !== indicesB.length || indicesA.some((value, index) => value !== indicesB[index]))
    return { compatible: false, reason: "display channel mappings differ" };
  return { compatible: true };
}

function ComparisonPane({
  label,
  api,
  source,
  pane,
  preferences,
  controlledCamera,
  cameraLinked,
  onCameraGesture,
  onError,
}: {
  label: "A" | "B";
  api: ResearchDesktopApi;
  source: ResearchSource;
  pane: ReturnType<typeof useComparisonPane>;
  preferences: UserPreferences;
  controlledCamera: Camera | null;
  cameraLinked: boolean;
  onCameraGesture: (pane: "A" | "B", camera: Camera) => void;
  onError: (value: string) => void;
}) {
  const reportGesture = useCallback((camera: Camera) => onCameraGesture(label, camera), [label, onCameraGesture]);
  const dimensions = meta(source).dimensions;
  const [displaySampling, setDisplaySampling] = useState<DisplaySamplingMode>("auto");
  const rgb = ["RGB", "RGBA"].includes(source.metadata.sample_semantics ?? "");
  const visible = pane.channels.filter((item) => item.visible).map((item) => item.channel);
  const channelMode = visible.length === 1
    ? String(visible[0])
    : visible.length === pane.channels.length
      ? "all"
      : "custom";
  return <div className="research-ab-pane">
    <div className="research-ab-header">
      <strong>Pane {label}</strong>
      <span>{source.name}</span>
      <div className="research-ab-plane-controls" aria-label={`Pane ${label} plane controls`}>
        {dimensions.t > 1 && <label>
          T
          <ValidatedNumberInput key={`${source.id}:${source.sha256}`} label={`Pane ${label} time`} integer minimum={1} maximum={dimensions.t}
            value={pane.selection.t + 1} disabled={dimensions.t <= 1 || !pane.ready}
            onValue={(value) => { pane.setSelection({ ...pane.selection, t: value - 1 }); return true; }} />
        </label>}
        {dimensions.z > 1 && <label>
          Z
          <ValidatedNumberInput key={`${source.id}:${source.sha256}`} label={`Pane ${label} Z`} integer minimum={1} maximum={dimensions.z}
            value={pane.selection.z + 1} disabled={dimensions.z <= 1 || !pane.ready}
            onValue={(value) => { pane.setSelection({ ...pane.selection, z: value - 1 }); return true; }} />
        </label>}
        <label>
          View
          <select aria-label={`Pane ${label} channel view`} value={channelMode} disabled={!pane.ready}
            onChange={(event) => {
              if (rgb) { pane.setSelection({ ...pane.selection, c: Number(event.target.value) }); return; }
              if (event.target.value === "all") {
                pane.setChannels(pane.channels.map((item) => ({ ...item, visible: true })));
                return;
              }
              const selected = Number(event.target.value);
              pane.setChannels(pane.channels.map((item) => ({ ...item, visible: item.channel === selected })));
              pane.setSelection({ ...pane.selection, c: selected });
            }}>
            {channelMode === "custom" && <option value="custom" disabled>Custom</option>}
            {!rgb && <option value="all">All visible</option>}
            {(rgb ? Array.from({ length: dimensions.c }, (_, channel) => ({ channel })) : pane.channels).map((item) => <option key={item.channel} value={item.channel}>
              {source.metadata.channel_names?.[item.channel] ?? `Channel ${item.channel + 1}`}
            </option>)}
          </select>
        </label>
      </div>
    </div>
    <div className="research-ab-viewport">
      {pane.ready ? <ImageViewport
        dockedControls
        displaySampling={displaySampling}
        onDisplaySamplingChange={setDisplaySampling}
        showScaleBar={preferences.viewer.showScaleBar}
        showNavigator={preferences.viewer.showNavigator}
        api={api}
        source={source}
        selection={pane.selection}
        channels={pane.channels}
        projection="plane"
        initialCamera={pane.initialCamera}
        controlledCamera={controlledCamera}
        cameraLinked={cameraLinked}
        onCamera={pane.observeCamera}
        onCameraGesture={reportGesture}
        onError={onError}
        requestLane={`comparison-${label.toLowerCase()}`}
      /> : <p role="status" className="research-ab-loading">Preparing {source.name}…</p>}
    </div>
  </div>;
}

function ResearchAbComparison({
  api,
  sources,
  initialSourceId,
  preferences,
  onExit,
  onError,
}: {
  api: ResearchDesktopApi;
  sources: ResearchSource[];
  initialSourceId: string;
  preferences: UserPreferences;
  onExit: () => void;
  onError: (value: string) => void;
}) {
  const firstId = sources.some((item) => item.id === initialSourceId) ? initialSourceId : sources[0].id;
  const [sourceAId, setSourceAId] = useState(firstId);
  const [sourceBId, setSourceBId] = useState(sources.find((item) => item.id !== firstId)?.id ?? firstId);
  const sourceA = sources.find((item) => item.id === sourceAId) ?? sources[0];
  const sourceB = sources.find((item) => item.id === sourceBId) ?? sourceA;
  const paneA = useComparisonPane(api, sourceA, onError);
  const paneB = useComparisonPane(api, sourceB, onError);
  const [link, setLink] = useState<{
    sourceId: string; sourceSha256: string; from: "A" | "B"; camera: Camera | null;
  } | null>(null);
  const [matchNotice, setMatchNotice] = useState<string | null>(null);
  const exactCoordinateBasis = sourceA.id === sourceB.id && sourceA.sha256 === sourceB.sha256;
  const activeLink = exactCoordinateBasis && link?.sourceId === sourceA.id &&
    link.sourceSha256 === sourceA.sha256 ? link : null;
  const match = displayMatchCompatibility(sourceA, sourceB, paneA.channels, paneB.channels);

  useEffect(() => {
    if (link && !activeLink) setLink(null);
  }, [link, activeLink]);
  useEffect(() => { setMatchNotice(null); }, [sourceA.id, sourceA.sha256, sourceB.id, sourceB.sha256]);

  const publishGesture = useCallback((from: "A" | "B", camera: Camera) => {
    if (!exactCoordinateBasis) return;
    setLink(previous => previous?.sourceId === sourceA.id && previous.sourceSha256 === sourceA.sha256
      ? { ...previous, from, camera } : previous);
  }, [exactCoordinateBasis, sourceA.id, sourceA.sha256]);
  const matchDisplaySettings = () => {
    if (!match.compatible) return;
    const byIndex = new Map(paneA.channels.map((item) => [item.channel, item]));
    paneB.setChannels(paneB.channels.map((item) => {
      const source = byIndex.get(item.channel)!;
      return { ...item, low: source.low, high: source.high, gamma: source.gamma,
        color: source.color, opacity: source.opacity, visible: source.visible };
    }));
    setMatchNotice("Display settings matched (A → B). Raw pixel values remain unchanged.");
  };

  return <div className="research-ab-comparison">
    <div className="research-ab-toolbar" aria-label="A/B image comparison toolbar">
      <strong>A/B Visual Comparison</strong>
      <label>
        Pane A:
        <select aria-label="Pinned Source A" value={sourceA.id} onChange={(event) => setSourceAId(event.target.value)}>
          {sources.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
      </label>
      <label>
        Pane B:
        <select aria-label="Pinned Source B" value={sourceB.id} onChange={(event) => setSourceBId(event.target.value)}>
          {sources.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
      </label>
      <button type="button" onClick={matchDisplaySettings} disabled={!paneA.ready || !paneB.ready || !match.compatible}
        title={match.compatible
          ? "Copy verified channel display settings from A to B; source pixels remain unchanged"
          : `Unavailable: ${match.reason}`}>
        Match display (A &rarr; B)
      </button>
      <label className="research-check" title={exactCoordinateBasis
        ? "Synchronize pan and zoom for the same immutable source"
        : "Disabled: no verified coordinate transform connects these sources"}>
        <input type="checkbox" aria-label="Link pan and zoom"
          disabled={!exactCoordinateBasis || !paneA.ready || !paneB.ready}
          checked={Boolean(activeLink)}
          onChange={(event) => {
            const cameraA = paneA.observedCamera.current ?? paneA.initialCamera;
            const cameraB = paneB.observedCamera.current ?? paneB.initialCamera;
            setLink(event.target.checked && exactCoordinateBasis ? {
              sourceId: sourceA.id, sourceSha256: sourceA.sha256,
              from: cameraA ? "A" : "B", camera: cameraA ?? cameraB,
            } : null);
          }} />
        Link pan/zoom ({exactCoordinateBasis ? "Exact source" : "No verified transform"})
      </label>
      <button type="button" onClick={onExit} className="research-ab-exit">Exit A/B</button>
    </div>
    {matchNotice && <div role="status" className="research-ab-notice">{matchNotice}</div>}
    <div className="research-ab-container">
      <ComparisonPane label="A" api={api} source={sourceA} pane={paneA} preferences={preferences}
        cameraLinked={Boolean(activeLink?.camera)} controlledCamera={activeLink?.from === "B" ? activeLink.camera : null}
        onCameraGesture={publishGesture} onError={onError} />
      <ComparisonPane label="B" api={api} source={sourceB} pane={paneB} preferences={preferences}
        cameraLinked={Boolean(activeLink?.camera)} controlledCamera={activeLink?.from === "A" ? activeLink.camera : null}
        onCameraGesture={publishGesture} onError={onError} />
    </div>
  </div>;
}

function planeAxis(plane: Plane): "x" | "y" | "z" {
  return plane === "XY" ? "z" : plane === "XZ" ? "y" : "x";
}

function planeDimensions(shape: number[], plane: Plane) {
  if (shape.length === 2)
    return { width: shape[1] ?? 0, height: shape[0] ?? 0 };
  return plane === "XY"
    ? { width: shape[2] ?? 0, height: shape[1] ?? 0 }
    : plane === "XZ"
      ? { width: shape[2] ?? 0, height: shape[0] ?? 0 }
      : { width: shape[1] ?? 0, height: shape[0] ?? 0 };
}

function planeSpacing(geometry: ResultGeometry | null, plane: Plane) {
  const basis = geometry?.affine;
  if (!basis || basis.length < 3 || basis.some((row) => row.length < 3))
    return null;
  const length = (column: number) =>
    Math.hypot(basis[0][column], basis[1][column], basis[2][column]);
  const x = length(0),
    y = length(1),
    z = length(2);
  const [u, v] = plane === "XY" ? [x, y] : plane === "XZ" ? [x, z] : [y, z];
  return Number.isFinite(u) && Number.isFinite(v) && u > 0 && v > 0
    ? { u, v, unit: geometry?.unit ?? "physical units" }
    : null;
}

function exactResultView(
  value: unknown,
  result: ResearchResult,
  axis?: "x" | "y" | "z",
  index?: number,
  field: CareLayerField = "image",
): ResultView {
  if (!value || typeof value !== "object")
    throw new Error("The engine did not return an exact result view.");
  const view = value as {
    image?: unknown;
    label_image?: unknown;
    shape?: unknown;
    result_id?: unknown;
    revision_hash?: unknown;
    axis?: unknown;
    index?: unknown;
    geometry?: unknown;
  };
  const geometry = view.geometry as ResultGeometry | undefined;
  if (
    typeof view.image !== "string" ||
    !Array.isArray(view.shape) ||
    !view.shape.every((size) => Number.isSafeInteger(size) && size > 0) ||
    view.result_id !== result.id ||
    view.revision_hash !== result.revision_hash ||
    !["x", "y", "z"].includes(String(view.axis)) ||
    !Number.isSafeInteger(view.index) ||
    !geometry ||
    !Array.isArray(geometry.affine)
  )
    throw new Error(
      "The rendered plane did not match the selected exact revision.",
    );
  if (
    (axis !== undefined && view.axis !== axis) ||
    (index !== undefined && view.index !== index)
  )
    throw new Error(
      "The rendered plane did not match the requested axis and index.",
    );
  return {
    ...((result.care_planaria || result.embryo_boundary) ? { intensityField: checkIntensityPlane(value as Record<string, unknown>, result, field) } : {}),
    image: view.image,
    labelImage: typeof view.label_image === "string" && view.label_image.startsWith("data:image/png;base64,") ? view.label_image : null,
    shape: view.shape as number[],
    resultId: result.id,
    revisionHash: result.revision_hash,
    axis: view.axis as "x" | "y" | "z",
    index: view.index as number,
    geometry,
  };
}

function centroidOnView(
  center: unknown,
  view: ResultView | null,
): Point | null {
  if (
    !view ||
    !Array.isArray(center) ||
    !center.every((value) => typeof value === "number")
  )
    return null;
  if (center.length === 2 && view.axis === "z" && view.index === 0)
    return { u: center[1], v: center[0] };
  if (center.length !== 3) return null;
  if (view.axis === "z" && Math.round(center[0]) === view.index)
    return { u: center[2], v: center[1] };
  if (view.axis === "y" && Math.round(center[1]) === view.index)
    return { u: center[2], v: center[0] };
  if (view.axis === "x" && Math.round(center[2]) === view.index)
    return { u: center[1], v: center[0] };
  return null;
}

export function findNearestObject(
  clickUV: { u: number; v: number },
  objectRows: Array<Record<string, unknown>>,
  view: ResultView | null,
  maxDistance = 25,
): number | null {
  let closestIndex: number | null = null;
  let minDistanceSq = Infinity;

  for (let i = 0; i < objectRows.length; i++) {
    const row = objectRows[i];
    const center = row?.centroid_index;
    const uv = centroidOnView(center, view);
    if (!uv) continue;

    const area = typeof row?.area === "number" && Number.isFinite(row.area) && row.area > 0 ? row.area : 0;
    const effectiveRadius = area > 0 ? Math.max(maxDistance, Math.sqrt(area / Math.PI)) : maxDistance;

    // Fast bounding box rejection
    const du = Math.abs(uv.u - clickUV.u);
    if (du > effectiveRadius) continue;
    const dv = Math.abs(uv.v - clickUV.v);
    if (dv > effectiveRadius) continue;

    const distSq = du * du + dv * dv;
    const allowedDistSq = effectiveRadius * effectiveRadius;

    if (distSq <= allowedDistSq && distSq < minDistanceSq) {
      minDistanceSq = distSq;
      closestIndex = i;
    }
  }
  return closestIndex;
}

export default function ResearchWorkbench({
  otherDisplayAvailable = false,
  initialSourceId,
  visible = true,
  returnRequest = null,
  api: desktopApi,
  onBack,
  onSettingsContext,
  onOpenSettings,
  onOpenUpdates,
  onOpenGuide,
  onOpenCompute,
  onSourcesReorder,
  preferences = DEFAULT_PREFERENCES,
}: Props): React.JSX.Element {
  const [completedReturn, setCompletedReturn] = useState<WorkbenchReturn | null>(null);
  const [agentBindingEpoch, setAgentBindingEpoch] = useState(0);
  const presenting = visible && completedReturn === returnRequest;
  const [snapshot, setSnapshot] = useState<ResearchSnapshot | null>(null);
  const latestSnapshot = useRef(snapshot);
  latestSnapshot.current = snapshot;
  const initialSource = useRef(initialSourceId);
  const [sourceId, setSourceId] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("Display");
  const [workflowOpened, setWorkflowOpened] = useState(false);
  const [graphOpened, setGraphOpened] = useState(false);
  const [quantificationOpened, setQuantificationOpened] = useState(false);
  const [densityOpened, setDensityOpened] = useState(false);
  const [woundOpened, setWoundOpened] = useState(false);
  const [morphologyOpened, setMorphologyOpened] = useState(false);
  const [methodsOpened, setMethodsOpened] = useState(false);
  const [tissueModelOpened, setTissueModelOpened] = useState(false);
  const [cytAssistOpened, setCytAssistOpened] = useState(false);
  const [cytAssistOverlay, setCytAssistOverlay] = useState<{ study: string; overlay: ViewportSpotOverlay | null } | null>(null);
  const [cytAssistClick, setCytAssistClick] = useState<{ study: string; event: CytAssistCanvasClickEvent } | null>(null);
  const [quantificationEntryKey, setQuantificationEntryKey] = useState(0);
  const [quantificationEntry, setQuantificationEntry] = useState<"channels" | "association">("channels");
  const [populationOpened, setPopulationOpened] = useState(false);
  const [statisticsFocused, setStatisticsFocused] = useState(false);
  const [focusedPanel, setFocusedPanel] = useState<Tab | null>(null);
  const toolHeaderRef = useRef<HTMLDivElement>(null);
  const dismissToolSearch = useRef<() => void>(null);
  useEffect(() => { setFocusedPanel(null); }, [tab]);
  const [resultSection, setResultSection] = useState<"review" | "export">("review");
  const [studySection, setStudySection] = useState<StudySection>("samples");
  const [studyFocused, setStudyFocused] = useState(false);
  const [studyOpened, setStudyOpened] = useState(false);
  const [selection, setSelection] = useState(DEFAULT_SELECTION);
  const [channelSettings, setChannelSettings] = useState<Channel[]>([]);
  const [imageOverride, setImageOverride] = useState<{ image: string; preprocessRevision?: number; modelPreview?: boolean } | null>(null);
  const setImage = useCallback((image: string | null) => setImageOverride(image ? { image } : null), []);
  const [orthogonalCrop, setOrthogonalCrop] = useState<{ scope: string; value: Volume } | null>(null);
  const orthogonalRequest = useRef(0);
  const [projection, setProjection] = useState<"plane" | "max" | "mean">(
    "plane",
  );
  const [recipe, setRecipe] = useState(DEFAULT_RECIPE);
  const [transmittedGrant, setTransmittedGrant] = useState<{ scope: string; recipe: ResearchRecipe } | null>(null);
  const [segmentationFamily, setSegmentationFamily] = useState<"classical" | "stain" | "adaptive" | "transmitted-light" | "cellpose-sam" | "cellpose-sam-v2" | "large-components">("classical");
  const [adaptiveBatchConfiguration, setAdaptiveBatchConfiguration] = useState<ResearchAdaptiveBatchConfiguration | null>(null);
  const [resultId, setResultId] = useState<string | null>(null);
  const workspaceSelection = useRef({ sourceId, resultId });
  workspaceSelection.current = { sourceId, resultId };
  const [correctionEffectSeed, setCorrectionEffectSeed] = useState<CorrectionEffectSeed | null>(null);
  useEffect(() => { if (tab !== "Study") setCorrectionEffectSeed(null); }, [tab]);
  const [resultView, setResultView] = useState<ResultView | null>(null);
  const [rows, setRows] = useState<Array<Record<string, unknown>>>([]);
  const [selectedRow, setSelectedRow] = useState<number | null>(null);
  const [populationHighlight, setPopulationHighlight] = useState<PopulationHighlight | null>(null);
  const [populationObject, setPopulationObject] = useState<Record<string, unknown> | null>(null);
  const [agreementContext, setAgreementContext] = useState<{
    studyScope: string;
    sourceId: string;
    sourceSha256: string;
    agreementId: string;
    agreementRevisionHash: string;
    activeDifference: AgreementDifferenceTarget | null;
  } | null>(null);
  const agreementLocateToken = useRef(0);
  const [cellSeed, setCellSeed] = useState<{ study: string; result: ResearchResult; serial: number } | null>(null);
  const [cellFindRequest, setCellFindRequest] = useState<{ study: string; request: CellFindRequest } | null>(null);
  const [openCellTableId, setOpenCellTableId] = useState<string | null>(null);
  const [locatedCellContext, setLocatedCellContext] = useState<{
    studyScope: string;
    sourceId: string;
    sourceSha256: string;
    resultId: string;
    revisionHash: string;
    label: number;
    pointIndex: number[];
    channel: number;
    z: number;
    t: number;
    tableId: string;
  } | null>(null);
  const [pendingCellNavigation, setPendingCellNavigation] = useState<{
    studyScope: string;
    intent: number;
    sourceId: string;
    sourceSha256: string;
    resultId: string;
    revisionHash: string;
    label: number;
    pointIndex: number[];
    resultZIndex: number;
    channel: number;
    z: number;
    t: number;
    tableId: string;
  } | null>(null);
  const cellLocateToken = useRef(0);
  const [correctionObjectTarget, setCorrectionObjectTarget] = useState<CorrectionObjectTarget | null>(null);
  const [largeObject, setLargeObject] = useState<Record<string, unknown> | null>(null);
  const [largeFocus, setLargeFocus] = useState<{ point_index: [number, number] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [models, setModels] = useState<ModelRecord[]>([]);
  const [modelsLoadedScope, setModelsLoadedScope] = useState<string | null>(null);
  const [modelId, setModelId] = useState("");
  const [localModelImporting, setLocalModelImporting] = useState(false);
  const [nucleiInstall, setNucleiInstall] = useState<NucleiInstallState>({
    phase: "idle",
  });
  const [modelMapping, setModelMapping] = useState<
    Array<{
      model_input_index: number;
      model_channel: string;
      source_channel: number;
    }>
  >([]);
  const [modelScale, setModelScale] = useState<"source" | "override">("source");
  const [modelScaleY, setModelScaleY] = useState(1);
  const [modelScaleX, setModelScaleX] = useState(1);
  const [modelScaleUnit, setModelScaleUnit] = useState("um");
  const [modelDeclaration, setModelDeclaration] = useState("");
  const [modelProbabilityChannel, setModelProbabilityChannel] = useState(0);
  const [modelThreshold, setModelThreshold] = useState(0.5);
  const [modelMethod, setModelMethod] = useState<"components" | "watershed">(
    "components",
  );
  const [modelMinSize, setModelMinSize] = useState(0);
  const [modelSplitHeight, setModelSplitHeight] = useState(1);
  const [modelMeasurementChannels, setModelMeasurementChannels] = useState<
    number[]
  >([0]);
  const [modelWorkingBytes, setModelWorkingBytes] = useState(WORKING_BYTES[0]);
  const [pendingModel, setPendingModel] = useState<PendingModelPreview | null>(
    null,
  );
  const [studyRecipeName, setStudyRecipeName] = useState("Reusable recipe");
  const [studySourceIds, setStudySourceIds] = useState<string[]>([]);
  const [selectedSourceIds, setSelectedSourceIds] = useState<string[]>([]);
  const [selectionAnchorId, setSelectionAnchorId] = useState<string | null>(null);
  const [selectionPivotIds, setSelectionPivotIds] = useState<string[]>([]);
  const [sourcesWidth, setSourcesWidth] = useState<number>(() => {
    try {
      const saved = localStorage.getItem("loci-research-sources-width");
      const parsed = saved ? parseInt(saved, 10) : NaN;
      if (Number.isFinite(parsed) && parsed >= 160 && parsed <= 500) {
        return parsed;
      }
    } catch {
      // ignore
    }
    return 210;
  });
  const [inspectorWidth, setInspectorWidth] = useState(loadInspectorWidth);
  const { compactPanels, sourcesHidden, toolsHidden, setSourcesHidden, setToolsHidden } = useWorkbenchPanels();
  const [layersOpen, setLayersOpen] = useState(true);
  const [resultSearch, setResultSearch] = useState<number | null>(null);
  const sourcesToggle = useRef<HTMLButtonElement>(null);
  const toolsToggle = useRef<HTMLButtonElement>(null);
  const toggleWorkbenchTools = useRef(() => setToolsHidden((hidden) => !hidden));
  useEffect(() => {
    if (!presenting) return;
    function toggleSidePanel(event: KeyboardEvent) {
      if (!workbenchShortcutAvailable(event) || !sourcesToggle.current) return;
      if (event.key === "[") {
        event.preventDefault(); setSourcesHidden(hidden => !hidden); sourcesToggle.current.focus();
      } else if (event.key === "]") {
        event.preventDefault(); toggleWorkbenchTools.current(); toolsToggle.current?.focus();
      }
    }
    window.addEventListener("keydown", toggleSidePanel);
    return () => window.removeEventListener("keydown", toggleSidePanel);
  }, [presenting, setSourcesHidden]);
  const [isDraggingSources, setIsDraggingSources] = useState(false);
  const sourcesWidthRef = useRef(sourcesWidth);
  sourcesWidthRef.current = sourcesWidth;
  const [studyPreviewId, setStudyPreviewId] = useState<string | null>(null);
  const [studyRows, setStudyRows] = useState<
    Array<{
      sourceId: string;
      state: string;
      resultId?: string;
      error?: string;
    }>
  >([]);
  const [studyResultIds, setStudyResultIds] = useState<string[]>([]);
  const [studySummary, setStudySummary] = useState<
    Array<Record<string, unknown>>
  >([]);
  const [cellposeBatchConfiguration, setCellposeBatchConfiguration] =
    useState<ResearchCellposeBatchConfiguration | null>(null);
  const [correctionPoints, setCorrectionPoints] = useState<Point[]>([]);
  const correctionVertexDrag = useRef<number | null>(null);
  const [correctionView, setCorrectionView] = useState<{
    plane: Plane;
    index: number;
  }>({ plane: "XY", index: 0 });
  const [correctionPreview, setCorrectionPreview] =
    useState<CorrectionPreview | null>(null);
  const [correctionViewLoading, setCorrectionViewLoading] = useState(false);
  const [redoStack, setRedoStack] = useState<string[]>([]);
  const [emptyDropActive, setEmptyDropActive] = useState(false);
  const [imageScale, setImageScale] = useState<"fit" | "actual">("fit");
  const [canvasContentSize, setCanvasContentSize] = useState({ width: 1, height: 1 });
  const [sourceViewportSize, setSourceViewportSize] = useState<{ scope: string; width: number; height: number } | null>(null);
  const pendingResultSection = useRef<"review" | "export">("review");
  const [pendingResultNavigation, setPendingResultNavigation] =
    useState<ResearchResult | null>(null);
  const pendingStudyNavigation = useRef<{ target: ResearchResult; scope: string; intent: number; isCurrent?: () => boolean } | null>(null);
  const [surfaceOpen, setSurfaceOpen] = useState(false);
  const [rawVolumeOpen, setRawVolumeOpen] = useState(false);
  const [volumeDisplay, setVolumeDisplay] = useState<NonNullable<ImageWindowPresentation["volumeDisplay"]>>({ renderMode: "blend", quality: 50 });
  const [lineageHost, setLineageHost] = useState<HTMLDivElement | null>(null);
  const [volumeTools, setVolumeTools] = useState<HTMLDivElement | null>(null);
  const [rawVolume, setRawVolume] = useState<RawVolumeResponse | null>(null);
  const [rawVolumeLoading, setRawVolumeLoading] = useState(false);
  const [rawVolumeError, setRawVolumeError] = useState<string | null>(null);
  const rawVolumeToken = useRef(0);
  const [volumeTarget, setVolumeTarget] = useState<{ t: number; channels: number[] } | null>(null);
  const volumeHandle = useRef<VolumeSceneAdapter | null>(null);
  const volumeBridge = useRef<VolumeSceneBridge | null>(null);
  const volumeBridgeScope = useRef<string | null>(null);
  const volumeSaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const volumeStarting = useRef(false);
  const volumeSharedLocked = useRef(false);
  const volumeSceneGeneration = useRef(0);
  const volumeOpeningIntent = useRef(0);
  const volumeAdapter = useRef<VolumeSceneAdapter | null>(null);
  const volumeDraining = useRef(false);
  const volumeSceneFlush = useRef<() => Promise<void>>(async () => undefined);
  const volumeScenePersist = useRef<() => Promise<void>>(async () => undefined);
  const volumeSceneWrite = useRef<Promise<void> | null>(null);
  const [volumeSceneError, setVolumeSceneError] = useState<string | null>(null);
  const [volumeSceneConflict, setVolumeSceneConflict] = useState<VolumeViewDocument | null>(null);
  const [volumeSceneRevision, setVolumeSceneRevision] = useState<number | null>(null);
  const [volumeLocateRequest, setVolumeLocateRequest] = useState(0);
  const [session, setSession] = useState<ManagedSessionState>({ status: "empty" });
  const [recoveryAttempt, setRecoveryAttempt] = useState(0);
  const restoreAttempt = useRef(0);
  const [recentReadError, setRecentReadError] = useState<string | null>(null);
  const [restoreError, setRestoreError] = useState<string | null>(null);
  const [sessionReadError, setSessionReadError] = useState<string | null>(null);
  const [jobsOpen, setJobsOpen] = useState(false);
  const [sourceAnnotations, setSourceAnnotations] = useState<ImageAnnotation[]>([]);
  const [invalidNumberForms, setInvalidNumberForms] = useState<Record<string, true>>({});
  const [numberResetEpoch, setNumberResetEpoch] = useState(0);
  const annotationViewportReady = useRef(false);
  const agentRenderedOverlay = useRef<string | null>(null);
  const onAgentResultRendered = useCallback((value: string | null) => { agentRenderedOverlay.current = value; }, []);
  const annotationViewReady = useCallback((key: string) => {
    annotationViewportReady.current = Boolean(key);
    setViewReadyKey(key);
  }, []);
  const [sourceDefaultChannels, setDefaultChannels] = useState<Channel[]>([]);
  const [displayBasis, setDisplayBasis] = useState("");
  const [interpretation, setInterpretation] = useState<SourceInterpretation>("auto");
  const [rgbMapping, setRgbMapping] = useState<[number, number, number] | null>(null);
  const [compareDefault, setCompareDefault] = useState(false);
  const [savedCamera, setSavedCamera] = useState<Camera | null>(null);
  const viewCameraRef = useRef<Camera | null>(null);
  const [lineageFocus, setLineageFocus] = useState<{
    scope: string; t: number; z: number; x: number; y: number;
  } | null>(null);
  const clearLineageFocus = useCallback(() => setLineageFocus(null), []);
  const [organoidFocus, setOrganoidFocus] = useState<{
    scope: string; t: number; c: number; z: number; x: number; y: number;
  } | null>(null);
  const clearOrganoidFocus = useCallback(() => setOrganoidFocus(null), []);
  const [organoidRegion, setOrganoidRegion] = useState<{
    scope: string; bounds: Pick<ResearchSelection, "x" | "y" | "width" | "height"> | null;
  } | null>(null);
  const updateOrganoidRegion = useCallback((scope: string, bounds: Pick<ResearchSelection, "x" | "y" | "width" | "height"> | null) =>
    setOrganoidRegion({ scope, bounds }), []);
  const [controlledViewCamera, setControlledViewCamera] = useState<Camera | null>(null);
  const [displaySampling, setDisplaySampling] = useState<DisplaySamplingMode>("auto");
  const [viewReadyKey, setViewReadyKey] = useState("");
  const [abCompareMode, setAbCompareMode] = useState(false);
  const [training, setTraining] = useState<{ scope: string; entry: TrainingEntry | null }>();
  const [trainingActivity, setTrainingActivity] = useState<string | null>(null);
  const zooTransfer = useZooTransfer();
  const [modelLibraryState, setModelLibraryState] = useState<{
    sourceScope: string;
    initialModelId?: ModelLibrarySelectionId;
    initialView: "catalog" | "details";
  } | null>(null);
  const externalLabelsDisclosureRef = useRef<HTMLDetailsElement | null>(null);
  const usamDisclosureRef = useRef<HTMLDetailsElement | null>(null);
  const [labelDestination, setLabelDestination] = useState<"labels-import" | "labels-usam-handoff" | null>(null);
  const [regionDrawing, setRegionDrawing] = useState<{ tab: Tab; scope: string } | null>(null);
  const [viewSettingsReady, setViewSettingsReady] = useState(false);
  const [sourcePreparation, setSourcePreparation] = useState<{
    key: string; phase: "loading" | "ready" | "failed"; error: string | null;
  } | null>(null);
  const viewStore = useRef<SourceViewStore | null>(null);
  const viewStoreFailure = useRef<{ store: SourceViewStore; error: unknown } | null>(null);
  const [assistantFollowing, setAssistantFollowing] = useState(false);
  const [assistantFollowBusy, setAssistantFollowBusy] = useState(false);
  const assistantFollower = useRef<SourceDisplayFollower | null>(null);
  const assistantFollowGeneration = useRef(0);
  const [followAgent, setFollowAgent] = useState(() => preferences.agent.followByDefault);
  const agentResultTracker = useRef(new AgentResultTracker());
  const agentSourceTracker = useRef(new AgentSourceActivityTracker());
  const [pendingAgentSource, setPendingAgentSource] = useState<{
    target: ResearchAgentTargetReference; isCurrent: () => boolean;
  } | null>(null);
  const [sharedPreview, setSharedPreview] = useState<{ preview: SharedTaskPreview; study: string; approvalId?: string } | null>(null);
  const previewReturnFocus = useRef<HTMLElement | null>(null);
  const previewReadToken = useRef(0);
  const [workspaceOpenRequest, setWorkspaceOpenRequest] = useState(0);
  const [agentRefreshError, setAgentRefreshError] = useState<string | null>(null);
  const agentInteraction = useRef({ pointers: new Set<number>(), lastInput: 0, generation: 0 });
  const batchViewAdoption = useRef<{
    sourceId: string;
    sourceSha256: string;
    channels: Channel[];
  } | null>(null);
  const viewDrain = useRef<Promise<unknown>>(Promise.resolve());
  const displayToken = useRef(0);
  const resultLoadToken = useRef(0);
  const resultViewToken = useRef(0);
  const objectPickToken = useRef(0);
  // A completed large job remains durable, but only the interaction which
  // started it may replace the user's current source/result presentation.
  const largeNavigationIntent = useRef(0);
  const largeSelectionIntent = useRef(0);
  const recipePresetToken = useRef(0);
  const emptyDropDepth = useRef(0);
  const imageFrameRef = useRef<HTMLDivElement | null>(null);
  const previewScope = useRef<string | null>(null);
  const projectionSourceId = useRef<string | null>(null);
  const projectionSourceSha256 = useRef<string | null>(null);
  const projectionSourceLocatorState = useRef<string | null>(null);
  const [documentEpoch, setDocumentEpoch] = useState(0);
  const [studyEpoch, setStudyEpoch] = useState(0);
  const pendingVolumeOpen = useRef<(VolumeOpeningTarget & { newSource: boolean }) | null>(null);
  const [scientificExportDraft, setScientificExportDraft] = useState<{ study: string; draft: ScientificDataExportDraft } | null>(null);
  const exportDraftStudy = JSON.stringify([snapshot?.project.project_id ?? null, studyEpoch]);
  const currentStudyScope = useRef(exportDraftStudy);
  currentStudyScope.current = exportDraftStudy;
  const handleCytAssistOverlayChange = useCallback(
    (overlay: ViewportSpotOverlay | null) => {
      setCytAssistOverlay({ study: currentStudyScope.current, overlay });
    },
    [],
  );
  useEffect(() => {
    setCytAssistOverlay(null);
    setCytAssistClick(null);
  }, [exportDraftStudy]);
  const agentSnapshotFence = useRef(new AgentSnapshotFence());
  const agentProjectId = useRef(snapshot?.project.project_id); agentProjectId.current = snapshot?.project.project_id;
  const [intensitySeed, setIntensitySeed] = useState<{ study: string; result: ResearchResult; serial: number } | null>(null);
  const scientificExportDraftControl: ScientificDataExportDraftControl = {
    draft: scientificExportDraft?.study === exportDraftStudy ? scientificExportDraft.draft : null,
    onDraftChange: (draft) => setScientificExportDraft({ study: exportDraftStudy, draft }),
  };
  useEffect(() => { setCorrectionEffectSeed(null); setStudySection("samples"); setStudyFocused(false); }, [studyEpoch]);
  const [documentSwitching, setDocumentSwitching] = useState(false);
  const openingDesktopApi: VolumeOpeningDesktopApi = desktopApi;
  const openingPreview = useVolumeOpeningPreview(openingDesktopApi);
  const clearOpeningHandoff = openingPreview.clearVerifiedHandoff;
  const hideOpeningPreview = openingPreview.hide;
  const openingSelection = useRef<{ id: string; key: string } | null>(null);
  const directOpenPending = useRef<symbol | null>(null);
  useEffect(() => () => { directOpenPending.current = null; }, []);
  const workspaceRestore = useRef<Promise<unknown>>(Promise.resolve());
  const nativeCommandPending = useRef(false);
  const documentSwitch = useRef(false);
  const switchDocument = useCallback(async <T,>(action: () => Promise<T>, resetDisplay = true,
    { preserveNavigationIntent = false }: { preserveNavigationIntent?: boolean } = {}): Promise<T> => {
    if (documentSwitch.current) throw new Error("Wait for the study to finish opening.");
    pendingVolumeOpen.current = null;
    clearOpeningHandoff();
    if (!preserveNavigationIntent) {
      largeNavigationIntent.current++;
      largeSelectionIntent.current++;
    }
    documentSwitch.current = true;
    agentSnapshotFence.current.invalidate();
    volumeDraining.current = true;
    // Native dialogs may defer rendering while the window is inactive. Commit
    // the viewport pause before entering the main-process document lock.
    flushSync(() => setDocumentSwitching(true));
    const store = viewStore.current;
    const displayWasPending = Boolean(projectionSourceId.current && !store);
    if (displayWasPending) displayToken.current++;
    let adopted = false;
    store?.pause();
    try {
      await viewDrain.current;
      if (store && !await store.flush()) {
        const failure = viewStoreFailure.current;
        throw new Error(message(failure?.store === store ? failure.error : null,
          "Display settings could not be saved. Resolve the displayed error before switching studies."));
      }
      await volumeSceneFlush.current();
      volumeDraining.current = false;
      const next = await action();
      if (next && resetDisplay) {
        adopted = true;
        store?.discard();
        viewStore.current = null;
        projectionSourceId.current = null;
        projectionSourceLocatorState.current = null;
        displayToken.current++;
        setViewSettingsReady(false);
        setDocumentEpoch((value) => value + 1);
        setStudyEpoch((value) => value + 1);
      } else store?.resume();
      return next;
    } catch (error) { store?.resume(); throw error; }
    finally {
      // A cancelled picker may have interrupted preparation of the current
      // source. Its abandoned read cannot restore a view or surface a stale
      // error; restart it against the still-active study after the lock ends.
      if (displayWasPending && !adopted) {
        projectionSourceId.current = null;
        projectionSourceLocatorState.current = null;
        setDocumentEpoch((value) => value + 1);
      }
      documentSwitch.current = false;
      volumeDraining.current = false;
      setDocumentSwitching(false);
    }
  }, [clearOpeningHandoff]);
  // Native document pickers change the active engine project. Drain the previous
  // source's view writes before that boundary and force restoration even when a
  // cloned study retains the same source IDs.
  const api = useMemo<ResearchDesktopApi>(() => ({
    ...desktopApi,
    ...(desktopApi.controlAgentSession ? { controlAgentSession: (request) => {
      const scope = currentStudyScope.current, projectId = agentProjectId.current;
      if (documentSwitch.current) return Promise.reject(new Error("Wait for the study to finish opening."));
      return agentSnapshotFence.current.control(async (valid) => {
        const next = await desktopApi.controlAgentSession!(request);
        if (!valid() || documentSwitch.current || currentStudyScope.current !== scope)
          throw new Error("The study changed before the agent control returned.");
        if (next && next.project.project_id !== projectId) throw new Error("The returned agent snapshot belongs to a different study.");
        if (next) flushSync(() => setSnapshot(next));
        return next;
      });
    } } : {}),
    openStudy: () => switchDocument(() => desktopApi.openStudy()),
    createStudy: () => switchDocument(() => desktopApi.createStudy()),
    addSources: (kind) => switchDocument(() => desktopApi.addSources(kind)),
    ...(desktopApi.openImages ? { openImages: (kind: "files" | "folder" | "dicom" | "ome_zarr" = "files") =>
      switchDocument(() => desktopApi.openImages!(kind)) } : {}),
    ...(desktopApi.saveAs ? { saveAs: () => switchDocument(() => desktopApi.saveAs!()) } : {}),
    ...(desktopApi.importLegacyProject ? { importLegacyProject: () => switchDocument(() => desktopApi.importLegacyProject!()) } : {}),
    ...(desktopApi.importStudy ? { importStudy: () => switchDocument(() => desktopApi.importStudy!()) } : {}),
    ...(desktopApi.openDropped ? { openDropped: (files: File[]) => switchDocument(() => desktopApi.openDropped!(files)) } : {}),
    ...(desktopApi.recoveryKeep ? { recoveryKeep: (id: string) => switchDocument(() => desktopApi.recoveryKeep!(id)) } : {}),
    ...(desktopApi.tryExample ? { tryExample: () => switchDocument(() => desktopApi.tryExample!()) } : {}),
    ...(desktopApi.applyCytAssistRelink ? {
      applyCytAssistRelink: (token) => switchDocument(() => desktopApi.applyCytAssistRelink!(token), false),
    } : {}),
    ...(desktopApi.relinkSource ? { relinkSource: (id, kind) => switchDocument(() => desktopApi.relinkSource!(id, kind), false) } : {}),
    // This same-study picker takes the main-process document lock, but its
    // caller has already captured the source/plane and navigation intent.
    ...(desktopApi.labelsImportPreview ? { labelsImportPreview: (request) =>
      switchDocument(() => desktopApi.labelsImportPreview!(request), false, { preserveNavigationIntent: true }) } : {}),
    ...(desktopApi.setupNativeZoo ? { setupNativeZoo: (model, mode) => mode === "download"
      ? desktopApi.setupNativeZoo!(model, mode) : switchDocument(() => desktopApi.setupNativeZoo!(model, mode),
        false, { preserveNavigationIntent: true }) } : {}),
    ...(desktopApi.chooseCarePlanariaArchive ? { chooseCarePlanariaArchive: () =>
      switchDocument(() => desktopApi.chooseCarePlanariaArchive!(), false, { preserveNavigationIntent: true }) } : {}),
    ...(desktopApi.setupPlantSeg ? { setupPlantSeg: part =>
      switchDocument(() => desktopApi.setupPlantSeg!(part), false, { preserveNavigationIntent: true }) } : {}),
    ...(desktopApi.setupTapenade ? { setupTapenade: part =>
      switchDocument(() => desktopApi.setupTapenade!(part), false, { preserveNavigationIntent: true }) } : {}),
    ...(desktopApi.setupSpotiflow ? { setupSpotiflow: (...args) =>
      switchDocument(() => desktopApi.setupSpotiflow!(...args), false, { preserveNavigationIntent: true }) } : {}),
    ...(desktopApi.setupInstanSeg ? { setupInstanSeg: mode =>
      mode === "download" ? desktopApi.setupInstanSeg!(mode)
        : switchDocument(() => desktopApi.setupInstanSeg!(mode), false, { preserveNavigationIntent: true }) } : {}),
    ...(desktopApi.setupStarDist2D ? { setupStarDist2D: (part, modelId) => {
      const setup = () => modelId ? desktopApi.setupStarDist2D!(part, modelId) : desktopApi.setupStarDist2D!(part);
      return part === "download" ? setup() : switchDocument(setup, false, { preserveNavigationIntent: true });
    } } : {}),
    ...(desktopApi.importSpotiflow ? { importSpotiflow: (binding, model) =>
      switchDocument(() => desktopApi.importSpotiflow!(binding, model), false, { preserveNavigationIntent: true }) } : {}),
    ...(desktopApi.importOrganoidGraph ? { importOrganoidGraph: (binding, first, origin) =>
      switchDocument(() => desktopApi.importOrganoidGraph!(binding, first, origin), false, { preserveNavigationIntent: true }) } : {}),
    ...(desktopApi.convertStudyImage ? { convertStudyImage: (request) =>
      switchDocument(() => desktopApi.convertStudyImage!(request), false, { preserveNavigationIntent: true }) } : {}),
    ...(desktopApi.exportUsamHandoff ? { exportUsamHandoff: (request) =>
      switchDocument(() => desktopApi.exportUsamHandoff!(request), false, { preserveNavigationIntent: true }) } : {}),
    ...(desktopApi.importControlledMethod ? { importControlledMethod: () =>
      switchDocument(() => desktopApi.importControlledMethod!(), false, { preserveNavigationIntent: true }) } : {}),
    ...(desktopApi.reviewControlledMethodRights ? { reviewControlledMethodRights: (request) =>
      switchDocument(() => desktopApi.reviewControlledMethodRights!(request), false, { preserveNavigationIntent: true }) } : {}),
    ...(desktopApi.chooseControlledMethodOutput ? { chooseControlledMethodOutput: (request) =>
      switchDocument(() => desktopApi.chooseControlledMethodOutput!(request), false, { preserveNavigationIntent: true }) } : {}),
    ...(desktopApi.exportControlledMethodInput ? { exportControlledMethodInput: (request) =>
      switchDocument(() => desktopApi.exportControlledMethodInput!(request), false, { preserveNavigationIntent: true }) } : {}),
    ...(desktopApi.newSession ? { newSession: () => switchDocument(() => desktopApi.newSession!()) } : {}),
    // Working-list changes take the same main-process lock, but retain this
    // document's camera and the close/clear action's local undo receipt.
    ...(desktopApi.updateWorkspace ? { updateWorkspace: (request) =>
      switchDocument(() => desktopApi.updateWorkspace!(request), false) } : {}),
    ...(desktopApi.reorderSources ? { reorderSources: (request) =>
      desktopApi.reorderSources!(request) } : {}),
    ...(desktopApi.submitBatch ? { submitBatch: (tasks) =>
      switchDocument(() => desktopApi.submitBatch!(tasks), false) } : {}),
    ...(desktopApi.resumeBatch ? { resumeBatch: (id) =>
      switchDocument(() => desktopApi.resumeBatch!(id), false) } : {}),
    ...(desktopApi.retryBatch ? { retryBatch: (id) =>
      switchDocument(() => desktopApi.retryBatch!(id), false) } : {}),
    ...(desktopApi.exportSourceView ? { exportSourceView: (request) =>
      switchDocument(() => desktopApi.exportSourceView!(request), false) } : {}),
    ...(desktopApi.exportVolumeFigure ? { exportVolumeFigure: (request) =>
      switchDocument(() => desktopApi.exportVolumeFigure!(request), false) } : {}),
    ...(desktopApi.planDataExport ? { planDataExport: (request, key) => desktopApi.planDataExport!(request, key) } : {}),
    ...(desktopApi.exportDataPackage ? { exportDataPackage: (planJson, key) => desktopApi.exportDataPackage!(planJson, key) } : {}),
    ...(desktopApi.cancelDataExport ? { cancelDataExport: (key) => desktopApi.cancelDataExport!(key) } : {}),
    exportResult: (id, revisionHash, runId) =>
      switchDocument(() => desktopApi.exportResult(id, revisionHash, runId), false),
    ...(desktopApi.exportBatch ? { exportBatch: (bindings, options) =>
      switchDocument(() => desktopApi.exportBatch!(bindings, options), false) } : {}),
    ...(desktopApi.exportReviewPackage ? { exportReviewPackage: (bindings, options) =>
      switchDocument(() => desktopApi.exportReviewPackage!(bindings, options), false) } : {}),
    ...(desktopApi.inspectVendor ? { inspectVendor: () =>
      switchDocument(() => desktopApi.inspectVendor!(), false) } : {}),
    ...(desktopApi.convertVendor ? { convertVendor: (request) =>
      switchDocument(() => desktopApi.convertVendor!(request), false) } : {}),
  }), [desktopApi, switchDocument]);
  const source =
    snapshot?.sources.find((entry) => entry.id === sourceId) ?? null;
  const sourcePreparationKey = JSON.stringify([documentEpoch, source?.id, source?.sha256, source?.locator_state]);
  useEffect(() => {
    setModelScale("source");
    setModelDeclaration("");
  }, [source?.id, source?.sha256, documentEpoch]);
  const currentSourcePreparation = sourcePreparation?.key === sourcePreparationKey ? sourcePreparation : null;
  const welcomeReadError = (value: string | null) =>
    recentReadError && value === recentReadError ? null : value;
  const welcomeError = error ?? welcomeReadError(restoreError) ?? welcomeReadError(sessionReadError);
  const displayedError = error ?? restoreError ?? sessionReadError ?? currentSourcePreparation?.error;
  const dismissDisplayedError = () => {
    if (error) setError(null);
    else if (restoreError) setRestoreError(null);
    else if (sessionReadError) setSessionReadError(null);
    else setSourcePreparation((previous) => previous ? { ...previous, error: null } : null);
  };
  const sourceResults = useMemo(() => snapshot?.results.filter((item) => item.source_id === sourceId) ?? [], [snapshot?.results, sourceId]);
  useLayoutEffect(() => {
    const header = toolHeaderRef.current;
    if (!presenting || !header) return;
    const update = () => {
      const height = header.getBoundingClientRect().height;
      if (height > 0) header.parentElement?.style.setProperty("--research-tool-header-height", `${height}px`);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(header);
    return () => observer.disconnect();
  }, [presenting, source?.id, tab, preferences.textSize, preferences.font]);
  const resultDiscriminators = useMemo(() => resultRowDiscriminators(sourceResults), [sourceResults]);
  const canFindResults = Boolean(api.searchResults && snapshot?.project.project_id && presenting);
  useEffect(() => {
    if (!canFindResults || documentSwitching) return;
    const find = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || event.isComposing || !(event.metaKey || event.ctrlKey) ||
          event.altKey || !event.shiftKey || event.key.toLowerCase() !== "f" || document.querySelector("dialog[open], [aria-modal=true]")) return;
      event.preventDefault();
      setResultSearch(studyEpoch);
    };
    window.addEventListener("keydown", find);
    return () => window.removeEventListener("keydown", find);
  }, [canFindResults, studyEpoch, documentSwitching]);
  const resultsById = useMemo(() => new Map(snapshot?.results.map((item) => [item.id, item])), [snapshot?.results]);
  const numberScope = `${documentEpoch}:${source?.id}:${source?.sha256}`;
  const reportSourceViewportSize = useCallback((size: { width: number; height: number }) => {
    setSourceViewportSize((previous) => previous?.scope === numberScope && previous.width === size.width && previous.height === size.height
      ? previous : { scope: numberScope, ...size });
  }, [numberScope]);
  const numberKey = `${numberScope}:${numberResetEpoch}`;
  const preprocessEditor = usePreprocessingEditor(recipe, setRecipe, numberKey);
  const externalNumbersInvalid = Object.keys(invalidNumberForms).some((key) => key.startsWith(`${numberScope}:`));
  const configurationValid = preprocessEditor.valid && !externalNumbersInvalid;
  const reportNumberValidity = useCallback((form: string, valid: boolean) => {
    const key = `${numberScope}:${form}`;
    setInvalidNumberForms((previous) => {
      if (!valid) return previous[key] ? previous : { ...previous, [key]: true };
      if (!previous[key]) return previous;
      const { [key]: _restored, ...next } = previous;
      return next;
    });
  }, [numberScope]);
  const restoreAppliedNumbers = () => {
    setInvalidNumberForms((previous) => Object.fromEntries(Object.entries(previous).filter(([key]) => !key.startsWith(`${numberScope}:`))));
    setNumberResetEpoch((value) => value + 1);
    setError((current) => current === PREPROCESS_INTERRUPTED ? null : current);
  };
  const sourceIsChanging = Boolean(source && (projectionSourceId.current !== source.id || projectionSourceSha256.current !== source.sha256));
  const resolvedProjection =
    sourceIsChanging ? "plane" : projection;
  const maxViewPixels = source ? maxNativeViewPixels(source) : undefined;
  const sourceMeta = useMemo(
    () => (source ? meta(source) : null),
    [source?.id, source?.sha256, source?.locator_state],
  );
  const isRgb = sourceMeta?.sample_semantics === "RGB" || sourceMeta?.sample_semantics === "RGBA";
  const rawVolumeUnavailable = source ? rawVolumeUnavailableReason(source) : null;
  // A 3D scene can be saved only after this exact source's display store exists.
  const canOpenRawVolume = currentSourcePreparation?.phase === "ready" && !rawVolumeUnavailable;
  const dimensions =
    sourceMeta?.levels?.find((level) => level.index === selection.level)
      ?.dimensions ??
    sourceMeta?.dimensions ??
    null;
  const reorderQueue = useRef<Promise<unknown>>(Promise.resolve());
  const adopt = useCallback((next: ResearchSnapshot | null, preferredId?: string | null) => {
    if (!next) return; // Cancelled pickers never replace an open document.
    setRestoreError(null);
    setSnapshot((previousSnapshot) => {
      const prevIds = new Set(previousSnapshot?.sources.map((s) => s.id) ?? []);
      const newlyAdded = next.sources.find((s) => !prevIds.has(s.id));
      const preferred = preferredId ?? (!previousSnapshot ? initialSource.current : undefined);
      const targetId = preferred
        ? (next.sources.find((s) => s.id === preferred)?.id ?? null)
        : newlyAdded?.id;

      setSourceId((previous) => {
        const nextId = targetId ?? (next.sources.some((item) => item.id === previous)
          ? previous
          : (next.sources[0]?.id ?? null));

        if (nextId) {
          if (targetId) {
            setSelectedSourceIds([nextId]);
            setSelectionAnchorId(nextId);
            setSelectionPivotIds([nextId]);
          } else {
            setSelectedSourceIds((prevSelected) => {
              const valid = prevSelected.filter((id) => next.sources.some((s) => s.id === id));
              return valid.length > 0 ? valid : [nextId];
            });
            setSelectionAnchorId((prevAnchor) =>
              prevAnchor && next.sources.some((s) => s.id === prevAnchor) ? prevAnchor : nextId,
            );
          }
        } else {
          setSelectedSourceIds([]);
          setSelectionAnchorId(null);
          setSelectionPivotIds([]);
        }
        return nextId;
      });
      return next;
    });
  }, []);

  const compute = useResearchCompute({ api, projectId: snapshot?.project.project_id, scope: studyEpoch,
    enabled: Boolean(snapshot?.operations.remote_analysis_plan), suspended: documentSwitching || !presenting,
    onAttached: async () => {
      const expectedProject = snapshot?.project.project_id;
      const next = await api.getSnapshot();
      if (!documentSwitch.current && next?.project.project_id === expectedProject) adopt(next);
    } });
  const remoteJobCount = compute.runs.filter(activeComputeRun).length;
  const localJobCount = snapshot?.jobs.filter(job => ["running", "queued"].includes(job.state)).length ?? 0;

  const persistSourceOrder = useCallback((nextSources: ResearchSource[]) => {
    if (!snapshot) return;
    const previous = snapshot;
    setSnapshot({ ...snapshot, sources: nextSources });
    onSourcesReorder?.(nextSources);
    if (!api.reorderSources) return;
    reorderQueue.current = reorderQueue.current.then(async () => {
      try {
        const next = await api.reorderSources!({
          expected_revision: snapshot.workspace?.revision ?? 0,
          sources: nextSources.map(({ id, sha256 }) => ({ id, sha256 })),
        });
        adopt(next);
      } catch (caught) {
        const restored = await desktopApi.getSnapshot().catch(() => null);
        adopt(restored ?? previous);
        setError(message(caught, "Could not save the image order."));
      }
    });
  }, [adopt, api, desktopApi, onSourcesReorder, snapshot]);

  useEffect(() => {
    if (!snapshot?.sources?.length) {
      if (selectedSourceIds.length > 0) setSelectedSourceIds([]);
      return;
    }
    const available = new Set(snapshot.sources.map((s) => s.id));
    const pruned = selectedSourceIds.filter((id) => available.has(id));
    if (pruned.length === 0) {
      const fallback = sourceId && available.has(sourceId) ? sourceId : snapshot.sources[0].id;
      setSelectedSourceIds([fallback]);
      setSelectionAnchorId(fallback);
      setSelectionPivotIds([fallback]);
    } else if (pruned.length !== selectedSourceIds.length) {
      setSelectedSourceIds(pruned);
      setSelectionPivotIds(pruned);
      if (selectionAnchorId && !available.has(selectionAnchorId)) {
        setSelectionAnchorId(pruned[0]);
      }
    }
  }, [snapshot?.sources, sourceId]);

  const handleSourceClick = useCallback(
    async (item: ResearchSource, event: React.MouseEvent, visibleSourceIds?: string[]) => {
      if (!snapshot) return;
      if (item.id !== sourceId && (volumeBridge.current || volumeHandle.current)) {
        try { await volumeSceneFlush.current(); }
        catch (caught) { setError(message(caught, "Save the current 3D view before switching sources.")); return; }
      }
      const allIds = visibleSourceIds ?? snapshot.sources.map((s) => s.id);
      const clickedId = item.id;
      const clickedIndex = allIds.indexOf(clickedId);
      const anchorIndex = selectionAnchorId ? allIds.indexOf(selectionAnchorId) : -1;
      if (event.metaKey || event.ctrlKey) {
        const next = selectedSourceIds.includes(clickedId)
          ? selectedSourceIds.filter((id) => id !== clickedId)
          : [...selectedSourceIds, clickedId];
        if (!next.length) next.push(clickedId);
        setSelectedSourceIds(next);
        setSelectionAnchorId(clickedId);
        setSelectionPivotIds(next);
      } else if (event.shiftKey && anchorIndex >= 0 && clickedIndex >= 0) {
        const rangeIds = allIds.slice(Math.min(anchorIndex, clickedIndex), Math.max(anchorIndex, clickedIndex) + 1);
        setSelectedSourceIds(Array.from(new Set([...selectionPivotIds, ...rangeIds])));
      } else {
        setSelectedSourceIds([clickedId]);
        setSelectionAnchorId(clickedId);
        setSelectionPivotIds([clickedId]);
      }
      if (clickedId !== sourceId) {
        largeNavigationIntent.current++;
        largeSelectionIntent.current++;
        setProjection("plane");
        setSourceId(clickedId);
      }
    },
    [snapshot, selectedSourceIds, selectionAnchorId, selectionPivotIds, sourceId],
  );

  const toggleSourceSelection = useCallback((item: ResearchSource) => {
    const next = selectedSourceIds.includes(item.id) ? selectedSourceIds.filter(id => id !== item.id) : [...selectedSourceIds, item.id];
    if (!next.length) next.push(item.id);
    setSelectedSourceIds(next); setSelectionAnchorId(item.id); setSelectionPivotIds(next);
  }, [selectedSourceIds]);

  const [workspaceUndo, setWorkspaceUndo] = useState<{
    message: string;
    request: ResearchWorkspaceChange;
  } | null>(null);

  const handleCloseSelectedSources = useCallback(async () => {
    if (!snapshot || !api.updateWorkspace || documentSwitching) return;
    const targetIds = selectedSourceIds.length > 0 ? selectedSourceIds : (source ? [source.id] : []);
    if (targetIds.length === 0) return;
    const sourcesToClose = snapshot.sources.filter((s) => targetIds.includes(s.id));
    if (sourcesToClose.length === 0) return;
    if ((volumeBridge.current || volumeHandle.current) && sourcesToClose.some(item => item.id === sourceId)) {
      try { await volumeSceneFlush.current(); }
      catch (caught) { setError(message(caught, "Save the current 3D view before removing this source.")); return; }
    }
    largeNavigationIntent.current++;
    largeSelectionIntent.current++;

    const workspace = snapshot.workspace ?? { revision: 0, closed_sources: [], hidden_results: [] };
    const request: ResearchWorkspaceChange = {
      expected_revision: workspace.revision,
      sources: sourcesToClose.map((s) => ({ id: s.id, sha256: s.sha256, visible: false })),
      results: [],
    };

    setBusy("Removing images from workspace");
    try {
      const next = await api.updateWorkspace(request);
      if (!next.workspace || next.workspace.revision !== request.expected_revision + 1) {
        throw new Error("The saved working list did not match this change. Reopen the study to verify it.");
      }
      // updateWorkspace has paused and flushed the current store before the
      // workspace boundary. Retire it only after the close is acknowledged;
      // dropping it earlier leaves its debounce timer free to race an undo.
      if (sourcesToClose.some(item => item.id === sourceId)) {
        viewStore.current?.discard();
        viewStore.current = null;
        projectionSourceId.current = null;
        projectionSourceLocatorState.current = null;
        setViewSettingsReady(false);
        displayToken.current++;
        resultLoadToken.current++;
        void api.cancelView?.();
        rawVolumeToken.current++;
        setRawVolume(null);
        setRawVolumeOpen(false);
        setSurfaceOpen(false);
        if (next.sources.length === 0) {
          setImage(null); setOrthogonalCrop(null); setResultId(null); setResultView(null);
          setRows([]); setSelectedRow(null); setCorrectionPoints([]); setRedoStack([]);
        }
      }
      const count = sourcesToClose.length;
      const msg = count === 1 ? `Closed "${sourcesToClose[0].name}".` : `Closed ${count} images.`;
      setWorkspaceUndo({
        message: msg,
        request: {
          expected_revision: next.workspace.revision,
          sources: sourcesToClose.map((s) => ({ id: s.id, sha256: s.sha256, visible: true })),
          results: [],
        },
      });

      adopt(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not remove images from workspace.");
    } finally {
      setBusy(null);
    }
  }, [snapshot, api, documentSwitching, selectedSourceIds, source, sourceId, adopt]);

  const handleWorkspaceUndo = useCallback(async () => {
    if (!workspaceUndo || !api.updateWorkspace || busy !== null || documentSwitching) return;
    setBusy("Restoring images");
    try {
      const next = await api.updateWorkspace(workspaceUndo.request);
      setWorkspaceUndo(null);
      adopt(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not restore images.");
    } finally {
      setBusy(null);
    }
  }, [workspaceUndo, api, busy, documentSwitching, adopt]);

  useEffect(() => {
    if (!presenting) return;
    const handleSelectChange = (event: Event) => {
      if (event.target instanceof HTMLSelectElement) {
        event.target.blur();
      }
    };
    document.addEventListener("change", handleSelectChange, true);
    return () => {
      document.removeEventListener("change", handleSelectChange, true);
    };
  }, [presenting]);

  const handleSourcesResizeStart = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = sourcesWidthRef.current;
    setIsDraggingSources(true);

    const onPointerMove = (ev: PointerEvent) => {
      const delta = ev.clientX - startX;
      const newWidth = Math.max(160, Math.min(500, Math.round(startWidth + delta)));
      setSourcesWidth(newWidth);
    };

    const onPointerUp = () => {
      setIsDraggingSources(false);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerUp);
      try {
        localStorage.setItem("loci-research-sources-width", String(sourcesWidthRef.current));
      } catch {}
    };

    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerUp);
  };

  const handleSourcesResizeKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      const newWidth = Math.max(160, sourcesWidth - 10);
      setSourcesWidth(newWidth);
      try {
        localStorage.setItem("loci-research-sources-width", String(newWidth));
      } catch {}
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      const newWidth = Math.min(500, sourcesWidth + 10);
      setSourcesWidth(newWidth);
      try {
        localStorage.setItem("loci-research-sources-width", String(newWidth));
      } catch {}
    }
  };
  const report = useCallback(
    async <T,>(
      work: () => Promise<T>,
      fallback: string,
      isCurrent: () => boolean = () => true,
    ): Promise<T | undefined> => {
      try {
        return await work();
      } catch (caught) {
        if (isCurrent()) setError(message(caught, fallback));
        return undefined;
      }
    },
    [],
  );
  const resetEmptyDrop = useCallback(() => {
    emptyDropDepth.current = 0;
    setEmptyDropActive(false);
  }, []);
  const createEmptyStudy = async (destination?: "Vendor import") => {
    if (documentSwitch.current || busy !== null) return;
    resetEmptyDrop();
    setError(null);
    setBusy("creating study");
    try {
      const created = await api.createStudy();
      if (!created) return;
      adopt(created);
      if (destination) await openWorkbenchTab(destination);
    } catch (caught) {
      setError(message(caught, "Could not create the study. Choose a new location or open a saved study."));
    } finally {
      setBusy(null);
    }
  };
  useEffect(() => {
    if (!presenting) return;
    const reset = () => resetEmptyDrop();
    window.addEventListener("dragend", reset);
    window.addEventListener("blur", reset);
    return () => {
      emptyDropDepth.current = 0;
      window.removeEventListener("dragend", reset);
      window.removeEventListener("blur", reset);
    };
  }, [presenting, resetEmptyDrop]);
  useEffect(() => {
    if (snapshot) resetEmptyDrop();
  }, [snapshot, resetEmptyDrop]);
  const shownSelection = useMemo(
    () => {
      const selected = sourceIsChanging
        ? { ...selection, level: 0, z_stop: undefined }
        : selection;
      return dimensions
        ? clamp(selected, dimensions)
        : selected;
    },
    [selection, dimensions, maxViewPixels, sourceIsChanging],
  );
  const transmittedScope = source && segmentationFamily === "transmitted-light" && viewSettingsReady &&
    !documentSwitching && !sourceIsChanging && source.locator_state !== "relink-required"
    ? JSON.stringify([exportDraftStudy, source.id, source.sha256, transmittedPlaneKey(shownSelection), recipe.working_bytes])
    : null;
  const rememberTransmitted = useCallback((checked: ResearchRecipe | null) => {
    setTransmittedGrant(checked && transmittedScope ? { scope: transmittedScope, recipe: checked } : null);
  }, [transmittedScope]);
  useLayoutEffect(() => {
    if (transmittedGrant && transmittedGrant.scope !== transmittedScope) setTransmittedGrant(null);
  }, [transmittedGrant, transmittedScope]);
  const transmittedRecipe = transmittedGrant?.scope === transmittedScope ? transmittedGrant.recipe : null;
  const channels = useMemo(() => rgbChannelsForPlane(channelSettings, isRgb, shownSelection.c),
    [channelSettings, isRgb, shownSelection.c]);
  const defaultChannels = useMemo(() => rgbChannelsForPlane(sourceDefaultChannels, isRgb, shownSelection.c),
    [sourceDefaultChannels, isRgb, shownSelection.c]);
  const setChannels = useCallback((update: SetStateAction<Channel[]>) => {
    setChannelSettings((previous) => typeof update === "function"
      ? update(rgbChannelsForPlane(previous, isRgb, shownSelection.c)) : update);
  }, [isRgb, shownSelection.c]);
  const viewPersistRef = useRef({
    presenting,
    assistantFollowing,
    assistantFollowBusy,
    viewSettingsReady,
    channels,
    sourceId: source?.id,
    sourceSha256: source?.sha256,
    interpretation,
    projection,
    shownSelection,
    rgbMapping,
  });
  viewPersistRef.current = {
    presenting,
    assistantFollowing,
    assistantFollowBusy,
    viewSettingsReady,
    channels,
    sourceId: source?.id,
    sourceSha256: source?.sha256,
    interpretation,
    projection,
    shownSelection,
    rgbMapping,
  };
  const handleViewportCamera = useCallback((camera: Camera) => {
    viewCameraRef.current = camera;
    setControlledViewCamera((current) => (current ? null : current));
    const persist = viewPersistRef.current;
    if (!persist.presenting || persist.assistantFollowing || persist.assistantFollowBusy) return;
    if (
      persist.viewSettingsReady &&
      persist.channels.length &&
      persist.sourceId &&
      projectionSourceId.current === persist.sourceId
    ) {
      const adopted = batchViewAdoption.current;
      if (
        adopted?.sourceId === persist.sourceId &&
        adopted.sourceSha256 === persist.sourceSha256 &&
        adopted.channels === persist.channels
      ) {
        return;
      }
      viewStore.current?.save({
        interpretation: persist.interpretation,
        channels: persist.channels,
        projection: persist.projection,
        selection: persist.shownSelection,
        camera,
        rgb_mapping: persist.rgbMapping,
      });
    }
  }, []);
  const selectSourcePlane = (next: ResearchSelection) => {
    if (!viewSettingsReady || sourceIsChanging || documentSwitching) return;
    if (isRgb && next.c !== shownSelection.c) {
      setResultId(null); setResultView(null); setImage(null); setOrthogonalCrop(null);
    }
    setSelection(next);
  };
  const selectionScope = JSON.stringify([documentEpoch, source?.id, source?.sha256, shownSelection]);
  const organoidViewScope = `${selectionScope}:${resolvedProjection}`;
  const organoidOnPlane = tab === "Temporal" && organoidFocus?.scope === organoidViewScope &&
    organoidFocus.t === shownSelection.t && organoidFocus.c === shownSelection.c &&
    organoidFocus.z === shownSelection.z && resolvedProjection === "plane";
  const spotBinding = source ? spotPlane(source, shownSelection, resolvedProjection) : "Open a native scalar image.";
  const detectedPlane = useMemo(() => spotBinding, [JSON.stringify(spotBinding)]);
  const zooModel = tab === "Phase-contrast cells" ? "livecell" : tab === "Embryo boundaries" ? "embryo" : null;
  const [starModelId, setStarModelId] = useState<StarDist2DId>(STARDIST2D_DEFAULT_ID);
  const [microsamModelId, setMicrosamModelId] = useState<MicrosamId>(MICROSAM_ID);
  const microsamTab = tab === "µSAM box prompt";
  const showingDetectorPlane = tab === "Detected points" || tab === "2D nuclei" || tab === "3D plant cells" || tab === "3D restoration" || Boolean(zooModel) || microsamTab;
  const microsamScope = JSON.stringify([documentEpoch, source?.id, source?.sha256,
    shownSelection.t, shownSelection.c, shownSelection.z, shownSelection.level]);
  const liveMicrosam = useRef({ scope: microsamScope, microsamModelId, source, selection: shownSelection });
  liveMicrosam.current = { scope: microsamScope, microsamModelId, source, selection: shownSelection };
  const [microsamPrompt, setMicrosamPrompt] = useState<{ scope: string; box: MicrosamBox } | null>(null);
  const microsamBox = microsamPrompt?.scope === microsamScope ? microsamPrompt.box : null;
  const microsamRegion = useMemo(() => microsamBox ? microsamRegionFromBox(microsamBox) : null, [microsamBox]);
  const detectorChannels = useMemo(() => channels.map(channel => ({ ...channel, visible: channel.channel === shownSelection.c })), [channels, shownSelection.c]);
  const detectedScope = exportDraftStudy + selectionScope;
  const [spotModelId, setSpotModelId] = useState<SpotiflowId>(SPOTIFLOW_DEFAULT_ID);
  const spotScope = JSON.stringify([detectedScope, spotModelId]);
  const liveSpotModel = useRef(spotModelId);
  liveSpotModel.current = spotModelId;
  const [detectedLayer, setDetectedLayer] = useState<{ scope: string; overlay: SpotPointOverlay | null } | null>(null);
  const showDetectedLayer = useCallback((overlay: SpotPointOverlay | null) => setDetectedLayer({ scope: spotScope, overlay }), [spotScope]);
  const [spotPreview, setSpotPreview] = useState<{ scope: string; data: SpotiflowPreview } | null>(null);
  const showSpotPreview = useCallback((data: SpotiflowPreview | null) => {
    setSpotPreview(prev => data ? { scope: spotScope, data } : prev?.scope === spotScope ? null : prev);
  }, [spotScope]);
  const sourcePlaneReady = Boolean(presenting && source && viewSettingsReady && !sourceIsChanging &&
    !documentSwitching && source.locator_state !== "relink-required" && !assistantFollowing && !assistantFollowBusy &&
    !rawVolumeOpen && !abCompareMode && !surfaceOpen);
  const drawingAnalysisRegion = Boolean(sourcePlaneReady && !resultId && regionDrawing?.tab === tab &&
    regionDrawing.scope === selectionScope);
  if (regionDrawing && !drawingAnalysisRegion) setRegionDrawing(null);
  const selectDrawnRegion = useCallback((region: Pick<ResearchSelection, "x" | "y" | "width" | "height">) => {
    if (!regionDrawing) return;
    if (regionDrawing.tab === "µSAM box prompt") {
      const { source: activeSource, selection: activePlane, scope } = liveMicrosam.current;
      if (!activeSource) return;
      const plane = microsamPlane(activeSource, activePlane);
      const box = microsamBoxFromRegion(region);
      if (typeof plane === "string" || !validMicrosamBox(box, plane)) {
        setError("Draw a box at least two pixels wide and high within the native plane.");
        return;
      }
      setError(null);
      setMicrosamPrompt({ scope, box });
    } else setSelection((previous) => ({ ...previous, ...region, level: 0 }));
    setRegionDrawing(null);
  }, [regionDrawing]);
  const liveSelectionScope = useRef(selectionScope);
  const labelImportBusyOwner = useRef<{ owner: string; message: string } | null>(null);
  liveSelectionScope.current = selectionScope;
  const inProcess = tab === "Process";
  const drawingPreprocessRegion = inProcess && drawingAnalysisRegion;
  const previewInputs = { selectionScope, recipe, regionDrawing, configurationValid, sourcePlaneReady, inProcess, resultId };
  const [preprocessContext, setPreprocessContext] = useState({ ...previewInputs, revision: 0 });
  const resultChanged = preprocessContext.resultId !== resultId;
  const previewInvalidated = preprocessContext.selectionScope !== selectionScope || preprocessContext.recipe !== recipe ||
    preprocessContext.regionDrawing !== regionDrawing || preprocessContext.configurationValid !== configurationValid ||
    preprocessContext.sourcePlaneReady !== sourcePlaneReady || (preprocessContext.inProcess && !inProcess) ||
    (resultChanged && Boolean(resultId));
  if (previewInvalidated || resultChanged || preprocessContext.inProcess !== inProcess) {
    // Starting a detached preview can enter Process and replace the displayed result.
    setPreprocessContext({ ...previewInputs, revision: preprocessContext.revision + Number(previewInvalidated) });
    if (previewInvalidated && imageOverride?.preprocessRevision !== undefined) setImageOverride(null);
  }
  const preprocessVisible = inProcess && sourcePlaneReady && configurationValid;
  const showingPreprocessPreview = imageOverride?.preprocessRevision !== undefined && preprocessVisible && !resultId &&
    imageOverride.preprocessRevision === preprocessContext.revision;
  const image = imageOverride?.preprocessRevision === undefined || showingPreprocessPreview ? imageOverride?.image ?? null : null;
  const livePreprocess = useRef({ revision: preprocessContext.revision, visible: preprocessVisible });
  useLayoutEffect(() => {
    livePreprocess.current = { revision: preprocessContext.revision, visible: preprocessVisible };
  }, [preprocessContext.revision, preprocessVisible]);
  const volume = orthogonalCrop?.scope === selectionScope ? orthogonalCrop.value : null;
  const annotationState = useAnnotationDrafts(documentEpoch, snapshot?.sources ?? [], source, shownSelection,
    tab === "Epidermis" ? "epidermis" : "general");
  const { tool: annotationTool, setTool: setAnnotationTool, points: annotationDraft, setPoints: setAnnotationDraft } = annotationState;
  const isAnnotating = tab === "Annotate" || tab === "Epidermis";
  const annotationCoordinatesAvailable = sourcePlaneReady && resolvedProjection === "plane" && !resultId && !image;
  const showRawAnnotationPlane = () => {
    setResultId(null); setResultView(null); setImage(null); setOrthogonalCrop(null);
    setProjection("plane");
  };
  const updateViewportDraft = useCallback((points: ImagePoint[]) => {
    // A viewport abort reports its old gesture after announcing that the new plane
    // is not ready. Never write those old coordinates into the new plane's slot.
    if (annotationViewportReady.current) setAnnotationDraft(points);
  }, [setAnnotationDraft]);
  const autoPlaneKey = `${source?.id}:${source?.sha256}:${shownSelection.t}:${shownSelection.z}:${shownSelection.c}`;
  const autoPlaneRef = useRef(autoPlaneKey);
  autoPlaneRef.current = autoPlaneKey;
  const autoRequestToken = useRef(0);
  const sourceLevels = useMemo(
    () => sourceMeta?.levels ?? (sourceMeta?.dimensions
      ? [{ index: 0, dimensions: sourceMeta.dimensions }]
      : []),
    [sourceMeta],
  );
  useEffect(() => {
    let active = true;
    const scope = currentStudyScope.current;
    const attempt = restoreAttempt.current;
    const isCurrent = () => active && scope === currentStudyScope.current && attempt === restoreAttempt.current;
    workspaceRestore.current = api.getSnapshot().then(next => {
      if (!isCurrent()) return;
      setRestoreError(null);
      adopt(next);
    }).catch(caught => {
      if (isCurrent()) setRestoreError(message(caught, "Could not restore this study."));
    });
    return () => { active = false; };
  }, [api, adopt]);
  useEffect(() => {
    if (!visible || !returnRequest || completedReturn === returnRequest) return;
    let current = true;
    workspaceRestore.current = report(async () => {
      const next = await api.getSnapshot();
      if (!current) return;
      const previous = latestSnapshot.current;
      const changedStudy = Boolean(previous && previous.project.project_id !== next?.project.project_id);
      if (changedStudy) {
        viewStore.current?.discard();
        viewStore.current = null;
        projectionSourceId.current = null;
        displayToken.current++;
        setViewSettingsReady(false);
        setDocumentEpoch((value) => value + 1);
        setStudyEpoch((value) => value + 1);
        setRecipe(DEFAULT_RECIPE);
      }
      const target = returnRequest.target;
      const exactSource = target && next?.sources.find((item) => item.id === target.sourceId && item.sha256 === target.sourceSha256);
      const { sourceId, resultId } = workspaceSelection.current;
      const previousSource = previous?.sources.find((item) => item.id === sourceId);
      const retainedSource = next?.sources.find((item) => item.id === sourceId && item.sha256 === previousSource?.sha256);
      const nextSource = exactSource ?? retainedSource;
      const changedSource = !retainedSource || nextSource !== retainedSource;
      if (changedStudy || changedSource) {
        setImage(null);
        pendingStudyNavigation.current = null;
        setPendingResultNavigation(null);
        setPendingAgentSource(null);
        setSharedPreview(null);
      }
      const activeResult = previous?.results.find((item) => item.id === resultId);
      const resultRetained = activeResult && next?.results.some((item) =>
        item.id === activeResult.id && item.revision_hash === activeResult.revision_hash &&
        item.source_id === activeResult.source_id && item.source_sha256 === activeResult.source_sha256);
      if (changedStudy || changedSource || (resultId && !resultRetained)) {
        resultLoadToken.current++;
        resultViewToken.current++;
        objectPickToken.current++;
        setResultId(null);
        setResultView(null);
        setRows([]);
        setSelectedRow(null);
        setPopulationObject(null);
        setCorrectionPreview(null);
        setRedoStack([]);
      }
      if (next) {
        adopt(next, nextSource?.id);
        // An explicit reopen from the detached controls can keep the project ID and replace the native binding.
        setAgentBindingEpoch(epoch => epoch + 1);
      } else setSnapshot(null);
    }, "Could not refresh the study after returning to the workspace.", () => current)
      .finally(() => { if (current) setCompletedReturn(returnRequest); });
    return () => { current = false; };
  }, [visible, returnRequest, completedReturn, api, adopt, report]);
  useLayoutEffect(() => {
    if (!presenting) {
      annotationViewportReady.current = false;
      setSourceAnnotations([]);
    }
  }, [presenting]);
  useEffect(() => {
    if (!presenting) return;
    let current = true;
    void api.sessionState?.().then(state => {
      if (current) { setSession(state); setSessionReadError(null); }
    }).catch(caught => {
      if (current) setSessionReadError(message(caught, "Could not inspect session recovery."));
    });
    return () => { current = false; };
  }, [presenting, api, snapshot?.project, recoveryAttempt]);
  const openImages = useCallback(async (kind: "files" | "folder" | "dicom" | "ome_zarr" = "files") => {
    resetEmptyDrop();
    setBusy("opening images");
    const output = await report(() => api.openImages ? api.openImages(kind) : api.addSources(kind === "folder" ? "files" : kind), "Could not open these images.");
    if (output) {
      const previous = new Set(snapshot?.sources.map((item) => item.id));
      const added = output.sources.find((item) => !previous.has(item.id)) ?? output.sources[output.sources.length - 1];
      adopt(output, added?.id);
    }
    setBusy(null);
  }, [api, report, snapshot?.sources, adopt, resetEmptyDrop]);
  const openVolumeImage = async () => {
    const open = openingDesktopApi.openVolumeImage;
    if (!open || busy || documentSwitch.current || directOpenPending.current) return;
    const inFlight = Symbol();
    directOpenPending.current = inFlight;
    resetEmptyDrop();
    setBusy("opening 3D image");
    let previewRequestId: string | undefined;
    try {
      await workspaceRestore.current;
      if (directOpenPending.current !== inFlight) return;
      const previousSnapshot = latestSnapshot.current;
      await report(() => switchDocument(async () => {
        previewRequestId = openingPreview.begin();
        const receipt = await (previewRequestId
          ? open.call(openingDesktopApi, previewRequestId)
          : open.call(openingDesktopApi));
        if (!receipt || directOpenPending.current !== inFlight) return null;
        const { snapshot: next, imported_sources: bindings } = receipt;
        const binding = Array.isArray(bindings) && bindings.length === 1 ? bindings[0] : undefined;
        const target = binding ? next.sources.find((item) =>
          item.id === binding.id && item.sha256 === binding.sha256) : undefined;
        if (!target) {
          adopt(next, sourceId);
          setError("The import did not identify one image for 3D. Select an image in the study to continue.");
          return receipt;
        }
        const zarrMetadata = target.metadata as ResearchSource["metadata"] & {
          ome_zarr?: { session_inventory_sha256?: string };
        };
        const inventory = zarrMetadata.ome_zarr?.session_inventory_sha256;
        const verifiedInventory = typeof inventory === "string" && /^[0-9a-f]{64}$/.test(inventory) ? inventory : undefined;
        // The successful switch forces fresh display preparation, even for the
        // same source ID. Only that preparation can consume this opening intent.
        const openingTarget: VolumeOpeningTarget = {
          documentEpoch: documentEpoch + 1, projectId: next.project.project_id,
          sourceId: target.id, sourceSha256: target.sha256, navigation: largeNavigationIntent.current,
        };
        const keepPreview = target.source_kind === "ome_zarr" && target.locator_state !== "relink-required" &&
          !rawVolumeUnavailableReason(target);
        const previewInventory = openingPreview.finish(previewRequestId, verifiedInventory, keepPreview ? openingTarget : undefined);
        const previewChanged = previewInventory && verifiedInventory && previewInventory !== verifiedInventory;
        const previouslyRegistered = (item: Pick<ResearchSource, "id" | "sha256">) =>
          item.id === target.id && item.sha256 === target.sha256;
        const newSource = !previousSnapshot?.sources.some(previouslyRegistered) &&
          !previousSnapshot?.workspace?.closed_sources.some(previouslyRegistered);
        pendingVolumeOpen.current = { ...openingTarget, newSource };
        setError(previewChanged ? "The source changed during verification. Opened the verified source." : null);
        setRawVolumeOpen(false);
        setRawVolume(null);
        setRawVolumeError(null);
        rawVolumeToken.current++;
        setAbCompareMode(false);
        setTab("Display");
        setFocusedPanel(null);
        adopt(next, target.id);
        return receipt;
      }), "Could not open the selected image for 3D.");
    } finally {
      openingPreview.finish(previewRequestId);
      if (directOpenPending.current === inFlight) {
        directOpenPending.current = null;
        setBusy(null);
      }
    }
  };
  const openLegacy = useCallback(async () => {
    resetEmptyDrop();
    if (!api.importLegacyProject) { onBack(); return; }
    setBusy("opening project");
    const output = await report(() => api.importLegacyProject!(), "Could not open this project.");
    if (output) adopt(output.snapshot);
    setBusy(null);
  }, [api, report, adopt, onBack, resetEmptyDrop]);
  const nativeCommandState = useRef({ busy, documentSwitching, openImages, api, report, adopt });
  nativeCommandState.current = { busy, documentSwitching, openImages, api, report, adopt };
  useEffect(() => {
    if (!visible) return;
    let active = true;
    const unsubscribe = subscribeWorkbenchCommands((command: WorkbenchCommand) => {
      const state = nativeCommandState.current;
      if (nativeCommandPending.current || state.busy || state.documentSwitching || documentSwitch.current) return;
      nativeCommandPending.current = true;
      void (async () => {
        await workspaceRestore.current;
        if (!active) return;
        const current = nativeCommandState.current;
        if (current.busy || current.documentSwitching || documentSwitch.current) return;
        if (command === "open-images" || command === "open-folder") await current.openImages(command === "open-folder" ? "folder" : "files");
        else if (command === "open-study") await current.report(() => current.api.openStudy().then(current.adopt), "Could not open this study.");
        else if (current.api.saveAs) await current.report(() => current.api.saveAs!().then(current.adopt), "Could not save this study.");
      })().finally(() => { nativeCommandPending.current = false; });
    });
    return () => { active = false; unsubscribe(); };
  }, [visible]);
  useEffect(() => {
    if (!presenting) {
      // A layout restore can detach before display preparation has finished.
      if (!viewStore.current) {
        displayToken.current++;
        projectionSourceId.current = null;
      }
      return;
    }
    const directOpen = pendingVolumeOpen.current?.documentEpoch === documentEpoch ? pendingVolumeOpen.current : null;
    if (directOpen) pendingVolumeOpen.current = null;
    if (!source) {
      displayToken.current++;
      setRawVolumeOpen(false);
      setSurfaceOpen(false);
      setRawVolume(null);
      setOrthogonalCrop(null);
      return;
    }
    if (!dimensions) return;
    const currentLocatorState = source.locator_state ?? "ok";
    if (source.locator_state === "relink-required") {
      setSourcePreparation(null);
      projectionSourceId.current = source.id;
      projectionSourceSha256.current = source.sha256;
      projectionSourceLocatorState.current = "relink-required";
      const previousStore = viewStore.current;
      previousStore?.discard();
      viewStore.current = null;
      setSourceAnnotations([]);
      setRawVolumeOpen(false); setRawVolume(null); setVolumeDisplay({ renderMode: "blend", quality: 50 }); rawVolumeToken.current++;
      const count = isRgb ? 1 : (dimensions?.c ?? 1);
      const fallbackChannels: Channel[] = Array.from({ length: Math.max(1, count) }, (_, channel) => ({
        channel,
        low: 0,
        high: 255,
        gamma: 1,
        color: "#ffffff",
        opacity: 1,
        visible: true,
      }));
      setChannels(fallbackChannels);
      setDefaultChannels(fallbackChannels);
      setViewSettingsReady(true);
      return;
    }
    if (projectionSourceId.current === source.id && projectionSourceSha256.current === source.sha256 && projectionSourceLocatorState.current === currentLocatorState) {
      setSelection((old) => clamp(old, dimensions));
      return;
    }
    // A Z extent belongs to the prior source grid.  Carrying it into a newly
    // selected RGB plane would turn an explicit single-plane histology request
    // into an invalid volume request.
    projectionSourceId.current = source.id;
    projectionSourceSha256.current = source.sha256;
    projectionSourceLocatorState.current = currentLocatorState;
    setProjection("plane");
    setSelection(clamp({ ...DEFAULT_SELECTION, width: dimensions.x,
      height: dimensions.y, z: Math.floor(dimensions.z / 2) }, dimensions));
    setRegionDrawing(null);
    setSegmentationFamily("classical");
    setRecipe((old) => { const { input_transform: _conversion, ...scalar } = old; return { ...scalar, measurement_channels: [0] }; });
    setChannels([]);
    setDefaultChannels([]);
    setViewSettingsReady(false); setInterpretation("auto"); setRgbMapping(null); setSavedCamera(null); viewCameraRef.current = null;
    const previousStore = viewStore.current;
    previousStore?.pause();
    viewDrain.current = Promise.all([viewDrain.current, previousStore?.flush()]);
    viewStore.current = null;
    setSourceAnnotations([]);
    setRawVolumeOpen(false); setRawVolume(null); setVolumeDisplay({ renderMode: "blend", quality: 50 }); rawVolumeToken.current++;
    const token = ++displayToken.current;
    setSourcePreparation({ key: sourcePreparationKey, phase: "loading", error: null });
    void viewDrain.current.then(() => Promise.all([api.execute("viewer_defaults", { source_id: source.id, t: 0, z: 0, auto: false }),
      api.execute("source_view", { source_id: source.id })])).then(async ([value, saved]) => {
      if (displayToken.current !== token) return;
      let defaults = value as SourceDisplayDefaults;
      if (defaults.source_id !== source.id || defaults.source_sha256 !== source.sha256 || !Array.isArray(defaults.channels))
        throw new Error("Display defaults do not match this source.");
      const view = saved as SavedSourceView;
      if (view.source_id !== source.id || view.source_sha256 !== source.sha256 || !Number.isInteger(view.revision))
        throw new Error("Saved display settings do not match this source.");
      defaults = await initialSourceDisplay(api, source, defaults, Boolean(view.state), Math.floor(dimensions.z / 2));
      if (displayToken.current !== token) return;
      const exampleChannels = snapshot ? firstStudyDisplayChannels(snapshot.project, source, defaults.channels) : null;
      const initialChannels = exampleChannels ?? defaults.channels;
      setChannels(view.state?.channels ?? initialChannels); setDefaultChannels(initialChannels);
      if (view.state) {
        setInterpretation(view.state.interpretation); setProjection(view.state.projection);
        if (view.state.interpretation === "volume" && dimensions.z > 1 && !rawVolumeUnavailable) setRawVolumeOpen(true);
        if (view.state.interpretation === "histology" && isRgb) setSegmentationFamily("stain");
        setRgbMapping(view.state.rgb_mapping ?? null);
        setSelection(view.state.selection); setSavedCamera(view.state.camera); viewCameraRef.current = view.state.camera;
      }
      const store = new SourceViewStore(api, source.id, source.sha256, view.revision, (caught) => {
        viewStoreFailure.current = { store, error: caught };
        setError(message(caught, "Could not save display settings."));
      }, view.state ?? null);
      viewStore.current = store;
      setViewSettingsReady(true);
      setDisplayBasis(exampleChannels ? "Authored example display" : typeof defaults.basis === "string" ? defaults.basis : "Source defaults");
      let directOpenError: string | null = null;
      if (directOpen && directOpen.projectId === snapshot?.project.project_id &&
          directOpen.sourceId === source.id && directOpen.sourceSha256 === source.sha256 &&
          directOpen.navigation === largeNavigationIntent.current && !documentSwitch.current) {
        const displayChannels = view.state?.channels ?? initialChannels;
        const unavailable = rawVolumeUnavailable ?? (dimensions.z < 2 ? "Raw 3D rendering requires at least two source Z planes." : null);
        if (!displayChannels.length) directOpenError = "3D could not open because this image has no display channels.";
        else if (unavailable) directOpenError = `Opened in 2D. ${unavailable}`;
        else if (displayChannels.filter((channel) => channel.visible).length > 4)
          directOpenError = "Opened in 2D. Show up to four scalar channels, then choose 3D volume.";
        const scalarStack = (source.source_kind ?? "native") === "native" && source.metadata.sample_semantics === "none";
        if (!directOpenError && directOpen.newSource && !view.state && (source.source_kind === "ome_zarr" || scalarStack)) {
          // A thick fluorescence stack can be opaque in Blend even with the author's display range.
          setVolumeDisplay((display) => ({ ...display, renderMode: "mip" }));
        }
        setRawVolumeOpen(!directOpenError);
      }
      setSourcePreparation({ key: sourcePreparationKey, phase: "ready", error: directOpenError });
    }).catch((caught) => {
      if (displayToken.current === token) setSourcePreparation({ key: sourcePreparationKey, phase: "failed",
        error: message(caught, "Could not prepare source display settings.") });
    });
    setImage(null);
    setOrthogonalCrop(null);
    setResultId(null);
    setResultView(null);
    setRows([]);
    setSelectedRow(null);
    setPopulationObject(null);
    objectPickToken.current++;
    setCorrectionPoints([]);
    setCorrectionPreview(null);
    setCorrectionView({ plane: "XY", index: 0 });
    setCorrectionViewLoading(false);
    setRedoStack([]);
    setImageScale("fit");
    setSurfaceOpen(false);
    resultLoadToken.current += 1;
    resultViewToken.current += 1;
    setPendingModel(null);
  }, [
    presenting,
    documentEpoch,
    source?.id,
    source?.sha256,
    source?.locator_state,
    dimensions?.c,
    dimensions?.x,
    dimensions?.y,
    dimensions?.z,
    dimensions?.t,
  ]);
  useEffect(() => {
    assistantFollowGeneration.current++;
    const follower = assistantFollower.current;
    assistantFollower.current = null;
    void follower?.stop();
    setAssistantFollowing(false); setAssistantFollowBusy(false);
    return () => {
      assistantFollowGeneration.current++;
      const active = assistantFollower.current;
      assistantFollower.current = null;
      void active?.stop();
    };
  }, [presenting, api, source?.id, source?.sha256, documentEpoch, resultId]);
  const followAssistantDisplay = async (active: boolean) => {
    const generation = ++assistantFollowGeneration.current;
    setAssistantFollowBusy(true);
    autoRequestToken.current++;
    try {
      await assistantFollower.current?.stop();
      assistantFollower.current = null;
      if (generation !== assistantFollowGeneration.current) return;
      if (!active) { setAssistantFollowing(false); return; }
      const store = viewStore.current;
      if (!source || !store || !viewSettingsReady) throw new Error("Wait for source display settings to load.");
      setAssistantFollowing(true);
      const follower = new SourceDisplayFollower(api, source.id, source.sha256, store, (nextChannels) => {
        if (generation !== assistantFollowGeneration.current) return;
        setChannels(nextChannels);
      }, (caught) => {
        if (generation !== assistantFollowGeneration.current) return;
        setError(message(caught, "Could not follow assistant display settings."));
        setAssistantFollowing(false);
        void assistantFollower.current?.stop();
      });
      assistantFollower.current = follower;
      await follower.start();
    } catch (caught) {
      if (generation === assistantFollowGeneration.current) {
        setAssistantFollowing(false);
        setError(message(caught, "Could not follow assistant display settings."));
      }
    } finally { if (generation === assistantFollowGeneration.current) setAssistantFollowBusy(false); }
  };
  useEffect(() => {
    if (!presenting || assistantFollowing || assistantFollowBusy) return;
    if (viewSettingsReady && channels.length && source && projectionSourceId.current === source.id) {
      const adopted = batchViewAdoption.current;
      if (adopted?.sourceId === source.id && adopted.sourceSha256 === source.sha256 && adopted.channels === channels) {
        batchViewAdoption.current = null;
        return;
      }
      viewStore.current?.save({ interpretation, channels, projection, selection: shownSelection, camera: viewCameraRef.current, rgb_mapping: rgbMapping });
    }
  }, [presenting, viewSettingsReady, interpretation, channels, projection, shownSelection, rgbMapping, source?.id, assistantFollowing, assistantFollowBusy]);
  useEffect(() => () => { void viewStore.current?.flush(); }, []);
  const requestRawVolume = useCallback(async (refinement?: RawVolumeRefinementRequest) => {
    if (documentSwitch.current || !source || !canOpenRawVolume) return;
    const token = ++rawVolumeToken.current;
    setRawVolumeLoading(true); setRawVolumeError(null);
    try {
      const selectedChannels = volumeTarget?.channels ?? channels.filter((item) => item.visible).map((item) => item.channel);
      if (selectedChannels.length > 4) throw new Error("Choose up to four visible channels for this volume view.");
      const output = await api.execute("viewer_volume", { source_id: source.id,
        t: volumeTarget?.t ?? shownSelection.t, channel_indices: selectedChannels.length ? selectedChannels : [shownSelection.c],
        target_long_axis: 128, ...refinement }) as RawVolumeResponse;
      if (rawVolumeToken.current !== token) return;
      if (output.context.source_id !== source.id || output.context.source_sha256 !== source.sha256 || output.context.t !== (volumeTarget?.t ?? shownSelection.t))
        throw new Error("The volume does not match its source and time point.");
      setRawVolume(output);
    } catch (caught) { if (rawVolumeToken.current === token) setRawVolumeError(message(caught, "Could not prepare the volume.")); }
    finally { if (rawVolumeToken.current === token) setRawVolumeLoading(false); }
  }, [api, source, shownSelection.t, shownSelection.c, channels, volumeTarget, canOpenRawVolume]);
  const volumeChannelKey = channels.filter((item) => item.visible).map((item) => item.channel).join(",");
  // A cold source display can legitimately differ from a saved 3D channel subset.
  // Only a later visibility edit in the same open source supersedes that subset.
  const volumeVisibility = useRef<{ store: SourceViewStore; key: string; edited: boolean } | null>(null);
  useEffect(() => {
    const store = viewStore.current;
    const previous = volumeVisibility.current;
    volumeVisibility.current = store && viewSettingsReady ? {
      store, key: volumeChannelKey,
      edited: previous?.store === store && (previous.edited || (!rawVolumeOpen && previous.key !== volumeChannelKey)),
    } : null;
  }, [volumeChannelKey, viewSettingsReady, rawVolumeOpen, documentEpoch, source?.id, source?.sha256]);
  useEffect(() => { if (!volumeSharedLocked.current) setVolumeTarget(null); }, [source?.id, shownSelection.t, volumeChannelKey]);
  useEffect(() => {
    if (!presenting) {
      setRawVolume(null);
      setRawVolumeLoading(false);
      return;
    }
    if (!rawVolumeOpen || !canOpenRawVolume) return;
    setRawVolume(null);
    void requestRawVolume();
    return () => { rawVolumeToken.current++; };
  }, [presenting, rawVolumeOpen, canOpenRawVolume, documentEpoch, source?.id, source?.sha256, shownSelection.t, volumeChannelKey, JSON.stringify(volumeTarget)]);
  useEffect(() => {
    const key = JSON.stringify([
      source?.id,
      shownSelection,
      channels,
      resolvedProjection,
    ]);
    if (previewScope.current !== null && previewScope.current !== key)
      setImage(null);
    previewScope.current = key;
  }, [channels, resolvedProjection, shownSelection, source?.id]);
  const modelPreviewToken = useRef(0);
  useLayoutEffect(() => {
    // A worker reply can arrive after a different output, mapping or plane was chosen.
    modelPreviewToken.current++;
    setPendingModel(null);
    setImageOverride(current => current?.modelPreview ? null : current);
  }, [
    api,
    exportDraftStudy,
    sourcePreparationKey,
    selection,
    modelId,
    modelMapping,
    modelScale,
    modelScaleY,
    modelScaleX,
    modelScaleUnit,
    modelDeclaration,
    modelProbabilityChannel,
    modelThreshold,
    modelMethod,
    modelMinSize,
    modelSplitHeight,
    modelMeasurementChannels,
    modelWorkingBytes,
  ]);
  useEffect(() => {
    const labels = externalLabelsDisclosureRef.current;
    const handoff = usamDisclosureRef.current;
    if (!labelDestination || tab !== "Analyze" || !labels || !handoff) return;
    labels.open = true;
    handoff.open = labelDestination === "labels-usam-handoff";
    (handoff.open ? handoff : labels).querySelector("summary")?.focus();
    setLabelDestination(null);
  }, [labelDestination, tab]);
  const workbenchMountedRef = useRef(true);
  useEffect(() => {
    workbenchMountedRef.current = true;
    return () => { workbenchMountedRef.current = false; };
  }, []);
  const liveModelUi = useRef({
    api,
    tab,
    sourceKey: JSON.stringify([source?.id ?? null, source?.sha256 ?? null]),
    modelId,
    pendingModel,
  });
  liveModelUi.current = {
    api,
    tab,
    sourceKey: JSON.stringify([source?.id ?? null, source?.sha256 ?? null]),
    modelId,
    pendingModel,
  };
  const modelsRefreshToken = useRef(0);
  type NucleiInstallOp = {
    epoch: number;
    studyScope: string;
    api: ResearchDesktopApi;
    startedSourceKey: string;
    cancelPending: boolean;
  };
  const nucleiInstallEpoch = useRef(0);
  const nucleiInstallOp = useRef<NucleiInstallOp | null>(null);
  const isCurrentNucleiOp = useCallback(
    (op: NucleiInstallOp) =>
      workbenchMountedRef.current &&
      nucleiInstallOp.current === op &&
      op.epoch === nucleiInstallEpoch.current &&
      op.studyScope === currentStudyScope.current &&
      op.api === liveModelUi.current.api,
    [],
  );
  useEffect(() => {
    modelsRefreshToken.current += 1;
    nucleiInstallEpoch.current += 1;
    nucleiInstallOp.current = null;
    setModels([]);
    setModelsLoadedScope(null);
    setModelId("");
    setModelMapping([]);
    setPendingModel(null);
    setNucleiInstall({ phase: "idle" });
    return () => {
      nucleiInstallEpoch.current += 1;
      nucleiInstallOp.current = null;
    };
  }, [exportDraftStudy, api]);
  const studyModels = useMemo(
    () => (modelsLoadedScope === exportDraftStudy ? models : []),
    [models, modelsLoadedScope, exportDraftStudy],
  );
  const installedNucleiMatch = useMemo(
    () => findInstalledNucleiModel(studyModels),
    [studyModels],
  );
  const nucleiAvailability: NucleiModelInstallController["availability"] =
    modelsLoadedScope !== exportDraftStudy
      ? "unknown"
      : (installedNucleiMatch?.state ?? "not-installed");
  const selectModelPackage = useCallback(
    (id: string, list: readonly ModelRecord[]) => {
      setModelId(id);
      const item = list.find((model) => model.model_id === id);
      if (item && findInstalledNucleiModel([item])?.state === "ready") {
        setModelWorkingBytes((budget) => Math.max(budget, NUCLEI_MODEL_INSTALL.workingBytes));
      }
      const bindings = modelBindings(item);
      setModelMapping(bindings.mapping);
      setModelProbabilityChannel(bindings.outputs[0]?.source_index ?? 0);
      setModelScale("source");
      setModelDeclaration("");
    },
    [],
  );
  const openModelLibrary = (initialModelId?: ModelLibrarySelectionId, initialView: "catalog" | "details" = "catalog") =>
    setModelLibraryState({ initialModelId, initialView, sourceScope: sourcePreparationKey });
  const closeModelLibrary = () => {
    zooTransfer.dismiss();
    setModelLibraryState(null);
  };
  const setupActivity = !modelLibraryState && zooTransfer.transfer
    ? <ZooActivity control={zooTransfer} onOpen={id => openModelLibrary(id, "details")} /> : null;
  const trainingLocked = documentSwitching || assistantFollowing || assistantFollowBusy ||
    (busy !== null && busy !== trainingActivity);
  const openTraining = (page: TrainingEntry["page"]) => {
    if (!presenting || !snapshot || trainingLocked) return;
    closeModelLibrary();
    setTraining({ scope: exportDraftStudy, entry: { page, initialResult: selectedResult?.id } });
  };
  const labelSelectionLocked = !presenting || !viewSettingsReady || sourceIsChanging || documentSwitching ||
    assistantFollowing || assistantFollowBusy || busy !== null;
  const detectedActionsLocked = labelSelectionLocked || !sourcePlaneReady || Boolean(resultId) ||
    !source || viewReadyKey !== viewerPlaneKey(source, shownSelection);
  const plantVolume = tab === "3D plant cells";
  const VolumeModelPanel = plantVolume ? PlantSegPanel : TapenadePanel;
  const volumeBusy = plantVolume ? PLANTSEG_RUN_BUSY : TAPENADE_RUN_BUSY;
  async function cancelSegmentationJob(key: string, operation: "dynacell_preview" | "mindgrab_preview" | "microsam_preview" | "instanseg_preview" | "plantseg_preview" | "tapenade_preview" | "instanseg_segment" | "plantseg_segment" | "microsam_segment" | "care_planaria_restore" | "care_planaria_preview" | "livecell_preview" | "livecell_segment" | "embryo_boundary_preview" | "embryo_boundary_predict" | typeof ORGANOID_POSITIONS_OPERATION) {
    const scope = currentStudyScope.current;
    const deadline = Date.now() + 10_000;
    while (currentStudyScope.current === scope && !documentSwitch.current && Date.now() < deadline) {
      const state = await api.getSnapshot();
      if (!state || state.project.project_id !== snapshot?.project.project_id || currentStudyScope.current !== scope) return false;
      const job = state.jobs.find(item => item.request_key === key && item.operation === operation);
      if (job) {
        if (job.state === "queued" || job.state === "running") {
          await api.cancelJob(job.id);
          const updated = await api.getSnapshot();
          if (workbenchMountedRef.current && currentStudyScope.current === scope && !documentSwitch.current &&
              updated?.project.project_id === state.project.project_id) setSnapshot(updated);
          const after = updated?.jobs.find(item => item.id === job.id);
          return Boolean(after && (after.state === "cancelled" || after.cancel_requested));
        }
        return job.state === "cancelled";
      }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    if (currentStudyScope.current === scope) throw new Error("The job is still being submitted. Try Cancel again.");
    return false;
  }
  const segmentationPreviews: SegmentationPreviewJobs = {
    async run(model, request, key) {
      if (busy !== null || documentSwitch.current || source?.id !== request.source_id || source.sha256 !== request.source_sha256)
        throw new Error("Reopen the selected source before starting a preview.");
      const scope = currentStudyScope.current, intent = largeNavigationIntent.current;
      const label = "Previewing native segmentation";
      setBusy(label);
      try {
        const output = await api.execute(`${model}_preview`, { ...request }, { request_key: key });
        if (!workbenchMountedRef.current || currentStudyScope.current !== scope || documentSwitch.current) return null;
        const updated = await api.getSnapshot();
        if (updated?.project.project_id === snapshot?.project.project_id && currentStudyScope.current === scope && !documentSwitch.current) setSnapshot(updated);
        return currentStudyScope.current === scope && intent === largeNavigationIntent.current && !documentSwitch.current ? output : null;
      } finally {
        if (workbenchMountedRef.current && currentStudyScope.current === scope) setBusy(current => current === label ? null : current);
      }
    },
    cancel: (model, key) => cancelSegmentationJob(key, `${model}_preview`),
  };
  const volumePreviews: VolumePreviewJobs = {
    async run(model, request, key) {
      if(!api.previewVolumeModel || busy !== null || documentSwitch.current || source?.id!==request.source_id || source.sha256!==request.source_sha256)
        throw new Error("Reopen the native source for this preview.");
      const scope=currentStudyScope.current, intent=largeNavigationIntent.current;
      const label="Previewing native volume";
      setBusy(label);
      try {
        const result=await api.previewVolumeModel(model,request,key);
        if(currentStudyScope.current!==scope || documentSwitch.current || !workbenchMountedRef.current) return null;
        const updated=await api.getSnapshot();
        if(currentStudyScope.current===scope && !documentSwitch.current && updated?.project.project_id===snapshot?.project.project_id) setSnapshot(updated);
        return currentStudyScope.current===scope && !documentSwitch.current && intent===largeNavigationIntent.current ? result:null;
      } finally {if(workbenchMountedRef.current && currentStudyScope.current===scope) setBusy(current=>current===label?null:current);}
    },
    cancel:(model,key)=>cancelSegmentationJob(key,`${model}_preview`),
  };
  const detectorDtype = source?.metadata.channel_dtypes?.[shownSelection.c];
  const nativeSpotDetector = useMemo(() => {
    if (typeof detectedPlane === "string" || !api.spotiflowStatus || !api.setupSpotiflow || !api.previewSpotiflow || !api.saveSpotiflow) return undefined;
    const checkPlane = (b: SpotPlane, modelId: SpotiflowId = SPOTIFLOW_DEFAULT_ID) => {
      if (documentSwitch.current || currentStudyScope.current !== exportDraftStudy || selectionScope !== liveSelectionScope.current ||
          liveModelUi.current.tab !== "Detected points" || liveSpotModel.current !== modelId || !sameSpotPlane(b, detectedPlane))
        throw new Error("Reopen the detector on the selected source plane.");
    };
    return {
      status: api.spotiflowStatus,
      setup: api.setupSpotiflow,
      planInstall: api.spotiflowInstallPlan,
      installRuntime: api.installSpotiflowRuntime,
      installModel: api.installSpotiflowModel,
      installProgress: api.spotiflowInstallProgress,
      cancelInstall: api.cancelSpotiflowInstall,
      unavailable: spotiflowInputIssue(detectedPlane, detectorDtype),
      preview: async (b: SpotPlane, modelId?: SpotiflowId) => {
        checkPlane(b, modelId);
        setBusy(SPOTIFLOW_RUN_BUSY);
        try {
          const preview = await (modelId ? api.previewSpotiflow!(b, modelId) : api.previewSpotiflow!(b));
          checkPlane(b, modelId);
          return preview;
        } finally { setBusy(value => value === SPOTIFLOW_RUN_BUSY ? null : value); }
      },
      save: async (b: SpotPlane, id: string, sha256: string, modelId?: SpotiflowId) => {
        checkPlane(b, modelId);
        const table = await (modelId ? api.saveSpotiflow!(b, id, sha256, modelId) : api.saveSpotiflow!(b, id, sha256));
        checkPlane(b, modelId);
        return table;
      },
    };
  }, [api, detectedPlane, detectorDtype, exportDraftStudy, selectionScope]);
  const modelContext = {
    source, api, shownSelection, dimensions, labelSelectionLocked,
    planeIssue: typeof detectedPlane === "string" ? detectedPlane : null,
    following: assistantFollowing || assistantFollowBusy, switching: () => Boolean(documentSwitch.current),
  };
  const { resolveAtlasLabelTarget, zooRouteUnavailable } = modelDestinations({
    ...modelContext, sourceChanged: modelLibraryState?.sourceScope !== sourcePreparationKey,
  });
  const searchDestinations = modelDestinations({ ...modelContext, sourceChanged: false });
  const handleSelectModelLibraryRoute = (
    route: ModelLibraryWorkbenchRouteKind, modelId: ModelLibrarySelectionId,
  ) => {
    if (route === "livecell-segment" || route === "embryo-boundary") {
      if (zooRouteUnavailable(route)) return;
      closeModelLibrary();
      void openWorkbenchTab(route === "livecell-segment" ? "Phase-contrast cells" : "Embryo boundaries");
      return;
    }
    if (route === "care-planaria-restore") {
      if (zooRouteUnavailable(route)) return;
      closeModelLibrary(); void openWorkbenchTab("3D restoration"); return;
    }
    if (route === "microsam-segment") {
      if (zooRouteUnavailable(route) || !isMicrosamId(modelId)) return;
      setMicrosamModelId(modelId);
      closeModelLibrary(); void openWorkbenchTab("µSAM box prompt"); return;
    }
    if (route === "instanseg-segment") {
      if (zooRouteUnavailable(route)) return;
      closeModelLibrary(); void openWorkbenchTab("Nuclei and cells"); return;
    }
    if (route === "plantseg-segment" || route === "tapenade-segment") {
      if (zooRouteUnavailable(route)) return;
      closeModelLibrary(); void openWorkbenchTab(route === "plantseg-segment" ? "3D plant cells" : "3D nuclei"); return;
    }
    if (route === "stardist2d-segment") {
      if (zooRouteUnavailable(route) || !isStarDist2DId(modelId)) return;
      setStarModelId(modelId);
      closeModelLibrary(); void openWorkbenchTab("2D nuclei"); return;
    }
    if (route === "spotiflow-points") {
      if (zooRouteUnavailable(route) || !isSpotiflowId(modelId)) return;
      setSpotModelId(modelId);
      closeModelLibrary();
      void openWorkbenchTab("Detected points");
      return;
    }
    if (isAtlasLabelRoute(route)) {
      const target = resolveAtlasLabelTarget(route);
      if (typeof target === "string") return;
      selectSourcePlane(target);
      closeModelLibrary();
      setToolsHidden(false);
      openWorkbenchTab("Analyze");
      setLabelDestination(route === "labels-usam-handoff" ? route : "labels-import");
      return;
    }
    closeModelLibrary();
    if (route === "open-restored-volume") {
      void openImages("files");
      return;
    }
    if (!source || !dimensions) return;
    setToolsHidden(false);
    if (route === "segment-cellpose-v2" || route === "segment-cellpose-original") {
      setSegmentationFamily(route === "segment-cellpose-v2" ? "cellpose-sam-v2" : "cellpose-sam");
      openWorkbenchTab("Analyze");
    } else if (route === "onnx-model-package") {
      openWorkbenchTab("Model");
      if (installedNucleiMatch?.state === "ready") {
        selectModelPackage(installedNucleiMatch.modelId, studyModels);
      }
    } else if (route === "tissue-epidermis") {
      openWorkbenchTab("Tissue model");
    } else if (route === "mindgrab-extract") {
      openWorkbenchTab("Brain extraction");
    } else if (route === "virtual-stain") {
      openWorkbenchTab("Virtual stain");
    } else if (route === "temporal-tracking" || route === "organoid-positions") {
      if (route === "organoid-positions") {
        setResultId(null); setResultView(null); setImage(null); setProjection("plane");
      }
      openWorkbenchTab("Temporal");
    }
  };
  const refreshModels = useCallback(
    async (
      expectedStudyScope = currentStudyScope.current,
    ): Promise<ModelRecord[] | null> => {
      const token = ++modelsRefreshToken.current;
      const usedApi = api;
      const isCurrent = () =>
        workbenchMountedRef.current &&
        modelsRefreshToken.current === token &&
        currentStudyScope.current === expectedStudyScope &&
        liveModelUi.current.api === usedApi;
      const output = await report(
        () =>
          usedApi.execute("model_list", {}) as Promise<{
            models?: ModelRecord[];
          }>,
        "Could not load project-managed model packages.",
        isCurrent,
      );
      if (!isCurrent() || !output) return null;
      const nextModels = Array.isArray(output.models) ? output.models : [];
      setModels(nextModels);
      setModelsLoadedScope(expectedStudyScope);
      return nextModels;
    },
    [api, report],
  );
  const hasLoadedStudy = Boolean(snapshot);
  const modelLibraryOpen = modelLibraryState !== null;
  const openLibraryPackage = async (model: LocalModel) => {
    const setup = window.lociSetup;
    const sourceKey = liveModelUi.current.sourceKey;
    const current = () => workbenchMountedRef.current && currentStudyScope.current === exportDraftStudy &&
      liveModelUi.current.api === api && liveModelUi.current.sourceKey === sourceKey && !documentSwitch.current;
    if (!setup || !source || !snapshot || labelSelectionLocked || localModelImporting ||
        modelLibraryState?.sourceScope !== sourcePreparationKey || !current()) throw Error();
    setLocalModelImporting(true);
    try {
      let list = await refreshModels(exportDraftStudy);
      if (!list || !current()) throw Error();
      let id = findReadyPackage(list, model.package_sha256);
      if (!id) {
        await setup.useModel(model.package_sha256);
        if (!current()) throw Error();
        list = await refreshModels(exportDraftStudy);
        id = list && findReadyPackage(list, model.package_sha256);
      }
      if (!list || !id || !current()) throw Error();
      selectModelPackage(id, list);
      closeModelLibrary();
      setToolsHidden(false);
      void openWorkbenchTab("Model");
    } finally {
      if (workbenchMountedRef.current) setLocalModelImporting(false);
    }
  };
  useEffect(() => {
    if (presenting && hasLoadedStudy && (tab === "Model" || tab === "Agent" || modelLibraryOpen)) {
      void refreshModels(exportDraftStudy);
    }
  }, [presenting, hasLoadedStudy, tab, modelLibraryOpen, exportDraftStudy, refreshModels]);
  const startNucleiModelInstall = useCallback(() => {
    if (
      !api.installNucleiModel ||
      !snapshot ||
      nucleiInstallOp.current ||
      busy !== null ||
      documentSwitching ||
      documentSwitch.current ||
      localModelImporting ||
      nucleiAvailability === "ready"
    ) {
      return;
    }
    const op: NucleiInstallOp = {
      epoch: ++nucleiInstallEpoch.current,
      studyScope: currentStudyScope.current,
      api,
      startedSourceKey: liveModelUi.current.sourceKey,
      cancelPending: false,
    };
    nucleiInstallOp.current = op;
    setNucleiInstall({
      phase: "installing",
      status: NUCLEI_INSTALL_DOWNLOADING_STATUS,
    });

    const settleIfReady = (nextModels: ModelRecord[] | null): boolean => {
      const matched = nextModels ? findInstalledNucleiModel(nextModels) : null;
      if (matched?.state !== "ready" || !nextModels) return false;
      const ui = liveModelUi.current;
      const sameSource = ui.sourceKey === op.startedSourceKey;
      if (sameSource && ui.tab === "Model" && !ui.modelId && !ui.pendingModel) {
        selectModelPackage(matched.modelId, nextModels);
      }
      setNucleiInstall({ phase: "idle" });
      return true;
    };

    void (async () => {
      try {
        const outcome = await op.api.installNucleiModel!(
          NUCLEI_MODEL_INSTALL.workingBytes,
        );
        if (!isCurrentNucleiOp(op)) return;
        const nextModels = await refreshModels(op.studyScope);
        if (!isCurrentNucleiOp(op)) return;
        if (settleIfReady(nextModels)) return;
        const cancelled =
          op.cancelPending ||
          outcome === null ||
          Boolean(
            outcome &&
              typeof outcome === "object" &&
              ((outcome as Record<string, unknown>).cancelled === true ||
                (outcome as Record<string, unknown>).canceled === true),
          );
        setNucleiInstall(
          cancelled
            ? { phase: "cancelled" }
            : {
                phase: "failed",
                error:
                  "Installation completed, but the verified nuclei boundary package was not found in this study.",
              },
        );
      } catch (caught) {
        if (!isCurrentNucleiOp(op)) return;
        const raw = caught instanceof Error ? caught.message : String(caught ?? "");
        const cancelled =
          /\bcancel(?:led|ed|lation)\b/i.test(raw) ||
          (op.cancelPending && /\babort(?:ed)?\b/i.test(raw));
        if (cancelled) {
          const nextModels = await refreshModels(op.studyScope);
          if (!isCurrentNucleiOp(op)) return;
          if (!settleIfReady(nextModels)) {
            setNucleiInstall({ phase: "cancelled" });
          }
          return;
        }
        setNucleiInstall({
          phase: "failed",
          error: message(caught, "Could not install the nuclei boundary ONNX model."),
        });
      } finally {
        if (nucleiInstallOp.current === op) nucleiInstallOp.current = null;
      }
    })();
  }, [
    api,
    snapshot,
    busy,
    documentSwitching,
    localModelImporting,
    nucleiAvailability,
    isCurrentNucleiOp,
    refreshModels,
    selectModelPackage,
  ]);
  const cancelNucleiModelInstall = useCallback(() => {
    const op = nucleiInstallOp.current;
    if (
      !op ||
      !isCurrentNucleiOp(op) ||
      op.cancelPending ||
      !op.api.cancelNucleiModelInstall
    ) {
      return;
    }
    op.cancelPending = true;
    setNucleiInstall({
      phase: "cancelling",
      status: "Requesting cancellation…",
      cancelPending: true,
    });
    void op.api
      .cancelNucleiModelInstall()
      .then((cancelled) => {
        if (!isCurrentNucleiOp(op)) return;
        setNucleiInstall({
          phase: "cancelling",
          status: cancelled ? "Cancelling download…" : "Verification is finishing…",
          cancelPending: true,
        });
      })
      .catch((caught) => {
        if (!isCurrentNucleiOp(op)) return;
        op.cancelPending = false;
        setNucleiInstall({
          phase: "installing",
          status: NUCLEI_INSTALL_DOWNLOADING_STATUS,
        });
        setError(message(caught, "Download cancellation could not be requested."));
      });
  }, [isCurrentNucleiOp]);
  const nucleiInstallController: NucleiModelInstallController = {
    supported: Boolean(api.installNucleiModel),
    canCancel: Boolean(api.cancelNucleiModelInstall),
    availability: hasLoadedStudy ? nucleiAvailability : "not-installed",
    installedModelId: installedNucleiMatch?.modelId ?? null,
    state: nucleiInstall,
    busyBlocked: busy !== null || documentSwitching || localModelImporting || zooTransfer.busy,
    unavailableReason: hasLoadedStudy
      ? null
      : "Open or create a study first to install this model into a study.",
    onInstall: startNucleiModelInstall,
    onCancel: cancelNucleiModelInstall,
  };
  const modelRequest = useCallback(() => {
    if (!source) return null;
    const { c: _c, z_stop: _stop, ...modelSelection } = shownSelection;
    return {
      model_id: modelId,
      source_id: source.id,
      selection: modelSelection,
      channel_mapping: modelMapping,
      scale:
        modelScale === "source"
          ? { mode: "source" }
          : {
              mode: "override",
              scale_yx: [modelScaleY, modelScaleX],
              scale_unit: modelScaleUnit,
              declaration: modelDeclaration,
            },
      postprocessing: {
        probability_channel: modelProbabilityChannel,
        threshold: modelThreshold,
        method: modelMethod,
        min_size: modelMinSize,
        split_height: modelMethod === "watershed" ? modelSplitHeight : null,
        exclude_border: false,
      },
      measurement_channels: [...modelMeasurementChannels].sort((a, b) => a - b),
      display: {
        source_channel: modelMeasurementChannels[0] ?? 0,
        low: 0,
        high: 1,
        gamma: 1,
        color: "#ffffff",
      },
      working_bytes: modelWorkingBytes,
    };
  }, [
    source?.id,
    shownSelection,
    modelId,
    modelMapping,
    modelScale,
    modelScaleY,
    modelScaleX,
    modelScaleUnit,
    modelDeclaration,
    modelProbabilityChannel,
    modelThreshold,
    modelMethod,
    modelMinSize,
    modelSplitHeight,
    modelMeasurementChannels,
    modelWorkingBytes,
  ]);
  const previewModel = async () => {
    if (!configurationValid) return;
    const request = modelRequest();
    if (!request) return;
    const token = ++modelPreviewToken.current;
    const current = () => token === modelPreviewToken.current && workbenchMountedRef.current;
    setBusy("model preview");
    const output = await report(
      () =>
        api.execute("model_preview", request) as Promise<{
          preview?: { id?: string; preview_sha256?: string };
          overlay_png?: string;
        }>,
      "Could not create an exact model preview.",
      current,
    );
    setBusy(value => value === "model preview" ? null : value);
    if (
      !current() ||
      !output?.preview?.id ||
      !output.preview.preview_sha256 ||
      !output.overlay_png
    )
      return;
    setPendingModel({
      id: output.preview.id,
      sha256: output.preview.preview_sha256,
      overlay: output.overlay_png,
    });
    setResultId(null);
    setResultView(null);
    setImageOverride({ image: output.overlay_png, modelPreview: true });
  };
  const adoptModel = async () => {
    if (!pendingModel || !configurationValid) return;
    setBusy("model run");
    const output = await report(
      () =>
        api.execute("model_run", {
          preview_id: pendingModel.id,
          preview_sha256: pendingModel.sha256,
        }) as Promise<{ result?: ResearchResult }>,
      "Could not adopt the exact model preview.",
    );
    setBusy(null);
    if (output?.result?.id) {
      setPendingModel(null);
      await loadResult(output.result.id, output.result);
      await report(
        () => api.getSnapshot().then(adopt),
        "Could not refresh result history.",
      );
    }
  };
  const previewHistology = async (
    basis: "H&E" | "H-DAB",
    component: number,
    histologyRecipe: typeof DEFAULT_RECIPE,
  ) => {
    if (!source || !configurationValid) return;
    setBusy("histology preview");
    const output = await report(
      () =>
        api.execute("histology_preview", {
          source_id: source.id,
          selection: shownSelection,
          basis,
          component,
          steps: histologyRecipe.steps,
          segmentation: histologyRecipe.segmentation,
          gates: histologyRecipe.gates,
        }) as Promise<{
          image?: string;
          measurements?: Array<Record<string, unknown>>;
        }>,
      "Could not preview the declared stain analysis.",
    );
    setBusy(null);
    if (output) {
      setPendingModel(null);
      setResultId(null);
      setResultView(null);
      setImage(output.image ?? null);
      setRows(output.measurements ?? []);
    }
  };
  const runHistology = async (
    basis: "H&E" | "H-DAB",
    component: number,
    histologyRecipe: typeof DEFAULT_RECIPE,
  ) => {
    if (!source || !configurationValid) return;
    setBusy("histology run");
    const output = await report(
      () =>
        api.execute("histology_run", {
          source_id: source.id,
          selection: shownSelection,
          basis,
          component,
          steps: histologyRecipe.steps,
          segmentation: histologyRecipe.segmentation,
          gates: histologyRecipe.gates,
        }) as Promise<{
          result?: ResearchResult;
          measurements?: Array<Record<string, unknown>>;
        }>,
      "Could not run the declared stain analysis.",
    );
    setBusy(null);
    if (output?.result?.id) {
      setRows(output.measurements ?? []);
      await loadResult(output.result.id, output.result);
      await report(
        () => api.getSnapshot().then(adopt),
        "Could not refresh result history.",
      );
    }
  };
  const hasPendingJobs = Boolean(
    busy === "run" || busy === "tissue-model" || busy === "Large image segmentation" || busy === "Removing object" ||
    busy === "Importing remote result" || busy === "Export" || busy === TAPENADE_RUN_BUSY || busy === PLANTSEG_RUN_BUSY || busy === SPOTIFLOW_RUN_BUSY ||
    busy === STARDIST2D_PREVIEW_BUSY || busy === STARDIST2D_RUN_BUSY ||
    snapshot?.jobs.some((job) => job.state === "queued" || job.state === "running"),
  );
  const hasActiveAgentActivity = Boolean(
    snapshot?.agent_sessions &&
      (snapshot.agent_sessions.connected_count > 0 ||
        snapshot.agent_sessions.pending_approval_count > 0 ||
        snapshot.agent_sessions.policies.some((policy) => !policy.revoked)),
  );
  useWorkspaceSnapshotPolling({
    snapshot, scope: exportDraftStudy,
    enabled: hasPendingJobs || hasActiveAgentActivity,
    suspended: documentSwitching || !presenting,
    interval: hasPendingJobs ? 1000 : 2000,
    getSnapshot: () => agentSnapshotFence.current.read(api.getSnapshot),
    getActivity: api.getActivity && ((projectId, cursor) =>
      agentSnapshotFence.current.read(() => api.getActivity!(projectId, cursor))),
    setSnapshot,
    onError: (caught) => {
      if (hasActiveAgentActivity) setAgentRefreshError(caught === null ? null :
        message(caught, "Agent status could not be refreshed. Retrying automatically."));
      else if (caught !== null) setError(message(caught, "Could not refresh durable job status."));
    },
  });
  useEffect(() => { setAgentRefreshError(null); }, [exportDraftStudy]);
  useEffect(() => {
    if (!presenting) return;
    const state = agentInteraction.current;
    const touched = () => { state.lastInput = Date.now(); state.generation++; };
    const down = (event: PointerEvent) => { state.pointers.add(event.pointerId); touched(); };
    const up = (event: PointerEvent) => { state.pointers.delete(event.pointerId); touched(); };
    const blur = () => { state.pointers.clear(); touched(); };
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", up, true);
    window.addEventListener("keydown", touched, true);
    window.addEventListener("wheel", touched, { passive: true, capture: true });
    window.addEventListener("input", touched, true);
    window.addEventListener("blur", blur);
    return () => {
      blur();
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", up, true);
      window.removeEventListener("keydown", touched, true);
      window.removeEventListener("wheel", touched, true);
      window.removeEventListener("input", touched, true);
      window.removeEventListener("blur", blur);
    };
  }, [presenting]);
  const hideOrthogonalCrop = () => {
    orthogonalRequest.current++;
    setOrthogonalCrop(null);
    setBusy(current => current === "volume" ? null : current);
  };
  const openVolume = async (crosshair?: [number, number, number]) => {
    if (!source || !dimensions || !viewSettingsReady || sourceIsChanging || documentSwitch.current) return;
    const request = ++orthogonalRequest.current;
    const isCurrent = () => request === orthogonalRequest.current && selectionScope === liveSelectionScope.current && !documentSwitch.current;
    setBusy("volume");
    const scoped = {
      ...shownSelection,
      z_stop: Math.min(
        dimensions.z,
        Math.max(
          shownSelection.z + 1,
          shownSelection.z_stop ??
            shownSelection.z + Math.min(16, dimensions.z - shownSelection.z),
        ),
      ),
    };
    const output = await report(
      () =>
        api.execute("volume_view", {
          source_id: source.id,
          selection: scoped,
          ...(crosshair ? { crosshair } : {}),
          include_volume: false,
        }) as Promise<Volume>,
      "Could not render linked orthogonal planes.",
      isCurrent,
    );
    if (output && isCurrent()) setOrthogonalCrop({ scope: selectionScope, value: output });
    if (request === orthogonalRequest.current) setBusy(current => current === "volume" ? null : current);
  };
  const beginObjectSelection = () => {
    cellLocateToken.current++;
    setPendingCellNavigation(null);
    setLocatedCellContext(null);
    return ++largeSelectionIntent.current;
  };
  const loadResult = async (id: string, knownResult?: ResearchResult, isCurrent: () => boolean = () => true, manageBusy = true, nextSection: "review" | "export" = "review") => {
    if (!isCurrent() || documentSwitch.current) return;
    const exactResult =
      knownResult ?? snapshot?.results.find((item) => item.id === id);
    if (!exactResult) {
      setError(
        "The selected result is absent from the current immutable history.",
      );
      return;
    }
    beginObjectSelection();
    objectPickToken.current++;
    setPopulationObject(null);
    const loadToken = ++resultLoadToken.current;
    // The correction effect owns its exact plane request. A second request here
    // could supersede it while source tiles are being decoded.
    const inspectingLargeVolume = rawVolumeOpen && requiresVolumeLabelRegion(exactResult);
    if (inspectingLargeVolume) {
      resultViewToken.current++;
      setResultView(null);
    }
    const correctionPlane = tab === "Correction" && !exactResult.care_planaria && !exactResult.embryo_boundary;
    const skipHistoryPreview = correctionPlane || isLargeResult(exactResult) || inspectingLargeVolume;
    if (isLargeResult(exactResult)) { setResultView(null); setRawVolumeOpen(false); setLargeObject(null); setLargeFocus(null); }
    const planeToken = skipHistoryPreview ? resultViewToken.current : ++resultViewToken.current;
    const requestedPlane = correctionPlane ? correctionView.plane : "XY";
    const requestedAxis = planeAxis(requestedPlane);
    const requestedIndex =
      correctionPlane ? correctionView.index : undefined;
    setResultId(id);
    setResultSection(nextSection);
    // The previous revision's preview rows must never appear under this identity.
    setRows([]);
    setSelectedRow(null);
    if (manageBusy) setBusy("result");
    const output = await report(async () => {
      const [record, rendered] = await Promise.all([
        api.execute("result", { result_id: id, offset: 0, limit: 200 }),
        skipHistoryPreview ? Promise.resolve(null) : api.execute("result_view", {
          result_id: id,
          axis: requestedAxis,
          ...(requestedIndex === undefined ? {} : { index: requestedIndex }),
          labels: true,
        }).catch((caught) => {
          // A newer plane owner may supersede this queued history view while
          // its immutable measurements are still being loaded.
          if (planeToken !== resultViewToken.current) return null;
          throw caught;
        }),
      ]);
      const page = record as { result?: ResearchResult; measurements?: Array<Record<string, unknown>> };
      if (page.result?.id !== exactResult.id || page.result?.revision_hash !== exactResult.revision_hash ||
          page.result?.source_id !== exactResult.source_id || page.result?.source_sha256 !== exactResult.source_sha256)
        throw new Error("Object measurements do not match the selected result revision.");
      return {
        record: page,
        rendered: rendered === null ? null : exactResultView(
          rendered,
          exactResult,
          requestedAxis,
          requestedIndex,
        ),
      };
    }, "Could not read the exact selected result.", () => isCurrent() && !documentSwitch.current && loadToken === resultLoadToken.current);
    if (output && isCurrent() && !documentSwitch.current && loadToken === resultLoadToken.current) {
      setRows(output.record.measurements ?? []);
      if (output.rendered && planeToken === resultViewToken.current)
        setResultView(output.rendered);
    }
    if (manageBusy && loadToken === resultLoadToken.current)
      setBusy((current) => (current === "result" ? null : current));
  };
  const navigateExactResult = async (target: ResearchResult, studyScope?: string, nextSection: "review" | "export" = "review", isCurrent?: () => boolean) => {
    if (isCurrent && !isCurrent()) return;
    largeNavigationIntent.current++;
    largeSelectionIntent.current++;
    // Every explicit navigation replaces any earlier Samples-only guard.
    pendingStudyNavigation.current = null;
    pendingResultSection.current = nextSection;
    if (target.source_id !== sourceId) {
      if (studyScope) pendingStudyNavigation.current = { target, scope: studyScope, intent: largeNavigationIntent.current, isCurrent };
      setPendingResultNavigation(target);
      setProjection("plane");
      setSourceId(target.source_id);
      return;
    }
    setPendingResultNavigation(null);
    await loadResult(target.id, target, isCurrent, isCurrent === undefined, nextSection);
  };
  const resultNavigationReady = !busy && !documentSwitching && !sourceIsChanging && viewSettingsReady &&
    !pendingResultNavigation && !pendingAgentSource && !pendingModel && !correctionPreview && !drawingAnalysisRegion &&
    correctionPoints.length === 0 && !annotationState.control.draft;
  const agentFollowContext = useRef({ followAgent, canNavigate: false, navigateExactResult });
  agentFollowContext.current = {
    followAgent, navigateExactResult,
    canNavigate: resultNavigationReady && !sharedPreview &&
      (tab === "Display" || tab === "Agent" || (tab === "Info" && resultSection === "review")),
  };
  const openAgentSource = (target: ResearchAgentTargetReference, automatic = false) => {
    if (!snapshot || !resultNavigationReady || documentSwitch.current) {
      if (!automatic) setError("Finish the current edit or operation before opening an agent target.");
      return false;
    }
    try {
      const exact = agentSourceTarget(snapshot, target);
      // Validate the recorded grid before changing the selected source.
      agentSourceView(snapshot, target, sourceViewportSize ?? { width: 1, height: 1 });
      const generation = agentInteraction.current.generation, scope = exportDraftStudy;
      const isCurrent = () => agentInteraction.current.generation === generation &&
        currentStudyScope.current === scope && !documentSwitch.current &&
        (!automatic || agentFollowContext.current.followAgent);
      resultLoadToken.current++; resultViewToken.current++; largeNavigationIntent.current++;
      pendingStudyNavigation.current = null; setPendingResultNavigation(null);
      setSharedPreview(null);
      setPendingAgentSource({ target, isCurrent });
      setResultId(null); setResultView(null); setRows([]); setSelectedRow(null);
      setRawVolumeOpen(false); setAbCompareMode(false); setSourceId(exact.id); setTab("Display");
      return true;
    } catch (caught) { if (!automatic) setError(message(caught, "The recorded agent target is unavailable.")); return false; }
  };
  const closeSharedPreview = () => {
    previewReadToken.current++;
    setSharedPreview(null);
    if (previewReturnFocus.current?.isConnected) previewReturnFocus.current.focus();
  };
  useEffect(() => {
    if (sharedPreview && (sharedPreview.study !== exportDraftStudy ||
      sharedPreview.preview.source_id !== source?.id || sharedPreview.preview.source_sha256 !== source?.sha256)) {
      previewReadToken.current++;
      setSharedPreview(null);
    }
  }, [source?.id, source?.sha256, exportDraftStudy, sharedPreview]);
  const inspectAgentPreview = async (target: ResearchAgentTargetReference, approvalId?: string) => {
    if (!snapshot || !resultNavigationReady || documentSwitch.current) {
      setError("Finish the current edit or operation before inspecting a preview."); return false;
    }
    const job = snapshot.jobs.find((item) => item.id === target.id && item.state === "succeeded");
    if (!job || !isModelPreview(job.operation) && !["workflow_preview", "exploration_preview", "exploration_compare"].includes(job.operation)) {
      setError("The recorded preview task is unavailable."); return false;
    }
    const token = ++previewReadToken.current;
    if (sharedPreview?.approvalId) setSharedPreview(null);
    const generation = agentInteraction.current.generation, study = exportDraftStudy;
    const isCurrent = () => token === previewReadToken.current && currentStudyScope.current === study &&
      generation === agentInteraction.current.generation && !documentSwitch.current;
    const returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const output = await report(() => api.execute("task_preview_get", { job_id: job.id }) as Promise<{ preview: SharedTaskPreview }>,
      "The recorded preview is unavailable. It has not been rerun.", isCurrent);
    if (!output || !isCurrent()) return false;
    const preview = output.preview;
    try {
      if (preview.job_id !== job.id || preview.operation !== job.operation) throw new Error("The preview does not match its task.");
      const exact = agentSourceTarget(snapshot, { kind: "source", id: preview.source_id, sha256: preview.source_sha256 });
      if (isModelPreview(preview.operation) && (preview.request_sha256 !== job.request_hash ||
          job.request.source_id !== exact.id || (target.sha256 && target.sha256 !== job.request_hash))) throw new Error("The model preview task changed.");
      if (approvalId) {
        const approval = snapshot.agent_sessions?.approvals.find(item => item.id === approvalId);
        if (!approval || modelApprovalTarget(approval, snapshot)?.id !== job.id || !matchesModelApproval(preview, approval))
          throw new Error("The model preview does not match this pending approval.");
      }
      previewReturnFocus.current = returnFocus;
      resultLoadToken.current++; resultViewToken.current++; largeNavigationIntent.current++;
      pendingStudyNavigation.current = null; setPendingResultNavigation(null); setPendingAgentSource(null);
      setResultId(null); setResultView(null); setRows([]); setSelectedRow(null);
      setSourceId(exact.id); setTab("Display"); setFocusedPanel(null); setRawVolumeOpen(false);
      setSharedPreview({ preview, study, approvalId });
      return true;
    } catch (caught) { if (isCurrent()) setError(message(caught, "The exact preview source is unavailable.")); return false; }
  };
  const openAgentSourceRef = useRef(openAgentSource); openAgentSourceRef.current = openAgentSource;
  useEffect(() => {
    const target = agentResultTracker.current.observe(snapshot, exportDraftStudy);
    const sourceTarget = agentSourceTracker.current.observe(snapshot, exportDraftStudy);
    const context = agentFollowContext.current;
    const interaction = agentInteraction.current;
    const editing = document.activeElement?.matches("input, textarea, select, [contenteditable=true]");
    if (!presenting || (!target && !sourceTarget) || !context.followAgent || !context.canNavigate || documentSwitch.current || editing ||
      interaction.pointers.size > 0 || Date.now() - interaction.lastInput < 1500) return;
    if (!target && sourceTarget) { openAgentSourceRef.current(sourceTarget, true); return; }
    // Observed results are never queued to interrupt a later human action or draft.
    const generation = interaction.generation;
    const scope = exportDraftStudy;
    const isCurrent = () => agentFollowContext.current.followAgent &&
      agentInteraction.current.generation === generation && currentStudyScope.current === scope &&
      !documentSwitch.current;
    void context.navigateExactResult(target!, scope, "review", isCurrent);
  }, [snapshot, exportDraftStudy]);
  useEffect(() => {
    if (!presenting || !pendingAgentSource) return;
    if (!pendingAgentSource.isCurrent()) { setPendingAgentSource(null); return; }
    if (!snapshot || sourceId !== pendingAgentSource.target.id || sourceIsChanging || !viewSettingsReady) return;
    if (sourceViewportSize?.scope !== numberScope || sourceViewportSize.width <= 0 || sourceViewportSize.height <= 0) return;
    try {
      const view = agentSourceView(snapshot, pendingAgentSource.target, sourceViewportSize);
      if (view && pendingAgentSource.isCurrent()) {
        setProjection("plane");
        setSelection((current) => ({ ...current, ...view.selection }));
        // Scalar source navigation makes the recorded channel visible without
        // replacing local colors/contrast. RGB samples retain their component mix.
        if (!isRgb) setChannels((current) => current.map((channel) => ({ ...channel, visible: channel.channel === view.selection.c })));
        setControlledViewCamera(view.camera); viewCameraRef.current = view.camera;
      }
    } catch (caught) { if (pendingAgentSource.isCurrent()) setError(message(caught, "The recorded agent view is unavailable.")); }
    setPendingAgentSource(null);
  }, [presenting, pendingAgentSource, snapshot, sourceId, sourceIsChanging, viewSettingsReady, sourceViewportSize, numberScope, isRgb]);
  useEffect(() => {
    if (!presenting) return;
    const guard = pendingStudyNavigation.current;
    if (guard) {
      if (guard.target !== pendingResultNavigation) pendingStudyNavigation.current = null;
      else if (guard.scope !== exportDraftStudy || guard.intent !== largeNavigationIntent.current ||
        (guard.isCurrent && !guard.isCurrent())) {
        pendingStudyNavigation.current = null; setPendingResultNavigation(null); return;
      } else {
        try { resolveStudyResult(snapshot, guard.target); }
        catch (caught) {
          pendingStudyNavigation.current = null; setPendingResultNavigation(null);
          setError(message(caught, "The exact selected study revision changed.")); return;
        }
      }
    }
    if (
      !pendingResultNavigation ||
      sourceId !== pendingResultNavigation.source_id ||
      sourceIsChanging ||
      (guard?.target === pendingResultNavigation && !viewSettingsReady)
    )
      return;
    const target = pendingResultNavigation;
    pendingStudyNavigation.current = null;
    setPendingResultNavigation(null);
    void loadResult(target.id, target, guard?.isCurrent, guard?.isCurrent === undefined, pendingResultSection.current);
  }, [
    presenting,
    pendingResultNavigation?.id,
    pendingResultNavigation?.revision_hash,
    sourceId,
    sourceIsChanging,
    viewSettingsReady,
    snapshot?.sources,
    snapshot?.results,
    exportDraftStudy,
    tab,
  ]);
  const publishGeneratedResult = async (target: ResearchResult) => {
    const next = await report(
      () => api.getSnapshot(),
      "Could not refresh immutable result history.",
    );
    if (next) adopt(next);
    await navigateExactResult(target);
  };
  const refreshLargeHistory = async () => {
    if (documentSwitch.current) return;
    const intent = largeNavigationIntent.current;
    const next = await api.getSnapshot();
    if (intent === largeNavigationIntent.current && !documentSwitch.current) adopt(next);
  };
  const persistRevision = async (
    target: ResearchResult,
    measurements?: Array<Record<string, unknown>>,
    largeIntent?: number,
    isCurrent: () => boolean = () => true,
    preserveBusy = false,
  ): Promise<boolean> => {
    if (!snapshot || !sourceId || !isCurrent()) return false;
    if (largeIntent !== undefined && largeIntent !== largeNavigationIntent.current) {
      await refreshLargeHistory();
      return false;
    }
    const cursor = snapshot.selections.find((item) => item.id === sourceId);
    const saved = await report(async () => {
      const output = (await api.execute("select_result", {
        result_id: target.id,
        revision_hash: target.revision_hash,
        expected_revision: cursor?.revision ?? 0,
      })) as {
        selection?: ResearchSnapshot["selections"][number];
        result?: ResearchResult;
      };
      if (
        output.result?.id !== target.id ||
        output.result.revision_hash !== target.revision_hash ||
        output.selection?.id !== sourceId ||
        output.selection.data?.result_id !== target.id ||
        output.selection.data.revision_hash !== target.revision_hash
      )
        throw new Error(
          "The durable result selection did not match the requested revision.",
        );
      return output;
    }, "Could not persist the selected immutable revision.");
    if (!saved?.selection) return false;
    if (!isCurrent() || documentSwitch.current) return false;
    if (largeIntent !== undefined && largeIntent !== largeNavigationIntent.current) {
      await refreshLargeHistory();
      return false;
    }
    setSnapshot((current) => {
      if (!current) return current;
      return {
        ...current,
        results: current.results.some((item) => item.id === target.id)
          ? current.results.map((item) =>
              item.id === target.id ? target : item,
            )
          : [...current.results, target],
        selections: [
          ...current.selections.filter((item) => item.id !== sourceId),
          saved.selection!,
        ],
      };
    });
    setCorrectionPoints([]);
    await loadResult(target.id, target, isCurrent, !preserveBusy);
    if (!isCurrent() || documentSwitch.current) return false;
    if (measurements) setRows(measurements);
    const next = await report(
      () => api.getSnapshot(),
      "Could not refresh immutable result history.",
    );
    if (next && isCurrent() && !documentSwitch.current && (largeIntent === undefined || largeIntent === largeNavigationIntent.current)) adopt(next);
    return true;
  };
  async function runZooTask<T>(
    operation: string, request: Record<string, unknown>, key: string, busyText: string,
    read: (value: unknown) => T, sourceLocked = detectedActionsLocked,
  ): Promise<T | null> {
    if (sourceLocked || documentSwitch.current || !snapshot) return null;
    const scope = currentStudyScope.current, intent = largeNavigationIntent.current, binding = selectionScope;
    const sameStudy = () => workbenchMountedRef.current && !documentSwitch.current && currentStudyScope.current === scope;
    setBusy(busyText);
    try {
      const reply = await api.execute(operation, request, { request_key: key });
      const parsed = read(reply);
      return sameStudy() && liveSelectionScope.current === binding &&
        largeNavigationIntent.current === intent && liveModelUi.current.tab === tab ? parsed : null;
    } finally {
      try {
        if (sameStudy()) {
          const next = await api.getSnapshot();
          if (next && sameStudy() && next.project.project_id === snapshot.project.project_id) setSnapshot(next);
        }
      } finally { setBusy(value => value === busyText ? null : value); }
    }
  }
  async function showIntensityPlane(result: ResearchResult, field: CareLayerField, index: number) {
    const token = ++resultViewToken.current, scope = currentStudyScope.current;
    const current = () => token === resultViewToken.current && currentStudyScope.current === scope && !documentSwitch.current;
    const view = await report(async () => exactResultView(await api.execute("result_view", {
      result_id: result.id, revision_hash: result.revision_hash, field, axis: "z", index,
    }), result, "z", index, field), "Could not read the selected native plane.", current);
    if (view && current()) setResultView(view);
  }
  async function openZooResult(target: ResearchResult, field?: CareLayerField) {
    if (labelSelectionLocked || !source || documentSwitch.current || target.source_id !== source.id ||
        target.source_sha256 !== source.sha256 || !snapshot?.results.some(item =>
          item.id === target.id && item.revision_hash === target.revision_hash)) return;
    const scope = currentStudyScope.current, intent = largeNavigationIntent.current;
    const binding = liveSelectionScope.current;
    const current = () => workbenchMountedRef.current && !documentSwitch.current && currentStudyScope.current === scope &&
      largeNavigationIntent.current === intent && liveSelectionScope.current === binding && liveModelUi.current.tab === tab;
    if (await persistRevision(target, undefined, intent, current) && current()) {
      setTab("Info");
      if (field && target.selection?.z_stop !== undefined) {
        const depth = target.selection.z_stop - target.selection.z;
        if (Number.isSafeInteger(depth) && depth > 0) await showIntensityPlane(target, field, Math.floor(depth / 2));
      }
    }
  }
  const moveRevision = async (direction: "undo" | "redo") => {
    if (!snapshot || !resultId || !sourceId) return;
    const current = snapshot.results.find((item) => item.id === resultId);
    if (!current) return;
    const children = snapshot.results.filter(
      (item) => item.parent_id === resultId,
    );
    const redoId =
      redoStack.at(-1) ?? (children.length === 1 ? children[0].id : null);
    const target =
      direction === "undo"
        ? snapshot.results.find((item) => item.id === current.parent_id)
        : snapshot.results.find(
            (item) => item.id === redoId && item.parent_id === resultId,
          );
    if (!target) return;
    if (await persistRevision(target))
      setRedoStack((old) =>
        direction === "undo" ? [...old, current.id] : old.slice(0, -1),
      );
  };
  const run = async () => {
    if (!source || !configurationValid || busy || documentSwitching || documentSwitch.current || sourceIsChanging || !viewSettingsReady || source.locator_state === "relink-required") return;
    setError(null);
    setBusy("run");
    if (compute.target) {
      await report(() => compute.target!.start([{ operation: "run_recipe", source: { id: source.id, sha256: source.sha256 },
        request: { source_id: source.id, selection: shownSelection, recipe } }]), "Could not start the remote analysis. Check Job Center for saved progress.");
      setBusy(null); setJobsOpen(true);
      return;
    }
    const output = await report(
      () =>
        api.execute("run_recipe", {
          source_id: source.id,
          selection: shownSelection,
          recipe,
        }) as Promise<{ result?: ResearchResult }>,
      "Recipe could not be run on this scope.",
    );
    setBusy(null);
    if (output?.result?.id) {
      await loadResult(output.result.id, output.result);
      await report(
        () => api.getSnapshot().then(adopt),
        "Could not refresh result history.",
      );
    }
  };
  const canPreviewPreprocess = sourcePlaneReady && configurationValid && !busy && !drawingAnalysisRegion;
  const preview = async () => {
    if (!source || !canPreviewPreprocess || documentSwitch.current) return;
    const revision = preprocessContext.revision;
    const navigation = largeNavigationIntent.current;
    const isCurrent = () => livePreprocess.current.revision === revision && livePreprocess.current.visible &&
      largeNavigationIntent.current === navigation && !documentSwitch.current;
    setError(null);
    setBusy("preview");
    const output = await report(
      () =>
        api.execute("preview_recipe", {
          source_id: source.id,
          selection: shownSelection,
          recipe,
        }) as Promise<{ image: string; object_count: number }>,
      "Could not preview this recipe.", isCurrent,
    );
    if (output && typeof output.image === "string" && isCurrent()) {
      setResultView(null);
      setResultId(null);
      setImageOverride({ image: output.image, preprocessRevision: revision });
    }
    // The existing local worker remains reserved until the submitted preview drains.
    setBusy((value) => value === "preview" ? null : value);
  };
  const restoreRecipePreset = async (item: unknown) => {
    if (!source) return;
    const data =
      typeof item === "object" && item !== null
        ? (item as { data?: { name?: unknown; recipe?: unknown; selection?: unknown } }).data
        : undefined;
    if (!data || typeof data.name !== "string" || !data.recipe || typeof data.recipe !== "object")
      return;

    const recipeObj = data.recipe as typeof DEFAULT_RECIPE;
    if (dimensions && typeof recipeObj.segmentation?.channel === "number") {
      if (recipeObj.segmentation.channel >= dimensions.c) {
        setError(
          `Preset '${data.name}' requires channel ${recipeObj.segmentation.channel + 1}, but this source only has ${dimensions.c} channel(s).`,
        );
        return;
      }
    }

    const token = ++recipePresetToken.current;
    const checked = await report(
      () =>
        api.execute("recipe_preflight", {
          source_id: source.id,
          selection: shownSelection,
          recipe: data.recipe,
        }) as Promise<{ recipe?: typeof DEFAULT_RECIPE }>,
      "Saved recipe is no longer valid for this source.",
    );
    if (token !== recipePresetToken.current) return;
    if (checked?.recipe) {
      setImage(null);
      setRecipe(checked.recipe);
    }
  };
  const save = async (data: ResearchSampleData) => {
    if (!source || !snapshot) return;
    const prior = snapshot.samples.find((item) => item.id === source.id);
    await report(async () => {
      await api.execute("sample", {
        id: source.id,
        source_id: source.id,
        expected_revision: prior?.revision ?? 0,
        data,
      });
      adopt(await api.getSnapshot());
    }, "Could not save sample metadata.");
  };
  const selectedResult =
    snapshot?.results.find((item) => item.id === resultId) ?? null;
  const continuousVolume = isContinuousVolume(selectedResult);
  const labelDescriptor = selectedResult?.arrays?.labels;
  const largeLabelGrid = requiresVolumeLabelRegion(selectedResult);
  const [cropResultId, setCropResultId] = useState<string | null>(null);
  const wantsLabelCrop = largeLabelGrid || Boolean(selectedResult && cropResultId === selectedResult.id);
  const focus = rawVolume?.focus;
  const labelSelection = selectedResult?.selection;
  const region = useMemo(() => {
    if (!wantsLabelCrop || !labelSelection || !focus || focus.source_id !== source?.id ||
        focus.source_sha256 !== source.sha256 || focus.t !== labelSelection.t ||
        !labelDescriptor?.sha256 || labelDescriptor.shape?.length !== 3) return undefined;
    const offset = [labelSelection.x, labelSelection.y, labelSelection.z];
    const extent = focus.source_extent_xyzxyz.map((n, i) => i % 2
      ? Math.min(n, offset[i >> 1] + labelDescriptor.shape![2 - (i >> 1)] - 1)
      : Math.max(n, offset[i >> 1]));
    if (offset.some((_, i) => extent[2*i] > extent[2*i+1])) return undefined;
    return { level: 0 as const, source_extent_xyzxyz: extent, artifact_sha256: labelDescriptor.sha256,
      result_offset_xyz: offset.map((n, i) => extent[2*i] - n),
      result_dimensions_xyz: [labelDescriptor.shape[2], labelDescriptor.shape[1], labelDescriptor.shape[0]] as [number, number, number] };
  }, [wantsLabelCrop, labelSelection, focus, source?.id, source?.sha256, labelDescriptor]);
  const regionKey = JSON.stringify(region);
  const volumeLabelResult = selectedResult && selectedResult.source_id === source?.id && labelDescriptor?.shape?.length === 3
    ? { result_id: selectedResult.id, revision_hash: selectedResult.revision_hash, name: selectedResult.method_label ?? "3D label result", region } : null;
  const labelTime = volumeTarget?.t ?? shownSelection.t;
  const needsLabelFocus = Boolean(presenting && rawVolumeOpen && volumeLabelResult && wantsLabelCrop && !region);
  const labelRequest = useMemo(() => {
    if (!presenting || !rawVolumeOpen || !source || !volumeLabelResult || needsLabelFocus) return null;
    return { source_id: source.id, result_id: volumeLabelResult.result_id, revision_hash: volumeLabelResult.revision_hash,
      t: labelTime, ...(region ? { source_extent_xyzxyz: region.source_extent_xyzxyz } : {}) };
  }, [presenting, rawVolumeOpen, source?.id, source?.sha256, volumeLabelResult?.result_id,
    volumeLabelResult?.revision_hash, labelTime, needsLabelFocus, regionKey, documentEpoch]);
  const labelRead = useVolumeLabelRead(api, labelRequest);
  const labelContextReady = Boolean(labelRequest && rawVolume?.context.source_id === labelRequest.source_id &&
    rawVolume.context.source_sha256 === source?.sha256 && rawVolume.context.t === labelTime);
  const volumeLabels = labelContextReady ? labelRead.payload : null;
  const volumeLabelsLoading = labelRead.loading;
  const volumeLabelsError = needsLabelFocus
    ? "Choose Detail at crosshair inside the label result to inspect a native label region." : labelRead.error;
  const volumeSelectedLabel = Number(populationObject?.label ?? (selectedRow === null ? null : rows[selectedRow]?.label)) || null;
  const volumeContext = useRef({ source, snapshot, sourceId, rawVolumeOpen, busy, documentEpoch, selectedResult, volumeLabels, viewSettingsReady });
  volumeContext.current = { source, snapshot, sourceId, rawVolumeOpen: presenting && rawVolumeOpen, busy, documentEpoch, selectedResult, volumeLabels, viewSettingsReady };
  const volumeChangeHandler = useRef<() => void>(() => undefined);
  const queueVolumeSceneChange = useCallback(() => volumeChangeHandler.current(), []);
  const chooseVolumeLabel = useCallback((label: number | null) => {
    objectPickToken.current++;
    setSelectedRow(label === null ? null : (() => { const i = rows.findIndex(row => row.label === label); return i < 0 ? null : i; })());
    setPopulationObject(label === null ? null : rows.find(row => row.label === label) ?? { label });
  }, [rows]);
  useEffect(() => {
    volumeSceneGeneration.current++; volumeBridgeScope.current = null; volumeStarting.current = false;
    volumeSceneWrite.current = null; volumeAdapter.current = null;
    volumeOpeningIntent.current = agentInteraction.current.generation;
    const previous = volumeBridge.current; volumeBridge.current = null; void previous?.dispose();
    if (volumeSaveTimer.current) clearTimeout(volumeSaveTimer.current);
    setVolumeSceneError(null); setVolumeSceneConflict(null); setVolumeSceneRevision(null);
    return () => { volumeSceneGeneration.current++; if (volumeSaveTimer.current) clearTimeout(volumeSaveTimer.current); void volumeBridge.current?.dispose(); volumeBridge.current = null; };
  }, [presenting, source?.id, source?.sha256, rawVolumeOpen, documentEpoch]);
  volumeScenePersist.current = async () => {
      // Native boundaries must join an in-flight first read/restore/save and
      // must also initialize a ready scene whose debounce has not fired yet.
      if (volumeSceneWrite.current) await volumeSceneWrite.current;
      const ctx = volumeContext.current, handle = volumeHandle.current;
      const scene = handle?.snapshot();
      if (!ctx.source || !ctx.rawVolumeOpen || !ctx.viewSettingsReady || (!volumeDraining.current && ctx.busy) ||
          (documentSwitch.current && !volumeDraining.current) || volumeSharedLocked.current || !scene?.available || scene.busy) return;
      const scope = `${ctx.documentEpoch}:${ctx.source.id}:${ctx.source.sha256}`;
      const generation = volumeSceneGeneration.current;
      const current = () => volumeSceneGeneration.current === generation && volumeContext.current.source?.id === ctx.source!.id && volumeContext.current.rawVolumeOpen && (!documentSwitch.current || volumeDraining.current);
      const stateKey = (value: unknown) => JSON.stringify(value, (_k, v) => v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v);
      const adapter: VolumeSceneAdapter = {
        snapshot: () => {
          if (!current()) return null;
          const s = volumeHandle.current?.snapshot();
          return s ? { ...s, liveEpoch: s.liveEpoch + agentInteraction.current.generation,
            // A native document command may set the workbench's progress state
            // before entering its save barrier. Real gestures/render work and
            // agent ownership must still prevent that barrier from saving.
            busy: s.busy || (!volumeDraining.current && Boolean(volumeContext.current.busy)) || agentInteraction.current.pointers.size > 0 } : null;
        },
        lock: locked => { volumeSharedLocked.current = locked; volumeHandle.current?.lock(locked); },
        capture: (panes, maxSize) => { if (!current() || !volumeHandle.current) throw new Error("The native scene has closed."); return volumeHandle.current.capture(panes, maxSize); },
        apply: async (state: VolumeViewState) => {
          if (!current() || !volumeSharedLocked.current) throw new Error("The shared volume workspace changed before applying its scene.");
          const humanIntent = agentInteraction.current.generation;
          const studyScope = currentStudyScope.current, projectId = ctx.snapshot?.project.project_id;
          const unchanged = () => current() && humanIntent === agentInteraction.current.generation &&
            currentStudyScope.current === studyScope && volumeContext.current.documentEpoch === ctx.documentEpoch &&
            volumeContext.current.snapshot?.project.project_id === projectId && volumeContext.current.source?.sha256 === ctx.source!.sha256;
          const exactResult = (value: ResearchSnapshot | null | undefined) => state.result
            ? value?.results.find(r => r.id === state.result!.result_id && r.revision_hash === state.result!.revision_hash && r.source_id === ctx.source!.id) : null;
          let target = exactResult(volumeContext.current.snapshot);
          if (state.result && !target) {
            // An external correction can publish before this renderer's next
            // history refresh. Hydrate its exact immutable result once; this is
            // not a retry of the scene CAS or its live token.
            const cached = volumeContext.current.snapshot;
            const hydrated = await agentSnapshotFence.current.read(api.getSnapshot);
            if (!unchanged()) throw new Error("The shared volume workspace changed while loading its result history.");
            const hydratedSource = hydrated?.sources.find(s => s.id === ctx.source!.id && s.sha256 === ctx.source!.sha256);
            target = hydrated?.project.project_id === projectId && hydratedSource ? exactResult(hydrated) : null;
            if (target && target.source_sha256 !== ctx.source!.sha256) target = null;
            if (target) {
              const verified = target;
              const latest = volumeContext.current.snapshot?.results.find(r => r.id === verified.id);
              if (latest && (latest.revision_hash !== verified.revision_hash || latest.source_id !== verified.source_id ||
                  latest.source_sha256 !== verified.source_sha256))
                throw new Error("The requested result changed while loading its history.");
              // Publish fresh session metadata too when this read still owns the
              // cached snapshot; preserve newer unrelated state otherwise.
              flushSync(() => setSnapshot(previous => {
                if (!unchanged() || !previous || previous.project.project_id !== projectId ||
                    !previous.sources.some(s => s.id === ctx.source!.id && s.sha256 === ctx.source!.sha256)) return previous;
                if (previous === cached) return hydrated;
                return { ...previous, results: [...previous.results.filter(r => r.id !== verified.id), verified] };
              }));
              if (!unchanged()) throw new Error("The shared volume workspace changed while loading its result history.");
            }
          }
          if (state.result && !target) throw new Error("The saved scene's exact label result is unavailable.");
          // Volume targeting is presentation state. The independent source-display
          // document must not be rewritten by a scene operation.
          const loaded = volumeHandle.current?.snapshot();
          // Pin only genuinely different inputs. Pinning the already-loaded
          // default would trigger the target effect to clear and reload it
          // while the locked renderer is acknowledging this scene.
          if (!loaded || loaded.state.t !== state.t || stateKey(loaded.state.channels) !== stateKey(state.channels)) {
            setVolumeTarget(current => current?.t === state.t && stateKey(current.channels) === stateKey(state.channels)
              ? current : { t: state.t, channels: state.channels });
          }
          if (target && volumeContext.current.selectedResult?.id !== target.id) {
            setResultId(target.id); setRows([]); setPopulationObject(null); setSelectedRow(null);
            const page = await api.execute("result", { result_id: target.id, offset: 0, limit: 200 }) as { result: ResearchResult; measurements: Record<string, unknown>[] };
            if (!unchanged() || page.result.id !== target.id || page.result.revision_hash !== target.revision_hash) throw new Error("The requested result changed while loading its objects.");
            setRows(page.measurements);
          } else if (!state.result) { setResultId(null); setRows([]); setPopulationObject(null); setSelectedRow(null); }
          setVolumeDisplay(current => current.renderMode === state.representation.render_mode && current.quality === state.representation.quality
            ? current : { renderMode: state.representation.render_mode, quality: state.representation.quality });
          const deadline = performance.now() + 15000;
          while (performance.now() < deadline) {
            if (!unchanged()) throw new Error("The shared volume workspace changed while loading.");
            const next = volumeHandle.current?.snapshot();
            if (next?.available && next.state.t === state.t && stateKey(next.state.channels) === stateKey(state.channels) &&
                next.state.result?.result_id === state.result?.result_id && next.state.result?.revision_hash === state.result?.revision_hash) {
              await volumeHandle.current!.apply(state); return;
            }
            await new Promise(resolve => setTimeout(resolve, 30));
          }
          throw new Error("The exact saved volume inputs did not finish loading.");
        },
      };
      volumeAdapter.current = adapter;
      const begin = async () => {
        let bridge = volumeBridge.current;
        let initializedNow = false;
        if (!bridge || volumeBridgeScope.current !== scope) {
          volumeStarting.current = true;
          bridge = new VolumeSceneBridge({ api, binding: { sourceId: ctx.source!.id, sourceSha256: ctx.source!.sha256, viewId: `volume-${crypto.randomUUID()}` }, adapter,
            flushDisplay: async () => { const store = viewStore.current; if (!current() || !store || !await store.flush()) throw new Error("Save the current channel display before sharing this volume."); return store.currentRevision; },
            onChanged: view => { if (current()) { setVolumeSceneRevision(view.revision); setVolumeSceneError(null); } },
            onConflict: view => { if (current()) setVolumeSceneConflict(view); },
            onError: caught => { if (current()) setVolumeSceneError(caught.message); },
          });
          volumeBridge.current = bridge; volumeBridgeScope.current = scope;
          try {
            const visibility = volumeVisibility.current;
            await bridge.start({
              restore: volumeOpeningIntent.current === agentInteraction.current.generation,
              preserveCurrentResult: true,
              preserveCurrentChannels: visibility?.store === viewStore.current && visibility.edited,
            });
            initializedNow = true;
          } catch (caught) { if (current()) { volumeBridge.current = null; volumeBridgeScope.current = null; } void bridge.dispose(); throw caught; }
          finally { if (current()) volumeStarting.current = false; }
        }
        const latest = adapter.snapshot();
        if (current() && latest?.available && !latest.busy && (initializedNow || stateKey(bridge.current?.state) !== stateKey(latest.state))) {
          const visibility = volumeVisibility.current;
          await bridge.save(latest);
          if (current() && visibility && volumeVisibility.current === visibility) visibility.edited = false;
        }
        else if (current()) await bridge.update();
      };
      const pending = begin();
      volumeSceneWrite.current = pending;
      try { await pending; }
      finally { if (volumeSceneWrite.current === pending) volumeSceneWrite.current = null; }
  };
  volumeChangeHandler.current = () => {
    if (volumeSaveTimer.current) clearTimeout(volumeSaveTimer.current);
    const generation = volumeSceneGeneration.current;
    volumeSaveTimer.current = setTimeout(() => {
      volumeSaveTimer.current = null;
      const intent = agentInteraction.current.generation;
      void volumeScenePersist.current().catch(caught => {
        if (volumeSceneGeneration.current !== generation) return;
        const now = volumeAdapter.current?.snapshot();
        // A later local input can supersede either this captured save or the
        // earlier save it joined. Queue a fresh snapshot; durable CAS conflicts
        // still require the researcher's explicit acknowledgment.
        if (caught instanceof VolumeSceneSupersededError || now?.busy || intent !== agentInteraction.current.generation) queueVolumeSceneChange();
        else setVolumeSceneError(message(caught, "The volume view could not be shared."));
      });
    }, 350);
  };
  volumeSceneFlush.current = async () => {
    if (volumeSaveTimer.current) { clearTimeout(volumeSaveTimer.current); volumeSaveTimer.current = null; }
    const priorPending = volumeSceneWrite.current;
    const context = volumeContext.current;
    const generation = volumeSceneGeneration.current;
    const intent = agentInteraction.current.generation;
    const boundary = structuredClone(volumeHandle.current?.snapshot());
    const boundaryState = JSON.stringify(boundary?.state);
    const assertBoundaryCurrent = () => {
      const now = volumeContext.current, rendered = volumeHandle.current?.snapshot();
      if (!boundary?.available || boundary.busy || !rendered?.available || rendered.busy ||
          volumeSharedLocked.current || agentInteraction.current.pointers.size > 0 ||
          !now.rawVolumeOpen || !now.viewSettingsReady ||
          (!volumeDraining.current && (now.busy || documentSwitch.current)) ||
          now.source?.id !== context.source?.id || now.source?.sha256 !== context.source?.sha256 ||
          now.documentEpoch !== context.documentEpoch || volumeSceneGeneration.current !== generation ||
          agentInteraction.current.generation !== intent ||
          rendered.liveEpoch !== boundary.liveEpoch || rendered.rendererGeneration !== boundary.rendererGeneration ||
          JSON.stringify(rendered.state) !== boundaryState)
        throw new VolumeSceneSupersededError();
    };
    let resumedBoundary = false;
    try { await volumeScenePersist.current(); }
    catch (caught) {
      // The click that entered this boundary may supersede an older autosave.
      // Drain the captured boundary once, only while it remains exact. Later
      // input and durable/display CAS conflicts must never be rebased here.
      if (!priorPending || !(caught instanceof VolumeSceneSupersededError)) throw caught;
      assertBoundaryCurrent();
      resumedBoundary = true;
      await volumeScenePersist.current();
    }
    if (resumedBoundary) assertBoundaryCurrent();
    const bridge = volumeBridge.current, current = volumeAdapter.current?.snapshot();
    const rendered = volumeHandle.current?.snapshot();
    if (volumeSharedLocked.current || rendered?.busy || agentInteraction.current.pointers.size > 0)
      throw new Error("Finish the active 3D interaction before leaving this view.");
    if (!bridge || !current?.available) return;
    if (current.busy) throw new Error("Finish the active 3D interaction before leaving this view.");
    await bridge.save(current);
    if (resumedBoundary) assertBoundaryCurrent();
  };
  const selectedResultShape = selectedResult?.arrays?.image?.shape;
  const surfaceAvailable = Boolean(
    selectedResultShape?.length === 3 ||
      (!selectedResult &&
        dimensions &&
        (shownSelection.z_stop ?? shownSelection.z + 1) - shownSelection.z >= 2),
  );
  useEffect(() => {
    if (!surfaceAvailable) setSurfaceOpen(false);
  }, [surfaceAvailable]);
  const changeCorrectionView = useCallback((plane: Plane, index: number) => {
    setCorrectionPoints([]);
    setCorrectionView({ plane, index });
  }, []);
  const setCorrectionMutationBusy = useCallback((value: boolean) => {
    setBusy((current) =>
      value
        ? (current ?? "correction")
        : current === "correction"
          ? null
          : current,
    );
  }, []);
  useEffect(() => {
    if (!presenting || tab !== "Correction" || !selectedResult || isLargeResult(selectedResult)) {
      setCorrectionViewLoading(false);
      return;
    }
    const token = ++resultViewToken.current;
    const expected = selectedResult;
    const axis = planeAxis(correctionView.plane);
    setCorrectionViewLoading(true);
    setResultView(null);
    void api
      .execute("result_view", {
        result_id: expected.id,
        axis,
        index: correctionView.index,
        labels: true,
      })
      .then((value) => {
        const rendered = exactResultView(
          value,
          expected,
          axis,
          correctionView.index,
        );
        if (token !== resultViewToken.current) return;
        setResultView(rendered);
        setError(null);
        setCorrectionViewLoading(false);
      })
      .catch((caught) => {
        if (token !== resultViewToken.current) return;
        setResultView(null);
        setError(
          message(
            caught,
            "Could not render the selected exact correction plane.",
          ),
        );
        setCorrectionViewLoading(false);
      });
    return () => {
      if (token === resultViewToken.current) resultViewToken.current++;
    };
  }, [
    presenting,
    api,
    correctionView.index,
    correctionView.plane,
    selectedResult?.id,
    selectedResult?.revision_hash,
    tab,
  ]);
  const expectedCorrectionAxis = planeAxis(correctionView.plane);
  const correctionViewReady = Boolean(
    selectedResult &&
    resultView &&
    resultView.resultId === selectedResult.id &&
    resultView.revisionHash === selectedResult.revision_hash &&
    resultView.axis === expectedCorrectionAxis &&
    resultView.index === correctionView.index,
  );
  const correctionPlaneSpacing = useMemo(
    () =>
      planeSpacing(
        correctionViewReady ? (resultView?.geometry ?? null) : null,
        correctionView.plane,
      ),
    [correctionView.plane, correctionViewReady, resultView?.geometry],
  );
  const displayedResultView =
    tab === "Correction"
      ? correctionViewReady
        ? resultView
        : null
      : resultView?.resultId === resultId
        ? resultView
        : null;
  const displayedPlane =
    displayedResultView?.axis === "y"
      ? "XZ"
      : displayedResultView?.axis === "x"
        ? "YZ"
        : "XY";
  const displayedPlaneNumber = displayedResultView
    ? displayedResultView.index + 1 + (continuousVolume && displayedResultView.axis === "z" ? selectedResult?.selection?.z ?? 0 : 0)
    : undefined;
  const displayedPlaneDimensions = displayedResultView
    ? planeDimensions(displayedResultView.shape, displayedPlane)
    : { width: 0, height: 0 };
  const displayedCentroid = centroidOnView(
    populationObject?.centroid_index ?? (selectedRow === null ? null : rows[selectedRow]?.centroid_index),
    displayedResultView,
  );
  const exactGroupHighlight = populationHighlight && selectedResult && populationHighlight.result_id === selectedResult.id &&
    populationHighlight.revision_hash === selectedResult.revision_hash && populationHighlight.source_id === selectedResult.source_id &&
    populationHighlight.source_sha256 === selectedResult.source_sha256 ? populationHighlight : null;
  const groupCentroids = useMemo(() => exactGroupHighlight?.centroids.flatMap((row) => {
    const point = centroidOnView(row.centroid_index, displayedResultView); return point ? [point] : [];
  }) ?? [], [exactGroupHighlight, displayedResultView]);
  const sourceResultOverlay = useMemo(() => {
    if (!source || source.locator_state === "relink-required" || !selectedResult || !displayedResultView) return null;
    const resolved = resolveResultPlaneOverlay(source, selectedResult, { ...displayedResultView, image: displayedResultView.labelImage ?? displayedResultView.image }, 1);
    return resolved.ok ? resolved.overlay : null;
  }, [source, selectedResult, displayedResultView]);
  const resolvedLocatedCell = useMemo(() => {
    if (!locatedCellContext || !source || source.locator_state === "relink-required" || !selectedResult) return null;
    if (
      locatedCellContext.studyScope !== exportDraftStudy ||
      locatedCellContext.sourceId !== source.id ||
      locatedCellContext.sourceSha256 !== source.sha256 ||
      locatedCellContext.resultId !== selectedResult.id ||
      locatedCellContext.revisionHash !== selectedResult.revision_hash
    ) {
      return null;
    }
    return locatedCellContext;
  }, [locatedCellContext, source, selectedResult, exportDraftStudy]);
  const sourceResultSelection = useMemo(() => {
    const persisted = selectedResult?.selection;
    if (!persisted) return null;
    if (resolvedLocatedCell) {
      return {
        ...persisted,
        c: resolvedLocatedCell.channel,
        z: resolvedLocatedCell.z,
        t: resolvedLocatedCell.t,
      };
    }
    // Channel-mapped results retain their grid; c belongs to the source display.
    return persisted.c === undefined ? { ...persisted, c: shownSelection.c } : persisted;
  }, [selectedResult?.selection, shownSelection.c, resolvedLocatedCell]);
  const pendingSourceResultCanvas = useMemo(() => {
    const shape = selectedResult?.arrays?.image?.shape;
    if (tab !== "Correction" || !correctionViewLoading || !source || !selectedResult ||
        correctionView.plane !== "XY" || correctionView.index !== 0 ||
        selectedResult.source_id !== source.id || selectedResult.source_sha256 !== source.sha256 ||
        !Array.isArray(shape) || shape.length !== 2 || !selectedResult.geometry) return false;
    return resolveResultPlaneOverlay(source, selectedResult, {
      image: "data:image/png;base64,pending",
      shape,
      resultId: selectedResult.id,
      revisionHash: selectedResult.revision_hash,
      axis: "z",
      index: 0,
      geometry: selectedResult.geometry,
    }).ok;
  }, [correctionView.index, correctionView.plane, correctionViewLoading, selectedResult, source, tab]);
  const resultDrawing = useMemo(() => tab === "Correction" && correctionPreview
    ? { ...correctionPreview, points: correctionPoints } : null,
  [tab, correctionPreview, correctionPoints]);

  const selectObject = useCallback(
    async (
      index: number,
      options?: { changeSlice?: boolean; preserveZoom?: boolean; locate?: boolean },
    ) => {
      const row = rows[index];
      if (!row || !resultId) return;
      if (rawVolumeOpen) { setSelectedRow(index); setPopulationObject(row); return; }
      const center = row.centroid_index;
      if (
        !Array.isArray(center) ||
        center.some((v) => typeof v !== "number" || !Number.isFinite(v))
      )
        return;

      let targetX: number | null = null;
      let targetY: number | null = null;

      if (center.length === 3) {
        const targetSlice = Math.round(center[0]);
        if (options?.changeSlice !== false) {
          if (
            !displayedResultView ||
            displayedResultView.axis !== "z" ||
            displayedResultView.index !== targetSlice
          ) {
            const expectedResult = resultId;
            const exactResult = snapshot?.results.find(
              (item) => item.id === resultId,
            );
            if (!exactResult) return;
            const token = ++resultViewToken.current;
            const rendered = await report(
              async () =>
                exactResultView(
                  await api.execute("result_view", {
                    result_id: expectedResult,
                    axis: "z",
                    index: targetSlice,
                    labels: true,
                  }),
                  exactResult,
                  "z",
                  targetSlice,
                ),
              "Could not show the selected object plane.",
            );
            if (!rendered || token !== resultViewToken.current) return;
            setResultView(rendered);
          }
        }
        targetX = center[2];
        targetY = center[1];
      } else if (center.length === 2) {
        targetX = center[1];
        targetY = center[0];
      }

      if (targetX !== null && targetY !== null) {
        if (sourceResultOverlay) {
          const uv = centroidOnView(center, displayedResultView);
          if (uv) {
            const srcPoint = resultPixelToSourcePoint(sourceResultOverlay, {
              u: Math.round(uv.u),
              v: Math.round(uv.v),
            });
            if (srcPoint) {
              targetX = srcPoint.x;
              targetY = srcPoint.y;
            }
          }
        } else if (selectedResult?.selection) {
          const offsetX = selectedResult.selection.x ?? 0;
          const offsetY = selectedResult.selection.y ?? 0;
          targetX += offsetX;
          targetY += offsetY;
        }
        setControlledViewCamera({
          x: targetX,
          y: targetY,
          scale: options?.locate
            ? Math.max(viewCameraRef.current?.scale ?? 1, 1.5)
            : (viewCameraRef.current ? viewCameraRef.current.scale : 1),
        });
      }

      setSelectedRow(index);
      setPopulationObject(row);
    },
    [rows, resultId, snapshot?.results, report, api, sourceResultOverlay, displayedResultView, selectedResult, rawVolumeOpen],
  );

  const locatePopulationObject = async (row: Record<string, unknown>) => {
    if (!selectedResult || !Number.isSafeInteger(row.label) || Number(row.label) < 1) return;
    if (rawVolumeOpen) { chooseVolumeLabel(Number(row.label)); setVolumeLocateRequest(n => n + 1); return; }
    const exact = selectedResult;
    const token = ++objectPickToken.current;
    const navigation = largeNavigationIntent.current;
    const current = () => token === objectPickToken.current && navigation === largeNavigationIntent.current;
    try {
      const located = await api.execute("population_locate", {
        result_id: exact.id, revision_hash: exact.revision_hash, label: row.label,
      }) as { result_id: string; revision_hash: string; label: number; point_index: number[] };
      if (!current()) return;
      const shape = exact.arrays?.labels?.shape ?? exact.arrays?.image?.shape;
      const point = located.point_index;
      if (located.result_id !== exact.id || located.revision_hash !== exact.revision_hash || located.label !== row.label ||
          !shape || !Array.isArray(point) || point.length !== shape.length ||
          point.some((value, index) => !Number.isSafeInteger(value) || value < 0 || value >= shape[index]))
        throw new Error("Object location does not match this result revision.");
      if (isLargeResult(exact)) { setLargeObject(row); setLargeFocus({ point_index: [point[0], point[1]] }); return; }
      const index = point.length === 3 ? point[0] : 0;
      const planeToken = ++resultViewToken.current;
      const view = exactResultView(await api.execute("result_view", {
        result_id: exact.id, axis: "z", index, labels: true,
      }), exact, "z", index);
      if (!current() || planeToken !== resultViewToken.current) return;
      setResultView(view);
      setPopulationObject(row);
      const loadedIndex = rows.findIndex((item) => item.label === row.label);
      setSelectedRow(loadedIndex < 0 ? null : loadedIndex);
      if (source && point.length === 2) {
        const resolved = resolveResultPlaneOverlay(source, exact, view, 1);
        if (resolved.ok) {
          const target = resultPixelToSourcePoint(resolved.overlay, { u: point[1], v: point[0] });
          if (target) setControlledViewCamera({ x: target.x, y: target.y, scale: Math.max(viewCameraRef.current?.scale ?? 1, 1.5) });
        }
      }
    } catch (caught) { if (current()) setError(message(caught, "Could not locate this object.")); }
  };

  const resolvedAgreementContext = useMemo(() => {
    if (!agreementContext || !snapshot || !source || !selectedResult) return null;
    if (agreementContext.studyScope !== exportDraftStudy || agreementContext.sourceId !== source.id || agreementContext.sourceSha256 !== source.sha256) return null;
    const agreement = snapshot.results.find((item) =>
      item.id === agreementContext.agreementId && item.revision_hash === agreementContext.agreementRevisionHash &&
      item.kind === "annotation-agreement" && item.source_id === source.id && item.source_sha256 === source.sha256,
    );
    if (!agreement) return null;
    if (selectedResult.id === agreement.id && selectedResult.revision_hash === agreement.revision_hash) {
      return { agreement, role: null as AgreementDifferenceRole | null };
    }
    const parents = resolveAgreementParents(snapshot, agreement);
    if (parents.prediction && selectedResult.id === parents.prediction.id && selectedResult.revision_hash === parents.prediction.revision_hash) {
      return { agreement, role: "prediction" as AgreementDifferenceRole };
    }
    if (parents.reference && selectedResult.id === parents.reference.id && selectedResult.revision_hash === parents.reference.revision_hash) {
      return { agreement, role: "reference" as AgreementDifferenceRole };
    }
    return null;
  }, [agreementContext, snapshot, source, selectedResult, exportDraftStudy]);

  useEffect(() => {
    if (agreementContext && !resolvedAgreementContext) {
      agreementLocateToken.current++;
      setAgreementContext(null);
    }
  }, [agreementContext, resolvedAgreementContext]);

  useEffect(() => {
    agreementLocateToken.current++;
  }, [exportDraftStudy, source?.id, source?.sha256]);

  const locateAgreementDifference = async (request: AgreementLocateRequest) => {
    if (!snapshot || !source || busy || documentSwitch.current) {
      throw new Error("Finish the current edit or operation before locating a saved difference.");
    }
    const agreement = snapshot.results.find((item) =>
      item.id === request.agreementId && item.revision_hash === request.agreementRevisionHash &&
      item.kind === "annotation-agreement" && item.source_id === source.id && item.source_sha256 === source.sha256,
    );
    if (!agreement) {
      throw new Error("The selected annotation agreement revision is no longer available on this source.");
    }
    const parents = resolveAgreementParents(snapshot, agreement);
    const targetParent = request.role === "prediction" ? parents.prediction : parents.reference;
    if (!targetParent) {
      throw new Error(`Exact ${request.role} revision for this agreement is unavailable in this study. Restore it before locating objects.`);
    }
    const scope = exportDraftStudy;
    const srcId = source.id;
    const srcSha = source.sha256;
    const locateToken = ++agreementLocateToken.current;
    const pickToken = ++objectPickToken.current;
    const navIntent = ++largeNavigationIntent.current;
    const loadToken = ++resultLoadToken.current;
    const planeToken = ++resultViewToken.current;
    const isCurrent = () =>
      locateToken === agreementLocateToken.current &&
      pickToken === objectPickToken.current &&
      navIntent === largeNavigationIntent.current &&
      loadToken === resultLoadToken.current &&
      planeToken === resultViewToken.current &&
      currentStudyScope.current === scope &&
      !documentSwitch.current;

    const rawLocated = await api.execute("annotation_evaluation_get", {
      result_id: agreement.id,
      revision_hash: agreement.revision_hash,
      table: "locate",
      role: request.role,
      label: request.label,
    });
    if (!isCurrent()) return;
    const located = validateAgreementLocateResponse(rawLocated, agreement, targetParent, request.role, request.label);

    const [record, rendered] = await Promise.all([
      api.execute("result", { result_id: targetParent.id, offset: 0, limit: 200 }),
      api.execute("result_view", { result_id: targetParent.id, axis: "z", index: 0, labels: true }),
    ]);
    if (!isCurrent()) return;
    const page = record as { result?: ResearchResult; measurements?: Array<Record<string, unknown>> };
    if (page.result?.id !== targetParent.id || page.result?.revision_hash !== targetParent.revision_hash ||
        page.result?.source_id !== targetParent.source_id || page.result?.source_sha256 !== targetParent.source_sha256) {
      throw new Error("The parent result revision changed before the difference could be shown.");
    }
    const view = exactResultView(rendered, targetParent, "z", 0);
    const activeDifference: AgreementDifferenceTarget = {
      ...request,
      targetResultId: targetParent.id,
      targetRevisionHash: targetParent.revision_hash,
      targetLabelsSha256: located.target.labels_sha256,
      pointIndex: located.point_index,
      centroidIndex: located.centroid_index,
      bboxStart: located.bbox_start,
      bboxStopExclusive: located.bbox_stop_exclusive,
      pixelCount: located.pixel_count,
      sourcePointXy: located.source_point_xy,
      sourceCentroidXy: located.source_centroid_xy,
      worldPointXyz: located.world_point_xyz,
      distanceUnit: located.distance_unit,
    };
    const measurements = page.measurements ?? [];
    const rowIndex = measurements.findIndex((item) => item.label === request.label);
    const highlightedObject = rowIndex >= 0
      ? { ...measurements[rowIndex], label: request.label, centroid_index: located.point_index }
      : { label: request.label, centroid_index: located.point_index };
    setSharedPreview(null);
    setRawVolumeOpen(false);
    setAbCompareMode(false);
    setResultId(targetParent.id);
    setResultView(view);
    setRows(measurements);
    setSelectedRow(rowIndex < 0 ? null : rowIndex);
    setPopulationObject(highlightedObject);
    setAgreementContext({
      studyScope: scope,
      sourceId: srcId,
      sourceSha256: srcSha,
      agreementId: agreement.id,
      agreementRevisionHash: agreement.revision_hash,
      activeDifference,
    });
    const resolvedOverlay = resolveResultPlaneOverlay(source, targetParent, { ...view, image: view.labelImage ?? view.image }, 1);
    const cameraTarget = resolvedOverlay.ok
      ? resultPixelToSourcePoint(resolvedOverlay.overlay, { u: located.point_index[1], v: located.point_index[0] })
      : { x: (targetParent.selection?.x ?? 0) + located.point_index[1] + 0.5, y: (targetParent.selection?.y ?? 0) + located.point_index[0] + 0.5 };
    if (cameraTarget) {
      setControlledViewCamera({ x: cameraTarget.x, y: cameraTarget.y, scale: Math.max(viewCameraRef.current?.scale ?? 1, 1.5) });
    }
  };

  const returnToAgreement = () => {
    if (!resolvedAgreementContext) return;
    const { agreement } = resolvedAgreementContext;
    agreementLocateToken.current++;
    setAgreementContext((prev) => prev && prev.agreementId === agreement.id && prev.agreementRevisionHash === agreement.revision_hash
      ? { ...prev, activeDifference: null } : prev);
    void navigateExactResult(agreement, exportDraftStudy, "review");
  };

  useEffect(() => {
    cellLocateToken.current++;
    setLocatedCellContext(null);
    setPendingCellNavigation(null);
    setOpenCellTableId(null);
    setCellFindRequest(null);
  }, [exportDraftStudy]);

  useEffect(() => {
    if (locatedCellContext && !resolvedLocatedCell) {
      setLocatedCellContext(null);
    }
  }, [locatedCellContext, resolvedLocatedCell]);

  const applyCellNavigation = useCallback(
    async (
      nav: {
        studyScope: string;
        source: ResearchSource;
        result: ResearchResult;
        label: number;
        pointIndex: number[];
        resultZIndex: number;
        channel: number;
        z: number;
        t: number;
        tableId: string;
      },
      isCurrent: () => boolean,
    ) => {
      const loadToken = ++resultLoadToken.current;
      const planeToken = ++resultViewToken.current;
      const pickToken = ++objectPickToken.current;
      const stillCurrent = () =>
        isCurrent() &&
        loadToken === resultLoadToken.current &&
        planeToken === resultViewToken.current &&
        pickToken === objectPickToken.current &&
        currentStudyScope.current === nav.studyScope &&
        !documentSwitch.current;

      const indexed = isLargeResult(nav.result);
      let view: ReturnType<typeof exactResultView> | null = null;
      let measurements: Array<Record<string, unknown>> = [];
      let rowIndex = -1;
      let highlighted: Record<string, unknown>;
      if (indexed) {
        const picked = await api.execute("large_result_pick", {
          result_id: nav.result.id, revision_hash: nav.result.revision_hash,
          u: nav.pointIndex[1], v: nav.pointIndex[0],
        }) as { result_id: string; revision_hash: string; label: number; measurement: Record<string, unknown> | null };
        if (!stillCurrent()) return;
        if (picked?.result_id !== nav.result.id || picked.revision_hash !== nav.result.revision_hash ||
            picked.label !== nav.label || picked.measurement?.label !== nav.label)
          throw new Error("The located indexed pixel does not belong to the saved object.");
        highlighted = picked.measurement;
      } else {
        const [record, rendered] = await Promise.all([
          api.execute("result", { result_id: nav.result.id, offset: 0, limit: 200 }),
          api.execute("result_view", { result_id: nav.result.id, axis: "z", index: nav.resultZIndex, labels: true }),
        ]);
        if (!stillCurrent()) return;
        const page = record as { result?: ResearchResult; measurements?: Array<Record<string, unknown>> };
        if (page.result?.id !== nav.result.id || page.result.revision_hash !== nav.result.revision_hash ||
            page.result.source_id !== nav.result.source_id || page.result.source_sha256 !== nav.result.source_sha256)
          throw new Error("The bound result revision changed before the cell could be shown.");
        view = exactResultView(rendered, nav.result, "z", nav.resultZIndex);
        measurements = page.measurements ?? [];
        rowIndex = measurements.findIndex((item) => item.label === nav.label);
        highlighted = { ...measurements[rowIndex], label: nav.label, centroid_index: nav.pointIndex };
      }

      setSharedPreview(null);
      setRawVolumeOpen(false);
      setSurfaceOpen(false);
      setAbCompareMode(false);
      setProjection("plane");
      setStudyFocused(false);
      setSelection((current) => {
        const { z_stop: _stop, ...plane } = current;
        return { ...plane, c: nav.channel, z: nav.z, t: nav.t };
      });
      if (nav.source.metadata.sample_semantics !== "rgb-components") {
        setChannels((current) =>
          current.map((channel) => ({ ...channel, visible: channel.channel === nav.channel })),
        );
      }
      setResultId(nav.result.id);
      setResultView(view);
      setRows(measurements);
      setSelectedRow(rowIndex < 0 ? null : rowIndex);
      setPopulationObject(indexed ? null : highlighted);
      setLargeObject(indexed ? highlighted : null);
      setLargeFocus(indexed ? { point_index: [nav.pointIndex[0], nav.pointIndex[1]] } : null);
      setLocatedCellContext({
        studyScope: nav.studyScope,
        sourceId: nav.source.id,
        sourceSha256: nav.source.sha256,
        resultId: nav.result.id,
        revisionHash: nav.result.revision_hash,
        label: nav.label,
        pointIndex: nav.pointIndex,
        channel: nav.channel,
        z: nav.z,
        t: nav.t,
        tableId: nav.tableId,
      });

      if (view && nav.pointIndex.length === 2) {
        const resolved = resolveResultPlaneOverlay(
          nav.source,
          nav.result,
          { ...view, image: view.labelImage ?? view.image },
          1,
        );
        const cameraTarget = resolved.ok
          ? resultPixelToSourcePoint(resolved.overlay, { u: nav.pointIndex[1], v: nav.pointIndex[0] })
          : {
              x: (nav.result.selection?.x ?? 0) + nav.pointIndex[1] + 0.5,
              y: (nav.result.selection?.y ?? 0) + nav.pointIndex[0] + 0.5,
            };
        if (cameraTarget) {
          setControlledViewCamera({
            x: cameraTarget.x,
            y: cameraTarget.y,
            scale: Math.max(viewCameraRef.current?.scale ?? 1, 1.5),
          });
        }
      }
    },
    [api],
  );

  const locateCellRow = async (tablePage: ObservationTablePage, row: ObservationRow) => {
    if (!snapshot || busy || documentSwitch.current) {
      throw new Error("Finish the current edit or operation before locating a cell in the image.");
    }
    beginObjectSelection();
    const target = resolveObservationNavigationTarget(snapshot, tablePage, row);
    const scope = exportDraftStudy;
    const locateToken = cellLocateToken.current;
    const intent = ++largeNavigationIntent.current;
    const isCurrent = () =>
      locateToken === cellLocateToken.current &&
      intent === largeNavigationIntent.current &&
      currentStudyScope.current === scope &&
      !documentSwitch.current;

    const reportCurrentFailure = (error: unknown) => { if (isCurrent()) throw error; };
    const operation = target.binding.result_schema === "loci.research-result/v2" ? "large_result_locate" : "population_locate";
    const located = (await api.execute(operation, {
      result_id: target.result.id,
      revision_hash: target.result.revision_hash,
      label: target.row.label,
    }).catch(reportCurrentFailure)) as { result_id: string; revision_hash: string; label: number; point_index: number[] };
    if (!isCurrent()) return;

    const point = located?.point_index;
    if (
      !located ||
      located.result_id !== target.result.id ||
      located.revision_hash !== target.result.revision_hash ||
      located.label !== target.row.label ||
      !Array.isArray(point) ||
      point.length !== target.expectedShape.length ||
      point.some((coord, index) => !Number.isSafeInteger(coord) || coord < 0 || coord >= target.expectedShape[index])
    ) {
      throw new Error("Object location returned a stale or out-of-bounds pixel for this saved cell.");
    }

    const resultZIndex = point.length === 3 ? point[0] : 0;
    const targetZ = point.length === 3 ? target.baseZ + point[0] : target.baseZ;
    const sourceDims = target.source.metadata.dimensions;
    if (sourceDims && (targetZ < 0 || targetZ >= sourceDims.z)) {
      throw new Error(`Located Z plane ${targetZ + 1} is out of range for "${target.source.name}".`);
    }

    pendingStudyNavigation.current = null;
    setPendingResultNavigation(null);

    if (sourceId === target.source.id && !sourceIsChanging && viewSettingsReady) {
      setPendingCellNavigation(null);
      await applyCellNavigation(
        {
          studyScope: scope,
          source: target.source,
          result: target.result,
          label: target.row.label,
          pointIndex: point,
          resultZIndex,
          channel: target.channelIndex,
          z: targetZ,
          t: target.t,
          tableId: tablePage.table_id,
        },
        isCurrent,
      ).catch(reportCurrentFailure);
      return;
    }

    setPendingCellNavigation({
      studyScope: scope,
      intent,
      sourceId: target.source.id,
      sourceSha256: target.source.sha256,
      resultId: target.result.id,
      revisionHash: target.result.revision_hash,
      label: target.row.label,
      pointIndex: point,
      resultZIndex,
      channel: target.channelIndex,
      z: targetZ,
      t: target.t,
      tableId: tablePage.table_id,
    });
    setProjection("plane");
    setRawVolumeOpen(false);
    setSurfaceOpen(false);
    setAbCompareMode(false);
    setStudyFocused(false);
    setSourceId(target.source.id);
  };

  useEffect(() => {
    if (!presenting || !pendingCellNavigation) return;
    if (
      pendingCellNavigation.studyScope !== exportDraftStudy ||
      pendingCellNavigation.intent !== largeNavigationIntent.current
    ) {
      setPendingCellNavigation(null);
      return;
    }
    if (sourceId === pendingCellNavigation.sourceId && currentSourcePreparation?.phase === "failed") {
      setPendingCellNavigation(null);
      setError(currentSourcePreparation.error ?? "Could not open the saved cell's source image.");
      return;
    }
    if (
      !snapshot ||
      sourceId !== pendingCellNavigation.sourceId ||
      sourceIsChanging ||
      !viewSettingsReady
    ) {
      return;
    }
    const nav = pendingCellNavigation;
    const exactSource = snapshot.sources.find(
      (entry) => entry.id === nav.sourceId && entry.sha256 === nav.sourceSha256,
    );
    const exactResult = snapshot.results.find(
      (entry) =>
        entry.id === nav.resultId &&
        entry.revision_hash === nav.revisionHash &&
        entry.source_id === nav.sourceId &&
        entry.source_sha256 === nav.sourceSha256,
    );
    setPendingCellNavigation(null);
    if (!exactSource || !exactResult) {
      setError("The bound source or result revision changed before the cell could be located.");
      return;
    }
    const locateToken = cellLocateToken.current;
    const isCurrent = () =>
      locateToken === cellLocateToken.current &&
      nav.intent === largeNavigationIntent.current &&
      currentStudyScope.current === nav.studyScope &&
      !documentSwitch.current;
    void applyCellNavigation(
      {
        studyScope: nav.studyScope,
        source: exactSource,
        result: exactResult,
        label: nav.label,
        pointIndex: nav.pointIndex,
        resultZIndex: nav.resultZIndex,
        channel: nav.channel,
        z: nav.z,
        t: nav.t,
        tableId: nav.tableId,
      },
      isCurrent,
    ).catch((caught) => {
      if (isCurrent()) setError(message(caught, "Could not locate this saved cell in the image."));
    });
  }, [
    presenting,
    pendingCellNavigation,
    currentSourcePreparation,
    snapshot,
    sourceId,
    sourceIsChanging,
    viewSettingsReady,
    exportDraftStudy,
    applyCellNavigation,
  ]);

  const activeImageObject = useMemo<ActiveImageObjectRef | null>(() => {
    if (!source || !selectedResult || source.id !== selectedResult.source_id ||
        selectedResult.source_sha256 !== source.sha256) return null;
    const activeObj = isLargeResult(selectedResult) ? largeObject : populationObject;
    const label = Number(activeObj?.label ?? (isLargeResult(selectedResult) || selectedRow === null ? null : rows[selectedRow]?.label));
    if (!Number.isSafeInteger(label) || label < 1) return null;
    return {
      source_id: source.id,
      source_name: source.name,
      source_sha256: source.sha256,
      result_id: selectedResult.id,
      revision_hash: selectedResult.revision_hash,
      label,
    };
  }, [source, selectedResult, largeObject, populationObject, selectedRow, rows]);

  const showObjectInCellsTable = useCallback(
    (target: ObservationFindTarget, explicitTableId?: string) => {
      setStudyOpened(true);
      setStudySection("cells");
      setTab("Study");
      setCellFindRequest((old) => ({
        study: exportDraftStudy,
        request: {
          target,
          serial: (old?.request.serial ?? 0) + 1,
          ...(explicitTableId ? { tableId: explicitTableId } : {}),
        },
      }));
    },
    [exportDraftStudy],
  );

  const handleObjectClick = useCallback(
    async (point: { x: number; y: number }) => {
      if (drawingAnalysisRegion || !displayedResultView || !resultId) return;
      let uv: { u: number; v: number } | null = null;
      if (sourceResultOverlay) {
        uv = sourcePointToResultPixel(sourceResultOverlay, point);
      } else {
        uv = { u: Math.round(point.x), v: Math.round(point.y) };
      }
      if (!uv) return;

      const token = ++objectPickToken.current;
      try {
        const response = (await api.execute("result_label_at", {
          result_id: resultId,
          revision_hash: displayedResultView.revisionHash,
          axis: displayedResultView.axis,
          index: displayedResultView.index,
          u: Math.round(uv.u),
          v: Math.round(uv.v),
        })) as { label: number; result_id: string; revision_hash: string } | undefined;

        if (token !== objectPickToken.current) return;
        if (!response || response.result_id !== resultId || response.revision_hash !== displayedResultView.revisionHash) return;
        if (response.label === 0) {
          setPopulationObject(null);
          setSelectedRow(null);
          return;
        }

        const label = response.label;
        const targetIndex = rows.findIndex((r) => r.label === label);
        if (targetIndex >= 0) {
          void selectObject(targetIndex, { changeSlice: false, preserveZoom: true });
        } else {
          const population = await api.execute("population_query", { result_id: resultId, revision_hash: displayedResultView.revisionHash, selected_label: label, limit: 1 }) as { result_id: string; revision_hash: string; source_id: string; source_sha256: string; selected: { row: Record<string, unknown> } | null };
          if (token !== objectPickToken.current || population.result_id !== resultId || population.revision_hash !== displayedResultView.revisionHash || population.source_id !== selectedResult?.source_id || population.source_sha256 !== selectedResult?.source_sha256) return;
          setPopulationObject(population.selected?.row ?? null);
          setSelectedRow(null);
        }
        if (tab === "Study" && studySection === "cells" && openCellTableId && source && selectedResult &&
            selectedResult.id === resultId && selectedResult.revision_hash === displayedResultView.revisionHash) {
          setCellFindRequest((old) => ({
            study: exportDraftStudy,
            request: {
              target: {
                source_id: source.id,
                result_id: resultId,
                revision_hash: displayedResultView.revisionHash,
                label,
              },
              serial: (old?.request.serial ?? 0) + 1,
              tableId: openCellTableId,
            },
          }));
        }
      } catch {
        // Ignore pick errors or revision race
      }
    },
    [drawingAnalysisRegion, displayedResultView, resultId, sourceResultOverlay, rows, api, selectObject, selectedResult, tab, studySection, openCellTableId, source, exportDraftStudy],
  );
  const displayedSpacing = planeSpacing(displayedResultView?.geometry ?? null, displayedPlane);
  const resultAspectY = displayedSpacing ? displayedSpacing.v / displayedSpacing.u : 1;
  const canvasPlaneDimensions = displayedResultView
    ? displayedPlaneDimensions
    : { width: 1, height: 1 };
  useEffect(() => {
    if (!presenting) return;
    const frame = imageFrameRef.current;
    const sourceWidth = Math.max(1, canvasPlaneDimensions.width);
    const sourceHeight = Math.max(1, canvasPlaneDimensions.height);
    const update = () => {
      const bounds = frame?.getBoundingClientRect();
      const scale =
        imageScale === "fit" && bounds?.width && bounds.height
          ? Math.min(
              (bounds.width * 0.95) / sourceWidth,
              (bounds.height * 0.95) / (sourceHeight * resultAspectY),
            )
          : 1 / (window.devicePixelRatio || 1);
      const next = {
        width: sourceWidth * scale,
        height: sourceHeight * scale * resultAspectY,
      };
      setCanvasContentSize((old) =>
        Math.abs(old.width - next.width) < 0.01 &&
        Math.abs(old.height - next.height) < 0.01
          ? old
          : next,
      );
    };
    update();
    if (!frame || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(update);
    observer.observe(frame);
    return () => observer.disconnect();
  }, [
    presenting,
    canvasPlaneDimensions.height,
    canvasPlaneDimensions.width,
    imageScale,
    resultAspectY,
  ]);
  const redoChildren =
    snapshot?.results.filter((item) => item.parent_id === resultId) ?? [];
  const redoTargetId =
    redoStack.at(-1) ?? (redoChildren.length === 1 ? redoChildren[0].id : null);
  const openWorkbenchTab = async (next: WorkbenchTab) => {
    setToolsHidden(false);
    const opensDetectorPlane = next === "Detected points" || next === "2D nuclei" || next === "Nuclei and cells" || next === "3D plant cells" || next === "3D restoration" || next === "Phase-contrast cells" || next === "Embryo boundaries" || next === "µSAM box prompt";
    if (opensDetectorPlane && (assistantFollowing || assistantFollowBusy || busy || documentSwitch.current)) return;
    if (rawVolumeOpen && (opensDetectorPlane || ["Workflow", "Annotate", "Epidermis", "Correction"].includes(next))) {
      try { await volumeSceneFlush.current(); }
      catch (caught) { setVolumeSceneError(message(caught, "Save the current 3D view before changing workspaces.")); return; }
    }
    largeNavigationIntent.current++;
    largeSelectionIntent.current++;
    setTab(next);
    if (next === "Workflow") {
      setWorkflowOpened(true);
      setRawVolumeOpen(false); setSurfaceOpen(false); setAbCompareMode(false);
    }
    if (next === "Correction") { setRawVolumeOpen(false); setSurfaceOpen(false); }
    if (next === "Quantify") setQuantificationOpened(true);
    if (next === "Density") setDensityOpened(true);
    if (next === "Wound") setWoundOpened(true);
    if (next === "Morphology") setMorphologyOpened(true);
    if (next === "Tissue model") setTissueModelOpened(true);
    if (opensDetectorPlane || next === "Spatial expression") {
      if (next === "Spatial expression") setCytAssistOpened(true);
      setRawVolumeOpen(false);
      setSurfaceOpen(false);
      setAbCompareMode(false);
      setResultId(null);
      setResultView(null);
      setImage(null);
    }
    if (next === "3D plant cells") setProjection("plane");
    if (next === "3D restoration" || next === "Embryo boundaries") {
      setProjection("plane");
      setSelection(previous => previous.level === 0 ? previous : { ...previous, level: 0 });
    }
    if (next === "Phase-contrast cells" || next === "2D nuclei" || next === "Nuclei and cells" || next === "µSAM box prompt") {
      setProjection("plane");
      setSelection(previous => {
        if (previous.z_stop === undefined) return previous;
        const { z_stop: _stop, ...plane } = previous;
        return plane;
      });
    }
    if (next !== "Population") setStatisticsFocused(false);
    if (next === "Study") setStudyOpened(true);
    else setStudyFocused(false);
    if (next === "Population") { setPopulationOpened(true); setSurfaceOpen(false); setAbCompareMode(false); }
    if (next === "Annotate" || next === "Epidermis") {
      setRawVolumeOpen(false); setSurfaceOpen(false); setAbCompareMode(false);
      setProjection("plane");
      setSelection((previous) => { const { z_stop: _stop, ...plane } = previous; return plane; });
      if (next === "Epidermis") {
        setResultId(null); setResultView(null); setImage(null); setOrthogonalCrop(null);
      }
    }
  };
  const openFromPanel = (task: WorkbenchTab) => {
    dismissToolSearch.current?.();
    toolHeaderRef.current?.querySelector<HTMLElement>('button[role="combobox"]')?.focus();
    void openWorkbenchTab(task);
  };
  const studyNavigation = useRef({ snapshot, busy: busy !== null || documentSwitching, scope: exportDraftStudy, navigateExactResult, openWorkbenchTab });
  studyNavigation.current = { snapshot, busy: busy !== null || documentSwitching, scope: exportDraftStudy, navigateExactResult, openWorkbenchTab };
  // Publish only the current study summary and usable destinations. The image
  // workbench never subscribes to the Settings route or dialog lifetime.
  const settingsReady = presenting && !documentSwitching && !sourceIsChanging;
  const canOpenTool = Boolean(source && dimensions && snapshot?.project.project_id && !busy);
  const settingsOpenModels = useRef(openModelLibrary);
  settingsOpenModels.current = openModelLibrary;
  useEffect(() => {
    if (!onSettingsContext || !settingsReady) return;
    let active = true;
    const current = () => active && !documentSwitch.current &&
      studyNavigation.current.scope === exportDraftStudy &&
      studyNavigation.current.snapshot?.project.project_id === snapshot?.project.project_id;
    onSettingsContext({
      study: snapshot ? { project: snapshot.project, agent_sessions: snapshot.agent_sessions } : null,
      openModels: id => {
        if (!current()) return false;
        settingsOpenModels.current(id, "details");
        return true;
      },
      openTool: canOpenTool ? tab => {
        if (!current() || studyNavigation.current.busy) return false;
        void studyNavigation.current.openWorkbenchTab(tab);
        return true;
      } : undefined,
    });
    return () => { active = false; onSettingsContext(null); };
  }, [onSettingsContext, settingsReady, exportDraftStudy, canOpenTool, snapshot?.project, snapshot?.agent_sessions]);
  const studyNavigationContext = () => {
    const current = studyNavigation.current;
    if (documentSwitch.current || current.busy) throw new Error("Wait for the current operation before opening another study record.");
    if (current.scope !== exportDraftStudy) throw new Error("The open study changed. Return to Samples and choose the record again.");
    return current;
  };
  const inspectStudyResult = async (target: ResearchResult) => {
    const current = studyNavigationContext();
    const exact = resolveStudyResult(current.snapshot, target);
    const navigation = current.navigateExactResult(exact, current.scope);
    const intent = largeNavigationIntent.current;
    await navigation;
    const latest = studyNavigation.current;
    if (documentSwitch.current || latest.scope !== current.scope) throw new Error("The open study changed. Choose the result again in Samples.");
    resolveStudyResult(latest.snapshot, exact);
    if (intent !== largeNavigationIntent.current) throw new Error("The selected image or task changed. Choose the result again in Samples.");
    if (pendingStudyNavigation.current?.target === exact) pendingStudyNavigation.current.intent = largeNavigationIntent.current + 1;
    latest.openWorkbenchTab("Info");
  };
  const editStudyMetadata = (target: ResearchSource) => {
    const current = studyNavigationContext();
    const exact = resolveStudySource(current.snapshot, target);
    largeNavigationIntent.current++; largeSelectionIntent.current++; objectPickToken.current++;
    resultLoadToken.current++; resultViewToken.current++;
    pendingStudyNavigation.current = null;
    setPendingResultNavigation(null); setResultId(null); setResultView(null); setRows([]); setSelectedRow(null);
    setPopulationObject(null); setLargeObject(null); setCorrectionObjectTarget(null); setImage(null); setOrthogonalCrop(null);
    setRawVolumeOpen(false); setSurfaceOpen(false); setAbCompareMode(false); setProjection("plane");
    setSelectedSourceIds([exact.id]); setSelectionAnchorId(exact.id); setSelectionPivotIds([exact.id]);
    setSourceId(exact.id);
    current.openWorkbenchTab("Info");
  };
  const nativeAgentApi = window.lociAgentWorkspace;
  const agentWorkflowTargets = useAgentWorkflowTargets(api, snapshot, exportDraftStudy, presenting && Boolean(nativeAgentApi) && !documentSwitching);
  const agentCurrentTargets = useMemo(() => agentWorkflowTargets.map(({ version: _version, ...target }) => target), [agentWorkflowTargets]);
  const inspectableAgentPreviewIds = useMemo(() => snapshot?.jobs.filter(job => job.state === "succeeded" &&
    (isModelPreview(job.operation) || ["workflow_preview", "exploration_preview", "exploration_compare"].includes(job.operation))).map(job => job.id) ?? [], [snapshot?.jobs]);
  const [agentWorkflowNavigation, setAgentWorkflowNavigation] = useState<AgentWorkflowNavigation | null>(null);
  const agentWorkflowCompletion = useRef<{ requestId: string; resolve(): void; reject(error: Error): void } | null>(null);
  const finishAgentWorkflow = useCallback((requestId: string, error?: string) => {
    const pending = agentWorkflowCompletion.current;
    if (!pending || pending.requestId !== requestId) return;
    agentWorkflowCompletion.current = null;
    if (error) pending.reject(new Error(error)); else pending.resolve();
  }, []);
  useEffect(() => {
    agentWorkflowCompletion.current?.reject(new Error("The study changed before workflow navigation finished."));
    agentWorkflowCompletion.current = null; setAgentWorkflowNavigation(null);
  }, [exportDraftStudy]);
  const agentNavigationView = useRef({ snapshot, scope: exportDraftStudy, sourceId, source, sourceIsChanging, viewSettingsReady,
    viewReadyKey, resultId, resultView, sourceResultOverlay, pendingResultNavigation, pendingAgentSource, sharedPreview, tab, resultSection, jobsOpen, busy });
  agentNavigationView.current = { snapshot, scope: exportDraftStudy, sourceId, source, sourceIsChanging, viewSettingsReady,
    viewReadyKey, resultId, resultView, sourceResultOverlay, pendingResultNavigation, pendingAgentSource, sharedPreview, tab, resultSection, jobsOpen, busy };
  const navigateAgentWorkspace = async (request: AgentWorkspaceNavigationRequest, nativeCurrent: () => boolean) => {
    if (!snapshot || !resultNavigationReady || documentSwitch.current || !nativeCurrent())
      throw new Error("Finish the current edit or operation before opening recorded evidence.");
    const scope = exportDraftStudy, intent = agentInteraction.current.generation;
    const current = () => nativeCurrent() && currentStudyScope.current === scope && !documentSwitch.current && agentInteraction.current.generation === intent;
    const target = request.target;
    if (volumeBridge.current && ["open-source", "open-result", "review-result", "inspect-preview", "open-workflow"].includes(request.intent)) {
      await volumeSceneFlush.current();
      if (!current()) throw new Error("The view changed while saving its current 3D state.");
    }
    let ready: () => boolean;
    if (request.intent === "configure-access") {
      if (!source || !dimensions) throw new Error("Select a current source before configuring agent access.");
      await openWorkbenchTab("Agent");
      ready = () => agentNavigationView.current.tab === "Agent" && Boolean(document.querySelector(".research-agent"));
    } else if (request.intent === "open-source") {
      if (!target) throw new Error("The recorded source target is missing.");
      const exact = agentSourceTarget(snapshot, target);
      if (!openAgentSource(target)) throw new Error("The recorded source could not be opened.");
      ready = () => {
        const view = agentNavigationView.current;
        const selected = target.selection;
        return view.sourceId === exact.id && !view.sourceIsChanging && view.viewSettingsReady && !view.pendingAgentSource &&
          view.tab === "Display" && Boolean(document.querySelector(`[data-viewer-source="${exact.id}"][data-prepared="true"]`)) && view.viewReadyKey.startsWith(`${exact.id}:${exact.sha256}:`) &&
          (!selected || view.viewReadyKey === viewerPlaneKey(exact, selected));
      };
    } else if (request.intent === "open-result" || request.intent === "review-result") {
      if (!target) throw new Error("The recorded result target is missing.");
      const exact = agentResultTarget(snapshot, target);
      const openReview = request.intent === "review-result" || exact.kind === "annotation-agreement";
      agentRenderedOverlay.current = null;
      setSharedPreview(null); setRawVolumeOpen(false); setTab(openReview ? "Info" : "Display"); setFocusedPanel(null);
      await navigateExactResult(exact, scope, "review", current);
      if (!current()) throw new Error("The recorded result navigation was superseded.");
      if (openReview) await openWorkbenchTab("Info");
      ready = () => {
        const view = agentNavigationView.current;
        if (view.sourceId !== exact.source_id || view.resultId !== exact.id || view.pendingResultNavigation ||
            view.resultView?.resultId !== exact.id || view.resultView.revisionHash !== exact.revision_hash || view.busy ||
            (openReview && (view.tab !== "Info" || view.resultSection !== "review"))) return false;
        if (view.sourceResultOverlay) return agentRenderedOverlay.current === view.sourceResultOverlay.key;
        const image = document.querySelector<HTMLImageElement>("img[alt='Exact selected result revision']");
        return Boolean(image?.complete && image.naturalWidth > 0 && image.getAttribute("src") === view.resultView.image);
      };
    } else if (request.intent === "open-job") {
      const exact = snapshot.jobs.find(job => job.id === target?.id && job.request_hash === target?.sha256);
      if (!exact) throw new Error("The recorded job revision is unavailable.");
      setJobsOpen(true);
      ready = () => agentNavigationView.current.jobsOpen && Boolean(document.querySelector("[aria-label='Job center']"));
    } else if (request.intent === "inspect-preview") {
      if (!target || !await inspectAgentPreview(target, request.approvalId)) throw new Error("The exact retained preview is unavailable.");
      ready = () => {
        const view = agentNavigationView.current;
        const panel = document.querySelector(".agent-preview-comparison");
        const images = panel ? Array.from(panel.querySelectorAll<HTMLImageElement>("img")) : [];
        if (request.approvalId && panel?.querySelector<HTMLButtonElement>("button[data-preview-approval-id]:enabled")
          ?.dataset.previewApprovalId !== request.approvalId) return false;
        return view.sharedPreview?.preview.job_id === target.id && view.sharedPreview.approvalId === request.approvalId && view.sharedPreview.study === scope && view.tab === "Display" &&
          images.length > 0 && images.every(image => image.complete && image.naturalWidth > 0);
      };
    } else {
      const exact = agentWorkflowTargets.find(item => item.id === target?.id &&
        (target?.revision === undefined || item.revision === target.revision) && (target?.sha256 === undefined || item.sha256 === target.sha256));
      if (!target || !exact) throw new Error("The exact recorded workflow is unavailable.");
      await openWorkbenchTab("Workflow");
      if (!current()) throw new Error("Workflow navigation was superseded.");
      if (exact.version === 2) setGraphOpened(true);
      let painted = false;
      const opened = new Promise<void>((resolve, reject) => { agentWorkflowCompletion.current = { requestId: request.requestId, resolve: () => { painted = true; resolve(); }, reject }; });
      setAgentWorkflowNavigation({ requestId: request.requestId, target, version: exact.version, current });
      // The panel fetches and validates the exact revision, then confirms its committed selection.
      try { await Promise.race([opened, waitForAgentNavigation(() => painted, current)]); }
      finally { if (agentWorkflowCompletion.current?.requestId === request.requestId) agentWorkflowCompletion.current = null; }
      ready = () => painted && agentNavigationView.current.tab === "Workflow" &&
        Array.from(document.querySelectorAll<HTMLElement>("[data-agent-workflow-id]")).some(element =>
          element.dataset.agentWorkflowId === exact.id && element.dataset.agentWorkflowRevision === String(exact.revision) &&
          element.dataset.agentWorkflowSha256 === exact.sha256);
    }
    await waitForAgentNavigation(ready, current);
    if (!current()) throw new Error("The recorded navigation no longer belongs to this study.");
  };
  const agentPublishedPacket = useMemo(() => snapshot ? { snapshot, follow: followAgent, refreshError: agentRefreshError,
    currentTargets: agentCurrentTargets, inspectablePreviewJobIds: inspectableAgentPreviewIds } : null,
    [snapshot, followAgent, agentRefreshError, agentCurrentTargets, inspectableAgentPreviewIds]);
  const agentWorkspace = useAgentWorkspaceHost(nativeAgentApi, {
    scope: JSON.stringify([exportDraftStudy, agentBindingEpoch]), switching: documentSwitching || !presenting, packet: agentPublishedPacket,
  }, {
    control: async (request, current) => {
      if (!current() || !api.controlAgentSession) throw new Error("Agent controls are unavailable for this study.");
      if (request.action === "approve_request" && snapshot?.agent_sessions?.approvals.some(item =>
        item.id === request.approval_id && requiresModelInspection(item))) throw new Error("Inspect and approve the retained model preview in the main window.");
      const next = await api.controlAgentSession(request);
      return current() ? next : null;
    },
    navigate: navigateAgentWorkspace,
    follow: (value, current) => { if (!current()) throw new Error("The Follow command is stale."); flushSync(() => setFollowAgent(value)); },
  }, setError);
  async function refreshAgentConnection() {
    const next = await agentSnapshotFence.current.read(api.getSnapshot);
    if (!next || documentSwitch.current || currentStudyScope.current !== exportDraftStudy ||
        !snapshot || next.project.project_id !== snapshot.project.project_id)
      throw new Error("The active study changed. Check the connection in the open study.");
    setSnapshot(next);
    setAgentRefreshError(null);
  }
  const opening = openingPreview.visible;
  const handoff = opening?.target;
  const openingId = opening?.preview.opening_id;
  const adoptingOpening = Boolean(handoff && documentSwitching && documentEpoch + 1 === handoff.documentEpoch);
  const exactOpeningSource = Boolean(handoff && handoff.documentEpoch === documentEpoch &&
    handoff.projectId === snapshot?.project.project_id && handoff.sourceId === source?.id &&
    handoff.sourceSha256 === source?.sha256 && handoff.navigation === largeNavigationIntent.current);
  const openingVolumeReady = exactOpeningSource && currentSourcePreparation?.phase === "ready" &&
    rawVolumeOpen && canOpenRawVolume;
  const openingChannels = handoff
    ? volumeTarget?.channels ?? channels.filter((channel) => channel.visible).map((channel) => channel.channel)
    : [];
  const openingSelectionKey = handoff ? JSON.stringify([
    volumeTarget?.t ?? shownSelection.t, openingChannels.length ? openingChannels : [shownSelection.c],
  ]) : null;
  const currentOpeningSelection = openingSelection.current?.id === openingId ? openingSelection.current?.key : undefined;
  const suppliedOpeningSelection = handoff && Array.isArray(rawVolume?.context.components) && JSON.stringify([
    rawVolume.context.t, rawVolume.context.components.map((channel) => channel.channel_index),
  ]);
  const keepOpeningPreview = Boolean(opening && (!handoff || adoptingOpening || (
    exactOpeningSource && tab === "Display" && dimensions && source?.locator_state !== "relink-required" &&
    !displayedError && !rawVolumeError && currentSourcePreparation?.phase !== "failed" &&
    (currentSourcePreparation?.phase !== "ready" || (openingVolumeReady && !resultId && !surfaceOpen)) &&
    (!currentOpeningSelection || currentOpeningSelection === openingSelectionKey) &&
    (!suppliedOpeningSelection || suppliedOpeningSelection === openingSelectionKey)
  )));
  useLayoutEffect(() => {
    if (!handoff || !openingId) {
      openingSelection.current = null;
    } else if (!keepOpeningPreview) {
      hideOpeningPreview(openingId);
    } else if (openingVolumeReady && openingSelectionKey && openingSelection.current?.id !== openingId) {
      openingSelection.current = { id: openingId, key: openingSelectionKey };
    }
  }, [handoff, hideOpeningPreview, keepOpeningPreview, openingId, openingSelectionKey, openingVolumeReady]);
  const handleOpeningVolumeRender = useCallback((status: RawVolumeOpeningRenderStatus) => {
    if (!openingId || !handoff) return;
    if (status.kind === "failed" || (status.volume === rawVolume &&
        status.volume.context.source_id === handoff.sourceId &&
        status.volume.context.source_sha256 === handoff.sourceSha256)) {
      hideOpeningPreview(openingId);
    }
  }, [handoff, hideOpeningPreview, openingId, rawVolume]);
  const editSourceChannels = (value: Channel[]) => {
    autoRequestToken.current++;
    setChannels(value);
    setRgbMapping(null);
  };
  const resetSourceDisplay = () => editSourceChannels(defaultChannels);
  const autoSourceDisplay = (channel?: number) => {
    if (!source) return;
    const currentSource = source.id;
    const token = displayToken.current;
    const autoToken = ++autoRequestToken.current;
    const planeKey = autoPlaneKey;
    void report(async () => {
      const output = await api.execute("viewer_defaults", { source_id: currentSource, t: shownSelection.t, z: shownSelection.z,
        ...(isRgb ? { c: shownSelection.c } : {}), auto: true }) as { source_id: string; source_sha256: string; channels: Channel[] };
      if (displayToken.current !== token || projectionSourceId.current !== currentSource ||
          autoRequestToken.current !== autoToken || autoPlaneRef.current !== planeKey) return;
      if (output.source_id !== currentSource || output.source_sha256 !== source.sha256 || !Array.isArray(output.channels))
        throw new Error("Auto range does not match the selected source.");
      setChannels((old) => old.map((item) => {
        const auto = output.channels.find((candidate) => candidate.channel === item.channel);
        return auto && (channel === undefined || item.channel === channel) ? { ...item, low: auto.low, high: auto.high } : item;
      }));
    }, "Could not calculate a full-source range.");
  };
  const detachDisplayButton = useRef<HTMLButtonElement>(null);
  const detachPreprocessButton = useRef<HTMLButtonElement>(null);
  const displayGrabArea = useRef<HTMLDivElement>(null);
  const preprocessGrabArea = useRef<HTMLDivElement>(null);
  const imageToolbar = useRef<HTMLDivElement>(null);
  const imageDetachPending = useRef(false);
  const restoreInspectorFocus = useRef<"display" | "preprocess" | null>(null);
  const [showToolsAlongsideInspector, setShowToolsAlongsideInspector] = useState(false);
  const inspectorCanvasAvailable = Boolean(window.lociDisplayInspectorOwner && sourcePlaneReady && dimensions && !resultId);
  const displayAvailable = inspectorCanvasAvailable && channels.length > 0 && !drawingAnalysisRegion;
  const displayTarget = useMemo<DisplayInspectorTarget | null>(() => displayAvailable && source ? {
    sourceId: source.id, sourceSha256: source.sha256, studyGeneration: studyEpoch, documentGeneration: documentEpoch,
  } : null, [displayAvailable, source?.id, source?.sha256, studyEpoch, documentEpoch]);
  const displaySnapshot = useMemo<DisplayInspectorSnapshot | null>(() => {
    if (!displayTarget || !source || !dimensions) return null;
    const { axes, sample_semantics, physical_calibration, palette, channel_names, channel_dtypes } = source.metadata;
    const calibration = shownSelection.level === 0 ? physical_calibration : source.metadata.levels?.find(
      (level) => level.index === shownSelection.level)?.calibration;
    return {
      source: { id: source.id, sha256: source.sha256, name: source.name, source_kind: source.source_kind,
        metadata: { dimensions, axes, sample_semantics, physical_calibration: calibration && { spacing: calibration.spacing, unit: calibration.unit },
          palette, channel_names, channel_dtypes } },
      channels, selection: shownSelection, projection: resolvedProjection, interpretation, rgbMapping,
      viewReady: viewReadyKey === viewerPlaneKey(source, shownSelection),
    };
  }, [displayTarget, source, dimensions, channels, shownSelection, resolvedProjection, interpretation, rgbMapping, viewReadyKey]);
  const applyInspectorEdit = (action: DisplayInspectorAction): boolean => {
    if (!displayTarget || !source || !dimensions || documentSwitch.current) return false;
    switch (action.kind) {
      case "channel": {
        const selected = channels.find((channel) => channel.channel === action.channel);
        if (!selected) return false;
        if ((action.edit.field === "window" || action.edit.field === "level") &&
            source.source_kind !== "medical" && interpretation !== "medical") return false;
        const maximum = isRgb ? (source.metadata.channel_dtypes?.[shownSelection.c] === "uint16" ? 65535 : 255) : null;
        const next = applyDisplayChannelEdit(selected, action.edit, maximum);
        if (!next) return false;
        editSourceChannels(channels.map((channel) => channel === selected ? next : channel));
        return true;
      }
      case "plane": {
        if (action.value >= dimensions[action.axis] || (action.axis === "c" && !isRgb)) return false;
        selectSourcePlane({ ...shownSelection, [action.axis]: action.value });
        return true;
      }
      case "projection": {
        if (dimensions.z < 2 || (isRgb && action.value !== "plane")) return false;
        const { z_stop: _stop, ...plane } = shownSelection;
        setProjection(action.value);
        selectSourcePlane(action.value === "plane" ? plane : { ...plane, z: 0, z_stop: dimensions.z });
        return true;
      }
      case "auto":
        if (action.plane.t !== shownSelection.t || action.plane.z !== shownSelection.z || action.plane.c !== shownSelection.c ||
          (action.channel !== undefined && !channels.some((channel) => channel.channel === action.channel))) return false;
        autoSourceDisplay(action.channel);
        return true;
      case "reset": resetSourceDisplay(); return true;
      case "compare": setCompareDefault(action.active); return true;
    }
  };
  const preprocessTarget = useMemo<DisplayInspectorTarget | null>(() => inspectorCanvasAvailable && source ? {
    kind: "preprocess", sourceId: source.id, sourceSha256: source.sha256, studyGeneration: studyEpoch, documentGeneration: documentEpoch,
  } : null, [inspectorCanvasAvailable, source?.id, source?.sha256, studyEpoch, documentEpoch]);
  const preprocessSpatialUnit = source ? punctaDistanceUnit(source, shownSelection) : UNVERIFIED_DISTANCE_UNIT;
  const preprocessSourceLabel = source && snapshot ? sourceLabelForId(snapshot.sources, source.id) : "";
  const canRestorePreprocessNumbers = externalNumbersInvalid && !busy;
  const preprocessSnapshot = useMemo<PreprocessInspectorSnapshot | null>(() => {
    if (!preprocessTarget || !dimensions) return null;
    return { kind: "preprocess", source: { id: preprocessTarget.sourceId, sha256: preprocessTarget.sourceSha256, name: preprocessSourceLabel },
      dimensions, selection: shownSelection, spatialUnit: preprocessSpatialUnit, drawing: drawingPreprocessRegion,
      revision: preprocessContext.revision, editor: preprocessEditor.view, previewDisabled: !canPreviewPreprocess,
      restoreNumbers: canRestorePreprocessNumbers };
  }, [preprocessTarget, preprocessSourceLabel, dimensions, shownSelection, preprocessSpatialUnit, drawingPreprocessRegion,
    preprocessContext.revision, preprocessEditor.view, canPreviewPreprocess, canRestorePreprocessNumbers]);
  const selectWholePreprocessImage = () => {
    const native = sourceMeta?.dimensions ?? dimensions;
    if (!native) return;
    setSelection((old) => ({ ...old, x: 0, y: 0, width: native.x, height: native.y, level: 0 }));
    setRegionDrawing(null);
    setImage(null);
  };
  const startAnalysisRegion = (owner: Tab) => {
    setRegionDrawing({ tab: owner, scope: selectionScope });
    setRawVolumeOpen(false);
    setAbCompareMode(false);
    setSurfaceOpen(false);
    setResultId(null);
    setResultView(null);
    setImage(null);
    setFocusedPanel(null);
  };
  const applyPreprocessEdit = (edit: PreprocessInspectorEdit): boolean => {
    if (!preprocessSnapshot || documentSwitch.current) return false;
    if (!("revision" in edit)) return preprocessEditor.apply(edit);
    if (edit.revision !== preprocessSnapshot.revision) return false;
    switch (edit.kind) {
      case "preview":
        if (!canPreviewPreprocess) return false;
        if (tab !== "Process") void openWorkbenchTab("Process");
        setFocusedPanel(null);
        void preview();
        return true;
      case "whole": selectWholePreprocessImage(); return true;
      case "draw":
        if (tab !== "Process") void openWorkbenchTab("Process");
        startAnalysisRegion("Process");
        return true;
      case "cancel-draw":
        if (!drawingPreprocessRegion) return false;
        setRegionDrawing(null);
        return true;
      case "restore-numbers":
        if (!canRestorePreprocessNumbers) return false;
        restoreAppliedNumbers();
        return true;
    }
  };
  const inspector = useDisplayInspectorOwner({
    target: displayTarget, snapshot: displaySnapshot, apply: applyInspectorEdit,
    onClosed: (reason) => {
      setCompareDefault(false);
      setShowToolsAlongsideInspector(false);
      if (reason === "revoked") autoRequestToken.current++;
      else {
        setToolsHidden(false);
        restoreInspectorFocus.current = "display";
        if (reason === "unavailable") setError("The Display window closed unexpectedly. Display controls are back in the workspace.");
      }
    },
  }, {
    target: preprocessTarget, snapshot: preprocessSnapshot, apply: applyPreprocessEdit,
    onClosed: (reason, binding) => {
      setShowToolsAlongsideInspector(false);
      if (reason === "revoked" || documentSwitch.current || binding.sourceId !== source?.id || binding.sourceSha256 !== source.sha256 ||
          binding.studyGeneration !== studyEpoch || binding.documentGeneration !== documentEpoch) return;
      setToolsHidden(false);
      restoreInspectorFocus.current = "preprocess";
      if (reason === "dock") return;
      // A native interruption may discard text that the owner never received.
      setRegionDrawing((current) => current?.tab === "Process" ? null : current);
      reportNumberValidity("preprocess-interrupted", false);
      setError(PREPROCESS_INTERRUPTED);
    },
  }, setError);
  const preprocessDetached = inspector.detached && inspector.binding?.kind === "preprocess";
  const displayDetached = inspector.detached && !inspector.binding?.kind;
  const imageDetachKey = source ? `${documentEpoch}:${studyEpoch}:${source.id}:${source.sha256}` : "";
  const imageDetachDisabled = !source || Boolean(busy) || documentSwitching || sourceIsChanging ||
    !viewSettingsReady || source.locator_state === "relink-required" || correctionPoints.length > 0;
  const detachImage = (options?: ImageWindowPlacement) => {
    const native = window.lociImageWindows, store = viewStore.current;
    if (!source || !native || imageDetachDisabled || imageDetachPending.current || documentSwitch.current) return;
    const navigation = largeNavigationIntent.current;
    const current = () => !documentSwitch.current && currentStudyScope.current === exportDraftStudy &&
      navigation === largeNavigationIntent.current && viewStore.current === store &&
      agentNavigationView.current.source?.id === source.id && agentNavigationView.current.source.sha256 === source.sha256;
    imageDetachPending.current = true;
    void report(async () => {
      // Capture the visible source before joining the serial persistence queue.
      const presentation: ImageWindowPresentation = {
        interpretation, mode: rawVolumeOpen ? "volume" : "plane", volumeDisplay,
        channels, selection: shownSelection, projection: resolvedProjection,
        camera: viewCameraRef.current, tool: "navigate", draft: [], annotations: [],
        showScaleBar: preferences.viewer.showScaleBar,
        showNavigator: preferences.viewer.showNavigator,
      };
      if (!await store?.flush()) throw new Error("Save the display settings before detaching this image.");
      if (!current()) return;
      const seed = { sourceSha256: source.sha256, presentation };
      if (options) await native.open(source.id, seed, options);
      else await native.open(source.id, seed);
    }, "Could not open the image window.", current).finally(() => { imageDetachPending.current = false; });
  };
  useLayoutEffect(() => {
    if (inspector.binding || !restoreInspectorFocus.current) return;
    const button = restoreInspectorFocus.current === "preprocess" ? detachPreprocessButton.current : detachDisplayButton.current;
    restoreInspectorFocus.current = null;
    (button && !button.disabled ? button : toolsToggle.current)?.focus();
  });
  const imagesHeaderRef = useRef<HTMLDivElement>(null);
  const detachImagesButton = useRef<HTMLButtonElement>(null);
  const restoreNavigatorFocus = useRef(false);
  const studyNavigatorAvailable = Boolean(window.lociStudyNavigatorOwner && presenting && snapshot);
  const studyNavigatorTarget = useMemo<StudyNavigatorTarget | null>(() => studyNavigatorAvailable && snapshot ? {
    projectId: snapshot.project.project_id ?? null,
    studyGeneration: studyEpoch,
    documentGeneration: documentEpoch,
  } : null, [studyNavigatorAvailable, snapshot?.project.project_id, studyEpoch, documentEpoch]);
  const studyNavigatorSources = useMemo(
    () => (snapshot ? snapshot.sources.map(trimStudyNavigatorSource) : []),
    [snapshot?.sources],
  );
  const studyNavigatorResultCounts = useMemo(() => {
    if (!snapshot) return undefined;
    const counts: Record<string, number> = {};
    for (const item of snapshot.sources) counts[item.id] = 0;
    for (const result of snapshot.results) {
      if (result.source_id in counts) counts[result.source_id] += 1;
    }
    return counts;
  }, [snapshot?.sources, snapshot?.results]);
  const studyNavigatorSnapshot = useMemo<StudyNavigatorSnapshot | null>(() => {
    if (!studyNavigatorTarget || !snapshot) return null;
    const knownIds = new Set(studyNavigatorSources.map((item) => item.id));
    const active = source && knownIds.has(source.id) ? source : null;
    return {
      studyName: snapshot.project.title || "Study",
      sources: studyNavigatorSources,
      activeSourceId: active?.id ?? null,
      activeSourceSha256: active?.sha256 ?? null,
      selectedSourceIds: selectedSourceIds.filter((id) => knownIds.has(id)),
      resultCounts: studyNavigatorResultCounts,
      reorderDisabled: busy !== null || documentSwitching,
      busy: busy !== null || documentSwitching,
    };
  }, [
    studyNavigatorTarget,
    snapshot?.project.title,
    studyNavigatorSources,
    source?.id,
    source?.sha256,
    selectedSourceIds,
    studyNavigatorResultCounts,
    busy,
    documentSwitching,
  ]);
  const applyStudyNavigatorAction = (action: StudyNavigatorAction): boolean => {
    if (!studyNavigatorTarget || !snapshot || documentSwitch.current) return false;
    switch (action.kind) {
      case "activate": {
        const matched = snapshot.sources.find(
          (item) => item.id === action.sourceId && item.sha256 === action.sourceSha256,
        );
        if (!matched) return false;
        const syntheticEvent = {
          metaKey: action.modifier === "toggle",
          ctrlKey: false,
          shiftKey: action.modifier === "range",
        } as React.MouseEvent;
        void handleSourceClick(matched, syntheticEvent, action.visibleSourceIds);
        return true;
      }
      case "toggle-selection": {
        const matched = snapshot.sources.find(
          (item) => item.id === action.sourceId && item.sha256 === action.sourceSha256,
        );
        if (!matched) return false;
        toggleSourceSelection(matched);
        return true;
      }
      case "reorder": {
        if (busy !== null || documentSwitching || action.order.length !== snapshot.sources.length) return false;
        const byId = new Map(snapshot.sources.map((item) => [item.id, item]));
        const seen = new Set<string>();
        const nextSources: ResearchSource[] = [];
        for (const item of action.order) {
          const matched = byId.get(item.sourceId);
          if (!matched || matched.sha256 !== item.sourceSha256 || seen.has(item.sourceId)) return false;
          seen.add(item.sourceId);
          nextSources.push(matched);
        }
        persistSourceOrder(nextSources);
        return true;
      }
    }
  };
  const studyNavigator = useStudyNavigatorOwner({
    target: studyNavigatorTarget,
    snapshot: studyNavigatorSnapshot,
    apply: applyStudyNavigatorAction,
    onClosed: (reason) => {
      if (reason === "revoked") return;
      setSourcesHidden(false);
      restoreNavigatorFocus.current = true;
      if (reason === "unavailable") {
        setError("The Images window closed unexpectedly. Image navigation is back in the workspace.");
      }
    },
  }, setError);
  const imagesDetached = studyNavigator.detached;
  useLayoutEffect(() => {
    if (studyNavigator.binding || !restoreNavigatorFocus.current) return;
    restoreNavigatorFocus.current = false;
    const button = detachImagesButton.current;
    (button && !button.disabled ? button : sourcesToggle.current)?.focus();
  });
  useEffect(() => {
    if (!drawingAnalysisRegion) return;
    const cancel = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) setRegionDrawing(null);
    };
    window.addEventListener("keydown", cancel);
    return () => window.removeEventListener("keydown", cancel);
  }, [drawingAnalysisRegion]);
  const inspectorOwnsTab = (displayDetached && tab === "Display") || (preprocessDetached && tab === "Process");
  const toolsPanelHidden = toolsHidden || (inspectorOwnsTab && !showToolsAlongsideInspector);
  toggleWorkbenchTools.current = () => {
    if (inspectorOwnsTab) setShowToolsAlongsideInspector(toolsPanelHidden);
    setToolsHidden(!toolsPanelHidden);
  };
  // Keep the keyed preview outside the Activity boundaries through verification.
  const provisionalVolume = presenting && keepOpeningPreview && opening && <VolumeOpeningPreview
    key={openingId} payload={opening.preview} preparingVerifiedVolume={Boolean(handoff)}
    onHide={hideOpeningPreview} />;
  if (!snapshot)
    return (
      <>
      <ReactActivity mode={presenting ? "visible" : "hidden"}>
      <main className={`image-first-empty${emptyDropActive ? " is-drag-active" : ""}`} aria-label="Loci workspace"
        inert={documentSwitching} aria-busy={documentSwitching || undefined}
        onDragEnter={(event) => {
          if (!event.dataTransfer.types.includes("Files")) return;
          event.preventDefault();
          emptyDropDepth.current += 1;
          setEmptyDropActive(true);
        }}
        onDragOver={(event) => {
          if (!event.dataTransfer.types.includes("Files")) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "copy";
        }}
        onDragLeave={(event) => {
          if (!event.dataTransfer.types.includes("Files")) return;
          emptyDropDepth.current = Math.max(0, emptyDropDepth.current - 1);
          if (emptyDropDepth.current === 0) setEmptyDropActive(false);
        }}
        onDrop={(event) => {
          event.preventDefault();
          resetEmptyDrop();
          const files = Array.from(event.dataTransfer.files);
          if (event.dataTransfer.types.includes("Files") && files.length && api.openDropped) {
            void report(async () => {
              const output = await api.openDropped!(files);
              if (output) {
                adopt(output, output.sources[output.sources.length - 1]?.id);
              }
            }, "Could not open the dropped images.");
          }
        }}>
        <header className="image-first-header"><div className="brand-lockup"><BrandMark /><span className="brand-name">Loci</span></div>
          <span />
          {setupActivity}
          <button type="button" className="model-library-header-btn" onClick={() => openModelLibrary()}>Model Zoo</button>
          <UpdateAvailable onOpen={onOpenUpdates} />
          {onOpenSettings && <button type="button" title="Appearance and preferences" aria-label="Open settings" onClick={onOpenSettings}>
            <Settings className="settings-gear" aria-hidden="true" />
          </button>}
        </header>
        <ImageWelcome api={api} onOpen={(kind) => void openImages(kind)}
          onOpenVolumeImage={desktopApi.openVolumeImage ? () => void openVolumeImage() : undefined}
          onConvert={api.inspectVendor && api.convertVendor ? () => void createEmptyStudy("Vendor import") : undefined}
          onExample={api.tryExample ? () => { resetEmptyDrop(); void report(() => api.tryExample!().then(adopt), "Could not create the offline example."); } : undefined}
          onStudy={() => { resetEmptyDrop(); void report(() => api.openStudy().then(adopt), "Could not open this study."); }}
          onEmptyStudy={() => void createEmptyStudy()}
          onLegacy={() => void openLegacy()} state={session} onError={setError}
          onRecovery={next => { if (next) setError(null); adopt(next); }}
          onRecentReadError={setRecentReadError}
          onRetryRecent={() => {
            // Retrying history must leave the researcher on the list to choose a study.
            restoreAttempt.current += 1;
            setRestoreError(previous => recentRegistryError(previous) ? null : previous);
            setRecoveryAttempt(n => n + 1);
          }}
          dragActive={emptyDropActive} busy={busy !== null || documentSwitching} />
        {(busy || documentSwitching) && <div className="welcome-progress" role="status">{busy === "creating study" ? "Creating study…" : documentSwitching ? "Updating workspace…" : "Opening images…"}</div>}
        {welcomeError && <ResearchError error={welcomeError} onDismiss={() => {
          if (error) setError(null);
          else if (welcomeReadError(restoreError)) setRestoreError(null);
          else setSessionReadError(null);
        }} />}
        <ContextHelp enabled={preferences.viewer.contextualHelp && !welcomeError} />
        {modelLibraryState !== null && (
          <ModelLibraryDialog
            api={api} transfer={zooTransfer}
            onClose={closeModelLibrary}
            initialModelId={modelLibraryState.initialModelId}
            initialView={modelLibraryState.initialView}
            reducedMotion={preferences.motion === "reduced"}
            onOpenLink={
              api.openModelLibraryLink
                ? (linkId) => api.openModelLibraryLink!(linkId)
                : undefined
            }
            nucleiInstall={nucleiInstallController}
            getWorkbenchRouteUnavailableReason={zooRouteUnavailable}
            onSelectWorkbenchRoute={handleSelectModelLibraryRoute}
          />
        )}
      </main>
      </ReactActivity>
      {provisionalVolume}
      </>
    );
  const changeSegmentationChannel = (channel: number) => {
    if (!source || !dimensions || busy || documentSwitching || documentSwitch.current || sourceIsChanging || !viewSettingsReady || source.locator_state === "relink-required" ||
        !Number.isInteger(channel) || channel < 0 || channel >= dimensions.c) return;
    setSelection((old) => ({ ...old, c: channel }));
  };
  const declaredChannels = snapshot.channels?.find((record) => record.id === source?.id && record.data.source_sha256 === source?.sha256)?.data.channels;
  const segmentationChannelNames = Array.from({ length: dimensions?.c ?? 0 }, (_, index) =>
    declaredChannels?.find((channel) => channel.index === index)?.name.trim() || source?.metadata.channel_names?.[index]?.trim() || `Channel ${index + 1}`);
  const is3D = Boolean(rawVolumeOpen || (dimensions && dimensions.z > 1));
  // A shortcut must never discard a range to enter single-plane annotation.
  const suggestedTask = source && dimensions && sourcePlaneReady && interpretation === "auto" &&
    !pendingResultNavigation && !pendingModel && currentSourcePreparation?.phase === "ready" &&
    (selectedResult ? selectedResult.source_id === source.id && selectedResult.source_sha256 === source.sha256
      : annotationCoordinatesAvailable && shownSelection.z_stop === undefined)
    ? imageTask(dimensions.t, Boolean(selectedResult)) : undefined;
  const showDisplayPanel = source && dimensions && tab === "Display" && !rawVolumeOpen && !abCompareMode && !displayDetached;
  const canFocusPanel = Boolean(source && (["Analyze", "Workflow", "Model", "Agent", "Density", "Wound", "Morphology"].includes(tab) || (tab === "Info" && !isLargeResult(selectedResult))));
  const panelFocused = !toolsPanelHidden && canFocusPanel && focusedPanel === tab;
  const imageStageHidden = !toolsPanelHidden &&
    (panelFocused || (tab === "Population" && statisticsFocused) || (tab === "Study" && studyFocused));
  const requestedApproval = snapshot.agent_sessions?.approvals.find(item => item.id === sharedPreview?.approvalId);
  const reviewApproval = requestedApproval && sharedPreview?.study === exportDraftStudy &&
    !agentRefreshError && !documentSwitching && !imageStageHidden && tab === "Display" &&
    source?.id === sharedPreview.preview.source_id && source?.sha256 === sharedPreview.preview.source_sha256 &&
    modelApprovalTarget(requestedApproval, snapshot)?.sha256 === sharedPreview.preview.request_sha256 &&
    matchesModelApproval(sharedPreview.preview, requestedApproval) ? requestedApproval : undefined;
  const imageDetachTitle = correctionPoints.length ? "Finish or discard the current correction draft before detaching"
    : "Drag outside the window or click to detach the image. This window becomes the control panel.";
  const sendToDisplay = otherDisplayAvailable && source && window.lociImageWindows &&
    <button type="button" aria-label="Show source image on other display" disabled={imageDetachDisabled}
      title={correctionPoints.length ? imageDetachTitle : "Show the source image on the other display and keep controls here"}
      onClick={() => detachImage("other-display")}>
      <MonitorUp aria-hidden="true" />{!imageStageHidden && <span>Other display</span>}
    </button>;
  const focusLabel = panelFocused ? "Show image" : tab === "Workflow" ? "Focus workflow" : tab === "Model" || tab === "Agent" ? "Focus setup" : "Focus panel";
  const pathLabel = source?.browser_location ? sourceDisplayPath(source, snapshot.sources) : null;
  const imageTitle = pathLabel ?? source?.name ?? (snapshot.sources.length ? snapshot.project.title : "No image open");
  const sourceStem = source?.name.replace(/\.[^.]+$/, "");
  const showStudyTitle = source && ![source.name, sourceStem, sourceStem?.replace(/\.ome$/i, "")].includes(snapshot.project.title);
  return (
    <>
    {visible && !presenting && <p role="status">Refreshing study…</p>}
    <main data-compact-panels={compactPanels || undefined} data-sources-hidden={sourcesHidden} data-tools-hidden={toolsPanelHidden}
      className={`research-workbench image-first-workbench ${is3D ? "is-3d-active" : ""} ${panelFocused ? "is-panel-focused" : ""} ${tab === "Workflow" ? "is-workflow-workspace" : ""} ${tab === "Population" ? `is-statistics-workspace${statisticsFocused ? " is-statistics-focused" : ""}` : ""} ${tab === "Study" ? `is-study-workspace${studyFocused ? " is-study-focused" : ""}` : ""}`} aria-label="Research workspace"
      hidden={!presenting} inert={!presenting || documentSwitching} aria-busy={documentSwitching || undefined}
      style={
        {
          display: presenting ? undefined : "none",
          "--research-sources-width": `${sourcesWidth}px`,
          "--research-inspector-width": `${inspectorWidth}px`,
          cursor: isDraggingSources ? "col-resize" : undefined,
          userSelect: isDraggingSources ? "none" : undefined,
        } as React.CSSProperties
      }
      onDragOver={(event) => { if (event.dataTransfer.types.includes("Files")) event.preventDefault(); }}
      onDrop={(event) => {
        event.preventDefault();
        const files = Array.from(event.dataTransfer.files);
        if (api.openDropped && files.length) {
          void report(async () => {
            const previous = new Set(snapshot?.sources.map((item) => item.id));
            const output = await api.openDropped!(files);
            if (output) {
              const added = output.sources.find((item) => !previous.has(item.id)) ?? output.sources[output.sources.length - 1];
              adopt(output, added?.id);
            }
          }, "Could not open the dropped images.");
        }
      }}
>
      <ReactActivity mode={presenting ? "visible" : "hidden"}>
      <header>
        <div className="brand-lockup"><BrandMark /><span className="brand-name">Loci</span></div>
        <span className="workbench-header-divider workbench-header-divider--optional" aria-hidden="true" />
        <button ref={sourcesToggle} className="shell-panel-toggle" type="button" aria-controls="research-image-list"
          aria-expanded={!sourcesHidden} aria-label={sourcesHidden ? "Show image list" : "Hide image list"}
          title={`${sourcesHidden ? "Show" : "Hide"} image list (${workbenchModifier()}[)`} onClick={() => setSourcesHidden(value => !value)}><PanelLeft /></button>
        <div className="workbench-document" title={snapshot.project.title}>
          {showStudyTitle && <><span className="workbench-study-title" title={snapshot.project.title}>{snapshot.project.title}</span><ChevronRight aria-hidden="true" /></>}
          <strong className="active-image-name" aria-label="Active image"><span aria-label={pathLabel ? "Current image path" : undefined}><WorkbenchFilename name={imageTitle} /></span></strong>
        </div>
        {setupActivity}
        <span className="session-save-state" title="Saved annotations, results and study records are stored locally. Use Keep draft locally to recover an unfinished annotation in a later session."><CheckCircle2 aria-hidden="true" /><span className="session-save-state__label">{session.status === "ready" && session.storage === "managed" ? "Records autosaved" : "Records saved locally"}</span></span>
        <span className="workbench-header-divider workbench-header-divider--optional" aria-hidden="true" />
        <button className="shell-file-action" aria-label="Add images…" title="Add images to this study" onClick={() => void openImages()}><ImagePlus /><span>Add images…</span></button>
        <button className="shell-file-action" aria-label="Save study" title="Choose a name and location for this study" disabled={!api.saveAs}
          onClick={() => void report(() => api.saveAs!().then(adopt), "Could not save this study.")}><Save /><span>Save study…</span></button>
        <details className="workbench-file-menu"
          onKeyDown={(event) => { if (event.key === "Escape") { event.currentTarget.open = false; event.currentTarget.querySelector("summary")?.focus(); } }}
          onBlur={(event) => { if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false; }}
          onClick={(event) => { if (event.target instanceof Element && event.target.closest("button")) event.currentTarget.open = false; }}><summary title="Open folders, series and studies; save a study copy">File<ChevronDown aria-hidden="true" /></summary><div>
          {desktopApi.openVolumeImage && <button type="button" disabled={busy !== null} onClick={() => void openVolumeImage()}>Open image in 3D…</button>}
          <button onClick={() => void openImages("folder")}>Open folder</button>
          <button onClick={() => void openImages("dicom")}>Open DICOM series</button>
          <button onClick={() => void openImages("ome_zarr")}>Open OME-Zarr store</button>
          <button onClick={() => void report(() => api.openStudy().then(adopt), "Could not open this study.")}>Open study</button>
          <button onClick={() => void openLegacy()}>Open .loci-project</button>
          <button disabled={!api.saveAs} onClick={() => void report(() => api.saveAs!().then(adopt), "Could not save this study.")}>Save as study…</button>
          <button onClick={() => void report(async () => {
            const store = viewStore.current; store?.pause();
            if (store && !await store.flush()) { store.resume(); throw new Error("Could not save display settings before opening recent work."); }
            try { if (api.newSession) setSession(await api.newSession()); }
            catch (error) { store?.resume(); throw error; }
            viewStore.current = null; projectionSourceId.current = null; displayToken.current++;
            setViewSettingsReady(false); setSnapshot(null); void api.sessionState?.().then(setSession);
          }, "Could not open recent work.")}>Recent work</button>
          <button type="button" onClick={() => openModelLibrary()}>Model Zoo…</button>
        </div></details>
        <span className="workbench-header-divider workbench-header-divider--optional" aria-hidden="true" />
        <button ref={toolsToggle} type="button" className="shell-panel-toggle" aria-controls="research-tools-pane"
          aria-expanded={!toolsPanelHidden} aria-label={toolsPanelHidden ? "Show tools panel" : "Hide tools panel"}
          title={`${toolsPanelHidden ? "Show" : "Hide"} tools panel (${workbenchModifier()}])`} onClick={() => toggleWorkbenchTools.current()}><PanelRight /></button>
        <UpdateAvailable onOpen={onOpenUpdates} />
        {onOpenSettings && (
          <button className="shell-panel-toggle" title="Appearance and preferences" aria-label="Open settings" onClick={onOpenSettings}>
            <Settings className="settings-gear" aria-hidden="true" />
          </button>
        )}
      </header>
      {displayedError && <ResearchError error={displayedError} onDismiss={dismissDisplayedError} />}
      <ContextHelp enabled={preferences.viewer.contextualHelp && !displayedError} />
      <div className="research-sources-pane" id="research-image-list" hidden={sourcesHidden}>
        <aside className="research-sources">
          <div className="research-sources-header" ref={imagesHeaderRef}>
            <h2>
              Images{" "}
              {snapshot.sources.length > 0 && (
                <span className="research-sources-count">({snapshot.sources.length})</span>
              )}
            </h2>
            <div className="research-sources-header-actions">
              {studyNavigator.available && !imagesDetached && (
                <DetachablePanelHandle
                  ref={detachImagesButton}
                  label="Detach Images"
                  iconOnly
                  className="research-source-icon-btn"
                  grabArea={imagesHeaderRef}
                  disabled={!studyNavigatorTarget || snapshot.sources.length === 0 || Boolean(studyNavigator.binding)}
                  onDetach={() => studyNavigator.open()}
                  onDropOutside={dropPoint => studyNavigator.open({ atPointer: true, dropPoint })}
                />
              )}
              <button
                type="button"
                className="research-source-icon-btn"
                title="Add images"
                aria-label="Add images"
                onClick={() => void openImages()}
              >
                <Plus size={14} />
              </button>
              <button
                type="button"
                className="research-source-icon-btn"
                disabled={snapshot.sources.length === 0}
                title={
                  selectedSourceIds.length > 1
                    ? `Remove ${selectedSourceIds.length} selected images`
                    : "Remove selected image"
                }
                aria-label="Remove selected images"
                onClick={() => void handleCloseSelectedSources()}
              >
                <Trash2 size={14} />
              </button>
            </div>
          </div>
          {workspaceUndo && (
            <div className="workspace-change-receipt" role="status">
              <span>{workspaceUndo.message}</span>
              <button onClick={() => void handleWorkspaceUndo()}>Undo</button>
            </div>
          )}
          {imagesDetached ? (
            <div className="study-navigator-detached">
              <button type="button" onClick={studyNavigator.dock}><PanelLeft aria-hidden="true" />Dock Images</button>
            </div>
          ) : (
            <SourceTree key={`source-browser:${studyEpoch}`} sources={snapshot.sources} activeSourceId={sourceId}
              selectedSourceIds={selectedSourceIds} onActivate={handleSourceClick}
              onToggleSelection={toggleSourceSelection}
              onReorder={persistSourceOrder} reorderDisabled={busy !== null || documentSwitching} />
          )}
          <div className="research-layers-heading"><h2><button type="button" aria-controls="research-layer-stack" aria-expanded={layersOpen}
            onClick={() => setLayersOpen(open => !open)}><ChevronRight aria-hidden="true" />Layers &amp; results</button></h2>
          <div className="research-window-actions">
          {canFindResults && <button className="research-find-results" aria-label="Find saved results" title="Find saved results (Ctrl or ⌘ Shift F)"
            aria-keyshortcuts="Meta+Shift+F Control+Shift+F" aria-haspopup="dialog" disabled={documentSwitching}
            onClick={() => setResultSearch(studyEpoch)}><FindResults aria-hidden="true" /></button>}
          {source && window.lociImageWindows && <><button aria-label="Restore image windows" title="Restore image windows" disabled={Boolean(busy) || documentSwitching}
            onClick={() => void report(async () => {
              await viewStore.current?.flush();
              await window.lociImageWindows!.restore();
            }, "Could not restore the image-window layout.")}><PanelsTopLeft /></button>
          {imageStageHidden && sendToDisplay}
          {imageStageHidden && <DetachablePanelHandle key={imageDetachKey} label="Detach image" iconOnly
            disabled={imageDetachDisabled} title={imageDetachTitle}
            onDetach={() => detachImage()} onDropOutside={dropPoint => detachImage({ atPointer: true, dropPoint })} />}</>}
          </div>
          </div>
          <div id="research-layer-stack" className="research-layer-stack" data-help-group="side" hidden={!layersOpen}>
          {source && <button className={!resultId ? "selected original-layer" : "original-layer"} aria-pressed={!resultId}
            title="View the source image without a result overlay"
            onClick={() => { largeNavigationIntent.current++; largeSelectionIntent.current++; objectPickToken.current++; setPopulationObject(null); setSelectedRow(null); setResultId(null); setResultView(null); setImage(null); }}><Layers aria-hidden="true" />Original image</button>}
          <ResultHistoryPage key={numberScope} results={sourceResults} selectedId={resultId} renderResult={(item) => {
              const discriminator = resultDiscriminators.get(item.id);
              const state = resultReviewState(item);
              const disposition = state === "pending" ? "To review" : reviewLabel(item.review);
              const StateIcon = state === "reviewed" ? CheckCircle2 : state === "excluded" ? Ban : Clock3;
              const isSavedSelection = snapshot.selections.some(
                (sel) => sel.id === sourceId && sel.data?.result_id === item.id && sel.data?.revision_hash === item.revision_hash,
              );
              const parentResult = item.parent_id && !item.label_import
                ? resultsById.get(item.parent_id)
                : null;
              return (
              <button
                key={item.id}
                disabled={sourceIsChanging}
                data-result-id={item.id}
                data-review-state={state}
                aria-description={disposition}
                title={`${resultTitle(item)}, ${item.created_at}`}
                aria-label={`${resultTitle(item)}, ${discriminator ? `${discriminator}, ` : ""}${resultSummary(item, false)}, ${resultReviewState(item)} review`}
                className={item.id === resultId ? "selected" : ""}
                aria-pressed={item.id === resultId}
                onClick={() => {
                  largeNavigationIntent.current++;
                  largeSelectionIntent.current++;
                  setRedoStack([]);
                  if (item.care_planaria || item.embryo_boundary) setTab("Info");
                  void loadResult(item.id, item);
                }}
              >
                <span className="research-result-kind">{resultTitle(item)}</span>
                {discriminator && <small className="research-result-meta">{discriminator}</small>}
                <small className="research-result-meta">{resultSummary(item)}, <span className="result-review-label"><StateIcon aria-hidden="true" />{disposition}</span>{isSavedSelection ? ", Saved selection" : ""}</small>
                {parentResult && <small className="research-result-meta">{resultParentRelation(item)} {resultTitle(parentResult)}{resultDiscriminators.has(parentResult.id) ? `, ${resultDiscriminators.get(parentResult.id)}` : ""} ({resultSummary(parentResult)})</small>}
                {item.label_import && <small className="research-result-meta">{item.parent_id ? "Corrected from " : "Imported "}{item.label_import.file_name}, {item.label_import.producer?.name ?? "Unknown producer"}</small>}
              </button>
              );
            }} />
          </div>
          <WorkspaceRecordActions key={studyEpoch} api={api} snapshot={snapshot} source={source}
            finder={canFindResults && resultSearch === studyEpoch && !documentSwitching ? {
              onInspect: inspectStudyResult, onRefresh: refreshLargeHistory, onClose: () => setResultSearch(null),
            } : undefined}
            busy={busy !== null || documentSwitching} onBusy={setBusy} onError={setError} onChange={(next) => {
              if (resultId && !next.results.some((item) => item.id === resultId)) {
                setResultId(null); setResultView(null); setImage(null); setRows([]); setSelectedRow(null);
                setCorrectionPoints([]); setRedoStack([]);
              }
              adopt(next);
            }} />
        </aside>
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize image panel"
          aria-valuemin={160} aria-valuemax={500} aria-valuenow={sourcesWidth}
          title="Double-click to reset the image panel width"
          onDoubleClick={() => { setSourcesWidth(210); try { localStorage.setItem("loci-research-sources-width", "210"); } catch { /* Optional layout preference. */ } }}
          tabIndex={0}
          className={`research-sources-resizer ${isDraggingSources ? "is-dragging" : ""}`}
          onPointerDown={handleSourcesResizeStart}
          onKeyDown={handleSourcesResizeKeyDown}
        />
      </div>
      </ReactActivity>
      {/* Release the viewport cache and native volume scene in the same commit as detach. */}
      {presenting && <section id="research-image-stage" className="research-canvas" hidden={imageStageHidden}>
        <AgentPreviewComparison key={exportDraftStudy}
          preview={sharedPreview?.study === exportDraftStudy && sharedPreview.preview.source_id === source?.id &&
            sharedPreview.preview.source_sha256 === source?.sha256 ? sharedPreview.preview : null}
          approval={reviewApproval} onDecision={api.controlAgentSession && (async request => {
            if (!reviewApproval || !sharedPreview || documentSwitch.current || currentStudyScope.current !== exportDraftStudy) return;
            try {
              const next = await api.controlAgentSession!(request);
              if (!documentSwitch.current && currentStudyScope.current === exportDraftStudy && next.project.project_id === snapshot.project.project_id) {
                setSnapshot(next);
                setSharedPreview(current => current === sharedPreview ? null : current);
              }
            } catch (caught) { if (currentStudyScope.current === exportDraftStudy) setError(message(caught, "Could not record the approval decision.")); }
          })}
          sourceLabel={source ? sourceLabelForId(snapshot.sources, source.id) : "Source"} onClose={closeSharedPreview} />
        <div className="research-view-toolbar">
          <div ref={imageToolbar} className="research-canvas-toolbar" role="group" aria-label="Image view">
            {sourceResultOverlay && !rawVolumeOpen && !surfaceOpen && <div className="research-stage-context">
              <span className="result-source-link">Result on source, Z {(sourceResultSelection?.z ?? selectedResult?.selection?.z ?? 0) + 1}, T {(sourceResultSelection?.t ?? selectedResult?.selection?.t ?? 0) + 1}</span>
              {selectedResult && <span className="result-source-count">{resultSummary(selectedResult)}</span>}
              {resolvedLocatedCell && (
                <span
                  className="result-source-count"
                  data-located-source-id={resolvedLocatedCell.sourceId}
                  data-located-result-id={resolvedLocatedCell.resultId}
                  data-located-revision-hash={resolvedLocatedCell.revisionHash}
                  data-located-label={String(resolvedLocatedCell.label)}
                  data-located-point-index={resolvedLocatedCell.pointIndex.join(",")}
                  data-located-channel={String(resolvedLocatedCell.channel)}
                  data-located-z={String(resolvedLocatedCell.z)}
                  data-located-t={String(resolvedLocatedCell.t)}
                >
                  Object #{resolvedLocatedCell.label}, C{resolvedLocatedCell.channel + 1}, Z {resolvedLocatedCell.z + 1}, T {resolvedLocatedCell.t + 1}
                </span>
              )}
            </div>}
            {preprocessDetached && drawingPreprocessRegion && <span className="result-source-link" role="status">
              Draw a rectangle. Esc cancels.
            </span>}
            {pendingSourceResultCanvas && <span className="result-source-link" role="status">Loading result…</span>}
            {displayedResultView && !sourceResultOverlay && !pendingSourceResultCanvas && !rawVolumeOpen && !surfaceOpen &&
              selectedResult && !isLargeResult(selectedResult) && <div className="research-stage-context">
                <span className="result-source-link">{displayedPlane}, {displayedResultView.axis.toUpperCase()} {displayedPlaneNumber}{selectedResult.selection?.t != null && `, T ${selectedResult.selection.t + 1}`}</span>
                <span className="result-source-count">{resultSummary(selectedResult)}</span>
                {resolvedLocatedCell && (
                  <span
                    className="result-source-count"
                    data-located-source-id={resolvedLocatedCell.sourceId}
                    data-located-result-id={resolvedLocatedCell.resultId}
                    data-located-revision-hash={resolvedLocatedCell.revisionHash}
                    data-located-label={String(resolvedLocatedCell.label)}
                    data-located-point-index={resolvedLocatedCell.pointIndex.join(",")}
                    data-located-channel={String(resolvedLocatedCell.channel)}
                    data-located-z={String(resolvedLocatedCell.z)}
                    data-located-t={String(resolvedLocatedCell.t)}
                  >
                    Object #{resolvedLocatedCell.label}, C{resolvedLocatedCell.channel + 1}, Z {resolvedLocatedCell.z + 1}, T {resolvedLocatedCell.t + 1}
                  </span>
                )}
                <span className="result-display-sampling">Nearest pixel</span>
              </div>}
            {resultId && !sourceResultOverlay && !pendingSourceResultCanvas && <div className="research-stage-scale" role="group" aria-label="Image scale">
              <button type="button" aria-pressed={imageScale === "fit"} onClick={() => setImageScale("fit")}>Fit</button>
              <button type="button" aria-pressed={imageScale === "actual"} onClick={() => setImageScale("actual")}>1:1</button>
            </div>}
            <div className="research-stage-actions">
              {source && window.lociImageWindows && !imageStageHidden &&
                <DetachablePanelHandle key={imageDetachKey} label="Detach image" grabArea={imageToolbar}
                  disabled={imageDetachDisabled} title={imageDetachTitle}
                  onDetach={() => detachImage()} onDropOutside={dropPoint => detachImage({ atPointer: true, dropPoint })} />}
              {!imageStageHidden && sendToDisplay}
              {imagesDetached && <button type="button" aria-label="Focus Images navigator" onClick={studyNavigator.focus}>
                <PanelLeft aria-hidden="true" /><span>Focus Images</span>
              </button>}
              {inspector.detached && <button type="button" aria-label={preprocessDetached ? "Focus Preprocess inspector" : "Focus Display inspector"} onClick={inspector.focus}>
                <PictureInPicture2 aria-hidden="true" /><span>{preprocessDetached ? "Focus Preprocess" : "Focus Display"}</span>
              </button>}
              {snapshot.sources.length >= 2 && !rawVolumeOpen && !surfaceOpen && !resultId && <button
                type="button" aria-label="Compare A/B" aria-pressed={abCompareMode}
                title="Compare two pinned images side by side" onClick={() => setAbCompareMode((previous) => !previous)}>
                <Columns2 /><span>Compare A/B</span>
              </button>}
              {dimensions && dimensions.z > 1 && <button type="button" aria-label={rawVolumeOpen ? "2D image" : "3D volume"}
                title={rawVolumeOpen ? "Return to the 2D source plane" : rawVolumeUnavailable ??
                  (canOpenRawVolume ? "Explore the complete raw volume" : "Opening 3D requires a ready source display")}
                aria-pressed={rawVolumeOpen} disabled={!rawVolumeOpen && !canOpenRawVolume}
                onClick={() => { void report(async () => { if (rawVolumeOpen) await volumeSceneFlush.current(); setRawVolumeOpen((open) => !open); setSurfaceOpen(false); }, "Could not save the 3D view before closing it."); }}>
                <Box /><span>{rawVolumeOpen ? "2D image" : "3D volume"}</span>
              </button>}
              {dimensions && dimensions.z > 1 && !rawVolumeOpen && <button type="button"
                aria-label={volume ? "Hide linked orthogonal crop" : "Load linked orthogonal crop"}
                aria-pressed={Boolean(volume)}
                disabled={!viewSettingsReady || sourceIsChanging || documentSwitching || source?.locator_state === "relink-required"}
                title={volume ? "Hide linked orthogonal crop" : "Load linked orthogonal crop"}
                onClick={() => volume ? hideOrthogonalCrop() : void openVolume()}>
                <LayoutGrid aria-hidden="true" /><span>Orthogonal crop</span>
              </button>}
              {surfaceAvailable && <button type="button" aria-label="Surface" title="Inspect the result surface" aria-pressed={surfaceOpen}
                onClick={() => setSurfaceOpen((open) => !open)}><Layers3 /><span>Surface</span></button>}
              {activeImageObject && selectedResult && isObservationResultCandidate(selectedResult) && (
                <button
                  type="button"
                  data-action="show-in-cells-table"
                  aria-label={`Show object ${activeImageObject.label} in Cells table`}
                  title="Locate this object's exact row in Study & batch → Cells"
                  onClick={() =>
                    showObjectInCellsTable(
                      {
                        source_id: activeImageObject.source_id,
                        result_id: activeImageObject.result_id,
                        revision_hash: activeImageObject.revision_hash,
                        label: activeImageObject.label,
                      },
                      openCellTableId ?? undefined,
                    )
                  }
                >
                  <span>Show in Cells table</span>
                </button>
              )}
              {sourceResultOverlay && <button type="button" className="research-review-export-quick-btn" aria-label="Review & Export"
                title="Review measurements and export results" onClick={() => setTab("Info")}>
                <ChartNoAxesColumn /><span>Review &amp; Export</span>
              </button>}
              {(resultId || showingPreprocessPreview) && <button type="button" aria-label="Show source" title="Show source image" onClick={() => {
                largeNavigationIntent.current++;
                largeSelectionIntent.current++;
                if (showingPreprocessPreview) setImage(null);
                setResultId(null);
                setResultView(null);
                setSelectedRow(null);
                setRedoStack([]);
              }}><ArrowLeftToLine /><span>Show source</span></button>}
            </div>
          </div>
          {tab !== "Display" && !showingDetectorPlane && !displayDetached && source && channels.length > 0 && viewSettingsReady && !sourceIsChanging && !abCompareMode && (!selectedResult || sourceResultOverlay || rawVolumeOpen) && <CompactChannelControls
            source={source} channels={channels} onChannels={setChannels}
            onSourceChannel={(c) => selectSourcePlane({ ...shownSelection, c })}
            disabled={documentSwitching || assistantFollowing || assistantFollowBusy}
            onOpenDisplay={() => openWorkbenchTab("Display")} />}
          {dimensions && dimensions.z > 1 && !rawVolumeOpen && rawVolumeUnavailable &&
            <span className="research-stage-unavailable" role="status">{rawVolumeUnavailable}</span>}
        </div>
        {selectedResult && isLargeResult(selectedResult) ? (
          <LargeResultViewport key={selectedResult.revision_hash} api={api} result={selectedResult} focus={largeFocus} locatedCell={resolvedLocatedCell} groupCentroids={exactGroupHighlight?.centroids.map((row) => ({ u: row.centroid_index[1], v: row.centroid_index[0] }))}
            onPickStart={() => {
              const intent = beginObjectSelection();
              return () => intent === largeSelectionIntent.current;
            }}
            onPick={(row) => {
              setLargeObject(row);
              if (tab === "Study" && studySection === "cells" && openCellTableId) {
                if (!row) {
                  setCellFindRequest(old => ({ study: exportDraftStudy,
                    request: { target: null, serial: (old?.request.serial ?? 0) + 1, tableId: openCellTableId } }));
                } else if (selectedResult.source_id === source?.id && selectedResult.source_sha256 === source.sha256) {
                  showObjectInCellsTable({ source_id: source.id, result_id: selectedResult.id,
                    revision_hash: selectedResult.revision_hash, label: Number(row.label) }, openCellTableId);
                }
              } else if (tab !== "Population") setTab("Info");
            }} />
        ) : source && rawVolumeOpen && canOpenRawVolume ? (
          <><RawVolumeViewport contactHost={toolsPanelHidden ? null : volumeTools} regionExecute={api.execute} volume={rawVolume} loading={rawVolumeLoading} error={rawVolumeError}
            onOpeningVolumeRender={keepOpeningPreview && openingVolumeReady ? handleOpeningVolumeRender : undefined}
            onRequestRefinement={requestRawVolume} onExportFigure={api.exportVolumeFigure}
            labelPayload={volumeLabels} labelResult={volumeLabelResult} labelsLoading={volumeLabelsLoading} labelsError={volumeLabelsError}
            selectedLabel={volumeSelectedLabel} onSelectLabel={chooseVolumeLabel} sceneHandleRef={volumeHandle} onSceneChange={queueVolumeSceneChange}
            locateRequest={volumeLocateRequest}
            onVolumeCorrected={selectedResult &&
              ["segmentation", "external-labels", "corrected-labels", "volume-correction"].includes(selectedResult.kind)
              ? (id, revision) => {
                const sameStudy = () => volumeContext.current.documentEpoch === documentEpoch &&
                  volumeContext.current.snapshot?.project.project_id === snapshot?.project.project_id &&
                  !documentSwitch.current;
                void report(async () => {
                  const next = await api.getSnapshot();
                  if (!sameStudy()) return;
                  const child = next?.results.find(r => r.id === id && r.revision_hash === revision &&
                    r.parent_id === selectedResult.id && r.source_id === selectedResult.source_id &&
                    r.source_sha256 === selectedResult.source_sha256);
                  if (!next || !child) throw new Error("Reopen history to locate the saved correction.");
                  adopt(next);
                  if (volumeContext.current.rawVolumeOpen &&
                      volumeContext.current.selectedResult?.revision_hash === selectedResult.revision_hash)
                    await loadResult(id, child, sameStudy);
                }, "Could not refresh the saved 3D correction.", sameStudy);
              } : undefined}
            onCorrectLabel={(label, localZ) => {
              if (!selectedResult || !volumeLabels || selectedResult.id !== volumeLabels.result.result_id || selectedResult.revision_hash !== volumeLabels.result.revision_hash) return;
              setCorrectionObjectTarget({ result_id: selectedResult.id, revision_hash: selectedResult.revision_hash, label });
              setCorrectionView({ plane: "XY", index: localZ }); setCorrectionPoints([]); void openWorkbenchTab("Correction");
            }}
            externalDisplay={{ ...volumeDisplay, channels }}
            onDisplayChange={(display) => {
              setVolumeDisplay({ renderMode: display.renderMode, quality: display.quality });
              setChannels((current) => current.map((channel) =>
                display.channels.find((next) => next.channel === channel.channel) ?? channel));
            }} />
            {volumeLabelResult && focus && !largeLabelGrid && <button type="button" aria-pressed={wantsLabelCrop}
              onClick={() => setCropResultId(wantsLabelCrop ? null : volumeLabelResult.result_id)}>Inspect labels in detail region</button>}
            {volumeSceneError ? <p className="raw-volume-export-status raw-volume-export-error" role="status">Shared 3D view: {volumeSceneError} <button type="button" onClick={() => { setVolumeSceneError(null); queueVolumeSceneChange(); }}>Retry shared view</button></p> :
              !wantsLabelCrop && volumeSceneRevision !== null ? <p className="raw-volume-export-status">Shared 3D view saved, revision {volumeSceneRevision}</p> : null}
            {volumeSceneConflict && <p role="status">The saved 3D view changed elsewhere. Your current view is preserved. <button type="button" onClick={() => {
              try { volumeBridge.current?.acceptConflict(volumeSceneConflict); setVolumeSceneConflict(null); setVolumeSceneError(null); queueVolumeSceneChange(); }
              catch (caught) { setVolumeSceneError(message(caught, "Could not acknowledge the changed view.")); }
            }}>Keep and save this view</button></p>}
          </>
        ) : source && surfaceOpen ? (
          <ResearchSurfaceView
            api={api}
            sourceId={source.id}
            selection={shownSelection}
            result={selectedResult}
            onClose={() => setSurfaceOpen(false)}
          />
        ) : !sourceResultOverlay && !pendingSourceResultCanvas && (displayedResultView ||
          (tab === "Correction" && resultId && correctionViewLoading)) ? (
        <div
          ref={imageFrameRef}
          className={`research-image-frame research-image-${imageScale}`}
          onPointerDown={(event) => {
            if (busy) return;
            const bounds = event.currentTarget
              .querySelector("img")
              ?.getBoundingClientRect();
            if (!bounds || !bounds.width || !bounds.height) return;
            if (
              tab === "Correction" &&
              correctionViewReady &&
              displayedResultView &&
              displayedPlaneDimensions.width > 0 &&
              displayedPlaneDimensions.height > 0
            ) {
              const { width, height } = displayedPlaneDimensions;
              const u = Math.round(
                ((event.clientX - bounds.left) / bounds.width) * width - 0.5,
              );
              const v = Math.round(
                ((event.clientY - bounds.top) / bounds.height) * height - 0.5,
              );
              if (correctionPreview?.kind === "vertices") {
                if (event.button !== 0) return;
                const distances = correctionPoints.map((p) => Math.hypot(
                  (p.u + 0.5) / width * bounds.width + bounds.left - event.clientX,
                  (p.v + 0.5) / height * bounds.height + bounds.top - event.clientY));
                const closest = Math.min(...distances);
                if (closest <= 10) {
                  const index = distances.indexOf(closest); correctionVertexDrag.current = index;
                  correctionPreview.onSelectVertex(index); event.currentTarget.setPointerCapture(event.pointerId);
                }
                return;
              }
              if (u >= 0 && v >= 0 && u < width && v < height)
                setCorrectionPoints((old) => [...old, { u, v }]);
              return;
            } else if (displayedResultView && displayedPlaneDimensions.width > 0 && displayedPlaneDimensions.height > 0) {
              const { width, height } = displayedPlaneDimensions;
              const u = Math.round(((event.clientX - bounds.left) / bounds.width) * width - 0.5);
              const v = Math.round(((event.clientY - bounds.top) / bounds.height) * height - 0.5);
              if (u >= 0 && v >= 0 && u < width && v < height) {
                void handleObjectClick({ x: u, y: v });
              }
            }
          }}
          onPointerMove={(event) => {
            if (busy || !correctionViewReady || correctionPreview?.kind !== "vertices" || correctionVertexDrag.current === null) return;
            const bounds = event.currentTarget.querySelector("img")?.getBoundingClientRect();
            if (!bounds?.width || !bounds.height) return;
            const { width, height } = displayedPlaneDimensions;
            const u = Math.round((event.clientX - bounds.left) / bounds.width * width - 0.5);
            const v = Math.round((event.clientY - bounds.top) / bounds.height * height - 0.5);
            if (u >= 0 && v >= 0 && u < width && v < height)
              correctionPreview.onMoveVertex(correctionVertexDrag.current, { u, v });
          }}
          onPointerUp={() => { correctionVertexDrag.current = null; }}
          onPointerCancel={() => { correctionVertexDrag.current = null; }}
        >
          {displayedResultView ? (
            <div
              className="research-result-image"
              style={
                {
                  width: canvasContentSize.width,
                  height: canvasContentSize.height,
                }
              }
            >
              <img
                src={displayedResultView.image}
                data-intensity-field={displayedResultView.intensityField}
                alt="Exact selected result revision"
              />
              {tab === "Correction" &&
                correctionPreview &&
                (correctionPoints.length > 0 ||
                  correctionPreview.savedSeeds.length > 0) && (
                  <svg
                    preserveAspectRatio="none"
                    viewBox={`-0.5 -0.5 ${displayedPlaneDimensions.width} ${displayedPlaneDimensions.height}`}
                    aria-label="Correction drawing preview"
                  >
                    {correctionPreview.kind === "polygon" &&
                      (correctionPoints.length >= 3 ? (
                        <polygon
                          aria-label="Polygon preview in voxel coordinates"
                          points={correctionPoints
                            .map((point) => `${point.u},${point.v}`)
                            .join(" ")}
                          fill="rgba(255, 207, 92, 0.2)"
                          stroke="#ffcf5c"
                          strokeWidth="1.5"
                          vectorEffect="non-scaling-stroke"
                        />
                      ) : (
                        <polyline
                          aria-label="Polygon draft in voxel coordinates"
                          points={correctionPoints
                            .map((point) => `${point.u},${point.v}`)
                            .join(" ")}
                          fill="none"
                          stroke="#ffcf5c"
                          strokeWidth="1.5"
                          vectorEffect="non-scaling-stroke"
                        />
                      ))}
                    {correctionPreview.kind === "vertices" && <g aria-label="Boundary vertex preview">
                      <polygon points={correctionPreview.sourceVertices.map((p) => `${p.u},${p.v}`).join(" ")}
                        fill="none" stroke="#d9c99a" strokeWidth="1" strokeDasharray="4 4" vectorEffect="non-scaling-stroke" />
                      <polygon points={correctionPoints.map((p) => `${p.u},${p.v}`).join(" ")}
                        fill="none" stroke="#ffcf5c" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
                      {correctionPoints.map((p, index) => <ellipse key={index} cx={p.u} cy={p.v}
                        rx={(index === correctionPreview.selectedIndex ? 5 : 3) * displayedPlaneDimensions.width / Math.max(1, canvasContentSize.width)}
                        ry={(index === correctionPreview.selectedIndex ? 5 : 3) * displayedPlaneDimensions.height / Math.max(1, canvasContentSize.height)}
                        fill={index === correctionPreview.selectedIndex ? "#ffcf5c" : "#151515"}
                        stroke="#ffcf5c" strokeWidth="1" vectorEffect="non-scaling-stroke" />)}
                    </g>}
                    {correctionPreview.kind === "brush" && (
                      <g
                        aria-label={`Physical brush footprint in ${correctionPreview.unit}`}
                      >
                        {correctionPoints.length > 1 && (
                          <polyline
                            points={correctionPoints
                              .map((point) => `${point.u},${point.v}`)
                              .join(" ")}
                            fill="none"
                            stroke="rgba(255, 207, 92, 0.55)"
                            strokeWidth={Math.max(
                              1,
                              2 *
                                Math.min(
                                  correctionPreview.radiusU,
                                  correctionPreview.radiusV,
                                ),
                            )}
                          />
                        )}
                        {correctionPoints.map((point, pointIndex) => (
                          <ellipse
                            key={`${point.u}-${point.v}-${pointIndex}`}
                            cx={point.u}
                            cy={point.v}
                            rx={Math.max(0.25, correctionPreview.radiusU)}
                            ry={Math.max(0.25, correctionPreview.radiusV)}
                            fill="rgba(255, 207, 92, 0.25)"
                            stroke="#ffcf5c"
                            strokeWidth="1"
                            vectorEffect="non-scaling-stroke"
                          />
                        ))}
                      </g>
                    )}
                    {correctionPreview.kind === "seeds" && (
                      <g aria-label="Watershed seed preview in voxel coordinates">
                        {[
                          ...correctionPreview.savedSeeds,
                          ...correctionPoints,
                        ].map((point, pointIndex) => (
                          <circle
                            key={`${point.u}-${point.v}-${pointIndex}`}
                            cx={point.u}
                            cy={point.v}
                            r="2.5"
                            fill={
                              pointIndex < correctionPreview.savedSeeds.length
                                ? "#61d8c0"
                                : "#ffcf5c"
                            }
                            stroke="#07100d"
                            strokeWidth="1"
                            vectorEffect="non-scaling-stroke"
                          />
                        ))}
                      </g>
                    )}
                  </svg>
                )}
              <GroupCentroidOverlay calibratedAspect points={groupCentroids} width={displayedPlaneDimensions.width} height={displayedPlaneDimensions.height} />
              {displayedCentroid && (
                <svg
                  preserveAspectRatio="none"
                    viewBox={`-0.5 -0.5 ${displayedPlaneDimensions.width} ${displayedPlaneDimensions.height}`}
                  aria-label="Selected object centroid"
                >
                  <circle
                    cx={displayedCentroid.u}
                    cy={displayedCentroid.v}
                    r="6"
                    fill="none"
                    stroke="#ffffff"
                    strokeWidth="1.5"
                    vectorEffect="non-scaling-stroke"
                  />
                </svg>
              )}
            </div>
          ) : (
            <p role="status">Loading exact correction plane…</p>
          )}
        </div>
        ) : abCompareMode && snapshot.sources.length >= 2 ? (
          <ResearchAbComparison
            api={api}
            sources={snapshot.sources}
            initialSourceId={source?.id ?? snapshot.sources[0].id}
            preferences={preferences}
            onExit={() => setAbCompareMode(false)}
            onError={setError}
          />
        ) : source && channels.length && viewSettingsReady && !sourceIsChanging ? (
          <ImageViewport
            dockedControls
            displaySampling={displaySampling}
            onDisplaySamplingChange={setDisplaySampling}
            showScaleBar={preferences.viewer.showScaleBar}
            showNavigator={preferences.viewer.showNavigator}
            paused={documentSwitching}
            key={`${documentEpoch}:${source.id}:${source.sha256}`}
            api={api}
            source={source}
            relinkBusy={busy !== null}
            onRelinkSource={api.relinkSource ? () => {
              void report(async () => {
                setBusy("Relinking source");
                try {
                  const next = await api.relinkSource!(source.id, sourceRelinkKind(source));
                  if (next) adopt(next, source.id);
                } finally { setBusy(null); }
              }, "The selected source did not match the archived fingerprint and size.");
            } : undefined}
            selection={sourceResultOverlay && sourceResultSelection ? sourceResultSelection : shownSelection}
            channels={(showingDetectorPlane || organoidOnPlane) && !assistantFollowing && !assistantFollowBusy ? detectorChannels : compareDefault ? defaultChannels : channels}
            projection={sourceResultOverlay ? "plane" : resolvedProjection}
            initialCamera={viewCameraRef.current ?? savedCamera}
            controlledCamera={controlledViewCamera}
            onViewportSize={reportSourceViewportSize}
            onCamera={handleViewportCamera}
            onObjectClick={drawingAnalysisRegion ? undefined : handleObjectClick}
            onViewReady={annotationViewReady}
            onResultRendered={onAgentResultRendered}
            overrideImage={showingDetectorPlane || organoidOnPlane || sourceResultOverlay || pendingSourceResultCanvas ? null : image}
            resultOverlay={sourceResultOverlay}
            detectedPoints={tab === "Detected points" && !detectedActionsLocked && !sourceResultOverlay && typeof detectedPlane !== "string"
              ? spotPreview?.scope === spotScope && sameSpotPlane(detectedPlane, spotPreview.data.binding)
                ? { preview: spotPreview.data, rows: spotPreview.data.rows, selected: null }
                : detectedLayer?.scope === spotScope ? detectedLayer.overlay : null
              : null}
            spotOverlay={
              tab === "Spatial expression" &&
              cytAssistOverlay?.study === exportDraftStudy &&
              cytAssistOverlay.overlay &&
              cytAssistOverlay.overlay.sourceId === source.id &&
              cytAssistOverlay.overlay.sourceSha256 === source.sha256 &&
              cytAssistOverlay.overlay.width === (source.metadata.dimensions?.x ?? source.metadata.shape?.at(-1) ?? 0) &&
              cytAssistOverlay.overlay.height === (source.metadata.dimensions?.y ?? source.metadata.shape?.at(-2) ?? 0)
                ? cytAssistOverlay.overlay
                : null
            }
            onSpotClick={tab === "Spatial expression" ? (spot: ViewportSpotItem | null, point: ImagePoint) => {
              setCytAssistClick((previous) => ({
                study: exportDraftStudy,
                event: {
                  spot,
                  point,
                  serial: (previous?.event.serial ?? 0) + 1,
                },
              }));
            } : undefined}
            resultDrawing={sourceResultOverlay && !busy ? resultDrawing : null}
            resultCentroid={sourceResultOverlay ? displayedCentroid : null}
            resultGroupCentroids={sourceResultOverlay ? groupCentroids : EMPTY_GROUP_CENTROIDS}
            onResultPoint={sourceResultOverlay && tab === "Correction" && correctionViewReady && !busy && correctionPreview?.kind !== "vertices"
              ? (point) => setCorrectionPoints((old) => [...old, point]) : undefined}
            showRegion={!sourceResultOverlay && (plantVolume || ["3D restoration", "Embryo boundaries", "Phase-contrast cells", "Process", "Analyze", "Quantify", "Model"].includes(tab))}
            nativeRegion={sourceResultOverlay ? null : microsamTab ? microsamRegion
              : tab === "Temporal" && organoidRegion?.scope === organoidViewScope ? organoidRegion.bounds : null}
            nativeRegionLabel={tab === "Temporal" ? "Nuclear detection region" : "µSAM box"}
            onRegion={drawingAnalysisRegion ? selectDrawnRegion : undefined}
            annotations={sourceAnnotations}
            draft={organoidOnPlane && organoidFocus ? [organoidFocus] :
              tab === "Temporal" && lineageFocus?.scope === numberScope && lineageFocus.t === shownSelection.t &&
                lineageFocus.z === shownSelection.z && resolvedProjection === "plane" ? [lineageFocus] :
                isAnnotating ? annotationDraft : EMPTY_IMAGE_POINTS}
            drawingMode={isAnnotating && annotationCoordinatesAvailable ? annotationTool : "navigate"}
            onDraftChange={tab === "Temporal" ? clearLineageFocus : updateViewportDraft}
            onClearAnnotationDraft={isAnnotating && annotationState.control.draft ? annotationState.control.clear : undefined}
            onPoint={isAnnotating && annotationCoordinatesAvailable && annotationTool !== "navigate" ? (point) => setAnnotationDraft((old) => {
              const maximum = annotationTool === "point" ? 1 : ["polygon", "freehand"].includes(annotationTool) ? 2048 : 2;
              if (maximum === 2048 && old.length >= maximum) return old;
              return old.length >= maximum ? [point] : [...old, point];
            }) : undefined}
            overlayRight={0}
            onError={setError}
          />
        ) : (
          <div className="research-image-frame research-image-frame-empty">
            <div className="research-empty-canvas-content" role={source ? "status" : undefined}>
              <h2>{!source ? "Open an image to begin" : currentSourcePreparation?.phase === "loading"
                ? "Preparing image…" : "Image unavailable"}</h2>
              <p>{!source ? "Explore images, annotate structures, and measure with traceable results."
                : currentSourcePreparation?.phase === "loading" ? "Loading the selected source."
                : currentSourcePreparation?.phase === "failed" ? "The selected source could not be loaded."
                : "No image view is available for this source."}</p>
              {!source && (
                <p className="empty-formats">
                  TIFF, OME-TIFF, IMS, OME-Zarr, CZI, ND2, LIF, DICOM, PNG and JPEG
                </p>
              )}
            </div>
          </div>
        )}
        {dimensions && dimensions.z > 1 && !rawVolumeOpen && volume && <div className="research-orthogonal">
          <div className="research-orthogonal__bar">
            <span>Linked orthogonal crop</span>
            <div className="research-orthogonal__actions">
              <button type="button" disabled={source?.locator_state === "relink-required"} onClick={() => void openVolume()}>
                Refresh crop
              </button>
              <button type="button" className="research-orthogonal__close" aria-label="Hide orthogonal crop" title="Hide orthogonal crop" onClick={hideOrthogonalCrop}>
                <X size={14} aria-hidden="true" />
              </button>
            </div>
          </div>
          <Orthogonal
            volume={volume}
            onCrosshair={(crosshair) => void openVolume(crosshair)}
          />
        </div>}
        {tab === "Temporal" && !rawVolumeOpen && !surfaceOpen && !abCompareMode &&
          <div className="lineage-image-dock" ref={setLineageHost} />}
      </section>}
      <ReactActivity mode={presenting ? "visible" : "hidden"}>
      <div id="research-tools-pane" className="research-inspector-shell" hidden={toolsPanelHidden}>
      {!panelFocused && tab !== "Workflow" && tab !== "Population" && tab !== "Study" && <InspectorResizeHandle width={inspectorWidth} onChange={setInspectorWidth} />}
      <aside className="research-inspector">
        <div ref={toolHeaderRef} className={`research-tool-header${canFocusPanel ? " has-layout-tools" : ""}`}>
          <WorkbenchTools tab={tab} onTab={openWorkbenchTab} onReveal={() => { setToolsHidden(false); if (inspector.detached) setShowToolsAlongsideInspector(true); }} source={source} hasResult={Boolean(selectedResult)} hasStudyResults={snapshot.results.length > 0}
            suggested={suggestedTask?.tab} dismissSearchRef={dismissToolSearch}
            onModel={id => openModelLibrary(id, id ? "details" : "catalog")}
            modelIssue={searchDestinations.zooRouteUnavailable} onSettings={onOpenSettings} onGuide={onOpenGuide}
            results={() => sourceResults.map(item => ({
              id: item.id, label: resultTitle(item),
              detail: ["Result", resultDiscriminators.get(item.id), resultSummary(item, false), resultReviewState(item)].filter(Boolean).join(" · "),
              issue: !resultNavigationReady || assistantFollowing || assistantFollowBusy
                ? "Finish the current edit or take control of the display first." : null,
              open: () => { void report(() => inspectStudyResult(item), "Could not open this result revision."); },
            }))}
            layoutControl={showDisplayPanel && inspector.available ? <div ref={displayGrabArea} className="research-panel-layout-tools">
              <DetachablePanelHandle key={imageDetachKey} ref={detachDisplayButton} iconOnly
                label="Detach Display" grabArea={displayGrabArea} disabled={!displayTarget || Boolean(inspector.binding)}
                title={preprocessDetached ? "Dock Preprocess to detach Display" : "Detach Display · Click or drag outside the window"}
                onDetach={() => inspector.open(undefined)} onDropOutside={dropPoint => inspector.open(undefined, { atPointer: true, dropPoint })} />
            </div> : canFocusPanel && <div className="research-panel-layout-tools" role="group" aria-label="Panel layout">
              <button type="button" aria-label={focusLabel} title={focusLabel} aria-pressed={panelFocused} aria-controls="research-image-stage"
                onClick={() => setFocusedPanel((current) => current === tab ? null : tab)}>{panelFocused ? <Minimize2 /> : <Maximize2 />}</button>
            </div>} />
        </div>
        {workflowOpened && source && dimensions && <div className="workflow-workspace-host" hidden={tab !== "Workflow"}>
          <ResearchWorkflowPanel key={documentEpoch}
            api={api} source={source} sources={snapshot.sources} channelDeclarations={snapshot.channels}
            agentNavigation={agentWorkflowNavigation?.version === 1 ? agentWorkflowNavigation : null}
            onAgentNavigationComplete={finishAgentWorkflow}
            selectedSourceIds={selectedSourceIds}
            onSelectedSourceIdsChange={setSelectedSourceIds}
            selection={shownSelection} recipe={recipe} configurationValid={configurationValid} jobs={snapshot.jobs}
            displayedResult={selectedResult && resultView?.resultId === selectedResult.id &&
              resultView.revisionHash === selectedResult.revision_hash ? selectedResult : null} active={tab === "Workflow"}
            busy={busy !== null}
            onBusyChange={(value) => setBusy((current) => value ? (current ?? "workflow") : current === "workflow" ? null : current)}
            onPreview={(previewImage) => {
              if (tab !== "Workflow") return;
              resultLoadToken.current++; resultViewToken.current++; objectPickToken.current++;
              setResultId(null); setResultView(null); setPopulationObject(null);
              setSelectedRow(null); setImage(previewImage); setRawVolumeOpen(false);
            }}
            onResult={async (result) => {
              await api.getSnapshot().then(adopt);
              if (result.source_id === source.id && result.source_sha256 === source.sha256) {
                await loadResult(result.id, result);
              }
            }}
            onReview={async (result) => {
              if (result.source_id !== source.id || result.source_sha256 !== source.sha256) {
                throw new Error("Select this workflow result's source image before reviewing it.");
              }
              await loadResult(result.id, result);
            }}
            onExport={async (result, runId) => { await api.exportResult(result.id, result.revision_hash, runId); }}
            onRefresh={async () => { await api.getSnapshot().then(adopt); }}
          />
          <details className="composed-workflows" open={graphOpened} onToggle={(event) => setGraphOpened(event.currentTarget.open)}><summary>Composed workflows</summary>
            {graphOpened && <ResearchWorkflowGraphPanel key={`graph-${documentEpoch}`} api={api} snapshot={snapshot}
              sourceId={source.id} selection={shownSelection} active={tab === "Workflow"} busy={busy !== null}
              agentNavigation={agentWorkflowNavigation?.version === 2 ? agentWorkflowNavigation : null}
              onAgentNavigationComplete={finishAgentWorkflow}
              onBusyChange={(value) => setBusy((current) => value ? (current ?? "composed-workflow") : current === "composed-workflow" ? null : current)}
              onOpenResult={async (result) => { await navigateExactResult(result); }}
              onRefresh={async () => { await api.getSnapshot().then(adopt); }} />}
          </details>
        </div>}
        {source && snapshot.project.first_study?.example_id === "synthetic-shapes-v1" &&
          snapshot.project.first_study.source_id === source.id && snapshot.project.first_study.source_sha256 === source.sha256 && tab !== "Workflow" && <FirstStudyGuide onNavigate={openWorkbenchTab} hasResult={Boolean(selectedResult)} />}
        {!source && (
          <div className="research-inspector-empty">
            <div className="research-inspector-empty-body">
              <SlidersHorizontal className="research-inspector-empty-icon" size={24} />
              <h3>No image selected</h3>
              <p>Select an image to adjust display settings and channels.</p>
            </div>
          </div>
        )}
        {source && dimensions && tab === "Process" && inspector.available &&
          <div ref={preprocessGrabArea} className="research-panel display-inspector-actions">
            {preprocessDetached ? <button type="button" onClick={inspector.dock}><PanelRight aria-hidden="true" />Dock Preprocess</button>
              : <DetachablePanelHandle key={imageDetachKey} ref={detachPreprocessButton}
                label="Detach Preprocess" grabArea={preprocessGrabArea} disabled={!preprocessTarget || Boolean(inspector.binding)}
                title={displayDetached ? "Dock Display to detach Preprocess" : undefined}
                onDetach={() => inspector.open("preprocess")} onDropOutside={dropPoint => inspector.open("preprocess", { atPointer: true, dropPoint })} />}
          </div>}
        {source && dimensions && tab === "Process" && !preprocessDetached &&
          <PreprocessingScopeControl
            selection={shownSelection}
            dimensions={dimensions}
            drawing={drawingAnalysisRegion}
            onSelectWholeImage={selectWholePreprocessImage}
            onStartDrawRegion={() => startAnalysisRegion("Process")}
            onCancelDrawRegion={() => setRegionDrawing(null)}
          />}
        {source && dimensions && ["Analyze", "Quantify", "Model"].includes(tab) && <div className="analysis-scope-control">
          <span>Analysis scope</span><strong>{shownSelection.width === dimensions.x && shownSelection.height === dimensions.y ? "Whole image" : "Selected region"}</strong>
          <small>{shownSelection.width.toLocaleString()} × {shownSelection.height.toLocaleString()}{shownSelection.z_stop ? ` × ${shownSelection.z_stop - shownSelection.z} Z` : ", one plane"}</small>
          <div><button aria-pressed={drawingAnalysisRegion} onClick={() => drawingAnalysisRegion ? setRegionDrawing(null) : startAnalysisRegion(tab)}>{drawingAnalysisRegion ? "Cancel drawing" : "Draw region"}</button>
            <button onClick={() => { setSelection((old) => ({ ...old, x: 0, y: 0, width: dimensions.x, height: dimensions.y, level: 0 })); setRegionDrawing(null); }}>Whole image</button></div>
          {drawingAnalysisRegion && <p>Drag a rectangle on the image. Right-drag still pans.</p>}
        </div>}
        {source && dimensions && (tab === "Annotate" || tab === "Epidermis") &&
          (dimensions.z > 1 || dimensions.t > 1) && <div className="research-panel source-axes" aria-label="Annotation plane">
            {dimensions.z > 1 && <label><span>Z <output>{shownSelection.z + 1} / {dimensions.z}</output></span>
              <input aria-label="Z plane" type="range" min={0} max={dimensions.z - 1} value={shownSelection.z}
                onChange={(event) => { const z = Number(event.target.value); setProjection("plane");
                  setResultId(null); setResultView(null); setImage(null); setOrthogonalCrop(null); setRawVolumeOpen(false);
                  setSelection((old) => { const { z_stop: _stop, ...plane } = old; return { ...plane, z }; }); }} /></label>}
            {dimensions.t > 1 && <label><span>Time <output>{shownSelection.t + 1} / {dimensions.t}</output></span>
              <input aria-label="Time frame" type="range" min={0} max={dimensions.t - 1} value={shownSelection.t}
                onChange={(event) => { const t = Number(event.target.value); setProjection("plane");
                  setResultId(null); setResultView(null); setImage(null); setOrthogonalCrop(null); setRawVolumeOpen(false);
                  setSelection((old) => { const { z_stop: _stop, ...plane } = old; return { ...plane, t }; }); }} /></label>}
          </div>}
        {source && source.locator_state !== "relink-required" && <div hidden={!isAnnotating}><SourceAnnotationPanel key={`${documentEpoch}:${source.id}:${source.sha256}`} api={api} source={source}
          measurementMode={tab === "Epidermis" ? "epidermis" : "general"}
          selection={shownSelection} tool={annotationTool} onTool={(tool) => {
            setAnnotationTool(tool);
            if (tool !== "navigate") {
              showRawAnnotationPlane();
              setSelection((previous) => { const { z_stop: _stop, ...plane } = previous; return plane; });
            }
          }}
          projectId={isAnnotating && presenting && !documentSwitching ? snapshot?.project.project_id : undefined}
          coordinatePlacement={annotationCoordinatesAvailable && viewReadyKey === viewerPlaneKey(source, shownSelection)}
          onRestoreDraft={(draft) => {
            annotationState.restore(draft);
            showRawAnnotationPlane();
            setSelection(({ z_stop: _stop, ...plane }) => ({ ...plane, z: draft.z, t: draft.t }));
          }}
          draftControl={annotationState.control}
          points={annotationDraft} onPoints={setAnnotationDraft} onAnnotations={setSourceAnnotations} onError={setError} /></div>}
        {source && tab === "Annotate" && <ResearchAnnotationEvaluationPanel
          key={`annotation-evaluation:${exportDraftStudy}:${source.id}`} api={api} snapshot={snapshot} source={source}
          selectedResult={selectedResult}
          boundAgreement={resolvedAgreementContext?.agreement ?? null}
          activeDifference={resolvedAgreementContext ? agreementContext?.activeDifference ?? null : null}
          showingParentRole={resolvedAgreementContext?.role ?? null}
          active={tab === "Annotate"} busy={busy !== null || documentSwitching}
          workingBytes={recipe.working_bytes ?? 512 * 1024 ** 2}
          onBusyChange={value => setBusy(current => value ? (current ?? "annotation evaluation") : current === "annotation evaluation" ? null : current)}
          onPublished={publishGeneratedResult}
          onLocateDifference={locateAgreementDifference}
          onReturnToAgreement={returnToAgreement}
          onInspect={(id, revision) => { void report(async () => {
            const target = snapshot.results.find(result => result.id === id && result.revision_hash === revision);
            if (!target) throw new Error("This exact annotation input revision is unavailable. Restore it before inspection.");
            await navigateExactResult(target); openWorkbenchTab("Info");
          }, "Could not inspect the annotation input."); }} />}
        {source && dimensions && tab === "Display" && rawVolumeOpen && <div className="volume-inspector-tools" ref={setVolumeTools} />}
        {source && dimensions && tab === "Display" && rawVolumeOpen && <section className="volume-inspector" aria-label="Volume workspace information">
          <h2>Volume</h2>
          <dl><dt>Source grid</dt><dd>{dimensions.x} × {dimensions.y} × {dimensions.z}</dd>
            <dt>Coordinates</dt><dd>{rawVolume?.context.frame === "image" ? "Source image axes" : rawVolume?.context.frame ?? "Loading…"}</dd>
            <dt>Units</dt><dd>{rawVolume?.context.unit === "um" ? "µm" : rawVolume?.context.unit ?? "Loading…"}</dd></dl>
          {dimensions.t > 1 && <label>Time <output>{shownSelection.t + 1} / {dimensions.t}</output>
            <input aria-label="Volume time frame" type="range" min={0} max={dimensions.t - 1} value={shownSelection.t}
              onChange={(event) => setSelection((previous) => ({ ...previous, t: Number(event.target.value) }))} /></label>}
          <details><summary>Navigation</summary><p>Drag a slice crosshair to update all planes. Scroll or use ↑/↓ to step through that slice.</p>
            <p>In 3D, drag to rotate, right-drag or Shift-drag to pan, and scroll to zoom. R resets the camera.</p></details>
          <details><summary>Display details</summary><p className="volume-inspector-note">Slices use the displayed grid with linear resampling. PNG export captures the 3D pane and records its display settings.</p></details>
          <div className="research-actions"><button onClick={() => setRawVolumeOpen(false)}>Return to 2D</button>
            <button onClick={() => setTab("Info")}>Image details</button></div>
        </section>}
        {source && tab === "Display" && !rawVolumeOpen && abCompareMode && <section className="volume-inspector" aria-label="Comparison information">
          <h2>Compare images</h2><p>Choose an image above each pane. Adjust time, depth and channels independently.</p>
          <p>Match display copies compatible channel settings from A to B. Matching limits do not establish equivalent biological signal.</p>
          <p>Link navigation only on the same source grid.</p>
          <button onClick={() => setAbCompareMode(false)}>Single image</button>
        </section>}
        {source && dimensions && tab === "Display" && !rawVolumeOpen && !abCompareMode && displayDetached &&
          <div className="research-panel display-inspector-actions">
            <button type="button" onClick={inspector.dock}><PanelRight aria-hidden="true" />Dock Display</button>
            <p>Dock Display to access image tools.</p>
          </div>}
        {showDisplayPanel && (
          <>{assistantFollowing && <div className="assistant-display-status" role="status"><span>Assistant display is active</span>
            <button disabled={assistantFollowBusy} onClick={() => void followAssistantDisplay(false)}>Take control</button></div>}
          <fieldset className="source-display-local" disabled={assistantFollowing || assistantFollowBusy || !viewSettingsReady || sourceIsChanging || documentSwitching}
            aria-busy={!viewSettingsReady || sourceIsChanging}><SourceDisplayPanel
            api={api}
            source={source}
            sources={snapshot.sources}
            selectedSourceIds={selectedSourceIds.length ? selectedSourceIds : [source.id]}
            viewReady={viewReadyKey === viewerPlaneKey(source, shownSelection)}
            projection={resolvedProjection}
            onProjection={setProjection}
            selection={shownSelection}
            channels={channels}
            onSelection={selectSourcePlane}
            onChannels={editSourceChannels}
            onBeforeBatch={async () => {
              const store = viewStore.current;
              if (store && !await store.flush())
                throw new Error("Resolve the saved display error before applying batch colors.");
            }}
            onBatchApplied={(response: BatchChannelColorsResponse, updatedChannels) => {
              const revision = response.new_revisions[source.id];
              try {
                if (updatedChannels && revision === undefined)
                  throw new Error("The batch display response omitted the active source revision.");
                if (revision !== undefined) viewStore.current?.adoptRevision(revision);
              } catch (caught) {
                viewStore.current?.pause();
                viewStore.current = null;
                projectionSourceId.current = null;
                setViewSettingsReady(false);
                setDocumentEpoch((previous) => previous + 1);
                setError(message(caught, "Could not synchronize the batch display revision."));
                return;
              }
              if (updatedChannels) {
                batchViewAdoption.current = {
                  sourceId: source.id,
                  sourceSha256: source.sha256,
                  channels: updatedChannels,
                };
                setChannels(updatedChannels);
                setRgbMapping(null);
              }
            }}
            rgbMapping={rgbMapping}
            onRgbMapping={(mapping) => {
              setRgbMapping(mapping);
              if (!mapping) { setChannels(defaultChannels); return; }
              setChannels((old) => old.map((item) => {
                const index = mapping.indexOf(item.channel);
                return { ...item, visible: index >= 0, opacity: 1, color: ["#ff0000", "#00ff00", "#0000ff"][index] ?? item.color };
              }));
            }}
            interpretation={interpretation}
            onInterpretation={(value) => {
              setInterpretation(value);
              setRawVolumeOpen(value === "volume" && dimensions.z > 1 && canOpenRawVolume);
              if (value === "histology" && isRgb) setSegmentationFamily("stain");
              else setSegmentationFamily("classical");
            }}
            suggestedTask={suggestedTask}
            onTask={(task) => {
              if (task === "volume") setRawVolumeOpen(canOpenRawVolume);
              else openFromPanel(task);
            }}
            onReset={resetSourceDisplay}
            onCompare={setCompareDefault}
            onAuto={autoSourceDisplay}
          /></fieldset><SourceExportPanel api={api} source={source} selection={shownSelection} channels={channels} channelNames={segmentationChannelNames} defaultDpi={preferences.figureDpi}
            projection={resolvedProjection} onError={setError} /></>
        )}
        {source && !configurationValid && <div role="status" className="research-number-status">
          <p>Finish numeric fields before running analysis or saving a recipe.</p>
          <button disabled={busy !== null} onClick={restoreAppliedNumbers}>Restore applied numbers</button>
        </div>}
        {source && tab === "Analyze" && segmentationFamily === "classical" &&
          <RecipeResourcePanel api={api} source={source} selection={shownSelection} recipe={recipe}
            suspended={documentSwitching} busy={busy !== null} onBudget={(bytes) => setRecipe((old) => ({ ...old, working_bytes: bytes }))} />}
        {tab === "Process" && (
          <>
            {!preprocessDetached && <PreprocessingPanel
              key={numberScope}
              editor={preprocessEditor.view}
              spatialUnit={preprocessSpatialUnit}
              onEdit={preprocessEditor.apply}
              onPreview={() => void preview()}
              previewDisabled={!canPreviewPreprocess}
            />}
            {source && (
              <div className="preprocess-inspector-memory">
                <RecipeResourcePanel
                  api={api}
                  source={source}
                  selection={shownSelection}
                  recipe={recipe}
                  suspended={documentSwitching}
                  busy={busy !== null}
                  onBudget={(bytes) => setRecipe((old) => ({ ...old, working_bytes: bytes }))}
                />
              </div>
            )}
          </>
        )}
        {source && dimensions && tab === "Analyze" && (
          <>
          <label className="segmentation-family">Segment with<select aria-label="Segmentation model" value={segmentationFamily} onChange={(event) => setSegmentationFamily(event.target.value as typeof segmentationFamily)}>
            <option value="classical">Classical methods</option><option value="large-components">Threshold components for large images</option><option value="adaptive">Loci Adaptive Watershed</option><option value="transmitted-light">Transmitted light</option>{isRgb && <option value="stain">Declared stain separation</option>}<option value="cellpose-sam">Cellpose-SAM</option><option value="cellpose-sam-v2">Cellpose-SAM v2</option>
          </select></label>
          <ResearchComputeControl compute={compute} sources={[source]} learned={segmentationFamily.startsWith("cellpose")}
            supported={segmentationFamily === "classical" || segmentationFamily.startsWith("cellpose")}
            busy={busy !== null || documentSwitching} onSetup={onOpenCompute ?? (() => openWorkbenchTab("Remote"))} />
          <div className="segmentation-model-library-row">
            <button type="button" className="model-library-launch-btn" data-testid="training-open"
              disabled={trainingLocked} onClick={() => openTraining("Examples")}>Train &amp; adapt…</button>
            <button
              type="button"
              className="model-library-launch-btn"
              onClick={() =>
                openModelLibrary(segmentationFamily === "cellpose-sam-v2" || segmentationFamily === "cellpose-sam" ? segmentationFamily : undefined)
              }
            >
              Browse Model Zoo…
            </button>
          </div>
          {segmentationFamily === "large-components" ? <LargeAnalysisPanel api={api} source={source} selection={shownSelection}
            busy={busy !== null} onBusy={setBusy} onError={setError}
            onRunStart={() => largeNavigationIntent.current}
            onResult={async (result, intent) => {
              if (intent !== largeNavigationIntent.current) {
                await refreshLargeHistory();
                return;
              }
              if (await persistRevision(result, undefined, intent) && intent === largeNavigationIntent.current) setTab("Info");
            }} /> : ["classical", "stain"].includes(segmentationFamily) ? <Analyze
            key={numberScope} numberKey={numberKey} configurationValid={configurationValid} onNumberValidity={(valid) => reportNumberValidity("analyze", valid)}
            recipe={recipe}
            channelCount={dimensions.c}
            channelNames={segmentationChannelNames}
            selection={shownSelection}
            onSegmentationChannel={changeSegmentationChannel}
            setRecipe={setRecipe}
            onRun={() => void run()}
            busy={busy !== null}
            inputUnavailable={documentSwitching || sourceIsChanging || !viewSettingsReady || source.locator_state === "relink-required"}
            rows={rows}
            selected={selectedRow}
            onSelect={(index) => void selectObject(index)}
            isRgb={Boolean(isRgb && segmentationFamily === "stain")}
            rgbIntensity={Boolean(isRgb && segmentationFamily === "classical")}
            measureLabel={`${shownSelection.z_stop === undefined ? "area" : "volume"} (${source.metadata.geometry?.unit || source.metadata.physical_calibration?.unit?.trim() || "pixel"}${shownSelection.z_stop === undefined ? "²" : "³"})`}
            stainAreaUnit={`${source.metadata.physical_calibration?.unit?.trim() || "pixel"}²`}
            onHistologyPreview={previewHistology}
            onHistologyRun={runHistology}
            snapshotRecipes={snapshot.recipes.filter(reusablePreset)}
            onRestoreRecipe={restoreRecipePreset}
            activeResult={selectedResult && selectedResult.source_id === source.id ? selectedResult : null}
            onOpenPopulation={() => openWorkbenchTab("Population")}
            onOpenReviewExport={() => { setResultSection("review"); openWorkbenchTab("Info"); }}
          /> : segmentationFamily === "transmitted-light" ? <TransmittedLightPanel
            onVerifiedRecipe={rememberTransmitted} onOpenAgent={() => openWorkbenchTab("Agent")}
            api={api} source={source} selection={shownSelection}
            onSegmentationChannel={changeSegmentationChannel} channelNames={segmentationChannelNames}
            inputUnavailable={documentSwitching || sourceIsChanging || !viewSettingsReady || source.locator_state === "relink-required"}
            busy={busy !== null} onBusy={(message) => { if (message) setError(null); setBusy(message); }} onError={setError}
            workingBytes={recipe.working_bytes}
            onWorkingBytesChange={(bytes) => setRecipe((old) => ({ ...old, working_bytes: bytes }))}
            onResult={async (result) => { await loadResult(result.id, result); await api.getSnapshot().then(adopt); }} />
          : segmentationFamily === "adaptive" ? <ResearchAdaptivePanel api={api} source={source} selection={shownSelection}
            onSegmentationChannel={changeSegmentationChannel} channelNames={segmentationChannelNames}
            inputUnavailable={documentSwitching || sourceIsChanging || !viewSettingsReady || source.locator_state === "relink-required"}
            busy={busy !== null} onBusy={(message) => { if (message) setError(null); setBusy(message); }} onError={setError} onBatchConfiguration={setAdaptiveBatchConfiguration}
            workingBytes={recipe.working_bytes}
            onWorkingBytesChange={(bytes) => setRecipe((old) => ({ ...old, working_bytes: bytes }))}
            onResult={async (result) => { await loadResult(result.id, result); await api.getSnapshot().then(adopt); }} /> : <ResearchCellposePanel api={api} source={source} selection={shownSelection} profileId={segmentationFamily as "cellpose-sam" | "cellpose-sam-v2"}
            inputUnavailable={documentSwitching || sourceIsChanging || !viewSettingsReady || source.locator_state === "relink-required"}
            busy={busy !== null} onBusy={(message) => { if (message) setError(null); setBusy(message); }} onError={setError}
            workingBytes={recipe.working_bytes}
            onWorkingBytesChange={(bytes) => setRecipe((old) => ({ ...old, working_bytes: bytes }))}
            onBatchConfiguration={setCellposeBatchConfiguration}
            remoteTarget={compute.target ? { ...compute.target, start: async tasks => { try { await compute.target!.start(tasks); } finally { setJobsOpen(true); } } } : undefined}
            onResult={async (result) => { await loadResult(result.id, result); await api.getSnapshot().then(adopt); }} />}
          {!["classical", "stain", "large-components"].includes(segmentationFamily) && rows.length > 0 && (
            <div className="research-panel-section" style={{ marginTop: 12 }}>
              <h3>Segmented objects ({selectedResult?.object_count ?? rows.length})</h3>
              {selectedResult && selectedResult.source_id === source.id && (
                <div className="research-result-workflow-bar" role="group" aria-label="Selected result workflow">
                  <div className="research-result-workflow-summary">
                    <strong>{resultTitle(selectedResult)}</strong>
                    <span>{resultSummary(selectedResult)}, {reviewLabel(selectedResult.review)}, rev {selectedResult.revision_hash.slice(0, 8)}</span>
                  </div>
                  <div className="research-actions">
                    <button type="button" onClick={() => openWorkbenchTab("Population")}>Statistics &amp; objects</button>
                    <button type="button" onClick={() => openWorkbenchTab("Info")}>Review &amp; export</button>
                  </div>
                </div>
              )}
              {selectedResult && selectedResult.object_count > rows.length && <p>Showing the first {rows.length} objects. Statistics & objects shows the full population.</p>}
              <ResultTable rows={rows} selected={selectedRow} onSelect={(index) => void selectObject(index)} />
            </div>
          )}
          {isRgb && segmentationFamily === "stain" && (
            <ResearchHistologyPanel
              api={api}
              sourceId={source.id}
              selection={shownSelection}
              busy={busy !== null}
              report={report}
              onBusyChange={setBusy}
              onPreview={(overlay, measurements) => {
                setPendingModel(null);
                setResultId(null);
                setResultView(null);
                setImage(overlay);
                setRows(measurements);
              }}
              onResult={async (target, measurements) => {
                setRedoStack([]);
                await persistRevision(target, measurements);
              }}
            />
          )}
          {segmentationFamily === "classical" && <details className="segmentation-comparison-disclosure"><summary>Compare settings on regions</summary>
          <GuidedExplorationPanel api={api} source={source} selection={shownSelection}
            busy={busy !== null || documentSwitching || sourceIsChanging} onBusy={setBusy} onSelection={setSelection}
            onDrawRegion={() => startAnalysisRegion("Analyze")}
            onUse={(next, region) => { setRecipe(next); setSelection(region); }}
            onResult={async (target, measurements) => { await persistRevision(target, measurements); await api.getSnapshot().then(adopt); }} /></details>}
          <details className="external-labels-disclosure" onToggle={event => setMethodsOpened(event.currentTarget.open)}><summary>Reusable methods</summary>
            {methodsOpened && <ResearchControlledMethodsPanel key={`controlled-method:${exportDraftStudy}:${source.id}`} api={api}
              snapshot={snapshot} source={source} selectedResult={selectedResult} active={tab === "Analyze" && methodsOpened}
              busy={busy !== null || documentSwitching || sourceIsChanging || !viewSettingsReady}
              workingBytes={recipe.working_bytes ?? 512 * 1024 ** 2}
              onBusyChange={value => setBusy(current => value ? (current ?? "controlled method") : current === "controlled method" ? null : current)}
              onPublished={publishGeneratedResult} />}
          </details>
          <details ref={externalLabelsDisclosureRef} className="external-labels-disclosure"><summary>Import existing labels</summary>
          <ResearchLabelsImportPanel api={api} source={source} selection={shownSelection} workingBytes={recipe.working_bytes}
            usamDisclosureRef={usamDisclosureRef}
            navigationIntent={() => largeNavigationIntent.current}
            scope={selectionScope} busy={labelSelectionLocked} onBusy={(message, owner) => {
              if (message) { labelImportBusyOwner.current = { owner, message }; setBusy(message); }
              else if (labelImportBusyOwner.current?.owner === owner) {
                const ownMessage = labelImportBusyOwner.current.message;
                labelImportBusyOwner.current = null;
                setBusy((current) => current === ownMessage ? null : current);
              }
            }}
            onResult={async (target, measurements, isCurrent) => {
              const capturedScope = selectionScope;
              const current = () => isCurrent() && liveSelectionScope.current === capturedScope && !documentSwitch.current;
              if (await persistRevision(target, measurements, undefined, current, true) && current()) {
                setRedoStack([]); setCorrectionObjectTarget(null); openWorkbenchTab("Population");
              }
            }} /></details>

          </>
        )}
        {populationOpened && selectedResult && !continuousVolume && (<div className="population-workspace-host" hidden={tab !== "Population"}>
          <ResearchPopulationExplorer key={`${selectedResult.id}:${selectedResult.revision_hash}`} api={api} result={selectedResult}
            onMeasureCompartments={source && !isRgb ? () => { setQuantificationEntry("association"); setQuantificationEntryKey((key) => key + 1); openWorkbenchTab("Quantify"); } : undefined}
            onOpenReviewExport={() => openWorkbenchTab("Info")}
            onHighlight={setPopulationHighlight}
            active={tab === "Population"} focused={statisticsFocused} onToggleFocus={() => setStatisticsFocused((value) => !value)}
            selectedLabel={Number((isLargeResult(selectedResult) ? largeObject : populationObject)?.label) || null}
            onSelect={(row) => {
              objectPickToken.current++; largeSelectionIntent.current++;
              if (isLargeResult(selectedResult)) setLargeObject(row);
              else { setPopulationObject(row); const index = rows.findIndex((item) => item.label === row.label); setSelectedRow(index < 0 ? null : index); }
            }}
            onLocate={(row) => { setStatisticsFocused(false); void locatePopulationObject(row); }}
            onEdit={isLargeResult(selectedResult) || !selectedResult.arrays?.labels ? undefined : (target) => {
              if (busy !== null || documentSwitching || target.result_id !== selectedResult.id || target.revision_hash !== selectedResult.revision_hash) return;
              setCorrectionObjectTarget(target); setStatisticsFocused(false); openWorkbenchTab("Correction");
            }} />
        </div>)}
        {tab === "Population" && selectedResult && continuousVolume && <section className="research-panel population-empty-workspace">
          <h2>{resultTitle(selectedResult)}</h2><p>{resultSummary(selectedResult)}</p>
          <button type="button" onClick={() => { setResultSection("review"); openWorkbenchTab("Info"); }}>Review volume layers</button>
        </section>}
        {tab === "Population" && !selectedResult && <section className="research-panel population-empty-workspace"><h2>Statistics &amp; objects</h2><p>Select a saved segmentation result to explore object measurements alongside the image.</p><p>For this source image, pixel-value distributions are available under Histogram &amp; levels in Image &amp; channels.</p><button type="button" onClick={() => openWorkbenchTab("Display")}>Open image &amp; channels</button><button type="button" onClick={() => openWorkbenchTab("Analyze")}>Segment &amp; measure</button></section>}
        {source && tab === "Quantify" && isRgb && <section className="research-prerequisite"><p>These methods require scalar acquisition channels. This source contains RGB components.</p><button onClick={() => openWorkbenchTab("Display")}>Open Image &amp; channels</button></section>}
        {source && dimensions && !isRgb && quantificationOpened && (
          <div hidden={tab !== "Quantify"}>
          <ResearchQuantificationPanel key={numberScope} active={tab === "Quantify"}
            numberKey={numberKey} onNumberValidity={(valid) => reportNumberValidity("quantify", valid)}
            initialMode={quantificationEntry} entryKey={quantificationEntryKey}
            api={api}
            snapshot={snapshot}
            source={source}
            selection={shownSelection}
            recipe={recipe}
            setRecipe={setRecipe}
            report={report}
            busy={busy !== null}
            onBusyChange={(value) =>
              setBusy((current) =>
                value
                  ? (current ?? "quantification")
                  : current === "quantification"
                    ? null
                    : current,
              )
            }
            onPreview={(overlay, measurements) => {
              setPendingModel(null);
              setResultId(null);
              setResultView(null);
              setImage(overlay);
              setRows(measurements);
            }}
            onPublished={publishGeneratedResult}
          />
          </div>
        )}
        {selectedResult?.kind === "corrected-labels" && selectedResult.parent_id && ["Correction", "Info", "Population"].includes(tab) && (
          <div className="research-panel"><button disabled={busy !== null || documentSwitching} onClick={() => {
            setCorrectionEffectSeed({ beforeId: selectedResult.parent_id!, afterId: selectedResult.id });
            setStudySection("corrections");
            openWorkbenchTab("Study");
          }}>Show experiment effect</button></div>
        )}
        {tab === "Correction" && !selectedResult && <section className="research-prerequisite">
          <p>Select a segmentation result to edit its labels or ROIs.</p>
          <div className="research-actions">{snapshot.results.filter((item) => item.source_id === source?.id && !isLargeResult(item) && item.arrays?.labels).map((item) =>
            <button key={item.id} onClick={() => void loadResult(item.id, item)}>{resultTitle(item)}, {resultSummary(item, false)}</button>)}
            <button onClick={() => openWorkbenchTab("Analyze")}>Open Segment &amp; measure</button></div>
        </section>}
        {tab === "Correction" && selectedResult && !isLargeResult(selectedResult) && (
          <ResearchCorrectionPanel
            api={api}
            selectedObject={correctionObjectTarget?.result_id === resultId ? correctionObjectTarget : null}
            result={
              snapshot.results.find((item) => item.id === resultId) ?? null
            }
            points={correctionPoints}
            setPoints={setCorrectionPoints}
            report={report}
            onResult={async (child, measurements) => {
              setRedoStack([]);
              return persistRevision(child, measurements);
            }}
            onUndo={() => moveRevision("undo")}
            onRedo={() => moveRevision("redo")}
            onViewChange={changeCorrectionView}
            onPreviewChange={setCorrectionPreview}
            onMutationBusyChange={setCorrectionMutationBusy}
            planeSpacing={correctionPlaneSpacing}
            viewReady={correctionViewReady}
            busy={busy !== null}
            canUndo={Boolean(selectedResult?.parent_id)}
            canRedo={Boolean(redoTargetId)}
          />
        )}
        {tab === "Detected points" && source && dimensions && <>
          {(dimensions.t > 1 || dimensions.c > 1 || dimensions.z > 1) && <div className="research-actions" aria-label="Detection plane">
            {(["t", "c", "z"] as const).filter(axis => dimensions[axis] > 1).map(axis => <label key={axis}>{axis.toUpperCase()} (1-based)
              <input aria-label={`Detection ${axis.toUpperCase()}`} type="number" min={1} max={dimensions[axis]} value={shownSelection[axis] + 1}
                disabled={labelSelectionLocked} onChange={e => {
                  const value = e.target.valueAsNumber - 1;
                  if (!labelSelectionLocked && Number.isSafeInteger(value) && value >= 0 && value < dimensions[axis])
                    selectSourcePlane({ ...shownSelection, [axis]: value });
                }} /></label>)}</div>}
          {typeof detectedPlane === "string" ? <section className="research-panel"><h2>Detected points</h2><p>{detectedPlane}</p>
            {typeof spotPlane(source, { ...shownSelection, level: 0, x: 0, y: 0, width: dimensions.x, height: dimensions.y, z_stop: undefined }, "plane") !== "string" &&
              <button disabled={labelSelectionLocked} onClick={() => {
                if (labelSelectionLocked) return;
                const { z_stop: _stop, ...plane } = shownSelection;
                setProjection("plane"); selectSourcePlane({ ...plane, level: 0, x: 0, y: 0, width: dimensions.x, height: dimensions.y });
              }}>Use full current XY plane</button>}</section> :
            <SpotiflowPanel key={detectedScope} api={api} binding={detectedPlane} name={source.name} results={snapshot.results} busy={detectedActionsLocked}
              native={nativeSpotDetector} modelId={spotModelId} onModelChange={setSpotModelId} onPreviewOverlay={showSpotPreview}
              onOverlay={showDetectedLayer} onLocate={row => {
                if (detectedActionsLocked || !detectedLayer?.overlay || detectedLayer.scope !== spotScope ||
                    !sameSpotPlane(detectedLayer.overlay.table, detectedPlane) || !detectedLayer.overlay.rows.includes(row)) return;
                setControlledViewCamera({ x: row.x + .5, y: row.y + .5, scale: Math.max(viewCameraRef.current?.scale ?? 1, 3) });
              }} />}
        </>}
        {tab === "Temporal" && source && dimensions && api.organoidPositionsStatus && (
          <OrganoidPositionsPanel key={`${exportDraftStudy}:${numberScope}`} api={api} source={source}
            view={shownSelection} viewScope={organoidViewScope} locked={labelSelectionLocked}
            canNavigate={sourcePlaneReady} drawing={drawingAnalysisRegion}
            onPreview={(request, key) => runZooTask(ORGANOID_POSITIONS_OPERATION, { ...request }, key, "Detecting nuclear positions",
              value => value as OrganoidPositionsPreview | null, labelSelectionLocked || !sourcePlaneReady)}
            onCancel={key => cancelSegmentationJob(key, ORGANOID_POSITIONS_OPERATION)}
            onClearFocus={clearOrganoidFocus}
            onRegionChange={updateOrganoidRegion}
            onDraw={() => {
              if (drawingAnalysisRegion) setRegionDrawing(null);
              else {
                setProjection("plane");
                startAnalysisRegion("Temporal");
              }
            }}
            onAxis={(axis, index) => {
              clearOrganoidFocus();
              selectSourcePlane({ ...shownSelection, [axis]: index });
            }}
            onLocate={(request, point) => {
              if (!sourcePlaneReady || documentSwitch.current || request.source_id !== source.id ||
                  request.source_sha256 !== source.sha256 || request.series !== source.metadata.selected_series) return null;
              const next = clamp({ ...shownSelection, t: request.selection.t, c: request.selection.c, z: point.z,
                z_stop: undefined, level: 0 }, source.metadata.dimensions ?? dimensions);
              const scope = `${JSON.stringify([documentEpoch, source.id, source.sha256, next])}:plane`;
              clearLineageFocus();
              setResultId(null); setResultView(null); setImage(null); setProjection("plane");
              selectSourcePlane(next);
              const center = { x: point.x + 0.5, y: point.y + 0.5 };
              setOrganoidFocus({ scope, t: next.t, c: next.c, z: next.z, ...center });
              setControlledViewCamera({ ...center, scale: Math.max(viewCameraRef.current?.scale ?? 1, 3) });
              return scope;
            }} />
        )}
        {tab === "Temporal" && source && dimensions && api.importOrganoidGraph && (
          <OrganoidTrackerPanel key={JSON.stringify([exportDraftStudy, source.id, source.sha256])}
            source={source} api={api} busy={busy !== null || sourceIsChanging || documentSwitching}
            treeHost={imageStageHidden || toolsPanelHidden ? null : lineageHost}
            canNavigate={sourcePlaneReady} onClearFocus={clearLineageFocus}
            onPlane={(t, [, x, y, z]) => {
              if (!sourcePlaneReady) return;
              clearOrganoidFocus();
              setResultId(null); setResultView(null); setImage(null); setProjection("plane");
              selectSourcePlane({ ...shownSelection, t, z: Math.round(z), z_stop: undefined });
              // The canvas draws image edges at integers; upstream integers locate voxel centers.
              const center = { x: x + 0.5, y: y + 0.5 };
              setLineageFocus({ scope: numberScope, t, z: Math.round(z), ...center });
              setControlledViewCamera({ ...center, scale: Math.max(viewCameraRef.current?.scale ?? 1, 3) });
            }} />
        )}
        {tab === "Temporal" && (
          <ResearchTemporalPanel
            api={api}
            snapshot={snapshot}
            report={report}
            busy={busy !== null}
            onSegment={sourcePlaneReady && !pendingModel && !pendingResultNavigation ? () => openFromPanel("Analyze") : undefined}
            onBusyChange={(value) =>
              setBusy((current) =>
                value ? (current ?? "temporal") : current === "temporal" ? null : current,
              )
            }
            onOpenResult={navigateExactResult}
            onPublished={publishGeneratedResult}
          />
        )}
        {tab === "Registration" && (
          <ResearchRegistrationPanel
            api={api}
            snapshot={snapshot}
            report={report}
            busy={busy !== null}
            onBusyChange={(value) =>
              setBusy((current) =>
                value
                  ? (current ?? "registration")
                  : current === "registration"
                    ? null
                    : current,
              )
            }
            onOpenResult={navigateExactResult}
            onPublished={publishGeneratedResult}
          />
        )}
        {source && dimensions && tab === "Agent" && (
          segmentationFamily === "transmitted-light" && !transmittedRecipe ? (
            <div className="research-panel">
              <h2>Check this plane first</h2>
              <p>Preview the transmitted light settings in Analyze before connecting an assistant. Seed edits apply only to the selected crop.</p>
              <button onClick={() => openWorkbenchTab("Analyze")}>Open Analyze</button>
              <button onClick={() => setSegmentationFamily("classical")}>Use classical settings instead</button>
            </div>
          ) : <>
          {!transmittedRecipe && !configurationValid && <p role="status">Finish numeric fields before connecting with this recipe. {invalidNumberForms[`${numberScope}:quantify`] && <button onClick={() => openWorkbenchTab("Quantify")}>Review marker gates</button>}</p>}
          <ResearchAgentPanel
            api={api}
            source={source}
            studySources={[...snapshot.sources, ...(snapshot.workspace?.closed_sources ?? [])]}
            operations={snapshot.operations}
            agentSessions={snapshot.agent_sessions}
            selection={shownSelection}
            recipe={transmittedRecipe ?? recipe}
            report={report}
            configurationValid={!!transmittedRecipe || configurationValid}
            busy={busy !== null}
            imageTools={fileOnly => <AgentImagePanel api={api} source={source} selection={shownSelection}
              channels={channels} projection={resolvedProjection} following={assistantFollowing}
              followBusy={assistantFollowBusy || !viewSettingsReady} mode={fileOnly ? "handoff" : "display"}
              onFollowing={value => void followAssistantDisplay(value)} onError={setError} />}
            onCreated={() => { void refreshAgentConnection().catch(caught => {
              if (currentStudyScope.current === exportDraftStudy)
                setAgentRefreshError(message(caught, "Could not refresh the new agent access bundle."));
            }); }}
            onCheckConnection={refreshAgentConnection}
            nucleiModelReady={installedNucleiMatch?.state === "ready"}
            onChooseNucleiModel={() => openModelLibrary("bioimageio-nuclei-boundary-onnx")}
            onChooseCellposeModel={(profile) => openModelLibrary(profile, "details")}
            modelLibraryOpen={modelLibraryOpen}
            onOpenWorkspace={() => {
              if (agentWorkspace.detached) agentWorkspace.focus();
              else setWorkspaceOpenRequest(value => value + 1);
            }}
            onBusyChange={(value) =>
              setBusy((current) =>
                value
                  ? (current ?? "agent policy")
                  : current === "agent policy"
                    ? null
                    : current,
              )
            }
          /></>
        )}
        {tab === "Remote" && (
          <ResearchRemotePanel
            api={api}
            sources={snapshot.sources}
            selection={shownSelection}
            recipe={recipe}
            configurationValid={configurationValid}
            busy={busy !== null}
            onResults={async () => {
              await report(
                () => api.getSnapshot().then(adopt),
                "Remote results attached, but the study could not be refreshed.",
              );
            }}
          />
        )}
        {source && microsamTab && <MicrosamPanel previewJobs={segmentationPreviews} key={microsamScope} modelId={microsamModelId} onModelChange={setMicrosamModelId} source={source} selection={shownSelection}
          box={microsamBox} drawing={drawingAnalysisRegion} busy={detectedActionsLocked}
          getStatus={() => !api.microsamStatus ? microsamUnavailable()
            : microsamModelId === MICROSAM_ID ? api.microsamStatus() : api.microsamStatus(microsamModelId)}
          setup={mode => !api.setupMicrosam ? microsamUnavailable()
            : microsamModelId === MICROSAM_ID ? api.setupMicrosam(mode) : api.setupMicrosam(mode, microsamModelId)}
          cancelDownload={() => !api.cancelMicrosamDownload ? microsamUnavailable()
            : microsamModelId === MICROSAM_ID ? api.cancelMicrosamDownload() : api.cancelMicrosamDownload(microsamModelId)}
          onDraw={() => drawingAnalysisRegion ? setRegionDrawing(null) : startAnalysisRegion("µSAM box prompt")}
          onBox={box => setMicrosamPrompt({ scope: microsamScope, box })}
          onRun={async (request, key) => {
            if (detectedActionsLocked || documentSwitch.current) return null;
            const scope = currentStudyScope.current, intent = largeNavigationIntent.current;
            const sameStudy = () => workbenchMountedRef.current && currentStudyScope.current === scope && !documentSwitch.current;
            const busyLabel = "Running µSAM box prompt";
            setBusy(busyLabel);
            try {
              const reply = await api.execute("microsam_segment", { ...request }, { request_key: key }) as
                { result?: ResearchResult; job?: { state?: string } };
              if (!sameStudy()) return null;
              if (reply?.job?.state === "cancelled" && !reply.result) return null;
              const result = checkedMicrosamResult(reply?.result, request);
              const next = await api.getSnapshot();
              if (!sameStudy() || !next || next.project.project_id !== snapshot.project.project_id) return null;
              const exact = checkedMicrosamResult(
                next.results.find(item => item.id === result.id && item.revision_hash === result.revision_hash), request,
              );
              setSnapshot(next);
              return liveMicrosam.current.scope === microsamScope && liveMicrosam.current.microsamModelId === microsamModelId && largeNavigationIntent.current === intent &&
                liveModelUi.current.tab === "µSAM box prompt" ? exact : null;
            } finally { setBusy(value => value === busyLabel ? null : value); }
          }}
          onCancel={async key => { await cancelSegmentationJob(key, "microsam_segment"); }}
          onOpen={async (result, request) => {
            if (detectedActionsLocked || documentSwitch.current) return;
            const scope = currentStudyScope.current, intent = largeNavigationIntent.current;
            const current = () => workbenchMountedRef.current && scope === currentStudyScope.current && !documentSwitch.current &&
              liveMicrosam.current.scope === microsamScope && liveMicrosam.current.microsamModelId === microsamModelId && intent === largeNavigationIntent.current &&
              liveModelUi.current.tab === "µSAM box prompt";
            const exact = snapshot.results.find(item => item.id === result.id && item.revision_hash === result.revision_hash);
            if (await persistRevision(checkedMicrosamResult(exact, request), undefined, intent, current) && current()) setTab("Info");
          }}
          onHandoff={() => {
            const target = atlasLabelTarget("labels-usam-handoff", source, shownSelection);
            if (typeof target === "string") { setError(target); return; }
            selectSourcePlane(target);
            void openWorkbenchTab("Analyze");
            setLabelDestination("labels-usam-handoff");
          }} />}
        {source && zooModel && (
          <NativeZooPanel key={source.id + zooModel} model={zooModel} api={api} source={source} selection={shownSelection}
            busy={detectedActionsLocked} selected={selectedResult} onRegion={selectSourcePlane}
            onDraw={() => drawingAnalysisRegion ? setRegionDrawing(null) : startAnalysisRegion(tab)}
            onJob={(phase, request, key) => runZooTask(nativeZooModels[zooModel][phase], {...request}, key,
              phase === "preview" ? "Previewing model" : "Saving model result",
              reply => readNativeZooJob(zooModel, phase, reply, request, key))}
            onCancel={(phase,key) => cancelSegmentationJob(key, nativeZooModels[zooModel][phase])}
            onOpen={result=>openZooResult(result, zooModel === "embryo" ? "image" : undefined)} />
        )}
        {source && tab === "3D restoration" && (
          <CarePlanariaWorkflow key={source.id} api={api} source={source} selection={shownSelection}
            selected={selectedResult} busy={detectedActionsLocked}
            onSelectRegion={() => drawingAnalysisRegion ? setRegionDrawing(null) : startAnalysisRegion("3D restoration")}
            onApplyRegion={region => selectSourcePlane({ ...shownSelection, ...region })}
            onPreview={(request, key) => runZooTask("care_planaria_preview", { ...request }, key, "Previewing CARE restoration",
              value => checkedCarePlanariaPreview(value, request, key))}
            onRun={(request, key) => runZooTask("care_planaria_restore", { ...request }, key, "Restoring Planaria volume",
              value => checkedCarePlanariaRun(value, request, key))}
            onCancel={key => cancelSegmentationJob(key, key.startsWith("care-planaria-preview:") ? "care_planaria_preview" : "care_planaria_restore")}
            onInspect={openZooResult}/>
        )}
        {source && tab === "Nuclei and cells" && api.instansegStatus && api.setupInstanSeg && api.cancelInstanSegDownload && (
          <InstanSegPanel previewJobs={segmentationPreviews} key={detectedScope} source={source} selection={shownSelection} busy={detectedActionsLocked}
            getStatus={api.instansegStatus} setup={api.setupInstanSeg} cancelDownload={api.cancelInstanSegDownload}
            onRun={async (request, key) => {
              if (detectedActionsLocked || documentSwitch.current) return null;
              const scope = currentStudyScope.current, intent = largeNavigationIntent.current, binding = selectionScope;
              const sameStudy = () => currentStudyScope.current === scope && !documentSwitch.current;
              const busyLabel = "Segmenting nuclei and whole cells";
              setBusy(busyLabel);
              try {
                const reply = await api.execute("instanseg_segment", { ...request }, { request_key: key });
                const pair = checkedInstanSegPair(reply, request);
                if (!pair || !sameStudy()) return null;
                const next = await api.getSnapshot();
                if (!sameStudy() || next?.project.project_id !== snapshot.project.project_id) return null;
                setSnapshot(next);
                return liveSelectionScope.current === binding && largeNavigationIntent.current === intent &&
                  liveModelUi.current.tab === "Nuclei and cells" ? pair : null;
              } finally { setBusy(value => value === busyLabel ? null : value); }
            }}
            onCancel={async key => { await cancelSegmentationJob(key, "instanseg_segment"); }}
            onOpen={async result => {
              if (labelSelectionLocked || documentSwitch.current || result.source_id !== source.id ||
                result.source_sha256 !== source.sha256 || !snapshot.results.some(item =>
                  item.id === result.id && item.revision_hash === result.revision_hash)) return;
              const intent = largeNavigationIntent.current, scope = currentStudyScope.current, binding = selectionScope;
              const current = () => scope === currentStudyScope.current && !documentSwitch.current &&
                liveSelectionScope.current === binding && intent === largeNavigationIntent.current &&
                liveModelUi.current.tab === "Nuclei and cells";
              if (await persistRevision(result, undefined, intent, current) && current()) setTab("Info");
            }} />
        )}
        {source && tab === "Nuclei and cells" && (!api.instansegStatus || !api.setupInstanSeg || !api.cancelInstanSegDownload) &&
          <p role="status">InstanSeg is unavailable in this runtime.</p>}
        {source && tab === "2D nuclei" && <StarDist2DPanel key={JSON.stringify([detectedScope, starModelId])} modelId={starModelId} onModelChange={setStarModelId} api={api} source={source} selection={shownSelection}
          selected={selectedResult} busy={detectedActionsLocked}
          onChannel={c => { if (!labelSelectionLocked) changeSegmentationChannel(c); }}
          onPlane={patch => { if (!labelSelectionLocked) selectSourcePlane({ ...shownSelection, ...patch }); }}
          onPreview={async (request, requestKey) => {
            if (detectedActionsLocked || documentSwitch.current) return null;
            const scope = currentStudyScope.current, intent = largeNavigationIntent.current, binding = selectionScope;
            const current = () => currentStudyScope.current === scope && !documentSwitch.current &&
              liveSelectionScope.current === binding && intent === largeNavigationIntent.current && liveModelUi.current.tab === "2D nuclei";
            setBusy(STARDIST2D_PREVIEW_BUSY);
            try {
              const output = await api.execute("stardist2d_preview", { ...request }, { request_key: requestKey });
              const checked = checkedStarDist2DPreview(output, request);
              return current() ? checked : null;
            } finally { setBusy(value => value === STARDIST2D_PREVIEW_BUSY ? null : value); }
          }}
          onRun={async (request, requestKey) => {
            if (detectedActionsLocked || documentSwitch.current) return null;
            const scope = currentStudyScope.current, intent = largeNavigationIntent.current, binding = selectionScope;
            const current = () => currentStudyScope.current === scope && !documentSwitch.current &&
              liveSelectionScope.current === binding && intent === largeNavigationIntent.current && liveModelUi.current.tab === "2D nuclei";
            setBusy(STARDIST2D_RUN_BUSY);
            try {
              const output = await api.execute("stardist2d_segment", { ...request }, { request_key: requestKey }) as { result: ResearchResult };
              const saved = checkedStarDist2DResult(output.result, request);
              if (currentStudyScope.current === scope && !documentSwitch.current) {
                const next = await api.getSnapshot();
                if (next?.project.project_id === snapshot.project.project_id && currentStudyScope.current === scope && !documentSwitch.current) setSnapshot(next);
              }
              return current() ? saved : null;
            } finally { setBusy(value => value === STARDIST2D_RUN_BUSY ? null : value); }
          }}
          onInspect={async result => {
            if (labelSelectionLocked || documentSwitch.current) return;
            if (result.stardist2d?.model_id !== starModelId) return;
            const target = stardist2DTarget(source, shownSelection, {
              model_id: starModelId, prob_thresh: result.stardist2d.parameters.prob_thresh,
              nms_thresh: result.stardist2d.parameters.nms_thresh,
            });
            if (typeof target === "string") return;
            checkedStarDist2DResult(result, target);
            const intent = largeNavigationIntent.current, scope = currentStudyScope.current;
            const current = () => scope === currentStudyScope.current && !documentSwitch.current &&
              intent === largeNavigationIntent.current && liveModelUi.current.tab === "2D nuclei";
            if (await persistRevision(result, undefined, intent, current) && current()) {
              setTab("Info");
            }
          }}
          onEdit={async result => {
            if (labelSelectionLocked || documentSwitch.current) return;
            if (result.stardist2d?.model_id !== starModelId) return;
            const target = stardist2DTarget(source, shownSelection, {
              model_id: starModelId, prob_thresh: result.stardist2d.parameters.prob_thresh,
              nms_thresh: result.stardist2d.parameters.nms_thresh,
            });
            if (typeof target === "string") return;
            checkedStarDist2DResult(result, target);
            const intent = largeNavigationIntent.current, scope = currentStudyScope.current;
            const current = () => scope === currentStudyScope.current && !documentSwitch.current &&
              intent === largeNavigationIntent.current && liveModelUi.current.tab === "2D nuclei";
            if (await persistRevision(result, undefined, intent, current) && current()) {
              setTab("Correction");
            }
          }} />}
        {source && (plantVolume || tab === "3D nuclei") && <VolumeModelPanel previewJobs={segmentationPreviews} key={detectedScope} api={api} source={source} selection={shownSelection}
          selected={selectedResult} busy={plantVolume ? detectedActionsLocked : labelSelectionLocked}
          onSelect={next => { if (!labelSelectionLocked) selectSourcePlane(next); }}
          drawing={drawingAnalysisRegion}
          onDraw={() => {
            if (detectedActionsLocked) return;
            if (drawingAnalysisRegion) setRegionDrawing(null);
            else startAnalysisRegion("3D plant cells");
          }}
          onCancel={async key => { await cancelSegmentationJob(key, "plantseg_segment"); }}
          onChannel={c => { if (!labelSelectionLocked) changeSegmentationChannel(c); }}
          onTime={t => { if (!labelSelectionLocked) selectSourcePlane({ ...shownSelection, t }); }}
          onRun={async (request, key?: string) => {
            if ((plantVolume ? detectedActionsLocked : labelSelectionLocked) || documentSwitch.current) return null;
            const scope = currentStudyScope.current, intent = largeNavigationIntent.current, binding = selectionScope;
            const current = () => currentStudyScope.current === scope && !documentSwitch.current &&
              liveSelectionScope.current === binding && intent === largeNavigationIntent.current && liveModelUi.current.tab === tab;
            setBusy(volumeBusy);
            try {
              if (plantVolume && !key) throw new Error("PlantSeg needs a job identifier.");
              const output = await (plantVolume
                ? api.execute("plantseg_segment", { ...request }, { request_key: key! })
                : api.execute("tapenade_segment", { ...request })) as { result: ResearchResult };
              const saved = plantVolume ? checkedPlantSegRun(output, request) : checkedTapenadeResult(output.result, request);
              if (currentStudyScope.current !== scope || documentSwitch.current) return null;
              const next = await api.getSnapshot();
              if (!next || next.project.project_id !== snapshot.project.project_id ||
                  currentStudyScope.current !== scope || documentSwitch.current) return null;
              setSnapshot(next);
              if (plantVolume && saved && !next.results.some(item => item.id === saved.id && item.revision_hash === saved.revision_hash)) {
                throw new Error("The study does not contain the returned PlantSeg revision.");
              }
              return current() ? saved : null;
            } finally { setBusy(value => value === volumeBusy ? null : value); }
          }}
          onInspect={async result => {
            if (labelSelectionLocked || documentSwitch.current) return;
            const resolved = plantVolume ? plantSegTarget(source, shownSelection) : tapenadeTarget(source, shownSelection);
            if (typeof resolved === "string") return;
            const target = "request" in resolved ? resolved.request : resolved;
            (plantVolume ? checkedPlantSegResult : checkedTapenadeResult)(result, target);
            const intent = largeNavigationIntent.current, scope = currentStudyScope.current;
            const current = () => scope === currentStudyScope.current && !documentSwitch.current &&
              intent === largeNavigationIntent.current && liveModelUi.current.tab === tab;
            if (await persistRevision(result, undefined, intent, current) && current()) {
              setAbCompareMode(false); setSurfaceOpen(false); setVolumeTarget({ t: target.selection.t, channels: [target.selection.c] });
              setRawVolumeOpen(true);
            }
          }} />}
        {source && tab === "Brain extraction" && (
          <MindGrabPanel setup={api} previewJobs={api.previewVolumeModel ? volumePreviews : undefined} projectId={snapshot.project.project_id} key={numberScope} source={source} supported={Boolean(api.mindGrabSupported && api.extractBrain)}
            busy={busy !== null || documentSwitching}
            onOpen={() => { void openImages("files"); }}
            onRun={async request => {
              if (!api.extractBrain || busy || documentSwitch.current) return null;
              const scope = currentStudyScope.current;
              const sourceKey = JSON.stringify([source.id, source.sha256]);
              const current = () => currentStudyScope.current === scope && !documentSwitch.current &&
                liveModelUi.current.sourceKey === sourceKey && liveModelUi.current.tab === "Brain extraction";
              setBusy("extracting brain");
              try {
                const result = await report(() => api.extractBrain!(request), "Brain extraction could not be completed.", current);
                return current() ? result ?? null : null;
              } finally { setBusy(value => value === "extracting brain" ? null : value); }
            }} />
        )}
        {source && dimensions && tab === "Virtual stain" && (
          <VirtualStainPanel previewJobs={api.previewVolumeModel ? volumePreviews : undefined} key={numberScope} api={api} source={source} timepoint={shownSelection.t}
            busy={busy !== null || documentSwitching}
            onRun={async request => {
              if (!api.runVirtualStain) return;
              const scope = currentStudyScope.current, intent = largeNavigationIntent.current;
              setBusy("predicting nuclear stain");
              try {
                const receipt = await report(() => api.runVirtualStain!(request), "The nuclear stain could not be predicted.");
                if (!receipt || currentStudyScope.current !== scope || documentSwitch.current ||
                    receipt.snapshot.project.project_id !== snapshot.project.project_id) return;
                if (intent === largeNavigationIntent.current && liveModelUi.current.tab === "Virtual stain" &&
                    liveModelUi.current.sourceKey === JSON.stringify([request.source_id, request.source_sha256])) {
                  adopt(receipt.snapshot, receipt.source.id);
                  void openWorkbenchTab("Display");
                } else setSnapshot(receipt.snapshot);
              } finally { setBusy(current => current === "predicting nuclear stain" ? null : current); }
            }} />
        )}
        {source && dimensions && tab === "Model" && (
          <ModelPanel
            key={numberScope} numberKey={numberKey} configurationValid={configurationValid} onNumberValidity={(valid) => reportNumberValidity("model", valid)}
            api={api}
            models={studyModels}
            nucleiInstall={nucleiInstallController}
            importing={localModelImporting}
            setImporting={setLocalModelImporting}
            onOpenMethods={() => openWorkbenchTab("Analyze")}
            onOpenModelLibrary={() =>
              openModelLibrary("bioimageio-nuclei-boundary-onnx")
            }
            afterImport={async outcome => {
              const next = await refreshModels(exportDraftStudy);
              if (!next) return;
              const ui = liveModelUi.current;
              if (!modelId && !pendingModel && !ui.modelId && !ui.pendingModel &&
                  ui.tab === "Model" && !documentSwitch.current &&
                  ui.sourceKey === JSON.stringify([source.id, source.sha256])) {
                const imported = importedPackageId(outcome, next);
                if (imported) selectModelPackage(imported, next);
              }
              setNucleiInstall((current) =>
                current.phase === "failed" || current.phase === "cancelled"
                  ? { phase: "idle" }
                  : current,
              );
            }}
            report={report}
            modelId={modelId}
            onSelectModel={(id) => selectModelPackage(id, studyModels)}
            mapping={modelMapping}
            setMapping={setModelMapping}
            channelCount={dimensions.c}
            source={source}
            level={shownSelection.level ?? 0}
            scale={modelScale}
            setScale={setModelScale}
            scaleY={modelScaleY}
            setScaleY={setModelScaleY}
            scaleX={modelScaleX}
            setScaleX={setModelScaleX}
            scaleUnit={modelScaleUnit}
            setScaleUnit={setModelScaleUnit}
            declaration={modelDeclaration}
            setDeclaration={setModelDeclaration}
            probabilityChannel={modelProbabilityChannel}
            setProbabilityChannel={setModelProbabilityChannel}
            threshold={modelThreshold}
            setThreshold={setModelThreshold}
            method={modelMethod}
            setMethod={setModelMethod}
            minSize={modelMinSize}
            setMinSize={setModelMinSize}
            splitHeight={modelSplitHeight}
            setSplitHeight={setModelSplitHeight}
            measurementChannels={modelMeasurementChannels}
            setMeasurementChannels={setModelMeasurementChannels}
            workingBytes={modelWorkingBytes}
            setWorkingBytes={setModelWorkingBytes}
            pending={pendingModel}
            onPreview={() => void previewModel()}
            onAdopt={() => void adoptModel()}
            busy={busy !== null}
          />
        )}
        {densityOpened && <div hidden={tab !== "Density"}>
          <SpatialDensityPanel key={`density:${exportDraftStudy}`} api={api} snapshot={snapshot} active={tab === "Density"}
            busy={busy !== null || documentSwitching} onSnapshot={adopt}
            onInspect={(target) => { void navigateExactResult(target); openWorkbenchTab("Info"); }} />
        </div>}
        {woundOpened && <div hidden={tab !== "Wound"}>
          <WoundClosureTool key={`wound:${exportDraftStudy}`} api={api} snapshot={snapshot} active={tab === "Wound"}
            busy={busy !== null || documentSwitching} onRefresh={adopt}
            onInspect={(target) => { void report(async () => {
              const exact = snapshot.results.find((r) => r.id === target.result_id && r.revision_hash === target.revision_hash &&
                r.source_id === target.source_id && r.source_sha256 === target.source_sha256);
              if (!exact) throw new Error("The exact wound input revision is unavailable. Restore it before inspection.");
              await navigateExactResult(exact); openWorkbenchTab("Info");
            }, "Could not inspect this wound input."); }} />
        </div>}
        {morphologyOpened && source && <div hidden={tab !== "Morphology"}>
          <ResearchMorphometricsPanel key={`morphology:${exportDraftStudy}:${source.id}`} api={api} snapshot={snapshot} source={source}
            selectedResult={selectedResult} active={tab === "Morphology"} busy={busy !== null || documentSwitching}
            workingBytes={recipe.working_bytes ?? 512 * 1024 ** 2}
            onBusyChange={(value) => setBusy((current) => value ? (current ?? "morphometrics") : current === "morphometrics" ? null : current)}
            onPublished={publishGeneratedResult}
            onExplore={(target) => { void navigateExactResult(target); openWorkbenchTab("Population"); }}
            onReview={(target) => { void navigateExactResult(target); openWorkbenchTab("Info"); }} />
        </div>}
        {tissueModelOpened && source && <div hidden={tab !== "Tissue model"}>
          <TissueModelPanel key={`tissue-model:${exportDraftStudy}:${source.id}`} api={api} snapshot={snapshot}
            source={source} selection={shownSelection} selectedResult={selectedResult} active={tab === "Tissue model"}
            busy={busy !== null || documentSwitching}
            onBusyChange={(value) => {
              setBusy((current) => value ? (current ?? "tissue-model") : current === "tissue-model" ? null : current);
              if (!value && !documentSwitch.current && snapshot) {
                const expectedScope = exportDraftStudy, expected = snapshot;
                void api.getSnapshot().then((next) => {
                  if (!documentSwitch.current && currentStudyScope.current === expectedScope && next?.project.project_id === expected.project.project_id)
                    setSnapshot((current) => current === expected ? next : current);
                }).catch(() => {});
              }
            }}
            onPublished={publishGeneratedResult}
            onInspect={(target) => { void navigateExactResult(target); }}
            onCorrect={(target) => { void navigateExactResult(target); openWorkbenchTab("Correction"); }}
            onReview={(target) => { void navigateExactResult(target); openWorkbenchTab("Info"); }} />
        </div>}
        {cytAssistOpened && <div hidden={tab !== "Spatial expression"}>
          <ResearchCytAssistPanel
            key={`cytassist:${exportDraftStudy}`}
            api={api}
            snapshot={snapshot}
            source={source}
            studyScope={exportDraftStudy}
            active={tab === "Spatial expression"}
            busy={busy !== null || documentSwitching}
            annotationRead={sourceAnnotations}
            clickedSpot={cytAssistClick?.study === exportDraftStudy ? cytAssistClick.event : null}
            onActivateSource={(targetSourceId) => {
              setResultId(null);
              setResultView(null);
              setImage(null);
              setRawVolumeOpen(false);
              setAbCompareMode(false);
              setSurfaceOpen(false);
              setSourceId(targetSourceId);
            }}
            onRelinked={(receipt) => {
              if (source?.id !== receipt.source_id) return;
              projectionSourceId.current = null;
              projectionSourceLocatorState.current = null;
              displayToken.current++;
              setDocumentEpoch((epoch) => epoch + 1);
            }}
            onOverlayChange={handleCytAssistOverlayChange}
          />
        </div>}
        <StudyWorkspace active={tab === "Study"} section={studySection} onSection={setStudySection}
          focused={studyFocused} onToggleFocus={() => setStudyFocused((value) => !value)} sourceName={source?.name}
          storage={studyOpened && snapshot.project.project_id && api.getStudyStorage
            ? <StudyStoragePanel key={studyEpoch} api={api} projectId={snapshot.project.project_id}
                active={tab === "Study" && studySection === "storage" && !documentSwitching} />
            : undefined}
          samples={
            <SampleSheetPanel key={`samples:${exportDraftStudy}`} api={api} snapshot={snapshot} busy={busy !== null || documentSwitching} onSnapshot={adopt}
              onInspectResult={inspectStudyResult} onEditMetadata={editStudyMetadata} onAddImages={() => void openImages()} />
          }
          cells={
            <StudyCellsPanel key={`cells:${exportDraftStudy}`} api={api} snapshot={snapshot} active={tab === "Study" && studySection === "cells"}
              busy={busy !== null || documentSwitching}
              onTrain={trainingLocked ? undefined : () => openTraining("Examples")}
              activeImageObject={activeImageObject}
              findRequest={cellFindRequest?.study === exportDraftStudy ? cellFindRequest.request : null}
              seed={cellSeed?.study === exportDraftStudy ? cellSeed : null}
              onLocateRow={locateCellRow}
              onSnapshot={adopt}
              onOpenTableChange={setOpenCellTableId} />
          }
          intensity={
            <ExperimentIntensityPanel key={`intensity:${exportDraftStudy}`} api={api} snapshot={snapshot} active={tab === "Study" && studySection === "intensity"}
              busy={busy !== null || documentSwitching} seed={intensitySeed?.study === exportDraftStudy ? intensitySeed : null}
              onSnapshot={adopt} onInspect={(target) => { void navigateExactResult(target); openWorkbenchTab("Info"); }} />
          }
          corrections={source && dimensions && (correctionEffectSeed || snapshot.results.some((result) => ["corrected-labels", "large-corrected-labels"].includes(result.kind))) ? <>
            {tab === "Study" && (
              <ResearchCorrectionEffectPanel key={`correction-effect:${studyEpoch}`}
                api={api} snapshot={snapshot} seed={correctionEffectSeed}
                contextKey={`${studyEpoch}:${documentSwitching}:${source.id}:${resultId ?? ""}`}
                busy={busy !== null || documentSwitching} adopt={adopt} onOpenResult={async (id) => {
                  const exact = snapshot.results.find(result => result.id === id);
                  if (!exact) throw new Error("The bound revision is no longer in this study.");
                  await navigateExactResult(exact); openWorkbenchTab("Info");
                }} />
            )}
          </> : undefined}
          batch={studyOpened && source && dimensions ? (
            <StudyPanel key={`batch:${exportDraftStudy}`}
              compute={compute}
              onComputeSetup={onOpenCompute ?? (() => openWorkbenchTab("Remote"))}
              onRemoteStarted={() => setJobsOpen(true)}
              configurationValid={configurationValid}
              snapshot={snapshot}
              api={api}
              source={source}
              selection={shownSelection}
              recipe={recipe}
              setRecipe={setRecipe}
              recipeName={studyRecipeName}
              setRecipeName={setStudyRecipeName}
              selectedSourceIds={studySourceIds}
              setSelectedSourceIds={setStudySourceIds}
              previewSourceId={studyPreviewId}
              setPreviewSourceId={setStudyPreviewId}
              batchRows={studyRows}
              setBatchRows={setStudyRows}
              batchFamily={segmentationFamily}
              cellposeBatchConfiguration={cellposeBatchConfiguration}
              adaptiveBatchConfiguration={adaptiveBatchConfiguration}
              resultIds={studyResultIds}
              setResultIds={setStudyResultIds}
              summary={studySummary}
              setSummary={setStudySummary}
              report={report}
              adopt={adopt}
              onLoadResult={loadResult}
              busy={busy !== null}
              onBusyChange={(value) => setBusy((current) =>
                value ? (current ?? "study") : current === "study" ? null : current)}
            />
          ) : <div className="research-panel"><p>Select an image to configure a batch.</p></div>}
        />
        {tab === "Vendor import" && (
          <ImageConversionPanel source={source} api={api} snapshot={snapshot} report={report}
            busy={busy !== null}
            onBusyChange={(value) => setBusy((current) => value ? (current ?? "vendor") :
              current === "vendor" ? null : current)}
            onSnapshot={adopt} />
        )}
        {tab === "Portability" && (
          <ResearchPortabilityPanel
            api={api}
            snapshot={snapshot}
            selectedSourceId={sourceId}
            selectedResult={selectedResult}
            onOpenMethods={() => openWorkbenchTab("Analyze")} onOpenDrawings={() => openWorkbenchTab("Annotate")}
            onChooseResult={(target) => void navigateExactResult(target)}
            report={report}
            busy={busy !== null}
            onBusyChange={(value) =>
              setBusy((current) =>
                value
                  ? (current ?? "portability")
                  : current === "portability"
                    ? null
                    : current,
              )
            }
            onSnapshot={adopt}
            onResult={async (child) => {
              setRedoStack([]);
              await persistRevision(child);
            }}
          />
        )}
        {selectedResult && isLargeResult(selectedResult) && ["Info", "Correction"].includes(tab) && (
          <LargeResultInspector key={selectedResult.revision_hash} api={api} result={selectedResult} selected={largeObject}
            onSelect={(row) => { beginObjectSelection(); setLargeObject(row); }} onLocate={async (row) => {
              const selectionIntent = beginObjectSelection();
              const navigationIntent = largeNavigationIntent.current;
              const label = row.label;
              const current = () => selectionIntent === largeSelectionIntent.current && navigationIntent === largeNavigationIntent.current;
              try {
                if (!Number.isInteger(label) || Number(label) < 1) throw new Error("Choose a valid object label.");
                const located = await api.execute("large_result_locate", { result_id: selectedResult.id, revision_hash: selectedResult.revision_hash, label }) as {
                  result_id: string; revision_hash: string; label: number; point_index: number[];
                };
                if (!current()) return;
                const [height, width] = selectedResult.arrays!.image.shape!;
                const point = located.point_index;
                if (located.result_id !== selectedResult.id || located.revision_hash !== selectedResult.revision_hash || located.label !== label ||
                    !Array.isArray(point) || point.length !== 2 || !Number.isInteger(point[0]) || !Number.isInteger(point[1]) ||
                    point[0] < 0 || point[0] >= height || point[1] < 0 || point[1] >= width)
                  throw new Error("Object location returned a stale or invalid result pixel.");
                setLargeFocus({ point_index: [point[0], point[1]] });
              } catch (error) { if (current()) setError(error instanceof Error ? error.message : "Could not locate this object."); }
            }} busy={busy !== null}
            onBusy={setBusy} onError={setError} onActionStart={() => largeNavigationIntent.current}
            onResult={async (child, intent) => {
              if (intent !== largeNavigationIntent.current) {
                await refreshLargeHistory();
                return;
              }
              if (await persistRevision(child, undefined, intent)) { setRedoStack([]); setLargeObject(null); }
            }}
            onRefresh={async () => adopt(await api.getSnapshot())}
            onUndo={() => void moveRevision("undo")} onRedo={() => void moveRevision("redo")} canRedo={Boolean(redoTargetId)} />
        )}
        {selectedResult && isLargeResult(selectedResult) && isObservationResultCandidate(selectedResult) && tab === "Info" && (
          <button type="button" disabled={busy !== null || documentSwitching || selectedResult.review?.disposition !== "reviewed"}
            onClick={() => { setCellSeed((old) => ({ study: exportDraftStudy, result: selectedResult, serial: (old?.serial ?? 0) + 1 }));
              setStudySection("cells"); openWorkbenchTab("Study"); }}>Build cell table in Study &amp; batch</button>
        )}
        {selectedResult && isLargeResult(selectedResult) && tab === "Info" && api.planDataExport && (
          <ScientificDataExportPanel key={exportDraftStudy} api={api} snapshot={snapshot} result={selectedResult} draftControl={scientificExportDraftControl}
            busy={busy !== null} onSnapshot={adopt}
            onSelectResult={(target) => void navigateExactResult(target)}
            onOpenPopulation={() => openWorkbenchTab("Population")} />
        )}
        {(selectedResult?.care_planaria || selectedResult?.embryo_boundary) && tab === "Info" && (
          <IntensityResultControls key={selectedResult.revision_hash} result={selectedResult} field={displayedResultView?.intensityField ?? "image"}
            index={displayedResultView?.index ?? 0}
            onChange={(field, index) => showIntensityPlane(selectedResult, field, index)}/>
        )}
        {source && tab === "Info" && !isLargeResult(selectedResult) && (
          <Info key={exportDraftStudy}
            section={resultSection} onSectionChange={setResultSection}
            scientificExportDraftControl={scientificExportDraftControl}
            onCompareIntensity={() => {
              if (!selectedResult) return;
              setIntensitySeed((old) => ({ study: exportDraftStudy, result: selectedResult, serial: (old?.serial ?? 0) + 1 })); setStudySection("intensity"); openWorkbenchTab("Study");
            }}
            onCompareCells={() => {
              if (!selectedResult) return;
              setCellSeed((old) => ({ study: exportDraftStudy, result: selectedResult, serial: (old?.serial ?? 0) + 1 })); setStudySection("cells"); openWorkbenchTab("Study");
            }}
            source={source}
            snapshot={snapshot}
            api={api}
            result={
              snapshot.results.find((item) => item.id === resultId) ?? null
            }
            rows={rows}
            selectedRow={selectedRow}
            onSelectRow={(index) => void selectObject(index)}
            onSave={save}
            report={report}
            busy={busy !== null}
            onSnapshot={adopt}
            onSelectResult={(target) => void navigateExactResult(target, undefined, resultSection)}
            onOpenPopulation={() => openWorkbenchTab("Population")}
            boundAgreement={resolvedAgreementContext?.agreement ?? null}
            activeDifference={resolvedAgreementContext ? agreementContext?.activeDifference ?? null : null}
            showingParentRole={resolvedAgreementContext?.role ?? null}
            onLocateDifference={locateAgreementDifference}
            onReturnToAgreement={returnToAgreement}
          />
        )}
      </aside>
      </div>
      <footer className="workbench-status">
        <button className={`workbench-jobs__trigger ${jobsOpen ? "active" : ""}`} title="View running and completed jobs" onClick={() => setJobsOpen((open) => !open)}><Activity size={14} aria-hidden="true" /> Jobs{localJobCount + remoteJobCount > 0 ? <span className="workbench-jobs__badge">{localJobCount + remoteJobCount}</span> : null}</button>
        <span role="status">{documentSwitching ? "Updating workspace…" : busy ? `Working: ${busy}` : remoteJobCount ? `${remoteJobCount} remote ${remoteJobCount === 1 ? "job" : "jobs"}` : "Local"}</span>
        {source && dimensions && <span className="workbench-status-grid" title="Source image dimensions">
          {dimensions.x.toLocaleString()} × {dimensions.y.toLocaleString()} px
          {dimensions.z > 1 && <span> Z {shownSelection.z + 1}/{dimensions.z}</span>}
          {dimensions.t > 1 && <span> T {shownSelection.t + 1}/{dimensions.t}</span>}
        </span>}
        <AgentSessionIndicator
          key={exportDraftStudy}
          api={api}
          snapshot={snapshot}
          openRequest={workspaceOpenRequest + agentWorkspace.openRequest}
          onConfigureAccess={() => { void openWorkbenchTab("Agent"); }}
          onOpenCellposeSetup={() => openModelLibrary("cellpose-sam-v2", "details")}
          {...(nativeAgentApi ? { detached: agentWorkspace.detached, onFocusDetached: agentWorkspace.focus,
            onDetach: agentWorkspace.open, presentation: agentWorkspace.presentation,
            onPresentationChange: agentWorkspace.changePresentation, commandBusy: Boolean(agentWorkspace.state?.pendingCommands),
            currentTargets: agentCurrentTargets,
            onOpenWorkflow: (target: ResearchAgentTargetReference) => {
              const scope = exportDraftStudy;
              void navigateAgentWorkspace({ requestId: crypto.randomUUID(), intent: "open-workflow", target },
                () => currentStudyScope.current === scope && !documentSwitch.current)
                .catch(caught => { if (currentStudyScope.current === scope) setError(message(caught, "The recorded workflow is unavailable.")); });
            } } : {})}
          refreshError={agentRefreshError}
          followAgent={followAgent}
          expandActivityDetails={preferences.agent.expandActivityDetails}
          onFollowAgentChange={setFollowAgent}
          onSnapshot={(next) => {
            if (!documentSwitch.current && currentStudyScope.current === exportDraftStudy &&
              next.project.project_id === snapshot.project.project_id) setSnapshot(next);
          }}
          onError={(value) => { if (!documentSwitch.current && currentStudyScope.current === exportDraftStudy) setError(value); }}
          inspectablePreviewJobIds={inspectableAgentPreviewIds}
          onInspectPreview={(target, approvalId) => void inspectAgentPreview(target, approvalId)}
          onOpenSource={openAgentSource}
          onReviewResult={(target) => {
            if (!resultNavigationReady || documentSwitch.current) {
              setError("Finish the current edit or operation before reviewing an agent result."); return;
            }
            try {
              const exact = agentResultTarget(snapshot, target);
              setSharedPreview(null);
              void navigateExactResult(exact, exportDraftStudy, "review").then(() => openWorkbenchTab("Info"));
            }
            catch (caught) { setError(message(caught, "The recorded agent result is unavailable.")); }
          }}
          onOpenResult={(target) => {
            if (!resultNavigationReady || documentSwitch.current) {
              setError("Finish the current edit or operation before opening an agent result."); return;
            }
            try {
              const exact = agentResultTarget(snapshot, target);
              setSharedPreview(null);
              if (exact.kind === "annotation-agreement") {
                void navigateExactResult(exact, exportDraftStudy, "review").then(() => openWorkbenchTab("Info"));
              } else {
                setTab("Display");
                void navigateExactResult(exact, exportDraftStudy);
              }
            }
            catch (caught) { setError(message(caught, "The recorded agent result is unavailable.")); }
          }}
          onOpenJob={(target) => {
            if (!snapshot.jobs.some((job) => job.id === target.id)) {
              setError("The recorded agent job is no longer available in this study."); return;
            }
            setJobsOpen(true);
          }}
        />
        {presenting && <SystemUsageIndicator />}
      </footer>
      {jobsOpen && <section className="workbench-jobs" aria-label="Job center">
        <header className="workbench-jobs__header">
          <h2>Job Center</h2>
          <button className="workbench-jobs__close" aria-label="Close Job Center" onClick={() => setJobsOpen(false)}><X size={16} aria-hidden="true" /></button>
        </header>
        <div className="workbench-jobs__content">
          <ResearchComputeJobs compute={compute} onResult={async (receipt, sourceIds) => {
            const current = studyNavigationContext();
            const target = resolveReturnedResult(current.snapshot, receipt, sourceIds);
            if (target.source_id !== sourceId && (!resultNavigationReady || sharedPreview)) {
              throw new Error("Finish the current edit or operation before opening a result from another image.");
            }
            await inspectStudyResult(target);
          }} onError={setError} />
          {!snapshot.jobs.length ? (compute.runs.length || compute.starting ? null : <p className="workbench-jobs__empty">Completed and running jobs appear here.</p>) : (
            <ul className="workbench-jobs__list">
              {[...snapshot.jobs].sort((a, b) => b.updated_at.localeCompare(a.updated_at) || a.id.localeCompare(b.id)).map((job) => {
                const isActive = ["running", "queued"].includes(job.state);
                const tone = job.state === "running" ? "processing" : job.state === "queued" ? "neutral" : job.state === "succeeded" ? "success" : job.state === "failed" || job.state === "interrupted" ? "danger" : "neutral";
                const stateLabel = job.state === "running" ? "Running" : job.state === "queued" ? "Queued" : job.state === "succeeded" ? "Completed" : job.state === "failed" ? "Failed" : job.state === "cancelled" ? "Cancelled" : "Interrupted";
                const operationLabel = job.operation === "run_recipe" ? "Analysis" : job.operation === "classical_run" ? "Classical segmentation" : job.operation === "cellpose_run" ? "Cellpose segmentation" : job.operation.replace(/_/g, " ");
                const progress = job.progress === null || job.progress === undefined ? null : Math.max(0, Math.min(1, job.progress));
                const percentage = progress === null ? null : Math.round(progress * 100);
                const timestamp = new Date(job.updated_at);
                const timeLabel = Number.isFinite(timestamp.valueOf()) ? new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" }).format(timestamp) : "";
                return <li key={job.id} className={`workbench-jobs__row tone-${tone}`}>
                  <span className="workbench-jobs__icon">
                    {job.state === "running" ? <LoaderCircle size={14} className="workbench-jobs__spinner" aria-hidden="true" /> : job.state === "queued" ? <Clock3 size={14} aria-hidden="true" /> : job.state === "succeeded" ? <CheckCircle2 size={14} aria-hidden="true" /> : job.state === "failed" || job.state === "interrupted" ? <XCircle size={14} aria-hidden="true" /> : <Ban size={14} aria-hidden="true" />}
                  </span>
                  <div className="workbench-jobs__body">
                    <div className="workbench-jobs__heading"><strong>{operationLabel}</strong><span className={`workbench-jobs__state tone-${tone}`}>{stateLabel}</span></div>
                    {job.error ? <p className="workbench-jobs__error">{job.error}</p> : null}
                    <div className="workbench-jobs__meta">
                      <span><Laptop size={11} aria-hidden="true" />Local</span>
                      {timeLabel ? <time dateTime={job.updated_at}>{timeLabel}</time> : null}
                      {job.cancel_requested && isActive ? <span className="workbench-jobs__cancelling">Cancelling</span> : null}
                    </div>
                    {isActive ? <div className="workbench-jobs__progress">
                      <span className={`workbench-jobs__bar ${progress === null || progress === 0 ? "is-indeterminate" : ""}`} role="progressbar" aria-label={percentage === null ? "Progress unavailable" : `${percentage} percent`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percentage ?? undefined}><span style={progress !== null && progress > 0 ? { transform: `scaleX(${progress})` } as React.CSSProperties : undefined} /></span>
                      {percentage !== null && percentage > 0 ? <span className="workbench-jobs__percent">{percentage}%</span> : null}
                    </div> : null}
                  </div>
                  {isActive && !job.cancel_requested ? <div className="workbench-jobs__actions">
                    <button className="workbench-jobs__cancel" onClick={() => void report(() => api.cancelJob(job.id), "Could not cancel this job.")}><X size={13} aria-hidden="true" />Cancel</button>
                  </div> : null}
                </li>;
              })}
            </ul>
          )}
        </div>
      </section>}
      {training?.scope === exportDraftStudy && (
        <Suspense fallback={<span role="status">Opening cell models…</span>}>
          <TrainingWorkspace key={exportDraftStudy} api={api} snapshot={snapshot} profiles={compute.profiles}
            entry={training.entry} source={sourcePlaneReady ? source : null} selection={shownSelection} rgb={isRgb}
            onClose={() => setTraining({ scope: exportDraftStudy, entry: null })}
            onActivity={message => {
              if (currentStudyScope.current !== exportDraftStudy) return;
              setTrainingActivity(message);
              setBusy(message);
            }}
            onOriginal={() => openModelLibrary("cellpose-sam", "details")}
            onSetup={onOpenCompute ?? (() => { void openWorkbenchTab("Remote"); })}
            onInspect={item => { void report(() => inspectStudyResult(item), "Could not open this result revision."); }}
            onAnalyze={() => { void openWorkbenchTab("Analyze"); }}
            onLabels={() => { void openWorkbenchTab("Analyze"); setLabelDestination("labels-import"); }}
            onResult={async result => {
              if (currentStudyScope.current !== exportDraftStudy) return;
              await loadResult(result.id, result);
              if (currentStudyScope.current === exportDraftStudy) await api.getSnapshot().then(adopt);
            }} />
        </Suspense>
      )}
      {modelLibraryState !== null && (
        <ModelLibraryDialog
          api={api} transfer={zooTransfer}
          onOpenInStudy={source && snapshot ? openLibraryPackage : undefined}
          studyBlocked={localModelImporting || (!!source && labelSelectionLocked) || !!nucleiInstallOp.current}
          onTrain={trainingLocked ? undefined : () => openTraining("My models")}
          onClose={closeModelLibrary}
          initialModelId={modelLibraryState.initialModelId}
          initialView={modelLibraryState.initialView}
          reducedMotion={preferences.motion === "reduced"}
          onOpenLink={
            api.openModelLibraryLink
              ? (linkId) => api.openModelLibraryLink!(linkId)
              : undefined
          }
          nucleiInstall={nucleiInstallController}
          getWorkbenchRouteUnavailableReason={zooRouteUnavailable}
          onSelectWorkbenchRoute={handleSelectModelLibraryRoute}
        />
      )}
      </ReactActivity>
    </main>
      {provisionalVolume}
    </>
  );
}

type NumericFormProps = { numberKey: string; onNumberValidity: (valid: boolean) => void; configurationValid: boolean };
function Analyze({
  recipe,
  channelCount,
  channelNames,
  selection,
  onSegmentationChannel,
  setRecipe,
  onRun,
  busy,
  inputUnavailable,
  numberKey, onNumberValidity, configurationValid,
  rows,
  selected,
  onSelect,
  isRgb,
  rgbIntensity,
  measureLabel,
  stainAreaUnit,
  onHistologyPreview,
  onHistologyRun,
  snapshotRecipes,
  onRestoreRecipe,
  activeResult,
  onOpenPopulation,
  onOpenReviewExport,
}: NumericFormProps & {
  recipe: typeof DEFAULT_RECIPE;
  channelCount: number;
  channelNames?: string[];
  selection: ResearchSelection;
  onSegmentationChannel: (channel: number) => void;
  setRecipe: React.Dispatch<React.SetStateAction<typeof DEFAULT_RECIPE>>;
  onRun: () => void;
  busy: boolean;
  inputUnavailable: boolean;
  rows: Array<Record<string, unknown>>;
  selected: number | null;
  onSelect: (row: number) => void;
  isRgb: boolean;
  rgbIntensity: boolean;
  measureLabel: string;
  stainAreaUnit: string;
  onHistologyPreview: (
    basis: "H&E" | "H-DAB",
    component: number,
    recipe: typeof DEFAULT_RECIPE,
  ) => void;
  onHistologyRun: (
    basis: "H&E" | "H-DAB",
    component: number,
    recipe: typeof DEFAULT_RECIPE,
  ) => void;
  snapshotRecipes?: ResearchSnapshot["recipes"];
  onRestoreRecipe?: (item: unknown) => void;
  activeResult?: ResearchResult | null;
  onOpenPopulation?: () => void;
  onOpenReviewExport?: () => void;
}) {
  const numbers = useNumericValidity(onNumberValidity);
  const [basis, setBasis] = useState<"H&E" | "H-DAB">("H&E");
  const [component, setComponent] = useState(0);
  const [stainRuleEnabled, setStainRuleEnabled] = useState(false);
  const [stainRuleName, setStainRuleName] = useState("");
  const [stainRuleChannel, setStainRuleChannel] = useState<0 | 1>(0);
  const [stainRuleStatistic, setStainRuleStatistic] = useState<
    "mean" | "sum" | "max"
  >("mean");
  const [stainRuleThreshold, setStainRuleThreshold] = useState("0");
  const [stainRuleControl, setStainRuleControl] = useState("");
  const [histologySegmentation, setHistologySegmentation] = useState<{
    method: string;
    threshold: number;
    polarity: string;
    min_size: number;
    exclude_border: boolean;
    split_height?: number;
  }>({
    method: "components",
    threshold: 0.15,
    polarity: "bright",
    min_size: 10,
    exclude_border: false,
  });
  const segmentation = recipe.segmentation as Record<string, unknown>;
  const stainNames = basis === "H&E"
    ? (["hematoxylin-basis", "eosin-basis"] as const)
    : (["hematoxylin-basis", "DAB-basis"] as const);
  const stainRuleValid =
    stainRuleName.trim().length > 0 &&
    stainRuleName.length <= 128 &&
    stainRuleControl.trim().length > 0 &&
    stainRuleControl.length <= 2000 &&
    stainRuleThreshold.trim().length > 0 &&
    Number.isFinite(Number(stainRuleThreshold));
  const histologyRecipe: ResearchRecipe = {
    ...recipe,
    segmentation: histologySegmentation,
    gates:
      stainRuleEnabled && stainRuleValid
        ? [{
            name: stainRuleName.trim(),
            channel: stainNames[stainRuleChannel],
            statistic: stainRuleStatistic,
            threshold: Number(stainRuleThreshold),
            control: stainRuleControl.trim(),
          }]
        : [],
  };
  const patch = (value: Record<string, unknown>) =>
    setRecipe((old) => ({
      ...old,
      segmentation: { ...old.segmentation, ...value },
    }));
  return (
    <div className="research-panel">
      <h2>Objects & measurements</h2>
      {snapshotRecipes && snapshotRecipes.length > 0 && (
        <label className="research-recipe-preset-picker">
          Saved study recipe
          <select
            aria-label="Load saved recipe"
            disabled={busy}
            defaultValue=""
            onChange={(e) => {
              const selectedIdx = Number(e.target.value);
              if (!Number.isNaN(selectedIdx) && snapshotRecipes[selectedIdx]) {
                onRestoreRecipe?.(snapshotRecipes[selectedIdx]);
                e.target.value = "";
              }
            }}
          >
            <option value="" disabled>Select saved recipe…</option>
            {snapshotRecipes.map((item, idx) => {
              const name =
                typeof item === "object" &&
                item !== null &&
                typeof (item as { data?: { name?: unknown } }).data?.name === "string"
                  ? (item as { data: { name: string } }).data.name
                  : `Recipe ${idx + 1}`;
              return (
                <option key={idx} value={idx}>
                  {name}
                </option>
              );
            })}
          </select>
        </label>
      )}
      {rgbIntensity && <div className="research-property-grid"><label>Intensity input<select aria-label="RGB analysis input" value={recipe.input_transform ?? ""} onChange={(event) => {
        const { input_transform: _conversion, ...scalar } = recipe;
        setRecipe(event.target.value === "rgb_intensity" ? { ...scalar, input_transform: "rgb_intensity", measurement_channels: [], gates: [],
          segmentation: { ...recipe.segmentation, threshold: 0.5 } } : { ...scalar, measurement_channels: [0] });
      }}><option value="">Choose an explicit conversion…</option><option value="rgb_intensity">Weighted RGB intensity</option></select>
      <small>Derived intensity, 0–1</small></label></div>}
      {isRgb && (
        <>
          <h3>Stain separation</h3>
          <label>
            Stain basis{" "}
            <select
              aria-label="Stain basis"
              value={basis}
              onChange={(event) =>
                setBasis(event.target.value as "H&E" | "H-DAB")
              }
            >
              <option value="H&E">H&amp;E</option>
              <option value="H-DAB">H-DAB</option>
            </select>
          </label>
          <label>
            Stain component{" "}
            <select
              aria-label="Stain component"
              value={component}
              onChange={(event) => setComponent(Number(event.target.value))}
            >
              <option value={0}>Hematoxylin basis</option>
              <option value={1}>
                {basis === "H&E" ? "Eosin basis" : "DAB basis"}
              </option>
            </select>
          </label>
          <label>
            Stain-coordinate threshold
            <ValidatedNumberInput key={`${numberKey}:Stain-coordinate threshold`} label="Stain-coordinate threshold" value={histologySegmentation.threshold}
                  commitOnChange onValidity={(valid) => numbers.setValidity("Stain-coordinate threshold", valid)}
                  onValue={(value) => { setHistologySegmentation((old) => ({ ...old, threshold: value })); return true; }} />
          </label>
          <label>
            Stain minimum object area ({stainAreaUnit})
            <ValidatedNumberInput key={`${numberKey}:Stain minimum object size`} label="Stain minimum object size" value={histologySegmentation.min_size} minimum={0} maximum={1e20}
                  commitOnChange onValidity={(valid) => numbers.setValidity("Stain minimum object size", valid)}
                  onValue={(value) => { setHistologySegmentation((old) => ({ ...old, min_size: value })); return true; }} />
          </label>
          <label>
            Stain segmentation method
            <select
              aria-label="Stain segmentation method"
              value={histologySegmentation.method}
              onChange={(event) =>
                setHistologySegmentation((old) => ({
                  ...old,
                  method: event.target.value,
                }))
              }
            >
              <option value="components">Components</option>
              <option value="watershed">Watershed</option>
            </select>
          </label>
          {histologySegmentation.method === "watershed" && (
            <label>
              Stain watershed split height
              <ValidatedNumberInput key={`${numberKey}:Stain watershed split height`} label="Stain watershed split height" value={histologySegmentation.split_height ?? 1} minimum={1e-9} maximum={1e9}
                  commitOnChange onValidity={(valid) => numbers.setValidity("Stain watershed split height", valid)}
                  onValue={(value) => { setHistologySegmentation((old) => ({ ...old, split_height: value })); return true; }} />
            </label>
          )}
          <fieldset>
            <legend>Stain measurement rule</legend>
            <label className="research-check">
              <input
                aria-label="Enable stain measurement rule"
                type="checkbox"
                checked={stainRuleEnabled}
                onChange={(event) => setStainRuleEnabled(event.target.checked)}
              />
              Classify objects by stain threshold
            </label>
            {stainRuleEnabled && (
              <>
                <label>
                  Rule name
                  <input
                    aria-label="Stain rule name"
                    maxLength={128}
                    value={stainRuleName}
                    onChange={(event) => setStainRuleName(event.target.value)}
                  />
                </label>
                <label>
                  Derived stain coordinate
                  <select
                    aria-label="Stain rule channel"
                    value={stainRuleChannel}
                    onChange={(event) =>
                      setStainRuleChannel(Number(event.target.value) as 0 | 1)
                    }
                  >
                    <option value={0}>Hematoxylin basis</option>
                    <option value={1}>
                      {basis === "H&E" ? "Eosin basis" : "DAB basis"}
                    </option>
                  </select>
                </label>
                <label>
                  Statistic
                  <select
                    aria-label="Stain rule statistic"
                    value={stainRuleStatistic}
                    onChange={(event) =>
                      setStainRuleStatistic(
                        event.target.value as "mean" | "sum" | "max",
                      )
                    }
                  >
                    <option value="mean">Mean</option>
                    <option value="sum">Sum</option>
                    <option value="max">Maximum</option>
                  </select>
                </label>
                <label>
                  Threshold
                  <input
                    aria-label="Stain rule threshold"
                    type="number"
                    step="any"
                    value={stainRuleThreshold}
                    onChange={(event) => setStainRuleThreshold(event.target.value)}
                  />
                </label>
                <label>
                  Control or evidence
                  <textarea
                    aria-label="Stain rule control or evidence"
                    maxLength={2000}
                    value={stainRuleControl}
                    onChange={(event) => setStainRuleControl(event.target.value)}
                  />
                </label>
                <small>{stainRuleStatistic === "max" ? "Maximum" : stainRuleStatistic === "mean" ? "Mean" : "Sum"} stain coordinate &gt; threshold</small>
              </>
            )}
          </fieldset>
          <div className="research-actions">
            <button
              disabled={busy || inputUnavailable || !numbers.valid || !configurationValid || (stainRuleEnabled && !stainRuleValid)}
              onClick={() =>
                onHistologyPreview(basis, component, histologyRecipe)
              }
            >
              Preview declared stain
            </button>
            <button
              className="research-primary"
              disabled={busy || inputUnavailable || !numbers.valid || !configurationValid || (stainRuleEnabled && !stainRuleValid)}
              onClick={() => onHistologyRun(basis, component, histologyRecipe)}
            >
              Run declared stain
            </button>
          </div>
        </>
      )}
      {!isRgb && (
        <>
          <div className="research-property-grid">
            {!rgbIntensity && <SegmentationInputControl channelCount={channelCount} channelNames={channelNames}
              selection={selection} disabled={busy || inputUnavailable} onChange={onSegmentationChannel} />}
            <label>
              Threshold
              <ValidatedNumberInput key={`${numberKey}:Threshold`} label="Threshold" value={Number(segmentation.threshold)}
                    commitOnChange onValidity={(valid) => numbers.setValidity("Threshold", valid)}
                    onValue={(value) => { patch({ threshold: value }); return true; }} />
            </label>
            <label>
              Method
              <select
                aria-label="Segmentation method"
                value={String(segmentation.method)}
                onChange={(event) => patch({ method: event.target.value })}
              >
                <option value="components">Components</option>
                <option value="watershed">Watershed</option>
              </select>
            </label>
            {segmentation.method === "watershed" && (
              <label>
                Watershed split height
                <ValidatedNumberInput key={`${numberKey}:Watershed split height`} label="Watershed split height" value={Number(segmentation.split_height ?? 1)} minimum={1e-9} maximum={1e9}
                    commitOnChange onValidity={(valid) => numbers.setValidity("Watershed split height", valid)}
                    onValue={(value) => { patch({ split_height: value }); return true; }} />
              </label>
            )}
            <label>Foreground<select aria-label="Object foreground" value={String(segmentation.polarity ?? "bright")} onChange={(event) => patch({ polarity: event.target.value })}>
              <option value="bright">Above threshold</option><option value="dark">Below threshold</option>
            </select></label>
            <label>Minimum object {measureLabel}<ValidatedNumberInput key={`${numberKey}:Minimum object measure`} label="Minimum object measure" value={Number(segmentation.min_size ?? 0)} minimum={0} maximum={1e20}
                  commitOnChange onValidity={(valid) => numbers.setValidity("Minimum object measure", valid)}
                  onValue={(value) => { patch({ min_size: value }); return true; }} /></label>
            <label className="research-check" title="Exclude objects touching the declared analysis region boundary"><input type="checkbox" checked={Boolean(segmentation.exclude_border)} onChange={(event) => patch({ exclude_border: event.target.checked })} /> Exclude border objects</label>
            {!rgbIntensity && <label>
              Raw measurement channel
              <select
                aria-label="Measurement channel"
                value={recipe.measurement_channels[0]}
                onChange={(event) =>
                  setRecipe((old) => ({
                    ...old,
                    measurement_channels: [Number(event.target.value)],
                  }))
                }
              >
                {Array.from({ length: channelCount }, (_, index) => (
                  <option key={index} value={index}>
                    {index + 1}: {channelNames?.[index]?.trim() || `Channel ${index + 1}`}
                  </option>
                ))}
              </select>
            </label>}
          </div>
          <button className="research-primary" disabled={busy || inputUnavailable || !numbers.valid || !configurationValid || (rgbIntensity && recipe.input_transform !== "rgb_intensity")} onClick={onRun}>
            <Play /> {busy ? "Running…" : "Run recipe"}
          </button>
        </>
      )}
      {activeResult && (
        <div className="research-result-workflow-bar" role="group" aria-label="Selected result workflow">
          <div className="research-result-workflow-summary">
            <strong>{resultTitle(activeResult)}</strong>
            <span>{resultSummary(activeResult)}, {reviewLabel(activeResult.review)}, rev {activeResult.revision_hash.slice(0, 8)}</span>
          </div>
          <div className="research-actions">
            {!isContinuousVolume(activeResult) && onOpenPopulation && <button type="button" onClick={onOpenPopulation}>Statistics &amp; objects</button>}
            {onOpenReviewExport && <button type="button" onClick={onOpenReviewExport}>Review &amp; export</button>}
          </div>
        </div>
      )}
      {!isContinuousVolume(activeResult) && <ResultTable rows={rows} selected={selected} onSelect={onSelect} />}
    </div>
  );
}
function ModelPanel({
  api,
  source,
  level,
  onOpenMethods,
  models,
  nucleiInstall,
  importing,
  setImporting,
  afterImport,
  report,
  modelId,
  onSelectModel,
  mapping,
  setMapping,
  channelCount,
  scale,
  setScale,
  scaleY,
  setScaleY,
  scaleX,
  setScaleX,
  scaleUnit,
  setScaleUnit,
  declaration,
  setDeclaration,
  probabilityChannel,
  setProbabilityChannel,
  threshold,
  setThreshold,
  method,
  setMethod,
  minSize,
  setMinSize,
  splitHeight,
  setSplitHeight,
  measurementChannels,
  setMeasurementChannels,
  workingBytes,
  setWorkingBytes,
  pending,
  onPreview,
  onAdopt,
  busy,
  onOpenModelLibrary,
  numberKey, onNumberValidity, configurationValid,
}: NumericFormProps & {
  api: ResearchDesktopApi;
  onOpenMethods: () => void;
  onOpenModelLibrary?: () => void;
  models: ModelRecord[];
  nucleiInstall: NucleiModelInstallController;
  importing: boolean;
  setImporting: (value: boolean) => void;
  afterImport: (outcome: unknown) => Promise<void>;
  report: <T>(work: () => Promise<T>, fallback: string) => Promise<T | undefined>;
  modelId: string;
  onSelectModel: (v: string) => void;
  mapping: Array<{
    model_input_index: number;
    model_channel: string;
    source_channel: number;
  }>;
  setMapping: React.Dispatch<
    React.SetStateAction<
      Array<{
        model_input_index: number;
        model_channel: string;
        source_channel: number;
      }>
    >
  >;
  channelCount: number;
  source: ResearchSource;
  level: number;
  scale: "source" | "override";
  setScale: (v: "source" | "override") => void;
  scaleY: number;
  setScaleY: (v: number) => void;
  scaleX: number;
  setScaleX: (v: number) => void;
  scaleUnit: string;
  setScaleUnit: (v: string) => void;
  declaration: string;
  setDeclaration: (v: string) => void;
  probabilityChannel: number;
  setProbabilityChannel: (v: number) => void;
  threshold: number;
  setThreshold: (v: number) => void;
  method: "components" | "watershed";
  setMethod: (v: "components" | "watershed") => void;
  minSize: number;
  setMinSize: (v: number) => void;
  splitHeight: number;
  setSplitHeight: (v: number) => void;
  measurementChannels: number[];
  setMeasurementChannels: (v: number[]) => void;
  workingBytes: number;
  setWorkingBytes: (v: number) => void;
  pending: PendingModelPreview | null;
  onPreview: () => void;
  onAdopt: () => void;
  busy: boolean;
}) {
  const numbers = useNumericValidity(onNumberValidity);
  const nucleiInstallActive =
    nucleiInstall.state.phase === "installing" ||
    nucleiInstall.state.phase === "cancelling";
  const selected = models.find((item) => item.model_id === modelId);
  const recoverable = (selected?.availability as Record<string, unknown> | undefined)?.state === "reimport-required";
  const bindings = modelBindings(selected);
  const allowOverride = !bindings.scale || modelOverrideUnits.some(unit => unit === bindings.scale?.unit);
  const sourceScale = sourceModelScale(source, level);
  const scaleIssue = scale === "source"
    ? modelScaleIssue(bindings.scale, sourceScale)
    : modelScaleIssue(bindings.scale, { y: scaleY, x: scaleX, unit: scaleUnit }, declaration);
  const sourceChannels = Math.min(channelCount, 256);
  const available = (c: number) => Number.isInteger(c) && c >= 0 && c < sourceChannels;
  const channelName = (c: number) => {
    const name = source.metadata.channel_names?.[c];
    return name ? `${c + 1} · ${name}` : `Channel ${c + 1}`;
  };
  const rgb = (source.metadata.dimensions?.s ?? 1) > 1 ||
    ["RGB", "RGBA"].includes(source.metadata.sample_semantics ?? "");
  const mapped = mapping.length === bindings.mapping.length && mapping.every((item, i) =>
    item.model_input_index === i && item.model_channel === bindings.mapping[i].model_channel &&
    available(item.source_channel));
  const inputIssue = rgb ? "Choose a scalar image. RGB components cannot serve as model channels."
    : !mapped ? "Choose an available source channel for each input." : null;
  const outputIssue = bindings.outputs.length && !bindings.outputs.some(c => c.source_index === probabilityChannel)
    ? "Choose a probability channel from this model." : null;
  const measurementIssue = measurementChannels.length < 1 || measurementChannels.length > 32 ||
    !measurementChannels.every(available) ? "Select 1–32 measurement channels available in this image." : null;
  const blocked = busy || !numbers.valid || !configurationValid ||
    Boolean(bindings.issue || inputIssue || scaleIssue || outputIssue || measurementIssue);
  const nucleiControl = <NucleiModelInstallControl
    surface="model-panel" install={nucleiInstall} selectedModelId={modelId} onSelectInstalled={onSelectModel}
  />;
  const configuringOtherPackage = selected && modelId !== nucleiInstall.installedModelId && !nucleiInstallActive;
  const importPackage = async (recover = false) => {
    if (!api.importModel || importing || nucleiInstallActive) return;
    setImporting(true);
    try {
      await report(async () => {
        const outcome = await api.importModel!(workingBytes, recover ? modelId : undefined);
        if (outcome != null) await afterImport(outcome);
      }, "Could not import the selected model package.");
    } finally { setImporting(false); }
  };
  const requirements = <details className="model-package-requirements"><summary>Package requirements</summary>
    <p>For local import, supply the model files and reference tensors together.</p>
    <p>Choose a directory with a loci-model.json or BioImage.IO 0.5 rdf.yaml description, ONNX weights and hashed .npy reference tensors. The supported profile uses one static float32 input and output, BCYX axes, batch size one and a 2D probability output on the input grid.</p>
    <p>Channels, physical scale and units must be declared. Loci checks the package against its supported CPU runtime and reference tensors before import. This check does not establish biological accuracy or usage rights.</p>
  </details>;
  const resources = <details className="research-model-resources"><summary>Resources, {workingBytes / 1024 ** 3 < 1 ? "512 MiB" : `${workingBytes / 1024 ** 3} GiB`} working memory</summary>
      <label>
        Working memory{" "}
        <select
          aria-label="Model working memory"
          value={workingBytes}
          onChange={(e) => setWorkingBytes(Number(e.target.value))}
        >
          {WORKING_BYTES.map((bytes) => (
            <option key={bytes} value={bytes}>
              {bytes / 1024 ** 3 < 1
                ? "512 MiB"
                : String(bytes / 1024 ** 3) + " GiB"}
            </option>
          ))}
        </select>
      </label>
          </details>;
  if (!models.length) return <section className="research-panel research-prerequisite">
    <h2>No model packages in this study.</h2>
    <p>{nucleiInstall.supported ? "Install the nuclei model or import a compatible local ONNX package." : "Import a compatible local ONNX package to use this tool."}</p>
    <div className="research-actions">
      {api.importModel && <button className="research-primary" disabled={busy || importing || nucleiInstallActive} onClick={() => void importPackage()}>Import model package…</button>}
      <button onClick={onOpenMethods}>Open Segment &amp; measure</button>
      {onOpenModelLibrary && <button type="button" onClick={onOpenModelLibrary}>Browse Model Zoo…</button>}
    </div>
    {nucleiControl}
    {resources}{requirements}
  </section>;
  return (
    <div className="research-panel">
      <h2>Use a model</h2>
      <div className="research-actions">
        {api.importModel && (
          <button
            disabled={busy || importing || nucleiInstallActive}
            onClick={() => void importPackage()}
          >
            Import model package…
          </button>
        )}
        {onOpenModelLibrary && (
          <button type="button" onClick={onOpenModelLibrary}>
            Browse Model Zoo…
          </button>
        )}
      </div>
      {!configuringOtherPackage && nucleiControl}
      {recoverable && <section className="research-prerequisite"><p>This model’s files are unavailable. Re-import the same package to restore it.</p>
        {api.importModel && <button disabled={busy || importing || nucleiInstallActive} onClick={() => void importPackage(true)}>Re-import model package…</button>}</section>}
      <label>
        Package{" "}
        <select
          aria-label="Model package"
          value={modelId}
          onChange={(event) => onSelectModel(event.target.value)}
        >
          <option value="">Select a package…</option>
          {models.map((item) => (
            <option key={String(item.model_id)} value={String(item.model_id)}>
              {String(
                (item.package as Record<string, unknown> | undefined)?.id ??
                  item.model_id,
              )}, {" "}
              {String(
                (item.package as Record<string, unknown> | undefined)
                  ?.version ?? "",
              )}
            </option>
          ))}
        </select>
      </label>
      {!selected && <p>Choose a model package to configure its channels and scale.</p>}
      {selected && (
        <div className="research-model-records">
          <p>{recoverable ? "Re-import this package to run it." : bindings.qualified === true
            ? "Reference check passed." : "Reference check unavailable."}</p>
          <dl className="research-kv">
            {bindings.input.description && <div><dt>Input tile</dt><dd>{bindings.input.description}</dd></div>}
            {bindings.output.description && <div><dt>Output tile</dt><dd>{bindings.output.description}</dd></div>}
            <div><dt>Scientific validation</dt><dd>{String((selected.scientific_validation as Record<string, unknown> | undefined)?.status ?? "Unspecified")}</dd></div>
            <div><dt>Usage rights</dt><dd>Review required</dd></div>
          </dl>
          <details className="research-technical-record">
            <summary>Technical record</summary>
            <dl className="research-kv">
              <div><dt>Compatibility</dt><dd>{String(selected.technical_compatibility)}</dd></div>
              <div><dt>Reference check</dt><dd>{JSON.stringify(selected.reference_qualification)}</dd></div>
              <div><dt>Scientific validation</dt><dd>{JSON.stringify(selected.scientific_validation)}</dd></div>
              <div><dt>Usage rights</dt><dd>{JSON.stringify(selected.usage_rights)}</dd></div>
            </dl>
          </details>
        </div>
      )}
      {selected && !recoverable && bindings.issue && <p role="alert">{bindings.issue}</p>}
      {selected && !recoverable && !bindings.issue && (
        <>
          <h3>Source channels &amp; scale</h3>
          {inputIssue && <p role="status">{inputIssue}</p>}
          {mapping.map((item, index) => (
            <label key={item.model_input_index}>
              Model input {item.model_input_index + 1}: {item.model_channel}
              <select
                aria-label={
                  "Model input " + (item.model_input_index + 1) + " source channel"
                }
                value={available(item.source_channel) ? item.source_channel : ""}
                disabled={rgb}
                aria-invalid={!available(item.source_channel)}
                onChange={(event) =>
                  setMapping((old) =>
                    old.map((value, i) =>
                      i === index
                        ? {
                            ...value,
                            source_channel: Number(event.target.value),
                          }
                        : value,
                    ),
                  )
                }
              >
                {!available(item.source_channel) && <option disabled value="">Channel {item.source_channel + 1} unavailable</option>}
                {Array.from({ length: sourceChannels }, (_, c) => (
                  <option key={c} value={c}>{channelName(c)}</option>
                ))}
              </select>
            </label>
          ))}
          {bindings.scale && <dl className="research-kv">
            <div><dt>Model (Y × X)</dt><dd>{scaleText(bindings.scale)}</dd></div>
            <div><dt>Source (Y × X)</dt><dd>{sourceScale ? scaleText(sourceScale) : "Checked at preview"}</dd></div>
          </dl>}
          <label>
            Scale{" "}
            <select
              aria-label="Model scale mode"
              value={scale}
              onChange={(event) => {
                const mode = event.target.value as "source" | "override";
                if (mode === "override" && bindings.scale) {
                  setScaleY(bindings.scale.y);
                  setScaleX(bindings.scale.x);
                  setScaleUnit(bindings.scale.unit);
                }
                setDeclaration("");
                setScale(mode);
              }}
            >
              <option value="source">Use declared source calibration</option>
              <option value="override" disabled={!allowOverride}>Explicit compatibility override</option>
            </select>
          </label>
          {scale === "override" && (
            <>
              <p>This declaration applies only to model input. Pixels and measurement calibration stay unchanged.</p>
              <label>
                Override Y{" "}
                <ValidatedNumberInput key={`${numberKey}:Override Y scale`} label="Override Y scale" value={scaleY} minimum={Number.MIN_VALUE}
                  commitOnChange onValidity={(valid) => numbers.setValidity("Override Y scale", valid)}
                  onValue={(value) => { setScaleY(value); return true; }} />
              </label>
              <label>
                Override X{" "}
                <ValidatedNumberInput key={`${numberKey}:Override X scale`} label="Override X scale" value={scaleX} minimum={Number.MIN_VALUE}
                  commitOnChange onValidity={(valid) => numbers.setValidity("Override X scale", valid)}
                  onValue={(value) => { setScaleX(value); return true; }} />
              </label>
              <label>
                Override unit{" "}
                <select
                  aria-label="Override scale unit"
                  value={scaleUnit}
                  onChange={(e) => setScaleUnit(e.target.value)}
                >
                  {modelOverrideUnits.map((unit) => (
                    <option key={unit}>{unit}</option>
                  ))}
                </select>
              </label>
              <label>
                Override declaration{" "}
                <input
                  aria-label="Override declaration"
                  value={declaration}
                  maxLength={2048}
                  onChange={(e) => setDeclaration(e.target.value)}
                />
              </label>
            </>
          )}
          {scaleIssue && <p role="status">{scaleIssue}</p>}
          <h3>Create objects</h3>
          {bindings.outputs.length > 0 ? <label>
            Probability output
            <select aria-label="Probability channel" value={outputIssue ? "" : probabilityChannel}
              onChange={(event) => setProbabilityChannel(Number(event.target.value))}>
              {outputIssue && <option disabled value="">Choose an output…</option>}
              {bindings.outputs.map(({ source_index, name }) => (
                <option key={source_index} value={source_index}>{name} (index {source_index})</option>
              ))}
            </select>
          </label> : <label>
            Probability output channel (zero-based){" "}
            <ValidatedNumberInput key={`${numberKey}:Probability channel`} label="Probability channel" value={probabilityChannel} integer minimum={0}
                  commitOnChange onValidity={(valid) => numbers.setValidity("Probability channel", valid)}
                  onValue={(value) => { setProbabilityChannel(value); return true; }} />
          </label>}
          {outputIssue && <p role="status">{outputIssue}</p>}
          <label>
            Threshold{" "}
            <ValidatedNumberInput key={`${numberKey}:Model threshold`} label="Model threshold" value={threshold} minimum={0} maximum={1}
                  commitOnChange onValidity={(valid) => numbers.setValidity("Model threshold", valid)}
                  onValue={(value) => { setThreshold(value); return true; }} />
          </label>
          <label>
            Method{" "}
            <select
              aria-label="Model segmentation method"
              value={method}
              onChange={(e) =>
                setMethod(e.target.value as "components" | "watershed")
              }
            >
              <option value="components">Components</option>
              <option value="watershed">Watershed</option>
            </select>
          </label>
          <label>
            Physical minimum size{" "}
            <ValidatedNumberInput key={`${numberKey}:Physical minimum size`} label="Physical minimum size" value={minSize} minimum={0}
                  commitOnChange onValidity={(valid) => numbers.setValidity("Physical minimum size", valid)}
                  onValue={(value) => { setMinSize(value); return true; }} />
          </label>
          {method === "watershed" && (
            <label>
              Watershed split height{" "}
              <ValidatedNumberInput key={`${numberKey}:Model watershed split height`} label="Model watershed split height" value={splitHeight} minimum={1e-9} maximum={1e9}
                  commitOnChange onValidity={(valid) => numbers.setValidity("Model watershed split height", valid)}
                  onValue={(value) => { setSplitHeight(value); return true; }} />
            </label>
          )}
          <h3>Measurements</h3>
          <label>
            Measurement channels{" "}
            <select
              multiple
              aria-label="Model measurement channels"
              disabled={rgb}
              aria-invalid={Boolean(measurementIssue)}
              value={measurementChannels.map(String)}
              onChange={(event) =>
                setMeasurementChannels(
                  Array.from(event.currentTarget.selectedOptions, (option) =>
                    Number(option.value),
                  ),
                )
              }
            >
              {Array.from({ length: sourceChannels }, (_, c) => (
                <option key={c} value={c}>{channelName(c)}</option>
              ))}
            </select>
          </label>
          {!rgb && (measurementIssue ? <p role="status">{measurementIssue}</p>
            : <p>Preview overlay on {channelName(measurementChannels[0])}, the first measurement channel.</p>)}
          <div className="research-actions">
            <button disabled={blocked} onClick={onPreview}>
              Preview model overlay
            </button>
            <button
              className="research-primary"
              disabled={blocked || !pending}
              onClick={onAdopt}
            >
              Save preview as result
            </button>
          </div>
          {pending && (
            <p data-model-preview-id={pending.id} data-model-preview-sha256={pending.sha256}>
              Preview ready to save as a result.
            </p>
          )}
        </>
      )}
      {resources}
      {requirements}
      {configuringOtherPackage && nucleiControl}
    </div>
  );
}

const RESEARCH_BATCH_JOB_KEY = /^loci-batch:([a-f0-9]{32}):(initial|resume|retry):[a-f0-9]{5,32}$/u;

function researchBatchId(job: ResearchJob): string | null {
  return RESEARCH_BATCH_JOB_KEY.exec(job.request_key)?.[1] ?? null;
}

function researchBatchSourceId(job: ResearchJob): string | null {
  const sourceId = job.request.source_id;
  return typeof sourceId === "string" ? sourceId : null;
}

function latestResearchBatch(jobs: readonly ResearchJob[]): {
  id: string;
  jobs: ResearchJob[];
} | null {
  const groups = new Map<string, ResearchJob[]>();
  for (const job of jobs) {
    const id = researchBatchId(job);
    if (!id) continue;
    const group = groups.get(id) ?? [];
    group.push(job);
    groups.set(id, group);
  }
  const latest = [...groups.entries()].sort((left, right) => {
    const leftCreated = left[1].at(-1)?.created_at ?? "";
    const rightCreated = right[1].at(-1)?.created_at ?? "";
    return rightCreated.localeCompare(leftCreated);
  })[0];
  return latest ? { id: latest[0], jobs: latest[1] } : null;
}

function currentResearchBatchJobs(jobs: readonly ResearchJob[]): ResearchJob[] {
  const byRequest = new Map<string, ResearchJob>();
  for (const job of jobs) byRequest.set(job.request_hash, job);
  return [...byRequest.values()].sort((left, right) =>
    left.created_at.localeCompare(right.created_at) || left.id.localeCompare(right.id));
}

function StudyPanel({
  compute,
  onComputeSetup,
  onRemoteStarted,
  snapshot,
  api,
  source,
  selection,
  recipe,
  setRecipe,
  recipeName,
  setRecipeName,
  selectedSourceIds,
  setSelectedSourceIds,
  previewSourceId,
  setPreviewSourceId,
  batchRows,
  setBatchRows,
  batchFamily,
  cellposeBatchConfiguration,
  adaptiveBatchConfiguration,
  resultIds,
  setResultIds,
  summary,
  setSummary,
  report,
  adopt,
  onLoadResult,
  busy,
  onBusyChange,
  configurationValid,
}: {
  compute: ResearchComputeController;
  onComputeSetup: () => void;
  onRemoteStarted: () => void;
  configurationValid: boolean;
  snapshot: ResearchSnapshot;
  api: ResearchDesktopApi;
  source: ResearchSource;
  selection: ResearchSelection;
  recipe: typeof DEFAULT_RECIPE;
  setRecipe: React.Dispatch<React.SetStateAction<typeof DEFAULT_RECIPE>>;
  recipeName: string;
  setRecipeName: (v: string) => void;
  selectedSourceIds: string[];
  setSelectedSourceIds: (v: string[]) => void;
  previewSourceId: string | null;
  setPreviewSourceId: (v: string | null) => void;
  batchRows: Array<{
    sourceId: string;
    state: string;
    resultId?: string;
    error?: string;
  }>;
  setBatchRows: React.Dispatch<
    React.SetStateAction<
      Array<{
        sourceId: string;
        state: string;
        resultId?: string;
        error?: string;
      }>
    >
  >;
  batchFamily: "classical" | "stain" | "adaptive" | "transmitted-light" | "cellpose-sam" | "cellpose-sam-v2" | "large-components";
  cellposeBatchConfiguration: ResearchCellposeBatchConfiguration | null;
  adaptiveBatchConfiguration?: ResearchAdaptiveBatchConfiguration | null;
  resultIds: string[];
  setResultIds: (v: string[]) => void;
  summary: Array<Record<string, unknown>>;
  setSummary: (v: Array<Record<string, unknown>>) => void;
  report: <T>(
    work: () => Promise<T>,
    fallback: string,
  ) => Promise<T | undefined>;
  adopt: (v: ResearchSnapshot | null) => void;
  onLoadResult: (id: string) => Promise<void>;
  busy: boolean;
  onBusyChange: (value: boolean) => void;
}) {
  const inFlight = useRef(false);
  const stopRequested = useRef(false);
  const [runningBatchId, setRunningBatchId] = useState<string | null>(null);
  const [runningBatchJobId, setRunningBatchJobId] = useState<string | null>(null);
  const discoveredBatch = latestResearchBatch(snapshot.jobs);
  const durableBatch = runningBatchId
    ? {
        id: runningBatchId,
        jobs: snapshot.jobs.filter((job) => researchBatchId(job) === runningBatchId),
      }
    : discoveredBatch;
  const durableJobs = currentResearchBatchJobs(durableBatch?.jobs ?? []);
  const initialComparison = savedStudyComparison(snapshot);
  const [leftResultIds, setLeftResultIds] = useState<string[]>(() =>
    initialComparison?.left.bindings.map((binding) => binding.result_id) ?? [],
  );
  const [rightResultIds, setRightResultIds] = useState<string[]>(() =>
    initialComparison?.right.bindings.map((binding) => binding.result_id) ?? [],
  );
  const [comparison, setComparison] = useState<StudyComparisonReceipt | null>(
    initialComparison,
  );
  const [batchExportMode, setBatchExportMode] = useState<
    "bundles" | "bundles+summary" | "summary-only"
  >("bundles+summary");
  const [reviewPackageLabel, setReviewPackageLabel] = useState("");
  const [reviewPackageReceipt, setReviewPackageReceipt] = useState("");
  const selectedSourceIdSet = useMemo(() => new Set(selectedSourceIds), [selectedSourceIds]);
  const resultIdSet = useMemo(() => new Set(resultIds), [resultIds]);
  const perform = async (work: () => Promise<void>) => {
    if (busy || inFlight.current) return;
    inFlight.current = true;
    onBusyChange(true);
    try {
      await work();
    } finally {
      setPreviewSourceId(null);
      inFlight.current = false;
      onBusyChange(false);
    }
  };
  const saveRecipe = async () => {
    if (!configurationValid) return;
    const prior = snapshot.recipes.find(
      (item) =>
        typeof item === "object" &&
        item !== null &&
        (item as { id?: string }).id === source.id,
    ) as { revision?: number } | undefined;
    await report(
      () =>
        api.execute("recipe", {
          id: source.id,
          source_id: source.id,
          data: { name: recipeName, recipe, selection },
          expected_revision: prior?.revision ?? 0,
        }),
      "Could not save this reusable recipe.",
    );
    await report(
      () => api.getSnapshot().then(adopt),
      "Could not refresh saved recipes.",
    );
  };
  const preview = async (id: string) => {
    if (!configurationValid) return;
    setPreviewSourceId(id);
    const output = await report(
      () =>
        api.execute("preview_recipe", {
          source_id: id,
          selection,
          recipe,
        }) as Promise<{ object_count?: number }>,
      "Selected source cannot use this recipe on its declared dimensions.",
    );
    if (output)
      setBatchRows((old) => [
        ...old.filter((row) => row.sourceId !== id),
        {
          sourceId: id,
          state: "previewed (" + String(output.object_count ?? 0) + " objects)",
        },
      ]);
  };
  const refreshBatchSnapshot = async (): Promise<ResearchSnapshot | null> => {
    const next = await api.getSnapshot();
    adopt(next);
    return next;
  };
  const executeQueuedBatch = async (receipt: ResearchBatchReceipt) => {
    if (!api.runBatchJob) throw new Error("This Loci build cannot run durable study batches.");
    stopRequested.current = false;
    setRunningBatchId(receipt.batch_id);
    try {
      for (const job of currentResearchBatchJobs(receipt.jobs)) {
        if (job.state !== "queued" || stopRequested.current) continue;
        const sourceId = researchBatchSourceId(job);
        if (!sourceId) throw new Error("A durable batch job lost its source binding.");
        setRunningBatchJobId(job.id);
        setBatchRows((old) => [
          ...old.filter((row) => row.sourceId !== sourceId),
          { sourceId, state: "running" },
        ]);
        await report(
          () => api.runBatchJob!(receipt.batch_id, job.id),
          "Batch source failed; its durable request is retained.",
        );
        const next = await refreshBatchSnapshot();
        const state = next?.jobs.find((item) => item.id === job.id)?.state;
        if (state === "cancelled") stopRequested.current = true;
      }
    } finally {
      setRunningBatchJobId(null);
      setRunningBatchId(null);
      await report(refreshBatchSnapshot, "Could not refresh durable batch history.");
    }
  };
  const frozenBatchTasks = (): ResearchBatchTask[] => {
    if (batchFamily === "transmitted-light") throw new Error("Transmitted light uses one native crop at a time. Use Analyze.");
    if (batchFamily === "large-components") throw new Error("Large image analysis currently runs one explicit image scope at a time. Use Analyze.");
    const frozenSelection = structuredClone(selection);
    const cellpose = batchFamily === "cellpose-sam" || batchFamily === "cellpose-sam-v2";
    const adaptive = batchFamily === "adaptive";
    if (cellpose &&
        (!cellposeBatchConfiguration ||
          cellposeBatchConfiguration.profileId !== batchFamily ||
          cellposeBatchConfiguration.configuredSourceId !== source.id)) {
      throw new Error(
        "Configure this Cellpose profile and its exact settings in Analyze before starting the batch.",
      );
    }
    if (adaptive &&
        (!adaptiveBatchConfiguration ||
          adaptiveBatchConfiguration.profileId !== "loci-classical" ||
          adaptiveBatchConfiguration.configuredSourceId !== source.id)) {
      throw new Error(
        "Configure Loci Adaptive Watershed and its exact settings in Analyze before starting the batch.",
      );
    }
    return selectedSourceIds.map((id) => {
      const selected = snapshot.sources.find((item) => item.id === id);
      if (!selected) throw new Error("A selected batch source is no longer open.");
      if (!cellpose && !adaptive) {
        return {
          operation: "run_recipe",
          source: { id: selected.id, sha256: selected.sha256 },
          request: {
            source_id: selected.id,
            selection: frozenSelection,
            recipe: structuredClone(recipe),
          },
        };
      }
      if (adaptive) {
        const configuration = adaptiveBatchConfiguration!;
        const { z_stop: _depth, ...plane } = frozenSelection;
        return {
          operation: "classical_run",
          source: { id: selected.id, sha256: selected.sha256 },
          request: {
            source_id: selected.id,
            selection: plane,
            profile_id: configuration.profileId,
            settings: structuredClone(configuration.settings),
            measurement_channels: [...configuration.measurementChannels],
            working_bytes: configuration.workingBytes,
          },
        };
      }
      const configuration = cellposeBatchConfiguration!;
      const { z_stop: _depth, ...plane } = frozenSelection;
      return {
        operation: "cellpose_run",
        source: { id: selected.id, sha256: selected.sha256 },
        request: {
          source_id: selected.id,
          selection: plane,
          profile_id: configuration.profileId,
          settings: structuredClone(configuration.settings),
          measurement_channels: [...configuration.measurementChannels],
          working_bytes: configuration.workingBytes,
        },
      };
    });
  };
  const run = async () => {
    if (!configurationValid) return;
    if (compute.target && (batchFamily === "classical" || batchFamily.startsWith("cellpose"))) {
      await report(() => compute.target!.start(frozenBatchTasks()), "Could not start the remote batch. Check Job Center for saved progress.");
      onRemoteStarted();
      return;
    }
    if (!api.submitBatch) throw new Error("This Loci build cannot create durable study batches.");
    const receipt = await api.submitBatch(frozenBatchTasks());
    await refreshBatchSnapshot();
    await executeQueuedBatch(receipt);
  };
  const resume = async () => {
    if (!durableBatch || !api.resumeBatch) {
      throw new Error("This Loci build cannot resume durable study batches.");
    }
    const receipt = await api.resumeBatch(durableBatch.id);
    await refreshBatchSnapshot();
    await executeQueuedBatch(receipt);
  };
  const retry = async () => {
    if (!durableBatch || !api.retryBatch) {
      throw new Error("This Loci build cannot retry durable study batches.");
    }
    const receipt = await api.retryBatch(durableBatch.id);
    await refreshBatchSnapshot();
    await executeQueuedBatch(receipt);
  };
  const stop = async () => {
    stopRequested.current = true;
    if (runningBatchJobId) {
      await report(
        () => api.cancelJob(runningBatchJobId),
        "Could not stop the current batch item.",
      );
    }
  };
  const summarize = async () => {
    const output = await report(
      () =>
        api.execute("study_summary", {
          result_ids: resultIds,
          value: "measure",
        }) as Promise<{ summaries?: Array<Record<string, unknown>> }>,
      "Comparison requires exact reviewed or excluded result revisions and source metadata.",
    );
    if (output) setSummary(output.summaries ?? []);
  };
  const exportReviewed = async () => {
    if (!api.exportBatch) throw new Error("This Loci build cannot export reviewed study batches.");
    const selected = resultIds.map((id) => {
      const result = snapshot.results.find((item) => item.id === id);
      if (!result) throw new Error("A selected result is no longer part of this study.");
      if (result.review?.disposition !== "reviewed")
        throw new Error("Mark every selected result revision reviewed before batch export.");
      const selectedSource = snapshot.sources.find((item) => item.id === result.source_id);
      if (!selectedSource) throw new Error("A selected result source is no longer open.");
      return {
        source_id: selectedSource.id,
        source_sha256: selectedSource.sha256,
        result_id: result.id,
        revision_hash: result.revision_hash,
      };
    });
    const receipt = await report(
      () => api.exportBatch!(selected, { mode: batchExportMode }),
      "Could not export the exact reviewed batch.",
    );
    if (receipt) await report(refreshBatchSnapshot, "Could not refresh the study after export.");
  };
  const exportForReview = async () => {
    if (!api.exportReviewPackage) throw new Error("This Loci build cannot export review packages.");
    const bindings = resultIds.map((id) => {
      const result = snapshot.results.find((item) => item.id === id);
      const selectedSource = snapshot.sources.find((item) => item.id === result?.source_id);
      if (!result || !selectedSource) throw new Error("A selected review result is unavailable.");
      return {
        source_id: selectedSource.id, source_sha256: selectedSource.sha256,
        result_id: result.id, revision_hash: result.revision_hash,
      };
    });
    setReviewPackageReceipt("");
    const receipt = await report(
      () => api.exportReviewPackage!(bindings, { rootLabel: reviewPackageLabel }),
      "Could not export the exact review package.",
    );
    if (receipt) setReviewPackageReceipt(`Saved ${receipt.image_count} images and counts.csv in ${receipt.basename}.`);
  };
  const compare = async () => {
    const output = await report(
      () =>
        api.execute("study_compare", {
          left_result_ids: leftResultIds,
          right_result_ids: rightResultIds,
          value: "measure",
        }) as Promise<StudyComparisonReceipt>,
      "Run comparison requires two compatible reviewed result sets from the same exact sources.",
    );
    if (output) setComparison(output);
  };
  const setReview = async (
    item: ResearchResult,
    disposition: "reviewed" | "excluded",
  ) => {
    const output = await report(
      () => api.reviewResult(item.id, item.revision_hash, disposition),
      "Could not update this exact result review.",
    );
    if (!output) return;
    setComparison(null);
    await report(
      () => api.getSnapshot().then(adopt),
      "Could not refresh result review state.",
    );
  };
  const restore = async (item: unknown) => {
    const data =
      typeof item === "object" && item !== null
        ? (
            item as {
              data?: { name?: unknown; recipe?: unknown; selection?: unknown };
            }
          ).data
        : undefined;
    if (
      !data ||
      typeof data.name !== "string" ||
      !data.recipe ||
      typeof data.recipe !== "object"
    )
      return;
    const checked = await report(
      () =>
        api.execute("recipe_preflight", {
          source_id: source.id,
          selection: data.selection,
          recipe: data.recipe,
        }) as Promise<{ recipe?: typeof DEFAULT_RECIPE }>,
      "Saved recipe is no longer valid for this source.",
    );
    if (checked?.recipe) {
      setRecipe(checked.recipe);
      setRecipeName(data.name);
    }
  };
  const displayedBatchRows = durableJobs.length
    ? durableJobs.flatMap((job) => {
        const sourceId = researchBatchSourceId(job);
        return sourceId ? [{
          sourceId,
          state: job.state,
          resultId: job.result_ids[0],
          error: job.error ?? undefined,
        }] : [];
      })
    : batchRows;
  const canResume = durableJobs.some((job) =>
    job.state === "queued" || job.state === "interrupted");
  const canRetry = durableJobs.some((job) =>
    job.state === "failed" || job.state === "cancelled");
  const profileBatch = batchFamily === "adaptive" ||
    batchFamily === "cellpose-sam" || batchFamily === "cellpose-sam-v2";
  const profileBatchConfigurationReady = batchFamily === "adaptive"
    ? Boolean(adaptiveBatchConfiguration)
    : Boolean(cellposeBatchConfiguration);
  return (
    <div className="research-panel">
      {batchFamily === "transmitted-light" && <p role="status">Transmitted light runs on one plane in Analyze. Seed edits belong to that crop. Choose another method in Analyze to start a batch.</p>}
      <h2>{batchFamily === "transmitted-light" ? "Saved classical recipes" : "Reusable study recipe"}</h2>
      <label>
        Recipe name{" "}
        <input
          aria-label="Study recipe name"
          disabled={busy}
          value={recipeName}
          onChange={(e) => setRecipeName(e.target.value)}
        />
      </label>
      <button disabled={busy || !configurationValid || batchFamily === "transmitted-light"} onClick={() => void perform(saveRecipe)}>
        Save validated recipe
      </button>
      {snapshot.recipes.filter(reusablePreset).map((item, index) => (
        <button
          key={index}
          disabled={busy}
          onClick={() => void perform(() => restore(item))}
        >
          Restore saved recipe{" "}
          {typeof item === "object" &&
          item !== null &&
          typeof (item as { data?: { name?: unknown } }).data?.name === "string"
            ? (item as { data: { name: string } }).data.name
            : ""}
        </button>
      ))}
      <h3>{profileBatch ? "Frozen profile batch" : "Preview before batch"}</h3>
      {batchFamily === "large-components" && <p>Large image analysis runs one explicit image scope at a time in Analyze. Saved recipes and previews below apply to the classical recipe.</p>}
      {profileBatch && (
        <p>
          The batch uses the exact {batchFamily === "adaptive" ? "Loci Adaptive Watershed" : batchFamily}
          {batchFamily === "adaptive" ? "" : " profile and requested device"}, settings,
          measurement channels and 2D selection last configured in Analyze.
          Previewing a saved recipe does not replace that configuration.
        </p>
      )}
      <BatchSourcePicker sources={snapshot.sources} selectedSourceIds={selectedSourceIds}
        onSelection={setSelectedSourceIds} busy={busy} previewSourceId={previewSourceId}
        previewDisabled={!configurationValid || profileBatch || batchFamily === "transmitted-light"}
        onPreview={(id) => void perform(() => preview(id))} />
      <ResearchComputeControl compute={compute} sources={snapshot.sources.filter(item => selectedSourceIdSet.has(item.id))}
        learned={batchFamily.startsWith("cellpose")} supported={batchFamily === "classical" || batchFamily.startsWith("cellpose")}
        busy={busy} onSetup={onComputeSetup} />
      <div className="study-batch-actions" role="group" aria-label="Batch actions"><button
        className="research-primary"
        disabled={busy || !configurationValid || batchFamily === "large-components" || batchFamily === "transmitted-light" || !selectedSourceIds.length ||
          (profileBatch && !profileBatchConfigurationReady)}
        onClick={() => void perform(run)}
      >
        {compute.target && (batchFamily === "classical" || batchFamily.startsWith("cellpose")) ? `Run selected sources on ${compute.target.alias}` : "Run selected sources sequentially"}
      </button>
      {runningBatchId && (
        <button className="study-batch-stop" onClick={() => void stop()}>Stop batch</button>
      )}
      {!runningBatchId && canResume && (
        <button disabled={busy} onClick={() => void perform(resume)}>
          Resume batch
        </button>
      )}
      {!runningBatchId && canRetry && (
        <button disabled={busy} onClick={() => void perform(retry)}>
          Retry failed or cancelled
        </button>
      )}
      </div>
      {displayedBatchRows.map((row) => (
        <p key={row.sourceId}>
          {sourceLabelForId(snapshot.sources, row.sourceId)}:{" "}
          {row.state}{" "}
          {row.resultId && (
            <button
              disabled={busy}
              onClick={() => void onLoadResult(row.resultId!)}
            >
              Open result
            </button>
          )}
        </p>
      ))}
      <details className="study-analysis-section"><summary>Summary & export</summary>
      <p>Descriptive means and SD across biological replicates.</p>
      {snapshot.results.map((item) => (
        <label key={item.id} className="research-check">
          <input
            type="checkbox"
            aria-label={"Compare " + item.id}
            disabled={busy}
            checked={resultIdSet.has(item.id)}
            onChange={(e) =>
              setResultIds(
                e.target.checked
                  ? [...resultIds, item.id]
                  : resultIds.filter((id) => id !== item.id),
              )
            }
          />
          <span>{sourceLabelForId(snapshot.sources, item.source_id)}<small>{resultTitle(item)}, {reviewLabel(item.review)}</small></span>
        </label>
      ))}
      <button
        disabled={busy || !resultIds.length}
        onClick={() => void perform(summarize)}
      >
        Summarize selected revisions
      </button>
      {api.exportReviewPackage && <div className="study-review-package">
        <label>Review package name<input aria-label="Review package name" value={reviewPackageLabel}
          disabled={busy} onChange={(event) => { setReviewPackageLabel(event.target.value); setReviewPackageReceipt(""); }} /></label>
        <p>Counts and full-resolution RGB outlines for inspection. Current review states are retained.</p>
        <button disabled={busy || !resultIds.length || !reviewPackageLabel.trim()}
          onClick={() => void perform(exportForReview)}>Export review package</button>
        {reviewPackageReceipt && <p role="status">{reviewPackageReceipt}</p>}
      </div>}
      <label>
        Batch export contents{" "}
        <select
          aria-label="Batch export contents"
          disabled={busy}
          value={batchExportMode}
          onChange={(event) => setBatchExportMode(event.target.value as typeof batchExportMode)}
        >
          <option value="bundles+summary">Reviewed bundles and summary CSV</option>
          <option value="bundles">Reviewed bundles only</option>
          <option value="summary-only">Summary CSV only</option>
        </select>
      </label>
      <button
        className="research-primary"
        disabled={busy || !resultIds.length || resultIds.some((id) =>
          snapshot.results.find((item) => item.id === id)?.review?.disposition !== "reviewed")}
        onClick={() => void perform(exportReviewed)}
      >
        Export selected reviewed results
      </button>
      {summary.map((row, index) => (
        <div className="research-summary" key={index}>
          n objects: {String(row.n_objects)}, n images: {String(row.n_images)},
          n biological replicates: {String(row.n_biological_replicates)},
          mean: {String(row.mean)}, SD: {String(row.sd)}
        </div>
      ))}
      </details>
      <details className="study-analysis-section"><summary>Compare runs</summary>
      <p>Assign one reviewed or excluded result per source to each run.</p>
      {snapshot.results.map((item) => {
        const disposition = item.review?.disposition ?? "pending";
        const eligible = disposition === "reviewed" || disposition === "excluded";
        return (
          <div className="research-summary" key={`run-comparison-${item.id}`}>
            <strong>{resultTitle(item)}</strong><p>{sourceLabelForId(snapshot.sources, item.source_id)}, {disposition}</p>
            <label className="research-check">
              <input
                type="checkbox"
                aria-label={`Include ${item.id} in run A`}
                disabled={busy || !eligible}
                checked={leftResultIds.includes(item.id)}
                onChange={(event) => {
                  setComparison(null);
                  setLeftResultIds(
                    event.target.checked
                      ? [...leftResultIds, item.id]
                      : leftResultIds.filter((id) => id !== item.id),
                  );
                  if (event.target.checked)
                    setRightResultIds(
                      rightResultIds.filter((id) => id !== item.id),
                    );
                }}
              />
              Run A
            </label>
            <label className="research-check">
              <input
                type="checkbox"
                aria-label={`Include ${item.id} in run B`}
                disabled={busy || !eligible}
                checked={rightResultIds.includes(item.id)}
                onChange={(event) => {
                  setComparison(null);
                  setRightResultIds(
                    event.target.checked
                      ? [...rightResultIds, item.id]
                      : rightResultIds.filter((id) => id !== item.id),
                  );
                  if (event.target.checked)
                    setLeftResultIds(
                      leftResultIds.filter((id) => id !== item.id),
                    );
                }}
              />
              Run B
            </label>
            <button
              disabled={busy || researcherReviewed(item)}
              aria-label={`Mark ${item.id} reviewed`}
              onClick={() => void perform(() => setReview(item, "reviewed"))}
            >
              Mark reviewed
            </button>
            <button
              disabled={busy || disposition === "excluded"}
              aria-label={`Mark ${item.id} excluded`}
              onClick={() => void perform(() => setReview(item, "excluded"))}
            >
              Mark excluded
            </button>
          </div>
        );
      })}
      <button
        className="research-primary"
        disabled={busy || !leftResultIds.length || !rightResultIds.length}
        onClick={() => void perform(compare)}
      >
        Compare run A with run B
      </button>
      {comparison && (
        <section
          className="research-comparison-receipt"
          aria-label="Study run comparison receipt"
        >
          <p>Independent n: biological replicates.</p>
          <div className="research-result-table">
            <table aria-label="Study run comparison">
              <thead>
                <tr>
                  <th>Condition</th>
                  <th>Run A mean</th>
                  <th>Run B mean</th>
                  <th>Difference (B − A)</th>
                  <th>Run A biological n</th>
                  <th>Run B biological n</th>
                </tr>
              </thead>
              <tbody>
                {comparison.comparisons.map((row) => (
                  <tr key={row.condition}>
                    <td>{row.condition}</td>
                    <td>{row.left_mean ?? "—"}</td>
                    <td>{row.right_mean ?? "—"}</td>
                    <td>{row.difference ?? "—"}</td>
                    <td>{row.left_n_biological_replicates}</td>
                    <td>{row.right_n_biological_replicates}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p>
            Unit: {comparison.unit ?? "none declared"}
          </p>
          <details><summary>Technical record</summary><p>Receipt: {comparison.receipt_sha256}
            {comparison.comparison_document && (
              <>
                {", "}saved comparison {comparison.comparison_document.id}, revision {comparison.comparison_document.revision}
              </>
            )}
          </p>
          {(["left", "right"] as const).map((side) => (
            <div key={side}>
              <h4>Run {side === "left" ? "A" : "B"} exact revisions</h4>
              <ul
                className="research-comparison-bindings"
                aria-label={`Run ${side === "left" ? "A" : "B"} exact revision bindings`}
              >
                {comparison[side].bindings.map((binding) => (
                  <li key={binding.result_id}>
                    Result {binding.result_id}; revision {binding.revision_hash}; source {binding.source_id}; source SHA-256 {binding.source_sha256}; {binding.review.disposition}
                  </li>
                ))}
              </ul>
            </div>
          ))}
          </details>
        </section>
      )}
      </details>
    </div>
  );
}

function formatCellValue(value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return String(value);
    if (value !== 0 && Math.abs(value) < 0.001) return value.toExponential(2);
    return Number.isInteger(value) ? value.toLocaleString() : value.toFixed(3);
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => (typeof v === "number" && Number.isFinite(v) ? formatStatValue(v) : String(v))).join(", ")}]`;
  }
  if (typeof value === "object") {
    return JSON.stringify(value);
  }
  return String(value);
}

const measurementHeadings: Record<string, string> = {
  label: "Object", measure: "Measure", measure_unit: "Unit", measure_kind: "Quantity",
  area: "Area", volume: "Volume", centroid_index: "Centroid (index)",
  centroid_world_xyz: "Centroid (x, y, z)", intensity: "Channel intensity",
};
const numericalMeasurementFields = new Set(["measure", "area", "volume", "centroid_index", "centroid_world_xyz"]);
const intensityHeadings: Record<string, string> = {
  mean: "Mean", sum: "Sum", min: "Minimum", max: "Maximum", std_population: "Population SD",
};

function MeasurementCell({ field, value }: { field: string; value: unknown }): React.JSX.Element {
  if (field === "measure_unit" && typeof value === "string") {
    return <span title={value}>{populationDisplayUnit(value)}</span>;
  }
  if (field === "intensity" && value && typeof value === "object" && !Array.isArray(value)) {
    const channels = Object.entries(value);
    return <details className="research-intensity-values" onClick={(event) => event.stopPropagation()}>
      <summary>{channels.length} {channels.length === 1 ? "channel" : "channels"}</summary>
      {channels.map(([name, statistics]) => <section key={name} aria-label={name}>
        <strong>{name}</strong>
        {statistics && typeof statistics === "object" && !Array.isArray(statistics)
          ? <dl>{Object.entries(statistics).map(([statistic, number]) => <div key={statistic}>
            <dt>{intensityHeadings[statistic] ?? statistic.replaceAll("_", " ")}</dt>
            <dd title={typeof number === "number" ? String(number) : undefined}>{formatCellValue(number)}</dd>
          </div>)}</dl> : <span>{formatCellValue(statistics)}</span>}
      </section>)}
    </details>;
  }
  return <span title={typeof value === "number" ? String(value) : undefined}>{formatCellValue(value)}</span>;
}

function ResultTable({
  rows,
  selected,
  onSelect,
}: {
  rows: Array<Record<string, unknown>>;
  selected: number | null;
  onSelect: (row: number) => void;
}) {
  const selectedRowRef = useRef<HTMLTableRowElement | null>(null);

  useEffect(() => {
    if (selected !== null && selectedRowRef.current) {
      const prefersReducedMotion =
        document.documentElement.dataset.motion === "reduced" ||
        window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      selectedRowRef.current.scrollIntoView({
        block: "nearest",
        behavior: prefersReducedMotion ? "auto" : "smooth",
      });
    }
  }, [selected]);

  const fields = useMemo(
    () =>
      [
        "label",
        "measure",
        "measure_unit",
        "measure_kind",
        "area",
        "volume",
        "centroid_index",
        "centroid_world_xyz",
        "intensity",
      ].filter((key) => rows.some((row) => key in row)),
    [rows],
  );
  if (!rows.length) return <p>No measurements yet.</p>;

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (!rows.length) return;
    const currentIdx = selected ?? -1;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      const nextIdx = Math.min(rows.length - 1, currentIdx + 1);
      onSelect(nextIdx);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      const prevIdx = Math.max(0, currentIdx - 1);
      onSelect(prevIdx);
    } else if (event.key === "Home") {
      event.preventDefault();
      onSelect(0);
    } else if (event.key === "End") {
      event.preventDefault();
      onSelect(rows.length - 1);
    }
  };

  return (
    <div
      className="research-result-table"
      tabIndex={0}
      onKeyDown={handleKeyDown}
      role="region"
      aria-label="Result measurements"
    >
      <table role="grid" aria-label="Measurements and object table" aria-rowcount={rows.length}>
        <thead>
          <tr role="row">
            {fields.map((field) => (
              <th key={field} role="columnheader" scope="col" data-field={field}
                data-align={numericalMeasurementFields.has(field) ? "numeric" : undefined}>{measurementHeadings[field]}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => {
            const isSelected = selected === index;
            return (
              <tr
                key={index}
                ref={isSelected ? selectedRowRef : null}
                className={isSelected ? "selected" : ""}
                role="row"
                aria-selected={isSelected}
                tabIndex={isSelected ? 0 : -1}
                onClick={() => onSelect(index)}
              >
                {fields.map((field) => (
                  <td key={field} role="gridcell" data-field={field}
                    data-align={numericalMeasurementFields.has(field) ? "numeric" : undefined}>
                    <MeasurementCell field={field} value={row[field]} />
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
function Orthogonal({
  volume,
  onCrosshair,
}: {
  volume: Volume;
  onCrosshair: (value: [number, number, number]) => void;
}) {
  return (
    <div className="research-planes">
      {(["xy", "xz", "yz"] as const).map((plane) => {
        const [depth, height, width] = volume.shape;
        const planeWidth = plane === "yz" ? height : width;
        const planeHeight = plane === "xy" ? height : depth;
        return (
          <button
            key={plane}
            className="research-plane"
            aria-label={`Select ${plane.toUpperCase()} crosshair`}
            onClick={(event) => {
              const image = event.currentTarget.querySelector("img");
              if (!image) return;
              const box = image.getBoundingClientRect();
              const x = Math.min(
                planeWidth - 1,
                Math.max(
                  0,
                  Math.floor(
                    ((event.clientX - box.left) / box.width) * planeWidth,
                  ),
                ),
              );
              const y = Math.min(
                planeHeight - 1,
                Math.max(
                  0,
                  Math.floor(
                    ((event.clientY - box.top) / box.height) * planeHeight,
                  ),
                ),
              );
              if (!Number.isFinite(x) || !Number.isFinite(y)) return;
              const [z, cy, cx] = volume.crosshair;
              onCrosshair(
                plane === "xy"
                  ? [z, y, x]
                  : plane === "xz"
                    ? [y, cy, x]
                    : [y, x, cx],
              );
            }}
          >
            <span>{plane.toUpperCase()}</span>
            <img
              src={volume.planes[plane]}
              alt={`${plane.toUpperCase()} orthogonal plane`}
            />
          </button>
        );
      })}
      <small>
        Voxel z,y,x: {volume.crosshair.join(", ")}, world:{" "}
        {volume.world_xyz.join(", ")}, value: {volume.value}
      </small>
    </div>
  );
}
export function formatStatValue(v: number): string {
  if (!Number.isFinite(v)) return "–";
  if (v === 0) return "0";
  if (Number.isInteger(v)) return v.toString();
  const abs = Math.abs(v);
  if (abs < 0.01 || abs >= 1e21) return v.toExponential(2);
  return v.toFixed(2);
}

export interface ResultStats {
  metric: string | null;
  min: string | null;
  max: string | null;
  mean: string | null;
  unit: string;
  hasMixedUnits: boolean;
  hasMixedKinds: boolean;
  validCount: number;
  totalCount: number;
  incompatibleReason: string | null;
  excludedCount: number;
  exclusionReason: string | null;
}

export function computeResultStats(rows: Array<Record<string, unknown>>): ResultStats | null {
  const totalCount = rows.length;
  if (!totalCount) return null;

  const fieldSet = new Set<string>();
  const kindSet = new Set<string>();
  const unitSet = new Set<string>();

  for (let i = 0; i < totalCount; i++) {
    const row = rows[i];
    let rowField: "measure" | "area" | "volume" | null = null;
    if ("measure" in row) {
      rowField = "measure";
    } else if ("area" in row) {
      rowField = "area";
    } else if ("volume" in row) {
      rowField = "volume";
    }
    if (rowField !== null) {
      fieldSet.add(rowField);
    }

    let rowKind: string | null = null;
    if (typeof row.measure_kind === "string" && row.measure_kind.trim().length > 0) {
      const rawKind = row.measure_kind.trim();
      const lower = rawKind.toLowerCase();
      if (lower === "area") rowKind = "Area";
      else if (lower === "volume") rowKind = "Volume";
      else rowKind = rawKind;
    } else if (rowField === "area") {
      rowKind = "Area";
    } else if (rowField === "volume") {
      rowKind = "Volume";
    }
    if (rowKind !== null) {
      kindSet.add(rowKind);
    }

    if (typeof row.measure_unit === "string" && row.measure_unit.trim().length > 0) {
      const normalizedUnit = row.measure_unit
        .trim()
        .replace(/^pixel(\^2|²|2)$/i, "px²")
        .replace(/^pixel(\^3|³|3)$/i, "px³");
      unitSet.add(normalizedUnit);
    }
  }

  if (fieldSet.size === 0) {
    return {
      metric: null,
      min: null,
      max: null,
      mean: null,
      unit: "",
      hasMixedUnits: false,
      hasMixedKinds: false,
      validCount: 0,
      totalCount,
      incompatibleReason: "No summary metric available (measure, area or volume).",
      excludedCount: totalCount,
      exclusionReason: "missing measurement field",
    };
  }

  let incompatibleReason: string | null = null;
  let hasMixedUnits = false;
  let hasMixedKinds = false;

  if (fieldSet.size > 1) {
    incompatibleReason = `Cannot pool measurements: incompatible metric fields (${Array.from(fieldSet).sort().join(", ")}).`;
    hasMixedKinds = true;
  } else if (kindSet.size > 1) {
    incompatibleReason = `Cannot pool measurements: mixed measurement kinds (${Array.from(kindSet).sort().join(", ")}).`;
    hasMixedKinds = true;
  } else if (unitSet.size > 1) {
    incompatibleReason = `Cannot pool measurements: mixed units (${Array.from(unitSet).sort().join(", ")}).`;
    hasMixedUnits = true;
  }

  const primaryField = Array.from(fieldSet)[0];
  let metricLabel: string = primaryField;
  if (kindSet.size === 1) {
    metricLabel = Array.from(kindSet)[0];
  } else if (kindSet.size > 1) {
    metricLabel = "mixed";
  }

  let finalUnit = "";
  if (hasMixedUnits) {
    finalUnit = "mixed";
  } else if (unitSet.size === 1) {
    finalUnit = Array.from(unitSet)[0];
  } else {
    finalUnit = "unspecified";
  }

  let validCount = 0;
  let measurementRows = 0;
  let declaredUnits = 0;
  let declaredKinds = 0;

  for (const row of rows) {
    // Count each row's own metric, even when the result cannot be pooled.
    const field = "measure" in row ? "measure" : "area" in row ? "area" : "volume" in row ? "volume" : null;
    if (field === null) continue;
    measurementRows++;
    const value = row[field];
    if (typeof value === "number" && Number.isFinite(value)) validCount++;
    if (typeof row.measure_unit === "string" && row.measure_unit.trim()) declaredUnits++;
    if ((typeof row.measure_kind === "string" && row.measure_kind.trim()) || field === "area" || field === "volume") declaredKinds++;
  }

  if (!incompatibleReason) {
    if (declaredUnits > 0 && declaredUnits < measurementRows) {
      incompatibleReason = "Cannot pool measurements: some records declare units while others are unspecified.";
      hasMixedUnits = true;
      finalUnit = "mixed";
    } else if (declaredKinds > 0 && declaredKinds < measurementRows) {
      incompatibleReason = "Cannot pool measurements: some records declare a measurement kind while others are unspecified.";
      hasMixedKinds = true;
    }
  }

  const excludedCount = totalCount - validCount;
  const exclusionReason = excludedCount > 0 ? "non-finite or missing values" : null;

  if (incompatibleReason) {
    return {
      metric: metricLabel,
      min: null,
      max: null,
      mean: null,
      unit: finalUnit,
      hasMixedUnits,
      hasMixedKinds,
      validCount,
      totalCount,
      incompatibleReason,
      excludedCount,
      exclusionReason,
    };
  }

  if (validCount === 0) {
    return {
      metric: metricLabel,
      min: null,
      max: null,
      mean: null,
      unit: finalUnit,
      hasMixedUnits: false,
      hasMixedKinds: false,
      validCount: 0,
      totalCount,
      incompatibleReason: `All ${totalCount} records excluded: no usable finite numeric values.`,
      excludedCount: totalCount,
      exclusionReason: "non-finite or missing values",
    };
  }

  let min = Infinity;
  let max = -Infinity;

  for (let i = 0; i < totalCount; i++) {
    const row = rows[i];
    const val = row[primaryField];
    if (typeof val === "number" && Number.isFinite(val)) {
      if (val < min) min = val;
      if (val > max) max = val;
    }
  }

  // Normalize before compensated summation: neither repeated large values nor
  // cancellation of signed measurements should corrupt an otherwise finite mean.
  const scale = Math.max(Math.abs(min), Math.abs(max));
  let sum = 0;
  let compensation = 0;
  if (scale > 0) {
    for (const row of rows) {
      const value = row[primaryField];
      if (typeof value !== "number" || !Number.isFinite(value)) continue;
      const normalized = value / scale;
      const next = sum + normalized;
      compensation += Math.abs(sum) >= Math.abs(normalized)
        ? (sum - next) + normalized
        : (normalized - next) + sum;
      sum = next;
    }
  }
  const mean = ((sum + compensation) / validCount) * scale;

  let formattedMean: string | null = null;
  let meanIncompatibleReason: string | null = null;
  if (Number.isFinite(mean)) {
    formattedMean = formatStatValue(mean);
  } else {
    meanIncompatibleReason = "Mean calculation exceeded finite numerical bounds.";
  }

  return {
    metric: metricLabel,
    min: formatStatValue(min),
    max: formatStatValue(max),
    mean: formattedMean,
    unit: finalUnit,
    hasMixedUnits: false,
    hasMixedKinds: false,
    validCount,
    totalCount,
    incompatibleReason: meanIncompatibleReason,
    excludedCount,
    exclusionReason,
  };
}

export function Info({
  source,
  snapshot,
  api,
  result,
  rows = [],
  selectedRow = null,
  onSelectRow,
  onSave,
  report,
  busy,
  onSnapshot,
  onSelectResult,
  onOpenPopulation,
  scientificExportDraftControl,
  onCompareIntensity,
  onCompareCells,
  section: controlledSection,
  onSectionChange,
  boundAgreement,
  activeDifference,
  showingParentRole,
  onLocateDifference,
  onReturnToAgreement,
}: {
  source: ResearchSource;
  snapshot: ResearchSnapshot;
  api: ResearchDesktopApi;
  result: ResearchSnapshot["results"][number] | null;
  rows?: Array<Record<string, unknown>>;
  selectedRow?: number | null;
  onSelectRow?: (row: number) => void;
  onSave: (value: ResearchSampleData) => Promise<void>;
  report: <T>(
    work: () => Promise<T>,
    fallback: string,
  ) => Promise<T | undefined>;
  busy: boolean;
  onSnapshot: (next: ResearchSnapshot | null) => void;
  onSelectResult?: (result: ResearchResult) => void;
  onOpenPopulation?: () => void;
  scientificExportDraftControl?: ScientificDataExportDraftControl;
  onCompareIntensity?: () => void;
  onCompareCells?: () => void;
  section?: "review" | "export";
  onSectionChange?: (section: "review" | "export") => void;
  boundAgreement?: ResearchResult | null;
  activeDifference?: AgreementDifferenceTarget | null;
  showingParentRole?: AgreementDifferenceRole | null;
  onLocateDifference?: (request: AgreementLocateRequest) => Promise<void> | void;
  onReturnToAgreement?: () => void;
}) {
  const [localSection, setLocalSection] = useState<"review" | "export">("review");
  const section = controlledSection ?? localSection;
  const [localExportDraft, setLocalExportDraft] = useState<ScientificDataExportDraft | null>(null);
  const exportDraftControl = scientificExportDraftControl ?? { draft: localExportDraft, onDraftChange: setLocalExportDraft };
  const changeSection = (next: "review" | "export") => { setLocalSection(next); onSectionChange?.(next); };
  const [reviewPending, setReviewPending] = useState(false);
  const reviewPendingRef = useRef(false);
  const [form, setForm] = useState<ResearchSampleData>({
    study: snapshot.project.title,
    sample: source.name,
    condition: "Unassigned",
  });
  useEffect(() => {
    const saved = snapshot.samples.find((item) => item.id === source.id);
    setForm(
      saved?.data ?? {
        study: snapshot.project.title,
        sample: source.name,
        condition: "Unassigned",
      },
    );
  }, [source.id, source.name, snapshot.samples, snapshot.project.title]);
  const volume = isContinuousVolume(result);
  const layers = result?.care_planaria?.layers ?? result?.embryo_boundary?.layers;
  const disposition = result?.review?.disposition;
  const reviewStatus = reviewPending || disposition === "pending"
    ? "Review pending"
    : result?.review ? reviewLabel(result.review) : "Review required before export";
  const markReviewed = async () => {
    if (!result || busy || reviewPendingRef.current || researcherReviewed(result)) return;
    reviewPendingRef.current = true;
    setReviewPending(true);
    try {
      await report(async () => {
        await api.reviewResult(result.id, result.revision_hash, "reviewed");
        onSnapshot(await api.getSnapshot());
      }, "Could not review result.");
    } finally {
      reviewPendingRef.current = false;
      setReviewPending(false);
    }
  };
  const stats = useMemo(() => computeResultStats(rows), [rows]);
  const sourceResults = snapshot.results.filter((item) => item.source_id === source.id);

  return (
    <div className="research-panel">
      <h2>Review & export</h2>
      {!result && onSelectResult && sourceResults.length > 0 && (
        <div className="research-result-recovery-card" role="group" aria-label="Results on this image">
          <h3>Results on this image ({sourceResults.length})</h3>
          <p>Choose a saved revision of {source.name}.</p>
          <div className="research-result-recovery-list">
            <ResultHistoryPage key={JSON.stringify([snapshot.project.project_id, source.id])} results={sourceResults} renderResult={(item) => {
              const isSavedSelection = snapshot.selections.some(
                (sel) => sel.id === source.id && sel.data?.result_id === item.id && sel.data?.revision_hash === item.revision_hash,
              );
              return (
                <div key={`${item.id}:${item.revision_hash}`} className="research-result-recovery-row">
                  <div>
                    <strong>{resultTitle(item)}</strong>
                    <small>{resultSummary(item)}, {reviewLabel(item.review)}{isSavedSelection ? ", Saved selection" : ""}</small>
                  </div>
                  <button type="button" disabled={busy || reviewPending} onClick={() => onSelectResult(item)}>
                    Select rev {item.revision_hash.slice(0, 8)}
                  </button>
                </div>
              );
            }} />
          </div>
        </div>
      )}
      {!result && api.planDataExport && <ScientificDataExportPanel draftControl={exportDraftControl} api={api} snapshot={snapshot} result={null} busy={busy || reviewPending} onSnapshot={onSnapshot} onSelectResult={onSelectResult} onOpenPopulation={onOpenPopulation} />}
      {result ? (
        <>
          <h3 className="research-result-title">{resultTitle(result)}</h3>
          <p className="research-result-source">{source.name}</p>
          <p>{resultSummary(result)}, <span role="status">{reviewStatus}</span></p>
          <div className="research-result-sections" role="group" aria-label="Result sections">
            <button type="button" aria-pressed={section === "review"} onClick={() => changeSection("review")}>Review</button>
            <button type="button" aria-pressed={section === "export"} onClick={() => changeSection("export")}>Export</button>
          </div>
          {section === "review" && <section aria-label="Review result">
            {result.kind === "controlled-method" && <ControlledMethodSummary key={`${snapshot.project.project_id}:${result.id}:${result.revision_hash}`} api={api} result={result}/>}
            {(result.kind === "annotation-agreement" || boundAgreement) && (() => {
              const agreementResult = result.kind === "annotation-agreement" ? result : boundAgreement!;
              return (
                <AnnotationAgreementSummary
                  key={`${snapshot.project.project_id}:${agreementResult.id}:${agreementResult.revision_hash}`}
                  api={api}
                  snapshot={snapshot}
                  result={agreementResult}
                  activeDifference={activeDifference}
                  showingParentRole={result.kind === "annotation-agreement" ? null : showingParentRole}
                  busy={busy || reviewPending}
                  onLocateDifference={onLocateDifference}
                  onReturnToAgreement={onReturnToAgreement}
                  onInspect={onSelectResult ? (id, revision) => { void report(async () => { const exact = snapshot.results.find(item => item.id === id && item.revision_hash === revision); if (!exact) throw new Error("This exact annotation input revision is unavailable. Restore it before inspection."); onSelectResult(exact); }, "Could not inspect the annotation input."); } : undefined}
                />
              );
            })()}
            {result.kind === "spatial-distance-bands" && <SpatialSummary value={result.spatial} api={api} result={result} />}
            {result.kind === "perinuclear-enrichment" && <PerinuclearResultSummary api={api} result={result} rows={rows} />}
            {volume && layers && <dl className="research-label-import-metadata" aria-label="Saved volume layers">
              {(["raw", "image", "scale"] as const).map(field => {
                const layer = layers[field], array = result.arrays?.[field];
                if (!layer || !array) return null;
                return <div key={field}><dt>{layer.role}</dt><dd>{[array.dtype, layer.unit].filter(Boolean).join(", ")}</dd></div>;
              })}
            </dl>}
            {!volume && rows.length > 0 && (
              <div className="research-result-summary-card">
                <div className="research-result-summary-header">
                  <h3>Quantitative summary</h3>
                  {onOpenPopulation && (
                    <button type="button" disabled={busy || reviewPending} onClick={onOpenPopulation}>
                      Explore in Statistics &amp; objects
                    </button>
                  )}
                </div>
                {result && result.object_count > rows.length && <p>First {rows.length} of {result.object_count} objects. Open Statistics &amp; objects for all.</p>}
                <dl className="research-stat-grid">
                  <div className="research-stat-item">
                    <dt className="research-stat-label">Rows</dt>
                    <dd className="research-stat-value">{rows.length}</dd>
                  </div>
                  {stats && stats.mean !== null && stats.min !== null && stats.max !== null && (
                    <>
                      <div className="research-stat-item">
                        <dt className="research-stat-label">Mean {stats.metric}</dt>
                        <dd className="research-stat-value">
                          {stats.mean}{stats.unit && <small title={stats.unit}>&nbsp;{populationDisplayUnit(stats.unit)}</small>}
                        </dd>
                      </div>
                      <div className="research-stat-item research-stat-item--range">
                        <dt className="research-stat-label">Range</dt>
                        <dd className="research-stat-value">
                          {stats.min} – {stats.max}{stats.unit && <small title={stats.unit}>&nbsp;{populationDisplayUnit(stats.unit)}</small>}
                        </dd>
                      </div>
                    </>
                  )}
                </dl>
                {stats?.incompatibleReason && (
                  <p className="research-stat-notice" role="status">
                    {stats.incompatibleReason}
                  </p>
                )}
                {stats && stats.excludedCount > 0 && (
                  <p className="research-stat-exclusion-note" role="status">
                    {stats.validCount} of {stats.totalCount} rows have finite numeric values; {stats.excludedCount} excluded from statistics ({stats.exclusionReason || "non-finite or missing values"}).
                  </p>
                )}
                <details className="research-preview-rows"><summary>Preview rows ({rows.length})</summary>
                  <ResultTable rows={rows} selected={selectedRow} onSelect={onSelectRow ?? (() => {})} />
                </details>
              </div>
            )}
            {!volume && rows.length === 0 && <p>No preview measurements for this revision.</p>}
            {!volume && rows.length === 0 && onOpenPopulation && <button type="button" disabled={busy || reviewPending} onClick={onOpenPopulation}>Explore in Statistics &amp; objects</button>}

            <div className="research-actions">
            <button
              disabled={busy || reviewPending || researcherReviewed(result)}
              onClick={() => void markReviewed()}
            >
              Mark reviewed
            </button>
            {!volume && onCompareIntensity && <button type="button" disabled={busy || reviewPending} onClick={onCompareIntensity}>Compare intensity</button>}
            {!volume && onCompareCells && <button type="button" disabled={busy || reviewPending} onClick={onCompareCells}>Inspect cells</button>}
            </div>
            <details className="research-result-details"><summary>Technical identity</summary>
              <dl className="research-label-import-metadata">
                <div><dt>Source</dt><dd>{source.name}</dd></div>
                <div><dt>Result ID</dt><dd>{result.id}</dd></div>
                <div><dt>Revision SHA-256</dt><dd>{result.revision_hash}</dd></div>
              </dl>
            {result.microsam && result.selection && <dl className="research-label-import-metadata" aria-label="µSAM prompt identity">
              <div><dt>Checkpoint</dt><dd>{isMicrosamId(result.microsam.model)
                ? MICROSAM_VARIANTS[result.microsam.model].file : "Unknown"}</dd></div>
              <div><dt>XYXY (zero-based pixel centres)</dt><dd>{result.microsam.prompt.xyxy.join(", ")}</dd></div>
              <div><dt>Source plane</dt><dd>Channel {result.selection.c + 1}, Z {result.selection.z + 1}, T {result.selection.t + 1}</dd></div>
              <div><dt>Native binary mask SHA-256</dt><dd>{result.microsam.mask_sha256}</dd></div>
            </dl>}
            {result.label_import && <details><summary>Imported label details</summary><dl className="research-label-import-metadata" aria-label="Label import identity">
              <div><dt>Label file</dt><dd>{result.label_import.file_name}</dd></div>
              <div><dt>Producer</dt><dd>{result.label_import.producer ? `${result.label_import.producer.name}${result.label_import.producer.version ? `, ${result.label_import.producer.version}` : ", version unknown"} (declared)` : "Unknown"}</dd></div>
              <div><dt>Import profile</dt><dd>{result.label_import.profile}, {result.label_import.original_dtype}, {result.label_import.shape.join(" × ")} {result.label_import.profile === "scalar-native-zyx/v1" ? "ZYX" : "YX"}</dd></div>
              {result.label_import.producer?.model && <div><dt>Declared model</dt><dd>{result.label_import.producer.model}</dd></div>}
              {result.label_import.producer?.mode && <div><dt>Declared mode</dt><dd>{result.label_import.producer.mode}</dd></div>}
              {result.label_import.handoff && <div><dt>Native TIFF handoff</dt><dd>{result.label_import.handoff.handoff_id}</dd></div>}
              <div><dt>Input SHA-256</dt><dd>{result.label_import.file_sha256}</dd></div>
              <div><dt>Upstream settings</dt><dd>Unknown</dd></div>
              {result.parent_id && <div><dt>Correction parent</dt><dd>{result.parent_id}</dd></div>}
            </dl></details>}
            </details>
            <ResultContextPanel api={api} result={result} />
            <ResearchReviewHistory api={api} result={result} />
          </section>}
          {section === "export" && <section aria-label="Export result data">
            {volume && <p>Includes saved layers and source and model provenance.</p>}
          <button
            disabled={busy || reviewPending || disposition !== "reviewed"}
            onClick={() =>
              void report(
                () => api.exportResult(result.id, result.revision_hash),
                "Could not export result.",
              )
            }
          >
            Export result
          </button>
            {!volume && api.planDataExport && <ScientificDataExportPanel draftControl={exportDraftControl} api={api} snapshot={snapshot} result={result} busy={busy || reviewPending} onSnapshot={onSnapshot} onSelectResult={onSelectResult} onOpenPopulation={onOpenPopulation} />}
          </section>}
        </>
      ) : <p>Choose a result to review or export.</p>}
      <details open={!result || undefined}>
        <summary>Study metadata</summary>
      {(
        [
          "sample",
          "condition",
          "biological_replicate",
          "plate",
          "well",
        ] as const
      ).map((key) => (
        <label key={key}>
          {{ sample: "Sample", condition: "Condition", biological_replicate: "Biological replicate", plate: "Plate", well: "Well" }[key]}
          <input
            aria-label={key}
            value={form[key] ?? ""}
            onChange={(event) =>
              setForm((old) => ({ ...old, [key]: event.target.value || null }))
            }
          />
        </label>
      ))}
      <button
        onClick={() =>
          void onSave({
            ...form,
            study: snapshot.project.title,
            sample: form.sample || source.name,
            condition: form.condition || "Unassigned",
          })
        }
      >
        <Save /> Save metadata
      </button>
      </details>
    </div>
  );
}
