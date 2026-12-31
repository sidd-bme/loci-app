import { ArrowRight, Check, ChevronLeft, Microscope, SlidersHorizontal, X } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { CellposeProfileId, LociDesktopApi } from "../shared/contracts";
import { workspaceTools, type RuntimeAction, type SetupApi, type SetupChoice, type SetupProgress,
  type SetupSnapshot } from "../shared/setup";
import BrandMark from "./BrandMark";
import SetupModelLibrary from "./SetupModelLibrary";
import { bytes, checkpoints, emptyChoice, plan, professions, recommended, runtimeLabels,
  targetLabels, toggle, toolDetails } from "./setup-plan";
import "./SetupDialog.css";

type Props = { api: SetupApi; desktop?: LociDesktopApi; initial: SetupSnapshot | null; manage: boolean;
  inStudy: boolean; onClose: () => void };
type Step = "start" | "work" | "features" | "review" | "complete";
const titles = { start: "Set up Loci", work: "What do you work on?", features: "Features and models",
  review: "Review your choices", complete: "Your workspace is ready" };
const phases = { checking: "Verifying files", downloading: "Downloading", reading: "Reading the pack", installing: "Installing the worker" };
const changeEvent = (choice: SetupChoice) => window.dispatchEvent(new CustomEvent("loci-setup-changed", { detail: choice }));
const initialChoice = (snapshot: SetupSnapshot | null): SetupChoice =>
  snapshot?.saved && snapshot.saved.mode !== "skip" ? snapshot.saved : { ...emptyChoice, mode: "custom" };

export default function SetupDialog({ api, desktop, initial, manage, inStudy, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null), content = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null), titleId = useId();
  const [step, setStep] = useState<Step>(manage ? "features" : "start");
  const [snapshot, setSnapshot] = useState(initial);
  const [choice, setChoice] = useState<SetupChoice>(() => initialChoice(initial));
  const [action, setAction] = useState<RuntimeAction | null>(null);
  const [weights, setWeights] = useState<CellposeProfileId[]>([]);
  const [verified, setVerified] = useState<CellposeProfileId[]>([]);
  const [query, setQuery] = useState("");
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false), [modelBusy, setModelBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState("");
  const [progress, setProgress] = useState<SetupProgress | null>(null);
  const [finished, setFinished] = useState<string[]>([]);
  const [task, setTask] = useState<CellposeProfileId | "runtime" | null>(null);
  const lock = useRef(false), stopped = useRef(false);
  const disabled = busy || modelBusy;
  useLayoutEffect(() => {
    const el = dialog.current!;
    const previous = document.activeElement;
    if (el.showModal) el.showModal(); else el.setAttribute("open", "");
    return () => {
      if (el.close) el.close(); else el.removeAttribute("open");
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true });
    };
  }, []);
  useLayoutEffect(() => {
    if (content.current) content.current.scrollTop = 0;
    heading.current?.focus({ preventScroll: true });
  }, [step]);
  useEffect(() => {
    if (initial) return;
    let alive = true;
    void api.read().then(result => {
      if (alive) { setSnapshot(result); setChoice(initialChoice(result)); }
    }).catch(() => { if (alive) setError("Couldn’t read the setup inventory. Your existing choices are unchanged."); });
    return () => { alive = false; };
  }, [api, initial, attempt]);
  useEffect(() => api.onProgress(setProgress), [api]);

  const r = snapshot?.runtime;
  const totals = snapshot && plan(snapshot, action, weights);
  const remote = choice.execution === "remote";
  const matches = (str: string) => str.toLowerCase().includes(query.trim().toLowerCase());
  const suggestions = recommended(choice.profiles);
  const runtimeActions: RuntimeAction[] = [];
  if (r?.version && !r.bundled) {
    if (!r.installed) {
      if (r.online) runtimeActions.push("download");
      runtimeActions.push("offline");
    } else {
      runtimeActions.push(r.enabled ? "disable" : "enable", r.pinned ? "unpin" : "pin");
      if (!r.enabled && !r.running && !r.pinned) runtimeActions.push("remove");
    }
    if (r.cached) runtimeActions.push("repair", "clear-cache");
  }
  const availableActions = runtimeActions.filter(a => !remote || !["enable", "repair", "download", "offline"].includes(a));
  const groups = workspaceTools.filter(id => matches(toolDetails[id].join(" ")));
  const showRuntime = matches("local torch pytorch cellpose livecell segmentation runtime offline");
  const availableWeights = checkpoints.filter(([, name]) => matches(name + " model weights"));
  const showLibrary = !query.trim() || matches("your models onnx bioimage.io local import");
  const move = (s: Step) => { setStep(s); setError(""); setConsent(false); setQuery(""); };
  const close = () => {
    if (disabled) return;
    if (!snapshot || manage || step === "complete" || finished.length) onClose();
    else void apply(true);
  };
  async function cancel() {
    stopped.current = true;
    try {
      if (task === "runtime") await api.cancel();
      else if (task) await desktop?.cancelCellposeDownload(task);
    } catch { setError("Couldn’t confirm cancellation. Waiting for the current operation to settle."); }
  }
  async function apply(skip = false) {
    if (lock.current || modelBusy || !snapshot || !totals || (!skip && totals.needsConsent && !consent)) return;
    lock.current = true; stopped.current = false;
    setBusy(true); setError(""); setProgress(null);
    try {
      if (!skip && action) {
        setTask("runtime");
        const runtime = await api.runtime(action);
        if (!runtime) { setError("No pack selected. Choose the matching .locipack file to continue."); return; }
        setSnapshot({ ...snapshot, runtime });
        setFinished(items => [...items, `Local Torch (${runtimeLabels[action]})`]);
        setAction(null);
      }
      if (!skip && desktop) for (const profile of weights) {
        if (stopped.current) break;
        setProgress(null); setTask(profile);
        const status = await desktop.getCellposeStatus(profile);
        if (stopped.current) break;
        const ready = status.model.verified ? status : await desktop.downloadCellposeModel(profile);
        if (!ready.model.verified || ready.profileId !== profile) throw new Error();
        setFinished(items => [...items, checkpoints.find(([id]) => id === profile)![1] + " verified"]);
        setVerified(items => [...items, profile]);
        setWeights(items => items.filter(id => id !== profile));
      }
      if (stopped.current) { setError("Stopped. Completed items are listed below."); return; }
      setTask(null);
      const saved = await api.save(skip ? emptyChoice : choice);
      changeEvent(saved);
      if (skip) onClose(); else move("complete");
    } catch (err) {
      setConsent(false);
      if (skip) { onClose(); return; }
      const reason = err instanceof Error && /not enough space|expired|matching runtime pack|unpin and disable/i.test(err.message);
      setError(stopped.current ? "Stopped. You can retry or return to the workbench."
        : reason ? "Check free space, the build and the pack version. Disable and reopen before removing a worker."
        : "Couldn’t finish setup. Check the selected package, connection and storage. Verified items are kept.");
      try { setSnapshot(await api.read()); } catch { /* Keep the last known selection available. */ }
    } finally {
      setProgress(null); setTask(null); setBusy(false); lock.current = false;
    }
  }
  function setTarget(execution: SetupChoice["execution"]) {
    setChoice({ ...choice, execution, tools: execution === "local" ? choice.tools
      : [...new Set([...choice.tools, "remote-compute" as const])] });
    if (execution === "remote") { setWeights([]); setAction(null); }
  }
  const restart = r && r.enabled !== r.running;
  const focusGroup = (id: string) => {
    setQuery("");
    requestAnimationFrame(() => {
      const group = dialog.current?.querySelector<HTMLElement>("#" + id);
      group?.scrollIntoView({ block: "start" });
      group?.focus({ preventScroll: true });
    });
  };
  const skipText = manage ? "Cancel" : finished.length || (error && !snapshot) ? "Close" :
    !snapshot ? "Skip for now" : r?.bundled ? "Skip setup" : "Skip and install core";
  return <dialog className="setup-dialog" ref={dialog} aria-labelledby={titleId} data-testid="setup-dialog"
    onCancel={e => { e.preventDefault(); close(); }} onKeyDown={e => e.stopPropagation()}>
    <header>
      <div className="setup-brand"><BrandMark /> Loci</div>
      {step !== "start" && <nav aria-label="Setup progress">{(["work", "features", "review"] as Step[]).map((id, i) =>
        <span key={id} aria-current={step === id ? "step" : undefined}>{i + 1} {["Your work", "Features", "Review"][i]}</span>)}</nav>}
      {manage && <button className="settings-icon-button" aria-label="Close setup" disabled={disabled} onClick={close}><X size={16} /></button>}
    </header>
    <div className="setup-body" ref={content} data-step={step}>
      <h2 id={titleId} tabIndex={-1} ref={heading}>{titles[step]}</h2>
      {!snapshot && !error && <p role="status">Reading installed features…</p>}
      {snapshot && r && totals && <>
      {step === "start" && <>
        <p>Open images, annotate and measure with the tools already here. Choose what to keep close and add local models when you need them.</p>
        <div className="setup-paths">
          <button data-testid="setup-guided" onClick={() => { setChoice({ ...choice, mode: "guided" }); move("work"); }}>
            <Microscope /><span><strong>Guide me</strong><small>Discover tools for your research.</small></span><ArrowRight /></button>
          <button data-testid="setup-custom" onClick={() => { setChoice({ ...choice, mode: "custom", profiles: [] }); move("features"); }}>
            <SlidersHorizontal /><span><strong>Choose features myself</strong><small>Select tools, runtimes and models.</small></span><ArrowRight /></button>
        </div>
        <p className="setup-hint">You can change these choices in Settings → Capabilities.</p>
      </>}
      {step === "work" && <>
        <p>Choose any combination. We’ll suggest shortcuts and leave model downloads up to you.</p>
        <div className="setup-lines">{professions.map(([id, label, detail]) =>
          <label key={id}><input type="checkbox" data-testid={"setup-profile-" + id} checked={choice.profiles.includes(id)}
            onChange={() => {
              const profiles = toggle(choice.profiles, id);
              setChoice({ ...choice, mode: "guided", profiles, tools: recommended(profiles) });
            }} /><span><strong>{label}</strong><small>{detail}</small></span></label>)}</div>
      </>}
      {step === "features" && <>
        <div className="setup-filter">
          <input type="search" value={query} aria-label="Search features and models" placeholder="Search features and models"
            onChange={e => setQuery(e.target.value)} disabled={modelBusy} />
          <div className="setup-jump">
            <button className="button button-link" disabled={modelBusy} onClick={() => focusGroup("setup-worker")}>Local Torch</button>
            <button className="button button-link" disabled={modelBusy} onClick={() => focusGroup("setup-models")}>Your models</button>
          </div>
        </div>
        <fieldset className="setup-target"><legend>Where will you run analyses?</legend>
          {(Object.keys(targetLabels) as SetupChoice["execution"][]).map(target =>
            <label key={target}><input type="radio" name="setup-target" checked={choice.execution === target}
              data-testid={"setup-" + target} onChange={() => setTarget(target)} />{targetLabels[target]}</label>)}
        </fieldset>
        {choice.execution !== "local" && <p className="setup-hint">Remote jobs need a prepared target in Compute. This choice prioritizes remote tools.
          Existing local installs stay in place. No data is sent.</p>}
        {groups.length > 0 && <section>
          <div className="setup-section"><h3>Workspace shortcuts <span className="setup-count">{choice.tools.length} selected</span></h3><button className="button button-link"
            onClick={() => setChoice({ ...choice, tools: choice.tools.length === workspaceTools.length ? [] : [...workspaceTools] })}>
            {choice.tools.length === workspaceTools.length ? "Clear all" : "Select all"}</button></div>
          <p>Selected tools appear first after recent items in command search. All tools stay searchable.</p>
          <div className="setup-lines">{groups.map(id =>
            <label key={id}><input type="checkbox" data-testid={"setup-tool-" + id} checked={choice.tools.includes(id)}
              onChange={() => setChoice({ ...choice, tools: toggle(choice.tools, id) })} />
              <span><strong>{toolDetails[id][0]}</strong><small>{toolDetails[id][1]}</small></span>
              {suggestions.includes(id) && <small>Recommended</small>}</label>)}</div>
        </section>}
        {showRuntime && <section id="setup-worker" tabIndex={-1}>
          <div className="setup-section"><h3>Local Torch worker</h3>
            <span>{r.bundled ? "Included" : r.running ? "Active" : r.installed ? "Installed" : r.version ? "Optional" : "Unavailable"}</span></div>
          <p>Runs Cellpose locally. Requires core and separate weights. {r.installedBytes !== null && bytes(r.installedBytes) + " installed size."}</p>
          {r.issue && <p role="status">{r.issue}</p>}
          {!!r.retained && <p>Loci application data contains {r.retained} other worker {r.retained === 1 ? "folder" : "folders"}. Repair preserves unrecognized files for manual review.</p>}
          {r.pinned && <p>Pinned to this build. Unpin before removal.</p>}
          {restart && <p>Reopen Loci to {r.enabled ? "activate this worker" : "switch to core"}.</p>}
          {r.cached && <p>Matching cached pack ({bytes(r.downloadBytes)})</p>}
          {availableActions.length > 0 && <div className="setup-actions">{availableActions.map(a =>
            <button className="button" key={a} data-testid={"setup-" + a} aria-pressed={action === a} onClick={() => {
              const next = action === a ? null : a;
              setAction(next);
              if (!plan(snapshot, next, weights).prepared) setWeights([]);
            }}>{runtimeLabels[a]}</button>)}</div>}
          {!r.online && r.version && !r.installed && !remote && <p>Choose a matching .locipack file after review.</p>}
        </section>}
        {!remote && !!desktop?.downloadCellposeModel && !!availableWeights.length && <section>
          <h3>Optional checkpoints</h3>
          <p>{totals.prepared ? "Existing files are checked before downloading from Hugging Face." : "Enable or select a local Torch worker to choose weights."}</p>
          <div className="setup-lines">{availableWeights.map(([id, label]) => <label key={id}>
            <input type="checkbox" checked={weights.includes(id) || verified.includes(id)}
              disabled={!totals.prepared || verified.includes(id)} onChange={() => setWeights(toggle(weights, id))} />
            <strong>{label}</strong><small>{verified.includes(id) ? "Verified" : bytes(snapshot.modelBytes[id])}</small>
          </label>)}</div>
        </section>}
        {showLibrary && <section id="setup-models" tabIndex={-1}><SetupModelLibrary api={api} inStudy={inStudy} disabled={busy} onBusyChange={setModelBusy} /></section>}
        {!showLibrary && !groups.length && !showRuntime && (remote || !desktop || !availableWeights.length) && <p>No matching tools or models.</p>}
      </>}
      {step === "review" && <>
        <p>{snapshot.device}</p>
        <dl>
          <dt>Workspace</dt><dd>{choice.tools.map(id => toolDetails[id][0]).join(", ") || "Standard tool order"}</dd>
          <dt>Compute preference</dt><dd>{targetLabels[choice.execution]}</dd>
          <dt>Local Torch</dt><dd>{action ? runtimeLabels[action] : "No change"}</dd>
          <dt>Models</dt><dd>{checkpoints.filter(([id]) => weights.includes(id)).map(([, name]) => name).join(", ") || "No downloads selected"}</dd>
          <dt>Destination</dt><dd>Loci application data for your account</dd>
          <dt>Download</dt><dd>{totals.transfer ? "Up to " : ""}{bytes(totals.transfer)}</dd>
          {totals.installing && <><dt>Worker and cache</dt><dd>{bytes(r.installedBytes)} and {bytes(r.downloadBytes)} {action === "repair" && "(cached)"}</dd></>}
          {weights.length > 0 && <><dt>Model files</dt><dd>{bytes(totals.size)}</dd></>}
          {!!totals.peak && <><dt>Peak extra space</dt><dd>About {bytes(totals.peak)}. Available {bytes(r.availableBytes)}.</dd></>}
        </dl>
        {action === "remove" && <p>Only the disabled worker will be removed. Your models, studies and results will remain.</p>}
        {action === "clear-cache" && <p>This removes the cached installer. You’ll need the pack again for repairs.</p>}
        {totals.short && <p className="setup-warning">The estimated space exceeds free storage. Free space or adjust your choices.</p>}
        {totals.needsConsent && <section className="setup-terms">
          {totals.installing && <p>{r.licenses.join(". ")}</p>}
          {weights.length > 0 && <p>Checkpoints come from mouseland/cellpose-sam on Hugging Face. Review model rights for your intended use. Each exact revision is verified before import.</p>}
          {desktop?.openCellposeModelPage && checkpoints.filter(([id]) => weights.includes(id)).map(([id, name]) =>
            <button key={id} className="button button-link" disabled={busy}
              onClick={() => void desktop.openCellposeModelPage(id).catch(() => setError("Couldn’t open the checkpoint source."))}>
              {name} source ↗
            </button>)}
          <label><input type="checkbox" data-testid="setup-terms" disabled={busy} checked={consent}
            onChange={e => setConsent(e.target.checked)} />I agree to the applicable licences and authorize these installs.</label>
        </section>}
      </>}
      {step === "complete" && <>
        <p>Find your tools in command search. Change your setup at any time in Settings → Capabilities.</p>
        {restart && <p className="setup-restart">Quit and reopen Loci to {r.enabled ? "activate Local Torch" : "return to core"}. Your current session stays on the same worker.</p>}
        {choice.execution !== "local" && <p>Open Settings → Compute to check a prepared remote target before submitting a job.</p>}
        <div className="setup-lines">{choice.tools.map(id => <div key={id}><Check size={16} />{toolDetails[id][0]}</div>)}</div>
      </>}
      {(step === "complete" || step === "review") && finished.map((item, i) => <p key={i}>{item}</p>)}
      </>}
    </div>
    <footer>
      {busy && task && <section role="status" className="setup-progress">
          <strong>{task === "runtime" ? "Local Torch" : checkpoints.find(([id]) => id === task)?.[1]}</strong>
          <p>{progress ? `${phases[progress.phase]} (${bytes(progress.received)} of ${bytes(progress.total)})` : "Preparing and verifying…"}</p>
          <progress max={progress?.total ?? 1} value={progress?.received} />
        </section>}
      {error && <p role="alert">{error}</p>}
      {step !== "complete" && !busy && <button className="button button-quiet" data-testid="setup-skip" disabled={modelBusy} onClick={close}>{skipText}</button>}
      {busy && task && <button className="button" onClick={() => void cancel()}>Cancel installation</button>}
      <div className="setup-spacer" />
      {!snapshot && error && <button className="button" onClick={() => { setAttempt(attempt + 1); setError(""); }}>Retry</button>}
      {step !== "start" && step !== "complete" && snapshot && !busy &&
        <button className="button" disabled={modelBusy} onClick={() => move(step === "review" ? "features"
          : step === "work" ? "start" : manage || choice.mode === "guided" ? "work" : "start")}>
          <ChevronLeft size={14} />{manage && step === "features" ? "Your work" : "Back"}</button>}
      {step === "review" && <button className="button button-primary" data-testid="setup-apply"
        disabled={disabled || !totals || (totals.needsConsent && !consent) || (!!weights.length && !totals.prepared)}
        onClick={() => void apply()}>{busy ? "Applying…" : error ? "Retry" : "Apply"}</button>}
      {(step === "work" || step === "features") && snapshot && <button className="button button-primary" data-testid="setup-next"
        disabled={disabled || (!!weights.length && !totals?.prepared)} onClick={() => move(step === "work" ? "features" : "review")}>
        {step === "work" ? "Next" : "Review choices"} <ArrowRight size={14} /></button>}
      {step === "complete" && <button className="button button-primary" data-testid="setup-done" onClick={onClose}>Done</button>}
    </footer>
  </dialog>;
}
