import type { Acquisition, AcquisitionChoice, AcquisitionRequest, AcquisitionSamples } from "./acquisition";
import type { LifPreview, LifRegionRequest, LifValues } from "./lif-emission";
import type { ExportLifRequest, LifMapResponse, MapLifRequest } from "./lif-unmix";
import type { ResultQuery, ResultPage } from "./result-search";
import type { LineageBinding, LineageReview, ReviewAction, ReviewTip, LineageReceipt } from "./lineage-review";
import type { OrganoidPositionsApi } from "./organoid-positions";
import type { CellposeProfileId } from "./contracts";
import type { SpotiflowApi } from "./spotiflow";
import type { ResearchPerinuclearRecord } from "./perinuclear-contracts";
import type { ScientificExportRequest, ScientificExportPreview, ScientificExportReceipt } from "./scientific-export-contracts";
import type { StatisticsFigureExportRequest, StatisticsFigureExportReceipt } from "./statistics-figure-contracts";
import type { VolumeOpeningPreviewEvent } from "./volume-opening-preview";
import type { AnnotationDraftList, AnnotationDraftRequest } from "./annotation-drafts";
/** Renderer-safe records for the native research workbench bridge. */
export interface ResearchDimensions {
  t: number;
  c: number;
  z: number;
  y: number;
  x: number;
  s?: number;
}
export interface ResearchLevel {
  index: number;
  dimensions: ResearchDimensions;
  calibration?: { axes: string; spacing: number[]; unit: string } | null;
}
export interface ResearchSource {
  id: string;
  name: string;
  sha256: string;
  /** Validated display hierarchy, never a filesystem locator or source grant. */
  browser_location?: {
    relative_path: string;
    root: null | { id: string; name: string };
  };
  size_bytes?: number;
  source_kind?: "native" | "whole_slide" | "ome_zarr" | "medical";
  derivation?: Record<string, unknown>;
  locator_state?: "relink-required";
  relink_hint?: {
    selection_kind?: "series" | "file";
    file_count?: number;
    image_group?: string;
    multiscale_index?: number | null;
  };
  metadata: {
    estimated_decoded_bytes?: number;
    selected_series?: number;
    series_count?: number;
    format?: string;
    axes?: string;
    shape?: number[];
    geometry?: { axes?: string; unit?: string; frame?: string; affine?: number[][] };
    dimensions?: ResearchDimensions;
    levels?: ResearchLevel[];
    channel_names?: string[];
    channel_dtypes?: string[];
    sample_semantics?: string;
    palette?: {
      stored_index_dtype: "uint8" | "uint16";
      lookup_dtype: "uint16";
      lookup_policy: "actual-IFD-ColorMap";
      expansion: "exact-RGB-lookup-no-normalization";
    } | null;
    physical_calibration?: { axes?: string; unit?: string; spacing?: number[] } | null;
    plane_positions?: unknown[];
    timing?: {
      source?: string;
      elapsed_times?: number[];
      uniform_interval?: number | null;
      interval_unit?: string;
    } | null;
  };
}
export interface ResearchResult {
  schema?: "loci.research-result/v1" | "loci.research-result/v2";
  id: string;
  source_id: string;
  kind: string;
  tracking_summary?: { frame_count: number; track_count: number; association_count: number; edited: boolean };
  /** Fixed producing-method vocabulary; never contains a hash or source name. */
  method_label?: string;
  /** Study-local display name bound to the exact saved prediction, for navigation only. */
  trained_model_name?: string;
  /** Verified study card identity. Distinct models can share a display name. */
  trained_model_sha256?: string;
  created_at: string;
  revision_hash: string;
  object_count: number;
  source_sha256?: string;
  arrays?: Record<
    string,
    { shape?: number[]; dtype?: string; sha256?: string; [key: string]: unknown }
  >;
  geometry?: {
    axes?: string;
    affine?: number[][];
    unit?: string;
    frame?: string;
  } | null;
  selection?: (ResearchSelection & { elapsed_time_s?: number }) | null;
  channel_mapping?: Array<{
    model_input_index: number;
    model_channel: string;
    package_source_slot?: number;
    source_channel: number;
  }>;
  parent_id?: string | null;
  review?: ResearchReview | null;
  working_bytes?: number;
  label_import?: ResearchLabelImportIdentity;
  perinuclear?: ResearchPerinuclearRecord;
  spatial?: unknown;
  morphometrics?: unknown;
  annotation_evaluation?: unknown;
  /** Catalog bindings. Load the exact saved report before showing agreement metrics. */
  annotation_agreement_inputs?: {
    prediction: { result_id: string; revision_hash: string; labels_sha256: string; channel?: { index: number; name: string } };
    reference: { result_id: string; revision_hash: string; labels_sha256: string; channel?: { index: number; name: string } };
  };
  annotation_reference?: unknown;
  controlled_method?: unknown;
  microsam?: import("./microsam").MicrosamReceipt;
  stardist2d?: import("./stardist2d").StarDist2DPreviewResult["stardist2d"];
  series?: number;
  spotiflow3d?: import("./spotiflow3d").Spotiflow3DBinding;
  specialist?: {
    model_id: import("./specialists").SpecialistId; sha256: string; invert: boolean;
    declared_specimen?: import("./specialists").SpecialistSpecimen;
    declared_stain?: "hematoxylin-eosin"; source_samples?: "RGB" | "RGBA";
    spacing_yx_um?: [number, number]; working_shape_yx?: [number, number];
  };
  measurement_channels?: number[];
  intensity_layers?: Record<string, {role: string; unit: string; measured: boolean}>;
  embryo_boundary?: {model_id: string; checkpoint_sha256: string; series: number; layers: Record<string, {role: string; unit: string; measured: boolean}>};
  care_planaria?: import("./care-planaria").CarePlanariaResult["care_planaria"];
  plantseg?: {
    model_id: string; weights_sha256: string; series: number;
    measurements_scope: string; crop_boundary_object_count: number;
  };
  tissue_model?: {
    schema: "loci.puma-tissue-result/v1";
    label_semantics: "original_selected_compartment" | "edited_selected_compartment";
    preview: { preview_id: string; preview_hash: string };
    [key: string]: unknown;
  };
  /** Parent-label eligibility only; full source/grid/revision checks still apply. */
  perinuclear_nuclei_eligible?: boolean;
}
export type ResearchReview = {
  disposition: string;
  schema?: "loci.result-review/v2";
  event_id?: string;
  result_id?: string;
  revision_hash?: string;
  actor?: "human" | "agent";
  actor_id?: string;
  identity_assurance?: "declared";
  reviewed_at?: string;
  reason?: string;
  coverage?: string;
  previous_review_sha256?: string | null;
  authority?: { kind: "policy-delegation"; policy_sha256: string; delegation_id: string; client_id: string } | null;
};
export interface ResearchResultContextField {
  name: string;
  value: string | number | boolean | null | Array<string | number | boolean | null>;
  /** Exact allowlisted location in the immutable result record. */
  source: string;
}
export interface ResearchResultCliRecipe {
  status: "available" | "unsupported";
  route: "native-2d-level0-cpu-components-run-recipe" | null;
  operation: "run_recipe" | null;
  recipe_sha256: string | null;
  reason: string | null;
}
/** Desktop execute("describe_result", { result_id, revision_hash }); read-only.
 * No measurement rows, arbitrary provenance trees or canonical paths are returned.
 * Replay is a copied original request, never an instruction to execute it.
 */
export interface ResearchResultContext {
  schema: "loci.result-context/v1";
  result_id: string;
  revision_hash: string;
  source_id: string;
  source_sha256: string;
  kind: string;
  method_label: string;
  producing_method_label: string;
  engine_version: string | null;
  settings: ResearchResultContextField[];
  runtime: ResearchResultContextField[];
  model: ResearchResultContextField[];
  importer: ResearchResultContextField[];
  correction: ResearchResultContextField[];
  selection: ResearchResult["selection"];
  calibration: ResearchResult["geometry"];
  channels: {
    segmentation: number | null;
    measurement: number[] | null;
    names: Array<{ index: number; name: string | null; source: string }> | null;
  };
  measurement_basis: string | null;
  parents: Array<{
    result_id: string; revision_hash: string; kind: string; method_label: string;
    revision_bound: boolean;
  }>;
  unavailable: string[];
  replay: {
    status: "available" | "unsupported";
    operation: "run_recipe" | "classical_run" | "morphometrics_run" | null;
    request: Record<string, unknown> | null;
    reason: string | null;
  };
  cli_recipe?: ResearchResultCliRecipe;
}
export interface ResearchLabelImportProducer {
  name: string;
  version: string | null;
  model?: string;
  mode?: string;
  checkpoint?: string;
  checkpoint_digest?: string;
}
export interface ResearchUsamHandoffBinding {
  schema: "loci.usam-handoff-binding/v1";
  handoff_id: string;
  manifest_sha256: string;
  export_identity_basis: "verified-loci-study-handoff";
  binding_source: "manifest-and-study-handoff" | "study-handoff-id";
  exported_input_file_sha256: string;
  exported_input_array_sha256: string;
  exported_input_dtype: string;
  exported_input_shape: [number, number] | [number, number, number];
  exported_input_axes: "YX" | "ZYX";
  mask_origin_verified_by_loci: false;
  model_validation: "unknown";
}
export interface ResearchUsamHandoffInput {
  file_name: "input.tif";
  file_sha256: string;
  file_size_bytes: number;
  array_sha256: string;
  dtype: string;
  shape: [number, number] | [number, number, number];
  axes: "YX" | "ZYX";
  compression: string;
  value_preservation: "exact-original-native-scalar-samples";
}
export interface ResearchUsamHandoffRecord {
  schema: "loci.usam-handoff/v1";
  handoff_id: string;
  export_origin: "verified-loci-native-export";
  source_id: string;
  source_sha256: string;
  source_name: string;
  selection: ResearchSelection;
  measurement_channel: { index: number; name: string; basis: "raw-source-channel-values" };
  geometry: ResearchResult["geometry"];
  calibration: { status: "known" | "unknown"; unit: string; axes: "YX" | "ZYX"; spacing: number[] | null };
  input: ResearchUsamHandoffInput;
  label_profile: {
    profile: "scalar-native-yx/v1" | "scalar-native-zyx/v1";
    alignment: "same-native-yx-grid" | "same-native-zyx-grid";
    axes: "YX" | "ZYX";
    shape: [number, number] | [number, number, number];
    allowed_dtypes: Array<"uint8" | "uint16" | "uint32">;
    background_value: 0;
    format: "TIFF";
  };
  upstream_reference: { tool: "micro-sam"; version: string; commit: string };
  validation: "not-established";
  manifest_sha256: string;
}
export interface ResearchUsamHandoffReceipt {
  schema: "loci.usam-handoff-receipt/v1";
  basename: string;
  handoff_id: string;
  manifest_sha256: string;
  export_origin: "verified-loci-native-export";
  source_id: string;
  source_sha256: string;
  selection: ResearchSelection;
  measurement_channel: { index: number; name: string; basis: "raw-source-channel-values" };
  geometry: ResearchResult["geometry"];
  calibration: { status: "known" | "unknown"; unit: string; axes: "YX" | "ZYX"; spacing: number[] | null };
  input: ResearchUsamHandoffInput;
  label_profile: ResearchUsamHandoffRecord["label_profile"];
  validation: "not-established";
  artifacts: Record<"input.tif" | "manifest.json" | "README.md", { sha256: string; size_bytes: number }>;
}
export interface ResearchLabelImportIdentity {
  file_name: string;
  producer: ResearchLabelImportProducer | null;
  format: string;
  profile: string;
  source_sha256: string;
  file_sha256: string;
  original_dtype: string;
  shape: [number, number] | [number, number, number];
  handoff?: ResearchUsamHandoffBinding;
}
export interface ResearchLabelsImportBinding {
  source_id: string;
  source_sha256: string;
  selection: ResearchSelection;
  working_bytes: number;
  handoff_id?: string;
  use_handoff_manifest?: boolean;
}
export interface ResearchLabelsImportPreview extends ResearchLabelsImportBinding {
  grant_id: string;
  geometry: ResearchResult["geometry"];
  file_name: string;
  file_sha256: string;
  file_size_bytes: number;
  original_dtype: "uint8" | "uint16" | "uint32";
  shape: [number, number] | [number, number, number];
  axes: "YX" | "ZYX";
  object_count: number;
  labels_sha256: string;
  format: "TIFF";
  profile: "scalar-native-yx/v1" | "scalar-native-zyx/v1";
  preview?: {
    plane: "XY";
    index: number;
    source_z: number;
    selection: ResearchSelection;
    basis: "single-native-plane-overlay";
  };
  handoff?: ResearchUsamHandoffBinding;
  estimated_working_bytes: number;
  measurement_channel: { index: number; name: string; basis: "raw-source-channel-values" };
  calibration_handling: Record<string, unknown>;
  image: string;
  preview_width: number;
  preview_height: number;
}
export interface ResearchChannelDeclaration {
  index: number;
  name: string;
  marker: string;
  fluorophore: string;
  declaration: string;
}
export interface ResearchChannelMetadata {
  source_id: string;
  source_sha256: string;
  original_names: string[];
  revision: number;
  channels: ResearchChannelDeclaration[];
  basis: string;
}
export interface ResearchRecipe {
  input_transform?: "rgb_intensity";
  steps: Array<Record<string, unknown>>;
  segmentation: Record<string, unknown> | null;
  measurement_channels: number[];
  gates: Array<{
    name: string;
    channel: string;
    statistic: "mean" | "sum" | "max";
    threshold: number;
    control: string;
  }>;
  working_bytes: number;
  references?: Partial<Record<
    "flatfield" | "darkfield",
    { source_id: string; selection: ResearchSelection }
  >>;
}
export type ResearchAgentDisclosure =
  | "geometry"
  | "source_names"
  | "previews"
  | "measurements"
  | "provenance"
  | "agent_metadata";
export interface ResearchAgentInteractiveAccess {
  allow_image: boolean;
  allow_display: boolean;
  allow_handoff: boolean;
  channels: number[];
  handoff_names: string[];
  parameters: Partial<Record<"threshold" | "min_size", { min: number; max: number }>>;
}
export interface ResearchAgentVolumeAccess {
  read: boolean;
  write: boolean;
  image: boolean;
  fields: Array<"t" | "channels" | "result" | "selected_object" | "representation" | "camera" | "crosshair_source_xyz" | "clipping" | "refinement" | "layout" | "labels">;
}
export interface ResearchVisionRequest {
  source_id: string;
  selection: ResearchSelection;
  channels: Array<{ channel: number; low: number; high: number; gamma: number; color: string; opacity: number; visible: boolean }>;
  projection: "plane" | "max" | "mean";
  max_size: number;
}
export interface ResearchVisionReceipt {
  schema: "loci.vision-handoff-receipt/v1";
  basename: string;
  source_id: string;
  source_sha256: string;
  status: "provisional-visualization";
  artifacts: Record<string, { sha256: string; size_bytes: number }>;
}
export type ResearchAgentPermissionMode =
  | "inspect_only"
  | "ask_approval"
  | "full_access";
export type ResearchAgentSessionState =
  | "configuration_ready"
  | "connected_idle"
  | "executing"
  | "awaiting_approval"
  | "paused"
  | "interrupted"
  | "disconnected"
  | "failed";
export type AgentZooModel = {
  id: import("./model-library").ModelLibrarySelectionId;
  sha256: string;
  declaration?: "cell-painting" | "single-field-multiplex" | "hematoxylin-eosin" | "planaria-nuclear-fluorescence" | "live-mouse-embryo-membrane"
    | "healthy-unperturbed-ipsc-phase3d" | "structural-head-mri" | import("./specialists").SpecialistSpecimen;
};
export interface ResearchAgentAccessRequest {
  zoo_models?: AgentZooModel[];
  tissue_model?: ResearchTissueRequest;
  client?: "codex" | "antigravity" | "claude" | "other";
  allow_nuclei_model?: boolean;
  saved_table_sha256?: string;
  allow_cellpose_model?: boolean;
  cellpose_profile_id?: CellposeProfileId;
  allow_cellpose_setup_request?: boolean;
  cellpose_measurement_channels?: number[];
  allow_workflow_graph?: boolean;
  allow_task_records?: boolean;
  source_id: string;
  selection: ResearchSelection;
  recipe: ResearchRecipe;
  permission_mode?: ResearchAgentPermissionMode;
  interactive?: ResearchAgentInteractiveAccess;
  volume_views?: ResearchAgentVolumeAccess;
  delegation?: {
    client_id: string;
    expires_at: string | null;
    result_scope: "pinned-recipes" | "granted-sources";
    allow_review: boolean;
  };
  actions?: string[];
  source_scope?: { mode: "study-sources"; sources: Array<{ id: string; sha256: string }> };
  export_scope?: "listed" | "directory";
  allow_preview: boolean;
  allow_run: boolean;
  allow_export: boolean;
  export_names: string[];
  disclosures: ResearchAgentDisclosure[];
  limits: { cpu_seconds: number; memory_bytes: number; concurrency: number };
}
export interface ResearchTableAccessRequest {
  preset: "saved-table-only";
  client: "codex" | "antigravity" | "claude";
  saved_table_sha256: string;
  expires_at: string | null;
  limits: ResearchAgentAccessRequest["limits"];
}
export interface ResearchAgentAccessReceipt {
  zoo_models?: AgentZooModel[];
  tissue_model?: ResearchTissueRequest;
  nuclei_model_sha256?: string;
  saved_table_sha256?: string;
  cellpose_model_sha256?: string;
  cellpose_scope?: { source_id: string; selection: ResearchSelection; measurement_channels: number[]; profile_id?: CellposeProfileId };
  verification_prompt?: string;
  codex_workspace?: "codex-workspace";
  codex_config_filename?: "codex-workspace/.codex/config.toml";
  antigravity_workspace?: "antigravity-workspace";
  antigravity_config_filename?: "antigravity-workspace/.agents/mcp_config.json";
  antigravity_plugin_filename?: string;
  schema: "loci.agent-policy/v1" | "loci.agent-policy/v3" | "loci.agent-policy/v4" | "loci.agent-policy/v5" | "loci.agent-policy/v6" | "loci.agent-policy/v7" | "loci.agent-policy/v8" | "loci.agent-policy/v9";
  volume_views?: ResearchAgentVolumeAccess;
  policy_sha256: string;
  project_id: string;
  recipe_sha256: string;
  policy_filename: string;
  config_filename: string;
  plugin_filename?: "plugin/plugin.json";
  permission_mode?: ResearchAgentPermissionMode;
  delegation?: { id: string; client_id: string; expires_at: string | null; result_scope: "pinned-recipes" | "granted-sources" };
  actions?: string[];
  sources?: Array<{ id: string; sha256: string }>;
  export_scope?: "listed" | "directory";
  disclosures: ResearchAgentDisclosure[];
  operations: string[];
  source_id: string;
  selection: ResearchSelection;
}
export type ResearchTableAccessReceipt = Pick<ResearchAgentAccessReceipt,
  "policy_sha256" | "project_id" | "policy_filename" | "config_filename" | "plugin_filename" |
  "codex_workspace" | "codex_config_filename" | "antigravity_workspace" |
  "antigravity_config_filename" | "antigravity_plugin_filename" | "disclosures" | "operations"
> & {
  schema: "loci.agent-policy/v10";
  saved_table_sha256: string;
  permission_mode: "inspect_only";
  actions: ["experiment_observations_get"];
  verification_prompt: string;
  delegation: { id: string; client_id: string; expires_at: string | null; result_scope: "saved-table" };
};
// Wire records from agent_sessions_snapshot; private_* fields never cross RPC.
export interface ResearchAgentPolicyRecord {
  /** Missing on legacy grants. Null only when no expiry is recorded. */
  expires_at?: string | null;
  saved_table_sha256?: string;
  boundary_sha256?: string;
  instrument_view?: import("./instrument").InstrumentPin;
  instrument_selection?: import("./instrument").InstrumentSelection;
  policy_sha256: string;
  project_id: string;
  schema: string;
  permission_mode: ResearchAgentPermissionMode;
  initial_permission_mode: ResearchAgentPermissionMode;
  created_at: string;
  updated_at: string;
  paused: boolean;
  revoked: boolean;
  revoke_reason: string | null;
  bundle_name: string;
  client_id: string;
  identity_assurance: "declared";
  has_export_grant: boolean;
  allow_agent_review: boolean;
  operations: string[];
  actions: string[];
  disclosures: string[];
  source_ids: string[];
  state: ResearchAgentSessionState;
}
export interface ResearchAgentSessionRecord {
  session_id: string;
  policy_sha256: string;
  project_id: string;
  bundle_name: string;
  client_id: string;
  client_version: string | null;
  identity_assurance: "declared";
  permission_mode: ResearchAgentPermissionMode;
  state: ResearchAgentSessionState;
  current_operation: string | null;
  current_target: Record<string, unknown> | null;
  active_job_id: string | null;
  active_approval_id: string | null;
  owned_job_ids: string[];
  recent_result_ids: string[];
  tool_calls_count: number;
  last_operation: string | null;
  last_error: string | null;
  disconnect_reason: string | null;
  started_at: string;
  last_heartbeat_at: string;
  updated_at: string;
  ended_at: string | null;
}
export interface ResearchAgentTargetReference {
  kind: "source" | "result" | "job" | "workflow" | "population_group" | "intensity_report" | "exploration";
  id: string;
  sha256?: string;
  revision_hash?: string;
  revision?: number;
  source_id?: string;
  source_sha256?: string;
  selection?: ResearchSelection;
}
export interface ResearchAgentApprovalRecord {
  explicit_approval_required?: boolean;
  targets?: ResearchAgentTargetReference[];
  id: string;
  session_id: string | null;
  policy_sha256: string;
  project_id: string;
  client_id: string;
  operation: string;
  action_name: string;
  category: string;
  request_hash: string;
  source_id: string | null;
  source_sha256: string | null;
  result_id: string | null;
  revision_hash: string | null;
  display_revision: number | null;
  destination_name: string | null;
  summary: string;
  parameters_summary: Record<string, unknown>;
  state: "pending" | "approved" | "consumed" | "denied" | "cancelled" | "expired" | "stale";
  decided_by: string | null;
  decision_reason: string | null;
  created_at: string;
  updated_at: string;
  decided_at: string | null;
  consumed_at: string | null;
  expires_at: string;
}
export interface ResearchAgentEventRecord {
  targets?: ResearchAgentTargetReference[];
  id: string;
  session_id: string | null;
  policy_sha256: string | null;
  approval_id: string | null;
  kind: string;
  operation: string | null;
  summary: string;
  actor: string;
  timestamp: string;
}
export interface ResearchAgentCapabilityEntry {
  operation: string;
  summary: string;
  mutates: boolean;
  status: "supported_via_mcp" | "supported_with_grant" | "gui_only_gap";
  mcp_tool: string | null;
  grant_requirement: string | null;
  reason: string | null;
}
export interface ResearchAgentCapabilityMap {
  schema: "loci.agent-capability-map/v1";
  entries: ResearchAgentCapabilityEntry[];
  counts: {
    supported_via_mcp: number;
    supported_with_grant: number;
    gui_only_gap: number;
    total: number;
  };
}
export interface ResearchAgentSessionsSnapshot {
  schema: "loci.agent-sessions/v1";
  status: ResearchAgentSessionState | "none";
  connected_count: number;
  pending_approval_count: number;
  policies: ResearchAgentPolicyRecord[];
  sessions: ResearchAgentSessionRecord[];
  approvals: ResearchAgentApprovalRecord[];
  events: ResearchAgentEventRecord[];
  capability_map: ResearchAgentCapabilityMap;
  tasks?: ResearchAgentTaskRecord[];
}
export interface ResearchAgentTaskStep {
  id: string;
  title: string;
  state: "planned" | "in_progress" | "complete" | "blocked";
  note: string;
  targets: ResearchAgentTargetReference[];
}
export interface ResearchAgentAssessment {
  id: string;
  summary: string;
  observations: string[];
  limitations: string[];
  targets: ResearchAgentTargetReference[];
  created_at: string;
  session_id: string;
  client_id: string;
  stale: boolean;
}
/** Agent-authored interpretation; never a job receipt or human scientific review. */
export interface ResearchAgentTaskRecord {
  id: string;
  revision: number;
  policy_sha256: string;
  session_id: string;
  client_id: string;
  created_at: string;
  updated_at: string;
  updated_by: "agent" | "human";
  goal: string;
  steps: ResearchAgentTaskStep[];
  state: "active" | "awaiting_review" | "complete" | "cancelled";
  targets: ResearchAgentTargetReference[];
  assessments: ResearchAgentAssessment[];
  stale: boolean;
}
export type ResearchAgentControlRequest =
  | { action: "edit_task"; task_id: string; expected_revision: number; goal: string; steps: Array<{ id: string; title: string }> }
  | { action: "cancel_task"; task_id: string; expected_revision: number }
  | { action: "approve_request"; approval_id: string; reason?: string; inspected_preview?: { preview_id: string; preview_sha256: string; preview_job_id: string } }
  | { action: "deny_request"; approval_id: string; reason?: string }
  | { action: "set_permission_mode"; policy_sha256: string; permission_mode: ResearchAgentPermissionMode }
  | { action: "pause_session" | "resume_session"; policy_sha256: string }
  | { action: "disconnect_session"; session_id: string }
  | { action: "stop_job"; job_id: string; session_id: string }
  | { action: "revoke_policy"; policy_sha256: string };
export interface ResearchSample {
  id: string;
  revision: number;
  data: ResearchSampleData;
}
export interface ResearchSampleData {
  study: string;
  sample: string;
  condition: string;
  biological_replicate?: string | null;
  plate?: string | null;
  well?: string | null;
}
export type ResearchJobState =
  | "queued"
  | "running"
  | "succeeded"
  | "failed"
  | "cancelled"
  | "interrupted";
export interface ResearchJob {
  batch_field?: {
    schema: "loci.batch-field/v1";
    plan_sha256: string;
    field_sha256: string;
    index: number;
    count: number;
  };
  id: string;
  owner?: { policy_sha256: string; session_id: string | null };
  operation: string;
  request: Record<string, unknown>;
  request_key: string;
  request_hash: string;
  state: ResearchJobState;
  created_at: string;
  updated_at: string;
  progress: number;
  cancel_requested: boolean;
  result_ids: string[];
  error: string | null;
}
export type ResearchActivity = { project_id: string } & (
  | { kind: "snapshot"; cursor: string | null; snapshot: ResearchSnapshot }
  | { kind: "idle"; cursor: string }
  | { kind: "progress"; cursor: string; changes: Pick<ResearchJob, "id" | "request_hash" | "progress" | "updated_at">[] }
);
export interface ResearchBatchSourceBinding {
  id: string;
  sha256: string;
}
export interface ResearchBatchTask {
  operation: "run_recipe" | "classical_run" | "cellpose_run" | "workflow_run";
  source: ResearchBatchSourceBinding;
  request: Record<string, unknown>;
}
export interface ResearchBatchReceipt {
  batch_id: string;
  jobs: ResearchJob[];
}
export interface ResearchWorkspaceChange {
  expected_revision: number;
  sources: Array<{ id: string; sha256: string; visible: boolean }>;
  results: Array<{ id: string; revision_hash: string; visible: boolean }>;
}
export interface ResearchSourceOrderChange {
  expected_revision: number;
  sources: Array<{ id: string; sha256: string }>;
}
export interface ResearchSnapshot {
  project: { title: string; schema?: string; project_id?: string; counts?: Record<string, number>; first_study?: {
    example_id: string; source_id: string; source_sha256: string;
  } };
  sources: ResearchSource[];
  results: ResearchResult[];
  workspace?: { revision: number; closed_sources: ResearchSource[]; hidden_results: ResearchResult[] };
  samples: ResearchSample[];
  recipes: unknown[];
  displays: unknown[];
  channels?: Array<{
    id: string;
    revision: number;
    data: Omit<ResearchChannelMetadata, "source_id" | "revision" | "basis">;
  }>;
  selections: Array<{
    id: string;
    revision: number;
    data: { result_id: string; revision_hash: string };
  }>;
  comparisons?: Array<{
    id: string;
    revision: number;
    updated_at: string;
    data: Record<string, unknown>;
  }>;
  jobs: ResearchJob[];
  operations: Record<string, { mutates: boolean; summary: string; agent_execution?: "read" | "task"; agent_models?: AgentZooModel[] }>;
  agent_sessions?: ResearchAgentSessionsSnapshot;
}
export interface ResearchImageImportReceipt {
  snapshot: ResearchSnapshot;
  imported_sources: Array<Pick<ResearchSource, "id" | "sha256">>;
}
export interface ResearchSelection {
  x: number;
  y: number;
  width: number;
  height: number;
  t: number;
  c: number;
  z: number;
  z_stop?: number;
  level: number;
}

/** Continuous level-zero XYZ is the native level XYZ times scale plus translation. */
export type VolumeLevelZeroIndexTransform = {
  scale_xyz: [number, number, number];
  translation_xyz: [number, number, number];
};

export type VolumeFigurePayloadRecord = {
  role: "whole-volume-context" | "level-zero-focus" | "native-detail-focus";
  data_sha256: string;
  t: number;
  level: number;
  dimensions_xyz: [number, number, number];
  native_level_dimensions_xyz: [number, number, number];
  source_dimensions_xyz: [number, number, number];
  source_extent_xyzxyz: [number, number, number, number, number, number];
  origin_xyz: [number, number, number];
  spacing_xyz: [number, number, number];
  direction_3x3: [number, number, number, number, number, number, number, number, number];
  affine_4x4: number[][];
  unit: "pixel" | "nm" | "um" | "mm" | "m";
  frame: "image" | "RAS" | "LPS";
  scalar_type: string;
  source_dtypes: string[];
  component_indices: number[];
  encoding_basis: string;
  byte_length: number;
  sampling: {
    method: string;
    source_indices_xyz: [number[], number[], number[]];
    level_zero_indices_xyz: [number[], number[], number[]];
    level_zero_index_transform?: VolumeLevelZeroIndexTransform;
  };
};

export type VolumeChannelCompositing = "opacity-weighted-channels/v1";

export type VolumeFigureManifestV1 = {
  schema_version: "loci.volume-figure/v1";
  figure: {
    kind: "screen-resolution-rendered-figure";
    format: "png";
    width_px: number;
    height_px: number;
    device_pixel_ratio: number;
    capture_scale: 1;
  };
  source: { source_id: string; source_sha256: string; t: number };
  payloads: { context: VolumeFigurePayloadRecord; focus: VolumeFigurePayloadRecord | null };
  representation: {
    mode: "volume" | "mpr";
    extent: "context" | "focus";
    interpolation: "linear";
    shading: boolean;
    lighting?: { ambient: number; diffuse: number; specular: number; specular_power: number; gradient_opacity: false } | null;
    orientation_axes: true;
  };
  camera: {
    projection: "perspective" | "parallel";
    position_xyz: [number, number, number];
    focal_point_xyz: [number, number, number];
    view_up_xyz: [number, number, number];
    clipping_range: [number, number];
    view_angle_degrees: number;
    parallel_scale: number | null;
  };
  transfers: Array<{
    channel_index: number;
    name: string;
    color_rgb: [number, number, number];
    color_mode: "constant" | "intensity";
    window: { low: number; high: number; gamma: number };
    opacity: number;
    visible: boolean;
    source_opacity_points: [number, number][];
    resolved_points: Array<{
      scalar: number;
      opacity: number;
      color_rgb: [number, number, number];
    }>;
    opacity_unit_distance: number | null;
    provenance: Record<string, string>;
  }>;
  clipping: { enabled: false } | {
    enabled: true;
    axis: "x" | "y" | "z";
    position_percent: number;
    plane_origin_xyz: [number, number, number];
    plane_normal_xyz: [number, number, number];
  };
  mpr: null | {
    context_display_indices_xyz: [number, number, number];
    active_payload_indices_xyz: [number, number, number];
    source_indices_xyz: [number, number, number];
    world_xyz: [number, number, number];
  };
  background: { rgb: [number, number, number] };
  software: {
    renderer: "vtk.js";
    renderer_version: "36.12.0";
    capture_method: "captureNextImage";
  };
  provenance: {
    artifact_semantics: "Rendered display RGB at native canvas resolution; not original-value scientific data.";
    screen_resolution_only: true;
    scale_bar_included: false;
    high_resolution_claim: false;
    biological_or_clinical_validation_claim: false;
    metadata_contains_source_pixel_data: false;
  };
};

export type VolumeFigureManifestV2 = {
  schema_version: "loci.volume-figure/v2";
  figure: {
    kind: "screen-resolution-rendered-figure";
    format: "png";
    width_px: number;
    height_px: number;
    device_pixel_ratio: number;
    capture_scale: 1;
  };
  source: { source_id: string; source_sha256: string; t: number };
  payloads: { context: VolumeFigurePayloadRecord; focus: VolumeFigurePayloadRecord | null };
  representation: {
    mode: "volume" | "mpr";
    extent: "context" | "focus";
    interpolation: "linear";
    channel_compositing: VolumeChannelCompositing | null;
    shading: boolean;
    blend_mode: "blend" | "normal_shading" | "mip" | "average" | "minip" | null;
    projection_reducer: "sample-distance-weighted-mean/v1" | null;
    quality: number | null;
    lighting: { ambient: number; diffuse: number; specular: number; specular_power: number; gradient_opacity: false } | null;
    orientation_axes: true;
  };
  camera: {
    projection: "perspective" | "parallel";
    position_xyz: [number, number, number];
    focal_point_xyz: [number, number, number];
    view_up_xyz: [number, number, number];
    clipping_range: [number, number];
    view_angle_degrees: number;
    parallel_scale: number | null;
  };
  transfers: Array<{
    channel_index: number;
    name: string;
    color_rgb: [number, number, number];
    color_mode: "constant" | "intensity";
    window: { low: number; high: number; gamma: number };
    opacity: number;
    visible: boolean;
    source_opacity_points: [number, number][];
    resolved_points: Array<{
      scalar: number;
      opacity: number;
      color_rgb: [number, number, number];
    }>;
    opacity_unit_distance: number | null;
    provenance: Record<string, string>;
  }>;
  clipping: { enabled: false } | {
    enabled: true;
    axis: "x" | "y" | "z";
    position_percent: number;
    plane_origin_xyz: [number, number, number];
    plane_normal_xyz: [number, number, number];
  };
  mpr: null | {
    context_display_indices_xyz: [number, number, number];
    active_payload_indices_xyz: [number, number, number];
    source_indices_xyz: [number, number, number];
    world_xyz: [number, number, number];
  };
  background: { rgb: [number, number, number] };
  software: {
    renderer: "vtk.js";
    renderer_version: "36.12.0";
    capture_method: "captureNextImage";
  };
  provenance: {
    artifact_semantics: "Rendered display RGB at native canvas resolution; not original-value scientific data.";
    screen_resolution_only: true;
    scale_bar_included: false;
    high_resolution_claim: false;
    biological_or_clinical_validation_claim: false;
    metadata_contains_source_pixel_data: false;
  };
};

export type VolumeFigureManifest = VolumeFigureManifestV1 | VolumeFigureManifestV2;

export type VolumeFigureExportRequest = {
  schema_version: "loci.volume-figure-request/v1";
  source_id: string;
  source_sha256: string;
  width_px: number;
  height_px: number;
  png_base64: string;
  manifest: VolumeFigureManifest;
};

export type VolumeFigureExportReceipt = {
  basename: string;
  width: number;
  height: number;
  hashes: { "image.png": string; "manifest.json": string };
};
export const RECENT_WORK_READ_ERRORS = {
  inaccessible: "Recent work could not be read. Check access to the application data folder and try again.",
  invalid: "Recent work could not be verified. Restore an intact session record and try again.",
} as const;

export interface ManagedSessionSummary {
  sessionId: string;
  title: string;
  storage: "managed" | "saved";
  saved: boolean;
  status: "ready" | "recoverable";
  reason: "saved-study-missing" | "saved-study-unsafe" | "managed-session-missing" | "managed-session-unsafe" | null;
  canKeep: boolean;
  canDiscard: boolean;
  /** Registry activity time, not scientific source or result metadata. */
  updatedAt?: string;
}
export type ManagedSessionState = { status: "empty" } | ManagedSessionSummary;

export type BatchChannelColorPalette = Array<{ channel: number; color: string }>;
export interface BatchChannelColorChange {
  channel: number;
  channel_name: string;
  old_color: string;
  new_color: string;
}
export interface BatchChannelColorSource {
  source_id: string;
  source_name: string;
  revision: number;
  status: "ready" | "applied" | "unchanged" | "skipped";
  reason: string | null;
  changes: BatchChannelColorChange[];
}
export interface BatchChannelColorsResponse {
  preview_only: boolean;
  total_sources: number;
  applicable_count: number;
  applied_count: number;
  skipped_count: number;
  affected_sources: BatchChannelColorSource[];
  previous_palettes: Record<string, BatchChannelColorPalette>;
  new_revisions: Record<string, number>;
}
export type ResearchExecuteOptions =
  /** Stable identity of one renderer view; used only for main-process request scheduling. */
  { viewer_lane: string } |
  /** Unique guided-exploration submission identity, used for exact cancellation ownership. */
  { request_key: string };
export type ResearchTissueRequest = {
  source_id: string; source_sha256: string; series: number;
  context_selection: ResearchSelection; output_selection: ResearchSelection;
  profile_id: "puma-tissue-cpu"; profile_contract_sha256: string; runtime_contract_sha256: string;
  weights_sha256: string; rgb_policy: "puma-first-three-samples";
  declared_stain: "hematoxylin-eosin"; working_bytes: number;
};
export interface ResearchTissueProfile {
  schema: "loci.tissue-model-profile/v1";
  id: "puma-tissue-cpu";
  version: string;
  contract_sha256: string;
  model: { sha256: string; bytes: number; conversion_receipt_sha256: string; [key: string]: unknown };
  input: { rgb_policy: "puma-first-three-samples"; maximum_context_edge: number; [key: string]: unknown };
  runtime: Record<string, unknown>;
  resources: { minimum_working_bytes: number; maximum_working_bytes: number; [key: string]: unknown };
  class_map: Record<string, string>;
  selected_compartment: { class_id: number; name: string };
  compatibility: { status: string; [key: string]: unknown };
  scientific_validation: { status: string; independent_accuracy: string; scope: string; [key: string]: unknown };
  rights: Record<string, string>;
  [key: string]: unknown;
}
export interface ResearchTissueStoreStatus {
  schema: "loci.puma-store-status/v1";
  profile_id: "puma-tissue-cpu";
  profile_contract_sha256: string;
  weights_sha256: string;
  weights_bytes: number;
  conversion_receipt_sha256: string;
  conversion_receipt_bytes: number;
  state: "missing" | "provisioned-unverified" | "verified" | "invalid";
  provisioned: boolean;
  files_verified: boolean;
  runtime_compatibility: "not-established";
  scientific_qualification: "not-established";
  model_execution_performed: false;
  execution_authority: false;
}
export interface ResearchTissueRuntimeStatus {
  status: "missing" | "mismatch" | "metadata-matches-unverified";
  expected: Record<string, string>;
  observed: Record<string, string | null>;
  expected_python_major_minor: number[];
  observed_python_major_minor: number[];
  missing: string[];
  mismatched: string[];
  runtime_import_verified: false;
  technical_compatibility_verified: false;
}
export interface ResearchTissueProfiles {
  profiles: Array<{ profile: ResearchTissueProfile; store: ResearchTissueStoreStatus; runtime: ResearchTissueRuntimeStatus;
    extended_profile_contract_sha256?: string }>;
}
export interface ResearchTissueImportPhase {
  profile_id: "puma-tissue-cpu";
  operation_id: string | null;
  phase: "idle" | "choosing-weights" | "choosing-receipt" | "downloading" | "importing";
  cancel_requested: boolean;
}

export interface WindowsCudaApi {
  windowsCudaStatus(): Promise<import("./windows-cuda").WindowsCudaStatus>;
  windowsCudaPlan(): Promise<import("./managed-runtime-install").ManagedRuntimeInstallPlan>;
  installWindowsCuda(): Promise<import("./windows-cuda").WindowsCudaStatus>;
  windowsCudaProgress(): Promise<import("./managed-runtime-install").ManagedRuntimeInstallProgress | null>;
  cancelWindowsCuda(): Promise<boolean>;
}

export interface ResearchDesktopApi extends SpotiflowApi, OrganoidPositionsApi, Partial<WindowsCudaApi> {
  dynacellStatus?(): Promise<import("./dynacell").VirtualStainInstallState>;
  installDynacell?(source: "publisher" | "local"): Promise<boolean>;
  cancelDynacellInstall?(): Promise<boolean>;
  importOrganoidGraph?(binding: Pick<ResearchSource, "id" | "sha256">, first: number, origin: string): Promise<import("./organoidtracker").OrganoidGraph | null>;
  listOrganoidGraphs?(binding: Pick<ResearchSource, "id" | "sha256">): Promise<string[]>;
  loadOrganoidGraph?(binding: Pick<ResearchSource, "id" | "sha256">, id: string): Promise<import("./organoidtracker").OrganoidGraph>;
  readZarrTiles?(group: import("./zarr-display-tiles").ZarrTileGroup, viewerLane: string): Promise<string[]>;
  searchResults?(id: string, request: ResultQuery): Promise<ResultPage>;
  cancelResultSearch?(id: string): Promise<void>;
  lineageReview?(binding: LineageBinding): Promise<LineageReview>;
  appendLineageEdit?(binding: LineageBinding, expected: ReviewTip, action: ReviewAction): Promise<LineageReview>;
  exportLineageAudit?(binding: LineageBinding, expected: ReviewTip): Promise<LineageReceipt | null>;
  openData?(run?: import("./instrument").RunKey): Promise<void>;
  dropData?(files: File[]): Promise<void>;
  instrumentRuns?(study: string): Promise<import("./instrument").SavedRun[]>;
  onInstrumentStudyChanged?(listener: (projectId: string) => void): () => void;
  onAssayImageLookup?(listener: (lookup: import("./assay-image-lookup").AssayImageLookup | null) => void): () => void;
  checkAssayImageLookup?(id: string): Promise<void>;
  openMolecular?(spot?: import("./molecular").MolecularLocation): Promise<void>;
  openCytometry?(): Promise<void>;
  onMolecularStudyChanged?(listener: (projectId: string) => void): () => void;
  onMolecularLocation?(listener: (value: import("./molecular").MolecularLocation) => void): () => void;
  listCytAssistSections?(): Promise<import("./cytassist").CytAssistSection[]>;
  getCytAssistView?(): Promise<import("./cytassist").CytAssistViewDocument>;
  saveCytAssistView?(request: { expected_revision: number; view: import("./cytassist").CytAssistView }): Promise<import("./cytassist").CytAssistViewDocument>;
  importCytAssistSection?(request: import("./cytassist").CytAssistImportRequest): Promise<import("./cytassist").CytAssistSection | null>;
  cancelCytAssistImport?(): Promise<void>;
  previewCytAssistRelink?(id: string): Promise<import("./cytassist-relink").CytAssistRelinkPreview | null>;
  applyCytAssistRelink?(token: string): Promise<import("./cytassist-relink").CytAssistRelinkReceipt>;
  searchCytAssistFeatures?(request: import("./cytassist").CytAssistSearchRequest): Promise<import("./cytassist").CytAssistFeature[]>;
  getCytAssistGene?(request: import("./cytassist").CytAssistGeneRequest, scope?: import("./cytassist").CytAssistReadScope): Promise<import("./cytassist").CytAssistGenePage>;
  cancelCytAssistGene?(scope: import("./cytassist").CytAssistReadScope): Promise<void>;
  findCytAssistRegions?(request: import("./cytassist-measured-regions").MeasuredRegionRequest, readId: string): Promise<import("./cytassist-measured-regions").MeasuredRegionSearch>;
  cancelCytAssistRegionSearch?(readId: string): Promise<void>;
  lookupCytAssistSpot?(request: import("./cytassist").CytAssistLookupRequest): Promise<import("./cytassist").CytAssistSpotLookup>;
  listCytAssistRegions?(request: import("./cytassist-region").CytAssistRegionsRequest): Promise<import("./cytassist-region").CytAssistRegionsResponse>;
  getCytAssistRegion?(request: import("./cytassist-region").CytAssistRegionRequest): Promise<import("./cytassist-region").CytAssistRegionEvaluation>;
  exportCytAssistRegion?(request: import("./cytassist-region").CytAssistRegionExportRequest): Promise<import("./cytassist-region").CytAssistRegionExportReceipt | null>;
  mindGrabSupported?: boolean;
  mindGrabRuntimeStatus?(): Promise<"ready" | "missing" | "damaged" | "installing">;
  installMindGrabRuntime?(): Promise<void>;
  cancelMindGrabDownload?(): Promise<boolean>;
  extractBrain?(selection: import("./mindgrab").MindGrabSelection): Promise<import("./mindgrab").MindGrabReceipt | null>;
  previewVolumeModel?(model: import("./volume-model-preview").VolumePreviewModel, request: import("./volume-model-preview").VolumePreviewRequest, key: string): Promise<import("./volume-model-preview").NativeVolumePreview | null>;
  runVirtualStain?(request: import("./dynacell").VirtualStainRequest): Promise<{ snapshot: ResearchSnapshot; source: ResearchSource } | null>;
  /** Application-private targets; paths and credentials are never returned. */
  computeTargets?(operation: import("./compute-provision").ProvisionOperation | "list" | "import_ssh" | "save" | "test" | "resources" | "remember" | "use" | "forget",
    request: Record<string, unknown>): Promise<unknown>;
  /** Native TIFF picker; the external file path never enters renderer state. */
  importControlledMethod?(): Promise<import("./controlled-method-contracts").ControlledMethodInfo | null>;
  reviewControlledMethodRights?(request: import("./controlled-method-contracts").ControlledMethodRightsReview): Promise<import("./controlled-method-contracts").ControlledMethodInfo | null>;
  chooseControlledMethodOutput?(request: import("./controlled-method-contracts").ControlledMethodInputBinding): Promise<{ output_grant_id: string; output_sha256: string; preflight_hash: string } | null>;
  exportControlledMethodInput?(request: import("./controlled-method-contracts").ControlledMethodInputBinding): Promise<{ basename: string; sha256: string; preflight_hash: string } | null>;
  plantsegSupported?: boolean;
  plantsegStatus?(): Promise<import("./plantseg").PlantSegStatus>;
  setupPlantSeg?(part: "runtime" | "weights"): Promise<import("./plantseg").PlantSegStatus | null>;
  plantsegInstallPlan?(): Promise<import("./managed-runtime-install").ManagedRuntimeInstallPlan>;
  installPlantSegRuntime?(): Promise<import("./plantseg").PlantSegStatus>;
  installPlantSegModel?(): Promise<import("./plantseg").PlantSegStatus>;
  plantsegInstallProgress?(): Promise<import("./managed-runtime-install").ManagedRuntimeInstallProgress | null>;
  cancelPlantSegInstall?(): Promise<boolean>;
  tapenadeSupported?: boolean;
  tapenadeStatus?(): Promise<import("./tapenade").TapenadeStatus>;
  setupTapenade?(part: "runtime" | "weights"): Promise<import("./tapenade").TapenadeStatus | null>;
  microsamStatus?(modelId?: import("./microsam").MicrosamId): Promise<import("./microsam").MicrosamStatus>;
  spotiflow3DStatus?(id: import("./spotiflow3d").Spotiflow3DId): Promise<import("./spotiflow3d").Spotiflow3DStatus>;
  installSpotiflow3D?(id: import("./spotiflow3d").Spotiflow3DId): Promise<import("./spotiflow3d").Spotiflow3DStatus>;
  cancelSpotiflow3DDownload?(id: import("./spotiflow3d").Spotiflow3DId): Promise<boolean>;
  specialistStatus?(id: import("./specialists").SpecialistId): Promise<import("./specialists").SpecialistStatus>;
  setupSpecialist?(id: import("./specialists").SpecialistId): Promise<import("./specialists").SpecialistStatus>;
  cancelSpecialistDownload?(id: import("./specialists").SpecialistId): Promise<boolean>;
  nativeZooStatus?(model: import("./native-zoo").NativeZooModel): Promise<import("./native-zoo").NativeZooSetup>;
  setupNativeZoo?(model: import("./native-zoo").NativeZooModel, mode: import("./native-zoo").NativeZooMode): Promise<import("./native-zoo").NativeZooSetup | null>;
  cancelNativeZooDownload?(model: import("./native-zoo").NativeZooModel): Promise<boolean>;
  carePlanariaStatus?(): Promise<import("./care-planaria").CarePlanariaStatus>;
  chooseCarePlanariaArchive?(): Promise<import("./care-planaria").CarePlanariaStatus | null>;
  downloadCarePlanariaArchive?(): Promise<import("./care-planaria").CarePlanariaStatus>;
  cancelCarePlanariaDownload?(): Promise<boolean>;
  setupMicrosam?(mode: "download" | "weights", modelId?: import("./microsam").MicrosamId): Promise<import("./microsam").MicrosamStatus | null>;
  cancelMicrosamDownload?(modelId?: import("./microsam").MicrosamId): Promise<boolean>;
  instansegStatus?(): Promise<import("./instanseg").InstanSegStatus>;
  setupInstanSeg?(mode: "download" | "weights"): Promise<import("./instanseg").InstanSegStatus | null>;
  cancelInstanSegDownload?(): Promise<boolean>;
  stardist2dSupported?: boolean;
  stardist2dStatus?(modelId?: import("./stardist2d").StarDist2DId): Promise<import("./stardist2d").StarDist2DStatus>;
  setupStarDist2D?(
    part: "runtime" | "weights" | "download",
    modelId?: import("./stardist2d").StarDist2DId,
  ): Promise<import("./stardist2d").StarDist2DStatus | null>;
  cancelStarDist2DDownload?(): Promise<boolean>;
  stardistInstallPlan?(): Promise<import("./tapenade").StarDistInstallPlan>;
  installStarDistRuntime?(): Promise<import("./tapenade").TapenadeStatus>;
  installTapenadeModel?(): Promise<import("./tapenade").TapenadeStatus>;
  installStarDist2DModel?(modelId?: import("./stardist2d").StarDist2DId): Promise<import("./stardist2d").StarDist2DStatus>;
  stardistInstallProgress?(): Promise<import("./tapenade").StarDistInstallProgress | null>;
  cancelStarDistInstall?(): Promise<boolean>;
  labelsImportPreview?(binding: ResearchLabelsImportBinding): Promise<ResearchLabelsImportPreview | null>;
  planStudyImage?(request: import("./image-conversion").ImageConversionBinding): Promise<import("./image-conversion").ImageConversionPlan>;
  convertStudyImage?(request: import("./image-conversion").ImageConversionRequest): Promise<import("./image-conversion").ImageConversionReceipt | null>;
  exportUsamHandoff?(binding: ResearchLabelsImportBinding): Promise<ResearchUsamHandoffReceipt | null>;
  listUsamHandoffs?(): Promise<ResearchUsamHandoffRecord[]>;
  /** Opens a pinned official model-library card, weights record, or DOI by fixed ID only. */
  openModelLibraryLink?(linkId: import("./model-library").ModelLibraryLinkId): Promise<void>;
  recipeResources?(): Promise<import("./recipe-resources").RecipeResources>;
  updateWorkspace?(request: ResearchWorkspaceChange): Promise<ResearchSnapshot>;
  reorderSources?(request: ResearchSourceOrderChange): Promise<ResearchSnapshot>;
  exportSourceView?(request: Record<string, unknown>): Promise<{
    basename: string; sha256: string; width: number; height: number; sampling: string;
    format?: "png" | "tiff"; dtype?: "uint8" | "uint16"; channels?: number;
    display_revision?: string;
    layout?: "merge" | "channels-and-merge-row" | "channels-and-merge-column";
  } | null>;
  exportStatisticsFigure?(request: StatisticsFigureExportRequest): Promise<StatisticsFigureExportReceipt | null>;
  exportVolumeFigure?(request: VolumeFigureExportRequest): Promise<VolumeFigureExportReceipt | null>;
  exportSourceAnnotations?(binding: { source_id: string; source_sha256: string; expected_revision: number }): Promise<{ basename: string; sha256: string; annotation_count: number } | null>;
  annotationDrafts?(request: AnnotationDraftRequest): Promise<AnnotationDraftList>;
  importSourceAnnotations?(binding: { source_id: string; source_sha256: string; expected_revision: number }): Promise<unknown | null>;
  importLegacyProject?(): Promise<{ snapshot: ResearchSnapshot; receipt: Record<string, unknown> } | null>;
  openImages?(kind?: "files" | "folder" | "dicom" | "ome_zarr"): Promise<ResearchSnapshot | LifPreview | Acquisition | null>;
  previewAcquisition?(request: AcquisitionRequest): Promise<AcquisitionSamples>;
  openAcquisition?(selection: AcquisitionChoice): Promise<ResearchImageImportReceipt>;
  closeAcquisition?(id: string): Promise<void>;
  openVolumeImage?(previewRequestId?: string): Promise<ResearchImageImportReceipt | null>;
  onVolumeOpeningPreview?(listener: (event: VolumeOpeningPreviewEvent) => void): () => void;
  openDropped?(files: File[]): Promise<ResearchSnapshot | LifPreview | Acquisition | null>;
  sessionState?(): Promise<ManagedSessionState>;
  newSession?(): Promise<ManagedSessionState>;
  /** Creates a fixed offline synthetic source in a newly allocated managed study. */
  tryExample?(): Promise<ResearchSnapshot | null>;
  upgradeStudyCopy?(): Promise<boolean | null>;
  saveAs?(): Promise<ResearchSnapshot | null>;
  recoveryList?(): Promise<ManagedSessionSummary[]>;
  recoveryKeep?(sessionId: string, copy?: "earlier"): Promise<ResearchSnapshot | null>;
  recoveryDiscard?(sessionId: string): Promise<{ undoToken: string }>;
  recoveryUndo?(undoToken: string): Promise<ManagedSessionState>;
  cancelView?(): Promise<unknown>;
  closeLifPreview?(id: string): Promise<void>;
  measureLifRegion?(region: LifRegionRequest): Promise<LifValues>;
  unmixLif?(request: MapLifRequest): Promise<LifMapResponse>;
  exportLifMaps?(request: ExportLifRequest): Promise<{ archive_sha256: string } | null>;
  inspectVendor?(): Promise<ResearchVendorGrant | LifPreview | null>;
  convertVendor?(request: ResearchVendorRequest): Promise<{
    snapshot: ResearchSnapshot; conversion: Record<string, unknown>;
  } | null>;
  /** Native archive dialogs keep canonical paths outside renderer-safe state. */
  exportStudy?(includeCytAssist?: boolean, includeIndexed?: boolean): Promise<unknown | null>;
  /** Native picker publishes the exact saved report; no renderer output path is accepted. */
  exportCorrectionEffect?(receiptSha256: string): Promise<import("./correction-effect-contracts").CorrectionEffectExport | null>;
  importStudy?(): Promise<ResearchSnapshot | null>;
  /** Opens native directory dialog; exchange paths never cross the renderer boundary. */
  importLargeResult?(sourceId: string): Promise<{
    snapshot: ResearchSnapshot;
    result: ResearchResult;
    measurements?: Array<Record<string, unknown>>;
  } | null>;
  relinkSource?(
    sourceId: string,
    kind: "file" | "dicom" | "ome_zarr",
  ): Promise<ResearchSnapshot | null>;
  exportRecipe?(recipeId: string, sourceId: string): Promise<unknown | null>;
  importRecipe?(bindings: Record<string, string>): Promise<unknown | null>;
  createStudy(): Promise<ResearchSnapshot | null>;
  openStudy(): Promise<ResearchSnapshot | null>;
  getSnapshot(): Promise<ResearchSnapshot | null>;
  getActivity?(projectId: string, cursor: string | null): Promise<ResearchActivity | null>;
  getStudyStorage?(projectId: string): Promise<import("./study-storage").StudyStorageInventory>;
  addSources(kind?: "files" | "dicom" | "ome_zarr"): Promise<ResearchSnapshot>;
  /** Opens a local package picker; package paths never cross the renderer boundary. */
  importModel?(workingBytes: number, recoveryModelId?: string): Promise<unknown>;
  /** Explicitly fetch and qualify the gallery's pinned ONNX package in this study. */
  installNucleiModel?(workingBytes: number): Promise<unknown>;
  cancelNucleiModelInstall?(): Promise<boolean>;
  /** Main owns both file pickers. Renderer can supply only a registered profile. */
  importOriginalTissueModel?(profileId: "puma-tissue-cpu"): Promise<ResearchTissueProfiles | null>;
  tissueModelProfiles?(): Promise<ResearchTissueProfiles>;
  downloadOriginalTissueModel?(profileId: "puma-tissue-cpu"): Promise<ResearchTissueProfiles | null>;
  importTissueModel?(profileId: "puma-tissue-cpu"): Promise<ResearchTissueProfiles | null>;
  getTissueModelImportStatus?(profileId: "puma-tissue-cpu"): Promise<ResearchTissueImportPhase>;
  /** Cancels pending picker selection only; returns false once import starts. */
  cancelTissueModelImport?(profileId: "puma-tissue-cpu"): Promise<{ cancelled: boolean; phase: ResearchTissueImportPhase["phase"] }>;
  /** Opens native destination dialogs; no canonical path crosses into the renderer. */
  createAgentAccess?(
    request: ResearchAgentAccessRequest | ResearchTableAccessRequest,
  ): Promise<ResearchAgentAccessReceipt | ResearchTableAccessReceipt | null>;
  revealAgentSetup?(policySha256: string): Promise<void>;
  copyAgentLaunch?(policySha256: string): Promise<void>;
  copyAgentWorkspacePath?(policySha256: string): Promise<void>;
  canOpenAgentHost?(policySha256: string): Promise<boolean>;
  /** Returns true when macOS accepts the workspace-open request. Check the journal for a live session. */
  openAgentHost?(policySha256: string): Promise<boolean>;
  /** Controls active MCP sessions, permission modes, and single-use approval records. */
  controlAgentSession?(
    request: ResearchAgentControlRequest,
  ): Promise<ResearchSnapshot>;
  /** Exports a provisional image and context through a native destination picker. */
  exportVisionHandoff?(request: ResearchVisionRequest, sourceSha256: string): Promise<ResearchVisionReceipt | null>;
  execute(
    operation: string,
    request: Record<string, unknown>,
    options?: ResearchExecuteOptions,
  ): Promise<unknown>;
  submitBatch?(tasks: ResearchBatchTask[]): Promise<ResearchBatchReceipt>;
  runBatchJob?(batchId: string, jobId: string): Promise<unknown>;
  resumeBatch?(batchId: string): Promise<ResearchBatchReceipt>;
  retryBatch?(batchId: string): Promise<ResearchBatchReceipt>;
  exportBatch?(
    bindings: Array<{
      source_id: string;
      source_sha256: string;
      result_id: string;
      revision_hash: string;
    }>,
    options: { mode: "bundles" | "bundles+summary" | "summary-only" },
  ): Promise<{
    exportedCount: number;
    selectedCount: number;
    mode: "bundles" | "bundles+summary" | "summary-only";
    manifestName: string;
    summaryName: string | null;
  } | null>;
  /** Provisional counts and native RGB outlines; never changes scientific review state. */
  exportReviewPackage?(
    bindings: Array<{
      source_id: string; source_sha256: string; result_id: string; revision_hash: string;
    }>,
    options: { rootLabel: string },
  ): Promise<{
    schema: "loci.review-package-receipt/v1";
    status: "provisional-review-material";
    basename: string; image_count: number; manifest_sha256: string; summary_name: string;
  } | null>;
  reviewResult(
    resultId: string,
    revisionHash: string,
    disposition: "reviewed" | "excluded" | "pending",
  ): Promise<unknown>;
  planDataExport?(request: ScientificExportRequest, requestKey: string): Promise<ScientificExportPreview>;
  planCellTableExport?(tableId: string, requestKey: string): Promise<import("./intensity-contracts").IntensityExportPlan & { input_kind: "observation_table" }>;
  exportCellTable?(tableId: string, planHash: string, requestKey: string): Promise<import("./intensity-contracts").IntensityExportReceipt | null>;
  exportPairedComparison?(binding: import("./paired-replicate-contracts").ContrastExportBinding): Promise<import("./paired-replicate-contracts").ContrastExportReceipt | null>;
  exportCellPopulation?(binding: import("./observation-population-contracts").CellPopulationExportBinding): Promise<import("./observation-population-contracts").CellPopulationExportReceipt | null>;
  planIntensityExport?(reportId: string, requestKey: string): Promise<import("./intensity-contracts").IntensityExportPlan>;
  exportIntensityReport?(reportId: string, planHash: string, requestKey: string): Promise<import("./intensity-contracts").IntensityExportReceipt | null>;
  planSpatialDensityExport?(reportId: string, requestKey: string): Promise<import("./spatial-density-contracts").SpatialDensityExportPlan>;
  exportSpatialDensityReport?(reportId: string, planHash: string, requestKey: string): Promise<import("./spatial-density-contracts").SpatialDensityExportReceipt | null>;
  planWoundClosureExport?(reportId: string, requestKey: string): Promise<import("./wound-closure-contracts").WoundClosureExportPlan>;
  exportWoundClosureReport?(reportId: string, planHash: string, requestKey: string): Promise<import("./wound-closure-contracts").WoundClosureExportReceipt | null>;
  exportDataPackage?(planJson: string, requestKey: string): Promise<ScientificExportReceipt | null>;
  /** True acknowledges a cancellation request; consult the durable job/destination for publication status. */
  cancelDataExport?(requestKey: string): Promise<{ cancelled: boolean }>;
  exportWorkingLayers?(resultId: string, revisionHash: string): Promise<{ layerCount: number; manifestSha256: string } | null>;
  exportResult(resultId: string, revisionHash: string, workflowRunId?: string): Promise<unknown>;
  cancelJob(jobId: string): Promise<unknown>;
}

export interface ResearchVendorGrant {
  grant_id: string;
  source_name: string;
  source_sha256: string;
  inspection: {
    schema_version: "loci.vendor-inspection/v1";
    format: string;
    source_size_bytes: number;
    source_sha256: string;
    series: Array<{
      index: number; dimensions: { x: number; y: number; z: number; c: number; t: number };
      dimension_order: string; dtype: string; channel_names: string[];
      samples_per_channel: number[];
      calibration: Record<string, { value: number; unit: string }> | null;
    }>;
    runtime: { bioformats_version: string; bioformats_jar_sha256: string;
      bioformats_jar_size_bytes: number; java_sha256: string; java_version: string };
  };
}
export interface ResearchVendorRequest {
  grant_id: string; series: number; c: number; z: number; t: number;
  end_exclusive?: { c: number; z: number; t: number };
  crop: { x: number; y: number; width: number; height: number } | null;
  heap_mib: number; timeout_seconds: number; max_output_bytes: number;
}

export interface ResearchFieldAssayPreviewRequest {
  source_id: string;
  nuclei_channel: number;
  signal_channel: number;
  z?: number;
  t?: number;
  focus_annotation_id?: string;
  focus_mask_base64?: string;
  focus_all?: boolean;
  background_value?: number;
  background_annotation_id?: string;
  background_mask_base64?: string;
  manual_count?: number;
  manual_points?: Array<{ x: number; y: number; id?: string }>;
  manual_points_annotation_id?: string;
  config?: Record<string, unknown>;
  endpoint_status?: "exploratory" | "reviewed";
}
