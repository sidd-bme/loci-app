import { useId, useRef, useState } from "react";
import type { ObservationFindTarget } from "../shared/observation-contracts";
import type { ContrastResult } from "../shared/paired-replicate-contracts";
import { ScientificNumber, scientificNumber } from "./ScientificNumber";
import "./PairedDifferenceFigure.css";

interface Props {
  result: ContrastResult;
  fields: ReadonlyMap<string, string>;
  disabled: boolean;
  onLocate: (target: ObservationFindTarget) => void;
}

const sides = ["reference", "comparison"] as const;

function signed(value: number | null, exact = false) {
  if (value === null) return "Missing";
  const number = scientificNumber(value);
  const label = exact || number.exact === number.display ? "" : "≈";
  return label + (value > 0 ? "+" : "") + (exact ? number.exact : number.display);
}

// One common linear axis. Normalize before scaling to avoid overflowing a
// symmetric span, even when the two largest signed differences nearly cancel.
function DifferenceMark({ value, mean, extent, summary = false }: {
  value: number | null; mean: number | null; extent: number; summary?: boolean;
}) {
  const position = (v: number) => `${50 + (extent ? v / extent : 0) * 45}%`;
  return <span className="paired-mark" aria-hidden="true"><svg width="100%" height="100%">
    {mean !== null && <>
      <line x1="50%" x2="50%" y2="100%" stroke="var(--ink-secondary)" />
      {mean !== 0 && <line x1={position(mean)} x2={position(mean)} y2="100%" stroke="var(--ink-secondary)" strokeDasharray="3 3" />}
    </>}
    {value !== null && (summary
      ? <svg x={position(value)} y="50%" width="1" height="1" overflow="visible"><path d="M0,-6 6,0 0,6 -6,0Z" fill="currentColor" /></svg>
      : <>
        <line x1="50%" y1="50%" x2={position(value)} y2="50%" stroke="currentColor" strokeWidth="1.5" />
        <circle cx={position(value)} cy="50%" r="4" fill="currentColor" />
      </>)}
  </svg></span>;
}

export function PairedDifferenceFigure({result, fields, disabled, onLocate}: Props) {
  const { design, pairs, summary, unit } = result;
  const { mean_difference: mean, complete_pairs: complete, declared_pairs: declared } = summary;
  const extent = Math.max(0, ...pairs.flatMap(row => row.difference === null ? [] : [Math.abs(row.difference)]));
  // Leave the signs and zero when endpoint labels would crowd a narrow panel.
  const tick = extent >= 0.01 && extent < 1e5 ? String(Number(extent.toPrecision(3))) : "";
  const [selected, setSelected] = useState(0);
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const detailsId = useId();
  const row = pairs[selected];

  return <figure className="paired-differences" aria-label="Paired replicate differences">
    <figcaption>
      <strong>{design.comparison_condition} − {design.reference_condition}</strong> ({unit})
      <div>{complete} complete of {declared} declared pairs</div>
    </figcaption>
    <div className="paired-scroll">
      <div className="paired-heading">
        <div className="paired-row paired-axis">
          <span>Ref → Comp</span>
          <span>{mean !== null && <>
            <span>{extent > 0 && "−"}{tick}</span>
            <span>0</span>
            <span>{extent > 0 && "+"}{tick}</span>
          </>}</span>
          <span>Change</span>
        </div>
        {mean !== null && <div className="paired-row paired-mean">
          <span>Mean</span>
          <DifferenceMark value={mean} mean={mean} extent={extent} summary />
          <div data-mean-difference={mean}><ScientificNumber value={mean} signed /></div>
        </div>}
      </div>
      <div role="radiogroup" aria-label="Inspect a replicate pair">
        {pairs.map((pair, i) => <button key={pair.reference_replicate} ref={el => { buttons.current[i] = el; }}
          className="paired-row" type="button" role="radio" aria-checked={selected === i} tabIndex={selected === i ? 0 : -1}
          aria-controls={detailsId}
          aria-label={`Reference ${pair.reference_replicate}, comparison ${pair.comparison_replicate}, change ${signed(pair.difference, true)} ${unit}`}
          onClick={() => setSelected(i)}
          onKeyDown={event => {
            const targets: Record<string, number> = {
              ArrowDown: i + 1, ArrowRight: i + 1, ArrowUp: i - 1, ArrowLeft: i - 1, Home: 0, End: pairs.length - 1,
            };
            if (!Object.hasOwn(targets, event.key)) return;
            event.preventDefault();
            event.stopPropagation();
            const next = (targets[event.key] + pairs.length) % pairs.length;
            setSelected(next);
            buttons.current[next]?.focus();
          }}>
          <span className="paired-label"><bdi>{pair.reference_replicate}</bdi> → <bdi>{pair.comparison_replicate}</bdi></span>
          <DifferenceMark value={pair.difference} mean={mean} extent={extent} />
          <span>{signed(pair.difference)}</span>
        </button>)}
      </div>
    </div>
    <p className="cells-hint">{mean === null
      ? "No mean difference. Every pair lacks at least one replicate mean."
      : "Each complete pair has equal weight. Select a pair or use ↑ ↓ to inspect its fields."}</p>
    <div id={detailsId}>
      <dl aria-label={`Selected replicate means and change in ${unit}`}>
        {sides.map(side => <div key={side}>
          <dt>{design[`${side}_condition`]} · {row[`${side}_replicate`]} mean</dt>
          <dd>{scientificNumber(row[`${side}_mean`]).exact}</dd>
        </div>)}
        <div><dt>Change ({unit})</dt><dd>{signed(row.difference, true)}</dd></div>
      </dl>
      <details><summary>Fields ({row.reference_fields.length + row.comparison_fields.length})</summary>
        {sides.map(side => row[`${side}_fields`].map(f =>
          <div className="paired-field" key={f.result_id}>
            <strong>{design[`${side}_condition`]} · {row[`${side}_replicate`]}</strong> {fields.get(f.result_id)}
            <div>Mean <ScientificNumber value={f.field_mean} unit={unit} /></div>
            <div>{f.finite_objects}/{f.total_objects} finite objects, {f.null_objects} null, {f.missing_objects} missing</div>
            {f.example_label !== null && <button type="button" disabled={disabled} data-example-result={f.result_id}
              onClick={() => onLocate({source_id: f.source_id, result_id: f.result_id, revision_hash: f.revision_hash, label: f.example_label!})}>
              Locate example #{f.example_label}</button>}
          </div>))}
      </details>
    </div>
    {pairs.length > 1 && <details>
      <summary>All pair values</summary>
      <div className="cells-table-scroll" role="region" tabIndex={0} aria-label="All replicate means">
        <table>
          <caption>Comparison minus reference ({unit})</caption>
          <thead><tr><th>Reference replicate</th><th>Reference mean</th><th>Comparison replicate</th><th>Comparison mean</th><th>Difference</th></tr></thead>
          <tbody>{pairs.map((pair, i) => <tr key={pair.reference_replicate} data-selected={i === selected}>
            <th scope="row">{pair.reference_replicate}</th><td>{scientificNumber(pair.reference_mean).exact}</td>
            <td>{pair.comparison_replicate}</td><td>{scientificNumber(pair.comparison_mean).exact}</td>
            <td>{signed(pair.difference, true)}</td>
          </tr>)}</tbody>
        </table>
      </div>
    </details>}
  </figure>;
}
