// @vitest-environment jsdom
import { useState } from "react";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ResearchActivity, ResearchAgentSessionsSnapshot, ResearchDesktopApi, ResearchResult, ResearchSnapshot } from "../shared/research-contracts";
import { AgentResultTracker, useWorkspaceSnapshotPolling } from "./agent-session-refresh";
import { AgentSnapshotFence } from "./agent-workspace-host";

beforeEach(() => vi.useFakeTimers());
afterEach(() => { cleanup(); vi.useRealTimers(); });

function study(projectId = "a".repeat(32)): ResearchSnapshot {
  return { project: { project_id: projectId, title: "Synthetic study" },
    sources: [{ id: "source", sha256: "b".repeat(64), name: "Synthetic", metadata: {} }],
    samples: [], recipes: [], displays: [], selections: [], results: [], jobs: [], operations: {} };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function setup(getSnapshot: () => Promise<ResearchSnapshot | null>, initial = study(), getActivity?: ResearchDesktopApi["getActivity"]) {
  const onError = vi.fn();
  const hook = renderHook(({ scope, suspended }) => {
    const [snapshot, setSnapshot] = useState<ResearchSnapshot | null>(initial);
    useWorkspaceSnapshotPolling({ snapshot, setSnapshot, scope, suspended, enabled: true,
      interval: 1000, getSnapshot, getActivity, onError });
    return { snapshot, setSnapshot };
  }, { initialProps: { scope: "study:1", suspended: false } });
  return { ...hook, onError };
}
const tick = (ms = 1000) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

const project_id = "a".repeat(32), cursor = "b".repeat(32);
function running(): ResearchSnapshot {
  const time = "2026-12-01T12:00:00Z";
  return { ...study(), jobs: [{ id: "c".repeat(32), operation: "run_recipe", request: {},
    request_hash: "d".repeat(64), request_key: "one", state: "running", created_at: time, updated_at: time,
    progress: 0, result_ids: [], cancel_requested: false, error: null }] };
}

it("suppresses idle publications and applies only bound running progress between full snapshots", async () => {
  const snapshot = running();
  const change = { id: snapshot.jobs[0].id, request_hash: snapshot.jobs[0].request_hash,
    progress: 0.5, updated_at: "2026-12-01T12:00:01Z", cancel_requested: true, state: "succeeded" };
  const getSnapshot = vi.fn();
  const getActivity = vi.fn()
    .mockResolvedValueOnce({ kind: "snapshot", project_id, cursor, snapshot })
    .mockResolvedValue({ kind: "idle", project_id, cursor });
  const hook = setup(getSnapshot, study(), getActivity);
  await tick(250);
  expect(getActivity).toHaveBeenCalledWith(project_id, null);
  expect(hook.result.current.snapshot).toBe(snapshot);
  await tick(2000);
  expect(getActivity).toHaveBeenCalledTimes(9);
  expect(getActivity).toHaveBeenLastCalledWith(project_id, cursor);
  expect(hook.onError).toHaveBeenCalledTimes(1);
  expect(hook.result.current.snapshot).toBe(snapshot);
  const newCursor = "f".repeat(32);
  getActivity.mockResolvedValueOnce({ kind: "progress", project_id, cursor: newCursor, changes: [change] });
  await tick(250);
  expect(hook.result.current.snapshot!.jobs[0]).toEqual({ ...snapshot.jobs[0], progress: 0.5, updated_at: change.updated_at });
  expect(hook.result.current.snapshot!.results).toBe(snapshot.results);
  const completed = study();
  getActivity.mockResolvedValueOnce({ kind: "snapshot", project_id, cursor, snapshot: completed });
  await tick(250);
  expect(getActivity).toHaveBeenLastCalledWith(project_id, newCursor);
  expect(hook.result.current.snapshot).toBe(completed);
  expect(getSnapshot).not.toHaveBeenCalled();
});

it("discards an activity reply across a human control and rebinds to the command state", async () => {
  const fence = new AgentSnapshotFence();
  const getSnapshot = vi.fn();
  const pending = deferred<ResearchActivity>(), control = deferred<void>();
  const initial = running(), command = study();
  const getActivity = vi.fn().mockResolvedValueOnce({ kind: "snapshot", project_id, cursor, snapshot: initial })
    .mockReturnValueOnce(pending.promise).mockResolvedValue(null);
  const hook = setup(getSnapshot, study(), (id, token) => fence.read(() => getActivity(id, token)));
  await tick(250);
  await tick(1000);
  expect(getActivity).toHaveBeenCalledTimes(2);
  const decision = fence.control(() => control.promise);
  await act(async () => pending.resolve({ kind: "snapshot", project_id, cursor, snapshot: study() }));
  await tick(1000);
  expect(hook.result.current.snapshot).toBe(initial);
  expect(getActivity).toHaveBeenCalledTimes(2);
  act(() => hook.result.current.setSnapshot(command));
  control.resolve(); await decision;
  await tick(250);
  expect(getActivity).toHaveBeenLastCalledWith(project_id, null);
  expect(hook.result.current.snapshot).toBe(command);
  expect(getSnapshot).not.toHaveBeenCalled();
});

it("starts fresh on resume and never lets a late former study overwrite the reopened study", async () => {
  const pending = deferred<ResearchActivity>(), reopened = study();
  const getActivity = vi.fn().mockReturnValueOnce(pending.promise)
    .mockResolvedValue({ kind: "snapshot", project_id, cursor, snapshot: reopened });
  const hook = setup(vi.fn(), study(), getActivity);
  await tick(250);
  hook.rerender({ scope: "study:1", suspended: true });
  await tick(1000);
  expect(getActivity).toHaveBeenCalledTimes(1);
  hook.rerender({ scope: "study:2", suspended: false });
  await tick(250);
  expect(getActivity).toHaveBeenLastCalledWith(project_id, null);
  await act(async () => pending.resolve({ kind: "snapshot", project_id, cursor, snapshot: running() }));
  expect(hook.result.current.snapshot).toBe(reopened);
});

it.each(["lost worker", "unknown job", "stale cursor", "wrong study"])("reconciles %s and retries from a fresh cursor", async reason => {
  const snapshot = running(), fallback = study(), recovered = study();
  const getSnapshot = vi.fn().mockResolvedValue(fallback);
  const getActivity = vi.fn().mockResolvedValueOnce({ kind: "snapshot", project_id, cursor, snapshot });
  if (reason === "lost worker") getActivity.mockRejectedValueOnce(new Error("worker closed"));
  else if (reason === "unknown job") getActivity.mockResolvedValueOnce({
    kind: "progress", project_id, cursor: "f".repeat(32), changes: [{ ...snapshot.jobs[0], id: "9".repeat(32) }],
  });
  else if (reason === "stale cursor") getActivity.mockResolvedValueOnce({ kind: "idle", project_id, cursor: "f".repeat(32) });
  else getActivity.mockResolvedValueOnce({ kind: "snapshot", project_id, cursor, snapshot: study("9".repeat(32)) });
  const hook = setup(getSnapshot, study(), getActivity);
  await tick(250);
  await tick(250);
  expect(hook.result.current.snapshot).toBe(fallback);
  await tick(9999);
  expect(getSnapshot).toHaveBeenCalledTimes(10);
  expect(getActivity).toHaveBeenCalledTimes(2);
  getActivity.mockResolvedValueOnce({ kind: "snapshot", project_id, cursor, snapshot: recovered });
  await tick(1);
  expect(getActivity).toHaveBeenLastCalledWith(project_id, null);
  expect(hook.result.current.snapshot).toBe(recovered);
});

it("keeps the snapshot cadence for queues too large for a checkpoint", async () => {
  const getActivity = vi.fn(async () => ({ kind: "snapshot" as const, project_id, cursor: null, snapshot: study() }));
  setup(vi.fn(), study(), getActivity);
  await tick(3000);
  expect(getActivity).toHaveBeenCalledTimes(3);
});

it("keeps a single request in flight and preserves a newer command snapshot", async () => {
  const pending = deferred<ResearchSnapshot>();
  const getSnapshot = vi.fn(() => pending.promise);
  const hook = setup(getSnapshot);
  await tick(5000);
  expect(getSnapshot).toHaveBeenCalledTimes(1);
  const newer = { ...study(), project: { ...study().project, title: "Newer command state" } };
  act(() => hook.result.current.setSnapshot(newer));
  await act(async () => pending.resolve(study()));
  expect(hook.result.current.snapshot).toBe(newer);
});

it("rejects an old response after reopening even the same project ID", async () => {
  const pending = deferred<ResearchSnapshot>();
  const hook = setup(() => pending.promise);
  await tick();
  hook.rerender({ scope: "study:2", suspended: false });
  const reopened = hook.result.current.snapshot;
  await act(async () => pending.resolve({ ...study(), results: [{ id: "old" } as ResearchResult] }));
  expect(hook.result.current.snapshot).toBe(reopened);
});

it("does not adopt another project's state or poll during document switching", async () => {
  const getSnapshot = vi.fn(async () => study("c".repeat(32)));
  const hook = setup(getSnapshot);
  const initial = hook.result.current.snapshot;
  await tick();
  expect(hook.result.current.snapshot).toBe(initial);
  hook.rerender({ scope: "study:1", suspended: true });
  await tick(3000);
  expect(getSnapshot).toHaveBeenCalledTimes(1);
});

it("reports refresh failure and recovers on the next successful poll", async () => {
  const failure = new Error("worker disconnected");
  const next = study();
  const getSnapshot = vi.fn().mockRejectedValueOnce(failure).mockResolvedValue(next);
  const hook = setup(getSnapshot);
  await tick();
  expect(hook.onError).toHaveBeenLastCalledWith(failure);
  await tick();
  expect(hook.result.current.snapshot).toBe(next);
  expect(hook.onError).toHaveBeenLastCalledWith(null);
});

function result(id: string): ResearchResult {
  return { id, source_id: "source", source_sha256: "b".repeat(64) } as ResearchResult;
}
function attributed(snapshot: ResearchSnapshot, ids: string[]): ResearchSnapshot {
  return { ...snapshot, agent_sessions: { sessions: [{ recent_result_ids: ids }] } as ResearchAgentSessionsSnapshot };
}

it("follows only new agent-owned results, including delayed publication attribution", () => {
  const tracker = new AgentResultTracker();
  const initial = { ...study(), results: [result("existing")] };
  expect(tracker.observe(initial, "study:1")).toBeNull();
  const human = { ...initial, results: [...initial.results, result("human")] };
  expect(tracker.observe(human, "study:1")).toBeNull();
  const produced = { ...human, results: [...human.results, result("agent")] };
  expect(tracker.observe(produced, "study:1")).toBeNull();
  const published = attributed(produced, ["agent"]);
  expect(tracker.observe(published, "study:1")?.id).toBe("agent");
  expect(tracker.observe(published, "study:1")).toBeNull();
  expect(tracker.observe(attributed(published, ["existing", "agent"]), "study:1")).toBeNull();
  expect(tracker.observe(published, "study:2")).toBeNull();
});

it("never navigates a result whose registered source identity does not match", () => {
  const tracker = new AgentResultTracker();
  tracker.observe(study(), "study:1");
  const next = attributed({ ...study(), results: [{ ...result("agent"), source_sha256: "changed" }] }, ["agent"]);
  expect(tracker.observe(next, "study:1")).toBeNull();
});
