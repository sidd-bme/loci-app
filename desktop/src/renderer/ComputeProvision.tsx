import { useEffect, useId, useRef, useState } from "react";
import type { ComputeHost, ProvisionOperation, ProvisionPlan } from "../shared/compute-provision";
import ComputeWorkerDownload, { workerForHost } from "./ComputeWorkerDownload";
import { memorySize } from "../shared/recipe-resources";
import { notifyComputeTargetsChanged } from "./compute-target-events";
import type { ComputeSettingsApi } from "./ComputeSettingsLocal";
import { cancelOnEscape, ResourceFields, resourcesFrom, validResources, type Draft, type Perform } from "./ComputeSettingsSetup";

export type SetupProps = {
  service: NonNullable<ComputeSettingsApi["computeTargets"]>;
  perform: Perform; busy: boolean; blocked: boolean; onCancel: () => void;
  onReview: (plan: ProvisionPlan) => void;
};

export function filesystemSpace(bytes: number) {
  return bytes >= 1024 ** 4
    ? (bytes / 1024 ** 4).toLocaleString(undefined, { maximumFractionDigits: 1 }) + " TiB"
    : memorySize(bytes);
}

const initial = { cpus: 1, memory_mb: 4096, wall_minutes: 5, gpus: 0 };
const workers = {
  core: { label: "Image analysis", resources: initial },
  cpu: { label: "Cell training on CPU", resources: { cpus: 2, memory_mb: 8192, wall_minutes: 30, gpus: 0 } },
  cu126: { label: "Cell training on NVIDIA GPU", resources: { cpus: 2, memory_mb: 8192, wall_minutes: 30, gpus: 1 } },
};
const token = (value: string) => typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value);
const version = /^\d+\.\d+(?:\.\d+)?$/;
const sha = (value: string | null) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const count = (value: number | null) => value !== null && Number.isSafeInteger(value) && value >= 0;
const date = (value: string | null) => typeof value === "string" && /^\d{4}-\d\d-\d\dT.*(Z|[+-]\d\d:\d\d)$/.test(value)
  && Number.isFinite(Date.parse(value));

export const schedulerNames = { pbspro: "PBS Pro", pbs: "PBS", slurm: "Slurm", direct: "Standalone VM" };
export const workspaceNames = { home: "Private home folder", scratch: "Private scratch folder" };
export const stateNames = {
  planned: "Awaiting approval", uploading: "Upload incomplete", queued: "Queued", running: "Installing and checking",
  unknown: "Status uncertain", verified: "CPU check passed", failed: "Setup failed", cancelled: "Setup cancelled",
};

function validHost(host: ComputeHost, alias: string) {
  return (host?.guided_download === undefined || typeof host.guided_download === "boolean") && host?.alias === alias && token(host.arch) && version.test(host.python) && version.test(host.glibc)
    && sha(host.python_sha256) && typeof host.has_venv === "boolean" && typeof host.has_apptainer === "boolean"
    && Array.isArray(host.schedulers) && host.schedulers.every(item => ["pbspro", "slurm"].includes(item))
    && Array.isArray(host.workspaces) && host.workspaces.every(item => item && Object.hasOwn(workspaceNames, item.id)
      && count(item.available_bytes));
}

export function validPlan(plan: ProvisionPlan) {
  return Boolean(plan && token(plan.alias) && /^[a-f0-9]{32}$/.test(plan.id)
    && /^SHA256:[A-Za-z0-9+/]+={0,2}$/.test(plan.host_key_sha256) && count(plan.expected_revision)
    && sha(plan.plan_sha256) && sha(plan.bundle_sha256) && sha(plan.python_sha256)
    && token(plan.arch) && version.test(plan.python) && token(plan.engine_version)
    && Object.hasOwn(stateNames, plan.state) && Object.hasOwn(workspaceNames, plan.workspace)
    && Object.hasOwn(schedulerNames, plan.scheduler) && validResources(plan.resources)
    && (plan.training === undefined || (plan.python === "3.13" && plan.arch === "x86_64"
      && (plan.training === "cpu" || plan.training === "cu126")))
    && (plan.download_glibc === undefined || (plan.arch === "x86_64" && /^3\.(11|12|13)$/.test(plan.python)
      && (plan.download_glibc === "2.34" || (plan.download_glibc === "2.28" && !plan.training))))
    && plan.resources.gpus === (plan.training === "cu126" ? 1 : 0)
    && plan.resources.wall_minutes >= 5 && (plan.scheduler === "direct"
      ? plan.queue === null && plan.account === null
      : plan.queue !== null && token(plan.queue) && (plan.account === null || token(plan.account)))
    && [plan.total_bytes, plan.transfer_bytes, plan.required_bytes, plan.available_bytes, plan.uploaded_bytes, plan.wheel_count].every(count)
    && plan.total_bytes > 0 && plan.wheel_count > 0 && typeof plan.reused === "boolean" && date(plan.expires_at)
    && (plan.job_id === null || (typeof plan.job_id === "string" && /^[A-Za-z0-9][A-Za-z0-9._[\]-]{0,127}$/.test(plan.job_id)))
    && (plan.state !== "verified" || (date(plan.verified_at) && sha(plan.runtime_sha256) && count(plan.installed_bytes)
      && count(plan.profile_revision) && plan.profile_revision! > plan.expected_revision)));
}

// SSH and file picker errors can contain hostnames, paths or user names. Never render them.
export async function setupRequest(service: SetupProps["service"], operation: ProvisionOperation, request: Record<string, unknown>) {
  try {
    return await service(operation, request);
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (["setup_grant", "setup_pause", "setup_resume", "setup_revoke", "copy_setup_command"].includes(operation))
      throw new Error("Could not confirm assistant access. Refresh the setup and check the permission and expiry.");
    if (/host key|fingerprint|host identity/i.test(message))
      throw new Error("Verify the host key with your site in OpenSSH, then import the alias again.");
    if (/revision|expired|superseded/i.test(message))
      throw new Error("This setup is out of date. Close it and import the alias again.");
    if (/insufficient|free space|quota/i.test(message))
      throw new Error("Check the space and quota in your remote workspace or choose another location.");
    if (/one GPU for the CUDA|worker type and bundle/i.test(message))
      throw new Error("Choose the worker type that matches the bundle. Only the CUDA 12.6 bundle requests a GPU.");
    if (operation === "plan_downloaded" && /manifest|checksum|wheel|worker|bundle/i.test(message))
      throw new Error("Could not verify the downloaded worker. Check the host version and verify the download again.");
    if (/manifest|checksum|wheel/i.test(message))
      throw new Error("The bundle could not be verified. Confirm the folder and the separate manifest checksum with your administrator.");
    if (operation === "inspect_host")
      throw new Error("Could not inspect the server. Check OpenSSH sign-in and access to Linux and Python, then try again.");
    if (operation === "plan_downloaded")
      throw new Error("Could not prepare the plan. Check the queue, workspace and worker download.");
    if (operation === "plan_setup")
      throw new Error("Could not prepare the plan. Check the queue, workspace and bundle. Confirm the platform and manifest checksum with your administrator.");
    throw new Error("Could not confirm the setup. Check your SSH connection and reopen this setup to check its status before trying again.");
  } finally {
    if (operation !== "inspect_host" && operation !== "copy_setup_command") notifyComputeTargetsChanged();
  }
}

export default function ComputeProvision({ service, perform, busy, blocked, draft, onCancel, onReview }: SetupProps & { draft: Draft }) {
  const [host, setHost] = useState<ComputeHost | null>(null);
  const [scheduler, setScheduler] = useState("");
  const [worker, setWorker] = useState<keyof typeof workers>("core");
  const [manual, setManual] = useState(false);
  const [prepared, setPrepared] = useState<string | null>(null);
  const match = workerForHost(host, worker);
  const selection = manual ? null : match;
  const heading = useRef<HTMLHeadingElement>(null);
  const help = useId();
  useEffect(() => { heading.current?.focus(); }, [host]);

  const inspect = () => void perform("Inspecting the server over SSH…", async () => {
    const response = await setupRequest(service, "inspect_host", {
      draft_id: draft.id, draft_revision: draft.revision,
    }) as { host: ComputeHost };
    if (!validHost(response?.host, draft.alias)) throw new Error("Could not confirm the server details. Check the SSH alias and try again.");
    setHost(response.host);
  });

  const planSetup = (form: FormData) => {
    if (!host || blocked || (selection && !prepared)) return;
    const field = (key: string) => String(form.get(key) ?? "").trim();
    const resources = resourcesFrom(form);
    const options = {
      ...(selection || (worker !== "core" && { training: worker })),
      workspace: field("workspace"), scheduler, resources, allow_direct_compute: form.has("direct"),
      queue: field("queue") || null, account: field("account") || null, bundle_sha256: selection ? prepared : field("digest").toLowerCase(),
    };
    void perform("Checking the worker and workspace…", async () => {
      const response = await setupRequest(service, selection ? "plan_downloaded" : "plan_setup", {
        draft_id: draft.id, draft_revision: draft.revision, expected_revision: draft.expectedRevision, ...options,
      }) as { plan: ProvisionPlan } | null;
      if (response === null) return;
      const plan = response?.plan;
      if (!validPlan(plan) || plan.state !== "planned" || plan.alias !== draft.alias || plan.expected_revision !== draft.expectedRevision
        || plan.host_key_sha256 !== draft.host_key_sha256 || plan.arch !== host.arch || plan.python !== host.python
        || plan.python_sha256 !== host.python_sha256 || plan.bundle_sha256 !== options.bundle_sha256
        || plan.download_glibc !== selection?.glibc || plan.workspace !== options.workspace || plan.scheduler !== scheduler || plan.queue !== options.queue
        || plan.account !== options.account || (plan.scheduler === "direct") !== options.allow_direct_compute
        || (plan.training ?? "core") !== worker || plan.resources.gpus !== resources.gpus
        || plan.resources.cpus !== resources.cpus || plan.resources.memory_mb !== resources.memory_mb
        || plan.resources.wall_minutes !== resources.wall_minutes || plan.available_bytes < plan.required_bytes)
        throw new Error("The plan does not match this server, bundle or resource request. Check the settings and try again.");
      onReview(plan);
    });
  };

  const canTrain = host?.arch === "x86_64" && host.python === "3.13" &&
    /^2\.\d+/.test(host.glibc) && Number(host.glibc.split(".")[1]) >= 34;
  const canInstall = host?.has_venv && host.workspaces.length > 0;
  return <form autoComplete="off" onKeyDown={event => cancelOnEscape(event, onCancel)}
    onSubmit={event => { event.preventDefault(); if (canInstall) planSetup(new FormData(event.currentTarget)); }}>
    <fieldset className="compute-settings__provision">
      <legend>Set up a new worker</legend>
      <fieldset className="compute-settings__configuration" disabled={busy} aria-label="Server and resources">
        <h4 tabIndex={-1} ref={heading}>{draft.alias}{host && ` · Linux ${host.arch} · Python ${host.python}`}</h4>
        {!host ? <>
          <p>Trusted host identity</p><code>{draft.host_key_sha256}</code>
          <p id={help}>Inspect host connects over SSH to read system details, scheduler tools and free space. It makes no changes and sends no images.</p>
        </> : <>
          <details>
            <summary>System and identity</summary>
            <p>glibc {host.glibc} · Python environments {host.has_venv ? "available" : "unavailable"} · Apptainer {host.has_apptainer ? "found" : "not found"}</p>
            <p>Trusted host identity</p><code>{draft.host_key_sha256}</code>
            <p>Python SHA-256</p><code>{host.python_sha256}</code>
          </details>
          {!canInstall ? <p className="settings-field-error" role="alert">
            {host.has_venv ? "No private workspace available." : "Python needs the venv module to install this worker."} Ask your administrator for access or add a prepared target.
          </p> : <>
            <p>Loci keeps inputs and results separate. Free space is shared. Check your quota and scratch expiry.</p>
            <div className="compute-settings__fields">
              <label>Workspace<select required name="workspace" defaultValue="">
                <option value="" disabled>Choose a location</option>
                {host.workspaces.map(item => <option key={item.id} value={item.id}>
                  {workspaceNames[item.id]} · {filesystemSpace(item.available_bytes)} free
                </option>)}
              </select></label>
              <label>Scheduler<select required value={scheduler} onChange={event => setScheduler(event.target.value)}>
                <option value="" disabled>Choose how to run</option>
                {host.schedulers.includes("pbspro") && <><option value="pbspro">PBS Pro</option><option value="pbs">PBS</option></>}
                {host.schedulers.includes("slurm") && <option value="slurm">Slurm</option>}
                {!host.schedulers.length && <option value="direct">Standalone VM</option>}
              </select></label>
            </div>
            {!host.schedulers.length && <p className="compute-settings__warning">No scheduler detected. Never run setup directly on a cluster login node.</p>}
            {scheduler === "direct" ? <label className="compute-settings__confirm">
              <input name="direct" type="checkbox" required />I control this standalone VM and authorize direct computing on it.
            </label> : scheduler && <div className="compute-settings__fields" key={scheduler}>
              <label>{scheduler === "slurm" ? "Partition" : "Queue"}<input name="queue" required spellCheck={false}
                maxLength={128} pattern="[A-Za-z0-9][A-Za-z0-9._\-]*" placeholder="Site-approved name" /></label>
              <label>Account (optional)<input name="account" aria-label="Scheduler account" spellCheck={false}
                maxLength={128} pattern="[A-Za-z0-9][A-Za-z0-9._\-]*" /></label>
            </div>}
            <label>Worker type<select value={worker} onChange={event => {
              setPrepared(null); setWorker(event.target.value as keyof typeof workers);
            }}>
              {Object.entries(workers).map(([id, item]) =>
                <option key={id} value={id} disabled={id !== "core" && !canTrain}>{item.label}</option>)}
            </select></label>
            {!canTrain && <p>Training bundles need Linux x86-64 with Python 3.13 and glibc 2.34 or newer.</p>}
            {worker !== "core" && <p>The {worker === "cpu" ? "CPU" : "CUDA 12.6"} bundle includes Torch 2.13.
              Setup runs a training step and checks CPU predictions on a synthetic image.
              {worker === "cu126" && " It requests one NVIDIA GPU. Choose a GPU queue and check your site’s driver and allocation rules."}</p>}
            <p>Check site charges before submitting. You can adjust the allocation later.</p>
            <ResourceFields setup key={worker} initial={workers[worker].resources} />
            {match && <label>Worker source<select value={manual ? "folder" : "catalog"} onChange={event => {
              setPrepared(null); setManual(event.target.value === "folder");
            }}>
              <option value="catalog">Prepare on this computer</option>
              <option value="folder">Use a lab folder</option>
            </select></label>}
            {!selection && <><label>Manifest SHA-256<input name="digest" required spellCheck={false} aria-describedby={help}
              pattern="[0-9a-fA-F]{64}" title="Enter all 64 hexadecimal characters" placeholder="Paste the 64-character checksum" /></label>
            <p id={help}>Use a separately verified checksum. Choosing a folder checks the bundle and workspace without uploading files.</p></>}
          </>}
        </>}
      </fieldset>
      {canInstall && selection && <ComputeWorkerDownload key={worker} worker={selection}
        service={service} perform={perform} blocked={blocked} onVerified={setPrepared} />}
      <div className="compute-settings__actions">
        {!host && <button type="button" className="compute-settings__primary" disabled={blocked} aria-describedby={help} onClick={inspect}>Inspect host</button>}
        {canInstall && (!selection || prepared) && <button type="submit" className="compute-settings__primary" disabled={blocked}>
          {selection ? "Review setup" : "Choose bundle folder"}
        </button>}
        <button type="button" disabled={busy} onClick={onCancel}>Cancel</button>
      </div>
    </fieldset>
  </form>;
}
