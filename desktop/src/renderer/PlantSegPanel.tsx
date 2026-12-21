import { useZooSetupChange } from "./model-zoo/setup-change";
import { SegmentationPreview, type SegmentationPreviewJobs } from "./SegmentationPreview";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import {
  centralPlantSegCrop, checkedPlantSegResult, checkedPlantSegStatus, plantSegSource, plantSegTarget,
  PLANTSEG_FILE, PLANTSEG_WEIGHTS, type PlantSegRequest, type PlantSegStatus,
} from "../shared/plantseg";
import type { ResearchDesktopApi, ResearchResult, ResearchSelection, ResearchSource } from "../shared/research-contracts";
import { ManagedModelSetupControl } from "./ManagedModelSetupControl";

interface Props {
  api: ResearchDesktopApi; source: ResearchSource; selection: ResearchSelection; busy: boolean;
  selected: ResearchResult | null;
  onSelect: (selection: ResearchSelection) => void;
  drawing?: boolean;
  onDraw?: () => void;
  previewJobs?: SegmentationPreviewJobs;
  onRun: (request: PlantSegRequest, key: string) => Promise<ResearchResult | null>;
  onCancel: (key: string) => Promise<void>;
  onInspect: (result: ResearchResult) => Promise<void>;
}

export function PlantSegPanel({ previewJobs, api, source, selection, selected, busy, onSelect, drawing = false, onDraw, onRun, onCancel, onInspect }: Props) {
  const [status, setStatus] = useState<PlantSegStatus | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [pending, setPending] = useState<"" | "runtime" | "weights" | "run" | "open">("");
  const [setupBusy, setSetupBusy] = useState(false);
  useZooSetupChange("plantseg-ovules-ds1x", setupBusy || Boolean(pending), () => setAttempt(n => n + 1));
  const inputDescriptionId = useId();
  const [error, setError] = useState("");
  const [cancelPending, setCancelPending] = useState(false);
  const [notice, setNotice] = useState("");
  const cancelledKey = useRef("");
  const [result, setResult] = useState<ResearchResult | null>(null);
  const active = useRef(false), jobKey = useRef(""), alive = useRef(false), generation = useRef(0);
  const applyStatus = useCallback((value: PlantSegStatus) => { generation.current++; setStatus(value); }, []);
  const refresh = useCallback(async () => {
    if (!api.plantsegStatus) throw new Error("PlantSeg is unavailable in this version of Loci.");
    return checkedPlantSegStatus(await api.plantsegStatus());
  }, [api.plantsegStatus]);
  useEffect(() => {
    let current = true;
    alive.current = true;
    const initial = generation.current;
    void refresh().then(value => {
      if (current && generation.current === initial) setStatus(value);
    }).catch(e => { if (current) setError(e instanceof Error ? e.message : "Could not check PlantSeg setup."); });
    return () => { current = false; alive.current = false; };
  }, [refresh, attempt]);
  const grid = plantSegSource(source, selection), target = plantSegTarget(source, selection);
  let saved = result ?? selected;
  try {
    if (typeof target === "string" || !saved) saved = null;
    else checkedPlantSegResult(saved, target.request);
  } catch { saved = null; }
  const locked = busy || setupBusy || Boolean(pending);

  async function perform(part: "runtime" | "weights" | "run" | "open") {
    if (locked || active.current) return;
    active.current = true; setPending(part); setError(""); setNotice("");
    try {
      if (part === "open") { if (saved) await onInspect(saved); }
      else if (part === "run") {
        if (drawing || !status?.ready || typeof target === "string") return;
        jobKey.current = `plantseg-run:${crypto.randomUUID()}`;
        const output = await onRun(target.request, jobKey.current);
        if (alive.current && output) setResult(checkedPlantSegResult(output, target.request));
        else if (alive.current && cancelledKey.current === jobKey.current) setNotice("Segmentation cancelled.");
      } else {
        const next = await api.setupPlantSeg?.(part);
        if (alive.current && next) applyStatus(checkedPlantSegStatus(next));
      }
    } catch (e) {
      if (alive.current) {
        const message = e instanceof Error ? e.message : "PlantSeg could not finish.";
        if (part === "run" && cancelledKey.current === jobKey.current && /(?:^|: )Analysis cancelled\.$/.test(message)) {
          setNotice("Segmentation cancelled.");
        } else setError(message);
      }
    }
    finally { active.current = false; jobKey.current = ""; if (alive.current) { setPending(""); setCancelPending(false); } }
  }
  async function cancel() {
    if (!jobKey.current || cancelPending) return;
    cancelledKey.current = jobKey.current;
    setCancelPending(true);
    try { await onCancel(jobKey.current); }
    catch (e) { if (alive.current) { setCancelPending(false); setError(e instanceof Error ? e.message : "Could not cancel PlantSeg."); } }
  }

  return <section className="research-panel" aria-label="PlantSeg 3D plant cells">
    <h2>PlantSeg 3D plant cells</h2>
    <p>Segment cells in an Arabidopsis ovule confocal cell-wall stack.</p>
    <ManagedModelSetupControl profile="plantseg" api={api} status={status} statusError={error}
      busy={busy || Boolean(pending)} offlinePending={pending === "runtime" || pending === "weights" ? pending : ""}
      canOfflineSetup={Boolean(api.setupPlantSeg)} onRetryStatus={() => { setError(""); setAttempt(n => n+1); }}
      onStatus={applyStatus} refreshStatus={refresh} installModel={api.installPlantSegModel ? async () => checkedPlantSegStatus(await api.installPlantSegModel!()) : undefined}
      onOfflineSetup={part => perform(part === "runtime" ? "runtime" : "weights")} onBusyChange={setSetupBusy}
      archiveName={PLANTSEG_FILE} archiveBytes={PLANTSEG_WEIGHTS.sizeBytes} archiveSha256={PLANTSEG_WEIGHTS.sha256}
      archiveSource="Zenodo 7772553" termsSummary="PlantSeg weights by Wolny et al. are licensed CC BY 4.0. Loci verifies the checkpoint and CPU decoder before use."
      unsupportedMessage="This CPU decoder requires Windows x64 or macOS 14 or later on Apple silicon."
      readyMessage={() => "CPU decoder and ovule checkpoint ready."} runtimeReadyBadge={() => "CPU decoder registered"}
      setupDescription="Review the optional CPU decoder and ovule checkpoint, or choose verified local files." />
    {error && <p role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    <h3>Source region</h3>
    <p>{source.name}, series {(source.metadata.selected_series ?? 0)+1}</p>
    {source.metadata.dimensions && <div className="research-grid">
      <label>Cell-wall channel <select disabled={locked} value={selection.c} onChange={e => onSelect({...selection, c: Number(e.target.value)})}>
        {Array.from({length: source.metadata.dimensions.c}, (_, c) => <option key={c} value={c}>{source.metadata.channel_names?.[c] || `Channel ${c+1}`}</option>)}
      </select></label>
      {source.metadata.dimensions.t > 1 && <label>Time point <input disabled={locked} type="number" min={1} max={source.metadata.dimensions.t} value={selection.t+1}
        onChange={e => { const t=e.target.valueAsNumber-1; if (Number.isInteger(t) && t>=0 && t<source.metadata.dimensions!.t) onSelect({...selection,t}); }} /></label>}
    </div>}
    {typeof grid !== "string" && <>
      <p>Acquisition Z × Y × X, 0.235 × {grid.xy} × {grid.xy} µm</p>
      <div className="research-actions">
        {onDraw && <button disabled={locked} aria-pressed={drawing} onClick={onDraw}>{drawing ? "Cancel drawing" : "Draw XY region"}</button>}
        <button disabled={locked} onClick={() => { const next=centralPlantSegCrop(source,selection); if (next) onSelect(next); }}>Use central crop</button>
      </div>
      {drawing && <p>Drag a rectangle on the source image.</p>}
      <details><summary>Edit crop</summary>
        <form onSubmit={e => {
          e.preventDefault(); if (locked) return;
          const fields = new FormData(e.currentTarget);
          const value = (k: string) => Number(fields.get(k));
          const next = {...selection, x:value("X first")-1,y:value("Y first")-1,z:value("Z first")-1,
            width:value("Width"), height:value("Height"),z_stop:value("Z last")};
          if (next.x+next.width>grid.d.x || next.y+next.height>grid.d.y || next.z_stop <= next.z) {
            setError("Choose a crop inside the source stack with the last Z at or after the first."); return;
          }
          onSelect(next);
        }}><div className="research-grid">
          {([["X first",selection.x+1,grid.d.x],["Y first",selection.y+1,grid.d.y],["Width",selection.width,grid.d.x],["Height",selection.height,grid.d.y],
            ["Z first",selection.z_stop === undefined ? 1 : selection.z+1,grid.d.z],["Z last",selection.z_stop ?? grid.d.z,grid.d.z]] as const).map(([label,v,max]) =>
            <label key={label}>{label}<input name={label} type="number" disabled={locked} required min={1} max={max} defaultValue={v}/></label>)}
        </div><button disabled={locked}>Apply crop</button></form>
      </details>
    </>}
    {typeof target === "string" ? <p role="status">{target}</p> : <>
      <p>X {target.request.selection.x+1}–{target.request.selection.x+target.request.selection.width}, Y {target.request.selection.y+1}–{target.request.selection.y+target.request.selection.height}, Z {target.request.selection.z+1}–{target.request.selection.z_stop} (1-based)</p>
      <p>Native context {target.context.join(" × ")} (Z × Y × X), including up to eight surrounding source voxels per side. Model grid {target.model.join(" × ")}.</p>
      <p>Cell volume and raw intensity cover the selected crop. Cells touching the crop border may extend beyond it.</p>
      <p id={inputDescriptionId}>Use the selected crop from an Arabidopsis ovule cell-wall channel.</p>
      {previewJobs && <SegmentationPreview jobs={previewJobs} model="plantseg" request={target.request}
        descriptionId={inputDescriptionId} disabled={locked || drawing || !status?.ready}/>}
      <div className="research-actions"><button className="research-primary" aria-describedby={inputDescriptionId}
        disabled={locked || drawing || !status?.ready} onClick={() => void perform("run")}>
        {pending === "run" ? "Segmenting plant cells…" : "Run and save cell labels"}</button>
        {pending === "run" && <button disabled={cancelPending} onClick={() => void cancel()}>{cancelPending ? "Cancelling…" : "Cancel segmentation"}</button>}
      </div>
    </>}
    {saved && <section aria-label="Saved PlantSeg result"><p>{saved.object_count.toLocaleString()} cells, {saved.plantseg!.crop_boundary_object_count} touch the crop border</p>
      <button disabled={locked} onClick={() => void perform("open")}>Open 3D labels</button></section>}
  </section>;
}
