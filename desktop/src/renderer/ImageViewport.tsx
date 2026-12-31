import { placeMasks, presentationCaption, type DisplayMatch, type PresentedMasks, type PresentationLane, type PresentationStream } from "./presentation-stream";
import { boxMaskCanvas, type BoxMaskLayer } from "./microsam-comparison";
import { stackHit, stackPlane, type StackPointOverlay } from "./stack-spots";
import { sameSpotPlane, spotPlane, type SpotiflowPreview, type SpotPointOverlay } from "../shared/spotiflow";
import { GripVertical, Maximize, Minus, PanelBottom, PanelTop, Plus, Scan } from "lucide-react";
import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { TILE_GROUP_LIMIT } from "../shared/zarr-display-tiles";
import type { DisplayChannel } from "../shared/display-inspector-api";
import type { ResearchDesktopApi, ResearchSelection, ResearchSource } from "../shared/research-contracts";
import { alignPixelGrid, boundedCamera, displayTileStack, fitCamera, imageExtent, screenToSource, sourceLevels,
  sourceToScreen, viewerPlaneKey, visibleTiles, zoomCamera, type Camera, type Tile } from "./viewer-camera";
import { sourcePointToResultPixel, type ResolvedResultPlaneOverlay } from "./result-plane-overlay";
import {
  hitTestViewportSpot,
  type ViewportSpotItem,
  type ViewportSpotOverlay,
} from "./cytassist-overlay";
import { sanitizeRendererError } from "./ContextHelp";
import { drawSmoothSourceTile } from "./smooth-source-tiles";
import type { CorrectionPreview } from "./ResearchCorrectionPanel";
import {
  createPlaneNavigationState,
  formatPlaneNavigationStatus,
  recordLatencySample,
  DEFAULT_PLANE_POLICY_CONFIG,
  type PlaneNavigationState,
} from "./plane-navigation";
import "./ImageViewport.css";

const DEFAULT_STAGE_BACKGROUND = "#151515";

export type ViewerChannel = DisplayChannel;
export type DisplaySamplingMode = "auto" | "nearest" | "smooth";
export type ImagePoint = { x: number; y: number };
export type AnnotationTool = "navigate" | "point" | "line" | "polygon" | "freehand" | "rectangle" | "transect";
export type EpidermalTransectMetadata = {
  schema: "loci.epidermal-transect/v1";
  class: "suprapapillary" | "ridge-base" | "custom";
  upper_boundary: string;
  lower_boundary: string;
  orientation_rule: string;
  exclusions: string;
  review: {
    status: "approved" | "unverified";
    reviewer: string | null;
  };
};
export type ImageAnnotation = {
  id: string; kind: "point" | "line" | "polygon" | "rectangle";
  points: ImagePoint[]; label: string; color: string; z: number; t: number;
  transect?: EpidermalTransectMetadata;
};

/** Presentation only: legacy class markers remain in saved labels. */
export function annotationDisplayLabel(annotation: Pick<ImageAnnotation, "label" | "transect">) {
  const prefix = annotation.label.match(/^\[transect:(suprapapillary|ridge-base|custom)\]\s*/u);
  const transectClass = annotation.transect?.class ?? prefix?.[1];
  const label = prefix ? annotation.label.slice(prefix[0].length) : annotation.label;
  const fallback = transectClass === "suprapapillary" ? "Suprapapillary transect"
    : transectClass === "ridge-base" ? "Ridge-base transect" : "Custom transect";
  return { label: label || (transectClass ? fallback : ""), isTransect: Boolean(transectClass) };
}

type CachedTile = { tile: Tile; image: HTMLImageElement; bytes: number; maxEdge?: number };
type Pan = { origin: Camera; dx: number; dy: number; frame?: number };
type DisplayedPlane = {
  z: number | null; t: number | null; isMatching: boolean; isPreview: boolean;
  analysisPreviewDrawn: boolean; labelsDrawn: boolean;
};
const CACHE_BYTES = 64 * 1024 ** 2;
const OVERVIEW_KEY = "overview";

function smoothSource(mode: DisplaySamplingMode, nativeZoom: number) {
  return mode === "smooth" || (mode === "auto" && nativeZoom < 1);
}

function sameCamera(a: Camera, b: Camera) {
  return a.x === b.x && a.y === b.y && a.scale === b.scale;
}

function samplingReadout(nativeZoom: number, smoothed: boolean, withAnalysisPreview: boolean, labels: boolean) {
  const method = smoothed ? "smoothed" : "nearest pixel";
  if (withAnalysisPreview) return `Source, ${method}`;
  const sampling = nativeZoom < 1 ? `Reduced, ${method}` : nativeZoom > 1.01 ? `Beyond native, ${method}`
    : smoothed ? "Smoothed" : "Nearest pixel";
  if (!labels) return sampling;
  return smoothed ? `${sampling} image, nearest-pixel labels` : `${sampling} for image and labels`;
}

function loadedImage(uri: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    if (!uri.startsWith("data:image/png;base64,")) return reject(new Error("Invalid image response"));
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("Could not decode the image view"));
    image.src = uri;
  });
}

type ImageViewportProps = {
  api: Pick<ResearchDesktopApi, "execute" | "readZarrTiles">; source: ResearchSource; selection: ResearchSelection;
  presentation?: PresentationStream;
  presentationTitle?: string;
  linkedTarget?: Camera;
  presentationLane?: PresentationLane;
  displayMatch?: DisplayMatch;
  presentationMasks?: PresentedMasks;
  channels: ViewerChannel[]; projection?: "plane" | "max" | "mean";
  onError: (message: string) => void; onPoint?: (point: ImagePoint) => void;
  annotations?: ImageAnnotation[]; draft?: ImagePoint[]; showRegion?: boolean;
  nativeRegion?: Pick<ResearchSelection, "x" | "y" | "width" | "height"> | null; nativeRegionLabel?: string;
  drawingMode?: AnnotationTool; onDraftChange?: (points: ImagePoint[]) => void;
  onClearAnnotationDraft?: () => void;
  boxMaskLayer?: BoxMaskLayer | null;
  overrideImage?: string | null;
  resultOverlay?: ResolvedResultPlaneOverlay | null;
  onResultPoint?: (point: { u: number; v: number }) => void;
  resultDrawing?: (CorrectionPreview & { points: Array<{ u: number; v: number }> }) | null;
  resultCentroid?: { u: number; v: number } | null;
  resultGroupCentroids?: Array<{ u: number; v: number }>;
  detectedPoints?: SpotPointOverlay | StackPointOverlay | { preview: SpotiflowPreview; rows: SpotiflowPreview["rows"]; selected: null } | null;
  spotOverlay?: ViewportSpotOverlay | null;
  onSpotClick?: (spot: ViewportSpotItem | null, point: ImagePoint) => void;
  initialCamera?: Camera | null; controlledCamera?: Camera | null;
  /** Keep the linked camera fixed across independent pane layout changes. */
  cameraLinked?: boolean;
  onCamera?: (camera: Camera) => void;
  /** Explicit navigation only. Applying a peer camera or resizing does not emit a gesture. */
  onCameraGesture?: (camera: Camera) => void;
  onViewportSize?: (size: { width: number; height: number }) => void;
  onViewReady?: (key: string) => void;
  /** Reports an exact overlay only after its verified bitmap was drawn on this source grid. */
  onResultRendered?: (key: string | null) => void;
  onRegion?: (region: { x: number; y: number; width: number; height: number }) => void;
  paused?: boolean;
  showScaleBar?: boolean; showNavigator?: boolean;
  /** Compact panes share the dimensions readout with transient loading controls. */
  dockedControls?: boolean | "compact";
  /** Stable main-process scheduling identity for this viewport instance. */
  requestLane?: string;
  /** Right overlay inset (e.g. translucent inspector sidebar) for visible centering */
  overlayRight?: number;
  displaySampling?: DisplaySamplingMode;
  onDisplaySamplingChange?: (sampling: DisplaySamplingMode) => void;
  /** Called on click when navigating to pick objects */
  onObjectClick?: (point: { x: number; y: number }) => void;
  onRelinkSource?: () => void;
  relinkBusy?: boolean;
};

export const ImageViewport = memo(function ImageViewport(props: ImageViewportProps) {
  return props.source.locator_state === "relink-required"
    ? <UnlinkedImage {...props} />
    : <PixelViewport {...props} />;
});

function UnlinkedImage({ source, onRelinkSource, paused, relinkBusy, onViewReady, onResultRendered }: ImageViewportProps) {
  useLayoutEffect(() => {
    onViewReady?.("");
    onResultRendered?.(null);
  }, [source.id, source.sha256, onViewReady, onResultRendered]);
  return <div className="image-viewport" aria-label={`Image viewer: ${source.name}`} data-viewer-source={source.id} data-prepared="false">
    <div className="image-view-unavailable" role="status">
      <p>This source needs an exact local copy. Saved results remain available.</p>
      {onRelinkSource && <button type="button" disabled={paused || relinkBusy} onClick={onRelinkSource}>Relink exact source</button>}
    </div>
  </div>;
}

function PixelViewport({ api, source, selection, channels, projection = "plane",
  onError, onPoint, annotations = [], draft = [], drawingMode = "navigate", onDraftChange, onClearAnnotationDraft,
  showRegion = false, nativeRegion = null, nativeRegionLabel, boxMaskLayer = null, overrideImage = null,
  resultOverlay = null, onResultPoint, resultDrawing = null, resultCentroid = null, resultGroupCentroids = [],
  spotOverlay = null, onSpotClick, detectedPoints = null,
  initialCamera = null, controlledCamera = null, cameraLinked = false, onCamera, onCameraGesture, onViewportSize, onViewReady, onResultRendered, onRegion, paused = false,
  showScaleBar = true, showNavigator = true, dockedControls = false, requestLane, overlayRight = 0,
  displaySampling, onDisplaySamplingChange,
  onObjectClick,
  presentation, presentationLane = "image", presentationMasks, displayMatch, linkedTarget, presentationTitle,
}: ImageViewportProps) {
  const generatedLane = `image-viewport-${useId().replace(/[^a-z0-9_-]/giu, "").toLowerCase()}`;
  const viewerLane = requestLane ?? generatedLane;
  const extent = useMemo(() => imageExtent(source), [source]);
  const insets = useMemo(() => ({ right: overlayRight }), [overlayRight]);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [localCamera, setCamera] = useState<Camera>(initialCamera ?? { x: extent.width / 2, y: extent.height / 2, scale: 1 });
  const [fitted, setFitted] = useState(!initialCamera);
  // Plan and paint the receiving pane in the same commit as the gesture. Retain
  // its own bounded view when the link breaks or the user takes over this pane.
  const peerCamera = useMemo(() => cameraLinked && controlledCamera && size.width > 0 && size.height > 0
    ? boundedCamera(controlledCamera, extent, size, insets) : null,
    [cameraLinked, controlledCamera, extent, size, insets]);
  const navigationCamera = peerCamera && !sameCamera(peerCamera, localCamera) ? peerCamera : localCamera;
  if (navigationCamera !== localCamera) setCamera(navigationCamera);
  const latestCamera = useRef(navigationCamera);
  useLayoutEffect(() => {
    if (peerCamera) latestCamera.current = peerCamera;
  }, [peerCamera]);
  const applyCamera = useCallback((next: Camera) => {
    if (sameCamera(latestCamera.current, next)) return;
    latestCamera.current = next;
    setCamera(next);
  }, []);
  const commitNavigation = useCallback((next: Camera, fit = false) => {
    setFitted(fit);
    applyCamera(next);
    onCameraGesture?.(next);
  }, [applyCamera, onCameraGesture]);
  const [uncontrolledDisplaySampling, setUncontrolledDisplaySampling] = useState<DisplaySamplingMode>("auto");
  const activeDisplaySampling: DisplaySamplingMode = dockedControls
    ? (displaySampling ?? uncontrolledDisplaySampling)
    : "auto";
  const selectDisplaySampling = useCallback((next: DisplaySamplingMode) => {
    if (displaySampling === undefined) setUncontrolledDisplaySampling(next);
    onDisplaySamplingChange?.(next);
  }, [displaySampling, onDisplaySamplingChange]);
  const [loading, setLoading] = useState(false);
  const [prepared, setPrepared] = useState(false);
  const [settled, setSettled] = useState(true);
  const settledRef = useRef(true);
  const [viewStopped, setViewStopped] = useState<string | null>(null);
  const stoppedRef = useRef(false);
  const latestDrain = useRef<() => Promise<void>>(async () => {});
  const paintedScope = useRef("");
  const reusablePaintGeometry = useRef("");
  const [cacheLimited, setCacheLimited] = useState(false);
  const settledTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const prevPlaneRef = useRef<{ sourceScope: string; projection: string; z: number; t: number } | null>(null);
  const policyState = useRef<PlaneNavigationState>(createPlaneNavigationState(1024));
  const scopePlanes = useRef<Map<string, { z: number; t: number }>>(new Map());
  const [displayedPlane, setDisplayedPlane] = useState<DisplayedPlane | null>(null);
  const displayedPlaneRef = useRef<DisplayedPlane | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [dockAtBottom, setDockAtBottom] = useState(true);
  const [toolsPosition, setToolsPosition] = useState<{ x: number; y: number } | null>(null);
  const [navPosition, setNavPosition] = useState<{ x: number; y: number } | null>(null);
  const [navWidth, setNavWidth] = useState(130);
  const navDrag = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  const navResizeDrag = useRef<{ startX: number; startWidth: number } | null>(null);
  const [regionDraft, setRegionDraft] = useState<ImagePoint[]>([]);
  const [draftClosed, setDraftClosed] = useState(false);
  const [draftLimitReached, setDraftLimitReached] = useState(false);
  const toolsDrag = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  const frame = useRef<HTMLDivElement>(null), canvas = useRef<HTMLCanvasElement>(null);
  const smoothTileScratch = useRef<HTMLCanvasElement | null>(null);
  const stageBackground = useRef(DEFAULT_STAGE_BACKGROUND);
  const visibleChannelKey = channels
    .filter((ch) => ch.visible && (ch.opacity ?? 1) > 0)
    .map((ch) => ch.channel)
    .sort((a, b) => a - b);
  const toneScope = JSON.stringify([
    source.id, source.sha256, source.locator_state,
    selection.t, selection.z, selection.c,
    projection, projection === "plane" ? null : selection.z_stop,
    visibleChannelKey,
  ]);
  const sourceScope = JSON.stringify([source.id, source.sha256, source.locator_state, selection.c, projection, channels]);
  const cache = useRef<{
    scope: string;
    sourceScope: string;
    toneScope: string;
    tiles: Map<string, CachedTile>;
    recentScopes: Map<string, Map<string, CachedTile>>;
    bytes: number;
    lastRenderedScope: string;
  }>({
    scope: "",
    sourceScope: "",
    toneScope: "",
    tiles: new Map(),
    recentScopes: new Map(),
    bytes: 0,
    lastRenderedScope: "",
  });
  const syncCacheBytes = () => {
    if (frame.current) frame.current.dataset.cacheBytes = String(cache.current.bytes);
  };
  const removeTile = (key: string) => {
    const state = cache.current;
    const item = state.tiles.get(key);
    if (!item) return;
    state.bytes -= item.bytes;
    state.tiles.delete(key);
    if (!state.tiles.size) state.recentScopes.delete(state.scope);
    syncCacheBytes();
  };
  const admitTile = (targetScope: string, key: string, item: CachedTile, visible: Set<string>) => {
    const state = cache.current;
    if (state.scope !== targetScope) return false;
    const oldBytes = state.tiles.get(key)?.bytes ?? 0;
    const fits = () => state.bytes - oldBytes + item.bytes <= CACHE_BYTES;
    for (const [otherScope, tiles] of state.recentScopes) {
      if (fits()) break;
      if (otherScope === targetScope) continue;
      for (const tile of tiles.values()) state.bytes -= tile.bytes;
      state.recentScopes.delete(otherScope);
      scopePlanes.current.delete(otherScope);
      if (state.lastRenderedScope === otherScope) state.lastRenderedScope = "";
    }
    for (const candidate of [...state.tiles.keys()]) {
      if (fits()) break;
      if (candidate !== key && candidate !== OVERVIEW_KEY && candidate !== "preview" && !visible.has(candidate)) removeTile(candidate);
    }
    // Overview/explicit analysis previews take priority over detail, including visible detail.
    if (key === OVERVIEW_KEY || key === "preview") {
      for (const candidate of [...state.tiles.keys()]) {
        if (fits()) break;
        if (candidate !== key && candidate !== OVERVIEW_KEY && candidate !== "preview") removeTile(candidate);
      }
    }
    if (!fits()) {
      syncCacheBytes();
      setCacheLimited(true);
      return false;
    }
    removeTile(key);
    state.tiles.set(key, item);
    state.recentScopes.set(targetScope, state.tiles);
    state.bytes += item.bytes;
    syncCacheBytes();
    return true;
  };
  const budgetPlanTiles = (tiles: readonly Tile[]) => {
    const available = CACHE_BYTES - (cache.current.tiles.get(OVERVIEW_KEY)?.bytes ?? 4 * 1024 ** 2)
      - (cache.current.tiles.get("preview")?.bytes ?? 0);
    let plannedBytes = 0;
    return tiles.filter((tile) => {
      plannedBytes += tile.width * tile.height * 4;
      return plannedBytes <= available;
    });
  };
  const resultOverlayImage = useRef<{ key: string; image: HTMLImageElement } | null>(null);
  const request = useRef<{ scope: string; queue: Tile[]; plannedKeys: Set<string>; overview: boolean; running: boolean; generation: number }>({ scope: "", queue: [], plannedKeys: new Set(), overview: true, running: false, generation: 0 });
  const drag = useRef<{ pointerId: number; x: number; y: number; camera: Camera; pan?: Pan; moved: boolean;
    button: number; region?: typeof onRegion; scientificScope?: string; stack?: string; vertex?: number; annotation?: { mode: "rectangle" | "freehand";
      start: ImagePoint; points: ImagePoint[]; previous: ImagePoint[]; lastClientX: number; lastClientY: number } } | null>(null);
  const endDrag = useCallback(() => {
    const state = drag.current;
    if (!state) return;
    drag.current = null;
    if (state.pan?.frame !== undefined) cancelAnimationFrame(state.pan.frame);
    const element = frame.current;
    if (element?.hasPointerCapture?.(state.pointerId)) element.releasePointerCapture?.(state.pointerId);
  }, []);
  const panCamera = useCallback(({ origin, dx, dy }: Pan) => boundedCamera({
    ...origin, x: origin.x - dx / origin.scale, y: origin.y - dy / (origin.scale * extent.aspectY),
  }, extent, size, insets), [extent, size, insets]);
  const flushPan = (pan: Pan) => {
    const next = panCamera(pan);
    if (!sameCamera(next, latestCamera.current)) commitNavigation(next);
  };
  const navigate = useCallback((update: (previous: Camera) => Camera, fit = false) => {
    // Compose a wheel or keyboard command with the latest drag position. A
    // later frame or pointer release must never undo the newer command.
    const pan = drag.current?.pan;
    const previous = pan?.frame !== undefined ? panCamera(pan) : latestCamera.current;
    if (pan) endDrag();
    commitNavigation(update(previous), fit);
  }, [commitNavigation, endDrag, panCamera]);
  useLayoutEffect(() => () => {
    if (drag.current?.pan) endDrag();
  }, [endDrag, cameraLinked, viewerLane, paused, drawingMode, size, insets]);
  useLayoutEffect(() => {
    // A follower becoming the driver loses controlledCamera mid-drag.
    if (controlledCamera && drag.current?.pan) endDrag();
  }, [endDrag, controlledCamera?.x, controlledCamera?.y, controlledCamera?.scale]);
  const drawFrame = useRef(0);
  const alive = useRef(true);
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const dpr = window.devicePixelRatio || 1;
  const camera = useMemo(() => smoothSource(activeDisplaySampling, navigationCamera.scale * dpr)
    ? navigationCamera : alignPixelGrid(navigationCamera, size, extent, dpr),
    [activeDisplaySampling, navigationCamera, size, extent, dpr]);
  const scope = JSON.stringify([source.id, source.sha256, source.locator_state, selection.t,
    selection.z, selection.c, projection, projection === "plane" ? null : selection.z_stop, channels]);
  const registeredPlane = detectedPoints && ("stack" in detectedPoints ? stackPlane : spotPlane)(source, selection, projection);
  const pointPlane = detectedPoints && ("stack" in detectedPoints ? detectedPoints.plane :
    "preview" in detectedPoints ? detectedPoints.preview.binding : detectedPoints.table);
  const planePoints = registeredPlane && typeof registeredPlane !== "string" && pointPlane && sameSpotPlane(registeredPlane, pointPlane) ? detectedPoints : null;
  const plan = useMemo(() => visibleTiles(source, camera, size, dpr, { projection }), [source, camera, size, dpr, projection]);
  // The canvas edges already delimit the whole native plane. Explicit model bounds stay visible.
  const showCrop = showRegion && (selection.level !== 0 || selection.x !== 0 || selection.y !== 0 ||
    selection.width !== extent.width || selection.height !== extent.height);
  const boxMask = useMemo(() => {
    if (!boxMaskLayer || projection !== "plane" || overrideImage || resultOverlay) return null;
    const { source_id, source_sha256, selection: plane } = boxMaskLayer.current.request;
    if (source_id !== source.id || source_sha256 !== source.sha256 || plane.width !== extent.width ||
        plane.height !== extent.height || plane.c !== selection.c || plane.t !== selection.t || plane.z !== selection.z) return null;
    return boxMaskCanvas(boxMaskLayer);
  }, [boxMaskLayer, projection, overrideImage, resultOverlay, source.id, source.sha256, extent.width, extent.height,
      selection.c, selection.t, selection.z]);
  const current = useRef({ plan, camera, size, extent, scope, sourceScope, toneScope, channels, projection,
    presentation, presentationLane, presentationMasks, presentationTitle, displayMatch, linked: linkedTarget, navigationCamera, displaySampling: activeDisplaySampling, annotations, draft, regionDraft,
    draftClosed, drawingMode, selection, showRegion: showCrop, nativeRegion, nativeRegionLabel, boxMask, resultOverlay, resultDrawing, resultCentroid, resultGroupCentroids, spotOverlay, planePoints });
  current.current = { plan, camera, size, extent, scope, sourceScope, toneScope, channels, projection,
    presentation, presentationLane, presentationMasks, presentationTitle, displayMatch, linked: linkedTarget, navigationCamera, displaySampling: activeDisplaySampling, annotations, draft, regionDraft,
    draftClosed, drawingMode, selection, showRegion: showCrop, nativeRegion, nativeRegionLabel, boxMask, resultOverlay, resultDrawing, resultCentroid, resultGroupCentroids, spotOverlay, planePoints };

  const draw = useCallback(() => {
    cancelAnimationFrame(drawFrame.current);
    drawFrame.current = requestAnimationFrame(() => {
      const surface = canvas.current;
      if (!surface) return;
      delete surface.dataset.detectedTable;
      delete surface.dataset.detectedStack;
      delete surface.dataset.countedObject;
      delete surface.dataset.detectedPreview;
      delete surface.dataset.detectedCount;
      delete surface.dataset.detectedSelected;
      const state = current.current;
      const ratio = window.devicePixelRatio || 1;
      const autoSmoothed = state.camera.scale * ratio < 1;
      const sourceSmoothed = smoothSource(state.displaySampling, state.camera.scale * ratio);
      const paintGeometry = JSON.stringify([state.camera, state.size, state.extent, ratio, stageBackground.current, sourceSmoothed]);
      // Retain already painted source pixels during a plane replacement. Re-uploading
      // the unchanged fallback canvas competes with input at exactly the wrong time.
      // Any camera, size, source/display or overlay change takes the normal draw path.
      if (cache.current.scope === state.scope && cache.current.tiles.size === 0 &&
          (cache.current.sourceScope === state.sourceScope || cache.current.toneScope === state.toneScope) && cache.current.lastRenderedScope &&
          reusablePaintGeometry.current === paintGeometry && displayedPlaneRef.current &&
          !state.annotations.length && !state.draft.length && !state.regionDraft.length &&
          !state.resultOverlay && !state.boxMask && !state.spotOverlay && !state.planePoints && !state.showRegion && !state.nativeRegion && state.drawingMode === "navigate") {
        paintedScope.current = "";
        displayedPlaneRef.current = { ...displayedPlaneRef.current, isMatching: false };
        setDisplayedPlane(previous => previous?.isMatching ? { ...previous, isMatching: false } : previous);
        setPrepared(false);
        onViewReady?.("");
        onResultRendered?.(null);
        state.presentation?.paint(state.presentationLane, null);
        return;
      }
      const width = Math.max(1, Math.round(state.size.width * ratio));
      const height = Math.max(1, Math.round(state.size.height * ratio));
      if (surface.width !== width || surface.height !== height) { surface.width = width; surface.height = height; }
      const context = surface.getContext("2d", { alpha: false });
      if (!context) { state.presentation?.paint(state.presentationLane, null); return; }
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      context.fillStyle = stageBackground.current;
      context.fillRect(0, 0, state.size.width, state.size.height);

      let displayedTiles = cache.current.scope === state.scope ? cache.current.tiles : undefined;
      let isFallback = false;
      let fallbackScope = "";

      if (!displayedTiles?.size && (cache.current.sourceScope === state.sourceScope || cache.current.toneScope === state.toneScope) && cache.current.lastRenderedScope) {
        const fallback = cache.current.recentScopes.get(cache.current.lastRenderedScope);
        if (fallback && fallback.size > 0) {
          displayedTiles = fallback;
          isFallback = true;
          fallbackScope = cache.current.lastRenderedScope;
        }
      }

      if (!displayedTiles?.size) {
        paintedScope.current = "";
        displayedPlaneRef.current = null;
        setDisplayedPlane(null);
        setPrepared(false);
        onViewReady?.("");
        onResultRendered?.(null);
        state.presentation?.paint(state.presentationLane, null);
        return;
      }

      if (!isFallback && cache.current.tiles.size > 0) {
        cache.current.lastRenderedScope = state.scope;
      }

      let dispZ: number | null = null;
      let dispT: number | null = null;
      if (isFallback) {
        const fallbackPlane = scopePlanes.current.get(fallbackScope);
        dispZ = fallbackPlane ? fallbackPlane.z : null;
        dispT = fallbackPlane ? fallbackPlane.t : null;
      } else {
        dispZ = state.selection.z;
        dispT = state.selection.t;
      }

      const isMatchingPlane = !isFallback && dispZ === state.selection.z && (state.selection.t === undefined || dispT === state.selection.t);
      const currentOverview = isMatchingPlane ? cache.current.tiles.get(OVERVIEW_KEY) : null;
      const isCoarsePreview = Boolean(
        currentOverview?.maxEdge &&
        currentOverview.maxEdge < 1024 &&
        currentOverview.maxEdge < Math.max(state.extent.width, state.extent.height)
      );

      let analysisPreviewDrawn = false;
      const tiles = displayTileStack(displayedTiles, state.plan.tiles, OVERVIEW_KEY);
      for (const item of tiles) {
        const { tile, image } = item;
        const point = sourceToScreen(state.camera, state.size, state.extent, tile.left, tile.top);
        const w = tile.sourceWidth * state.camera.scale, h = tile.sourceHeight * state.camera.scale * state.extent.aspectY;
        if (point.x >= state.size.width || point.y >= state.size.height || point.x + w <= 0 || point.y + h <= 0) continue;
        const preview = tile.key === "preview";
        context.imageSmoothingEnabled = preview ? autoSmoothed : sourceSmoothed;
        if (state.displaySampling === "smooth" && !autoSmoothed && !preview && tile.key !== OVERVIEW_KEY) {
          drawSmoothSourceTile(context, item, displayedTiles, smoothTileScratch, point.x, point.y, w, h, ratio);
        } else {
          context.drawImage(image, point.x, point.y, w, h);
        }
        if (preview) analysisPreviewDrawn = true;
      }
      context.imageSmoothingEnabled = sourceSmoothed;
      reusablePaintGeometry.current = !state.annotations.length && !state.draft.length &&
        !state.regionDraft.length && !state.resultOverlay && !state.boxMask && !state.spotOverlay && !state.planePoints && !state.showRegion && !state.nativeRegion &&
        !tiles.some(item => item.tile.key === "preview") ? paintGeometry : "";
      if (isMatchingPlane && !analysisPreviewDrawn && state.boxMask) {
        const origin = sourceToScreen(state.camera, state.size, state.extent, 0, 0);
        context.save();
        context.imageSmoothingEnabled = false;
        context.drawImage(state.boxMask, origin.x, origin.y,
          state.boxMask.width * state.camera.scale, state.boxMask.height * state.camera.scale * state.extent.aspectY);
        context.restore();
      }
      const overlay = state.resultOverlay;
      const overlayImage = resultOverlayImage.current;
      const backdrop = state.presentationMasks && isMatchingPlane && currentOverview && !analysisPreviewDrawn &&
        overlay && overlayImage?.key === overlay.key ? state.presentation?.copySource(surface) : null;
      let labelsDrawn = false;
      if (isMatchingPlane && overlay && overlayImage?.key === overlay.key) {
        const origin = sourceToScreen(state.camera, state.size, state.extent, overlay.left, overlay.top);
        context.save();
        context.imageSmoothingEnabled = false;
        context.globalAlpha = overlay.opacity;
        context.drawImage(overlayImage.image, origin.x, origin.y,
          overlay.width * state.camera.scale,
          overlay.height * state.camera.scale * state.extent.aspectY);
        context.restore();
        context.imageSmoothingEnabled = sourceSmoothed;
        labelsDrawn = true;
      }
      const previous = displayedPlaneRef.current;
      if (!previous || previous.z !== dispZ || previous.t !== dispT || previous.isMatching !== isMatchingPlane ||
          previous.isPreview !== isCoarsePreview || previous.analysisPreviewDrawn !== analysisPreviewDrawn ||
          previous.labelsDrawn !== labelsDrawn) {
        const nextPlane = { z: dispZ, t: dispT, isMatching: isMatchingPlane, isPreview: isCoarsePreview,
          analysisPreviewDrawn, labelsDrawn };
        displayedPlaneRef.current = nextPlane;
        setDisplayedPlane(nextPlane);
      }
      paintedScope.current = isMatchingPlane && currentOverview ? state.scope : "";
      setPrepared(Boolean(paintedScope.current));
      onViewReady?.(paintedScope.current ? viewerPlaneKey(source, state.selection) : "");
      onResultRendered?.(labelsDrawn && overlay ? overlay.key : null);
      const point = (p: ImagePoint) => sourceToScreen(state.camera, state.size, state.extent, p.x, p.y);
      const outline = (points: ImagePoint[], color: string, closed: boolean, label?: string, labelHalo = false) => {
        if (!points.length) return;
        context.strokeStyle = color; context.fillStyle = color; context.lineWidth = 1.5;
        context.beginPath();
        points.forEach((p, i) => { const q = point(p); i ? context.lineTo(q.x, q.y) : context.moveTo(q.x, q.y); });
        if (closed) context.closePath();
        context.stroke();
        const first = point(points[0]);
        if (points.length === 1) { context.beginPath(); context.arc(first.x, first.y, 4, 0, Math.PI * 2); context.stroke(); }
        if (label) {
          context.font = "12px system-ui";
          // Keep labels attached to visible corners. Never pin an offscreen shape's title to the image.
          const labelWidth = context.measureText?.(label)?.width ?? 0;
          const labelX = first.x >= 0 && first.x <= state.size.width
            ? Math.max(4, Math.min(first.x + 7, state.size.width - labelWidth - 4)) : first.x + 7;
          const labelY = first.y >= 0 && first.y < 22 ? first.y + 17 : first.y - 7;
          if (labelHalo) {
            context.save();
            context.strokeStyle = "#151515"; context.lineWidth = 3; context.lineJoin = "round";
            context.fillStyle = "#ffffff";
            context.strokeText(label, labelX, labelY);
            context.fillText(label, labelX, labelY);
            context.restore();
          } else context.fillText(label, labelX, labelY);
        }
      };
      if (isMatchingPlane && (state.showRegion || state.nativeRegion)) {
        const level = sourceLevels(source).find((item) => item.index === state.selection.level);
        const sx = state.nativeRegion ? 1 : level?.sx ?? 1, sy = state.nativeRegion ? 1 : level?.sy ?? 1;
        const { x, y, width: w, height: h } = state.nativeRegion ?? state.selection;
        context.setLineDash([5, 4]);
        outline([{ x: x * sx, y: y * sy }, { x: (x + w) * sx, y: y * sy },
          { x: (x + w) * sx, y: (y + h) * sy }, { x: x * sx, y: (y + h) * sy }], "#ffd36a", true, state.nativeRegion ? state.nativeRegionLabel : "Analysis region");
        context.setLineDash([]);
      }
      const layer = state.spotOverlay;
      const spots = isMatchingPlane && layer && layer.sourceId === source.id && layer.sourceSha256 === source.sha256 &&
        layer.width === state.extent.width && layer.height === state.extent.height ? layer : null;
      const activeZ = isMatchingPlane ? state.selection.z : dispZ;
      const activeT = isMatchingPlane ? state.selection.t : dispT;
      if (activeZ !== null && activeZ !== undefined) {
        for (const item of state.annotations) {
          // These two boundaries have their own line styles. Avoid drawing overlapping labels twice.
          if (spots?.regionBoundary &&
              (item.id === spots.regionAnnotationId || item.id === spots.comparisonAnnotationId)) continue;
          if (item.z === activeZ && (activeT === null || activeT === undefined || item.t === activeT)) {
            const display = annotationDisplayLabel(item);
            outline(item.points, item.color, item.kind === "polygon" || item.kind === "rectangle",
              display.label, display.isTransect);
          }
        }
      }
      if (isMatchingPlane) {
        const draftPoints = state.drawingMode === "rectangle" && state.draft.length === 2
          ? [state.draft[0], { x: state.draft[1].x, y: state.draft[0].y },
            state.draft[1], { x: state.draft[0].x, y: state.draft[1].y }]
          : state.draft;
        outline(draftPoints, "#ffd36a", (state.drawingMode === "rectangle" && draftPoints.length === 4) ||
          (state.drawingMode === "polygon" && state.draftClosed) ||
          (state.drawingMode === "freehand" && draftPoints.length >= 3 && !drag.current?.annotation));
        if (state.drawingMode === "polygon" && state.draft.length && !state.draftClosed) {
          const start = point(state.draft[0]);
          context.beginPath(); context.arc(start.x, start.y, 5, 0, Math.PI * 2); context.stroke();
        }
        outline(state.regionDraft, "#ffd36a", true);
      }
      if (isMatchingPlane && overlay && overlayImage?.key === overlay.key) {
        const resultPoint = (p: { u: number; v: number }) => ({
          x: overlay.left + (p.u + 0.5) / overlay.pixelWidth * overlay.width,
          y: overlay.top + (p.v + 0.5) / overlay.pixelHeight * overlay.height,
        });
        const drawing = state.resultDrawing;
        if (drawing) {
          const points = drawing.points.map(resultPoint);
          if (drawing.kind === "polygon") outline(points, "#ffd36a", points.length >= 3);
          if (drawing.kind === "vertices") {
            context.setLineDash([4, 4]); outline(drawing.sourceVertices.map(resultPoint), "#d9c99a", true);
            context.setLineDash([]); outline(points, "#ffd36a", true);
            points.forEach((p, index) => {
              const q = point(p); context.beginPath(); context.arc(q.x, q.y, index === drawing.selectedIndex ? 5 : 3, 0, Math.PI * 2);
              context.fillStyle = index === drawing.selectedIndex ? "#ffd36a" : "#151515";
              context.strokeStyle = "#ffd36a"; context.fill(); context.stroke();
            });
          }
          if (drawing.kind === "seeds") for (const seed of [...drawing.savedSeeds, ...drawing.points])
            outline([resultPoint(seed)], "#ffd36a", false);
          if (drawing.kind === "brush") {
            outline(points, "#ffd36a", false);
            for (const p of points) {
              const q = point(p);
              context.strokeStyle = "#ffd36a"; context.fillStyle = "rgba(255,207,92,0.25)";
              context.beginPath();
              context.ellipse(q.x, q.y,
                drawing.radiusU * overlay.width / overlay.pixelWidth * state.camera.scale,
                drawing.radiusV * overlay.height / overlay.pixelHeight * state.camera.scale * state.extent.aspectY,
                0, 0, Math.PI * 2);
              context.fill(); context.stroke();
            }
          }
        }
        if (state.resultGroupCentroids.length) {
          context.save(); context.beginPath(); context.strokeStyle = "#ffd36a"; context.lineWidth = 2;
          for (const centroid of state.resultGroupCentroids) {
            const c = point(resultPoint(centroid));
            if (c.x < -5 || c.y < -5 || c.x > state.size.width + 5 || c.y > state.size.height + 5) continue;
            context.moveTo(c.x - 4, c.y); context.lineTo(c.x + 4, c.y);
            context.moveTo(c.x, c.y - 4); context.lineTo(c.x, c.y + 4);
          }
          context.stroke(); context.restore();
        }
        if (overlay.radial) {
          const origin = point({ x: overlay.left, y: overlay.top });
          context.save();
          context.translate(origin.x, origin.y);
          context.scale(overlay.width / overlay.pixelWidth * state.camera.scale,
            overlay.height / overlay.pixelHeight * state.camera.scale * state.extent.aspectY);
          context.globalAlpha = 0.6;
          for (const [runs, colour] of [[overlay.radial.centre, "#fff1c4"], [overlay.radial.ring, "#42e5ce"]] as const) {
            context.fillStyle = colour;
            context.beginPath();
            for (const run of runs) context.rect(...run);
            context.fill();
          }
          context.restore();
        } else if (state.resultCentroid) {
          const c = point(resultPoint(state.resultCentroid));
          context.save();
          context.beginPath();
          context.arc(c.x, c.y, 9, 0, Math.PI * 2);
          context.strokeStyle = "#4fa3d1";
          context.lineWidth = 2;
          context.fillStyle = "rgba(79, 163, 209, 0.25)";
          context.fill();
          context.stroke();
          context.beginPath();
          context.arc(c.x, c.y, 3, 0, Math.PI * 2);
          context.fillStyle = "#ffffff";
          context.fill();
          context.restore();
        }
      }
      const detections = state.planePoints;
      if (isMatchingPlane && !analysisPreviewDrawn && detections) {
        context.save();
        if ("stack" in detections && detections.outline?.edges.length) {
          // Boundaries already sit on absolute pixel edges. Only peak centres need +0.5.
          const origin = sourceToScreen(state.camera, state.size, state.extent, 0, 0);
          const sx = state.camera.scale, sy = sx * state.extent.aspectY;
          context.beginPath();
          for (const [x, y, u, v] of detections.outline.edges) {
            context.moveTo(origin.x + x * sx, origin.y + y * sy);
            context.lineTo(origin.x + u * sx, origin.y + v * sy);
          }
          context.lineCap = "square";
          context.lineWidth = 3;
          context.strokeStyle = "rgba(0, 0, 0, 0.54)";
          context.stroke();
          context.lineWidth = 1.25;
          context.strokeStyle = "#90ecde";
          context.stroke();
          surface.dataset.countedObject = String(detections.outline.label);
        }
        for (const selected of [false, true]) {
          context.strokeStyle = selected ? "#ffd750" : "#51e1db";
          context.lineWidth = selected ? 2 : 1;
          context.beginPath();
          const r = selected ? 7 : 3;
          for (const row of detections.rows) {
            if ((row.point_id === detections.selected) !== selected) continue;
            const p = sourceToScreen(state.camera, state.size, state.extent, row.x + 0.5, row.y + 0.5);
            context.moveTo(p.x + r, p.y);
            context.arc(p.x, p.y, r, 0, 2 * Math.PI);
          }
          context.stroke();
        }
        context.restore();
        if ("stack" in detections) surface.dataset.detectedStack = detections.stack;
        else if ("preview" in detections) surface.dataset.detectedPreview = detections.preview.preview_sha256;
        else surface.dataset.detectedTable = detections.table.id;
        surface.dataset.detectedCount = String(detections.rows.length);
        if (detections.selected !== null) surface.dataset.detectedSelected = String(detections.selected);
      }
      if (spots) {
        const rx = (spots.spotDiameterHiresPx / 2) * state.camera.scale;
        const ry = rx * state.extent.aspectY;
        if (rx > 0 && ry > 0) {
          context.save();
          // Clip only on paint to the native image frame; excluded out-of-frame spots keep signed coordinates in data.
          if (typeof context.rect === "function" && typeof context.clip === "function") {
            const imgOrigin = sourceToScreen(state.camera, state.size, state.extent, 0, 0);
            context.beginPath();
            context.rect(
              imgOrigin.x,
              imgOrigin.y,
              state.extent.width * state.camera.scale,
              state.extent.height * state.camera.scale * state.extent.aspectY,
            );
            context.clip();
          }
          let selectedSpot: ViewportSpotItem | null = null;
          const hasRegionFilter = Boolean(spots.regionAnnotationId);
          const excludedVisible: Array<{ x: number; y: number; alpha: number; strokeColor: string }> = [];
          const changes: Array<{ x: number; y: number; entered: boolean }> = [];
          const regionHaloSpots: Array<{ x: number; y: number }> = [];
          const canMoveTo = typeof context.moveTo === "function";
          for (const spot of spots.spots) {
            if (spots.selectedBarcode && spot.barcode === spots.selectedBarcode) {
              selectedSpot = spot;
            }
            const center = sourceToScreen(state.camera, state.size, state.extent, spot.x, spot.y);
            if (
              center.x + rx < -4 ||
              center.y + ry < -4 ||
              center.x - rx > state.size.width + 4 ||
              center.y - ry > state.size.height + 4
            ) {
              continue;
            }
            const spotAlpha = hasRegionFilter && !spot.inRegion && !spot.change ? spots.opacity * 0.28 : spots.opacity;
            if (spot.state === "excluded") {
              excludedVisible.push({
                x: center.x,
                y: center.y,
                alpha: spotAlpha,
                strokeColor: spot.strokeColor,
              });
            } else {
              context.globalAlpha = spotAlpha;
              context.fillStyle = spot.fillColor;
              context.strokeStyle = spot.strokeColor;
              context.lineWidth = spot.umi === 0 ? 1.15 : 0.75;
              context.beginPath();
              context.ellipse(center.x, center.y, rx, ry, 0, 0, Math.PI * 2);
              context.fill();
              context.stroke();
            }
            if (spot.change) {
              changes.push({ ...center, entered: spot.change === "entered" });
            } else if (hasRegionFilter && spot.inRegion && !spots.comparisonBoundary) {
              regionHaloSpots.push(center);
            }
          }
          if (excludedVisible.length) {
            context.setLineDash([2, 2]);
            context.lineWidth = 1;
            const firstExcluded = excludedVisible[0];
            if (
              canMoveTo &&
              excludedVisible.every(
                (item) =>
                  item.alpha === firstExcluded.alpha &&
                  item.strokeColor === firstExcluded.strokeColor,
              )
            ) {
              context.globalAlpha = firstExcluded.alpha;
              context.strokeStyle = firstExcluded.strokeColor;
              context.beginPath();
              for (const item of excludedVisible) {
                context.moveTo(item.x + rx, item.y);
                context.ellipse(item.x, item.y, rx, ry, 0, 0, Math.PI * 2);
              }
              context.stroke();
            } else {
              for (const item of excludedVisible) {
                context.globalAlpha = item.alpha;
                context.strokeStyle = item.strokeColor;
                context.beginPath();
                context.ellipse(item.x, item.y, rx, ry, 0, 0, Math.PI * 2);
                context.stroke();
              }
            }
            context.setLineDash([]);
          }
          if (regionHaloSpots.length) {
            context.globalAlpha = 1;
            context.setLineDash([]);
            const haloRx = rx + 1.4;
            const haloRy = ry + 1.4;
            if (canMoveTo) {
              context.strokeStyle = "#151515";
              context.lineWidth = 2.6;
              context.beginPath();
              for (const center of regionHaloSpots) {
                context.moveTo(center.x + haloRx, center.y);
                context.ellipse(center.x, center.y, haloRx, haloRy, 0, 0, Math.PI * 2);
              }
              context.stroke();
              context.strokeStyle = "#38bdf8";
              context.lineWidth = 1.5;
              context.beginPath();
              for (const center of regionHaloSpots) {
                context.moveTo(center.x + haloRx, center.y);
                context.ellipse(center.x, center.y, haloRx, haloRy, 0, 0, Math.PI * 2);
              }
              context.stroke();
            } else {
              for (const center of regionHaloSpots) {
                context.beginPath();
                context.ellipse(center.x, center.y, haloRx, haloRy, 0, 0, Math.PI * 2);
                context.strokeStyle = "#151515";
                context.lineWidth = 2.6;
                context.stroke();
                context.beginPath();
                context.ellipse(center.x, center.y, haloRx, haloRy, 0, 0, Math.PI * 2);
                context.strokeStyle = "#38bdf8";
                context.lineWidth = 1.5;
                context.stroke();
              }
            }
          }
          if (spots.regionBoundary) {
            context.globalAlpha = 1;
            // All outlines and +/- marks use the same registered H&E transform as spot centres.
            const trace = (points: typeof spots.regionBoundary, dashed: boolean) => {
              if (!points?.length) return;
              context.setLineDash(dashed ? [6, 4] : []);
              context.beginPath();
              points.forEach((p, i) => {
                const q = point(p);
                if (i) context.lineTo(q.x, q.y);
                else context.moveTo(q.x, q.y);
              });
              context.closePath();
              context.lineWidth = 3;
              context.strokeStyle = "#151515";
              context.stroke();
              context.strokeStyle = dashed ? "#ffffff" : "#38bdf8";
              context.lineWidth = 1.5;
              context.stroke();
            };
            trace(spots.regionBoundary, Boolean(spots.comparisonBoundary));
            if (spots.comparisonBoundary) trace(spots.comparisonBoundary, false);
            context.setLineDash([]);
            if (changes.length) {
              const arm = Math.max(2, Math.min(rx, 5));
              context.beginPath();
              for (const { x, y, entered } of changes) {
                context.moveTo(x - arm, y);
                context.lineTo(x + arm, y);
                if (entered) {
                  context.moveTo(x, y - arm);
                  context.lineTo(x, y + arm);
                }
              }
              context.strokeStyle = "#151515";
              context.lineWidth = 3.25;
              context.stroke();
              context.strokeStyle = "#fff";
              context.lineWidth = 1.5;
              context.stroke();
            }
          }
          if (selectedSpot) {
            const center = sourceToScreen(state.camera, state.size, state.extent, selectedSpot.x, selectedSpot.y);
            context.globalAlpha = 1;
            context.setLineDash([]);
            context.beginPath();
            context.ellipse(center.x, center.y, rx + 2.5, ry + 2.5, 0, 0, Math.PI * 2);
            context.strokeStyle = "#151515";
            context.lineWidth = 3.5;
            context.stroke();
            context.beginPath();
            context.ellipse(center.x, center.y, rx + 2.5, ry + 2.5, 0, 0, Math.PI * 2);
            context.strokeStyle = "#ffd36a";
            context.lineWidth = 2;
            context.stroke();
          }
          context.restore();
        }
      }
      if (state.presentation) {
        // A retained plane can be useful while scrubbing, but it must never
        // acquire the requested plane's caption in a second window.
        const valid = isMatchingPlane && currentOverview && (!overlay || labelsDrawn) &&
          !pausedRef.current && !stoppedRef.current && state.size.width > 0 && state.size.height > 0;
        const incomplete = state.plan.undersampled ||
          state.plan.tiles.some(tile => !cache.current.tiles.has(tile.key));
        const badge = analysisPreviewDrawn ? "Analysis preview" : incomplete ? "Preview" : overlay && !backdrop ? "Labels" : "";
        state.presentation.paint(state.presentationLane, valid ? {
          surface: backdrop ?? surface,
          ...presentationCaption(source, state.selection, state.channels, state.projection, badge, state.presentationTitle),
          linked: state.linked, camera: state.navigationCamera, channels: state.channels,
          displayMatch: state.displayMatch, rgb: ["RGB", "RGBA"].includes(source.metadata.sample_semantics ?? ""),
          masks: backdrop && overlay && state.presentationMasks ? placeMasks(state.presentationMasks, overlay,
            state.camera, state.size, state.extent, ratio * backdrop.width / width, ratio * backdrop.height / height) : undefined,
        } : null);
      }
    });
  }, [onViewReady, onResultRendered, source]);

  const redraw = useRef(draw);
  redraw.current = draw;
  useLayoutEffect(() => {
    const viewport = frame.current;
    if (!viewport) return;
    // The viewport backing paint is local to this canvas. Export uses the
    // verified source and display recipe independently of the workbench theme.
    const updateStageBackground = () => {
      const color = getComputedStyle(viewport).getPropertyValue("--image-stage-background").trim() || DEFAULT_STAGE_BACKGROUND;
      if (stageBackground.current === color) return;
      stageBackground.current = color;
      redraw.current();
    };
    updateStageBackground();
    const observer = new MutationObserver(updateStageBackground);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; request.current.generation++; cancelAnimationFrame(drawFrame.current);
      if (settledTimer.current) clearTimeout(settledTimer.current);
      cache.current.tiles.clear();
      cache.current.recentScopes.clear();
      cache.current.bytes = 0;
      cache.current.scope = "";
      cache.current.lastRenderedScope = "";
      scopePlanes.current.clear(); };
  }, []);
  useEffect(() => {
    endDrag();
    setRegionDraft([]);
    setDraftClosed(false);
    setDraftLimitReached(false);
  }, [source.id, source.sha256, selection.z, selection.t, drawingMode, endDrag]);
  useEffect(() => {
    if (!draft.length) {
      setDraftClosed(false);
      setDraftLimitReached(false);
    }
  }, [draft.length]);
  useEffect(() => {
    const cancelGesture = () => {
      const state = drag.current;
      if (!state) return;
      endDrag();
      setRegionDraft([]);
      if (state.annotation) onDraftChange?.(state.annotation.previous);
    };
    window.addEventListener("blur", cancelGesture);
    return () => window.removeEventListener("blur", cancelGesture);
  }, [endDrag, onDraftChange]);
  useLayoutEffect(() => {
    if (cache.current.scope !== scope) {
      const previousScope = cache.current.scope;
      const isSameSource = cache.current.sourceScope === sourceScope && cache.current.sourceScope !== "";
      const isToneOnlyUpdate = !isSameSource && cache.current.toneScope === toneScope && toneScope !== "";
      removeTile("preview");
      if (!cache.current.tiles.size) {
        cache.current.recentScopes.delete(previousScope);
        scopePlanes.current.delete(previousScope);
      }

      // The committed selection cannot inherit readiness from earlier canvas pixels.
      paintedScope.current = "";
      stoppedRef.current = false;
      setViewStopped(null);
      setCacheLimited(false);
      setPrepared(false);
      onViewReady?.("");
      if (displayedPlaneRef.current?.isMatching) {
        displayedPlaneRef.current = { ...displayedPlaneRef.current, isMatching: false };
        setDisplayedPlane((previous) => (previous?.isMatching ? { ...previous, isMatching: false } : previous));
      }

      // Mid-gesture plane change must abort active draft immediately and restore previous
      if (drag.current) {
        if (drag.current.annotation) {
          onDraftChange?.(drag.current.annotation.previous);
        }
        endDrag();
        setRegionDraft([]);
        setDraftClosed(false);
        setDraftLimitReached(false);
      }

      const { recentScopes, lastRenderedScope } = cache.current;
      if (isToneOnlyUpdate) {
        // Keep the last paint and the restored tone, once each, in the same
        // accounting map. Any other LUT is no longer a potential fallback.
        for (const [id, items] of recentScopes) {
          if (id === scope || id === lastRenderedScope) continue;
          for (const item of items.values()) cache.current.bytes -= item.bytes;
          recentScopes.delete(id);
          scopePlanes.current.delete(id);
        }
        if (!recentScopes.has(lastRenderedScope)) cache.current.lastRenderedScope = "";
      } else if (!isSameSource) {
        cache.current.recentScopes.clear();
        cache.current.bytes = 0;
        cache.current.lastRenderedScope = "";
        scopePlanes.current.clear();
        policyState.current = createPlaneNavigationState(1024);
        paintedScope.current = "";
        displayedPlaneRef.current = null;
        setDisplayedPlane(null);
        // Clear synchronously before paint: another source or channel setting can
        // never remain visible while its replacement is being decoded.
        const context = canvas.current?.getContext("2d");
        if (context && canvas.current) { context.fillStyle = stageBackground.current; context.fillRect(0, 0, canvas.current.width, canvas.current.height); }
      }

      const newTiles = recentScopes.get(scope) ?? new Map<string, CachedTile>();
      // Refresh eviction order on a cache hit without copying decoded tiles.
      if (recentScopes.delete(scope)) recentScopes.set(scope, newTiles);
      cache.current.scope = scope;
      cache.current.sourceScope = sourceScope;
      cache.current.toneScope = toneScope;
      cache.current.tiles = newTiles;
      scopePlanes.current.set(scope, { z: selection.z, t: selection.t });
      syncCacheBytes();

      const isPlaneMode = projection === "plane";
      const isPlaneScrub = Boolean(
        isPlaneMode &&
        prevPlaneRef.current &&
        prevPlaneRef.current.sourceScope === sourceScope &&
        prevPlaneRef.current.projection === projection &&
        (prevPlaneRef.current.z !== selection.z || prevPlaneRef.current.t !== selection.t)
      );
      prevPlaneRef.current = {
        sourceScope,
        projection,
        z: selection.z,
        t: selection.t,
      };

      if (settledTimer.current) {
        clearTimeout(settledTimer.current);
        settledTimer.current = null;
      }
      settledRef.current = !isPlaneScrub;
      if (isPlaneScrub) {
        setSettled(false);
        settledTimer.current = setTimeout(() => {
          if (alive.current) {
            settledRef.current = true;
            setSettled(true);
          }
        }, DEFAULT_PLANE_POLICY_CONFIG.settleDelayMs);
      } else {
        setSettled(true);
      }

      request.current = {
        scope,
        queue: [],
        plannedKeys: new Set(),
        overview: !newTiles.has(OVERVIEW_KEY),
        running: false,
        generation: request.current.generation + 1,
      };
    }
    draw();
  }, [scope, sourceScope, toneScope, draw, endDrag, onViewReady, onDraftChange, selection.z, selection.t, projection, source.id, channels]);
  // Reveal an explicit list selection once. Leave zoom and subsequent manual panning alone.
  const lastReveal = useRef<object | null>(null);
  useLayoutEffect(() => {
    const request = spotOverlay?.revealSelection;
    if (!request || request === lastReveal.current || !size.width || !size.height || cameraLinked ||
        spotOverlay.sourceId !== source.id || spotOverlay.sourceSha256 !== source.sha256 ||
        spotOverlay.width !== extent.width || spotOverlay.height !== extent.height) return;
    lastReveal.current = request;
    const spot = spotOverlay.spots.find((row) => row.barcode === spotOverlay.selectedBarcode);
    if (!spot || spot.x < 0 || spot.x >= extent.width || spot.y < 0 || spot.y >= extent.height) return;
    const center = sourceToScreen(latestCamera.current, size, extent, spot.x, spot.y);
    const margin = 5 + spotOverlay.spotDiameterHiresPx * latestCamera.current.scale / 2;
    if (center.x < margin || center.x > size.width - overlayRight - margin ||
        center.y < margin || center.y > size.height - margin) {
      navigate(({ scale }) => boundedCamera({ scale, x: spot.x + overlayRight / (2 * scale), y: spot.y },
        extent, size, insets));
    }
  }, [spotOverlay, size, extent, source.id, source.sha256, cameraLinked, overlayRight, insets, navigate]);

  useEffect(() => { if (size.width > 0 && size.height > 0) onCamera?.(navigationCamera); }, [navigationCamera, size, onCamera]);
  useEffect(() => { if (size.width > 0 && size.height > 0) onViewportSize?.(size); }, [size, onViewportSize]);
  useEffect(() => {
    const element = dockedControls ? canvas.current : frame.current;
    if (!element) return;
    const measure = () => {
      const bounds = element.getBoundingClientRect();
      setSize((previous) => previous.width === bounds.width && previous.height === bounds.height ? previous : { width: bounds.width, height: bounds.height });
    };
    measure();
    const observer = new ResizeObserver(measure); observer.observe(element);
    const changed = () => { setFullscreen(document.fullscreenElement === frame.current); measure(); };
    document.addEventListener("fullscreenchange", changed);
    return () => { observer.disconnect(); document.removeEventListener("fullscreenchange", changed); };
  }, [dockedControls]);
  useLayoutEffect(() => {
    if (!fitted) return;
    if (cameraLinked) setFitted(false);
    else if (size.width > 0 && size.height > 0) applyCamera(fitCamera(extent, size, insets));
  }, [applyCamera, cameraLinked, fitted, size, extent, insets]);
  useLayoutEffect(() => {
    if (cameraLinked || !controlledCamera || size.width <= 0 || size.height <= 0) return;
    setFitted(false);
    applyCamera(boundedCamera(controlledCamera, extent, size, insets));
  }, [applyCamera, cameraLinked, controlledCamera?.x, controlledCamera?.y, controlledCamera?.scale, extent, size, insets]);
  // Object selection and opacity can change without changing the verified
  // pixels. Decode once for this plane and paint with the latest camera.
  useLayoutEffect(() => {
    if (!resultOverlay) return;
    const { image: pixels, key, pixelWidth, pixelHeight, sourceId, sourceSha256 } = resultOverlay;
    if (sourceId !== source.id || sourceSha256 !== source.sha256) {
      onError("The result overlay does not match its source."); return;
    }
    let active = true;
    void loadedImage(pixels).then((image) => {
      if (!active) return;
      if (image.naturalWidth !== pixelWidth || image.naturalHeight !== pixelHeight)
        throw new Error("The exact result overlay dimensions do not match its verified grid.");
      resultOverlayImage.current = { key, image };
      redraw.current();
    }).catch((error) => {
      if (active) onError(error instanceof Error ? error.message : "Could not show the exact result overlay.");
    });
    return () => {
      active = false;
      resultOverlayImage.current = null;
    };
  }, [resultOverlay?.image, resultOverlay?.key, resultOverlay?.pixelWidth, resultOverlay?.pixelHeight,
    resultOverlay?.sourceId, resultOverlay?.sourceSha256, source.id, source.sha256, onError]);
  useLayoutEffect(() => {
    if (!presentation) return;
    draw();
    return () => presentation.paint(presentationLane, null);
  }, [presentation, presentationLane, presentationMasks?.pair, resultOverlay?.key, scope, paused, viewStopped]);
  useLayoutEffect(draw, [camera, size, draw, linkedTarget, presentationTitle, displayMatch, activeDisplaySampling, annotations, draft, draftClosed, drawingMode,
    regionDraft, showRegion, nativeRegion, nativeRegionLabel, boxMask, selection, resultOverlay, resultDrawing, resultCentroid,
    resultGroupCentroids, spotOverlay, planePoints]);

  useLayoutEffect(() => {
    if (!paused) return;
    const previous = request.current;
    const budgeted = settledRef.current ? budgetPlanTiles(plan.tiles) : [];
    request.current = {
      scope,
      queue: budgeted,
      plannedKeys: new Set(budgeted.map((tile) => tile.key)),
      overview: !cache.current.tiles.has(OVERVIEW_KEY),
      running: false,
      generation: previous.generation + 1,
    };
    setLoading(false);
  }, [paused, plan.tiles, scope]);
  const drain = useCallback(async () => {
    const work = request.current;
    if (stoppedRef.current || work.scope !== scope || paused || pausedRef.current || work.running || !size.width || !size.height ||
      source.locator_state === "relink-required") return;
    work.running = true;
    const loadingTimer = setTimeout(() => {
      if (alive.current && request.current === work) setLoading(true);
    }, 150);
    try {
      while (alive.current && !pausedRef.current && request.current === work) {
        const overview = work.overview;
        const currentOverviewTile = cache.current.tiles.get(OVERVIEW_KEY);
        const needsOverviewUpgrade = Boolean(
          settledRef.current &&
          currentOverviewTile?.maxEdge &&
          currentOverviewTile.maxEdge < 1024 &&
          currentOverviewTile.maxEdge < Math.max(extent.width, extent.height)
        );
        const shouldFetchOverview = overview || needsOverviewUpgrade;
        const tile = shouldFetchOverview ? { key: OVERVIEW_KEY, level: -1, x: 0, y: 0,
          width: 1024, height: 1024, left: 0, top: 0, sourceWidth: extent.width, sourceHeight: extent.height } :
          (settledRef.current ? work.queue.find((item) => !cache.current.tiles.has(item.key)) : undefined);
        if (!tile) break;
        if (shouldFetchOverview) work.overview = false;
        else work.queue = work.queue.filter((item) => item.key !== tile.key);
        const native = { ...selection, level: tile.level, x: tile.x, y: tile.y, width: tile.width, height: tile.height };
        // Z is a level-zero plane selection, mapped independently of XY camera.
        const level = source.metadata.levels?.find((item) => item.index === tile.level);
        if (level && source.metadata.dimensions) {
          const zScale = level.dimensions.z / source.metadata.dimensions.z;
          native.z = Math.min(level.dimensions.z - 1, Math.floor(selection.z * zScale));
          if (native.z_stop !== undefined) native.z_stop = Math.max(native.z + 1, Math.min(level.dimensions.z, Math.ceil(native.z_stop * zScale)));
        }
        if (projection === "plane") delete native.z_stop;

        // Keep the overview first. Group only missing tiles of this exact scalar
        // plane so the Zarr reader can verify the store once around their reads.
        if (!shouldFetchOverview && projection === "plane" && source.source_kind === "ome_zarr" && api.readZarrTiles) {
          const group = [tile, ...work.queue.filter(item =>
            item.level === tile.level && !cache.current.tiles.has(item.key)).slice(0, TILE_GROUP_LIMIT - 1)];
          if (group.length > 1) {
            const reserved = new Set(group.map(item => item.key));
            work.queue = work.queue.filter(item => !reserved.has(item.key));
            const images = await api.readZarrTiles({
              source_id: source.id, source_sha256: source.sha256, channels,
              selections: group.map(({ x, y, width, height }) => ({
                x, y, width, height, t: native.t, z: native.z, c: native.c, level: native.level,
              })),
            }, viewerLane);
            if (!alive.current || pausedRef.current || request.current !== work || cache.current.scope !== scope) break;
            if (!group.some(part => work.plannedKeys.has(part.key))) continue;
            if (!Array.isArray(images) || images.length !== group.length) throw new Error("The tile group is incomplete.");
            const decoded = await Promise.all(group.map((part, i) =>
              work.plannedKeys.has(part.key) ? loadedImage(images[i]) : null));
            if (!alive.current || pausedRef.current || request.current !== work || cache.current.scope !== scope) break;
            if (decoded.some((image, i) => image && (image.naturalWidth !== group[i].width || image.naturalHeight !== group[i].height)))
              throw new Error("The decoded tile dimensions are inconsistent.");
            let admitted = false;
            decoded.forEach((image, i) => {
              const part = group[i];
              if (image && work.plannedKeys.has(part.key) && admitTile(scope, part.key, {
                tile: part, image, bytes: part.width * part.height * 4,
              }, work.plannedKeys)) admitted = true;
            });
            if (admitted) draw();
            continue;
          }
        }
        const maxEdgeTier = (settledRef.current || projection !== "plane") ? 1024 : policyState.current.currentTier;
        const requestStart = performance.now();
        const output = await api.execute("viewer_tile", shouldFetchOverview ? {
          source_id: source.id, overview: true, t: selection.t, z: selection.z, c: selection.c,
          channels, max_edge: maxEdgeTier, ...(projection === "plane" ? {} : { projection, z_stop: selection.z_stop }),
        } : { source_id: source.id, selection: native, channels,
          ...(projection === "plane" ? {} : { projection }) }, { viewer_lane: viewerLane }) as {
            image: string; source_sha256: string; selection?: ResearchSelection;
            source_extent?: number[]; width?: number; height?: number; projection?: string;
          };

        if (!alive.current || pausedRef.current || request.current !== work || cache.current.scope !== scope) break;
        if (!shouldFetchOverview && !work.plannedKeys.has(tile.key)) continue;

        if (output.source_sha256 !== source.sha256) throw new Error("The source changed. Reopen it before continuing.");
        if (shouldFetchOverview) {
          if (!output.source_extent || output.source_extent[0] !== extent.width || output.source_extent[1] !== extent.height) {
            throw new Error("The overview does not cover the source extent.");
          }
          if (!output.selection || output.selection.t !== selection.t || output.selection.z !== selection.z ||
              output.selection.c !== selection.c) {
            throw new Error("The overview does not match its requested coordinates.");
          }
          if (output.projection !== (projection === "plane" ? null : projection) ||
              (output.selection.z_stop ?? null) !== (projection === "plane" ? null : selection.z_stop ?? null)) {
            throw new Error("The overview does not match its requested projection.");
          }
        } else {
          if ((output.projection ?? null) !== (projection === "plane" ? null : projection) ||
              (output.selection?.z_stop ?? null) !== (native.z_stop ?? null))
            throw new Error("The decoded tile does not match its requested projection.");
          if (!output.selection || Object.entries(native).some(([key, value]) => output.selection?.[key as keyof ResearchSelection] !== value))
            throw new Error("The decoded tile does not match its requested coordinates.");
        }

        const image = await loadedImage(output.image);
        if (!alive.current || pausedRef.current || request.current !== work || cache.current.scope !== scope) break;
        if (!shouldFetchOverview && !work.plannedKeys.has(tile.key)) continue;
        if (!shouldFetchOverview && (image.naturalWidth !== tile.width || image.naturalHeight !== tile.height))
          throw new Error("The decoded tile dimensions are inconsistent.");
        const bytes = image.naturalWidth * image.naturalHeight * 4;
        if (bytes > 8 * 1024 ** 2) throw new Error("The image response exceeds its display budget.");

        // Record completed latency sample for non-obsolete overview reply
        if (shouldFetchOverview) {
          const { state: nextPolicy } = recordLatencySample(
            policyState.current,
            performance.now() - requestStart,
            performance.now(),
          );
          policyState.current = nextPolicy;
        }

        const stored = { ...tile, width: image.naturalWidth, height: image.naturalHeight };
        const cachedItem: CachedTile = {
          tile: stored,
          image,
          bytes,
          maxEdge: shouldFetchOverview ? maxEdgeTier : undefined,
        };

        if (!shouldFetchOverview) {
          work.queue = work.queue.filter((item) => item.key !== tile.key);
        }
        if (admitTile(scope, tile.key, cachedItem, work.plannedKeys)) {
          draw();
        }
      }
    } catch (error) {
      const isSuperseded =
        error instanceof Error &&
        error.message.toLowerCase().includes("superseded") &&
        (request.current !== work || cache.current.scope !== scope);
      if (alive.current && !pausedRef.current && request.current === work && !isSuperseded) {
        const message = error instanceof Error ? sanitizeRendererError(error.message) : "Could not load this view.";
        stoppedRef.current = true;
        setViewStopped(message);
        onError?.(message);
      }
    } finally {
      clearTimeout(loadingTimer);
      work.running = false;
      if (alive.current && request.current === work) setLoading(false);
      if (alive.current && !pausedRef.current && request.current !== work && !request.current.running) {
        void latestDrain.current();
      }
    }
  }, [api, channels, draw, extent, onError, paused, projection, scope, selection, settled, size, source, viewerLane]);
  useLayoutEffect(() => {
    if (request.current.scope !== scope || !settledRef.current) return;
    const cachedOverview = cache.current.tiles.get(OVERVIEW_KEY);
    const isCoarse = Boolean(
      cachedOverview?.maxEdge &&
      cachedOverview.maxEdge < 1024 &&
      cachedOverview.maxEdge < Math.max(extent.width, extent.height)
    );
    if (isCoarse) {
      request.current.overview = true;
    }
    const budgeted = budgetPlanTiles(plan.tiles);
    request.current.queue = budgeted;
    request.current.plannedKeys = new Set(budgeted.map((tile) => tile.key));
    // Avoid a nested commit on every ordinary pan. Reassert a limit even
    // when the change of plane above just queued a reset.
    const limited = budgeted.length < plan.tiles.length;
    if (limited || cacheLimited) setCacheLimited(limited);
  }, [plan, settled, scope, extent.width, extent.height]);
  useEffect(() => {
    const frameId = requestAnimationFrame(() => { void drain(); });
    return () => cancelAnimationFrame(frameId);
  }, [plan, settled, drain]);
  latestDrain.current = drain;
  // A preview is an explicitly scoped derived overlay; its rectangle follows
  // the declared analysis region, while the camera and source tiles stay put.
  useEffect(() => {
    if (!overrideImage) { removeTile("preview"); draw(); return; }
    let active = true;
    const level = sourceLevels(source).find((item) => item.index === selection.level);
    void loadedImage(overrideImage).then((image) => {
      if (!active || cache.current.scope !== scope) return;
      if (!admitTile(scope, "preview", { image, bytes: image.naturalWidth * image.naturalHeight * 4, tile: { key: "preview", level: selection.level,
        x: selection.x, y: selection.y, width: selection.width, height: selection.height,
        left: selection.x * (level?.sx ?? 1), top: selection.y * (level?.sy ?? 1),
        sourceWidth: selection.width * (level?.sx ?? 1), sourceHeight: selection.height * (level?.sy ?? 1) } }, new Set())) throw new Error("Analysis preview exceeds the view cache.");
      draw();
    }).catch(() => { if (active) onError("Could not show the analysis preview."); });
    return () => { active = false; removeTile("preview"); };
  }, [overrideImage, scope, selection, source, draw, onError]);

  const fitView = () => navigate(() => fitCamera(extent, size, insets), !cameraLinked);
  const zoomToNative = () => navigate((old) => ({ ...old, scale: 1 / dpr }));
  const changeZoom = (factor: number, x?: number, y?: number) =>
    navigate((old) => zoomCamera(old, extent, size, factor, x, y, insets));
  useLayoutEffect(() => {
    const element = dockedControls ? canvas.current : frame.current;
    if (!element) return;
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      if (event.ctrlKey || !event.deltaX && Math.abs(event.deltaY) >= 40) {
        const bounds = element.getBoundingClientRect();
        const factor = Math.exp(-Math.max(-150, Math.min(150, event.deltaY)) * (event.ctrlKey ? 0.015 : 0.004));
        navigate((old) => zoomCamera(old, extent, size, factor, event.clientX - bounds.left, event.clientY - bounds.top, insets));
      } else navigate((old) => boundedCamera({ ...old, x: old.x + event.deltaX / old.scale,
        y: old.y + event.deltaY / (old.scale * extent.aspectY) }, extent, size, insets));
    };
    const wheelTarget: HTMLElement = element;
    wheelTarget.addEventListener("wheel", wheel, { passive: false });
    return () => wheelTarget.removeEventListener("wheel", wheel);
  }, [extent, size, insets, dockedControls, navigate]);
  const first = screenToSource(camera, size, extent, 0, 0);
  const last = screenToSource(camera, size, extent, size.width, size.height);
  const calibration = source.metadata.physical_calibration;
  const affine = source.metadata.geometry?.affine;
  const spacingX = affine ? Math.hypot(...affine.slice(0, 3).map((row) => row[0])) : calibration?.spacing?.at(-1);
  const spacingUnit = source.metadata.geometry?.unit ?? calibration?.unit;
  const scaleLength = spacingX && spacingX > 0 ? 100 * spacingX / camera.scale : null;
  const niceScale = scaleLength && Number.isFinite(scaleLength) ?
    [1, 2, 5, 10].map((n) => n * 10 ** Math.floor(Math.log10(scaleLength))).filter((n) => n <= scaleLength * (1 + 4 * Number.EPSILON)).at(-1) : null;
  const freehandPointLimit = Math.max(0, Math.min(2048,
    10_000 - annotations.reduce((total, annotation) => total + annotation.points.length, 0)));
  const fieldBounds = (element: HTMLDivElement) =>
    (dockedControls && canvas.current ? canvas.current : element).getBoundingClientRect();
  const pointerSourcePoint = (element: HTMLDivElement, activeCamera: Camera, clientX: number, clientY: number) => {
    const bounds = fieldBounds(element);
    return screenToSource(activeCamera, size, extent, clientX - bounds.left, clientY - bounds.top);
  };
  const pointInsideSource = (point: ImagePoint) =>
    point.x >= 0 && point.y >= 0 && point.x < extent.width && point.y < extent.height;
  const cancelPointerInteraction = (pointerId: number) => {
    const state = drag.current;
    if (!state || state.pointerId !== pointerId) return;
    endDrag();
    setRegionDraft([]);
    if (state.annotation) onDraftChange?.(state.annotation.previous);
  };
  useLayoutEffect(() => {
    const state = drag.current;
    if (!state?.region || state.region === onRegion) return;
    endDrag();
    setRegionDraft([]);
  }, [onRegion, endDrag]);

  const hasNavigator = showNavigator && extent.width * extent.height > 4_000_000;
  const isCurrentPlaneReady = prepared && paintedScope.current === scope;
  const isStale = Boolean(
    displayedPlane &&
    (!displayedPlane.isMatching ||
      displayedPlane.z !== selection.z ||
      (selection.t !== undefined && displayedPlane.t !== selection.t))
  );
  const stoppedStatus = viewStopped && isStale && displayedPlane?.z != null
    ? `Showing Z ${displayedPlane.z + 1}${(source.metadata.dimensions?.t ?? 1) > 1 && displayedPlane.t != null
      ? `, T ${displayedPlane.t + 1}` : ""}, ${viewStopped}`
    : viewStopped;
  const isPlaneMode = projection === "plane";
  const isRefining = (loading || !settled) && prepared;
  const statusText = isPlaneMode
    ? formatPlaneNavigationStatus({
        displayedZ: displayedPlane?.z ?? null,
        requestedZ: selection.z,
        displayedT: displayedPlane?.t ?? null,
        requestedT: selection.t,
        hasTDimension: (source.metadata.dimensions?.t ?? 1) > 1,
        isStale,
        isPreview: Boolean(displayedPlane?.isPreview),
        isRefining,
        isLoading: loading && !prepared,
      })
    : (loading ? (prepared ? "Refining…" : "Preparing view…") : null);

  const nativeZoom = camera.scale * dpr;
  const sourceSmoothed = smoothSource(activeDisplaySampling, nativeZoom);
  const previewDrawn = displayedPlane?.analysisPreviewDrawn === true;
  const compact = dockedControls === "compact";
  const inlineProgress = compact && !isStale && !cacheLimited;
  const loadingStatus = (viewStopped || statusText || cacheLimited) && <div className="image-view-loading" role="status">
      {stoppedStatus ?? statusText ?? "Overview retained because detail exceeds the view cache. Zoom in to refine."}
      {viewStopped ? <button onClick={() => {
        stoppedRef.current = false; setViewStopped(null);
        const budgeted = settledRef.current ? budgetPlanTiles(plan.tiles) : [];
        request.current = { scope, queue: budgeted, plannedKeys: new Set(budgeted.map((tile) => tile.key)),
          overview: !cache.current.tiles.has(OVERVIEW_KEY),
          running: false, generation: request.current.generation + 1 };
        setCacheLimited(settledRef.current && budgeted.length < plan.tiles.length);
        void latestDrain.current();
      }}>Retry view</button> : statusText && <button onClick={() => {
        // Detach only this viewport from queued/in-flight work. Never cancel another view's decoder.
        stoppedRef.current = true; setViewStopped("View loading stopped.");
        request.current = { scope, queue: [], plannedKeys: new Set(), overview: false, running: false, generation: request.current.generation + 1 };
        setLoading(false);
      }}>Stop loading</button>}
    </div>;
  const dimensions = <span className="image-view-size">{extent.width.toLocaleString()} × {extent.height.toLocaleString()}{dockedControls && " px"}</span>;

  // A single navigation strip leaves more room for the specimen. A top
  // dock or compact comparison keeps its independent bottom readout.
  const joinReadout = Boolean(dockedControls && dockAtBottom && !compact);
  const labelsDrawn = Boolean(displayedPlane?.labelsDrawn);
  const readout = <div className="image-view-readout" aria-label="Image dimensions and display sampling">
      {compact ? <div className="image-view-status-slot">
        {inlineProgress && loadingStatus ? loadingStatus : dimensions}
      </div> : dimensions}
      {dockedControls ? <span className="image-source-sampling-readout"
        data-alternate-sampling={samplingReadout(nativeZoom, !sourceSmoothed, previewDrawn, labelsDrawn)}>
        <span>{samplingReadout(nativeZoom, sourceSmoothed, previewDrawn, labelsDrawn)}</span>
      </span> : nativeZoom > 1.01 && <span>Beyond native, nearest pixel</span>}
      {dockedControls && previewDrawn && <span>Preview, {nativeZoom < 1 ? "smoothed" : "nearest pixel"}</span>}
      {dockedControls && labelsDrawn && previewDrawn && <span>Labels, nearest pixel</span>}
      {showScaleBar && niceScale && spacingX && spacingUnit && spacingUnit !== "pixel" && <span className="image-scale-bar"><i style={{ width: niceScale / spacingX * camera.scale }} />{niceScale.toLocaleString(undefined, { maximumSignificantDigits: 3 })} {spacingUnit}</span>}
    </div>;

  return <div className={`image-viewport ${fullscreen ? "is-fullscreen" : ""}`} ref={frame}
    data-controls={dockedControls ? "docked" : "floating"} data-toolbar-dock={dockAtBottom ? "bottom" : "top"}
    data-overview-rail={dockedControls && hasNavigator ? "true" : undefined}
    data-display-sampling={dockedControls ? activeDisplaySampling : undefined}
    data-effective-sampling={dockedControls ? (sourceSmoothed ? "smooth" : "nearest") : undefined}
    tabIndex={0} aria-label={`Image viewer: ${source.name}`} data-viewer-source={source.id}
    data-result-overlay={resultOverlay?.key}
    data-radial-counts={resultOverlay?.radial?.counts}
    data-spot-overlay={spotOverlay?.key}
    data-spot-section={spotOverlay?.sectionRecordId}
    data-spot-feature-id={spotOverlay?.featureId}
    data-spot-source-sha={spotOverlay?.sourceSha256}
    data-spot-count={spotOverlay ? String(spotOverlay.spots.length) : undefined}
    data-spot-selected={spotOverlay?.selectedBarcode ?? undefined}
    data-spot-diameter-px={spotOverlay ? String(spotOverlay.spotDiameterHiresPx) : undefined}
    data-spot-region-id={spotOverlay?.regionAnnotationId ?? undefined}
    data-spot-region-revision={spotOverlay?.regionRevision != null ? String(spotOverlay.regionRevision) : undefined}
    data-spot-region-selected-count={spotOverlay?.regionSelectedCount !== undefined ? String(spotOverlay.regionSelectedCount) : undefined}
    data-group-highlight-count={resultGroupCentroids.length}
    data-camera={JSON.stringify(navigationCamera)} data-raster-camera={JSON.stringify(camera)} data-auto-level={plan.level} data-cache-bytes={cache.current.bytes}
    data-prepared={isCurrentPlaneReady ? "true" : "false"}
    onContextMenu={(event) => event.preventDefault()}
    onPointerDown={(event) => {
      if (event.target !== canvas.current) return;
      event.preventDefault();
      frame.current?.focus();
      if (drag.current) return;
      if (event.button === 0 && draftClosed && (drawingMode === "polygon" || drawingMode === "freehand")) return;
      event.currentTarget.setPointerCapture?.(event.pointerId);
      drag.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY,
        camera, moved: false, button: event.button, region: isCurrentPlaneReady && event.button === 0 ? onRegion : undefined,
        scientificScope: isCurrentPlaneReady ? scope : undefined,
        stack: planePoints && "stack" in planePoints ? canvas.current?.dataset.detectedStack : undefined };
      if (isCurrentPlaneReady && event.button === 0 && resultDrawing?.kind === "vertices" && resultOverlay) {
        const bounds = fieldBounds(event.currentTarget);
        const distances = resultDrawing.points.map((p) => {
          const q = sourceToScreen(camera, size, extent,
            resultOverlay.left + (p.u + 0.5) / resultOverlay.pixelWidth * resultOverlay.width,
            resultOverlay.top + (p.v + 0.5) / resultOverlay.pixelHeight * resultOverlay.height);
          return Math.hypot(q.x - event.clientX + bounds.left, q.y - event.clientY + bounds.top);
        });
        const closest = Math.min(...distances);
        if (closest <= 10) {
          const index = distances.indexOf(closest); drag.current.vertex = index;
          resultDrawing.onSelectVertex(index);
        }
      }
      if (isCurrentPlaneReady && event.button === 0 && onDraftChange &&
        (drawingMode === "rectangle" || drawingMode === "freehand")) {
        const point = pointerSourcePoint(event.currentTarget, camera, event.clientX, event.clientY);
        if (!pointInsideSource(point)) return;
        const points = drawingMode === "freehand" && freehandPointLimit >= 3 ? [point] : [];
        drag.current.annotation = { mode: drawingMode, start: point, points,
          previous: draft, lastClientX: event.clientX, lastClientY: event.clientY };
        if (drawingMode === "freehand") {
          setDraftClosed(false); setDraftLimitReached(freehandPointLimit < 3); onDraftChange(points);
        }
      }
      if (event.button !== 0 || (!onPoint && !onResultPoint && !drag.current.region && !drag.current.annotation &&
          !(isCurrentPlaneReady && resultDrawing?.kind === "vertices" && resultOverlay))) {
        drag.current.pan = { origin: navigationCamera, dx: 0, dy: 0 };
      }
    }} onPointerMove={(event) => {
      const state = drag.current; if (!state || state.pointerId !== event.pointerId) return;
      event.preventDefault();
      const dx = event.clientX - state.x, dy = event.clientY - state.y;
      state.moved ||= Math.hypot(dx, dy) > 3;
      if (isCurrentPlaneReady && state.scientificScope === scope && resultDrawing?.kind === "vertices" && resultOverlay && state.button === 0) {
        if (state.vertex !== undefined) {
          const bounds = fieldBounds(event.currentTarget);
          const p = screenToSource(state.camera, size, extent, event.clientX - bounds.left, event.clientY - bounds.top);
          const uv = sourcePointToResultPixel(resultOverlay, p);
          if (uv) resultDrawing.onMoveVertex(state.vertex, uv);
        }
        return;
      }
      if (isCurrentPlaneReady && state.scientificScope === scope && state.annotation?.mode === "rectangle" && state.button === 0) {
        if (!state.moved) return;
        const point = pointerSourcePoint(event.currentTarget, state.camera, event.clientX, event.clientY);
        onDraftChange?.([state.annotation.start, {
          x: Math.max(0, Math.min(extent.width, point.x)),
          y: Math.max(0, Math.min(extent.height, point.y)),
        }]);
        return;
      }
      if (isCurrentPlaneReady && state.scientificScope === scope && state.annotation?.mode === "freehand" && state.button === 0) {
        if (Math.hypot(event.clientX - state.annotation.lastClientX,
          event.clientY - state.annotation.lastClientY) < 2.5) return;
        if (state.annotation.points.length >= freehandPointLimit) {
          setDraftLimitReached(true); return;
        }
        const point = pointerSourcePoint(event.currentTarget, state.camera, event.clientX, event.clientY);
        const bounded = { x: Math.max(0, Math.min(extent.width, point.x)),
          y: Math.max(0, Math.min(extent.height, point.y)) };
        state.annotation.lastClientX = event.clientX; state.annotation.lastClientY = event.clientY;
        state.annotation.points = [...state.annotation.points, bounded];
        onDraftChange?.(state.annotation.points);
        return;
      }
      if (isCurrentPlaneReady && state.scientificScope === scope && onRegion && state.region === onRegion) {
        const bounds = fieldBounds(event.currentTarget);
        const a = screenToSource(state.camera, size, extent, state.x - bounds.left, state.y - bounds.top);
        const b = screenToSource(state.camera, size, extent, event.clientX - bounds.left, event.clientY - bounds.top);
        setRegionDraft([a, { x: b.x, y: a.y }, b, { x: a.x, y: b.y }]); return;
      }
      if ((onPoint || onResultPoint) && state.button === 0) return;
      const pan = state.pan;
      if (!pan) return;
      pan.dx = dx;
      pan.dy = dy;
      if (pan.frame === undefined) pan.frame = requestAnimationFrame(() => {
        pan.frame = undefined;
        if (drag.current === state) flushPan(pan);
      });
    }} onPointerUp={(event) => {
      const state = drag.current;
      if (!state || state.pointerId !== event.pointerId) return;
      event.preventDefault();
      endDrag();
      if (state.pan) {
        const dx = event.clientX - state.x, dy = event.clientY - state.y;
        state.moved ||= Math.hypot(dx, dy) > 3;
        if (state.moved || state.pan.dx || state.pan.dy) flushPan({ ...state.pan, dx, dy });
      }
      if (isCurrentPlaneReady && state.scientificScope === scope && resultDrawing?.kind === "vertices" && state?.button === 0) return;
      if (isCurrentPlaneReady && state.scientificScope === scope && state.moved && onRegion && state.region === onRegion) {
        const bounds = fieldBounds(event.currentTarget);
        const a = screenToSource(state.camera, size, extent, state.x - bounds.left, state.y - bounds.top);
        const b = screenToSource(state.camera, size, extent, event.clientX - bounds.left, event.clientY - bounds.top);
        const x = Math.max(0, Math.floor(Math.min(a.x, b.x))), y = Math.max(0, Math.floor(Math.min(a.y, b.y)));
        const right = Math.min(extent.width, Math.ceil(Math.max(a.x, b.x))), bottom = Math.min(extent.height, Math.ceil(Math.max(a.y, b.y)));
        if (right > x && bottom > y) onRegion({ x, y, width: right - x, height: bottom - y });
        setRegionDraft([]); return;
      }
      if (isCurrentPlaneReady && state.scientificScope === scope && state.annotation?.mode === "rectangle" && state.button === 0 && state.moved) {
        const point = pointerSourcePoint(event.currentTarget, state.camera, event.clientX, event.clientY);
        const end = { x: Math.max(0, Math.min(extent.width, point.x)),
          y: Math.max(0, Math.min(extent.height, point.y)) };
        if (end.x !== state.annotation.start.x && end.y !== state.annotation.start.y)
          onDraftChange?.([state.annotation.start, end]);
        else onDraftChange?.(state.annotation.previous);
        return;
      }
      if (isCurrentPlaneReady && state.scientificScope === scope && state.annotation?.mode === "freehand" && state.button === 0) {
        let points = state.annotation.points;
        if (points.length && Math.hypot(event.clientX - state.annotation.lastClientX,
          event.clientY - state.annotation.lastClientY) >= 2.5) {
          if (points.length < freehandPointLimit) {
            const point = pointerSourcePoint(event.currentTarget, state.camera, event.clientX, event.clientY);
            points = [...points, { x: Math.max(0, Math.min(extent.width, point.x)),
              y: Math.max(0, Math.min(extent.height, point.y)) }];
            onDraftChange?.(points);
          } else setDraftLimitReached(true);
        }
        if (points.length >= 3) setDraftClosed(true);
        else onDraftChange?.(state.annotation.previous);
        return;
      }
      if (!state || state.moved || state.button !== 0) return;
      const point = pointerSourcePoint(event.currentTarget, state.camera, event.clientX, event.clientY);
      if (isCurrentPlaneReady && state.scientificScope === scope && drawingMode === "navigate" &&
          planePoints && "stack" in planePoints && state.stack === planePoints.stack &&
          canvas.current?.dataset.detectedStack === planePoints.stack) {
        const hit = stackHit(planePoints.rows, point, state.camera.scale);
        if (hit !== null) { planePoints.onPick(hit); return; }
      }
      if (isCurrentPlaneReady && state.scientificScope === scope && onResultPoint && resultOverlay) {
        const resultPoint = sourcePointToResultPixel(resultOverlay, point);
        if (resultPoint) onResultPoint(resultPoint);
        return;
      }
      if (
        isCurrentPlaneReady &&
        state.scientificScope === scope &&
        onSpotClick &&
        spotOverlay &&
        spotOverlay.sourceId === source.id &&
        spotOverlay.sourceSha256 === source.sha256 &&
        spotOverlay.width === extent.width &&
        spotOverlay.height === extent.height &&
        drawingMode === "navigate"
      ) {
        const hit = hitTestViewportSpot(spotOverlay, point, state.camera.scale);
        onSpotClick(hit, point);
      }
      if (isCurrentPlaneReady && state.scientificScope === scope && onObjectClick && drawingMode === "navigate") {
        onObjectClick(point);
      }
      if (!onPoint && !onResultPoint) return;
      if (isCurrentPlaneReady && state.scientificScope === scope && drawingMode === "polygon" && draft.length >= 3) {
        const start = sourceToScreen(state.camera, size, extent, draft[0].x, draft[0].y);
        const bounds = fieldBounds(event.currentTarget);
        if (Math.hypot(start.x - event.clientX + bounds.left,
          start.y - event.clientY + bounds.top) <= 10) {
          setDraftClosed(true); return;
        }
      }
      if (isCurrentPlaneReady && state.scientificScope === scope && onPoint && point.x >= 0 && point.y >= 0 && point.x < extent.width && point.y < extent.height) onPoint(point);
    }} onPointerCancel={(event) => cancelPointerInteraction(event.pointerId)}
    onLostPointerCapture={(event) => cancelPointerInteraction(event.pointerId)}
    onDoubleClick={(event) => {
      if (!isCurrentPlaneReady || event.target !== canvas.current || drawingMode !== "polygon" || draft.length < 3) return;
      event.preventDefault(); event.stopPropagation();
      const a = sourceToScreen(camera, size, extent, draft.at(-2)!.x, draft.at(-2)!.y);
      const b = sourceToScreen(camera, size, extent, draft.at(-1)!.x, draft.at(-1)!.y);
      const points = Math.hypot(a.x - b.x, a.y - b.y) <= 1 ? draft.slice(0, -1) : draft;
      if (points.length < 3) return;
      if (points.length !== draft.length) onDraftChange?.(points);
      setDraftClosed(true);
    }}
    onKeyDown={(event) => {
      if (event.target !== event.currentTarget) return;
      if (event.key === "Escape" && drag.current?.pan) endDrag();
      if (event.key === "Escape" && (draft.length || onClearAnnotationDraft)) {
        event.preventDefault(); event.stopPropagation();
        endDrag(); setRegionDraft([]);
        if (onClearAnnotationDraft) onClearAnnotationDraft();
        else onDraftChange?.([]);
        setDraftClosed(false);
        setDraftLimitReached(false); return;
      }
      if (isCurrentPlaneReady && event.key === "Enter" && drawingMode === "polygon" && draft.length >= 3) {
        event.preventDefault(); event.stopPropagation(); setDraftClosed(true); return;
      }
      if (["+", "=", "-", "f", "0", "1", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) event.preventDefault();
      if (event.key === "+" || event.key === "=") changeZoom(1.25);
      else if (event.key === "-") changeZoom(0.8);
      else if (event.key === "f" || event.key === "0") fitView();
      else if (event.key === "1") zoomToNative();
      else if (event.key.startsWith("Arrow")) {
        navigate((old) => {
          const step = event.shiftKey ? 1 : 80 / old.scale;
          return boundedCamera({ ...old,
            x: old.x + (event.key === "ArrowLeft" ? -step : event.key === "ArrowRight" ? step : 0),
            y: old.y + (event.key === "ArrowUp" ? -step : event.key === "ArrowDown" ? step : 0) }, extent, size, insets);
        });
      }
    }}>
    <canvas ref={canvas} aria-label="Source image and bound annotations" />
    <div className="image-view-command-rail" data-combined={joinReadout || undefined}>
    <div className="image-view-tools" role="group" aria-label="Image navigation"
      style={!dockedControls && toolsPosition ? { left: toolsPosition.x, top: toolsPosition.y, transform: "none" } : undefined}>
      {!dockedControls && <button aria-label="Move navigation toolbar" title="Drag or use arrow keys to move the toolbar" className="toolbar-handle"
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture(event.pointerId);
          const bounds = event.currentTarget.parentElement!.getBoundingClientRect(), parent = frame.current!.getBoundingClientRect();
          toolsDrag.current = { x: event.clientX, y: event.clientY, left: bounds.left - parent.left, top: bounds.top - parent.top };
        }} onPointerMove={(event) => {
          const start = toolsDrag.current; if (!start) return;
          const width = event.currentTarget.parentElement!.offsetWidth;
          setToolsPosition({ x: Math.max(0, Math.min(size.width - width, start.left + event.clientX - start.x)),
            y: Math.max(0, Math.min(size.height - 42, start.top + event.clientY - start.y)) });
        }} onPointerUp={() => { toolsDrag.current = null; }} onPointerCancel={() => { toolsDrag.current = null; }}
        onKeyDown={(event) => {
          if (!event.key.startsWith("Arrow")) return; event.preventDefault();
          const bounds = event.currentTarget.parentElement!.getBoundingClientRect(), parent = frame.current!.getBoundingClientRect();
          setToolsPosition({ x: Math.max(0, Math.min(size.width - bounds.width, bounds.left - parent.left + (event.key === "ArrowLeft" ? -10 : event.key === "ArrowRight" ? 10 : 0))),
            y: Math.max(0, Math.min(size.height - bounds.height, bounds.top - parent.top + (event.key === "ArrowUp" ? -10 : event.key === "ArrowDown" ? 10 : 0))) });
        }}><GripVertical /></button>}
      <button title="Fit the complete image (F)" aria-label="Fit image" onClick={fitView}><Scan />{dockedControls && <span>Fit</span>}</button>
      <button title="One source pixel per display pixel (1)" onClick={zoomToNative}>1:1</button>
      <button title="Zoom out (−)" aria-label="Zoom out" onClick={() => changeZoom(0.8)}><Minus /></button>
      <output aria-label="Native pixel zoom" title="100% is one original pixel per physical display pixel">{Math.round(camera.scale * dpr * 100)}%</output>
      <button title="Zoom in (+)" aria-label="Zoom in" onClick={() => changeZoom(1.25)}><Plus /></button>
      <button title="Toggle fullscreen" aria-label="Toggle fullscreen" onClick={() => { void (document.fullscreenElement ? document.exitFullscreen() : frame.current?.requestFullscreen()); }}><Maximize /></button>
      {dockedControls && <div className="image-display-sampling" role="group" aria-label="Display sampling">
        {([
          ["auto", "Auto", "Smooth below 1:1 native pixels and use nearest pixels at or above 1:1"],
          ["nearest", "Nearest pixel", "Nearest-pixel source display at every zoom"],
          ["smooth", "Smooth", "Smoothed source display at every zoom"],
        ] as const).map(([mode, label, title]) => (
          <button
            key={mode}
            type="button"
            aria-pressed={activeDisplaySampling === mode}
            title={title}
            onClick={() => selectDisplaySampling(mode)}
          >
            {label}
          </button>
        ))}
      </div>}
      {dockedControls && <button type="button" className="image-toolbar-dock" aria-label="Move navigation toolbar"
        title={dockAtBottom ? "Dock navigation above image" : "Dock navigation below image"}
        onClick={() => setDockAtBottom((bottom) => !bottom)}>
        {dockAtBottom ? <PanelTop /> : <PanelBottom />}
      </button>}
    </div>
    {!inlineProgress && loadingStatus}
    {draftLimitReached && <div className="image-drawing-status" role="status">
      {freehandPointLimit < 3
        ? "Freehand needs at least three available vertices. Remove saved annotations before drawing another region."
        : `Sampling stopped at the ${freehandPointLimit.toLocaleString()}-point limit; the rest of the trace was not captured. Release, then save or clear it.`}
    </div>}
      {joinReadout && readout}
    </div>
    {!joinReadout && readout}
    {hasNavigator && prepared && (
      <div
        className="image-navigator-panel image-navigator"
        style={{
          width: navWidth,
          ...(!dockedControls && navPosition
            ? { left: navPosition.x, top: navPosition.y, right: "auto", bottom: "auto" }
            : {}),
        }}
      >
        {dockedControls ? <span className="image-navigator-caption">Navigator</span> : <div
          className="image-navigator-header"
          onPointerDown={(event) => {
            event.currentTarget.setPointerCapture(event.pointerId);
            const panel = event.currentTarget.parentElement!;
            const bounds = panel.getBoundingClientRect();
            const parent = frame.current!.getBoundingClientRect();
            navDrag.current = {
              x: event.clientX,
              y: event.clientY,
              left: bounds.left - parent.left,
              top: bounds.top - parent.top,
            };
          }}
          onPointerMove={(event) => {
            const start = navDrag.current;
            if (!start) return;
            const maxRight = overlayRight > 0 ? size.width - overlayRight : size.width;
            const panelHeight = event.currentTarget.parentElement!.offsetHeight;
            const newX = Math.max(8, Math.min(maxRight - navWidth - 8, start.left + event.clientX - start.x));
            const newY = Math.max(8, Math.min(size.height - panelHeight - 8, start.top + event.clientY - start.y));
            setNavPosition({ x: newX, y: newY });
          }}
          onPointerUp={() => { navDrag.current = null; }}
          onPointerCancel={() => { navDrag.current = null; }}
        >
          <span className="image-navigator-handle" aria-hidden="true">⠿</span>
          <span className="image-navigator-title">Navigator</span>
          <button
            type="button"
            className="image-navigator-reset"
            title="Reset navigator position and size"
            aria-label="Reset navigator position"
            onClick={(e) => {
              e.stopPropagation();
              setNavPosition(null);
              setNavWidth(130);
            }}
          >
            ↺
          </button>
        </div>}
        <div
          className="image-navigator-body"
          role="button"
          tabIndex={0}
          aria-label="Overview navigator"
          title="Click to navigate the full image. Use the arrow keys to pan, Home to center."
          onKeyDown={(event) => {
            const directions: Record<string, [number, number]> = {
              ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1],
            };
            const direction = directions[event.key];
            if (!direction && event.key !== "Home" && event.key !== "Enter" && event.key !== " ") return;
            event.preventDefault(); event.stopPropagation();
            navigate((old) => ({ ...old,
              x: direction ? Math.min(extent.width, Math.max(0, old.x + direction[0] * extent.width / 10)) : extent.width / 2,
              y: direction ? Math.min(extent.height, Math.max(0, old.y + direction[1] * extent.height / 10)) : extent.height / 2,
            }));
          }}
          onClick={(event) => {
            const bounds = event.currentTarget.getBoundingClientRect();
            navigate((old) => ({
              ...old,
              x: (event.clientX - bounds.left) / bounds.width * extent.width,
              y: (event.clientY - bounds.top) / bounds.height * extent.height,
            }));
          }}
          style={{ aspectRatio: `${extent.width} / ${extent.height * extent.aspectY}` }}
        >
          <img src={cache.current.tiles.get(OVERVIEW_KEY)?.image.src} alt="" />
          <i
            style={{
              left: `${Math.max(0, first.x) / extent.width * 100}%`,
              top: `${Math.max(0, first.y) / extent.height * 100}%`,
              width: `${Math.max(0, Math.min(extent.width, last.x) - Math.max(0, first.x)) / extent.width * 100}%`,
              height: `${Math.max(0, Math.min(extent.height, last.y) - Math.max(0, first.y)) / extent.height * 100}%`,
            }}
          />
        </div>
        {!dockedControls && <div
          className="image-navigator-resize-handle"
          title="Drag to resize navigator"
          onPointerDown={(event) => {
            event.currentTarget.setPointerCapture(event.pointerId);
            event.stopPropagation();
            navResizeDrag.current = {
              startX: event.clientX,
              startWidth: navWidth,
            };
          }}
          onPointerMove={(event) => {
            const start = navResizeDrag.current;
            if (!start) return;
            const delta = event.clientX - start.startX;
            const maxAllowedWidth = overlayRight > 0 ? Math.min(320, size.width - overlayRight - 32) : 320;
            const nextWidth = Math.max(80, Math.min(maxAllowedWidth, start.startWidth + delta));
            setNavWidth(nextWidth);
          }}
          onPointerUp={() => { navResizeDrag.current = null; }}
          onPointerCancel={() => { navResizeDrag.current = null; }}
        />}
      </div>
    )}
  </div>;
}
