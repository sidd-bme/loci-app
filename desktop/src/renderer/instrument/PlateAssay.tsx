import { useState } from "react";
import { address, type InstrumentPlate, type InstrumentView } from "../../shared/instrument";
import { assayRoles, assayUnits, checkAssay, type Assay, type AssayResult, type AssayWell } from "../../shared/plate-assay";
import { atWell } from "./plate";
import { block, pastedAssignments } from "./assay";
import { compactReading, NumericCell } from "./Measurements";
import "./plate-assay.css";

const number = (x: number | null) => x === null ? "—" : String(Number(x.toPrecision(6)));
const codes = { specimen: "P", standard: "S", control: "C", blank: "B" };
export const roleCode = (role: AssayWell["role"]) => codes[role];

export function useAssay(view: InstrumentView, plate: InstrumentPlate, busy: boolean, onRead: (v: InstrumentView) => void) {
  const [range, setRange] = useState<{ start: number; end: number }>();
  const { reading, assay } = view;
  const { columns } = plate, count = columns * plate.rows;
  const end = range?.start === reading ? range.end : reading;
  const selection = block(reading, end, columns);
  const config: Assay = assay ?? { version: 1, unit: "layout units", signal: view.signal ?? 1,
    weighting: "well", background: "none", wells: [] };
  function update(fields: Partial<Assay>) {
    if (busy) return;
    const next = { ...config, ...fields };
    if (!next.wells.length) {
      const cleared = { ...view };
      delete cleared.assay;
      onRead(cleared);
    } else {
      checkAssay(next, view.signal ?? 1, count);
      onRead({ ...view, assay: next });
    }
  }
  return {
    config, selection, columns, count, reading, busy, result: plate.assay,
    label: address(reading, columns) + (reading === end ? "" : "–" + address(end, columns)),
    pick(i: number, extend = false) {
      if (busy) return;
      setRange(extend ? { start: reading, end: i } : undefined);
      if (!extend) onRead(atWell(view, i));
    },
    update,
    assign(rows: AssayWell[]) {
      const keep = config.wells.filter(w => !selection.includes(w.index));
      update({ wells: [...keep, ...rows].sort((a,b) => a.index - b.index) });
      setRange(undefined);
    },
    toggle(i: number) { update({ wells: config.wells.map(w => w.index === i ? { ...w, omit: !w.omit } : w) }); },
  };
}
type Editor = ReturnType<typeof useAssay>;

function Assignment({ editor }: { editor: Editor }) {
  const { columns, selection, config, busy, reading } = editor;
  const current = config.wells.find(w => w.index === reading);
  const [role, setRole] = useState<AssayWell["role"]>(current?.role ?? "specimen");
  const [name, setName] = useState(current?.name ?? "");
  const [level, setLevel] = useState(current?.level ?? "");
  const [problem, setProblem] = useState("");
  const [paste, setPaste] = useState(false);
  const [text, setText] = useState("");
  const known = role === "standard" || role === "control";
  const existing = config.wells.filter(w => selection.includes(w.index));
  const selectedCols = [...new Set(selection.map(i => i % columns))];
  function apply() {
    setProblem("");
    try {
      if (paste) {
        editor.update({ wells: pastedAssignments(text, columns, editor.count) });
        setText(""); setPaste(false);
        return;
      }
      const levels = level.trim().split(/[\s,]+/);
      if (known && levels.length !== 1 && levels.length !== selectedCols.length)
        throw new Error("Use one level or a value per column, left to right.");
      editor.assign(selection.map(index => ({
        index, name, role, level: known ? levels[levels.length === 1 ? 0 : selectedCols.indexOf(index % columns)] : null,
        omit: existing.find(w => w.index === index)?.omit ?? false,
      })));
    } catch (error) {
      setProblem(error instanceof Error ? error.message : "Check the layout.");
    }
  }
  return <form className="assay-form" onSubmit={e => { e.preventDefault(); apply(); }}>
    <div className="assay-row"><h3>{paste ? "Layout" : editor.label + " · " + selection.length + (selection.length > 1 ? " wells" : " well")}</h3>
      <button type="button" disabled={busy} onClick={() => { setProblem(""); setPaste(!paste); }}>{paste ? "Select wells" : "Paste layout"}</button></div>
    {paste ? <>
      <p>Paste five columns with commas or tabs. Use well, role, name, level and omit (0 or 1). Leave level empty for blanks and specimens.</p>
      <textarea aria-label="Layout rows" rows={6} value={text} disabled={busy} spellCheck={false}
        placeholder={"well,role,name,level,omit\nA1,standard,Cal,10,0\nA2,blank,Buffer,,0"} onChange={e => setText(e.target.value)}/>
      <p>Replaces every assignment on this plate.</p>
    </> : <>
      <label>Role<select value={role} disabled={busy} onChange={e => setRole(e.target.value as AssayWell["role"])}>
        {assayRoles.map(r => <option key={r} value={r}>{r[0].toUpperCase() + r.slice(1)}</option>)}
      </select></label>
      <label>{role === "specimen" ? "Specimen code" : "Name or code"}<input value={name} disabled={busy} autoComplete="off"
        onChange={e => setName(e.target.value)} onKeyDown={e => { if (e.key === "Escape") setName(current?.name ?? ""); }}/></label>
      {known && <label>Known level ({config.unit})<input value={level} disabled={busy}
        onChange={e => setLevel(e.target.value)} onKeyDown={e => { if (e.key === "Escape") setLevel(current?.level ?? ""); }}/></label>}
      {known && selectedCols.length > 1 && <p>One value or {selectedCols.length} levels from left to right, separated by spaces.</p>}
      {role === "standard" && <p>Use a single calibrant in its increasing linear range. All standards share this fit.</p>}
      {role === "control" && <p>Controls check the fit and stay out of the regression.</p>}
      {role === "specimen" && <p>Equal codes group wells. Use the same code in your image records to compare manually.</p>}
    </>}
    <div className="assay-row">
      <button className="instrument-action" type="submit" disabled={busy}>
        {paste ? (config.wells.length ? "Replace layout" : "Apply layout") : existing.length ? "Update assignment" : "Assign wells"}</button>
      {!paste && !!existing.length && <button type="button" disabled={busy} onClick={() => editor.assign([])}>Unassign</button>}
    </div>
    {problem && <p role="alert">{problem}</p>}
    <p>Only applied codes enter the study and ZIP. Use non-identifying codes.</p>
  </form>;
}

export function AssayPanel({ editor, results, show, findImages }: {
  editor: Editor; results: boolean; show(value: boolean): void; findImages?(): void;
}) {
  const { result, config, reading, busy, update } = editor;
  const row = result?.rows.find(r => r.index === reading);
  return <div className="plate-assay">
    {result && <>
      <div className="assay-row">
        <strong>{config.wells.length} assigned</strong>
        <button type="button" onClick={() => show(!results)}>{results ? "Edit layout" : "Review results"}</button>
      </div>
      {result.problem && <p className="assay-warning" role="status">{result.problem}</p>}
      {row?.role === "specimen" && (results || editor.selection.length === 1) && (
        findImages ? <button type="button" disabled={busy} onClick={findImages}>
          Find images in study · {row.well} ({row.name})
        </button> : <p>Save this assay to look up images for {row.well} ({row.name}).</p>
      )}
    </>}
    {!results && <Assignment key={JSON.stringify([reading, row?.role, row?.name, row?.level])} editor={editor}/>}
    {result && <>
      <div className="assay-form">
        <label>Level unit<select disabled={busy} value={config.unit} onChange={e => update({ unit: e.target.value as Assay["unit"] })}>
          {assayUnits.map(unit => <option key={unit}>{unit}</option>)}</select></label>
        <label>Background<select disabled={busy} value={config.background} onChange={e => update({ background: e.target.value as Assay["background"] })}>
          <option value="none">Use original readings</option><option value="mean">Subtract blank mean</option>
        </select></label>
        <p>{result.blanks} kept blanks · mean {number(result.blank_mean)}, SD {number(result.blank_sd)}</p>
        <label>Linear fit<select disabled={busy} value={config.weighting} onChange={e => update({ weighting: e.target.value as Assay["weighting"] })}>
          <option value="well">Equal weight per well</option><option value="level">Equal weight per level</option>
        </select></label>
        <p>Use one calibrant and a common blank. The intercept is free. Subtracting a common blank shifts it without changing estimates.</p>
      </div>
      {results && row && <div className="assay-readout">
        <h3>{row.well} · {row.name}</h3>
        <p>{row.role} · {row.status}</p>
        <p>Printed {row.raw || row.state} on line {row.source_line}, column {row.source_column}</p>
        {row.time_ms !== null && <p>Recorded at {row.time_ms} ms</p>}
        {row.estimate !== null && <p>Estimate {row.estimate} {config.unit}</p>}
        {row.residual !== null && <p>Residual {row.residual}</p>}
        <button type="button" onClick={() => show(false)}>Locate {row.well}</button>
      </div>}
      {result.fit && <div className="assay-fit">
        <h3>{result.standards} standards · {result.levels} levels</h3>
        <p>{number(result.fit.low)} to {number(result.fit.high)} {config.unit}</p>
        <table aria-label="Fit comparison"><thead><tr><th>Fit</th><th>Per {config.weighting}</th>
          <th>Per {config.weighting === "well" ? "level" : "well"}</th></tr></thead>
          <tbody>{(["slope", "intercept", "rmse"] as const).map(key => <tr key={key}>
            <th>{key === "rmse" ? "RMSE" : key === "slope" ? "Slope" : "Intercept"}</th>
            <NumericCell value={result.fit![key]}/><NumericCell value={result.alternate![key]}/>
          </tr>)}</tbody></table>
        <p>RMSE uses individual standard wells. Check residuals and controls before using estimates.</p>
      </div>}
      {result.all && <p>With all assignments included, {result.all.fit ? "slope " + number(result.all.fit.slope) +
        ", RMSE " + number(result.all.fit.rmse) : "no fit. " + result.all.problem}</p>}
      <p>Unit changes relabel levels without conversion. The standard span is not a quantification limit.</p>
    </>}
  </div>;
}

function Calibration({ result, config, pick, reading }: { result: AssayResult; config: Assay; pick(i: number): void; reading: number }) {
  const fit = result.fit!;
  const points = result.rows.filter(r => r.role === "standard" && !r.omit);
  const low = Math.min(fit.low_response, ...points.map(r => r.response!));
  const high = Math.max(fit.high_response, ...points.map(r => r.response!));
  const residual = Math.max(...points.map(r => Math.abs(r.residual!)));
  const x = (level: number) => 114 + 510 * (level - fit.low) / (fit.high - fit.low);
  const y = (value: number) => 149 - 121 * (value - low) / (high - low);
  const label = (n: number) => compactReading(Number(n.toPrecision(4)));
  return <div className="assay-curve">
    <svg viewBox="0 0 682 292" role="img" aria-label="Linear calibration and residuals for retained standards. Select a well in the table for exact values.">
      <text x="8" y="14">{config.background === "mean" ? "Signal minus blank mean" : "Recorded signal"} (unit unspecified)</text>
      <text x="8" y="173">Residual</text>
      {[0, .25, .5, .75, 1].map(t => <g key={t}>
        <line x1="114" x2="624" y1={149 - 121 * t} y2={149 - 121 * t}/>
        <text x="104" y={153 - 121 * t} textAnchor="end">{label(low + (high - low) * t)}</text>
        <text x={114 + 510 * t} y="263" textAnchor="middle">{label(fit.low + (fit.high - fit.low) * t)}</text>
      </g>)}
      <line x1="114" x2="624" y1="210" y2="210"/>
      <text x="104" y="214" textAnchor="end">0</text>
      {!!residual && <><text x="104" y="184" textAnchor="end">{label(residual)}</text>
        <text x="104" y="244" textAnchor="end">{label(-residual)}</text></>}
      <text x="369" y="286" textAnchor="middle">Assigned level ({config.unit})</text>
      <line className="assay-line" x1="114" x2="624" y1={y(fit.low_response)} y2={y(fit.high_response)}/>
      {points.map(r => <g key={r.well} data-current={r.index === reading || undefined}
        onClick={() => pick(r.index)} className="assay-point">
        <title>{r.well} · {r.response} · residual {r.residual}</title>
        <circle cx={x(Number(r.level))} cy={y(r.response!)} r="4"/>
        <circle cx={x(Number(r.level))} cy={210 - (residual ? 30 * r.residual! / residual : 0)} r="4"/>
      </g>)}
    </svg>
  </div>;
}

export function AssayResults({ editor }: { editor: Editor }) {
  const { result, config, pick, reading, toggle, busy } = editor;
  const [filter, setFilter] = useState("all");
  if (!result) return null;
  const rows = result.rows.filter(r => filter === "all" || r.role === filter ||
    (filter === "issues" && !["in range", "blank"].includes(r.status)));
  return <>
    {result.fit && <Calibration result={result} config={config} reading={reading} pick={pick}/>}
    {!!result.specimens.length && <details className="assay-specimens" open={!result.fit}>
      <summary>Specimen means and well SD ({result.specimens.length})</summary>
      <p>Requires complete retained wells. Wells do not establish independent replicates.</p>
      <div className="data-table-frame"><table aria-label="Specimen comparison">
        <thead><tr><th>Code</th><th>Wells</th><th>Kept</th><th>In range</th><th>Response mean</th><th>SD</th>
          <th>Mean ({config.unit})</th><th>SD</th></tr></thead>
        <tbody>{result.specimens.map(s => <tr key={s.name}>
          <th>{s.name}</th><td>{s.wells.join(", ")}</td><td>{s.kept}</td><td>{s.in_range}</td>
          <NumericCell value={s.mean_response}/><NumericCell value={s.sd_response}/>
          <NumericCell value={s.mean}/><NumericCell value={s.sample_sd}/>
        </tr>)}</tbody>
      </table></div>
    </details>}
    <div className="assay-row">
      <select aria-label="Filter assigned wells" value={filter} onChange={e => setFilter(e.target.value)}>
        <option value="all">All assignments</option><option value="issues">Excluded or unavailable</option>
        {assayRoles.map(role => <option key={role} value={role}>{role[0].toUpperCase() + role.slice(1)}s</option>)}
      </select>
      <p>{rows.length} shown · {config.wells.filter(w => w.omit).length} excluded</p>
      <p>{result.rows.filter(r => r.role === "control" && !r.omit && r.status !== "in range").length} controls without estimates</p>
      <p>Estimates in {config.unit}</p>
    </div>
    <div className="data-table-frame assay-table" tabIndex={0} role="region" aria-label="Assay well results">
      <table aria-label="Calibration results">
        <thead><tr><th>Keep</th><th>Well</th><th>Code</th><th>Role</th><th>Level</th><th>Printed</th>
          <th>Response</th><th>Status</th><th>Estimate</th><th>Residual</th>
          <th>Prediction</th><th>Per {config.weighting === "well" ? "level" : "well"} estimate</th></tr></thead>
        <tbody>{rows.map(r => <tr key={r.index} aria-current={r.index === reading || undefined} onClick={() => pick(r.index)}>
          <td onClick={e => e.stopPropagation()}><label><input type="checkbox" aria-label={"Keep " + r.well} checked={!r.omit}
            disabled={busy} onChange={() => toggle(r.index)}/></label></td>
          <th><button type="button" disabled={busy} aria-label={"Inspect " + r.well}>{r.well}</button></th>
          <td>{r.name}</td><td>{r.role}</td><td>{r.level ?? "—"}</td><td>{r.raw || r.state}</td>
          <NumericCell value={r.response}/><td className={["in range","blank"].includes(r.status) ? "" : "assay-warning"}>{r.status}</td>
          <NumericCell value={r.estimate}/><NumericCell value={r.residual}/><NumericCell value={r.predicted}/><NumericCell value={r.alternative}/>
        </tr>)}</tbody>
      </table>
      {!rows.length && <p>No wells match this filter.</p>}
    </div>
  </>;
}
