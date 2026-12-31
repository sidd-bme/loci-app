import { useEffect, useRef, useState } from "react";
import type { ResearchDesktopApi } from "../shared/research-contracts";
import {
  checkedObservationTablePage,
  observationFeatureLabel,
  type ObservationFindTarget,
  type ObservationListItem,
  type ObservationTablePage,
} from "../shared/observation-contracts";
import { checkedPca, pcaChoices, type PcaInput } from "../shared/cell-pca-contracts";
import { chartTicks, domainFraction, populationNumber } from "./population-chart-view";

interface Props {
  api: ResearchDesktopApi;
  page: ObservationTablePage;
  anchor: string;
  tables: ObservationListItem[];
  disabled: boolean;
  onLocate: (target: ObservationFindTarget) => void;
  selectedRowKey: string | null;
}
export function StudyCellPca(props: Props) {
  const [open, setOpen] = useState(false);
  return (
    <section aria-label="Exploratory PCA" className="cells-details cells-populations cells-scatter">
      <details onToggle={(e) => setOpen(e.currentTarget.open)}>
        <summary>Exploratory PCA</summary>
        {open && <PcaAnalysis {...props} />}
      </details>
    </section>
  );
}

function PcaAnalysis({ api, page, anchor, tables, disabled, onLocate, selectedRowKey }: Props) {
  const [inputs, setInputs] = useState<{ ref: PcaInput; label: string }[]>([]);
  const [name, setName] = useState("");
  const [scaling, setScaling] = useState("none");
  const [choices, setChoices] = useState<ReturnType<typeof pcaChoices>>([]);
  const [result, setResult] = useState<ReturnType<typeof checkedPca> | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const token = useRef(0);
  const prefix = "experiment_observations_pca_";
  const locked = busy || disabled;
  useEffect(() => {
    let live = true;
    api
      .execute(prefix + "list", { anchor_hash: anchor })
      .then((raw) => {
        if (live) {
          const items = pcaChoices(raw);
          setChoices((old) => [
            ...old,
            ...items.filter((i) => !old.some((o) => o.analysis_id === i.analysis_id)),
          ]);
        }
      })
      .catch((e) => {
        if (live) setError(String(e.message ?? e));
      });
    return () => {
      live = false;
      token.current++;
    };
  }, [api, anchor]);

  async function add(identity: string) {
    const table = tables.find((t) => t.table_id === identity);
    if (!table?.report_hash || inputs.length === 7 || inputs.some((i) => i.ref.table_id === identity))
      return;
    const serial = ++token.current;
    setError("");
    setBusy(true);
    try {
      const preview = checkedObservationTablePage(
        await api.execute("experiment_observations_get", { table_id: identity, offset: 0, limit: 1 }),
        identity,
      );
      if (serial !== token.current) return;
      const label = [...new Set(preview.features.map(observationFeatureLabel))].join(" / ");
      setResult(null);
      setInputs((old) => [
        ...old,
        { ref: { table_id: identity, report_hash: table.report_hash! }, label },
      ]);
    } catch (e) {
      if (serial === token.current)
        setError(e instanceof Error ? e.message : "Could not read feature table.");
    } finally {
      if (serial === token.current) setBusy(false);
    }
  }
  async function read(id?: string, offset = 0) {
    const serial = ++token.current;
    setError("");
    setBusy(true);
    try {
      const refs = [{ table_id: page.table_id, report_hash: anchor }, ...inputs.map((i) => i.ref)];
      const raw = id
        ? await api.execute(prefix + "get", { anchor_hash: anchor, analysis_id: id, offset })
        : await api.execute(prefix + "save", { inputs: refs, name, scaling });
      if (serial !== token.current) return;
      const next = checkedPca(raw, page, anchor, offset, id);
      if (
        !id &&
        (next.scaling !== scaling ||
          next.name !== name.trim() ||
          next.inputs.length !== refs.length ||
          next.inputs.some((ref, i) => ref.report_hash !== refs[i].report_hash))
      )
        throw new Error("PCA response differs from the requested fit.");
      if (id && offset === 0) {
        setName(next.name);
        setScaling(next.scaling);
        setInputs(
          next.inputs.slice(1).map((ref, i) => ({
            ref,
            label: [...new Set(next.features[i + 1].map((f) => f.label))].join(" / "),
          })),
        );
      }
      setResult(next);
      setChoices((old) => [
        { analysis_id: next.id, name: next.name },
        ...old.filter((o) => o.analysis_id !== next.id),
      ]);
    } catch (e) {
      if (serial === token.current) {
        setResult(null);
        setError(e instanceof Error ? e.message : "PCA could not be verified.");
      }
    } finally {
      if (serial === token.current) setBusy(false);
    }
  }
  return (
    <>
      <p>
        Feature 1 uses the open table. Add up to seven more raw features in order. Each complete object
        contributes one row.
      </p>
      <ol>
        <li>{[...new Set(page.features.map(observationFeatureLabel))].join(" / ")}</li>
        {inputs.map((i, j) => (
          <li key={i.ref.table_id}>
            {i.label}{" "}
            <button
              disabled={locked}
              onClick={() => {
                setResult(null);
                setInputs((old) => old.filter((_, k) => j !== k));
              }}
            >
              Remove feature {j + 2}
            </button>
          </li>
        ))}
      </ol>
      <label>
        Add PCA feature
        <select
          value=""
          disabled={locked || inputs.length >= 7}
          onChange={(e) => void add(e.target.value)}
        >
          <option value="">Choose a saved table</option>
          {tables
            .filter(
              (t) =>
                t.table_id !== page.table_id &&
                t.report_hash &&
                !inputs.some((i) => i.ref.table_id === t.table_id),
            )
            .map((t) => (
              <option key={t.table_id} value={t.table_id}>
                {t.table_id}, {t.total} objects
              </option>
            ))}
        </select>
      </label>
      <label>
        PCA preprocessing
        <select
          value={scaling}
          disabled={locked}
          onChange={(e) => {
            setResult(null);
            setScaling(e.target.value);
          }}
        >
          <option value="none">Center each feature</option>
          <option value="sample-sd">Center and divide by sample SD</option>
        </select>
      </label>
      <label>
        PCA name
        <input
          value={name}
          maxLength={128}
          disabled={locked}
          onChange={(e) => {
            setResult(null);
            setName(e.target.value);
          }}
        />
      </label>
      <button disabled={locked || inputs.length === 0 || !name.trim()} onClick={() => void read()}>
        Fit and save PCA
      </button>
      <label>
        Saved PCA
        <select
          value={result?.id ?? ""}
          disabled={locked}
          onChange={(e) => e.target.value && void read(e.target.value)}
        >
          <option value="">Choose an analysis</option>
          {choices.map((c) => (
            <option key={c.analysis_id} value={c.analysis_id}>
              {c.name}, {c.analysis_id.slice(0, 8)}
            </option>
          ))}
        </select>
      </label>
      {busy && <p role="status">Checking saved measurements…</p>}
      {error && <p role="alert">{error}</p>}
      {result && (
        <section aria-label="Saved PCA scores" data-analysis-id={result.id}>
          <h4>{result.name}</h4>
          <p>
            {result.complete} of {result.total} objects scored, {result.total - result.complete}{" "}
            incomplete, numerical rank {result.rank}.{" "}
            {result.scaling === "sample-sd"
              ? "Centered and sample-SD scaled."
              : "Centered in raw units."}{" "}
            Scores describe variation among objects. Biological replication follows the study design.
          </p>
          <svg
            viewBox="0 0 560 260"
            width="100%"
            style={{ maxWidth: 700 }}
            role="group"
            aria-label="PCA score plot"
          >
            <path d="M 86 15 V 215 H 530" stroke="currentColor" fill="none" />
            <g fill="currentColor" fontSize="11">
              {chartTicks(result.domain[0], [0, 1], 3).map((t) => (
                <text key={t.value} x={86 + 444 * t.position} y="232" textAnchor="middle">
                  {populationNumber(t.value)}
                </text>
              ))}
              {chartTicks(result.domain[1], [0, 1], 3).map((t) => (
                <text key={t.value} x="82" y={215 - 200 * t.position + 3} textAnchor="end">
                  {populationNumber(t.value)}
                </text>
              ))}
              <text x="285" y="253">
                PC1 ({(result.fraction[0] * 100).toFixed(2)}%)
              </text>
              <text transform="translate(13 170) rotate(-90)">
                PC2 ({(result.fraction[1] * 100).toFixed(2)}%)
              </text>
            </g>
            {result.points.map((p) => (
              <circle
                key={p.key}
                role="button"
                tabIndex={locked ? -1 : 0}
                aria-disabled={locked}
                aria-label={`Locate ${p.field} object ${p.target.label}, PC1 ${p.x}, PC2 ${p.y}`}
                data-source-id={p.target.source_id}
                data-label={p.target.label}
                data-selected={p.key === selectedRowKey}
                cx={86 + 444 * domainFraction(p.x, result.domain[0])}
                cy={215 - 200 * domainFraction(p.y, result.domain[1])}
                r={p.key === selectedRowKey ? 6 : 4}
                fill="currentColor"
                opacity=".75"
                onClick={() => !locked && onLocate(p.target)}
                onKeyDown={(e) => {
                  if (!locked && ["Enter", " "].includes(e.key)) {
                    e.preventDefault();
                    onLocate(p.target);
                  }
                }}
              >
                <title>
                  {p.field} #{p.target.label}, {p.x}, {p.y}
                </title>
              </circle>
            ))}
          </svg>
          <p>
            {result.points.length} displayed from {result.complete} complete objects at evenly spaced
            ranks in sorted object-key order.
            {result.fieldBalance && result.fields.length >= 2 && (
              <>
                {" "}
                Field balance: {result.fieldBalance.minComplete}–{result.fieldBalance.maxComplete}{" "}
                complete objects/field (largest field{" "}
                {(result.fieldBalance.dominantShare * 100).toFixed(1)}%
                {result.fieldBalance.imbalanceRatio !== null
                  ? `, ${result.fieldBalance.imbalanceRatio.toFixed(1)}× ratio`
                  : ""}
                ).
              </>
            )}
          </p>
          <details>
            <summary>Feature loadings and preprocessing</summary>
            <p>
              {result.runtime}. Component signs make the first maximal-magnitude loading positive
              (relative tie tolerance 1e-12). Fits with ambiguous leading directions are rejected at a
              relative singular-value gap of 1e-8.
            </p>
            <div className="cells-table-scroll">
              <table aria-label="PCA feature loadings">
                <thead>
                  <tr>
                    {[
                      "Ordered feature",
                      "Mean",
                      "Scale",
                      "PC1 loading",
                      "PC2 loading",
                      "Zero",
                      "Null",
                      "Missing",
                    ].map((k) => (
                      <th key={k}>{k}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {result.inputs.map((r, i) => (
                    <tr key={r.table_id}>
                      <td>
                        {i + 1}. {[...new Set(result.features[i].map((f) => f.label))].join(" / ")}
                        <br />
                        <small>{r.report_hash}</small>
                      </td>
                      {[
                        result.means[i],
                        result.scales[i],
                        result.loadings[0][i],
                        result.loadings[1][i],
                        result.counts[i].zero,
                        result.counts[i].null,
                        result.counts[i].missing,
                      ].map((n, j) => (
                        <td key={j}>{n}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p>
              Component variances (sample denominator),{" "}
              {result.variance.map(populationNumber).join(", ")}
            </p>
            {result.fields.map((f, j) => (
              <p key={f.source_id}>
                {f.source_name}, {f.source_id}
                <br />
                {result.features.map((c, i) => (
                  <span key={i}>
                    Feature {i + 1}: {c[j].label}
                    <br />
                  </span>
                ))}
              </p>
            ))}
          </details>
          <details>
            <summary>Inspect PCA score rows</summary>
            <div className="cells-table-scroll">
              <table aria-label="PCA score rows" data-offset={result.offset}>
                <thead>
                  <tr>
                    <th>Field</th>
                    <th>Object</th>
                    <th>PC1</th>
                    <th>PC2</th>
                  </tr>
                </thead>
                <tbody>
                  {result.rows.map((p) => (
                    <tr
                      key={p.key}
                      data-selected={p.key === selectedRowKey}
                      data-source-id={p.target.source_id}
                      data-label={p.target.label}
                    >
                      <td>
                        {p.field}
                        <br />
                        <small>{p.target.source_id}</small>
                      </td>
                      <td>
                        <button disabled={locked} onClick={() => onLocate(p.target)}>
                          Locate #{p.target.label}
                        </button>
                      </td>
                      <td>{p.x}</td>
                      <td>{p.y}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p>
              Scores {result.offset + 1}–{result.offset + result.rows.length} of {result.complete}
            </p>
            {result.complete > 25 && (
              <>
                <button
                  disabled={locked || result.offset === 0}
                  onClick={() => void read(result.id, result.offset - 25)}
                >
                  Previous scores
                </button>
                <button
                  disabled={locked || result.offset + 25 >= result.complete}
                  onClick={() => void read(result.id, result.offset + 25)}
                >
                  Next scores
                </button>
              </>
            )}
          </details>
        </section>
      )}
    </>
  );
}
