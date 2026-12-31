// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  ResearchAgentSessionsSnapshot,
  ResearchDesktopApi,
  ResearchSnapshot,
} from "../shared/research-contracts";
import { AgentSessionIndicator } from "./AgentSessionIndicator";
import { dropPanelOutside, panelDropPoint } from "./panel-pointer.test-utils";
import engineFixture from "./__fixtures__/agent-sessions-snapshot.json";

// Captured from test_agent_sessions.session_fixture and the real snapshot boundary.
// The engine contract test verifies these record keys against fresh runtime output.
const wire = engineFixture as ResearchAgentSessionsSnapshot;

afterEach(cleanup);

it("keeps the Agent workspace pop-out action and supports dragging its title", () => {
  const onDetach = vi.fn();
  render(<AgentSessionIndicator api={makeApi()} snapshot={makeSnapshot({})}
    onDetach={onDetach} onSnapshot={vi.fn()} onError={vi.fn()} followAgent={false} onFollowAgentChange={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "Agent session status" }));
  fireEvent.click(screen.getByRole("button", { name: "Pop out" }));
  expect(onDetach).toHaveBeenCalledExactlyOnceWith();
  dropPanelOutside(screen.getByRole("heading", { name: "Agent workspace" }));
  expect(onDetach).toHaveBeenLastCalledWith({ atPointer: true, dropPoint: panelDropPoint });
  expect(onDetach).toHaveBeenCalledTimes(2);
});

function makeSnapshot(
  agentSessions: Partial<ResearchAgentSessionsSnapshot>,
): ResearchSnapshot {
  return {
    project: { title: "Study", project_id: "e".repeat(32) },
    sources: [
      {
        id: "a".repeat(32),
        name: "Fluorescence nuclei",
        sha256: "b".repeat(64),
        metadata: { dimensions: { t: 1, c: 2, z: 1, y: 32, x: 32 } },
      },
    ],
    results: [],
    samples: [],
    recipes: [],
    displays: [],
    selections: [],
    jobs: [
      {
        id: "9".repeat(32),
        operation: "run_recipe",
        request: {},
        request_key: "key-1",
        request_hash: "8".repeat(64),
        state: "running",
        created_at: "2026-10-25T10:00:00Z",
        updated_at: "2026-10-25T10:00:00Z",
        progress: 0.5,
        cancel_requested: false,
        result_ids: [],
        error: null,
      },
    ],
    operations: {},
    agent_sessions: {
      schema: "loci.agent-sessions/v1",
      status: "configuration_ready",
      connected_count: 0,
      pending_approval_count: 0,
      policies: [
        {
          ...wire.policies[0],
          policy_sha256: "d".repeat(64),
          project_id: "e".repeat(32),
          schema: "loci.agent-policy/v5",
          permission_mode: "ask_approval",
          created_at: "2026-10-25T10:00:00Z",
          updated_at: "2026-10-25T10:00:00Z",
          revoked: false,
          bundle_name: "Loci agent access",
          client_id: "codex",

          operations: ["inspect_source", "submit_recipe"],
          actions: [],
          disclosures: ["geometry", "measurements", "previews"],
          source_ids: ["a".repeat(32)],
          state: "configuration_ready",
        },
      ],
      sessions: [],
      approvals: [],
      events: [],
      capability_map: wire.capability_map,
      ...agentSessions,
    },
  };
}

function makeApi(
  controlAgentSession: NonNullable<ResearchDesktopApi["controlAgentSession"]> = vi.fn(),
): ResearchDesktopApi {
  return {
    createStudy: vi.fn(),
    openStudy: vi.fn(),
    getSnapshot: vi.fn(),
    addSources: vi.fn(),
    execute: vi.fn(),
    controlAgentSession,
    reviewResult: vi.fn(),
    exportResult: vi.fn(),
    cancelJob: vi.fn(),
  };
}

describe("AgentSessionIndicator", () => {
  it("focuses an existing detached workspace instead of opening another editable drawer", () => {
    const focus = vi.fn();
    render(<AgentSessionIndicator api={makeApi()} snapshot={makeSnapshot(wire)} detached onFocusDetached={focus}
      followAgent={false} onFollowAgentChange={vi.fn()} onSnapshot={vi.fn()} onError={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Agent session status" }));
    expect(focus).toHaveBeenCalledOnce();
    expect(screen.queryByRole("region", { name: "Agent session and approvals" })).not.toBeInTheDocument();
  });
  it("offers an entry point before the first bundle or session exists", () => {
    render(<AgentSessionIndicator api={makeApi()} snapshot={makeSnapshot({ status: "none", policies: [], sessions: [], approvals: [], events: [] })}
      followAgent={false} onFollowAgentChange={vi.fn()} onSnapshot={vi.fn()} onError={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Agent session status" }));
    expect(screen.getByRole("heading", { name: "No agent plan yet" })).toBeVisible();
  });
  it("keeps retained tasks accessible when no client or access bundle remains", () => {
    const snapshot = makeSnapshot({ status: "none", policies: [], sessions: [], approvals: [], events: [], tasks: [{
      id: "retained-task", revision: 1, policy_sha256: "d".repeat(64), session_id: "old-session", client_id: "Codex",
      created_at: "2026-11-06T00:00:00Z", updated_at: "2026-11-06T00:00:00Z", updated_by: "agent", goal: "Inspect retained source",
      state: "active", stale: false, steps: [{ id: "inspect", title: "Inspect the image", state: "planned", note: "", targets: [] }], targets: [], assessments: [],
    }] });
    const api = makeApi();
    render(<AgentSessionIndicator api={api} snapshot={snapshot} followAgent={false} onFollowAgentChange={vi.fn()} onSnapshot={vi.fn()} onError={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Agent session status" }));
    expect(screen.getByText("Inspect retained source")).toBeVisible();
    expect(screen.getByText(/Continuing requires an explicit resume/)).toBeVisible();
    expect(api.controlAgentSession).not.toHaveBeenCalled();
  });
  it("renders a real engine snapshot, its approval target, event log and capability map", async () => {
    const control = vi.fn().mockResolvedValue(null);
    render(<AgentSessionIndicator api={makeApi(control)} snapshot={makeSnapshot(wire)}
      followAgent={false} onFollowAgentChange={vi.fn()} onSnapshot={vi.fn()} onError={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Agent session status" }));
    expect(screen.getByText("MCP connected and awaiting approval")).toBeVisible();
    expect(screen.getByRole("button", { name: "Agent session status" })).toHaveAccessibleDescription(/1 pending approval/);
    expect(within(screen.getByLabelText("Pending approval for review_result")).getByText(wire.approvals[0].summary)).toBeVisible();
    expect(screen.getByText("Result revision").nextElementSibling).toHaveTextContent(
      `${wire.approvals[0].result_id!.slice(0, 8)}, rev ${wire.approvals[0].revision_hash!.slice(0, 8)}`);
    fireEvent.click(screen.getByLabelText("Approve review_result"));
    await waitFor(() => expect(control).toHaveBeenCalledWith({ action: "approve_request", approval_id: wire.approvals[0].id }));
    expect(screen.getByText(wire.events[0].summary)).toBeInTheDocument();
    expect(screen.getByText(wire.capability_map.entries[0].summary)).toBeInTheDocument();
  });

  it("never displays a generated bundle as a connected client", () => {
    const snapshot = makeSnapshot({
      status: "configuration_ready",
      connected_count: 0,
    });
    render(
      <AgentSessionIndicator
        api={makeApi()}
        snapshot={snapshot}
        followAgent={false}
        onFollowAgentChange={vi.fn()}
        onSnapshot={vi.fn()}
        onError={vi.fn()}
      />,
    );
    const pill = screen.getByRole("button", { name: "Agent session status" });
    expect(pill).toHaveTextContent("Agent bundle ready (not connected)");
    fireEvent.click(pill);
    expect(
      within(screen.getByRole("region", { name: "Agent session and approvals" })).getByText("Agent bundle ready (not connected)"),
    ).toBeVisible();
    fireEvent.click(screen.getByText("Connection and permissions"));
    expect(screen.getByText("codex (not connected)")).toBeVisible();
    expect(screen.queryByText("Stop active job")).not.toBeInTheDocument();
  });

  it("handles live approval decisions, permission mode switching, and session controls", async () => {
    const approvalId = "1".repeat(32);
    const sessionId = "2".repeat(32);
    const policyHash = "d".repeat(64);
    const snapshot = makeSnapshot({
      status: "awaiting_approval",
      connected_count: 1,
      pending_approval_count: 1,
      policies: [
        {
          ...wire.policies[0],
          policy_sha256: policyHash,
          project_id: "e".repeat(32),
          schema: "loci.agent-policy/v5",
          permission_mode: "ask_approval",
          created_at: "2026-10-25T10:00:00Z",
          updated_at: "2026-10-25T10:00:00Z",
          revoked: false,
          bundle_name: "Loci agent access",
          client_id: "codex",

          operations: ["inspect_source", "submit_recipe"],
          actions: ["correct_result"],
          disclosures: ["geometry", "measurements", "previews"],
          source_ids: ["a".repeat(32)],
          state: "awaiting_approval",
        },
      ],
      sessions: [
        {
          ...wire.sessions[0],
          session_id: sessionId,
          policy_sha256: policyHash,
          project_id: "e".repeat(32),

          client_id: "codex-cli",
          client_version: "1.0.0",
          permission_mode: "ask_approval",
          state: "awaiting_approval",
          current_operation: "submit_recipe",
          active_job_id: "9".repeat(32),
          last_error: null,
          started_at: "2026-10-25T10:00:00Z",
          last_heartbeat_at: "2026-10-25T10:00:05Z",
          ended_at: null,
        },
      ],
      approvals: [
        {
          ...wire.approvals[0],
          id: approvalId,
          session_id: sessionId,
          policy_sha256: policyHash,
          project_id: "e".repeat(32),
          operation: "submit_recipe",
          action_name: "submit_recipe",
          request_hash: "7".repeat(64),
          source_id: "a".repeat(32),
          source_sha256: "b".repeat(64),
          result_id: null,
          revision_hash: null,
          display_revision: null,
          destination_name: null,
          summary: "Run classical segmentation on Fluorescence nuclei",
          parameters_summary: { threshold: 12 },
          state: "pending",
          decided_by: null,
          decision_reason: null,
          created_at: "2026-10-25T10:00:02Z",
          decided_at: null,
          consumed_at: null,
          expires_at: "2026-10-25T10:15:02Z",
        },
      ],
    });
    snapshot.jobs[0].owner = { policy_sha256: policyHash, session_id: sessionId };
    const controlAgentSession = vi.fn().mockResolvedValue(snapshot);
    const onSnapshot = vi.fn();
    const onFollowAgentChange = vi.fn();
    render(
      <AgentSessionIndicator
        api={makeApi(controlAgentSession)}
        snapshot={snapshot}
        followAgent={false}
        onFollowAgentChange={onFollowAgentChange}
        onSnapshot={onSnapshot}
        onError={vi.fn()}
      />,
    );

    const pill = screen.getByRole("button", { name: "Agent session status" });
    expect(pill).toHaveTextContent("Approval needed");
    expect(pill).toHaveAccessibleDescription(/1 pending approval/);
    fireEvent.click(pill);

    expect(
      screen.getByText("Run classical segmentation on Fluorescence nuclei"),
    ).toBeVisible();
    fireEvent.click(screen.getByText("Connection and permissions"));
    expect(screen.getByText("codex-cli 1.0.0")).toBeVisible();
    expect(screen.queryByText("Process")).not.toBeInTheDocument();

    fireEvent.click(screen.getByLabelText("Approve submit_recipe"));
    await waitFor(() =>
      expect(controlAgentSession).toHaveBeenCalledWith({
        action: "approve_request",
        approval_id: approvalId,
      }),
    );

    fireEvent.change(screen.getByLabelText("Agent permission mode"), {
      target: { value: "full_access" },
    });
    await waitFor(() =>
      expect(controlAgentSession).toHaveBeenCalledWith({
        action: "set_permission_mode",
        policy_sha256: policyHash,
        permission_mode: "full_access",
      }),
    );

    fireEvent.click(screen.getByText("Pause access"));
    await waitFor(() =>
      expect(controlAgentSession).toHaveBeenCalledWith({
        action: "pause_session",
        policy_sha256: policyHash,
      }),
    );

    fireEvent.click(screen.getByText("Stop active job"));
    await waitFor(() =>
      expect(controlAgentSession).toHaveBeenCalledWith({
        action: "stop_job",
        session_id: sessionId,
        job_id: "9".repeat(32),
      }),
    );

    fireEvent.click(screen.getByLabelText("Follow agent"));
    expect(onFollowAgentChange).toHaveBeenCalledWith(true);
  });

  it("dismisses from the keyboard and restores focus to the status control", () => {
    render(<AgentSessionIndicator api={makeApi()} snapshot={makeSnapshot({})}
      followAgent={false} onFollowAgentChange={vi.fn()} onSnapshot={vi.fn()} onError={vi.fn()} />);
    const trigger = screen.getByRole("button", { name: "Agent session status" });
    fireEvent.click(trigger);
    const close = screen.getByRole("button", { name: "Close agent session drawer" });
    expect(close).toHaveFocus();
    fireEvent.keyDown(close, { key: "Escape" });
    expect(screen.queryByLabelText("Agent session and approvals")).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it("marks stale connection state unavailable when refresh fails", () => {
    render(<AgentSessionIndicator api={makeApi()} snapshot={makeSnapshot({ status: "connected_idle", connected_count: 1 })}
      refreshError="Worker is unavailable. Retrying automatically." followAgent={false}
      onFollowAgentChange={vi.fn()} onSnapshot={vi.fn()} onError={vi.fn()} />);
    const trigger = screen.getByRole("button", { name: "Agent session status" });
    expect(trigger).toHaveTextContent("Agent status unavailable");
    expect(trigger).not.toHaveTextContent("connected, Idle");
    fireEvent.click(trigger);
    expect(screen.getByRole("alert")).toHaveTextContent("last received state");
  });

  it.each<[string | null, string]>([
    ["analysis_context", "Agent checking analysis access"],
    ["result_view", "Agent viewing a result image"],
    ["result", "Agent reading a saved result"],
    ["source_image", "Agent viewing the source image"],
    ["find_models", "Agent searching for models"],
    ["study_results", "Agent checking study results"],
    ["private/future_operation", "Agent working"],
    ["constructor", "Agent working"],
    [null, "Agent working"],
  ])("names %s consistently in the pill and workspace without exposing request text", (operation, label) => {
    const snapshot = makeSnapshot({ status: "executing", connected_count: 1, sessions: [{
      ...wire.sessions[0], state: "executing", policy_sha256: "d".repeat(64),
      current_operation: operation, current_target: { destination_name: "private filename" },
    }] });
    render(<AgentSessionIndicator api={makeApi()} snapshot={snapshot} followAgent={false}
      onFollowAgentChange={vi.fn()} onSnapshot={vi.fn()} onError={vi.fn()} />);
    const trigger = screen.getByRole("button", { name: "Agent session status" });
    expect(trigger).toHaveTextContent(label);
    expect(trigger).toHaveAccessibleDescription(label);
    fireEvent.click(trigger);
    const workspace = within(screen.getByRole("region", { name: "Agent workspace" }));
    expect(workspace.getByText(label)).toBeVisible();
    expect(workspace.queryByRole("heading", { name: "No agent plan yet" })).toBeNull();
    fireEvent.click(workspace.getByText("Connection and permissions"));
    expect(screen.queryByText(/private filename|private\/future_operation/)).toBeNull();
    if (operation === "analysis_context") {
      expect(workspace.getByText("Checking analysis access")).toBeVisible();
      fireEvent.click(workspace.getByText("Connection details"));
      expect(workspace.getByText(operation)).toBeVisible();
    }
  });

  it("ignores inactive calls and keeps approval and pause ahead of operation names", () => {
    const snapshot = makeSnapshot({ status: "executing", connected_count: 2, sessions: [
      { ...wire.sessions[0], state: "paused", current_operation: "result_view" },
      { ...wire.sessions[0], session_id: "2".repeat(32), state: "executing", current_operation: "analysis_context" },
    ] });
    const show = () => <AgentSessionIndicator api={makeApi()} snapshot={snapshot} followAgent={false}
      onFollowAgentChange={vi.fn()} onSnapshot={vi.fn()} onError={vi.fn()} />;
    const { rerender } = render(show());
    const trigger = screen.getByRole("button", { name: "Agent session status" });
    expect(trigger).toHaveAccessibleDescription("Agent checking analysis access");
    snapshot.agent_sessions!.sessions[0].state = "executing";
    rerender(show());
    expect(trigger).toHaveAccessibleDescription("Agent working");
    snapshot.agent_sessions!.status = "awaiting_approval";
    rerender(show());
    expect(trigger).toHaveAccessibleDescription("Approval needed");
    snapshot.agent_sessions!.status = "paused";
    rerender(show());
    expect(trigger).toHaveAccessibleDescription("Agent session paused");
    expect(trigger).toHaveClass("tone-warning");
  });

  it("shows the granted model between MCP calls and lets approval or loss of access take priority", () => {
    const jobId = "9".repeat(32), policy = "d".repeat(64), session = "2".repeat(32);
    const snapshot = makeSnapshot({ status: "connected_idle", connected_count: 1, sessions: [{
      ...wire.sessions[0], session_id: session, policy_sha256: policy, project_id: "e".repeat(32),
      state: "connected_idle", current_operation: null, active_job_id: null, owned_job_ids: [jobId],
    }] });
    const item = snapshot.jobs[0];
    item.operation = "specialist_predict";
    item.request = { task_request: { model_id: "n2v-sem-torch" } };
    snapshot.operations.specialist_predict = { summary: "Image prediction", mutates: true,
      agent_models: [{ id: "n2v-sem-torch", sha256: "f".repeat(64) }] };
    const show = () => <AgentSessionIndicator api={makeApi()} snapshot={snapshot} followAgent={false}
      onFollowAgentChange={vi.fn()} onSnapshot={vi.fn()} onError={vi.fn()} />;
    const { rerender } = render(show());
    const trigger = screen.getByRole("button", { name: "Agent session status" });
    expect(trigger).toHaveTextContent("MCP connected and idle");
    fireEvent.click(trigger);
    expect(screen.getByRole("heading", { name: "No agent plan yet" })).toBeVisible();
    item.owner = { policy_sha256: policy, session_id: session };
    rerender(show());
    expect(trigger).toHaveTextContent("Agent running Noise2Void for SEM, 50%");
    expect(trigger).toHaveAccessibleDescription("Agent running Noise2Void for SEM, 50%");
    expect(screen.queryByRole("heading", { name: "No agent plan yet" })).toBeNull();
    snapshot.agent_sessions!.status = "executing";
    snapshot.agent_sessions!.sessions[0].state = "executing";
    snapshot.agent_sessions!.sessions[0].current_operation = "result_view";
    rerender(show());
    expect(trigger).toHaveAccessibleDescription("Agent running Noise2Void for SEM, 50%");
    item.request = { task_request: { model_id: "private project name" } };
    item.progress = 0;
    rerender(show());
    expect(trigger).toHaveTextContent(/^Agent running image prediction$/);
    item.cancel_requested = true;
    rerender(show());
    expect(trigger).toHaveTextContent("Stopping image prediction");
    const state = snapshot.agent_sessions!;
    state.status = "awaiting_approval";
    rerender(show());
    expect(trigger).toHaveTextContent("Approval needed");
    state.status = "connected_idle";
    state.policies[0].revoked = true;
    rerender(show());
    expect(trigger).not.toHaveTextContent("prediction");
  });

  it("never offers a human or another policy's job as this session's active job", () => {
    const snapshot = makeSnapshot({ status: "connected_idle", connected_count: 1,
      sessions: [{ ...wire.sessions[0], session_id: "2".repeat(32), policy_sha256: "d".repeat(64), project_id: "e".repeat(32),
         client_id: "codex", client_version: null, permission_mode: "full_access", state: "connected_idle",
        current_operation: null, active_job_id: "9".repeat(32), last_error: null,
        started_at: "2026-10-25T10:00:00Z", last_heartbeat_at: "2026-10-25T10:00:00Z", ended_at: null }],
    });
    snapshot.jobs.push({ ...snapshot.jobs[0], id: "8".repeat(32),
      owner: { policy_sha256: "f".repeat(64), session_id: "3".repeat(32) } });
    render(<AgentSessionIndicator api={makeApi()} snapshot={snapshot} followAgent={false}
      onFollowAgentChange={vi.fn()} onSnapshot={vi.fn()} onError={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Agent session status" }));
    expect(screen.queryByText("Stop active job")).not.toBeInTheDocument();
  });

  it("passes exact activity targets to the host and restores focus after Escape within the timeline", () => {
    const target = { kind: "source" as const, id: "a".repeat(32), sha256: "b".repeat(64),
      selection: { x: 0, y: 0, width: 20, height: 20, c: 1, t: 0, z: 0, level: 0 } };
    const onOpenSource = vi.fn();
    render(<AgentSessionIndicator api={makeApi()} snapshot={makeSnapshot({ events: [{ ...wire.events[0], approval_id: null, targets: [target] }] })}
      followAgent={false} onFollowAgentChange={vi.fn()} onSnapshot={vi.fn()} onError={vi.fn()} onOpenSource={onOpenSource} />);
    const trigger = screen.getByRole("button", { name: "Agent session status" });
    fireEvent.click(trigger);
    const openSource = screen.getByRole("button", { name: `Open source ${target.id}` });
    openSource.focus();
    fireEvent.click(openSource);
    expect(onOpenSource).toHaveBeenCalledWith(target);
    fireEvent.keyDown(openSource, { key: "Escape" });
    expect(screen.queryByLabelText("Agent activity timeline")).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it("keeps expired requests in history without offering another approval decision", () => {
    const control = vi.fn();
    render(<AgentSessionIndicator api={makeApi(control)} snapshot={makeSnapshot({ approvals: [{ ...wire.approvals[0], state: "expired" }] })}
      followAgent={false} onFollowAgentChange={vi.fn()} onSnapshot={vi.fn()} onError={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Agent session status" }));
    fireEvent.click(screen.getByText("Past approval requests"));
    const record = screen.getByLabelText("Approval record for review_result");
    expect(within(record).getByText(wire.approvals[0].summary)).toBeVisible();
    expect(within(record).queryByRole("button", { name: /Approve|Deny/ })).not.toBeInTheDocument();
    expect(control).not.toHaveBeenCalled();
  });

  it("puts actionable decisions before recent work and connection detail, with controls before provenance", () => {
    render(<AgentSessionIndicator api={makeApi()} snapshot={makeSnapshot(wire)} followAgent={false}
      onFollowAgentChange={vi.fn()} onSnapshot={vi.fn()} onError={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Agent session status" }));
    const pending = screen.getByLabelText("Pending agent approvals");
    const timeline = screen.getByLabelText("Agent activity timeline");
    const connection = screen.getByText("Connection and permissions");
    expect(pending.compareDocumentPosition(timeline) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(timeline.compareDocumentPosition(connection) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const approve = within(pending).getByRole("button", { name: "Approve review_result" });
    const provenance = within(pending).getByText("Exact request and provenance");
    expect(approve).toBeVisible();
    expect(approve.compareDocumentPosition(provenance) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(provenance.parentElement).not.toHaveAttribute("open");
    expect(pending.querySelector(".agent-approval-expiry")).toBeVisible();
    expect(screen.getByRole("combobox", { name: "Agent permission mode" })).not.toBeVisible();
  });

});
