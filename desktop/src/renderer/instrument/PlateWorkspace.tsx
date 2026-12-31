import { Slider } from "../Slider";
import { useEffect, useEffectEvent, useState } from "react";
import { ChevronLeft, ChevronRight, Pause, Play } from "lucide-react";
import { signalLabel } from "../../shared/instrument";
import type { InstrumentPage, InstrumentPlate, InstrumentView, Reading, ReadingDetail } from "../../shared/instrument";
import { FileEvidence } from "./Evidence";
import { PlateTable } from "./Measurements";
import { IntervalPanel, IntervalTable } from "./PlateInterval";
import { AssayPanel, AssayResults, useAssay } from "./PlateAssay";
import { PlateMap } from "./PlateMap";
import { SignalMenu, SignalReadings } from "./PlateSignals";
import { useWellGroups, WellGroupsPanel } from "./WellGroups";
import { atWell, cellText, channel, wellLabel } from "./plate";
import { TracePlot } from "./TracePlot";
import type { PointRange } from "./trace-view";
import type { TracePoint } from "./trace-samples";

const empty: TracePoint[] = [];

type PlateProps = {
  page: InstrumentPage; plate: InstrumentPlate; rows: Reading[]; busy: boolean;
  findImages?(): void;
  onRead(view: InstrumentView): void;
};

export function WellSelectors({ rows, page, busy, onRead }: Omit<PlateProps, "plate">) {
  const { view } = page;
  const codes = new Map(view.assay?.wells.map(w => [w.index, w.name]));
  const label = (row: Reading, i: number) => wellLabel(row) + (codes.has(i) ? " · " + codes.get(i) : "");
  return <div className="well-selectors">
    <label>Well<select aria-label="Select well" value={view.reading} disabled={busy}
      onChange={e => onRead(atWell(view, Number(e.target.value)))}>
      {rows.map((row, i) => <option key={i} value={i}>{label(row, i)}</option>)}
    </select></label>
    <label>Compare<select aria-label="Compare wells" value={view.compare ?? ""} disabled={busy}
      onChange={e => onRead({ ...view, compare: e.target.value === "" ? null : Number(e.target.value) })}>
      <option value="">{view.compare === null ? "Choose well…" : "Remove comparison"}</option>
      {rows.map((row, i) => i === view.reading ? null : <option key={i} value={i}>{label(row, i)}</option>)}
    </select></label>
  </div>;
}

function WellValues({ well, frame }: { well: ReadingDetail; frame: number }) {
  const cell = well.cells![frame];
  return <section className="well-values">
    <h2>{well.sample} <span>{well.well_id}</span></h2>
    <strong>{cellText(cell)}</strong>
    <p>Line {cell.row}, column {cell.column}</p>
    {cell.time_ms !== undefined && <p>Recorded at {cell.time_ms} ms in this signal</p>}
    {well.reported.length > 0 && <dl className="instrument-values">
      {well.reported.filter(f => f.name !== "Well ID").map(f => <div key={f.name}
        title={"Reported at line " + f.row + ", column " + f.column}>
        <dt>{f.name}</dt><dd>{f.value ?? "—"}</dd>
      </div>)}
    </dl>}
  </section>;
}

type Detail = "Assay" | "Well" | "Groups" | "Interval" | "Source";

function WellEvidence({ page, plate, rows, busy, onRead, frame, detail, change, editor, onTable, assay, table, findImages }: PlateProps & {
  onTable(value: boolean): void;
  assay: ReturnType<typeof useAssay>; table: boolean;
  frame: number; detail: Detail; change(value: Detail): void; editor: ReturnType<typeof useWellGroups>;
}) {
  const { current, comparison, view } = page;
  const matches = current.well_id ? rows.flatMap((row, i) =>
    row.well_id === current.well_id && i !== view.reading ? [i] : []) : [];
  const settings = plate.settings;
  const tabs: Detail[] = plate.times.length > 1 ? ["Well", "Interval", "Groups", "Source"] :
    plate.times.length ? ["Well", "Groups", "Source"] : ["Well", "Assay", "Groups", "Source"];
  return <aside className="instrument-evidence well-evidence" aria-label="Plate evidence">
    <div className="instrument-segment" role="group" aria-label="Inspect">
      {tabs.map(name => <button key={name} type="button"
        aria-pressed={name === detail} onClick={() => change(name)}>{name}</button>)}
    </div>
    <div className="evidence-body" key={detail}>
      {detail === "Assay" ? <AssayPanel editor={assay} results={table} show={onTable} findImages={findImages}/> : detail === "Interval" ? <IntervalPanel page={page} busy={busy} onRead={onRead}
        onTable={onTable} inspect={next => { change("Well"); onRead(next); }}/> :
        detail === "Groups" ? <WellGroupsPanel editor={editor} view={view} rows={rows} plate={plate} frame={frame}
        busy={busy} inspect={i => { change("Well"); onRead(atWell(view, i)); }} /> : detail === "Source" ? <>
        <h2>{settings.software}</h2>
        <p>{plate.rows} rows × {plate.columns} columns</p>
        {plate.signals && <p>{plate.signals.length} endpoint signals in file order. Each has a separate clock and colour scale.</p>}
        {plate.signals && <dl className="instrument-values">
          <div><dt>Signal</dt><dd>{view.signal} of {plate.signals.length}</dd></div>
          {settings.gain !== undefined && <>
            <div><dt>Manual gain</dt><dd>{settings.gain} (top)</dd></div>
            <div><dt>Excitation</dt><dd>{settings.excitation_nm} nm</dd></div>
            <div><dt>Emission</dt><dd>{settings.emission_nm} nm</dd></div>
            <div><dt>Bandwidths (Ex / Em)</dt><dd>{settings.excitation_bandwidth_nm} / {settings.emission_bandwidth_nm} nm</dd></div>
            <div><dt>Integration</dt><dd>{settings.integration_us} µs</dd></div>
            <div><dt>Lag</dt><dd>{settings.lag_us} µs</dd></div>
            <div><dt>Z position</dt><dd>{settings.z_position_um} µm</dd></div>
          </>}
          <div><dt>Flashes</dt><dd>{settings.flashes}</dd></div>
          <div><dt>Settle time</dt><dd>{settings.settle_ms} ms</dd></div>
        </dl>}
        {settings.declared_rows && <p>Declared {settings.declared_rows} × {settings.declared_columns}</p>}
        {settings.declared_reads && <p>Programmed for {settings.declared_reads} reads every {settings.declared_interval_seconds} s</p>}
        <p>Signal unit {plate.unit ?? "unspecified"}. Processing unspecified.</p>
        {plate.warnings.map(w => <p key={w}>{w}</p>)}
        <FileEvidence run={page}/>
      </> : <>
        <WellValues well={current} frame={frame}/>
        {matches.length === 1 && matches[0] !== view.compare &&
          <button type="button" className="well-pair" title="Matching Well ID" disabled={busy}
            onClick={() => onRead({ ...view, compare: matches[0] })}>
            Compare {rows[matches[0]].sample} (same ID)
          </button>}
        {matches.length > 1 && <label className="well-group">Same well ID
          <select aria-label="Compare matching ID" disabled={busy} value={matches.includes(view.compare ?? -1) ? view.compare! : ""}
            onChange={e => onRead({ ...view, compare: e.target.value === "" ? null : Number(e.target.value) })}>
            <option value="">Choose well…</option>
            {matches.map(i => <option value={i} key={i}>{rows[i].sample}</option>)}
          </select>
        </label>}
        {comparison && <WellValues well={comparison} frame={frame}/>}
        {plate.signals && <SignalReadings signals={plate.signals} page={page} busy={busy} onRead={onRead}/>}
        {view.interval && <button type="button" className="well-pair" onClick={() => change("Interval")}>
          Interval {plate.times[view.interval[0]]}–{plate.times[view.interval[1]]} s
        </button>}
        {current.reported.length > 0 && <p className="well-note">Reported values, units unspecified.</p>}
        {settings.temperatures?.[frame] != null && <p>Reported temperature {settings.temperatures[frame]}</p>}
        {current.reported.length === 0 && <p className="well-note">{plate.unit ? "Signal unit " + plate.unit : "Signal unit unspecified"}</p>}
      </>}
    </div>
  </aside>;
}

function TimeControl({ times, frame, onPick, busy }: {
  times: number[]; frame: number; onPick(i: number): void; busy: boolean;
}) {
  const [playing, setPlaying] = useState(false);
  const last = times.length - 1;
  const move = useEffectEvent((i: number) => onPick(i));
  useEffect(() => {
    if (!playing) return;
    if (busy || frame >= last) { setPlaying(false); return; }
    const stop = () => setPlaying(false);
    const timer = window.setTimeout(() => move(frame + 1), 400);
    window.addEventListener("blur", stop);
    return () => { window.clearTimeout(timer); window.removeEventListener("blur", stop); };
  }, [playing, busy, frame, last]);
  const pick = (i: number) => { setPlaying(false); onPick(i); };
  const play = playing ? "Pause" : "Play recorded rounds";
  return <div className="plate-time">
    {last > 0 && <>
      <button type="button" title={play} aria-label={play} disabled={busy} onClick={() => {
        if (!playing && last === frame) onPick(0);
        setPlaying(!playing);
      }}>{playing ? <Pause/> : <Play/>}</button>
      <button type="button" aria-label="Previous round" disabled={busy || !frame} onClick={() => pick(frame - 1)}><ChevronLeft/></button>
      <Slider min={0} max={last} step={1} value={frame} disabled={busy} aria-label="Recorded round"
        aria-valuetext={times[frame] + " seconds, round " + (frame + 1) + " of " + times.length}
        onChange={e => pick(Number(e.target.value))}/>
      <button type="button" aria-label="Next round" disabled={busy || frame === last} onClick={() => pick(frame + 1)}><ChevronRight/></button>
    </>}
    <span>{times[frame]} s</span><small>{frame + 1} / {times.length}</small>
  </div>;
}

export function PlateWorkspace(props: PlateProps & {
  table: boolean; onTable(value: boolean): void; onPick(frame: number): void; onRange(range: PointRange | null): void;
}) {
  const { page, plate, rows, busy, onRead, table, onTable, onPick, onRange } = props;
  const { view, current, comparison } = page;
  const frame = view.cursor ?? view.window?.[0] ?? 0;
  const kinetic = plate.times.length > 0;
  const [pendingSignal, setPendingSignal] = useState<number>();
  const assay = useAssay(view, plate, busy, onRead);
  const [detail, setDetail] = useState<Detail>(view.assay ? "Assay" : view.interval ? "Interval" : view.groups ? "Groups" : "Well");
  const assigning = detail === "Assay";
  function choose(next: InstrumentView) {
    if (view.assay && next.signal !== view.signal) setPendingSignal(next.signal);
    else { setPendingSignal(undefined); onRead(next); }
  }
  const measuring = detail === "Interval" && !!plate.interval;
  const editor = useWellGroups(view, plate, rows, busy, onRead);
  const grouping = detail === "Groups" && !table;
  const [primary, other] = grouping ? editor.traces : [];
  function change(next: Detail) {
    if (next === "Assay" || assigning || next === "Groups" || (next !== detail && (next === "Interval" || measuring))) onTable(false);
    setDetail(next);
  }
  function select(index: number, compare = false) {
    if (busy || index === view.reading) return;
    onRead(compare ? { ...view, compare: index === view.compare ? null : index } : atWell(view, index));
  }
  return <>
    <section className="instrument-main plate-main" aria-label="Plate measurements" data-mode={kinetic ? "kinetic" : "endpoint"}>
      <div className="trace-heading">
        {plate.signals ? <SignalMenu signals={plate.signals} page={page} busy={busy} onRead={choose}/>
          : <h2>{plate.signal} <span>{channel(plate)}</span></h2>}
        <div className="instrument-segment">
          <button type="button" aria-pressed={!table} onClick={() => onTable(false)}>Plate</button>
          <button type="button" disabled={assigning && !view.assay} aria-pressed={table} onClick={() => { onTable(true); if (grouping) change("Well"); }}>{assigning ? "Results" : measuring ? "All wells" : "Table"}</button>
        </div>
      </div>
      {plate.warnings[0] && <p className="plate-notice" role="note">{plate.warnings[0]}</p>}
      {pendingSignal && view.assay && plate.signals && <div className="assay-row" role="group" aria-label="Change assay signal">
        <p>Reuse this layout, settings and exclusions on signal {pendingSignal} ({signalLabel(plate.signals[pendingSignal - 1].settings)})?</p>
        <button type="button" disabled={busy} onClick={() => {
          onRead({ ...view, signal: pendingSignal, assay: { ...view.assay!, signal: pendingSignal } });
          setPendingSignal(undefined);
        }}>Recalculate</button>
        <button type="button" onClick={() => setPendingSignal(undefined)}>Cancel</button>
      </div>}
      {table && assigning ? <AssayResults editor={assay}/> : table && measuring ? <IntervalTable rows={rows} results={plate.interval!} view={view} onSelect={select} busy={busy}/> :
        table ? <PlateTable page={page} frame={frame} rows={rows} onSelect={kinetic ? onPick : select}/> : <>
        <PlateMap plate={plate} frame={frame} rows={rows} view={view} editing={grouping ? editor.active : undefined}
          assignment={assigning ? assay.selection : undefined}
          onPick={assigning ? assay.pick : grouping ? editor.pick : select}/>
        {kinetic && <>
          <TimeControl times={plate.times} frame={frame} onPick={onPick} busy={busy}/>
          <div className="trace-heading plate-trace">
            <div className="trace-legend">
              <span>{primary ? primary.label : current.sample}</span>
              {primary ? other && <span>{other.label}</span> : comparison && <span>{comparison.sample}</span>}
            </div>
            {view.window && <button type="button" onClick={() => onRange(null)}>Show all times</button>}
          </div>
          <TracePlot primary={primary ? primary.points : current.points}
            other={primary ? other?.points ?? empty : comparison?.points ?? empty} axisLabel="Elapsed time (s)" unit="s"
            pointText={primary ? (i, second) => {
              const series = second ? other : primary;
              const value = series.points[i][1];
              return series.shortLabel + " " + (value === null ? "incomplete" : String(value));
            } : (i, second) => {
              const row = second ? comparison! : current;
              return (comparison ? row.sample + " " : "") + cellText(row.cells![i]);
            }}
            cursor={frame} range={view.window} interval={grouping ? undefined : view.interval} onPick={onPick} onRange={onRange}/>
        </>}
        {!kinetic && <p className="trace-guidance">{assigning ?
          "Select a well. Shift-select the opposite corner for a block. P specimen, B blank, S standard, C control." : grouping ? "Editing Group " + editor.active :
          "Select a well. Shift-click another to compare."}</p>}
      </>}
    </section>
    <WellEvidence {...props} assay={assay} table={table} onRead={choose} frame={frame} editor={editor} detail={detail} change={change}/>
  </>;
}
