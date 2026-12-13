// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  ResearchAgentPolicyRecord, ResearchAgentSessionRecord, ResearchAgentSessionsSnapshot, ResearchSnapshot,
} from "../shared/research-contracts";
import AgentSettings from "./AgentSettings";

afterEach(cleanup);
const project = { project_id: "sensitive-project-id", title: "Plate 1" };
const time = "2026-10-15T14:30:00Z";
const policy = {
  project_id: project.project_id, policy_sha256: "sensitive-grant", schema: "loci.agent-policy/v5",
  permission_mode: "ask_approval", initial_permission_mode: "ask_approval", created_at: time, updated_at: time,
  paused: false, revoked: false, revoke_reason: null, client_id: "codex", identity_assurance: "declared",
  bundle_name: "/sensitive/bundle", has_export_grant: true, allow_agent_review: false, operations: [],
  actions: [], disclosures: ["previews", "measurements"], source_ids: ["sensitive-image"], state: "configuration_ready",
  expires_at: "2030-09-10T09:30:00Z",
} satisfies ResearchAgentPolicyRecord;
const session: ResearchAgentSessionRecord = {
  session_id: "sensitive-session", project_id: project.project_id, policy_sha256: policy.policy_sha256,
  state: "connected_idle", client_id: "codex", client_version: null, identity_assurance: "declared",
  permission_mode: "ask_approval", bundle_name: "sensitive-bundle", current_operation: null, current_target: null,
  active_job_id: null, active_approval_id: null, owned_job_ids: [], recent_result_ids: [], tool_calls_count: 1,
  last_operation: "sensitive-operation", last_error: "/sensitive/study", disconnect_reason: null,
  started_at: time, last_heartbeat_at: time, updated_at: time, ended_at: null,
};
function study(overrides: Partial<ResearchAgentSessionsSnapshot> = {}) {
  const agent_sessions: ResearchAgentSessionsSnapshot = {
    schema: "loci.agent-sessions/v1", status: "configuration_ready", connected_count: 0, pending_approval_count: 0,
    policies: [policy], sessions: [], approvals: [], events: [], capability_map: {
      schema: "loci.agent-capability-map/v1", entries: [],
      counts: { supported_via_mcp: 0, supported_with_grant: 0, gui_only_gap: 0, total: 0 },
    }, ...overrides,
  };
  return { project, agent_sessions };
}
function connectedStudy(): ResearchSnapshot {
  return { ...study({
    policies: [{ ...policy, state: "connected_idle" }], sessions: [session], connected_count: 1, status: "connected_idle",
  }), sources: [], results: [], jobs: [], samples: [], selections: [], operations: {}, recipes: [], displays: [] };
}
const check = () => fireEvent.click(screen.getByRole("button", { name: "Check connection" }));

describe("Agents in Settings", () => {
  it("offers client-specific offline instructions on the launcher without calling the study or requesting access", () => {
    const getSnapshot = vi.fn();
    const onOpenPermissions = vi.fn();
    render(<AgentSettings api={{ getSnapshot }} onOpenPermissions={onOpenPermissions} />);
    expect(screen.getByText("No study open")).toBeVisible();
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByText(/trust prompt/)).toBeVisible();
    const client = screen.getByRole("combobox", { name: "Set up a client" });
    fireEvent.change(client, { target: { value: "antigravity" } });
    expect(screen.getByText(/New Project, then Add Folder/)).toBeVisible();
    fireEvent.change(client, { target: { value: "claude" } });
    expect(screen.getByText(/mcp-config.json/)).toBeVisible();
    expect(screen.getByText(/thumbnails/)).toBeVisible();
    expect(onOpenPermissions).not.toHaveBeenCalled();
    expect(getSnapshot).not.toHaveBeenCalled();
  });

  it("shows setup and current study scope, keeps live sessions distinct, and routes permissions by study ID", async () => {
    const onOpenPermissions = vi.fn();
    const getSnapshot = vi.fn().mockResolvedValue(connectedStudy());
    render(<AgentSettings study={study()} api={{ getSnapshot }} onOpenPermissions={onOpenPermissions} />);
    expect(screen.getByText("Plate 1")).toBeVisible();
    expect(screen.getByRole("status")).toHaveTextContent("No client connected");
    expect(screen.getByText("Codex (Setup ready)")).toBeVisible();
    expect(screen.getByText(/1 source. Shares image previews, measurements/)).toBeVisible();
    expect(screen.getByText(/approved export folder/)).toBeVisible();
    expect(screen.getByText("Ask for approval")).toBeVisible();
    expect(screen.getByText(/2030/)).toBeVisible();
    check();
    expect(await screen.findByText("Checked locally. 1 connected session")).toBeVisible();
    expect(screen.getByText("Codex (Connected)")).toBeVisible();
    expect(getSnapshot).toHaveBeenCalledTimes(1);
    expect(onOpenPermissions).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Open study permissions" }));
    expect(onOpenPermissions).toHaveBeenCalledWith(project.project_id);
  });

  it("reports only matching live sessions and local counts. Free text never enters diagnostics", () => {
    const { container } = render(<AgentSettings study={study({
      sessions: [session, { ...session, project_id: "sensitive-other" }, { ...session, ended_at: time },
        { ...session, policy_sha256: "revoked" }],
      connected_count: 4,
      policies: [{ ...policy, client_id: "/sensitive/client", state: "paused", paused: true },
        { ...policy, policy_sha256: "revoked", revoked: true }, { ...policy, project_id: "sensitive-other" }],
      events: [
        { id: "event", actor: "user", summary: "sensitive-event", timestamp: time, kind: "session_connected",
          session_id: session.session_id, policy_sha256: policy.policy_sha256, approval_id: null, operation: null },
        { id: "other", actor: "user", summary: "sensitive-text", timestamp: "2027-01-01T00:00:00Z", kind: "unknown",
          session_id: null, policy_sha256: "sensitive-other", approval_id: null, operation: null },
      ],
    })} />);
    expect(screen.getByText("MCP client (Connected, paused)")).toBeVisible();
    expect(container.querySelector("time")).toHaveAttribute("datetime", time);
    fireEvent.click(screen.getByText("Connection diagnostics"));
    const diagnostics = screen.getByRole("textbox", { name: "Redacted diagnostics" }) as HTMLTextAreaElement;
    expect(diagnostics.readOnly).toBe(true);
    expect(diagnostics.value).toContain("Connected sessions = 1");
    expect(diagnostics.value).toContain("Paused grants = 1");
    expect(diagnostics.value).not.toMatch(/sensitive|Plate 1|2030/);
    expect(container.textContent).not.toMatch(/sensitive/);
  });

  it("distinguishes expired grants and a read-only saved table without inferring source access", () => {
    const { expires_at: _legacy, ...withoutExpiry } = policy;
    render(<AgentSettings study={study({ policies: [
      { ...withoutExpiry, permission_mode: "inspect_only", saved_table_sha256: "sensitive-table",
        source_ids: [], disclosures: ["measurements"], has_export_grant: false },
      { ...policy, policy_sha256: "expired", revoked: true, revoke_reason: "Access expired" },
    ] })} />);
    expect(screen.getByText("Unavailable")).toBeVisible();
    expect(screen.getByText("Inspect only")).toBeVisible();
    expect(screen.getByText(/One saved Cells table/)).toBeVisible();
    fireEvent.change(screen.getByRole("combobox", { name: "Access grant" }), { target: { value: "expired" } });
    expect(screen.getByText("Codex (Expired)")).toBeVisible();
    expect(screen.queryByText("Input scope")).toBeNull();
  });

  it("does not reuse a stale session after a failed check or expose the raw error", async () => {
    const getSnapshot = vi.fn().mockRejectedValueOnce(new Error("/sensitive/error")).mockResolvedValueOnce(study());
    const { container } = render(<AgentSettings study={connectedStudy()} api={{ getSnapshot }} />);
    check();
    expect(await screen.findByText(/Couldn’t read/)).toBeVisible();
    expect(container.textContent).not.toMatch(/sensitive|1 connected session/);
    check();
    expect(await screen.findByText("Checked locally. No client connected")).toBeVisible();
  });

  it("refuses a response for a different study and removes the old permission shortcut", async () => {
    const getSnapshot = vi.fn().mockResolvedValue({ ...connectedStudy(), project: { project_id: "other", title: "Next" } });
    render(<AgentSettings study={study()} api={{ getSnapshot }} onOpenPermissions={vi.fn()} />);
    check();
    expect(await screen.findByText("Study changed")).toBeVisible();
    expect(screen.queryByText(/Open study permissions|Next|Plate 1/)).toBeNull();
  });

  it("keeps a newer grant visible if an old check fails after the record changes", async () => {
    let reject!: () => void;
    const getSnapshot = vi.fn().mockImplementation(() => new Promise<ResearchSnapshot>((_, fail) => { reject = fail; }));
    const api = { getSnapshot };
    const { rerender } = render(<AgentSettings study={study()} api={api} />);
    check();
    expect(screen.getByRole("button", { name: "Check connection" })).toBeDisabled();
    const next = connectedStudy();
    rerender(<AgentSettings study={next} api={api} />);
    await act(async () => reject());
    expect(screen.getByRole("status")).toHaveTextContent("1 connected session");
    expect(screen.getByRole("button", { name: "Check connection" })).toBeEnabled();
  });

  it("honours indefinite access and defaults to the declared client’s setup instructions", () => {
    const grant = { ...policy, expires_at: null, client_id: "claude", allow_agent_review: true };
    render(<AgentSettings study={study({ policies: [grant] })} />);
    expect(screen.getByText("No expiry set")).toBeVisible();
    expect(screen.getByRole("combobox", { name: "Set up a client" })).toHaveValue("claude");
    expect(screen.getByText(/Result review granted/)).toBeVisible();
  });

  it("discards delayed checks after switching studies and ignores older checks after a fresh session snapshot", async () => {
    let resolve!: (result: ResearchSnapshot) => void;
    const getSnapshot = vi.fn().mockImplementation(() => new Promise<ResearchSnapshot>(finish => { resolve = finish; }));
    const api = { getSnapshot };
    const { rerender } = render(<AgentSettings study={study()} api={api} />);
    check();
    rerender(<AgentSettings study={study({ policies: [] })} api={api} />);
    await act(async () => resolve(connectedStudy()));
    expect(screen.getByRole("status")).toHaveTextContent("No active grants");
    check();
    rerender(<AgentSettings study={{ ...study(), project: { title: "Next", project_id: "next" } }} api={api} />);
    await act(async () => resolve(connectedStudy()));
    expect(screen.getByRole("status")).toHaveTextContent("No active grants");
    expect(screen.getByText("Next")).toBeVisible();
    expect(screen.queryByText("Plate 1")).toBeNull();
  });
});
