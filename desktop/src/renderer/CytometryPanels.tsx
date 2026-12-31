import { useEffect, useRef, useState } from "react";
import { ArrowLeftRight, ChartColumn, ChartScatter, Pentagon, SquareDashed } from "lucide-react";
import {
  MAX_CYTOMETRY_GATES, type CytometryAxis, type CytometryDocument, type CytometryGate, type CytometryRequest,
} from "../shared/cytometry";
import { GateActions } from "./CytometryGateEditor";
import { compact } from "./CytometryPlot";

const populationName = (id: string) => id === "all" ? "All events" : id;
const selected = (data: CytometryDocument) => data.populations.find(p => p.id === data.request.population)!;
const channel = (data: CytometryDocument, id: string) => data.channels.find(c => c.id === id)!;
export function sampleLabel(d: CytometryDocument, samples: CytometryDocument[]) {
  return samples.some(other => other.token !== d.token && other.name === d.name)
    ? d.name + " · " + d.sha256.slice(0, 8) : d.name;
}

function percent(value: number | null) {
  if (value === null) return "—";
  if (value > 0 && value < 0.01) return "<0.01%";
  if (value > 99.99 && value < 100) return ">99.99%";
  return value.toFixed(2) + "%";
}

export function Samples({ samples, active, disabled, comparison, select, compare, endComparison }: {
  samples: CytometryDocument[]; active: CytometryDocument; disabled: boolean; comparison: boolean;
  select: (doc: CytometryDocument) => void; compare: (targets: CytometryDocument[]) => void; endComparison: () => void;
}) {
  const compatible = samples.filter(d => d.panel_sha256 === active.panel_sha256);
  const [pick, setPick] = useState<Set<string>>();
  const included = (d: CytometryDocument) => d.token === active.token || (pick ? pick.has(d.token) : compatible.length <= 32);
  const targets = compatible.filter(included);
  const sorted = comparison ? samples : [active, ...targets.filter(d => d.token !== active.token)];
  const multiple = compatible.length > 1;
  return <section className="cy-samples" aria-label="Samples">
    <h3>{comparison ? "Comparing" : "Samples"} <small>{samples.length}</small></h3>
    {comparison && <small>{populationName(active.request.population)} by sample</small>}
    <div className="cy-list">
      {samples.map(d => {
        const matches = d.panel_sha256 === active.panel_sha256;
        const current = d.token === active.token;
        const p = selected(d);
        const label = sampleLabel(d, samples);
        return <div key={d.token} className="cy-sample" data-selected={current}>
          {!comparison && multiple && <input type="checkbox" aria-label={`Include ${label}`} checked={matches && included(d)}
            disabled={disabled || current || !matches || (targets.length >= 32 && !included(d))}
            onChange={e => {
              const next = new Set(targets.map(t => t.token));
              if (e.target.checked) next.add(d.token);
              else next.delete(d.token);
              setPick(next);
            }}/>}
          <button type="button" aria-label={label} title={label} aria-pressed={current} disabled={disabled}
            onClick={() => select(d)}>
            <strong>{label}</strong>
            {comparison ? <small>{p.count.toLocaleString()} events · {percent(p.percent_parent ?? p.percent_total)} of {p.parent ?? "total"}</small>
              : <small>{d.event_count.toLocaleString()} events{!matches && " · Different panel"}</small>}
          </button>
        </div>;
      })}
    </div>
    {comparison ? <button type="button" onClick={endComparison} disabled={disabled}>End comparison</button>
      : samples.length > 1 && <>
        <button type="button" disabled={disabled || targets.length < 2} onClick={() => compare(sorted)}>Apply to matching samples</button>
        <small>{!multiple ? "No other samples match this panel." : compatible.length > 32 && targets.length === 1
          ? "Choose up to 31 more samples." : `${targets.length} selected for comparison`}</small>
      </>}
  </section>;
}

export function Populations({ data, disabled, comparison, update, edit, remove }: {
  data: CytometryDocument; disabled: boolean; comparison: boolean; update: (request: CytometryRequest) => void;
  edit: (gate: CytometryGate) => void; remove: (gate: CytometryGate) => void;
}) {
  const { request, populations } = data;
  function branch(parent: string | null, depth: number): React.ReactNode {
    return populations.filter(p => p.parent === parent).map(p => {
      const gate = request.gates.find(g => g.id === p.id);
      const names = gate?.axes.map(a => channel(data, a.channel).name).join(" × ");
      return <div key={p.id}>
        <button type="button" style={{ paddingInlineStart: 8 + Math.min(depth, 3) * 10 }}
          aria-label={populationName(p.id)} aria-pressed={p.id === request.population} disabled={disabled || comparison}
          onClick={() => { if (p.id !== request.population) update({ ...request, population: p.id }); }}>
          <span><strong>{populationName(p.id)}</strong><small>{names}</small></span>
          <span>{p.count.toLocaleString()}
            {p.parent && <small>{percent(p.percent_parent)} of {p.parent}</small>}</span>
        </button>
        {branch(p.id, depth + 1)}
      </div>;
    });
  }
  return <section className="cy-populations" aria-label="Populations">
    <h3>Populations <small>Events</small></h3>
    <div className="cy-list">{branch(null, 0)}</div>
    {!comparison && <GateActions data={data} disabled={disabled} edit={edit} remove={remove}/>}
  </section>;
}

export function PlotTools({ data, disabled, update, startGate, showHistogram }: {
  data: CytometryDocument; disabled: boolean; update: (request: CytometryRequest) => void;
  startGate: (kind: CytometryGate["kind"]) => void; showHistogram: (axis: CytometryAxis) => void;
}) {
  const { request, channels } = data;
  const { axes, bins, gates } = request;
  const histogram = axes.length === 1;
  const full = gates.length >= MAX_CYTOMETRY_GATES;
  const densityAxes = useRef(axes);
  useEffect(() => { if (axes.length === 2) densityAxes.current = axes; }, [axes]);
  const setAxes = (next: CytometryAxis[]) => update({ ...request, axes: next });
  return <div className="cy-tools">
    <div className="cy-row cy-toolbar">
      <div className="cy-row cy-modes" role="group" aria-label="Plot type">
        <button aria-pressed={!histogram} type="button" disabled={disabled || channels.length < 2} onClick={() => {
          if (!histogram) return;
          const y = densityAxes.current.find(a => a.channel !== axes[0].channel);
          setAxes([axes[0], y ?? { channel: channels.find(c => c.id !== axes[0].channel)!.id, transform: "linear" }]);
        }}><ChartScatter size={15} aria-hidden/>Density</button>
        <button aria-pressed={histogram} type="button" disabled={disabled} onClick={() => {
          if (!histogram) showHistogram(axes[0]);
        }}><ChartColumn size={15} aria-hidden/>Histogram</button>
      </div>
      <label className="cy-row">Bins<select value={bins} disabled={disabled}
        onChange={e => update({ ...request, bins: Number(e.target.value) })}>
        {[...new Set([32, 64, 96, 128, bins])].sort((a, b) => a - b).map(n => <option key={n}>{n}</option>)}
      </select></label>
      <div className="cy-row cy-gate-tools">
        <button type="button" disabled={disabled || full} onClick={() => startGate("rectangle")}>
          <SquareDashed size={15} aria-hidden/>{histogram ? "Range" : "Rectangle"}</button>
        {!histogram && <button type="button" disabled={disabled || full} onClick={() => startGate("polygon")}>
          <Pentagon size={15} aria-hidden/>Polygon</button>}
      </div>
    </div>
    <div className="cy-axes">
      {axes.map((axis, i) => {
        const coordinate = i ? "Y" : "X";
        return <div className="cy-row" key={coordinate}>
          {i === 1 && <button type="button" aria-label="Swap axes" title="Swap axes" disabled={disabled}
            onClick={() => setAxes([axes[1], axes[0]])}><ArrowLeftRight size={14} aria-hidden/></button>}
          <strong>{coordinate}</strong>
          <select aria-label={coordinate + " channel"} disabled={disabled} value={axis.channel}
            onChange={e => setAxes(axes.with(i, { ...axis, channel: e.target.value }))}>
            {channels.map(c => <option key={c.id} value={c.id} disabled={c.id === axes[1 - i]?.channel}>{c.name}</option>)}
          </select>
          <select aria-label={coordinate + " scale"} disabled={disabled} value={axis.transform}
            onChange={e => setAxes(axes.with(i, { ...axis, transform: e.target.value as CytometryAxis["transform"] }))}>
            <option value="linear">Linear</option><option value="logicle">Logicle</option>
          </select>
        </div>;
      })}
    </div>
    {full && <small>16 gates maximum. Remove a gate to draw another.</small>}
  </div>;
}

export function Statistics({ data, disabled, update, showHistogram, comparison }: {
  data: CytometryDocument; disabled: boolean; update: (request: CytometryRequest) => void;
  showHistogram: (axis: CytometryAxis) => void; comparison?: CytometryDocument[];
}) {
  const { request, channels, spillover } = data;
  const p = selected(data);
  const locked = !!request.gates.length;
  const x = request.axes[0].channel;
  return <>
    <section className="cy-measures">
      <h3>{populationName(p.id)}<span>{p.count.toLocaleString()} events</span></h3>
      <div className="cy-row cy-percentages">
        <span>Of total <strong>{percent(p.percent_total)}</strong></span>
        {p.parent && <span>Of parent ({p.parent}) <strong>{percent(p.percent_parent)}</strong></span>}
      </div>
      {p.parent && p.percent_parent === null && <small>Parent has no events.</small>}
      <label className="cy-row">Compensation
        <select value={request.compensation} disabled={disabled || locked || !spillover}
          onChange={e => update({ ...request, compensation: e.target.value as CytometryRequest["compensation"] })}>
          <option value="recorded">Recorded</option><option value="embedded">Compensated</option>
        </select>
      </label>
      {!spillover ? <small>No embedded spillover matrix.</small>
        : locked && <small>Remove all gates to change compensation.</small>}
      {data.warnings.map(note => <p className="cy-warning" key={note}>{note}</p>)}
    </section>
    {comparison && <section>
      <h3>{channel(data, x).name} by sample</h3>
      <small>{channel(data, x).unit}</small>
      <div className="cy-table">
        <table aria-label="Sample comparison">
          <thead><tr><th>Sample</th><th>Median</th><th>Mean</th></tr></thead>
          <tbody>{comparison.map(d => {
            const { mean, median } = selected(d).statistics.find(s => s.channel === x)!;
            return <tr key={d.token} data-current={d.token === data.token}>
              <th>{sampleLabel(d, comparison)}</th><td title={String(median ?? "")}>{compact(median)}</td><td title={String(mean ?? "")}>{compact(mean)}</td>
            </tr>;
          })}</tbody>
        </table>
      </div>
    </section>}
    <section className="cy-stats">
      <h3>Channel statistics</h3>
      <small>Before plot transforms{p.count ? "" : " · No events"}</small>
      <div className="cy-table">
        <table aria-label="Channel statistics">
          <thead><tr><th>Channel</th><th>Median</th><th>Mean</th></tr></thead>
          <tbody>{p.statistics.map(({ channel: id, mean, median }, i) => {
            const axis = request.axes.find(a => a.channel === id);
            return <tr key={id} data-current={!!axis}>
              <th><button type="button" disabled={disabled} aria-label={`Histogram of ${channels[i].name}`}
                onClick={() => showHistogram(axis ?? { channel: id, transform: "linear" })}>
                {channels[i].name}<small>{channels[i].unit}</small>
              </button></th>
              <td title={String(median ?? "")}>{compact(median)}</td>
              <td title={String(mean ?? "")}>{compact(mean)}</td>
            </tr>;
          })}</tbody>
        </table>
      </div>
    </section>
    {spillover && <details><summary>Embedded spillover</summary>
      <div className="cy-table"><table aria-label="Spillover matrix">
        <thead><tr><th/>{spillover.channels.map(id => <th key={id}>{channel(data, id).name}</th>)}</tr></thead>
        <tbody>{spillover.matrix.map((row, i) => <tr key={i}><th>{channel(data, spillover.channels[i]).name}</th>
          {row.map((v, j) => <td key={j}>{v}</td>)}</tr>)}</tbody>
      </table></div>
    </details>}
    <details><summary>Source and scales</summary>
      <p>FCS {data.version} ({data.datatype}), {data.byte_length.toLocaleString()} bytes</p>
      {data.timestep_seconds !== null && <p>{data.timestep_seconds} seconds per tick</p>}
      <p>Recorded values retain instrument amplification. Compensation converts only matrix channels to scale values before unmixing.</p>
      {channels.map(c => <p key={c.id}><strong>{c.index}. {c.name}</strong> ({c.unit})<br/>
        {c.range[0]} to {c.range[1]}<br/>{c.bits} bits, gain {c.gain}, $PnR {c.pnr}<br/>
        $PnE {c.amplification.join(", ")}<br/>Logicle T {c.logicle.t}, M {c.logicle.m}, W {c.logicle.w}, A {c.logicle.a}</p>)}
      <p>Source SHA-256 <code>{data.sha256}</code></p>
      <p>Panel SHA-256 <code>{data.panel_sha256}</code></p>
      <p>{populationName(p.id)} membership SHA-256 <code>{p.membership_sha256}</code></p>
      <p>Engine {data.engine_version}, FlowIO {data.flowio_version}, FlowUtils {data.flowutils_version}, NumPy {data.numpy_version}</p>
    </details>
  </>;
}
