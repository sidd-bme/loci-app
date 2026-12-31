import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ResearchDesktopApi, ResearchResult, ResearchSnapshot } from "../shared/research-contracts";
import { isAgentTriaged, researcherReviewed, resultReviewState } from "./ResearchReviewHistory";
import { resultKey } from "./ResultChoicePage";
import { displayMeasurementUnit } from "./measurement-unit";
import { isContinuousVolume } from "./result-presentation";
import { ScientificNumber, ScientificNumberRow } from "./ScientificNumber";
import { LocateFixed } from "lucide-react";
import { WorkbenchFilename } from "./WorkbenchFilename";
import { resultTitle } from "./result-title";
import { studyImageName, useStudyRevisions } from "./study-result-choices";
import "./StudySummaryExport.css";

type ImageMean = {
  source_id: string; result_id: string; revision: string; sample_revision: number | null;
  n_objects: number; mean: number | null;
};
type StudySummary = {
  purpose: "provisional" | "reviewed"; unit: string | null;
  measure_kind?: string | null; images_only: boolean; images: ImageMean[];
  record_audit: { result_id: string; source_id: string; revision_hash: string;
    excluded: boolean; review: ResearchResult["review"] }[];
  summaries: {
    condition: string; mean: number | null; sd: number | null;
    n_objects: number; n_images: number; n_biological_replicates: number; unassigned_images: number;
  }[];
};

// The exporter writes unchanged native colours, so scalar displays and crops
// cannot stand in for the source. The engine rechecks the actual pixels.
function outlineResults(snapshot: ResearchSnapshot) {
  const sources = new Map(snapshot.sources.map(source => [source.id, source]));
  return new Set(snapshot.results.filter(row => {
    const source = sources.get(row.source_id);
    const plane = row.selection;
    const size = source?.metadata.dimensions;
    return source?.metadata.sample_semantics === "RGB" &&
      (!source.metadata.channel_dtypes?.length || ["uint8", "|u1"].includes(source.metadata.channel_dtypes[0])) &&
      row.schema !== "loci.research-result/v2" && row.arrays?.labels?.shape?.length === 2 &&
      plane && plane.x === 0 && plane.y === 0 && plane.level === 0 && plane.c === 0 && plane.z_stop == null &&
      plane.width === size?.x && plane.height === size.y && plane.width * plane.height <= 16 * 1024 ** 2;
  }).map(row => row.id));
}

function summaryMethod(row: ResearchResult) {
  if (row.kind === "segmentation" && (row.trained_model_name || row.method_label === "Loci trained cell model")) {
    // The saved name is user editable and can even match a built-in method.
    if (!row.trained_model_name || !/^[a-f0-9]{64}$/.test(row.trained_model_sha256 ?? "")) return null;
    return { key: `model:${row.trained_model_sha256}`, title: `Model “${row.trained_model_name}”` };
  }
  const title = resultTitle(row);
  return { key: title, title };
}

function summaryScope(snapshot: ResearchSnapshot, selected: ResearchResult[]) {
  const samples = new Map(snapshot.samples.map(sample => [sample.id, sample]));
  const active = selected.filter(row => resultReviewState(row) !== "excluded");
  const purpose = selected.some(row => resultReviewState(row) === "pending" || !samples.has(row.source_id))
    ? "provisional" : "reviewed";
  const problem = selected.some(row => row.schema === "loci.research-result/v2")
    ? "Use Export tables for large results."
    : selected.some(row => !measured(row)) ? "Choose results with object measurements."
    : selected.some(isAgentTriaged) ? "An agent triaged this result. A researcher can review it in Details."
    : new Set(selected.map(row => row.source_id)).size !== selected.length ? "Choose one revision per image."
    : selected.length && !active.length ? "All selected results are excluded." : "";
  const key = JSON.stringify([snapshot.project.project_id, selected.map(row => [
    resultKey(row), row.source_id, row.source_sha256, row.review, samples.get(row.source_id),
  ])]);
  return { purpose, active, samples, key, problem };
}

function measured(row: ResearchResult) {
  return !isContinuousVolume(row) && !["annotation-reference", "annotation-agreement", "processed",
    "tracking", "temporal-tracking", "colocalisation"].includes(row.kind) &&
    (row.object_count > 0 || !!row.arrays?.labels);
}

function matches(summary: StudySummary, selection: ResearchResult[], scope: ReturnType<typeof summaryScope>) {
  const { active, samples, purpose } = scope;
  return summary.purpose === purpose && summary.record_audit?.length === selection.length &&
    summary.record_audit.every((audit, index) => {
      const row = selection[index];
      return audit.result_id === row.id && audit.revision_hash === row.revision_hash &&
        audit.source_id === row.source_id && audit.excluded === (resultReviewState(row) === "excluded") &&
        (audit.review?.disposition ?? "pending") === resultReviewState(row) &&
        audit.review?.event_id === row.review?.event_id && audit.review?.actor === row.review?.actor;
    }) && summary.images?.length === active.length && summary.images.every((image, index) => {
      const row = active[index];
      return image.result_id === row.id && image.revision === row.revision_hash &&
        image.source_id === row.source_id && image.n_objects === row.object_count &&
        image.sample_revision === (samples.get(row.source_id)?.revision ?? null);
    });
}

function NumberValue({ value }: { value: number | null }) {
  return value === null ? <span aria-label="Not estimable">—</span> : <ScientificNumber value={value} />;
}

type ImageLinks = {
  onShowResult?: (result: ResearchResult) => void;
  shownResult?: ResearchResult | null;
  navigationBusy?: boolean;
};

function SummaryValues({ data, snapshot, active, onSamples, onShowResult, shownResult, navigationBusy }: ImageLinks & {
  data: StudySummary; snapshot: ResearchSnapshot; active: ResearchResult[]; onSamples: () => void;
}) {
  const region = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const node = region.current;
    if (node?.getClientRects().length) {
      node.focus({ preventScroll: true });
      node.scrollIntoView({ block: "nearest" });
    }
  }, [data]);
  const measure = data.measure_kind === "area" || data.measure_kind === "volume" ? " " + data.measure_kind : "";
  const unit = data.unit ? " (" + displayMeasurementUnit(data.unit) + ")" : "";
  const excluded = data.record_audit.length - data.images.length;
  const assigned = data.summaries.some(row => row.n_biological_replicates);
  const unassigned = data.summaries.reduce((sum, row) => sum + row.unassigned_images, 0);
  const total = data.images.reduce((sum, row) => sum + row.n_objects, 0);
  const first = active.length ? summaryMethod(active[0]) : null;
  const common = first && active.every(row => summaryMethod(row)?.key === first.key) ? first.title : null;
  const table = <div className="research-result-table" role="region" aria-label="Image measurements" tabIndex={0}>
    <table aria-label="Image means">
      <thead><tr><th>Image</th><th>Objects</th><th>Mean{measure}{unit}</th></tr></thead>
      <tbody>{data.images.map((image, index) => {
        // matches() verifies the ordered image, result, sample and review bindings.
        const result = active[index];
        const name = studyImageName(snapshot.sources, image.source_id);
        const shown = shownResult && resultKey(shownResult) === resultKey(result);
        return <ScientificNumberRow key={image.result_id}>
          <th scope="row">{onShowResult && result.source_sha256 ?
            <button type="button" className="study-image-link" aria-label={`Show result on ${name}`}
              title={`${name}, ${resultTitle(result)}`} aria-current={shown || undefined}
              disabled={navigationBusy} onClick={() => onShowResult(result)}>
              <WorkbenchFilename name={name} showTitle={false} /><LocateFixed size={14} aria-hidden />
            </button> : name}</th>
          <td>{image.n_objects.toLocaleString()}</td><td><NumberValue value={image.mean} /></td>
        </ScientificNumberRow>;
      })}</tbody>
    </table>
  </div>;
  return <section ref={region} tabIndex={-1} className="study-means" aria-label="Measurement summary">
    <h2>{data.purpose === "provisional" ? "Provisional summary" : "Measurement summary"}</h2>
    <p>{common && `${common}, `}{total.toLocaleString()} {total === 1 ? "object" : "objects"} in {active.length.toLocaleString()} {active.length === 1 ? "image" : "images"}</p>
    {excluded > 0 && <p>{excluded} excluded</p>}
    {data.summaries.map(row => <section key={row.condition}>
      <h4>{row.condition}</h4>
      <dl>
        <div><dt>Mean{measure}{unit}</dt><dd><NumberValue value={row.mean} /></dd></div>
        <div><dt>SD{unit}</dt><dd><NumberValue value={row.sd} /></dd></div>
        <div><dt>Biological replicates</dt><dd>{row.n_biological_replicates}</dd></div>
      </dl>
    </section>)}
    {assigned ? <details><summary>Image means ({data.images.length})</summary>{table}</details> : table}
    {(data.images_only || unassigned > 0) && <>
      <p>{data.images_only ? "Assign samples to calculate condition means."
        : `${unassigned} ${unassigned === 1 ? "image has" : "images have"} no replicate assignment. Condition means use assigned images only.`}</p>
      <button type="button" onClick={onSamples}>Open Samples</button>
    </>}
  </section>;
}

export function StudySummaryExport({ api, snapshot, busy, report, onBusyChange, refresh, onSamples, onExportTables,
  onShowResult, shownResult, navigationBusy }: ImageLinks & {
  api: ResearchDesktopApi; snapshot: ResearchSnapshot; busy: boolean;
  report: <T>(work: () => Promise<T>, fallback: string) => Promise<T | undefined>;
  onBusyChange: (value: boolean) => void; refresh: () => Promise<void>;
  onSamples: () => void; onExportTables?: (selection: ResearchResult[]) => void;
}) {
  const revisions = useStudyRevisions(snapshot);
  const inFlight = useRef(false);
  const perform = async (work: () => Promise<void>) => {
    if (busy || inFlight.current) return;
    inFlight.current = true;
    onBusyChange(true);
    try { await work(); } finally { inFlight.current = false; onBusyChange(false); }
  };
  const [keys, setKeys] = useState<string[]>([]);
  const [summary, setSummary] = useState<{ key: string; data: StudySummary } | null>(null);
  const [batchExportMode, setBatchExportMode] = useState<"bundles" | "bundles+summary" | "summary-only">("bundles+summary");
  const [reviewPackageLabel, setReviewPackageLabel] = useState("");
  const [reviewPackageReceipt, setReviewPackageReceipt] = useState("");
  const selection = useMemo(() => {
    const byKey = new Map(revisions.map(({ item }) => [resultKey(item), item]));
    return keys.flatMap(key => byKey.get(key) ?? []);
  }, [keys, revisions]);
  const selected = useMemo(() => new Set(keys), [keys]);
  const scope = useMemo(() => summaryScope(snapshot, selection), [snapshot, selection]);
  const stale = selection.length !== keys.length;
  const locked = busy || stale || !selection.length;
  const reviewed = selection.every(researcherReviewed);
  const outlines = useMemo(() => outlineResults(snapshot), [snapshot.results, snapshot.sources]);
  const canOutline = selection.length <= 1000 && selection.every(row => outlines.has(row.id)) &&
    new Set(selection.map(row => row.source_id)).size === selection.length;
  const select = (next: string[]) => { setKeys(next); setSummary(null); setReviewPackageReceipt(""); };
  const { additions, methods } = useMemo(() => {
    // Never choose between two revisions of one method on one image.
    const taken = new Set(selection.map(row => row.source_id));
    const all = new Map<string, string | null>();
    const byMethod = new Map<string, Map<string, string | null>>();
    const identities = new Map<string, string | null>();
    const unique = (map: typeof all) => [...map.values()].filter((key): key is string => key !== null);
    for (const { item } of revisions) {
      const method = summaryMethod(item);
      // A shortcut with an ambiguous label stays unavailable even after a
      // manual pick removes the other model from the remaining candidates.
      if (method) {
        const prior = identities.get(method.title);
        identities.set(method.title, prior === undefined || prior === method.key ? method.key : null);
      }
      if (taken.has(item.source_id) || !measured(item) || item.schema === "loci.research-result/v2" ||
          isAgentTriaged(item) || resultReviewState(item) === "excluded") continue;
      all.set(item.source_id, all.has(item.source_id) ? null : resultKey(item));
      if (!method) continue;
      const group = byMethod.get(method.key) ?? new Map<string, string | null>();
      byMethod.set(method.key, group);
      group.set(item.source_id, group.has(item.source_id) ? null : resultKey(item));
    }
    const methods = new Map<string, string[]>();
    if (byMethod.size > 1) for (const [name, identity] of identities) {
      const group = identity && byMethod.get(identity);
      if (!group) continue;
      const keys = unique(group);
      if (keys.length > 1) methods.set(name, keys);
    }
    return { additions: unique(all), methods };
  }, [revisions, selection]);

  const summarize = async () => {
    setSummary(null);
    const data = await report(async () => {
      const output = await api.execute("study_summary", {
        result_ids: selection.map(row => row.id), value: "measure", purpose: scope.purpose,
      }) as StudySummary;
      if (!matches(output, selection, scope)) {
        throw new Error("The measurement or sample assignment changed. Refresh the study before summarizing.");
      }
      return output;
    }, "Could not summarize these measurements.");
    if (data) setSummary({ key: scope.key, data });
  };
  const bindings = () => selection.map(result => {
    const source = snapshot.sources.find(item => item.id === result.source_id);
    if (!source || (result.source_sha256 && result.source_sha256 !== source.sha256))
      throw new Error("A selected image has changed or is unavailable.");
    return { source_id: source.id, source_sha256: source.sha256, result_id: result.id, revision_hash: result.revision_hash };
  });
  const exportReviewed = async () => {
    if (!reviewed || locked || !api.exportBatch) return;
    const receipt = await report(() => api.exportBatch!(bindings(), { mode: batchExportMode }),
      "Could not export the exact reviewed batch.");
    if (receipt) await refresh();
  };
  const exportForReview = async () => {
    if (locked || !canOutline || !api.exportReviewPackage) return;
    setReviewPackageReceipt("");
    const receipt = await report(() => api.exportReviewPackage!(bindings(), { rootLabel: reviewPackageLabel }),
      "Could not export the image package.");
    if (receipt) setReviewPackageReceipt(`Saved ${receipt.image_count} ${receipt.image_count === 1 ? "image" : "images"} and counts.csv in ${receipt.basename}.`);
  };

  const answer = !stale && summary?.key === scope.key ? summary.data : null;
  return <section className="research-panel study-summary-export" aria-label="Study measurements">
    {answer ? <SummaryValues data={answer} snapshot={snapshot} active={scope.active} onSamples={onSamples}
      onShowResult={onShowResult} shownResult={shownResult} navigationBusy={busy || navigationBusy} /> : <>
      <h2>Choose results</h2>
      {!revisions.length && <p>Run an analysis to measure objects.</p>}
      {(keys.length > 0 || revisions.length > 1) && <div className="research-actions study-summary-selection">
        {additions.length > 0 && revisions.length > 1 &&
          <button type="button" disabled={busy || stale}
            title="Add images with a single available measurement. Choose other revisions individually."
            onClick={() => select([...keys, ...additions])}>
            {additions.length === revisions.length ? "Select all" : `Add ${additions.length} single ${additions.length === 1 ? "result" : "results"}`}
          </button>}
        {methods.size > 0 && <select aria-label="Select results by method" value="" disabled={busy || stale}
          title="Adds one result per image. Choose any repeated runs separately."
          onChange={e => select([...keys, ...(methods.get(e.target.value) ?? [])])}>
          <option value="" disabled>{keys.length ? "Add by method…" : "Select by method…"}</option>
          {[...methods].map(([name, results]) =>
            <option key={name} value={name}>{name} ({results.length} images)</option>)}
        </select>}
        {keys.length > 0 && <button type="button" disabled={busy} onClick={() => select([])}>Clear selection</button>}
        <span>{selection.length} selected</span>
      </div>}
      <div className="study-summary-choices">
        {revisions.map(({ item, title, detail, label }) => {
          const key = resultKey(item);
          return <label key={key} className="research-check study-revision">
            <input type="checkbox" data-study-result={item.id} data-study-revision={item.revision_hash}
              aria-label={`Select ${label} for summary and export`} disabled={busy} checked={selected.has(key)}
              onChange={e => select(e.target.checked ? [...keys, key] : keys.filter(id => id !== key))} />
            <span>{title}<small>{detail}</small></span>
          </label>;
        })}
      </div>
      {stale ? <p role="status">A selected revision is unavailable. Clear the selection and choose again.</p> :
        scope.problem && <p role="status">{scope.problem}</p>}
    </>}
    <div className="research-actions">
      <button type="button" className={answer ? undefined : "research-primary"} disabled={locked || !!scope.problem}
        onClick={() => answer ? setSummary(null) : void perform(summarize)}>{answer ? "Edit selection" : "Summarize"}</button>
      {onExportTables && <button type="button" className={answer ? "research-primary" : undefined}
        disabled={locked || selection.length > 100}
        onClick={() => onExportTables(selection)}>Export tables…</button>}
    </div>
    {selection.length > 100 && onExportTables && <p>Choose up to 100 revisions to export tables.</p>}
    {api.exportBatch && <details className="study-analysis-section">
      <summary>Reviewed result bundles</summary>
      <label>Batch export contents
        <select aria-label="Batch export contents" disabled={busy} value={batchExportMode}
          onChange={event => setBatchExportMode(event.target.value as typeof batchExportMode)}>
          <option value="bundles+summary">Reviewed bundles and summary CSV</option>
          <option value="bundles">Reviewed bundles only</option>
          <option value="summary-only">Summary CSV only</option>
        </select>
      </label>
      <button type="button" disabled={locked || !reviewed} onClick={() => void perform(exportReviewed)}>
        Export selected reviewed results
      </button>
    </details>}
    {api.exportReviewPackage && outlines.size > 0 && <details className="study-analysis-section">
      <summary>Images with outlines</summary>
      <label>Folder name<input aria-label="Folder name" value={reviewPackageLabel}
        disabled={busy} onChange={event => { setReviewPackageLabel(event.target.value); setReviewPackageReceipt(""); }} /></label>
      {!canOutline && <p role="status">{selection.length > 1000 ? "Choose up to 1,000 images." :
        "Select one mask per image, each on a full 8-bit RGB plane up to 16 megapixels."}</p>}
      <button type="button" disabled={locked || !canOutline || !reviewPackageLabel.trim()}
        onClick={() => void perform(exportForReview)}>Export counts &amp; outlines…</button>
      {reviewPackageReceipt && <p role="status">{reviewPackageReceipt}</p>}
    </details>}
  </section>;
}
