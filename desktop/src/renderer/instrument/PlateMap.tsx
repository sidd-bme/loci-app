import { useState, type KeyboardEvent } from "react";
import type { GroupId, InstrumentPlate, InstrumentView, Reading } from "../../shared/instrument";
import { roleCode } from "./PlateAssay";
import { measured, plateColor, wellLabel } from "./plate";

type Props = {
  plate: InstrumentPlate; rows: Reading[]; frame: number; view: InstrumentView;
  editing?: GroupId; assignment?: number[];
  onPick(index: number, compare: boolean): void;
};

function numbers([lo, hi]: [number, number]) {
  if (lo === hi) return [String(lo) + " (constant)"];
  const short = [lo, hi].map(n => String(Number(n.toPrecision(5))));
  return short[0] === short[1] ? [String(lo), String(hi)] : short;
}

export function PlateMap({ plate, rows, frame, view, editing, assignment, onPick }: Props) {
  const [hover, setHover] = useState<number | null>(null);
  const [focus, setFocus] = useState<number | null>(null);
  const { columns, limits } = plate;
  const values = plate.grid![frame]!;
  const members = new Map<number, { group: string; omitted: boolean }>();
  if (editing && view.groups) for (const [group, { wells, omit }] of Object.entries(view.groups)) {
    const omitted = new Set(omit);
    for (const i of wells) members.set(i, { group, omitted: omitted.has(i) });
  }
  const assigned = new Map(assignment ? view.assay?.wells.map(w => [w.index, w]) : []);
  function name(i: number) {
    const entry = members.get(i);
    const w = assigned.get(i);
    return wellLabel(rows[i]) + ", " + measured(values[i])
      + (w ? ", " + w.role + " " + w.name + (w.level ? " " + w.level : "") + (w.omit ? ", excluded" : "") : "")
      + (entry ? ", Group " + entry.group + (entry.omitted ? ", left out" : "") : "");
  }
  const selected = hover ?? focus ?? view.reading;
  const labels = limits && numbers(limits);
  const step = (event: KeyboardEvent<HTMLButtonElement>, i: number) => {
    const col = i % columns;
    let next = i;
    switch (event.key) {
      case "ArrowLeft": if (col) next--; break;
      case "ArrowRight": if (col < columns - 1) next++; break;
      case "ArrowDown": next += columns; break;
      case "ArrowUp": next -= columns; break;
      case "Home": next = event.ctrlKey ? 0 : i - col; break;
      case "End": next = event.ctrlKey ? values.length - 1 : i - col + columns - 1; break;
      default: return;
    }
    event.preventDefault();
    if (next === i || next < 0 || next >= values.length) return;
    event.currentTarget.closest('[role="grid"]')?.querySelector<HTMLButtonElement>('[data-slot="' + next + '"]')?.focus();
  };
  return <div className="plate-map" data-columns={columns}>
    <div role="grid" aria-label={values.length + "-well plate"} aria-describedby="well-keys"
      onMouseLeave={() => setHover(null)} onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocus(null);
      }}>
      <div role="row" className="plate-columns">
        <span role="columnheader" aria-label="Row"/>
        {Array.from({ length: columns }, (_, c) => <span role="columnheader" key={c}>{c + 1}</span>)}
      </div>
      {Array.from({ length: plate.rows }, (_, r) =>
        <div role="row" key={r}>
          <span role="rowheader">{String.fromCharCode(65 + r)}</span>
          {values.slice(r * columns, (r + 1) * columns).map((v, c) => {
            const i = r * columns + c;
            const entry = members.get(i);
            const w = assigned.get(i);
            const role = assignment ? assignment.includes(i) ? "current" : undefined : editing ? undefined : i === view.reading ? "current" : i === view.compare ? "compare" : undefined;
            const state = v === null ? "missing" : v === "overflow" ? "overflow" : "value";
            const color = typeof v === "number" && limits ? plateColor(v, limits) : undefined;
            return <div key={i} role="gridcell" aria-selected={editing ? !!entry : !!role}>
              <button type="button" data-slot={i} data-kind={role} data-state={state}
                data-group={entry?.group} data-assigned={w?.role} data-omitted={entry?.omitted || w?.omit || undefined}
                aria-pressed={editing ? entry?.group === editing : undefined}
                aria-label={name(i) + (role === "compare" ? ", comparison" : "")}
                aria-current={i === view.reading || undefined} tabIndex={i === view.reading ? 0 : -1}
                onMouseEnter={() => setHover(i)} onFocus={() => { setHover(null); setFocus(i); }}
                onClick={e => onPick(i, e.shiftKey)} onKeyDown={e => step(e, i)}>
                <span style={{ backgroundColor: color }}/>
                {w && <b aria-hidden="true">{roleCode(w.role)}</b>}
                {entry && <b aria-hidden="true">{entry.group}</b>}
              </button>
            </div>;
          })}
        </div>
      )}
    </div>
    <div className="plate-scale">
      <span className="well-hover" title={name(selected)}>{name(selected)}</span>
      {labels ? <span className="well-range" title={plate.signals ? "Measured range in this signal" : "Measured range across the run"}>
        {plate.signals && <span>Signal range</span>}
        {labels[0]}{labels[1] && <><i/>{labels[1]}</>}
      </span> : <span>No numeric values</span>}
      {values.includes(null) && <span className="well-key" data-state="missing"><i/>Missing</span>}
      {values.includes("overflow") && <span className="well-key" data-state="overflow"><i/>Overflow</span>}
    </div>
    <span hidden id="well-keys">{assignment ? "Use Return to select a well and Shift with Return to extend a block." : editing ? "Use arrows to move, Return to add or remove from Group " +
      editing + " and Shift with Return to extend a block." : "Use arrows to move, Return to select and Shift with Return to compare."}</span>
  </div>;
}
