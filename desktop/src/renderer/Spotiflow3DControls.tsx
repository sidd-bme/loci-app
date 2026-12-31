import { useEffect, useRef, useState } from "react";
import { MODEL_LIBRARY_ENTRIES } from "../shared/model-library";
import type { ResearchDesktopApi, ResearchResult, ResearchSelection, ResearchSource } from "../shared/research-contracts";
import { SPOTIFLOW_DEFAULT_ID } from "../shared/spotiflow";
import { checkedSpotiflow3DStatus, SPOTIFLOW_3D, spotiflow3DSourceIssue, STACK_BYTES, stackBlockIssue, stackSampling,
  type Spotiflow3DId, type Spotiflow3DRequest } from "../shared/spotiflow3d";
import { stackSpotEntry } from "../shared/spotiflow3d-catalog";
import { useZooSetupChange } from "./model-zoo/setup-change";
import { ZooSetup, type ZooTransfer } from "./model-zoo/ZooSetup";

export type StackDetector = Spotiflow3DId | "log";
export interface StackActions {
  detector: StackDetector;
  choose: (id: StackDetector) => void;
  transfer: ZooTransfer;
  details: (id: Spotiflow3DId) => void;
  run: (request: Spotiflow3DRequest, key: string) => Promise<ResearchResult | null>;
  cancel: (key: string) => Promise<boolean>;
  drawing: boolean;
  draw: () => void;
  whole: () => void;
}

const base = MODEL_LIBRARY_ENTRIES.find(entry => entry.id === SPOTIFLOW_DEFAULT_ID)!;
const explanation = (e: unknown) => e instanceof Error ? e.message : "Could not verify the stack detector.";

export function Spotiflow3DControls({ modelId, actions, api, selection, source, blocked, onReady }: {
  modelId: Spotiflow3DId; actions: StackActions; api: ResearchDesktopApi; selection: ResearchSelection;
  source: ResearchSource; blocked: boolean; onReady: (result: ResearchResult) => void;
}) {
  const { transfer, drawing } = actions;
  const [ready, setReady] = useState<boolean>();
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState("");
  const [active, setActive] = useState("");
  const [cancelling, setCancelling] = useState(false);
  const lock = useRef(false);
  useZooSetupChange(modelId, transfer.busy || !!active, () => setAttempt(v => v + 1));
  useEffect(() => {
    let current = true;
    setReady(undefined);
    setError("");
    if (!api.spotiflow3DStatus) { setError("The stack model runner is unavailable."); return; }
    void api.spotiflow3DStatus(modelId).then(value => {
      if (current) setReady(checkedSpotiflow3DStatus(modelId, value).ready);
    }).catch(e => { if (current) setError(explanation(e)); });
    return () => { current = false; };
  }, [api, modelId, attempt]);

  const model = SPOTIFLOW_3D[modelId];
  const spacing = stackSampling(source);
  const issue = spotiflow3DSourceIssue(source, selection) ?? stackBlockIssue(selection) ??
    (selection.z_stop! > source.metadata.dimensions!.z ? "Choose a Z range within this stack." : null);
  const disabled = blocked || transfer.busy || !!active;

  async function run() {
    if (lock.current || !ready || disabled || issue || drawing) return;
    lock.current = true;
    const key = "spotiflow3d-run:" + crypto.randomUUID();
    setActive(key);
    setError("");
    try {
      const result = await actions.run({
        model_id: modelId, source_id: source.id, source_sha256: source.sha256, series: source.metadata.selected_series!,
        selection, working_bytes: STACK_BYTES,
      }, key);
      if (result) onReady(result);
    } catch (e) { setError(explanation(e)); }
    finally { lock.current = false; setActive(""); setCancelling(false); }
  }

  async function cancel() {
    if (!active || cancelling) return;
    setCancelling(true);
    try { if (!await actions.cancel(active)) setCancelling(false); }
    catch (e) { setError(explanation(e)); setCancelling(false); }
  }

  return <>
    <div className="stack-row">
      <button disabled={disabled} onClick={actions.draw}>{drawing ? "Cancel drawing" : "Draw region"}</button>
      <button disabled={disabled || drawing} onClick={actions.whole}>Full field</button>
      <button disabled={disabled || drawing} onClick={() => actions.details(modelId)}>Model details</button>
    </div>
    <p className="stack-note">Z, Y, X spacing (µm)<br />
      Stack {spacing ? spacing.map(v => Number(v.toPrecision(5))).join(" × ") : "unavailable"}<br />
      Reference {model.spacing.join(" × ")}</p>
    <p className="stack-note">Native grid, score &gt; {model.prob_thresh}. Check candidates on your acquisition.</p>
    {drawing ? <p role="status">Draw a rectangle on the image.</p> : issue && <p role="status">{issue}</p>}
    {error && <p role="alert">{error}</p>}
    {active ? <button className="stack-action" disabled={cancelling} onClick={() => void cancel()}>
      {cancelling ? "Cancelling…" : "Cancel detection"}</button> :
      ready === undefined ? error
        ? <button onClick={() => setAttempt(v => v + 1)}>Check again</button>
        : <p role="status">Checking model…</p> :
      ready ? <button className="research-primary stack-action" disabled={disabled || !!issue || drawing}
        onClick={() => void run()}>Run and save spots</button> :
      <ZooSetup id={modelId} entry={stackSpotEntry(base, modelId)} api={api} control={transfer} blocked={blocked || drawing} />}
  </>;
}
