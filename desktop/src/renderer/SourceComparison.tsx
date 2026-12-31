import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { ResearchDesktopApi, ResearchSelection, ResearchSource } from "../shared/research-contracts";
import { CompactChannelControls } from "./CompactChannelControls";
import { sanitizeRendererError } from "./ContextHelp";
import { ImageViewport, type DisplaySamplingMode, type ViewerChannel as Channel } from "./ImageViewport";
import { initialSourceDisplay, rgbChannelsForPlane, type SourceDisplayDefaults } from "./initial-source-display";
import type { UserPreferences } from "./preferences";
import type { DisplayMatch, PresentationStream } from "./presentation-stream";
import { clampSelection, DEFAULT_SELECTION, sourceMetadata } from "./source-selection";
import type { SavedSourceView, SourceViewState } from "./source-view-store";
import { ValidatedNumberInput } from "./ValidatedNumberInput";
import type { Camera } from "./viewer-camera";

type CurrentView = Pick<SourceViewState, "selection" | "channels" | "projection" | "camera"> &
  { sourceId: string; sourceSha256: string };

function comparisonTitles(sources: ResearchSource[]) {
  const counts = new Map<string, number>();
  for (const { name } of sources) counts.set(name, (counts.get(name) ?? 0) + 1);
  return new Map(sources.map(({ id, name }, index) => [id, counts.get(name) === 1 ? name : `Image ${index + 1}   ${name}`]));
}

type ComparisonPaneView = {
  sourceId: string;
  sourceSha256: string;
  selection: ResearchSelection;
  channels: Channel[];
  initialCamera: Camera | null;
  projection: SourceViewState["projection"];
  loading: boolean;
};

function comparisonSelection(source: ResearchSource): ResearchSelection {
  const dimensions = sourceMetadata(source).dimensions;
  return {
    ...DEFAULT_SELECTION,
    width: dimensions.x,
    height: dimensions.y,
    z: Math.floor(dimensions.z / 2),
  };
}

function comparisonChannels(value: unknown, source: ResearchSource): Channel[] {
  const dimensions = sourceMetadata(source).dimensions;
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
  entering: CurrentView | null,
  onError: (value: string) => void,
) {
  const token = useRef(0);
  const observedCamera = useRef<Camera | null>(null);
  const observeCamera = useCallback((camera: Camera) => { observedCamera.current = camera; }, []);
  const dimensions = useMemo(() => sourceMetadata(source).dimensions, [source.id, source.sha256]);
  const [view, setView] = useState<ComparisonPaneView>(() => ({
    sourceId: source.id,
    sourceSha256: source.sha256,
    selection: comparisonSelection(source),
    channels: [],
    initialCamera: null,
    projection: "plane",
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
      projection: "plane",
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
      // The persisted view may lag the most recent pan, Z change or tone edit.
      const state = entering?.sourceId === source.id && entering.sourceSha256 === source.sha256 ? entering : saved.state;
      const initial = state ?? await initialSourceDisplay(api, source, defaultsValue as SourceDisplayDefaults, false, comparisonSelection(source).z);
      if (token.current !== currentToken) return;
      const channels = comparisonChannels(initial.channels, source);
      const selection = clampSelection(state?.selection ?? comparisonSelection(source), dimensions);
      const initialCamera = comparisonCamera(state?.camera);
      const projection = state?.projection ?? "plane";
      if (projection !== "plane" && ((projection !== "mean" && projection !== "max") || !selection.z_stop || selection.z_stop <= selection.z))
        throw new Error("This comparison needs a valid projection range.");
      setView({
        sourceId: source.id,
        sourceSha256: source.sha256,
        selection,
        channels,
        initialCamera,
        projection,
        loading: false,
      });
    }).catch((caught) => {
      if (token.current !== currentToken) return;
      setView((previous) => ({ ...previous, loading: false }));
      onError(sanitizeRendererError(caught instanceof Error ? caught.message : "Could not prepare the comparison display."));
    });
    return () => { if (token.current === currentToken) token.current++; };
  }, [api, dimensions, entering, onError, source.id, source.sha256]);

  const ready = view.sourceId === source.id && view.sourceSha256 === source.sha256 &&
    !view.loading && view.channels.length > 0;
  const setSelection = useCallback((selection: ResearchSelection) => {
    setView((previous) => previous.sourceId === source.id && previous.sourceSha256 === source.sha256
      ? { ...previous, selection: clampSelection(selection, dimensions),
        channels: rgbChannelsForPlane(previous.channels, ["RGB", "RGBA"].includes(source.metadata.sample_semantics ?? ""), selection.c) }
      : previous);
  }, [dimensions, source.id, source.sha256]);
  const setChannels = useCallback((channels: Channel[]) => {
    setView((previous) => previous.sourceId === source.id && previous.sourceSha256 === source.sha256
      ? { ...previous, channels }
      : previous);
  }, [source.id, source.sha256]);
  const singlePlane = () => setView(previous => ({ ...previous, projection: "plane",
    selection: { ...previous.selection, z_stop: undefined } }));
  return { ...view, ready, setSelection, setChannels, singlePlane, observedCamera, observeCamera };
}

function displayMatchCompatibility(
  sourceA: ResearchSource,
  sourceB: ResearchSource,
  channelsA: Channel[],
  channelsB: Channel[],
): { compatible: true } | { compatible: false; reason: string } {
  const dimensionsA = sourceMetadata(sourceA).dimensions;
  const dimensionsB = sourceMetadata(sourceB).dimensions;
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
  sources,
  titles,
  onSource,
  pane,
  preferences,
  controlledCamera,
  linkedTarget,
  displayMatch,
  presentation,
  onCameraGesture,
  onError,
}: {
  label: "A" | "B";
  api: ResearchDesktopApi;
  source: ResearchSource;
  sources: ResearchSource[];
  titles: Map<string, string>;
  onSource: (id: string) => void;
  pane: ReturnType<typeof useComparisonPane>;
  preferences: UserPreferences;
  controlledCamera: Camera | null;
  linkedTarget?: Camera;
  displayMatch?: DisplayMatch;
  presentation?: PresentationStream;
  onCameraGesture: (pane: "A" | "B", camera: Camera) => void;
  onError: (value: string) => void;
}) {
  const reportGesture = useCallback((camera: Camera) => onCameraGesture(label, camera), [label, onCameraGesture]);
  const dimensions = sourceMetadata(source).dimensions;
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
      {sources.length === 1 ? <span title={source.name}>{source.name}</span> :
        <select className="research-ab-source" aria-label={`Pinned Source ${label}`} title={titles.get(source.id)}
          value={source.id} onChange={event => onSource(event.target.value)}>
          {sources.map(item => <option key={item.id} value={item.id}>{titles.get(item.id)}</option>)}
        </select>}
      <div className="research-ab-plane-controls" aria-label={`Pane ${label} plane controls`}>
        {dimensions.t > 1 && <label>
          T
          <ValidatedNumberInput key={`${source.id}:${source.sha256}`} label={`Pane ${label} time`} integer minimum={1} maximum={dimensions.t}
            value={pane.selection.t + 1} disabled={dimensions.t <= 1 || !pane.ready}
            onValue={(value) => { pane.setSelection({ ...pane.selection, t: value - 1 }); return true; }} />
        </label>}
        {pane.projection !== "plane" ? <button type="button" onClick={pane.singlePlane}
          title="Switch this pane to the first plane in the projection">
          {pane.projection === "max" ? "Max" : "Mean"} Z {pane.selection.z + 1}–{pane.selection.z_stop} ×
        </button> : dimensions.z > 1 && <label>
          Z
          <ValidatedNumberInput key={`${source.id}:${source.sha256}`} label={`Pane ${label} Z`} integer minimum={1} maximum={dimensions.z}
            value={pane.selection.z + 1} disabled={dimensions.z <= 1 || !pane.ready}
            onValue={(value) => { pane.setSelection({ ...pane.selection, z: value - 1 }); return true; }} />
        </label>}
        {dimensions.c === 1 && source.metadata.channel_names?.[0] &&
          <span aria-label={`Pane ${label} channel view`}>{source.metadata.channel_names[0]}</span>}
        {dimensions.c > 1 && <label>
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
        </label>}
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
        projection={pane.projection}
        presentationTitle={titles.get(source.id)}
        initialCamera={pane.initialCamera}
        controlledCamera={controlledCamera}
        cameraLinked={Boolean(linkedTarget)}
        linkedTarget={linkedTarget}
        presentation={presentation}
        presentationLane={label}
        displayMatch={displayMatch}
        onCamera={pane.observeCamera}
        onCameraGesture={reportGesture}
        onError={onError}
        requestLane={`comparison-${label.toLowerCase()}`}
      /> : <p role="status" className="research-ab-loading">Preparing {source.name}…</p>}
    </div>
  </div>;
}

export function SourceComparison({
  api,
  sources,
  initialSourceId,
  activeView,
  preferences,
  presentation,
  inspector,
  toolbar,
  onDisplay,
  onError,
}: {
  api: ResearchDesktopApi;
  sources: ResearchSource[];
  initialSourceId: string;
  activeView: CurrentView | null;
  preferences: UserPreferences;
  presentation?: PresentationStream;
  inspector: HTMLElement | null;
  toolbar: HTMLElement | null;
  onDisplay: () => void;
  onError: (value: string) => void;
}) {
  const firstId = sources.some((item) => item.id === initialSourceId) ? initialSourceId : sources[0].id;
  const [sourceAId, setSourceAId] = useState(firstId);
  const [sourceBId, setSourceBId] = useState(sources.find((item) => item.id !== firstId)?.id ?? firstId);
  const sourceA = sources.find((item) => item.id === sourceAId) ?? sources[0];
  const sourceB = sources.find((item) => item.id === sourceBId) ?? sourceA;
  const [entering] = useState(activeView);
  const titles = useMemo(() => comparisonTitles(sources), [sources]);
  const paneA = useComparisonPane(api, sourceA, entering, onError);
  const paneB = useComparisonPane(api, sourceB, entering, onError);
  const [link, setLink] = useState<{
    sourceId: string; sourceSha256: string; from: "A" | "B"; camera: Camera | null;
  } | null>(null);
  const [matched, setMatched] = useState<DisplayMatch | null>(null);
  const exactCoordinateBasis = sourceA.id === sourceB.id && sourceA.sha256 === sourceB.sha256;
  const activeLink = exactCoordinateBasis && link?.sourceId === sourceA.id &&
    link.sourceSha256 === sourceA.sha256 ? link : null;
  const match = displayMatchCompatibility(sourceA, sourceB, paneA.channels, paneB.channels);
  const displayMatch = paneA.ready && paneB.ready && match.compatible &&
    matched?.a === paneA.channels && matched.b === paneB.channels ? matched : undefined;

  useEffect(() => {
    if (link && !activeLink) setLink(null);
  }, [link, activeLink]);

  const publishGesture = useCallback((from: "A" | "B", camera: Camera) => {
    if (!exactCoordinateBasis) return;
    setLink(previous => previous?.sourceId === sourceA.id && previous.sourceSha256 === sourceA.sha256
      ? { ...previous, from, camera } : previous);
  }, [exactCoordinateBasis, sourceA.id, sourceA.sha256]);
  const matchDisplaySettings = () => {
    if (!match.compatible) return;
    const byIndex = new Map(paneA.channels.map((item) => [item.channel, item]));
    const applied = paneB.channels.map((item) => {
      const source = byIndex.get(item.channel)!;
      return { ...item, low: source.low, high: source.high, gamma: source.gamma,
        color: source.color, opacity: source.opacity, visible: source.visible };
    });
    paneB.setChannels(applied);
    setMatched({ a: paneA.channels, b: applied });
  };

  return <div className="research-ab-comparison">
    {toolbar && createPortal(<>
      <button type="button" onClick={matchDisplaySettings} disabled={!paneA.ready || !paneB.ready || !match.compatible}
        title={match.compatible
          ? "Copy channel display settings from A to B without changing source pixels"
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
        {exactCoordinateBasis ? "Link pan and zoom" : "Link pan/zoom (No verified transform)"}
      </label>
      {!inspector && <button type="button" onClick={onDisplay}>Adjust display</button>}
    </>, toolbar)}
    {inspector && createPortal(<>
      <p>Display changes are temporary. Matching display settings does not establish equivalent signal.</p>
      {([["A", sourceA, paneA], ["B", sourceB, paneB]] as const).map(([label, source, pane]) =>
        <section key={label} aria-label={`Pane ${label} display`}>
          <h3><strong>{label}</strong>{sourceA.id === sourceB.id ? "Display" : titles.get(source.id)}</h3>
          {pane.ready && <CompactChannelControls inInspector source={source} channels={pane.channels}
            onChannels={pane.setChannels} onSourceChannel={c => pane.setSelection({ ...pane.selection, c })} />}
        </section>)}
    </>, inspector)}
    {displayMatch &&
      <div role="status" className="research-ab-notice">Display settings matched (A → B). Raw pixel values remain unchanged.</div>}
    <div className="research-ab-container">
      <ComparisonPane label="A" api={api} source={sourceA} sources={sources} titles={titles} onSource={setSourceAId} pane={paneA} preferences={preferences}
        linkedTarget={activeLink?.camera ?? undefined} controlledCamera={activeLink?.from === "B" ? activeLink.camera : null}
        presentation={presentation} displayMatch={displayMatch} onCameraGesture={publishGesture} onError={onError} />
      <ComparisonPane label="B" api={api} source={sourceB} sources={sources} titles={titles} onSource={setSourceBId} pane={paneB} preferences={preferences}
        linkedTarget={activeLink?.camera ?? undefined} controlledCamera={activeLink?.from === "A" ? activeLink.camera : null}
        presentation={presentation} displayMatch={displayMatch} onCameraGesture={publishGesture} onError={onError} />
    </div>
  </div>;
}
