import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeftRight, LocateFixed, X } from "lucide-react";
import type { Molecule, Xenium } from "../shared/molecular";
import { keepMolecularRowVisible } from "./molecular-row";
import { MarkerPicker } from "./MarkerPicker";

function total(rows: [number, number][]) {
  return rows.reduce((sum, [, count]) => sum + count, 0);
}

export function XeniumView({ data }: { data: Xenium }) {
  const genes = useMemo(() => data.features.flatMap((f, index) =>
    f.kind === "Gene Expression" ? [{ ...f, index, total: total(f.counts) }] : []
  ).sort((a,b) => b.total-a.total), [data]);
  const [marker, setMarker] = useState(genes[0]?.id);
  const gene = genes.find(g => g.id === marker);
  const [compareId, setCompareId] = useState<string | null>(null);
  const comparison = genes.find(g => g.id === compareId);
  const [rankSecond, setRankSecond] = useState(false);
  const [cellIndex, setCell] = useState(() => genes[0]?.counts.slice().sort((a,b) => b[1]-a[1])[0]?.[0] ?? 0);
  const [query, setQuery] = useState("");
  const [display, setDisplay] = useState("nearby");
  const [showLow, setShowLow] = useState(false);
  const [selected, setSelected] = useState<Molecule>();
  const [pane, setPane] = useState<"cells" | "detections">("cells");
  const detections = useRef<HTMLElement>(null);
  const activeCell = useRef<HTMLButtonElement>(null);
  useEffect(() => keepMolecularRowVisible(activeCell.current), [cellIndex, marker, compareId, rankSecond, query, pane]);
  if (!gene) return <p className="mol-message" role="alert">No gene expression features in this output.</p>;
  const counts = new Map(gene.counts);
  const count = (i: number) => counts.get(i) ?? 0;
  const paired = new Map(comparison?.counts);
  const second = (i: number) => paired.get(i) ?? 0;
  const rank = comparison && rankSecond ? second : count;
  function show(id: string) {
    if (id === compareId) setCompareId(marker);
    setMarker(id);
    setSelected(undefined);
    setRankSecond(false);
  }
  const cell = data.cells[cellIndex];
  const list = data.cells.map((c,i) => ({ ...c, i })).filter(c =>
    c.id.toLowerCase().includes(query.trim().toLowerCase())).sort((a,b) => rank(b.i)-rank(a.i));
  const points = data.molecules.filter(p => p[1] === gene.index);
  const low = points.filter(p => p[6] < 20).length;
  const visible = points.flatMap(p => {
    if (display === "hidden" || (display === "cell" && p[2] !== cellIndex)) return [];
    const x = p[3] * data.pixels_per_um - cell.x, y = p[4] * data.pixels_per_um - cell.y;
    if ((!showLow && p[6] < 20) || x < 0 || y < 0 || x >= cell.width || y >= cell.height) return [];
    const kind = p[6] < 20 ? "low" : p[2] === cellIndex ? "counted" : p[2] < 0 ? "outside" : "other";
    return [{ p, x, y, kind }];
  });
  const active = visible.findIndex(v => v.p === selected);
  function inspect(point: Molecule) {
    setSelected(point);
    setPane("detections");
    if (detections.current) detections.current.scrollTop = 0;
  }
  return <>
    <div className="mol-toolbar">
      <MarkerPicker features={genes} chosen={gene} onChange={show}/>
      {genes.length > 1 && (compareId === null
        ? <button type="button" className="mol-compare" onClick={() => setCompareId("")}>Compare counts</button>
        : <div className="mol-compare-fields">
          <MarkerPicker label="Compare with" features={genes.filter(g => g.id !== gene.id)} chosen={comparison}
            onChange={id => { setCompareId(id); setRankSecond(false); setPane("cells"); }}/>
          <button type="button" title="Remove comparison" aria-label="Remove comparison"
            onClick={() => { setCompareId(null); setRankSecond(false); }}><X size={15} aria-hidden/></button>
        </div>)}
      <div className="mol-stat"><small>Assigned (Q ≥ 20)</small><strong>{gene.total.toLocaleString()}</strong></div>
      <div className="mol-stat"><small>Outside cells (Q ≥ 20)</small><strong>{(points.length-low-gene.total).toLocaleString()}</strong></div>
      <div className="mol-stat"><small>Below Q20</small><strong>{low.toLocaleString()}</strong></div>
      <span className="mol-hint">{gene.label} only, all cells<br/>{genes.length.toLocaleString()} genes available</span>
    </div>
    <div className="mol-grid mol-xenium" data-marker={gene.id} data-compare={comparison?.id} data-view={pane}>
      <div className="mol-view" role="group" aria-label="View beside cell image">
        <button type="button" aria-pressed={pane === "cells"} onClick={() => setPane("cells")}>Cells</button>
        <button type="button" aria-pressed={pane === "detections"} onClick={() => setPane("detections")}>Detections</button>
      </div>
      <section className="mol-panel mol-cells">
        <div className="mol-row"><h3>Cells</h3><span>{list.length} {list.length === 1 ? "match" : "matches"}</span></div>
        <input type="search" value={query} placeholder="Find cell ID" aria-label="Find cell ID" onChange={e => setQuery(e.target.value)}/>
        <div className="mol-list">
          <div><span>Cell ID</span>{comparison ? [gene, comparison].map((column, index) =>
            <button type="button" key={column.id} title={`${column.label} (${column.id})`} aria-label={`Sort by ${column.label} count`}
              aria-pressed={rankSecond === Boolean(index)} onClick={() => setRankSecond(Boolean(index))}>
              <span>{column.label}</span>{rankSecond === Boolean(index) && <span aria-hidden="true">↓</span>}
            </button>) : <span>Count ↓</span>}</div>
          {list.map(c => <button key={c.id} data-cell={c.id} ref={c.i === cellIndex ? activeCell : null} aria-label={comparison
            ? `${c.id}, ${gene.label} ${count(c.i)}, ${comparison.label} ${second(c.i)}`
            : `${c.id}, ${count(c.i)} counted`} type="button" aria-pressed={cellIndex === c.i}
            onClick={() => { setCell(c.i); setSelected(undefined); setPane("cells"); }}><span>{c.id}</span><span>{count(c.i)}</span>
            {comparison && <span>{second(c.i)}</span>}</button>)}
          {!list.length && <p>No matching cells.</p>}
        </div>
      </section>
      <section className="mol-panel mol-cell-image">
        <div className="mol-row"><h3>{cell.id}</h3><strong>{gene.label} ({count(cellIndex)} counted)</strong></div>
        {comparison && <div className="mol-row mol-pair">
          <span>{comparison.label} ({second(cellIndex)} counted)</span>
          <button type="button" onClick={() => show(comparison.id)}><ArrowLeftRight size={14} aria-hidden/>
            View {comparison.label}</button>
        </div>}
        <svg viewBox={`0 0 ${cell.width} ${cell.height}`} className="mol-dapi"
          aria-label="DAPI and cell mask with molecule positions" role="img">
          <image width={cell.width} height={cell.height} href={"data:image/png;base64," + cell.png}/>
          {visible.map(({ p,x,y,kind }) => <circle key={p[0]} data-transcript={p[0]} className={kind} cx={x} cy={y} r={1.7}
            onClick={() => inspect(p)}><title>{gene.label} (Q{p[6]}), {kind}</title></circle>)}
          {active >= 0 && <circle cx={visible[active].x} cy={visible[active].y} r={4} className="mol-ring"/>}
        </svg>
        <span className="mol-hint">DAPI at {data.pixel_size} µm/px. Cyan outlines the original cell mask.</span>
        <span className="mol-hint">{cell.clipped && "Mask extends beyond this view. "}{cell.edge && "Mask touches the image edge. "}Source cells may be partial.</span>
      </section>
      <section className="mol-panel mol-detections" ref={detections}>
        <div className="mol-row"><h3>{gene.label} in view</h3><span>{display === "hidden" ? "Dots hidden" : visible.length + " detections"}</span></div>
        <select aria-label="Molecules to display" value={display} onChange={e => {
          setDisplay(e.target.value); setSelected(undefined);
        }}>
          <option value="nearby">All nearby molecules</option>
          <option value="cell">This cell only</option>
          <option value="hidden">Hide dots</option>
        </select>
        {display !== "hidden" && <>
        <div className="mol-row">
          <button type="button" disabled={active <= 0} onClick={() => inspect(visible[active-1].p)}>Previous</button>
          <span>{active < 0 ? "—" : active+1} / {visible.length}</span>
          <button type="button" disabled={active+1 >= visible.length} onClick={() => inspect(visible[active+1].p)}>Next</button>
        </div>
        {selected && <div className="mol-detail" data-molecule={selected[0]}>
          <strong>{gene.label} (Q{selected[6]})</strong>
          <span>{selected[6] < 20 ? "Below Q20 (excluded)" : selected[2] < 0 ? "Outside cells" :
            selected[2] === cellIndex ? "Counted in this cell" : "Counted in another cell"}</span>
          {selected[2] >= 0 && selected[2] !== cellIndex ?
            <button type="button" onClick={() => {
              if (!list.some(c => c.i === selected[2])) setQuery("");
              setCell(selected[2]);
            }}><LocateFixed size={14} aria-hidden/>Show cell {data.cells[selected[2]].id}</button>
          : <span>Cell {data.cells[selected[2]]?.id ?? "unassigned"}</span>}
          {active < 0 && <span>This detection lies outside the displayed crop.</span>}
          <span>Transcript {selected[0]}</span>
          <span>X {selected[3]} µm<br/>Y {selected[4]} µm<br/>Z {selected[5]} µm</span>
        </div>}
        <div className="mol-key">
          <span><i className="counted"/>Counted in this cell</span>
          {display === "nearby" && <>
            <span><i className="other"/>Other cell</span>
            <span><i className="outside"/>Outside cells</span>
          </>}
          <label><input type="checkbox" checked={showLow} onChange={e => {
            setShowLow(e.target.checked); if (selected && selected[6] < 20) setSelected(undefined);
          }}/><i className="low"/>Show below Q20</label>
        </div>
        <p className="mol-hint">2D XY placement: official counts use 2D XY masks (Z is retained for inspection, not used for assignment). Select a dot or step through the visible molecules; only assigned detections with Q ≥ 20 contribute to counts.</p>
        </>}
      </section>
    </div>
  </>;
}
