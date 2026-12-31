import { Slider } from "./Slider";
import { useCallback, useEffect, useMemo, useRef, useState, type Ref } from "react";
import { ArrowRight, Check, ChevronDown, Contrast, Copy, RotateCcw, Undo2, X } from "lucide-react";
import type {
  BatchChannelColorsResponse,
  ResearchDesktopApi,
  ResearchSelection,
  ResearchSource,
} from "../shared/research-contracts";
import type { ViewerChannel } from "./ImageViewport";
import { rawVolumeUnavailableReason } from "./raw-volume-eligibility";
import { DisplayLevels } from "./DisplayLevels";
import { HistogramPlot, outsidePercent, usePlaneHistogram } from "./DisplayHistogram";
import { checkColorPreview } from "./batch-color-mapping";
import { batchColourError, BatchChannelColorsDialog } from "./BatchChannelColorsDialog";
import { ValidatedNumberInput as NumberSetting } from "./ValidatedNumberInput";
import type { AutoRangeStatus, ChannelEdit, DisplayHistogram, DisplaySections, DisplayProjection, SourceInterpretation } from "../shared/display-inspector-api";
import { applyDisplayChannelEdit } from "./display-channel-edit";
import type { ImageTask } from "./workbench-discovery";

export type { SourceInterpretation } from "../shared/display-inspector-api";

export function SourceDisplayPanel({ source, selection, analysisSelection: workingRegion, onSelection, channels, onChannels,
  projection, onProjection, onAuto, autoStatus, onUndoAuto, onReset, onCompare, interpretation, onInterpretation,
  viewReady = false, histogramTarget, sections, onSections, histogram: suppliedHistogram,
  rgbMapping = null, onRgbMapping, onTask, suggestedTask, api,
  sources, selectedSourceIds, onBeforeBatch, onBatchApplied, inspector,
}: {
  source: ResearchSource; selection: ResearchSelection; analysisSelection?: ResearchSelection; onSelection?: (value: ResearchSelection) => void;
  channels: ViewerChannel[]; onChannels?: (channels: ViewerChannel[]) => void;
  projection: DisplayProjection; onProjection?: (value: DisplayProjection) => void;
  autoStatus?: AutoRangeStatus; onUndoAuto?: (serial: number) => void;
  onAuto: (channel?: number) => void; onReset: () => void; onCompare: (active: boolean) => void;
  interpretation: SourceInterpretation; onInterpretation?: (value: SourceInterpretation) => void;
  viewReady?: boolean;
  histogramTarget?: Ref<HTMLDetailsElement>;
  sections?: DisplaySections;
  onSections?: (sections: DisplaySections, sampling: boolean) => void;
  histogram?: DisplayHistogram;
  suggestedTask?: { tab: ImageTask; label: string };
  onTask?: (task: ImageTask | "Analyze" | "Quantify" | "volume") => void;
  rgbMapping?: [number, number, number] | null; onRgbMapping?: (mapping: [number, number, number] | null) => void;
  api?: Pick<ResearchDesktopApi, "execute">;
  sources?: ResearchSource[];
  selectedSourceIds?: string[];
  onBeforeBatch?: () => Promise<void>;
  inspector?: {
    onChannelEdit: (channel: number, edit: ChannelEdit) => void;
    onPlane: (axis: "t" | "c" | "z", value: number) => void;
    onProjection: (projection: DisplayProjection) => void;
    restoreDrafts?: number;
  };
  onBatchApplied?: (response: BatchChannelColorsResponse, activeChannels: ViewerChannel[] | null) => void;
}) {
  const dimensions = source.metadata.dimensions ?? { x: source.metadata.shape?.at(-1) ?? 1,
    y: source.metadata.shape?.at(-2) ?? 1, z: source.metadata.shape?.length === 3 ? source.metadata.shape[0] : 1, t: 1, c: 1 };
  const rgbMaximum = source.metadata.channel_dtypes?.[selection.c] === "uint16" ? 65535 : 255;
  const rgba = source.metadata.sample_semantics === "RGBA";
  const rgb = rgba || source.metadata.sample_semantics === "RGB";
  const volumeUnavailable = inspector ? null : rawVolumeUnavailableReason(source);
  const volumeAction = interpretation === "volume" || interpretation === "medical" && dimensions.z > 1;
  const information = useRef<HTMLDetailsElement>(null);
  const closeInformation = () => {
    if (!information.current) return;
    information.current.open = false;
    information.current.querySelector("summary")?.focus();
  };
  useEffect(() => { if (information.current) information.current.open = false; }, [source.id]);
  const [playing, setPlaying] = useState(false);
  const [histogramRequested, setHistogramRequested] = useState(false);
  const display = useRef<HTMLDivElement>(null);
  // Restore disclosure state once at dock/undock. Later snapshots must never
  // reopen a section the researcher has just closed.
  const initial = useRef(sections).current;
  const reportSections = useRef(onSections);
  reportSections.current = onSections;
  const updateHistogramDemand = useCallback(() => {
    const root = display.current;
    if (!root) return;
    const open = (key: string) => Array.from(root.querySelectorAll<HTMLDetailsElement>(`details[open][${key}]`),
      element => Number(element.getAttribute(key)));
    const state = { channels: open("data-source-channel"), levels: open("data-source-levels") };
    const sampling = !playing && state.levels.some(id => rgb || state.channels.includes(id));
    setHistogramRequested(sampling);
    reportSections.current?.(state, sampling);
  }, [rgb, playing]);
  useEffect(updateHistogramDemand, [source.id, source.sha256, updateHistogramDemand]);
  const localHistogram = usePlaneHistogram(api, source, selection, histogramRequested && !inspector, viewReady);
  const result = inspector ? suppliedHistogram : localHistogram;
  const histogram = result === "unavailable" ? null : result;
  const [mappingDraft, setMappingDraft] = useState<[number, number, number]>(rgbMapping ?? [0, 1, 2]);
  useEffect(() => { setMappingDraft(rgbMapping ?? [0, 1, 2]); }, [source.id, rgbMapping]);
  useEffect(() => { setPlaying(false); }, [source.id, source.sha256]);
  const comparing = useRef(false);
  const [holdingLevels, setHoldingLevels] = useState(false);
  const onCompareRef = useRef(onCompare);
  onCompareRef.current = onCompare;
  const changeComparison = useCallback((active: boolean) => {
    if (comparing.current === active) return;
    comparing.current = active;
    setHoldingLevels(active);
    onCompareRef.current(active);
  }, []);
  useEffect(() => {
    const release = () => changeComparison(false);
    window.addEventListener("blur", release);
    return () => { window.removeEventListener("blur", release); release(); };
  }, [source.id, source.sha256, changeComparison]);
  // Keep the working bounds and scalar input when leaving a saved overlay.
  const analysisSelection = workingRegion ?? selection;
  const navigationPlane = useMemo<ResearchSelection>(() => workingRegion ? {
    ...workingRegion, z: selection.z, t: selection.t, c: rgb ? selection.c : workingRegion.c, z_stop: undefined,
  } : selection, [workingRegion, selection, rgb]);
  const selectAxis = useCallback((axis: "t" | "c" | "z", value: number) => {
    if (inspector) inspector.onPlane(axis, value);
    else onSelection?.({ ...navigationPlane, [axis]: value });
  }, [inspector, onSelection, navigationPlane]);
  useEffect(() => {
    if (!playing || !viewReady || dimensions.t < 2) return;
    const timer = setTimeout(() => selectAxis("t", (selection.t + 1) % dimensions.t), 200);
    return () => clearTimeout(timer);
  }, [playing, viewReady, dimensions.t, selection.t, selectAxis]);
  const update = (channel: number, changes: Partial<ViewerChannel>) => onChannels?.(channels.map((item) => item.channel === channel ? { ...item, ...changes } : item));
  const editChannel = (channel: ViewerChannel, edit: ChannelEdit) => {
    const next = applyDisplayChannelEdit(channel, edit, rgb ? rgbMaximum : null);
    if (!next) return false;
    if (inspector) inspector.onChannelEdit(channel.channel, edit);
    else update(channel.channel, next);
    return true;
  };
  const [batchColorsOpen, setBatchColorsOpen] = useState(false);
  const [batchOpening, setBatchOpening] = useState(false);
  const [batchUndo, setBatchUndo] = useState<{
    palettes: Record<string, Array<{ channel: number; color: string }>>;
    expectedRevisions: Record<string, number>;
  } | null>(null);
  const [undoBusy, setUndoBusy] = useState(false);
  const [undoStatus, setUndoStatus] = useState<{ role: "status" | "alert"; text: string } | null>(null);
  const copyColorsLabel = selectedSourceIds && selectedSourceIds.length > 1
    ? `Copy colours to images… (${selectedSourceIds.length})`
    : "Copy colours to images…";

  const undoBatchColors = async () => {
    if (!batchUndo || !api || undoBusy || batchOpening) return;
    setUndoBusy(true);
    setUndoStatus(null);
    try {
      await onBeforeBatch?.();
      const sourceIds = Object.keys(batchUndo.palettes);
      const expectedRevisions = Object.fromEntries(sourceIds.map((sourceId) => [
        sourceId,
        batchUndo.expectedRevisions[sourceId],
      ]));
      const preflight = checkColorPreview(await api.execute("batch_channel_colors", {
        source_ids: sourceIds,
        preview_only: true,
        mapping_mode: "restore",
        restore_palettes: batchUndo.palettes,
        expected_revisions: expectedRevisions,
      }) as BatchChannelColorsResponse, sourceIds);
      if (preflight.applicable_count !== sourceIds.length ||
          sourceIds.some(id => preflight.new_revisions[id] !== expectedRevisions[id]))
        throw new Error("Could not verify the copied colours. No settings were restored.");
      const resp = (await api.execute("batch_channel_colors", {
        source_ids: sourceIds,
        preview_only: false,
        mapping_mode: "restore",
        restore_palettes: batchUndo.palettes,
        expected_revisions: preflight.new_revisions,
      })) as BatchChannelColorsResponse;

      const activeAffected = resp.affected_sources.find(
        (s) => s.source_id === source.id && s.status === "applied"
      );
      let updatedChannels: ViewerChannel[] | null = null;
      if (activeAffected) {
        const colorLookup = new Map(activeAffected.changes.map((c) => [c.channel, c.new_color]));
        updatedChannels = channels.map((ch) =>
          colorLookup.has(ch.channel) ? { ...ch, color: colorLookup.get(ch.channel)! } : ch
        );
      }
      if (onBatchApplied) onBatchApplied(resp, updatedChannels);
      else if (updatedChannels) onChannels?.(updatedChannels);
      setUndoStatus({ role: "status", text: `Restored previous colours for ${resp.applied_count} ${resp.applied_count === 1 ? "image" : "images"}.` });
      setBatchUndo(null);
    } catch (err) {
      setUndoStatus({ role: "alert", text: batchColourError(err, true) });
    } finally {
      setUndoBusy(false);
    }
  };
  const levelsFor = (channel: ViewerChannel, globalRgb = false) => {
    const current = histogram?.source_id === source.id && histogram.source_sha256 === source.sha256 &&
      histogram.sample.t === selection.t && histogram.sample.z === selection.z &&
      (!rgb || histogram.sample.c === selection.c) ? histogram : null;
    const records = current?.histograms.filter((record) => globalRgb ? record.component < 3 : record.component === channel.channel) ?? [];
    const axes = current ? [globalRgb && dimensions.c > 1 && `C ${selection.c + 1}`,
      dimensions.z > 1 && `Z ${selection.z + 1}`, dimensions.t > 1 && `T ${selection.t + 1}`,
      current.sample.level > 0 && `level ${current.sample.level}`].filter(Boolean) : [];
    const label = globalRgb ? "RGB tone" : `Channel ${channel.channel + 1}`;
    const section = globalRgb ? 0 : channel.channel;
    return <>{(api || inspector) && <details className="source-histogram-disclosure" data-source-levels={section}
      open={initial?.levels.includes(section)} onToggle={updateHistogramDemand}
      ref={globalRgb || channel.channel === selection.c ? histogramTarget : undefined}>
      <summary>Histogram & levels</summary>
      {records.length ? <><HistogramPlot records={records} low={channel.low ?? 0} high={channel.high ?? (globalRgb ? rgbMaximum : 1)} label={label} showSliders={false} showOutside={!globalRgb || !autoStatus?.sample} fitSample={globalRgb}
        colors={globalRgb ? ["#f47d7d", "#84cf91", "#86b9ec"] : [channel.color]}
        onRange={(low, high) => {
          const nextLow = globalRgb ? Math.max(0, low) : low;
          const nextHigh = globalRgb ? Math.min(rgbMaximum, high) : high;
          if (nextHigh > nextLow) editChannel(channel, { field: "range", value: [nextLow, nextHigh],
            plane: { t: selection.t, z: selection.z, c: selection.c } });
        }} />
        <p className="source-histogram-basis"
          title={`Full-plane sample at Z ${selection.z + 1}, T ${selection.t + 1}, level ${current!.sample.level}. Pan and zoom do not change it.`}>
          {globalRgb ? source.metadata.palette ? "Palette lookup RGB values" : "Stored RGB" : "Native scalar values"},{" "}
          {current!.sample.sample_count_per_component.toLocaleString()} {globalRgb ? "pixels" : "samples"}
          {rgba && " including transparent pixels"}{axes.length > 0 && `, ${axes.join(", ")}`}
          {projection !== "plane" && ". Sampled before projection."}
        </p></>
        : <p className="source-histogram-basis" role="status">
          {playing ? "Pause playback to inspect this plane's histogram." :
            !viewReady ? "Waiting for the selected plane…" :
            result === "unavailable" ? "Histogram unavailable for this plane." : "Reading the plane sample…"}
        </p>}
    </details>}
    <DisplayLevels key={`${source.id}:${source.sha256}:${globalRgb ? selection.c : channel.channel}`}
      channel={channel} records={records} rgbMaximum={globalRgb ? rgbMaximum : null}
      medical={!globalRgb && (source.source_kind === "medical" || interpretation === "medical")}
      restoreToken={inspector?.restoreDrafts} onEdit={edit => editChannel(channel, edit)} />
    </>;
  };
  const autoButton = (channel?: number) => {
    const status = autoStatus?.channel === channel ? autoStatus : undefined;
    const undo = status?.changed && onUndoAuto ? () => onUndoAuto(status.serial) : undefined;
    const title = undo ? "Restore the range before Auto" : status ? "This range already fits the sample" :
      rgb ? "Fit one RGB range to the plane. Limit contrast gain to 2×." :
      `Fit ${channel === undefined ? "all channels" : "this channel"} to the sample at Z ${selection.z + 1}, T ${selection.t + 1}`;
    const waiting = !viewReady && !undo;
    return <button type="button" disabled={waiting} title={waiting ? "Waiting for the selected plane" : title}
      onClick={undo ?? (() => onAuto(channel))}>
      {undo ? "Undo Auto" : <>{status && <Check size={13} aria-hidden="true" />}{channel === undefined ? "Auto" : "Auto range"}</>}
    </button>;
  };
  const holdLevels = <button type="button" className="compare-source" aria-label="Hold for default levels"
    data-active={holdingLevels} title="Hold to compare the default range and gamma on the same channels"
    onPointerDown={event => { if (event.button === 0) changeComparison(true); }}
    onPointerUp={() => changeComparison(false)} onPointerLeave={() => changeComparison(false)}
    onPointerCancel={() => changeComparison(false)} onBlur={() => changeComparison(false)}
    onKeyDown={event => {
      if (event.key === "Escape") changeComparison(false);
      if (event.key === " " || event.key === "Enter") {
        event.preventDefault();
        if (!event.repeat) changeComparison(true);
      }
    }}
    onKeyUp={event => { if (event.key === " " || event.key === "Enter") changeComparison(false); }}>
    <Contrast size={14} aria-hidden="true" />Hold
  </button>;
  const sample = autoStatus?.sample;
  const sampleLabel = rgba ? "sampled pixels with nonzero alpha" : "sampled pixels";
  const imageKind = rgb ? "Colour image" : dimensions.z > 1 ? "Volume" : dimensions.c > 1 ? "Multichannel image" : "Scalar image";
  return <div ref={display} className="research-panel source-display">
    <div className="source-presentation">
      {suggestedTask && onTask && interpretation === "auto"
        ? <button type="button" className="source-task" onClick={() => onTask(suggestedTask.tab)}>
            {suggestedTask.label}<ArrowRight aria-hidden="true" size={14} />
          </button>
        : <span>{imageKind}</span>}
      <details className="source-information" ref={information}
        onKeyDown={(event) => { if (event.key === "Escape" && information.current?.open) { event.preventDefault(); event.stopPropagation(); closeInformation(); } }}>
        <summary title="Image structure and reversible presentation choices">Image info</summary>
        <div className="source-information-content">
          <div className="source-information-heading"><strong>Image information</strong>
            <button aria-label="Close image information" onClick={closeInformation}><X /></button></div>
        <dl><dt>Type</dt><dd>{imageKind}</dd>
          <dt>Dimensions</dt><dd>{dimensions.x.toLocaleString()} × {dimensions.y.toLocaleString()}</dd>
          <dt>Axes</dt><dd>{source.metadata.axes ?? "Source grid"}</dd>
          <dt>Channels / samples</dt><dd>{dimensions.c}{rgb ? ` channels, ${source.metadata.sample_semantics} samples` : " scalar channels"}</dd>
          <dt>Depth / time</dt><dd>{dimensions.z} Z, {dimensions.t} T</dd>
          {source.metadata.palette && <><dt>Colour storage</dt><dd>{source.metadata.palette.stored_index_dtype} palette indices, expanded through the source lookup table to uint16 RGB. Scalar fluorescence measurements are unavailable for these colour values.</dd></>}
          <dt>Calibration</dt><dd>{source.metadata.physical_calibration?.spacing?.map((value) => value.toLocaleString(undefined, { maximumSignificantDigits: 6 })).join(" × ") ?? "Not recorded"} {source.metadata.physical_calibration?.unit ?? ""}</dd></dl>
        {onInterpretation && <><label>Open as <select aria-label="Open as" value={interpretation} onChange={(event) => onInterpretation(event.target.value as SourceInterpretation)}>
          <option value="auto">Automatic</option><option value="generic">Generic image</option>
          <option value="histology">Histology</option><option value="fluorescence">Fluorescence</option>
          <option value="volume" disabled={volumeUnavailable !== null}>Volume</option><option value="medical">Medical research</option>
        </select></label><small>Presentation choice only. Source values and recorded axes stay intact.</small>
        {dimensions.z === 1
          ? <small>This 2D source has one Z plane. Volume rendering requires measured depth.</small>
          : volumeUnavailable && <small>{volumeUnavailable}</small>}
        </>}
        {!rgb && dimensions.c >= 3 && onRgbMapping && <div className="rgb-plane-mapping">
          <h3>RGB plane mapping</h3><p>Declare which scalar planes supply display red, green and blue. Analysis retains the original scalar channels.</p>
          {(["Red", "Green", "Blue"] as const).map((name, index) => <label key={name}>{name}<select aria-label={`${name} plane`} value={mappingDraft[index]} onChange={(event) => setMappingDraft((old) => old.map((value, position) => position === index ? Number(event.target.value) : value) as typeof old)}>
            {channels.map((channel) => <option key={channel.channel} value={channel.channel}>{source.metadata.channel_names?.[channel.channel] || `Channel ${channel.channel + 1}`}</option>)}
          </select></label>)}
          <button disabled={new Set(mappingDraft).size !== 3} onClick={() => onRgbMapping(mappingDraft)}>Apply RGB mapping</button>
          {rgbMapping && <button onClick={() => onRgbMapping(null)}>Restore source composite</button>}
          {new Set(mappingDraft).size !== 3 && <small>Choose three distinct source planes.</small>}
        </div>}
      </div></details>
    </div>
    {onTask && interpretation !== "auto" && <div className="source-context-actions" aria-label="Actions for this presentation">
      <span>{({ generic: "Image", histology: "Histology", fluorescence: "Fluorescence", volume: "Volume", medical: "Medical research" } as const)[interpretation]}</span>
      <button onClick={() => onTask("Annotate")}>{interpretation === "histology" ? "Annotate tissue" : "Draw & measure"}</button>
      <button
        disabled={volumeAction && volumeUnavailable !== null}
        title={volumeAction ? volumeUnavailable ?? "Explore the complete raw volume" : undefined}
        onClick={() => onTask(volumeAction ? "volume" : interpretation === "fluorescence" && !rgb ? "Quantify" : "Analyze")}
      >{volumeAction ? "Explore in 3D" : interpretation === "fluorescence" && !rgb ? "Quantify channels" : "Choose analysis"}</button>
      {volumeAction && volumeUnavailable && <small>{volumeUnavailable}</small>}
      {interpretation === "medical" && <small>{source.metadata.geometry?.frame ? `${source.metadata.geometry.frame}, source world coordinates` : "No patient coordinate frame is recorded; research display uses source axes."}</small>}
    </div>}
    {(dimensions.z > 1 || dimensions.t > 1 || (rgb && dimensions.c > 1)) && <div className="source-axes">
      {rgb && dimensions.c > 1 && <label>Image channel<select aria-label="Image channel" value={selection.c}
        onChange={(event) => selectAxis("c", Number(event.target.value))}>
        {Array.from({ length: dimensions.c }, (_, c) => <option key={c} value={c}>{source.metadata.channel_names?.[c] || `Channel ${c + 1}`}</option>)}
      </select></label>}
      {dimensions.z > 1 && <label className="source-axis"><span>Z</span>
        <Slider aria-label="Z plane" aria-valuetext={`${selection.z + 1} of ${dimensions.z}`}
          min={0} max={dimensions.z - 1} value={selection.z} onChange={(event) => selectAxis("z", Number(event.target.value))} />
        <output>{selection.z + 1} / {dimensions.z}</output>
      </label>}
      {dimensions.t > 1 && <div className="source-playback">
        <label className="source-axis"><span>Time</span>
          <Slider aria-label="Time frame" aria-valuetext={`${selection.t + 1} of ${dimensions.t}`}
            min={0} max={dimensions.t - 1} value={selection.t} onChange={(event) => { setPlaying(false); selectAxis("t", Number(event.target.value)); }} />
          <output>{selection.t + 1} / {dimensions.t}</output>
        </label>
        <button type="button" onClick={() => setPlaying((value) => !value)}>{playing ? "Pause" : "Play"}</button>
      </div>}
      {dimensions.z > 1 && <label className="source-axis"><span>View</span> <select aria-label="Display scope" value={projection} onChange={(event) => {
        const next = event.target.value as typeof projection;
        if (inspector) { inspector.onProjection(next); return; }
        onProjection?.(next);
        const { z_stop: _stop, ...plane } = navigationPlane;
        onSelection?.(next === "plane" ? plane : { ...plane, z: 0, z_stop: dimensions.z });
      }}><option value="plane">Single plane</option><option value="max" disabled={rgb}>Maximum projection</option><option value="mean" disabled={rgb}>Mean projection</option></select></label>}
      {rgb && dimensions.z > 1 && <small>Colour images display one Z plane at a time.</small>}
      {projection !== "plane" && <small>Z {selection.z + 1}–{selection.z_stop}, display projection</small>}
    </div>}
    {rgb ? <><div className="source-channel-heading"><h2>Image tone</h2><div className="source-channel-actions">
      {holdLevels}
      {autoButton()}
      <button type="button" className="source-channel-icon-button" aria-label="Reset display" title="Restore the source RGB display" onClick={onReset}>
        <RotateCcw size={15} aria-hidden="true" />
      </button>
    </div></div>
      <p className="source-colour-policy" role="status" title={sample && !sample.neutral
        ? `${sample.clipped.toLocaleString()} of ${sample.total.toLocaleString()} ${sampleLabel} have an RGB component outside the range.`
        : "The same range applies to red, green and blue before colour management."}>
        {!sample ? "One range for red, green and blue" : !sample.total ? "No visible pixels in this sample" :
          sample.neutral ? "Full range for a near-uniform sample" :
          `${outsidePercent(sample.clipped, sample.total)} of ${sampleLabel} outside range${sample.limited ? ". Gain limited to 2×." : ""}`}
      </p>
      {channels[0] && <div className="source-tone-settings">
        {levelsFor(channels[0], true)}
      </div>}</> : <>
      <div className="source-channel-heading">
        <h2>{rgbMapping ? "Declared RGB planes" : "Channels"}</h2>
        <div className="source-channel-actions">
          {!rgb && sources && sources.length > 0 && (
            <button
              type="button"
              className="source-channel-icon-button"
              aria-label={copyColorsLabel}
              title={copyColorsLabel}
              disabled={batchOpening || undoBusy}
              onClick={() => {
                setBatchOpening(true);
                setUndoStatus(null);
                void (onBeforeBatch?.() ?? Promise.resolve()).then(() => setBatchColorsOpen(true))
                  .catch((error) => setUndoStatus({ role: "alert", text: batchColourError(error) }))
                  .finally(() => setBatchOpening(false));
              }}
            >
              <Copy size={15} aria-hidden="true" />
            </button>
          )}
          {batchUndo && (
            <button
              type="button"
              className="source-channel-icon-button"
              aria-label="Undo colour copy"
              title="Restore the colours used before the last copy"
              disabled={batchOpening || undoBusy}
              onClick={() => void undoBatchColors()}
            >
              <Undo2 size={15} aria-hidden="true" />
            </button>
          )}
          {holdLevels}
          {autoButton()}
          <button type="button" className="source-channel-icon-button" aria-label="Reset display" title="Restore acquisition display settings" onClick={onReset}>
            <RotateCcw size={15} aria-hidden="true" />
          </button>
        </div>
      </div>
      {undoStatus && <p role={undoStatus.role}>{undoStatus.text}</p>}
      {channels.map((channel) => <details className="source-channel" key={channel.channel} data-source-channel={channel.channel}
        open={initial?.channels.includes(channel.channel)} onToggle={updateHistogramDemand}>
        <summary>
          <label className="source-channel-visibility" onClick={(event) => event.stopPropagation()}>
            <input type="checkbox" aria-label={`Channel ${channel.channel + 1} visible`} checked={channel.visible}
              onChange={(event) => editChannel(channel, { field: "visible", value: event.target.checked })} />
          </label>
          <i aria-hidden="true" style={{ background: channel.color }} />
          <span>{source.metadata.channel_names?.[channel.channel]?.trim() || `Channel ${channel.channel + 1}`}</span>
          <ChevronDown className="source-channel-chevron" size={14} aria-hidden="true" />
        </summary>
        <div className="source-channel-settings">{levelsFor(channel)}
        <label className="source-colour">Colour <input title={channel.color.toUpperCase()} aria-label={`Channel ${channel.channel + 1} color`} type="color" value={channel.color} onChange={(event) => editChannel(channel, { field: "color", value: event.target.value })} /></label>
        <label className="source-opacity">Opacity <output aria-label={`Channel ${channel.channel + 1} opacity value`}>{channel.opacity ?? 1}</output><Slider aria-label={`Channel ${channel.channel + 1} opacity`} min={0} max={1} step={0.01} value={channel.opacity ?? 1} onChange={(event) => editChannel(channel, { field: "opacity", value: Number(event.target.value) })} /></label>
        {autoButton(channel.channel)}</div>
      </details>)}
    </>}
    {!inspector && <details className="analysis-region-settings"><summary>Analysis region</summary><p>Used by analysis tools. X and Y are pixel offsets. X, Y, C, Z and T are zero-based here. Stop Z is exclusive. Moving the camera does not change this region.</p><div className="research-property-grid">
      {(["x", "y", "width", "height", "c"] as const).map((key) => <label key={key}>{key === "c" ? "Analysis channel" : key[0].toUpperCase() + key.slice(1)}<NumberSetting
        key={`${source.id}:${source.sha256}`} integer label={key === "c" ? "C" : key[0].toUpperCase() + key.slice(1)} value={analysisSelection[key]}
        minimum={key === "width" || key === "height" ? 1 : 0}
        maximum={key === "c" ? dimensions.c - 1 : key === "x" ? dimensions.x - analysisSelection.width
          : key === "y" ? dimensions.y - analysisSelection.height : key === "width" ? dimensions.x - analysisSelection.x : dimensions.y - analysisSelection.y}
        onValue={(value) => { onSelection?.({ ...analysisSelection, [key]: value }); return true; }} /></label>)}
      {dimensions.z > 1 && <>
        <label>Start Z<NumberSetting key={`${source.id}:${source.sha256}`} integer label="Z" value={analysisSelection.z} minimum={0}
          maximum={Math.min(dimensions.z - 1, (analysisSelection.z_stop ?? dimensions.z) - 1)} onValue={(z) => { onSelection?.({ ...analysisSelection, z }); return true; }} /></label>
        <label>Depth<select aria-label="Analysis depth" value={analysisSelection.z_stop === undefined ? "plane" : "volume"} onChange={(event) => {
          const { z_stop: _stop, ...plane } = analysisSelection;
          onSelection?.(event.target.value === "plane" ? plane : { ...plane, z_stop: dimensions.z });
        }}><option value="plane">One plane</option><option value="volume" disabled={rgb}>Z range</option></select></label>
        {analysisSelection.z_stop !== undefined && <label>Stop Z<NumberSetting key={`${source.id}:${source.sha256}`} integer label="Z stop" value={analysisSelection.z_stop}
          minimum={analysisSelection.z + 1} maximum={dimensions.z} onValue={(z_stop) => { onSelection?.({ ...analysisSelection, z_stop }); return true; }} /></label>}
      </>}
      {dimensions.t > 1 && <label>Time<NumberSetting key={`${source.id}:${source.sha256}`} integer label="T" value={analysisSelection.t}
        minimum={0} maximum={dimensions.t - 1} onValue={(t) => { onSelection?.({ ...analysisSelection, t }); return true; }} /></label>}
    </div></details>}
      {batchColorsOpen && sources && api && (
        <BatchChannelColorsDialog
          open={batchColorsOpen}
          onClose={() => setBatchColorsOpen(false)}
          api={api}
          activeSource={source}
          sources={sources}
          selectedSourceIds={selectedSourceIds ?? [source.id]}
          activeChannels={channels}
          onBeforeRequest={onBeforeBatch}
          onApplied={(response, updatedChannels) => {
            if (onBatchApplied) onBatchApplied(response, updatedChannels);
            else if (updatedChannels) onChannels?.(updatedChannels);
            // An unchanged or skipped image has nothing to undo. A later edit
            // there must not block restoration on the images we did recolour.
            const palettes = Object.fromEntries(response.affected_sources
              .filter(row => row.status === "applied")
              .map(row => [row.source_id, response.previous_palettes[row.source_id]]));
            setBatchUndo({ palettes, expectedRevisions: response.new_revisions });
            setUndoStatus(null);
          }}
        />
      )}
  </div>;
}
