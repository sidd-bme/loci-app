import type { ResearchDesktopApi } from "../shared/research-contracts";

const studyWrites = new Set([
  "stack_spots_export", "stack_spots_counts_export", "radial_profile_export", "particle_motion_export",
  "volume_contacts_export", "volume_region_export", "volume_relabel",
  "training_package_choose", "training_package_import", "training_package_export",
]);

/**
 * These actions take the main process study lock without replacing the document.
 * Flush the camera and volume scene first, then resume the same view even after
 * cancellation. Downloads and reads can continue while the camera moves.
 */
export function sameStudyActions(
  api: ResearchDesktopApi,
  withSavedView: <T>(action: () => Promise<T>) => Promise<T>,
) {
  function guarded<Args extends unknown[], T>(
    method: ((...args: Args) => Promise<T>) | undefined,
    needsLock?: (args: Args) => boolean,
  ) {
    if (!method) return undefined;
    return (...args: Args) => {
      const invoke = () => method.apply(api, args);
      return !needsLock || needsLock(args) ? withSavedView(invoke) : invoke();
    };
  }

  return {
    execute: (...args) => studyWrites.has(args[0])
      ? withSavedView(() => api.execute(...args)) : api.execute(...args),
    exportStudy: guarded(api.exportStudy),
    upgradeStudyCopy: guarded(api.upgradeStudyCopy),
    recoveryDiscard: guarded(api.recoveryDiscard),
    recoveryUndo: guarded(api.recoveryUndo),
    importLargeResult: guarded(api.importLargeResult),
    previewCytAssistRelink: guarded(api.previewCytAssistRelink),
    createAgentAccess: guarded(api.createAgentAccess),
    exportVisionHandoff: guarded(api.exportVisionHandoff),
    labelsImportPreview: guarded(api.labelsImportPreview),
    setupNativeZoo: guarded(api.setupNativeZoo, ([, mode]) => mode !== "download"),
    setupMicrosam: guarded(api.setupMicrosam, ([mode]) => mode !== "download"),
    setupInstanSeg: guarded(api.setupInstanSeg, ([mode]) => mode !== "download"),
    setupStarDist2D: guarded(api.setupStarDist2D, ([part]) => part !== "download"),
    chooseCarePlanariaArchive: guarded(api.chooseCarePlanariaArchive),
    setupPlantSeg: guarded(api.setupPlantSeg),
    setupTapenade: guarded(api.setupTapenade),
    setupSpotiflow: guarded(api.setupSpotiflow),
    importSpotiflow: guarded(api.importSpotiflow),
    saveSpotiflow: guarded(api.saveSpotiflow),
    importOrganoidGraph: guarded(api.importOrganoidGraph),
    saveOrganoidPositions: guarded(api.saveOrganoidPositions),
    convertStudyImage: guarded(api.convertStudyImage),
    exportUsamHandoff: guarded(api.exportUsamHandoff),
    importControlledMethod: guarded(api.importControlledMethod),
    reviewControlledMethodRights: guarded(api.reviewControlledMethodRights),
    chooseControlledMethodOutput: guarded(api.chooseControlledMethodOutput),
    exportControlledMethodInput: guarded(api.exportControlledMethodInput),
  } satisfies Partial<ResearchDesktopApi>;
}
