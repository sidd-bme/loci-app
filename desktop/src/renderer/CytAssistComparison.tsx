import { X } from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import type { CytAssistSection, CytAssistView } from "../shared/cytassist";
import type { ResearchDesktopApi, ResearchSource } from "../shared/research-contracts";
import { sanitizeRendererError } from "./ContextHelp";
import { ImageViewport, type ViewerChannel } from "./ImageViewport";
import {
  buildCytAssistSpotOverlay,
  displayMax, NORMALIZED_UNIT, NORMALIZATION_NOTE, formatDisplayValue, normalizedReadout, perTenThousand,
  computeCytAssistScaleInfo,
  sectionMatchesSource,
  type CytAssistColorTransform,
  type CytAssistScaleScope,
  type LoadedCytAssistGene,
  type ViewportSpotOverlay,
} from "./cytassist-overlay";
import "./CytAssistComparison.css";

export function cytAssistComparisonKey(section: CytAssistSection) {
  const hashes = section.input_sha256;
  return JSON.stringify([section.id, section.source_id, section.source_sha256, section.width, section.height,
    section.hires_scale, section.spot_diameter_hires_px, hashes?.matrix, hashes?.positions, hashes?.scalefactors]);
}

type Display = Pick<CytAssistView, "color_transform" | "scale_scope" | "show_overlay" | "show_excluded" | "opacity">;

type SectionInput = {
  section: CytAssistSection;
  source: ResearchSource | null;
  gene: LoadedCytAssistGene | null;
  geneError: string | null;
};

function comparisonChannels(value: unknown, sourceId: string, sourceSha256: string, channelCount: number): ViewerChannel[] {
  const response = value as { source_id?: string; source_sha256?: string; channels?: ViewerChannel[] } | null;
  if (response?.source_id !== sourceId || response.source_sha256 !== sourceSha256 ||
      !Array.isArray(response.channels) || !response.channels.length || response.channels.length > 16 ||
      response.channels.some((channel) => !channel || !Number.isInteger(channel.channel) ||
        channel.channel < 0 || channel.channel >= channelCount ||
        typeof channel.low !== "number" || !Number.isFinite(channel.low) ||
        typeof channel.high !== "number" || !Number.isFinite(channel.high) || channel.high <= channel.low ||
        !Number.isFinite(channel.gamma) || channel.gamma < 0.1 || channel.gamma > 10 ||
        typeof channel.visible !== "boolean" || !/^#[0-9a-f]{6}$/iu.test(channel.color))) {
    throw new Error("The H&E display defaults do not match the registered image.");
  }
  return response.channels;
}

function SectionImage({ api, source, section, slot, overlay, onInspect }: {
  api: ResearchDesktopApi;
  source: ResearchSource;
  section: CytAssistSection;
  slot: "active" | "comparison";
  overlay: ViewportSpotOverlay | null;
  onInspect: (barcode: string | null) => void;
}) {
  const [view, setView] = useState<{ channels: ViewerChannel[] } | { error: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const { id, sha256 } = source;
  const channelCount = source.metadata.dimensions?.c ?? 1;
  const selection = useMemo(() => ({
    t: 0, z: 0, c: 0, level: 0, x: 0, y: 0, width: section.width, height: section.height,
  }), [section.width, section.height]);
  useEffect(() => {
    let current = true;
    void api.execute("viewer_defaults", { source_id: id, t: 0, z: 0, c: 0, auto: false })
      .then((value) => {
        if (current) setView({ channels: comparisonChannels(value, id, sha256, channelCount) });
      })
      .catch((error: unknown) => {
        if (current) setView({ error: error instanceof Error
          ? sanitizeRendererError(error.message) : "Could not prepare the H&E image." });
      });
    return () => { current = false; };
  }, [api, id, sha256, channelCount, attempt]);

  const reportError = useCallback((message: string) => {
    setView({ error: sanitizeRendererError(message) });
  }, []);
  if (!view) return <p className="cytassist-comparison-placeholder" role="status">Preparing H&amp;E image…</p>;
  if ("error" in view) return <div className="cytassist-comparison-placeholder" role="status">
    <p>{view.error}</p>
    <button type="button" onClick={() => { setView(null); setAttempt((value) => value + 1); }}>Retry H&amp;E image</button>
  </div>;
  // Keep scheduling stable per slot so a replacement can supersede queued tiles.
  return <ImageViewport
    api={api}
    source={source}
    selection={selection}
    channels={view.channels}
    dockedControls
    showNavigator={false}
    showScaleBar={false}
    requestLane={`cytassist-split-${slot}`}
    spotOverlay={overlay}
    onSpotClick={(spot, point) => {
      if (point.x >= 0 && point.y >= 0 && point.x < section.width && point.y < section.height) {
        onInspect(spot?.barcode ?? null);
      }
    }}
    onError={reportError}
  />;
}

function SectionPane({
  api, input, slot, studyScope, featureId, scaleMax, display, onRetryCounts,
}: {
  api: ResearchDesktopApi;
  input: SectionInput;
  slot: "active" | "comparison";
  studyScope: string;
  featureId: string;
  scaleMax: number;
  display: Display;
  onRetryCounts: () => void;
}) {
  const heading = useId();
  const { section, source, gene, geneError } = input;
  const [inspection, setInspection] = useState<{ gene: LoadedCytAssistGene; barcode: string } | null>(null);
  // The same barcode can belong to different observations in the two sections.
  const requestedBarcode = gene && inspection?.gene === gene ? inspection.barcode : null;
  useEffect(() => { setInspection(null); }, [gene]);
  const spot = requestedBarcode ? gene?.rows.find((row) => row.barcode === requestedBarcode) : null;
  const selectedBarcode = spot?.barcode ?? null;
  const { show_overlay, show_excluded, opacity, color_transform } = display;
  const overlay = useMemo(() => !show_overlay ? null : buildCytAssistSpotOverlay({
    studyScope, section, source, gene, expectedFeatureId: featureId, scaleMax,
    transform: color_transform, opacity, showExcluded: show_excluded, selectedBarcode,
  }), [studyScope, section, source, gene, featureId, scaleMax, color_transform,
    opacity, show_excluded, show_overlay, selectedBarcode]);
  const summary = gene?.state === "measured" ? gene.summary : null;
  const spotState = requestedBarcode ? spot?.state ?? "missing_observation" : undefined;
  const outside = spot && (spot.x < 0 || spot.y < 0 || spot.x >= section.width || spot.y >= section.height);
  const hashes = section.input_sha256;

  const inspect = (barcode: string | null) => {
    setInspection(gene?.state === "measured" && barcode ? { gene, barcode } : null);
  };

  return <figure className="cytassist-comparison-pane" aria-labelledby={heading}
    data-cytassist-split-pane={slot}
    data-section-record={section.id}
    data-source-sha={section.source_sha256}
    data-matrix-sha={hashes?.matrix}
    data-feature-id={featureId}
    data-scale-max={summary && show_overlay ? scaleMax : undefined}
    data-total-umi={summary?.total_umi}
    data-positive-spots={summary?.positive_spots}
    data-zero-spots={summary?.zero_spots}
  >
    <figcaption>
      <h3 id={heading}>{section.section_id}</h3>
      <span>{section.library_id}</span>
    </figcaption>
    <div className="cytassist-comparison-image">
      {source ? <SectionImage api={api} source={source} section={section} slot={slot}
        overlay={overlay} onInspect={inspect} /> :
        <p className="cytassist-comparison-placeholder" role="status">
          Exact H&amp;E image unavailable. Reconnect the registered image to inspect this section.
        </p>}
    </div>
    <div className="cytassist-comparison-readout">
      {summary ? <>
        <dl className="cytassist-comparison-counts" aria-label="Raw section counts">
          <div><dt>Total UMI</dt><dd>{summary.total_umi.toLocaleString()}</dd></div>
          <div><dt>Positive spots</dt><dd>{summary.positive_spots.toLocaleString()}</dd></div>
          <div><dt>Measured zero</dt><dd>{summary.zero_spots.toLocaleString()}</dd></div>
          <div><dt>Excluded</dt><dd>{(section.position_count - section.in_tissue_count).toLocaleString()}</dd></div>
        </dl>
        {show_overlay && (scaleMax > 0 ? <div className="cytassist-comparison-legend">
          <div className="cytassist-colorbar" aria-hidden="true" />
          <div className="cytassist-colorbar-labels"><span>0</span><span>{formatDisplayValue(scaleMax, color_transform)} {color_transform === "per_10000" ? NORMALIZED_UNIT : "UMI"}</span></div>
        </div> : <p className="cytassist-hint">No positive display values.</p>)}
      </> : source && <div>
        <p className="cytassist-status" role="status">
          {geneError ? `Assay read unavailable. ${geneError}` :
            gene?.state === "missing_feature" ? `Feature ${featureId} is absent from this section’s matrix.` :
            "Loading exact counts…"}
        </p>
        {geneError && <button type="button" onClick={onRetryCounts}>Retry feature counts</button>}
      </div>}
      <form className="cytassist-comparison-lookup" key={featureId} onSubmit={(event) => {
        event.preventDefault();
        const barcode = String(new FormData(event.currentTarget).get("barcode") ?? "").trim();
        inspect(barcode || null);
      }}>
        <input type="text" name="barcode" maxLength={64} placeholder="Spot barcode"
          aria-label={`Spot barcode for ${section.section_id}`} disabled={!summary} required />
        <button type="submit" disabled={!summary}>Inspect</button>
      </form>
      <div className="cytassist-comparison-spot" role="status" aria-atomic="true"
        data-spot-barcode={requestedBarcode ?? undefined} data-spot-state={spotState}
        data-spot-umi={spot?.umi ?? undefined} data-spot-library-umi={spot?.library_umi ?? undefined}
        data-normalized-value={spot && color_transform === "per_10000" ? perTenThousand(spot) ?? undefined : undefined}>
        {requestedBarcode && <strong>{requestedBarcode}</strong>}
        {spot ? <>
          <span>{spot.state === "excluded" ? "Excluded · no UMI" : `${spot.umi?.toLocaleString()} UMI`}</span>
          {color_transform === "per_10000" && spot.state === "measured" && <span>{normalizedReadout(spot)}</span>}
          <span title={`Full-res column ${spot.fullres_col}, row ${spot.fullres_row}`}>
            Hires x {spot.x.toFixed(2)}, y {spot.y.toFixed(2)} px{outside ? " · center outside image" : ""}
          </span>
        </> : requestedBarcode ? <span>Barcode absent from this section.</span>
          : summary && <span>Click a spot or enter its barcode.</span>}
      </div>
      <details className="cytassist-comparison-binding">
        <summary>Image and assay binding</summary>
        <dl>
          <div><dt>Image</dt><dd>{source?.name ?? "Registered hires PNG"} · {section.width} × {section.height} px</dd></div>
          <div><dt>Sample</dt><dd>{section.sample_id}</dd></div>
          <div><dt>Geometry</dt><dd>Hires scale {section.hires_scale} · Spot diameter {section.spot_diameter_hires_px.toFixed(2)} px</dd></div>
          <div><dt>H&amp;E SHA-256</dt><dd><code>{section.source_sha256}</code></dd></div>
          {hashes && <>
            <div><dt>Matrix SHA-256</dt><dd><code>{hashes.matrix}</code></dd></div>
            <div><dt>Positions SHA-256</dt><dd><code>{hashes.positions}</code></dd></div>
            <div><dt>Scale factors SHA-256</dt><dd><code>{hashes.scalefactors}</code></dd></div>
          </>}
        </dl>
      </details>
    </div>
  </figure>;
}

export function CytAssistComparison({
  api, studyScope, featureId, activeInput, comparisonInput, initialDisplay, selectionControls, onRetryCounts, onClose,
}: {
  api: ResearchDesktopApi;
  studyScope: string;
  featureId: string;
  activeInput: SectionInput;
  comparisonInput: SectionInput;
  initialDisplay: Display;
  selectionControls: ReactNode;
  onRetryCounts: () => void;
  onClose: () => void;
}) {
  const [display, setDisplay] = useState(initialDisplay);
  const dialog = useRef<HTMLDialogElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const heading = useId();
  const scale = computeCytAssistScaleInfo({
    activeSection: activeInput.section,
    activeGene: activeInput.gene,
    comparisonSection: comparisonInput.section,
    comparisonGene: comparisonInput.gene,
    requestedScope: display.scale_scope,
    transform: display.color_transform,
  });
  useEffect(() => {
    const node = dialog.current;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (typeof node?.showModal === "function") node.showModal();
    else node?.setAttribute("open", "");
    close.current?.focus();
    return () => {
      if (node?.open && typeof node.close === "function") node.close();
      if (opener?.isConnected) opener.focus();
    };
  }, []);

  const update = <K extends keyof Display>(field: K, value: Display[K]) =>
    setDisplay((old) => ({ ...old, [field]: value }));
  const symbol = activeInput.gene?.symbol ?? comparisonInput.gene?.symbol;

  return <dialog className="cytassist-comparison" ref={dialog} aria-labelledby={heading} aria-modal="true"
    data-cytassist-split="true" data-scale-scope={scale.scope} data-transform={display.color_transform}
    onCancel={(event) => { event.preventDefault(); onClose(); }}
    onKeyDown={(event) => event.stopPropagation()}>
    <header className="cytassist-comparison-heading">
      <div>
        <h2 id={heading}>Compare spatial expression</h2>
        <p>{symbol && <>{symbol} · </>}<code>{featureId}</code></p>
      </div>
      <button ref={close} type="button" onClick={onClose}><X size={16} /> Close comparison</button>
    </header>
    <div className="cytassist-comparison-body">
      <div className="cytassist-comparison-controls" role="group" aria-label="Comparison display">
        <label>Color by <select aria-label="Comparison color transform" value={display.color_transform}
          onChange={(event) => update("color_transform", event.target.value as CytAssistColorTransform)}>
          <option value="linear">Raw UMI</option>
          <option value="per_10000">{NORMALIZED_UNIT}</option>
          <option value="log1p">ln(1 + UMI)</option>
        </select></label>
        <label>Range <select aria-label="Comparison color scale" value={scale.scope}
          onChange={(event) => update("scale_scope", event.target.value as CytAssistScaleScope)}>
          <option value="section">Per-section maximum</option>
          <option value="shared" disabled={!scale.sharedAvailable}>Shared maximum</option>
        </select></label>
        <label><input type="checkbox" checked={display.show_overlay}
          onChange={(event) => update("show_overlay", event.target.checked)} /> Spot overlay</label>
        <label><input type="checkbox" checked={display.show_excluded} disabled={!display.show_overlay}
          onChange={(event) => update("show_excluded", event.target.checked)} /> Show excluded</label>
        <label>Opacity <input type="range" aria-label="Comparison spot opacity" min={0.15} max={1} step={0.05}
          disabled={!display.show_overlay} value={display.opacity}
          onChange={(event) => update("opacity", Number(event.target.value))} /></label>
      </div>
      <details className="cytassist-comparison-selection">
        <summary>Change feature or comparison section</summary>
        {selectionControls}
      </details>
      <div className="cytassist-comparison-grid-view">
        <SectionPane key={`active:${cytAssistComparisonKey(activeInput.section)}`} api={api} input={activeInput}
          studyScope={studyScope} featureId={featureId} slot="active" scaleMax={scale.maxValue}
          display={display} onRetryCounts={onRetryCounts} />
        <SectionPane key={`comparison:${cytAssistComparisonKey(comparisonInput.section)}`} api={api} input={comparisonInput}
          studyScope={studyScope} featureId={featureId} slot="comparison"
          scaleMax={scale.scope === "shared" ? scale.maxValue : displayMax(comparisonInput.gene, display.color_transform)}
          display={display} onRetryCounts={onRetryCounts} />
      </div>
      {display.show_overlay && <div className="cytassist-legend-swatches">
        <span className="cytassist-swatch"><i className="cytassist-swatch-dot cytassist-swatch-zero" aria-hidden="true" /> Measured zero</span>
        {display.show_excluded && <span className="cytassist-swatch">
          <i className="cytassist-swatch-dot cytassist-swatch-excluded" aria-hidden="true" /> Excluded position
        </span>}
        {display.color_transform === "per_10000" ? <span>{NORMALIZATION_NOTE} Magenta outline: undefined ratio.</span> : <span>Scale labels and readouts use raw UMI{display.color_transform === "log1p" && " · color uses ln(1 + UMI)"}.</span>}
      </div>}
      <p className="cytassist-hint">Each section uses its own image coordinates. This comparison is descriptive.</p>
    </div>
  </dialog>;
}
