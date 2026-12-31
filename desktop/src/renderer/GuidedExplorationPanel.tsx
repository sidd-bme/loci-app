import { useSavedList } from "./use-saved-list";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ResearchDesktopApi, ResearchRecipe, ResearchResult, ResearchSelection, ResearchSource } from "../shared/research-contracts";
import { displayMeasurementUnit } from "./measurement-unit";
import { useNumericValidity, ValidatedNumberInput } from "./ValidatedNumberInput";
import PopulationChartDialog from "./PopulationChartDialog";
import "./GuidedExplorationPanel.css";

type SavedComparison = { id: string; updated_at: string; region_count: number; configuration_count: number; receipt_sha256: string };
type Configuration = { threshold: number; min_size: number };
type SizeSummary = { count: number; measure_kind: string; measure_unit: string; total: number; mean: number | null; median: number | null; min: number | null; max: number | null; border_object_count: number };
export type ExplorationReceipt = { schema: "loci.exploration-preview/v1"; source_id: string; source_sha256: string; selection: ResearchSelection; effective_recipe: ResearchRecipe; object_count: number; receipt_sha256: string; size_summary: SizeSummary; [key: string]: unknown };
export type ExplorationCell = { image: string; label_image: string; object_count: number; size_summary: SizeSummary; receipt: ExplorationReceipt; receipt_json: string; region_index?: number; configuration_index?: number };
type Props = { api: ResearchDesktopApi; source: ResearchSource; selection: ResearchSelection; busy: boolean;
  onBusy: (message: string | null) => void; onResult: (result: ResearchResult, rows: Record<string, unknown>[]) => Promise<void>;
  inputHidden?: boolean; channelName?: string;
  onUse: (recipe: ResearchRecipe, selection: ResearchSelection) => void; onSelection?: (selection: ResearchSelection) => void; onDrawRegion?: () => void };
const exact = (value: unknown): string => JSON.stringify(value, (_key, item) => item && typeof item === "object" && !Array.isArray(item) ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b))) : item);
const number = (value: number | null) => value === null ? "—" : value.toLocaleString(undefined, { maximumSignificantDigits: 6 });
export function checkedExplorationCell(value: unknown, source: ResearchSource, selection: ResearchSelection, configuration?: Configuration): ExplorationCell {
  const cell = value as ExplorationCell;
  const receipt = cell?.receipt;
  if (!cell || !receipt || receipt.schema !== "loci.exploration-preview/v1" || receipt.source_id !== source.id || receipt.source_sha256 !== source.sha256 ||
    exact(receipt.selection) !== exact(selection) || !/^[a-f0-9]{64}$/.test(receipt.receipt_sha256) ||
    !Number.isSafeInteger(cell.object_count) || cell.object_count < 0 || receipt.object_count !== cell.object_count ||
    !cell.image?.startsWith("data:image/png;base64,") || !cell.label_image?.startsWith("data:image/png;base64,") ||
    !cell.size_summary || cell.size_summary.count !== cell.object_count || exact(cell.size_summary) !== exact(receipt.size_summary))
    throw new Error("The preview does not match the exact source, region and measurements. Preview again.");
  const segmentation = receipt.effective_recipe?.segmentation;
  if (configuration && (!segmentation || segmentation.method !== "components" || segmentation.threshold !== configuration.threshold || segmentation.min_size !== configuration.min_size))
    throw new Error("The preview parameters do not match the requested configuration. Preview again.");
  const geometry = receipt.geometry as { axes?: string; unit?: string; affine?: unknown } | undefined;
  const summary = cell.size_summary;
  if (!geometry || geometry.axes !== "YX" || !Array.isArray(geometry.affine) || geometry.affine.length !== 4 ||
    geometry.affine.some((row) => !Array.isArray(row) || row.length !== 4 || row.some((coordinate) => typeof coordinate !== "number" || !Number.isFinite(coordinate))) ||
    summary.measure_kind !== "area" || summary.measure_unit !== `${geometry.unit}^2` || !Number.isFinite(summary.total) || summary.total < 0 ||
    !Number.isSafeInteger(summary.border_object_count) || summary.border_object_count < 0 || summary.border_object_count > summary.count ||
    (summary.count === 0 ? summary.total !== 0 || [summary.mean, summary.median, summary.min, summary.max].some((value) => value !== null) :
      [summary.mean, summary.median, summary.min, summary.max].some((value) => value === null || !Number.isFinite(value) || value < 0) || summary.min! > summary.max!))
    throw new Error("The preview geometry or size summary is inconsistent. Preview again.");
  if (typeof cell.receipt_json !== "string" || exact(JSON.parse(cell.receipt_json)) !== exact(receipt))
    throw new Error("The exact receipt encoding does not match the preview. Preview again.");
  return cell;
}
export function GuidedExplorationPanel(props: Props) {
  return <Exploration key={`${props.source.id}:${props.source.sha256}`} {...props} />;
}
function Exploration({ api, source, selection, busy, onBusy, onResult, onUse, onSelection, onDrawRegion, inputHidden, channelName }: Props) {
  const initialThreshold = source.metadata.channel_dtypes?.[selection.c] === "uint16" ? 1000 : 64;
  const [configurations, setConfigurations] = useState<Configuration[]>([{ threshold: initialThreshold, min_size: 4 }, { threshold: initialThreshold * 2, min_size: 4 }, { threshold: initialThreshold * 3, min_size: 4 }]);
  const { valid, setValidity } = useNumericValidity();
  const [savedOpen, setSavedOpen] = useState(false);
  const [regions, setRegions] = useState<ResearchSelection[]>([]);
  const [cells, setCells] = useState<ExplorationCell[]>([]);
  const [receiptJson, setReceiptJson] = useState("");
  const [chosen, setChosen] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const [pending, setPending] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [outputScope, setOutputScope] = useState("");
  const mounted = useRef(true), generation = useRef(0), lock = useRef(false);
  const submitted = useRef<{ operation: string; request: Record<string, unknown>; key: string } | null>(null);
  const execute = (operation: string, request: Record<string, unknown>) => {
    const key = `exploration:${crypto.randomUUID()}`;
    submitted.current = { operation, request: structuredClone(request), key };
    return api.execute(operation, request, { request_key: key });
  };
  const cancelTask = async (captured: NonNullable<typeof submitted.current>) => {
    for (let attempt = 0; attempt < 10; attempt++) {
      if (!lock.current) return;
      const snapshot = await api.getSnapshot();
      const job = snapshot?.jobs.find((item) => item.request_key === captured.key && item.operation === captured.operation &&
        item.request.source_id === source.id && exact(item.request.task_request) === exact(captured.request));
      if (job) { if (["running", "queued"].includes(job.state)) await api.cancelJob(job.id); return; }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  };
  const draft = { source: [source.id, source.sha256], configurations, regions, valid };
  const scope = exact({ ...draft, selection });
  // Moving among listed crops changes the inspected row, not the inputs to
  // a completed comparison. Live requests and single previews stay crop-bound.
  const comparisonScope = regions.length ? exact(draft) : scope;
  const liveScope = useRef(scope);
  if (liveScope.current !== scope) { liveScope.current = scope; generation.current++; }
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; generation.current++; }; }, []);
  useEffect(() => () => {
    const captured = submitted.current;
    if (lock.current && captured) void cancelTask(captured).catch(() => {});
  }, [scope]);
  const rgb = ["RGB", "RGBA"].includes(source.metadata.sample_semantics ?? "");
  const supported = source.source_kind === "native" && !rgb && selection.z_stop === undefined;
  const regionValid = selection.width <= 512 && selection.height <= 512 && selection.width > 0 && selection.height > 0;
  const offline = source.locator_state === "relink-required";
  const locked = busy || Boolean(pending);
  const targets = regions.length ? regions : [selection];
  const otherPlane = regions.some(region => region.c !== selection.c || region.t !== selection.t ||
    region.z !== selection.z || region.level !== selection.level);
  const activeRow = regions.findIndex(region => exact(region) === exact(selection));
  const included = activeRow >= 0;
  const duplicateSettings = new Set(configurations.map(exact)).size !== configurations.length;
  const level = source.metadata.levels?.find(item => item.index === selection.level);
  const dimensions = level?.dimensions ?? source.metadata.dimensions;
  const unit = (selection.level === 0 ? source.metadata.geometry?.unit || source.metadata.physical_calibration?.unit : undefined)
    || level?.calibration?.unit || "pixel";
  const outdated = cells.length > 1
    ? outputScope !== comparisonScope || (regions.length > 0 && !included)
    : outputScope !== scope;
  const perform = async (label: string, work: (current: () => boolean) => Promise<void>) => {
    if (lock.current || busy) return;
    lock.current = true; const token = ++generation.current, captured = liveScope.current;
    const current = () => mounted.current && token === generation.current && captured === liveScope.current;
    setPending(label); setError(""); setNotice(""); onBusy(label);
    try { await work(current); } catch (caught) { if (current()) setError(caught instanceof Error ? caught.message : "Exploration stopped. Check the region and preview again."); }
    finally { lock.current = false; if (mounted.current) setPending(""); onBusy(null); }
  };
  const preview = () => perform("Previewing region", async (current) => {
    const value = await execute("exploration_preview", { source_id: source.id, source_sha256: source.sha256, selection: structuredClone(selection), ...configurations[0] });
    const cell = checkedExplorationCell(value, source, selection, configurations[0]);
    if (!current()) return;
    setChosen(0); setCells([cell]); setReceiptJson(cell.receipt_json); setOutputScope(liveScope.current);
    setNotice("Preview only. Measure the region to add a result.");
  });
  const compare = () => perform("Comparing regions", async (current) => {
    const output = await execute("exploration_compare", { source_id: source.id, source_sha256: source.sha256, regions: structuredClone(targets), configurations }) as { cells: ExplorationCell[]; receipt: Record<string, unknown>; receipt_json: string };
    if (!Array.isArray(output.cells) || output.cells.length !== targets.length * configurations.length || output.receipt?.source_id !== source.id || output.receipt.source_sha256 !== source.sha256)
      throw new Error("The comparison is incomplete or belongs to a different source. Compare again.");
    if (exact(output.receipt.regions) !== exact(targets) || exact(output.receipt.configurations) !== exact(configurations))
      throw new Error("The comparison receipt does not match the requested regions and settings.");
    const checked = output.cells.map((cell, index) => {
      const regionIndex = Math.floor(index / configurations.length), configIndex = index % configurations.length;
      if (cell.region_index !== regionIndex || cell.configuration_index !== configIndex) throw new Error("Comparison region/configuration order is invalid.");
      return checkedExplorationCell(cell, source, targets[regionIndex], configurations[configIndex]);
    });
    if (!current()) return;
    const records = checked.map(({ region_index, configuration_index, receipt }) => ({ region_index, configuration_index, receipt }));
    if (output.receipt.schema !== "loci.exploration-comparison/v1" || exact(output.receipt.cells) !== exact(records))
      throw new Error("The comparison record differs from the displayed measurements. Compare again.");
    if (checked.some((cell, i) => cell.image !== checked[i - i % configurations.length].image))
      throw new Error("Settings on the same region returned different source previews. Compare again.");
    if (typeof output.receipt_json !== "string" || exact(JSON.parse(output.receipt_json)) !== exact(output.receipt)) throw new Error("The comparison encoding does not match its record.");
    void comparisons.refresh();
    if (regions.length && !included) onSelection?.(regions[0]);
    setChosen(Math.max(0, activeRow) * configurations.length);
    setCells(checked); setReceiptJson(output.receipt_json); setOutputScope(comparisonScope);
    setNotice("Comparison saved. Select a count to inspect the labels.");
  });
  const adopt = (cell: ExplorationCell) => perform("Measuring region", async (current) => {
    const output = await execute("exploration_run", { receipt_json: cell.receipt_json }) as { result: ResearchResult; measurements: Record<string, unknown>[] };
    if (!output.result || output.result.source_id !== source.id || output.result.source_sha256 !== source.sha256 || exact(output.result.selection) !== exact(cell.receipt.selection))
      throw new Error("The adopted result does not match the preview region. Refresh the study to inspect saved results.");
    if (!current()) return;
    await onResult(output.result, output.measurements); if (current()) setNotice("Region measured and added to Results.");
  });
  const cancel = async () => {
    generation.current++; setNotice("Discarding this pending preview. Saved comparisons remain in the study.");
    const captured = submitted.current;
    if (!captured) return;
    await cancelTask(captured);
  };
  const readComparisons = useCallback(async () => {
    const output = await api.execute("exploration_list", { source_id: source.id, source_sha256: source.sha256 }) as { comparisons: SavedComparison[] };
    if (!Array.isArray(output.comparisons) || output.comparisons.some(item => !item || typeof item.updated_at !== "string" ||
      typeof item.id !== "string" || typeof item.receipt_sha256 !== "string" || !/^[a-f0-9]{64}$/.test(item.receipt_sha256)))
      throw new Error("Invalid comparison list.");
    return output.comparisons.slice().reverse();
  }, [api, source.id, source.sha256]);
  const comparisons = useSavedList(savedOpen, readComparisons);
  const download = (json: string, filename: string) => {
    const url = URL.createObjectURL(new Blob([json], { type: "application/json" }));
    const anchor = document.createElement("a");
    anchor.href = url; anchor.download = filename; anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  };
  const downloadSaved = (item: SavedComparison) => perform("Reading comparison", async (current) => {
    submitted.current = null;
    const output = await api.execute("exploration_get", { source_id: source.id, source_sha256: source.sha256, comparison_id: item.id }) as { comparison: { id: string; data: Record<string, unknown> }; comparison_json: string };
    if (!current()) return;
    const value = output.comparison?.data;
    if (!value || output.comparison.id !== item.id || value.source_id !== source.id || value.source_sha256 !== source.sha256 ||
      !/^[a-f0-9]{64}$/.test(item.receipt_sha256) || value.receipt_sha256 !== item.receipt_sha256)
      throw new Error("The saved comparison no longer matches this source and record. Reopen Saved comparisons.");
    if (typeof output.comparison_json !== "string" || exact(JSON.parse(output.comparison_json)) !== exact(output.comparison))
      throw new Error("The saved comparison encoding is inconsistent.");
    download(output.comparison_json, `loci-comparison-${item.receipt_sha256.slice(0, 10)}.json`);
  });
  const linkSelection = cells.length > 1 && !outdated ? onSelection : undefined;
  const choice = linkSelection && included ? cells[activeRow * configurations.length + chosen % configurations.length] : cells[chosen];
  const comparisonCell = (cell: ExplorationCell, paired: boolean) => {
    const region = (cell.region_index ?? 0) + 1, setting = (cell.configuration_index ?? 0) + 1;
    const { threshold, min_size } = cell.receipt.effective_recipe.segmentation!;
    const areaUnit = displayMeasurementUnit(cell.size_summary.measure_unit);
    return <article key={setting} aria-label={`Comparison region ${region} setting ${setting}`}>
      <h4>{paired && cells.length > 1 && `Region ${region}, `}Setting {setting}</h4>
      <p>Threshold {String(threshold)}, min area {String(min_size)} {areaUnit}</p>
      <div className="exploration-images">
        {paired && <img src={cell.image} alt="Raw channel preview" />}
        <img src={cell.label_image} alt="Object labels over image" />
      </div>
      <p><strong>{cell.object_count.toLocaleString()} {cell.object_count === 1 ? "object" : "objects"}</strong>, mean {number(cell.size_summary.mean)} {areaUnit}, {cell.size_summary.border_object_count} at edge</p>
      <div className="exploration-actions">
        <button type="button" disabled={locked || outdated} title="Measure this region and add a result to the study"
          onClick={() => { setExpanded(false); void adopt(cell); }}>Measure region</button>
        <button type="button" disabled={locked || outdated} title="Replace the current analysis settings and region with this preview"
          onClick={() => { setExpanded(false); onUse(cell.receipt.effective_recipe, cell.receipt.selection); }}>Use settings</button>
      </div>
    </article>;
  };
  // Rows always come from the checked receipt. Draft regions can change while
  // the researcher still has the previous comparison open.
  const rows = cells.filter(cell => cell.configuration_index === 0);
  const settingsFor = (region: ExplorationCell) => cells.filter(cell => cell.region_index === region.region_index);
  const counts = <table className="exploration-counts" aria-label="Object counts by region and setting">
    <thead><tr><th scope="col">Objects</th>{configurations.map((_, i) => <th key={i} scope="col">Set {i + 1}</th>)}</tr></thead>
    <tbody>{rows.map((row, i) => <tr key={i}><th scope="row">Region {i + 1}</th>
      {settingsFor(row).map((cell, j) => <td key={j}>
        <button type="button" aria-pressed={cell === choice} aria-label={`Region ${i + 1} setting ${j + 1}, ${cell.object_count} objects`}
          disabled={locked} onClick={() => {
            setChosen(i * configurations.length + j);
            linkSelection?.(cell.receipt.selection);
          }}>{cell.object_count.toLocaleString()}</button>
      </td>)}
    </tr>)}</tbody>
  </table>;
  return <section className="guided-exploration" aria-label="Guided segmentation exploration">
    {offline ? null : !supported ? <p>Choose a single plane of a native scalar image to compare settings.</p> : <>
      <p className="exploration-scope">Bright objects on channel {selection.c + 1}
        {channelName && channelName !== `Channel ${selection.c + 1}` && ` (${channelName})`}
        {dimensions && dimensions.z > 1 && `, Z ${selection.z + 1}`}{dimensions && dimensions.t > 1 && `, T ${selection.t + 1}`}
        {selection.level > 0 && `, level ${selection.level}`}
        {inputHidden && <span className="input-hidden-notice"> Hidden in view.</span>}</p>
      {onDrawRegion && <button type="button" disabled={locked} onClick={onDrawRegion}>Draw preview region</button>}
      {onSelection && dimensions ? <details className="exploration-region-editor">
        <summary>Region &amp; plane <span>{selection.width} × {selection.height} px</span></summary>
        <div className="exploration-coordinates">
          {(["width", "height", "x", "y", "c", "z", "t"] as const).map(field => {
            const axis = field === "c" || field === "z" || field === "t";
            if (axis && dimensions[field] === 1) return null;
            const label = { width: "Width", height: "Height", x: "X", y: "Y", c: "Channel", z: "Z plane", t: "Time point" }[field];
            const max = field === "width" ? Math.min(512, dimensions.x - selection.x)
              : field === "height" ? Math.min(512, dimensions.y - selection.y)
              : field === "x" ? dimensions.x - selection.width
              : field === "y" ? dimensions.y - selection.height : dimensions[field];
            const offset = axis ? 1 : 0;
            return <label key={field}>{label}
              <ValidatedNumberInput label={`Exploration ROI ${field}`} value={selection[field] + offset} integer
                minimum={field === "x" || field === "y" ? 0 : 1} maximum={max} disabled={locked}
                onValidity={valid => setValidity(field, valid)}
                onValue={value => { onSelection({ ...selection, [field]: value - offset }); return true; }} />
            </label>;
          })}
        </div>
        <p className="exploration-note">X and Y start at 0 in the upper left.</p>
      </details> : <p>{selection.width} × {selection.height} px at X {selection.x}, Y {selection.y}</p>}
      {!regionValid && <p role="status">Draw or set a region no larger than 512 × 512 pixels.</p>}
      <div className="exploration-configurations" role="group" aria-label="Comparison configurations">
        <span aria-hidden="true" /><span>Threshold</span><span>Min area ({displayMeasurementUnit(`${unit}^2`)})</span>
        {configurations.map((configuration, index) => <div className="exploration-setting" key={index}>
          <span>{index + 1}</span>
          {(["threshold", "min_size"] as const).map(field => <div key={field}>
            <ValidatedNumberInput label={`Setting ${index + 1} ${field === "threshold" ? "threshold" : "minimum area"}`}
              value={configuration[field]} minimum={field === "threshold" ? -1e30 : Number.MIN_VALUE}
              maximum={field === "threshold" ? 1e30 : 1e20} disabled={locked} commitOnChange
              onValidity={valid => setValidity(`${index}:${field}`, valid)}
              onValue={value => {
                setConfigurations(old => old.map((item, i) => i === index ? { ...item, [field]: value } : item));
                return true;
              }} />
          </div>)}
        </div>)}
      </div>
      <div className="exploration-actions">
        <button type="button" disabled={locked || !valid || !regionValid} onClick={() => void preview()}>Preview setting 1</button>
        <button type="button" disabled={locked || !valid || !regionValid || regions.length >= 3 || included || otherPlane}
          onClick={() => setRegions(old => [...old, structuredClone(selection)])}>Add current ROI ({regions.length}/3)</button>
      </div>
      {regions.length > 0 && <ol className="exploration-regions">{regions.map((region, index) => <li key={index}>
        <button type="button" disabled={locked || !onSelection} onClick={() => onSelection?.(region)}
          aria-label={`Show region ${index + 1} at X ${region.x}, Y ${region.y}`}>{region.width} × {region.height} at {region.x}, {region.y}</button>
        <button type="button" aria-label={`Remove comparison region ${index + 1}`} disabled={locked}
          onClick={() => setRegions(old => old.filter((_, i) => i !== index))}>Remove</button>
      </li>)}</ol>}
      {otherPlane ? <p role="status">The added regions use channel {regions[0].c + 1}, Z {regions[0].z + 1}, T {regions[0].t + 1}, level {regions[0].level}. Select a region to return to its plane.</p>
        : regions.length > 0 && !included && <p role="status">The current region is outside the comparison.</p>}
      {valid && duplicateSettings && <p role="status">Use three distinct settings to compare.</p>}
      <button type="button" disabled={locked || !valid || duplicateSettings || otherPlane || (!regions.length && !regionValid)}
        onClick={() => void compare()}>Compare {targets.length} {targets.length === 1 ? "region" : "regions"} × 3 settings</button>
    </>}
    <details className="exploration-saved" onToggle={event => setSavedOpen(event.currentTarget.open)}>
      <summary>Saved comparisons</summary>
      {savedOpen && <>
      {comparisons.status === "loading" && <p role="status">Loading comparisons…</p>}
      {comparisons.status === "failed" && <p role="alert">Could not read saved comparisons. <button type="button"
        disabled={locked} onClick={() => void comparisons.refresh()}>Retry comparisons</button></p>}
      {comparisons.status === "ready" && !comparisons.items.length && <p>No comparisons saved for this image.</p>}
      {comparisons.items.map(item => <p key={item.id} className="exploration-record">
        <span>{item.region_count} {item.region_count === 1 ? "region" : "regions"} × {item.configuration_count} settings<br />
          {item.updated_at.slice(0, 16).replace("T", " ")} <code>{item.receipt_sha256.slice(0, 8)}</code></span>
        <button type="button" disabled={busy || Boolean(pending)} aria-label={`Download JSON for comparison ${item.receipt_sha256.slice(0, 8)}`}
          onClick={() => void downloadSaved(item)}>Download JSON</button>
      </p>)}
      </>}
    </details>
    {pending && <p role="status">{pending}… <button type="button" onClick={() => void cancel().catch((caught) => setError(String(caught)))}>Cancel exploration</button></p>}
    {error && <p role="alert">{error}</p>}{notice && (!choice || !outdated) && <p role="status">{notice}</p>}
    {!offline && choice && <>
      {outdated && <p role="status">Previous preview. The region, plane or settings changed. Preview again to measure.</p>}
      {cells.length > 1 && <>{counts}
        <button type="button" onClick={() => setExpanded(true)}>Enlarge parameter comparison</button>
      </>}
      <div className="exploration-contact-sheet">{comparisonCell(choice, true)}</div>
      <p className="exploration-note">Each crop is processed separately. Edge objects count at their clipped size.</p>
      <button type="button" onClick={() => download(receiptJson, "loci-exploration.json")}>
        {cells.length > 1 ? "Download comparison record" : "Download preview record"}
      </button>
    </>}
    {!offline && expanded && choice && <PopulationChartDialog title="Parameter comparison" closeLabel="Close parameter comparison" onClose={() => setExpanded(false)}>
      <div className="exploration-expanded">
        {outdated && <p role="status">The region, plane or settings changed. Close and compare again to measure.</p>}
        <p>{source.name}, C {choice.receipt.selection.c + 1} / Z {choice.receipt.selection.z + 1} / T {choice.receipt.selection.t + 1}</p>
        {rows.map((row, i) => {
          const { x, y, width, height } = row.receipt.selection;
          return <div className="exploration-contact-sheet" key={i}>
            <div className="exploration-reference">
              <h4>Region {i + 1}</h4>
              <p>{width} × {height} px at X {x}, Y {y}</p>
              <div className="exploration-images"><img src={row.image} alt={`Region ${i + 1} raw channel preview`} /></div>
            </div>
            {settingsFor(row).map(cell => comparisonCell(cell, false))}
          </div>;
        })}
        <p>Each crop is processed separately. Edge objects count at their clipped size.</p>
      </div>
    </PopulationChartDialog>}
  </section>;
}
