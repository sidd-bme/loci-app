import { useEffect, useRef } from "react";
import type { Dispatch, SetStateAction } from "react";
import type { ResearchActivity, ResearchDesktopApi, ResearchResult, ResearchSnapshot } from "../shared/research-contracts";

const ACTIVITY_INTERVAL = 250;
const RETRY_ACTIVITY_AFTER = 10_000;

function applyActivity(expected: ResearchSnapshot, cursor: string | null, update: ResearchActivity): ResearchSnapshot {
  if (update.project_id !== expected.project.project_id ||
      (update.cursor !== null && (typeof update.cursor !== "string" || !/^[a-f0-9]{32}$/u.test(update.cursor))))
    throw new Error("Invalid activity response.");
  if (update.kind === "snapshot" && update.snapshot.project.project_id === update.project_id)
    return update.snapshot;
  if (!cursor || !update.cursor) throw new Error("Missing activity checkpoint.");
  if (update.kind === "idle" && update.cursor === cursor) return expected;
  if (update.kind !== "progress" || update.cursor === cursor || !Array.isArray(update.changes) ||
      !update.changes.length || update.changes.length > 64) throw new Error("Activity checkpoint changed.");
  const pending = new Map(update.changes.map(change => [change.id, change]));
  if (pending.size !== update.changes.length) throw new Error("Duplicate activity update.");
  const jobs = expected.jobs.map(job => {
    const change = pending.get(job.id);
    if (!change) return job;
    if (job.state !== "running" || job.request_hash !== change.request_hash ||
        !Number.isFinite(change.progress) || change.progress < 0 || change.progress > 1 ||
        typeof change.updated_at !== "string" || change.updated_at.length > 64 || !Number.isFinite(Date.parse(change.updated_at)))
      throw new Error("Job progress no longer matches this study.");
    pending.delete(job.id);
    // Never patch ownership, cancellation, authorization, reviews or result IDs.
    return { ...job, progress: change.progress, updated_at: change.updated_at };
  });
  if (pending.size) throw new Error("Unknown job in activity update.");
  return { ...expected, jobs };
}

/** One request at a time, scoped to the open document and the snapshot it read. */
export function useWorkspaceSnapshotPolling({
  snapshot, scope, enabled, suspended, interval, getSnapshot, getActivity, setSnapshot, onError,
}: {
  snapshot: ResearchSnapshot | null;
  scope: string;
  enabled: boolean;
  suspended: boolean;
  interval: number;
  getSnapshot: () => Promise<ResearchSnapshot | null>;
  getActivity?: ResearchDesktopApi["getActivity"];
  setSnapshot: Dispatch<SetStateAction<ResearchSnapshot | null>>;
  onError: (error: unknown | null) => void;
}): void {
  const latest = useRef({ snapshot, scope, suspended, interval, getSnapshot, getActivity, setSnapshot, onError });
  latest.current = { snapshot, scope, suspended, interval, getSnapshot, getActivity, setSnapshot, onError };
  const conditional = Boolean(getActivity && snapshot?.project.project_id);
  const cadence = conditional ? ACTIVITY_INTERVAL : interval;
  useEffect(() => {
    if (!enabled || suspended) return;
    let active = true, inFlight = false, retryAt = 0, nextPoll = 0;
    let checkpoint: { snapshot: ResearchSnapshot; cursor: string } | null = null;
    const poll = async () => {
      const started = latest.current, expected = started.snapshot;
      if (!active || inFlight || started.suspended || !expected || performance.now() < nextPoll) return;
      const current = () => active && !latest.current.suspended && latest.current.scope === scope &&
        latest.current.snapshot === expected;
      inFlight = true;
      try {
        const projectId = expected.project.project_id;
        let next: ResearchSnapshot | null = null;
        if (started.getActivity && projectId && performance.now() >= retryAt) {
          const cursor = checkpoint?.snapshot === expected ? checkpoint.cursor : null;
          try {
            const update = await started.getActivity(projectId, cursor);
            if (!current()) return;
            // A pending human control or native switch invalidated the read.
            if (!update) { checkpoint = null; return; }
            next = applyActivity(expected, cursor, update);
            checkpoint = update.cursor ? { snapshot: next, cursor: update.cursor } : null;
            if (!checkpoint) nextPoll = performance.now() + started.interval;
            if (next === expected) return;
          } catch {
            if (!current()) return;
            // Old/disconnected workers and invalid deltas use the established
            // snapshot path, then negotiate a fresh cursor on recovery.
            retryAt = performance.now() + RETRY_ACTIVITY_AFTER;
            checkpoint = null;
          }
        }
        if (!next) {
          if (conditional) nextPoll = performance.now() + started.interval;
          next = await started.getSnapshot();
        }
        if (!current() || !next || next.project.project_id !== projectId) return;
        started.setSnapshot(previous => previous === expected ? next : previous);
        latest.current.onError(null);
      } catch (error) {
        if (current()) latest.current.onError(error);
      } finally { inFlight = false; }
    };
    const timer = window.setInterval(() => void poll(), cadence);
    return () => { active = false; window.clearInterval(timer); };
  }, [enabled, suspended, cadence, scope, conditional]);
}

/** Only newly published results explicitly attributed to an agent session are eligible. */
export class AgentResultTracker {
  private scope: string | null = null;
  private seen = new Set<string>();

  observe(snapshot: ResearchSnapshot | null, scope: string): ResearchResult | null {
    if (scope !== this.scope) {
      this.scope = scope;
      this.seen = new Set(snapshot?.results.map((result) => result.id) ?? []);
      return null;
    }
    if (!snapshot) return null;
    const attributed = new Set(snapshot.agent_sessions?.sessions.flatMap(
      (session) => session.recent_result_ids ?? [],
    ) ?? []);
    let newest: ResearchResult | null = null;
    for (const result of snapshot.results) {
      if (!attributed.has(result.id)) continue;
      if (!this.seen.has(result.id) && snapshot.sources.some(
        (source) => source.id === result.source_id && source.sha256 === result.source_sha256,
      )) newest = result;
      this.seen.add(result.id);
    }
    return newest;
  }
}
