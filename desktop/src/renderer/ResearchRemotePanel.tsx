import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { sanitizeRendererError } from "./ContextHelp";
import type { ComputeProfile } from "./ResearchCompute";
import type {
  ResearchDesktopApi,
  ResearchRecipe,
  ResearchSelection,
  ResearchSource,
} from "../shared/research-contracts";
import "./ResearchRemotePanel.css";

type RemoteProfile = {
  alias: string;
  revision: number;
  scheduler: "direct" | "pbs" | "pbspro" | "slurm";
  allow_direct_compute: boolean;
  remote_input_root_count: number;
  runtime_ready: boolean;
  resources: { cpus: number; memory_mb: number; wall_minutes: number; gpus: number };
  connection: null | { host_key_sha256: string; runtime_version: string };
  readiness_checked_at?: string | null;
};
type RemoteRun = {
  request_key: string;
  request_sha256: string;
  alias: string;
  state: string;
  remote_state: string | null;
  remote_job_id: string | null;
  status_detail: string | null;
  resources?: { cpus: number; memory_mb: number; wall_minutes: number; gpus: number };
  outputs: Array<{ relative_path: string; sha256: string; size_bytes: number }> | null;
  attachment: {
    task_results?: Array<{ local_result_id?: string }>;
    [key: string]: unknown;
  } | null;
  remote_cleanup: Record<string, unknown> | null;
};
type RuntimeReceipt = {
  backend: string | null;
  requested_device: string | null;
  resolved_device: string | null;
  fallback_reason: string | null;
  fallback_recorded: boolean;
};
type RemoteMapping = { alias: string; enabled: boolean; rootIndex: string; relativePath: string };
type TaskMode = "recipe" | "cellpose";
type CellposeProfileId = "cellpose-sam-v2" | "cellpose-sam";

const HOSTS = {
  pbspro: "PBS Pro cluster",
  pbs: "PBS cluster",
  slurm: "Slurm cluster",
  direct: "Standalone compute host, direct",
};

function resourcesText(resources: RemoteProfile["resources"]): string {
  return `${resources.cpus} CPU, ${resources.memory_mb} MiB, ${resources.gpus} GPU, ${resources.wall_minutes} min`;
}

const CELLPOSE_PACKAGE_VERSION = "4.2.1.1";
const CELLPOSE_MODELS: Record<CellposeProfileId, { artifactId: string; sha256: string; sizeBytes: number }> = {
  "cellpose-sam-v2": {
    artifactId: "cpsam_v2",
    sha256: "0f1cc3f7ecdd8a037a57c6c48d9d8921391be4cbce3fa9f13c3e3a2e1253c667",
    sizeBytes: 1_233_586_851,
  },
  "cellpose-sam": {
    artifactId: "cpsam",
    sha256: "e1440429eb384f95afe32bcba6510f90d518eaedc917ede549bed6804004abe2",
    sizeBytes: 1_233_587_898,
  },
};

function randomKey(): string {
  const values = new Uint8Array(16);
  globalThis.crypto.getRandomValues(values);
  return Array.from(values, (value) => value.toString(16).padStart(2, "0")).join("");
}

function nullable(value: string): string | null {
  const clean = value.trim();
  return clean ? clean : null;
}

function safeError(error: unknown): string {
  const message = error instanceof Error ? error.message : "The remote operation failed.";
  return sanitizeRendererError(message);
}

function readProfiles(value: unknown): RemoteProfile[] {
  const profiles = (value as { profiles?: unknown })?.profiles;
  if (!Array.isArray(profiles)) throw new Error("Remote profile list was invalid.");
  return profiles as RemoteProfile[];
}

function savedProfile(value: unknown, alias: unknown): RemoteProfile {
  const profile = (value as { profile?: RemoteProfile })?.profile;
  if (!profile || profile.alias !== alias) throw new Error("Could not verify the saved connection. Reopen Remote compute.");
  return profile;
}

function readRuns(value: unknown): RemoteRun[] {
  const runs = (value as { runs?: unknown })?.runs;
  if (!Array.isArray(runs)) throw new Error("Remote run list was invalid.");
  return runs as RemoteRun[];
}

function readRuntime(value: unknown): RuntimeReceipt | null {
  const runtime = (value as { provenance?: { runtime?: unknown } })?.provenance?.runtime;
  if (!runtime || typeof runtime !== "object") return null;
  const record = runtime as Record<string, unknown>;
  const cellpose = record.cellpose && typeof record.cellpose === "object"
    ? record.cellpose as Record<string, unknown>
    : null;
  if (cellpose) {
    const packageRecord = cellpose.package && typeof cellpose.package === "object"
      ? cellpose.package as Record<string, unknown>
      : null;
    const packageName = typeof packageRecord?.name === "string" ? packageRecord.name : null;
    const packageVersion = typeof packageRecord?.version === "string" ? packageRecord.version : null;
    const torchVersion = typeof record.torch_version === "string" ? record.torch_version : null;
    const packageIdentity = packageName
      ? `${packageName}${packageVersion ? ` ${packageVersion}` : ""}`
      : null;
    const backend = [packageIdentity, torchVersion ? `PyTorch ${torchVersion}` : null]
      .filter((item): item is string => item !== null)
      .join(", ") || null;
    const requested = typeof cellpose.requested_device === "string"
      ? cellpose.requested_device
      : null;
    const resolved = typeof cellpose.resolved_device === "string"
      ? cellpose.resolved_device
      : null;
    const fallbackRecorded = Object.hasOwn(cellpose, "fallback_reason")
      && (cellpose.fallback_reason === null || typeof cellpose.fallback_reason === "string");
    if (backend || requested || resolved || fallbackRecorded) {
      return {
        backend,
        requested_device: requested,
        resolved_device: resolved,
        fallback_reason: fallbackRecorded ? cellpose.fallback_reason as string | null : null,
        fallback_recorded: fallbackRecorded,
      };
    }
  }
  const backend = typeof record.backend === "string" ? record.backend : null;
  const requested = typeof record.requested_device === "string" ? record.requested_device : null;
  const resolved = typeof record.resolved_device === "string" ? record.resolved_device : null;
  const fallbackRecorded = Object.hasOwn(record, "fallback_reason")
    && (record.fallback_reason === null || typeof record.fallback_reason === "string");
  if (!backend && !requested && !resolved && !fallbackRecorded) return null;
  return {
    backend,
    requested_device: requested,
    resolved_device: resolved,
    fallback_reason: fallbackRecorded ? record.fallback_reason as string | null : null,
    fallback_recorded: fallbackRecorded,
  };
}

function ConnectionEditor({ profiles, replacing, disabled, onCancel, onSave }: {
  profiles: RemoteProfile[];
  replacing?: RemoteProfile;
  disabled: boolean;
  onCancel: () => void;
  onSave: (request: Record<string, unknown>) => void;
}) {
  const [alias, setAlias] = useState(replacing?.alias ?? "");
  const [scheduler, setScheduler] = useState<RemoteProfile["scheduler"]>(replacing?.scheduler ?? "pbspro");
  const initial = replacing?.resources ?? { cpus: 2, memory_mb: 4096, wall_minutes: 30, gpus: 0 };
  const duplicate = !replacing && profiles.some(profile => profile.alias === alias.trim());
  const direct = scheduler === "direct";
  const pbs = scheduler === "pbs" || scheduler === "pbspro";

  function save(form: HTMLFormElement) {
    if (disabled || duplicate || !form.reportValidity()) return;
    const fields = new FormData(form);
    const field = (name: string) => String(fields.get(name) ?? "").trim();
    onSave({
      alias: alias.trim(),
      known_host: field("knownHost"),
      known_hosts_file: field("knownHostsFile"),
      host_key_sha256: field("fingerprint"),
      runtime_python: field("runtimePython"),
      remote_project_root: field("projectRoot"),
      remote_output_root: field("outputRoot"),
      remote_input_roots: field("inputRoots").split("\n").map(item => item.trim()).filter(Boolean),
      scheduler,
      scheduler_bin_dir: direct ? null : nullable(field("schedulerBin")),
      identity_file: nullable(field("identityFile")),
      queue: direct ? null : nullable(field("queue")),
      account: direct ? null : nullable(field("account")),
      pbs_gpu_resource: pbs ? nullable(field("pbsGpuResource")) : null,
      // Selecting the standalone compute-host route declares direct execution.
      allow_direct_compute: direct,
      connect_timeout_seconds: Number(field("connectTimeout")),
      resources: {
        cpus: Number(field("cpus")), memory_mb: Number(field("memory")),
        wall_minutes: Number(field("wallMinutes")), gpus: Number(field("gpus")),
      },
      expected_revision: replacing?.revision ?? 0,
    });
  }

  return <form className="research-remote-stack" aria-label="Study connection" autoComplete="off"
    onSubmit={event => event.preventDefault()}
    onInvalidCapture={event => {
      if (event.target instanceof HTMLInputElement) event.target.closest("details")?.setAttribute("open", "");
    }}>
    <div className="research-remote-row">
      <h3>{replacing ? `Replace ${replacing.alias}` : "New study connection"}</h3>
      <button type="button" disabled={disabled} onClick={onCancel}>Cancel</button>
    </div>
    {replacing && <p>Re-enter the private connection details. Changing them can prevent recovery of existing manual runs.</p>}
    <fieldset className="research-remote-stack" disabled={disabled}>
      <label>SSH alias<input aria-label="Remote profile alias" value={alias} readOnly={!!replacing}
        required onChange={event => setAlias(event.target.value)} /></label>
      {duplicate && <p role="alert">This alias is saved. Cancel and select it to reuse or replace it.</p>}
      <label>Execution host<select aria-label="Remote scheduler" value={scheduler}
        onChange={event => setScheduler(event.target.value as RemoteProfile["scheduler"])}>
        {Object.entries(HOSTS).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
      </select></label>
      <fieldset className="research-remote-stack">
        <legend>SSH verification</legend>
        <label>Known host lookup<input aria-label="Known host lookup" name="knownHost" required /></label>
        <label>Known hosts file<input aria-label="Known hosts file" name="knownHostsFile" required /></label>
        <label>Trusted host key (SHA-256)<input aria-label="Host key fingerprint" name="fingerprint"
          placeholder="SHA256:…" required /></label>
        <details>
          <summary>SSH identity and timeout</summary>
          <div className="research-remote-stack">
            <label>Identity file path (optional)<input aria-label="SSH identity file" name="identityFile" /></label>
            <label>Timeout (s)<input aria-label="Connect timeout seconds" name="connectTimeout"
              type="number" required min="1" max="60" defaultValue="10" /></label>
          </div>
        </details>
      </fieldset>
      <fieldset className="research-remote-stack">
        <legend>Remote worker</legend>
        <label>Python executable<input aria-label="Remote runtime Python" name="runtimePython" required /></label>
        <label>Project folder<input aria-label="Remote project root" name="projectRoot" required /></label>
        <label>Separate output folder<input aria-label="Remote output root" name="outputRoot" required /></label>
        <details>
          <summary>Existing remote files</summary>
          <label>Permitted input folders, one per line<textarea aria-label="Permitted remote input roots" name="inputRoots" /></label>
        </details>
      </fieldset>
      <details hidden={direct}>
        <summary>Scheduler options</summary>
        <div className="research-remote-stack">
          <label>Scheduler bin directory<input aria-label="Scheduler bin directory" name="schedulerBin" /></label>
          <div className="research-remote-grid">
            <label>{scheduler === "slurm" ? "Partition" : "Queue"}<input aria-label="Scheduler queue" name="queue" /></label>
            <label>Account<input aria-label="Scheduler account" name="account" /></label>
          </div>
          <label hidden={!pbs}>PBS GPU resource<input aria-label="PBS GPU resource" name="pbsGpuResource" /></label>
        </div>
      </details>
      <details>
        <summary>Job resources</summary>
        <div className="research-remote-grid">
          <label>CPUs<input aria-label="Remote CPUs" name="cpus" type="number" required min="1" max="256" defaultValue={initial.cpus} /></label>
          <label>GPUs<input aria-label="Remote GPUs" name="gpus" type="number" required min="0" max="16" defaultValue={initial.gpus} /></label>
          <label>Host RAM (MiB)<input aria-label="Remote memory MiB" name="memory" type="number" required min="256" max="2097152" defaultValue={initial.memory_mb} /></label>
          <label>Time limit (min)<input aria-label="Remote wall minutes" name="wallMinutes" type="number" required min="1" max="10080" defaultValue={initial.wall_minutes} /></label>
        </div>
      </details>
    </fieldset>
    {direct && <p>Saving confirms this standalone host is approved for direct execution.</p>}
    <button type="button" className="research-remote-primary" disabled={disabled || duplicate}
      onClick={event => { if (event.currentTarget.form) save(event.currentTarget.form); }}>
      {replacing ? `Replace ${replacing.alias} profile` : direct ? "Save standalone compute profile" : "Save cluster profile"}
    </button>
  </form>;
}

export function ResearchRemotePanel({
  api,
  sources,
  selection,
  recipe,
  onResults,
  computeProfiles = [],
  onOpenCompute,
  onOpenAnalysis,
  busy = false,
  configurationValid = true,
}: {
  api: ResearchDesktopApi;
  sources: ResearchSource[];
  selection: ResearchSelection;
  recipe: ResearchRecipe;
  onResults: (value: unknown) => void | Promise<void>;
  computeProfiles?: readonly ComputeProfile[];
  onOpenCompute?: () => void;
  onOpenAnalysis?: () => void;
  busy?: boolean;
  configurationValid?: boolean;
}): React.JSX.Element {
  const [profiles, setProfiles] = useState<RemoteProfile[]>([]);
  const [runs, setRuns] = useState<RemoteRun[]>([]);
  const [activity, setActivity] = useState("");
  const [message, setMessage] = useState("Loading saved remote state…");
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [destination, setDestination] = useState<string | null>(null);
  const [editor, setEditor] = useState<"new" | "replace" | null>(null);
  const [jobOpen, setJobOpen] = useState(true);
  const [taskMode, setTaskMode] = useState<TaskMode>("recipe");
  const [cellposeProfile, setCellposeProfile] = useState<CellposeProfileId>("cellpose-sam-v2");
  const [cellposeDevice, setCellposeDevice] = useState<"cpu" | "cuda">("cuda");
  const [allowCpuFallback, setAllowCpuFallback] = useState(false);
  const [rightsBasis, setRightsBasis] = useState<"noncommercial-research" | "written-commercial-clearance">("noncommercial-research");
  const [maxEdge, setMaxEdge] = useState("1000");
  const [diameter, setDiameter] = useState("0");
  const [flowThreshold, setFlowThreshold] = useState("0.4");
  const [cellprobThreshold, setCellprobThreshold] = useState("0");
  const [minSize, setMinSize] = useState("15");
  const [batchSize, setBatchSize] = useState("8");
  const [selected, setSelected] = useState<string[]>(sources[0] ? [sources[0].id] : []);
  const [mappings, setMappings] = useState<Record<string, RemoteMapping>>({});
  const transferDescription = useId();
  const [requestKey, setRequestKey] = useState(randomKey);
  const [runSelection, setRunSelection] = useState<{ requestKey: string; resultId: string | null }>({
    requestKey: "", resultId: null,
  });
  const activeKey = runSelection.requestKey;
  const setActiveKey = useCallback((requestKey: string) => {
    setRunSelection((current) => current.requestKey === requestKey ? current : { requestKey, resultId: null });
  }, []);
  const [stderr, setStderr] = useState(false);
  const [log, setLog] = useState<{ run: string; stderr: boolean; text: string } | null>(null);
  const savedRun = useRef<HTMLSelectElement>(null);
  const stagedKey = useRef<string | null>(null);
  const alert = useRef<HTMLDivElement>(null);
  const [runtimeReceipt, setRuntimeReceipt] = useState<
    {
      state: "none" | "loading" | "loaded" | "unknown";
      resultId: string | null;
      value: RuntimeReceipt | null;
    }
  >({ state: "none", resultId: null, value: null });
  // Settings targets belong to the Run on workflow. Only study profiles may
  // authorize manual staging, even if two connections share an SSH alias.
  const targets = computeProfiles.flatMap(profile =>
    profile.app_target ? [{ ...profile, key: `settings:${profile.app_target.id}` }] : []);
  const choice = destination ?? profiles[0]?.alias ?? targets[0]?.key ?? "";
  const activeProfile = profiles.find(profile => profile.alias === choice);
  const target = targets.find(profile => profile.key === choice);
  const alias = activeProfile?.alias ?? "";
  const activeRun = runs.find((run) => run.request_key === activeKey);
  const selectedCellposeModel = CELLPOSE_MODELS[cellposeProfile];
  const disabled = busy || !!activity;
  const attachedResultIds = (activeRun?.attachment?.task_results ?? [])
    .map((item) => item.local_result_id)
    .filter((item): item is string => typeof item === "string" && item.length > 0);
  const runtimeResultId = runSelection.resultId && attachedResultIds.includes(runSelection.resultId)
    ? runSelection.resultId
    : attachedResultIds[0] ?? "";
  const runtimePending = Boolean(runtimeResultId) &&
    (runtimeReceipt.resultId !== runtimeResultId || runtimeReceipt.state === "loading");
  const selectRuntimeResult = (resultId: string) => {
    if (!attachedResultIds.includes(resultId)) return;
    setRunSelection((current) => current.requestKey === activeKey ? { requestKey: activeKey, resultId } : current);
  };

  useEffect(() => {
    let current = true;
    Promise.all([api.execute("remote_profile_list", {}), api.execute("remote_run_list", {})])
      .then(([profileValue, runValue]) => {
        if (!current) return;
        const nextProfiles = readProfiles(profileValue);
        const nextRuns = readRuns(runValue);
        setProfiles(nextProfiles);
        setRuns(nextRuns);
        setLoaded(true);
        setJobOpen(!nextRuns.length);
        if (nextRuns[0]) setActiveKey(nextRuns[0].request_key);
        setMessage("");
      })
      .catch((value) => {
        if (current) {
          setMessage("");
          setError(safeError(value));
        }
      });
    return () => {
      current = false;
    };
  }, [api, setActiveKey]);

  useEffect(() => {
    let current = true;
    if (!runtimeResultId) {
      setRuntimeReceipt({
        state: activeRun?.attachment ? "unknown" : "none", resultId: null, value: null,
      });
      return () => {
        current = false;
      };
    }
    setRuntimeReceipt({ state: "loading", resultId: runtimeResultId, value: null });
    void api.execute("result", { result_id: runtimeResultId, offset: 0, limit: 1 })
      .then((value) => {
        if (!current) return;
        const runtime = readRuntime(value);
        setRuntimeReceipt({
          state: runtime ? "loaded" : "unknown", resultId: runtimeResultId, value: runtime,
        });
      })
      .catch(() => {
        if (current) {
          setRuntimeReceipt({ state: "unknown", resultId: runtimeResultId, value: null });
        }
      });
    return () => {
      current = false;
    };
  }, [activeRun?.attachment, activeKey, api, runtimeResultId]);

  useEffect(() => {
    setSelected((current) => current.filter((id) => sources.some((source) => source.id === id)));
  }, [sources]);

  useEffect(() => {
    if (error) alert.current?.focus();
  }, [error]);

  useEffect(() => {
    if (stagedKey.current === activeKey) savedRun.current?.focus();
    stagedKey.current = null;
  }, [activeKey, runs]);

  const selectedSources = useMemo(
    () => selected.map(id => sources.find(source => source.id === id)).filter(source => source !== undefined),
    [selected, sources],
  );
  const stageScope = JSON.stringify([
    alias, activeProfile?.revision, requestKey, selectedSources.map((source) => [source.id, source.sha256, source.size_bytes]),
    mappings, selection, recipe, taskMode, cellposeProfile, cellposeDevice, allowCpuFallback,
    rightsBasis, maxEdge, diameter, flowThreshold, cellprobThreshold, minSize, batchSize,
  ]);
  const currentStageScope = useRef(stageScope);
  currentStageScope.current = stageScope;
  const runIdentity = activeRun ? JSON.stringify([
    activeRun.alias, activeRun.request_key, activeRun.request_sha256,
  ]) : null;
  const currentRunIdentity = useRef(runIdentity);
  currentRunIdentity.current = runIdentity;

  async function perform<T>(work: () => Promise<T>, pending: string, success: string): Promise<T | undefined> {
    setActivity(pending);
    setMessage("");
    setError(null);
    try {
      const value = await work();
      setMessage(success);
      return value;
    } catch (value) {
      setError(safeError(value));
      return undefined;
    } finally {
      setActivity("");
    }
  }

  function mergeRun(value: unknown, expected: { alias: string; request_key: string; request_sha256?: string }, activate: boolean) {
    const run = (value as { run?: RemoteRun })?.run;
    if (!run || run.alias !== expected.alias || run.request_key !== expected.request_key ||
      !/^[a-f0-9]{64}$/.test(run.request_sha256) ||
      (expected.request_sha256 !== undefined && run.request_sha256 !== expected.request_sha256)) {
      setMessage("");
      setError("The worker returned a different run. Reopen Remote compute to check the saved state.");
      return null;
    }
    setRuns((current) => [run, ...current.filter((item) => item.request_key !== run.request_key)]);
    if (activate) setActiveKey(run.request_key);
    return run;
  }

  async function saveProfile(request: Record<string, unknown>): Promise<void> {
    if (disabled || !editor) return;
    const profile = await perform(
      async () => savedProfile(await api.execute("remote_profile_save", request), request.alias),
      "Saving study connection…",
      "Study connection saved.",
    );
    if (profile) {
      setProfiles(current => [profile, ...current.filter(item => item.alias !== profile.alias)]);
      setDestination(profile.alias);
      setEditor(null);
      setJobOpen(true);
    }
  }

  async function profileOperation(operation: "profile_test" | "readiness"): Promise<void> {
    if (disabled || !activeProfile || editor) return;
    const profile = await perform(
      async () => savedProfile(await api.execute(`remote_${operation}`, { alias }), alias),
      operation === "readiness" ? `Checking the worker on ${alias}…` : `Testing the connection to ${alias}…`,
      operation === "readiness" ? "Runtime and roots are ready." : "Pinned connection verified.",
    );
    if (profile) setProfiles(current => current.map(item => item.alias === alias ? profile : item));
  }

  function mappingFor(id: string): RemoteMapping {
    const saved = mappings[id];
    // A path is specific to the selected host. A change of destination must
    // neither disclose it to the next host nor silently enable an upload.
    return saved?.alias === alias ? saved : { alias, enabled: saved?.enabled ?? false, rootIndex: "0", relativePath: "" };
  }

  function sourcePayload(source: ResearchSource): Record<string, unknown> {
    const mapping = mappingFor(source.id);
    if (!mapping.enabled) return { source_id: source.id };
    if (!Number.isSafeInteger(source.size_bytes)) throw new Error("Selected source has no exact byte size.");
    return {
      source_id: source.id,
      remote_input: {
        root_index: Number(mapping.rootIndex),
        relative_path: mapping.relativePath.trim(),
        source_sha256: source.sha256,
        size_bytes: source.size_bytes,
      },
    };
  }

  function stageIssue(): string | null {
    if (!configurationValid) return "Complete the analysis settings before staging.";
    if (!selectedSources.length) return sources.length ? "Select an image to stage." : "Add an image to this study to stage a job.";
    if (!/^[a-f0-9]{32}$/.test(requestKey)) return "Use a request key of 32 lowercase hexadecimal characters or generate a new one.";
    if (activeProfile) {
      const gpu = activeProfile.resources.gpus;
      if (taskMode === "recipe" && gpu > 0) return "Choose a CPU connection for classical recipes or switch to Cellpose with CUDA.";
      if (taskMode === "cellpose") {
        if (cellposeDevice === "cuda" && gpu < 1) return "CUDA needs a GPU. Choose CPU or a connection with a GPU.";
        if (cellposeDevice === "cpu" && gpu !== 0) return "Choose a CPU connection or switch to CUDA.";
        if ([maxEdge, diameter, flowThreshold, cellprobThreshold, minSize, batchSize].some(field => !field.trim())) {
          return "Complete all Cellpose settings before staging.";
        }
      }
      for (const source of selectedSources) {
        const mapping = mappingFor(source.id);
        if (!mapping.enabled) continue;
        const root = Number(mapping.rootIndex);
        if (!mapping.rootIndex || !Number.isSafeInteger(root) || root < 0 || root >= activeProfile.remote_input_root_count) {
          return `Choose a permitted input folder on ${alias} for ${source.name} or turn off its remote copy.`;
        }
        if (!mapping.relativePath.trim()) return `Enter the remote path for ${source.name}.`;
        if (!Number.isSafeInteger(source.size_bytes)) return `Cannot verify the exact byte size of ${source.name}.`;
      }
    }
    return null;
  }

  const stageBlock = stageIssue();
  async function stage(): Promise<void> {
    if (stageBlock || disabled || editor || !activeProfile?.runtime_ready) return;
    // The transfer action authorizes only the source scope displayed at this click.
    const authorizedScope = stageScope;
    const model = selectedCellposeModel;
    const value = await perform(
      () => api.execute("remote_stage", {
        alias,
        request_key: requestKey,
        sources: selectedSources.map(sourcePayload),
        tasks: selectedSources.map((source, index) => taskMode === "recipe" ? ({
            task_id: `${requestKey.slice(0, 24)}${(index + 1).toString(16).padStart(8, "0")}`,
            source_id: source.id,
            selection,
            recipe,
          }) : ({
            task_id: `${requestKey.slice(0, 24)}${(index + 1).toString(16).padStart(8, "0")}`,
            source_id: source.id,
            operation: "run_cellpose",
            selection,
            cellpose: {
              profile_id: cellposeProfile,
              package_version: CELLPOSE_PACKAGE_VERSION,
              artifact_id: model.artifactId,
              model_sha256: model.sha256,
              model_size_bytes: model.sizeBytes,
              requested_device: cellposeDevice,
              allow_cpu_fallback: allowCpuFallback,
              rights_basis: rightsBasis,
              settings: {
                max_edge_px: Number(maxEdge), diameter_px: Number(diameter),
                flow_threshold: Number(flowThreshold), cellprob_threshold: Number(cellprobThreshold),
                min_size_px: Number(minSize), max_size_fraction: 0.4, niter: 250,
                batch_size: Number(batchSize), resample: true, augment: false,
                tile_overlap: 0.1, normalize: true, percentile_low: 1,
                percentile_high: 99, tile_norm_blocksize: 0, sharpen_radius: 0,
                smooth_radius: 0, invert: false, device: cellposeDevice,
              },
              measurement_channels: recipe.measurement_channels,
              gates: recipe.gates,
              working_bytes: recipe.working_bytes,
            },
          })),
        transfer_authority: {
          approved: true,
          scope: "remote-run-recipe",
          destination_alias: alias,
          source_ids: selectedSources.map((source) => source.id),
        },
      }),
      `Staging the request on ${alias}…`,
      `Request staged on ${alias}.`,
    );
    if (value) {
      const activate = currentStageScope.current === authorizedScope;
      const run = mergeRun(value, { alias, request_key: requestKey,
        request_sha256: runs.find((item) => item.request_key === requestKey)?.request_sha256 }, activate);
      if (run && activate) {
        stagedKey.current = run.request_key;
        setJobOpen(false);
      }
    }
  }

  async function runOperation(operation: "submit" | "status" | "cancel" | "attach"): Promise<void> {
    if (!activeRun || disabled) return;
    const targetIdentity = runIdentity;
    const [pending, success] = {
      submit: ["Checking submission…", "Submission checked."],
      status: ["Checking job status…", "Job status updated."],
      cancel: ["Requesting cancellation…", "Cancellation requested."],
      attach: ["Verifying and attaching results…", "Unreviewed results attached."],
    }[operation];
    const value = await perform(
      () => api.execute(`remote_${operation}`, { alias: activeRun.alias, request_key: activeRun.request_key }),
      pending, success,
    );
    if (value) {
      const run = mergeRun(value, activeRun, currentRunIdentity.current === targetIdentity);
      if (run && operation === "attach") await onResults(value);
    }
  }

  async function retrieve(): Promise<void> {
    if (!activeRun || disabled || activeRun.state !== "finished") return;
    const targetIdentity = runIdentity;
    const value = await perform(
      () => api.execute("remote_retrieve", { alias: activeRun.alias, request_key: activeRun.request_key, transfer_authorized: true }),
      "Retrieving and verifying outputs…",
      "Verified outputs retrieved.",
    );
    if (value) mergeRun(value, activeRun, currentRunIdentity.current === targetIdentity);
  }

  async function readLog(): Promise<void> {
    if (!activeRun || !runIdentity || disabled) return;
    const value = await perform(
      () => api.execute("remote_logs", { alias: activeRun.alias, request_key: activeRun.request_key, stderr, limit: 65536 }),
      "Reading the job log…", "Job log loaded.",
    );
    const text = (value as { text?: unknown } | undefined)?.text;
    if (typeof text === "string") setLog({ run: runIdentity, stderr, text });
  }

  async function removeOwned(): Promise<void> {
    if (!activeRun || disabled || activeRun.state !== "attached") return;
    const targetIdentity = runIdentity;
    const value = await perform(
      () => api.execute("remote_remove_owned", {
        alias: activeRun.alias,
        request_key: activeRun.request_key,
        request_sha256: activeRun.request_sha256,
        cleanup_authorized: true,
      }),
      "Removing the two remote run folders…", "Remote run folders removed.",
    );
    if (value) mergeRun(value, activeRun, currentRunIdentity.current === targetIdentity);
  }

  function updateMapping(id: string, change: Partial<RemoteMapping>): void {
    setMappings((current) => ({ ...current, [id]: { ...mappingFor(id), ...change } }));
  }

  function editConnection(next: typeof editor) {
    setError(null);
    setMessage("");
    setEditor(next);
  }

  const uploads = selectedSources.filter(source => !mappingFor(source.id).enabled).length;
  const hasRequest = runs.some(run => run.request_key === requestKey);
  const hasJob = activeRun?.remote_job_id && activeRun.state !== "cleaned";
  const canCancel = hasJob && !["finished", "retrieved", "attached", "cancelled", "failed"].includes(activeRun.state);
  const progress = activity || (busy ? "Waiting for the current operation to finish." : message);

  return (
    <section className="research-remote" aria-label="Remote compute">
      {error && <div className="research-remote-error" role="alert" ref={alert} tabIndex={-1}>
        {error}{!loaded && " Reopen Remote compute to try loading the study again."}
      </div>}
      {progress && <p role="status" className="research-remote-state">{progress}</p>}
      {loaded && (editor
        ? <ConnectionEditor profiles={profiles} replacing={editor === "replace" ? activeProfile : undefined}
            disabled={disabled} onCancel={() => editConnection(null)} onSave={request => void saveProfile(request)} />
        : <div className="research-remote-stack">
            {profiles.length || targets.length ? <>
              <div className="research-remote-row">
                <label>Saved connection
                  <select aria-label="Saved connection" disabled={disabled} value={choice} onChange={event => {
                    setDestination(event.target.value);
                    setMessage("");
                    setError(null);
                  }}>
                    {!activeProfile && !target && <option disabled value={choice}>Choose a connection</option>}
                    {profiles.length > 0 && <optgroup label="This study">
                      {profiles.map(profile => <option key={profile.alias} value={profile.alias}>{profile.alias}</option>)}
                    </optgroup>}
                    {targets.length > 0 && <optgroup label="Settings">
                      {targets.map(profile => <option key={profile.key} value={profile.key}>
                        {profile.alias} (Settings)
                      </option>)}
                    </optgroup>}
                  </select>
                </label>
                <button type="button" disabled={disabled} aria-label="Add study connection" onClick={() => editConnection("new")}>Add</button>
              </div>
              {activeProfile && <>
                <div className="research-remote-receipt" aria-label="Saved remote profile receipt">
                  <strong>{HOSTS[activeProfile.scheduler]}, {activeProfile.runtime_ready ? "readiness recorded" : "worker unchecked"}</strong>
                  <span>Connection requests {resourcesText(activeProfile.resources)}</span>
                  <details>
                    <summary>Connection details</summary>
                    <div className="research-remote-stack">
                      <span>{alias} revision {activeProfile.revision}, {activeProfile.remote_input_root_count} permitted
                        {" "}{activeProfile.remote_input_root_count === 1 ? "input folder" : "input folders"}</span>
                      {activeProfile.connection ? <>
                        <span>Verified runtime {activeProfile.connection.runtime_version}</span>
                        <span>Pinned host key</span>
                        <code>{activeProfile.connection.host_key_sha256}</code>
                      </> : <span>SSH connection untested</span>}
                      {activeProfile.readiness_checked_at && <span>Worker checked {activeProfile.readiness_checked_at}</span>}
                      <button type="button" disabled={disabled} onClick={() => editConnection("replace")}>Replace connection…</button>
                    </div>
                  </details>
                </div>
                {!activeProfile.runtime_ready && <p>Check the worker before staging. This may create private Loci folders on {alias}.</p>}
                <div className="research-remote-actions">
                  <button type="button" disabled={disabled} onClick={() => void profileOperation("profile_test")}>Test connection</button>
                  <button type="button" className={activeProfile.runtime_ready ? undefined : "research-remote-primary"}
                    disabled={disabled} onClick={() => void profileOperation("readiness")}>Check worker readiness</button>
                </div>
              </>}
              {target && <>
                <p>{resourcesText(target.resources)}</p>
                <p>In Segment &amp; measure, choose {target.alias} under Run on for a classical recipe or Cellpose.</p>
                <div className="research-remote-actions">
                  {onOpenAnalysis && <button type="button" disabled={disabled || !sources.length} onClick={onOpenAnalysis}>Open Segment &amp; measure</button>}
                  {onOpenCompute && <button type="button" disabled={disabled} onClick={onOpenCompute}>Compute setup</button>}
                </div>
                {!sources.length && <p>Add an image to use this target.</p>}
              </>}
            </> : <>
              <h3>Connect to a server</h3>
              <p>For a target shared across studies, use Settings → Compute. Choose it under Run on in Segment &amp; measure.</p>
              {onOpenCompute && <button type="button" disabled={disabled} className="research-remote-primary" onClick={onOpenCompute}>Compute setup</button>}
              <p>For manual transfers and submission, add a connection for this study.</p>
              <button type="button" disabled={disabled} onClick={() => editConnection("new")}>Add study connection</button>
            </>}
          </div>
      )}

      {!editor && activeProfile?.runtime_ready && !sources.length && <p>Add an image to this study to stage a job.</p>}
      {!editor && activeProfile?.runtime_ready && sources.length > 0 && <details className="research-remote-section" open={jobOpen}
        onToggle={event => setJobOpen(event.currentTarget.open)}>
        <summary>Stage a job</summary>
        <div className="research-remote-stack">
          <label>Task<select aria-label="Remote task type" value={taskMode}
            onChange={event => setTaskMode(event.target.value as TaskMode)}>
            <option value="recipe">Classical recipe</option>
            <option value="cellpose">Cellpose learned segmentation</option>
          </select></label>
          {taskMode === "cellpose" && <>
            <label>Cellpose profile<select aria-label="Remote Cellpose profile" value={cellposeProfile}
              onChange={event => setCellposeProfile(event.target.value as CellposeProfileId)}>
              <option value="cellpose-sam-v2">Cellpose-SAM v2</option>
              <option value="cellpose-sam">Website-compatible cpsam</option>
            </select></label>
            <label>Requested device<select aria-label="Remote Cellpose device" value={cellposeDevice}
              onChange={event => setCellposeDevice(event.target.value as "cpu" | "cuda")}>
              <option value="cuda">CUDA</option><option value="cpu">CPU</option>
            </select></label>
            <label className="research-remote-check">
              <input aria-label="Allow Cellpose CPU fallback" type="checkbox" checked={allowCpuFallback}
                onChange={event => setAllowCpuFallback(event.target.checked)} />
              Allow a recorded CPU fallback if CUDA inference fails.
            </label>
            <label>Rights basis<select aria-label="Remote Cellpose rights basis" value={rightsBasis}
              onChange={event => setRightsBasis(event.target.value as typeof rightsBasis)}>
              <option value="noncommercial-research">Noncommercial research</option>
              <option value="written-commercial-clearance">Written commercial clearance</option>
            </select></label>
            <p>You declare the rights basis. Results attach as unreviewed.</p>
            <details>
              <summary>Cellpose settings</summary>
              <div className="research-remote-grid">
                <label>Max edge (px)<input aria-label="Remote Cellpose max edge" type="number" value={maxEdge}
                  onChange={event => setMaxEdge(event.target.value)} /></label>
                <label>Diameter (px)<input aria-label="Remote Cellpose diameter" type="number" value={diameter}
                  onChange={event => setDiameter(event.target.value)} /></label>
                <label>Flow threshold<input aria-label="Remote Cellpose flow threshold" type="number" step="0.1"
                  value={flowThreshold} onChange={event => setFlowThreshold(event.target.value)} /></label>
                <label>Cell probability threshold<input aria-label="Remote Cellpose probability threshold" type="number"
                  step="0.1" value={cellprobThreshold} onChange={event => setCellprobThreshold(event.target.value)} /></label>
                <label>Minimum size (px)<input aria-label="Remote Cellpose minimum size" type="number" value={minSize}
                  onChange={event => setMinSize(event.target.value)} /></label>
                <label>Batch size<input aria-label="Remote Cellpose batch size" type="number" value={batchSize}
                  onChange={event => setBatchSize(event.target.value)} /></label>
              </div>
            </details>
            <details>
              <summary>Required model, {selectedCellposeModel.artifactId}</summary>
              <div className="research-remote-stack">
                <span>Cellpose {CELLPOSE_PACKAGE_VERSION}, {selectedCellposeModel.sizeBytes.toLocaleString()} bytes</span>
                <code>{selectedCellposeModel.sha256}</code>
                <p>The remote model store must already contain this exact checkpoint. Loci checks its hash without downloading or transferring it.</p>
              </div>
            </details>
          </>}
          <div className="research-remote-sources">
            {sources.map(source => {
              const mapping = mappingFor(source.id);
              const checked = selected.includes(source.id);
              return <fieldset key={source.id} className="research-remote-stack">
                <label className="research-remote-check">
                  <input aria-label={`Select ${source.name}`} type="checkbox" checked={checked}
                    onChange={event => setSelected(current => event.target.checked
                      ? [...current, source.id] : current.filter(id => id !== source.id))} />
                  <span>{source.name}{source.size_bytes !== undefined && Number.isSafeInteger(source.size_bytes) &&
                    <small>{source.size_bytes.toLocaleString()} bytes</small>}</span>
                </label>
                {checked && (activeProfile.remote_input_root_count > 0 || mapping.enabled) && <>
                  <label className="research-remote-check">
                    <input aria-label={`Use remote copy for ${source.name}`} type="checkbox" checked={mapping.enabled}
                      onChange={event => updateMapping(source.id, { enabled: event.target.checked })} />
                    Use an exact copy on {alias}
                  </label>
                  {mapping.enabled && activeProfile.remote_input_root_count > 0 && <div className="research-remote-map">
                    <label>Input folder index<input aria-label={`Remote root index for ${source.name}`} type="number" min="0"
                      max={activeProfile.remote_input_root_count - 1} value={mapping.rootIndex}
                      onChange={event => updateMapping(source.id, { rootIndex: event.target.value })} /></label>
                    <label>Relative path<input aria-label={`Remote relative path for ${source.name}`} value={mapping.relativePath}
                      onChange={event => updateMapping(source.id, { relativePath: event.target.value })} /></label>
                    <code>{source.sha256}</code>
                  </div>}
                </>}
              </fieldset>;
            })}
          </div>
          <details>
            <summary>Request key</summary>
            <div className="research-remote-stack">
              <label>Keep the same key for retries<input aria-label="Remote request key" value={requestKey}
                onChange={event => setRequestKey(event.target.value)} /></label>
              <button type="button" disabled={disabled} onClick={() => setRequestKey(randomKey())}>New request key</button>
            </div>
          </details>
          <div className="research-remote-stack" id={transferDescription}>
            {selectedSources.length > 0 && <>
              <p>Analyze C {selection.c + 1}, Z {selection.z + 1}{selection.z_stop === undefined ? "" : `–${selection.z_stop}`}, T {selection.t + 1},
                {" "}{selection.width} × {selection.height} px at ({selection.x}, {selection.y})</p>
              <p>{uploads ? `Send ${uploads} full ${uploads === 1 ? "file" : "files"} to ${alias}, even for a crop.`
                : `Check the copies on ${alias} without uploading images.`} Submit separately after staging.</p>
            </>}
            {hasRequest && <p>This key belongs to a saved run. Generate a new request key for a different job.</p>}
            {stageBlock && <p>{stageBlock}</p>}
          </div>
          <button type="button" className="research-remote-primary" aria-describedby={transferDescription}
            disabled={disabled || !!stageBlock} onClick={() => void stage()}>
            Stage &amp; transfer {selectedSources.length} {selectedSources.length === 1 ? "image" : "images"} to {alias}
          </button>
        </div>
      </details>}

      {runs.length > 0 && <div className="research-remote-stack research-remote-section">
        <label>Saved run<select aria-label="Saved remote run" ref={savedRun} value={activeKey}
          onChange={event => setActiveKey(event.target.value)}>
          <option value="">Select a run</option>
          {runs.map(run => <option key={run.request_key} value={run.request_key}>
            {run.alias}, {run.request_key.slice(0, 8)}, {run.state}
          </option>)}
        </select></label>
        {activeRun && <>
          <div className="research-remote-receipt">
            <span>{activeRun.remote_job_id ? `job ${activeRun.remote_job_id}` : "No confirmed job ID"}</span>
            <span>{activeRun.resources ? "Run requested " + resourcesText(activeRun.resources) : "Run resources unknown"}</span>
            <details>
              <summary>Request details</summary>
              <span>Request key</span>
              <code>{activeRun.request_key}</code>
              <span>SHA-256</span>
              <code aria-label="Request SHA-256">{activeRun.request_sha256}</code>
            </details>
            {attachedResultIds.length > 1
              ? <label>Attached runtime result<select aria-label="Attached runtime result" value={runtimeResultId} onChange={(event) => selectRuntimeResult(event.target.value)}>{attachedResultIds.map((id) => <option key={id} value={id}>{id.slice(0, 8)}</option>)}</select></label>
              : runtimeResultId && <span>Exact attached result: {runtimeResultId.slice(0, 8)}</span>}
            {runtimeReceipt.state === "loaded" && runtimeReceipt.value
              && runtimeReceipt.resultId === runtimeResultId
              && attachedResultIds.includes(runtimeResultId)
              ? <dl className="research-remote-runtime" aria-label="Attached result runtime">
                  <div><dt>Backend</dt><dd>{runtimeReceipt.value.backend ?? "unknown"}</dd></div>
                  <div><dt>Requested device</dt><dd>{runtimeReceipt.value.requested_device ?? "unknown"}</dd></div>
                  <div><dt>Resolved device</dt><dd>{runtimeReceipt.value.resolved_device ?? "unknown"}</dd></div>
                  <div><dt>Fallback</dt><dd>{runtimeReceipt.value.fallback_recorded ? runtimeReceipt.value.fallback_reason ?? "none" : "unknown"}</dd></div>
                </dl>
              : activeRun.attachment && <span>Attached result runtime: {runtimePending ? "loading exact result…" : "unknown"}</span>}
            {activeRun.status_detail && <details>
              <summary>Status details</summary>
              <p>{activeRun.status_detail}</p>
            </details>}
          </div>
          {activeRun.state === "staged" && <>
            <p>Submit this request to {activeRun.alias}. If the reply was lost, this recovers the same job.</p>
            <button type="button" className="research-remote-primary" disabled={disabled}
              onClick={() => void runOperation("submit")}>Submit or recover</button>
          </>}
          {activeRun.state === "prepared" && <>
            <p>Staging is incomplete. Retry the same inputs with this request key.</p>
          </>}
          {activeRun.state === "finished" && <button type="button" className="research-remote-primary"
            disabled={disabled} onClick={() => void retrieve()}>Retrieve {activeRun.request_key.slice(0, 8)} into study</button>}
          {activeRun.state === "retrieved" && <button type="button" className="research-remote-primary"
            disabled={disabled} onClick={() => void runOperation("attach")}>Attach unreviewed results</button>}
          {hasJob && <>
            <div className="research-remote-actions">
              <button type="button" disabled={disabled} onClick={() => void runOperation("status")}>Refresh status</button>
              {canCancel && <button type="button" disabled={disabled} onClick={() => void runOperation("cancel")}>Cancel job</button>}
            </div>
            <details>
              <summary>Job log</summary>
              <div className="research-remote-row">
                <label className="research-remote-check"><input aria-label="Read stderr" type="checkbox" checked={stderr}
                  onChange={event => setStderr(event.target.checked)} />Error output</label>
                <button type="button" disabled={disabled} onClick={() => void readLog()}>View log</button>
              </div>
              <pre aria-label="Remote bounded log">{log && log.run === runIdentity && log.stderr === stderr
                ? log.text || "The log is empty." : "No log loaded."}</pre>
            </details>
          </>}
          {activeRun.state === "attached" && <>
            <p>Removes this run’s two owned folders after verified attachment.</p>
            <button type="button" disabled={disabled} onClick={() => void removeOwned()}>
              Remove {activeRun.request_key.slice(0, 8)} data from {activeRun.alias}
            </button>
          </>}
        </>}
      </div>}
    </section>
  );
}
