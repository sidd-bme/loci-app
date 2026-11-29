import { useEffect, useState } from "react";
import type { ResearchDesktopApi } from "../shared/research-contracts";
import {
  checkedObservationPair, observationRowKey, type ObservationFeature, type ObservationFindTarget,
  type ObservationListItem, type ObservationTablePage,
} from "../shared/observation-contracts";

import { chartTicks, domainFraction, populationNumber } from "./population-chart-view";

interface Props {
  api: ResearchDesktopApi;
  page: ObservationTablePage;
  tables: ObservationListItem[];
  disabled: boolean;
  selectedRowKey?: string | null;
  onLocate: (target: ObservationFindTarget) => void;
}

function featureLabel(f: ObservationFeature) {
  return [f.channel_index === null ? "" : `C${f.channel_index + 1}`, f.channel_name,
    f.compartment, f.statistic, f.unit].filter(Boolean).join(" · ");
}

export function StudyCellScatter({ api, page, tables, disabled, selectedRowKey, onLocate }: Props) {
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
  const fieldNames = new Map(page.bindings.map(b => [b.source_id, b.source_name]));
  const xDomain = pair?.axes[0].domain;
  const yDomain = pair?.axes[1].domain;
  return <section aria-label="Paired cell features" className="cells-plot-section cells-scatter">
    <h3>Paired cell features</h3>
    <label>Y feature table <select aria-label="Y feature table" value={y} disabled={disabled}
      onChange={event => { setResponse(null); setError(""); setY(event.target.value); }}>
      <option value="">Choose a saved table</option>
      {tables.filter(t => t.table_id !== page.table_id).map(t =>
        <option key={t.table_id} value={t.table_id}>{t.table_id} · {t.total} objects</option>)}
    </select></label>
    <p>X uses the open cell table. Each point pairs two raw measurements of one object.</p>
    {issue && <p role="alert">{issue}</p>}
    {y && !issue && !pair && <p role="status">Checking saved objects and features…</p>}
    {pair && <>
      <p>{pair.valid} of {pair.total} matched objects have both measurements. The denominator counts objects. Replicate-level comparisons use the study design.</p>
      {pair.axes.map((axis, i) => <div key={i}><strong>{i === 0 ? "X" : "Y"}</strong>{" "}
        {[...new Set(axis.features.map(featureLabel))].join(" / ")} · {axis.zero} zero · {axis.undefinedCount} null · {axis.missing} missing
      </div>)}
      <details><summary>Field and feature identities</summary>
        {page.bindings.map(b => <p key={b.source_id}>{b.source_name} · {b.source_id}<br/>
          {pair.axes.map((a,i) => <span key={i}>{i ? "Y" : "X"} {featureLabel(a.features.find(f => f.source_id === b.source_id)!)}<br/></span>)}
        </p>)}
      </details>
      {xDomain && yDomain && <svg viewBox="0 0 560 250" width="100%" style={{maxWidth:700}} role="group" aria-label="Raw feature scatter plot">
        <path d="M 94 20 V 214 H 536" fill="none" stroke="currentColor"/>
        <g fill="currentColor" fontSize="12">
          {chartTicks(xDomain, [0, 1], 3).map(t => <text key={t.value} x={94 + t.position * 442} y="235"
            textAnchor={t.position === 1 ? "end" : "middle"}>{populationNumber(t.value)}</text>)}
          {chartTicks(yDomain, [0, 1], 3).map(t => <text key={t.value} x="88" y={218 - t.position * 194}
            textAnchor="end">{populationNumber(t.value)}</text>)}
          <text x="310" y="249">X</text><text x="12" y="118">Y</text>
        </g>
        {points.map(r => <circle key={observationRowKey(r.target)} role="button" tabIndex={disabled ? -1 : 0}
          data-selected={observationRowKey(r.target) === selectedRowKey}
          data-source-id={r.target.source_id} data-source-sha256={r.target.source_sha256}
          data-result-id={r.target.result_id} data-revision-hash={r.target.revision_hash} data-label={r.target.label}
          aria-label={`Locate object ${r.target.label} in ${r.target.source_id}, X ${r.x}, Y ${r.y}`}
          cx={94 + 442 * domainFraction(r.x, xDomain)} cy={214 - 194 * domainFraction(r.y, yDomain)}
          r={4} fill="currentColor" opacity={0.75} aria-disabled={disabled}
          onClick={() => !disabled && onLocate(r.target)} onKeyDown={e => {
            if (!disabled && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); onLocate(r.target); }
          }}><title>{`Object ${r.target.label} · X ${r.x} · Y ${r.y}`}</title></circle>)}</svg>}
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
