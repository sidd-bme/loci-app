import { useState } from "react";
import { ArrowDown, ArrowUp } from "lucide-react";
import type { InstrumentPage, InstrumentView, PlateInterval, Reading } from "../../shared/instrument";
import { NumericCell } from "./Measurements";
import { atWell, cellText } from "./plate";
import "./plate-interval.css";

const metrics = [["change", "Change"], ["time_mean", "Time mean"], ["area_signal_s", "Area (× s)"]] as const;

export function IntervalPanel({ page, busy, onRead, inspect, onTable }: {
  page: InstrumentPage; busy: boolean;
  onRead(view: InstrumentView): void; inspect(view: InstrumentView): void; onTable(value: boolean): void;
}) {
  const { view, current, comparison } = page;
  const { times, interval: results, complete_interval_suggestion: suggestion } = page.plate!;
  const { interval, ...without } = view;
  const [lo, hi] = interval ?? view.window ?? [0, times.length - 1];
  const rows = comparison ? [current, comparison] : [current];
  const wells = comparison ? [view.reading, view.compare!] : [view.reading];
  function choose(start: number, end: number) {
    onRead({ ...view, interval: [start, end] });
  }
  function visit(i: number, frame: number) {
    const outside = view.window && (frame < view.window[0] || frame > view.window[1]);
    inspect({ ...atWell(view, wells[i]), cursor: frame, window: outside ? null : view.window });
  }
  const uneven = times.slice(lo + 1, hi + 1).some((t, i) => t - times[lo + i] !== times[lo + 1] - times[lo]);
  const zoom = view.window;
  const suggestedBounds = suggestion?.suggested_interval ?? null;
  const usingSuggested = Boolean(
    suggestedBounds && interval && interval[0] === suggestedBounds[0] && interval[1] === suggestedBounds[1],
  );
  const triggerText = suggestion?.trigger_wells.map((t) => `${t.well} (${t.state})`).join(", ") ?? "";
  return <div className="plate-interval">
    <div className="interval-bounds">
      <label>From<select aria-label="Interval start" value={lo} disabled={busy}
        onChange={e => choose(Number(e.target.value), hi)}>
        {times.slice(0, hi).map((t, i) => <option key={i} value={i}>{t} s</option>)}
      </select></label>
      <label>To<select aria-label="Interval end" value={hi} disabled={busy}
        onChange={e => choose(lo, Number(e.target.value))}>
        {times.slice(lo + 1).map((t, i) => <option key={t} value={lo + 1 + i}>{t} s</option>)}
      </select></label>
    </div>
    {suggestion && suggestion.status === "suggested" && suggestedBounds && (
      <div className="interval-suggestion" role="region" aria-label="Complete interval suggestion">
        {!usingSuggested && (
          <button
            type="button"
            className="interval-use-complete"
            disabled={busy}
            onClick={() => choose(suggestedBounds[0], suggestedBounds[1])}
          >
            Use common complete interval ({suggestion.suggested_start_s}–{suggestion.suggested_end_s} s)
          </button>
        )}
        <p>
          {usingSuggested ? "Using" : "Common complete prefix across"} all {suggestion.well_count} {suggestion.scope ?? "selected wells"}: {suggestion.retained_rounds} of {suggestion.original_rounds} rounds ({suggestion.truncated_rounds} later {suggestion.truncated_rounds === 1 ? "round" : "rounds"} truncated starting at {suggestion.first_incomplete_s} s due to {triggerText}).
        </p>
        <p>{suggestion.caveat}</p>
      </div>
    )}
    {suggestion && suggestion.status === "no-valid-interval" && (
      <div className="interval-suggestion" role="status">
        <p>
          No common complete kinetic interval before the first incomplete reading across all {suggestion.well_count} {suggestion.scope ?? "selected wells"} ({triggerText} at {suggestion.first_incomplete_s} s).
        </p>
        <p>{suggestion.caveat}</p>
      </div>
    )}
    {!interval || !results ? <>
      <button type="button" className="interval-measure" disabled={busy} onClick={() => choose(lo, hi)}>
        {zoom ? "Measure visible times" : "Measure full run"}
      </button>
      <p>Choose two recorded times to measure every well. Zooming won’t change the interval.</p>
    </> : <>
      <div className="interval-meta">
        <span>{hi - lo + 1} rounds in {times[hi] - times[lo]} s</span>
        <button type="button" disabled={busy} aria-label="Clear interval" onClick={() => { onTable(false); onRead(without); }}>Clear</button>
      </div>
      {zoom && (zoom[0] !== lo || zoom[1] !== hi) && <button type="button" className="interval-use-zoom"
        disabled={busy} onClick={() => choose(zoom[0], zoom[1])}>Measure {times[zoom[0]]}–{times[zoom[1]]} s</button>}
      <table aria-label="Interval measurements">
        <thead><tr><th scope="col">Well</th>{rows.map(w => <th scope="col" key={w.sample}>
          {w.sample}{w.well_id && <small>{w.well_id}</small>}
        </th>)}</tr></thead>
        <tbody>
          {[lo, hi].map(frame => <tr key={frame}><th scope="row">{times[frame]} s</th>
            {rows.map((w, i) => {
              const cell = w.cells![frame];
              return <td key={w.sample}><button type="button" disabled={busy} onClick={() => visit(i, frame)}
                title={"Line " + cell.row + ", column " + cell.column}
                aria-label={"Inspect " + w.sample + " at " + times[frame] + " s, " + cellText(cell)}>
                {cellText(cell)}
              </button></td>;
            })}
          </tr>)}
          {metrics.map(([key, label]) => <tr key={key}><th scope="row">{label}</th>
            {wells.map(index => <NumericCell key={index} value={results[index][key]}/>)}
          </tr>)}
        </tbody>
      </table>
      {rows.map((w, i) => {
        const { missing, overflow } = results[wells[i]];
        if (!missing && !overflow) return null;
        const first = w.cells!.findIndex((c, t) => t >= lo && t <= hi && c.state !== "value");
        return <button type="button" className="interval-gap" key={w.sample} disabled={busy}
          onClick={() => visit(i, first)}>
          {w.sample} at {times[first]} s ({[missing && missing + " missing", overflow && overflow + " overflow"].filter(Boolean).join(", ")})
        </button>;
      })}
      <details>
        <summary>How it’s calculated</summary>
        <p>Change is the last reading minus the first. Area joins recorded points with straight lines and uses signal × seconds. Time mean is area divided by duration.</p>
        <p>Each well uses its own readings, including wells left out of groups. Zooming leaves the interval unchanged.</p>
      </details>
      {uneven && <p>Intervals vary. Each segment uses its recorded duration.</p>}
      {wells.some(i => results[i].missing || results[i].overflow) &&
        <p>Area and time mean need every reading. Change needs both ends.</p>}
    </>}
  </div>;
}

type SortBy = "well" | typeof metrics[number][0];

export function IntervalTable({ rows, results, view, onSelect, busy }: {
  rows: Reading[]; results: PlateInterval[]; view: InstrumentView; busy: boolean;
  onSelect(index: number, compare: boolean): void;
}) {
  const [sort, setSort] = useState<{ key: SortBy; descending: boolean }>({ key: "well", descending: false });
  const { key, descending } = sort;
  const order = results.map((_, i) => i).sort((a, b) => {
    const x = key === "well" ? a : results[a][key], y = key === "well" ? b : results[b][key];
    if (x === y) return a - b;
    if (x === null || y === null) return x === null ? 1 : -1;
    return descending ? y - x : x - y;
  });
  function heading(field: SortBy, label: string) {
    const active = field === key;
    return <th key={field} scope="col" aria-sort={active ? descending ? "descending" : "ascending" : undefined}>
      <button type="button" aria-label={"Sort by " + label} onClick={() => setSort({
        key: field, descending: active ? !descending : field !== "well",
      })}>{label}{active && (descending ? <ArrowDown/> : <ArrowUp/>)}</button>
    </th>;
  }
  return <div className="trace-table interval-table">
    <p>{results[0].start_s}–{results[0].end_s} s. Select a well to inspect. Shift-click to compare.</p>
    <div className="data-table-frame">
      <table aria-label="All wells in interval">
        <thead><tr>{heading("well", "Well")}{metrics.map(([field, label]) => heading(field, label))}</tr></thead>
        <tbody>{order.map(i => {
          const row = results[i];
          return <tr key={row.well} aria-current={view.reading === i} data-compare={view.compare === i || undefined}
            onClick={e => { if (!busy) onSelect(i, e.shiftKey); }}>
            <th scope="row"><button type="button" disabled={busy} aria-label={"Inspect " + row.well}>
              {row.well} <span>{rows[i].well_id}</span>
              {row.missing + row.overflow > 0 && <small>Incomplete</small>}
            </button></th>
            {metrics.map(([field]) => <NumericCell key={field} value={row[field]}/>)}
          </tr>;
        })}</tbody>
      </table>
    </div>
  </div>;
}
