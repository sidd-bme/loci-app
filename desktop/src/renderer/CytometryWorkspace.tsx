import { useEffect, useRef, useState } from "react";
import { ChartScatter, Download, FolderOpen } from "lucide-react";
import {
  sanitizeCytometryResult, validateCytometryRequest, type CytometryApi, type CytometryAxis,
  type CytometryDocument, type CytometryFormat, type CytometryGate, type CytometryRequest,
} from "../shared/cytometry";
import { sanitizeRendererError } from "./ContextHelp";
import { applyAppearancePreferences, loadPreferences } from "./preferences";
import { CytometryComparison } from "./CytometryComparison";
import { CytometryGateEditor, gateDraft, readDraft, type GateDraft } from "./CytometryGateEditor";
import { PlotTools, Populations, Samples, Statistics } from "./CytometryPanels";
import { CytometryPlot } from "./CytometryPlot";
import "./CytometryWorkspace.css";

interface Editor { draft: GateDraft; parent: CytometryDocument }
interface Comparison { samples: CytometryDocument[]; active: string }

const gateKey = (request: CytometryRequest) => JSON.stringify([request.compensation, request.gates]);

async function analyze(api: CytometryApi, source: CytometryDocument, request: CytometryRequest) {
  const expected = validateCytometryRequest(request);
  const result = await api.analyze(source.token, expected);
  if (result.token !== source.token) throw new Error("The result belongs to a different sample.");
  return { ...sanitizeCytometryResult(result, expected, source.sha256), token: source.token, name: source.name };
}

export function CytometryWorkspace({ api }: { api: CytometryApi }) {
  const [samples, setSamples] = useState<CytometryDocument[]>([]);
  const [token, setToken] = useState("");
  const [comparison, setComparison] = useState<Comparison>();
  const [saved, setSaved] = useState(new Map<string, string>());
  const [editor, setEditor] = useState<Editor>();
  const [pending, setPending] = useState<{ label: string; cancellable: boolean }>();
  const [problem, setProblem] = useState("");
  const [message, setMessage] = useState("");
  const started = useRef(false);
  const mounted = useRef(false);
  const operation = useRef<symbol | undefined>(undefined);
  const inspector = useRef<HTMLElement>(null);
  const source = samples.find(d => d.token === token);
  const data = editor?.parent ?? comparison?.samples.find(d => d.token === comparison.active) ?? source;
  // compare() publishes only complete batches checked against the same request.
  const pair = comparison?.samples.length === 2 && data?.request.axes.length === 1 ? comparison.samples : undefined;
  const draft = editor?.draft;
  const parsed = data && draft ? readDraft(data.request, draft) : undefined;
  const locked = !!pending || !!editor;
  const readOnly = locked || !!comparison;

  function resetStatus() { setProblem(""); setMessage(""); }
  // Detach the pending reply before the isolated worker acknowledges cancellation.
  function cancelOperation() {
    operation.current = undefined;
    void api.cancel().catch(() => { /* A closed window has already revoked this read. */ });
    setPending(undefined);
    setMessage("Update cancelled.");
  }
  async function run<T>(label: string, cancellable: boolean, work: (current: () => boolean) => Promise<T>,
    done: (value: T) => void) {
    if (operation.current) return;
    const ticket = Symbol();
    operation.current = ticket;
    const current = () => mounted.current && operation.current === ticket;
    resetStatus();
    setPending({ label, cancellable });
    try {
      const value = await work(current);
      if (current()) done(value);
    } catch (error) {
      if (current()) setProblem(error instanceof Error ? sanitizeRendererError(error.message) : "Could not complete the FCS operation.");
    } finally {
      if (current()) { operation.current = undefined; setPending(undefined); }
    }
  }

  function open() {
    void run("Opening FCS files…", false, () => api.open(), files => {
      if (!files.length) return;
      if (files.length > 32 || samples.length + files.length > 128)
        throw new Error("Open up to 32 files at once and 128 samples per window.");
      const next = [...samples, ...files.map(file => {
        const { token, name } = file;
        if (!token || !name || /[/\\\u0000-\u001f]/.test(name)) throw new Error("Invalid FCS sample identity.");
        return { ...sanitizeCytometryResult(file), token, name };
      })];
      if (new Set(next.map(d => d.token)).size !== next.length)
        throw new Error("The file selection contains a duplicate sample handle.");
      setSamples(next);
      setToken(files[0].token);
    });
  }

  useEffect(() => {
    mounted.current = true;
    const apply = () => applyAppearancePreferences(loadPreferences());
    apply();
    window.addEventListener("storage", apply);
    if (!started.current) { started.current = true; open(); }
    return () => { mounted.current = false; window.removeEventListener("storage", apply); };
  }, []);
  useEffect(() => {
    if (inspector.current) inspector.current.scrollTop = 0;
  }, [token, editor?.draft.id, comparison?.active]);
  const dirty = !!editor || samples.some(d => d.request.gates.length && saved.get(d.token) !== gateKey(d.request));
  useEffect(() => {
    void api.setDirty(dirty).catch(() => setProblem("Could not update the window. Export JSON before closing."));
  }, [api, dirty]);

  function loadStrategy() {
    if (!source || readOnly) return;
    void run("Recalculating saved gates…", false, () => api.loadStrategy(source.token), result => {
      if (!result) return;
      if (result.token !== source.token || result.panel_sha256 !== source.panel_sha256)
        throw new Error("The saved gates do not match this sample.");
      const next = sanitizeCytometryResult(result, undefined, source.sha256);
      setSamples(samples.map(d => d.token === source.token ? { ...next, token: d.token, name: d.name } : d));
      setSaved(new Map(saved).set(source.token, gateKey(next.request)));
      setMessage("Recalculated this sample using the saved strategy.");
    });
  }

  function update(request: CytometryRequest) {
    if (!source || comparison) return;
    void run("Updating populations…", true, () => analyze(api, source, request), next => {
      setSamples(samples.map(d => d.token === next.token ? next : d));
      setEditor(undefined);
    });
  }

  function edit(gate: CytometryGate) {
    if (!source) return;
    const request = { ...source.request, population: gate.parent, axes: gate.axes };
    void run("Loading parent population…", true, () => analyze(api, source, request), parent =>
      setEditor({ parent, draft: gateDraft(request, gate.kind, gate) }));
  }
  function remove(gate: CytometryGate) {
    if (!source) return;
    const { request } = source;
    update({ ...request, gates: request.gates.filter(g => g.id !== gate.id), population: gate.parent });
  }
  function change(next: GateDraft) {
    if (editor) { resetStatus(); setEditor({ ...editor, draft: next }); }
  }
  function cancelGate() { resetStatus(); setEditor(undefined); }

  function compare(targets: CytometryDocument[]) {
    if (!source) return;
    void run("Applying gates…", true, async current => {
      const results: CytometryDocument[] = [];
      for (const target of targets) {
        if (!current()) break;
        setPending({ label: `Applying sample ${results.length + 1} of ${targets.length}…`, cancellable: true });
        results.push(await analyze(api, target, source.request));
      }
      return results;
    }, results => setComparison({ samples: results, active: source.token }));
  }
  function save(format: CytometryFormat) {
    if (!data || locked) return;
    const tokens = (comparison?.samples ?? [data]).map(d => d.token);
    const label = format.toUpperCase();
    void run(`Exporting ${label}…`, false, () => api.export(tokens, data.request, format), saved => {
      if (!saved) return;
      if (format === "json" && source) setSaved(previous => new Map(previous).set(source.token, gateKey(data.request)));
      setMessage(`Exported ${label} for ${tokens.length} ${tokens.length === 1 ? "sample" : "samples"}.`);
    });
  }
  const showHistogram = (axis: CytometryAxis) => { if (data) update({ ...data.request, axes: [axis] }); };

  return <main className="cytometry" aria-label="Cytometry" onKeyDown={e => {
    if (e.key === "Escape" && !e.defaultPrevented) {
      if (pending?.cancellable) cancelOperation();
      else if (editor && !pending) cancelGate();
    }
  }}>
    <header className="cy-heading cy-row">
      <ChartScatter size={18} aria-hidden/><h2>Cytometry</h2>
      {data && <>
        <strong title={data.name}>{data.name}</strong>
        <span>{data.event_count.toLocaleString()} events · {data.channels.length} channels</span>
      </>}
      <div className="cy-row cy-commands">
        <button type="button" onClick={open} disabled={readOnly || samples.length >= 128}>
          <FolderOpen size={15} aria-hidden/>Open FCS…</button>
        {data && <>
          <button type="button" onClick={loadStrategy} disabled={readOnly}>Open gates…</button>
          <span>{comparison ? `${comparison.samples.length} samples` : "1 sample"}</span>
          <button type="button" disabled={locked} onClick={() => save("csv")}>
            <Download size={14} aria-hidden/>Export CSV…</button>
          <button type="button" disabled={locked} onClick={() => save("json")}>Export JSON…</button>
        </>}
      </div>
    </header>
    {problem && <div className="cy-row cy-notice cy-error" role="alert">
      {problem}<button type="button" onClick={resetStatus}>Dismiss</button></div>}
    {data ? <div className="cy-workspace" aria-busy={!!pending}>
      <aside className="cy-rail" aria-label="Sample and population selection">
        <Samples key={token} samples={comparison?.samples ?? samples} active={data} disabled={locked} comparison={!!comparison}
          select={d => {
            resetStatus();
            if (comparison) setComparison({ ...comparison, active: d.token });
            else setToken(d.token);
          }}
          compare={compare} endComparison={() => { resetStatus(); setComparison(undefined); }}/>
        <Populations data={data} disabled={locked} comparison={!!comparison} update={update} edit={edit} remove={remove}/>
      </aside>
      <section className="cy-stage" aria-label="Event plot">
        <PlotTools key={data.token} data={data} disabled={readOnly} update={update} showHistogram={showHistogram}
          startGate={kind => { resetStatus(); setEditor({ parent: data, draft: gateDraft(data.request, kind) }); }}/>
        <div className="cy-row cy-stage-heading">
          <h3>{data.request.population === "all" ? "All events" : data.request.population}</h3>
          <span>{pair ? `${data.plot.bins} bins per sample` : `${data.plot.count.toLocaleString()} events`}</span>
          {draft && <strong>Drawing {draft.id}</strong>}
          {comparison && <strong>Comparison</strong>}
        </div>
        {pair ? <CytometryComparison key={"pair-" + data.token} samples={pair} active={data}/>
          : <CytometryPlot data={data} draft={draft} parsed={parsed} disabled={!!pending} change={change}/>}
      </section>
      <aside className="cy-inspector" ref={inspector} aria-label="Population details">
        {draft && parsed && <CytometryGateEditor data={data} draft={draft} parsed={parsed} change={change}
          disabled={!!pending} cancel={cancelGate} submit={update}/>}
        <Statistics data={data} disabled={readOnly} comparison={comparison?.samples}
          showHistogram={showHistogram} update={update}/>
      </aside>
    </div> : <div className="cy-empty">
      {pending ? null : <>
        <ChartScatter size={32} aria-hidden/>
        <h2>Open flow cytometry samples</h2>
        <p>Select one or more FCS 3.0 or 3.1 list-mode files.</p>
        <button className="cy-primary" type="button" onClick={open}>Choose files…</button>
      </>}
    </div>}
    <footer className="cy-row" role="status">
      {pending ? <>{pending.label}{pending.cancellable && <button type="button" onClick={cancelOperation}>Cancel update</button>}</>
        : message || (comparison ? "Comparison uses one set of gates. End comparison to return to each sample’s own settings."
          : samples.length >= 128 ? "128 samples open. Export JSON before closing this window to open more."
          : data ? "Gates stay in this window. Export JSON to keep the settings and results." : "Original files are read-only.")}
    </footer>
  </main>;
}
