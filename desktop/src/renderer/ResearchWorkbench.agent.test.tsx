// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { webcrypto, createHash } from "node:crypto";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ResearchWorkbench from "./ResearchWorkbench";
import type { ResearchAgentSessionsSnapshot, ResearchDesktopApi, ResearchResult, ResearchSelection, ResearchSnapshot, ResearchSource } from "../shared/research-contracts";
import engineFixture from "./__fixtures__/agent-sessions-snapshot.json";
import type { SharedTaskPreview } from "./AgentPreviewComparison";
import { DEFAULT_PREFERENCES } from "./preferences";

const wire = engineFixture as ResearchAgentSessionsSnapshot;
const ID_A = "a".repeat(32), ID_B = "b".repeat(32), SHA_A = "c".repeat(64), SHA_B = "d".repeat(64);
const RESULT_ID = "e".repeat(32);
const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aO1sAAAAASUVORK5CYII=";
const previewPngDigest = createHash("sha256").update(Buffer.from(png.split(",")[1], "base64")).digest("hex");
const dimensions = { x: 512, y: 512, z: 5, t: 2, c: 2 };
const selection: ResearchSelection = { x: 0, y: 0, width: 512, height: 512, t: 0, c: 0, z: 2, level: 0 };
const geometry = { axes: "YX", unit: "um", affine: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]] };
const result: ResearchResult = { id: RESULT_ID, source_id: ID_A, source_sha256: SHA_A, kind: "cell-segmentation",
  created_at: "2026-10-27T00:01:00Z", revision_hash: "f".repeat(64), object_count: 1, geometry, selection,
  arrays: { image: { shape: [512, 512], dtype: "uint16" }, labels: { shape: [512, 512], dtype: "uint32" } } };
const reviewB: ResearchResult = { ...result, source_id: ID_B, source_sha256: SHA_B };
let polls: Array<() => void>;
let pollInterval: number;
let now: number;

beforeEach(() => {
  now = 20_000;
  vi.spyOn(Date, "now").mockImplementation(() => now);
  polls = [];
  pollInterval = 2000;
  const interval = window.setInterval.bind(window);
  vi.spyOn(window, "setInterval").mockImplementation(((handler: TimerHandler, timeout?: number, ...args: unknown[]) => {
    if (timeout === pollInterval && typeof handler === "function") { polls.push(handler as () => void); return 9999; }
    return interval(handler, timeout, ...args);
  }) as typeof window.setInterval);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} });
  window.HTMLElement.prototype.scrollIntoView = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(Object.fromEntries([
    "setTransform", "fillRect", "clearRect", "drawImage", "beginPath", "moveTo", "lineTo", "closePath", "arc", "stroke",
    "fillText", "setLineDash", "save", "restore", "ellipse", "fill", "scale", "putImageData",
  ].map((key) => [key, vi.fn()])) as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const visible = this.matches(".image-viewport > canvas");
    return { x: 0, y: 0, left: 0, top: 0, right: visible ? 640 : 0, bottom: visible ? 480 : 0,
      width: visible ? 640 : 0, height: visible ? 480 : 0, toJSON: () => ({}) } as DOMRect;
  });
  vi.stubGlobal("Image", class {
    onload: (() => void) | null = null; onerror: (() => void) | null = null;
    naturalWidth = 512; naturalHeight = 512;
    set src(_value: string) { queueMicrotask(() => this.onload?.()); }
  });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function source(id: string, sha256: string, name: string): ResearchSource {
  return { id, sha256, name, source_kind: "native", metadata: { axes: "TCZYX", dimensions,
    levels: [{ index: 0, dimensions, calibration: { axes: "XYZ", spacing: [1, 1, 1], unit: "um" } }], channel_names: ["Raw", "Ramp"], channel_dtypes: ["uint16", "uint16"],
    physical_calibration: { unit: "um", spacing: [1, 1, 1] } } };
}

function harness() {
  let current: ResearchSnapshot = { project: { title: "Agent navigation races", project_id: "0".repeat(32) },
    sources: [source(ID_A, SHA_A, "Source A"), source(ID_B, SHA_B, "Source B")], results: [],
    jobs: [], samples: [], recipes: [], displays: [], selections: [], operations: {},
    agent_sessions: { ...wire, status: "connected_idle", pending_approval_count: 0, approvals: [], events: [],
      sessions: [{ ...wire.sessions[0], state: "connected_idle", current_operation: null, recent_result_ids: [], active_approval_id: null }],
    },
  };
  let resultPage!: (value: unknown) => void, resultView!: (value: unknown) => void;
  let sourceView!: (value: unknown) => void;
  let previewOutput!: (value: unknown) => void;
  let delayedSource: string | null = null;
  const savedViews = new Map<string, unknown>();
  const execute = vi.fn(async (operation: string, request: Record<string, unknown>): Promise<unknown> => {
    const target = current.sources.find((item) => item.id === request.source_id);
    if (operation === "viewer_defaults") return { source_id: target!.id, source_sha256: target!.sha256, basis: "Synthetic acquisition range",
      channels: [{ channel: 0, low: 0, high: 65535, gamma: 1, color: "#ff0000", opacity: 1, visible: true },
        { channel: 1, low: 10, high: 4095, gamma: 1.2, color: "#00ff00", opacity: 0.8, visible: false }] };
    if (operation === "source_view") {
      if (request.source_id === delayedSource) return new Promise((resolve) => { sourceView = resolve; });
      return savedViews.get(target!.id) ?? { source_id: target!.id, source_sha256: target!.sha256, revision: 0, state: null };
    }
    if (operation === "save_source_view") {
      const view = { source_id: target!.id, source_sha256: target!.sha256,
        revision: Number(request.expected_revision) + 1, state: request.state };
      savedViews.set(target!.id, view);
      return view;
    }
    if (operation === "source_annotations") return { source_id: target!.id, source_sha256: target!.sha256,
      revision: 0, annotations: [], can_undo: false, can_redo: false };
    if (operation === "viewer_tile") return { image: png, source_sha256: target!.sha256,
      source_extent: [512, 512], selection: request.selection ?? {
        t: request.t, z: request.z, c: request.c, z_stop: request.z_stop ?? null,
      },
      projection: request.projection ?? null, width: 512, height: 512 };
    if (operation === "result") return new Promise((resolve) => { resultPage = resolve; });
    if (operation === "result_view") return new Promise((resolve) => { resultView = resolve; });
    if (operation === "task_preview_get") return new Promise((resolve) => { previewOutput = resolve; });
    return {};
  });
  const api: ResearchDesktopApi = { createStudy: vi.fn(async () => current), openStudy: vi.fn(async () => current),
    getSnapshot: vi.fn(async () => current), addSources: vi.fn(async () => current), execute,
    reviewResult: vi.fn(), exportResult: vi.fn(), cancelJob: vi.fn() };
  return { api, execute,
    publishResult() { current = { ...current, results: [result], agent_sessions: { ...current.agent_sessions!,
      sessions: current.agent_sessions!.sessions.map((session) => ({ ...session, recent_result_ids: [RESULT_ID] })) } }; },
    publishAssessment() {
      const target = { kind: "result" as const, id: reviewB.id, revision_hash: reviewB.revision_hash, source_id: ID_B, source_sha256: SHA_B };
      const record = wire.sessions[0];
      current = { ...current, results: [reviewB], agent_sessions: { ...current.agent_sessions!, tasks: [{
        id: "task-1", revision: 3, policy_sha256: record.policy_sha256, session_id: record.session_id, client_id: "Codex",
        created_at: reviewB.created_at, updated_at: reviewB.created_at, updated_by: "agent", goal: "Review the second image",
        state: "awaiting_review", stale: false, targets: [], steps: [],
        assessments: [{ id: "assessment-1", summary: "Check this mask.", observations: [], limitations: [],
          targets: [target], created_at: reviewB.created_at, session_id: record.session_id, client_id: "Codex", stale: false }],
      }] } };
    },
    addOtherJob() {
      current = { ...current, jobs: [{ ...current.jobs[0], id: "1".repeat(32), request_hash: "2".repeat(64),
        request: { source_id: ID_B, source_sha256: SHA_B } }, ...current.jobs] };
    },
    publishSource() { current = { ...current, agent_sessions: { ...current.agent_sessions!, events: [{ ...wire.events[0],
      id: "new-source-event", approval_id: null, operation: "source_image", kind: "operation_inspected", summary: "Source B region inspected",
      timestamp: "2026-10-27T00:02:00Z", targets: [{ kind: "source", id: ID_B, sha256: SHA_B,
        selection: { ...selection, x: 10, y: 20, width: 100, height: 120, z: 4, c: 1 } }] }] } }; },
    delaySource() { delayedSource = ID_B; },
    publishPreview() { current = { ...current, jobs: [{ id: "9".repeat(32), operation: "workflow_preview",
      state: "succeeded", request: { source_id: ID_A, source_sha256: SHA_A }, request_hash: "8".repeat(64), request_key: "preview-request",
      created_at: "2026-10-27T00:01:00Z", updated_at: "2026-10-27T00:02:00Z", progress: 1, cancel_requested: false, result_ids: [], error: null }],
      agent_sessions: { ...current.agent_sessions!, events: [{ ...wire.events[0], id: "preview-completed", approval_id: null,
        operation: "workflow_preview", kind: "task_completed", summary: "Workflow prefix preview available", targets: [{ kind: "job", id: "9".repeat(32) }] }] } }; },
    publishModelApproval() {
      const approval = { ...wire.approvals[0], project_id: current.project.project_id!, source_id: ID_A, source_sha256: SHA_A,
        action_name: "model_run", operation: "submit_action", expires_at: new Date(now + 60_000).toISOString(),
        parameters_summary: { review_requirement: "visual-preview-inspection-required", preview_id: "preview-a",
          preview_sha256: "3".repeat(64), preview_job_id: current.jobs[0].id, png_sha256: previewPngDigest } };
      current = { ...current, jobs: [{ ...current.jobs[0], operation: "model_preview" }], agent_sessions: { ...current.agent_sessions!,
        policies: [{ ...wire.policies[0], project_id: current.project.project_id! }],
        sessions: [{ ...wire.sessions[0], project_id: current.project.project_id! }], approvals: [approval], pending_approval_count: 1 } };
      return approval;
    },
    publishCellposeSetupApproval() {
      const approval = { ...wire.approvals[0], project_id: current.project.project_id!, source_id: ID_A, source_sha256: SHA_A,
        operation: "request_model_setup", expires_at: new Date(now + 60_000).toISOString(),
        parameters_summary: { model_id: "cellpose-sam-v2", artifact_id: "cpsam_v2", cellpose_version: "4.2.1.1", size_bytes: 1,
          publisher_page: "https://huggingface.co/mouseland/cellpose-sam", checkpoint_sha256: SHA_A } };
      current = { ...current, agent_sessions: { ...current.agent_sessions!, approvals: [approval], pending_approval_count: 1 } };
      return approval;
    },
    completeModelPreview() {
      previewOutput({ preview: { schema: "loci.task-preview/v1", job_id: current.jobs[0].id, operation: "model_preview",
        source_id: ID_A, source_sha256: SHA_A, request_sha256: current.jobs[0].request_hash, output_sha256: "4".repeat(64), adopted: false,
        created_at: "2026-10-27T00:02:00Z", output: { adopted: false, overlay_png: png, preview: {
          schema: "loci.model-preview/v1", id: "preview-a", preview_sha256: "3".repeat(64), source: { id: ID_A, sha256: SHA_A,
            selection, channel_mapping: [{ source_channel: selection.c }],
            display: { png_sha256: previewPngDigest } } } } } });
    },
    completePreview() {
      const preview: SharedTaskPreview = { schema: "loci.task-preview/v1", job_id: "9".repeat(32), operation: "workflow_preview",
        source_id: ID_A, source_sha256: SHA_A, request_sha256: "8".repeat(64), output_sha256: "7".repeat(64), adopted: false,
        created_at: "2026-10-27T00:02:00Z", output: { image: png, adopted: false, provenance: { selection },
          workflow: { id: "workflow-exact", revision: 3, definition_sha256: "6".repeat(64) }, target_node_id: "process-exact" } };
      previewOutput({ preview });
    },
    completeSource() { sourceView({ source_id: ID_B, source_sha256: SHA_B, revision: 0, state: null }); },
    completeResult(resultOverride = result) {
      const result = resultOverride;
      resultPage({ result, measurements: [{ label: 1, measure: 2, measure_kind: "area", measure_unit: "um^2" }] });
      resultView({ result_id: result.id, revision_hash: result.revision_hash, image: png, shape: [512, 512], geometry, axis: "z", index: 0 });
    },
  };
}

function userClick(element: Element) {
  fireEvent.pointerDown(element, { pointerId: 1 }); fireEvent.pointerUp(element, { pointerId: 1 }); fireEvent.click(element);
}
async function startFollowing(state: ReturnType<typeof harness>) {
  render(<ResearchWorkbench api={state.api} onBack={vi.fn()} />);
  await screen.findByLabelText("Channel 1 visible", { selector: 'input[type="checkbox"]' });
  await waitFor(() => expect(screen.getByLabelText("Z plane")).toHaveValue("2"));
  userClick(screen.getByLabelText("Agent session status", { selector: "button" }));
  userClick(screen.getByLabelText("Follow agent", { selector: 'input[role="switch"]' }));
  userClick(screen.getByLabelText("Close agent session drawer", { selector: "button" }));
  now += 2000;
}
async function poll() {
  await act(async () => { polls.at(-1)!(); await Promise.resolve(); });
}
function viewer() { return screen.getByLabelText(/^Image viewer:/); }

async function displayFollowControl() {
  userClick(screen.getByRole("button", { name: "Search all tools" }));
  fireEvent.change(screen.getByLabelText("Search all tools"), { target: { value: "Connect an assistant" } });
  userClick(await screen.findByRole("option", { name: /Connect an assistant/ }));
  const follow = await screen.findByRole("checkbox", { name: "Follow assistant display" });
  await waitFor(() => expect(follow).toBeEnabled());
  return follow;
}

describe("Agent navigation integration", () => {
  it.each([false, true])("opens the exact review on another image and honors subsequent human navigation (superseded %s)", async (superseded) => {
    const state = harness();
    state.publishAssessment();
    state.delaySource();
    render(<ResearchWorkbench api={state.api} onBack={vi.fn()} />);
    await screen.findByLabelText("Image viewer: Source A");
    userClick(screen.getByLabelText("Agent session status", { selector: "button" }));
    userClick(await screen.findByLabelText(`Review result ${RESULT_ID}`));
    await waitFor(() => expect(state.execute).toHaveBeenCalledWith("source_view", { source_id: ID_B }));
    expect(state.execute).not.toHaveBeenCalledWith("result", expect.anything());
    if (superseded) {
      userClick(screen.getByRole("button", { name: /^Source A/ }));
      await screen.findByLabelText("Image viewer: Source A");
    }
    await act(async () => { state.completeSource(); });
    if (superseded) {
      expect(state.execute).not.toHaveBeenCalledWith("result", expect.anything());
      expect(viewer()).toHaveAttribute("data-viewer-source", ID_A);
    } else {
      await waitFor(() => expect(state.execute).toHaveBeenCalledWith("result", { result_id: RESULT_ID, offset: 0, limit: 200 }));
      await act(async () => { state.completeResult(reviewB); });
      expect(await screen.findByRole("region", { name: "Result details" })).toBeVisible();
      expect(screen.getByLabelText("Active image")).toHaveTextContent("Source B");
      userClick(screen.getByRole("button", { name: "Hide tools panel" }));
      userClick(screen.getByRole("button", { name: "Open result details" }));
      expect(screen.getByRole("region", { name: "Result details" })).toBeVisible();
    }
  });

  it("focuses the requested job even when two previews share the same time", async () => {
    const state = harness();
    state.publishPreview();
    state.addOtherJob();
    render(<ResearchWorkbench api={state.api} onBack={vi.fn()} />);
    await screen.findByLabelText("Image viewer: Source A");
    userClick(screen.getByLabelText("Agent session status", { selector: "button" }));
    userClick(screen.getByLabelText(`Open job ${"9".repeat(32)}`, { selector: "button" }));
    const jobs = await screen.findByRole("region", { name: "Job center" });
    const rows = within(jobs).getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent("Source B");
    expect(rows[1]).toHaveTextContent("Source A");
    expect(rows[1]).toHaveAttribute("data-job-id", "9".repeat(32));
    expect(rows[1]).toHaveFocus();
    expect(rows[1]).not.toHaveTextContent("9".repeat(32));
  });

  it("paints live progress without replacing the human view and reconciles pending approvals", async ({ onTestFinished }) => {
    vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame"] });
    onTestFinished(() => { vi.useRealTimers(); });
    const paintPlane = async () => {
      // One frame requests tiles. The next paints the decoded image.
      await act(async () => { vi.advanceTimersToNextFrame(); });
      await act(async () => { vi.advanceTimersToNextFrame(); });
      expect(viewer()).toHaveAttribute("data-prepared", "true");
    };
    pollInterval = 250;
    const state = harness();
    const initial = (await state.api.getSnapshot())!;
    const stamp = "2026-12-01T10:00:00Z";
    const job = { id: "9".repeat(32), operation: "run_recipe", state: "running" as const, request: {},
      request_hash: SHA_A, request_key: "task", created_at: stamp, updated_at: stamp,
      progress: 0, cancel_requested: false, result_ids: [], error: null };
    const snapshot = { ...initial, jobs: [job] };
    vi.mocked(state.api.getSnapshot).mockResolvedValue(snapshot);
    const project_id = initial.project.project_id!;
    state.api.getActivity = vi.fn()
      .mockResolvedValueOnce({ kind: "snapshot", project_id, cursor: ID_A, snapshot: { ...snapshot } })
      .mockResolvedValueOnce({ kind: "progress", project_id, cursor: ID_B,
        changes: [{ id: job.id, request_hash: job.request_hash, progress: 0.42, updated_at: stamp }] })
      .mockResolvedValueOnce({ kind: "snapshot", project_id, cursor: RESULT_ID,
        snapshot: { ...snapshot, jobs: [{ ...job, state: "cancelled" }], agent_sessions: wire } });
    await act(async () => { render(<ResearchWorkbench api={state.api} onBack={vi.fn()} />); });
    expect(viewer()).toHaveAttribute("data-prepared", "false");
    await paintPlane();
    fireEvent.input(screen.getByLabelText("Z plane"), { target: { value: "1" } });
    expect(viewer()).toHaveAttribute("data-prepared", "false");
    userClick(screen.getByRole("button", { name: /^Jobs/ }));
    expect(within(screen.getByLabelText("Job center")).getByRole("progressbar")).toHaveAttribute("aria-valuenow", "0");
    expect(within(screen.getByLabelText("Job center")).getByText("0%")).toBeVisible();
    await poll(); await poll();
    expect(state.api.getActivity).toHaveBeenLastCalledWith(project_id, ID_A);
    expect(within(screen.getByLabelText("Job center")).getByRole("progressbar")).toHaveAttribute("aria-valuenow", "42");
    await paintPlane();
    expect(state.execute).toHaveBeenCalledWith("viewer_tile", expect.objectContaining({
      source_id: ID_A, overview: true, z: 1, t: 0, c: 0,
    }), expect.anything());
    await poll();
    expect(within(screen.getByLabelText("Job center")).getByText("Cancelled")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Agent session status" })).toHaveAccessibleDescription(/1 pending approval/);
    expect(screen.getByLabelText("Z plane")).toHaveValue("1");
    expect(viewer()).toHaveAttribute("data-prepared", "true");
  });

  it("initializes following from preferences and preserves an explicit user choice on later preference changes", async () => {
    const state = harness();
    const preferences = { ...DEFAULT_PREFERENCES, agent: { followByDefault: true, expandActivityDetails: true } };
    const view = render(<ResearchWorkbench api={state.api} preferences={preferences} onBack={vi.fn()} />);
    await screen.findByLabelText("Channel 1 visible", { selector: 'input[type="checkbox"]' });
    userClick(screen.getByLabelText("Agent session status", { selector: "button" }));
    expect(screen.getByLabelText("Follow agent", { selector: 'input[role="switch"]' })).toBeChecked();
    userClick(screen.getByLabelText("Follow agent", { selector: 'input[role="switch"]' }));
    view.rerender(<ResearchWorkbench api={state.api}
      preferences={{ ...preferences, textSize: "large" }} onBack={vi.fn()} />);
    expect(screen.getByLabelText("Follow agent", { selector: 'input[role="switch"]' })).not.toBeChecked();
  });

  it("fits followed regions to the live viewport and shows the inspected scalar channel with local display settings", async () => {
    const state = harness(); await startFollowing(state);
    state.publishSource(); await poll();
    await screen.findByLabelText("Image viewer: Source B");
    await waitFor(() => expect(JSON.parse(viewer().getAttribute("data-camera")!)).toEqual({ x: 60, y: 80, scale: 3.84 }));
    expect(screen.getByRole("checkbox", { name: "Channel 1 visible" })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Channel 2 visible" })).toBeChecked();
    expect(screen.getByLabelText("Z plane")).toHaveValue("4");
    await waitFor(() => expect(state.execute).toHaveBeenCalledWith("viewer_tile", expect.objectContaining({
      source_id: ID_B, channels: [
        { channel: 0, low: 0, high: 65535, gamma: 1, color: "#ff0000", opacity: 1, visible: false },
        { channel: 1, low: 10, high: 4095, gamma: 1.2, color: "#00ff00", opacity: 0.8, visible: true },
      ],
    }), expect.anything()));
  });

  it("discards a late result view after a human changes the plane and camera", async () => {
    const state = harness(); await startFollowing(state);
    state.publishResult(); await poll();
    await waitFor(() => expect(state.execute).toHaveBeenCalledWith("result", { result_id: RESULT_ID, offset: 0, limit: 200 }));
    fireEvent.input(screen.getByLabelText("Z plane"), { target: { value: "1" } });
    const beforeZoom = viewer().getAttribute("data-camera");
    userClick(screen.getByRole("button", { name: "Zoom in" }));
    const manualCamera = viewer().getAttribute("data-camera");
    expect(manualCamera).not.toBe(beforeZoom);
    await act(async () => { state.completeResult(); });
    expect(screen.getByLabelText("Z plane")).toHaveValue("1");
    expect(viewer()).toHaveAttribute("data-camera", manualCamera);
    expect(viewer()).not.toHaveAttribute("data-result-overlay");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("keeps the later human source selected when an agent result read completes", async () => {
    const state = harness(); await startFollowing(state);
    state.publishResult(); await poll();
    await waitFor(() => expect(state.execute).toHaveBeenCalledWith("result", expect.anything()));
    userClick(screen.getByRole("button", { name: /^Source B/ }));
    await waitFor(() => expect(screen.getByLabelText("Active image")).toHaveTextContent("Source B"));
    await screen.findByLabelText("Image viewer: Source B");
    await act(async () => { state.completeResult(); });
    expect(screen.getByLabelText("Active image")).toHaveTextContent("Source B");
    expect(viewer()).toHaveAttribute("data-viewer-source", ID_B);
    expect(viewer()).not.toHaveAttribute("data-result-overlay");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("pauses assistant display reads for a native figure dialog and resumes after cancellation", async () => {
    const state = harness();
    let cancel!: (value: null) => void;
    const dialog = new Promise<null>((resolve) => { cancel = resolve; });
    state.api.exportSourceView = vi.fn(() => dialog);
    await startFollowing(state);
    const follow = await displayFollowControl();
    const reads = () => state.execute.mock.calls.filter(([op]) => op === "source_view").length;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      await act(async () => userClick(follow));
      expect(follow).toBeChecked();
      userClick(screen.getByRole("button", { name: "View" }));
      userClick(screen.getByText("Export rendered image"));
      await act(async () => userClick(screen.getByRole("button", { name: "Export PNG…" })));
      expect(state.api.exportSourceView).toHaveBeenCalledOnce();
      const before = reads();
      await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
      expect(reads()).toBe(before);
      await act(async () => cancel(null));
      await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
      expect(reads()).toBe(before + 1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("follows a source crop without replacing the active assistant composite with its analysis channel", async () => {
    const state = harness(); await startFollowing(state);
    userClick(screen.getByRole("button", { name: /^Source B/ }));
    await screen.findByLabelText("Image viewer: Source B");
    const visibility = (n: number) => screen.getByLabelText(`Channel ${n} visible`, { selector: 'input[type="checkbox"]' });
    await waitFor(() => expect(visibility(1)).toBeEnabled());
    if (!(visibility(2) as HTMLInputElement).checked) userClick(visibility(2));
    expect(visibility(1)).toBeChecked(); expect(visibility(2)).toBeChecked();
    const follow = await displayFollowControl();
    userClick(follow);
    await waitFor(() => { expect(follow).toBeChecked(); expect(follow).toBeEnabled(); });
    now += 2000;
    state.publishSource(); await poll();
    await waitFor(() => expect(screen.getByLabelText("Z plane")).toHaveValue("4"));
    expect(visibility(1)).toBeChecked(); expect(visibility(2)).toBeChecked();
    expect(visibility(1)).toBeDisabled();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("discards a pending followed source region after later human source, plane and camera intent", async () => {
    const state = harness(); await startFollowing(state); state.delaySource();
    state.publishSource(); await poll();
    await waitFor(() => expect(state.execute).toHaveBeenCalledWith("source_view", { source_id: ID_B }));
    expect(screen.getByLabelText("Active image")).toHaveTextContent("Source B");
    userClick(screen.getByRole("button", { name: /^Source A/ }));
    await screen.findByLabelText("Image viewer: Source A");
    fireEvent.input(screen.getByLabelText("Z plane"), { target: { value: "1" } });
    userClick(screen.getByRole("button", { name: "Zoom in" }));
    const manualCamera = viewer().getAttribute("data-camera");
    await act(async () => { state.completeSource(); });
    expect(screen.getByLabelText("Active image")).toHaveTextContent("Source A");
    expect(screen.getByLabelText("Z plane")).toHaveValue("1");
    expect(viewer()).toHaveAttribute("data-camera", manualCamera);
    expect(viewer()).toHaveAttribute("data-viewer-source", ID_A);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("opens the exact cached preview without adopting or rerunning it and clears it on source change", async () => {
    const state = harness(); await startFollowing(state);
    state.publishPreview(); await poll();
    userClick(screen.getByLabelText("Agent session status", { selector: "button" }));
    userClick(screen.getByLabelText(`Inspect preview ${"9".repeat(32)}`, { selector: "button" }));
    await waitFor(() => expect(state.execute).toHaveBeenCalledWith("task_preview_get", { job_id: "9".repeat(32) }));
    await act(async () => { state.completePreview(); });
    expect(screen.getByRole("region", { name: "Agent preview comparison" })).toBeVisible();
    userClick(screen.getByText("Exact preview identity and settings"));
    expect(screen.getByText("workflow-exact")).toBeVisible();
    expect(screen.getByText("process-exact")).toBeVisible();
    expect(state.execute).not.toHaveBeenCalledWith("workflow_preview", expect.anything());
    expect(state.execute).not.toHaveBeenCalledWith("select_result", expect.anything());
    userClick(screen.getByRole("button", { name: /^Source B/ }));
    await screen.findByLabelText("Image viewer: Source B");
    expect(screen.queryByRole("region", { name: "Agent preview comparison" })).not.toBeInTheDocument();
    expect(screen.getByLabelText("Active image")).toHaveTextContent("Source B");
  });

  it("opens the pending model request in the main image stage and binds its native approval to the loaded overlay", async () => {
    vi.stubGlobal("crypto", webcrypto);
    const state = harness();
    state.api.controlAgentSession = vi.fn(async () => (await state.api.getSnapshot())!);
    await startFollowing(state);
    state.publishPreview();
    const approval = state.publishModelApproval();
    await poll();
    userClick(screen.getByLabelText("Agent session status", { selector: "button" }));
    expect(screen.queryByRole("button", { name: /Approve (?:submit_action|this prediction once)/ })).toBeNull();
    userClick(screen.getByRole("button", { name: "Inspect model preview" }));
    expect(state.execute).toHaveBeenCalledWith("task_preview_get", { job_id: approval.parameters_summary.preview_job_id });
    await act(async () => state.completeModelPreview());
    const image = await screen.findByRole("img", { name: "Source with predicted model labels" });
    const allow = screen.getByRole("button", { name: "Approve this prediction once" });
    expect(allow).toBeDisabled();
    Object.defineProperties(image, { complete: { value: true }, naturalWidth: { value: 1 }, naturalHeight: { value: 1 } });
    vi.spyOn(image, "getBoundingClientRect").mockReturnValue({ width: 100, height: 100 } as DOMRect);
    fireEvent.load(image);
    await waitFor(() => expect(allow).toBeEnabled());
    expect(state.api.controlAgentSession).not.toHaveBeenCalled();
    userClick(allow);
    await waitFor(() => expect(state.api.controlAgentSession).toHaveBeenCalledExactlyOnceWith({ action: "approve_request", approval_id: approval.id,
      inspected_preview: { preview_id: "preview-a", preview_sha256: "3".repeat(64), preview_job_id: approval.parameters_summary.preview_job_id } }));
  });

  it("opens the requested Cellpose version directly after accepting setup", async () => {
    const state = harness();
    const approval = state.publishCellposeSetupApproval();
    let accept!: (snapshot: ResearchSnapshot) => void;
    state.api.controlAgentSession = vi.fn(() => new Promise<ResearchSnapshot>(resolve => { accept = resolve; }));
    await act(async () => { render(<ResearchWorkbench api={state.api} onBack={vi.fn()} />); });
    await waitFor(() => expect(viewer()).toHaveAttribute("data-prepared", "true"));
    userClick(screen.getByRole("button", { name: "Agent session status" }));
    const card = screen.getByLabelText("Pending approval for request_model_setup");
    userClick(within(card).getByRole("button", { name: "Approve request_model_setup" }));
    expect(state.api.controlAgentSession).toHaveBeenCalledExactlyOnceWith({ action: "approve_request", approval_id: approval.id });
    expect(screen.queryByRole("dialog", { name: "Model Zoo" })).not.toBeInTheDocument();
    const snapshot = (await state.api.getSnapshot())!;
    const approved: ResearchSnapshot = { ...snapshot, agent_sessions: {
      ...snapshot.agent_sessions!, pending_approval_count: 0, approvals: [{ ...approval, state: "approved" }],
    } };
    vi.mocked(state.api.getSnapshot).mockResolvedValue(approved);
    await act(async () => accept(approved));
    const zoo = screen.getByRole("dialog", { name: "Model Zoo" });
    const model = within(zoo).getByRole("region", { name: "Cellpose-SAM v2 details" });
    expect(within(model).getByRole("combobox", { name: "Cellpose checkpoint" })).toHaveValue("cellpose-sam-v2");
    await act(async () => userClick(within(model).getByRole("button", { name: "Open Cellpose-SAM v2 in Analyze" })));
    expect(screen.getByLabelText("Segmentation model")).toHaveValue("cellpose-sam-v2");
    expect(state.execute.mock.calls.filter(([operation]) => operation.startsWith("cellpose_"))).toHaveLength(0);
  });

  it("discards a late preview cache response after a human selects another source", async () => {
    const state = harness(); await startFollowing(state);
    state.publishPreview(); await poll();
    userClick(screen.getByLabelText("Agent session status", { selector: "button" }));
    userClick(screen.getByLabelText(`Inspect preview ${"9".repeat(32)}`, { selector: "button" }));
    await waitFor(() => expect(state.execute).toHaveBeenCalledWith("task_preview_get", { job_id: "9".repeat(32) }));
    const otherSource = document.querySelector<HTMLButtonElement>(`button[data-source-id="${ID_B}"]`)!;
    expect(otherSource).toHaveAccessibleName(/^Source B/);
    userClick(otherSource);
    await screen.findByLabelText("Image viewer: Source B");
    await act(async () => { state.completePreview(); });
    expect(screen.queryByRole("region", { name: "Agent preview comparison" })).not.toBeInTheDocument();
    expect(screen.getByLabelText("Active image")).toHaveTextContent("Source B");
    expect(viewer()).toHaveAttribute("data-viewer-source", ID_B);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});

describe("native agent workspace renderer integration", () => {
  function nativeHost() {
    const binding = { projectId: "0".repeat(32), studyEpoch: 1, generation: 1 };
    let listener: (command: import("../shared/agent-workspace-api").AgentWorkspaceCommand) => void = () => undefined;
    let onState: (state: import("../shared/agent-workspace-api").AgentWorkspaceState) => void = () => undefined;
    let current: import("../shared/agent-workspace-api").AgentWorkspaceState = { role: "main", status: "open", binding,
      sequence: 1, snapshot: null, follow: false, refreshError: null, freshness: "current", currentTargets: [],
      inspectablePreviewJobIds: [], presentation: { selectedTaskId: null, section: "overview", draft: null },
      pendingCommands: 0, pendingCommandId: null, error: null };
    const api = {
      state: vi.fn(async () => current), onState: vi.fn((callback: typeof onState) => { onState = callback; return vi.fn(); }),
      onCommand: vi.fn((callback: typeof listener) => { listener = callback; return vi.fn(); }),
      publish: vi.fn(async (_binding: unknown, packet: import("../shared/agent-workspace-api").AgentWorkspacePublishedState) => {
        current = { ...current, ...packet, sequence: current.sequence + 1 }; onState(current); return current;
      }),
      complete: vi.fn(async () => { current = { ...current, sequence: current.sequence + 1, pendingCommands: 0, pendingCommandId: null }; onState(current); }),
    } as unknown as import("../shared/agent-workspace-api").AgentWorkspaceApi;
    window.lociAgentWorkspace = api;
    return { api, command: (command: Omit<Extract<import("../shared/agent-workspace-api").AgentWorkspaceCommand, {kind: "navigate"}>, "binding" | "commandId"> |
      Omit<Extract<import("../shared/agent-workspace-api").AgentWorkspaceCommand, {kind: "follow"}>, "binding" | "commandId">) => {
      current = { ...current, sequence: current.sequence + 1, pendingCommands: 1, pendingCommandId: "native-command" };
      onState(current); listener({ ...command, commandId: "native-command", binding });
    } };
  }
  afterEach(() => { delete window.lociAgentWorkspace; });
  it("publishes the main Follow choice before acknowledging the detached command", async () => {
    const native = nativeHost(), state = harness(); render(<ResearchWorkbench api={state.api} onBack={vi.fn()} />);
    await screen.findByLabelText("Channel 1 visible", { selector: 'input[type="checkbox"]' });
    await waitFor(() => expect(native.api.publish).toHaveBeenCalled());
    await act(async () => { native.command({ kind: "follow", follow: true }); });
    await waitFor(() => expect(native.api.complete).toHaveBeenCalled());
    expect(vi.mocked(native.api.publish).mock.lastCall?.[1].follow).toBe(true);
    expect(vi.mocked(native.api.publish).mock.invocationCallOrder.at(-1)!).toBeLessThan(vi.mocked(native.api.complete).mock.invocationCallOrder[0]);
  });
  it("acknowledges an exact result only after its source canvas paints the overlay", async () => {
    const native = nativeHost(), state = harness(); state.publishResult();
    render(<ResearchWorkbench api={state.api} onBack={vi.fn()} />);
    await screen.findByLabelText("Channel 1 visible", { selector: 'input[type="checkbox"]' });
    await waitFor(() => expect(viewer()).toHaveAttribute("data-prepared", "true"));
    await act(async () => { native.command({ kind: "navigate", request: { requestId: "exact-result", intent: "open-result",
      target: { kind: "result", id: result.id, revision_hash: result.revision_hash, source_id: result.source_id, source_sha256: result.source_sha256 } } }); });
    await waitFor(() => expect(state.execute).toHaveBeenCalledWith("result", expect.anything()));
    expect(native.api.complete).not.toHaveBeenCalled();
    await act(async () => { state.completeResult(); });
    await waitFor(() => expect(native.api.complete).toHaveBeenCalledWith(expect.anything(), { commandId: "native-command", ok: true }));
    expect(viewer().getAttribute("data-result-overlay")).toContain(result.revision_hash);
  });
  it("acknowledges a model preview only after the exact approval can be made in the main window", async () => {
    vi.stubGlobal("crypto", webcrypto);
    const native = nativeHost(), state = harness();
    state.publishPreview();
    const approval = state.publishModelApproval();
    state.api.controlAgentSession = vi.fn(async () => (await state.api.getSnapshot())!);
    render(<ResearchWorkbench api={state.api} onBack={vi.fn()} />);
    await screen.findByLabelText("Channel 1 visible", { selector: 'input[type="checkbox"]' });
    await waitFor(() => expect(viewer()).toHaveAttribute("data-prepared", "true"));
    const jobId = String(approval.parameters_summary.preview_job_id);
    await act(async () => { native.command({ kind: "navigate", request: { requestId: "exact-preview", intent: "inspect-preview",
      approvalId: approval.id, target: { kind: "job", id: jobId, sha256: "8".repeat(64) } } }); });
    await waitFor(() => expect(state.execute).toHaveBeenCalledWith("task_preview_get", { job_id: jobId }));
    await act(async () => state.completeModelPreview());
    const image = await screen.findByRole("img", { name: "Source with predicted model labels" });
    expect(screen.getByRole("button", { name: "Approve this prediction once" })).toBeDisabled();
    expect(native.api.complete).not.toHaveBeenCalled();
    Object.defineProperties(image, { complete: { value: true }, naturalWidth: { value: 1 }, naturalHeight: { value: 1 } });
    vi.spyOn(image, "getBoundingClientRect").mockReturnValue({ width: 100, height: 100 } as DOMRect);
    fireEvent.load(image);
    await waitFor(() => expect(native.api.complete).toHaveBeenCalledWith(expect.anything(), { commandId: "native-command", ok: true }));
    expect(state.api.controlAgentSession).not.toHaveBeenCalled();
  });
});
