import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ResearchSnapshot } from "../shared/research-contracts";
import type { TrackingRecord } from "./ResearchTemporalPanel";
import { displayMeasurementUnit } from "./measurement-unit";
import { ResultPager } from "./ResultPager";
import { eventSeries, type EventFrame, type Trajectory } from "./TemporalEventSeries";
import "./TemporalEventTrace.css";

type Navigation = { busy: boolean; onOpenFrame: (id: string) => void };
const pageSize = 100;
const elapsedSeconds = (seconds: number) => Number(seconds.toPrecision(10));

export function TemporalEventTrace({ record, snapshot, points, trackNumber, busy, onOpenFrame }: Navigation & {
  record: TrackingRecord; snapshot: ResearchSnapshot; points: Trajectory; trackNumber: number;
}) {
  const series = useMemo(() => eventSeries(record, points, snapshot), [record, points, snapshot]);
  const [zero, setZero] = useState("");
  const picker = useRef<HTMLSelectElement>(null);
  if ("error" in series) return <p role="status">{series.error}</p>;
  const { rows, unit } = series;
  const index = rows.findIndex(row => row.id === zero && row.object !== null);
  const before = rows.filter((row, i) => i < index && row.area !== null).length;
  const after = rows.filter((row, i) => i > index && row.area !== null).length;
  return <section className="temporal-event" aria-label={`Track ${trackNumber} area`}>
    <label>
      <span>Time zero for track {trackNumber}</span>
      <select ref={picker} value={zero} disabled={busy} onChange={e => setZero(e.target.value)}>
        <option value="">Choose a frame to compare area…</option>
        {rows.map(row => row.object !== null && row.sourceT !== null &&
          <option key={row.id} value={row.id}>Frame {row.frame}, T {row.sourceT + 1}, {elapsedSeconds(row.elapsed)} s</option>)}
      </select>
    </label>
    {index >= 0 && <>
      <div className="research-actions">
        <span role="status">{before}<span className="sr-only"> area {before === 1 ? "measurement" : "measurements"}</span> before, {after} after</span>
        <button type="button" disabled={busy} onClick={() => { setZero(""); picker.current?.focus(); }}>Clear time zero</button>
      </div>
      <EventTable key={zero} rows={rows} index={index} unit={displayMeasurementUnit(unit)}
        busy={busy} onOpenFrame={onOpenFrame} />
    </>}
  </section>;
}

function reading(number: number, signed = false) {
  return <data value={number} title={String(number)}>
    {signed && <span className="sr-only">{number < 0 ? "Before " : "After "}</span>}
    {signed && number > 0 ? "+" : ""}{Number(number.toPrecision(9))}
  </data>;
}

function EventTable({ rows, index, unit, busy, onOpenFrame }: Navigation & {
  rows: EventFrame[]; index: number; unit: string;
}) {
  const [page, setPage] = useState(Math.floor(index / pageSize));
  const region = useRef<HTMLDivElement>(null);
  const event = useRef<HTMLTableRowElement>(null);
  // Center the chosen frame inside the table without moving focus or the inspector.
  useLayoutEffect(() => {
    const viewport = region.current;
    const row = event.current;
    if (viewport && row) viewport.scrollTop = row.offsetTop - (viewport.clientHeight - row.offsetHeight) / 2;
  }, [page]);
  return <>
    <div key={page} ref={region} className="research-result-table" tabIndex={0} role="region" aria-label="Event frame values">
      <table aria-label="Measured area by event time">
        <thead><tr>
          <th scope="col">Frame</th>
          <th scope="col" data-align="numeric">Elapsed (s)</th>
          <th scope="col" data-align="numeric">From event (s)</th>
          <th scope="col" data-align="numeric">Area ({unit})</th>
        </tr></thead>
        <tbody>{rows.slice(page * pageSize, (page + 1) * pageSize).map(row => {
          const offset = row.elapsed - rows[index].elapsed;
          const current = row === rows[index];
          return <tr key={row.id} ref={current ? event : null} className={current ? "selected" : undefined}>
            <td>{row.sourceT === null ? `Frame ${row.frame}` : <>
              <button type="button" disabled={busy} onClick={() => onOpenFrame(row.id)}
                title={row.object ? `Object ${row.object}` : undefined}
                aria-label={`Open frame ${row.frame}, T ${row.sourceT + 1}${row.object ? ", object " + row.object : ""}`}>
                {row.frame}
              </button>
              <small>T {row.sourceT + 1}</small>
            </>}</td>
            <td data-align="numeric"><data value={row.elapsed} title={String(row.elapsed)}>{elapsedSeconds(row.elapsed)}</data></td>
            <td data-align="numeric">{current ? <strong>0 (event)</strong> : reading(offset, true)}</td>
            <td data-align="numeric">{row.area !== null && reading(row.area)}
              {row.notes.map((note, i) => <small key={i}>{note}</small>)}
            </td>
          </tr>;
        })}</tbody>
      </table>
    </div>
    <ResultPager label="Event frames" total={rows.length} page={page} size={pageSize} onChange={setPage} />
  </>;
}
