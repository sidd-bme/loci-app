import { requireSpotiflow3D } from "./shared/spotiflow3d";
import { requireSpecialist } from "./shared/specialists";
import { nativeZooKey } from "./shared/native-zoo";
import type { UpdateApi } from "./shared/update-api";
import type { ImageWindowApi } from "./shared/image-window-api";
import { contextBridge, ipcRenderer, webUtils } from "electron";
import { createDisplayInspectorOwnerApi } from "./display-inspector-bridge";
import { createPresentationOwnerApi } from "./presentation-bridge";
import { createStudyNavigatorOwnerApi } from "./study-navigator-bridge";
import { createAgentWorkspaceApi } from "./agent-workspace-preload";

import type { LociDesktopApi } from "./shared/contracts";
import type { ResearchDesktopApi, WindowsCudaApi } from "./shared/research-contracts";

const windowsCudaApi: WindowsCudaApi = {
  windowsCudaStatus: () => ipcRenderer.invoke("loci-research:windows-cuda-status"),
  windowsCudaPlan: () => ipcRenderer.invoke("loci-research:windows-cuda-plan"),
  installWindowsCuda: () => ipcRenderer.invoke("loci-research:windows-cuda-install"),
  windowsCudaProgress: () => ipcRenderer.invoke("loci-research:windows-cuda-progress"),
  cancelWindowsCuda: () => ipcRenderer.invoke("loci-research:windows-cuda-cancel"),
};

const api: LociDesktopApi = {
  ...(process.argv.includes("--loci-main-workspace") ? {
    readSystemUsage: () => ipcRenderer.invoke("loci:system-usage"),
    onComputeStudyChanged: (callback: () => void) => {
      const listener = () => callback();
      ipcRenderer.on("loci:compute-study-changed", listener);
      return () => { ipcRenderer.removeListener("loci:compute-study-changed", listener); };
    },
  } : {}),
  pickImages: () => ipcRenderer.invoke("loci:pick-images"),
  pickFolder: () => ipcRenderer.invoke("loci:pick-folder"),
  createProject: (manifest) =>
    ipcRenderer.invoke("loci:create-project", manifest),
  openProject: () => ipcRenderer.invoke("loci:open-project"),
  openRecentProject: (recentId) =>
    ipcRenderer.invoke("loci:open-recent-project", recentId),
  saveProject: (manifest, quitRequestId) =>
    ipcRenderer.invoke("loci:save-project", manifest, quitRequestId),
  confirmDiscardUnsavedProject: () =>
    ipcRenderer.invoke("loci:confirm-discard-unsaved-project"),
  listRecentProjects: () => ipcRenderer.invoke("loci:list-recent-projects"),
  listJobs: () => ipcRenderer.invoke("loci:list-jobs"),
  importDroppedFiles: (files) =>
    ipcRenderer.invoke(
      "loci:import-dropped-files",
      files.map((file) => webUtils.getPathForFile(file)).filter(Boolean),
    ),
  inspectSource: (sourceId) =>
    ipcRenderer.invoke("loci:inspect-source", sourceId),
  restoreProjectResult: (sourceId) =>
    ipcRenderer.invoke("loci:restore-project-result", sourceId),
  removeSource: (sourceId) =>
    ipcRenderer.invoke("loci:remove-source", sourceId),
  revealSource: (sourceId) =>
    ipcRenderer.invoke("loci:reveal-source", sourceId),
  discardResult: (sourceId, resultId) =>
    ipcRenderer.invoke("loci:discard-result", sourceId, resultId),
  discardAllResults: () => ipcRenderer.invoke("loci:discard-all-results"),
  deleteInstance: (sourceId, resultId, point) =>
    ipcRenderer.invoke("loci:delete-instance", sourceId, resultId, point),
  addPolygon: (sourceId, resultId, points) =>
    ipcRenderer.invoke("loci:add-polygon", sourceId, resultId, points),
  splitInstance: (sourceId, resultId, target, points) =>
    ipcRenderer.invoke(
      "loci:split-instance",
      sourceId,
      resultId,
      target,
      points,
    ),
  mergeInstances: (sourceId, resultId, first, second) =>
    ipcRenderer.invoke(
      "loci:merge-instances",
      sourceId,
      resultId,
      first,
      second,
    ),
  replaceInstanceBoundary: (sourceId, resultId, target, points) =>
    ipcRenderer.invoke(
      "loci:replace-instance-boundary",
      sourceId,
      resultId,
      target,
      points,
    ),
  getInstanceBoundary: (sourceId, resultId, target) =>
    ipcRenderer.invoke(
      "loci:get-instance-boundary",
      sourceId,
      resultId,
      target,
    ),
  paintMask: (sourceId, resultId, points, radiusPx) =>
    ipcRenderer.invoke("loci:paint-mask", sourceId, resultId, points, radiusPx),
  eraseMask: (sourceId, resultId, points, radiusPx) =>
    ipcRenderer.invoke("loci:erase-mask", sourceId, resultId, points, radiusPx),
  moveBoundaryVertex: (sourceId, resultId, target, vertices) =>
    ipcRenderer.invoke(
      "loci:move-boundary-vertex",
      sourceId,
      resultId,
      target,
      vertices,
    ),
  undoCorrection: (sourceId, resultId) =>
    ipcRenderer.invoke("loci:undo-correction", sourceId, resultId),
  redoCorrection: (sourceId, resultId) =>
    ipcRenderer.invoke("loci:redo-correction", sourceId, resultId),
  listProfiles: () => ipcRenderer.invoke("loci:list-profiles"),
  getCellposeStatus: (profileId) =>
    ipcRenderer.invoke("loci:cellpose-status", profileId),
  importCellposeModel: (profileId) =>
    ipcRenderer.invoke("loci:import-cellpose-model", profileId),
  downloadCellposeModel: (profileId) =>
    ipcRenderer.invoke("loci:download-cellpose-model", profileId),
  cancelCellposeDownload: (profileId) =>
    ipcRenderer.invoke("loci:cancel-cellpose-download", profileId),
  openCellposeModelPage: (profileId) =>
    ipcRenderer.invoke("loci:open-cellpose-model-page", profileId),
  openCellposeModelFolder: (profileId) =>
    ipcRenderer.invoke("loci:open-cellpose-model-folder", profileId),
  segment: (request) => ipcRenderer.invoke("loci:segment", request),
  createBatchRun: (request) =>
    ipcRenderer.invoke("loci:create-batch-run", request),
  listRecoverableBatchRuns: () =>
    ipcRenderer.invoke("loci:list-recoverable-batch-runs"),
  resumeBatchRun: (batchId) =>
    ipcRenderer.invoke("loci:resume-batch-run", batchId),
  beginBatchRunItem: (batchId, sourceId) =>
    ipcRenderer.invoke("loci:begin-batch-run-item", batchId, sourceId),
  completeBatchRunItem: (batchId, sourceId, resultId) =>
    ipcRenderer.invoke(
      "loci:complete-batch-run-item",
      batchId,
      sourceId,
      resultId,
    ),
  failBatchRunItem: (batchId, sourceId, failureSummary) =>
    ipcRenderer.invoke(
      "loci:fail-batch-run-item",
      batchId,
      sourceId,
      failureSummary,
    ),
  finishBatchRun: (batchId, cancelled) =>
    ipcRenderer.invoke("loci:finish-batch-run", batchId, cancelled),
  cancelAnalysis: () => ipcRenderer.invoke("loci:cancel-analysis"),
  exportResult: (sourceId, resultId, options) =>
    ipcRenderer.invoke("loci:export-result", sourceId, resultId, options),
  exportView: (sourceId, options) =>
    ipcRenderer.invoke("loci:export-view", sourceId, options),
  beginBatchExport: (options) =>
    ipcRenderer.invoke("loci:begin-batch-export", options),
  exportBatchResult: (batchId, sourceId, resultId) =>
    ipcRenderer.invoke("loci:export-batch-result", batchId, sourceId, resultId),
  finishBatchExport: (batchId, failures, cancelled) =>
    ipcRenderer.invoke(
      "loci:finish-batch-export",
      batchId,
      failures,
      cancelled,
    ),
  onImportRequested: (callback) => {
    const listener = () => callback();
    ipcRenderer.on("loci:import-requested", listener);
    return () => ipcRenderer.removeListener("loci:import-requested", listener);
  },
  onFolderImportRequested: (callback) => {
    const listener = () => callback();
    ipcRenderer.on("loci:folder-import-requested", listener);
    return () =>
      ipcRenderer.removeListener("loci:folder-import-requested", listener);
  },
  onOpenProjectRequested: (callback) => {
    const listener = () => callback();
    ipcRenderer.on("loci:open-project-requested", listener);
    return () =>
      ipcRenderer.removeListener("loci:open-project-requested", listener);
  },
  onSaveProjectRequested: (callback) => {
    const listener = () => callback();
    ipcRenderer.on("loci:save-project-requested", listener);
    return () =>
      ipcRenderer.removeListener("loci:save-project-requested", listener);
  },
  onJobsChanged: (callback) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      jobs: Parameters<typeof callback>[0],
    ) => callback(jobs);
    ipcRenderer.on("loci:jobs-changed", listener);
    return () => ipcRenderer.removeListener("loci:jobs-changed", listener);
  },
  onSettingsRequested: (callback) => {
    const listener = () => callback();
    ipcRenderer.on("loci:settings-requested", listener);
    return () =>
      ipcRenderer.removeListener("loci:settings-requested", listener);
  },
  onGuideRequested: (callback) => {
    const listener = () => callback();
    ipcRenderer.on("loci:guide-requested", listener);
    return () => ipcRenderer.removeListener("loci:guide-requested", listener);
  },
  onWorkspaceRequested: (callback) => {
    const listener = () => callback();
    ipcRenderer.on("loci:workspace-requested", listener);
    return () => ipcRenderer.removeListener("loci:workspace-requested", listener);
  },
  onEngineInvalidated: (callback) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      payload: { generation: number; message: string },
    ) => callback(payload);
    ipcRenderer.on("loci:engine-invalidated", listener);
    return () =>
      ipcRenderer.removeListener("loci:engine-invalidated", listener);
  },
  onQuitProjectSaveRequested: (callback) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      request: { requestId?: unknown },
    ) => {
      if (
        !request ||
        typeof request !== "object" ||
        Object.keys(request).length !== 1 ||
        typeof request.requestId !== "string" ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(
          request.requestId,
        )
      )
        return;
      const requestId = request.requestId;
      void Promise.resolve()
        .then(() => callback({ requestId }))
        .then((saved) => {
          ipcRenderer.send("loci:quit-project-save-completed", {
            requestId,
            status: saved === true ? "saved" : "failed",
          });
        })
        .catch(() => {
          ipcRenderer.send("loci:quit-project-save-completed", {
            requestId,
            status: "failed",
          });
        });
    };
    ipcRenderer.on("loci:quit-project-save-requested", listener);
    return () =>
      ipcRenderer.removeListener("loci:quit-project-save-requested", listener);
  },
  onQuitProjectSaveCancelled: (callback) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      request: { requestId?: unknown },
    ) => {
      if (
        !request ||
        typeof request !== "object" ||
        Object.keys(request).length !== 1 ||
        typeof request.requestId !== "string" ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(
          request.requestId,
        )
      )
        return;
      callback({ requestId: request.requestId });
    };
    ipcRenderer.on("loci:quit-project-save-cancelled", listener);
    return () =>
      ipcRenderer.removeListener("loci:quit-project-save-cancelled", listener);
  },
  updateSessionState: (state) => ipcRenderer.send("loci:session-state", state),
  requestQuit: () => ipcRenderer.send("loci:request-quit"),
  platform: process.platform,
};

contextBridge.exposeInMainWorld("loci", api);

const localCpuRuntimeSupported = (process.platform === "darwin" && process.arch === "arm64") ||
  (process.platform === "win32" && process.arch === "x64");
const researchApi: ResearchDesktopApi = {
  ...windowsCudaApi,
  importControlledMethod: () => ipcRenderer.invoke("loci-research:method-import"),
  reviewControlledMethodRights: (request) => ipcRenderer.invoke("loci-research:method-rights-review", request),
  chooseControlledMethodOutput: (request) => ipcRenderer.invoke("loci-research:method-output-grant", request),
  exportControlledMethodInput: (request) => ipcRenderer.invoke("loci-research:method-input-export", request),
  plantsegSupported: localCpuRuntimeSupported,
  plantsegStatus: () => ipcRenderer.invoke("loci-research:plantseg-status"),
  setupPlantSeg: part => ipcRenderer.invoke("loci-research:plantseg-setup", part),
  plantsegInstallPlan: () => ipcRenderer.invoke("loci-research:plantseg-install-plan"),
  installPlantSegRuntime: () => ipcRenderer.invoke("loci-research:plantseg-install-runtime"),
  installPlantSegModel: () => ipcRenderer.invoke("loci-research:plantseg-install-weights"),
  plantsegInstallProgress: () => ipcRenderer.invoke("loci-research:plantseg-install-progress"),
  cancelPlantSegInstall: () => ipcRenderer.invoke("loci-research:plantseg-install-cancel"),
  tapenadeSupported: localCpuRuntimeSupported,
  tapenadeStatus: () => ipcRenderer.invoke("loci-research:tapenade-status"),
  setupTapenade: part => ipcRenderer.invoke("loci-research:tapenade-setup", part),
  microsamStatus: (modelId) => modelId === undefined
    ? ipcRenderer.invoke("loci-research:microsam-status")
    : ipcRenderer.invoke("loci-research:microsam-status", modelId),
  spotiflow3DStatus: id => ipcRenderer.invoke("loci-research:spotiflow3d-status", requireSpotiflow3D(id)),
  installSpotiflow3D: id => ipcRenderer.invoke("loci-research:spotiflow3d-install", requireSpotiflow3D(id)),
  cancelSpotiflow3DDownload: id => ipcRenderer.invoke("loci-research:spotiflow3d-cancel-download", requireSpotiflow3D(id)),
  specialistStatus: id => ipcRenderer.invoke("loci-research:specialist-status", requireSpecialist(id)),
  setupSpecialist: id => ipcRenderer.invoke("loci-research:specialist-setup", requireSpecialist(id)),
  cancelSpecialistDownload: id => ipcRenderer.invoke("loci-research:specialist-cancel-download", requireSpecialist(id)),
  nativeZooStatus: model => ipcRenderer.invoke(`loci-research:${nativeZooKey(model)}-status`),
  setupNativeZoo: (model, mode) => ipcRenderer.invoke(`loci-research:${nativeZooKey(model)}-setup`, mode),
  cancelNativeZooDownload: model => ipcRenderer.invoke(`loci-research:${nativeZooKey(model)}-cancel-download`),
  carePlanariaStatus: () => ipcRenderer.invoke("loci-research:care-planaria-status"),
  chooseCarePlanariaArchive: () => ipcRenderer.invoke("loci-research:care-planaria-setup", "weights"),
  downloadCarePlanariaArchive: () => ipcRenderer.invoke("loci-research:care-planaria-setup", "download"),
  cancelCarePlanariaDownload: () => ipcRenderer.invoke("loci-research:care-planaria-cancel-download"),
  setupMicrosam: (mode, modelId) => modelId === undefined
    ? ipcRenderer.invoke("loci-research:microsam-setup", mode)
    : ipcRenderer.invoke("loci-research:microsam-setup", mode, modelId),
  cancelMicrosamDownload: (modelId) => modelId === undefined
    ? ipcRenderer.invoke("loci-research:microsam-cancel-download")
    : ipcRenderer.invoke("loci-research:microsam-cancel-download", modelId),
  instansegStatus: () => ipcRenderer.invoke("loci-research:instanseg-status"),
  setupInstanSeg: mode => ipcRenderer.invoke("loci-research:instanseg-setup", mode),
  cancelInstanSegDownload: () => ipcRenderer.invoke("loci-research:instanseg-download-cancel"),
  stardist2dSupported: localCpuRuntimeSupported,
  stardist2dStatus: modelId =>
    ipcRenderer.invoke("loci-research:stardist2d-status", ...(modelId === undefined ? [] : [modelId])),
  setupStarDist2D: (part, modelId) =>
    ipcRenderer.invoke("loci-research:stardist2d-setup", part, ...(modelId === undefined ? [] : [modelId])),
  cancelStarDist2DDownload: () => ipcRenderer.invoke("loci-research:stardist2d-download-cancel"),
  stardistInstallPlan: () => ipcRenderer.invoke("loci-research:stardist-install-plan"),
  installStarDistRuntime: () => ipcRenderer.invoke("loci-research:stardist-install-runtime"),
  installTapenadeModel: () => ipcRenderer.invoke("loci-research:stardist-install-tapenade-weights"),
  installStarDist2DModel: modelId =>
    ipcRenderer.invoke("loci-research:stardist-install-stardist2d-weights", ...(modelId === undefined ? [] : [modelId])),
  stardistInstallProgress: () => ipcRenderer.invoke("loci-research:stardist-install-progress"),
  cancelStarDistInstall: () => ipcRenderer.invoke("loci-research:stardist-install-cancel"),
  labelsImportPreview: (binding) => ipcRenderer.invoke("loci-research:labels-import-preview", binding),
  planStudyImage: (request) => ipcRenderer.invoke("loci-research:plan-study-image", request),
  convertStudyImage: (request) => ipcRenderer.invoke("loci-research:convert-study-image", request),
  exportUsamHandoff: (binding) => ipcRenderer.invoke("loci-research:usam-handoff-export", binding),
  listUsamHandoffs: () => ipcRenderer.invoke("loci-research:usam-handoffs"),
  openModelLibraryLink: (linkId) => ipcRenderer.invoke("loci-research:model-library-link", linkId),
  recipeResources: () => ipcRenderer.invoke("loci-research:recipe-resources"),
  computeTargets: (operation, request) => ipcRenderer.invoke("loci-research:compute-targets", operation, request),
  exportSourceView: (request) => ipcRenderer.invoke("loci-research:export-source-view", request),
  exportStatisticsFigure: (request) => ipcRenderer.invoke("loci-research:export-statistics-figure", request),
  exportVolumeFigure: (request) => ipcRenderer.invoke("loci-research:export-volume-figure", request),
  exportSourceAnnotations: (binding) => ipcRenderer.invoke("loci-research:export-source-annotations", binding),
  annotationDrafts: (request) => ipcRenderer.invoke("loci-research:annotation-drafts", request),
  importSourceAnnotations: (binding) => ipcRenderer.invoke("loci-research:import-source-annotations", binding),
  importLegacyProject: () => ipcRenderer.invoke("loci-research:import-legacy-project"),
  openImages: (kind = "files") => ipcRenderer.invoke("loci-research:open-images", kind),
  openVolumeImage: (previewRequestId) => previewRequestId === undefined
    ? ipcRenderer.invoke("loci-research:open-volume-image")
    : ipcRenderer.invoke("loci-research:open-volume-image", previewRequestId),
  ...(process.argv.includes("--loci-main-workspace") ? {
    onVolumeOpeningPreview: (listener: Parameters<NonNullable<ResearchDesktopApi["onVolumeOpeningPreview"]>>[0]) => {
      const channel = "loci-research:volume-opening-preview";
      const handler = (_event: Electron.IpcRendererEvent, value: Parameters<typeof listener>[0]) => listener(value);
      ipcRenderer.on(channel, handler);
      return () => { ipcRenderer.removeListener(channel, handler); };
    },
  } : {}),
  openDropped: (files) => ipcRenderer.invoke("loci-research:open-dropped",
    files.map((file) => webUtils.getPathForFile(file)), "files"),
  sessionState: () => ipcRenderer.invoke("loci-research:session-state"),
  newSession: () => ipcRenderer.invoke("loci-research:new-session"),
  tryExample: () => ipcRenderer.invoke("loci-research:try-example"),
  upgradeStudyCopy: () => ipcRenderer.invoke("loci-research:upgrade-study-copy"),
  saveAs: () => ipcRenderer.invoke("loci-research:save-as"),
  recoveryList: () => ipcRenderer.invoke("loci-research:recovery-list"),
  recoveryKeep: (sessionId, copy) => ipcRenderer.invoke("loci-research:recovery-keep", sessionId, copy),
  recoveryDiscard: (sessionId) => ipcRenderer.invoke("loci-research:recovery-discard", sessionId),
  recoveryUndo: (undoToken) => ipcRenderer.invoke("loci-research:recovery-undo", undoToken),
  cancelView: () => ipcRenderer.invoke("loci-research:cancel-view"),
  previewAcquisition: (request) => ipcRenderer.invoke("loci-research:acquisition-preview", request),
  openAcquisition: (selection) => ipcRenderer.invoke("loci-research:open-acquisition", selection),
  closeAcquisition: (id) => ipcRenderer.invoke("loci-research:close-acquisition", id),
  closeLifPreview: (id) => ipcRenderer.invoke("loci-research:close-lif-preview", id),
  measureLifRegion: (region) => ipcRenderer.invoke("loci-research:measure-lif-region", region),
  unmixLif: (request) => ipcRenderer.invoke("loci-research:unmix-lif", request),
  exportLifMaps: (request) => ipcRenderer.invoke("loci-research:export-lif-maps", request),
  inspectVendor: () => ipcRenderer.invoke("loci-research:vendor-inspect"),
  convertVendor: (request) => ipcRenderer.invoke("loci-research:vendor-convert", request),
  exportStudy: (includeCytAssist?: boolean, includeIndexed?: boolean) => ipcRenderer.invoke("loci-research:export-study", includeCytAssist, includeIndexed),
  exportCorrectionEffect: (receiptSha256) => ipcRenderer.invoke("loci-research:export-correction-effect", receiptSha256),
  importStudy: () => ipcRenderer.invoke("loci-research:import-study"),
  importLargeResult: (sourceId) => ipcRenderer.invoke("loci-research:import-large-result", sourceId),
  relinkSource: (sourceId, kind) => ipcRenderer.invoke("loci-research:relink-source", sourceId, kind),
  exportRecipe: (recipeId, sourceId) => ipcRenderer.invoke("loci-research:export-recipe", recipeId, sourceId),
  importRecipe: (bindings) => ipcRenderer.invoke("loci-research:import-recipe", bindings),
  exportVisionHandoff: (request, sourceSha256) =>
    ipcRenderer.invoke("loci-research:vision-handoff", request, sourceSha256),
  createAgentAccess: (request) =>
    ipcRenderer.invoke("loci-research:agent-access", request),
  revealAgentSetup: (policySha256) =>
    ipcRenderer.invoke("loci-research:reveal-agent-setup", policySha256),
  copyAgentLaunch: (policySha256) =>
    ipcRenderer.invoke("loci-research:copy-agent-launch", policySha256),
  copyAgentWorkspacePath: (policySha256) =>
    ipcRenderer.invoke("loci-research:copy-agent-workspace-path", policySha256),
  canOpenAgentHost: (policySha256) =>
    ipcRenderer.invoke("loci-research:can-open-agent-host", policySha256),
  openAgentHost: (policySha256) =>
    ipcRenderer.invoke("loci-research:open-agent-host", policySha256),
  controlAgentSession: (request) =>
    ipcRenderer.invoke("loci-research:agent-session-control", request),
  importModel: (workingBytes, recoveryModelId) =>
    ipcRenderer.invoke("loci-research:import-model", workingBytes, recoveryModelId),
  installNucleiModel: (workingBytes) => ipcRenderer.invoke("loci-research:install-nuclei-model", workingBytes),
  dynacellStatus: () => ipcRenderer.invoke("loci-research:dynacell-status"),
  installDynacell: (source) => ipcRenderer.invoke("loci-research:dynacell-install", source),
  cancelDynacellInstall: () => ipcRenderer.invoke("loci-research:dynacell-cancel-install"),
  importSpotiflow: (binding, model) => ipcRenderer.invoke("loci-research:spotiflow-import", binding, model),
  spotiflowStatus: modelId =>
    ipcRenderer.invoke("loci-research:spotiflow-status", ...(modelId === undefined ? [] : [modelId])),
  setupSpotiflow: (part, modelId) =>
    ipcRenderer.invoke("loci-research:spotiflow-setup", part, ...(modelId === undefined ? [] : [modelId])),
  spotiflowInstallPlan: () => ipcRenderer.invoke("loci-research:spotiflow-install-plan"),
  installSpotiflowRuntime: () => ipcRenderer.invoke("loci-research:spotiflow-install-runtime"),
  installSpotiflowModel: modelId =>
    ipcRenderer.invoke("loci-research:spotiflow-install-weights", ...(modelId === undefined ? [] : [modelId])),
  spotiflowInstallProgress: () => ipcRenderer.invoke("loci-research:spotiflow-install-progress"),
  cancelSpotiflowInstall: () => ipcRenderer.invoke("loci-research:spotiflow-install-cancel"),
  previewSpotiflow: (binding, modelId) => ipcRenderer.invoke("loci-research:execute", "spotiflow_preview",
    modelId === undefined ? binding : { ...binding, model_id: modelId }),
  saveSpotiflow: (binding, id, sha256, modelId) => ipcRenderer.invoke("loci-research:spotiflow-adopt",
    binding, id, sha256, ...(modelId === undefined ? [] : [modelId])),
  listSpotiflow: binding => ipcRenderer.invoke("loci-research:spotiflow-list", binding),
  spotiflowPoints: (binding, id, offset, limit) => ipcRenderer.invoke("loci-research:spotiflow-points", binding, id, offset, limit),
  spotiflowCounts: (binding, id, result, revision, offset, limit) => ipcRenderer.invoke("loci-research:spotiflow-counts", binding, id, result, revision, offset, limit),
  organoidPositionsStatus: () => ipcRenderer.invoke("loci-research:organoid-positions-status"),
  setupOrganoidPositions: mode => ipcRenderer.invoke("loci-research:organoid-positions-setup", mode),
  cancelOrganoidPositionsDownload: () => ipcRenderer.invoke("loci-research:organoid-positions-cancel-download"),
  revokeOrganoidPositionsPreview: key => ipcRenderer.invoke("loci-research:organoid-positions-revoke", key),
  saveOrganoidPositions: (request, id, sha256) => ipcRenderer.invoke("loci-research:organoid-positions-adopt", request, id, sha256),
  listOrganoidPositions: binding => ipcRenderer.invoke("loci-research:organoid-positions-list", binding),
  loadOrganoidPositions: (binding, id) => ipcRenderer.invoke("loci-research:organoid-positions-load", binding, id),
  importOrganoidGraph: (binding, first, origin) => ipcRenderer.invoke("loci-research:organoidtracker-import", binding, first, origin),
  listOrganoidGraphs: (binding) => ipcRenderer.invoke("loci-research:organoidtracker-list", binding),
  loadOrganoidGraph: (binding, id) => ipcRenderer.invoke("loci-research:organoidtracker-load", binding, id),
  readZarrTiles: (group, lane) => ipcRenderer.invoke("loci-research:zarr-display-tiles", group, lane),
  searchResults: (id, request) => ipcRenderer.invoke("loci-research:result-search", id, request),
  cancelResultSearch: id => ipcRenderer.invoke("loci-research:result-search-cancel", id),
  lineageReview: binding => ipcRenderer.invoke("loci-research:lineage-review", binding),
  appendLineageEdit: (binding, expected, action) => ipcRenderer.invoke("loci-research:lineage-append", binding, expected, action),
  exportLineageAudit: (binding, expected) => ipcRenderer.invoke("loci-research:lineage-export", binding, expected),
  openData: (...args) => ipcRenderer.invoke("loci-instrument:open", ...args),
  dropData: files => ipcRenderer.invoke("loci-instrument:drop-from-study", files.map(file => webUtils.getPathForFile(file))),
  instrumentRuns: study => ipcRenderer.invoke("loci-instrument:list", study),
  onAssayImageLookup: listener => {
    const handler = (_event: Electron.IpcRendererEvent, lookup: import("./shared/assay-image-lookup").AssayImageLookup | null) => listener(lookup);
    ipcRenderer.on("loci-instrument:assay-images", handler);
    return () => { ipcRenderer.removeListener("loci-instrument:assay-images", handler); };
  },
  checkAssayImageLookup: id => ipcRenderer.invoke("loci-instrument:check-images", id),
  onInstrumentStudyChanged: listener => {
    const handler = (_event: Electron.IpcRendererEvent, id: string) => listener(id);
    ipcRenderer.on("loci-instrument:study-changed", handler);
    return () => { ipcRenderer.removeListener("loci-instrument:study-changed", handler); };
  },
  openMolecular: (...args) => ipcRenderer.invoke("loci-molecular:open", ...args),
  openCytometry: () => ipcRenderer.invoke("loci-cytometry:open"),
  onMolecularStudyChanged: listener => {
    const handler = (_event: Electron.IpcRendererEvent, id: string) => listener(id);
    ipcRenderer.on("loci-molecular:study-changed", handler);
    return () => { ipcRenderer.removeListener("loci-molecular:study-changed", handler); };
  },
  onMolecularLocation: listener => {
    const handler = (_event: Electron.IpcRendererEvent, value: import("./shared/molecular").MolecularLocation) => listener(value);
    ipcRenderer.on("loci-molecular:location", handler);
    return () => { ipcRenderer.removeListener("loci-molecular:location", handler); };
  },
  listCytAssistSections: () => ipcRenderer.invoke("loci-research:cytassist-list"),
  getCytAssistView: () => ipcRenderer.invoke("loci-research:cytassist-get-view"),
  saveCytAssistView: (request) => ipcRenderer.invoke("loci-research:cytassist-save-view", request),
  importCytAssistSection: (request) => ipcRenderer.invoke("loci-research:cytassist-import", request),
  cancelCytAssistImport: () => ipcRenderer.invoke("loci-research:cytassist-cancel-import"),
  previewCytAssistRelink: (id) => ipcRenderer.invoke("loci-research:cytassist-relink-preview", id),
  applyCytAssistRelink: (token) => ipcRenderer.invoke("loci-research:cytassist-relink-apply", token),
  searchCytAssistFeatures: (request) => ipcRenderer.invoke("loci-research:cytassist-search", request),
  getCytAssistGene: (request, scope) => scope
    ? ipcRenderer.invoke("loci-research:cytassist-gene", request, scope)
    : ipcRenderer.invoke("loci-research:cytassist-gene", request),
  cancelCytAssistGene: (scope) => ipcRenderer.invoke("loci-research:cytassist-cancel-gene", scope),
  findCytAssistRegions: (request, readId) => ipcRenderer.invoke("loci-research:cytassist-find-regions", request, readId),
  cancelCytAssistRegionSearch: (readId) => ipcRenderer.invoke("loci-research:cytassist-cancel-region-search", readId),
  lookupCytAssistSpot: (request) => ipcRenderer.invoke("loci-research:cytassist-lookup", request),
  listCytAssistRegions: (request) => ipcRenderer.invoke("loci-research:cytassist-regions", request),
  getCytAssistRegion: (request) => ipcRenderer.invoke("loci-research:cytassist-region", request),
  exportCytAssistRegion: (request) => ipcRenderer.invoke("loci-research:cytassist-region-export", request),
  mindGrabSupported: localCpuRuntimeSupported,
  mindGrabRuntimeStatus: () => ipcRenderer.invoke("loci-research:mindgrab-runtime-status"),
  installMindGrabRuntime: () => ipcRenderer.invoke("loci-research:mindgrab-install-runtime"),
  cancelMindGrabDownload: () => ipcRenderer.invoke("loci-research:mindgrab-cancel-download"),
  extractBrain: (selection) => ipcRenderer.invoke("loci-research:mindgrab-extract", selection),
  previewVolumeModel: (model, request, key) => ipcRenderer.invoke("loci-research:volume-model-preview", model, request, key),
  runVirtualStain: (request) => ipcRenderer.invoke("loci-research:virtual-stain", request),
  cancelNucleiModelInstall: () => ipcRenderer.invoke("loci-research:cancel-nuclei-model-install"),
  importOriginalTissueModel: (profileId) => ipcRenderer.invoke("loci-research:import-original-tissue-model", profileId),
  tissueModelProfiles: () => ipcRenderer.invoke("loci-research:tissue-model-profiles"),
  downloadOriginalTissueModel: (profileId) => ipcRenderer.invoke("loci-research:download-original-tissue-model", profileId),
  importTissueModel: (profileId) => ipcRenderer.invoke("loci-research:import-tissue-model", profileId),
  getTissueModelImportStatus: (profileId) => ipcRenderer.invoke("loci-research:tissue-model-import-status", profileId),
  cancelTissueModelImport: (profileId) => ipcRenderer.invoke("loci-research:cancel-tissue-model-import", profileId),
  createStudy: () => ipcRenderer.invoke("loci-research:create"),
  openStudy: () => ipcRenderer.invoke("loci-research:open"),
  getSnapshot: () => ipcRenderer.invoke("loci-research:snapshot"),
  getActivity: (projectId, cursor) => ipcRenderer.invoke("loci-research:activity", projectId, cursor),
  getStudyStorage: (projectId) => ipcRenderer.invoke("loci-research:study-storage", projectId),
  updateWorkspace: (request) => ipcRenderer.invoke("loci-research:workspace-visibility", request),
  reorderSources: (request) => ipcRenderer.invoke("loci-research:source-order", request),
  addSources: (kind) => ipcRenderer.invoke("loci-research:import", kind),
  execute: (operation, request, options) => options === undefined
    ? ipcRenderer.invoke("loci-research:execute", operation, request)
    : ipcRenderer.invoke("loci-research:execute", operation, request, options),
  submitBatch: (tasks) => ipcRenderer.invoke("loci-research:batch-submit", tasks),
  runBatchJob: (batchId, jobId) =>
    ipcRenderer.invoke("loci-research:batch-run", batchId, jobId),
  resumeBatch: (batchId) =>
    ipcRenderer.invoke("loci-research:batch-resume", batchId),
  retryBatch: (batchId) =>
    ipcRenderer.invoke("loci-research:batch-retry", batchId),
  exportBatch: (bindings, options) =>
    ipcRenderer.invoke("loci-research:batch-export", bindings, options),
  exportReviewPackage: (bindings, options) =>
    ipcRenderer.invoke("loci-research:review-package-export", bindings, options),
  planDataExport: (request, key) => ipcRenderer.invoke("loci-research:data-export-plan", request, key),
  planSpatialDensityExport: (reportId, key) => ipcRenderer.invoke("loci-research:spatial-density-export-plan", reportId, key),
  exportSpatialDensityReport: (reportId, planHash, key) => ipcRenderer.invoke("loci-research:spatial-density-export-package", reportId, planHash, key),
  planWoundClosureExport: (reportId, key) => ipcRenderer.invoke("loci-research:wound-closure-export-plan", reportId, key),
  exportWoundClosureReport: (reportId, planHash, key) => ipcRenderer.invoke("loci-research:wound-closure-export-package", reportId, planHash, key),
  planCellTableExport: (id, key) => ipcRenderer.invoke("loci-research:cell-table-export-plan", id, key),
  exportCellTable: (id, hash, key) => ipcRenderer.invoke("loci-research:cell-table-export-package", id, hash, key),
  exportPairedComparison: binding => ipcRenderer.invoke("loci-research:export-paired-comparison", binding),
  exportCellPopulation: (binding) => ipcRenderer.invoke("loci-research:export-cell-population", binding),
  planIntensityExport: (reportId, key) => ipcRenderer.invoke("loci-research:intensity-export-plan", reportId, key),
  exportIntensityReport: (reportId, planHash, key) => ipcRenderer.invoke("loci-research:intensity-export-package", reportId, planHash, key),
  exportDataPackage: (planJson, key) => ipcRenderer.invoke("loci-research:data-export-package", planJson, key),
  cancelDataExport: (key) => ipcRenderer.invoke("loci-research:data-export-cancel", key),
  reviewResult: (id, revision, disposition) =>
    ipcRenderer.invoke("loci-research:review", id, revision, disposition),
  exportWorkingLayers: (id, revision) => ipcRenderer.invoke("loci-research:export-working-layers", id, revision),
  exportResult: (id, revision, workflowRunId) =>
    workflowRunId === undefined
      ? ipcRenderer.invoke("loci-research:export", id, revision)
      : ipcRenderer.invoke("loci-research:export", id, revision, workflowRunId),
  cancelJob: (id) => ipcRenderer.invoke("loci-research:cancel", id),
};
contextBridge.exposeInMainWorld("lociResearch", researchApi);

const imageWindows: ImageWindowApi = {
  state: () => ipcRenderer.invoke("loci-image:state"),
  open: (sourceId, seed, options) => options === undefined
    ? ipcRenderer.invoke("loci-image:open", sourceId, seed)
    : ipcRenderer.invoke("loci-image:open", sourceId, seed, options),
  arrange: (targets) => ipcRenderer.invoke("loci-image:arrange", targets),
  restore: () => ipcRenderer.invoke("loci-image:restore"),
  close: (target) => ipcRenderer.invoke("loci-image:close", target),
  closeAll: () => ipcRenderer.invoke("loci-image:close-all"),
  reopen: (target) => ipcRenderer.invoke("loci-image:reopen", target),
  pin: (target) => ipcRenderer.invoke("loci-image:pin", target),
  focus: (target) => ipcRenderer.invoke("loci-image:focus", target),
  fullscreen: (target, value) => ipcRenderer.invoke("loci-image:fullscreen", target, value),
  publish: (target, presentation) => ipcRenderer.invoke("loci-image:publish", target, presentation),
  presentation: () => ipcRenderer.invoke("loci-image:presentation"),
  interact: (target, interaction) => ipcRenderer.invoke("loci-image:interact", target, interaction),
  execute: (target, operation, request, options) => ipcRenderer.invoke("loci-image:execute", target, operation, request, options),
  readZarrTiles: (target, group, lane) => ipcRenderer.invoke("loci-image:zarr-display-tiles", target, group, lane),
  cancel: (target) => ipcRenderer.invoke("loci-image:cancel", target),
  exportFigure: (target, request) => ipcRenderer.invoke("loci-image:export-figure", target, request),
  onState: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, state: Parameters<typeof listener>[0]) => listener(state);
    ipcRenderer.on("loci-image:state-changed", handler);
    return () => ipcRenderer.removeListener("loci-image:state-changed", handler);
  },
  onPresentation: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, state: Parameters<typeof listener>[0]) => listener(state);
    ipcRenderer.on("loci-image:presentation-changed", handler);
    return () => ipcRenderer.removeListener("loci-image:presentation-changed", handler);
  },
  onInteraction: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, state: Parameters<typeof listener>[0]) => listener(state);
    ipcRenderer.on("loci-image:interaction", handler);
    return () => ipcRenderer.removeListener("loci-image:interaction", handler);
  },
};
contextBridge.exposeInMainWorld("lociImageWindows", imageWindows);
contextBridge.exposeInMainWorld("lociAgentWorkspace", createAgentWorkspaceApi(ipcRenderer));

if (process.argv.includes("--loci-main-workspace")) {
  const setup: import("./shared/setup").SetupApi = {
    preferences: () => ipcRenderer.invoke("loci:setup:preferences"),
    read: () => ipcRenderer.invoke("loci:setup:read"),
    save: choice => ipcRenderer.invoke("loci:setup:save", choice),
    runtime: action => ipcRenderer.invoke("loci:setup:runtime", action),
    cancel: () => ipcRenderer.invoke("loci:setup:cancel"),
    models: () => ipcRenderer.invoke("loci:setup:models"),
    storage: () => ipcRenderer.invoke("loci:setup:storage"),
    downloads: () => ipcRenderer.invoke("loci:setup:downloads"),
    importModel: notes => ipcRenderer.invoke("loci:setup:import", notes),
    checkModel: digest => ipcRenderer.invoke("loci:setup:check", digest),
    useModel: digest => ipcRenderer.invoke("loci:setup:use", digest),
    onProgress: callback => {
      const listener = (_event: Electron.IpcRendererEvent, progress: Parameters<typeof callback>[0]) => callback(progress);
      ipcRenderer.on("loci:setup:progress", listener);
      return () => { ipcRenderer.removeListener("loci:setup:progress", listener); };
    },
  };
  contextBridge.exposeInMainWorld("lociSetup", setup);
  contextBridge.exposeInMainWorld("lociDisplayInspectorOwner", createDisplayInspectorOwnerApi(ipcRenderer));
  if (process.isMainFrame) {
    contextBridge.exposeInMainWorld("lociPresentationOwner", createPresentationOwnerApi(ipcRenderer));
  }
  contextBridge.exposeInMainWorld("lociStudyNavigatorOwner", createStudyNavigatorOwnerApi(ipcRenderer));
  const updates: UpdateApi = {
    getState: () => ipcRenderer.invoke("loci:updates:state"),
    configure: (channel, automatic) => ipcRenderer.invoke("loci:updates:configure", channel, automatic),
    check: () => ipcRenderer.invoke("loci:updates:check"),
    openRelease: (tag) => ipcRenderer.invoke("loci:updates:release", tag),
    download: (tag) => ipcRenderer.invoke("loci:updates:download", tag),
    verify: (tag) => ipcRenderer.invoke("loci:updates:verify", tag),
    onChange: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, state: Parameters<typeof callback>[0]) => callback(state);
      ipcRenderer.on("loci:updates:changed", listener);
      return () => { ipcRenderer.removeListener("loci:updates:changed", listener); };
    },
    onRequested: (callback) => {
      const listener = () => callback();
      ipcRenderer.on("loci:updates:requested", listener);
      return () => { ipcRenderer.removeListener("loci:updates:requested", listener); };
    },
  };
  contextBridge.exposeInMainWorld("lociUpdates", updates);
}
