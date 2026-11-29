import { useMemo, useState, type KeyboardEvent } from "react";
import type { ResearchSampleData } from "../shared/research-contracts";

type Well = { row: number; column: number; address: string };
type Plate = { key: string; name: string; study: string };
export type PlateLocation = (Plate & { well: Well | null }) | null;
export type PlateFilter = { key: string; well?: string } | "unmapped" | null;

function rowName(row: number): string {
  const letter = String.fromCharCode("A".charCodeAt(0) + (row - 1) % 26);
  return row <= 26 ? letter : `A${letter}`;
}

/** Conventional addresses through AF48; original declarations remain in the sample table. */
export function plateLocation(sample?: ResearchSampleData): PlateLocation {
  if (!sample?.study?.trim() || !sample.plate?.trim()) return null;
  const plate = { key: JSON.stringify([sample.study, sample.plate]), name: sample.plate, study: sample.study };
  const match = /^([A-Za-z]|[Aa][A-Fa-f])(0?[1-9]|[1-4][0-9])$/u.exec(sample.well?.trim() ?? "");
  if (!match) return { ...plate, well: null };
  const letters = match[1].toUpperCase();
  const row = letters.length === 1 ? letters.charCodeAt(0) - 64 : 26 + letters.charCodeAt(1) - 64;
  const column = Number(match[2]);
  return { ...plate, well: column <= 48 ? { row, column, address: `${letters}${column}` } : null };
}

export function matchesPlate(location: PlateLocation, filter: PlateFilter): boolean {
  if (!filter) return true;
  if (filter === "unmapped") return !location?.well;
  return location?.key === filter.key && (!filter.well || filter.well === location.well?.address);
}

type WellCount = Well & { count: number };
type PlateCounts = Plate & { count: number; wells: Map<string, WellCount> };

function summarize(locations: { location: PlateLocation }[]) {
  const plates = new Map<string, PlateCounts>();
  let unmapped = 0;
  for (const { location } of locations) {
    if (!location?.well) unmapped++;
    if (!location) continue;
    let plate = plates.get(location.key);
    if (!plate) {
      plate = { key: location.key, name: location.name, study: location.study, count: 0, wells: new Map() };
      plates.set(plate.key, plate);
    }
    plate.count++;
    if (location.well) {
      const previous = plate.wells.get(location.well.address);
      if (previous) previous.count++;
      else plate.wells.set(location.well.address, { ...location.well, count: 1 });
    }
  }
  return { plates, unmapped };
}

const imageCount = (n: number) => `${n} ${n === 1 ? "image" : "images"}`;

function WellTable({ plate, selected, onChoose }: {
  plate: PlateCounts; selected?: string; onChoose: (address: string) => void;
}) {
  const [focused, setFocused] = useState<string>();
  const wells = [...plate.wells.values()].sort((a, b) => a.row - b.row || a.column - b.column);
  if (!wells.length) return <p>No images on this plate have a mapped well address.</p>;
  const columns = Array.from({ length: Math.max(...wells.map(w => w.column)) }, (_, i) => i + 1);
  const rows = Array.from({ length: wells[wells.length - 1].row }, (_, i) => i + 1);
  const tabStop = [focused, selected].find(address => address && plate.wells.has(address)) ?? wells[0].address;
  function move(event: KeyboardEvent<HTMLButtonElement>, from: WellCount) {
    let next: WellCount | undefined;
    switch (event.key) {
      case "ArrowRight": next = wells.find(w => w.row === from.row && w.column > from.column); break;
      case "ArrowLeft": next = wells.findLast(w => w.row === from.row && w.column < from.column); break;
      case "ArrowDown": next = wells.find(w => w.column === from.column && w.row > from.row); break;
      case "ArrowUp": next = wells.findLast(w => w.column === from.column && w.row < from.row); break;
      case "Home": next = wells[0]; break;
      case "End": next = wells[wells.length - 1]; break;
      default: return;
    }
    event.preventDefault();
    if (next) event.currentTarget.closest("table")?.querySelector<HTMLButtonElement>(`[data-well="${next.address}"]`)?.focus();
  }
  return <div className="plate-wells-scroll" role="region" aria-label="Plate well locations" tabIndex={0}>
    <table className="plate-wells">
      <caption>Images per well · {plate.name}</caption>
      <thead><tr><td />{columns.map(col => <th key={col} scope="col">{col}</th>)}</tr></thead>
      <tbody>{rows.map(row => <tr key={row}><th scope="row">{rowName(row)}</th>{columns.map(col => {
        const address = `${rowName(row)}${col}`;
        const well = plate.wells.get(address);
        return <td key={col}>{well ? <button type="button" data-well={address}
          aria-label={`Well ${address}, ${imageCount(well.count)}`} aria-pressed={selected === address}
          tabIndex={tabStop === address ? 0 : -1} onFocus={() => setFocused(address)}
          onKeyDown={event => move(event, well)} onClick={() => onChoose(address)}>{well.count}</button>
          : <span className="empty-well" aria-label="No assigned images">–</span>}</td>;
      })}</tr>)}</tbody>
    </table>
  </div>;
}

export function StudyPlateMap({ locations, filter, onFilter }: {
  locations: { location: PlateLocation }[]; filter: PlateFilter; onFilter: (value: PlateFilter) => void;
}) {
  const { plates, unmapped } = useMemo(() => summarize(locations), [locations]);
  const [expanded, setExpanded] = useState(false);
  const [plateKey, setPlateKey] = useState("");
  const plate = plates.get(plateKey) ?? plates.values().next().value;
  const selected = filter && filter !== "unmapped" && filter.key === plate?.key ? filter : null;
  return <details className="study-plate-map" onToggle={event => {
    const open = event.currentTarget.open;
    setExpanded(open);
    if (!open && filter) onFilter(null);
  }}>
    <summary>Plate map</summary>
    {expanded && <>
      {plate ? <>
        <label>Plate<select aria-label="Study and plate" value={plate.key}
          onChange={event => { setPlateKey(event.target.value); onFilter(null); }}>
          {[...plates.values()].map(p => <option key={p.key} value={p.key}>{p.study} · {p.name}</option>)}
        </select></label>
        <p>Select a well to filter the image table. The map extends to the last assigned row and column.</p>
        <WellTable key={plate.key} plate={plate} selected={selected?.well}
          onChoose={well => onFilter(selected?.well === well ? null : { key: plate.key, well })} />
      </> : <p>Enter a study, plate and well in the sample sheet to place images on the map.</p>}
      <div className="plate-map-actions">
        {plate && <button type="button" aria-pressed={Boolean(selected && !selected.well)}
          onClick={() => onFilter({ key: plate.key })}>All plate images ({plate.count})</button>}
        {unmapped > 0 && <button type="button" aria-pressed={filter === "unmapped"}
          onClick={() => onFilter("unmapped")}>Unmapped images ({unmapped})</button>}
        {filter && <button type="button" onClick={() => onFilter(null)}>Clear map filter</button>}
      </div>
      {filter === "unmapped" && <p>These images need a study, plate and a well address from A1 through AF48. Original labels appear in the table.</p>}
    </>}
  </details>;
}
