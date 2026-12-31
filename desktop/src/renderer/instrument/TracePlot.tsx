import { memo, useId, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as Pointer } from "react";
import { nearestSample, type TracePoint } from "./trace-samples";
import { exactPoint, traceView, type PointRange } from "./trace-view";
import { differenceStrip, differenceText, direction } from "./trace-difference";
import type { InstrumentPage } from "../../shared/instrument";

type Props = {
  primary: readonly TracePoint[];
  other: readonly TracePoint[];
  axisLabel: string;
  unit: string;
  pointText?: (index: number, other: boolean) => string;
  difference?: InstrumentPage;
  axisText?: (index: number) => string;
  cursor: number | null;
  range: PointRange | null;
  interval?: PointRange;
  onPick(index: number): void;
  onRange(value: PointRange | null): void;
};

const padding = { top: 15, bottom: 48, left: 62, right: 21 };
export const valueText = (value: number | null) => value === null ? "Missing" : String(value);
function tick(value: number) {
  return value === 0 ? "0" : Math.abs(value) >= 1e5 || Math.abs(value) < 1e-4
    ? value.toExponential(2) : String(value);
}

/** All cursor lookups use the original samples, independent of plot reduction. */
export const TracePlot = memo(function TracePlot({ primary, other, axisLabel, unit, pointText, axisText, cursor, range, interval, difference, onPick, onRange }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 520, height: 350 });
  const [hover, setHover] = useState<number | null>(null);
  const [drag, setDrag] = useState<{ start: number; left: number } | null>(null);
  const clip = useId();
  const hint = useId();
  const pairs = difference?.trace_difference;
  const left = pairs ? 76 : padding.left;
  const width = Math.max(80, size.width - left - padding.right);
  const fullHeight = Math.max(pairs ? 165 : 65, size.height - padding.top - padding.bottom);
  const stripHeight = pairs ? Math.max(54, Math.min(128, fullHeight * .23)) : 0;
  const height = pairs ? fullHeight - stripHeight - 46 : fullHeight;
  useLayoutEffect(() => {
    const element = host.current!;
    const resize = () => {
      if (element.clientWidth && element.clientHeight)
        setSize({ width: element.clientWidth, height: element.clientHeight });
    };
    resize();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(resize);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => { setHover(null); setDrag(null); }, [primary, range, pairs]);
  const chart = useMemo(() => traceView(primary, other, range, width, height), [primary, other, range, width, height]);
  const strip = useMemo(() => pairs && chart
    ? differenceStrip(primary, pairs, range, chart.projectX, width, stripHeight) : null,
    [pairs, chart, primary, range, width, stripHeight]);
  const [first, last] = range ?? [0, primary.length - 1];
  const inside = (i: number | null): i is number => i !== null && i >= first && i <= last;
  const active = inside(cursor) ? cursor : null;
  const selected = active === null ? null : primary[active];
  const startPoint = drag && inside(drag.start) ? primary[drag.start] : null;
  // A second spectrum can have an entirely different grid. Keep the spoken
  // pair tied to the selection even while hovering elsewhere.
  const otherText = (i: number) => {
    const j = pairs ? pairs[i][0] : i;
    return j === null ? "Absent" : pointText!(j, true);
  };
  const pairText = pointText && other.length && active !== null ? ", " + otherText(active) : "";
  const markIndex = inside(hover) ? hover : active;
  const mark = markIndex === null ? null : primary[markIndex];
  const compare = mark && other.length ? exactPoint(other, mark[0]) : null;
  const coordinate = (i: number) => axisText?.(i) ?? primary[i][0] + " " + unit;
  const markText = mark ? coordinate(markIndex!) + "  " + (pointText?.(markIndex!, false) ?? valueText(mark[1])) : "";
  const markDelta = markIndex === null ? null : pairs?.[markIndex][1];
  const selectionText = pairs && active !== null
    ? "Difference " + direction(difference!) + ", " + differenceText(pairs[active]) + ". " : "";
  function guides(h: number) {
    if (!chart) return null;
    const x = chart.projectX;
    return <>
      {selected && <line className="trace-cursor" x1={x(selected[0])} x2={x(selected[0])} y2={h}/>}
      {mark && hover !== null && <line className="trace-hover" x1={x(mark[0])} x2={x(mark[0])} y2={h}/>}
      {mark && startPoint && <rect x={Math.min(x(startPoint[0]), x(mark[0]))}
        width={Math.abs(x(startPoint[0]) - x(mark[0]))} height={h} fill="var(--mineral-wash)"/>}
    </>;
  }
  function position(event: Pointer<SVGSVGElement>) {
    const offset = event.clientX - event.currentTarget.getBoundingClientRect().left - left;
    const axis = chart!.x;
    const x = axis.first + (axis.last - axis.first) * Math.min(1, Math.max(0, offset / width));
    return Math.max(first, Math.min(last, nearestSample(primary, x)!));
  }
  return <div className="trace-host" ref={host} data-difference={pairs ? true : undefined}>
    {!chart ? <div className="trace-unavailable" role="status">No plottable values in view. Check the table.</div> :
      <svg width="100%" height="100%" className="trace-plot" role="slider" aria-label={axisLabel}
        aria-valuemin={primary[first][0]} aria-valuemax={primary[last][0]} aria-describedby={hint}
        aria-valuenow={(selected ?? primary[first])[0]}
        aria-valuetext={selected ? coordinate(active!) + ", " + (pointText?.(active!, false) ?? valueText(selected[1])) + pairText : "No selection"}
        tabIndex={0} onKeyDown={e => {
          let index = active ?? first;
          const step = e.shiftKey ? 10 : 1;
          if (e.key === "ArrowRight" || e.key === "ArrowUp") index = active === null ? first : active + step;
          else if (e.key === "ArrowLeft" || e.key === "ArrowDown") index = active === null ? last : active - step;
          else if (e.key === "Home") index = first;
          else if (e.key === "End") index = last;
          else if (e.key === "Escape") { setHover(null); setDrag(null); return; }
          else return;
          e.preventDefault(); setHover(null); onPick(Math.max(first, Math.min(last, index)));
        }}
        onPointerDown={e => {
          if (e.button !== 0 || !e.isPrimary) return;
          e.currentTarget.focus(); e.currentTarget.setPointerCapture(e.pointerId);
          const start = position(e); setDrag({ start, left: e.clientX }); setHover(start);
        }}
        onPointerMove={e => setHover(position(e))}
        onPointerLeave={() => { if (!drag) setHover(null); }}
        onLostPointerCapture={() => setDrag(null)}
        onPointerCancel={() => { setDrag(null); setHover(null); }}
        onPointerUp={e => {
          if (!drag || !e.isPrimary) return;
          const end = position(e);
          if (Math.abs(drag.left - e.clientX) >= 6 && drag.start !== end)
            onRange([Math.min(drag.start, end), Math.max(drag.start, end)]);
          else onPick(end);
          setDrag(null); setHover(null);
        }}
        onDoubleClick={() => onRange(null)}>
        <g transform={`translate(${left} ${padding.top})`}>
          <defs><clipPath id={clip}><rect x={-1} y={-2.5} width={width + 2} height={height + 5}/></clipPath></defs>
          {chart.y.ticks.map(t => <g key={t} transform={`translate(0 ${chart.projectY(t)})`}>
            <line className={t === 0 ? "axis-zero" : "axis-rule"} x2={width}/>
            <text x={-10} dy=".32em" textAnchor="end">{tick(t)}</text>
          </g>)}
          {chart.x.ticks.map(t => <g key={t} transform={`translate(${chart.projectX(t)} ${fullHeight})`}>
            <line className="axis-zero" y2="5"/>
            <text y={21} textAnchor="middle">{tick(t)}</text>
          </g>)}
          <text x={width / 2} y={fullHeight + 42} textAnchor="middle">{axisLabel}</text>
          <g clipPath={`url(#${clip})`}>
            {interval && !drag && interval[0] < last && interval[1] > first &&
              <rect className="trace-interval" fill="var(--mineral-wash)" height={height}
                x={chart.projectX(primary[Math.max(first, interval[0])][0])}
                width={chart.projectX(primary[Math.min(last, interval[1])][0]) - chart.projectX(primary[Math.max(first, interval[0])][0])}/>}
            {[0, 1].map(i => chart.paths[i] && <g key={i} className={i ? "line-other" : "line-main"}>
              <path d={chart.paths[i]!.line}/>
              <path className="lone-point" d={chart.paths[i]!.isolated}/>
            </g>)}
            {guides(height)}
            {mark && <>
              {compare && compare[1] !== null && <circle className="line-other" cx={chart.projectX(mark[0])} cy={chart.projectY(compare[1])} r="4"/>}
              {mark[1] !== null && <circle className="line-main" cx={chart.projectX(mark[0])} cy={chart.projectY(mark[1])} r="4"/>}
            </>}
          </g>
          {pairs && <g className="difference-strip" transform={`translate(0 ${fullHeight - stripHeight})`}>
            <text className="difference-label" y={-16}>Difference  {direction(difference!)}</text>
            {strip?.path ? <>
              {(strip.peak ? [-strip.peak, 0, strip.peak] : [0]).map(t =>
                <text key={t} x={-10} y={strip.projectY(t)} dy=".32em" textAnchor="end">
                  {String(t).length > 8 ? t.toExponential(2) : tick(t)}
                </text>)}
              <line className="axis-zero" x2={width} y1={stripHeight / 2} y2={stripHeight / 2}/>
              <path d={strip.path}/>
              {guides(stripHeight)}
              {mark && markDelta != null &&
                <circle cx={chart.projectX(mark[0])} cy={strip.projectY(Number(markDelta))} r="4"/>}
            </> : <text y={stripHeight / 2}>{strip ? "No paired values" : "Scale unavailable. See Table."}</text>}
          </g>}
        </g>
      </svg>}
    {chart && inside(hover) && mark && !drag && <div className={pairs ? "trace-tip trace-tip-pair" : "trace-tip"} aria-hidden="true"
      style={{ left: left + chart.projectX(mark[0]), maxWidth: pairs ? Math.max(width / 2, 100) : undefined, transform: chart.projectX(mark[0]) > width / 2
        ? "translateX(calc(-100% - 10px))" : "translateX(10px)" }}>
      {pairs ? <>
        {coordinate(hover)}
        <span>{difference!.current.well_id ?? "#" + (difference!.view.reading + 1)}  {pointText!(hover, false)}</span>
        <span>{difference!.comparison!.well_id ?? "#" + (difference!.view.compare! + 1)}  {otherText(hover)}</span>
        <span>{direction(difference!)}  {differenceText(pairs[hover])}</span>
      </> : <>{markText}{!!other.length && <span>{compare ? pointText?.(hover, true) ?? valueText(compare[1]) : "Absent"}</span>}</>}
    </div>}
    <span hidden id={hint}>{selectionText}Use arrows to select a measurement. Drag to zoom. Double-click to reset.</span>
  </div>;
});
