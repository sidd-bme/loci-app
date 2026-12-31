import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { ResearchDesktopApi, ResearchSelection, ResearchSource } from "../shared/research-contracts";
import type { ViewerChannel } from "./ImageViewport";

const PHYSICAL_UNITS = new Set(["nm", "um", "µm", "μm", "mm", "m"]);
const GEOMETRY_PHYSICAL_UNITS = new Set(["nm", "um", "mm", "m"]);

function defaultChannelLabel(
  source: ResearchSource,
  channel: number,
  channelNames?: string[],
): string {
  return (
    channelNames?.[channel]?.trim() ||
    source.metadata.channel_names?.[channel]?.trim() ||
    `Channel ${channel + 1}`
  );
}

function formatDisplayNumber(value: number): string {
  if (value === 0) return "0";
  if (Number.isInteger(value) && Math.abs(value) < 1e12) return String(value);
  return Number(value.toPrecision(6)).toString();
}

function hasValidPhysicalGeometry(source: ResearchSource): boolean {
  const geometry = source.metadata.geometry;
  if (!geometry) return false;
  const affine = geometry.affine;
  if (!GEOMETRY_PHYSICAL_UNITS.has(geometry.unit ?? "") ||
      !["YX", "ZYX"].includes(geometry.axes ?? "") ||
      !Array.isArray(affine) || affine.length !== 4 ||
      affine.some((row) => !Array.isArray(row) || row.length !== 4 ||
        row.some((value) => !Number.isFinite(value))) ||
      affine[3].some((value, index) => value !== (index === 3 ? 1 : 0))) return false;
  const determinant =
    affine[0][0] * (affine[1][1] * affine[2][2] - affine[1][2] * affine[2][1]) -
    affine[0][1] * (affine[1][0] * affine[2][2] - affine[1][2] * affine[2][0]) +
    affine[0][2] * (affine[1][0] * affine[2][1] - affine[1][1] * affine[2][0]);
  const spacingX = Math.hypot(affine[0][0], affine[1][0], affine[2][0]);
  return Number.isFinite(determinant) && Math.abs(determinant) >= 1e-15 &&
    Number.isFinite(spacingX) && spacingX > 0;
}

export function SourceExportPanel({ api, source, selection, channels, channelNames, projection, onError,
  resultRegion = false, viewReady = true, defaultDpi = 300 }: {
  api: ResearchDesktopApi; source: ResearchSource; selection: ResearchSelection;
  channels: ViewerChannel[]; channelNames?: string[]; projection: "plane" | "max" | "mean";
  onError: (message: string) => void; defaultDpi?: number; resultRegion?: boolean; viewReady?: boolean;
}) {
  const [format, setFormat] = useState<"png" | "tiff">("png");
  const [scope, setScope] = useState<"overview" | "whole" | "region">("overview");
  const [layout, setLayout] = useState<"merge" | "channels-and-merge-row" | "channels-and-merge-column">("merge");
  const [invertGrayscale, setInvertGrayscale] = useState(false);
  const [dpiDraft, setDpiDraft] = useState(String(defaultDpi));
  const lastValidDpi = useRef(defaultDpi);
  const dpi = Number(dpiDraft);
  const dpiValid = Boolean(dpiDraft.trim()) && Number.isInteger(dpi) && dpi >= 72 && dpi <= 1200;
  const [scaleBar, setScaleBar] = useState(false);
  const [channelLegend, setChannelLegend] = useState(false);
  const [channelLabels, setChannelLabels] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState(false), [receipt, setReceipt] = useState("");
  const generation = useRef(0);
  const scaleReasonId = useId();
  const splitReasonId = useId();
  useEffect(() => {
    generation.current++; setReceipt(""); setBusy(false); setScaleBar(false); setChannelLegend(false);
    setLayout("merge"); setInvertGrayscale(false);
    setChannelLabels({});
  }, [source.id, source.sha256]);
  const regionUnavailable = scope === "region" && selection.level !== 0;
  useLayoutEffect(() => {
    generation.current++; setReceipt(""); setBusy(false);
  }, [selection.x, selection.y, selection.width, selection.height, selection.t, selection.z, selection.c, selection.z_stop,
    selection.level, resultRegion, projection, scope, format, channels]);
  const calibration = source.metadata.physical_calibration;
  const hasPhysicalScale = source.metadata.sample_semantics !== "RGBA" &&
    (source.metadata.geometry ? hasValidPhysicalGeometry(source) : Boolean(
      calibration?.unit && PHYSICAL_UNITS.has(calibration.unit) &&
      calibration.spacing && calibration.spacing.length >= 2 &&
      calibration.spacing.every((value) => Number.isFinite(value) && value > 0)));
  const visibleChannels = channels.filter((entry) => entry.visible && (entry.opacity ?? 1) > 0);
  const canLegend = source.metadata.sample_semantics === "none" && visibleChannels.length > 0;
  const hasScalarChannels = source.metadata.sample_semantics === "none" &&
    !source.metadata.palette && channels.length >= 2;
  const canSplitChannels = hasScalarChannels && visibleChannels.length >= 2;
  const isSplitLayout = layout !== "merge";
  const needsChannelLabels = channelLegend || isSplitLayout;
  const splitBlocked = isSplitLayout && !canSplitChannels;
  const resolvedChannelLabel = (channel: number) =>
    channelLabels[channel] ?? defaultChannelLabel(source, channel, channelNames);
  const tooLarge = format === "png" && scope === "region" &&
    (selection.width > 2048 || selection.height > 2048);
  const splitPngTooLarge = format === "png" && scope === "region" && isSplitLayout &&
    (visibleChannels.length + 1) * selection.width * selection.height > 32 * 1024 * 1024;
  const exportView = async () => {
    if (!api.exportSourceView || !viewReady || busy || regionUnavailable || tooLarge || splitPngTooLarge || !dpiValid || splitBlocked) return;
    const token = generation.current; setBusy(true); setReceipt("");
    try {
      const { x, y, width, height, level, c, z, t, z_stop } = selection;
      const plane = { x, y, width, height, level, c, z, t };
      const dimensions = source.metadata.dimensions ?? { x: source.metadata.shape?.at(-1) ?? 1,
        y: source.metadata.shape?.at(-2) ?? 1 };
      const fullPlane = { ...plane, x: 0, y: 0, width: dimensions.x, height: dimensions.y, level: 0 };
      const figurePayload = {
        dpi,
        scale_bar: scaleBar,
        channel_legend: channelLegend,
        ...(isSplitLayout ? { layout, invert_grayscale: invertGrayscale } : {}),
        channel_labels: needsChannelLabels ? visibleChannels.map((entry) => ({
          channel: entry.channel,
          name: resolvedChannelLabel(entry.channel),
          color: entry.color,
        })) : [],
      };
      const view = format === "png" && scope === "overview" ?
        { source_id: source.id, overview: true, max_edge: 1024,
          t: selection.t, z: selection.z, c: selection.c, channels,
          ...(projection === "plane" ? {} : { projection, z_stop }),
          figure: figurePayload } :
        { source_id: source.id,
          selection: projection === "plane" ? (scope === "whole" ? fullPlane : plane) :
            { ...(scope === "whole" ? fullPlane : plane), z_stop },
          channels, ...(projection === "plane" ? {} : { projection }),
          figure: figurePayload };
      const result = await api.exportSourceView({
        source_id: source.id, source_sha256: source.sha256, format, view,
      });
      if (result && token === generation.current) setReceipt(`Saved ${result.width} × ${result.height}, ${result.basename}`);
    } catch (error) { if (token === generation.current) onError(error instanceof Error ? error.message : "Could not export this view."); }
    finally { if (token === generation.current) setBusy(false); }
  };
  return <details className="source-export research-panel"><summary>Export rendered image</summary>
    {resultRegion && <p>Source at Z {selection.z + 1}, T {selection.t + 1}. Result overlay excluded.</p>}
    <label>Format<select aria-label="Rendered export format" value={format} onChange={(event) => {
      const next = event.target.value as "png" | "tiff"; setFormat(next);
      setScope(next === "png" ? "overview" : "whole"); setReceipt("");
    }}><option value="png">8-bit PNG</option><option value="tiff">16-bit TIFF</option></select></label>
    <label>Extent<select aria-label="Rendered export extent" value={scope} onChange={(event) => setScope(event.target.value as typeof scope)}>
      {format === "png" ? <option value="overview">Whole image (up to 1024 px)</option> :
        <option value="whole">Whole selected plane at full resolution</option>}
      <option value="region" disabled={selection.level !== 0}>{resultRegion ? "Result" : "Analysis"} region at source resolution</option>
    </select></label>
    {scope === "region" && !regionUnavailable && <small className="source-export-bounds">
      {selection.width.toLocaleString()} × {selection.height.toLocaleString()} px at X {selection.x.toLocaleString()}, Y {selection.y.toLocaleString()}
    </small>}
    {(canSplitChannels || isSplitLayout) && <label>Layout<select aria-label="Rendered export layout" value={layout}
      aria-describedby={splitBlocked ? splitReasonId : undefined}
      onChange={(event) => {
        const next = event.target.value as typeof layout;
        setLayout(next);
        if (next === "merge") setInvertGrayscale(false);
        setReceipt("");
      }}>
      <option value="merge">Single merge</option>
      <option value="channels-and-merge-row" disabled={!canSplitChannels}>Grayscale channels + merge (row)</option>
      <option value="channels-and-merge-column" disabled={!canSplitChannels}>Grayscale channels + merge (column)</option>
    </select></label>}
    {splitBlocked && <p id={splitReasonId} className="research-derived-notice">
      Show at least two channels to include grayscale panels.
    </p>}
    {isSplitLayout && <label><span><input aria-label="Invert grayscale channel panels" type="checkbox"
      disabled={!canSplitChannels}
      checked={invertGrayscale} onChange={(event) => setInvertGrayscale(event.target.checked)} /> Invert grayscale panels (dark on white)</span></label>}
    <label>Resolution (DPI)<input aria-label="Rendered export DPI" inputMode="numeric"
      aria-invalid={!dpiValid} value={dpiDraft} onChange={(event) => {
        const text = event.target.value, next = Number(text);
        setDpiDraft(text);
        if (text.trim() && Number.isInteger(next) && next >= 72 && next <= 1200) lastValidDpi.current = next;
      }} onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault(); event.stopPropagation(); setDpiDraft(String(lastValidDpi.current));
        }
      }} /></label>
    {!dpiValid && <p role="alert">Enter a whole number from 72 to 1200 DPI.</p>}
    <label><span><input aria-label="Include calibrated scale bar" type="checkbox" checked={scaleBar}
      disabled={!hasPhysicalScale} aria-describedby={!hasPhysicalScale ? scaleReasonId : undefined} onChange={(event) => setScaleBar(event.target.checked)} /> Include calibrated scale bar</span></label>
    {!hasPhysicalScale && <p id={scaleReasonId} className="research-derived-notice">
      {source.metadata.sample_semantics === "RGBA" ? "Scale bar unavailable for RGBA sources." :
        "Scale bar unavailable: no supported physical calibration."}
    </p>}
    <label><span><input aria-label="Include channel legend" type="checkbox" checked={channelLegend}
      disabled={!canLegend && !channelLegend}
      onChange={(event) => setChannelLegend(event.target.checked)} /> Include channel legend</span></label>
    {needsChannelLabels && visibleChannels.map((entry) => {
      const windowLabel = entry.low === undefined || entry.high === undefined
        ? "Automatic window" : `Window ${formatDisplayNumber(entry.low)}–${formatDisplayNumber(entry.high)}`;
      const gamma = formatDisplayNumber(entry.gamma);
      return <label key={entry.channel}>
        Channel {entry.channel + 1} label
        <input aria-label={channelLegend ? `Channel ${entry.channel + 1} legend label` : `Channel ${entry.channel + 1} panel label`} maxLength={80}
          value={resolvedChannelLabel(entry.channel)}
          onChange={(event) => setChannelLabels((old) => ({ ...old, [entry.channel]: event.target.value }))} />
        {isSplitLayout && <small className="research-derived-notice">
          {`${windowLabel}, γ ${gamma}${
            entry.opacity !== undefined && entry.opacity < 1 ? `, α ${formatDisplayNumber(entry.opacity)}` : ""
          }`}
        </small>}
      </label>;
    })}
    {isSplitLayout
      ? <p>Panels use the current display settings. For raw values, use Export scientific data.</p>
      : <p>{format === "png" ? "8-bit display RGB with rendering provenance." :
          "16-bit display RGB with rendering provenance."} Excludes raw values and annotations.</p>}
    {regionUnavailable && <p>This region is on a reduced-resolution level. Choose the whole image or a full-resolution region.</p>}
    {tooLarge && <p className="research-derived-notice">Draw a region no larger than 2048 × 2048 pixels for a source-resolution PNG.</p>}
    {splitPngTooLarge && <p className="research-derived-notice">This PNG exceeds the image size limit. Choose a smaller region or export TIFF.</p>}
    <button type="button" title={!viewReady ? "Waiting for the selected plane" : undefined}
      disabled={!viewReady || busy || regionUnavailable || tooLarge || splitPngTooLarge || !channels.length || !api.exportSourceView ||
      !dpiValid || splitBlocked || (channelLegend && !canLegend) ||
      (needsChannelLabels && visibleChannels.some((entry) =>
        !resolvedChannelLabel(entry.channel).trim()))}
      onClick={() => void exportView()}>{busy ? "Rendering…" : format === "png" ? "Export PNG…" : "Export TIFF16…"}</button>
    {receipt && <p role="status">{receipt}</p>}
  </details>;
}
