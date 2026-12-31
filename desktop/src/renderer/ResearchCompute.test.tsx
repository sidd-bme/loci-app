// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ResearchBatchTask, ResearchDesktopApi } from "../shared/research-contracts";
import ComputeSettings from "./ComputeSettings";
import { notifyComputeTargetsChanged } from "./compute-target-events";
import { activeComputeRun, computeState, ResearchComputeControl, ResearchComputeJobs, useResearchCompute, type ComputeRun, type ResearchComputeController } from "./ResearchCompute";

afterEach(() => { cleanup(); vi.useRealTimers(); });
const source = { id: "a".repeat(32), sha256: "b".repeat(64), name: "Synthetic field", size_bytes: 1024, metadata: {} };
const tasks: ResearchBatchTask[] = [{ operation: "run_recipe", source: { id: source.id, sha256: source.sha256 },
  request: { source_id: source.id, selection: { x: 0, y: 0, width: 12, height: 12, c: 0, t: 0, z: 0, level: 0 }, recipe: {} } }];
const profile = { alias: "vanda", revision: 1, runtime_ready: true, readiness_checked_at: "2026-10-17T00:00:00Z",
  resources: { cpus: 2, memory_mb: 4096, wall_minutes: 30, gpus: 0 } };
const run = { alias: "vanda", request_key: "d".repeat(32), state: "submitted", remote_state: "queued", automatic: true,
  cancel_requested: false, updated_at: "2026-10-17T00:00:00Z", task_ids: ["1".repeat(32)], source_ids: [source.id], status_detail: null, attachment: null };
function api(execute: ResearchDesktopApi["execute"]): ResearchDesktopApi {
  return { execute, createStudy: vi.fn(), openStudy: vi.fn(), addSources: vi.fn(), getSnapshot: vi.fn(),
    cancelJob: vi.fn(), reviewResult: vi.fn(), exportResult: vi.fn() };
}
const base = { enabled: true, projectId: "e".repeat(32), scope: 0, suspended: false, onAttached: vi.fn().mockResolvedValue(undefined) };

it("keeps full redacted failure status collapsed until the native disclosure is opened", async () => {
  const fullStatus = "Job Id: 123.fixture\n    job_state = F\n    output = [redacted]\n" + "    scheduler diagnostic\n".repeat(150);
  const failed = { ...run, state: "failed", remote_state: "failed", status_detail: fullStatus };
  const execute = vi.fn(async (operation: string) => operation === "remote_profile_list" ? { profiles: [] } : { runs: [failed] });
  const bridge = api(execute);
  function Harness() {
    const compute = useResearchCompute({ ...base, api: bridge });
    return <ResearchComputeJobs compute={compute} onResult={vi.fn()} onError={vi.fn()} />;
  }
  render(<Harness />);
  expect(await screen.findByText("Failed", { exact: true })).toBeVisible();
  const summary = screen.getByText("Failure details", { exact: true });
  const details = summary.closest("details")!;
  const status = screen.getByLabelText("Full redacted failure status");
  expect(details).not.toHaveAttribute("open");
  expect(status).not.toBeVisible();
  expect(status.textContent).toBe(fullStatus);
  summary.focus();
  expect(summary).toHaveFocus();
  fireEvent.click(summary);
  expect(details).toHaveAttribute("open");
  expect(status).toBeVisible();
  expect(status.textContent).toBe(fullStatus);
  status.focus();
  expect(status).toHaveFocus();
  summary.focus();
  fireEvent.click(summary);
  expect(details).not.toHaveAttribute("open");
  expect(status).not.toBeVisible();
  expect(screen.getByText("Failed", { exact: true })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Cancel" })).not.toBeInTheDocument();
});

it("does not assume the scheduler rejected an automatic reservation after a lost reply", () => {
  const staged = { ...run, state: "staged", remote_state: "reserved", remote_job_id: null };
  expect(computeState(staged)).toBe("Checking submission");
  expect(computeState({ ...staged, remote_state: "unknown" })).toBe("Checking submission");
  expect(computeState({ ...staged, automatic: false })).toBe("Staged");
});

it("identifies a direct worker process separately from scheduler jobs", async () => {
  const execute = vi.fn(async (operation: string) => operation === "remote_profile_list" ? { profiles: [] }
    : { runs: [{ ...run, scheduler: "direct", remote_job_id: "12891" }] });
  const bridge = api(execute);
  function Harness() {
    const compute = useResearchCompute({ ...base, api: bridge });
    return <ResearchComputeJobs compute={compute} onResult={vi.fn()} onError={vi.fn()} />;
  }
  render(<Harness />);
  expect((await screen.findByText("12891")).parentElement).toHaveTextContent("Remote PID 12891");
  expect(screen.queryByText(/Scheduler job/)).toBeNull();
});

it("keeps active and preparing rows concise without failure disclosures", async () => {
  const execute = vi.fn(async (operation: string) => operation === "remote_profile_list" ? { profiles: [] } : { runs: [{ ...run, remote_job_id: "7268.fixture", status_detail: "scheduler diagnostic" }] });
  const bridge = api(execute);
  function Harness() {
    const compute = useResearchCompute({ ...base, api: bridge });
    return <ResearchComputeJobs compute={{ ...compute, preparation: { alias: "vanda", taskCount: 2, message: "Checking resources…" } }} onResult={vi.fn()} onError={vi.fn()} />;
  }
  render(<Harness />);
  expect(await screen.findByText("Submitted", { exact: true })).toBeVisible();
  expect(screen.getByText("Preparing remote run", { exact: true })).toBeVisible();
  expect(screen.getByText("7268.fixture")).toBeVisible();
  expect(screen.getByRole("status")).toHaveTextContent("Checking resources…");
  expect(screen.getByRole("button", { name: "Cancel" })).toBeEnabled();
  expect(screen.queryByText("Failure details", { exact: true })).not.toBeInTheDocument();
  expect(screen.queryByText("scheduler diagnostic")).not.toBeInTheDocument();
});

it("refreshes the open study after saved resources and readiness change without losing selections or runs", async () => {
  let saved = { ...profile, id: "c".repeat(32), revision: 8, scheduler: "pbspro", runtime_ready: false };
  const execute = vi.fn(async (operation: string) => {
    if (operation === "remote_profile_list") return { profiles: [profile] };
    if (operation === "remote_run_list") return { runs: [run] };
    if (operation === "remote_analysis_plan") return { plan: { plan_sha256: "f".repeat(64) } };
    return { run };
  });
  const computeTargets = vi.fn(async (operation: string, request: Record<string, unknown>) => {
    if (operation === "list") return { targets: [saved], study_profiles: [] };
    expect(request).toMatchObject({ id: saved.id, revision: saved.revision });
    if (operation === "resources") saved = { ...saved, revision: saved.revision + 1, resources: request.resources as typeof profile.resources };
    if (operation === "test") saved = { ...saved, revision: saved.revision + 1, runtime_ready: true, readiness_checked_at: "2026-10-19T01:00:00Z" };
    return { profile: saved };
  });
  const bridge = { ...api(execute), computeTargets };
  let compute!: ResearchComputeController;
  function Harness() {
    compute = useResearchCompute({ ...base, api: bridge });
    return <><ResearchComputeControl compute={compute} sources={[source]} learned busy={false} onSetup={vi.fn()} />
      <ComputeSettings api={bridge} /></>;
  }
  render(<Harness />);
  await screen.findByRole("option", { name: "vanda, 2 CPU" });
  expect(screen.getByLabelText("Run on")).toHaveDisplayValue("This computer");
  fireEvent.change(screen.getByLabelText("Run on"), { target: { value: "vanda" } });
  fireEvent.change(screen.getByLabelText("Remote model rights basis"), { target: { value: "written-commercial-clearance" } });
  fireEvent.click(screen.getByRole("button", { name: "Resources" }));
  fireEvent.change(screen.getByLabelText("Resource preset"), { target: { value: "gpu" } });
  fireEvent.click(screen.getByRole("button", { name: "Save resources" }));
  await screen.findByRole("option", { name: "vanda, 1 GPU" });
  expect(screen.getByText(/CUDA required/)).toBeVisible();
  expect(compute.alias).toBe("vanda");
  expect(compute.rights).toBe("written-commercial-clearance");
  expect(compute.runs).toEqual([run]);
  expect(compute.selected).toMatchObject({ revision: 9, runtime_ready: false });
  const learned: ResearchBatchTask[] = [{ ...tasks[0], operation: "cellpose_run" }];
  await act(async () => { await compute.target!.start(learned); });
  expect(computeTargets).toHaveBeenCalledWith("use", { id: saved.id, revision: 9 });
  expect(execute).toHaveBeenCalledWith("remote_analysis_start", expect.objectContaining({
    analysis: expect.objectContaining({ device: "cuda", rights_basis: "written-commercial-clearance", allow_cpu_fallback: false }),
  }));
  fireEvent.click(screen.getByRole("button", { name: "Check runtime" }));
  await waitFor(() => expect(compute.selected).toMatchObject({ revision: 10, runtime_ready: true, readiness_checked_at: "2026-10-19T01:00:00Z" }));
  await act(async () => { await compute.target!.start(learned); });
  expect(computeTargets).toHaveBeenCalledWith("use", { id: saved.id, revision: 10 });
  expect(compute.alias).toBe("vanda");
  expect(compute.rights).toBe("written-commercial-clearance");
  expect(compute.runs).toEqual([run]);
});

it("does not replace updated resources with an older in-flight target refresh", async () => {
  let finishOld!: (value: unknown) => void;
  const execute = vi.fn(async (operation: string) => operation === "remote_profile_list" ? { profiles: [] } : { runs: [] });
  const computeTargets = vi.fn().mockImplementationOnce(() => new Promise(resolve => { finishOld = resolve; }))
    .mockResolvedValue({ targets: [{ ...profile, id: "c".repeat(32), revision: 2, resources: { ...profile.resources, gpus: 1 } }] });
  const bridge = { ...api(execute), computeTargets };
  const { result } = renderHook(() => useResearchCompute({ ...base, api: bridge }));
  await waitFor(() => expect(finishOld).toBeTypeOf("function"));
  act(() => notifyComputeTargetsChanged());
  await waitFor(() => expect(result.current.profiles[0]?.revision).toBe(2));
  await act(async () => { finishOld({ targets: [{ ...profile, id: "c".repeat(32) }] }); });
  expect(result.current.profiles[0]).toMatchObject({ revision: 2, resources: { gpus: 1 } });
});

it("shows preparation while the start request is blocked, then shows the saved submitted run", async () => {
  let finishStart!: (value: unknown) => void;
  let submitted = false;
  const execute = vi.fn(async (operation: string) => {
    if (operation === "remote_profile_list") return { profiles: [profile] };
    if (operation === "remote_run_list") return { runs: submitted ? [run] : [] };
    if (operation === "remote_analysis_plan") return { plan: { plan_sha256: "f".repeat(64) } };
    if (operation === "remote_analysis_start") return new Promise(resolve => { finishStart = resolve; });
    throw new Error("Unexpected operation");
  });
  const bridge = api(execute);
  let compute!: ResearchComputeController;
  function Harness() {
    compute = useResearchCompute({ ...base, api: bridge });
    return <ResearchComputeJobs compute={compute} onResult={vi.fn()} onError={vi.fn()} />;
  }
  render(<Harness />);
  await waitFor(() => expect(compute.profiles).toHaveLength(1));
  act(() => compute.setAlias("vanda"));
  let pending!: Promise<void>;
  act(() => { pending = compute.target!.start(tasks); });
  await waitFor(() => expect(finishStart).toBeTypeOf("function"));
  expect(screen.getByRole("status")).toHaveTextContent("Preparing remote run");
  expect(screen.getByRole("status")).toHaveTextContent("Transferring input and requesting a job on vanda");
  expect(screen.queryByText(/Scheduler job/)).not.toBeInTheDocument();
  expect(screen.getByText("vanda, 1 analysis task")).toBeVisible();
  expect(screen.queryByText("Running")).not.toBeInTheDocument();
  // The worker is busy transferring; no extra status RPC is queued to poll it.
  expect(execute.mock.calls.filter(([operation]) => operation === "remote_run_list")).toHaveLength(1);
  await act(async () => { submitted = true; finishStart({ run }); await pending; });
  expect(screen.queryByText("Preparing remote run")).not.toBeInTheDocument();
  expect(screen.getByText("Submitted")).toBeVisible();
  expect(compute.runs).toEqual([run]);
});

it("binds an application target to the open study before planning and refuses a stale target", async () => {
  const order: string[] = [];
  const execute = vi.fn(async (operation: string) => {
    order.push(operation);
    if (operation === "remote_profile_list") return { profiles: [profile] };
    if (operation === "remote_run_list") return { runs: [] };
    if (operation === "remote_analysis_plan") return { plan: { plan_sha256: "f".repeat(64) } };
    return { run };
  });
  let stale = false;
  const computeTargets = vi.fn(async (operation: string) => {
    order.push(operation);
    if (operation === "list") return { targets: [{ ...profile, id: "c".repeat(32), revision: 8 }] };
    if (stale) throw new Error("Compute target changed; reload Settings before continuing");
    return { profile };
  });
  const bridge = { ...api(execute), computeTargets };
  const { result } = renderHook(() => useResearchCompute({ ...base, api: bridge }));
  await waitFor(() => expect(result.current.profiles).toHaveLength(1));
  act(() => result.current.setAlias("vanda"));
  order.length = 0;
  await act(async () => { await result.current.target!.start(tasks); });
  expect(order.indexOf("use")).toBeLessThan(order.indexOf("remote_analysis_plan"));
  expect(computeTargets).toHaveBeenCalledWith("use", { id: "c".repeat(32), revision: 8 });
  stale = true; execute.mockClear();
  await act(async () => { await expect(result.current.target!.start(tasks)).rejects.toThrow("Compute target changed"); });
  expect(execute).not.toHaveBeenCalledWith("remote_analysis_start", expect.anything());
  expect(execute).not.toHaveBeenCalledWith("remote_analysis_plan", expect.anything());
});

it("keeps setup reachable without a one-option target selector and hides unsupported setup", async () => {
  const execute = vi.fn(async (operation: string) => operation === "remote_profile_list" ? { profiles: [] } : { runs: [] });
  const bridge = api(execute);
  const setup = vi.fn();
  function Harness({ supported }: { supported: boolean }) {
    const compute = useResearchCompute({ ...base, api: bridge });
    return <ResearchComputeControl compute={compute} sources={[source]} learned={false} supported={supported} busy={false} onSetup={setup} />;
  }
  const { rerender } = render(<Harness supported />);
  await waitFor(() => expect(execute.mock.calls.some(([op]) => op === "remote_profile_list")).toBe(true));
  expect(screen.queryByLabelText("Run on")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Compute setup" }));
  expect(setup).toHaveBeenCalledOnce();
  rerender(<Harness supported={false} />);
  expect(screen.queryByRole("button", { name: "Compute setup" })).toBeNull();
});

it("starts only after the explicit run action and pins the full native task", async () => {
  const execute = vi.fn(async (operation: string) => {
    if (operation === "remote_profile_list") return { profiles: [profile] };
    if (operation === "remote_run_list") return { runs: [] };
    if (operation === "remote_analysis_plan") return { plan: { plan_sha256: "f".repeat(64) } };
    return { run };
  });
  const bridge = api(execute);
  const { result } = renderHook(() => useResearchCompute({ ...base, api: bridge }));
  await waitFor(() => expect(result.current.profiles).toHaveLength(1));
  act(() => result.current.setAlias("vanda"));
  render(<ResearchComputeControl compute={result.current} sources={[source]} learned={false} busy={false} onSetup={vi.fn()} />);
  expect(screen.getByText(/Run sends Synthetic field in full/)).toHaveTextContent("(1 KiB) to vanda. Loci analyzes the selected region, then retrieves and attaches");
  expect(execute).not.toHaveBeenCalledWith("remote_analysis_start", expect.anything());
  await act(async () => { await result.current.target!.start(tasks); });
  const call = execute.mock.calls.find(([operation]) => operation === "remote_analysis_start") as unknown as [string, Record<string, unknown>];
  expect(call[1]).toEqual({ analysis: { project_id: base.projectId, alias: "vanda", request_key: expect.stringMatching(/^[a-f0-9]{32}$/),
    tasks, device: "cpu", rights_basis: null, allow_cpu_fallback: false }, plan_sha256: "f".repeat(64),
    transfer_authorized: true, retrieval_authorized: true, attachment_authorized: true });
});

it("refuses classical work when a selected target changes to GPU resources and pins CUDA for learned work", async () => {
  let gpus = 0;
  const execute = vi.fn(async (operation: string) => {
    if (operation === "remote_profile_list") return { profiles: [] };
    if (operation === "remote_run_list") return { runs: [] };
    if (operation === "remote_analysis_plan") return { plan: { plan_sha256: "f".repeat(64) } };
    return { run };
  });
  const computeTargets = vi.fn(async (operation: string) => operation === "list"
    ? { targets: [{ ...profile, id: "c".repeat(32), revision: gpus + 1, resources: { ...profile.resources, gpus } }] }
    : { profile });
  const bridge = { ...api(execute), computeTargets };
  const { result } = renderHook(() => useResearchCompute({ ...base, api: bridge }));
  await waitFor(() => expect(result.current.profiles).toHaveLength(1));
  act(() => result.current.setAlias("vanda"));
  gpus = 1;
  await act(async () => { await result.current.refresh(); });
  render(<ResearchComputeControl compute={result.current} sources={[source]} learned={false} busy={false} onSetup={vi.fn()} />);
  expect(screen.getByRole("option", { name: "vanda, 1 GPU" })).toBeDisabled();
  execute.mockClear(); computeTargets.mockClear();
  await act(async () => { await expect(result.current.target!.start(tasks)).rejects.toThrow("Choose CPU resources for a classical analysis."); });
  expect(execute).not.toHaveBeenCalled();
  expect(computeTargets).not.toHaveBeenCalled();
  const learned: ResearchBatchTask[] = [{ ...tasks[0], operation: "cellpose_run" }];
  await act(async () => { await result.current.target!.start(learned); });
  expect(computeTargets).toHaveBeenCalledWith("use", { id: "c".repeat(32), revision: 2 });
  expect(execute).toHaveBeenCalledWith("remote_analysis_start", expect.objectContaining({
    analysis: expect.objectContaining({ tasks: learned, device: "cuda", allow_cpu_fallback: false, rights_basis: "noncommercial-research" }),
  }));
});

it("recovers saved jobs, distinguishes a lost connection and attaches once", async () => {
  vi.useFakeTimers();
  const advance = vi.fn().mockRejectedValueOnce(new Error("Connection unavailable"))
    .mockResolvedValueOnce({ run: { ...run, state: "finished" } })
    .mockResolvedValueOnce({ run: { ...run, state: "retrieved" } })
    .mockResolvedValue({ run: { ...run, state: "attached", attachment: { task_results: [{ local_result_id: "2".repeat(32) }] } } });
  const execute = vi.fn(async (operation: string) => {
    if (operation === "remote_profile_list") return { profiles: [profile] };
    if (operation === "remote_run_list") return { runs: [run] };
    if (operation === "remote_analysis_advance") return advance();
    throw new Error("Unexpected operation");
  });
  const onAttached = vi.fn().mockResolvedValue(undefined);
  const bridge = api(execute);
  const { result } = renderHook(() => useResearchCompute({ ...base, api: bridge, onAttached }));
  await act(async () => { await Promise.resolve(); });
  await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
  expect(result.current.errors[run.request_key]).toBe("Connection unavailable");
  expect(result.current.runs[0].state).toBe("submitted");
  await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
  expect(result.current.runs[0].state).toBe("finished");
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
  expect(result.current.runs[0].state).toBe("attached");
  expect(onAttached).toHaveBeenCalledOnce();
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
  expect(advance).toHaveBeenCalledTimes(4);
  expect(execute).not.toHaveBeenCalledWith("remote_analysis_start", expect.anything());
});

it("does not start a plan after its study has changed", async () => {
  let finish!: (value: unknown) => void;
  const execute = vi.fn(async (operation: string) => {
    if (operation === "remote_profile_list") return { profiles: [profile] };
    if (operation === "remote_run_list") return { runs: [] };
    if (operation === "remote_analysis_plan") return new Promise(resolve => { finish = resolve; });
    return {};
  });
  const bridge = api(execute);
  const { result, rerender } = renderHook(({ scope }) => useResearchCompute({ ...base, api: bridge, scope }), { initialProps: { scope: 0 } });
  await waitFor(() => expect(result.current.profiles).toHaveLength(1));
  act(() => result.current.setAlias("vanda"));
  let pending!: Promise<void>;
  act(() => { pending = result.current.target!.start(tasks); });
  const rejected = expect(pending).rejects.toThrow("study changed");
  await waitFor(() => expect(finish).toBeTypeOf("function"));
  rerender({ scope: 1 });
  await act(async () => { finish({ plan: { plan_sha256: "f".repeat(64) } }); await rejected; });
  expect(execute).not.toHaveBeenCalledWith("remote_analysis_start", expect.anything());
});

it("continues a saved cancellation through reconnection and stops only after confirmation", async () => {
  vi.useFakeTimers();
  const cancelling = { ...run, state: "cancel_requested", cancel_requested: true };
  const cancelled = { ...cancelling, state: "cancelled", remote_state: "failed" };
  expect(activeComputeRun(cancelling)).toBe(true);
  expect(computeState(cancelling)).toBe("Cancellation requested");
  expect(activeComputeRun({ ...cancelling, state: "failed" })).toBe(true);
  const advance = vi.fn().mockRejectedValueOnce(new Error("Connection unavailable"))
    .mockResolvedValue({ run: cancelled });
  const execute = vi.fn(async (operation: string) => {
    if (operation === "remote_profile_list") return { profiles: [profile] };
    if (operation === "remote_run_list") return { runs: [cancelling] };
    if (operation === "remote_analysis_advance") return advance();
    throw new Error("Unexpected operation");
  });
  const onAttached = vi.fn().mockResolvedValue(undefined);
  const bridge = api(execute);
  const { result } = renderHook(() => useResearchCompute({ ...base, api: bridge, onAttached }));
  await act(async () => { await Promise.resolve(); });
  await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
  expect(result.current.runs[0]).toEqual(cancelling);
  expect(result.current.errors[run.request_key]).toBe("Connection unavailable");
  await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
  expect(result.current.runs[0]).toEqual(cancelled);
  expect(computeState(result.current.runs[0])).toBe("Cancelled");
  expect(activeComputeRun(result.current.runs[0])).toBe(false);
  expect(result.current.errors[run.request_key]).toBeUndefined();
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
  expect(advance).toHaveBeenCalledTimes(2);
  expect(onAttached).not.toHaveBeenCalled();
  expect(execute).not.toHaveBeenCalledWith("remote_analysis_start", expect.anything());
});

const otherSource = { ...source, id: "c".repeat(32), sha256: "4".repeat(64), name: "Field B" };
const fieldTasks: ResearchBatchTask[] = [tasks[0], {
  ...tasks[0], source: { id: otherSource.id, sha256: otherSource.sha256 },
  request: { ...tasks[0].request, source_id: otherSource.id },
}];
const plan = { plan_sha256: "f".repeat(64) };
const fields = (id = "9".repeat(32), count = 2) => Array.from({ length: count }, (_, index) => ({
  ...run, state: "prepared", request_key: (index + 1).toString().repeat(32),
  batch: { id, index, count, source_name: `Image ${index + 1}.tif` },
  source_ids: [fieldTasks[index]?.source.id ?? (index + 1).toString().repeat(32)],
}));
const flush = async () => { await act(async () => { await Promise.resolve(); }); };
const tick = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };

it("discloses the sequential per-field resource request before authorizing one exact multi-source plan", async () => {
  const target = { ...profile, resources: { ...profile.resources, gpus: 1 } };
  const execute = vi.fn(async (operation: string, _request: Record<string, unknown>) => {
    if (operation === "remote_profile_list") return { profiles: [target] };
    if (operation === "remote_run_list") return { runs: [] };
    if (operation === "remote_analysis_plan") return { plan };
    return {};
  });
  const bridge = api(execute);
  const { result } = renderHook(() => useResearchCompute({ ...base, api: bridge }));
  await flush();
  act(() => result.current.setAlias(profile.alias));
  render(<ResearchComputeControl compute={result.current} sources={[source, otherSource]} learned busy={false} onSetup={vi.fn()} />);
  expect(screen.getByText(/Run sends 2 source files in full/)).toHaveTextContent("to vanda");
  expect(screen.getByText(/One scheduler job per field/).parentElement).toHaveTextContent("2 jobs run sequentially");
  expect(screen.getByText(/Each job requests 2 CPUs, 1 GPU/)).toHaveTextContent(/4 GiB host RAM, 30 min limit, CUDA required/);
  expect(execute).not.toHaveBeenCalledWith("remote_analysis_plan", expect.anything());
  const learned = fieldTasks.map(task => ({ ...task, operation: "cellpose_run" as const }));
  await act(async () => { await result.current.target!.start(learned); });
  const analysis = execute.mock.calls.find(([op]) => op === "remote_analysis_plan")![1];
  expect(analysis).toEqual({ project_id: base.projectId, alias: "vanda", request_key: expect.stringMatching(/^[a-f0-9]{32}$/),
    tasks: learned, fieldwise: true, device: "cuda", rights_basis: "noncommercial-research", allow_cpu_fallback: false });
  expect(execute.mock.calls.filter(([op]) => op === "remote_analysis_start")).toEqual([["remote_analysis_start",
    { analysis, ...plan, transfer_authorized: true, retrieval_authorized: true, attachment_authorized: true }]]);
});

it("keeps repeated-source and mixed-multiplicity tasks on the original single-run contract", async () => {
  const execute = vi.fn(async (operation: string, _request: Record<string, unknown>) => {
    if (operation === "remote_profile_list") return { profiles: [profile] };
    if (operation === "remote_run_list") return { runs: [] };
    return { plan };
  });
  const bridge = api(execute);
  const { result } = renderHook(() => useResearchCompute({ ...base, api: bridge }));
  await flush();
  act(() => result.current.setAlias(profile.alias));
  for (const inputs of [[...tasks, ...tasks], [...fieldTasks, ...tasks]]) {
    execute.mockClear();
    await act(async () => { await result.current.target!.start(inputs); });
    const analysis = execute.mock.calls.find(([op]) => op === "remote_analysis_plan")![1];
    expect(analysis).not.toHaveProperty("fieldwise");
    expect(analysis.tasks).toEqual(inputs);
    expect(execute).toHaveBeenCalledWith("remote_analysis_start", expect.objectContaining({ analysis }));
  }
});

it("loads on first activation, retries failed reads and preserves the selection only within this study", async () => {
  vi.useFakeTimers();
  const saved = fields();
  const load = vi.fn().mockRejectedValueOnce(new Error("Jobs offline")).mockResolvedValue({ runs: [...saved].reverse() });
  const profiles = vi.fn().mockRejectedValueOnce(new Error("Targets offline")).mockResolvedValue({ profiles: [profile] });
  const execute = vi.fn(async (operation: string) => {
    if (operation === "remote_profile_list") return profiles();
    if (operation === "remote_run_list") return load();
    return { run: { ...saved[0], state: "staged" } };
  });
  const bridge = api(execute);
  const { result, rerender } = renderHook(({ suspended, scope }) =>
    useResearchCompute({ ...base, api: bridge, suspended, scope }), { initialProps: { suspended: true, scope: 0 } });
  await flush();
  expect(execute).not.toHaveBeenCalled();
  rerender({ suspended: false, scope: 0 });
  await flush();
  expect(result.current.runError).toEqual("Jobs offline");
  await tick(1500);
  expect(result.current.connectionError).toBeNull();
  expect(result.current.runs.find(item => item.batch?.index === 0)?.state).toBe("staged");
  expect(result.current.profiles).toEqual([profile]);
  act(() => result.current.setAlias(profile.alias));
  rerender({ suspended: true, scope: 0 });
  execute.mockClear();
  await tick(60_000);
  expect(execute).not.toHaveBeenCalled();
  rerender({ suspended: false, scope: 0 });
  await flush();
  expect(result.current.target?.alias).toBe("vanda");
  expect(load).toHaveBeenCalledTimes(3);
  rerender({ suspended: false, scope: 1 });
  await flush();
  expect(result.current.alias).toBe("");
  expect(result.current.target).toBeUndefined();
});

it("reopens an unordered batch, reconciles cancellation, then advances just one eligible field per poll", async () => {
  vi.useFakeTimers();
  const [first, second, third, fourth] = fields(undefined, 4);
  const cancelling = { ...first, state: "cancel_requested", cancel_requested: true };
  const advance = vi.fn().mockResolvedValueOnce({ run: cancelling })
    .mockResolvedValueOnce({ run: { ...cancelling, state: "cancelled" } })
    .mockResolvedValueOnce({ run: { ...second, state: "failed" } })
    .mockResolvedValueOnce({ run: { ...fourth, state: "attached" } });
  const execute = vi.fn(async (operation: string, request: Record<string, unknown>) => {
    if (operation === "remote_profile_list") return { profiles: [profile] };
    if (operation === "remote_run_list") return { runs: [fourth, { ...third, state: "attached" }, second, cancelling] };
    if (operation === "remote_analysis_advance") return advance(request.request_key);
    throw new Error("Unexpected operation");
  });
  const bridge = api(execute);
  const onAttached = vi.fn().mockResolvedValue(undefined);
  renderHook(() => useResearchCompute({ ...base, api: bridge, onAttached }));
  await flush();
  for (const [i, item] of [first, first, second, fourth].entries()) {
    await tick(i === 0 ? 1500 : 10_000);
    expect(advance).toHaveBeenCalledTimes(i + 1);
    expect(advance).toHaveBeenLastCalledWith(item.request_key);
  }
  await tick(60_000);
  expect(advance).toHaveBeenCalledTimes(4);
  expect(onAttached).toHaveBeenCalledOnce();
  expect(execute).not.toHaveBeenCalledWith("remote_analysis_start", expect.anything());
});

it("shows ordered field outcomes, retries the disconnected field and cancels only the chosen waiting field", async () => {
  vi.useFakeTimers();
  const [first, second, third, fourth] = fields(undefined, 4);
  const saved = [fourth, { ...first, state: "failed", status_detail: "Queue rejected" }, third,
    { ...second, state: "attached", attachment: { task_results: [{ local_result_id: "saved-result", local_revision_hash: "d".repeat(64) }] } }];
  const advance = vi.fn().mockRejectedValueOnce(new Error("Offline"))
    .mockResolvedValueOnce({ run: { ...third, state: "running" } });
  const execute = vi.fn(async (operation: string, request: Record<string, unknown>) => {
    if (operation === "remote_profile_list") return { profiles: [profile] };
    if (operation === "remote_run_list") return { runs: saved };
    if (operation === "remote_analysis_advance") return advance(request.request_key);
    if (operation === "remote_analysis_cancel") return { run: { ...fourth, state: "cancelled", cancel_requested: true } };
    throw new Error("Unexpected operation");
  });
  const bridge = api(execute);
  const onResult = vi.fn().mockResolvedValue(undefined);
  const onError = vi.fn();
  function Harness() {
    const compute = useResearchCompute({ ...base, api: bridge });
    return <ResearchComputeJobs compute={compute} onResult={onResult} onError={onError} />;
  }
  render(<Harness />);
  await flush();
  expect(screen.getAllByText(/^Field \d of 4/).map(item => item.textContent)).toEqual(
    [1, 2, 3, 4].map(i => `Field ${i} of 4, Image ${i}.tif`));
  expect(screen.getByText("Waiting for earlier fields")).toBeVisible();
  expect(screen.getByText("2 of 4 finished")).toBeVisible();
  expect(screen.getByText("Failure details")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: /View result for field 2/ }));
  expect(onResult).toHaveBeenCalledWith({ local_result_id: "saved-result", local_revision_hash: "d".repeat(64) }, second.source_ids);
  await tick(1500);
  expect(screen.getByText(/Offline/)).toHaveTextContent("retry automatically");
  fireEvent.click(screen.getByRole("button", { name: "Retry now" }));
  await flush();
  expect(screen.getByText("Running")).toBeVisible();
  expect(advance.mock.calls).toEqual([[third.request_key], [third.request_key]]);
  fireEvent.click(screen.getByRole("button", { name: /Cancel field 4/ }));
  await flush();
  expect(execute).toHaveBeenCalledWith("remote_analysis_cancel", {
    project_id: base.projectId, alias: profile.alias, request_key: fourth.request_key });
  expect(screen.getByText("3 of 4 finished")).toBeVisible();
  expect(screen.getByText("1 completed, 1 failed, 1 cancelled")).toBeVisible();
  expect(screen.queryByRole("button", { name: /Cancel field 4/ })).not.toBeInTheDocument();
  expect(onError).not.toHaveBeenCalled();
});

it("coalesces double clicks, ignores a late initial list and refreshes a pending batch instead of resubmitting", async () => {
  let finishList!: (value: unknown) => void;
  let finishStart!: () => void;
  let saved: ReturnType<typeof fields> = [];
  const initial = new Promise(resolve => { finishList = resolve; });
  const blocked = new Promise<void>(resolve => { finishStart = resolve; });
  const load = vi.fn().mockReturnValueOnce(initial).mockImplementation(() => ({ runs: saved }));
  const execute = vi.fn(async (operation: string, request: Record<string, unknown>) => {
    if (operation === "remote_profile_list") return { profiles: [profile] };
    if (operation === "remote_run_list") return load();
    if (operation === "remote_analysis_plan") return { plan };
    if (operation === "remote_analysis_start") {
      await blocked;
      saved = fields((request.analysis as { request_key: string }).request_key);
      return { runs: saved };
    }
    throw new Error("Unexpected operation");
  });
  const bridge = api(execute);
  const { result } = renderHook(() => useResearchCompute({ ...base, api: bridge }));
  await flush();
  act(() => result.current.setAlias(profile.alias));
  const callerTasks = structuredClone(fieldTasks);
  let first!: Promise<void>, second!: Promise<void>;
  await act(async () => {
    first = result.current.target!.start(callerTasks);
    second = result.current.target!.start(callerTasks);
    callerTasks[0].source.sha256 = "0".repeat(64);
    await expect(result.current.target!.start(callerTasks)).rejects.toThrow("already starting");
  });
  expect(result.current.starting).toBe(true);
  expect(load).toHaveBeenCalledOnce();
  await act(async () => { finishStart(); await Promise.all([first, second]); });
  expect(result.current.runs).toEqual(saved);
  await act(async () => { finishList({ runs: [] }); });
  expect(result.current.runs).toEqual(saved);
  await act(async () => { await result.current.target!.start(fieldTasks); });
  expect(load).toHaveBeenCalledTimes(3);
  expect(execute.mock.calls.filter(([op]) => op === "remote_analysis_plan")).toHaveLength(1);
  const starts = execute.mock.calls.filter(([op]) => op === "remote_analysis_start");
  expect(starts).toHaveLength(1);
  expect(starts[0][1].analysis).toMatchObject({ tasks: fieldTasks, fieldwise: true });
});

it("reconciles a lost start response by batch ID even when no child has the parent request key", async () => {
  vi.useFakeTimers();
  let saved: ReturnType<typeof fields> = [];
  const load = vi.fn().mockResolvedValueOnce({ runs: [] }).mockRejectedValueOnce(new Error("Offline"))
    .mockRejectedValueOnce(new Error("Still offline")).mockImplementation(() => ({ runs: saved }));
  const execute = vi.fn(async (operation: string, request: Record<string, unknown>) => {
    if (operation === "remote_profile_list") return { profiles: [profile] };
    if (operation === "remote_run_list") return load();
    if (operation === "remote_analysis_plan") return { plan };
    if (operation === "remote_analysis_start") {
      saved = fields((request.analysis as { request_key: string }).request_key);
      throw new Error("Acknowledgement lost");
    }
    if (operation === "remote_analysis_advance") return { run: { ...saved[0], state: "staged" } };
    throw new Error("Unexpected operation");
  });
  const bridge = api(execute);
  const { result } = renderHook(() => useResearchCompute({ ...base, api: bridge }));
  await flush();
  act(() => result.current.setAlias(profile.alias));
  await act(async () => { await expect(result.current.target!.start(fieldTasks)).rejects.toThrow("Acknowledgement lost"); });
  expect(result.current.starting).toBe(false);
  expect(result.current.unconfirmed).toBe(profile.alias);
  expect(result.current.runError).toBe("Offline");
  await act(async () => { await expect(result.current.target!.start(fieldTasks)).rejects.toThrow("Check saved jobs"); });
  expect(result.current.runError).toBe("Still offline");
  await act(async () => { await result.current.target!.start(fieldTasks); });
  expect(result.current.runs).toEqual(saved);
  expect(result.current.unconfirmed).toBeNull();
  expect(result.current.connectionError).toBeNull();
  await tick(1500);
  expect(execute).toHaveBeenCalledWith("remote_analysis_advance", {
    project_id: base.projectId, alias: profile.alias, request_key: saved[0].request_key });
  expect(execute.mock.calls.filter(([op]) => op === "remote_analysis_start")).toHaveLength(1);
});

it("retries only the identical unconfirmed request after a fresh list, including across transient suspension", async () => {
  const other = { ...profile, alias: "unrelated" };
  const start = vi.fn().mockRejectedValueOnce(new Error("Connection lost")).mockResolvedValue({});
  const makePlan = vi.fn().mockResolvedValue({ plan });
  const execute = vi.fn(async (operation: string, request: Record<string, unknown>) => {
    if (operation === "remote_profile_list") return { profiles: [profile, other] };
    if (operation === "remote_run_list") return { runs: [] };
    if (operation === "remote_analysis_plan") return makePlan();
    if (operation === "remote_analysis_start") return start(request);
    throw new Error("Unexpected operation");
  });
  const bridge = api(execute);
  const { result, rerender } = renderHook(({ suspended }) => useResearchCompute({ ...base, api: bridge, suspended }),
    { initialProps: { suspended: false } });
  await flush();
  act(() => result.current.setAlias(profile.alias));
  await act(async () => { await expect(result.current.target!.start(fieldTasks)).rejects.toThrow("Connection lost"); });
  rerender({ suspended: true });
  rerender({ suspended: false });
  await flush();
  expect(result.current.unconfirmed).toBe(profile.alias);
  await act(async () => { await expect(result.current.target!.start([...fieldTasks].reverse())).rejects.toThrow("different data"); });
  act(() => result.current.setAlias(other.alias));
  await act(async () => { await expect(result.current.target!.start(fieldTasks)).rejects.toThrow("different target"); });
  expect(makePlan).toHaveBeenCalledOnce();
  act(() => result.current.setAlias(profile.alias));
  makePlan.mockResolvedValueOnce({ plan: { plan_sha256: "e".repeat(64) } });
  await act(async () => { await expect(result.current.target!.start(fieldTasks)).rejects.toThrow("plan changed"); });
  expect(start).toHaveBeenCalledOnce();
  execute.mockClear();
  await act(async () => { await result.current.target!.start(structuredClone(fieldTasks)); });
  expect(execute.mock.calls.map(([op]) => op)).toEqual(["remote_run_list", "remote_analysis_plan", "remote_analysis_start", "remote_run_list"]);
  expect(start).toHaveBeenCalledTimes(2);
  expect(start.mock.calls[1][0]).toEqual(start.mock.calls[0][0]);
});

it("does not change the chosen application target to a same-alias study profile after a transient suspension", async () => {
  let available = true;
  const execute = vi.fn(async (operation: string) =>
    operation === "remote_profile_list" ? { profiles: [profile] } : { runs: [] });
  const bridge = { ...api(execute), computeTargets: vi.fn(async () =>
    ({ targets: available ? [{ ...profile, id: "a".repeat(32) }] : [] })) };
  const { result, rerender } = renderHook(({ suspended }) => useResearchCompute({ ...base, api: bridge, suspended }),
    { initialProps: { suspended: false } });
  await flush();
  act(() => result.current.setAlias(profile.alias));
  rerender({ suspended: true });
  available = false;
  rerender({ suspended: false });
  await flush();
  expect(result.current.alias).toBe(profile.alias);
  expect(result.current.selected).toBeUndefined();
  await expect(result.current.target!.start(tasks)).rejects.toThrow("Choose a saved compute target");
  expect(execute).not.toHaveBeenCalledWith("remote_analysis_plan", expect.anything());
});

it("refuses a plan whose per-job resources changed before start", async () => {
  const execute = vi.fn(async (operation: string) => {
    if (operation === "remote_profile_list") return { profiles: [profile] };
    if (operation === "remote_run_list") return { runs: [] };
    return { plan: { ...plan, resources: { ...profile.resources, memory_mb: 8192 } } };
  });
  const bridge = api(execute);
  const { result } = renderHook(() => useResearchCompute({ ...base, api: bridge }));
  await flush();
  act(() => result.current.setAlias(profile.alias));
  await act(async () => { await expect(result.current.target!.start(fieldTasks)).rejects.toThrow("compute target changed"); });
  expect(execute).not.toHaveBeenCalledWith("remote_analysis_start", expect.anything());
  expect(result.current.starting).toBe(false);
  expect(result.current.unconfirmed).toBeNull();
});

it("preserves an unconfirmed start on failed checks and adopts any saved job before dismissing", async () => {
  let saved: typeof run[] = [];
  let offline = false;
  const execute = vi.fn(async (operation: string, request: Record<string, unknown>) => {
    if (operation === "remote_profile_list") return { profiles: [profile] };
    if (operation === "remote_run_list") {
      if (offline) throw new Error("Worker offline");
      return { runs: saved };
    }
    if (operation === "remote_analysis_plan") return { plan };
    if (operation === "remote_analysis_start") {
      saved = [{ ...run, request_key: (request.analysis as { request_key: string }).request_key }];
      offline = true;
      throw new Error("Acknowledgement lost");
    }
    throw new Error("Unexpected operation");
  });
  const bridge = api(execute);
  let compute!: ResearchComputeController;
  function Harness() {
    compute = useResearchCompute({ ...base, api: bridge });
    return <ResearchComputeJobs compute={compute} onResult={vi.fn()} onError={vi.fn()} />;
  }
  render(<Harness />);
  await flush();
  act(() => compute.setAlias(profile.alias));
  await act(async () => { await expect(compute.target!.start(tasks)).rejects.toThrow("Acknowledgement lost"); });
  const dismiss = screen.getByRole("button", { name: "Dismiss if unsaved" });
  fireEvent.click(dismiss);
  await flush();
  expect(screen.getByText(/Start on vanda is unconfirmed/)).toBeVisible();
  expect(screen.getByText(/Worker offline/)).toBeVisible();
  offline = false;
  fireEvent.click(dismiss);
  await flush();
  expect(screen.queryByText(/unconfirmed/)).not.toBeInTheDocument();
  expect(screen.getByText("Submitted")).toBeVisible();
  await act(async () => { await compute.target!.start(tasks); });
  expect(execute.mock.calls.filter(([op]) => op === "remote_analysis_start")).toHaveLength(1);
});

it("refreshes newly attached results across suspension and retries a failed snapshot without re-advancing", async () => {
  vi.useFakeTimers();
  let finish!: (response: unknown) => void;
  let saved = run;
  const execute = vi.fn(async (operation: string) => {
    if (operation === "remote_profile_list") return { profiles: [profile] };
    if (operation === "remote_run_list") return { runs: [saved] };
    if (operation === "remote_analysis_advance") return new Promise(resolve => { finish = resolve; });
    throw new Error("Unexpected operation");
  });
  const onAttached = vi.fn().mockRejectedValueOnce(new Error("Snapshot unavailable")).mockResolvedValue(undefined);
  const bridge = api(execute);
  const { result, rerender } = renderHook(({ suspended }) =>
    useResearchCompute({ ...base, api: bridge, suspended, onAttached }), { initialProps: { suspended: false } });
  await flush();
  await tick(1500);
  rerender({ suspended: true });
  saved = { ...run, state: "attached" };
  await act(async () => { finish({ run: saved }); });
  expect(onAttached).not.toHaveBeenCalled();
  rerender({ suspended: false });
  await flush();
  expect(result.current.runs).toEqual([saved]);
  expect(result.current.runError).toBe("Snapshot unavailable");
  await tick(1500);
  expect(result.current.runError).toBeNull();
  expect(onAttached).toHaveBeenCalledTimes(2);
  expect(execute.mock.calls.filter(([op]) => op === "remote_analysis_advance")).toHaveLength(1);
});

it("waits for acknowledged rows to become visible and advances one field in each independent batch", async () => {
  vi.useFakeTimers();
  const other = fields("7".repeat(32)).map((item, i) => ({ ...item, request_key: (i + 5).toString().repeat(32) }));
  let saved: ReturnType<typeof fields> = [];
  let visible = false;
  const execute = vi.fn(async (operation: string, request: Record<string, unknown>) => {
    if (operation === "remote_profile_list") return { profiles: [profile] };
    if (operation === "remote_run_list") return { runs: visible ? [...other, ...saved].reverse() : other };
    if (operation === "remote_analysis_plan") return { plan };
    if (operation === "remote_analysis_start") {
      saved = fields((request.analysis as { request_key: string }).request_key);
      return { runs: saved };
    }
    if (operation === "remote_analysis_advance")
      return { run: [...other, ...saved].find(item => item.request_key === request.request_key) };
    throw new Error("Unexpected operation");
  });
  const bridge = api(execute);
  const { result } = renderHook(() => useResearchCompute({ ...base, api: bridge }));
  await flush();
  act(() => result.current.setAlias(profile.alias));
  await act(async () => { await result.current.target!.start(fieldTasks); });
  expect(result.current.runError).toContain("Waiting for an accepted job");
  await act(async () => { await expect(result.current.target!.start(fieldTasks)).rejects.toThrow("pending analysis"); });
  visible = true;
  await tick(1500);
  expect(result.current.runError).toBeNull();
  const advanced = execute.mock.calls.filter(([op]) => op === "remote_analysis_advance").map(([, request]) => request.request_key);
  expect(advanced.sort()).toEqual([saved[0].request_key, other[0].request_key]);
  expect(execute.mock.calls.filter(([op]) => op === "remote_analysis_start")).toHaveLength(1);
});

const profileSha = "6".repeat(64);
function boundFields(key = "9".repeat(32)): ComputeRun[] {
  return fields(key).map((field, index) => ({
    ...field, project_id: base.projectId, profile_sha256: profileSha,
    request_key: index ? field.request_key : key, request_sha256: String(index + 1).repeat(64),
    revision: 1, remote_job_id: null, remote_state: "reserved",
  }));
}
function attachedField(field: ComputeRun): ComputeRun {
  return { ...field, revision: 8, state: "attached", remote_state: "finished", remote_job_id: "11.fixture",
    attachment: { request_key: field.request_key, request_sha256: field.request_sha256,
      task_results: [{ local_result_id: "7".repeat(32) }] } };
}

it("keeps the verified plate and reservation through partial, mixed and stale lists", async () => {
  vi.useFakeTimers();
  let saved: ComputeRun[] = [];
  const execute = vi.fn(async (op: string, request: Record<string, unknown>) => {
    if (op === "remote_profile_list") return { profiles: [profile] };
    if (op === "remote_run_list") return { runs: saved };
    if (op === "remote_analysis_plan") return { plan: { ...plan, request_key: request.request_key, profile_sha256: profileSha } };
    if (op === "remote_analysis_start") {
      const [a, b] = boundFields((request.analysis as { request_key: string }).request_key);
      saved = [attachedField(a), b];
      return { run: a };
    }
    if (op === "remote_analysis_advance") return { run: saved[1] };
    throw new Error("Unexpected operation");
  });
  const bridge = api(execute);
  const onAttached = vi.fn().mockResolvedValue(undefined);
  const { result } = renderHook(() => useResearchCompute({ ...base, api: bridge, onAttached }));
  await flush();
  act(() => result.current.setAlias(profile.alias));
  await act(async () => { await result.current.target!.start(fieldTasks); });
  const [a, b] = saved;
  expect(onAttached).toHaveBeenCalledOnce();
  for (const incomplete of [
    [a], [a, a], [a, { ...b, batch: { ...b.batch!, index: 0 } }], [a, { ...b, batch: undefined }],
    [a, { ...b, alias: "another" }], [a, { ...b, profile_sha256: "0".repeat(64) }],
    [a, { ...b, project_id: "0".repeat(32) }], [a, { ...b, request_sha256: "0".repeat(64) }],
    [a, { ...b, remote_job_id: "wrong.fixture" }], [a, { ...b, state: "failed" }],
    [{ ...a, attachment: { ...a.attachment!, task_results: [{ local_result_id: "8".repeat(32) }] } }, b],
    [{ ...a, revision: 7 }, b], [{ ...a, attachment: { ...a.attachment!, task_results: [] } }, b],
  ]) {
    saved = incomplete;
    await act(async () => { await result.current.refreshRuns(); });
    expect(result.current.runError).toMatch(/incomplete or out of date/);
    expect(result.current.runs).toEqual([a, b]);
  }
  saved = [a];
  await tick(1500);
  await act(async () => { await expect(result.current.target!.start(fieldTasks)).rejects.toThrow("Check saved jobs"); });
  expect(execute).not.toHaveBeenCalledWith("remote_analysis_advance", expect.anything());
  saved = [a, b];
  await act(async () => { await result.current.target!.start(fieldTasks); });
  expect(result.current.runError).toBeNull();
  await tick(3000);
  expect(execute).toHaveBeenLastCalledWith("remote_analysis_advance", expect.objectContaining({ request_key: b.request_key }));
  expect(execute.mock.calls.filter(([op]) => op === "remote_analysis_start")).toHaveLength(1);
  expect(onAttached).toHaveBeenCalledOnce();
});

it("reserves the acknowledged plate even when the first reads fail or omit fields", async () => {
  const load = vi.fn().mockResolvedValueOnce({ runs: [] }).mockRejectedValueOnce(new Error("Worker disconnected"))
    .mockResolvedValueOnce({ runs: [] });
  const execute = vi.fn(async (op: string, request: Record<string, unknown>) => {
    if (op === "remote_profile_list") return { profiles: [profile] };
    if (op === "remote_run_list") return load();
    if (op === "remote_analysis_plan") return { plan: { ...plan, request_key: request.request_key } };
    if (op === "remote_analysis_start") {
      const [a, b] = boundFields((request.analysis as { request_key: string }).request_key);
      load.mockResolvedValueOnce({ runs: [attachedField(a)] }).mockResolvedValue({ runs: [attachedField(a), b] });
      return { run: a };
    }
    throw new Error("Unexpected operation");
  });
  const bridge = api(execute);
  const { result } = renderHook(() => useResearchCompute({ ...base, api: bridge }));
  await flush();
  act(() => result.current.setAlias(profile.alias));
  await act(async () => { await result.current.target!.start(fieldTasks); });
  expect(result.current.unconfirmed).toBeNull();
  expect(result.current.runError).toBe("Worker disconnected");
  await act(async () => { await expect(result.current.target!.start(fieldTasks)).rejects.toThrow("pending analysis"); });
  await act(async () => { await expect(result.current.target!.start(fieldTasks)).rejects.toThrow("Check saved jobs"); });
  expect(result.current.runs).toHaveLength(0);
  await act(async () => { await result.current.target!.start(fieldTasks); });
  expect(result.current.runs.map(item => item.state)).toEqual(["attached", "prepared"]);
  expect(execute.mock.calls.filter(([op]) => op === "remote_analysis_start")).toHaveLength(1);
});

it("rejects a start acknowledgement for a different key and retains the original for reconciliation", async () => {
  let saved: ComputeRun[] = [];
  const execute = vi.fn(async (op: string, request: Record<string, unknown>) => {
    if (op === "remote_profile_list") return { profiles: [profile] };
    if (op === "remote_run_list") return { runs: [] };
    if (op === "remote_analysis_plan") return { plan: { ...plan, request_key: request.request_key } };
    if (op === "remote_analysis_start") {
      saved = boundFields((request.analysis as { request_key: string }).request_key);
      return { run: saved[1] };
    }
    throw new Error("Unexpected operation");
  });
  const bridge = api(execute);
  const { result } = renderHook(() => useResearchCompute({ ...base, api: bridge }));
  await flush();
  act(() => result.current.setAlias(profile.alias));
  await act(async () => { await expect(result.current.target!.start(fieldTasks)).rejects.toThrow("incomplete or out of date"); });
  expect(result.current.unconfirmed).toBe(profile.alias);
  const original = saved[0].request_key;
  await act(async () => { await expect(result.current.target!.start(fieldTasks)).rejects.toThrow("incomplete or out of date"); });
  expect(saved[0].request_key).toBe(original);
});

it("does not overwrite a newer cancellation with an older reply to an in-flight step", async () => {
  const [a, b] = boundFields();
  const submitted = { ...a, remote_job_id: "11.fixture", state: "submitted", revision: 3 };
  const cancellation = { ...submitted, cancel_requested: true, state: "cancel_requested", revision: 5 };
  let current = submitted;
  let finish!: (response: unknown) => void;
  const execute = vi.fn(async (op: string) => {
    if (op === "remote_profile_list") return { profiles: [profile] };
    if (op === "remote_run_list") return { runs: [current, b] };
    if (op === "remote_analysis_advance") return new Promise(resolve => { finish = resolve; });
    throw new Error("Unexpected operation");
  });
  const bridge = api(execute);
  const { result } = renderHook(() => useResearchCompute({ ...base, api: bridge }));
  await flush();
  let pending!: Promise<boolean>;
  await act(async () => { pending = result.current.advance(submitted); });
  current = cancellation;
  await act(async () => { await result.current.refreshRuns(); });
  await act(async () => {
    finish({ run: { ...submitted, revision: 4, state: "running" } });
    await expect(pending).resolves.toBe(false);
  });
  expect(result.current.runs[0]).toEqual(cancellation);
  expect(computeState(result.current.runs[0])).toBe("Cancellation requested");
});

function renderRemoteJobs(execute: ResearchDesktopApi["execute"]) {
  const bridge = api(execute);
  const onError = vi.fn();
  function Harness() {
    const compute = useResearchCompute({ ...base, api: bridge });
    return <ResearchComputeJobs compute={compute} onResult={vi.fn()} onError={onError} />;
  }
  render(<Harness />);
  return onError;
}

it("holds a staged field after a lost cancellation until the worker confirms the intent", async () => {
  vi.useFakeTimers();
  const [a, b] = boundFields();
  const staged = { ...a, revision: 2, state: "staged" };
  const cancel = vi.fn().mockRejectedValueOnce(new Error("Worker disconnected"))
    .mockResolvedValueOnce({ run: { ...staged, revision: 3, state: "cancelled", cancel_requested: true } });
  const execute = vi.fn(async (op: string) => {
    if (op === "remote_profile_list") return { profiles: [profile] };
    if (op === "remote_run_list") return { runs: [staged, b] };
    if (op === "remote_analysis_cancel") return cancel();
    if (op === "remote_analysis_advance") return { run: b };
    throw new Error("Unexpected operation");
  });
  const onError = renderRemoteJobs(execute);
  await flush();
  fireEvent.click(screen.getByRole("button", { name: /Cancel field 1/ }));
  await flush();
  expect(onError).toHaveBeenCalledWith("Worker disconnected");
  expect(screen.getByText("Cancellation unconfirmed")).toBeVisible();
  await tick(11_500);
  expect(execute).not.toHaveBeenCalledWith("remote_analysis_advance", expect.anything());
  fireEvent.click(screen.getByRole("button", { name: /Retry cancellation for field 1/ }));
  await flush();
  expect(screen.getByText("Cancelled")).toBeVisible();
  expect(cancel).toHaveBeenCalledTimes(2);
  await tick(10_000);
  expect(execute).toHaveBeenLastCalledWith("remote_analysis_advance", expect.objectContaining({ request_key: b.request_key }));
});

it("keeps an ambiguous submission visibly pending cancellation, backs off and checks only that field", async () => {
  vi.useFakeTimers();
  const [a, b] = boundFields();
  let current = { ...a, revision: 2, state: "staged" };
  const advance = vi.fn().mockRejectedValueOnce(new Error("No reply"))
    .mockImplementation(() => ({ run: current }));
  const execute = vi.fn(async (op: string, request: Record<string, unknown>) => {
    if (op === "remote_profile_list") return { profiles: [profile] };
    if (op === "remote_run_list") return { runs: [current, b] };
    if (op === "remote_analysis_cancel") {
      current = { ...current, revision: 3, state: "cancel_requested", remote_state: "unknown", cancel_requested: true };
      throw new Error("Lost cancellation response");
    }
    if (op === "remote_analysis_advance") return advance(request.request_key);
    throw new Error("Unexpected operation");
  });
  const onError = renderRemoteJobs(execute);
  await flush();
  fireEvent.click(screen.getByRole("button", { name: /Cancel field 1/ }));
  await flush();
  expect(onError).not.toHaveBeenCalled();
  expect(screen.getByText(/Waiting for the scheduler to identify the original job/)).toBeVisible();
  expect(screen.getByText("Waiting for earlier fields")).toBeVisible();
  expect(screen.queryByRole("button", { name: /Cancel field 1/ })).not.toBeInTheDocument();
  await tick(1500);
  expect(screen.getByText("Cancellation requested")).toBeVisible();
  expect(screen.getByText(/No reply/)).toBeVisible();
  await tick(3000);
  expect(screen.getByText("Cancellation requested")).toBeVisible();
  await tick(5999);
  expect(advance).toHaveBeenCalledTimes(2);
  fireEvent.click(screen.getByRole("button", { name: "Check status" }));
  await flush();
  expect(advance.mock.calls).toEqual([[a.request_key], [a.request_key], [a.request_key]]);
  expect(execute).not.toHaveBeenCalledWith("remote_analysis_start", expect.anything());
});

it("offers a status check for a live unknown job and leaves imported history disconnected", async () => {
  vi.useFakeTimers();
  const unknown = { ...run, state: "unknown", remote_state: "unknown", remote_job_id: "14.fixture" };
  const historical = { ...run, request_key: "8".repeat(32), state: "interrupted", remote_state: "not-connected-after-interchange",
    automatic: false, cancel_requested: true, project_id: "2".repeat(32) };
  const execute = vi.fn(async (op: string) => {
    if (op === "remote_profile_list") return { profiles: [profile] };
    if (op === "remote_run_list") return { runs: [historical, unknown] };
    if (op === "remote_analysis_advance") return { run: { ...unknown, state: "running", remote_state: "running" } };
    throw new Error("Unexpected operation");
  });
  renderRemoteJobs(execute);
  await flush();
  expect(screen.getByText("Imported history")).toBeVisible();
  expect(screen.getByText("Status unavailable")).toBeVisible();
  expect(screen.queryByText("Cancellation requested")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Check status" }));
  await flush();
  expect(screen.getByText("Running")).toBeVisible();
  expect(execute).toHaveBeenLastCalledWith("remote_analysis_advance", expect.objectContaining({ request_key: unknown.request_key }));
});
