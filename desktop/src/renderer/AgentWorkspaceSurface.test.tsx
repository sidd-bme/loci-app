// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ResearchAgentSessionsSnapshot, ResearchSnapshot } from "../shared/research-contracts";
import { AgentWorkspaceSurface, EMPTY_AGENT_PRESENTATION, type AgentWorkspacePresentation } from "./AgentWorkspaceSurface";
import engineFixture from "./__fixtures__/agent-sessions-snapshot.json";

afterEach(cleanup);
const wire = engineFixture as ResearchAgentSessionsSnapshot;
function snapshot(): ResearchSnapshot {
  return { project: { project_id: "e".repeat(32), title: "Shared study" }, sources: [], results: [], samples: [],
    recipes: [], displays: [], selections: [], jobs: [], operations: {}, agent_sessions: structuredClone(wire) };
}
const base = { followAgent: false, onFollowAgentChange: vi.fn(), onError: vi.fn() };

describe("Shared agent workspace surface", () => {
  it("provides an empty setup entry without claiming a connection or issuing a command", () => {
    const value = snapshot(); delete value.agent_sessions;
    const configure = vi.fn(), control = vi.fn();
    render(<AgentWorkspaceSurface {...base} snapshot={value} onConfigureAccess={configure} onControl={control} host="detached" />);
    expect(screen.getByRole("heading", { name: "Agent workspace" })).toBeVisible();
    expect(screen.getByText("Shared study")).toBeVisible();
    expect(screen.getByText("No active agent")).toBeVisible();
    expect(screen.queryByText("Configure access")).toBeNull();
    expect(screen.queryByText("Open an image to connect an assistant.")).toBeNull();
    fireEvent.click(within(screen.getByRole("region", { name: "No agent plan" })).getByRole("button", { name: "Connect an assistant" }));
    expect(configure).toHaveBeenCalledOnce();
    expect(control).not.toHaveBeenCalled();
  });

  it("does not point at an unavailable image-specific connection editor", () => {
    const value = snapshot(); delete value.agent_sessions;
    render(<AgentWorkspaceSurface {...base} snapshot={value} host="docked" />);
    expect(screen.getByText("Open an image to connect an assistant.")).toBeVisible();
    expect(screen.queryByText("Connect an assistant")).toBeNull();
    expect(screen.queryByText("Configure access")).toBeNull();
  });

  it("shows a declared client once without repeating the protocol as its name", () => {
    const value = snapshot(), sessions = value.agent_sessions!;
    sessions.status = "connected_idle";
    sessions.connected_count = 1;
    sessions.pending_approval_count = 0;
    sessions.approvals = [];
    sessions.sessions = [{ ...sessions.sessions[0], state: "connected_idle", current_operation: null, client_id: "mcp" }];
    const show = () => <AgentWorkspaceSurface {...base} snapshot={value} host="docked" />;
    const { rerender } = render(show());
    expect(screen.getByText("MCP connected and idle")).toBeVisible();
    expect(screen.queryByTitle("mcp (declared client)")).toBeNull();
    sessions.sessions[0].client_id = "Codex";
    rerender(show());
    expect(screen.getByTitle("Codex (declared client)")).toHaveTextContent("Codex");
  });

  it("keeps setup help until the first action, then gives Overview to recent work", () => {
    const value = snapshot();
    const sessions = value.agent_sessions!;
    const client = { ...sessions.sessions[0], state: "connected_idle" as const, current_operation: null };
    sessions.status = "configuration_ready";
    sessions.sessions = [];
    sessions.connected_count = sessions.pending_approval_count = 0;
    sessions.approvals = [];
    sessions.events = wire.events.filter(event => event.kind === "access_bundle_created");
    sessions.policies[0].operations = ["agent_task_write", "result_view"];
    const show = () => <AgentWorkspaceSurface {...base} snapshot={value} host="detached" />;
    const { rerender } = render(show());
    expect(screen.getByText(/Open your saved setup/)).toBeVisible();
    sessions.status = "connected_idle";
    sessions.connected_count = 1;
    sessions.sessions = [client];
    sessions.events = wire.events.filter(event => !event.operation);
    rerender(show());
    expect(screen.getByText(/Ask your connected assistant to share a plan/)).toBeVisible();

    sessions.events = [{ ...wire.events[0], kind: "operation_inspected", operation: "result_view",
      approval_id: null, summary: "Inspected result_view." }, ...sessions.events];
    rerender(show());
    expect(screen.getByRole("heading", { name: "Recent work" })).toBeVisible();
    expect(screen.queryByRole("region", { name: "No agent plan" })).toBeNull();
    expect(screen.getByText("Result image")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Plan & evidence" }));
    expect(screen.getByRole("heading", { name: "No agent plan yet" })).toBeVisible();
    expect(screen.getByText(/Ask your connected assistant to share a plan/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Overview" }));
    expect(screen.queryByRole("heading", { name: "No agent plan yet" })).toBeNull();
    expect(screen.getByText("Result image")).toBeVisible();
  });

  it("keeps access setup reachable with historical work and no remaining grant", () => {
    const value = snapshot();
    value.agent_sessions = { ...wire, status: "none", sessions: [], policies: [], connected_count: 0,
      pending_approval_count: 0, approvals: [], events: [{ ...wire.events[0], kind: "operation_submitted",
        operation: "specialist_predict", summary: "Submitted specialist_predict.", approval_id: null }] };
    const configure = vi.fn();
    render(<AgentWorkspaceSurface {...base} snapshot={value} onConfigureAccess={configure} />);
    expect(screen.queryByRole("region", { name: "No agent plan" })).toBeNull();
    expect(screen.getByText("Submitted")).toBeVisible();
    fireEvent.click(screen.getByText("Connection and permissions"));
    fireEvent.click(screen.getByRole("button", { name: "Configure access" }));
    expect(configure).toHaveBeenCalledOnce();
  });

  it("identifies a saved table grant and keeps its mode read only while allowing revocation", () => {
    const value = snapshot();
    const digest = "a".repeat(64);
    const sessions = value.agent_sessions!;
    sessions.policies = [{ ...sessions.policies[0], schema: "loci.agent-policy/v10", source_ids: [],
      saved_table_sha256: digest, permission_mode: "inspect_only", actions: ["experiment_observations_get"],
      operations: ["inspect_action", "validate_action"], disclosures: ["measurements"] }];
    render(<AgentWorkspaceSurface {...base} snapshot={value} onControl={vi.fn()} />);
    fireEvent.click(screen.getByText("Connection and permissions"));
    fireEvent.click(screen.getByText("Granted scope"));
    expect(screen.getByText("Saved Cells table only")).toBeVisible();
    expect(screen.getByText(digest)).toBeVisible();
    expect(screen.getByRole("combobox", { name: "Agent permission mode" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Revoke access" })).toBeEnabled();
  });

  it("shows the granted wells and expiry without offering elevated access", () => {
    const value = snapshot();
    const sessions = value.agent_sessions!;
    sessions.policies = [{ ...sessions.policies[0], schema: "loci.agent-policy/v12", source_ids: [],
      instrument_view: { sha256: "b".repeat(64), view_sha256: "c".repeat(64), revision: 7 },
      instrument_selection: { reading: 14, compare: 2, plate_size: 96 },
      expires_at: "2026-01-01T01:02:03+00:00", permission_mode: "inspect_only",
      actions: ["instrument_comparison_get"], operations: ["inspect_action", "validate_action"],
      disclosures: ["measurements"] }];
    render(<AgentWorkspaceSurface {...base} snapshot={value} onControl={vi.fn()} />);
    fireEvent.click(screen.getByText("Connection and permissions"));
    expect(screen.getByText("B3 and A3")).toBeVisible();
    const policy = screen.getByLabelText(`Agent policy ${sessions.policies[0].bundle_name}`);
    expect(within(policy).getByText("Expires")).toBeVisible();
    fireEvent.click(screen.getByText("Granted scope"));
    expect(screen.getByText("Revision 7")).toBeVisible();
    expect(screen.getByText("c".repeat(64))).toBeVisible();
    expect(screen.getByRole("combobox", { name: "Agent permission mode" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Revoke access" })).toBeEnabled();
  });

  it("identifies group-only access without offering the full time series or elevated access", () => {
    const value = snapshot(), sessions = value.agent_sessions!;
    sessions.policies = [{ ...sessions.policies[0], schema: "loci.agent-policy/v13", source_ids: [],
      instrument_view: { sha256: "b".repeat(64), view_sha256: "c".repeat(64), revision: 7, scope: "plate-groups" },
      instrument_selection: { reference_group: "2", round: 2, wells: 5, omitted: 1 },
      expires_at: "2026-01-01T01:02:03+00:00", permission_mode: "inspect_only",
      actions: ["instrument_comparison_get"], operations: ["inspect_action", "validate_action"],
      disclosures: ["measurements"] }];
    render(<AgentWorkspaceSurface {...base} snapshot={value} onControl={vi.fn()} />);
    fireEvent.click(screen.getByText("Connection and permissions"));
    expect(screen.getByText("Group 1 − Group 2, round 2, 5 wells (1 omitted)")).toBeVisible();
    fireEvent.click(screen.getByText("Granted scope"));
    expect(screen.getByText(/Each group well, including omissions/)).toBeVisible();
    expect(screen.queryByText(/All points/)).toBeNull();
    expect(screen.getByRole("combobox", { name: "Agent permission mode" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Revoke access" })).toBeEnabled();
  });

  it("identifies a read-only assay and its activity without exposing the specimen layout", () => {
    const value = snapshot(), sessions = value.agent_sessions!;
    sessions.policies = [{ ...sessions.policies[0], schema: "loci.agent-policy/v14", source_ids: [],
      instrument_view: { sha256: "b".repeat(64), view_sha256: "c".repeat(64), revision: 7, scope: "plate-assay" },
      instrument_selection: { assay: true, signal: 6, wells: 48, omitted: 3, unit: "nM", weighting: "level",
        background: "mean", settings: { excitation_nm: 485, emission_nm: 525, gain: 70, direction: "TOP" } },
      expires_at: "2026-01-01T01:02:03+00:00", permission_mode: "inspect_only",
      actions: ["plate_assay_get"], operations: ["inspect_action", "validate_action"], disclosures: ["measurements"] }];
    sessions.events = [{ ...wire.events[0], kind: "operation_inspected", operation: "plate_assay_get",
      approval_id: null, summary: "Prepared saved plate assay page." }];
    render(<AgentWorkspaceSurface {...base} snapshot={value} onControl={vi.fn()} />);
    expect(screen.getByText("Plate assay results")).toBeVisible();
    fireEvent.click(screen.getByText("Connection and permissions"));
    expect(screen.getByText(/Plate assay, signal 6 .*Gain 70.*48 assigned wells .*3 omitted.*nM/)).toBeVisible();
    fireEvent.click(screen.getByText("Granted scope"));
    expect(screen.getByText(/Assigned wells including omitted readings/)).toBeVisible();
    expect(screen.getByText("Revision 7")).toBeVisible();
    expect(screen.getByRole("combobox", { name: "Agent permission mode" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Revoke access" })).toBeEnabled();
  });

  it("shows the live client and its error when a newer client disconnected", () => {
    const value = snapshot();
    const sessions = value.agent_sessions!;
    const live = { ...sessions.sessions[0], client_id: "Live host", client_version: "2", last_error: "Live issue" };
    sessions.sessions = [{ ...live, session_id: "f".repeat(32), client_id: "Old host",
      state: "disconnected", last_error: "Old issue" }, live];
    render(<AgentWorkspaceSurface {...base} snapshot={value} />);
    fireEvent.click(screen.getByText("Connection and permissions"));
    expect(screen.getByText("Live host 2")).toBeVisible();
    expect(screen.getByText("Live issue")).toBeVisible();
    expect(screen.queryByText("Old issue")).toBeNull();
  });

  it.each([
    ["Access expired", "Expired"],
    ["Saved instrument view changed", "View changed"],
    ["Access stays with the original study. Create a new grant for this copy.", "Original study only"],
    ["Unrecognized text", "Revoked"],
  ])("shows %s without offering to resume the ended grant", (reason, label) => {
    const value = snapshot();
    const sessions = value.agent_sessions!;
    sessions.policies = [{ ...sessions.policies[0], revoked: true, revoke_reason: reason, state: "disconnected" }];
    sessions.status = "disconnected";
    sessions.sessions = []; sessions.approvals = [];
    sessions.connected_count = sessions.pending_approval_count = 0;
    render(<AgentWorkspaceSurface {...base} snapshot={value} onControl={vi.fn()} />);
    fireEvent.click(screen.getByText("Connection and permissions"));
    expect(screen.getByText(label)).toBeVisible();
    expect(screen.queryByRole("button", { name: "Resume access" })).toBeNull();
    expect(screen.queryByRole("combobox", { name: "Agent permission mode" })).toBeNull();
  });

  it("blocks every permission-changing control when the snapshot is stale", () => {
    const control = vi.fn();
    render(<AgentWorkspaceSurface {...base} snapshot={snapshot()} onControl={control} refreshError="Connection to the study is unavailable." />);
    expect(screen.getByRole("button", { name: `Approve ${wire.approvals[0].operation}` })).toBeDisabled();
    expect(screen.getByRole("switch", { name: "Follow agent" })).toBeDisabled();
    fireEvent.click(screen.getByText("Connection and permissions"));
    expect(screen.getByRole("combobox", { name: "Agent permission mode" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Revoke access" })).toBeDisabled();
    expect(control).not.toHaveBeenCalled();
  });

  it.each(["docked", "detached"] as const)("keeps the exact pending decision available in any %s section", async (host) => {
    const control = vi.fn().mockResolvedValue(true);
    render(<AgentWorkspaceSurface {...base} snapshot={snapshot()} onControl={control} host={host} />);
    const approvalName = `Approve ${wire.approvals[0].operation}`;
    for (const name of ["Plan & evidence", "Activity", "Approvals", "Overview"]) {
      const section = screen.getByRole("button", { name });
      fireEvent.click(section);
      expect(section).toHaveAttribute("aria-pressed", "true");
      expect(screen.getByRole("button", { name: approvalName })).toBeVisible();
    }
    fireEvent.click(screen.getByRole("button", { name: "Activity" }));
    fireEvent.click(screen.getByRole("button", { name: "Review request" }));
    expect(screen.getByRole("heading", { name: "Pending approvals (1)" })).toHaveFocus();
    const approval = screen.getByRole("region", { name: "Pending agent approvals" });
    expect(within(approval).getByText(`${wire.approvals[0].client_id} (declared identity)`, { selector: ".agent-approval-card > dl > dd" })).toBeVisible();
    expect(within(approval).getByText(wire.approvals[0].operation)).toBeVisible();
    expect(within(approval).getByText(/subject to scope and revision checks/)).toBeVisible();
    expect(control).not.toHaveBeenCalled();
    fireEvent.click(within(approval).getByRole("button", { name: `Deny ${wire.approvals[0].operation}` }));
    await waitFor(() => expect(control).toHaveBeenCalledExactlyOnceWith({ action: "deny_request", approval_id: wire.approvals[0].id }));
  });

  it("opens existing permission settings without changing the declared mode or scope", () => {
    const control = vi.fn();
    render(<AgentWorkspaceSurface {...base} snapshot={snapshot()} onControl={control} />);
    expect(screen.getByText(wire.sessions[0].client_id)).toBeVisible();
    const chip = screen.getByRole("button", { name: "Connection and permissions, Ask for approval" });
    fireEvent.click(chip);
    expect(screen.getByText("Connection and permissions")).toHaveFocus();
    expect(screen.getByRole("combobox", { name: "Agent permission mode" })).toHaveValue("ask_approval");
    expect(control).not.toHaveBeenCalled();
  });

  it("expires acknowledgments after the command finishes and retains errors", () => {
    vi.useFakeTimers();
    try {
      const feedback = { kind: "status", message: "Approval decision recorded." } as const;
      const props = { ...base, snapshot: snapshot() };
      const view = render(<AgentWorkspaceSurface {...props} feedback={feedback} commandBusy />);
      act(() => { vi.advanceTimersByTime(3000); });
      expect(screen.getByText(feedback.message)).toBeVisible();
      view.rerender(<AgentWorkspaceSurface {...props} feedback={feedback} />);
      act(() => { vi.advanceTimersByTime(3000); });
      expect(screen.queryByText(feedback.message)).not.toBeInTheDocument();
      view.rerender(<AgentWorkspaceSurface {...props} feedback={{ kind: "error", message: "Approval is unavailable." }} />);
      act(() => { vi.advanceTimersByTime(3000); });
      expect(screen.getByRole("alert")).toHaveTextContent("Approval is unavailable.");
    } finally { vi.useRealTimers(); }
  });

  it("retains unsaved plan edits while changing sections and remounting into another host", async () => {
    const value = snapshot();
    value.agent_sessions!.tasks = [{ id: "task-a", revision: 3, policy_sha256: wire.policies[0].policy_sha256,
      session_id: wire.sessions[0].session_id, client_id: "Codex", created_at: "2026-11-07", updated_at: "2026-11-07", updated_by: "agent",
      goal: "Inspect the source", state: "active", stale: false, targets: [], assessments: [],
      steps: [{ id: "step-a", title: "Inspect source", state: "planned", note: "", targets: [] }] }];
    const control = vi.fn().mockResolvedValue(true);
    function Host() {
      const [presentation, setPresentation] = useState<AgentWorkspacePresentation>(EMPTY_AGENT_PRESENTATION);
      const [detached, setDetached] = useState(false);
      return <><button onClick={() => setDetached(current => !current)}>Move host</button>
        <AgentWorkspaceSurface key={String(detached)} {...base} snapshot={value} onControl={control}
          host={detached ? "detached" : "docked"} presentation={presentation} onPresentationChange={setPresentation} /></>;
    }
    render(<Host />);
    fireEvent.click(screen.getByRole("button", { name: "Edit plan" }));
    fireEvent.change(screen.getByLabelText("Goal"), { target: { value: "My exact unsaved plan" } });
    fireEvent.click(screen.getByRole("button", { name: "Activity" }));
    expect(screen.queryByRole("textbox", { name: "Goal" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Move host" }));
    fireEvent.click(screen.getByRole("button", { name: "Plan & evidence" }));
    expect(screen.getByLabelText("Goal")).toHaveValue("My exact unsaved plan");
    fireEvent.click(screen.getByRole("button", { name: "Save plan" }));
    expect(control).toHaveBeenCalledWith({ action: "edit_task", task_id: "task-a", expected_revision: 3,
      goal: "My exact unsaved plan", steps: [{ id: "step-a", title: "Inspect source" }] });
    await waitFor(() => expect(screen.queryByRole("form", { name: "Edit agent plan" })).not.toBeInTheDocument());
  });

  it("reports command rejection without manufacturing approval or execution state", async () => {
    const report = vi.fn(), control = vi.fn().mockRejectedValue(new Error("The request expired."));
    render(<AgentWorkspaceSurface {...base} onError={report} snapshot={snapshot()} onControl={control} />);
    fireEvent.click(screen.getByRole("button", { name: `Approve ${wire.approvals[0].operation}` }));
    await waitFor(() => expect(report).toHaveBeenCalledWith("The request expired."));
    expect(screen.getByRole("button", { name: `Approve ${wire.approvals[0].operation}` })).toBeEnabled();
    expect(screen.getByText("Single-use approval")).toBeVisible();
  });
});
