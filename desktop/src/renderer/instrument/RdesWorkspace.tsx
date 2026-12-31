import { useState, type ReactNode } from "react";
import { ArrowRight, Grid3X3 } from "lucide-react";
import { traceRoles, type InstrumentPage, type InstrumentView, type ReadingDetail, type TraceCall, type TraceRole } from "../../shared/instrument";
import { RdesWells } from "./RdesWells";
import { FileEvidence } from "./Evidence";
import { MeasurementTable } from "./Measurements";
import { TracePlot } from "./TracePlot";
import { DifferenceRange, SelectedDifference } from "./TraceDifference";
import type { PointRange } from "./trace-view";
import "./rdes.css";

const titles = { amplification: "Amplification", melting: "Melting" };
const noPoints: ReadingDetail["points"] = [];

// A stale reaction index or a trace from the other table must not label this plot.
export function checkReactionPage(page: InstrumentPage) {
  const { view, rdes, readings, current, comparison } = page;
  if (!view.trace && !rdes && !page.members.amplification && !page.members.melting && !page.members.rdml) return page;
  const trace = view.trace, xml = rdes?.rdml;
  const companion = traceRoles.filter(role => page.members[role]);
  function matches(detail: ReadingDetail, index: number) {
    const row = readings?.[index], source = row?.reaction, item = detail.reaction;
    if (!source || !item || row.well_id !== detail.well_id || row.sample !== detail.sample ||
        source.row !== item.row || source.target !== item.target || source.dye !== item.dye ||
        source.state !== item.state || source.raw_call !== item.raw_call ||
        source.target_type !== item.target_type || source.sample_type !== item.sample_type) return false;
    if (xml) {
      const pos = (item.react_id ?? 0) - 1;
      if (item.row !== null || !Number.isInteger(pos) || pos < 0 || pos >= xml.rows * xml.columns ||
          row.well_id !== String.fromCharCode(65 + Math.floor(pos / xml.columns)) + (1 + pos % xml.columns) ||
          !Number.isInteger(item.data_index) || !(item.data_index! > 0) ||
          item.react_id !== source.react_id || item.data_index !== source.data_index ||
          typeof item.excluded !== "boolean" || source.excluded !== item.excluded ||
          !!item.rdes !== (xml.comparison === trace) || source.rdes?.row !== item.rdes?.row ||
          source.rdes?.state !== item.rdes?.state || source.rdes?.raw_call !== item.rdes?.raw_call ||
          source.rdes?.agreement !== item.rdes?.agreement) return false;
    } else if (!Number.isInteger(item.row) || item.excluded !== undefined || item.rdes) return false;
    return detail.points.length === rdes?.raw_axis.length &&
      detail.raw_values?.length === detail.points.length && detail.points.every(([x, y, col], i) =>
        col === i + (xml ? 1 : 8) && Number.isFinite(x) && Number(rdes.raw_axis[i]) === x &&
        (y === null ? detail.raw_values![i] === "" :
          Number.isFinite(y) && detail.raw_values![i] !== "" && Number(detail.raw_values![i]) === y));
  }
  if (!trace || !rdes || !rdes.raw_axis.length || !!xml !== !!page.members.rdml ||
      (xml ? companion.length > 1 || xml.comparison !== (companion[0] ?? null) : !page.members[trace]) ||
      rdes.axes[trace] !== rdes.raw_axis.length || !matches(current, view.reading) ||
      (view.compare === null ? comparison !== null : !comparison || !matches(comparison, view.compare)))
    throw new Error("Could not verify the reaction and trace. Reopen the run.");
  return page;
}

function Coordinate({ trace, axis, cursor, onPick }: {
  trace: TraceRole; axis: string[]; cursor: number | null; onPick(index: number): void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [invalid, setInvalid] = useState(false);
  const label = trace === "amplification" ? "Cycle" : "Temperature (°C)";
  const text = draft ?? (cursor === null ? "" : axis[cursor]);
  const decimal = (x: string) => x.includes(".") ? x.replace(/0+$/, "").replace(/\.$/, "") : x;
  return <form className="reaction-position" onSubmit={e => {
    e.preventDefault();
    const x = text.trim();
    const index = /^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/.test(x) ? axis.findIndex(v => decimal(v) === decimal(x)) : -1;
    setInvalid(index < 0);
    if (index >= 0) { setDraft(null); onPick(index); }
  }}>
    <label>{label}
      <input aria-invalid={invalid} value={text} maxLength={64} inputMode="decimal"
        placeholder={axis.length > 1 ? axis[0] + "–" + axis[axis.length - 1] : axis[0]}
        onChange={e => { setDraft(e.target.value); setInvalid(false); }}
        onKeyDown={e => { if (e.key === "Escape") { setDraft(null); setInvalid(false); } }}/>
    </label>
    <button type="submit" disabled={!text.trim()} aria-label="Go to recorded point" title="Go to recorded point"><ArrowRight/></button>
    {invalid && <span role="alert">No exact match. Check the table.</span>}
  </form>;
}

const sampleTypes: Record<string, string> = {
  unkn: "Unknown", ntc: "No template control", nac: "No amplification control", std: "Standard",
  ntp: "No target present", nrt: "Minus RT", pos: "Positive control", opt: "Optical calibrator",
};

function value(call: TraceCall, trace: TraceRole) {
  if (call.state === "failed") return "Calculation failed (" + call.raw_call + ")";
  if (call.state === "unavailable") return "Unavailable (" + call.raw_call + ")";
  if (call.state === "missing") return "Not reported";
  return trace === "amplification" ? call.raw_call : call.raw_call.split(";").map(t => t + " °C").join(", ");
}

const agreementText = {
  same: "Calls match", different: "Calls differ", both_missing: "Neither file reports a value",
  rdes_only: "Only RDES reports a call", rdml_only: "Only RDML reports a call",
};

/** Walk the original records in order without hiding any wells or changing the comparison. */
export function ReactionReview({ page, busy, onSelect }: {
  page: InstrumentPage; busy: boolean; onSelect(index: number): void;
}) {
  const rows = page.readings!;
  const excluded: number[] = [], differences: number[] = [];
  rows.forEach(({ reaction }, i) => {
    if (reaction!.excluded) excluded.push(i);
    const second = reaction!.rdes;
    if (second && second.agreement !== "same" && second.agreement !== "both_missing") differences.push(i);
  });
  const paired = page.rdes!.rdml!.comparison === page.view.trace;
  const missing = rows.every(row => row.reaction?.state === "missing");
  if (!excluded.length && !paired && !missing) return null;
  const next = (indices: number[], label: string, title: string) => {
    const index = indices.find(i => i > page.view.reading) ?? indices[0];
    return <button type="button" title={title} disabled={busy || index === page.view.reading}
      aria-label={title + ", " + indices.length} onClick={() => onSelect(index)}>{indices.length} {label}<ArrowRight/></button>;
  };
  return <div className="reaction-review" role="group" aria-label="Review RDML">
    {!paired && missing &&
      <span>No {page.view.trace === "melting" ? "Tm" : "Cq"} reported</span>}
    {paired && <span>{rows.length} matching {rows.length === 1 ? "trace" : "traces"}</span>}
    {paired && (differences.length
      ? next(differences, differences.length === 1 ? "call differs" : "calls differ", "Next difference")
      : <span>No call differences</span>)}
    {!!excluded.length && next(excluded, "excluded in RDML", "Next excluded reaction")}
  </div>;
}

function ReportedCalls({ page }: { page: InstrumentPage }) {
  const trace = page.view.trace!, name = trace === "amplification" ? "Cq" : "Tm";
  const paired = !!page.current.reaction!.rdes;
  const repeated = page.current.well_id === page.comparison?.well_id;
  return <table className="reaction-calls" aria-label={"Reported " + name}>
    <thead><tr><th scope="col">Well</th><th scope="col">RDML {name}</th>
      {paired && <th scope="col">RDES {name}</th>}</tr></thead>
    {[page.current, page.comparison].map((row, i) => {
      if (!row) return null;
      const r = row.reaction!;
      return <tbody key={i}>
        <tr>
          <th scope="row">{row.well_id}{repeated && <small>{r.target}</small>}</th>
          <td>{value(r, trace)}</td>
          {r.rdes && <td>{value(r.rdes, trace)}</td>}
        </tr>
        {(r.excluded || r.rdes) && <tr><td colSpan={paired ? 3 : 2}>
          {r.excluded && <span className="reaction-excluded">Excluded in RDML</span>}
          {r.rdes && <span>{agreementText[r.rdes.agreement]}</span>}
        </td></tr>}
      </tbody>;
    })}
  </table>;
}

function RdmlSource({ page }: { page: InstrumentPage }) {
  const info = page.rdes!, xml = info.rdml!, cursor = page.view.cursor;
  return <>
    <h2>RDML 1.3</h2>
    <p>{xml.rows} × {xml.columns} wells. Exclusion markers come from the original file.</p>
    {info.pairing ? <p>Recorded values, positions and labels match. Check both files for the run identity.</p>
      : xml.comparison && <p>The RDES comparison covers {xml.comparison} only.</p>}
    {[page.current, page.comparison].map((row, i) => {
      if (!row) return null;
      const r = row.reaction!;
      return <section className="reaction-location" key={i}>
        <h3>{row.well_id} {r.target}</h3>
        {r.excluded && <p className="reaction-excluded">Excluded in RDML</p>}
        <p>RDML ID {r.react_id}, target record {r.data_index}{cursor !== null && ", point " + row.points[cursor][2]}</p>
        {r.rdes && <p>RDES line {r.rdes.row}, column 7</p>}
      </section>;
    })}
    <FileEvidence run={page}/>
    <details><summary>RDML XML SHA-256</summary><code>{xml.xml_sha256}</code></details>
    <p>Fluorescence units unspecified. Loci shows the reported calls without fitting a curve.</p>
  </>;
}

function Details({ row, index, trace, sameLabelsAs }: {
  row: ReadingDetail; index: number; trace: TraceRole; sameLabelsAs?: ReadingDetail;
}) {
  const r = row.reaction!;
  const amp = trace === "amplification";
  const reported = value(r, trace);
  const same = sameLabelsAs && sameLabelsAs.sample === row.sample && sameLabelsAs.reaction?.target === r.target &&
    sameLabelsAs.reaction.dye === r.dye && sameLabelsAs.reaction.sample_type === r.sample_type &&
    sameLabelsAs.reaction.target_type === r.target_type;
  return <section className="reaction-details" aria-label={"Reaction " + (index + 1)}>
    <h2>{row.well_id} <span>Reaction {index + 1}</span></h2>
    {same ? <p className="same-labels">Same sample and target labels as {sameLabelsAs.well_id}</p> : <dl>
      <dt>Sample</dt><dd>{row.sample}</dd>
      <dt>Type</dt><dd title={r.sample_type}>{sampleTypes[r.sample_type]}</dd>
      <dt>Target</dt><dd title={r.target_type}>{r.target}{r.target_type === "ref" && " (reference)"}</dd>
      <dt>Dye</dt><dd>{r.dye}</dd>
    </dl>}
    {!r.react_id && <>
      <p className="reaction-result">Reported {amp ? "Cq" : "Tm"} <strong>{reported}</strong></p>
      <small>Line {r.row}, column 7</small>
    </>}
  </section>;
}

function Readout({ page, cursor }: { page: InstrumentPage; cursor: number }) {
  const coordinate = page.rdes!.raw_axis[cursor];
  return <div className="trace-readout reaction-reading" aria-live="polite">
    <h3>{page.view.trace === "amplification" ? "Cycle " + coordinate : coordinate + " °C"}</h3>
    {[page.current, page.comparison].map((row, i) => row &&
      <div key={i}>
        <span>{row.well_id}{page.current.well_id === page.comparison?.well_id ? " " + row.reaction!.target : ""}</span>
        <strong>{row.raw_values![cursor] || "Missing"}</strong>
        <small>{row.reaction!.react_id
          ? `RDML ID ${row.reaction!.react_id}, target record ${row.reaction!.data_index}, point ${row.points[cursor][2]}`
          : `Line ${row.reaction!.row}, column ${row.points[cursor][2]}`}</small>
      </div>)}
    <SelectedDifference page={page}/>
  </div>;
}

export function RdesWorkspace({ page, table, busy, onRead, onPick, onRange, children }: {
  page: InstrumentPage; table: boolean; busy: boolean; children: ReactNode;
  onRead(v: InstrumentView): void; onPick(i: number): void; onRange(range: PointRange | null): void;
}) {
  const [wells, setWells] = useState(false);
  const [source, setSource] = useState(false);
  const [jump, setJump] = useState(0);
  const { view, current, comparison } = page;
  const info = page.rdes!, trace = view.trace!, amp = trace === "amplification";
  const label = (r: ReadingDetail) => r.well_id + (r.reaction!.excluded ? " (excluded)  " : "  ") + r.reaction!.target;
  const key = [trace, view.reading, view.compare].join("-");
  function jumpToPoint(i: number) {
    onPick(i);
    if (table) setJump(n => n + 1);
  }
  return <>
    <section className="instrument-main reaction-plot" aria-label="Recorded fluorescence">
      <div className="reaction-header">
        {info.axes.amplification && info.axes.melting ? <div className="instrument-segment" role="group" aria-label="Trace">
          {traceRoles.map(role => <button key={role} type="button" disabled={busy} aria-pressed={trace === role}
            onClick={() => onRead({ ...view, trace: role, cursor: null, window: null })}>{titles[role]}</button>)}
        </div> : <h2>{titles[trace]}</h2>}
        {page.readings!.length > 1 && <button type="button" className="reaction-toggle" aria-expanded={wells}
          onClick={() => setWells(open => !open)}><Grid3X3/>Wells</button>}
        <Coordinate key={key + "/" + view.cursor} trace={trace} cursor={view.cursor} axis={info.raw_axis}
          onPick={jumpToPoint}/>
      </div>
      {children}
      {wells && <RdesWells page={page} busy={busy} onRead={onRead}/>}
      <div className="trace-heading">
        <h2>Fluorescence{page.trace_difference && <span>Units unspecified</span>}</h2>
        <div className="trace-legend">
          <span title={label(current)}>{label(current)}</span>
          {comparison && <span title={label(comparison)}>{label(comparison)}</span>}
        </div>
      </div>
      {table ? <MeasurementTable key={key + "/" + jump} page={page} onPick={onPick}/> :
        <TracePlot primary={current.points} other={comparison?.points ?? noPoints} axisLabel={amp ? "Cycle" : "Temperature (°C)"}
          difference={page}
          unit={amp ? "" : "°C"} cursor={view.cursor} range={view.window} onPick={onPick} onRange={onRange}
          axisText={i => amp ? "Cycle " + info.raw_axis[i] : info.raw_axis[i] + " °C"}
          pointText={(i, other) => (other ? comparison! : current).raw_values![i] || "Missing"}/>}
      {page.trace_difference ? <DifferenceRange page={page} busy={busy} onPick={jumpToPoint}/> :
        <p className="trace-guidance">{comparison && (comparison.reaction!.target !== current.reaction!.target ||
        comparison.reaction!.dye !== current.reaction!.dye)
        ? "Different targets or dyes. Overlay only."
        : table && info.rdml ? "Points follow the recorded order within each RDML trace."
        : table ? "Original values. Columns refer to the selected file." : "Click to inspect. Drag to zoom. Use arrow keys to step."}</p>}
    </section>
    <aside className="instrument-evidence" aria-label="Reaction details">
      <div className="instrument-segment" role="group" aria-label="Inspect">
        <button type="button" aria-pressed={!source} onClick={() => setSource(false)}>Reaction</button>
        <button type="button" aria-pressed={source} onClick={() => setSource(true)}>Source</button>
      </div>
      <div className="evidence-body" key={String(source)}>
        {source ? info.rdml ? <RdmlSource page={page}/> : <>
          <h2>RDES v1</h2>
          <p>Fluorescence as exported. Units unspecified. Loci does not calculate Cq or Tm.</p>
          {info.pairing && <p>{info.pairing}</p>}
          <FileEvidence run={page}/>
        </> : <>
          {view.cursor !== null && <Readout page={page} cursor={view.cursor}/>}
          {info.rdml && <ReportedCalls page={page}/>}
          <Details index={view.reading} row={current} trace={trace}/>
          {comparison && <Details index={view.compare!} row={comparison} trace={trace} sameLabelsAs={current}/>}
          {!info.rdml && info.pairing && <p className="reaction-pair">Matched by reaction labels. Check both files in Source.</p>}
        </>}
      </div>
    </aside>
  </>;
}
