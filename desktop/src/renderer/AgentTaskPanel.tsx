import { useEffect, useId, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Check, Circle, CircleAlert, CircleDot, Pencil, Plus, Trash2 } from "lucide-react";
import type { ResearchAgentControlRequest, ResearchAgentTaskRecord, ResearchSnapshot } from "../shared/research-contracts";
import { agentTargetState, AgentTargetLinks, type AgentActivityNavigation } from "./AgentActivityTimeline";
import { RecordedTime } from "./RecordedTime";
import "./AgentTaskPanel.css";

import type { AgentWorkspacePresentation } from "../shared/agent-workspace-api";

type Assessment = ResearchAgentTaskRecord["assessments"][number];
export type AgentTaskDraft = NonNullable<AgentWorkspacePresentation["draft"]>;
export type AgentTaskPresentation = { selectedTaskId: string | null; draft: AgentTaskDraft | null };
const taskState = { active: "In progress", awaiting_review: "Ready for your review", complete: "Reported complete", cancelled: "Plan cancelled" };
const stepStates = {
  planned: { label: "Planned", icon: Circle, tone: "neutral" },
  in_progress: { label: "In progress", icon: CircleDot, tone: "processing" },
  complete: { label: "Reported complete", icon: Check, tone: "connected" },
  blocked: { label: "Blocked", icon: CircleAlert, tone: "warning" },
};

function AssessmentView({ assessment, snapshot, navigation, unavailable }: {
  assessment: Assessment; snapshot: ResearchSnapshot; navigation: AgentActivityNavigation; unavailable: boolean;
}): React.JSX.Element {
  return <section className="agent-task-assessment" aria-label="Agent assessment">
    <div className="agent-task-heading"><h4>Agent assessment</h4><span>{assessment.client_id}</span></div>
    {assessment.stale && <p className="agent-task-warning" role="note">Some evidence has changed since this assessment was recorded.</p>}
    <p className="agent-task-prose">{assessment.summary}</p>
    {assessment.observations.length > 0 && <ul className="agent-task-observations" aria-label="Agent observations">
      {assessment.observations.map((text, index) => <li key={index}>{text}</li>)}
    </ul>}
    <div className="agent-task-limitations"><h5>Limitations</h5>
      {assessment.limitations.length ? <ul>{assessment.limitations.map((text, index) => <li key={index}>{text}</li>)}</ul>
        : <p>The agent did not record limitations.</p>}
    </div>
    <div className="agent-task-evidence"><h5>Evidence</h5>
      <AgentTargetLinks targets={assessment.targets} snapshot={snapshot} navigation={navigation} unavailable={unavailable} allowReview />
    </div>
    <p className="agent-task-note">Agent interpretation. Scientific review is recorded on the result.</p>
    <details><summary>Assessment record</summary><dl className="agent-approval-meta">
      <dt>Recorded</dt><dd><RecordedTime value={assessment.created_at} /></dd>
      <dt>Assessment</dt><dd><code>{assessment.id}</code></dd><dt>Session</dt><dd><code>{assessment.session_id}</code></dd>
    </dl></details>
  </section>;
}

function TaskView({ task, snapshot, navigation, unavailable, busy, canControl, onControl, draft, onDraftChange }: {
  task: ResearchAgentTaskRecord; snapshot: ResearchSnapshot; navigation: AgentActivityNavigation;
  unavailable: boolean; busy: boolean; canControl: boolean;
  onControl: (request: ResearchAgentControlRequest) => Promise<boolean>;
  draft: AgentTaskDraft | null;
  onDraftChange: (draft: AgentTaskDraft | null) => void;
}): React.JSX.Element {
  const setDraft = (next: AgentTaskDraft | null | ((current: AgentTaskDraft | null) => AgentTaskDraft | null)) =>
    onDraftChange(typeof next === "function" ? next(draft) : next);
  const [saveError, setSaveError] = useState("");
  const cancelDescriptionId = useId();
  const submitting = useRef(false);
  const editButton = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);
  useEffect(() => {
    if (!draft && returnFocus.current) { editButton.current?.focus(); returnFocus.current = false; }
  }, [draft]);
  const revisionChanged = draft !== null && draft.baseRevision !== task.revision;
  const locked = busy || unavailable || !canControl;
  const editable = !locked && task.state !== "cancelled";
  const session = snapshot.agent_sessions?.sessions.find(item => item.session_id === task.session_id);
  const retained = !session || ["disconnected", "interrupted", "failed"].includes(session.state);
  const evidenceJobIds = new Set([...task.targets, ...task.steps.flatMap(step => step.targets), ...task.assessments.flatMap(assessment => assessment.targets)]
    .filter(target => target.kind === "job" && agentTargetState(target, snapshot, navigation.currentTargets) === "current").map(target => target.id));
  const runningJobs = snapshot.jobs.filter(job => evidenceJobIds.has(job.id) && ["running", "queued"].includes(job.state) &&
    job.owner?.session_id === task.session_id && job.owner.policy_sha256 === task.policy_sha256);
  const assessments = [...task.assessments].sort((a, b) => b.created_at.localeCompare(a.created_at));
  const edit = () => {
    setDraft({ taskId: task.id, baseRevision: task.revision, goal: task.goal, steps: task.steps.map(({ id, title }) => ({ id, title })) });
    setSaveError("");
  };
  const finishEdit = () => { returnFocus.current = true; setDraft(null); setSaveError(""); };
  const save = async () => {
    if (!draft || locked || revisionChanged || submitting.current) return;
    submitting.current = true; setSaveError("");
    try {
      const saved = await onControl({ action: "edit_task", task_id: task.id, expected_revision: draft.baseRevision,
        goal: draft.goal.trim(), steps: draft.steps.map(step => ({ ...step, title: step.title.trim() })) });
      if (saved) finishEdit();
      else setSaveError("The plan was not saved. Your draft is preserved; check the latest task state before retrying.");
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : "The plan was not saved. Your draft is preserved.");
    } finally { submitting.current = false; }
  };
  const reorder = (index: number, direction: number) => setDraft(current => {
    if (!current) return current;
    const steps = [...current.steps];
    [steps[index], steps[index + direction]] = [steps[index + direction], steps[index]];
    return { ...current, steps };
  });
  return <article className="agent-task" aria-label={`Agent task: ${task.goal}`}>
    <div className="agent-task-heading"><h3>Task plan</h3><span className="agent-session-badge">{taskState[task.state]}</span></div>
    <p className="agent-task-note">Agent-reported plan, {task.client_id}{task.updated_by === "human" ? ", Updated by you" : ""}</p>
    {retained && <p className="agent-task-note">Retained plan, {session ? session.state.replaceAll("_", " ") : "session unavailable"}. Continuing requires an explicit resume from the external agent.</p>}
    {task.stale && <p className="agent-task-warning" role="note">A recorded source or result has changed. Inspect the exact evidence before continuing.</p>}
    {draft ? <form className="agent-task-editor" aria-label="Edit agent plan" onSubmit={event => { event.preventDefault(); void save(); }}>
      <div className="agent-task-editor-header">
        <div className="agent-task-actions" role="group" aria-label="Plan editing actions"><button type="submit" className="research-primary"
          disabled={locked || revisionChanged || !draft.goal.trim() || !draft.steps.length || draft.steps.some(step => !step.title.trim())}>Save plan</button>
          <button type="button" disabled={busy} onClick={finishEdit}>Cancel editing</button></div>
        {revisionChanged && <p role="alert" className="agent-task-warning">The task changed while you were editing. Your draft is preserved. Cancel editing to load the latest plan.</p>}
        {saveError && <p role="alert" className="agent-task-warning">{saveError}</p>}
      </div>
      <label>Goal<textarea autoFocus value={draft.goal} maxLength={2000} disabled={busy}
        onChange={event => setDraft({ ...draft, goal: event.target.value })} /></label>
      <ol className="agent-task-edit-steps">{draft.steps.map((step, index) => <li key={step.id}>
        <label>Step {index + 1}<input value={step.title} maxLength={240} disabled={busy}
          onChange={event => setDraft({ ...draft, steps: draft.steps.map((item, i) => i === index ? { ...item, title: event.target.value } : item) })} /></label>
        <div className="agent-task-reorder">
          <button type="button" aria-label={`Move step ${index + 1} up`} title="Move step up" disabled={busy || index === 0} onClick={() => reorder(index, -1)}><ArrowUp size={15} aria-hidden="true" /></button>
          <button type="button" aria-label={`Move step ${index + 1} down`} title="Move step down" disabled={busy || index === draft.steps.length - 1} onClick={() => reorder(index, 1)}><ArrowDown size={15} aria-hidden="true" /></button>
          <button type="button" aria-label={`Remove step ${index + 1}`} title="Remove step" disabled={busy || draft.steps.length === 1}
            onClick={() => setDraft({ ...draft, steps: draft.steps.filter((_, i) => i !== index) })}><Trash2 size={15} aria-hidden="true" /></button>
        </div>
      </li>)}</ol>
      <button type="button" disabled={busy || draft.steps.length >= 20} onClick={() => setDraft({ ...draft, steps: [...draft.steps, { id: `human-${crypto.randomUUID()}`, title: "" }] })}><Plus size={15} aria-hidden="true" />Add step</button>
      <p className="agent-task-note">Changed steps return to planned. Saving does not run the plan.</p>
    </form> : <>
      <p className="agent-task-goal">{task.goal}</p>
      <ol className="agent-task-steps" aria-label="Agent-reported steps">{task.steps.map(step => {
        const { label, icon: Icon, tone } = stepStates[step.state];
        return <li className={`agent-task-step tone-${tone}`} key={step.id}>
          <span className="agent-task-step-mark"><Icon size={14} strokeWidth={1.6} aria-hidden="true" /></span>
          <div className="agent-task-step-body">
            <div className="agent-task-step-heading"><strong>{step.title}</strong><span>{label}</span></div>
            {step.note && <p className="agent-task-note">{step.note}</p>}
            {step.targets.length > 0 && <details><summary>Step evidence</summary><AgentTargetLinks targets={step.targets} snapshot={snapshot} navigation={navigation} unavailable={unavailable} /></details>}
          </div>
        </li>;
      })}</ol>
      {task.state !== "cancelled" && <div className="agent-task-actions">
        <button ref={editButton} type="button" disabled={!editable} onClick={edit}><Pencil size={14} aria-hidden="true" />Edit plan</button>
        {task.state !== "complete" && <button type="button" disabled={locked} aria-describedby={cancelDescriptionId} onClick={() => void onControl({ action: "cancel_task", task_id: task.id, expected_revision: task.revision })}>Cancel plan</button>}
      </div>}
    </>}
    {runningJobs.length > 0 && <section className="agent-task-jobs" aria-label="Confirmed task jobs">
      <h4>Running jobs</h4>{runningJobs.map(job => <div className="agent-task-job" key={job.id}>
        <span><code>{job.operation}</code>, {job.state}, <code>{job.id.slice(0, 8)}</code></span>
        <button type="button" disabled={busy || unavailable || !canControl || job.cancel_requested}
          aria-label={`Stop job ${job.id}`} onClick={() => void onControl({ action: "stop_job", job_id: job.id, session_id: task.session_id })}>
          {job.cancel_requested ? "Stop requested" : "Stop job"}</button>
      </div>)}
    </section>}
    {!draft && task.state !== "cancelled" && task.state !== "complete" && <p className="agent-task-note" id={cancelDescriptionId}>
      Cancelling this plan leaves running jobs active. Use Stop job to request cancellation.
    </p>}
    <details><summary>Task sources &amp; record</summary>
      <AgentTargetLinks targets={task.targets} snapshot={snapshot} navigation={navigation} unavailable={unavailable} />
      <dl className="agent-approval-meta"><dt>Updated</dt><dd><RecordedTime value={task.updated_at} /></dd>
        <dt>Task</dt><dd><code>{task.id}</code></dd><dt>Revision</dt><dd>{task.revision}</dd><dt>Session</dt><dd><code>{task.session_id}</code></dd></dl>
    </details>
    {assessments[0] && <AssessmentView assessment={assessments[0]} snapshot={snapshot} navigation={navigation} unavailable={unavailable} />}
    {assessments.length > 1 && <details className="agent-task-history"><summary>Earlier assessments ({assessments.length - 1})</summary>
      {assessments.slice(1).map(item => <AssessmentView key={item.id} assessment={item} snapshot={snapshot} navigation={navigation} unavailable={unavailable} />)}
    </details>}
  </article>;
}

export function AgentTaskPanel({ tasks, sessionId, snapshot, navigation = {}, unavailable = false, busy = false,
  canControl, onControl, presentation, onPresentationChange }: {
  tasks: ResearchAgentTaskRecord[]; sessionId?: string; snapshot: ResearchSnapshot; navigation?: AgentActivityNavigation;
  unavailable?: boolean; busy?: boolean; canControl: boolean; onControl: (request: ResearchAgentControlRequest) => Promise<boolean>;
  presentation?: AgentTaskPresentation;
  onPresentationChange?: (next: AgentTaskPresentation) => void;
}): React.JSX.Element | null {
  const [local, setLocal] = useState<AgentTaskPresentation>({ selectedTaskId: null, draft: null });
  const current = presentation ?? local;
  const change = (next: AgentTaskPresentation) => { if (!presentation) setLocal(next); onPresentationChange?.(next); };
  const ordered = [...tasks].sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  const preferred = (sessionId && ordered.find(task => task.session_id === sessionId)) || ordered[0];
  const task = ordered.find(item => item.id === (current.draft?.taskId ?? current.selectedTaskId)) ?? preferred;
  if (!task) return current.draft ? <p className="agent-task-warning" role="alert">The edited task is unavailable. Your draft is retained; reopen this study's agent workspace after the task state is restored.</p> : null;
  if (current.draft && current.draft.taskId !== task.id) return <p className="agent-task-warning" role="alert">The edited task is unavailable. Your draft is retained and cannot be applied to another task.</p>;
  return <section className="agent-task-panel" aria-label="External agent plans and assessments">
    {ordered.length > 1 && <label className="agent-task-selector">Task<select value={task.id} disabled={Boolean(current.draft) || busy}
      onChange={event => change({ ...current, selectedTaskId: event.target.value })}>
      {ordered.map(item => <option key={item.id} value={item.id}>{item.client_id}, {item.goal}</option>)}
    </select></label>}
    <TaskView key={task.id} task={task} snapshot={snapshot} navigation={navigation} unavailable={unavailable} busy={busy} canControl={canControl}
      onControl={onControl} draft={current.draft}
      onDraftChange={draft => change({ selectedTaskId: task.id, draft })} />
  </section>;
}
