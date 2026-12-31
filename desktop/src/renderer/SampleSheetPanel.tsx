import { useEffect, useMemo, useRef, useState } from "react";
import { StudySampleNavigator, type StudySampleNavigation } from "./StudySampleNavigator";
import type { ResearchDesktopApi, ResearchSampleData, ResearchSnapshot } from "../shared/research-contracts";
import { isStudyDesign, StudyDesignValues } from "./StudyDesignValues";
import { SourceStudyDesign } from "./SourceStudyDesign";
import type { SampleSheetPreview } from "../shared/intensity-contracts";
import "./ExperimentIntensityPanel.css";

const MAX_BYTES = 1024 * 1024;
const utf8Encoder = new TextEncoder();
const snapshotMetadataSignature = (snapshot: ResearchSnapshot) =>
  JSON.stringify([snapshot.project.project_id, snapshot.project.title, snapshot.sources, snapshot.samples]);
const fields = ["study", "sample", "condition", "biological_replicate", "plate", "well"] as const;
const labels = ["Study", "Sample", "Condition", "Biological replicate", "Plate", "Well"];
const message = (error: unknown) => error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+':\s*/u, "") : "Could not read the sample sheet. Retry its preview.";
function checkedPreview(value: unknown, csv: string, studyId: string | undefined): SampleSheetPreview {
  const row = value as SampleSheetPreview;
  if (!row || !["loci.sample-sheet-preview/v1", "loci.sample-sheet-preview/v2"].includes(row.schema) || row.csv_text !== csv || row.study_id !== studyId ||
    !/^[a-f0-9]{64}$/u.test(row.preview_sha256) || !Array.isArray(row.rows) || row.rows.length > 1000 ||
    !Array.isArray(row.errors) || row.errors.some((issue) => typeof issue !== "string") || typeof row.can_apply !== "boolean" ||
    row.rows.some((entry) => !Number.isSafeInteger(entry.row_number) || typeof entry.source_id !== "string" || typeof entry.match !== "string" ||
      (row.schema === "loci.sample-sheet-preview/v2" &&
        ((entry.design_before !== null && !isStudyDesign(entry.design_before)) ||
         (entry.design_after === null ? row.can_apply : !isStudyDesign(entry.design_after)))) ||
      !Array.isArray(entry.issues) || entry.issues.some((issue) => typeof issue !== "string")))
    throw new Error("The sample preview does not match this study and CSV. Preview it again.");
  return row;
}
function SampleValues({ value }: { value: ResearchSampleData | null }) {
  return value ? <dl className="sample-sheet-values">{fields.map((field, index) => <div key={field}><dt>{labels[index]}</dt><dd>{value[field] ?? "Unassigned"}</dd></div>)}</dl> : <>No sample metadata</>;
}
async function fileBytes(file: File): Promise<ArrayBuffer> {
  if (file.arrayBuffer) return file.arrayBuffer();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(new Error("Could not read that CSV file."));
    reader.readAsArrayBuffer(file);
  });
}
export function SampleSheetPanel({ api, snapshot, busy = false, onSnapshot, onInspectResult, onEditMetadata, onAddImages }: StudySampleNavigation & {
  api: ResearchDesktopApi; snapshot: ResearchSnapshot; busy?: boolean;
  onSnapshot: (snapshot: ResearchSnapshot | null) => void;
  onAddImages?: () => void;
}) {
  const [extended, setExtended] = useState(false);
  const [designVersion, setDesignVersion] = useState(0);
  const [csv, setCsv] = useState("");
  const [importedName, setImportedName] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<{ snapshotSignature: string; csv: string; value: SampleSheetPreview } | null>(null);
  const [pending, setPending] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [stale, setStale] = useState(false);
  const generation = useRef(0), mounted = useRef(true);
  // Compare the complete metadata on demand. Keep CSV separate so typing never
  // serializes the entire source catalog, and in-flight previews still detect drift.
  const signature = useMemo(() => {
    let value: string | undefined;
    return () => value ??= snapshotMetadataSignature(snapshot);
  }, [snapshot.project.project_id, snapshot.project.title, snapshot.sources, snapshot.samples]);
  const live = useRef({ signature, csv });
  live.current = { signature, csv };
  const currentPreview = preview?.csv === csv && preview.snapshotSignature === signature() ? preview.value : null;
  const blocked = busy || Boolean(pending);
  const byteCount = useMemo(() => utf8Encoder.encode(csv).length, [csv]);
  const reason = !csv.trim() ? "Import a CSV file or paste its text." : byteCount > MAX_BYTES ? "Sample sheets must be at most 1 MiB." : "";
  const sourceNameById = useMemo(
    () => new Map(snapshot.sources.map((source) => [source.id, source.name])),
    [snapshot.sources],
  );
  const { matchedRowCount, matchedSourceCount } = useMemo(() => {
    if (!currentPreview) return { matchedRowCount: 0, matchedSourceCount: 0 };
    let rows = 0;
    const sources = new Set<string>();
    for (const row of currentPreview.rows) {
      if (row.match === "matched") {
        rows++;
        sources.add(row.source_id);
      }
    }
    return { matchedRowCount: rows, matchedSourceCount: sources.size };
  }, [currentPreview]);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; generation.current++; }; }, []);
  useEffect(() => {
    if (preview && !currentPreview) {
      setStale(true);
      setPreview(null);
    }
  }, [preview, currentPreview]);
  const run = async (
    name: string,
    work: (isCurrent: () => boolean, boundSignature: string) => Promise<void>,
    preservePreview = false,
  ) => {
    if (blocked) return;
    const token = ++generation.current;
    const boundSignature = signature();
    const isCurrent = () => mounted.current && generation.current === token &&
      live.current.csv === csv && live.current.signature() === boundSignature;
    setPending(name); setError(""); setNotice("");
    try { await work(isCurrent, boundSignature); }
    catch (caught) { if (mounted.current && token === generation.current) { setError(message(caught)); if (!preservePreview) setPreview(null); } }
    finally { if (mounted.current && token === generation.current) setPending(""); }
  };
  const template = async () => {
    const response = await api.execute("sample_sheet_template", extended ? { version: 2 } : {}) as { schema: string; study_id: string; csv_text: string };
    if (response?.schema !== (extended ? "loci.sample-sheet-template/v2" : "loci.sample-sheet-template/v1") || response.study_id !== snapshot.project.project_id ||
      typeof response.csv_text !== "string" || utf8Encoder.encode(response.csv_text).length > MAX_BYTES)
      throw new Error("The template does not match the open study. Reload it.");
    return response.csv_text;
  };
  const loadTemplate = () => run("Loading template", async (current) => {
    const text = await template();
    if (!current()) return;
    setCsv(text); setImportedName(""); setPreview(null); setStale(false);
    setNotice("Template loaded. Fill the required study, sample and condition values before previewing.");
  });
  const downloadTemplate = () => run("Downloading template", async (current) => {
    const text = await template();
    if (!current()) return;
    const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
    const anchor = document.createElement("a"); anchor.href = url; anchor.download = extended ? "Loci-study-design-v2.csv" : "Loci-sample-sheet.csv"; anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
  }, true);
  const prepare = () => run("Previewing sample sheet", async (current, boundSignature) => {
    if (reason) return;
    const response = await api.execute("sample_sheet_preview", { csv_text: csv });
    if (current()) { setPreview({ snapshotSignature: boundSignature, csv, value: checkedPreview(response, csv, snapshot.project.project_id) }); setStale(false); }
  });
  const imageCount = `${matchedSourceCount} ${matchedSourceCount === 1 ? "image" : "images"}`;
  const apply = () => run("Applying sample sheet", async (current) => {
    if (!currentPreview?.can_apply) return;
    await api.execute("sample_sheet_apply", { preview: currentPreview });
    const next = await api.getSnapshot();
    if (current()) {
      if (currentPreview.schema === "loci.sample-sheet-preview/v2") setDesignVersion(value => value + 1);
      onSnapshot(next); setPreview(null); setStale(false); setNotice(`Applied sample metadata for ${imageCount}.`);
    }
  });
  if (!snapshot.sources.length) return <section className="research-panel research-prerequisite"><h2>Sample sheet</h2><p>Add images before preparing a sample sheet.</p>{onAddImages && <button onClick={onAddImages} disabled={blocked}>Add images…</button>}</section>;
  return <section className="research-panel sample-sheet" aria-label="Sample sheet" aria-busy={Boolean(pending)}>
    <h2>Sample sheet</h2>
    <p>Match images by template source ID. Edit metadata for one image in Details &amp; export.</p>
    <label>Template columns <select value={extended ? "design" : "sample"} disabled={blocked}
      onChange={event => setExtended(event.target.value === "design")}>
      <option value="sample">Standard sample sheet</option><option value="design">Extended study design</option>
    </select></label>
    <div className="research-actions"><button type="button" disabled={blocked} onClick={() => fileInput.current?.click()}>{importedName ? "Replace file…" : "Import sample sheet…"}</button>
      <button type="button" disabled={blocked || !snapshot.sources.length} onClick={() => void downloadTemplate()}>Download template</button></div>
    {importedName && <p className="intensity-hint">Imported {importedName}</p>}
    <input ref={fileInput} hidden type="file" accept=".csv,text/csv" aria-label="Sample sheet file" disabled={blocked} onChange={(event) => {
      const file = event.target.files?.[0]; event.target.value = "";
      if (!file) return;
      void run("Reading CSV file", async (current) => {
        if (file.size > MAX_BYTES) throw new Error("Sample sheets must be at most 1 MiB.");
        if (!file.name.toLowerCase().endsWith(".csv")) throw new Error("Choose a .csv sample sheet.");
        const bytes = await fileBytes(file);
        let text: string;
        try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
        catch { throw new Error("Sample sheets must use UTF-8 text."); }
        if (current()) { setCsv(text); setImportedName(file.name); setPreview(null); setStale(false); }
      });
    }} />
    <details className="intensity-details"><summary>Paste CSV</summary>
      <label>CSV text<textarea aria-label="Sample sheet CSV" rows={6} spellCheck={false} value={csv} disabled={blocked}
        onChange={(event) => { setCsv(event.target.value); setImportedName(""); setError(""); setNotice(""); }} /></label>
      <button type="button" disabled={blocked || !snapshot.sources.length} onClick={() => void loadTemplate()}>Use template text</button>
    </details>
    <p className="intensity-hint">UTF-8 CSV, up to 1,000 rows, 1 MiB</p>
    {reason && <p className="intensity-hint">{reason}</p>}
    {stale && <p className="intensity-caution">CSV or study metadata changed. Preview again before applying.</p>}
    <div className="research-actions"><button type="button" disabled={blocked || Boolean(reason)} onClick={() => void prepare()}>Preview sample sheet</button>
      <button type="button" disabled={blocked || !currentPreview?.can_apply} onClick={() => void apply()}>{currentPreview?.can_apply ? `Apply to ${imageCount}` : "Apply sample sheet"}</button></div>
    {!currentPreview && !reason && !stale && <p className="intensity-hint">Preview changes before applying.</p>}
    {pending && <p role="status">{pending}…</p>}
    {error && <p role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {currentPreview && <>
      <p>{matchedRowCount} matched, {currentPreview.rows.length - matchedRowCount} unmatched</p>
      {currentPreview.errors.length > 0 && <ul role="alert">{currentPreview.errors.map((issue, index) => <li key={index}>{issue}</li>)}</ul>}
      {!currentPreview.can_apply && <p className="intensity-caution">Fix issues and preview again. No changes applied.</p>}
      <div className="intensity-table" role="region" aria-label="Sample sheet before and after" tabIndex={0}><table>
        <caption>Proposed metadata changes</caption>
        <thead><tr><th scope="col">CSV row / source</th><th scope="col">Match</th><th scope="col">Before</th><th scope="col">After</th><th scope="col">Issues</th></tr></thead>
        <tbody>{currentPreview.rows.map((row) => <tr key={row.row_number}><th scope="row">{row.row_number}, {sourceNameById.get(row.source_id) ?? "Unknown source"}<code>{row.source_id}</code></th>
          <td>{row.match}</td><td><SampleValues value={row.before} /><StudyDesignValues value={row.design_before} /></td><td><SampleValues value={row.after} /><StudyDesignValues value={row.design_after} /></td>
          <td>{row.issues.length ? row.issues.map((issue, index) => <p key={index}>{issue}</p>) : "No issues"}</td></tr>)}</tbody>
      </table></div>
    </>}
    <details className="intensity-details"><summary>CSV columns &amp; source matching</summary>
      <p>Columns: source_id, study, sample, condition, biological_replicate, plate, well. Match each image by its exact source_id from the template.</p>
      <p>Choose Extended study design and download the template to export current assignments. Edit it, import it, review Before and After, then apply. Blank extended cells clear those declarations. Standard sheets preserve them.</p>
      <p>Enter dose and experimental time with their original units. Zero is a value. Experimental time is separate from acquisition T. Record the donor or animal ID and type separately from the biological and technical replicate IDs.</p>
      <p>Saved Cells tables retain the standard sample fields and their revision. Extended declarations stay in the study design and do not determine treatment groups or replicate counts.</p>
    </details>
    <StudySampleNavigator snapshot={snapshot} busy={blocked} onInspectResult={onInspectResult} onEditMetadata={onEditMetadata}
      renderDesign={source => snapshot.project.project_id &&
        <SourceStudyDesign api={api} studyId={snapshot.project.project_id} source={source} refreshVersion={designVersion} />} />
  </section>;
}
