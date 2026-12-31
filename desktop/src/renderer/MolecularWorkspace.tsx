import { useEffect, useEffectEvent, useRef, useState } from "react";
import { ArrowUpLeft, FileSearch, FolderOpen, RefreshCw, X } from "lucide-react";
import type { MolecularDocument, MolecularStudy, MolecularWindowApi, StudyComparisons } from "../shared/molecular";
import { AnnDataView } from "./AnnDataView";
import { VisiumWorkspace } from "./VisiumWorkspace";
import { XeniumView } from "./XeniumView";
import { BoundaryWorkspace } from "./BoundaryWorkspace";
import { sanitizeRendererError } from "./ContextHelp";
import { applyAppearancePreferences, loadPreferences } from "./preferences";
import "./MolecularWorkspace.css";
import "./BoundaryWorkspace.css";
import "./VisiumWorkspace.css";

export function MolecularWorkspace({ api }: { api: MolecularWindowApi }) {
  const [data, setData] = useState<MolecularDocument>();
  const [study, setStudy] = useState<MolecularStudy | null>(null);
  const [catalog, setCatalog] = useState<StudyComparisons | null>(null);
  const [browse, setBrowse] = useState(false);
  const [pending, setPending] = useState(true);
  const [reading, setReading] = useState(false);
  const [fieldBusy, setFieldBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const started = useRef(false);
  const refreshId = useRef(0);

  function report(error: unknown) {
    setProblem(sanitizeRendererError(error instanceof Error ? error.message : "Could not open this dataset."));
  }
  async function refresh() {
    setPending(true);
    setProblem("");
    const id = ++refreshId.current;
    try {
      const next = await api.study();
      if (id !== refreshId.current) return;
      setStudy(next);
      if (next?.find && "error" in next.find) setProblem(next.find.error);
    } catch (error) {
      if (id === refreshId.current) { setStudy(null); report(error); }
    } finally { if (id === refreshId.current) setPending(false); }
  }
  async function loadSaved() {
    const saved = await api.comparisons();
    setCatalog(saved);
    return saved;
  }
  async function start() {
    try {
      const saved = await loadSaved();
      if (saved?.items.length) {
        setBrowse(true);
        setPending(false);
        return;
      }
    } catch (error) {
      report(error);
      setPending(false);
      return;
    }
    await choose();
  }
  async function openSaved(sha: string) {
    setProblem("");
    setPending(true);
    try {
      const file = await api.fromStudy(sha);
      if (!file) return;
      setBrowse(false);
      setStudy(null);
      setData(file);
    } catch (error) { report(error); }
    finally { setPending(false); }
  }
  async function choose() {
    setPending(true);
    setProblem("");
    try {
      const next = await api.choose();
      setReading(false);
      if (!next) {
        if (!data && !browse) window.close();
        return;
      }
      setStudy(null);
      setBrowse(false);
      setData(next);
      if (next.kind === "anndata") await refresh();
    } catch (error) { report(error); }
    finally { setReading(false); setPending(false); }
  }
  const locate = useEffectEvent(() => {
    if (data?.kind === "anndata") void refresh();
    else void choose();
  });
  useEffect(() => api.onFind(() => locate()), [api]);
  useEffect(() => api.onSectionRead(() => setReading(true)), [api]);
  useEffect(() => api.onDetached(() => {
    setCatalog(null); setBrowse(false);
    setProblem("The study changed. Export a copy or reopen molecular data in the new study.");
  }), [api]);
  useEffect(() => {
    const apply = () => applyAppearancePreferences(loadPreferences());
    apply();
    window.addEventListener("storage", apply);
    if (!started.current) { started.current = true; void start(); }
    return () => window.removeEventListener("storage", apply);
  }, []);

  const source = data?.kind === "comparison" ? data.source : data;
  const hd = data?.kind === "visium" ? data.source : data?.kind === "region" ? data.area.source : undefined;
  return <main aria-label="Molecular data" className="molecular" data-hd={hd ? true : undefined}>
    <header className="mol-heading">
      <FileSearch size={17} aria-hidden="true"/>
      <h2>{data?.kind === "section" ? "Cell boundaries" : data?.kind === "comparison" ? "Boundary comparison"
        : hd ? "Spatial counts" : data?.kind === "xenium" ? "Molecules" : data ? "Expression" : "Molecular data"}</h2>
      {data && <>
        <strong title={data.name}>{data.name}</strong>
        <span>{data.kind === "anndata" ? `${data.observations.length.toLocaleString()} observations`
          : data.kind === "section" ? `${data.centers.length.toLocaleString()} cells`
          : data.kind === "visium" ? `${data.features.length.toLocaleString()} targeted genes`
          : data.kind === "region" ? "Saved region"
          : data.kind === "comparison" ? data.edit.target
          : `${data.cells.length.toLocaleString()} cells, ${data.molecules.length.toLocaleString()} detections`}</span>
        <span className="mol-readonly">{data.kind === "section" ? "Original protected" : "Read-only"}</span>
      </>}
      <div className="mol-actions">
        <button type="button" title={study?.project.title ?? "Return to the workbench"} onClick={() => void api.focusStudy().catch(report)}>
          <ArrowUpLeft size={15} aria-hidden/>{study ? "Study" : "Workbench"}</button>
        {data?.kind === "anndata" && <button type="button" disabled={pending}
          title="Refresh tissue links" aria-label="Refresh tissue links" onClick={refresh}><RefreshCw size={14} aria-hidden/></button>}
        {data && !!catalog?.items.length && <button type="button" disabled={pending || fieldBusy}
          aria-expanded={browse} onClick={() => setBrowse(v => !v)}>Saved fields</button>}
        <button type="button" disabled={pending || fieldBusy} onClick={choose}><FolderOpen size={15} aria-hidden/>Open file…</button>
        <button type="button" onClick={() => window.close()} aria-label="Close molecular data"><X size={15}/></button>
      </div>
    </header>
    {problem && <div className="mol-notice" role="alert">{problem}
      <button type="button" onClick={() => setProblem("")}>Dismiss</button></div>}
    {pending && <div role="status" className={data ? "mol-file-busy" : "mol-message"}>
      <span>Checking molecular data…</span>
      {reading && <><span className="mol-hint">Checking a whole tissue section can take a minute.</span>
        <button type="button" onClick={() => void api.cancelRead().catch(report)}>Stop reading</button></>}
    </div>}
    {browse && catalog && <section className="study-fields" aria-label={catalog.items.some(row => row.kind === "region") ? "Saved molecular fields" : "Saved boundary comparisons"}>
      <h3>Saved fields in {catalog.title}</h3>
      <div className="field-results">
        {catalog.items.map(row => <button type="button" key={row.content_sha256} disabled={pending}
          aria-pressed={data?.kind === "region" ? data.sha256 === row.content_sha256 : data?.kind === "comparison" && data.content_sha256 === row.content_sha256}
          onClick={() => void openSaved(row.content_sha256)}>
          <strong>{row.target}{row.kind === "region" ? " region" : ""}</strong><span>{new Date(row.created_at).toLocaleString()}</span>
          <small title={row.content_sha256}>{row.content_sha256.slice(0,12)}</small>
        </button>)}
      </div>
    </section>}
    {data?.kind === "anndata" ? <AnnDataView key={data.token} api={api} data={data} snapshot={study}/>
      : data?.kind === "xenium" ? <XeniumView key={data.token} data={data}/>
      : data?.kind === "visium" || data?.kind === "region" ? <VisiumWorkspace key={data.token} api={api}
        data={data} catalog={catalog} paused={pending || browse} onBusy={setFieldBusy} onRetained={loadSaved}/>
      : data ? <BoundaryWorkspace key={data.token} data={data} api={api} paused={pending}
        study={catalog} onRetained={loadSaved} openSaved={openSaved} onBusy={setFieldBusy}/>
      : !pending && !browse && <div className="mol-message"><p>Choose AnnData (.h5ad), Xenium (.zip), Visium HD (.h5) or a saved field (.json or .zarr).</p>
          <button type="button" onClick={choose}>Choose another file…</button></div>}
    {data && source && <details className="mol-provenance">
      <summary>Source and interpretation</summary>
      <span>{source.kind === "visium" || source.kind === "region" ?
        `${hd?.version} with ${hd?.panel}. The image is grayscale on the 2 µm capture grid. Bins are not cells. A bin counts all UMIs if the center of its captured area lies in the region and any square is on tissue. The bottom and right edges are excluded. Only the color scale uses a square root.`
        : source.kind === "anndata" ? "Values are read as stored. X, layers and raw/X have separate identities. The file supplies the coordinates of each embedding. Only explicitly linked registered sections supply tissue positions."
        : source.kind === "xenium" ? `${source.version} at ${source.pixel_size} µm/px. Counts use Q ≥ 20 and the original cell mask. A low-quality detection can lie inside the mask without contributing to the count. Display crops are contrast-stretched individually. Source data may include partial cells.`
        : `${source.version} at ${source.pixel_size} µm/px. Loci assigns each detection to the native 2D mask pixel containing its XY position. Z is retained. Counts use Q ≥ 20. Image contrast is adjusted for display only. Proposed edits need scientific review.`}</span>
      <code>Source SHA-256 {hd?.sha256 ?? source.sha256}</code>
      {data.kind === "comparison" && <>
        <code>Comparison SHA-256 {data.sha256}</code>
        <code>Content SHA-256 {data.content_sha256}</code>
        <code>Field SHA-256 {data.source.field_sha256}</code>
        <span>Saved {new Date(data.created_at).toLocaleString()} with Loci engine {data.software.engine_version}</span>
        <code>{data.software.kind} {data.software.sha256}</code>
      </>}
    </details>}
  </main>;
}
