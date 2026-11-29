import { useEffect, useState } from "react";
import type { ResearchDesktopApi } from "../shared/research-contracts";
import { storageCategories, type StudyStorageInventory } from "../shared/study-storage";
import "./StudyStoragePanel.css";

const roleLabels: Record<string, string> = {
  histology: "Histology", matrix: "Count matrix", positions: "Tissue positions", scalefactors: "Scale factors",
};

function formatBytes(bytes: number): string {
  const units = ["B", "KiB", "MiB", "GiB", "TiB", "PiB"];
  const unit = bytes === 0 ? 0 : Math.min(units.length - 1, Math.floor(Math.log2(bytes) / 10));
  return `${(bytes / 1024 ** unit).toLocaleString(undefined, { maximumFractionDigits: 2 })} ${units[unit]}`;
}

function Bytes({ value }: { value: number }) {
  return <span className="study-storage-bytes" title={`${value.toLocaleString()} bytes`}>{formatBytes(value)}</span>;
}

export function StudyStoragePanel({ api, projectId, active }: {
  api: Pick<ResearchDesktopApi, "getStudyStorage">;
  projectId: string;
  active: boolean;
}) {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<StudyStorageInventory | "loading" | "error">("loading");
  useEffect(() => {
    if (!active || !api.getStudyStorage) return;
    let current = true;
    setState("loading");
    void api.getStudyStorage(projectId).then((report) => {
      if (current) setState(report.project_id === projectId ? report : "error");
    }, () => {
      if (current) setState("error");
    });
    return () => { current = false; };
  }, [active, api, projectId, attempt]);

  return <section className="research-panel study-storage-panel" aria-labelledby="study-storage-title">
    <div className="study-storage-header">
      <h2 id="study-storage-title">Study storage</h2>
      <button type="button" disabled={state === "loading"} onClick={() => setAttempt(value => value + 1)}>
        Refresh storage
      </button>
    </div>
    {state === "loading" ? <p role="status">Reading study storage…</p>
      : state === "error" ? <p role="alert">Study storage is unavailable. Refresh after any active study changes finish.</p>
        : <StorageDetails inventory={state} />}
  </section>;
}

function StorageDetails({ inventory }: { inventory: StudyStorageInventory }) {
  const linked = inventory.linked_inputs;
  return <>
    {inventory.scan_incomplete && <p role="status">
      The folder scan is partial. It may have reached a scan limit, skipped inaccessible or linked entries,
      or overlapped with a change. {inventory.skipped_entries > 0 && `${inventory.skipped_entries} entries or subtrees skipped.`}
    </p>}
    {inventory.metadata_incomplete && <p role="status">
      The metadata scan reached its limits. External input totals and largest references are partial.
    </p>}
    <h3>Study folder</h3>
    <dl className="study-storage-totals">
      <div className="study-storage-total"><dt>{inventory.scan_incomplete ? "Observed total" : "Total"}</dt>
        <dd><Bytes value={inventory.study_bytes} /></dd></div>
      {(Object.keys(storageCategories) as Array<keyof typeof storageCategories>).map(category => (
        <div key={category}><dt>{storageCategories[category]}</dt><dd><Bytes value={inventory.categories[category]} /></dd></div>
      ))}
    </dl>
    <p>Logical bytes are file lengths. Hard-linked names count separately. Filesystem free space can differ.</p>
    <p>The database includes its internal indexes and {inventory.job_records.toLocaleString()} job records.
      Shared app models and app-wide recovery storage are outside the study folder.</p>

    <h3>Registered external inputs</h3>
    <dl className="study-storage-totals">
      <div><dt>Known sizes across {(linked.registrations - linked.unknown_sizes).toLocaleString()} registrations</dt>
        <dd><Bytes value={linked.known_bytes} /></dd></div>
      {linked.unknown_sizes > 0 && <div><dt>Registrations with unknown size</dt><dd>{linked.unknown_sizes.toLocaleString()}</dd></div>}
    </dl>
    <p>Sizes come from registrations, including offline inputs. A file registered more than once can appear more than once.</p>
    {linked.largest.length > 0 && <details>
      <summary>Largest registered external inputs</summary>
      <dl className="study-storage-totals">
        {linked.largest.map(item => <div key={`${item.id}:${item.role ?? ""}`}>
          <dt>{item.label}{item.role && ` · ${roleLabels[item.role]}`}<small>{item.id}</small></dt>
          <dd><Bytes value={item.bytes} /></dd>
        </div>)}
      </dl>
    </details>}
    {inventory.largest_managed_originals.length > 0 && <details>
      <summary>Largest managed CytAssist originals</summary>
      <dl className="study-storage-totals">
        {inventory.largest_managed_originals.map(item => <div key={`${item.sections[0].id}:${item.sections[0].role}`}>
          <dt>{item.sections.map(section => <span key={`${section.id}:${section.role}`}>
            {section.label} · {roleLabels[section.role ?? ""]}<small>{section.id}</small>
          </span>)}{item.references > item.sections.length && <small>{item.references - item.sections.length} more references</small>}</dt>
          <dd><Bytes value={item.bytes} /></dd>
        </div>)}
      </dl>
    </details>}
    {inventory.largest_results.length > 0 && <details>
      <summary>Largest saved result references</summary>
      <p>Declared array and object index sizes per result. Revisions can share files that count once in the study total.</p>
      <dl className="study-storage-totals">
        {inventory.largest_results.map(result => <div key={result.id}>
          <dt>{result.source_label}<small>Result {result.id} · {result.files} files</small></dt>
          <dd><Bytes value={result.bytes} /></dd>
        </div>)}
      </dl>
    </details>}
  </>;
}
