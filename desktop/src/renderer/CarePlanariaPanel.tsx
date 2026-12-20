import { useZooSetupChange } from "./model-zoo/setup-change";
import { useRuntimeInstallPlan } from "./use-runtime-install-plan";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import {
  CARE_PLANARIA_DEMO, CARE_PLANARIA_JOB_PREFIX, carePlanariaTarget, checkedCarePlanariaResult,
  type CareLayerField, type CarePlanariaPreview, type CarePlanariaRequest, type CarePlanariaResult, type CarePlanariaStatus, type CareRuntimeInstaller,
} from "../shared/care-planaria";
import type { ResearchResult, ResearchSelection, ResearchSource } from "../shared/research-contracts";

export interface CarePlanariaPanelProps {
  source: ResearchSource;
  selection: ResearchSelection;
  status: CarePlanariaStatus | null;
  statusError?: string;
  busy: boolean;
  selected: ResearchResult | null;
  /** Omit when the Workbench already displays the linked primary image beside this panel. */
  sourceView?: ReactNode;
  onSelectRegion: () => void;
  onApplyRegion: (region: Pick<ResearchSelection, "x" | "y" | "width" | "height" | "z" | "z_stop">) => void;
  onRefreshStatus: () => Promise<void>;
  runtimeInstaller: CareRuntimeInstaller;
  onChooseRuntime: () => Promise<void>;
  onChooseArchive: () => Promise<void>;
  demoDownload?: { install: () => Promise<void>; cancel: () => Promise<boolean> };
  /** Resolve null only after the engine confirms cancellation without a saved result. */
  onPreview: (request: CarePlanariaRequest, key: string) => Promise<CarePlanariaPreview | null>;
  onRun: (request: CarePlanariaRequest, key: string) => Promise<CarePlanariaResult | null>;
  /** True acknowledges the request. The run promise supplies the final job outcome. */
  onCancel: (key: string) => Promise<boolean>;
  onInspect: (result: CarePlanariaResult, field: CareLayerField) => Promise<void>;
}
type Action = "install" | "refresh" | "runtime" | "archive" | "download" | "preview" | "run" | "inspect";
type Task = { action: Action; key: string; scope: string; sourceName: string };
type Message = {scope: string; error: boolean; text: string};
const errorText = (e: unknown) => e instanceof Error ? e.message : "CARE could not finish this action.";

type Progress = Awaited<ReturnType<CareRuntimeInstaller["stardistInstallProgress"]>>;
const byteSize = (n: number) => n >= 1e9 ? `${(n / 1e9).toFixed(2)} GB` : `${(n / 1e6).toFixed(1)} MB`;
const phaseNames = {pending:"Preparing",download:"Downloading",unpack:"Unpacking",install:"Installing",verify:"Verifying",ready:"Finishing"};

function RegionEditor({source, selection, disabled, onApplyRegion}: Pick<CarePlanariaPanelProps,
  "source" | "selection" | "onApplyRegion"> & {disabled: boolean}) {
  const [error, setError] = useState("");
  const grid = source.metadata.levels?.[0]?.dimensions;
  if (!grid || Math.min(grid.z, grid.y, grid.x) < 8 || selection.level !== 0) return null;
  const target = carePlanariaTarget(source, selection);
  // A large or freehand selection gets an editable suggestion inside the acquired grid.
  // It becomes the active ROI only when the researcher applies it.
  const size = (span: number, limit: number, preferred: number) =>
    Math.max(8, Math.floor(Math.min(span, limit, preferred) / 8) * 8);
  const center = (start: number, span: number, chosen: number, limit: number) =>
    Math.max(0, Math.min(limit - chosen, start + Math.floor((span - chosen) / 2)));
  const zSpan = selection.z_stop === undefined ? 1 : selection.z_stop - selection.z;
  const valid = typeof target !== "string";
  const width = valid ? selection.width : size(selection.width, grid.x, 96);
  const height = valid ? selection.height : size(selection.height, grid.y, 96);
  const depth = valid ? zSpan : size(selection.z_stop === undefined ? 24 : zSpan, grid.z, 24);
  const fields = [
    ["First X", center(selection.x, selection.width, width, grid.x) + 1, 1, grid.x, 1],
    ["First Y", center(selection.y, selection.height, height, grid.y) + 1, 1, grid.y, 1],
    ["First Z", center(selection.z, zSpan, depth, grid.z) + 1, 1, grid.z, 1],
    ["Width", width, 8, Math.min(128, grid.x), 8], ["Height", height, 8, Math.min(128, grid.y), 8],
    ["Depth", depth, 8, Math.min(128, grid.z), 8],
  ] as const;
  return <details><summary>Edit native region</summary>
    <p>First positions are 1-based. Width, height and depth are in voxels.</p>
    <form onSubmit={e => {
      e.preventDefault();
      if (disabled) return;
      const form = new FormData(e.currentTarget);
      const n = (key: string) => Number(form.get(key));
      const z = n("First Z") - 1;
      const region = {x: n("First X") - 1, y: n("First Y") - 1, z, width: n("Width"), height: n("Height"), z_stop: z + n("Depth")};
      const checked = carePlanariaTarget(source, {...selection, ...region});
      if (typeof checked === "string") { setError(checked); return; }
      setError(""); onApplyRegion(region);
    }}><div className="research-grid">
      {fields.map(([name, value, min, max, step]) => <label key={name}>{name}
        <input type="number" name={name} defaultValue={value} min={min} max={max} step={step} required disabled={disabled}/>
      </label>)}
    </div>
      {error && <p role="alert">{error}</p>}
      <button disabled={disabled}>Apply region</button>
    </form>
  </details>;
}

export function CarePlanariaPanel(props: CarePlanariaPanelProps) {
  const { source, selection: s, selected, busy, status } = props;
  const target = carePlanariaTarget(source, s);
  const series = source.metadata.selected_series;
  const scope = JSON.stringify([source.id, source.sha256, series, s.level, s.t, s.c, s.x, s.y, s.z, s.width, s.height, s.z_stop]);
  const inputDescriptionId = useId();
  const [local, setLocal] = useState<CarePlanariaResult | null>(null);
  const [preview, setPreview] = useState<CarePlanariaPreview | null>(null);
  const [message, setMessage] = useState<Message | null>(null);
  const [pending, setPending] = useState<Task | null>(null);
  const [cancelState, setCancelState] = useState<"idle" | "asking" | "requested">("idle");
  const current = useRef<Task | null>(null), cancelAttempt = useRef<Task | null>(null);
  const mounted = useRef(false), latestScope = useRef(scope);
  latestScope.current = scope;
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => { setLocal(null); setPreview(null); setMessage(null); }, [scope]);
  useEffect(() => { setLocal(null); }, [selected?.id, selected?.revision_hash]);
  const { plan, error: planError, retry: retryPlan } = useRuntimeInstallPlan(
    status?.platform_supported && !status.runtime_ready ? props.runtimeInstaller.stardistInstallPlan : undefined,
  );
  const [progress, setProgress] = useState<Progress>(null);
  const [runtimeCancel, setRuntimeCancel] = useState<"idle" | "asking" | "requested">("idle");
  const [runtimeMessage, setRuntimeMessage] = useState("");
  const stopping = useRef(false);
  const installing = pending?.action === "install";
  const { stardistInstallProgress } = props.runtimeInstaller;
  const refreshRef = useRef(props.onRefreshStatus);
  refreshRef.current = props.onRefreshStatus;
  useEffect(() => {
    let live = true, sawActive = false, timer: number | undefined;
    const poll = async () => {
      let active = false;
      try {
        const next = await stardistInstallProgress();
        if (!live) return;
        active = next?.state === "running" || next?.state === "pending";
        setProgress(active ? next : null);
        if (!active && sawActive && !installing) {
          setRuntimeCancel("idle"); stopping.current = false;
          await refreshRef.current();
        }
        sawActive = active;
      } catch (e) {
        if (live) setRuntimeMessage(errorText(e));
        active = sawActive;
      }
      if (live && (active || installing)) timer = window.setTimeout(() => void poll(), 500);
    };
    void poll();
    return () => { live = false; window.clearTimeout(timer); };
  }, [stardistInstallProgress, installing]);
  const runtimeActive = installing || progress !== null;
  useZooSetupChange("care-planaria-3d", runtimeActive || pending !== null, () => { void refreshRef.current(); });
  const locked = busy || pending !== null || runtimeActive;
  const fits = plan?.platform_supported && plan.available_bytes >= plan.required_free_bytes;
  const [field, setField] = useState<CareLayerField>("image");
  useEffect(() => { setField("image"); }, [scope, selected?.id, selected?.revision_hash]);
  const canRestore = typeof target !== "string" && status?.ready === true && !props.statusError;
  let saved: CarePlanariaResult | null = null;
  if (typeof target !== "string") {
    for (const candidate of [local, selected]) {
      if (!candidate) continue;
      try { saved = checkedCarePlanariaResult(candidate, target); break; }
      catch { /* Results from another source, series or region belong to that view. */ }
    }
  }

  async function perform(action: Action) {
    if (busy || runtimeActive || current.current || ((action === "run" || action === "preview") && !canRestore) ||
        (action === "install" && (!fits || status?.runtime_ready))) return;
    const task: Task = { action, key: action === "run" ? CARE_PLANARIA_JOB_PREFIX + crypto.randomUUID() :
      action === "preview" ? "care-planaria-preview:" + crypto.randomUUID() : "",
      scope, sourceName: source.name };
    current.current = task;
    setPending(task); setMessage(null); setCancelState("idle");
    const visible = () => mounted.current && current.current === task && latestScope.current === scope;
    try {
      if (action === "preview" && typeof target !== "string") {
        setPreview(null);
        const output = await props.onPreview({ ...target, planaria_nuclear_confirmed: true }, task.key);
        if (!visible()) return;
        setPreview(output);
        if (!output) setMessage({scope, error: false, text: "Preview cancelled."});
      } else if (action === "run" && typeof target !== "string") {
        const output = await props.onRun({ ...target, planaria_nuclear_confirmed: true }, task.key);
        if (!visible()) return;
        if (output === null) setMessage({ scope, error: false, text: "Restoration cancelled." });
        else setLocal(checkedCarePlanariaResult(output, target));
      } else if (action === "install") {
        setRuntimeMessage(""); setRuntimeCancel("idle"); stopping.current = false;
        try { await props.runtimeInstaller.installStarDistRuntime(); }
        finally {
          if (mounted.current) {
            setProgress(null); setRuntimeCancel("idle"); stopping.current = false;
            await refreshRef.current();
          }
        }
      } else if (action === "inspect" && saved) await props.onInspect(saved, field);
      else if (action === "runtime") await props.onChooseRuntime();
      else if (action === "archive") await props.onChooseArchive();
      else if (action === "download") await props.demoDownload?.install();
      else if (action === "refresh") await props.onRefreshStatus();
    } catch (e) {
      if (visible()) {
        const cancelled = /cancelled|canceled|interrupted/i.test(errorText(e)) && cancelAttempt.current === task;
        const cancelledMessage = action === "download" ? "Checkpoint download cancelled."
          : action === "preview" ? "Preview cancelled." : "Restoration cancelled.";
        setMessage({ scope, error: !cancelled, text: cancelled ? cancelledMessage : errorText(e) });
      }
    } finally {
      if (current.current === task) {
        current.current = null; cancelAttempt.current = null;
        if (mounted.current) { setPending(null); setCancelState("idle"); }
      }
    }
  }

  async function cancel(task: Task) {
    if (current.current !== task || cancelAttempt.current === task) return;
    cancelAttempt.current = task;
    setCancelState("asking");
    try {
      const accepted = task.action === "download" ? await props.demoDownload?.cancel() : await props.onCancel(task.key);
      if (!mounted.current || current.current !== task) return;
      if (accepted) { setCancelState("requested"); setMessage(null); }
      else {
        cancelAttempt.current = null; setCancelState("idle");
        setMessage({ scope: latestScope.current, error: true, text: "Cancellation was not accepted. Waiting for the job outcome." });
      }
    } catch (e) {
      if (mounted.current && current.current === task) {
        cancelAttempt.current = null; setCancelState("idle");
        setMessage({ scope: latestScope.current, error: true, text: errorText(e) });
      }
    }
  }

  async function cancelRuntime() {
    if (!runtimeActive || stopping.current) return;
    stopping.current = true; setRuntimeCancel("asking"); setRuntimeMessage("");
    try {
      const accepted = await props.runtimeInstaller.cancelStarDistInstall();
      if (!mounted.current || !stopping.current) return;
      if (accepted) setRuntimeCancel("requested");
      else {
        stopping.current = false; setRuntimeCancel("idle");
        setRuntimeMessage("Cancellation was not accepted. Check the installation progress.");
      }
    } catch (e) {
      if (mounted.current && stopping.current) {
        stopping.current = false; setRuntimeCancel("idle"); setRuntimeMessage(errorText(e));
      }
    }
  }
  const cal = source.metadata.levels?.[0]?.calibration;
  const hasSpacing = cal?.axes === "ZYX" && cal.spacing?.length === 3 &&
    cal.spacing.every(n => Number.isFinite(n) && n > 0) &&
    ["um", "µm", "μm", "micrometer", "micrometers", "nm", "mm", "m"].includes(cal.unit ?? "");
  return <section className="research-panel" aria-label="CARE Planaria restoration">
    <h2>Restore Planaria nuclear fluorescence</h2>
    {props.sourceView}
    <h3>Source region</h3>
    <p>{source.name}{series !== undefined && `, Series ${series + 1}`}, T {s.t + 1}, C {s.c + 1}
      {source.metadata.channel_names?.[s.c] && ` (${source.metadata.channel_names[s.c]})`}</p>
    {typeof target === "string" ? <>
      {source.metadata.dimensions && <p>Source stack {source.metadata.dimensions.z} × {source.metadata.dimensions.y} × {source.metadata.dimensions.x} voxels (Z × Y × X).</p>}
      <p role="status">{target}</p>
    </> : <>
      <p>X {s.x + 1}–{s.x + s.width}, Y {s.y + 1}–{s.y + s.height}, Z {s.z + 1}–{target.selection.z_stop} (1-based)</p>
      <p>{target.selection.z_stop - s.z} × {s.height} × {s.width} native voxels (Z × Y × X).
        {" "}{hasSpacing ? `Spacing ${cal!.spacing!.join(" × ")} ${cal!.unit}.` : "Physical spacing unavailable."}</p>
    </>}
    <button disabled={locked} onClick={props.onSelectRegion}>Select region on source image</button>
    <RegionEditor key={scope} source={source} selection={s} disabled={locked} onApplyRegion={props.onApplyRegion}/>

    <h3>Local setup</h3>
    {props.statusError && <p role="alert">{props.statusError}</p>}
    {status === null || props.statusError ? <>
      {!props.statusError && <p role="status">Checking local setup…</p>}
      <button disabled={locked} onClick={() => void perform("refresh")}>Check setup</button>
    </> : !status.platform_supported ? <p>This CPU runtime requires Windows x64 or an Apple silicon Mac.</p> : <>
      {status.runtime_ready ? <p>Shared StarDist CPU runtime registered.</p> : !runtimeActive && <>
        {plan ? <section aria-label="CPU runtime setup">
          <p>{plan.download_bytes ? `${byteSize(plan.download_bytes)} download.` : "Installs from the verified local cache."}
            {" "}{byteSize(plan.required_free_bytes)} free space required, {byteSize(plan.available_bytes)} available.</p>
          <p>Local CPU runtime. StarDist and CSBDeep use BSD-3-Clause, and TensorFlow uses Apache-2.0.
            Other packages retain their own licences.</p>
          {!fits && <p role="status">{plan.platform_supported ? "Free more space and check the plan again." : "The installer does not support this computer."}</p>}
          <div className="research-actions">
            <button disabled={locked || !fits} onClick={() => void perform("install")}>Install shared CPU runtime</button>
            {!fits && <button disabled={locked} onClick={retryPlan}>Check again</button>}
          </div>
        </section> : planError ? <><p role="alert">{planError}</p><button disabled={locked} onClick={retryPlan}>Check again</button></> : <p role="status">Checking disk space…</p>}
        <button disabled={locked} onClick={() => void perform("runtime")}>Choose installed CPU environment…</button>
      </>}
      {status.model_ready ? <p>CARE checkpoint verified.</p> : <>
        <p>CSBDeep provides this checkpoint for demonstration.</p>
        {props.demoDownload && (pending?.action === "download" ? <div className="research-actions">
          <span role="status">{cancelState === "requested" ? "Cancellation requested" : "Downloading and verifying checkpoint…"}</span>
          <button disabled={cancelState !== "idle"} onClick={() => void cancel(pending)}>Cancel download</button>
        </div> : <button disabled={locked} onClick={() => void perform("download")}>Download demo checkpoint ({byteSize(CARE_PLANARIA_DEMO.sizeBytes)})</button>)}
        <button disabled={locked} onClick={() => void perform("archive")}>Choose local checkpoint ZIP…</button>
      </>}
    </>}
    {runtimeActive && <div className="research-actions">
      <span role="status">{runtimeCancel === "requested" ? "Cancellation requested" : phaseNames[progress?.phase ?? "pending"]}, Shared CPU runtime</span>
      <progress aria-label="Shared CPU runtime installation"
        max={progress?.total_bytes || 1} value={progress?.phase === "download" && progress.total_bytes > 0 ? progress.completed_bytes : undefined}/>
      {progress?.phase === "download" && progress.total_bytes > 0 && <span>{byteSize(progress.completed_bytes)} of {byteSize(progress.total_bytes)}</span>}
      <button disabled={runtimeCancel !== "idle"} onClick={() => void cancelRuntime()}>Cancel runtime installation</button>
    </div>}
    {runtimeMessage && <p role="alert">{runtimeMessage}</p>}

    <h3>Restoration</h3>
    <p>The model uses only the selected crop, including at its edges. The restored image shows predicted intensity.
      Laplace scale describes the model’s predicted spread in the same relative intensity units.
      Use the original uint16 layer for detector measurements.</p>
    {typeof target !== "string" && <>
      <p id={inputDescriptionId}>Input channel: low-light Planaria nuclear fluorescence.</p>
      <button aria-describedby={inputDescriptionId} disabled={locked || !canRestore} onClick={() => void perform("preview")}>Preview restoration</button>
      <button aria-describedby={inputDescriptionId} className="research-primary" disabled={locked || !canRestore} onClick={() => void perform("run")}>Run and save restoration</button>
    </>}
    {preview && <figure className="model-pilot-comparison" aria-label="CARE restoration preview">
      <figure><img src={preview.raw} alt="Original detector signal"/><figcaption>Original</figcaption></figure>
      <figure><img src={preview.restored} alt="Predicted CARE intensity"/><figcaption>Restored</figcaption></figure>
      <figcaption>Source Z {preview.nativeZ + 1}. Each image uses its own display range.</figcaption>
    </figure>}
    {(pending?.action === "run" || pending?.action === "preview") && <div className="research-actions">
      <span role="status">{cancelState === "requested" ? "Cancellation requested" : "Restoration submitted"}, {pending.sourceName}</span>
      <button disabled={cancelState !== "idle"} onClick={() => void cancel(pending)}>Cancel restoration</button>
    </div>}
    {message?.scope === scope && <p role={message.error ? "alert" : "status"}>{message.text}</p>}
    {saved && <section aria-label="Saved CARE restoration">
      <label>Saved layer <select value={field} disabled={locked} onChange={e => setField(e.target.value as CareLayerField)}>
        <option value="image">Restored intensity</option><option value="scale">Laplace scale</option>
        <option value="raw">Original detector values</option>
      </select></label>
      <button disabled={locked} onClick={() => void perform("inspect")}>Open saved restoration</button>
    </section>}
  </section>;
}
