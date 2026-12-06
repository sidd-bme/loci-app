import { useEffect, useRef, useState } from "react";
import type { ResearchDesktopApi, ResearchResult, ResearchSelection, ResearchSource } from "../shared/research-contracts";
import { TAPENADE_ARCHIVE, checkedTapenadeStatus, tapenadeTarget, type TapenadeRequest, type TapenadeStatus } from "../shared/tapenade";

export function TapenadePanel({ api, source, selection, busy, selected, onChannel, onTime, onRun, onInspect }: {
  api: ResearchDesktopApi; source: ResearchSource; selection: ResearchSelection; busy: boolean; selected: ResearchResult | null;
  onChannel: (c: number) => void; onTime: (t: number) => void;
  onRun: (request: TapenadeRequest) => Promise<ResearchResult | null>; onInspect: (result: ResearchResult) => Promise<void>;
}) {
  const [setup, setSetup] = useState<TapenadeStatus | null>(null);
  const [pending, setPending] = useState("");
  const [error, setError] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [result, setResult] = useState<ResearchResult | null>(null);
  const alive = useRef(false), operation = useRef(false);
  const dimensions = source.metadata.dimensions;
  const target = tapenadeTarget(source, selection);
  useEffect(() => {
    alive.current = true;
    let current = true;
    api.tapenadeStatus?.().then(value => { if (current && !operation.current) setSetup(checkedTapenadeStatus(value)); })
      .catch(e => { if (current) setError(e instanceof Error ? e.message : "Could not verify local CPU setup."); });
    return () => { current = false; alive.current = false; };
  }, [api]);
  const locked = busy || Boolean(pending);
  const perform = async (part: "runtime" | "weights" | "run" | "open") => {
    if (locked || operation.current) return;
    operation.current = true; setPending(part); setError("");
    try {
      if (part === "open") { if (saved) await onInspect(saved); }
      else if (part === "run") {
        if (typeof target === "string" || !confirmed || !setup?.ready) return;
        const output = await onRun(target);
        if (alive.current && output) { setResult(output); setConfirmed(false); }
      } else {
        const status = await api.setupTapenade?.(part);
        if (alive.current && status) setSetup(checkedTapenadeStatus(status));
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
    <h3>Local setup</h3>
    {setup && !setup.platform_supported ? <p>This CPU profile requires an Apple silicon Mac.</p> : setup?.ready ? <p role="status">CPU environment registered · checkpoint verified.</p> : <>
      <p>Choose the pinned StarDist CPU environment and the publisher’s <code>{TAPENADE_ARCHIVE}</code>. Loci verifies both before use.</p>
      {setup && <div className="research-actions">
        {setup.runtime_ready ? <span>CPU environment verified</span> : <button disabled={locked || !api.setupTapenade} onClick={() => void perform("runtime")}>Choose CPU environment…</button>}
        {setup.model_ready ? <span>Checkpoint verified</span> : <button disabled={locked || !api.setupTapenade} onClick={() => void perform("weights")}>Choose checkpoint ZIP…</button>}
      </div>}
    </>}
    {error && <p role="alert">{error}</p>}
    {typeof target === "string" ? <p role="status">{target}</p> : <>
      <h3>Source volume</h3>
      <p>{source.name} · series {target.series+1}, T {selection.t+1}, C {selection.c+1} · 0.7 µm isotropic</p>
      <p>X {target.selection.x + 1}–{target.selection.x + target.selection.width}, Y {target.selection.y + 1}–{target.selection.y + target.selection.height}, Z {target.selection.z + 1}–{target.selection.z_stop} (1-based)</p>
      <label><input type="checkbox" checked={confirmed} disabled={locked || !setup?.ready} onChange={e => setConfirmed(e.target.checked)} /> I confirm this channel contains nuclear fluorescence.</label>
      <button className="research-primary" disabled={locked || !confirmed || !setup?.ready} onClick={() => void perform("run")}>
        {pending === "run" ? "Segmenting on CPU…" : "Run and save nuclear labels"}</button>
    </>}
    {saved && <section aria-label="Saved Tapenade result"><p>{saved.object_count.toLocaleString()} nuclear instances · revision {saved.revision_hash.slice(0,8)}</p>
      <button disabled={locked} onClick={() => void perform("open")}>Open 3D labels</button></section>}
  </section>;
}
