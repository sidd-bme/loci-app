import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Hand, LocateFixed, Maximize2, Minus, Plus, RotateCcw } from "lucide-react";
import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { PopulationMetric, PopulationResponse } from "./ResearchPopulationExplorer";
import { chartTicks, labeledTicks, displayedFraction, fullChartView, isFullChartView, panChartView, populationNumber, viewedDomain, zoomChartView, pointerGateValue, type ChartView } from "./population-chart-view";
import { displayMeasurementUnit } from "./measurement-unit";
import { ScientificNumber } from "./ScientificNumber";

export const populationMetricName = (metric: PopulationMetric | undefined): string =>
  metric ? `${metric.label}${metric.unit ? ` (${displayMeasurementUnit(metric.unit)})` : ""}` : "No metric";

export type ScatterAxes = import("../shared/statistics-figure-contracts").StatisticsFigureAxes;
export const linearScatterAxes: ScatterAxes = { x: "linear", y: "linear" };
export const hasLogAxis = (axes: ScatterAxes) => axes.x === "log10" || axes.y === "log10";

export function populationChartDomains(data: PopulationResponse, histogram: boolean): ChartView {
  return {
    x: [data.summaries.x.min ?? 0, data.summaries.x.max ?? 0],
    y: histogram ? [0, Math.max(0, ...data.histogram.counts)] : [data.summaries.y.min ?? 0, data.summaries.y.max ?? 0],
  };
}

// Transform the plotted pairs only. The query, summaries and sampling counts stay in raw units.
export function logScatterPlot(data: PopulationResponse, axes: ScatterAxes) {
  const domains = populationChartDomains(data, false);
  let sampleMinimum = false;
  let precisionIssue: string | null = null;
  const firstPositive = { x: Infinity, y: Infinity };
  const points: PopulationResponse["scatter"]["points"] = [];
  data.scatter.points.forEach((raw, i) => {
    const x = axes.x === "linear" ? raw.x : data.scatter_log10.x.values[i];
    const y = axes.y === "linear" ? raw.y : data.scatter_log10.y.values[i];
    if (x === null || y === null) return;
    points.push({ label: raw.label, x, y });
    firstPositive.x = Math.min(firstPositive.x, raw.x);
    firstPositive.y = Math.min(firstPositive.y, raw.y);
  });
  for (const axis of ["x", "y"] as const) {
    if (axes[axis] === "linear" || !points.length) continue;
    const { min, max } = data.scatter_log10[axis];
    if (min === null && data.scatter.sampled) sampleMinimum = true;
    const low = min ?? Math.min(...points.map((point) => point[axis]));
    const rawLow = min === null ? firstPositive[axis] : domains[axis][0];
    if (max === null || (rawLow < domains[axis][1] && low >= max)) {
      precisionIssue = `The ${axis.toUpperCase()} values are too close to separate on a log10 scale. Choose Linear in Axes, gates & groups.`;
      break;
    }
    domains[axis] = [low, max];
  }
  return { domains, points, sampleMinimum, precisionIssue };
}

export function pointsInView(points: PopulationResponse["scatter"]["points"], domains: ChartView, view: ChartView) {
  return points.filter(point => {
    const x = displayedFraction(point.x, domains.x, view.x), y = displayedFraction(point.y, domains.y, view.y);
    return x >= -1e-9 && x <= 1 + 1e-9 && y >= -1e-9 && y <= 1 + 1e-9;
  });
}

export type PopulationChartProps = {
  kind: "histogram" | "scatter";
  data: PopulationResponse;
  view: ChartView;
  onViewChange: (view: ChartView) => void;
  selectedLabel: number | null;
  onSelect: (label: number) => void;
  onLocate?: () => void;
  onBinChoose?: (index: number) => void;
  disabled?: boolean;
  expanded?: boolean;
  onEnlarge?: () => void;
  gateDrawing?: { kind: "rectangle" | "polygon"; vertices: Array<[number, number]>; onVertices: (points: Array<[number, number]>) => void } | null;
  highlightedLabels?: ReadonlySet<number>;
  scatterAxes?: ScatterAxes;
  action?: React.ReactNode;
  children?: React.ReactNode;
};

export default function PopulationChart({ kind, data, view, onViewChange, selectedLabel, onSelect, onLocate, onBinChoose,
  disabled = false, expanded = false, onEnlarge, action, children, gateDrawing = null, highlightedLabels, scatterAxes = linearScatterAxes }: PopulationChartProps) {
  const histogram = kind === "histogram";
  const xMetric = data.metrics.find((metric) => metric.id === data.query.x_metric);
  const yMetric = data.metrics.find((metric) => metric.id === data.query.y_metric);
  const logAxes = !histogram && hasLogAxis(scatterAxes);
  const { domains, points, sampleMinimum, precisionIssue } = useMemo(() => logAxes ? logScatterPlot(data, scatterAxes)
    : { domains: populationChartDomains(data, histogram), points: histogram ? [] : data.scatter.points, sampleMinimum: false, precisionIssue: null },
  [data, histogram, logAxes, scatterAxes]);
  const hasValues = histogram ? data.histogram.finite_count > 0 : !precisionIssue && points.length > 0;
  const pairKind = data.scatter.sampled ? "sampled" : "finite";
  const omitted = data.scatter.displayed_count - points.length;
  const title = histogram ? "Distribution" : "Relationship";
  const xLabel = logAxes && scatterAxes.x === "log10" ? `log10(${populationMetricName(xMetric)})` : populationMetricName(xMetric);
  const yLabel = histogram ? "Object count" : scatterAxes.y === "log10" ? `log10(${populationMetricName(yMetric)})` : populationMetricName(yMetric);
  const chartName = histogram ? `Histogram of ${xLabel}` : `${yLabel} versus ${xLabel}`;
  const [panTool, setPanning] = useState(false);
  const panning = panTool && !gateDrawing;
  const [keyboardLabel, setKeyboardLabel] = useState<number | null>(null);
  const [tooltip, setTooltip] = useState<string | null>(null);
  const [width, setWidth] = useState(expanded ? 900 : 500);
  const host = useRef<HTMLDivElement>(null);
  const plot = useRef<SVGSVGElement>(null);
  const drag = useRef<{ x: number; y: number; view: ChartView; width: number; height: number; moved: boolean } | null>(null);
  const gateDrag = useRef<[number, number] | null>(null);
  const gatePoint = (event: React.PointerEvent<SVGSVGElement>): [number, number] => {
    const bounds = event.currentTarget.getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (event.clientX - bounds.left - box.left * bounds.width / width) / (plotWidth * bounds.width / width)));
    const y = Math.max(0, Math.min(1, (box.bottom * bounds.height / height - (event.clientY - bounds.top)) / (plotHeight * bounds.height / height)));
    return [
      pointerGateValue(domains.x, view.x, x, visiblePoints, "x"),
      pointerGateValue(domains.y, view.y, y, visiblePoints, "y"),
    ];
  };
  const clip = useId().replace(/:/g, "");
  const helpId = `${clip}-help`;
  const height = expanded ? Math.max(320, Math.min(520, width * 0.57)) : 260;
  const yTicks = labeledTicks(chartTicks(domains.y, view.y, 4, histogram));
  const left = Math.max(76, ...yTicks.map(t => 30 + t.label.length * 6.5));
  const box = { left, top: 16, right: width - 20, bottom: height - 62 };
  const plotWidth = Math.max(40, box.right - box.left), plotHeight = box.bottom - box.top;
  const xPosition = (value: number) => box.left + displayedFraction(value, domains.x, view.x) * plotWidth;
  const yPosition = (value: number) => box.bottom - displayedFraction(value, domains.y, view.y) * plotHeight;
  let xTicks = labeledTicks(chartTicks(domains.x, view.x, width < 420 ? 2 : 4));
  const labelWidth = Math.max(0, ...xTicks.map(t => 8 + t.label.length * 6.5));
  if (xTicks.length > 2 && labelWidth * xTicks.length > plotWidth) {
    xTicks = [xTicks[0], xTicks[xTicks.length - 1]];
  }
  const constantX = domains.x[0] === domains.x[1];
  const canZoom = hasValues && (!constantX || (!histogram && domains.y[0] !== domains.y[1]));
  const full = isFullChartView(view);
  const pan = (dx: number, dy: number) => onViewChange(panChartView(view, dx, dy, domains, histogram));
  const zoom = (factor: number) => onViewChange(zoomChartView(view, factor, domains, histogram));
  const visiblePoints = useMemo(() => pointsInView(points, domains, view), [points, domains, view]);
  const selectedPoint = visiblePoints.find(point => point.label === selectedLabel);
  const focusLabel = visiblePoints.some(point => point.label === keyboardLabel) ? keyboardLabel
    : selectedPoint?.label ?? visiblePoints[0]?.label;
  const describePoint = (point: { label: number; x: number; y: number }) => {
    const compact = (value: number) => {
      const label = populationNumber(value);
      return Number(value.toPrecision(6)) === value ? label : `≈ ${label}`;
    };
    return `Object #${point.label}, ${xLabel}: ${compact(point.x)}, ${yLabel}: ${compact(point.y)}`;
  };
  const selectedCoordinates = selectedPoint && <div className="population-coordinates">
    <span>{onLocate && !gateDrawing && !expanded
      ? <button type="button" className="population-locate-point" disabled={disabled} onClick={onLocate}
          aria-label={`Locate plotted object #${selectedPoint.label} on the image`} title="Locate on image">
          <LocateFixed size={15} aria-hidden="true" />Object #{selectedPoint.label}
        </button>
      : <>Object #{selectedPoint.label}</>}
      {highlightedLabels && (highlightedLabels.has(selectedPoint.label) ? ", inside group" : ", outside group")}</span>
    {(["x", "y"] as const).map(axis => <div key={axis}>
      {axis === "x" ? xLabel : yLabel}{" "}
      <div className="population-coordinate" data-coordinate={axis}>
        {gateDrawing || scatterAxes[axis] === "log10"
          ? String(selectedPoint[axis]) : <ScientificNumber value={selectedPoint[axis]} />}
      </div>
    </div>)}
  </div>;
  useLayoutEffect(() => {
    setTooltip(null);
    gateDrag.current = null;
    drag.current = null;
  }, [data.query_sha256, xLabel, yLabel, gateDrawing?.kind, disabled, selectedLabel]);
  useLayoutEffect(() => { setTooltip(null); }, [view]);
  useLayoutEffect(() => {
    const measure = () => { const next = host.current?.getBoundingClientRect().width; if (next && next > 120) setWidth(next); };
    measure();
    if (typeof ResizeObserver === "undefined" || !host.current) return;
    const observer = new ResizeObserver(measure); observer.observe(host.current);
    return () => observer.disconnect();
  }, [expanded]);

  const chartKey = (event: React.KeyboardEvent) => {
    if (gateDrawing && event.key === "Escape") { event.preventDefault(); gateDrawing.onVertices([]); gateDrag.current = null; return; }
    if (disabled || !hasValues || event.altKey || event.metaKey || event.ctrlKey) return;
    if (event.key === "+" || event.key === "=") { event.preventDefault(); zoom(0.7); }
    else if (event.key === "-") { event.preventDefault(); zoom(1 / 0.7); }
    else if (event.key === "Home") { event.preventDefault(); onViewChange(fullChartView()); }
    else if (event.key === "ArrowLeft") { event.preventDefault(); pan(-0.2, 0); }
    else if (event.key === "ArrowRight") { event.preventDefault(); pan(0.2, 0); }
    else if (event.key === "ArrowUp" && !histogram) { event.preventDefault(); pan(0, 0.2); }
    else if (event.key === "ArrowDown" && !histogram) { event.preventDefault(); pan(0, -0.2); }
  };
  // A detector name can push the statistic, unit or transform off a short
  // axis. Let a long title wrap in the surrounding HTML without scaling data.
  const yAbove = yLabel.length * 7 > plotHeight;
  const xBelow = xLabel.length * 7 > plotWidth;

  return <section className={`population-plot-section ${expanded ? "is-expanded" : ""}`} aria-label={`${title} chart`}>
    <div className="population-chart-controls" role="group" aria-label={`${title} view controls`}>
      <h3>{title}</h3>
      {action}
      <div className="population-control-group">
        <button type="button" aria-label={`Zoom in ${title.toLowerCase()}`} title="Zoom in (+)" disabled={disabled || !canZoom} onClick={() => zoom(0.7)}><Plus /></button>
        <button type="button" aria-label={`Zoom out ${title.toLowerCase()}`} title="Zoom out (−)" disabled={disabled || full} onClick={() => zoom(1 / 0.7)}><Minus /></button>
        <button type="button" title="Reset display domain (Home)" disabled={disabled || full} onClick={() => onViewChange(fullChartView())}
          aria-label={`Reset ${title.toLowerCase()} view`}><RotateCcw /></button>
      </div>
      <div className="population-control-group">
        <button type="button" aria-label={`Pan ${title.toLowerCase()} chart`} title="Drag the chart to pan" aria-pressed={panning}
          disabled={disabled || !canZoom || !!gateDrawing} onClick={() => { setPanning((value) => !value); setTooltip(null); }}><Hand /></button>
        {!full && <>
          <button type="button" aria-label={`Pan ${title.toLowerCase()} left`} disabled={disabled || view.x[0] === 0} onClick={() => pan(-0.2, 0)}><ArrowLeft /></button>
          <button type="button" aria-label={`Pan ${title.toLowerCase()} right`} disabled={disabled || view.x[1] === 1} onClick={() => pan(0.2, 0)}><ArrowRight /></button>
          {!histogram && <><button type="button" aria-label="Pan relationship up" disabled={disabled || view.y[1] === 1} onClick={() => pan(0, 0.2)}><ArrowUp /></button>
            <button type="button" aria-label="Pan relationship down" disabled={disabled || view.y[0] === 0} onClick={() => pan(0, -0.2)}><ArrowDown /></button></>}
        </>}
      </div>
      {onEnlarge && <button type="button" className="population-enlarge" onClick={onEnlarge} disabled={!hasValues || disabled}
        aria-label={`Enlarge ${title.toLowerCase()} chart`} title="Enlarge chart"><Maximize2 /></button>}
    </div>
    {children}
    {hasValues && yAbove && <div aria-hidden="true" className="population-axis-caption"><span>Y</span>{yLabel}</div>}
    <div ref={host} className="population-chart-host">
      {hasValues ? <svg ref={plot} className={`population-chart population-${kind}${panning ? " is-panning" : ""}`}
        viewBox={`0 0 ${width} ${height}`} role="group" aria-label={chartName} tabIndex={disabled ? -1 : 0} aria-describedby={helpId}
        data-view-x={viewedDomain(domains.x, view.x).join(",")} data-view-y={viewedDomain(domains.y, view.y).join(",")}
        onKeyDown={chartKey}
        onPointerDown={(event) => {
          if (gateDrawing && !disabled && event.button === 0) {
            const point = gatePoint(event);
            if (gateDrawing.kind === "rectangle") { gateDrag.current = point; gateDrawing.onVertices([point, point]); event.currentTarget.setPointerCapture?.(event.pointerId); }
            else if (gateDrawing.vertices.length < 64) gateDrawing.onVertices([...gateDrawing.vertices, point]);
            event.preventDefault(); event.currentTarget.focus(); return;
          }
          if (!panning || disabled || event.button !== 0) return;
          const bounds = event.currentTarget.getBoundingClientRect();
          drag.current = { x: event.clientX, y: event.clientY, view, width: bounds.width * plotWidth / width,
            height: bounds.height * plotHeight / height, moved: false };
          event.currentTarget.setPointerCapture?.(event.pointerId); event.preventDefault(); event.currentTarget.focus();
        }}
        onPointerMove={(event) => {
          if (gateDrawing?.kind === "rectangle" && gateDrag.current) { gateDrawing.onVertices([gateDrag.current, gatePoint(event)]); return; }
          const start = drag.current;
          if (!start || !start.width || !start.height) return;
          start.moved = start.moved || Math.abs(event.clientX - start.x) + Math.abs(event.clientY - start.y) > 3;
          onViewChange(panChartView(start.view, (start.x - event.clientX) / start.width, (event.clientY - start.y) / start.height, domains, histogram));
        }}
        onPointerUp={(event) => {
          if (!disabled && gateDrawing?.kind === "rectangle" && gateDrag.current) {
            gateDrawing.onVertices([gateDrag.current, gatePoint(event)]);
          }
          gateDrag.current = null;
          drag.current = null;
          if (event.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
        }}
        onPointerCancel={() => { drag.current = null; gateDrag.current = null; }} onPointerLeave={() => { if (!drag.current) setTooltip(null); }}>
        <defs><clipPath id={clip}><rect x={box.left - 5} y={box.top - 5} width={plotWidth + 10} height={plotHeight + 10} /></clipPath></defs>
        {yTicks.map(({ value, position, label }) => <g key={value} className="population-tick">
          <line className="population-grid-line" x1={box.left} x2={box.right} y1={box.bottom - position * plotHeight} y2={box.bottom - position * plotHeight} />
          <text x={box.left - 9} y={box.bottom - position * plotHeight + 4} textAnchor="end">{label}</text>
        </g>)}
        <path className="population-axis" d={`M${box.left} ${box.top}V${box.bottom}H${box.right}`} />
        {xTicks.map(({ value, position, label }) => <g key={value} className="population-tick">
          <line className="population-axis" x1={box.left + position * plotWidth} x2={box.left + position * plotWidth} y1={box.bottom} y2={box.bottom + 4} />
          <text x={box.left + position * plotWidth} y={box.bottom + 21} textAnchor={position === 0 ? "start" : position === 1 ? "end" : "middle"}>{label}</text>
        </g>)}
        <g clipPath={`url(#${clip})`}>
          {histogram ? data.histogram.counts.map((count, index) => {
            const low = data.histogram.edges[index], high = data.histogram.edges[index + 1];
            const left = constantX ? box.left + plotWidth * 0.4 : Math.max(box.left, xPosition(low));
            const right = constantX ? box.left + plotWidth * 0.6 : Math.min(box.right, xPosition(high));
            if (right <= left) return null;
            const label = `${populationNumber(low)} to ${populationNumber(high)}: ${count} objects. ${onBinChoose ? "Filter to this bin" : "Apply or reset the filter draft first"}`;
            const allowed = count > 0 && !disabled && !panning && !!onBinChoose;
            return <g key={index} role="button" tabIndex={allowed ? 0 : -1} aria-disabled={!allowed} aria-label={label}
              onClick={() => { if (allowed) onBinChoose(index); }} onFocus={() => setTooltip(label)}
              onPointerEnter={() => { if (!panning) setTooltip(label); }} onPointerLeave={() => setTooltip(null)} onBlur={() => setTooltip(null)}
              onKeyDown={(event) => { if (allowed && ["Enter", " "].includes(event.key)) { event.preventDefault(); event.stopPropagation(); onBinChoose(index); } }}>
              <rect className="population-bin-hit" x={left} y={box.top} width={right - left} height={plotHeight} />
              <rect className="population-bin" x={left + Math.min(1, (right - left) / 4)} y={yPosition(count)}
                width={Math.max(0.25, right - left - Math.min(2, (right - left) / 2))} height={box.bottom - yPosition(count)} />
              <title>{label}</title>
            </g>;
          }) : visiblePoints.map((point, index) => <circle key={point.label} role="button"
            tabIndex={!disabled && !panning && !gateDrawing && point.label === focusLabel ? 0 : -1} data-point-label={point.label}
            aria-label={`Object ${point.label}: ${populationNumber(point.x)}, ${populationNumber(point.y)}`}
            aria-pressed={point.label === selectedLabel} aria-disabled={disabled || panning || !!gateDrawing}
            aria-description={highlightedLabels && (highlightedLabels.has(point.label) ? "Inside highlighted group" : "Outside highlighted group")}
            className={highlightedLabels?.has(point.label) ? "population-point selected" : "population-point"}
            cx={xPosition(point.x)} cy={yPosition(point.y)} r={point.label === selectedLabel ? 5 : 3.5}
            onPointerEnter={() => { if (!panning && !gateDrawing) setTooltip(describePoint(point)); }}
            onFocus={() => { setKeyboardLabel(point.label); setTooltip(describePoint(point)); }}
            onPointerLeave={() => setTooltip(null)} onBlur={() => setTooltip(null)}
            onClick={() => { if (!disabled && !panning && !gateDrawing) onSelect(point.label); }}
            onKeyDown={(event) => {
              if (disabled || panning || gateDrawing) return;
              if (["Enter", " "].includes(event.key)) { event.preventDefault(); event.stopPropagation(); onSelect(point.label); }
              else if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) {
                event.preventDefault(); event.stopPropagation();
                const next = visiblePoints[(index + (["ArrowLeft", "ArrowUp"].includes(event.key) ? visiblePoints.length - 1 : 1)) % visiblePoints.length];
                plot.current?.querySelector<SVGCircleElement>(`[data-point-label="${next.label}"]`)?.focus();
              }
            }} />)}
        </g>
        {gateDrawing && gateDrawing.vertices.length > 0 && <path className="population-gate-outline" clipPath={`url(#${clip})`} pointerEvents="none" d={(() => {
          const points = gateDrawing.kind === "rectangle" && gateDrawing.vertices.length === 2
            ? [gateDrawing.vertices[0], [gateDrawing.vertices[1][0], gateDrawing.vertices[0][1]], gateDrawing.vertices[1], [gateDrawing.vertices[0][0], gateDrawing.vertices[1][1]]] : gateDrawing.vertices;
          return points.map((point, index) => `${index ? "L" : "M"}${xPosition(point[0])} ${yPosition(point[1])}`).join(" ") + (points.length >= 3 ? "Z" : "");
        })()} />}
        {selectedPoint && <g className="population-selection-ring" aria-hidden="true" pointerEvents="none"
          transform={`translate(${xPosition(selectedPoint.x)} ${yPosition(selectedPoint.y)})`}>
          <circle r="7" fill="none" stroke="var(--ink)" strokeWidth="2" />
          <circle r="4.5" fill={highlightedLabels && !highlightedLabels.has(selectedPoint.label) ? "var(--mineral)" : "var(--warning)"}
            stroke="var(--graphite-900)" strokeWidth="1.5" />
        </g>}
        {!xBelow && <text className="population-axis-title" x={(box.left + box.right) / 2} y={height - 8} textAnchor="middle">{xLabel}</text>}
        {!yAbove && <text className="population-axis-title" transform={`translate(14 ${(box.top + box.bottom) / 2}) rotate(-90)`} textAnchor="middle">{yLabel}</text>}
      </svg> : <p className="population-chart-empty">{histogram ? `No finite ${xMetric?.label ?? "measurement"} values match these ranges.`
        : precisionIssue ? precisionIssue
        : data.scatter.displayed_count ? `No ${pairKind} pairs are positive on every log axis. Switch to Linear in Axes, gates & groups.`
        : "No objects have finite values for both axes."}</p>}
      {hasValues && xBelow && <div aria-hidden="true" className="population-axis-caption"><span>X</span>{xLabel}</div>}
    </div>
    {hasValues && <div className="population-chart-readout" aria-live="polite">
      {tooltip && (!selectedPoint || tooltip !== describePoint(selectedPoint)) ? tooltip : (gateDrawing
        ? gateDrawing.kind === "rectangle" ? "Drag a rectangle or enter bounds below. Escape clears the draft." : "Click to add vertices. Escape clears the draft."
        : panning ? "Drag to pan. Turn Pan off to select."
        : selectedPoint ? selectedCoordinates
        : !full ? "Zoomed view, filters unchanged"
        : histogram ? onBinChoose ? "Select a bar to filter objects." : "Apply or reset the filter draft first." : "Select a point to see the object.")}
      {gateDrawing && selectedCoordinates}
      <span className="population-chart-keyboard" id={helpId}>Use +/− to zoom, arrows to pan and Home to reset. {histogram ? onBinChoose && "Enter applies the focused range." : "Move between points with arrows. Enter selects."}</span>
    </div>}
    {!precisionIssue && (histogram ? data.histogram.missing_count > 0 : data.accounting.scatter_missing_count > 0 || data.scatter.sampled || !full || logAxes || gateDrawing) &&
      <p className="population-note population-chart-accounting">{histogram
        ? `${data.histogram.finite_count} finite values, ${data.histogram.missing_count} missing.`
        : <>
          {logAxes && !gateDrawing && `X ${scatterAxes.x}, Y ${scatterAxes.y}. `}
          {sampleMinimum && "The lower log limit uses the smallest eligible sample value. "}
          {data.accounting.scatter_missing_count > 0 && `${data.accounting.scatter_missing_count} ${data.accounting.scatter_missing_count === 1 ? "object" : "objects"} missing an axis value. `}
          {data.scatter.sampled && `Display sample: ${data.scatter.displayed_count} of ${data.scatter.total_count} valid pairs, evenly spaced in label order. Counts and distribution use the full filtered population. `}
          {data.scatter.displayed_count > 0 && (gateDrawing || !full || logAxes) && <>
            {gateDrawing && <strong>In view</strong>}
            {`${visiblePoints.length} of ${data.scatter.displayed_count} ${pairKind} ${data.scatter.displayed_count === 1 ? "pair" : "pairs"}${gateDrawing ? "" : " in view"}.`}
          </>}
          {logAxes && omitted > 0 && ` ${omitted} ${pairKind} ${omitted === 1 ? "pair" : "pairs"} omitted for nonpositive values on log axes.`}</>}</p>}
  </section>;
}
