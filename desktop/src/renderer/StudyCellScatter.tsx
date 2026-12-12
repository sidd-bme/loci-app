import { useEffect, useId, useRef, useState } from "react";
import type { ResearchDesktopApi } from "../shared/research-contracts";
import {
  checkedObservationPair, observationRowKey, observationFeatureLabel as featureLabel, type ObservationFindTarget,
  type ObservationListItem, type ObservationTablePage,
} from "../shared/observation-contracts";

import { chartTicks, domainValue, domainFraction, populationNumber } from "./population-chart-view";

import { StudyCellPolygon } from "./StudyCellPolygon";
import { verticesFromText, type Vertex } from "../shared/observation-polygon-contracts";

interface Props {
  api: ResearchDesktopApi;
  page: ObservationTablePage;
  tables: ObservationListItem[];
  disabled: boolean;
  selectedRowKey?: string | null;
  onLocate: (target: ObservationFindTarget) => void;
}

export function StudyCellScatter({ api, page, tables, disabled, selectedRowKey, onLocate }: Props) {
  const [polygonText, setPolygonText] = useState("");
  const [drawing, setDrawing] = useState(false);
  const [focusedKey, setFocusedKey] = useState<string | null>(null);
  const plot = useRef<SVGSVGElement>(null);
  const clipId = useId();
  const instructions = useId();
  let vertices: Vertex[] = [];
  try { vertices = verticesFromText(polygonText); } catch { /* Keep partially typed coordinates editable. */ }
  const [y, setY] = useState("");
  const [response, setResponse] = useState<{ id: string; raw: unknown } | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let current = true;
    if (y) {
      api.execute("experiment_observations_pair", { x_table_id: page.table_id, y_table_id: y })
        .then(raw => { if (current) setResponse({ id: y, raw }); })
        .catch(e => { if (current) setError(e instanceof Error ? e.message : "Pairing failed."); });
    }
    return () => { current = false; };
  }, [api, page.table_id, y]);
  let pair: ReturnType<typeof checkedObservationPair> | undefined;
  let issue = error;
  try {
    if (response?.id === y) pair = checkedObservationPair(response.raw, page, y);
  } catch (e) { issue = e instanceof Error ? e.message : "Invalid paired table."; }
  const points = (pair?.rows ?? []).flatMap(r => r.x === null || r.y === null ? [] : [{ ...r, x: r.x, y: r.y }]);
  const pointKeys = points.map(({ target }) => observationRowKey(target));
  const rovingKey = [focusedKey, selectedRowKey].find((key) => key && pointKeys.includes(key)) ?? pointKeys[0];
  const pointsDisabled = disabled || drawing;
  const fieldNames = new Map(page.bindings.map(b => [b.source_id, b.source_name]));
  function chartDomain(axis: 0 | 1): [number,number] | null {
    const bounds = pair?.axes[axis].domain;
    if (!bounds) return null;
    const values = vertices.map(v => v[axis]);
    return [Math.min(bounds[0], ...values), Math.max(bounds[1], ...values)];
  }
  const xDomain = chartDomain(0), yDomain = chartDomain(1);
  return <section aria-label="Paired cell features" className="cells-plot-section cells-scatter">
    <h3>Paired cell features</h3>
    <label>Y feature table <select aria-label="Y feature table" value={y} disabled={disabled}
      onChange={event => { setResponse(null); setError(""); setDrawing(false); setFocusedKey(null); setPolygonText(""); setY(event.target.value); }}>
      <option value="">Choose a saved table</option>
      {tables.filter(t => t.table_id !== page.table_id).map(t =>
        <option key={t.table_id} value={t.table_id}>{t.table_id}, {t.total} objects</option>)}
    </select></label>
    <p>X uses the open cell table. Each point pairs two raw measurements of one object.</p>
    {issue && <p role="alert">{issue}</p>}
    {y && !issue && !pair && <p role="status">Checking saved objects and features…</p>}
    {pair && <>
      <p>{pair.valid} of {pair.total} matched objects have both measurements. The denominator counts objects. Replicate-level comparisons use the study design.</p>
      {pair.axes.map((axis, i) => <div key={i}><strong>{i === 0 ? "X" : "Y"}</strong>{" "}
        {[...new Set(axis.features.map(featureLabel))].join(" / ")}, {axis.zero} zero, {axis.undefinedCount} null, {axis.missing} missing
      </div>)}
      <details><summary>Field and feature identities</summary>
        {page.bindings.map(b => <p key={b.source_id}>{b.source_name}, {b.source_id}<br/>
          {pair.axes.map((a,i) => <span key={i}>{i ? "Y" : "X"} {featureLabel(a.features.find(f => f.source_id === b.source_id)!)}<br/></span>)}
        </p>)}
      </details>
      {xDomain && yDomain && <svg ref={plot} viewBox="0 0 560 250" width="100%" role="group"
        aria-label="Raw feature scatter plot" aria-describedby={instructions}
        style={{ maxWidth:700, cursor: drawing ? "crosshair" : undefined }}
        onClick={event => {
          if (!drawing || disabled || vertices.length >= 64) return;
          const svg = event.currentTarget;
          const matrix = svg.getScreenCTM();
          if (!matrix) return;
          const p = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
          const u = (p.x-94)/442, v = (214-p.y)/194;
          if (u < 0 || u > 1 || v < 0 || v > 1) return;
          const vertex = [domainValue(xDomain,u),domainValue(yDomain,v)].join(", ");
          setPolygonText(old => [old.trim(),vertex].filter(Boolean).join("\n"));
        }}>
        <desc id={instructions}>Use Left and Right arrows to move between objects. Home and End move to the first and last. Press Enter or Space to locate an object.</desc>
        <defs><clipPath id={clipId}><rect x="94" y="20" width="442" height="194"/></clipPath></defs>
        <path d="M 94 20 V 214 H 536" fill="none" stroke="currentColor"/>
        <g fill="currentColor" fontSize="12">
          {chartTicks(xDomain, [0, 1], 3).map(t => <text key={t.value} x={94 + t.position * 442} y="235"
            textAnchor={t.position === 1 ? "end" : "middle"}>{populationNumber(t.value)}</text>)}
          {chartTicks(yDomain, [0, 1], 3).map(t => <text key={t.value} x="88" y={218 - t.position * 194}
            textAnchor="end">{populationNumber(t.value)}</text>)}
          <text x="310" y="249">X</text><text x="12" y="118">Y</text>
        </g>
        {vertices.length >= 1 && xDomain[0] !== xDomain[1] && yDomain[0] !== yDomain[1] && <polygon aria-label="Polygon outline" clipPath={`url(#${clipId})`}
          points={vertices.map(([x,y]) => [94+442*domainFraction(x,xDomain),214-194*domainFraction(y,yDomain)].join(",")).join(" ")}
          fill="var(--mineral)" fillOpacity=".12" stroke="var(--mineral)" strokeWidth="2" pointerEvents="none"/>}
        {points.map((r, index) => {
          const key = pointKeys[index];
          const selected = key === selectedRowKey;
          return <circle key={key} role="button" tabIndex={!pointsDisabled && key === rovingKey ? 0 : -1}
            data-selected={selected} data-plot-point=""
            data-source-id={r.target.source_id} data-source-sha256={r.target.source_sha256}
            data-result-id={r.target.result_id} data-revision-hash={r.target.revision_hash} data-label={r.target.label}
            aria-label={`Locate object ${r.target.label} in ${r.target.source_id}, X ${r.x}, Y ${r.y}`}
            cx={94 + 442 * domainFraction(r.x, xDomain)} cy={214 - 194 * domainFraction(r.y, yDomain)}
            r={4} fill="currentColor" opacity={0.75} aria-disabled={pointsDisabled} aria-pressed={selected}
            onFocus={() => { if (!pointsDisabled) setFocusedKey(key); }}
            onClick={() => {
              if (pointsDisabled) return;
              setFocusedKey(key);
              onLocate(r.target);
            }} onKeyDown={(event) => {
              if (pointsDisabled) return;
              const { key: pressed } = event;
              if (!["Enter", " ", "ArrowRight", "ArrowLeft", "Home", "End"].includes(pressed)) return;
              event.preventDefault(); event.stopPropagation();
              if (pressed === "Enter" || pressed === " ") {
                setFocusedKey(key);
                onLocate(r.target);
                return;
              }
              const next = pressed === "Home" ? 0 : pressed === "End" ? points.length - 1 :
                pressed === "ArrowRight" ? Math.min(points.length - 1, index + 1) : Math.max(0, index - 1);
              plot.current?.querySelectorAll<SVGCircleElement>("circle[data-plot-point]")[next]?.focus();
            }}><title>{`Object ${r.target.label}, X ${r.x}, Y ${r.y}`}</title></circle>;
        })}</svg>}
      <StudyCellPolygon key={y} api={api} page={page} y={y} pair={pair} disabled={disabled}
        text={polygonText} onText={setPolygonText} drawing={drawing} onDrawing={setDrawing} onLocate={onLocate}/>
      <p>Showing {points.length} complete and {pair.rows.length - points.length} incomplete objects. Display samples use evenly spaced positions in sorted object-key order within each group. Counts include every object.</p>
      <details><summary>Inspect numeric rows</summary><div className="cells-table-scroll"><table>
        <thead><tr><th>Field</th><th>Object</th><th>X</th><th>Y</th></tr></thead>
        <tbody>{pair.rows.map(r => <tr key={observationRowKey(r.target)} data-source-id={r.target.source_id}
          data-selected={observationRowKey(r.target) === selectedRowKey}><td>{fieldNames.get(r.target.source_id)}<br/><small>{r.target.source_id}</small></td>
          <td><button disabled={disabled} onClick={() => onLocate(r.target)}>Locate #{r.target.label}</button></td>
          <td>{r.x ?? r.x_status}</td><td>{r.y ?? r.y_status}</td></tr>)}</tbody></table></div></details>
    </>}
  </section>;
}
