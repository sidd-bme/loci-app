import { Plus, Trash2, X } from "lucide-react";
import {
  MAX_CYTOMETRY_VERTICES, validateCytometryRequest, type CytometryDocument,
  type CytometryGate, type CytometryPair, type CytometryRequest,
} from "../shared/cytometry";

type Fields = [string, string];
export interface GateDraft {
  id: string;
  parent: string;
  kind: CytometryGate["kind"];
  editing: boolean;
  rows: Fields[];
}

const fields = ([a, b]: CytometryPair): Fields => [String(a), String(b)];

export function gateDraft(request: CytometryRequest, kind: GateDraft["kind"], gate?: CytometryGate): GateDraft {
  if (gate) return { id: gate.id, parent: gate.parent, kind: gate.kind, editing: true,
    rows: (gate.kind === "polygon" ? gate.vertices : gate.bounds).map(fields) };
  let n = 1;
  while (request.gates.some(g => g.id === "g" + n)) n++;
  return { id: "g" + n, parent: request.population, kind, editing: false,
    rows: Array.from({ length: kind === "polygon" ? 3 : request.axes.length }, () => ["", ""]) };
}

export function drawRectangle(draft: GateDraft, bounds: CytometryPair[]): GateDraft {
  return { ...draft, rows: bounds.map(fields) };
}
export function drawVertex(draft: GateDraft, point: CytometryPair): GateDraft {
  const rows = [...draft.rows];
  const slot = rows.findIndex(row => row.every(v => !v.trim()));
  if (slot !== -1) rows[slot] = fields(point);
  else if (rows.length < MAX_CYTOMETRY_VERTICES) rows.push(fields(point));
  return { ...draft, rows };
}

function decimal(text: string) {
  const value = text.trim();
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(value)) return NaN;
  const number = Number(value);
  if (number === 0 && /[1-9]/.test(value.split(/e/i)[0])) return NaN;
  return number;
}

export function readDraft(request: CytometryRequest, draft: GateDraft) {
  const { id, kind, parent, rows, editing } = draft;
  const pairs = rows.map(([a, b]): CytometryPair => [decimal(a), decimal(b)]);
  const points = pairs.filter(p => p.every(Number.isFinite));
  if (points.length !== pairs.length) {
    const invalid = rows.flat().some(v => v.trim() && !Number.isFinite(decimal(v)));
    return { points, problem: invalid ? "Enter a finite number in each field." : "" };
  }
  const base = { id, parent, axes: request.axes };
  const gate: CytometryGate = kind === "polygon" ? { ...base, kind, vertices: pairs } : { ...base, kind, bounds: pairs };
  const gates = editing ? request.gates.map(g => g.id === id ? gate : g) : [...request.gates, gate];
  try {
    const ready = validateCytometryRequest({ ...request, gates, population: id });
    return { ready, points, gate, problem: "" };
  } catch (error) {
    return { points, problem: error instanceof Error ? error.message : "Check the gate coordinates." };
  }
}

export function CytometryGateEditor({ data, draft, parsed, disabled, change, cancel, submit }: {
  data: CytometryDocument; draft: GateDraft; parsed: ReturnType<typeof readDraft>; disabled: boolean;
  change: (draft: GateDraft) => void; cancel: () => void; submit: (request: CytometryRequest) => void;
}) {
  const { rows, editing, id, parent } = draft;
  const polygon = draft.kind === "polygon";
  const names = data.request.axes.map(a => data.channels.find(c => c.id === a.channel)!.name);
  const children = data.request.gates.some(g => g.parent === id);
  function replace(i: number, k: number, value: string) {
    const copy: Fields = [...rows[i]];
    copy[k] = value;
    change({ ...draft, rows: rows.with(i, copy) });
  }
  return <form className="cy-editor" aria-label="Gate coordinates" onSubmit={e => {
    e.preventDefault();
    if (!disabled && parsed.ready) submit(parsed.ready);
  }}>
    <h3>{editing ? "Edit" : "New gate"} {id} <small>in {parent === "all" ? "All events" : parent}</small></h3>
    <p>{polygon ? "Click vertices in order or enter their coordinates. Edges are included."
      : "Drag on the plot or enter limits. Minima are included and maxima excluded."}</p>
    {data.request.axes.some(a => a.transform === "logicle") && <p>Use plotted Logicle coordinates on transformed axes.</p>}
    {editing && children && <p>Saving recalculates all child populations.</p>}
    <div className="cy-fields" data-polygon={polygon}>
      <div aria-hidden><span/>{(polygon ? names : ["Minimum", "Maximum"]).map(name => <span key={name}>{name}</span>)}</div>
      {rows.map((row, i) => <div key={i}>
        <strong>{polygon ? i + 1 : i ? "Y" : "X"}</strong>
        {row.map((value, k) => <input key={k} type="text" inputMode="decimal" spellCheck={false} autoFocus={!i && !k}
          disabled={disabled} value={value} maxLength={48}
          aria-label={polygon ? `${k ? "Y" : "X"} ${i + 1}` : `${i ? "Y" : "X"} ${k ? "maximum" : "minimum"}`}
          onChange={e => replace(i, k, e.target.value)}/>)}
        {polygon && <button type="button" aria-label={`Remove vertex ${i + 1}`} disabled={disabled}
          onClick={() => change({ ...draft, rows: rows.length > 3 ? rows.filter((_, j) => i !== j) : rows.with(i, ["", ""]) })}>
          <X size={14} aria-hidden/></button>}
      </div>)}
    </div>
    {polygon && (rows.length < MAX_CYTOMETRY_VERTICES
      ? <button type="button" disabled={disabled} onClick={() => change({ ...draft, rows: [...rows, ["", ""]] })}>
        <Plus size={14} aria-hidden/>Add vertex</button>
      : <p>64 vertices maximum</p>)}
    {parsed.problem && <p className="cy-error" role="alert">{parsed.problem}</p>}
    <div className="cy-row cy-commit">
      <button className="cy-primary" type="submit" disabled={disabled || !parsed.ready}>{editing ? "Save gate" : "Add gate"}</button>
      <button type="button" disabled={disabled} onClick={cancel}>{editing ? "Cancel edit" : "Cancel gate"}</button>
    </div>
  </form>;
}

export function GateActions({ data, disabled, edit, remove }: {
  data: CytometryDocument; disabled: boolean; edit: (gate: CytometryGate) => void; remove: (gate: CytometryGate) => void;
}) {
  const { gates, population } = data.request;
  const gate = gates.find(g => g.id === population);
  if (!gate) return null;
  const children = gates.some(g => g.parent === population);
  const names = gate.axes.map(a => data.channels.find(c => c.id === a.channel)!.name + (a.transform === "logicle" ? " (Logicle)" : ""));
  return <div className="cy-gate-actions">
    <small>{gate.kind === "polygon" ? "Polygon" : gate.axes.length === 1 ? "Range" : "Rectangle"} on {names.join(" × ")}</small>
    <div className="cy-row">
      <button type="button" disabled={disabled} onClick={() => edit(gate)}>Edit gate</button>
      <button type="button" disabled={disabled || children} onClick={() => remove(gate)}>
        <Trash2 size={14} aria-hidden/>Remove gate</button>
    </div>
    {children && <small>Remove child gates first.</small>}
  </div>;
}
