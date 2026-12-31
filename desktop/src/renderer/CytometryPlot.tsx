import { memo, useEffect, useMemo, useState, type PointerEvent } from "react";
import type { CytometryAxis, CytometryDocument, CytometryGate, CytometryPair } from "../shared/cytometry";
import { drawRectangle, drawVertex, type GateDraft, type readDraft } from "./CytometryGateEditor";

type Plot = CytometryDocument["plot"];
const clamp = (v: number) => Math.max(0, Math.min(1, v));
export const fraction = (v: number, [lo, hi]: CytometryPair) => (v - lo) / (hi - lo);
export function at(t: number, [lo, hi]: CytometryPair) {
  return t === 1 ? hi : lo + t * (hi - lo);
}

export function plotPoint([x, y]: CytometryPair, ranges: CytometryPair[]): CytometryPair {
  return [at(clamp(x), ranges[0]), ranges[1] ? at(clamp(1 - y), ranges[1]) : 0];
}

export function plotBin([x, y]: CytometryPair, { bins, ranges }: Plot): CytometryPair {
  const bin = (v: number) => Math.min(bins - 1, Math.floor(clamp(v) * bins));
  return [bin(x), ranges[1] ? bin(1 - y) : 0];
}

function limits(a: CytometryPair, b: CytometryPair, dimensions: number) {
  return Array.from({ length: dimensions }, (_, i): CytometryPair => [Math.min(a[i], b[i]), Math.max(a[i], b[i])]);
}

export function compact(value: number | null, precision = 5) {
  if (value === null) return "—";
  return String(Number(value.toPrecision(precision)));
}

export function sameAxes(axes: CytometryAxis[], other: CytometryAxis[]) {
  return axes.length === other.length && axes.every((a, i) =>
    a.channel === other[i].channel && a.transform === other[i].transform);
}

export function axisName(data: CytometryDocument, i: number) {
  const axis = data.request.axes[i];
  const channel = data.channels.find(c => c.id === axis.channel)!;
  return `${channel.name} (${axis.transform === "logicle" ? "Logicle" : channel.unit})`;
}

// One path per shade, rather than an SVG element per bin. Blank bins are transparent.
// The same discrete log(1 + count) scale drives the legend and the heat map.
const palette = ["#2e517a","#2c6187","#276f8c","#217d90","#1b8c90","#1e9b8c","#31aa84",
  "#50b97a","#72c66e","#98d261","#bdda59","#dfe35c","#faec79","#fff4b1"];
function shade(count: number, peak: number) {
  return peak <= 1 ? palette.length - 1 : Math.round((palette.length - 1) *
    (Math.log1p(count) - Math.LN2) / (Math.log1p(peak) - Math.LN2));
}

const BinnedEvents = memo(function BinnedEvents({ plot, peak }: { plot: Plot; peak: number }) {
  const { bins, counts, ranges } = plot;
  if (ranges.length === 1) {
    const path = counts.map((value, i) => `V${Math.max(1, peak) - value}H${i + 1}`).join("");
    return <svg aria-hidden viewBox={`0 0 ${bins} ${Math.max(1, peak)}`} preserveAspectRatio="none">
      <path className="cy-histogram" d={`M0 ${Math.max(1, peak)}${path}V${Math.max(1, peak)}`} vectorEffect="non-scaling-stroke"/>
    </svg>;
  }
  const paths = palette.map(() => "");
  counts.forEach((value, i) => {
    if (value) paths[shade(value, peak)] += `M${i % bins} ${bins - 1 - Math.floor(i / bins)}h1v1h-1Z`;
  });
  return <svg aria-hidden viewBox={`0 0 ${bins} ${bins}`} preserveAspectRatio="none" shapeRendering="crispEdges">
    {paths.map((path, i) => path && <path key={i} d={path} fill={palette[i]}/>)}
  </svg>;
});

function GateShape({ gate, ranges, style }: {
  gate: CytometryGate; ranges: CytometryPair[]; style: "current" | "child" | "draft";
}) {
  const x = (value: number) => 100 * fraction(value, ranges[0]);
  const y = (value: number) => 100 * (1 - fraction(value, ranges[1]));
  const points: CytometryPair[] = gate.kind === "polygon" ? gate.vertices.map(([a, b]) => [x(a), y(b)]) : (() => {
    const [a, b] = gate.bounds[0].map(x);
    const [bottom, top] = ranges[1] ? gate.bounds[1].map(y) : [100, 0];
    return [[a, bottom], [a, top], [b, top], [b, bottom]] as CytometryPair[];
  })();
  if (!points.length || !points.flat().every(Number.isFinite)) return null;
  const d = points.map(p => p.join(",")).join(" ");
  const [left, top] = points.reduce((best, point) => point[1] < best[1] ||
    (point[1] === best[1] && point[0] < best[0]) ? point : best);
  return <>
    <svg aria-hidden viewBox="0 0 100 100" preserveAspectRatio="none" className={`cy-outline cy-${style}`}>
      <polygon points={d} vectorEffect="non-scaling-stroke"/>
      <polygon points={d} vectorEffect="non-scaling-stroke"/>
    </svg>
    {style === "draft" && gate.kind === "polygon" && points.map(([a, b], i) =>
      <i key={i} className="cy-vertex" style={{ left: a + "%", top: b + "%" }}/>)}
    {style !== "draft" && left >= 0 && left < 100 && top >= 0 && top < 100 &&
      <span className="cy-plot-id" style={{ left: `min(${left}%, 100% - 4ch)`, top: `max(0px, ${top}% - 20px)` }}>{gate.id}</span>}
  </>;
}

export function PlotGates({ request, ranges, editing }: {
  request: CytometryDocument["request"]; ranges: CytometryPair[]; editing?: string;
}) {
  return request.gates.filter(g => g.id !== editing && (g.parent === request.population || g.id === request.population)
    && sameAxes(g.axes, request.axes)).map(g =>
    <GateShape key={g.id} gate={g} ranges={ranges} style={g.id === request.population ? "current" : "child"}/>);
}

export function Ticks({ range, vertical = false, events = false }: {
  range: CytometryPair; vertical?: boolean; events?: boolean;
}) {
  const intervals = events ? Math.min(4, range[1]) : 4;
  return <div className={vertical ? "cy-y-ticks" : "cy-x-ticks"} aria-hidden>
    {Array.from({ length: intervals + 1 }, (_, i) => {
      const value = events ? Math.round(at(i / intervals, range)) : at(i / intervals, range);
      const position = 100 * fraction(value, range) + "%";
      return <span key={i} style={vertical ? { bottom: position } : { left: position }} title={String(value)}>
        {events ? String(value) : compact(value, 4)}</span>;
    })}
  </div>;
}

function binReadout(start: number, range: CytometryPair, bins: number) {
  const a = at(start / bins, range), b = at((start + 1) / bins, range);
  const precise = compact(a, 6) === compact(b, 6);
  return `[${precise ? a : compact(a, 6)}, ${precise ? b : compact(b, 6)}${start === bins - 1 ? "]" : ")"}`;
}

type Drag = { id: number; origin: CytometryPair; cursor: CytometryPair };

export function CytometryPlot({ data, draft, parsed, disabled, change }: {
  data: CytometryDocument; draft?: GateDraft; parsed?: ReturnType<typeof readDraft>;
  disabled: boolean; change: (draft: GateDraft) => void;
}) {
  const { request, plot } = data;
  const { ranges, counts, bins } = plot;
  const histogram = ranges.length === 1;
  const peak = useMemo(() => Math.max(...counts), [counts]);
  const [cursorBin, setCursorBin] = useState<{ plot: Plot; index: CytometryPair; keyboard: boolean }>();
  const bin = cursorBin?.plot === plot ? cursorBin.index : undefined;
  const [drag, setDrag] = useState<Drag>();
  useEffect(() => {
    const reset = () => { setDrag(undefined); setCursorBin(undefined); };
    window.addEventListener("blur", reset);
    return () => window.removeEventListener("blur", reset);
  }, []);
  useEffect(() => { setDrag(undefined); setCursorBin(undefined); }, [data, draft?.id, disabled]);

  function position(e: PointerEvent<HTMLDivElement>): CytometryPair {
    const box = e.currentTarget.getBoundingClientRect();
    return [clamp((e.clientX - box.left) / box.width), clamp((e.clientY - box.top) / box.height)];
  }
  function rectangle(a: CytometryPair, b: CytometryPair) {
    return limits(plotPoint(a, ranges), plotPoint(b, ranges), ranges.length);
  }
  function begin(e: PointerEvent<HTMLDivElement>) {
    if (e.button !== 0 || !e.isPrimary || disabled || !draft) return;
    const origin = position(e);
    e.currentTarget.setPointerCapture(e.pointerId);
    setDrag({ id: e.pointerId, origin, cursor: origin });
  }
  function end(e: PointerEvent<HTMLDivElement>) {
    if (!drag || drag.id !== e.pointerId || !draft || disabled) return;
    setDrag(undefined);
    const cursor = position(e);
    const box = e.currentTarget.getBoundingClientRect();
    const dx = Math.abs(drag.origin[0] - cursor[0]) * box.width;
    const dy = Math.abs(drag.origin[1] - cursor[1]) * box.height;
    if (draft.kind === "polygon") {
      if (Math.hypot(dx, dy) <= 5) change(drawVertex(draft, plotPoint(cursor, ranges)));
    } else if (dx >= 3 && (histogram || dy >= 3)) change(drawRectangle(draft, rectangle(drag.origin, cursor)));
  }

  let preview = parsed?.gate;
  if (draft?.kind === "rectangle" && drag) {
    preview = { ...draft, kind: "rectangle", bounds: rectangle(drag.origin, drag.cursor), axes: request.axes };
  } else if (draft?.kind === "polygon" && parsed?.points.length) {
    preview = { ...draft, kind: "polygon", vertices: parsed.points, axes: request.axes };
  }
  const [x, y] = bin ?? [0, 0];
  const selected = counts[y * bins + x];
  return <figure className="cy-figure">
    <div className="cy-chart">
      <div className="cy-y-label">{histogram ? "Events per bin" : axisName(data, 1)}</div>
      <Ticks vertical events={histogram} range={histogram ? [0, Math.max(peak, 1)] : ranges[1]}/>
      <div className="cy-surface" role="img" tabIndex={0}
        aria-label={histogram ? "Histogram plot" : "Density plot"}
        aria-description={`${axisName(data, 0)}${histogram ? "" : " by " + axisName(data, 1)}, ${plot.count} events. Use arrow keys to inspect bins.`}
        data-drawing={!!draft && !disabled}
        onPointerDown={begin} onPointerUp={end}
        onPointerMove={e => {
          const cursor = position(e);
          if (drag && drag.id === e.pointerId) setDrag({ ...drag, cursor });
          const next = plotBin(cursor, plot);
          if (next[0] !== bin?.[0] || next[1] !== bin?.[1]) setCursorBin({ plot, index: next, keyboard: false });
        }}
        onPointerLeave={() => { if (!drag) setCursorBin(undefined); }}
        onPointerCancel={() => { setDrag(undefined); setCursorBin(undefined); }}
        onLostPointerCapture={() => setDrag(undefined)}
        onBlur={() => { setDrag(undefined); setCursorBin(undefined); }}
        onKeyDown={e => {
          if (e.key === "Escape") { setDrag(undefined); setCursorBin(undefined); return; }
          const dx = Number(e.key === "ArrowRight") - Number(e.key === "ArrowLeft");
          const dy = Number(e.key === "ArrowUp") - Number(e.key === "ArrowDown");
          if (!dx && !dy) return;
          e.preventDefault();
          const step = (value: number) => Math.max(0, Math.min(bins - 1, value));
          setCursorBin({ plot, index: bin ? [step(x + dx), histogram ? 0 : step(y + dy)] : [0, 0], keyboard: true });
        }}>
        <BinnedEvents plot={plot} peak={peak}/>
        <PlotGates request={request} ranges={ranges} editing={draft?.id}/>
        {preview && <GateShape gate={preview} ranges={ranges} style="draft"/>}
        {!plot.count && <span className="cy-empty-plot">No events in this population</span>}
        {bin && !drag && <div className="cy-bin" style={{ left: 100 * x / bins + "%", bottom: 100 * y / bins + "%",
          width: 100 / bins + "%", height: histogram ? "100%" : 100 / bins + "%" }}/>}
      </div>
      <Ticks range={ranges[0]}/>
      <div className="cy-x-label">{axisName(data, 0)}</div>
    </div>
    <figcaption>
      <div className="cy-row cy-legend">
        <span>{histogram ? bins : `${bins} × ${bins}`} bins</span>
        {!histogram && peak > 0 && <><span>Events per bin (log colour)</span>
          <span>1</span><div aria-hidden>{(peak === 1 ? palette.slice(-1) : palette).map(color =>
            <i key={color} style={{ background: color }}/>)}</div>{peak > 1 && <span>{peak.toLocaleString()}</span>}</>}
      </div>
      <div aria-live={cursorBin?.keyboard ? "polite" : "off"} className="cy-readout">
        {bin ? <>X {binReadout(x, ranges[0], bins)} {histogram ? "" : " Y " + binReadout(y, ranges[1], bins)}
          <strong>{selected.toLocaleString()} {selected === 1 ? "event" : "events"}</strong></>
          : draft ? (draft.kind === "polygon" ? "Click to place a vertex. Escape cancels the gate." : "Drag to set limits. Escape cancels the gate.")
            : "Point or use arrow keys to inspect a bin."}
      </div>
    </figcaption>
  </figure>;
}
