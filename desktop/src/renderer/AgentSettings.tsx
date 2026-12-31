import { useId, useLayoutEffect, useRef, useState } from "react";
import type {
  ResearchAgentPolicyRecord, ResearchAgentSessionsSnapshot, ResearchDesktopApi, ResearchSnapshot,
} from "../shared/research-contracts";
import { selectionLabel } from "../shared/instrument";
import { endedAccessLabel } from "./agent-permissions";
import "./AgentSettings.css";

export interface AgentSettingsProps {
  study?: Pick<ResearchSnapshot, "project" | "agent_sessions"> | null;
  api?: Pick<ResearchDesktopApi, "getSnapshot">;
  onOpenPermissions?: (projectId: string) => void;
  active?: boolean;
}

const clients = [
  { id: "codex", label: "Codex", instruction: "Open the generated workspace as a local project in Codex. Review the trust prompt and start a new chat." },
  { id: "antigravity", label: "Antigravity", instruction: "In Antigravity, choose New Project, then Add Folder. Select only the generated workspace and review the connection prompts." },
  { id: "claude", label: "Claude Desktop", instruction: "In Claude Desktop’s developer settings, add the loci-research entry from the generated mcp-config.json and restart Claude." },
];
const categories = new Map([
  ["geometry", "geometry"], ["source_names", "source names"], ["previews", "image previews"],
  ["measurements", "measurements"], ["provenance", "provenance"], ["agent_metadata", "analysis context"],
]);
const modes = new Map([
  ["inspect_only", "Inspect only"], ["ask_approval", "Ask for approval"], ["full_access", "Full access within this grant"],
]);
const live = new Set(["connected_idle", "executing", "awaiting_approval", "paused"]);
const localDate = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

function dateLabel(value: string | undefined) {
  const time = value ? Date.parse(value) : NaN;
  return Number.isFinite(time) ? localDate.format(time) : "Unavailable";
}

function clientName(name: string) {
  return clients.find(item => item.id === name.toLowerCase())?.label ?? "MCP client";
}

function grantStatus(policy: ResearchAgentPolicyRecord, connected: boolean) {
  if (policy.revoked) return endedAccessLabel(policy.revoke_reason);
  if (policy.paused || policy.state === "paused") return connected ? "Connected, paused" : "Paused";
  if (connected) {
    if (policy.state === "awaiting_approval") return "Waiting for approval";
    return policy.state === "executing" ? "Working" : "Connected";
  }
  if (policy.state === "configuration_ready") return "Setup ready";
  if (policy.state === "failed") return "Connection failed";
  if (policy.state === "interrupted") return "Interrupted";
  return "Disconnected";
}

// A setup folder does not imply a live client. Match the study and grant before
// counting connections. Do not display free-text events, paths or client errors.
function connectionSummary(snapshot: ResearchAgentSessionsSnapshot, projectId: string) {
  const sessions = new Map<string, number>();
  for (const session of snapshot.sessions) {
    if (session.project_id === projectId && !session.ended_at && live.has(session.state)) {
      sessions.set(session.policy_sha256, (sessions.get(session.policy_sha256) ?? 0) + 1);
    }
  }
  const activity = new Map<string, string>();
  for (const event of snapshot.events) {
    if (!event.policy_sha256 || !Number.isFinite(Date.parse(event.timestamp))) continue;
    const previous = activity.get(event.policy_sha256);
    if (!previous || Date.parse(previous) < Date.parse(event.timestamp)) activity.set(event.policy_sha256, event.timestamp);
  }
  const grants = snapshot.policies.filter(policy => policy.project_id === projectId).map(policy => {
    const count = policy.revoked ? 0 : sessions.get(policy.policy_sha256) ?? 0;
    return { policy, count, status: grantStatus(policy, count > 0), last: activity.get(policy.policy_sha256) };
  }).sort((a, b) => Number(b.count > 0) - Number(a.count > 0) ||
    Number(a.policy.revoked) - Number(b.policy.revoked) || b.policy.created_at.localeCompare(a.policy.created_at));
  const connected = grants.reduce((sum, grant) => sum + grant.count, 0);
  const enabled = grants.filter(({ policy }) => !policy.revoked);
  const description = connected ? `${connected} connected session${connected === 1 ? "" : "s"}`
    : enabled.length ? "No client connected" : "No active grants";
  // Keep diagnostics an allowlist of labels and locally counted values only.
  const diagnostics = [
    "Loci MCP session check", `Connected sessions = ${connected}`, `Unrevoked grants = ${enabled.length}`,
    `Paused grants = ${enabled.filter(({ policy }) => policy.paused).length}`,
    `Interrupted grants = ${enabled.filter(({ policy }) => policy.state === "interrupted").length}`,
  ].join("\n");
  return { grants, description, diagnostics };
}

function GrantDetails({ grant }: { grant: ReturnType<typeof connectionSummary>["grants"][number] }) {
  const { policy, status, last } = grant;
  const inputs = policy.instrument_view ? selectionLabel(policy.instrument_selection) + (policy.instrument_selection?.trace || policy.instrument_view.scope ? "" : " only")
    : policy.boundary_sha256 ? "Q20 totals from one saved comparison"
    : policy.saved_table_sha256 ? "One saved Cells table"
    : `${policy.source_ids.length} source${policy.source_ids.length === 1 ? "" : "s"}`;
  const disclosures = policy.disclosures.map(key => categories.get(key) ?? "other data").join(", ");
  const expiry = policy.expires_at === null ? "No expiry set" : dateLabel(policy.expires_at);
  return <dl className="agent-settings-facts">
    <div><dt>Client</dt><dd>{clientName(policy.client_id)} ({status})</dd></div>
    <div><dt>Last activity</dt><dd>{last ? <time dateTime={last}>{dateLabel(last)}</time> : "No recorded events"}</dd></div>
    <div><dt>Access</dt><dd>{policy.revoked ? status : modes.get(policy.permission_mode) ?? "Check permissions"}
      {!policy.revoked && policy.allow_agent_review && ". Result review granted"}</dd></div>
    <div><dt>Grant expiry</dt><dd>{expiry}</dd></div>
    {!policy.revoked && <>
      <div><dt>Input scope</dt><dd>{inputs}{disclosures && `. Shares ${disclosures}`}</dd></div>
      <div><dt>Destination</dt><dd>{clientName(policy.client_id)} via MCP{policy.has_export_grant && " and approved export folder"}</dd></div>
    </>}
  </dl>;
}

type Check =
  | { state: "checking" | "failed" | "changed" }
  | { state: "checked"; snapshot: ResearchAgentSessionsSnapshot };

function StudyConnection({ study, api, onOpenPermissions, active = true }: AgentSettingsProps) {
  const heading = useId();
  const projectId = study?.project.project_id;
  const [grantId, setGrantId] = useState("");
  const [setupClient, setSetupClient] = useState<string>();
  const [check, setCheck] = useState<Check>();
  const generation = useRef(0);
  // A newly reconciled journal supersedes both successful and failed checks in flight.
  useLayoutEffect(() => {
    setCheck(undefined);
    return () => { generation.current++; };
  }, [active, api, study?.agent_sessions]);

  async function checkConnection() {
    if (!projectId || !api || !active) return;
    const ticket = ++generation.current;
    setCheck({ state: "checking" });
    try {
      const next = await api.getSnapshot();
      if (ticket !== generation.current) return;
      if (next?.project.project_id !== projectId) setCheck({ state: "changed" });
      else if (!next.agent_sessions) setCheck({ state: "failed" });
      else setCheck({ state: "checked", snapshot: next.agent_sessions });
    } catch {
      if (ticket === generation.current) setCheck({ state: "failed" });
    }
  }

  const changed = check?.state === "changed";
  const snapshot = check?.state === "checked" ? check.snapshot : study?.agent_sessions;
  const summary = projectId && snapshot && !changed && check?.state !== "failed" ? connectionSummary(snapshot, projectId) : null;
  const grant = summary?.grants.find(item => item.policy.policy_sha256 === grantId) ?? summary?.grants[0];
  const client = clients.find(item => item.id === (setupClient ?? grant?.policy.client_id)) ?? clients[0];
  const title = study?.project.title?.trim();
  const name = title && !/[\\/]/.test(title) ? title : "Current study";
  return <section className="settings-group agent-settings" data-setting="agent-connection" aria-labelledby={heading}>
    <h3 id={heading}>Study connection</h3>
    <div className="settings-list">
      <div className="settings-row agent-settings-overview">
        <div className="settings-row-copy">
          <strong>{projectId && !changed ? name : changed ? "Study changed" : "No study open"}</strong>
          <small role="status">{!projectId ? "Open an image in a study to connect an assistant and choose its access."
            : changed ? "Reopen Settings from the current study."
            : check?.state === "checking" ? "Checking local sessions…"
            : check?.state === "failed" ? "Couldn’t read the session record. Check again."
            : summary ? `${check?.state === "checked" ? "Checked locally. " : ""}${summary.description}` : "Session record unavailable"}</small>
        </div>
        {projectId && !changed && <div className="agent-settings-actions">
          {onOpenPermissions && <button className="button button-primary" type="button" disabled={!active}
            onClick={() => onOpenPermissions(projectId)}>Open study permissions</button>}
          {api && <button type="button" className="button button-quiet" disabled={!active || check?.state === "checking"}
            onClick={() => void checkConnection()}>Check connection</button>}
        </div>}
      </div>
      {summary && grant && <div className="agent-settings-scope">
        {summary.grants.length > 1 && <label className="agent-settings-picker">Access grant
          <select className="interface-field" value={grant.policy.policy_sha256} onChange={e => setGrantId(e.target.value)}>
            {summary.grants.map(({ policy, status }, index) => <option key={policy.policy_sha256} value={policy.policy_sha256}>
              {index + 1}. {clientName(policy.client_id)} ({status})
            </option>)}
          </select>
        </label>}
        <GrantDetails grant={grant} />
      </div>}
      <div className="agent-settings-help">
        <label className="agent-settings-picker">Set up a client
          <select className="interface-field" value={client.id} onChange={e => setSetupClient(e.target.value)}>
            {clients.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
          </select>
        </label>
        <p>Open an image and choose {client.label} in the Agent panel. Review access before creating a setup. {client.instruction}</p>
        {grant && !grant.policy.revoked && <p>Pause or revoke access in the agent drawer. Following a view grants no access or review rights.</p>}
        <p>Clients declare their identity. Their provider may receive shared data, including thumbnails when image previews are allowed.</p>
        {projectId && !changed && <details>
          <summary>Connection diagnostics</summary>
          <p>Checks use local MCP records only. No provider contact or image transfer.</p>
          {summary && <textarea readOnly rows={5} aria-label="Redacted diagnostics" value={summary.diagnostics}
            onFocus={event => event.currentTarget.select()} />}
        </details>}
      </div>
    </div>
  </section>;
}

export default function AgentSettings(props: AgentSettingsProps) {
  // Never show a previous project's checked snapshot or selection while switching.
  return <StudyConnection key={props.study?.project.project_id} {...props} />;
}
