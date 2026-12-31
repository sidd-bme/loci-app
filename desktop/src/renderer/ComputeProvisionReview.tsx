import { useEffect, useRef, useState } from "react";
import type { ProvisionPlan, SetupGrant } from "../shared/compute-provision";
import { CompletedDownload } from "./ComputeWorkerDownload";
import { memorySize } from "../shared/recipe-resources";
import { filesystemSpace, schedulerNames, setupRequest, stateNames, validPlan, workspaceNames, type SetupProps } from "./ComputeProvision";
import ComputeProvisionGrant, { useSetupGrant } from "./ComputeProvisionGrant";
import { CheckTime } from "./ComputeSettingsLocal";
import { cancelOnEscape } from "./ComputeSettingsSetup";

function exactBytes(bytes: number) {
  return `${bytes.toLocaleString()} bytes`;
}

// The worker replies once per request. Report elapsed time without implying a transfer rate.
function SetupActivity({ label }: { label: string }) {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const start = performance.now();
    const timer = window.setInterval(() => setSeconds(Math.floor((performance.now() - start) / 1000)), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return <div className="compute-settings__activity">
    <span role="status">{label}</span>
    {seconds >= 3 && <span role="timer" aria-label="Time elapsed">{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}</span>}
  </div>;
}

export function samePlan(a: ProvisionPlan, b: ProvisionPlan) {
  return a.id === b.id && a.plan_sha256 === b.plan_sha256 && a.alias === b.alias && a.expected_revision === b.expected_revision
    && a.host_key_sha256 === b.host_key_sha256 && a.python_sha256 === b.python_sha256 && a.bundle_sha256 === b.bundle_sha256
    && a.engine_version === b.engine_version && a.python === b.python && a.arch === b.arch && a.wheel_count === b.wheel_count
    && a.total_bytes === b.total_bytes && a.required_bytes === b.required_bytes && a.transfer_bytes === b.transfer_bytes
    && a.expires_at === b.expires_at && a.available_bytes === b.available_bytes
    && a.workspace === b.workspace && a.scheduler === b.scheduler && a.queue === b.queue && a.account === b.account
    && a.download_glibc === b.download_glibc && a.training === b.training && a.resources.gpus === b.resources.gpus
    && a.resources.cpus === b.resources.cpus && a.resources.memory_mb === b.resources.memory_mb
    && a.resources.wall_minutes === b.resources.wall_minutes;
}

export default function ComputeProvisionReview({ service, busy, blocked, perform, plan, stale, grant, onRefresh, onReview, onCancel }: Omit<SetupProps, "busy"> & {
  busy: string | null; plan: ProvisionPlan; stale: boolean; grant?: SetupGrant; onRefresh: () => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const [uncertain, setUncertain] = useState(false);
  const [expired, setExpired] = useState(false);
  const { state, scheduler, resources } = plan;
  const device = plan.training === "cu126" ? "CUDA" : "CPU";
  const label = plan.training ? device + " training check passed" : stateNames.verified;
  const approval = state === "planned" || state === "uploading";
  const awaitingReply = uncertain && Boolean(busy);
  const status = uncertain ? stateNames.unknown : state === "verified" ? label : stateNames[state];
  const finished = state === "verified" || state === "cancelled" || state === "failed";
  const message = typeof plan.message === "string" && plan.message.trim() && plan.message.length <= 350
    && !/[\\/@\r\n]/.test(plan.message) ? plan.message : "";
  const expires = Date.parse(plan.expires_at);
  const permission = useSetupGrant(grant);
  const delegated = permission?.state === "active" || permission?.state === "paused";
  const canApprove = approval && !uncertain && !stale && !expired && Date.now() < expires && !delegated;

  useEffect(() => { heading.current?.focus(); }, [state]);
  useEffect(() => {
    if (!approval) return;
    const timer = window.setTimeout(() => setExpired(true), Math.max(0, expires - Date.now()));
    return () => window.clearTimeout(timer);
  }, [approval, expires]);

  const run = (operation: "apply_setup" | "setup_status" | "cancel_setup") => {
    const applying = operation === "apply_setup";
    if (blocked || finished || (applying && (!canApprove || Date.now() >= expires))) return;
    const label = applying ? "Sending the worker bundle and starting the device check…"
      : operation === "setup_status" ? "Checking setup status…" : "Cancelling setup…";
    void perform(label, async () => {
      // A lost reply may mean the installer has already started. Reconcile before offering a retry.
      setUncertain(true);
      const result = await setupRequest(service, operation, {
        id: plan.id, plan_sha256: plan.plan_sha256, ...(applying && { approved: true }),
      }) as { plan: ProvisionPlan };
      if (!validPlan(result?.plan) || !samePlan(plan, result.plan)
        || (operation === "cancel_setup" && result.plan.state !== "cancelled"))
        throw new Error("The reply does not match this setup. Close it and review the saved status.");
      onReview(result.plan);
      setUncertain(false);
    });
  };

  return <fieldset disabled={Boolean(busy)} onKeyDown={event => cancelOnEscape(event, onCancel)}>
    <legend>{state === "planned" && !uncertain ? "Review worker setup" : "Worker setup"}</legend>
    <h4 ref={heading} tabIndex={-1}>{plan.alias}{!awaitingReply && ` (${status})`}</h4>
    {busy && <SetupActivity key={busy} label={busy} />}
    {stale && !finished && <p role="alert" className="settings-field-error">The saved setup or target changed. Close this plan and review the latest settings.</p>}
    {state === "verified" && stale && <p role="alert" className="compute-settings__warning">
      The target changed. This receipt describes a previous setup.
    </p>}
    {state === "verified" && !stale && (plan.training ?
      <p role="status">Checked <CheckTime value={plan.verified_at!} />. Choose this target in Cell models when you review a training plan.
        This check used synthetic pixels. Queue and device availability can change.</p> :
      <p role="status">Synthetic CPU check passed <CheckTime value={plan.verified_at!} />.
        Select this target under Run on. GPU access and analysis on your images require separate checks.</p>)}
    {state === "failed" && <p className="settings-field-error" role="alert">
      {message || "Check the bundle, storage quota and site limits, then start a new plan."}
    </p>}
    {!uncertain && state === "unknown" && <p className="compute-settings__warning">Check the existing job with your site before starting another setup.</p>}
    {state === "cancelled" && <p>Setup cancelled. Remote files and any running installer may remain.</p>}
    {!finished && !uncertain && state !== "unknown" && message && <p>{message}</p>}
    <dl className="compute-settings__facts compute-settings__plan">
      <div><dt>Workspace</dt><dd>{workspaceNames[plan.workspace]}</dd></div>
      <div><dt>Where it runs</dt><dd>{schedulerNames[scheduler]}{plan.queue && `, queue ${plan.queue}`}{plan.account && `, account ${plan.account}`}</dd></div>
      {plan.training && <div><dt>Cell training</dt><dd>Torch 2.13 on {plan.training === "cu126" ? "CUDA 12.6" : "CPU"}</dd></div>}
      <div><dt>{resources.gpus ? "Allocation" : "CPU request"}</dt><dd>{resources.gpus ? "1 GPU, " : ""}{resources.cpus} CPU{resources.cpus === 1 ? "" : "s"}, {resources.memory_mb / 1024} GiB for {resources.wall_minutes} min</dd></div>
      <div><dt>Worker ({plan.arch})</dt><dd>Loci {plan.engine_version} on Python {plan.python}</dd></div>
      <div><dt>Bundle ({plan.wheel_count} wheels)</dt>
        <dd>{plan.total_bytes === plan.transfer_bytes ? memorySize(plan.total_bytes) : exactBytes(plan.total_bytes)}</dd></div>
      <div><dt>Upload (no images)</dt><dd>{exactBytes(plan.transfer_bytes)}</dd></div>
      <div><dt>Space required</dt><dd>{memorySize(plan.required_bytes)}</dd></div>
      <div><dt>Filesystem free at review</dt><dd>{filesystemSpace(plan.available_bytes)}</dd></div>
      {plan.job_id && <div><dt>Job</dt><dd>{plan.job_id}</dd></div>}
      {state === "verified" && <div><dt>{plan.reused ? "Reused worker" : "Installed worker"}</dt><dd>{exactBytes(plan.installed_bytes!)}</dd></div>}
      {state === "uploading" && !uncertain && <div><dt>Uploaded</dt><dd>{exactBytes(plan.uploaded_bytes)}</dd></div>}
    </dl>
    <div className="compute-settings__copy">
      <p>Bundle manifest SHA-256</p><code>{plan.bundle_sha256}</code>
      <p>Python SHA-256</p><code>{plan.python_sha256}</code>
      {state === "verified" && <><p>Installed runtime SHA-256</p><code>{plan.runtime_sha256}</code></>}
    </div>
    <details><summary>Host identity and plan</summary>
      <p>Trusted host identity</p><code>{plan.host_key_sha256}</code>
      <p>Plan SHA-256</p><code>{plan.plan_sha256}</code>
    </details>
    {approval && !delegated && !uncertain && <>
      {expired || Date.now() >= expires ? <p className="compute-settings__warning">Approval expired. Close this plan and start again.</p> :
        <p>Approve by <CheckTime value={plan.expires_at} />. Loci saves the private worker after a synthetic {device} check. Site charges may apply.</p>}
      {plan.expected_revision > 0 && <p className="compute-settings__warning">This replaces the saved setup for {plan.alias} after verification.</p>}
    </>}
    {!finished && !busy && <p>Installed files stay on the server. You can close this panel and resume in Compute.</p>}
    <div className="compute-settings__decision">
    <div className="compute-settings__actions">
      {canApprove &&
        <button type="button" className="compute-settings__primary" disabled={blocked} onClick={() => run("apply_setup")}>
          {state === "planned" ? "Approve and install" : "Resume upload"}
        </button>}
      {(!approval || uncertain) && !awaitingReply && !finished && <button type="button" className="compute-settings__primary"
        disabled={blocked} onClick={() => run("setup_status")}>Check setup status</button>}
      <button type="button" onClick={onCancel}>Close</button>
    </div>
    {state !== "cancelled" && <ComputeProvisionGrant key={permission?.grant_id ?? "new"} service={service} plan={plan}
      perform={perform} blocked={blocked} grant={permission} stale={stale} allowGrant={canApprove && state === "planned"}
      onRefresh={onRefresh} />}
    </div>
    {finished && <CompletedDownload key={plan.id} plan={plan} service={service} perform={perform} blocked={blocked} />}
    {!finished && !awaitingReply && <details>
      <summary>Cancel this setup</summary>
      <p>Prevent this setup from saving a target. This leaves remote files in place and cannot stop an installer that has already started.</p>
      <button type="button" disabled={blocked} onClick={() => run("cancel_setup")}>Cancel setup</button>
    </details>}
  </fieldset>;
}
