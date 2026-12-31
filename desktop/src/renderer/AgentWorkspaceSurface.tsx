import { useEffect, useId, useRef, useState, type RefObject } from "react";
import { ArrowRight, CircleAlert, PanelsTopLeft, Pause, Play, Shield, X } from "lucide-react";
import { DetachablePanelHandle } from "./DetachablePanelHandle";
import type {
  ResearchAgentApprovalRecord, ResearchAgentControlRequest, ResearchAgentPermissionMode,
  ResearchAgentPolicyRecord, ResearchAgentSessionRecord, ResearchAgentSessionState,
  ResearchAgentSessionsSnapshot, ResearchSnapshot,
} from "../shared/research-contracts";
import { sourceLabelForId } from "./source-browser";
import { endedAccessLabel, PERMISSION_LABELS } from "./agent-permissions";
import { selectionLabel } from "../shared/instrument";
import { activeAgentJobLabel, AgentActivityTimeline, AgentApprovalDetails, operationLabel, type AgentActivityNavigation } from "./AgentActivityTimeline";
import { RecordedTime } from "./RecordedTime";
import { AgentTaskPanel } from "./AgentTaskPanel";
import type { AgentWorkspacePresentation } from "../shared/agent-workspace-api";
import type { PanelOpenOptions } from "../shared/panel-open-options";
export type { AgentWorkspacePresentation } from "../shared/agent-workspace-api";
import "./AgentSessionIndicator.css";
import { modelApprovalTarget, requiresModelInspection } from "./agent-model-approval";
import "./AgentWorkspaceSurface.css";

export const EMPTY_AGENT_PRESENTATION: AgentWorkspacePresentation = { selectedTaskId: null, section: "overview", draft: null };
const EMPTY_SESSIONS: ResearchAgentSessionsSnapshot = {
  schema: "loci.agent-sessions/v1", status: "none", connected_count: 0, pending_approval_count: 0,
  policies: [], sessions: [], approvals: [], events: [], tasks: [],
  capability_map: { schema: "loci.agent-capability-map/v1", entries: [], counts: { supported_via_mcp: 0, supported_with_grant: 0, gui_only_gap: 0, total: 0 } },
};
export type AgentWorkspaceSurfaceProps = AgentActivityNavigation & {
  snapshot: ResearchSnapshot;
  followAgent: boolean;
  onFollowAgentChange: (follow: boolean) => void;
  onControl?: (request: ResearchAgentControlRequest) => Promise<boolean>;
  onError: (message: string) => void;
  refreshError?: string | null;
  expandActivityDetails?: boolean;
  commandBusy?: boolean;
  host?: "docked" | "detached";
  presentation?: AgentWorkspacePresentation;
  onPresentationChange?: (next: AgentWorkspacePresentation) => void;
  feedback?: { kind: "status" | "error"; message: string } | null;
  onDetach?: (options?: PanelOpenOptions) => void;
  onDock?: () => void;
  onClose?: () => void;
  onConfigureAccess?: () => void;
  onOpenCellposeSetup?: () => void;
  closeButtonRef?: RefObject<HTMLButtonElement | null>;
};
const LIVE_SESSION_STATES = new Set<ResearchAgentSessionState>([
  "connected_idle",
  "executing",
  "awaiting_approval",
  "paused",
]);

export function stateTone(
  state: ResearchAgentSessionState | "none" | "revoked",
): "neutral" | "connected" | "processing" | "warning" | "danger" {
  switch (state) {
    case "connected_idle":
      return "connected";
    case "executing":
      return "processing";
    case "awaiting_approval":
    case "paused":
      return "warning";
    case "interrupted":
    case "failed":
      return "danger";
    default:
      return "neutral";
  }
}

export function pillSummary(sessions: ResearchAgentSessionsSnapshot = EMPTY_SESSIONS): string {
  switch (sessions.status) {
    case "configuration_ready":
      return "Agent bundle ready (not connected)";
    case "connected_idle":
      return "MCP connected and idle";
    case "executing": {
      const active = sessions.sessions.filter(session => session.state === "executing");
      const operation = active.length === 1 ? active[0].current_operation : null;
      return `Agent ${operationLabel(operation, "live") ?? "working"}`;
    }
    case "awaiting_approval":
      return "Approval needed";
    case "paused":
      return "Agent session paused";
    case "interrupted":
      return "Agent session interrupted";
    case "disconnected":
      return "MCP client disconnected";
    case "failed":
      return "Agent session failed";
    default:
      return "No active agent";
  }
}

function policyStateLabel(
  policy: ResearchAgentPolicyRecord,
  liveSessions: ResearchAgentSessionRecord[],
): string {
  if (policy.revoked) return endedAccessLabel(policy.revoke_reason);
  if (liveSessions.length > 0) {
    const primary = liveSessions[0];
    if (primary.state === "executing") {
      return (operationLabel(primary.current_operation, "live") ?? "working").replace(/^./, letter => letter.toUpperCase());
    }
    if (primary.state === "awaiting_approval") return "Awaiting your approval";
    if (primary.state === "paused") return "Paused";
    return "Connected and idle";
  }
  if (policy.state === "configuration_ready") {
    return "Bundle ready (not connected)";
  }
  if (policy.state === "interrupted") return "Session interrupted";
  if (policy.state === "failed") return "Session failed";
  if (policy.state === "disconnected") return "Disconnected";
  return policy.state;
}

export function AgentWorkspaceSurface({ snapshot, followAgent, onFollowAgentChange, onControl, onError,
  refreshError = null, expandActivityDetails = false, commandBusy = false, host = "docked",
  presentation, onPresentationChange, feedback, onDetach, onDock, onClose, onConfigureAccess, onOpenCellposeSetup, closeButtonRef,
  currentTargets, onOpenSource, onOpenResult, onReviewResult, onOpenJob, onOpenWorkflow, onInspectPreview, inspectablePreviewJobIds,
}: AgentWorkspaceSurfaceProps): React.JSX.Element {
  const [localPresentation, setLocalPresentation] = useState(EMPTY_AGENT_PRESENTATION);
  const currentPresentation = presentation ?? localPresentation;
  const changePresentation = (next: AgentWorkspacePresentation) => {
    if (!presentation) setLocalPresentation(next);
    onPresentationChange?.(next);
  };
  const [controlBusy, setControlBusy] = useState(false);
  const controlPending = useRef(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const [expiredFeedback, setExpiredFeedback] = useState<typeof feedback>(null);
  const pendingHeadingId = useId();
  const permissionsId = useId();
  const followDescriptionId = useId();
  const activeSection = useRef<HTMLButtonElement>(null);
  const workspaceTitle = useRef<HTMLHeadingElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const pendingHeading = useRef<HTMLHeadingElement>(null);
  const permissions = useRef<HTMLDetailsElement>(null);
  const decidingApproval = useRef<string | null>(null);
  useEffect(() => {
    if (!feedback || feedback.kind !== "status" || commandBusy || controlBusy) return;
    const timeout = window.setTimeout(() => setExpiredFeedback(feedback), 3000);
    return () => window.clearTimeout(timeout);
  }, [feedback, commandBusy, controlBusy]);
  const displayedFeedback = feedback === expiredFeedback ? null : feedback;
  const agentSessions = snapshot.agent_sessions ?? EMPTY_SESSIONS;

  const activePolicies = agentSessions.policies.filter(
    (policy) => !policy.revoked,
  );
  const overallState = agentSessions.status;
  const pendingApprovals = agentSessions.approvals.filter(
    (item) => item.state === "pending",
  );
  const liveSessions = agentSessions.sessions.filter((session) =>
    LIVE_SESSION_STATES.has(session.state),
  );
  const primarySession = liveSessions.length === 1 ? liveSessions[0] : null;
  const clientName = primarySession?.client_id.trim();
  const primaryPolicy = activePolicies.length === 1 ? activePolicies[0] : null;
  const permissionModes = new Set(liveSessions.length > 0
    ? liveSessions.map((session) => session.permission_mode)
    : activePolicies.map((policy) => policy.permission_mode));
  const permissionSummary = permissionModes.size > 1 ? "Mixed permission modes"
    : permissionModes.size === 1 ? PERMISSION_LABELS[[...permissionModes][0]] : "No access grant";
  const followDescription = "Open inspected views and completed results while you are idle. Editing and drafts take priority.";
  const runningJobs = snapshot.jobs.filter(
    (job) => job.state === "running" || job.state === "queued",
  );
  const running = !refreshError && activeAgentJobLabel(snapshot);
  const tone = refreshError ? "warning" : running ? "processing" : stateTone(overallState);
  const label = refreshError ? "Agent status unavailable"
    : overallState === "awaiting_approval" && liveSessions.length > 0 ? "MCP connected and awaiting approval"
    : running || pillSummary(agentSessions);

  const hasPlan = Boolean(agentSessions.tasks?.length || currentPresentation.draft);
  const hasWork = overallState === "executing" || Boolean(running) || pendingApprovals.length > 0 ||
    agentSessions.events.some(event => event.kind !== "access_bundle_created" && event.kind !== "session_connected");
  const showPlan = currentPresentation.section === "plan" ||
    (currentPresentation.section === "overview" && (hasPlan || !hasWork));

  useEffect(() => {
    if (!decidingApproval.current || pendingApprovals.some((approval) => approval.id === decidingApproval.current)) return;
    decidingApproval.current = null;
    if (document.activeElement === document.body) (pendingHeading.current ?? activeSection.current)?.focus();
  }, [pendingApprovals]);

  const dispatchControl = async (request: ResearchAgentControlRequest): Promise<boolean> => {
    if (!onControl || controlPending.current || refreshError || commandBusy) return false;
    controlPending.current = true;
    setControlBusy(true);
    try {
      return await onControl(request);
    } catch (caught) {
      if (mounted.current) onError(
        caught instanceof Error
          ? caught.message
          : "Could not update the agent session.",
      );
      return false;
    } finally {
      controlPending.current = false;
      if (mounted.current) setControlBusy(false);
    }
  };

  const locked = controlBusy || commandBusy || Boolean(refreshError);
  const decideApproval = async (action: "approve_request" | "deny_request", id: string, onAccepted?: () => void) => {
    if (locked || controlPending.current || !onControl) return;
    decidingApproval.current = id;
    if (!await dispatchControl({ action, approval_id: id })) decidingApproval.current = null;
    else if (mounted.current) onAccepted?.();
  };
  const navigation: AgentActivityNavigation = { currentTargets, onOpenSource, onOpenResult, onReviewResult, onOpenJob, onOpenWorkflow, onInspectPreview, inspectablePreviewJobIds };

  const renderApproval = (approval: ResearchAgentApprovalRecord) => {
    const inspectModel = requiresModelInspection(approval);
    const setup = approval.operation === "request_model_setup" && approval.parameters_summary.model_id === "cellpose-sam-v2";
    const setupInfo = approval.parameters_summary;
    const target = inspectModel ? modelApprovalTarget(approval, snapshot) : null;
    const sourceLabel = approval.source_sha256 && !snapshot.sources.some(source =>
      source.id === approval.source_id && source.sha256 === approval.source_sha256)
      ? "Recorded source unavailable"
      : approval.source_id
      ? sourceLabelForId(snapshot.sources, approval.source_id)
      : null;
    return (
      <div
        key={approval.id}
        className={`agent-approval-card${approval.state === "pending" ? "" : " agent-approval-card--history"}`}
        aria-label={`${approval.state === "pending" ? "Pending approval" : "Approval record"} for ${approval.operation}`}
      >
        <div className="agent-approval-card__header">
          <strong>{approval.operation === "submit_recipe"
            ? approval.summary.replace(/^submit_recipe on source [a-f0-9]{8}\b/, "Run analysis recipe")
            : approval.summary}</strong>
          <span className={`agent-session-badge${approval.state === "pending" ? " tone-warning" : ""}`}>
            {approval.state === "pending" ? "Single-use approval" : approval.state === "approved" ? "Awaiting execution" : approval.state}
          </span>
        </div>
        <dl className="agent-approval-meta">
          <dt>Requested by</dt><dd>{approval.client_id} (declared identity)</dd>
          <dt>Operation</dt>
          <dd>
            <code>{approval.operation}</code>{approval.action_name && approval.action_name !== approval.operation && <> (<code>{approval.action_name}</code>)</>}
          </dd>
          {sourceLabel && (
            <>
              <dt>Source</dt>
              <dd>{sourceLabel}</dd>
            </>
          )}
          {approval.result_id && (
            <>
              <dt>Result revision</dt>
              <dd>
                <code>{approval.result_id.slice(0, 8)}</code>, rev{" "}
                <code>{approval.revision_hash?.slice(0, 8) ?? "none"}</code>
              </dd>
            </>
          )}
          {approval.source_id && <><dt>Source identity</dt><dd title={approval.source_sha256 ?? undefined}>
            <code>{approval.source_id.slice(0, 8)}</code>{approval.source_sha256 ? <>, SHA-256 <code>{approval.source_sha256.slice(0, 8)}</code></> : ", fingerprint not recorded"}
          </dd></>}
          {approval.display_revision !== null && <><dt>Display revision</dt><dd>{approval.display_revision}</dd></>}
          {approval.destination_name && (
            <>
              <dt>Export target</dt>
              <dd>{approval.destination_name}</dd>
            </>
          )}
        </dl>
        {setup && <dl className="agent-approval-meta">
          <dt>Checkpoint</dt><dd>{String(setupInfo.artifact_id)}, Cellpose {String(setupInfo.cellpose_version)}, CPU</dd>
          <dt>Download size</dt><dd>{Number(setupInfo.size_bytes).toLocaleString()} bytes</dd>
          <dt>Publisher source</dt><dd style={{ overflowWrap: "anywhere" }}>{String(setupInfo.publisher_page)}</dd>
          <dt>SHA-256</dt><dd style={{ overflowWrap: "anywhere" }}><code>{String(setupInfo.checkpoint_sha256)}</code></dd>
        </dl>}
        <AgentApprovalDetails approval={approval} snapshot={snapshot} navigation={navigation} unavailable={Boolean(refreshError)}
          decisionControls={approval.state === "pending" && <div className="agent-session-actions">
          {inspectModel ? <button type="button" className="research-primary"
            disabled={locked || !target || !inspectablePreviewJobIds?.includes(target.id) || !onInspectPreview}
            onClick={() => { if (target) onInspectPreview?.(target, approval.id); }}>Inspect model preview</button> : <button
            type="button"
            className="research-primary"
            disabled={locked || !onControl}
            aria-label={`Approve ${approval.operation}`}
            onClick={() => void decideApproval("approve_request", approval.id, setup ? onOpenCellposeSetup : undefined)}
          >
            {setup ? onOpenCellposeSetup ? "Approve and open Model Zoo" : "Approve setup request" : "Approve once"}
          </button>}
          <button
            type="button"
            disabled={locked || !onControl}
            aria-label={`Deny ${approval.operation}`}
            onClick={() => void decideApproval("deny_request", approval.id)}
          >
            Deny
          </button>
        </div>} />
      </div>
    );
  };

  return <section className={`agent-workspace-surface agent-workspace-surface--${host}`} aria-label="Agent workspace">
          <header className="agent-session-drawer__header">
            <div className="agent-workspace-identity">
              <div className="agent-workspace-title"><h2 ref={workspaceTitle}>Agent workspace</h2><p className="agent-workspace-study" title={snapshot.project.title}>{snapshot.project.title}</p></div>
              <div className="agent-workspace-session">
                <p className={`agent-session-drawer__status tone-${tone}`}><span className="agent-session-pill__dot" aria-hidden="true" />{label}</p>
                {!refreshError && clientName && clientName.toLowerCase() !== "mcp" && (
                  <span className="agent-workspace-client" title={`${clientName} (declared client)`}>{clientName}</span>
                )}
                {!refreshError && liveSessions.length > 1 && <span className="agent-workspace-client">{liveSessions.length} connected sessions</span>}
                {!refreshError && <button type="button" className="agent-workspace-scope" aria-controls={permissionsId}
                  aria-label={`Connection and permissions, ${permissionSummary}`} onClick={() => {
                    if (permissions.current) {
                      permissions.current.open = true;
                      permissions.current.querySelector("summary")?.focus();
                    }
                  }}><Shield size={13} aria-hidden="true" />{permissionSummary}</button>}
              </div>
            </div>
            <div className="agent-workspace-header-actions">
              <label className="agent-session-follow" title={followDescription}>
                <input type="checkbox" role="switch" aria-describedby={followDescriptionId} checked={followAgent} disabled={locked}
                  onChange={(event) => onFollowAgentChange(event.target.checked)} />
                <span className="agent-session-follow__track" aria-hidden="true" />Follow agent
              </label>
              <span id={followDescriptionId} hidden>{followDescription}</span>
              {primaryPolicy && <button type="button" className="agent-session-pause" disabled={locked || !onControl}
                onClick={() => void dispatchControl({ action: primaryPolicy.paused ? "resume_session" : "pause_session", policy_sha256: primaryPolicy.policy_sha256 })}>
                {primaryPolicy.paused ? <Play size={14} aria-hidden="true" /> : <Pause size={14} aria-hidden="true" />}
                {primaryPolicy.paused ? "Resume access" : "Pause access"}
              </button>}
              {onDetach && <DetachablePanelHandle label="Pop out" disabled={controlBusy || commandBusy}
                title="Drag outside the window or click to open the agent workspace separately" grabArea={workspaceTitle}
                onDetach={() => onDetach()} onDropOutside={dropPoint => onDetach({ atPointer: true, dropPoint })} />}
              {onDock && <button type="button" disabled={controlBusy || commandBusy} onClick={onDock}><PanelsTopLeft size={16} aria-hidden="true" />Return to workspace</button>}
              {onClose && <button type="button" ref={closeButtonRef} className="agent-workspace-close"
                aria-label="Close agent session drawer" title="Close agent workspace" onClick={onClose}><X size={16} aria-hidden="true" /></button>}
            </div>
          </header>
          <nav className="agent-workspace-sections" aria-label="Agent workspace sections">
            {(["overview", "plan", "activity", "approvals"] as const).map(section => <button key={section} type="button"
              ref={currentPresentation.section === section ? activeSection : undefined}
              aria-pressed={currentPresentation.section === section} onClick={() => {
                changePresentation({ ...currentPresentation, section });
                if (content.current) content.current.scrollTop = 0;
              }}>
              {section === "overview" ? "Overview" : section === "plan" ? "Plan & evidence" : section === "activity" ? "Activity" : "Approvals"}
            </button>)}
          </nav>
          {pendingApprovals.length > 0 && <div className="agent-workspace-decision-strip">
            <CircleAlert size={15} aria-hidden="true" />
            <span role="status">{pendingApprovals.length} {pendingApprovals.length === 1 ? "approval" : "approvals"} {refreshError ? "in last received state" : "needed"}</span>
            <button type="button" aria-controls={pendingHeadingId} onClick={() => pendingHeading.current?.focus()}>
              {pendingApprovals.length === 1 ? "Review request" : "Review requests"}<ArrowRight size={14} aria-hidden="true" />
            </button>
          </div>}
          <div ref={content} className="agent-session-drawer__content agent-workspace-content">
            {displayedFeedback?.kind === "error" && <p className="agent-workspace-error" role="alert">{displayedFeedback.message}</p>}
            {refreshError && <p className="agent-session-refresh-error" role="alert">
              {refreshError} The details below are the last received state.
            </p>}

            {pendingApprovals.length > 0 && (
              <section className="agent-session-section agent-workspace-decisions" aria-label="Pending agent approvals" id={pendingHeadingId}>
                <h3 tabIndex={-1} ref={pendingHeading}>Pending approvals ({pendingApprovals.length})</h3>
                {pendingApprovals.map(renderApproval)}
              </section>
            )}

            {pendingApprovals.length === 0 && currentPresentation.section === "approvals" && <p className="agent-workspace-empty">No pending approvals.</p>}
            <div className="agent-workspace-columns">
              <div className="agent-workspace-plan" hidden={!showPlan}>
                {showPlan && !hasPlan && <section className="agent-workspace-empty" aria-label="No agent plan">
                  <h3>No agent plan yet</h3>
                  {liveSessions.length ? <p>{activePolicies.some(policy => policy.operations.includes("agent_task_write"))
                    ? "Ask your connected assistant to share a plan for this image."
                    : "This connection can record activity. Choose Analyze to share a plan."}</p>
                    : activePolicies.length ? <p>Open your saved setup in the assistant and send its first prompt.</p> : null}
                  {!activePolicies.length && !onConfigureAccess && !snapshot.sources.length && <p>Open an image to connect an assistant.</p>}
                  {!activePolicies.length && onConfigureAccess && <button type="button" disabled={locked} onClick={onConfigureAccess}>Connect an assistant</button>}
                </section>}
                <AgentTaskPanel tasks={agentSessions.tasks ?? []} sessionId={primarySession?.session_id}
                  snapshot={snapshot} navigation={navigation} unavailable={Boolean(refreshError)}
                  busy={controlBusy || commandBusy} canControl={Boolean(onControl)} onControl={dispatchControl}
                  presentation={currentPresentation} onPresentationChange={next => changePresentation({ ...currentPresentation, ...next })} />
              </div>
              <div className="agent-workspace-activity" hidden={!["overview", "activity"].includes(currentPresentation.section)}>
                <AgentActivityTimeline events={agentSessions.events} approvals={agentSessions.approvals}
                  snapshot={snapshot} navigation={navigation} unavailable={Boolean(refreshError)} defaultExpanded={expandActivityDetails} />
              </div>
            </div>

            <details className="agent-session-disclosure" ref={permissions} id={permissionsId}>
              <summary>Connection and permissions</summary>
              {onConfigureAccess && (activePolicies.length > 0 || hasPlan || !showPlan) &&
                <button type="button" disabled={locked} onClick={onConfigureAccess}>Configure access</button>}
            <section
              className="agent-session-section"
              aria-label="Active agent sessions and policies"
            >
              <h3>
                Access bundles ({activePolicies.length || agentSessions.policies.length})
              </h3>
              {(activePolicies.length ? activePolicies : agentSessions.policies).map(
                (policy, index) => {
                  const tableOnly = policy.schema === "loci.agent-policy/v10";
                  const fieldOnly = policy.schema === "loci.agent-policy/v11";
                  const groupAccess = policy.schema === "loci.agent-policy/v13";
                  const assayAccess = policy.schema === "loci.agent-policy/v14";
                  const instrumentOnly = assayAccess || groupAccess || policy.schema === "loci.agent-policy/v12";
                  const policySessions = agentSessions.sessions.filter(
                    (session) => session.policy_sha256 === policy.policy_sha256,
                  );
                  const policyLiveSessions = policySessions.filter((session) =>
                    LIVE_SESSION_STATES.has(session.state),
                  );
                  const latestSession = policyLiveSessions[0] ?? policySessions[0] ?? null;
                  const statusText = policyStateLabel(policy, policyLiveSessions);
                  const clientDisplay =
                    latestSession?.client_id
                      ? `${latestSession.client_id}${latestSession.client_version ? ` ${latestSession.client_version}` : ""}`
                      : policy.client_id ?? "MCP client";
                  return (
                    <div
                      key={policy.policy_sha256}
                      className="agent-policy-card"
                      aria-label={`Agent policy ${policy.bundle_name ?? policy.policy_sha256.slice(0, 8)}`}
                    >
                      <div className="agent-policy-card__header">
                        <strong>
                          {policy.bundle_name ??
                            `Policy ${policy.policy_sha256.slice(0, 8)}`}
                        </strong>
                        <span
                          className={`agent-session-badge tone-${stateTone(policy.state)}`}
                        >
                          {statusText}
                        </span>
                      </div>
                      <dl className="agent-policy-meta">
                        <dt>Declared client</dt>
                        <dd>
                          {policyLiveSessions.length > 0
                            ? clientDisplay
                            : `${clientDisplay} (not connected)`}
                        </dd>
                        {instrumentOnly && <>
                          <dt>Read only</dt><dd>{selectionLabel(policy.instrument_selection)}</dd>
                          {!policy.revoked && policy.expires_at && <><dt>Expires</dt><dd><RecordedTime value={policy.expires_at} /></dd></>}
                        </>}
                        {latestSession?.last_error && (
                          <>
                            <dt>Last error</dt>
                            <dd>{latestSession.last_error}</dd>
                          </>
                        )}
                      </dl>
                      <details>
                        <summary>Connection details</summary>
                        <dl className="agent-policy-meta">
                          <dt>Policy SHA-256</dt><dd><code>{policy.policy_sha256}</code></dd>
                          {policyLiveSessions.map((session) => <div className="agent-session-technical" key={session.session_id}>
                            <dt>Session</dt><dd><code>{session.session_id}</code></dd>
                            {session.state === "executing" && operationLabel(session.current_operation) &&
                              <><dt>Operation</dt><dd><code>{session.current_operation}</code></dd></>}
                            <dt>Last activity</dt><dd><RecordedTime value={session.last_heartbeat_at} /></dd>
                          </div>)}
                        </dl>
                      </details>
                      <details>
                        <summary>Granted scope</summary>
                        <dl className="agent-policy-meta">
                          {instrumentOnly ? <>
                            <dt>Saved view</dt><dd>{assayAccess
                              ? "Assigned wells including omitted readings, source positions, roles, levels, calibration and estimates. No codes, specimen links or group comparisons."
                              : groupAccess
                              ? "Each group well, including omissions, and both means at this round or endpoint. No other readings."
                              : "All points and numeric results for this selection only."}</dd>
                            <dt>Run</dt><dd><code>{policy.instrument_view?.sha256}</code></dd>
                            <dt>Revision {policy.instrument_view?.revision}</dt><dd><code>{policy.instrument_view?.view_sha256}</code></dd>
                          </> : fieldOnly ? <><dt>Saved field counts only</dt><dd><code>{policy.boundary_sha256}</code></dd></>
                            : tableOnly ? <><dt>Saved Cells table only</dt><dd><code>{policy.saved_table_sha256}</code></dd></>
                            : <><dt>Sources</dt><dd>{policy.source_ids.length ? policy.source_ids.map((id) => sourceLabelForId(snapshot.sources, id)).join(", ") : "None recorded"}</dd></>}
                          <dt>Operations</dt><dd><code>{policy.operations.join(", ") || "None recorded"}</code></dd>
                          {policy.actions.length > 0 && <><dt>Actions</dt><dd><code>{policy.actions.join(", ")}</code></dd></>}
                          {policy.disclosures.length > 0 && <><dt>Disclosures</dt><dd>{policy.disclosures.map((item) => item.replaceAll("_", " ")).join(", ")}</dd></>}
                        </dl>
                      </details>
                      {!policy.revoked && (
                        <>
                          <label className="agent-policy-mode-label">
                            Permission mode
                            <select
                              aria-label={
                                index === 0
                                  ? "Agent permission mode"
                                  : `Permission mode for ${policy.policy_sha256.slice(0, 8)}`
                              }
                              disabled={locked || !onControl || tableOnly || fieldOnly || instrumentOnly}
                              value={policy.permission_mode}
                              onChange={(event) =>
                                void dispatchControl({
                                  action: "set_permission_mode",
                                  policy_sha256: policy.policy_sha256,
                                  permission_mode: event.target
                                    .value as ResearchAgentPermissionMode,
                                })
                              }
                            >
                              <option value="ask_approval">
                                Ask for approval (confirm mutating actions)
                              </option>
                              <option value="full_access">
                                Full access (within granted scope)
                              </option>
                              <option value="inspect_only">
                                Inspect only (read-only)
                              </option>
                            </select>
                          </label>
                          <div className="agent-session-actions">
                            {!primaryPolicy && <button
                              type="button"
                              disabled={locked || !onControl}
                              onClick={() => void dispatchControl({
                                action: policy.paused ? "resume_session" : "pause_session",
                                policy_sha256: policy.policy_sha256,
                              })}
                            >
                              {policy.paused ? "Resume access" : "Pause access"}
                            </button>}
                            {policyLiveSessions.map((session) => (
                              <span
                                key={session.session_id}
                                className="agent-session-actions"
                              >
                                {runningJobs.filter((job) => job.owner?.session_id === session.session_id &&
                                  job.owner.policy_sha256 === session.policy_sha256).map((job) => (
                                  <button
                                    key={job.id}
                                    type="button"
                                    disabled={locked || !onControl}
                                    onClick={() =>
                                      void dispatchControl({
                                        action: "stop_job",
                                        session_id: session.session_id,
                                        job_id: job.id,
                                      })
                                    }
                                  >
                                    Stop active job
                                  </button>
                                ))}
                                <button
                                  type="button"
                                  disabled={locked || !onControl}
                                  onClick={() =>
                                    void dispatchControl({
                                      action: "disconnect_session",
                                      session_id: session.session_id,
                                    })
                                  }
                                >
                                  Disconnect client
                                </button>
                              </span>
                            ))}
                            <button
                              type="button"
                              disabled={locked || !onControl}
                              onClick={() =>
                                void dispatchControl({
                                  action: "revoke_policy",
                                  policy_sha256: policy.policy_sha256,
                                })
                              }
                            >
                              Revoke access
                            </button>
                          </div>
                        </>
                      )}
                    </div>
                  );
                },
              )}
            </section>
            </details>

            {agentSessions.approvals.some((approval) => approval.state !== "pending") && <details>
              <summary>Past approval requests</summary>
              <div className="agent-session-section agent-approval-history">
                {agentSessions.approvals.filter((approval) => approval.state !== "pending").slice(0, 12).map(renderApproval)}
                {agentSessions.approvals.filter((approval) => approval.state !== "pending").length > 12 &&
                  <p className="agent-activity-note">Showing the latest 12 past requests.</p>}
              </div>
            </details>}

            {agentSessions.capability_map && (
              <details>
                <summary>
                  MCP capability coverage ({agentSessions.capability_map.counts.supported_via_mcp +
                    agentSessions.capability_map.counts.supported_with_grant} supported, {agentSessions.capability_map.counts.gui_only_gap} unavailable through MCP)
                </summary>
                <ul className="agent-capabilities-list">
                  {agentSessions.capability_map.entries.map((entry) => (
                    <li key={entry.operation}>
                      <strong>{entry.summary}</strong>
                      <p>{entry.status === "gui_only_gap" ? entry.reason : entry.grant_requirement}</p>
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </div>
          <div className="agent-workspace-toast" role="status">
            {displayedFeedback?.kind === "status" && <p>{displayedFeedback.message}</p>}
          </div>
  </section>;
}
