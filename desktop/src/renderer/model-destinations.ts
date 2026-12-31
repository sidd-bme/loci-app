import { isSpotiflow3D, spotiflow3DSourceIssue } from "../shared/spotiflow3d";
import { isSpecialist, specialist, specialistSourceIssue } from "../shared/specialists";
import type { ModelLibraryWorkbenchRouteKind, ModelLibrarySelectionId } from "../shared/model-library";
import type { ResearchDesktopApi, ResearchSelection, ResearchSource } from "../shared/research-contracts";
import { nativeZooSourceIssue } from "../shared/native-zoo";
import { carePlanariaSourceIssue } from "../shared/care-planaria";
import { instanSegTarget } from "../shared/instanseg";
import { plantSegSource } from "../shared/plantseg";
import { tapenadeTarget } from "../shared/tapenade";
import { stardist2DTarget } from "../shared/stardist2d";
import { organoidPositionsTarget } from "../shared/organoid-positions";
import { mindGrabUnavailable } from "../shared/mindgrab";
import { atlasLabelTarget, type AtlasLabelRoute } from "./ResearchLabelsImportPanel";

export const isAtlasLabelRoute = (route: ModelLibraryWorkbenchRouteKind): route is AtlasLabelRoute =>
  route === "labels-import-volume" || route === "labels-import" || route === "labels-usam-handoff";

/** Search and Model Zoo share these navigation checks. Execution still requires model preflight. */
export function modelDestinations({
  source, api, shownSelection, dimensions, planeIssue, sourceChanged, labelSelectionLocked,
  following, switching,
}: {
  source: ResearchSource | null;
  api: ResearchDesktopApi;
  shownSelection: ResearchSelection;
  dimensions: { t: number } | null;
  planeIssue: string | null;
  sourceChanged: boolean;
  labelSelectionLocked: boolean;
  following: boolean;
  switching: () => boolean;
}) {
  const resolveAtlasLabelTarget = (route: AtlasLabelRoute) => {
    if (!source) return route === "labels-import-volume"
      ? "Open a scalar Z stack with at least two planes." : "Open a native scalar image.";
    if (sourceChanged) return "Reopen Model Zoo for the newly selected source.";
    if (following) return "Turn off Follow assistant display to choose a label import target.";
    if (labelSelectionLocked || switching()) return "Wait for the current operation and source display to finish.";
    return atlasLabelTarget(route, source, shownSelection);
  };
  const zooRouteUnavailable = (route: ModelLibraryWorkbenchRouteKind, id?: ModelLibrarySelectionId) => {
    if (sourceChanged) return "Reopen Model Zoo for the newly selected source.";
    if (route === "specialist" || route === "compare-tracks") {
      if (!isSpecialist(id) || !api.specialistStatus || !api.setupSpecialist)
        return "This installation does not include the model runner.";
      if (following || labelSelectionLocked || switching()) return "Wait for the active image or take control of the display.";
      if (route === "compare-tracks") return source ? null : "Open a study with a saved track.";
      return source ? specialistSourceIssue(specialist(id), source, shownSelection) :
        specialist(id).family === "histology" ? "Open a calibrated RGB image." : "Open an original image and select a channel.";
    }
    if (route === "open-restored-volume") return null;
    if (route === "livecell-segment" || route === "embryo-boundary") {
      if (!source) return route === "embryo-boundary" ? "Open a membrane-labelled embryo volume." : "Open a phase-contrast field.";
      if (!api.nativeZooStatus || !api.setupNativeZoo) return "This installation does not provide the native model.";
      if (labelSelectionLocked || switching())
        return "Wait for the current image or take control of the display.";
      return nativeZooSourceIssue(route === "embryo-boundary" ? "embryo" : "livecell", source, shownSelection);
    }
    if (route === "care-planaria-restore") {
      if (!source) return "Open a low-light planarian fluorescence Z stack.";
      if (!api.carePlanariaStatus || api.tapenadeSupported === false) return "CARE requires the shared CPU runtime on Windows x64 or an Apple silicon Mac.";
      if (labelSelectionLocked || switching())
        return "Wait for the active source or take control of the image.";
      return carePlanariaSourceIssue(source, { ...shownSelection, level: 0 });
    }
    if (route === "microsam-segment") {
      if (!source) return "Open a native microscopy image.";
      if (labelSelectionLocked || switching())
        return "Wait for the active source or take control of the image.";
      return null;
    }
    if (route === "instanseg-segment") {
      if (!source) return "Open a native fluorescence image.";
      if (!api.instansegStatus || !api.setupInstanSeg || !api.cancelInstanSegDownload) return "InstanSeg is unavailable in this runtime.";
      if (labelSelectionLocked || switching())
        return "Wait for the active source or take control of the image.";
      const target = instanSegTarget(source, { ...shownSelection, z_stop: undefined }, [shownSelection.c]);
      return typeof target === "string" ? target : null;
    }
    if (route === "plantseg-segment") {
      if (!source) return "Open an original confocal cell-wall stack.";
      if (api.plantsegSupported === false) return "The CPU decoder requires Windows x64 or macOS 14 or later on Apple silicon.";
      if (!api.plantsegStatus || !api.setupPlantSeg) return "PlantSeg is unavailable in this runtime.";
      if (labelSelectionLocked || switching())
        return "Wait for the active source or take control of the image.";
      const grid = plantSegSource(source, shownSelection);
      return typeof grid === "string" ? grid : null;
    }
    if (route === "tapenade-segment") {
      if (!source) return "Open a calibrated native nuclear fluorescence stack.";
      if (api.tapenadeSupported === false) return "The verified CPU runtime requires Windows x64 or an Apple silicon Mac.";
      if (!api.tapenadeStatus || !api.setupTapenade) return "This runtime cannot run the Tapenade profile.";
      if (labelSelectionLocked || switching())
        return "Wait for the active source or take control of the image.";
      const target = tapenadeTarget(source, shownSelection);
      return typeof target === "string" ? target : null;
    }
    if (route === "stardist2d-segment") {
      if (!source) return "Open a native scalar 2D nuclear fluorescence image.";
      if (api.stardist2dSupported === false) return "The verified CPU runtime requires Windows x64 or an Apple silicon Mac.";
      if (!api.stardist2dStatus || !api.setupStarDist2D) return "This runtime cannot run the StarDist 2D profile.";
      if (labelSelectionLocked || switching())
        return "Wait for the active source or take control of the image.";
      const target = stardist2DTarget(source, { ...shownSelection, z_stop: undefined });
      return typeof target === "string" ? target : null;
    }
    if (route === "spotiflow-points" && isSpotiflow3D(id)) {
      if (!source) return "Open a calibrated scalar Z stack.";
      if (following || labelSelectionLocked || switching()) return "Wait for the active image or take control of the display.";
      if (!api.spotiflow3DStatus) return "Spotiflow 3D is unavailable in this engine.";
      return spotiflow3DSourceIssue(source, shownSelection);
    }
    if (route === "spotiflow-points") {
      if (!source || planeIssue) return planeIssue ?? "Open a native scalar image.";
      if (!api.previewSpotiflow && !api.importSpotiflow) return "The spot detector is unavailable in this runtime.";
      if (labelSelectionLocked || switching())
        return "Wait for the active source or take control of the image.";
      return null;
    }
    if (isAtlasLabelRoute(route)) {
      const target = resolveAtlasLabelTarget(route);
      return typeof target === "string" ? target : null;
    }
    if (route === "mindgrab-extract") return api.mindGrabSupported && api.extractBrain
      ? mindGrabUnavailable(source ?? undefined) : "This runtime requires Windows x64 or an Apple silicon Mac.";
    if (route === "organoid-positions") {
      if (!source) return "Open a calibrated 3D nuclear fluorescence time series.";
      if (!api.organoidPositionsStatus) return "This installation does not provide native OrganoidTracker.";
      if (labelSelectionLocked || switching())
        return "Wait for the active source or take control of the image.";
      const target = organoidPositionsTarget(source, shownSelection);
      return typeof target === "string" ? target : null;
    }
    if (route === "temporal-tracking" && (!source || !dimensions || dimensions.t <= 1))
      return "Open a calibrated time series to inspect a lineage.";
    return source && dimensions ? null : "Open an image first to configure this tool in the inspector.";
  };
  return { resolveAtlasLabelTarget, zooRouteUnavailable };
}
