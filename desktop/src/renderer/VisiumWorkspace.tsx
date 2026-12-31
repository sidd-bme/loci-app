import { Slider } from "./Slider";
import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeftRight, Check, ChevronLeft, ChevronRight, Eye, EyeOff, FileSpreadsheet, FolderOutput, Maximize2, Minus, Pin, PinOff, Plus, ScanSearch } from "lucide-react";
import type {
  CaptureGrid, HdArea, MolecularWindowApi, RegionAction, RegionBox, RegionScale, SavedRegion,
  StudyComparisons, VisiumSection,
} from "../shared/molecular";
import { sanitizeRendererError } from "./ContextHelp";
import { MarkerPicker } from "./MarkerPicker";
import { RegionImage, TissueMap } from "./VisiumImage";
import { binAt, center, centered, contributions, contributionText, decodeGrid, levelInterpretation, traceGrid, type Contribution, type DisplayGrid, type Square } from "./visium-grid";

const amount = (n: number | null) => n == null ? "—" : n.toLocaleString();
const errorText = (e: unknown) => sanitizeRendererError(e instanceof Error ? e.message : "Could not open the region.");
const sizes = ["x", "y", "width", "height"] as const;
const boundNames = ["X", "Y", "Width", "Height"];

function Coordinates({ initial, source, apply, cancel }: {
  initial: RegionBox; source: CaptureGrid; apply(b: RegionBox): void; cancel(): void;
}) {
  const [values, set] = useState(sizes.map(k => String(initial[k])));
  const [x, y, width, height] = values.map(Number);
  const valid = values.every(v => /^\d+$/.test(v)) && width > 0 && height > 0 &&
    width <= 512 && height <= 512 && x + width <= source.width && y + height <= source.height;
  return <form className="hd-coordinates" onSubmit={e => {
    e.preventDefault();
    if (valid) apply({ x, y, width, height });
  }} onKeyDown={e => { if (e.key === "Escape") cancel(); }}>
    <small>2 µm squares from the upper left, starting at 0. Up to 512 per side.</small>
    <div>{sizes.map((k, i) => <label key={k}>{boundNames[i]}
      <input type="number" step={1} min={i > 1 ? 1 : 0} max={i > 1 ? 512 : i === 0 ? source.width - 1 : source.height - 1}
        autoFocus={!i} value={values[i]} onChange={e => set(values.map((v, j) => j === i ? e.target.value : v))}/>
    </label>)}</div>
    {!valid && <small role="alert">Enter whole squares inside the {amount(source.width)} × {amount(source.height)} grid.</small>}
    <div><button type="button" onClick={cancel}>Cancel</button>
      <button type="submit" className="hd-action" disabled={!valid}>Apply region</button></div>
  </form>;
}

function CountTable({ area, reference, active, select }: {
  area: HdArea; reference?: HdArea; active: number; select(index: number): void;
}) {
  return <div className="hd-counts" role="group" aria-label="Region counts by bin size">
    <div><span>Bin</span>{reference ?
      <><span>A UMIs</span><span>B UMIs</span><span>B − A</span></> :
      <><span>Tissue</span><span>Positive</span><span>UMIs</span></>}</div>
    {area.levels.map((l, i) => {
      const a = reference?.levels[i];
      const delta = a?.umi == null || l.umi == null ? null : l.umi - a.umi;
      return <button key={l.bin_um} type="button" aria-pressed={active === i}
        title={l.bins ? `Show ${l.bin_um} µm bins` : "No eligible tissue bins at this size"}
        onClick={() => select(i)}>
        <span>{l.bin_um} µm</span>
        {a ? <>
          <span>{amount(a.umi)}</span><strong>{amount(l.umi)}</strong>
          <span>{delta && delta > 0 ? "+" : ""}{amount(delta)}</span>
          <small>A {amount(a.bins)} tissue bins, B {amount(l.bins)}</small>
        </> : <><span>{amount(l.bins)}</span><span>{amount(l.positive)}</span><strong>{amount(l.umi)}</strong></>}
      </button>;
    })}
  </div>;
}

function Accounting({ level, grid, trace, onTrace }: {
  level: RegionScale; grid?: DisplayGrid; trace?: Contribution; onTrace?(reason?: Contribution): void;
}) {
  const { bins, excluded, gained, lost, off_mask, bin_um } = level;
  const interp = grid ? levelInterpretation(grid, level) : null;
  const fmt = (value: number | null) => value === null ? "Not defined" : Number(value.toPrecision(4)).toString();
  return <div className="hd-account">
    {bins === 0 ? <p>No tissue bin centers here at {bin_um} µm. Try a larger region or smaller bins.</p>
      : <small>{amount(bins)} occupied of {amount(bins + excluded)} covered bins ({amount(excluded)} off-tissue excluded)</small>}
    {interp && <dl className="hd-density-stats" aria-label="Calibrated bin and area density">
      <div><dt>Occupied tissue area</dt><dd>{amount(interp.occupiedAreaUm2)} µm² ({amount(interp.occupiedSquares)} × 2 µm squares)</dd></div>
      <div><dt>Raw UMI / occupied bin</dt><dd>{fmt(interp.umiPerBin)}</dd></div>
      <div><dt>Calibrated density (UMI / µm² tissue)</dt><dd>{fmt(interp.umiPerUm2Tissue)}</dd></div>
    </dl>}
    {bin_um !== 2 && (gained || lost || off_mask) ? <>
      <h3>Changes from 2 µm</h3>
      {(["gained", "off_mask", "lost"] as const).map(key => level[key] ? <button type="button" key={key}
        disabled={!onTrace} aria-pressed={trace === key}
        title={trace === key ? "Return to bins" : "Show the original squares for these counts"}
        onClick={() => onTrace?.(trace === key ? undefined : key)}>
        <strong>{key === "lost" ? "−" : "+"}{amount(level[key])}</strong>
        <span>{contributionText[key]}</span>{trace === key ? <EyeOff size={14}/> : <Eye size={14}/>}
      </button> : null)}
      {!onTrace && <small role="alert">The contributing squares could not be verified.</small>}
    </> : null}
    <details><summary>How counts work</summary>
      <p>Tissue bins have at least one square on tissue. Their centers lie in your region. For partial bins at the array edge, Loci uses the center of the captured squares. Positive bins have one or more UMIs for this gene.</p>
      <p>Area density divides raw feature UMIs by exact occupied 2 µm tissue squares (4 µm² each) so clipped edge bins never overstate tissue area. Single-feature Visium HD slices do not load whole-transcriptome library totals, so compositional per-10k is not defined here.</p>
      <p>Each bin contributes its full count, even across an edge. A dash means there are no eligible bins. These are three views of one measurement.</p>
    </details>
  </div>;
}

function Readout({ selected, grid, opacity }: { selected?: Square; grid: DisplayGrid; opacity: number }) {
  const bin = selected && binAt(grid, selected);
  return <div className="hd-readout">
    <div aria-live="polite">
      {bin ? <>
        <strong>{!bin.included ? "Center outside region" : !bin.tissue ? "Off tissue" :
          `${amount(bin.count)} ${bin.count === 1 ? "UMI" : "UMIs"}`}</strong>
        <span>Column {bin.col}, row {bin.row}</span>
        <span>{bin.tissue} of {bin.width * bin.height} squares on tissue</span>
      </> : <span>Click a bin to inspect it across scales</span>}
    </div>
    {opacity === 0 ? <span>Image only</span> : !grid.maximum ? <span>No positive bins</span> :
      <span className="hd-legend">1<i data-one={grid.maximum === 1}/>{grid.maximum > 1 && amount(grid.maximum)} UMIs</span>}
  </div>;
}

export function VisiumWorkspace({ api, data, paused, catalog, onBusy, onRetained }: {
  api: MolecularWindowApi; data: VisiumSection | SavedRegion; paused: boolean;
  catalog: StudyComparisons | null; onBusy(v: boolean): void; onRetained(): Promise<StudyComparisons | null>;
}) {
  const section = data.kind === "visium" ? data : undefined;
  const saved = data.kind === "region" ? data : undefined;
  const source = section?.source ?? saved!.area.source;
  const [feature, setFeature] = useState(saved?.area.feature);
  const [region, setRegion] = useState<RegionBox>(() => saved?.area.region ?? centered(
    center({ x: 0, y: 0, width: source.width, height: source.height }),
    { width: Math.min(192, source.width), height: Math.min(192, source.height) }, source));
  const [area, setArea] = useState(saved?.area);
  const [pinned, pin] = useState<HdArea>();
  const reference = pinned && !sizes.every(k => region[k] === pinned.region[k]) ? pinned : undefined;
  const [heat, setHeat] = useState<{ id: string; pixels: string }>();
  const [index, setIndex] = useState(1);
  const [selected, select] = useState<Square>();
  const [zoom, setZoom] = useState(1);
  const [opacity, setOpacity] = useState(68);
  const previousOpacity = useRef(68);
  const [trace, setTrace] = useState<Contribution>();
  const [detail, setDetail] = useState(!!saved);
  const [editing, edit] = useState(false);
  const [searching, setSearching] = useState(false);
  const [verified, setVerified] = useState(false);
  const [working, setWorking] = useState(false);
  const [action, setAction] = useState<RegionAction>();
  const [problem, setProblem] = useState("");
  const [status, setStatus] = useState("");
  const [retry, setRetry] = useState(0);
  const drawn = useRef(false);
  const visibleHeat = feature?.id === heat?.id ? heat?.pixels : undefined;
  const matching = area?.feature.id === feature?.id && sizes.every(k => region[k] === area?.region[k]) ? area : undefined;
  const grid = useMemo(() => matching && decodeGrid(matching, matching.levels[index]), [matching, index]);
  const linked = useMemo(() => matching && grid && index > 0 && detail ?
    contributions(matching, matching.levels[index], grid) : undefined, [matching, grid, index, detail]);
  const tracing = useMemo(() => trace && linked?.sets[trace].length ?
    traceGrid(linked.native, linked.sets[trace]) : undefined, [linked, trace]);
  const hit = trace && linked && selected
    ? linked.sets[trace].indexOf((selected.y - linked.native.frame.y) * linked.native.frame.width + selected.x - linked.native.frame.x) : -1;
  function jump(key?: Contribution, at = 0) {
    setTrace(key);
    if (!key || !linked) return;
    if (opacity === 0) setOpacity(previousOpacity.current);
    const { frame } = linked.native;
    const n = linked.sets[key][at];
    select({ x: frame.x + n % frame.width, y: frame.y + Math.floor(n / frame.width) });
  }
  const retained = saved?.study_id || (matching && catalog?.items.some(item => item.content_sha256 === matching.content_sha256));
  const disabled = paused || !!action;
  useEffect(() => {
    if (!section || !feature || matching) return;
    let current = true;
    setWorking(true);
    setProblem("");
    // Coalesce a fast pointer or keyboard sequence. A later selection always wins.
    const timer = window.setTimeout(() => {
      // The main process retains only the last measured request. Once a new one is sent,
      // going back to the previous bounds also requires a fresh measurement.
      setArea(undefined);
      void api.measureRegion({ token: section.token, feature: feature.id, region, overview: !visibleHeat })
        .then(result => {
          if (!current) return;
          if (result.overview) setHeat({ id: feature.id, pixels: result.overview });
          setArea(result.area);
        }).catch(e => { if (current) setProblem(errorText(e)); })
        .finally(() => { if (current) setWorking(false); });
    }, 65);
    return () => { current = false; window.clearTimeout(timer); };
  }, [api, feature, region, section, matching, visibleHeat, retry]);
  useEffect(() => { if (matching) setWorking(false); }, [matching]);

  function update(next: RegionBox) {
    if (disabled) return;
    setProblem(""); setStatus(""); select(undefined); setTrace(undefined); edit(false);
    drawn.current = true;
    setRegion(next);
  }
  async function run(op: RegionAction) {
    if (!matching || disabled || editing || searching) return;
    setAction(op); onBusy(true); setProblem(""); setStatus("");
    try {
      if (!await api.regionAction(data.token, op, matching.content_sha256)) return;
      if (op === "save") {
        setStatus("Region saved in " + catalog?.title);
        await onRetained();
      } else if (op === "verify") setVerified(true);
      else setStatus(op === "csv" ? "Counts exported" : "SpatialData region exported");
    } catch (e) { setProblem(errorText(e)); }
    finally { setAction(undefined); onBusy(false); }
  }
  const opacityValue = opacity / 100;
  const showRegion = detail && matching && grid;
  return <div className="hd-workspace" aria-label="Visium HD" inert={disabled}>
    <div className="hd-toolbar">
      {section ? <div className="hd-gene">
        <MarkerPicker label="Gene" onSearch={setSearching} features={section.features} chosen={feature} onChange={id => {
          setFeature(section.features.find(f => f.id === id)); setTrace(undefined); setProblem("");
          if (pinned && id !== pinned.feature.id) { pin(undefined); setStatus("Pin cleared for the new gene"); }
          else setStatus("");
          if (drawn.current) setDetail(true);
        }}/>
      </div> : <span className="hd-gene"><strong>{feature?.label}</strong><small>{feature?.id}</small></span>}
      {feature && <div className="hd-opacity">
        <button type="button" aria-pressed={opacity > 0} aria-label="Show gene overlay"
          title={opacity ? "Hide gene overlay" : "Show gene overlay"}
          onClick={() => { if (opacity) previousOpacity.current = opacity; setOpacity(opacity ? 0 : previousOpacity.current); }}>
          {opacity ? <Eye size={15}/> : <EyeOff size={15}/>}</button>
        <Slider aria-label="Overlay opacity" min={0} max={100} value={opacity} onChange={e => setOpacity(Number(e.target.value))}/>
        <output>{opacity}%</output>
      </div>}
      <div className="hd-actions">
        {saved && (verified ? <span><Check size={14}/>Original matched</span> :
          <button type="button" onClick={() => void run("verify")}>Check original…</button>)}
        {matching && !editing && !searching && <>
          {catalog && (retained ? <span><Check size={14}/>In study</span> :
            <button type="button" onClick={() => void run("save")} title={"Save in " + catalog.title}>Save in study…</button>)}
          <button type="button" aria-label="Counts CSV…" title="Export one row per bin size" onClick={() => void run("csv")}>
            <FileSpreadsheet size={14}/><span>Counts CSV…</span></button>
          <button type="button" aria-label="SpatialData…" onClick={() => void run("export")} title="Save the image, region and count layers as a SpatialData Zarr folder">
            <FolderOutput size={14}/><span>SpatialData…</span></button>
        </>}
      </div>
    </div>
    {problem && <div role="alert" className="mol-notice">{problem}
      {feature && !matching && <button type="button" onClick={() => setRetry(retry + 1)}>Retry</button>}
      <button type="button" onClick={() => setProblem("")}>Dismiss</button></div>}
    {(action || status) && <div className="hd-status" role="status">{action ? action === "verify" ? "Checking original…" : "Preparing region…" : status}
      {!action && <button type="button" onClick={() => setStatus("")}>Dismiss</button>}</div>}
    <div className="hd-body">
      <section className="hd-stage" aria-label="Tissue image">
        <div className="hd-stage-bar">
          {section && detail ? <button type="button" onClick={() => { setDetail(false); setTrace(undefined); }}>Whole section</button> :
            <strong>{saved ? "Saved region" : "Whole section"}</strong>}
          {showRegion ? <>
            {tracing ? <button type="button" onClick={() => setTrace(undefined)}>Back to {grid.step * 2} µm bins</button> :
              <span>{grid.step * 2} µm bins</span>}
            <div className="hd-zoom">
              <button type="button" aria-label="Zoom out" disabled={zoom <= 1} onClick={() => setZoom(zoom / 2)}><Minus size={14}/></button>
              <button type="button" title="Fit region" aria-label="Fit region" onClick={() => setZoom(1)}>
                <Maximize2 size={13}/>{zoom === 1 ? "Fit" : zoom + "×"}</button>
              <button type="button" aria-label="Zoom in" disabled={zoom >= 8} onClick={() => setZoom(zoom * 2)}><Plus size={14}/></button>
            </div>
          </> : <span>{amount(source.width * 2)} × {amount(source.height * 2)} µm</span>}
        </div>
        {showRegion ? <>
          <RegionImage area={matching} grid={tracing ?? grid} selected={selected} onSelect={select} opacity={opacityValue} zoom={zoom}/>
          {trace && tracing && linked ? <div className="hd-readout hd-trace">
            <div aria-live="polite">
              <span>{contributionText[trace]}</span>
              {hit >= 0 && selected ? <>
                <strong>{amount(tracing.raw[linked.sets[trace][hit]])} {tracing.raw[linked.sets[trace][hit]] === 1 ? "UMI" : "UMIs"}</strong>
                <span>X {selected.x}, Y {selected.y}</span>
              </> : <span>Choose a highlighted square</span>}
            </div>
            <div>
              <button type="button" aria-label="Previous square" disabled={hit <= 0} onClick={() => jump(trace, hit - 1)}><ChevronLeft size={14}/></button>
              <span>2 µm square {hit < 0 ? "—" : amount(hit + 1)} of {amount(linked.sets[trace].length)}</span>
              <button type="button" aria-label="Next square" disabled={hit >= linked.sets[trace].length - 1} onClick={() => jump(trace, hit + 1)}><ChevronRight size={14}/></button>
            </div>
          </div> : <Readout selected={selected} grid={grid} opacity={opacityValue}/>}
        </> : section && !detail ? <>
          <TissueMap data={section} region={region} heat={visibleHeat} opacity={opacityValue} pinned={reference?.region}
            onRegion={update} onError={setProblem} onInspect={() => { if (matching) setDetail(true); }}/>
          <div className="hd-readout"><span>{pinned ? "Click to move B or drag to resize it." : "Click to center the region or drag to draw one."}</span></div>
        </> : <div className="mol-message">{working ? "Measuring region…" : "No measurement"}</div>}
      </section>
      <aside className="hd-inspector" aria-label="Tissue region">
        {searching && feature && <small>Showing {feature.label} until you select another gene.</small>}
        {section && detail && <div className="hd-mini">
          <TissueMap small data={section} region={region} heat={visibleHeat} opacity={opacityValue} pinned={reference?.region}
            onRegion={update} onError={setProblem}/>
        </div>}
        <div className="hd-line">
          <div><h3>{reference && "B   "}{amount(region.width * 2)} × {amount(region.height * 2)} µm</h3>
            <small>X {amount(region.x)}, Y {amount(region.y)} in 2 µm squares</small></div>
          {section && !editing && <button type="button" onClick={() => edit(true)}>Edit bounds</button>}
        </div>
        {editing && <Coordinates initial={region} source={source} cancel={() => edit(false)} apply={update}/>}
        {!feature ? <div className="hd-start">
          <ScanSearch size={23}/>
          <h3>Compare one gene across scales</h3>
          <p>Choose a gene to see its distribution. Use the rectangle to compare the same region at 2, 8 and 16 µm.</p>
          <small>{source.panel}</small>
        </div> : working && !matching ? <span role="status">Measuring region…</span> : matching && <>
          {section && <div className="hd-compare">
            {!detail && <button type="button" className="hd-action" disabled={editing} onClick={() => setDetail(true)}>Inspect region</button>}
            <button type="button" disabled={editing || searching}
              title={pinned ? "End this comparison" : "Compare this region with another for the same gene. The pin lasts until you switch genes or close."}
              onClick={() => {
                if (pinned) pin(undefined);
                else { pin(matching); setTrace(undefined); setDetail(false); }
                setStatus(""); setProblem("");
              }}>{pinned ? <><PinOff size={14}/>Unpin A</> : <><Pin size={14}/>Pin region</>}</button>
            {reference && <button type="button" title="Swap pinned and current regions" disabled={editing || searching}
              onClick={() => { pin(matching); update(reference.region); }}><ArrowLeftRight size={14}/>Swap</button>}
          </div>}
          {pinned && !reference && <small>Region A pinned. Move the rectangle to compare another area.</small>}
          {reference && <small>A at {reference.region.x}, {reference.region.y} ({reference.region.width * 2} × {reference.region.height * 2} µm). Saves and exports apply to B.</small>}
          <CountTable area={matching} reference={reference} active={detail ? index : -1} select={i => { setIndex(i); setTrace(undefined); setDetail(true); }}/>
          {reference && <small>Raw totals depend on tissue coverage. Both regions are from the same section.</small>}
          {detail ? <Accounting level={matching.levels[index]} grid={grid} trace={trace} onTrace={linked ? jump : undefined}/> : <small>Choose a bin size to inspect the region and see why totals differ.</small>}
          <details className="hd-identity"><summary>Measurement record</summary>
            <p>{matching.feature.label} ({matching.feature.id})</p>
            <p>Width {region.width}, height {region.height} in 2 µm squares.</p>
            <p>Loci engine {matching.software.engine_version}, Python {matching.software.python_version}</p>
            <code>Region SHA-256 {matching.content_sha256}</code>
            <code>{matching.software.kind} {matching.software.sha256}</code>
          </details>
        </>}
      </aside>
    </div>
  </div>;
}
