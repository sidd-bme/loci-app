import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ResearchBatchTask, ResearchDesktopApi, ResearchSource } from "../shared/research-contracts";
import { sanitizeRendererError } from "./ContextHelp";
import { subscribeComputeTargetsChanged } from "./compute-target-events";
import { formatBytes } from "./format-bytes";
import "./ResearchCompute.css";

export type ComputeProfile = {
  alias: string; revision: number; runtime_ready: boolean; readiness_checked_at: string | null;
  resources: { cpus: number; memory_mb: number; wall_minutes: number; gpus: number };
  app_target?: { id: string; revision: number };
};
type ReturnedTask = { remote_task_id?: string; local_result_id: string; local_revision_hash?: string };
export type ComputeRun = {
  request_key: string; alias: string; state: string; remote_state: string | null;
  project_id?: string; revision?: number; request_sha256?: string; profile_sha256?: string;
  remote_job_id?: string | null; scheduler?: "direct" | "pbs" | "pbspro" | "slurm";
  batch?: { id: string; index: number; count: number; source_name: string };
  automatic: boolean; cancel_requested: boolean; updated_at: string;
  task_ids: string[]; source_ids: string[]; status_detail: string | null;
  attachment: {
    request_key?: string; request_sha256?: string; local_project_id?: string;
    task_results: ReturnedTask[];
  } | null;
};
export type RemoteAnalysisTarget = {
  alias: string; device: "cpu" | "cuda";
  start: (tasks: ResearchBatchTask[]) => Promise<void>;
};

function list<T>(value: unknown, key: string): T[] {
  const items = (value as Record<string, unknown>)?.[key];
  if (!Array.isArray(items)) throw new Error("The compute target response was incomplete.");
  return items as T[];
}
function errorMessage(error: unknown): string {
  return sanitizeRendererError(error instanceof Error ? error.message : "The connection is unavailable.");
}
function historical(run: ComputeRun) {
  return !run.automatic && run.state === "interrupted" && run.remote_state === "not-connected-after-interchange";
}
export function activeComputeRun(run: ComputeRun): boolean {
  return !historical(run) && !["attached", "cleaned", "cancelled"].includes(run.state)
    && (run.state !== "failed" || run.cancel_requested);
}
export function computeState(run: ComputeRun): string {
  if (historical(run)) return "Imported history";
  if (run.state === "cancelled") return "Cancelled";
  if (run.cancel_requested) return "Cancellation requested";
  // A staged reservation can outlive the reply from an accepted submission.
  if (run.state === "staged" && (run.automatic || run.remote_state === "unknown")) return "Checking submission";
  return ({ prepared: "Preparing transfer", staged: "Staged", submitted: "Submitted",
    queued: "Waiting in queue", running: "Running", finished: "Retrieving results", retrieved: "Attaching results",
    attached: "Completed", cleaned: "Completed", failed: "Failed", unknown: "Status unavailable" } as Record<string, string>)[run.state] ?? run.state;
}

function distinctFields(sources: { id: string }[]) {
  return sources.length > 1 && new Set(sources.map(source => source.id)).size === sources.length;
}

// The worker lists runs in storage order. A reconnect must respect the original
// field order, including an earlier run still awaiting cancellation confirmation.
function runGroups(runs: ComputeRun[]) {
  const groups = new Map<string, ComputeRun[]>();
  for (const run of [...runs].sort((a, b) => b.updated_at.localeCompare(a.updated_at))) {
    const id = run.batch ? `batch-${run.batch.id}` : run.request_key;
    const fields = groups.get(id);
    if (fields) fields.push(run);
    else groups.set(id, [run]);
  }
  return Array.from(groups, ([id, fields]) => {
    fields.sort((a, b) => (a.batch?.index ?? 0) - (b.batch?.index ?? 0));
    return { id, fields, next: fields.find(activeComputeRun) };
  });
}

type Attempt = {
  identity: string; key: string; plan: string; alias: string;
  fieldSources?: string[]; profileSha?: string;
};
type ComputePlan = {
  plan_sha256: string; alias?: string; request_key?: string;
  profile_revision?: number; profile_sha256?: string; resources?: ComputeProfile["resources"];
};

function computeSession() {
  return {
    runs: [] as ComputeRun[], runRequest: 0, profileRequest: 0, retryProfiles: false,
    runStatus: "loading" as "loading" | "ready" | "retry",
    needsSnapshot: false,
    submission: null as { identity: string; promise: Promise<void> } | null,
    uncertain: null as Attempt | null,
    pending: new Map<string, Attempt>(),
    unconfirmedCancels: new Set<string>(),
  };
}

function belongsTo(run: ComputeRun, key: string) {
  return run.request_key === key || run.batch?.id === key;
}

function missingPendingRun(study: ReturnType<typeof computeSession>) {
  return [...study.pending.values()].some(({ key }) => !study.runs.some(run => belongsTo(run, key)));
}

class RunMismatch extends Error {
  constructor() { super("The saved jobs are incomplete or out of date. Waiting for a consistent response."); }
}

function checkAttachment(run: ComputeRun, previous?: ComputeRun) {
  const receipt = run.attachment;
  const published = run.state === "attached" || run.state === "cleaned";
  if (!receipt) {
    if (previous?.attachment || (published && run.request_sha256)) throw new RunMismatch();
    return;
  }
  if ((!published && !historical(run)) ||
      (receipt.request_key !== undefined && receipt.request_key !== run.request_key) ||
      (receipt.request_sha256 !== undefined && receipt.request_sha256 !== run.request_sha256) ||
      (receipt.local_project_id !== undefined && receipt.local_project_id !== run.project_id) ||
      !Array.isArray(receipt.task_results) || receipt.task_results.length !== run.task_ids.length)
    throw new RunMismatch();
  const results = new Set<string>();
  const tasks = new Set(run.task_ids);
  for (const [index, item] of receipt.task_results.entries()) {
    const saved = previous?.attachment?.task_results[index];
    if (!item?.local_result_id || results.has(item.local_result_id) ||
        (item.remote_task_id !== undefined && !tasks.delete(item.remote_task_id)) ||
        (item.local_revision_hash !== undefined && !/^[a-f0-9]{64}$/.test(item.local_revision_hash)) ||
        (saved?.local_revision_hash !== undefined && item.local_revision_hash !== saved.local_revision_hash) ||
        (previous?.attachment && saved?.local_result_id !== item.local_result_id))
      throw new RunMismatch();
    results.add(item.local_result_id);
  }
}

// Older workers omit some bindings. Once received, an identity or a newer
// revision must never disappear, even when reads and writes finish out of order.
function checkRun(run: ComputeRun, projectId?: string, previous?: ComputeRun) {
  if (!run?.request_key || !run.alias || !run.state || !Array.isArray(run.source_ids) || !Array.isArray(run.task_ids) ||
      (!historical(run) && run.project_id !== undefined && run.project_id !== projectId) ||
      (run.revision !== undefined && (!Number.isSafeInteger(run.revision) || run.revision < 1)))
    throw new RunMismatch();
  checkAttachment(run, previous);
  if (!previous) return;
  if (previous.revision !== undefined) {
    if (run.revision === undefined || run.revision < previous.revision) throw new RunMismatch();
    if (run.revision === previous.revision &&
        (["state", "remote_state", "remote_job_id", "cancel_requested"] as const).some(key => run[key] !== previous[key]))
      throw new RunMismatch();
  }
  if (run.request_key !== previous.request_key || run.alias !== previous.alias ||
      run.automatic !== previous.automatic || run.batch?.id !== previous.batch?.id ||
      run.batch?.index !== previous.batch?.index || run.batch?.count !== previous.batch?.count ||
      run.batch?.source_name !== previous.batch?.source_name ||
      (["project_id", "profile_sha256", "request_sha256", "remote_job_id", "scheduler"] as const)
        .some(key => previous[key] != null && run[key] !== previous[key]) ||
      JSON.stringify(run.source_ids) !== JSON.stringify(previous.source_ids) ||
      JSON.stringify(run.task_ids) !== JSON.stringify(previous.task_ids) ||
      (previous.cancel_requested && !run.cancel_requested) ||
      (!activeComputeRun(previous) && run.state !== previous.state &&
        !(previous.state === "attached" && run.state === "cleaned")))
    throw new RunMismatch();
}

function checkAttempt(run: ComputeRun, attempt: Attempt) {
  const batch = run.batch;
  if (run.alias !== attempt.alias || (attempt.profileSha && attempt.profileSha !== run.profile_sha256) ||
      (attempt.fieldSources ? !batch || batch.id !== attempt.key || batch.count !== attempt.fieldSources.length ||
        run.source_ids[0] !== attempt.fieldSources[batch.index] : !!batch))
    throw new RunMismatch();
}

function checkedRuns(response: unknown, study: ReturnType<typeof computeSession>, projectId?: string) {
  const runs = list<ComputeRun>(response, "runs");
  const prior = new Map(study.runs.map(run => [run.request_key, run]));
  const expected = new Map([...study.pending.values()].map(attempt => [attempt.key, attempt]));
  if (study.uncertain) expected.set(study.uncertain.key, study.uncertain);
  const keys = new Set<string>();
  for (const run of runs) {
    checkRun(run, projectId, prior.get(run?.request_key));
    if (keys.has(run.request_key)) throw new RunMismatch();
    keys.add(run.request_key);
    prior.delete(run.request_key);
    const batch = run.batch;
    const attempt = expected.get(batch?.id ?? run.request_key) ?? expected.get(run.request_key);
    if (attempt) checkAttempt(run, attempt);
  }
  if (prior.size) throw new RunMismatch();
  // A short list containing only the completed fields must not release the
  // plate's request key or make a later field appear eligible for submission.
  for (const { fields } of runGroups(runs)) {
    const first = fields[0];
    if (!first.batch) continue;
    if (fields.length < 2 || fields.length !== first.batch.count ||
        new Set(fields.map(field => field.source_ids[0])).size !== fields.length ||
        fields.some((field, index) => field.batch?.index !== index || field.batch.count !== fields.length ||
          field.alias !== first.alias || field.profile_sha256 !== first.profile_sha256 ||
          field.project_id !== first.project_id || field.source_ids.length !== 1 || field.task_ids.length !== 1))
      throw new RunMismatch();
  }
  return runs;
}

export function useResearchCompute({ api, projectId, scope, enabled, suspended, onAttached }: {
  api: ResearchDesktopApi; projectId?: string; scope: number; enabled: boolean; suspended: boolean;
  onAttached: () => Promise<void>;
}) {
  const [profiles, setProfiles] = useState<ComputeProfile[]>([]);
  const [runs, setRuns] = useState<ComputeRun[]>([]);
  const [choice, setChoice] = useState({ alias: "", targetId: undefined as string | undefined });
  const [rights, setRights] = useState("noncommercial-research");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [profileError, setProfileError] = useState<string | null>(null);
  const [runError, setRunError] = useState<string | null>(null);
  const [unconfirmed, setUnconfirmed] = useState<string | null>(null);
  const [preparation, setPreparation] = useState<{ alias: string; taskCount: number; message: string } | null>(null);
  const { alias } = choice;
  const setAlias = (value: string) => setChoice({ alias: value,
    targetId: profiles.find(item => item.alias === value)?.app_target?.id });
  const selected = profiles.find(item => item.alias === alias && item.app_target?.id === choice.targetId);
  const selection = JSON.stringify([alias, selected?.app_target, selected?.revision, selected?.resources, rights]);
  const latestSelection = useRef(selection); latestSelection.current = selection;
  const attached = useRef(onAttached); attached.current = onAttached;
  const queue = useRef<Promise<unknown>>(Promise.resolve());

  // Hiding the workbench invalidates in-flight reads but retains the study's
  // chosen target and any request identity that may already be on the worker.
  const study = useMemo(computeSession, [api, enabled, projectId, scope]);
  const activation = useMemo(() => ({ study, suspended }), [study, suspended]);
  const current = useRef<typeof activation | null>(null);
  useLayoutEffect(() => {
    current.current = activation;
    return () => { current.current = null; };
  }, [activation]);
  const valid = useCallback(() => current.current === activation && enabled && !!projectId && !suspended,
    [activation, enabled, projectId, suspended]);
  const serial = useCallback(<T,>(work: () => Promise<T>): Promise<T> => {
    const next = queue.current.then(() => {
      if (!valid()) throw new Error("The compute request belongs to a different study.");
      return work();
    });
    queue.current = next.catch(() => undefined);
    return next;
  }, [valid]);

  const refresh = useCallback(async () => {
    if (!valid()) return;
    const request = ++study.profileRequest;
    study.retryProfiles = false;
    try {
      const [response, saved] = await Promise.all([
        api.execute("remote_profile_list", {}), api.computeTargets?.("list", {}),
      ]);
      const targets = saved ? list<ComputeProfile & { id: string }>(saved, "targets") : [];
      const globalProfiles = targets.map(item => ({ ...item, app_target: { id: item.id, revision: item.revision } }));
      const studyProfiles = list<ComputeProfile>(response, "profiles").filter(item => !targets.some(target => target.alias === item.alias));
      if (valid() && request === study.profileRequest) { setProfiles([...globalProfiles, ...studyProfiles]); setProfileError(null); }
    } catch (error) {
      if (valid() && request === study.profileRequest) {
        study.retryProfiles = true;
        setProfileError(errorMessage(error));
      }
    }
  }, [api, study, valid]);

  const saveRuns = useCallback((next: ComputeRun[]) => {
    study.runs = next;
    setRuns(next);
    const attempt = study.uncertain;
    if (attempt && next.some(run => belongsTo(run, attempt.key))) {
      study.pending.set(attempt.identity, attempt);
      study.uncertain = null;
      setUnconfirmed(null);
    }
    for (const [identity, { key }] of study.pending) {
      const saved = next.filter(run => belongsTo(run, key));
      if (saved.length && !saved.some(activeComputeRun)) study.pending.delete(identity);
    }
    for (const run of next) {
      if (run.cancel_requested || !activeComputeRun(run)) study.unconfirmedCancels.delete(run.request_key);
    }
  }, [study]);

  const refreshSnapshot = useCallback(async () => {
    study.needsSnapshot = true;
    try {
      await attached.current();
      if (valid()) study.needsSnapshot = false;
    } catch (error) {
      if (valid()) {
        study.runStatus = "retry";
        setRunError(errorMessage(error));
      }
    }
  }, [study, valid]);

  const refreshRuns = useCallback(async () => {
    if (!valid()) return;
    const request = ++study.runRequest;
    study.runStatus = "loading";
    try {
      const response = await api.execute("remote_run_list", {});
      if (!valid() || request !== study.runRequest) return;
      const next = checkedRuns(response, study, projectId);
      const previous = new Map(study.runs.map(run => [run.request_key, run]));
      const expected = new Set([...study.pending.values()].map(attempt => attempt.key));
      if (study.uncertain) expected.add(study.uncertain.key);
      const newlyAttached = next.some(run => {
        if (!["attached", "cleaned"].includes(run.state)) return false;
        const old = previous.get(run.request_key);
        return old ? activeComputeRun(old) : expected.has(run.batch?.id ?? run.request_key);
      });
      study.runStatus = "ready";
      saveRuns(next);
      setRunError(null);
      setErrors(old => Object.fromEntries(next.filter(run => activeComputeRun(run) && old[run.request_key])
        .map(run => [run.request_key, old[run.request_key]])));
      if (newlyAttached || study.needsSnapshot) await refreshSnapshot();
      if (valid() && request === study.runRequest) return next;
    } catch (error) {
      if (valid() && request === study.runRequest) {
        study.runStatus = "retry";
        setRunError(errorMessage(error));
      }
    }
  }, [api, projectId, refreshSnapshot, saveRuns, study, valid]);

  useEffect(() => subscribeComputeTargetsChanged(() => { void refresh(); }), [refresh]);
  useEffect(() => {
    setChoice({ alias: "", targetId: undefined }); setProfiles([]); setRuns([]); setErrors({});
    setProfileError(null); setRunError(null); setUnconfirmed(null); setPreparation(null);
  }, [study]);
  useEffect(() => {
    if (!valid()) return;
    void refresh();
    study.runStatus = "loading";
    // A write from before suspension may still be completing. Read its durable
    // outcome before polling, without blocking a start on a slow initial read.
    void queue.current.then(refreshRuns);
  }, [refresh, refreshRuns, study, valid]);

  const applyStep = useCallback(async (response: unknown, key: string) => {
    const currentRun = study.runs.find(item => item.request_key === key);
    const reply = (response as { run?: ComputeRun })?.run;
    if (!currentRun || !reply) throw new RunMismatch();
    // A legacy step can omit membership. The verified list owns that binding.
    const run = currentRun.batch && !reply.batch ? { ...reply, batch: currentRun.batch } : reply;
    checkRun(run, projectId, currentRun);
    ++study.runRequest;
    if (study.runStatus === "loading") study.runStatus = "retry";
    saveRuns(study.runs.map(item => item.request_key === run.request_key ? run : item));
    setErrors(old => { const next = { ...old }; delete next[run.request_key]; return next; });
    if (activeComputeRun(currentRun) && ["attached", "cleaned"].includes(run.state)) await refreshSnapshot();
    return run;
  }, [projectId, refreshSnapshot, study, saveRuns]);

  const advance = useCallback(async (run: ComputeRun) => {
    try {
      const next = await serial(async () => {
        if (study.runStatus !== "ready" || !study.runs.includes(run) || !run.automatic ||
            study.unconfirmedCancels.has(run.request_key) || !activeComputeRun(run)) return;
        const batch = run.batch;
        if (batch && study.runs.some(other => other.batch?.id === batch.id &&
          other.batch.index < batch.index && activeComputeRun(other))) return;
        const response = await api.execute("remote_analysis_advance", {
          project_id: projectId, alias: run.alias, request_key: run.request_key,
        });
        if (!valid()) return;
        return applyStep(response, run.request_key);
      });
      return next?.state !== "unknown" && next?.remote_state !== "unknown";
    } catch (error) {
      if (valid()) {
        if (error instanceof RunMismatch) {
          study.runStatus = "retry";
          setRunError(error.message);
        } else setErrors(old => ({ ...old, [run.request_key]: errorMessage(error) }));
      }
      return false;
    }
  }, [api, applyStep, projectId, serial, study, valid]);

  useEffect(() => {
    if (!valid()) return;
    let delay = 1500;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      if (!valid()) return;
      if (study.retryProfiles) void refresh();
      if (study.runStatus === "retry" || (study.runStatus === "ready" && missingPendingRun(study))) await refreshRuns();
      let failed = study.runStatus !== "ready";
      if (!failed) {
        for (const { next } of runGroups(study.runs)) {
          if (!valid()) return;
          if (next?.automatic && !await advance(next)) failed = true;
        }
      }
      delay = failed || missingPendingRun(study) ? Math.min(delay * 2, 60_000) : 10_000;
      if (valid()) timer = setTimeout(() => void tick(), delay);
    };
    timer = setTimeout(() => void tick(), delay);
    return () => clearTimeout(timer);
  }, [advance, refresh, refreshRuns, study, valid]);

  const start = async (tasks: ResearchBatchTask[]) => {
    if (!selected || !projectId || !valid()) throw new Error("Choose a saved compute target for this study.");
    const hasModel = tasks.some(task => task.operation === "cellpose_run");
    if (!hasModel && selected.resources.gpus > 0)
      throw new Error("Choose CPU resources for a classical analysis.");
    const inputs = {
      project_id: projectId, alias, tasks: structuredClone(tasks),
      device: hasModel && selected.resources.gpus > 0 ? "cuda" : "cpu",
      allow_cpu_fallback: false, rights_basis: hasModel ? rights : null,
      ...(distinctFields(tasks.map(task => task.source)) ? { fieldwise: true } : {}),
    };
    const identity = JSON.stringify([selection, inputs]);
    if (study.submission) {
      if (study.submission.identity === identity) return study.submission.promise;
      throw new Error("A remote analysis is already starting. Check Job Center for progress.");
    }
    const checkSelection = () => {
      if (!valid()) throw new Error("The study changed before remote analysis started.");
      if (selection !== latestSelection.current) throw new Error("The compute target changed. Review the target and run again.");
    };
    const progress = (message: string) => setPreparation({ alias, taskCount: tasks.length, message });
    progress(`Checking analysis settings and resources on ${alias}…`);
    const promise = serial(async () => {
      const previous = study.uncertain;
      const pending = study.pending.get(identity);
      if (previous || pending || study.runStatus === "retry") {
        const saved = await refreshRuns();
        if (!saved) throw new Error("Check saved jobs before starting another remote analysis.");
        if (previous && previous.identity !== identity)
          throw new Error("The previous start used different data, settings or a different target. Check Job Center before starting another analysis.");
        const key = previous?.key ?? pending?.key;
        if (key && saved.some(run => belongsTo(run, key))) return;
      }
      checkSelection();
      if (selected.app_target) {
        if (!api.computeTargets) throw new Error("Application compute settings are unavailable.");
        await api.computeTargets("use", selected.app_target);
        checkSelection();
      }
      if (pending) throw new Error("The pending analysis is missing from saved jobs. Check Job Center before running again.");
      const analysis = { ...inputs, request_key: previous?.key ?? crypto.randomUUID().replaceAll("-", "") };
      const { plan } = await api.execute("remote_analysis_plan", analysis) as { plan: ComputePlan };
      checkSelection();
      if (!plan || !/^[a-f0-9]{64}$/.test(plan.plan_sha256)) throw new Error("The compute plan is incomplete.");
      const resources = plan.resources;
      if ((plan.alias !== undefined && plan.alias !== alias) ||
          (plan.request_key !== undefined && plan.request_key !== analysis.request_key) ||
          (!selected.app_target && plan.profile_revision !== undefined && plan.profile_revision !== selected.revision) ||
          (resources && (["cpus", "gpus", "memory_mb", "wall_minutes"] as const).some(name => resources[name] !== selected.resources[name])))
        throw new Error("The compute target changed. Review the target and run again.");
      if (previous && previous.plan !== plan.plan_sha256) throw new Error("The original compute plan changed. Check saved jobs before retrying.");

      // A rejected IPC call does not prove the worker failed to save the run.
      // Only an explicit retry can replay this exact plan with its original key.
      const attempt: Attempt = { identity, key: analysis.request_key, plan: plan.plan_sha256, alias,
        fieldSources: inputs.fieldwise ? inputs.tasks.map(task => task.source.id) : undefined, profileSha: plan.profile_sha256 };
      study.uncertain = attempt;
      progress(previous ? `Checking the original request on ${alias}…` : `Transferring input and requesting a job on ${alias}…`);
      try {
        const response = await api.execute("remote_analysis_start", { analysis, plan_sha256: plan.plan_sha256,
          transfer_authorized: true, retrieval_authorized: true, attachment_authorized: true }) as { run?: ComputeRun };
        if (plan.request_key !== undefined) {
          const first = response?.run;
          if (!first || first.request_key !== attempt.key || (first.batch && first.batch.index !== 0)) throw new RunMismatch();
          checkRun(first, projectId);
          checkAttempt(first, attempt);
        }
        // An acknowledged start remains reserved even if the first list fails.
        study.pending.set(identity, attempt);
        study.uncertain = null;
      } finally {
        await refreshRuns();
        if (current.current?.study === study) setUnconfirmed(study.uncertain?.alias ?? null);
      }
    }).finally(() => {
      study.submission = null;
      if (current.current?.study === study) setPreparation(null);
    });
    study.submission = { identity, promise };
    return promise;
  };

  const cancel = (run: ComputeRun) => serial(async () => {
    const saved = study.runs.find(item => item.request_key === run.request_key && item.alias === run.alias);
    if (!saved || !activeComputeRun(saved) || saved.cancel_requested) return;
    // No advance may launch a staged job while cancellation is unconfirmed.
    // A lost response may mean the worker has already persisted the intent.
    study.unconfirmedCancels.add(saved.request_key);
    try {
      const response = await api.execute("remote_analysis_cancel", {
        project_id: projectId, alias: saved.alias, request_key: saved.request_key,
      });
      if (!valid()) return;
      const next = await applyStep(response, saved.request_key);
      if (!next.cancel_requested && activeComputeRun(next)) throw new RunMismatch();
    } catch (error) {
      await refreshRuns();
      if (valid() && study.unconfirmedCancels.has(saved.request_key)) throw error;
    }
  });
  const dismissIfUnsaved = async () => {
    const previous = study.uncertain;
    if (!previous || study.submission) return;
    const saved = await refreshRuns();
    // A failed read cannot resolve uncertainty. A matching row has already
    // been adopted by saveRuns and continues through normal polling.
    if (saved && valid() && !study.submission && study.uncertain === previous) {
      study.uncertain = null;
      setUnconfirmed(null);
    }
  };
  const target: RemoteAnalysisTarget | undefined = alias ? {
    alias, device: selected && selected.resources.gpus > 0 ? "cuda" : "cpu", start,
  } : undefined;
  const jobError = runError ?? (missingPendingRun(study) ? "Waiting for an accepted job to appear." : null);
  return { profiles, runs, alias, setAlias, rights, setRights, selected, target, starting: !!preparation,
    preparation, refresh, cancel, unconfirmedCancels: study.unconfirmedCancels, errors, connectionError: profileError ?? jobError, runError: jobError, unconfirmed,
    refreshRuns, dismissIfUnsaved, advance };
}

export type ResearchComputeController = ReturnType<typeof useResearchCompute>;

export function ResearchComputeControl({ compute, sources, learned, supported = true, busy, onSetup }: {
  compute: ResearchComputeController; sources: ResearchSource[]; learned: boolean; supported?: boolean; busy: boolean; onSetup: () => void;
}) {
  const total = sources.reduce((sum, source) => sum + (source.size_bytes ?? 0), 0);
  const allSizes = Number.isSafeInteger(total) && sources.every(source => Number.isSafeInteger(source.size_bytes) && (source.size_bytes ?? -1) >= 0);
  const fieldwise = distinctFields(sources);
  const resources = compute.selected?.resources;
  const locked = busy || compute.starting;
  const showChoice = supported && (compute.profiles.length > 0 || !!compute.alias);
  if (!supported && !compute.preparation && !compute.connectionError && !compute.unconfirmed) return null;
  return <div className="research-compute" data-local-only={!showChoice || undefined} aria-label="Analysis compute target">
    {showChoice ? <div className="research-compute__choice"><label>Run on<select aria-label="Run on" disabled={locked || !supported}
      value={supported ? compute.alias : ""} onFocus={() => void compute.refresh()} onChange={event => compute.setAlias(event.target.value)}>
      <option value="">This computer</option>
      {compute.alias && !compute.selected && <option value={compute.alias} disabled>{compute.alias}, unavailable</option>}
      {compute.profiles.filter(profile => profile.alias !== compute.alias || compute.selected).map(profile => <option key={profile.alias} value={profile.alias}
        disabled={!learned && profile.resources.gpus > 0}>{profile.alias}, {profile.resources.gpus ? `${profile.resources.gpus} GPU` : `${profile.resources.cpus} CPU`}</option>)}
    </select></label><button onClick={onSetup} disabled={locked}>Compute setup</button></div>
      : supported && <button type="button" className="compute-local" onClick={onSetup} disabled={locked}
        aria-label="Compute setup" title="This computer. Set up a remote target.">This computer…</button>}
    {supported && resources && <div className="research-compute__scope">
      <p>Run sends {sources.length === 1 ? sources[0].name : `${sources.length} source files`} in full{allSizes ? ` (${formatBytes(total)})` : ""} to {compute.alias}. Loci analyzes the selected region, then retrieves and attaches results.</p>
      {fieldwise && <p><strong>One scheduler job per field.</strong> The {sources.length} jobs run sequentially. You can cancel individual fields in Job Center.</p>}
      <p>{fieldwise && <>Each job requests {resources.cpus} CPU{resources.cpus === 1 ? "" : "s"}{resources.gpus > 0 && `, ${resources.gpus} GPU`}, </>}
        {resources.memory_mb % 1024 === 0 ? `${resources.memory_mb / 1024} GiB` : `${resources.memory_mb.toLocaleString()} MiB`} host RAM, {resources.wall_minutes} min limit{learned ? `, ${compute.target?.device === "cuda" ? "CUDA required" : "CPU"}` : ""}</p>
      {learned && <label>Model use<select aria-label="Remote model rights basis" value={compute.rights} disabled={locked} onChange={event => compute.setRights(event.target.value)}>
        <option value="noncommercial-research">Noncommercial research</option><option value="written-commercial-clearance">Written commercial clearance</option>
      </select></label>}
    </div>}
    {compute.preparation && <p role="status">{compute.preparation.message} Track progress in Jobs.</p>}
    {compute.connectionError && <p role="status">{compute.connectionError} Retrying automatically.</p>}
    {compute.unconfirmed && <p role="status">Check the unconfirmed start on {compute.unconfirmed} in Job Center before running again.</p>}
  </div>;
}

type JobsProps = {
  compute: ResearchComputeController;
  onResult: (result: ReturnedTask, sourceIds: readonly string[]) => Promise<void>;
  onError: (message: string) => void;
};

function RemoteJob({ compute, onResult, onError, run, waiting }: JobsProps & { run: ComputeRun; waiting: boolean }) {
  const [cancelling, setCancelling] = useState(false);
  const batch = run.batch;
  const error = compute.errors[run.request_key];
  const unconfirmed = compute.unconfirmedCancels.has(run.request_key) && !cancelling;
  const reconciling = run.cancel_requested && activeComputeRun(run);
  const unknown = activeComputeRun(run) && (run.state === "unknown" || run.remote_state === "unknown" ||
    (reconciling && run.remote_job_id === null));
  const label = batch ? `Field ${batch.index + 1} of ${batch.count}, ${batch.source_name}`
    : `${run.alias}, ${run.task_ids.length} analysis ${run.task_ids.length === 1 ? "task" : "tasks"}`;
  const state = unconfirmed ? "Cancellation unconfirmed" : reconciling ? "Cancellation requested"
    : error ? "Reconnect" : waiting && run.state === "prepared" ? "Waiting for earlier fields" : computeState(run);
  const cancel = async () => {
    setCancelling(true);
    try { await compute.cancel(run); }
    catch (caught) { onError(errorMessage(caught)); }
    finally { setCancelling(false); }
  };
  return <div className="workbench-jobs__body">
    <div className="workbench-jobs__heading"><strong>{label}</strong>
      <span className="workbench-jobs__state">{state}</span></div>
    {run.remote_job_id && <p className="research-compute__job-id">{batch && `${run.alias} · `}
      {run.scheduler === "direct" ? "Remote PID" : "Scheduler job"} <code>{run.remote_job_id}</code></p>}
    {unconfirmed ? <p role="status">The remote job may still be running. Retry cancellation to confirm the request.</p>
      : reconciling && run.remote_job_id === null ? <p role="status">Waiting for the scheduler to identify the original job. Loci will not submit it again.</p>
      : unknown && !error && run.automatic && <p role="status">Loci will check the original job again. The scheduler has not confirmed an outcome.</p>}
    {error && !unconfirmed && <p className="workbench-jobs__error">{error} Progress is saved. Loci will retry automatically.</p>}
    {run.state === "failed" && run.status_detail && <div className="recoverable-error">
      <details><summary>Failure details</summary>
        <pre tabIndex={0} aria-label="Full redacted failure status">{run.status_detail}</pre>
      </details>
    </div>}
    {!run.automatic && activeComputeRun(run) && <p>Continue this manually staged run in Remote compute.</p>}
    <div className="workbench-jobs__actions">
      {(error || unknown) && !unconfirmed && !cancelling && !waiting && run.automatic && activeComputeRun(run) &&
        <button onClick={() => void compute.advance(run)}>{error ? "Retry now" : "Check status"}</button>}
      {activeComputeRun(run) && !run.cancel_requested && <button disabled={cancelling} onClick={() => void cancel()}
        aria-label={batch ? `${unconfirmed ? "Retry cancellation for" : "Cancel"} field ${batch.index + 1}, ${batch.source_name}` : undefined}>
        {cancelling ? "Cancelling…" : unconfirmed ? "Retry cancellation" : batch ? "Cancel field" : "Cancel"}</button>}
      {run.attachment?.task_results.map(item => <button key={item.local_result_id}
        aria-label={batch ? `View result for field ${batch.index + 1}, ${batch.source_name}` : undefined}
        onClick={() => void onResult(item, run.source_ids).catch(caught => onError(errorMessage(caught)))}>View result</button>)}
    </div>
  </div>;
}

export function ResearchComputeJobs(props: JobsProps) {
  const { compute } = props;
  if (!compute.runs.length && !compute.preparation && !compute.runError && !compute.unconfirmed) return null;
  return <ul className="workbench-jobs__list" aria-label="Remote analysis jobs">
    {compute.preparation && <li className="workbench-jobs__row workbench-jobs__row--remote">
      <div className="workbench-jobs__body" role="status"><div className="workbench-jobs__heading">
        <strong>{compute.preparation.alias}, {compute.preparation.taskCount} analysis {compute.preparation.taskCount === 1 ? "task" : "tasks"}</strong>
        <span className="workbench-jobs__state">Preparing remote run</span>
      </div><p>{compute.preparation.message}</p></div>
    </li>}
    {(compute.runError || compute.unconfirmed) && <li className="workbench-jobs__row workbench-jobs__row--remote">
      <div className="workbench-jobs__body">
        {compute.runError && <p className="workbench-jobs__error" role="status">Could not refresh Job Center. {compute.runError} Retrying automatically.</p>}
        {compute.unconfirmed && <p role="status">Start on {compute.unconfirmed} is unconfirmed. Check saved jobs first. If missing, run again with the same target, fields and settings to retry the original request.</p>}
        <div className="workbench-jobs__actions">
          <button disabled={compute.starting} onClick={() => void compute.refreshRuns()}>Check saved jobs</button>
          {compute.unconfirmed && <button disabled={compute.starting} onClick={() => void compute.dismissIfUnsaved()}>Dismiss if unsaved</button>}
        </div>
      </div>
    </li>}
    {runGroups(compute.runs).map(({ id, fields, next }) => {
      const [first] = fields;
      if (!first.batch) return <li key={id} className="workbench-jobs__row workbench-jobs__row--remote">
        <RemoteJob {...props} run={first} waiting={false} />
      </li>;
      const completed = fields.filter(run => run.state === "attached" || run.state === "cleaned").length;
      const failed = fields.filter(run => run.state === "failed" && !run.cancel_requested).length;
      const cancelled = fields.filter(run => run.state === "cancelled").length;
      return <li key={id} className="workbench-jobs__row workbench-jobs__row--remote">
        <div className="workbench-jobs__body">
          <div className="workbench-jobs__heading"><strong>{first.alias} ({first.batch.count} fields)</strong>
            <span className="workbench-jobs__state" role="status">{completed + failed + cancelled} of {first.batch.count} finished</span>
          </div>
          <p className="workbench-jobs__meta">{completed} completed, {failed} failed, {cancelled} cancelled</p>
          <ol className="research-compute__fields" aria-label={`Fields on ${first.alias}`}>
            {fields.map(run => <li key={run.request_key}>
              <RemoteJob {...props} run={run} waiting={run !== next && activeComputeRun(run)} />
            </li>)}
          </ol>
        </div>
      </li>;
    })}
  </ul>;
}
