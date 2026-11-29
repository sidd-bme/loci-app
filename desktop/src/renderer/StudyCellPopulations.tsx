import { useEffect, useRef, useState } from "react";
import type { ResearchDesktopApi } from "../shared/research-contracts";
import { observationRowKey, type ObservationPlotResponse, type ObservationRow } from "../shared/observation-contracts";
import {
  CELL_POPULATION_PAGE_SIZE,
  CELL_POPULATION_PREFIX,
  checkedCellPopulationList,
  checkedCellPopulationPage,
  checkedCellPopulationPreview,
  type CellPopulationListItem,
  type CellPopulationPage,
  type CellPopulationPreview,
} from "../shared/observation-population-contracts";
import { ScientificNumber } from "./ScientificNumber";

interface Props {
  api: ResearchDesktopApi;
  plot: ObservationPlotResponse;
  active: boolean;
  disabled: boolean;
  onLocateMember: (row: ObservationRow) => void;
}

function RangeSummary({ value }: { value: CellPopulationPreview }) {
  const { range, counts } = value;
  return (
    <div className="cells-population-summary" data-population-count={counts.members}>
      <p>
        <strong>{counts.members.toLocaleString()} of {counts.finite.toLocaleString()} finite values in range</strong>
        {" · "}{counts.null.toLocaleString()} null · {counts.missing.toLocaleString()} missing
      </p>
      <p className="cells-hint">
        Inclusive interval [{String(range.minimum)}, {String(range.maximum)}] source-intensity.
        {counts.finite === 0 ? " This table has no finite raw means." :
          counts.members === 0 ? " No measurements fall in this interval." : ""}
      </p>
    </div>
  );
}

const message = (error: unknown) => error instanceof Error
  ? error.message.replace(/^Error invoking remote method '[^']+':\s*/u, "")
  : "The cell population operation could not be completed.";

export function StudyCellPopulations({ api, plot, active, disabled, onLocateMember }: Props) {
  const [open, setOpen] = useState(false);
  const [saved, setSaved] = useState<CellPopulationListItem[]>([]);
  const [selected, setSelected] = useState<CellPopulationPage | null>(null);
  const [draft, setDraft] = useState({ name: "", minimum: "", maximum: "" });
  const [preview, setPreview] = useState<CellPopulationPreview | null>(null);
  const [working, setWorking] = useState("");
  const [listLoading, setListLoading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [listVersion, setListVersion] = useState(0);
  const operation = useRef<symbol | null>(null);
  const mounted = useRef(false);
  const activeRef = useRef(active);
  activeRef.current = active;

  const { table_id, report_hash } = plot;
  const table = { table_id, report_hash };
  const fields = new Map(plot.bindings.map(binding => [binding.result_id, binding.source_name]));
  const locked = disabled || Boolean(working) || listLoading || !active;
  const canPreview = draft.minimum !== "" && draft.maximum !== "";
  const parsedRange = { minimum: Number(draft.minimum), maximum: Number(draft.maximum) };

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; operation.current = null; };
  }, []);

  useEffect(() => {
    if (!open || !active) return;
    let valid = true;
    setListLoading(true);
    void api.execute(CELL_POPULATION_PREFIX + "list", { table_id, report_hash })
      .then(value => {
        if (valid) setSaved(checkedCellPopulationList(value, plot));
      }).catch(caught => {
        if (valid) setError(message(caught));
      }).finally(() => {
        if (valid) setListLoading(false);
      });
    return () => { valid = false; };
  }, [active, api, open, plot, table_id, report_hash, listVersion]);

  const run = async (progress: string, work: (current: () => boolean) => Promise<void>) => {
    if (locked || operation.current) return;
    const key = Symbol();
    operation.current = key;
    const current = () => mounted.current && activeRef.current && operation.current === key;
    setWorking(progress);
    setError("");
    setNotice("");
    try {
      await work(current);
    } catch (caught) {
      if (current()) setError(message(caught));
    } finally {
      if (mounted.current && operation.current === key) {
        operation.current = null;
        setWorking("");
      }
    }
  };

  const changeDraft = (key: keyof typeof draft, value: string) => {
    setDraft(old => ({ ...old, [key]: value }));
    setError("");
    setNotice("");
    if (key !== "name") setPreview(null);
  };

  const evaluate = () => run("Previewing range", async current => {
    setPreview(null);
    const { minimum, maximum } = parsedRange;
    if (!canPreview || !Number.isFinite(minimum) || !Number.isFinite(maximum) || minimum > maximum)
      throw new Error("Enter two finite bounds with the lower bound first.");
    const value = await api.execute(CELL_POPULATION_PREFIX + "preview", { ...table, minimum, maximum });
    if (current()) setPreview(checkedCellPopulationPreview(value, plot, parsedRange));
  });

  const save = () => run("Saving population", async current => {
    if (!preview || !draft.name.trim()) return;
    const { minimum, maximum } = preview.range;
    const name = draft.name.trim();
    const value = await api.execute(CELL_POPULATION_PREFIX + "save", {
      ...table, name, minimum, maximum, membership_sha256: preview.membership_sha256,
    });
    if (!current()) return;
    const page = checkedCellPopulationPage(value, plot, 0);
    if (page.record.name !== name || page.record.membership_sha256 !== preview.membership_sha256 ||
        page.record.range.minimum !== minimum || page.record.range.maximum !== maximum)
      throw new Error("The saved population differs from the previewed range.");
    setSelected(page);
    setPreview(null);
    setListVersion(version => version + 1);
    setNotice(`Saved ${name}.`);
  });

  const reopen = (id: string, offset = 0) => run("Opening population members", async current => {
    if (!id) { setSelected(null); return; }
    const value = await api.execute(CELL_POPULATION_PREFIX + "get", {
      ...table, population_id: id, offset, limit: CELL_POPULATION_PAGE_SIZE,
    });
    if (current()) setSelected(checkedCellPopulationPage(value, plot, offset, id));
  });

  const exportMembership = () => run("Exporting membership", async current => {
    if (!selected || !api.exportCellPopulation) return;
    const receipt = await api.exportCellPopulation({
      ...table, population_id: selected.population_id, population_sha256: selected.record.population_sha256,
    });
    if (current() && receipt) setNotice(`Exported membership to ${receipt.basename}.`);
  });

  return (
    <section className="cells-populations" aria-label="Cell populations">
      <button type="button" aria-expanded={open} onClick={() => setOpen(value => !value)}>
        Cell populations
      </button>
      {open && (
        <div className="cells-population-body" aria-busy={Boolean(working) || listLoading}>
          <p className="cells-hint">
            Define a descriptive population from the saved raw {plot.endpoint.compartment} means
            for {plot.declaration.channel}. Membership is tied to this table and cannot establish a biological phenotype.
          </p>
          <form onSubmit={event => { event.preventDefault(); void evaluate(); }}>
            <div className="cells-population-inputs">
              <label>Lower bound
                <input type="number" step="any" value={draft.minimum} disabled={locked}
                  onChange={event => changeDraft("minimum", event.target.value)} />
              </label>
              <label>Upper bound
                <input type="number" step="any" value={draft.maximum} disabled={locked}
                  onChange={event => changeDraft("maximum", event.target.value)} />
              </label>
              <button type="submit" disabled={locked || !canPreview}>Preview range</button>
            </div>
          </form>
          {preview && (
            <>
              <RangeSummary value={preview} />
              <form className="cells-population-inputs" onSubmit={event => { event.preventDefault(); void save(); }}>
                <label>Population name
                  <input value={draft.name} maxLength={128} disabled={locked}
                    onChange={event => changeDraft("name", event.target.value)} />
                </label>
                <button type="submit" disabled={locked || !draft.name.trim()}>Save population</button>
              </form>
            </>
          )}
          {saved.length > 0 && (
            <div className="cells-population-inputs">
              <label>Saved population
                <select value={selected?.population_id ?? ""} disabled={locked}
                  onChange={event => void reopen(event.target.value)}>
                  <option value="">Choose from this table</option>
                  {saved.map(item => <option key={item.population_id} value={item.population_id}>
                    {item.name} · {item.population_id.slice(0, 8)}
                  </option>)}
                </select>
              </label>
              {selected && api.exportCellPopulation && (
                <button type="button" disabled={locked} onClick={() => void exportMembership()}>Export membership…</button>
              )}
            </div>
          )}
          {(working || listLoading) && <p role="status">{working || "Loading saved populations"}…</p>}
          {error && <p role="alert">{error}</p>}
          {notice && <p role="status">{notice}</p>}
          {selected && (
            <section aria-label="Saved population members" data-population-id={selected.population_id}>
              <h3>{selected.record.name}</h3>
              <RangeSummary value={selected.record} />
              <details className="cells-details">
                <summary>Saved field mappings and counts</summary>
                <p className="cells-hint">Table SHA-256 {report_hash}</p>
                <ul className="cells-population-field-counts">
                  {selected.record.fields.map(field => (
                    <li key={field.result_id}>
                      {fields.get(field.result_id)} · {" "}
                      {field.feature.channel_index === null ? "" : `C${field.feature.channel_index + 1} · `}
                      {field.feature.channel_name} · rev {field.revision_hash.slice(0, 8)} · {" "}
                      {field.counts.members} in range of {field.counts.finite} finite · {field.counts.null} null · {field.counts.missing} missing
                    </li>
                  ))}
                </ul>
              </details>
              {selected.rows.length > 0 && (
                <>
                  <div className="cells-table-scroll" role="region" aria-label="Population member rows" tabIndex={0}>
                    <table className="cells-population-members">
                      <thead><tr><th scope="col">Object</th><th scope="col">Field</th><th scope="col">Raw mean</th><th scope="col">Image</th></tr></thead>
                      <tbody>
                        {selected.rows.map(row => (
                          <tr key={observationRowKey(row)} data-population-member={observationRowKey(row)}>
                            <th scope="row">#{row.label}</th>
                            <td><span className="cells-field-name" title={fields.get(row.result_id)}>{fields.get(row.result_id)}</span></td>
                            <td><ScientificNumber value={row.value} /></td>
                            <td>
                              <button type="button" disabled={locked} onClick={() => onLocateMember(row)}
                                aria-label={`Locate member #${row.label} from ${fields.get(row.result_id)}`}>
                                Locate in image
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <nav className="cells-pagination" aria-label="Population member pagination">
                    <span>Members {selected.offset + 1}–{selected.offset + selected.rows.length} of {selected.record.counts.members}</span>
                    <div className="cells-pagination-controls">
                      <button type="button" disabled={locked || selected.offset === 0}
                        onClick={() => void reopen(selected.population_id, selected.offset - CELL_POPULATION_PAGE_SIZE)}>Previous</button>
                      <button type="button" disabled={locked || selected.offset + selected.rows.length >= selected.record.counts.members}
                        onClick={() => void reopen(selected.population_id, selected.offset + CELL_POPULATION_PAGE_SIZE)}>Next</button>
                    </div>
                  </nav>
                </>
              )}
            </section>
          )}
        </div>
      )}
    </section>
  );
}
