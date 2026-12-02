import { useEffect, useRef, useState } from "react";
import type { ObservationFindTarget, ObservationPlotResponse } from "../shared/observation-contracts";
import type { ResearchDesktopApi } from "../shared/research-contracts";
import {
  checkContrastList, checkContrastResult, contrastPrefix, type ContrastDesign,
  type ContrastResult, type SavedContrast,
} from "../shared/paired-replicate-contracts";
import { ScientificNumber } from "./ScientificNumber";

const emptyDesign: ContrastDesign = { name: "", pairing_basis: "", reference_condition: "", comparison_condition: "", pairs: [] };

interface Props {
  api: ResearchDesktopApi;
  plot: ObservationPlotResponse;
  drafts: Map<string, ContrastDesign>;
  disabled: boolean;
  onLocate: (target: ObservationFindTarget) => void;
}

export function StudyPairedConditions({api, plot, drafts, disabled, onLocate}: Props) {
  const [open, setOpen] = useState(false);
  const [design, setDesign] = useState(() => drafts.get(plot.report_hash) ?? emptyDesign);
  const [result, setResult] = useState<ContrastResult | null>(null);
  const [saved, setSaved] = useState<SavedContrast[]>([]);
  const [savedHash, setSavedHash] = useState("");
  const [error, setError] = useState("");
  const [listError, setListError] = useState("");
  const [exportNotice, setExportNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const version = useRef(0);
  const mounted = useRef(false);
  const { table_id, report_hash } = plot;
  const conditions = plot.conditions.map(c => c.condition);
  const replicates = (condition: string) => plot.replicates.filter(r => r.condition === condition).map(r => r.biological_replicate);
  const eligible = conditions.filter(c => replicates(c).length > 0).length >= 2;
  const refs = replicates(design.reference_condition), comps = replicates(design.comparison_condition);
  const fields = new Map(plot.bindings.map(b => [b.result_id, b.source_name]));

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; version.current++; };
  }, []);
  useEffect(() => {
    if (!open || !eligible) return;
    let current = true;
    setListError("");
    void api.execute(contrastPrefix + "list", {table_id, report_hash}).then(raw => {
      if (current) {
        const list = checkContrastList(raw, plot);
        // A save may have completed after this read started.
        setSaved(old => [...list, ...old.filter(item => !list.some(r => r.comparison_sha256 === item.comparison_sha256))]);
      }
    }).catch(e => { if (current) setListError(String(e)); });
    return () => { current = false; };
  }, [api, open, eligible, table_id, report_hash, plot]);

  function edit(next: ContrastDesign) {
    version.current++;
    setExportNotice("");
    drafts.set(report_hash, next);
    setDesign(next);
    setResult(null);
    setSavedHash("");
    setBusy(false);
    setError("");
  }

  async function run(op: "get" | "preview" | "save", sha?: string) {
    const token = ++version.current;
    setExportNotice("");
    setError("");
    setBusy(true);
    if (op === "get") { setResult(null); setSavedHash(""); }
    const submitted = {...design, name: design.name.trim(), pairing_basis: design.pairing_basis.trim()};
    try {
      const raw = await api.execute(contrastPrefix + op, {
        table_id, report_hash, ...(op !== "get" && {design: submitted}), ...(sha && {comparison_sha256: sha}),
      });
      if (!mounted.current || (op !== "save" && token !== version.current)) return;
      const value = checkContrastResult(raw, plot, op === "get" ? undefined : submitted, sha);
      if (op === "get" && saved.find(s => s.comparison_sha256 === sha)?.name !== value.design.name)
        throw new Error("Saved comparison name changed.");
      if (op === "save") {
        setSaved(old => [...old.filter(s => s.comparison_sha256 !== value.comparison_sha256),
          {name: value.design.name, comparison_sha256: value.comparison_sha256}]);
      }
      if (token !== version.current) return;
      setSavedHash(op === "preview" ? "" : value.comparison_sha256);
      drafts.set(report_hash, value.design);
      setDesign(value.design);
      setResult(value);
    } catch (e) {
      if (token === version.current) setError(e instanceof Error ? e.message : "Could not read paired comparison.");
    } finally {
      if (token === version.current) setBusy(false);
    }
  }

  async function exportComparison() {
    if (!api.exportPairedComparison || !savedHash || savedHash !== result?.comparison_sha256) return;
    const token = ++version.current;
    setBusy(true);
    setError("");
    setExportNotice("");
    try {
      const receipt = await api.exportPairedComparison({table_id, report_hash, comparison_sha256: savedHash});
      if (token === version.current) setExportNotice(receipt ? `Saved ${receipt.basename}.` : "Export cancelled.");
    } catch (e) {
      if (token === version.current) setError(e instanceof Error ? e.message : "Comparison export failed.");
    } finally {
      if (token === version.current) setBusy(false);
    }
  }

  const ready = !!design.name.trim() && !!design.pairing_basis.trim() && design.pairs.length > 0;
  return <section className="cells-details cells-populations" aria-label="Paired replicate comparison">
    <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>Paired conditions</button>
    {open && (!eligible ? <p className="cells-hint">Pairing requires two distinct conditions with assigned biological replicates in this saved table.
      {" "}{plot.images.filter(i => i.biological_replicate === null).length} fields have no assigned biological replicate.</p> : <>
      <p>Declare pairs using your experimental records. Each complete pair contributes one difference.</p>
      {listError && <p role="alert">{listError}</p>}
      <fieldset disabled={disabled} aria-label="Comparison design" className="cells-builder cells-declaration-grid">
        <label>Saved comparisons<select value={savedHash} onChange={e => {
          if (e.target.value) void run("get", e.target.value);
          else edit(emptyDesign);
        }}><option value="">New comparison</option>{saved.map(s =>
          <option key={s.comparison_sha256} value={s.comparison_sha256}>{s.name} · {s.comparison_sha256.slice(0, 8)}</option>)}</select></label>
        {(["reference", "comparison"] as const).map(side => {
          const key = `${side}_condition` as const;
          const other = side === "reference" ? design.comparison_condition : design.reference_condition;
          return <label key={key}>{side === "reference" ? "Reference condition" : "Comparison condition"}
            <select value={design[key]} onChange={e => edit({...design, [key]: e.target.value, pairs: []})}>
              <option value="">Choose condition</option>
              {conditions.map(c => <option key={c} value={c} disabled={c === other || !replicates(c).length}>{c}</option>)}
            </select></label>;
        })}
        {design.reference_condition && design.comparison_condition && <>
          {refs.map(ref => <label key={ref}>Pair {ref}
            <select value={design.pairs.find(p => p.reference_replicate === ref)?.comparison_replicate ?? ""}
              onChange={e => {
                const pairs = design.pairs.filter(p => p.reference_replicate !== ref);
                if (e.target.value) pairs.push({reference_replicate: ref, comparison_replicate: e.target.value});
                edit({...design, pairs});
              }}>
              <option value="">Unpaired</option>
              {comps.map(c => <option key={c} value={c} disabled={design.pairs.some(p => p.reference_replicate !== ref && p.comparison_replicate === c)}>{c}</option>)}
            </select></label>)}
          <p>Unpaired replicates · Reference {refs.length - design.pairs.length} · Comparison {comps.length - design.pairs.length}<br/>
            Fields without a biological replicate · Reference {plot.conditions.find(c => c.condition === design.reference_condition)?.unassigned_image_count}
            {" · "}Comparison {plot.conditions.find(c => c.condition === design.comparison_condition)?.unassigned_image_count}</p>
          <label>Comparison name<input value={design.name} maxLength={128} onChange={e => edit({...design, name: e.target.value})}/></label>
          <label>Pairing rationale<textarea rows={2} maxLength={512} value={design.pairing_basis} onChange={e => edit({...design, pairing_basis: e.target.value})}/></label>
        </>}
      </fieldset>
      <div className="research-actions">
        <button disabled={disabled || busy || !ready} onClick={() => void run("preview")}>Preview comparison</button>
        <button disabled={disabled || busy || !result || !!savedHash} onClick={() => result && void run("save", result.comparison_sha256)}>Save comparison</button>
      </div>
      {busy && <p role="status">Reading paired comparison…</p>}
      {error && <p role="alert">{error}</p>}
      {result && <section aria-label="Comparison results" data-comparison-sha256={result.comparison_sha256}>
        <h4>{result.design.name}</h4>
        {savedHash && <div>
          <button disabled={disabled || busy || !api.exportPairedComparison} onClick={() => void exportComparison()}>Export paired comparison…</button>
          <p className="cells-hint">Save the comparison JSON beside the folder from “Export cell table…”. The table readers use both files and this saved comparison SHA-256.</p>
          <code>{savedHash}</code>
          {exportNotice && <p role="status">{exportNotice}</p>}
        </div>}
        <p>Equal-weight mean difference · <span data-mean-difference={result.summary.mean_difference}><ScientificNumber value={result.summary.mean_difference}/></span>
          {" "}{result.unit} · {result.summary.complete_pairs} complete of {result.summary.declared_pairs} declared pairs</p>
        <div className="cells-table-scroll"><table>
          <caption>Comparison minus reference ({result.unit})</caption>
          <thead><tr><th>Reference replicate</th><th>Reference mean</th><th>Comparison replicate</th><th>Comparison mean</th><th>Difference</th><th>Contributing fields</th></tr></thead>
          <tbody>{result.pairs.map(row => <tr key={row.reference_replicate}><th scope="row">{row.reference_replicate}</th>
            <td><ScientificNumber value={row.reference_mean}/></td><td>{row.comparison_replicate}</td>
            <td><ScientificNumber value={row.comparison_mean}/></td><td><ScientificNumber value={row.difference}/></td>
            <td><details><summary>Fields ({row.reference_fields.length + row.comparison_fields.length})</summary>
              {(["reference", "comparison"] as const).map(side => row[`${side}_fields`].map(f =>
                <div key={f.result_id}>{side === "reference" ? "Reference" : "Comparison"} · {fields.get(f.result_id)} · Mean <ScientificNumber value={f.field_mean}/>
                  {" · "}{f.finite_objects}/{f.total_objects} finite objects · {f.null_objects} null · {f.missing_objects} missing
                  {f.example_label !== null && <button disabled={disabled} data-example-result={f.result_id}
                    onClick={() => onLocate({source_id: f.source_id, result_id: f.result_id, revision_hash: f.revision_hash, label: f.example_label!})}>
                    Locate example #{f.example_label}</button>}</div>))}
            </details></td></tr>)}</tbody>
        </table></div>
      </section>}
    </>)}
  </section>;
}
