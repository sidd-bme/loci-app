import { useEffect, useState } from "react";
import type { ResearchDesktopApi } from "../shared/research-contracts";
import {
  comparedResultFiles,
  storageCategories,
  trainingBreakdown,
  trainingSubcategories,
  type StudyStorageInventory,
} from "../shared/study-storage";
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

function fileCount(count: number) {
  return `${count.toLocaleString()} ${count === 1 ? "file" : "files"}`;
}

function exactBytes(count: number) {
  return `${count.toLocaleString()} ${count === 1 ? "byte" : "bytes"}`;
}

function SavedResultFiles({ inventory }: { inventory: StudyStorageInventory }) {
  const comparison = comparedResultFiles(inventory);
  if (!comparison) {
    const report = inventory.artifact_reconciliation;
    const reason = report?.status === "unavailable" ? report.reason : null;
    return <p role="status">Saved result file comparison unavailable. {
      reason === "conflicting_sizes" ? "Saved results disagree about a file’s size."
        : reason === "invalid_metadata" ? "Some study records are invalid."
          : reason === "metadata_limit" ? "The metadata scan reached its limit."
            : "Refresh storage after study changes finish."
    }</p>;
  }
  const { declared, matched, missing, size_mismatch: different, outside_results: outside } = comparison;
  const shared = comparison.shared_files;
  return <>
    {declared.files === 0 && <p>No saved results declare arrays, tiles or object indexes.</p>}
    {(declared.files > 0 || outside.files > 0) && <dl className="study-storage-totals study-storage-comparison">
      {declared.files > 0 && <div>
        <dt>Matching names and sizes</dt>
        <dd>{matched.files.toLocaleString()} of {fileCount(declared.files)}</dd>
      </div>}
      {missing.files > 0 && <div>
        <dt className="study-storage-issue">Missing · {fileCount(missing.files)}</dt>
        <dd><Bytes value={missing.bytes} /> declared</dd>
      </div>}
      {different.files > 0 && <div>
        <dt className="study-storage-issue">Size differs · {fileCount(different.files)}</dt>
        <dd>{exactBytes(different.declared_bytes)} declared<br />
          {exactBytes(different.observed_bytes)} observed</dd>
      </div>}
      {outside.files > 0 && <div>
        <dt>Outside saved results · {fileCount(outside.files)}</dt>
        <dd><Bytes value={outside.bytes} /> observed</dd>
      </div>}
    </dl>}
    {declared.files > 0 && <p>
      Saved results declare <Bytes value={declared.bytes} /> in arrays, tiles and object indexes.
      {shared > 0 && ` This total counts ${fileCount(shared)} shared across results once.`}
      {" "}File contents were not checked.
    </p>}
    {outside.files > 0 && <p>Other study records or active jobs may use files outside saved results.
      Keep these files in place.</p>}
  </>;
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
  const training = trainingBreakdown(inventory);
  return <>
    {inventory.scan_incomplete && <p role="status">
      The folder scan is partial. It may have reached a scan limit, skipped inaccessible or linked entries,
      or overlapped with a change. {inventory.skipped_entries > 0 && `${inventory.skipped_entries} entries or subtrees skipped.`}
    </p>}
    {inventory.metadata_incomplete && <p role="status">
      Study metadata is incomplete. External input totals and largest references may be partial.
    </p>}
    <h3>Saved result files</h3>
    <SavedResultFiles inventory={inventory} />
    <h3>Study folder</h3>
    <dl className="study-storage-totals">
      <div className="study-storage-total"><dt>{inventory.scan_incomplete ? "Observed total" : "Total"}</dt>
        <dd><Bytes value={inventory.study_bytes} /></dd></div>
      {(Object.keys(storageCategories) as Array<keyof typeof storageCategories>).map(category => {
        const value = inventory.categories[category];
        if (typeof value !== "number") return null;
        if (category === "training" && (!Number.isSafeInteger(value) || value < 0)) return null;
        return <div key={category}>
          <dt>
            {storageCategories[category]}
            {category === "training" && training && value > 0 && (
              (Object.keys(trainingSubcategories) as Array<keyof typeof trainingSubcategories>).map(part => (
                <small key={part}>{trainingSubcategories[part]} · <Bytes value={training[part]} /></small>
              ))
            )}
          </dt>
          <dd><Bytes value={value} /></dd>
        </div>;
      })}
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
          <dt>{item.label}{item.role && `, ${roleLabels[item.role]}`}<small>{item.id}</small></dt>
          <dd><Bytes value={item.bytes} /></dd>
        </div>)}
      </dl>
    </details>}
    {inventory.largest_managed_originals.length > 0 && <details>
      <summary>Largest managed CytAssist originals</summary>
      <dl className="study-storage-totals">
        {inventory.largest_managed_originals.map(item => <div key={`${item.sections[0].id}:${item.sections[0].role}`}>
          <dt>{item.sections.map(section => <span key={`${section.id}:${section.role}`}>
            {section.label}, {roleLabels[section.role ?? ""]}<small>{section.id}</small>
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
          <dt>{result.source_label}<small>Result {result.id}, {result.files} files</small></dt>
          <dd><Bytes value={result.bytes} /></dd>
        </div>)}
      </dl>
    </details>}
  </>;
}
