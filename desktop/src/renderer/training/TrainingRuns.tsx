import { useEffect, useState } from "react";
import { type Desk, type Run, bytes, jobKey, launch, modelNames, prettyError, request, validateRun, when } from "./contracts";
import { Empty, Info, useRunChoice } from "./Common";
import { PlanDetails } from "./TrainingSetup";
import { TrainingCurve } from "./TrainingCurve";

export type RunProps = { desk: Desk; active: boolean; runId: string; setRunId: (id: string) => void };
type RemoteAction = "refresh" | "cancel" | "cleanup" | "retrieve" | "archive";
const inFlight = (state?: string) => state === "queued" || state === "running";
const duration = (seconds: number) => {
  const minutes = Math.floor(seconds / 60);
  return (minutes ? minutes + " min " : "") + Math.floor(seconds % 60) + " s";
};

export function RunPicker({ desk, runId, setRunId }: Omit<RunProps, "active">) {
  const { runs, datasets } = desk.library;
  const names = new Map(datasets.map(d => [d.id, d.name]));
  return <label>Training run
    <select value={runId} onChange={e => setRunId(e.currentTarget.value)} disabled={!!desk.pending}>
      {!runs.some(r => r.id === runId) && <option value={runId}>{runId ? "Preparing run…" : "Choose a run"}</option>}
      {[...runs].reverse().map(r => <option key={r.id} value={r.id}>
        {names.get(r.dataset_id)}, {modelNames[r.architecture]} ({r.target ?? "local"}), {when(r.created_at)} ({r.id.slice(0, 6)})
      </option>)}
    </select>
  </label>;
}

// Reads only the local study. Contacting a remote scheduler is always a separate action.
export function useRun({ desk, active, runId, setRunId }: RunProps) {
  const row = useRunChoice(desk, runId, setRunId);
  const [current, setCurrent] = useState<Run>();
  const [failure, setFailure] = useState("");
  const [revision, setRevision] = useState(0);
  const { api, pending } = desk;
  const waitingForLaunch = pending?.key?.startsWith("training-start:") && !row;
  useEffect(() => {
    if (!active || !runId) return;
    let live = true;
    let timer: number | undefined;
    let misses = 0;
    setFailure("");
    async function read() {
      try {
        const reply = validateRun(await request<Run>(api, "status", { run_id: runId }), runId);
        if (!live) return;
        setFailure("");
        setCurrent(reply);
        if (!reply.receipt && (inFlight(reply.job?.state) || waitingForLaunch))
          timer = window.setTimeout(read, 1500);
      } catch (error) {
        if (!live) return;
        if (waitingForLaunch && ++misses < 12) timer = window.setTimeout(read, 900);
        else { setCurrent(undefined); setFailure(prettyError(error)); }
      }
    }
    void read();
    return () => { live = false; window.clearTimeout(timer); };
  }, [api, runId, active, pending, waitingForLaunch, revision]);
  return { run: runId === current?.id ? current : undefined, failure, reload: () => setRevision(n => n + 1) };
}

export function TrainingRuns(props: RunProps) {
  const { desk, runId } = props;
  const { run, failure, reload } = useRun(props);
  if (!runId && !desk.library.runs.length) return <Empty title="No training runs">
    <p>Each run keeps its settings, training history and selected checkpoint in this study.</p>
    <button onClick={() => desk.navigate("Train")}>Set up training</button>
  </Empty>;
  return <section className="cs-split">
    <div className="cs-pad cs-scroll">
      <RunPicker {...props} />
      {failure ? <p role="alert">{failure} <button onClick={reload}>Read again</button></p> :
        !run ? <p role="status">Preparing the run…</p> :
        <RunHistory key={run.id} run={run} desk={desk} />}
    </div>
    <aside className="cs-aside cs-pad cs-scroll">{run && <>
      <RunActions key={run.id} run={run} desk={desk} reload={reload} />
      <PlanDetails plan={run.plan} />
    </>}</aside>
  </section>;
}

const launchStages = new Map([
  ["preparing-inputs", "Checking local images and masks"],
  ["connecting", "Connecting to the target"],
  ["checking-worker", "Checking the training worker"],
  ["checking-original", "Verifying the original model on the target"],
  ["preparing-space", "Preparing remote storage"],
  ["checking-attempt", "Checking the previous attempt"],
  ["packing", "Packing the approved training fields"],
  ["reserving", "Reserving a remote run folder"],
  ["uploading", "Transferring images and masks"],
  ["installing-request", "Preparing the scheduler request"],
  ["submitting", "Waiting for the scheduler ID"],
]);

function RunHistory({ run, desk }: { run: Run; desk: Desk }) {
  const result = run.receipt?.result;
  const stopped = run.remote?.state === "failed";
  const launch = !result && run.plan.target && run.job?.state === "running" &&
    launchStages.get(run.job.launch_stage ?? "");
  const p = stopped || launch || run.remote?.state === "archived" ? null : run.remote?.progress ?? run.progress;
  const curve = result?.curve ?? (run.curve.length ? run.curve : p?.last ? [p.last] : []);
  const selected = result?.model.epoch ?? p?.best_epoch;
  const state = result ? "Complete" : launch ? "Sending to " + run.plan.target?.alias : stopped && run.remote?.cancel_requested ? "Stopped after cancellation request" :
    run.remote?.state ?? run.job?.state ?? "Preparing";
  return <>
    <div className="cs-title">
      <h3>{state.charAt(0).toUpperCase() + state.slice(1)}{p && !result && " (" + p.stage + ")"}</h3>
      {result && <button className="cs-primary" onClick={() => desk.openComparison(run.id)}>Compare results</button>}
    </div>
    {launch && <div className="cs-actions" role="status" aria-atomic="true">
      <progress aria-label="Remote submission" />
      <span>{run.job?.cancel_requested ? "Stopping submission…" : launch}</span>
    </div>}
    {p && !result && <div className="cs-actions">
      <span>Epoch {p.epoch} of {p.epochs}</span>
      <progress max={Math.max(1,p.total)} value={p.examples} aria-label="Current stage" />
      <span>{p.examples} / {p.total}</span>
    </div>}
    {(run.error || run.remote?.error) && <p className="cs-advisory">{run.remote?.error ?? run.error}</p>}
    <TrainingCurve curve={curve} selectedEpoch={selected} />
    {!result && !launch && run.remote && !stopped && <p>Only the latest reported epoch is available until retrieval.</p>}
    {result && <><p>Epoch {result.model.epoch} of {result.curve.length} was selected
      {result.selection === "minimum_validation_loss" ? " for the lowest validation loss." : " as the final epoch without validation."}
      {result.stopped === "early_stopping" && " Training stopped early."} Compare object masks and counts before keeping this version.</p>
      <Info values={[
        ["Optimization steps", result.steps], ["Weights", bytes(result.model.bytes)],
        ["Device", result.runtime.accelerator ?? "CPU"], ["Runtime", result.runtime.platform+", Torch "+result.runtime.torch],
        ["Weights SHA-256", result.model.sha256],
      ]} /></>}
    {p && <Info values={[
      ["Session time",duration(p.elapsed_seconds)], ["Peak resident memory", bytes(p.peak_rss_bytes)],
      ...(p.peak_cuda_bytes == null ? [] : [["Peak CUDA memory", bytes(p.peak_cuda_bytes)]] as [string,string][]),
      ...(p.batch_seconds == null ? [] : [["Last batch", p.batch_seconds.toFixed(3) + " s"]] as [string,string][]),
    ]} />}
  </>;
}

function RunActions({ run, desk, reload }: { run: Run; desk: Desk; reload: () => void }) {
  const [confirm, setConfirm] = useState<"resume" | "cleanup" | "cancel" | "archive">();
  const { remote, receipt, plan, job } = run;
  const busy = !!desk.pending;
  const running = inFlight(job?.state);
  const localEpoch = run.checkpoint_epoch;
  const canResume = !receipt && !running && (!remote || ["preparing", "submitting", "failed"].includes(remote.state));
  const canArchive = !receipt && !running && remote?.job_id === null &&
    (remote.state === "preparing" || remote.state === "unknown");
  function act(action: RemoteAction) {
    if (!remote || (action === "cancel" || action === "cleanup" || action === "archive") && confirm !== action) return;
    if (action === "archive" && !canArchive) return;
    setConfirm(undefined);
    const message = {
      archive: "Keeping the launch record in this study",
      refresh: "Checking the job and retrieving finished weights",
      retrieve: "Retrieving archived weights",
      cancel: "Requesting scheduler cancellation",
      cleanup: "Removing verified remote run files",
    }[action];
    desk.run(message + (action !== "archive" && plan.target ? " on " + plan.target.alias : "") + "…",
      () => request(desk.api, "remote", { run_id: run.id, request_sha256: remote.request_sha256,
        job_id: remote.job_id, action }),
      () => { reload(); desk.refresh(); });
  }
  function resume() {
    if (!canResume || confirm !== "resume") return;
    const key = jobKey("resume");
    setConfirm(undefined);
    desk.run("Resuming training…", () => request(desk.api, "resume", launch(plan,run.id), key), reload, key);
  }
  return <>
    <h3>{remote ? "Remote job" : "Run details"}</h3>
    {remote ? <>
      <Info values={[
        ["Scheduler ID", remote.job_id ?? "Unconfirmed"], ["Attempt",remote.attempt],
        ...(remote.has_checkpoint && remote.checkpoint_epoch ? [["Checkpoint", "Epoch " + remote.checkpoint_epoch] as [string,string]] : []),
        ["Last checked",when(remote.checked_at)], ["Input size",bytes(remote.bytes)],
      ]} />
      {remote.state === "unknown" && <p className="cs-advisory">
        {remote.job_id ? "The scheduler hasn’t confirmed the current status." : "The scheduler may have accepted the job. Check before submitting again."}
      </p>}
      {remote.state === "archived" && <p role="status">{remote.archived_from === "unknown" ?
        "Launch kept as history. Check the scheduler separately for any running job." :
        "Transfer stopped before submission. The record stays in this study."}</p>}
      {remote.state === "cleaned" && <p>Remote run files removed.</p>}
      {!receipt && remote.state !== "preparing" && remote.state !== "archived" && !running && <>
        <p>Check this job and retrieve the weights if finished. Only this action contacts the target for updates.</p>
        <div className="cs-actions">
          <button className="cs-primary" disabled={busy} onClick={() => act("refresh")}>Check and retrieve</button>
          {remote.state === "unknown" && remote.job_id && <button disabled={busy} onClick={() => act("retrieve")}>Try archived output</button>}
          {remote.job_id && ["submitted","queued","running"].includes(remote.state) &&
            <button disabled={busy} onClick={() => setConfirm("cancel")}>Cancel job…</button>}
        </div>
      </>}
      {receipt && remote.state !== "cleaned" && <button disabled={busy} onClick={() => setConfirm("cleanup")}>Remove remote files…</button>}
    </> : <Info values={[
      ["Run",run.id.slice(0, 12)], ["Checkpoint",localEpoch ? "Epoch " + localEpoch : "None yet"],
    ]} />}
    {running && !receipt && <p>Closing this window leaves the task running. Use Job Center to stop it.</p>}
    {canResume && <>
      <p>{remote?.state === "submitting" ? "Reconnect first. Retrying uses the same submission key." :
        (remote?.has_checkpoint || localEpoch) ?
        "Continue from the last completed epoch. Loci checks the saved optimizer, pixels and runtime first." :
        "No completed checkpoint. Retry this run with the original plan."}</p>
      <button disabled={busy} onClick={() => setConfirm("resume")}>Resume training…</button>
    </>}
    {canArchive && <button disabled={busy} onClick={() => setConfirm("archive")}>Keep as history…</button>}
    {confirm && <div className="cs-confirm">
      <p>{confirm === "archive" ? "Keep this launch in the study and allow Save as? You won’t be able to resume or reconnect from Loci. Any remote job or files will stay on the target." :
        confirm === "cleanup" ? "Delete the input, checkpoints and output for these attempts on the target? The verified local copy stays here." :
        confirm === "cancel" ? "Request cancellation of this scheduler job? Unfinished work may be lost." :
        plan.target ? "Send the approved training inputs again and resume with the same allocation?" :
        "Use the same examples, device and budget again?"}</p>
      <div className="cs-actions"><button disabled={busy} onClick={() => setConfirm(undefined)}>Go back</button>
        <button disabled={busy} onClick={() => confirm === "resume" ? resume() : act(confirm)}>
          {confirm === "archive" ? "Keep as history" : confirm === "cleanup" ? "Remove files" : confirm === "cancel" ? "Cancel remote job" : "Resume"}
        </button></div>
    </div>}
  </>;
}
