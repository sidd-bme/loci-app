import { useZooSetupChange } from "./model-zoo/setup-change";
import { SegmentationPreview, type SegmentationPreviewJobs } from "./SegmentationPreview";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { ResearchDesktopApi, ResearchResult, ResearchSelection, ResearchSource } from "../shared/research-contracts";
import {
  TAPENADE_ARCHIVE,
  TAPENADE_ARCHIVE_BYTES,
  TAPENADE_ARCHIVE_SHA256,
  checkedTapenadeStatus,
  tapenadeTarget,
  type TapenadeRequest,
  type TapenadeStatus,
} from "../shared/tapenade";
import { ManagedModelSetupControl } from "./ManagedModelSetupControl";

export function TapenadePanel({ previewJobs, api, source, selection, busy, selected, onChannel, onTime, onRun, onInspect }: {
  previewJobs?: SegmentationPreviewJobs;
  api: ResearchDesktopApi; source: ResearchSource; selection: ResearchSelection; busy: boolean; selected: ResearchResult | null;
  onChannel: (c: number) => void; onTime: (t: number) => void;
  onRun: (request: TapenadeRequest) => Promise<ResearchResult | null>; onInspect: (result: ResearchResult) => Promise<void>;
}) {
  const [setup, setSetup] = useState<TapenadeStatus | null>(null);
  const [statusRetry, setStatusRetry] = useState(0);
  const [setupBusy, setSetupBusy] = useState(false);
  const [pending, setPending] = useState<"" | "runtime" | "weights" | "run" | "open">("");
  const [error, setError] = useState("");
  useZooSetupChange("stardist-tapenade-3d", setupBusy || Boolean(pending), () => setStatusRetry(n => n + 1));
  const inputDescriptionId = useId();
  const [result, setResult] = useState<ResearchResult | null>(null);
  const alive = useRef(false), operation = useRef(false), setupGeneration = useRef(0);
  const dimensions = source.metadata.dimensions;
  const target = tapenadeTarget(source, selection);

  const applySetup = useCallback((next: TapenadeStatus) => {
    setupGeneration.current++;
    setSetup(next);
  }, []);

  const refreshStatus = useCallback(async (): Promise<TapenadeStatus> => {
    if (!api.tapenadeStatus) throw new Error("Could not verify local CPU setup.");
    return checkedTapenadeStatus(await api.tapenadeStatus());
  }, [api]);

  const installModel = api.installTapenadeModel
    ? async () => checkedTapenadeStatus(await api.installTapenadeModel!())
    : undefined;

  useEffect(() => {
    alive.current = true;
    let current = true;
    const generation = setupGeneration.current;
    api.tapenadeStatus?.().then(value => {
      if (current && !operation.current && generation === setupGeneration.current) setSetup(checkedTapenadeStatus(value));
    })
      .catch(e => { if (current) setError(e instanceof Error ? e.message : "Could not verify local CPU setup."); });
    return () => { current = false; alive.current = false; };
  }, [api, statusRetry]);

  const locked = busy || Boolean(pending) || setupBusy;
  const perform = async (part: "runtime" | "weights" | "run" | "open") => {
    if (locked || operation.current) return;
    operation.current = true; setPending(part); setError("");
    try {
      if (part === "open") { if (saved) await onInspect(saved); }
      else if (part === "run") {
        if (typeof target === "string" || !setup?.ready) return;
        const output = await onRun(target);
        if (alive.current && output) setResult(output);
      } else {
        const status = await api.setupTapenade?.(part);
        if (alive.current && status) applySetup(checkedTapenadeStatus(status));
      }
    } catch (e) { if (alive.current) setError(e instanceof Error ? e.message : "Tapenade could not finish."); }
    finally { operation.current = false; if (alive.current) setPending(""); }
  };
  const saved = result ?? (selected?.kind === "tapenade-nuclei-3d" && selected.source_id === source.id && selected.source_sha256 === source.sha256 &&
    typeof target !== "string" && (Object.keys(target.selection) as (keyof ResearchSelection)[]).every(key => selected.selection?.[key] === target.selection[key]) ? selected : null);
  return <section className="research-panel tapenade-panel" aria-label="StarDist 3D nuclei">
    <h2>StarDist 3D nuclei</h2>
    <p>Segment nuclei in a whole-mount fluorescence stack with the Tapenade CPU model.</p>
    <div className="research-grid">
      {dimensions && dimensions.c > 1 && <label>Nuclear channel <select disabled={locked} value={selection.c} onChange={e => onChannel(Number(e.target.value))}>
        {Array.from({length: dimensions.c}, (_, c) => <option value={c} key={c}>{source.metadata.channel_names?.[c] || `Channel ${c+1}`}</option>)}</select></label>}
      {dimensions && dimensions.t > 1 && <label>Time point <input type="number" min={1} max={dimensions.t} value={selection.t+1} disabled={locked}
        onChange={e => { const t = e.target.valueAsNumber-1; if (Number.isSafeInteger(t) && t >= 0 && t < dimensions.t) onTime(t); }} /></label>}
    </div>
    <ManagedModelSetupControl
      profile="3d"
      api={api}
      status={setup}
      statusError={error}
      busy={busy || Boolean(pending)}
      offlinePending={pending === "runtime" || pending === "weights" ? pending : ""}
      canOfflineSetup={Boolean(api.setupTapenade)}
      onRetryStatus={() => { setError(""); setStatusRetry(n => n + 1); }}
      onStatus={applySetup}
      refreshStatus={refreshStatus}
      installModel={installModel}
      onOfflineSetup={part => perform(part === "download" ? "weights" : part)}
      onBusyChange={setSetupBusy}
      archiveName={TAPENADE_ARCHIVE}
      archiveBytes={TAPENADE_ARCHIVE_BYTES}
      archiveSha256={TAPENADE_ARCHIVE_SHA256}
      archiveSource="Zenodo 14748083"
      termsSummary="Runs on local CPU. Tapenade weights are CC BY 4.0 (Gros, Vanaret et al., Zenodo 14748083); Tapenade code is MIT and StarDist is BSD-3-Clause. Loci verifies exact digests before use."
      unsupportedMessage="This CPU profile requires Windows x64 or an Apple silicon Mac."
      readyMessage={() => "CPU environment registered and checkpoint verified."}
      runtimeReadyBadge={() => "CPU environment verified"}
      setupDescription={<>Choose or install the shared StarDist CPU environment and the publisher’s <code>{TAPENADE_ARCHIVE}</code> (12.6 MB, Zenodo 14748083, CC BY 4.0). Loci verifies exact digests before use.</>}
    />
    {error && <p role="alert">{error}</p>}
    {typeof target === "string" ? <p role="status">{target}</p> : <>
      <h3>Source volume</h3>
      <p>{source.name}, series {target.series+1}, T {selection.t+1}, C {selection.c+1}, 0.7 µm isotropic</p>
      <p>X {target.selection.x + 1}–{target.selection.x + target.selection.width}, Y {target.selection.y + 1}–{target.selection.y + target.selection.height}, Z {target.selection.z + 1}–{target.selection.z_stop} (1-based)</p>
      <p id={inputDescriptionId}>Use the nuclear fluorescence channel from a whole-mount stack.</p>
      {previewJobs && <SegmentationPreview jobs={previewJobs} model="tapenade" request={target}
        descriptionId={inputDescriptionId} disabled={locked || !setup?.ready}/>}
      <button className="research-primary" aria-describedby={inputDescriptionId} disabled={locked || !setup?.ready} onClick={() => void perform("run")}>
        {pending === "run" ? "Segmenting on CPU…" : "Run and save nuclear labels"}</button>
    </>}
    {saved && <section aria-label="Saved Tapenade result"><p>{saved.object_count.toLocaleString()} nuclear instances, revision {saved.revision_hash.slice(0,8)}</p>
      <button disabled={locked} onClick={() => void perform("open")}>Open 3D labels</button></section>}
  </section>;
}
