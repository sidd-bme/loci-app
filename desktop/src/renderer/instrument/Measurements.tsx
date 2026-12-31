import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import type { Reading, InstrumentPage } from "../../shared/instrument";
import { valueText } from "./TracePlot";
import { cellText } from "./plate";
import { exactPoint } from "./trace-view";
import { differenceText, direction, readingText } from "./trace-difference";

export function compactReading(value: number | null) {
  if (value === null) return "—";
  // Keep the full value on the cell. One digit on a second line is easy to misread.
  if (String(value).length <= 9) return String(value);
  const rounded = value.toPrecision(6);
  if (rounded.length <= 9) return rounded;
  const compact = value.toPrecision(4);
  return compact.length <= 9 ? compact : value.toExponential(3);
}

export function NumericCell({ value }: { value: number | null }) {
  return <td title={value?.toString()} aria-label={value?.toString()}>{compactReading(value)}</td>;
}

const block = 64;
type CatalogRow = { label: Reading; index: number };
export function matches(rows: Reading[], filter: string): CatalogRow[] {
  const term = filter.trim().toLocaleLowerCase();
  return rows.map((label, index) => ({ label, index })).filter(({ label, index }) =>
    !term || (label.reaction
      ? [label.well_id ?? "", label.sample, label.reaction.target, label.reaction.dye, label.reaction.sample_type,
         label.reaction.state, label.reaction.raw_call, label.reaction.excluded ? "excluded" : "",
         label.reaction.rdes?.raw_call ?? "", String(index + 1)]
      : [label.sample, label.timestamp, String(index + 1)]).some(text => text.toLocaleLowerCase().includes(term)));
}

function PageControls({ start, size, onStart }: { start: number; size: number; onStart(n: number): void }) {
  if (size <= block) return null;
  return <div className="trace-pagination">
    <button type="button" aria-label="Previous rows" disabled={!start} onClick={() => onStart(start - block)}><ChevronLeft/></button>
    <span>{start + 1}–{Math.min(size, start + block)} of {size}</span>
    <button type="button" aria-label="Next rows" disabled={start + block >= size} onClick={() => onStart(start + block)}><ChevronRight/></button>
  </div>;
}
function useBlock(selected: number, size: number) {
  const index = block * Math.floor(Math.max(0, selected) / block);
  const [start, setStart] = useState(index);
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => { setStart(index); }, [index, size]);
  useEffect(() => {
    const row = host.current?.querySelector<HTMLElement>('[aria-current="true"]');
    if (row) row.scrollIntoView?.({ block: "nearest" });
    else if (host.current) host.current.scrollTop = 0;
  }, [selected, start, size]);
  return { start, setStart, host };
}

export function readingLabel(row: Reading, index: number) {
  if (!row.reaction) return `${index + 1}. ${row.sample} (${row.timestamp})`;
  return `${row.well_id}${row.reaction.excluded ? " (excluded)" : ""}, sample ${row.sample}, ${row.reaction.target} (${row.reaction.dye})`;
}

export function ReadingList({ rows, active, compare, onSelect }: {
  rows: CatalogRow[]; active: number; compare: number | null; onSelect(i: number): void;
}) {
  const selected = rows.findIndex(r => r.index === active);
  const { start, setStart, host } = useBlock(selected, rows.length);
  return <>
    <div className="trace-rail-list" ref={host}>
      {rows.slice(start, start + block).map(({ label, index }) => <button type="button" key={index}
        aria-current={index === active} data-compare={compare === index || undefined} onClick={() => onSelect(index)}
        onKeyDown={event => {
          if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
          event.preventDefault();
          const next = rows[rows.findIndex(r => r.index === index) + (event.key === "ArrowUp" ? -1 : 1)];
          if (next) {
            const list = event.currentTarget.parentElement;
            onSelect(next.index);
            requestAnimationFrame(() => list?.querySelector<HTMLButtonElement>(`[data-row="${next.index}"]`)?.focus());
          }
        }} data-row={index} title={label.reaction ? readingLabel(label, index) : label.sample + ", " + label.timestamp}
        aria-label={label.reaction ? readingLabel(label, index) + ", " + (label.reaction.state === "reported"
          ? label.reaction.raw_call : label.reaction.state) : undefined}>
        {label.reaction ? <>
          <span>{label.well_id}</span>
          <span><strong>{label.sample}</strong><small>{label.reaction.target}</small></span>
          <span className="reaction-call">{label.reaction.state === "failed" ? "Failed"
            : label.reaction.state === "unavailable" ? "Unavail."
            : label.reaction.state === "missing" ? (label.reaction.react_id ? "—" : "Missing") : label.reaction.raw_call}
            {label.reaction.excluded && <small>Excluded</small>}
          </span>
        </> : <>
          <span>{index + 1}</span>
          <span><strong>{label.sample}</strong><small>{label.timestamp}</small></span>
        </>}
      </button>)}
      {!rows.length && <p>No matching readings</p>}
    </div>
    <PageControls start={start} size={rows.length} onStart={setStart}/>
  </>;
}

export function MeasurementTable({ page, onPick }: { page: InstrumentPage; onPick(i: number): void }) {
  const { current, comparison, view, rdes } = page;
  const axis = rdes ? (view.trace === "melting" ? "°C" : "Cycle") : "nm";
  const { start, setStart, host } = useBlock(view.cursor ?? 0, current.points.length);
  return <div className="trace-table">
    <div className="data-table-frame" ref={host}>
      <table aria-label="Exact exported measurements"><thead><tr>
        <th scope="col">{axis}</th>
        {rdes ? <>
          <th scope="col">{comparison ? current.well_id + " (#" + (view.reading + 1) + ")" : "Fluorescence"}</th>
          {comparison && <th scope="col">{comparison.well_id} (#{view.compare! + 1})</th>}
          <th scope="col">{rdes.rdml ? "Point" : "Column"}</th>
        </> : <>
          <th scope="col">{comparison ? (view.reading + 1) + ". " + current.sample : "Absorbance"}</th><th scope="col">Line</th>
          {comparison && <><th scope="col">{view.compare! + 1}. {comparison.sample}</th><th scope="col">Line</th></>}
        </>}
        {page.trace_difference && <th scope="col">Difference {direction(page)}</th>}
      </tr></thead>
        <tbody>{current.points.slice(start, start + block).map(([x,,line], offset) => {
          const index = start + offset;
          const other = comparison && exactPoint(comparison.points, x);
          const pair = page.trace_difference?.[index];
          return <tr key={index} aria-current={view.cursor === index} onClick={() => onPick(index)}>
            <td><button type="button" title={"Select " + (rdes?.raw_axis[index] ?? x) + " " + axis}>{rdes?.raw_axis[index] ?? x}</button></td>
            {rdes ? <>
              <td>{current.raw_values![index] || "Missing"}</td>
              {comparison && <td>{comparison.raw_values![index] || "Missing"}</td>}
              <td>{line}</td>
            </> : <>
              <td>{readingText(current, index)}</td><td>{line}</td>
              {comparison && <><td>{pair && pair[0] !== null ? readingText(comparison, pair[0])
                : other ? valueText(other[1]) : "Absent"}</td><td>{other?.[2] ?? "—"}</td></>}
            </>}
            {pair && <td>{differenceText(pair)}</td>}
          </tr>;
        })}</tbody>
      </table>
    </div>
    <PageControls start={start} size={current.points.length} onStart={setStart}/>
  </div>;
}

export function PlateTable({ page, rows, frame, onSelect }: {
  page: InstrumentPage; rows: Reading[]; frame: number; onSelect(index: number): void;
}) {
  const { current, comparison } = page;
  const times = page.plate!.times;
  const kinetic = times.length > 0;
  const active = kinetic ? frame : page.view.reading;
  const size = kinetic ? times.length : rows.length;
  const { start, setStart, host } = useBlock(active, size);
  const series = comparison ? [current, comparison] : [current];
  return <div className="trace-table">
    <div className="data-table-frame" ref={host}>
      <table aria-label="Plate readings"><thead><tr>
        <th scope="col">{kinetic ? "Elapsed (s)" : "Well"}</th>
        {kinetic ? series.map(row => <th key={row.sample} scope="col">{row.sample}</th>)
          : <th scope="col">{page.plate!.signal}</th>}
        {page.plate?.signals && <th scope="col">Time (ms)</th>}
        <th scope="col">Line</th>{!kinetic && <th scope="col">Column</th>}
      </tr></thead><tbody>
        {Array.from({ length: Math.min(block, size - start) }, (_, k) => {
          const i = start + k;
          const cells = kinetic ? series.map(row => row.cells![i]) : [rows[i].endpoint!];
          return <tr key={i} aria-current={i === active} onClick={() => onSelect(i)}>
            <td><button type="button">{kinetic ? times[i] : rows[i].sample}</button></td>
            {cells.map((c, col) => <td key={col} title={"Line " + c.row + ", column " + c.column}>{cellText(c)}</td>)}
            {page.plate?.signals && <td>{cells[0].time_ms}</td>}
            <td>{cells[0].row}</td>{!kinetic && <td>{cells[0].column}</td>}
          </tr>;
        })}
      </tbody></table>
    </div>
    <PageControls start={start} size={size} onStart={setStart}/>
  </div>;
}

export function SummaryTable({ rows, active, onSelect }: { rows: CatalogRow[]; active: number; onSelect(i: number): void }) {
  const { start, setStart, host } = useBlock(rows.findIndex(r => r.index === active), rows.length);
  return <div className="trace-table">
    <div className="data-table-frame" ref={host}>
      <table aria-label="Reported readings"><thead><tr>
        <th scope="col">Line</th><th scope="col">Sample</th><th scope="col">ng/µL</th>
        <th scope="col">A260/A280</th><th scope="col">A260/A230</th>
      </tr></thead>
        <tbody>{rows.slice(start, start + block).map(({ label, index }) => {
          const overview = label.reported_overview!;
          const concentration = Object.entries(overview).find(([name]) => name.startsWith("Nucleic Acid("));
          return <tr key={index} aria-current={index === active} onClick={() => onSelect(index)}>
            <td>{label.summary_row}</td>
            <td><button type="button">{label.sample}<small>{label.timestamp}</small></button></td>
            <td>{concentration?.[1] ?? "—"}</td>
            <td>{overview["A260/A280"] ?? "—"}</td><td>{overview["A260/A230"] ?? "—"}</td>
          </tr>;
        })}</tbody>
      </table>
    </div>
    <PageControls start={start} size={rows.length} onStart={setStart}/>
  </div>;
}
