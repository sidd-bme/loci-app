import { useState, type ReactNode } from "react";
import { zooTitle } from "./model-zoo/labels";
import { ArrowUpRight, Check, CircleAlert, Clock3 } from "lucide-react";
import type {
  ResearchAgentApprovalRecord,
  ResearchAgentEventRecord,
  ResearchAgentTargetReference,
  ResearchJob,
  ResearchSnapshot,
} from "../shared/research-contracts";
import "./AgentActivityTimeline.css";
import { RecordedTime } from "./RecordedTime";
import { resultTitle } from "./result-title";

export interface AgentActivityNavigation {
  currentTargets?: ResearchAgentTargetReference[];
  onOpenSource?: (target: ResearchAgentTargetReference) => void;
  onOpenResult?: (target: ResearchAgentTargetReference) => void;
  onReviewResult?: (target: ResearchAgentTargetReference) => void;
  onOpenJob?: (target: ResearchAgentTargetReference) => void;
  onOpenWorkflow?: (target: ResearchAgentTargetReference) => void;
  onInspectPreview?: (target: ResearchAgentTargetReference, approvalId?: string) => void;
  /** Host-confirmed succeeded preview jobs; cache retrieval can still report eviction. */
  inspectablePreviewJobIds?: string[];
}

const EVENT_LIMIT = 12;
const targetName = (target: ResearchAgentTargetReference) => target.kind.replaceAll("_", " ");
const readable = (value: string) => value.replaceAll("_", " ");

export function agentTargetState(target: ResearchAgentTargetReference, snapshot: ResearchSnapshot,
  currentTargets?: ResearchAgentTargetReference[]): "current" | "stale" | "unavailable" {
  let current: ResearchAgentTargetReference | undefined;
  if (target.kind === "source") {
    const source = snapshot.sources.find((item) => item.id === target.id);
    if (source?.locator_state === "relink-required") return "unavailable";
    if (source) current = { kind: "source", id: source.id, sha256: source.sha256 };
  } else if (target.kind === "result") {
    const result = snapshot.results.find((item) => item.id === target.id);
    if (result) current = { kind: "result", id: result.id, revision_hash: result.revision_hash,
      source_id: result.source_id, source_sha256: result.source_sha256 };
  } else if (target.kind === "job") {
    const job = snapshot.jobs.find((item) => item.id === target.id);
    if (job) current = { kind: "job", id: job.id, sha256: job.request_hash,
      source_id: typeof job.request.source_id === "string" ? job.request.source_id : undefined,
      source_sha256: typeof job.request.source_sha256 === "string" ? job.request.source_sha256 : undefined };
  } else {
    current = currentTargets?.find((item) => item.kind === target.kind && item.id === target.id);
  }
  if (!current) return "unavailable";
  for (const field of ["sha256", "revision_hash", "revision", "source_id", "source_sha256"] as const) {
    if (target[field] !== undefined && current[field] === undefined) return "unavailable";
    if (target[field] !== undefined && target[field] !== current[field]) return "stale";
  }
  if (target.source_id) {
    const source = snapshot.sources.find((item) => item.id === target.source_id);
    if (!source || source.locator_state === "relink-required") return "unavailable";
    if (target.source_sha256 && source.sha256 !== target.source_sha256) return "stale";
  }
  return "current";
}

function TargetIdentity({ target }: { target: ResearchAgentTargetReference }): React.JSX.Element {
  return <dl className="agent-approval-meta">
    <dt>ID</dt><dd><code>{target.id}</code></dd>
    {target.sha256 && <><dt>SHA-256</dt><dd><code>{target.sha256}</code></dd></>}
    {target.revision_hash && <><dt>Revision hash</dt><dd><code>{target.revision_hash}</code></dd></>}
    {target.revision !== undefined && <><dt>Revision</dt><dd>{target.revision}</dd></>}
    {target.source_id && <><dt>Source ID</dt><dd><code>{target.source_id}</code></dd></>}
    {target.source_sha256 && <><dt>Source SHA-256</dt><dd><code>{target.source_sha256}</code></dd></>}
    {target.selection && <><dt>Selection (pixels)</dt><dd>
      x {target.selection.x}, y {target.selection.y}, width {target.selection.width}, height {target.selection.height};
      {" "}T index {target.selection.t}, C index {target.selection.c}, Z index {target.selection.z}
      {target.selection.z_stop !== undefined ? ` to ${target.selection.z_stop} (exclusive)` : ""}; level {target.selection.level}
    </dd></>}
  </dl>;
}

export function AgentTargetLinks({ targets, snapshot, navigation = {}, unavailable = false, allowReview = false, compact = false }: {
  targets?: ResearchAgentTargetReference[];
  snapshot: ResearchSnapshot;
  navigation?: AgentActivityNavigation;
  unavailable?: boolean;
  allowReview?: boolean;
  compact?: boolean;
}): React.JSX.Element {
  if (!targets?.length) return <p className="agent-activity-note">No target recorded.</p>;
  return <ul className="agent-target-list" aria-label="Recorded targets">
    {targets.map((target, index) => {
      const state = unavailable ? "unavailable" : agentTargetState(target, snapshot, navigation.currentTargets);
      const callback = target.kind === "source" ? navigation.onOpenSource
        : target.kind === "result" ? navigation.onOpenResult
          : target.kind === "job" ? navigation.onOpenJob
            : target.kind === "workflow" ? navigation.onOpenWorkflow : undefined;
      const reason = state === "stale" ? "Stale because the recorded identity differs from the current target"
        : state === "unavailable" ? "Unavailable because the recorded target cannot be verified in the current study"
          : !callback ? "Navigation unavailable" : null;
      const label = `Open ${targetName(target)} ${target.id}`;
      const sourceName = state === "current" && target.kind === "source"
        ? snapshot.sources.find((item) => item.id === target.id)?.name : undefined;
      const result = state === "current" && target.kind === "result"
        ? snapshot.results.find((item) => item.id === target.id) : undefined;
      const job = target.kind === "job" ? snapshot.jobs.find((item) => item.id === target.id) : undefined;
      const previewAvailable = state === "current" && job?.state === "succeeded" &&
        ["model_preview", "cellpose_preview", "preview_recipe", "workflow_preview", "exploration_preview", "exploration_compare"].includes(job.operation) &&
        navigation.inspectablePreviewJobIds?.includes(target.id) && navigation.onInspectPreview;
      return <li key={`${target.kind}:${target.id}:${index}`}>
        <button type="button" className="agent-target-link" disabled={Boolean(reason)}
          aria-label={label} title={reason ?? label} onClick={() => callback?.(target)}>
          <span>{result ? `Open ${resultTitle(result)}` : <>Open {targetName(target)} {sourceName && !compact && `${sourceName}, `}<code>{target.id.slice(0, 8)}</code></>}</span>
          {!reason && <ArrowUpRight size={13} aria-hidden="true" />}
        </button>
        {reason && <span className="agent-target-reason">{reason}</span>}
        {state === "current" && job && (!compact || job.cancel_requested) && <span className="agent-activity-note">Recorded job state, {job.state}{job.cancel_requested ? ", stop requested" : ""}</span>}
        {allowReview && target.kind === "result" && navigation.onReviewResult && <button type="button" className="agent-target-link"
          disabled={state !== "current"} aria-label={`Review result ${target.id}`}
          title={state !== "current" ? reason ?? undefined : "Open human review for this exact result revision"}
          onClick={() => navigation.onReviewResult?.(target)}>Review result</button>}
        {previewAvailable && <button type="button" className="agent-target-link"
          aria-label={`Inspect preview ${target.id}`} onClick={() => navigation.onInspectPreview?.(target)}>Inspect preview</button>}
        {!compact && <details className="agent-target-identity">
          <summary>Exact {targetName(target)} target</summary>
          <TargetIdentity target={target} />
        </details>}
      </li>;
    })}
  </ul>;
}

// A tool call can prepare a task before a durable job exists. Only the job
// itself can say that it is queued, running or stopping.
const OPERATIONS: Record<string, [title: string, live?: string]> = {
  catalog: ["available tools", "checking available tools"],
  analysis_context: ["analysis access", "checking analysis access"],
  inspect_source: ["source inspection", "checking image details"],
  source_image: ["source image", "viewing the source image"],
  source_display: ["display settings", "reading display settings"],
  set_source_display: ["display update", "updating the display"],
  study_summary: ["study summary", "reading the study summary"],
  study_results: ["study results", "checking study results"],
  result: ["saved result", "reading a saved result"],
  result_view: ["result image", "viewing a result image"],
  inspect_result: ["result inspection", "inspecting a result"],
  describe_result: ["result details", "reading result details"],
  review_history: ["review history", "checking review history"],
  review_result: ["result review", "recording a review"],
  export_result: ["result export", "exporting a result"],
  export_vision_handoff: ["image handoff", "preparing an image handoff"],
  action_guide: ["action guide", "reading the action guide"],
  validate_action: ["action check", "checking an action"],
  inspect_action: ["study inspection", "inspecting study data"],
  submit_action: ["job submission", "submitting a job"],
  job_status: ["job status", "checking job status"],
  cancel_job: ["job cancellation", "requesting a stop"],
  recipe_guide: ["recipe guide", "reading the recipe guide"],
  validate_recipe: ["recipe check", "checking a recipe"],
  submit_recipe: ["analysis", "submitting an analysis"],
  run_recipe: ["analysis", "preparing an analysis"],
  preview_recipe: ["analysis preview", "previewing an analysis"],
  task_preview_get: ["saved preview", "reading a preview"],
  find_models: ["model search", "searching for models"],
  model_list: ["available models", "checking available models"],
  cellpose_model_status: ["Cellpose availability", "checking Cellpose availability"],
  tissue_model_profiles: ["tissue models", "checking tissue models"],
  tissue_model_status: ["tissue model availability", "checking a tissue model"],
  request_model_setup: ["model setup", "requesting model setup"],
  agent_task_read: ["task details", "reading task details"],
  agent_task_write: ["task update", "updating a task"],
  publish_plan: ["agent plan", "sharing a plan"],
  publish_assessment: ["agent assessment", "sharing an assessment"],
  resume: ["plan resumption", "resuming a plan"],
  propose_training: ["training proposal", "proposing training"],
  volume_view: ["3D view", "checking the 3D view"],
  volume_view_image: ["3D image", "viewing a 3D image"],
  set_volume_view: ["3D view update", "updating the 3D view"],
  volume_view_request_status: ["3D view request", "checking a 3D view request"],
  cancel_volume_view_request: ["3D view cancellation", "cancelling a 3D view request"],
  remote_submit: ["submit remote job", "submitting a remote job"],
  remote_status: ["check remote job", "checking a remote job"],
  remote_cancel: ["cancel remote job", "requesting a remote stop"],
  remote_retrieve: ["retrieve remote output", "retrieving remote output"],
  remote_attach: ["attach remote result", "attaching a remote result"],
  workflow_graph_inspect: ["workflow inspection", "checking a workflow"],
  workflow_graph_control: ["workflow update", "updating a workflow"],
  workflow_graph_validate: ["workflow check", "checking a workflow"],
  workflow_graph_get: ["workflow details", "reading a workflow"],
  workflow_graph_list: ["saved workflows", "checking saved workflows"],
  workflow_graph_preflight: ["workflow input check", "checking workflow inputs"],
  workflow_graph_status: ["workflow status", "checking workflow status"],
  workflow_graph_save: ["workflow", "saving a workflow"],
  workflow_graph_save_from_run: ["workflow", "saving a workflow"],
  workflow_graph_start: ["workflow start", "starting a workflow"],
  workflow_graph_advance: ["workflow step", "advancing a workflow"],
  workflow_graph_cancel: ["workflow cancellation", "requesting a workflow stop"],
  workflow_graph_continuation: ["workflow continuation", "checking the next step"],
  workflow_graph_continue: ["workflow continuation", "continuing a workflow"],
  workflow_graph_prepared_previews: ["workflow previews", "checking workflow previews"],
  workflow_list: ["saved workflows", "checking saved workflows"],
  workflow_get: ["workflow details", "reading a workflow"],
  workflow_preflight: ["workflow input check", "checking workflow inputs"],
  workflow_status: ["workflow status", "checking workflow status"],
  workflow_preview: ["workflow preview"], workflow_run: ["workflow"],
  exploration_list: ["parameter comparisons", "checking saved comparisons"],
  exploration_get: ["parameter comparison", "reading a comparison"],
  annotation_evaluation_run: ["annotation agreement"],
  annotation_evaluation_get: ["annotation agreement", "reading annotation agreement"],
  annotation_reference_run: ["freeze annotation reference", "preparing a reference"],
  annotation_reference_candidates: ["reference annotations", "checking reference annotations"],
  method_run: ["reusable method"], method_query: ["method measurements", "reading measurements"],
  method_result: ["method result", "reading a method result"],
  method_preflight: ["method input check", "checking method inputs"],
  method_list: ["method library", "checking available methods"],
  method_get: ["method package", "reading method details"],
  method_runtime: ["method runtime", "checking the method runtime"],
  correction_info: ["label details", "checking labels"],
  spotiflow_object_counts: ["Spotiflow counts", "reading spot counts"],
  organoidtracker_links: ["OrganoidTracker links", "checking track links"],
  tracking_result: ["tracking result", "reading tracks"],
  population_locate: ["object location", "locating an object"],
  population_query: ["population measurements", "reading population measurements"],
  population_gate_evaluate: ["population gate", "checking a population gate"],
  population_group_list: ["saved groups", "checking saved groups"],
  population_group_get: ["group membership", "checking group membership"],
  large_components_preflight: ["segmentation check", "checking segmentation inputs"],
  large_result_view: ["result region", "viewing a result region"],
  large_result_pick: ["object details", "reading object details"],
  large_result_locate: ["object location", "locating an object"],
  experiment_observations_get: ["saved Cells table", "reading the Cells table"],
  boundary_counts_get: ["field counts", "reading field counts"],
  instrument_comparison_get: ["instrument readings", "checking instrument readings"],
  plate_assay_get: ["plate assay results", "reading plate assay results"],
  intensity_catalog: ["intensity measurements", "checking intensity measurements"],
  intensity_preview: ["intensity preview", "previewing intensities"],
  intensity_get: ["intensity comparison", "reading an intensity comparison"],
  intensity_list: ["intensity comparisons", "checking intensity comparisons"],
  wound_closure_preview: ["wound closure preview", "previewing wound closure"],
  wound_closure_get: ["wound closure report", "reading a wound closure report"],
  wound_closure_list: ["wound closure reports", "checking wound closure reports"],
  wound_closure_query: ["wound closure measurements", "reading wound measurements"],
  spatial_density_preview: ["spatial density preview", "previewing spatial density"],
  spatial_density_get: ["spatial density report", "reading a density report"],
  spatial_density_list: ["spatial density reports", "checking density reports"],
  spatial_density_query: ["spatial density measurements", "reading density measurements"],
  cell_painting_profile: ["Cell Painting profiles", "comparing cell profiles"],
  nimbus_score: ["marker scores", "scoring a marker"],
  specialist_predict: ["image prediction"], trackastra_compare: ["track comparison", "comparing tracks"],
  microsam_prompts: ["saved µSAM boxes", "reading saved µSAM boxes"],
  microsam_segment: ["µSAM mask"], microsam_preview: ["µSAM preview"],
  plantseg_segment: ["PlantSeg cells"], livecell_segment: ["LIVECell segmentation"],
  stardist2d_segment: ["StarDist nuclei"], instanseg_segment: ["InstanSeg nuclei and cells"],
  tapenade_segment: ["Tapenade nuclei"], embryo_boundary_predict: ["embryo boundaries"],
  care_planaria_restore: ["CARE restoration"], spotiflow_preview: ["spot candidates"],
  organoid_positions_preview: ["organoid positions"], spotiflow3d_run: ["spots in a volume"],
  dynacell_preview: ["DynaCell preview"], mindgrab_preview: ["MindGrab preview"],
  classical_run: ["adaptive segmentation"], cellpose_preview: ["Cellpose preview"],
  cellpose_adopt: ["Cellpose result"], model_run: ["model result"], model_preview: ["model preview"],
  tissue_model_run: ["tissue analysis"], tissue_model_preview: ["tissue preview"],
  exploration_preview: ["analysis preview"], exploration_compare: ["preview comparison"], exploration_run: ["analysis"],
  perinuclear_run: ["perinuclear measurements"], spatial_distance_run: ["distance measurements"],
  morphometrics_run: ["shape measurements"], spatial_density_save: ["spatial density report"],
  wound_closure_save: ["wound closure report"], correct_result: ["result corrections"], roi_add: ["new region", "adding a region"],
  puncta_run: ["puncta detection"], associate_results: ["object association"], colocalisation_run: ["colocalisation"],
  track_results: ["object tracking"], correct_tracks: ["track corrections"],
  large_components_run: ["threshold segmentation"], large_result_delete: ["object deletion"],
};

export function operationLabel(operation: string | null, form: "title" | "live" = "title"): string | undefined {
  if (!operation || !Object.hasOwn(OPERATIONS, operation)) return;
  const [title, live] = OPERATIONS[operation];
  return form === "live" ? live ?? `preparing ${title}` : title;
}

const EVENT_STATES: Record<string, string> = {
  operation_inspected: "Inspected",
  operation_proposed: "Proposal validated",
  operation_submitted: "Submitted",
  operation_started: "Started",
  operation_completed: "Completed call",
  operation_failed: "Failed",
  operation_blocked: "Blocked",
  approval_requested: "Decision requested",
  approval_approved: "Approved once, awaiting execution",
  approval_denied: "Request denied",
  approval_expired: "Request expired",
  approval_consumed: "Approval consumed",
  session_connected: "Client connected",
  session_disconnected: "Client disconnected",
  session_paused: "Access paused",
  session_resumed: "Access resumed",
  policy_revoked: "Access revoked",
  job_stopped: "Job stop requested",
};

const JOB_OUTCOMES = { succeeded: "Completed", failed: "Failed", cancelled: "Cancelled", interrupted: "Interrupted" };

function eventModelTitle(event: ResearchAgentEventRecord, snapshot: ResearchSnapshot) {
  const targets = event.targets?.filter(item => item.kind === "job");
  if (targets?.length !== 1) return;
  const [target] = targets;
  if (!target.id || agentTargetState(target, snapshot) !== "current") return;
  const jobs = snapshot.jobs.filter(item => item.id === target.id);
  if (jobs.length !== 1 || jobs[0].operation !== event.operation) return;
  const [job] = jobs;
  if (job.owner && (!event.session_id || job.owner.session_id !== event.session_id ||
      job.owner.policy_sha256 !== event.policy_sha256)) return;
  // agentTargetState checks any recorded request hash. The engine also records
  // ID-only job targets for submissions and durable outcomes by this owner.
  if (target.sha256 === undefined) {
    if (!job.owner || !event.policy_sha256 || event.actor !== "agent") return;
    const outcome = jobOutcome(event);
    if (event.kind !== "operation_submitted" &&
        (!outcome || !job.id.startsWith(outcome.prefix) || job.state !== outcome.state)) return;
  } else if (!target.sha256) return;
  return jobModelTitle(job, snapshot);
}

function jobModelTitle(job: ResearchJob, snapshot: ResearchSnapshot) {
  const body = job.request.task_request;
  if (!body || typeof body !== "object") return;
  const model = "model_id" in body ? body.model_id : undefined;
  const models = snapshot.operations[job.operation]?.agent_models;
  if (!models?.length) return;
  const id = model === undefined && job.operation !== "specialist_predict" && models.length === 1 ? models[0].id : model;
  return models.some(m => m.id === id) ? zooTitle(id) : undefined;
}

/** An idle MCP connection can still own a running analysis between tool calls.
 * Session IDs alone are insufficient: the durable owner and live grant must agree. */
export function activeAgentJobLabel(snapshot: ResearchSnapshot): string | null {
  const state = snapshot.agent_sessions;
  if (!state || (state.status !== "connected_idle" && state.status !== "executing") ||
      state.pending_approval_count > 0 || state.approvals.some(item => item.state === "pending")) return null;
  const live = state.sessions.filter(session =>
    session.project_id === snapshot.project.project_id &&
    (session.state === "connected_idle" || session.state === "executing") &&
    state.policies.some(policy => policy.policy_sha256 === session.policy_sha256 &&
      policy.project_id === session.project_id && !policy.revoked && !policy.paused));
  if (!live.length) return null;
  const active = snapshot.jobs.filter(job => (job.state === "running" || job.state === "queued") &&
    live.some(session => job.owner?.session_id === session.session_id &&
      job.owner.policy_sha256 === session.policy_sha256 && session.owned_job_ids.includes(job.id)));
  if (!active.length) return null;
  if (active.length > 1) return `${active.length} active agent jobs`;
  const job = active[0];
  const title = jobModelTitle(job, snapshot) ?? operationLabel(job.operation) ?? "a job";
  if (job.cancel_requested) return `Stopping ${title}`;
  if (job.state === "queued") return `Agent queued ${title}`;
  const percent = Math.floor(job.progress * 100);
  const progress = percent > 0 && percent < 100 ? `, ${percent}%` : "";
  return `Agent running ${title}${progress}`;
}

function jobOutcome(event: ResearchAgentEventRecord) {
  if (event.kind !== "operation_completed" && event.kind !== "operation_failed") return null;
  const match = /^Job ([a-f0-9]{8}) (succeeded|failed|cancelled|interrupted)\.$/.exec(event.summary);
  return match ? { prefix: match[1], state: match[2] as "succeeded" | "failed" | "cancelled" | "interrupted" } : null;
}

/** A durable job event also records input dependencies. Prefer its recorded
 * output only when the exact job confirms it; never substitute an input result. */
function primaryTarget(event: ResearchAgentEventRecord, snapshot: ResearchSnapshot) {
  const outcome = jobOutcome(event);
  if (outcome) {
    const jobs = event.targets?.filter((target) => target.kind === "job" && target.id.startsWith(outcome.prefix)) ?? [];
    if (jobs.length !== 1) return undefined;
    const recordedJob = jobs[0];
    const job = snapshot.jobs.find((item) => item.id === recordedJob.id && item.operation === event.operation && item.state === outcome.state);
    if (job && outcome.state === "succeeded") {
      const output = event.targets?.find((target) => target.kind === "result" && job.result_ids.includes(target.id));
      if (output) return output;
    }
    return recordedJob;
  }
  return event.targets?.find((target) => target.kind === "result") ??
    event.targets?.find((target) => target.kind === "job") ?? event.targets?.[0];
}

function targetContext(targets: ResearchAgentTargetReference[] | undefined, snapshot: ResearchSnapshot,
  primary?: ResearchAgentTargetReference): string | null {
  if (!targets?.length) return null;
  const source = targets.find((target) => target.kind === "source");
  const bound = primary?.source_id ? primary : targets.find((target) => target.source_id);
  const sourceId = bound?.source_id ?? source?.id;
  const sourceHash = bound?.source_sha256 ?? source?.sha256;
  const current = snapshot.sources.find((item) => item.id === sourceId && sourceHash === item.sha256);
  const result = primary?.kind === "result" ? primary : undefined;
  return [sourceId ? (current?.name ?? `Source ${sourceId.slice(0, 8)}`) : null,
    result ? `result ${result.id.slice(0, 8)}${result.revision_hash ? `, rev ${result.revision_hash.slice(0, 8)}` : ""}` : null]
    .filter(Boolean).join(", ") || null;
}

const remoteEffects: Record<string, string> = {
  remote_submit: "Submits the staged task to the scheduler. A retry uses the same job.",
  remote_cancel: "Requests cancellation. Check Jobs for the scheduler’s confirmation.",
  remote_retrieve: "Downloads and verifies the output. Attachment is a separate decision.",
  remote_attach: "Adds the verified result to this study as unreviewed.",
};

function RemoteScope({ approval }: { approval: ResearchAgentApprovalRecord }) {
  const scope = approval.parameters_summary.remote;
  if (!scope || typeof scope !== "object") return null;
  const { alias, scheduler, queue, resources, measurement_channels: channels,
    processing_steps: steps, gates } = scope as Record<string, unknown>;
  if (typeof alias !== "string" || typeof scheduler !== "string" ||
      !resources || typeof resources !== "object") return null;
  const { cpus, memory_mb: ram, wall_minutes: minutes } = resources as Record<string, unknown>;
  return <dl className="agent-approval-meta">
    <dt>Target</dt><dd>{alias} ({scheduler.toUpperCase()}{typeof queue === "string" && queue ? `, queue ${queue}` : ""})</dd>
    {typeof cpus === "number" && typeof ram === "number" && typeof minutes === "number" &&
      <><dt>Reservation</dt><dd>{cpus} CPU{cpus === 1 ? "" : "s"}, {ram} MiB for {minutes} min</dd></>}
    {Array.isArray(channels) && channels.length > 0 && channels.every(Number.isInteger) &&
      <><dt>Measure</dt><dd>{channels.map(c => "C " + c).join(", ")}</dd></>}
    {typeof steps === "number" && steps > 0 && <><dt>Processing steps</dt><dd>{steps}</dd></>}
    {typeof gates === "number" && gates > 0 && <><dt>Gates</dt><dd>{gates}</dd></>}
  </dl>;
}

function RecipeScope({ approval, snapshot }: { approval: ResearchAgentApprovalRecord; snapshot: ResearchSnapshot }) {
  const region = approval.targets?.find(target => target.kind === "source" &&
    target.id === approval.source_id && target.sha256 === approval.source_sha256)?.selection;
  const source = snapshot.sources.find(item => item.id === approval.source_id && item.sha256 === approval.source_sha256);
  if (!region || !source) return null;
  const { width, height, x, y, t, c, z, z_stop, level } = region;
  const unit = source.metadata.geometry?.unit || source.metadata.physical_calibration?.unit?.trim() || "pixel";
  const raw = approval.parameters_summary.segmentation;
  const settings = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
  const method = settings.method === "components" ? "Connected components"
    : settings.method === "watershed" ? "Watershed" : settings.method === "transmitted_light" ? "Transmitted light" : null;
  return <dl className="agent-approval-meta">
    <dt>Region</dt><dd>{width} × {height} px at x {x}, y {y}, level {level}</dd>
    <dt>Indices</dt><dd>C {c}, Z {z}{z_stop !== undefined && ` to ${z_stop} (exclusive)`}, T {t}</dd>
    {method && <><dt>Method</dt><dd>{method}</dd></>}
    {typeof settings.threshold === "number" && Number.isFinite(settings.threshold) &&
      <><dt>Threshold</dt><dd>{settings.threshold}</dd></>}
    {settings.threshold === "otsu" && <><dt>Threshold</dt><dd>Otsu</dd></>}
    {(settings.method === "components" || settings.method === "watershed") &&
      (settings.polarity === "bright" || settings.polarity === "dark") &&
      <><dt>Foreground</dt><dd>{settings.polarity === "bright" ? "Above threshold" : "Below threshold"}</dd></>}
    {typeof settings.exclude_border === "boolean" &&
      <><dt>Border objects</dt><dd>{settings.exclude_border ? "Exclude" : "Keep"}</dd></>}
    {typeof settings.min_size === "number" && Number.isFinite(settings.min_size) && settings.min_size >= 0 &&
      <><dt>{z_stop === undefined ? "Min. area" : "Min. volume"}</dt><dd>{settings.min_size} {unit}{z_stop === undefined ? "²" : "³"}</dd></>}
  </dl>;
}

export function AgentApprovalDetails({ approval, snapshot, navigation, unavailable, decisionControls }: {
  approval: ResearchAgentApprovalRecord;
  snapshot: ResearchSnapshot;
  navigation?: AgentActivityNavigation;
  unavailable?: boolean;
  decisionControls?: ReactNode;
}): React.JSX.Element {
  // Older records still carry explicit source/result identity, even without targets.
  const targets = approval.targets ?? [
    ...(approval.source_id ? [{ kind: "source" as const, id: approval.source_id,
      ...(approval.source_sha256 ? { sha256: approval.source_sha256 } : {}) }] : []),
    ...(approval.result_id ? [{ kind: "result" as const, id: approval.result_id,
      ...(approval.revision_hash ? { revision_hash: approval.revision_hash } : {}),
      ...(approval.source_id ? { source_id: approval.source_id } : {}),
      ...(approval.source_sha256 ? { source_sha256: approval.source_sha256 } : {}) }] : []),
  ];
  const remote = Object.hasOwn(remoteEffects, approval.operation);
  const effect = remote ? remoteEffects[approval.operation] : approval.operation === "submit_recipe" ? "Runs the recipe and saves its result in this study."
    : approval.operation === "review_result"
    ? "Records an agent review decision for the recorded result revision."
    : approval.operation === "set_source_display"
      ? "Changes saved display settings at the recorded display revision."
      : approval.category === "export"
        ? "Writes an export to the granted destination."
        : approval.action_name === "large_result_delete"
          ? "Deletes the recorded derived result."
          : "Runs the recorded operation with the request parameters below.";
  return <div className="agent-approval-inspection">
    {approval.state === "pending" && <>
      {remote && <RemoteScope approval={approval} />}
      {(remote || approval.operation === "submit_recipe") && <RecipeScope approval={approval} snapshot={snapshot} />}
      <p className="agent-approval-consequence">{effect} Approve once authorizes this exact request, subject to scope and revision checks.</p>
      <p className="agent-approval-expiry"><Clock3 size={14} aria-hidden="true" /> Expires <RecordedTime value={approval.expires_at} /></p>
    </>}
    {approval.state === "approved" && <p className="agent-activity-note">Approval recorded; awaiting execution. Execution is not confirmed by approval alone.</p>}
    {decisionControls}
    <details className="agent-approval-provenance">
      <summary>Exact request and provenance</summary>
      <AgentTargetLinks targets={targets} snapshot={snapshot} navigation={navigation} unavailable={unavailable} />
      <dl className="agent-approval-meta">
        <dt>Requested by</dt><dd>{approval.client_id} (declared identity)</dd>
        <dt>State</dt><dd>{readable(approval.state)}</dd>
        <dt>Created</dt><dd><RecordedTime value={approval.created_at} /></dd>
        <dt>Expires</dt><dd><RecordedTime value={approval.expires_at} /></dd>
        {approval.decided_by && <><dt>Decided by</dt><dd>{approval.decided_by}</dd></>}
        {approval.decided_at && <><dt>Decision time</dt><dd><RecordedTime value={approval.decided_at} /></dd></>}
        {approval.decision_reason && <><dt>Decision reason</dt><dd>{approval.decision_reason}</dd></>}
        {approval.consumed_at && <><dt>Consumed</dt><dd><RecordedTime value={approval.consumed_at} /></dd></>}
      </dl>
      <details>
        <summary>Request identity and parameters</summary>
        <dl className="agent-approval-meta">
          {approval.operation === "submit_recipe" && approval.summary.startsWith("submit_recipe on ") &&
            <><dt>Request</dt><dd>{approval.summary}</dd></>}
          <dt>Request ID</dt><dd><code>{approval.id}</code></dd>
          <dt>Request SHA-256</dt><dd><code>{approval.request_hash}</code></dd>
          <dt>Policy SHA-256</dt><dd><code>{approval.policy_sha256}</code></dd>
          {approval.session_id && <><dt>Session ID</dt><dd><code>{approval.session_id}</code></dd></>}
          <dt>Category</dt><dd>{approval.category}</dd>
          {approval.display_revision !== null && <><dt>Display revision</dt><dd>{approval.display_revision}</dd></>}
        </dl>
        <pre>{JSON.stringify(approval.parameters_summary, null, 2)}</pre>
      </details>
    </details>
  </div>;
}

function ActivityRecord({ defaultExpanded, children }: { defaultExpanded: boolean; children: ReactNode }): React.JSX.Element {
  const [expanded, setExpanded] = useState(defaultExpanded);
  return <details className="agent-activity-record" open={expanded} onToggle={event => setExpanded(event.currentTarget.open)}>{children}</details>;
}

export function AgentActivityTimeline({ events, approvals, snapshot, navigation, unavailable = false, defaultExpanded = false }: {
  events: ResearchAgentEventRecord[];
  approvals: ResearchAgentApprovalRecord[];
  snapshot: ResearchSnapshot;
  navigation?: AgentActivityNavigation;
  unavailable?: boolean;
  defaultExpanded?: boolean;
}): React.JSX.Element {
  return <section className="agent-session-section agent-activity" aria-label="Agent activity timeline">
    <h3>Recent work</h3>
    {events.length > EVENT_LIMIT && <p className="agent-activity-note">Showing the latest {EVENT_LIMIT} of {events.length} recorded events.</p>}
    {!events.length && <p className="agent-activity-note">No agent activity recorded.</p>}
    <ol className="agent-activity-list">
      {events.slice(0, EVENT_LIMIT).map((event) => {
        const approval = event.approval_id ? approvals.find((item) => item.id === event.approval_id) : undefined;
        const primary = primaryTarget(event, snapshot);
        const otherTargets = event.targets?.filter((target) => target !== primary);
        const context = targetContext(event.targets, snapshot, primary);
        const primaryJob = !unavailable && primary?.kind === "job" && agentTargetState(primary, snapshot, navigation?.currentTargets) === "current"
          ? snapshot.jobs.find((job) => job.id === primary.id) : undefined;
        const outcome = jobOutcome(event);
        const status = outcome ? JOB_OUTCOMES[outcome.state] : EVENT_STATES[event.kind];
        const model = unavailable ? undefined : eventModelTitle(event, snapshot);
        const title = model ?? (status && event.operation
          ? (operationLabel(event.operation) ?? "agent action").replace(/^./, letter => letter.toUpperCase()) : status ?? event.summary);
        const tone = event.kind === "operation_failed" || outcome?.state === "interrupted" ? "danger"
          : event.kind === "operation_blocked" || event.kind === "approval_requested" || outcome?.state === "cancelled" ? "warning"
          : outcome?.state === "succeeded" ? "connected" : "neutral";
        const Icon = tone === "danger" || tone === "warning" ? CircleAlert
          : event.kind === "operation_completed" || event.kind === "operation_inspected" ? Check : ArrowUpRight;
        return <li className={`agent-activity-row tone-${tone}`} key={event.id}>
          <span className="agent-activity-mark"><Icon size={14} strokeWidth={1.6} aria-hidden="true" /></span>
          <div className="agent-activity-body">
            <div className="agent-activity-heading">
              <p className="agent-activity-summary">{title}</p>
              {status && title !== status && <span className={`agent-session-badge tone-${tone}`}>{status}</span>}
            </div>
            <div className="agent-activity-meta">
              <RecordedTime value={event.timestamp} compact />
            </div>
            {context && <p className="agent-activity-context">{context}</p>}
            {primary && <AgentTargetLinks targets={[primary]} snapshot={snapshot} navigation={navigation} unavailable={unavailable} compact />}
            <ActivityRecord defaultExpanded={defaultExpanded}>
              <summary>Recorded activity</summary>
              {title !== event.summary && <p className="agent-activity-note">{event.summary}</p>}
              <dl className="agent-approval-meta">
                {event.operation && <><dt>Operation</dt><dd><code>{event.operation}</code></dd></>}
                <dt>Actor</dt><dd>{event.actor}</dd>
                <dt>Event</dt><dd>{readable(event.kind)}</dd>
                <dt>Recorded</dt><dd><RecordedTime value={event.timestamp} /></dd>
                <dt>Event ID</dt><dd><code>{event.id}</code></dd>
                {event.session_id && <><dt>Session ID</dt><dd><code>{event.session_id}</code></dd></>}
                {event.policy_sha256 && <><dt>Policy SHA-256</dt><dd><code>{event.policy_sha256}</code></dd></>}
              </dl>
              {primary && <div className="agent-activity-target-record">
                <h4>Exact {targetName(primary)} target</h4><TargetIdentity target={primary} />
              </div>}
              {otherTargets?.length ? <AgentTargetLinks targets={otherTargets} snapshot={snapshot} navigation={navigation} unavailable={unavailable} />
                : !primary && <p className="agent-activity-note">No target recorded.</p>}
              {primaryJob && <p className="agent-activity-note">Current job state, {primaryJob.state}</p>}
            </ActivityRecord>
            {approval && <details className="agent-activity-request">
              <summary>Inspect request, {readable(approval.state)}</summary>
              <p className="agent-activity-summary">{approval.summary}</p>
              <AgentApprovalDetails approval={approval} snapshot={snapshot} navigation={navigation} unavailable={unavailable} />
            </details>}
            {event.approval_id && !approval && <p className="agent-activity-note">Request details unavailable, {event.approval_id}</p>}
          </div>
        </li>;
      })}
    </ol>
  </section>;
}
