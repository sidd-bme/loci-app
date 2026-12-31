import { useState } from "react";
import type { BoundaryResult, Molecule, TissueField } from "../shared/molecular";
import { describeZDistribution, pointIndex, position } from "./boundary";

export function PointDetail({ field, point, proposal }: {
  field: TissueField; point: Molecule; proposal: Uint8Array;
}) {
  const feature = field.features[point[1]];
  const from = field.cells[point[2]]?.id ?? "Outside";
  const to = field.cells[proposal[pointIndex(field.size, position(field,point))]-1]?.id ?? "Outside";
  return <div className="mol-detail" data-transcript={point[0]}>
    <strong>{feature.label} <span>Q {+point[6].toFixed(3)}</span></strong>
    <span>{feature.kind}{point[6] < 20 ? ", excluded from counts" : ""}</span>
    <span>{from}{from !== to && ` → ${to}`}</span>
    <span>X {+point[3].toFixed(3)}, Y {+point[4].toFixed(3)}, Z {+point[5].toFixed(3)} µm</span>
    <span>Detection {point[0]}</span>
  </div>;
}

type FeatureMap = Map<string, TissueField["features"][number]>;
export function FieldCounts({ result, field, catalog, active, choose, feature, show }: {
  result: BoundaryResult; field: TissueField; catalog: FeatureMap;
  active: string; choose: (label: number) => void; feature: string; show: (id: string) => void;
}) {
  const cell = result.cells.find(c => c.cell === active)!;
  const scale = field.pixel_size ** 2;
  const counted = result.changes.filter(move => move.quality >= 20);
  const added = counted.filter(move => move.before === null).length;
  const removed = counted.filter(move => move.after === null).length;
  const zSummary = describeZDistribution(field, result);
  const fmtZ = (v: number | null) => v === null ? "—" : v.toFixed(2);
  return <>
    <table className="field-table" aria-label="Gene counts before and after">
      <thead><tr><th>Gene detections at Q ≥ 20</th><th>Original</th><th>Proposed</th><th>Change</th></tr></thead>
      <tbody>{result.cells.map(({ cell: id, before, after }) => {
        const d = after.genes - before.genes;
        return <tr key={id} data-active={cell.cell === id}>
          <th><button type="button" aria-pressed={cell.cell === id} onClick={() => choose(1 + field.cells.findIndex(c => c.id === id))}>{id}</button></th>
          <td>{before.genes}</td><td>{after.genes}</td><td>{d > 0 && "+"}{d}</td>
        </tr>;
      })}</tbody>
    </table>
    <div className="field-metrics">
      <strong>{cell.cell}</strong>
      <span>Area {(cell.before.area_px*scale).toFixed(2)} → {(cell.after.area_px*scale).toFixed(2)} µm²</span>
      <span>Other features, Q ≥ 20 &nbsp; {cell.before.other} → {cell.after.other}</span>
    </div>
    {cell.features.length ? <div className="field-results">
      <table className="field-table" aria-label="Changed feature counts">
        <thead><tr><th>Changed features</th><th>Original</th><th>Proposed</th></tr></thead>
        <tbody>{cell.features.map(f => {
          const entry = catalog.get(f.feature)!;
          return <tr key={f.feature} data-active={feature === f.feature}>
            <th><button type="button" title={entry.id} onClick={() => show(f.feature)}>{entry.label}
              {entry.kind !== "Gene Expression" && <small>{entry.kind}</small>}</button></th>
            <td>{f.before}</td><td>{f.after}</td>
          </tr>;
        })}</tbody>
      </table>
    </div> : <p>No feature counts changed for this cell.</p>}
    <details>
      <summary>Field totals and exclusions</summary>
      <table className="field-table">
        <thead><tr><th>Field detections</th><th>Original</th><th>Proposed</th></tr></thead>
        <tbody>{([["assigned","Assigned at Q ≥ 20"],["genes","Gene detections"],["other","Other features"],["unassigned","Outside cells"],
          ["below_q20","Excluded below Q20"]] as const).map(([key,name]) =>
          <tr key={key}><th>{name}</th><td>{result.before[key]}</td><td>{result.after[key]}</td></tr>)}</tbody>
      </table>
      <p>At Q ≥ 20, {counted.length - added - removed} transferred between cells, {added} newly assigned, {removed} newly outside.</p>
      <p>2D XY placement: counts use 2D XY masks only (Z is retained for inspection, never used for reassignment or nucleus inference). Field totals include visible parts of edge cells. Detections below Q20 are excluded.</p>
    </details>
    <details>
      <summary>Descriptive Z depth (2D placement check){zSummary.zDiscordanceFlagged ? " — depth shift noted" : ""}</summary>
      <p>{zSummary.note}</p>
      <table className="field-table" aria-label="Descriptive Z depth comparison">
        <thead><tr><th>Q ≥ 20 group</th><th>Count</th><th>Median Z (µm)</th><th>IQR (µm)</th></tr></thead>
        <tbody>
          <tr><th>Changed</th><td>{zSummary.changed.count}{zSummary.changed.missingZCount ? ` (${zSummary.changed.missingZCount} missing Z)` : ""}</td><td>{fmtZ(zSummary.changed.medianUm)}</td><td>{fmtZ(zSummary.changed.iqrUm)}</td></tr>
          <tr><th>Retained</th><td>{zSummary.retained.count}{zSummary.retained.missingZCount ? ` (${zSummary.retained.missingZCount} missing Z)` : ""}</td><td>{fmtZ(zSummary.retained.medianUm)}</td><td>{fmtZ(zSummary.retained.iqrUm)}</td></tr>
        </tbody>
      </table>
      {zSummary.status === "compared" && (
        <p>Median shift {fmtZ(zSummary.medianShiftUm)} µm (Cliff’s δ {zSummary.cliffsDelta?.toFixed(2)}).
          Depth ranges {zSummary.rangeOverlap ? "overlap" : "do not overlap"}.</p>
      )}
    </details>
  </>;
}

export function DetectionList({ field, proposal, points, selected, select }: {
  field: TissueField; proposal: Uint8Array; points: Molecule[]; selected?: Molecule;
  select: (point: Molecule) => void;
}) {
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(40);
  const term = query.trim().toLowerCase();
  const matches = term ? points.filter(p => p[0].includes(term) ||
    field.features[p[1]].label.toLowerCase().includes(term) || field.features[p[1]].id.toLowerCase().includes(term)) : points;
  return <>
    {points.length > 5 && <input type="search" placeholder="Detection ID or feature…" aria-label="Filter detections"
      value={query} onChange={e => { setQuery(e.target.value); setLimit(40); }}/>}
    {matches.length === 0 ? <p>{points.length ? "No matching detections." : "No detections in this view."}</p> :
      <div className="field-results">
        {matches.slice(0, limit).map(p => {
          const before = field.cells[p[2]]?.id ?? "Outside";
          const after = field.cells[proposal[pointIndex(field.size,position(field,p))]-1]?.id ?? "Outside";
          return <button key={p[0]} type="button" className="field-point" aria-pressed={selected === p}
            data-molecule={p[0]} onClick={() => select(p)}>
            <strong>{field.features[p[1]].label}</strong>
            <span>{p[6] < 20 && "Excluded, "}Q {+p[6].toFixed(2)}</span>
            <span>{before}{after !== before && ` → ${after}`}</span>
            <small>{p[0]}</small>
          </button>;
        })}
        {limit < matches.length && <button type="button" onClick={() => setLimit(limit+40)}>
          Show more ({matches.length-limit} left)</button>}
      </div>}
  </>;
}
