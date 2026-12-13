import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { X } from "lucide-react";
import type { ResearchDesktopApi, ResearchResult, ResearchSelection, ResearchSnapshot, ResearchSource } from "../../shared/research-contracts";
import type { ComputeProfile } from "../ResearchCompute";
import { type Activity, type Comparison, type Desk, type Library, type Page, type Chosen,
  isDigest, pages, prettyError, request } from "./contracts";
import { ExampleEditor } from "./ExampleEditor";
import { TrainingSetup } from "./TrainingSetup";
import { TrainingRuns } from "./TrainingRuns";
import { ModelComparison } from "./ModelComparison";
import { PrivateModels } from "./PrivateModels";
import "./TrainingWorkspace.css";

const quantity = (count: number, noun: string) => count.toLocaleString() + " " + noun + (count === 1 ? "" : "s");

export type TrainingEntry = { page: Page; initialResult?: string };
type Props = {
  api: ResearchDesktopApi; snapshot: ResearchSnapshot; profiles: ComputeProfile[];
  source?: ResearchSource | null; selection?: ResearchSelection | null; rgb: boolean;
  entry: TrainingEntry | null;
  onClose: () => void; onSetup: () => void; onOriginal?: () => void; onInspect: (r: ResearchResult) => void;
  onLabels: () => void; onAnalyze: () => void;
  onResult: (r: ResearchResult) => Promise<void>; onActivity: (label: string | null) => void;
};

export function TrainingWorkspace({ api, snapshot, profiles, source, selection, rgb, entry, onClose,
  onInspect, onSetup, onOriginal, onLabels, onAnalyze, onResult, onActivity }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const mounted = useRef(true);
  const active = useRef(false);
  const generation = useRef(0);
  const [pending, setPending] = useState<Activity | null>(null);
  const [cancelled, setCancelled] = useState(false);
  const [library, setLibrary] = useState<Library>();
  const [failure, error] = useState("");
  const [page, navigate] = useState<Page>(entry?.page ?? "Examples");
  const [chosen, setChosen] = useState<Chosen[]>([]);
  const [datasetId, setDataset] = useState("");
  const [baseId, setBase] = useState("");
  const [runId, setRunId] = useState("");
  const [comparison, setComparison] = useState<Comparison>();
  const [modelId, setModelId] = useState("");
  const sources = useMemo(() => new Map(snapshot.sources.map(s => [s.id, s])), [snapshot.sources]);
  const refresh = useCallback(() => {
    const ticket = ++generation.current;
    request<Library>(api, "library").then(result => {
      if (!mounted.current || generation.current !== ticket) return;
      if (!Array.isArray(result.runs) || !Array.isArray(result.models) || !Array.isArray(result.datasets) ||
          !result.defaults || result.datasets.some(d => !isDigest(d.digest)) ||
          result.models.some(m => !isDigest(m.card?.weights_sha256)))
        throw new Error("The model library could not be read. Check this study and worker version.");
      setLibrary(result);
    }).catch(e => { if (mounted.current && generation.current === ticket) error(prettyError(e)); });
  }, [api]);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; generation.current++; };
  }, []);
  useLayoutEffect(() => {
    const el = dialog.current;
    if (!el || !entry) return;
    const target = document.activeElement;
    if (el.showModal) el.showModal(); else el.setAttribute("open", "");
    if (!active.current) { navigate(entry.page); error(""); }
    refresh();
    return () => {
      if (el.open && el.close) el.close(); else el.removeAttribute("open");
      if (target instanceof HTMLElement && target.isConnected) target.focus({ preventScroll: true });
    };
  }, [entry, refresh]);

  const job = pending?.key && snapshot.jobs.find(j => j.request_key === pending.key &&
    !j.owner && ["queued", "running"].includes(j.state));
  const start: Desk["run"] = (message, action, success, key) => {
    if (active.current) return;
    active.current = true;
    setPending({ message, key });
    setCancelled(false);
    error("");
    if (key) onActivity(message);
    Promise.resolve().then(action).then(value => {
      if (mounted.current) success(value);
    }).catch(e => {
      if (mounted.current) error(prettyError(e));
    }).finally(() => {
      active.current = false;
      if (key) onActivity(null);
      if (!mounted.current) return;
      setPending(null);
      if (key) refresh();
    });
  };
  useEffect(() => {
    if (entry && library && !datasetId && library.datasets.length) setDataset(library.datasets.at(-1)!.id);
  }, [entry, library, datasetId]);
  function pageTo(target: Page) {
    if (target !== page) { navigate(target); if (library) error(""); }
  }
  const desk: Desk | undefined = library && {
    api, library, profiles, sources, results: snapshot.results, pending, run: start, error, refresh,
    navigate: pageTo,
    openDataset(id) { setDataset(id); pageTo("Train"); },
    openRun(id) { setRunId(id); pageTo("Runs"); },
    openModel(id) { setModelId(id); pageTo("My models"); },
    openComparison(id, data) { setRunId(id); setComparison(data); pageTo("Compare"); },
    onInspect(id) {
      const row = snapshot.results.find(item => item.id === id);
      if (!row) return error("Reopen the exact result revision in this study.");
      onClose(); onInspect(row);
    },
    onSetup() { onClose(); onSetup(); },
    onOriginal: onOriginal ? () => { onClose(); onOriginal(); } : undefined,
  };
  const changeRun = (id: string) => {
    setRunId(id);
    if (comparison?.run_id !== id) setComparison(undefined);
  };
  const open = Boolean(entry);
  return <dialog ref={dialog} className="cell-studio" aria-label="Cell models" data-testid="training-workspace"
    onKeyDown={e => e.stopPropagation()} onCancel={e => { e.preventDefault(); onClose(); }}>
    <header className="cs-head">
      <h2>Cell models</h2>
      <nav aria-label="Cell models">
        {pages.map(item => <button type="button" key={item} aria-current={page === item ? "page" : undefined}
          onClick={() => pageTo(item)}>{item}</button>)}
      </nav>
      <button className="cs-close" type="button" title="Close and return to the study" aria-label="Close cell models"
        onClick={onClose}><X size={16} aria-hidden="true" /></button>
    </header>
    {failure && <div className="cs-error" role="alert"><span>{failure}</span>
      {!library && <button type="button" onClick={() => { error(""); refresh(); }}>Retry</button>}
      {library && <button type="button" aria-label="Dismiss message" onClick={() => error("")}><X size={14} /></button>}</div>}
    <div className="cs-pages">
      {desk ? <>
        <div className="cs-page" hidden={page !== "Examples"}>
          <ExampleEditor desk={desk} active={open && page === "Examples"} chosen={chosen} setChosen={setChosen}
            initialResult={entry?.initialResult} onLabels={() => { onClose(); onLabels(); }}
            onAnalyze={() => { onClose(); onAnalyze(); }} />
        </div>
        <div className="cs-page" hidden={page !== "Train"}>
          <TrainingSetup desk={desk} datasetId={datasetId} setDataset={setDataset} baseId={baseId} setBase={setBase} />
        </div>
        {page === "Runs" && <TrainingRuns desk={desk} active={open} runId={runId} setRunId={changeRun} />}
        {page === "Compare" && <ModelComparison desk={desk} active={open} runId={runId} setRunId={changeRun}
          comparison={comparison} setComparison={setComparison} />}
        {page === "My models" && <PrivateModels desk={desk} active={open} modelId={modelId} setModelId={setModelId}
          source={source} selection={selection} rgb={rgb} onResult={async result => { onClose(); await onResult(result); }}
          onAdapt={id => { setBase(id); pageTo("Train"); }} />}
      </> : !failure && <p role="status">Reading saved models…</p>}
    </div>
    <footer className="cs-foot">
      <span className="cs-truncate" title={snapshot.project.title}>{snapshot.project.title}</span>
      {pending ? <><span role="status">{cancelled ? "Stopping at the next safe point…" : pending.message}</span>
        <progress value={job ? job.progress : undefined} max={1} aria-label="Task progress" />
        {job && <button type="button" disabled={cancelled || job.cancel_requested} onClick={() => {
            setCancelled(true);
            void api.cancelJob(job.id).catch(e => { setCancelled(false); error(prettyError(e)); });
          }}>Stop task</button>}</> :
        <span>{library && [quantity(library.datasets.length, "frozen set"), quantity(library.runs.length, "run"),
          quantity(library.models.length, "private model")].join(" · ")}</span>}
    </footer>
  </dialog>;
}
