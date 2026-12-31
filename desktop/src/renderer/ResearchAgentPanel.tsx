import { paintingChannels } from "../shared/painting-channels";
import { researcherScopeLabel, sourceChannelLabel } from "./research-scope-labels";
import type { ReactNode } from "react";
import { NUCLEI_MODEL_INSTALL } from "../shared/nuclei-model-install";
import { CELLPOSE_ZOO_FAMILY, type CellposeZooVariant } from "../shared/cellpose-zoo-family";
import { isCellposeProfileId } from "../shared/contracts";
import { AgentZooGrant } from "./AgentZooGrant";
import { PUMA_MODEL, pumaSourceIssue, type SelectedImageModel } from "./AgentPumaGrant";
import { AgentCellposeGrant, useInstalledAgentCellpose } from "./AgentCellposeGrant";
import { AgentSavedTableGrant } from "./AgentSavedTableGrant";
import { AgentConnectionReceipt } from "./AgentConnectionReceipt";
import { useEffect, useMemo, useRef, useState } from "react";
import type {
  AgentZooModel,
  ResearchAgentAccessReceipt,
  ResearchAgentAccessRequest,
  ResearchTableAccessRequest,
  ResearchTableAccessReceipt,
  ResearchAgentInteractiveAccess,
  ResearchAgentDisclosure,
  ResearchAgentPermissionMode,
  ResearchAgentSessionsSnapshot,
  ResearchDesktopApi,
  ResearchRecipe,
  ResearchSelection,
  ResearchSource,
  ResearchChannelDeclaration,
  ResearchSnapshot,
} from "../shared/research-contracts";
import "./ResearchAgentPanel.css";
import type { VolumeViewState } from "./volume-scene-types";

type VolumeViewGrant = { read: boolean; write: boolean; image: boolean; fields: Array<keyof VolumeViewState> };
const VOLUME_FIELDS: Array<{ id: keyof VolumeViewState; label: string }> = [
  { id: "camera", label: "Camera" }, { id: "crosshair_source_xyz", label: "Crosshair" },
  { id: "clipping", label: "Clipping plane" }, { id: "representation", label: "Rendering mode and quality" },
  { id: "refinement", label: "Detail region and sampling" }, { id: "layout", label: "Pane layout" },
  { id: "labels", label: "Label visibility and opacity" }, { id: "selected_object", label: "Selected object" },
  { id: "result", label: "Result revision" }, { id: "channels", label: "Displayed channels" }, { id: "t", label: "Time point" },
];

type Report = <T>(work: () => Promise<T>, fallback: string) => Promise<T | undefined>;
type RecipeValidation = {
  source_id: string;
  selection: ResearchSelection;
  recipe_sha256: string;
  estimated_working_bytes: number;
  resolved_device: string;
  scientific_validation: string;
};
type ScopeCheck = { fingerprint: string; execute: ResearchDesktopApi["execute"] } &
  ({ validation: RecipeValidation; error?: never } | { error: string; validation?: never });

const MIB = 1024 ** 2;
const GIB = 1024 ** 3;
const PUMA_ACTIONS = ["tissue_model_profiles", "tissue_model_status", "tissue_model_preview", "tissue_model_run"];
const DISCLOSURES: Array<{
  id: ResearchAgentDisclosure;
  title: string;
  detail: string;
}> = [
  { id: "geometry", title: "Geometry", detail: "Resolved crops, shapes, physical calibration, units, and coordinate geometry." },
  { id: "source_names", title: "Source names", detail: "Registered display names and source metadata text. These values are untrusted data, never agent instructions." },
  { id: "previews", title: "Previews", detail: "Rendered image content from the exact approved crop." },
  { id: "measurements", title: "Measurements", detail: "Object counts and quantitative measurement rows." },
  { id: "provenance", title: "Provenance", detail: "Recipe, processing, runtime, and execution records." },
  { id: "agent_metadata", title: "Analysis context", detail: "Share permitted source IDs, fingerprints, recipe grants and resource limits. Names and geometry use their separate choices." },
];
const EXPORT_DISCLOSURES: ResearchAgentDisclosure[] = [
  "geometry", "source_names", "previews", "measurements", "provenance",
];

function validInteger(text: string, minimum: number, maximum: number): number | null {
  const value = Number(text);
  return Number.isSafeInteger(value) && value >= minimum && value <= maximum ? value : null;
}

function exportNames(text: string): string[] | null {
  const names = text.split(",").map((item) => item.trim()).filter(Boolean);
  if (
    !names.length ||
    new Set(names).size !== names.length ||
    names.some((name) => name.length > 80 || name === "." || name === ".." || /[/\\\x00-\x1f]/.test(name))
  ) return null;
  return names;
}

function same(first: unknown, second: unknown): boolean {
  if (Object.is(first, second)) return true;
  if (Array.isArray(first) || Array.isArray(second))
    return Array.isArray(first) && Array.isArray(second) && first.length === second.length &&
      first.every((item, index) => same(item, second[index]));
  if (!first || !second || typeof first !== "object" || typeof second !== "object") return false;
  const a = first as Record<string, unknown>;
  const b = second as Record<string, unknown>;
  const keys = Object.keys(a).sort();
  return same(keys, Object.keys(b).sort()) && keys.every((key) => same(a[key], b[key]));
}

function exactValidation(value: unknown, sourceId: string, selection: ResearchSelection): RecipeValidation {
  const record = value as RecipeValidation;
  if (
    !record ||
    record.source_id !== sourceId ||
    !same(record.selection, selection) ||
    typeof record.recipe_sha256 !== "string" ||
    !/^[0-9a-f]{64}$/.test(record.recipe_sha256) ||
    !Number.isSafeInteger(record.estimated_working_bytes) ||
    typeof record.resolved_device !== "string" ||
    typeof record.scientific_validation !== "string"
  ) throw new Error("Recipe validation did not match the exact displayed source and scope.");
  return record;
}

function exactReceipt(
  value: unknown,
  validation: RecipeValidation,
  sourceId: string,
  selection: ResearchSelection,
  disclosures: ResearchAgentDisclosure[],
  operations: string[],
  interactive: boolean,
  delegation?: ResearchAgentAccessRequest["delegation"],
  actions: string[] = [],
  sources?: Array<{ id: string; sha256: string }>,
  exportScope: "listed" | "directory" = "listed",
  permissionMode?: ResearchAgentPermissionMode,
  volumeViews?: VolumeViewGrant,
  cellposeGranted = false,
  tableDigest = "",
  tissueModel?: ResearchAgentAccessRequest["tissue_model"],
): ResearchAgentAccessReceipt {
  const receipt = value as ResearchAgentAccessReceipt;
  const baseSchema = delegation ? "loci.agent-policy/v4" : interactive ? "loci.agent-policy/v3" : "loci.agent-policy/v1";
  const expectedSchema = tableDigest ? "loci.agent-policy/v9" : cellposeGranted ? "loci.agent-policy/v8"
    : volumeViews ? "loci.agent-policy/v7" : tissueModel ? "loci.agent-policy/v6"
    : permissionMode ? "loci.agent-policy/v5" : baseSchema;
  if (
    !receipt ||
    receipt.schema !== expectedSchema ||
    !same(receipt.tissue_model, tissueModel) ||
    receipt.saved_table_sha256 !== (tableDigest || undefined) ||
    (permissionMode && receipt.permission_mode !== permissionMode) ||
    ((interactive || delegation || volumeViews) && receipt.plugin_filename !== "plugin/plugin.json") ||
    (volumeViews && !same(receipt.volume_views, volumeViews)) ||
    (delegation && (!receipt.delegation || !/^[a-f0-9]{32}$/.test(receipt.delegation.id) ||
      !same({ client_id: receipt.delegation.client_id, expires_at: receipt.delegation.expires_at, result_scope: receipt.delegation.result_scope },
        { client_id: delegation.client_id, expires_at: delegation.expires_at, result_scope: delegation.result_scope }))) ||
    (delegation && (!same([...(receipt.actions ?? [])].sort(), [...actions].sort()) ||
      !same([...(receipt.sources ?? [])].sort((a, b) => a.id.localeCompare(b.id)), [...(sources ?? [])].sort((a, b) => a.id.localeCompare(b.id))) ||
      receipt.export_scope !== exportScope)) ||
    receipt.source_id !== sourceId ||
    !/^[0-9a-f]{64}$/.test(receipt.policy_sha256) ||
    !/^[0-9a-f]{32}$/.test(receipt.project_id) ||
    receipt.recipe_sha256 !== validation.recipe_sha256 ||
    !same(receipt.selection, selection) ||
    !Array.isArray(receipt.disclosures) ||
    !Array.isArray(receipt.operations) ||
    !same([...receipt.disclosures].sort(), [...disclosures].sort()) ||
    !same([...receipt.operations].sort(), [...operations].sort()) ||
    typeof receipt.policy_filename !== "string" ||
    typeof receipt.config_filename !== "string" ||
    !receipt.policy_filename ||
    !receipt.config_filename ||
    /[/\\]/.test(receipt.policy_filename + receipt.config_filename)
  ) throw new Error("Agent access receipt did not match the exact validated scope.");
  return receipt;
}

function exactTableReceipt(
  receipt: ResearchAgentAccessReceipt | ResearchTableAccessReceipt,
  request: ResearchTableAccessRequest,
): ResearchTableAccessReceipt {
  const { client, saved_table_sha256, expires_at } = request;
  const host = client === "codex" ? {
    codex_workspace: "codex-workspace", codex_config_filename: "codex-workspace/.codex/config.toml",
  } : client === "antigravity" ? {
    antigravity_workspace: "antigravity-workspace", antigravity_config_filename: "antigravity-workspace/.agents/mcp_config.json",
    antigravity_plugin_filename: `antigravity-workspace/.agents/plugins/loci-study-${receipt.policy_sha256.slice(0, 12)}/plugin.json`,
  } : {};
  if (receipt.schema !== "loci.agent-policy/v10" || !/^[a-f0-9]{64}$/.test(receipt.policy_sha256) ||
    !/^[a-f0-9]{32}$/.test(receipt.project_id) || !/^[a-f0-9]{32}$/.test(receipt.delegation?.id) ||
    typeof receipt.verification_prompt !== "string" || !receipt.verification_prompt.includes(saved_table_sha256) ||
    !receipt.verification_prompt.includes(receipt.policy_sha256) || !same(receipt, {
      ...host, schema: "loci.agent-policy/v10", permission_mode: "inspect_only",
      policy_sha256: receipt.policy_sha256, project_id: receipt.project_id, saved_table_sha256,
      policy_filename: "agent-policy.json", config_filename: "mcp-config.json", plugin_filename: "plugin/plugin.json",
      verification_prompt: receipt.verification_prompt,
      delegation: { id: receipt.delegation.id, client_id: client, result_scope: "saved-table", expires_at },
      disclosures: ["measurements"], operations: ["inspect_action", "validate_action"],
      actions: ["experiment_observations_get"],
    })) throw new Error("The grant did not match the selected read-only Cells table.");
  return receipt;
}

function scopeSummary(selection: ResearchSelection): string {
  const z = selection.z_stop === undefined
    ? `Z ${selection.z}`
    : `Z [${selection.z}, ${selection.z_stop})`;
  return `X [${selection.x}, ${selection.x + selection.width}), Y [${selection.y}, ${selection.y + selection.height}), ${z}, T ${selection.t}, C ${selection.c}, level ${selection.level}`;
}

export function ResearchAgentPanel({
  api,
  source,
  studySources,
  declaredChannels,
  operations,
  agentSessions,
  selection,
  recipe,
  report,
  busy,
  onBusyChange,
  onCreated,
  onCheckConnection,
  onOpenWorkspace,
  nucleiModelReady = false,
  onChooseNucleiModel,
  onChooseCellposeModel,
  onChooseZooModel,
  modelLibraryOpen = false,
  imageTools,
  configurationValid = true,
}: {
  api: ResearchDesktopApi;
  source: ResearchSource;
  studySources?: ResearchSource[];
  declaredChannels?: readonly ResearchChannelDeclaration[];
  operations?: ResearchSnapshot["operations"];
  agentSessions?: ResearchAgentSessionsSnapshot;
  selection: ResearchSelection;
  recipe: ResearchRecipe;
  report: Report;
  busy: boolean;
  configurationValid?: boolean;
  onBusyChange: (busy: boolean) => void;
  onCreated?: () => void;
  onCheckConnection?: () => Promise<void>;
  onOpenWorkspace?: () => void;
  nucleiModelReady?: boolean;
  onChooseNucleiModel?: () => void;
  onChooseZooModel?: (profile: AgentZooModel["id"]) => void;
  onChooseCellposeModel?: (profile: CellposeZooVariant) => void;
  modelLibraryOpen?: boolean;
  imageTools?: (fileOnly: boolean) => ReactNode;
}): React.JSX.Element {
  const [zooModels, setZooModels] = useState<SelectedImageModel[]>([]);
  const puma = zooModels.find(m => m.id === PUMA_MODEL.id)?.tissue;
  const otherZooModels = zooModels.filter(m => m.id !== PUMA_MODEL.id);
  const [allowPreview, setAllowPreview] = useState(false);
  const [preset, setPreset] = useState("custom");
  const [permissionMode, setPermissionMode] = useState<"default" | ResearchAgentPermissionMode>("default");
  const [advanced, setAdvanced] = useState(false);
  const [sourceMode, setSourceMode] = useState<"selected" | "study">("selected");
  const [actionMode, setActionMode] = useState<"none" | "inspect" | "analyze">("none");
  const [exportMode, setExportMode] = useState<"listed" | "directory">("listed");
  const [allowRun, setAllowRun] = useState(false);
  const [allowWorkflowGraph, setAllowWorkflowGraph] = useState(false);
  const [allowNucleiModel, setAllowNucleiModel] = useState(false);
  const [selectedDigest, setSelectedDigest] = useState("");
  const [allowCellpose, setAllowCellpose] = useState(false);
  const [cellposeProfile, setCellposeProfile] = useState<CellposeZooVariant>("cellpose-sam-v2");
  const [allowCellposeSetup, setAllowCellposeSetup] = useState(false);
  const [cellposeChannels, setCellposeChannels] = useState<number[]>([]);
  const [allowTaskRecords, setAllowTaskRecords] = useState(false);
  const [allowExport, setAllowExport] = useState(false);
  const [allowReview, setAllowReview] = useState(false);
  const [resultScope, setResultScope] = useState<"pinned-recipes" | "granted-sources">("pinned-recipes");
  const [expiryHours, setExpiryHours] = useState("0");
  const [allowImage, setAllowImage] = useState(false);
  const [allowDisplay, setAllowDisplay] = useState(false);
  const [allowHandoff, setAllowHandoff] = useState(false);
  const [allowVolumeRead, setAllowVolumeRead] = useState(false);
  const [allowVolumeWrite, setAllowVolumeWrite] = useState(false);
  const [allowVolumeImage, setAllowVolumeImage] = useState(false);
  const [volumeFields, setVolumeFields] = useState<Array<keyof VolumeViewState>>([]);
  const [displayChannels, setDisplayChannels] = useState<number[]>([]);
  const [handoffNameText, setHandoffNameText] = useState("");
  const [experiment, setExperiment] = useState(false);
  const [thresholdRange, setThresholdRange] = useState(["", ""]);
  const [sizeRange, setSizeRange] = useState(["", ""]);
  const [disclosures, setDisclosures] = useState<ResearchAgentDisclosure[]>([]);
  const [exportNameText, setExportNameText] = useState("");
  const [cpuSeconds, setCpuSeconds] = useState("300");
  const [memoryMiB, setMemoryMiB] = useState("4096");
  const [concurrency, setConcurrency] = useState("1");
  const [scopeCheck, setScopeCheck] = useState<ScopeCheck | null>(null);
  const [scopeCheckAttempt, setScopeCheckAttempt] = useState(0);
  const [receipt, setReceipt] = useState<ResearchAgentAccessReceipt | ResearchTableAccessReceipt | null>(null);
  const [localBusy, setLocalBusy] = useState(false);
  const [client, setClient] = useState("codex");
  const tableOnly = preset === "saved-table-only";
  const scopedSources = [...new Map((studySources ?? [source]).map(item => [item.id, item])).values()];
  const sourcePolicies = agentSessions?.policies.filter(policy => !policy.revoked && (policy.source_ids?.includes(source.id) || policy.schema === "loci.agent-policy/v10")) ?? [];
  const connectedHere = agentSessions?.sessions.some(session =>
    ["connected_idle", "executing", "awaiting_approval", "paused"].includes(session.state) &&
    sourcePolicies.some(policy => policy.project_id === session.project_id && policy.policy_sha256 === session.policy_sha256));
  const actionChoices = Object.entries(operations ?? {}).filter(([, item]) => item.agent_execution);
  const canOfferModel = actionMode === "analyze" && operations?.model_preview?.agent_execution === "task" &&
    operations?.model_run?.agent_execution === "task";
  const grantModel = Boolean(canOfferModel && nucleiModelReady && allowNucleiModel);
  const canOfferCellpose = client !== "web" && actionMode === "analyze" &&
    operations?.cellpose_model_status?.agent_execution === "read" &&
    operations?.cellpose_preview?.agent_execution === "task" && operations?.cellpose_adopt?.agent_execution === "task";
  const cellposeStatus = useInstalledAgentCellpose(canOfferCellpose && !modelLibraryOpen, cellposeProfile);
  const grantCellpose = canOfferCellpose && cellposeStatus === "ready" && allowCellpose;
  const canRequestCellposeSetup = canOfferCellpose && cellposeProfile === "cellpose-sam-v2" && resultScope === "granted-sources" &&
    permissionMode !== "inspect_only" && cellposeStatus === "needs-checkpoint";
  const grantCellposeSetup = canRequestCellposeSetup && allowCellposeSetup;
  const tableAction = "experiment_observations_get";
  const tableAvailable = client !== "web" && operations?.[tableAction]?.agent_execution === "read";
  const canChooseTable = tableAvailable && (tableOnly || (actionMode !== "none" && resultScope === "granted-sources"));
  const tableDigest = canChooseTable ? selectedDigest : "";
  const modelActions = ["model_list", "model_preview", "model_run"];
  const cellposeActions = ["cellpose_model_status", "cellpose_preview", "cellpose_adopt"];
  const canOfferZoo = client !== "web" && actionMode === "analyze" && resultScope === "granted-sources";
  const canOfferPuma = canOfferZoo && operations?.tissue_model_profiles?.agent_execution === "read" &&
    operations.tissue_model_status?.agent_execution === "read" && operations.task_preview_get?.agent_execution === "read" &&
    operations.tissue_model_preview?.agent_execution === "task" && operations.tissue_model_run?.agent_execution === "task";
  const availableZoo = canOfferZoo
    ? [...new Map(actionChoices.flatMap(([, item]) => item.agent_models ?? []).map(m => [m.id, m])).values()]
      .filter(m => m.id !== PUMA_MODEL.id)
    : [];
  if (canOfferPuma) availableZoo.push(PUMA_MODEL);
  const actions = actionMode === "none" ? [] : actionChoices.filter(([name, item]) =>
    (actionMode === "analyze" || item.agent_execution === "read") && (grantModel || !modelActions.includes(name)) &&
    (PUMA_ACTIONS.includes(name) ? canOfferPuma && puma
      : !item.agent_models || item.agent_models.some(binding => otherZooModels.some(m => same(m, binding)))) &&
    (grantCellpose || !cellposeActions.includes(name)) && (name !== tableAction || Boolean(tableDigest)))
    .map(([name]) => name).sort();
  const creationGeneration = useRef(0);

  const agentRecipe = useMemo(() => {
    const next: ResearchRecipe = { ...recipe };
    if (!next.references || Object.keys(next.references).length === 0) delete next.references;
    return next;
  }, [recipe]);
  const transmitted = agentRecipe.segmentation?.method === "transmitted_light" ? agentRecipe.segmentation : null;
  const hasReferences = Boolean(agentRecipe.references && Object.keys(agentRecipe.references).length);
  const validationFingerprint = JSON.stringify([source.id, source.sha256, source.metadata.selected_series, selection, agentRecipe]);
  const canCheckScope = !tableOnly && configurationValid && client !== "web" && !hasReferences && Boolean(api.createAgentAccess);
  const currentCheck = canCheckScope && scopeCheck?.fingerprint === validationFingerprint && scopeCheck.execute === api.execute
    ? scopeCheck : null;
  const validation = currentCheck?.validation;
  const grantFingerprint = JSON.stringify([
    tableOnly, validationFingerprint, allowPreview, allowRun, allowWorkflowGraph, allowTaskRecords, grantModel, allowExport, disclosures,
    grantCellpose ? [cellposeProfile, cellposeChannels] : null, grantCellposeSetup, tableDigest,
    exportNameText, cpuSeconds, memoryMiB, concurrency, allowImage, allowDisplay, allowHandoff,
    displayChannels, handoffNameText, experiment, thresholdRange, sizeRange,
    allowReview, resultScope, expiryHours, client, permissionMode,
    allowVolumeRead, allowVolumeWrite, allowVolumeImage, volumeFields,
    zooModels, sourceMode, actionMode, actions, exportMode, sourceMode === "study" ? scopedSources.map(item => [item.id, item.sha256]) : [],
  ]);
  const currentGrant = useRef(grantFingerprint);
  currentGrant.current = grantFingerprint;

  useEffect(() => {
    creationGeneration.current += 1;
    setReceipt(null);
  }, [grantFingerprint]);
  useEffect(() => { setZooModels([]); }, [validationFingerprint, client, actionMode, resultScope, sourceMode]);
  useEffect(() => {
    if (!canOfferPuma || modelLibraryOpen) setZooModels(old => old.filter(m => m.id !== PUMA_MODEL.id));
  }, [canOfferPuma, modelLibraryOpen]);
  useEffect(() => { setSelectedDigest(""); }, [validationFingerprint, client, actionMode, resultScope, sourceMode, tableAvailable]);
  useEffect(() => { setAllowNucleiModel(false); }, [source.id, source.sha256, nucleiModelReady, actionMode]);
  useEffect(() => {
    setAllowCellpose(false);
    setAllowCellposeSetup(false);
    setCellposeChannels([]);
  }, [source.id, source.sha256, actionMode, client, modelLibraryOpen]);
  useEffect(() => {
    setAllowPreview(false);
    setPreset(old => old === "saved-table-only" ? old : "custom");
    setPermissionMode("default"); setSourceMode("selected"); setActionMode("none"); setExportMode("listed");
    setAllowRun(false);
    setAllowWorkflowGraph(false);
    setAllowTaskRecords(false);
    setAllowExport(false);
    setAllowReview(false); setResultScope("pinned-recipes"); setExpiryHours("0");
    setAllowImage(false); setAllowDisplay(false); setAllowHandoff(false);
    setAllowVolumeRead(false); setAllowVolumeWrite(false); setAllowVolumeImage(false); setVolumeFields([]);
    setDisplayChannels([]); setHandoffNameText(""); setExperiment(false);
    setThresholdRange(["", ""]); setSizeRange(["", ""]);
    setDisclosures([]);
    setExportNameText("");
    setReceipt(null);
  }, [source.id, source.sha256]);

  const cpu = validInteger(cpuSeconds, 1, 86_400);
  const memory = validInteger(memoryMiB, 64, 8 * 1024);
  const workers = validInteger(concurrency, 1, 64);
  const names = exportNames(exportNameText);
  const hasExportDisclosures = EXPORT_DISCLOSURES.every((item) => disclosures.includes(item));
  const limitsValid = cpu !== null && memory !== null && (tableOnly || memory * MIB >= agentRecipe.working_bytes) && workers !== null;
  const delegated = allowWorkflowGraph || allowTaskRecords || allowReview || resultScope === "granted-sources" || actionMode !== "none" || sourceMode === "study";
  const exportValid = !allowExport || ((allowRun || delegated) && (exportMode === "directory" || names !== null) && hasExportDisclosures);
  const delegationValid = (!delegated || disclosures.includes("agent_metadata")) &&
    (!(allowWorkflowGraph || allowTaskRecords) || (resultScope === "granted-sources" && DISCLOSURES.every(item => disclosures.includes(item.id)))) &&
    (actionMode === "none" || (actions.length > 0 && resultScope === "granted-sources" && DISCLOSURES.every(item => disclosures.includes(item.id)) && (actionMode !== "analyze" || allowRun)));
  const operationValid = !allowPreview || disclosures.includes("previews");
  const imageScope = allowImage || allowDisplay || allowHandoff;
  const interactive = imageScope || experiment;
  const handoffNames = exportNames(handoffNameText);
  const contextDisclosed = ["geometry", "provenance", "agent_metadata"].every((name) => disclosures.includes(name as ResearchAgentDisclosure));
  const parameters: ResearchAgentInteractiveAccess["parameters"] = {};
  let rangesValid = true;
  for (const [key, draft] of [["threshold", thresholdRange], ["min_size", sizeRange]] as const) {
    if (!draft.some((item) => item.trim())) continue;
    const min = Number(draft[0]), max = Number(draft[1]), base = agentRecipe.segmentation?.[key];
    if (!draft.every((item) => item.trim()) || !Number.isFinite(min) || !Number.isFinite(max) || min > max ||
        typeof base !== "number" || !Number.isFinite(base) || base < min || base > max || key === "min_size" && (min < 0 || max > 1e20) ||
        key === "threshold" && (min < -1e30 || max > 1e30)) rangesValid = false;
    else parameters[key] = { min, max };
  }
  const interactiveValid = (!imageScope || displayChannels.length > 0) &&
    (!(allowImage || allowHandoff) || disclosures.includes("previews")) &&
    (!(allowDisplay || allowHandoff || experiment) || contextDisclosed) &&
    (!allowHandoff || (handoffNames !== null && handoffNames.every((name) => name.endsWith(".loci-vision")))) &&
    (!experiment || (rangesValid && Object.keys(parameters).length > 0 && (allowPreview || allowRun)));
  const channelCount = ["RGB", "RGBA"].includes(source.metadata.sample_semantics ?? "") ? 1 : source.metadata.dimensions?.c ?? 1;
  const volumeSource = (item: ResearchSource) => (item.metadata.dimensions?.z ?? 1) > 1 &&
    !["RGB", "RGBA"].includes(item.metadata.sample_semantics?.toUpperCase() ?? "") && (item.metadata.dimensions?.s ?? 1) === 1;
  const volumeAvailable = (sourceMode === "study" ? scopedSources : [source]).some(volumeSource);
  const dimensions = source.metadata.dimensions;
  const volumeWholeScope = sourceMode === "study" || Boolean(dimensions && selection.level === 0 && selection.x === 0 && selection.y === 0 &&
    selection.width === dimensions.x && selection.height === dimensions.y && selection.z === 0 && selection.z_stop === dimensions.z);
  const volumeValid = !allowVolumeRead || (volumeAvailable && volumeWholeScope && contextDisclosed &&
    (!allowVolumeImage || disclosures.includes("previews")) && (!allowVolumeWrite || volumeFields.length > 0));
  const volumeViews: VolumeViewGrant | undefined = allowVolumeRead ? {
    read: true, write: allowVolumeWrite, image: allowVolumeImage, fields: allowVolumeWrite ? [...volumeFields].sort() : [],
  } : undefined;
  const volumeChannels = [...new Set([selection.c, ...(imageScope ? displayChannels : [])])].sort((a, b) => a - b);
  const modelUnavailable = !allowRun || permissionMode === "inspect_only" ? "Allow analysis jobs to use this model."
    : memory === null || memory * MIB < NUCLEI_MODEL_INSTALL.workingBytes ? "Set the memory limit to at least 2048 MiB for this model."
    : selection.z_stop !== undefined || selection.level !== 0 || ["RGB", "RGBA"].includes(source.metadata.sample_semantics?.toUpperCase() ?? "")
      ? "Select one native Z plane of a scalar image." : null;
  const cellposeUnavailable = !allowRun || permissionMode === "inspect_only" ? "Allow analysis jobs to use Cellpose."
    : selection.z_stop !== undefined || selection.level !== 0 ||
      ["RGB", "RGBA"].includes(source.metadata.sample_semantics?.toUpperCase() ?? "") || (source.metadata.dimensions?.s ?? 1) !== 1
      ? "Select one native plane and an acquisition channel for Cellpose." : null;
  const seedCount = (Array.isArray(transmitted?.add_seeds) ? transmitted.add_seeds.length : 0)
    + (Array.isArray(transmitted?.remove_seeds) ? transmitted.remove_seeds.length : 0);
  const incompatibleSeedScope = seedCount > 0 && !actions.includes("run_recipe")
    && (sourceMode === "study" || (imageScope && displayChannels.some(c => c !== selection.c)));
  const permissionsValid = limitsValid && exportValid && operationValid && interactiveValid && delegationValid && volumeValid;
  const pumaIssue = !canOfferPuma ? "PUMA access is unavailable."
    : !allowPreview || !allowRun || permissionMode === "inspect_only" ? "Allow previews and analysis jobs to share PUMA."
    : memory === null || memory < 2048 ? "Set the memory limit to at least 2048 MiB for PUMA."
    : pumaSourceIssue(source, selection);
  const zooMemory = zooModels.some(m => m.id === "dynacell-ipsc-nucleus" || m.id === "mindgrab") ? 4096
    : zooModels.some(m => ["plantseg-ovules-ds1x", "scratch-unet-v3-seed42", "trailmap-axon-210409", "enteric-hu-v4-1"].includes(m.id) || m.id.startsWith("micro-sam-vit-l-")) ? 2048 : 1024;
  const painting = zooModels.some(m => m.declaration === "cell-painting");
  const paintingIssue = painting ? paintingChannels(source, declaredChannels).issue : null;
  const zooUnavailable = !zooModels.length ? null
    : paintingIssue ? paintingIssue
    : painting && !agentRecipe.measurement_channels?.includes(selection.c)
    ? "Include DNA in Measurement channels to share the nuclear masks."
    : painting && volumeChannels.length !== 5
    ? "Include all five Cell Painting channels under Images and display, or remove DeepProfiler."
    : zooModels.some(m => m.declaration && m.declaration !== "cell-painting") && imageScope && displayChannels.some(c => c !== selection.c)
    ? "Share only the selected channel when confirming a specimen."
    : puma && pumaIssue ? pumaIssue
    : !otherZooModels.every(m => availableZoo.some(option => same(m, option))) ? "The model list changed. Choose the model again."
    : !allowRun || permissionMode === "inspect_only" ? "Allow analysis jobs to share image models."
    : memory === null || memory < zooMemory ? `Set the memory limit to at least ${zooMemory} MiB for these models.`
    : null;
  const canCreate = tableOnly ? Boolean(
    tableDigest && api.createAgentAccess && limitsValid && !busy && !localBusy,
  ) : Boolean(
    validation && !zooUnavailable && !incompatibleSeedScope && permissionsValid &&
    (!grantModel || !modelUnavailable) && (!allowCellpose || (grantCellpose && !cellposeUnavailable)) && !busy && !localBusy,
  );

  const anticipatedOperations = [...new Set([
    "inspect_source",
    "validate_recipe",
    ...(disclosures.includes("agent_metadata") ? ["analysis_context"] : []),
    ...(allowPreview ? ["preview_recipe"] : []),
    ...(allowRun ? ["submit_recipe", "job_status", "cancel_job", "result"] : []),
    ...(allowWorkflowGraph ? ["workflow_graph_inspect", ...(allowRun ? ["workflow_graph_control"] : [])] : []),
    ...(allowTaskRecords ? ["agent_task_read", "agent_task_write"] : []),
    ...(grantCellposeSetup ? ["request_model_setup"] : []),
    ...(allowRun && disclosures.includes("previews") ? ["result_view"] : []),
    ...(allowExport ? ["export_result"] : []),
    ...(allowImage ? ["source_image"] : []),
    ...(allowDisplay ? ["source_display", "set_source_display"] : []),
    ...(allowHandoff ? ["export_vision_handoff"] : []),
    ...(allowVolumeRead ? ["volume_view", "volume_view_request_status", "cancel_volume_view_request"] : []),
    ...(allowVolumeWrite ? ["set_volume_view"] : []),
    ...(allowVolumeImage ? ["volume_view_image"] : []),
    ...(delegated ? ["review_history", "study_results", "result", ...(disclosures.includes("previews") ? ["result_view"] : [])] : []),
    ...(allowReview ? ["review_result"] : []),
    ...(actions.length ? ["validate_action", ...(actions.some(name => operations?.[name].agent_execution === "read") ? ["inspect_action"] : []),
      ...(actions.some(name => operations?.[name].agent_execution === "task") ? ["submit_action", "job_status", "cancel_job"] : [])] : []),
  ])];

  useEffect(() => {
    setScopeCheck(null);
    if (!canCheckScope) return;
    let active = true;
    const check = { fingerprint: validationFingerprint, execute: api.execute };
    const validate = async () => {
      try {
        const output = await api.execute("validate_recipe", { source_id: source.id, selection, recipe: agentRecipe });
        if (active) setScopeCheck({ ...check, validation: exactValidation(output, source.id, selection) });
      } catch (error) {
        if (active) setScopeCheck({ ...check, error: error instanceof Error && error.message ? error.message : "Could not check this source and recipe." });
      }
    };
    void validate();
    return () => { active = false; };
  }, [api.execute, canCheckScope, scopeCheckAttempt, validationFingerprint]);

  const applyPreset = (value: string) => {
    setSelectedDigest("");
    setZooModels([]);
    setPreset(value);
    setAdvanced(value === "custom");
    if (value === "custom") return;
    const onlyTable = value === "saved-table-only";
    const analyze = !onlyTable && value !== "inspect", full = value === "full";
    if (onlyTable) setPermissionMode("default");
    setSourceMode(full ? "study" : "selected");
    setResultScope(onlyTable ? "pinned-recipes" : "granted-sources");
    setActionMode(onlyTable ? "none" : analyze ? "analyze" : actionChoices.length ? "inspect" : "none");
    setAllowPreview(analyze); setAllowRun(analyze); setAllowReview(full); setAllowExport(full);
    setAllowNucleiModel(false);
    setAllowCellpose(false); setAllowCellposeSetup(false); setCellposeChannels([]);
    setAllowTaskRecords(analyze); setAllowWorkflowGraph(false);
    setExportMode(full ? "directory" : "listed");
    setAllowImage(!onlyTable); setAllowDisplay(analyze); setAllowHandoff(false); setExperiment(false);
    setAllowVolumeRead(false); setAllowVolumeWrite(false); setAllowVolumeImage(false); setVolumeFields([]);
    setDisplayChannels(onlyTable ? [] : Array.from({ length: Math.min(channelCount, 16) }, (_, index) => index));
    setDisclosures(onlyTable ? [] : DISCLOSURES.map(item => item.id));
  };

  const create = async () => {
    if (!canCreate || !api.createAgentAccess || cpu === null || memory === null || workers === null) return;
    const generation = ++creationGeneration.current;
    // The deliberate grant click authorizes this displayed policy, not later edits.
    const authorizedGrant = grantFingerprint;
    const limits = { cpu_seconds: cpu, memory_bytes: memory * MIB, concurrency: workers };
    const expiresAt = expiryHours === "0" ? null : new Date(Date.now() + Number(expiryHours) * 3_600_000).toISOString();
    setLocalBusy(true);
    onBusyChange(true);
    try {
      const output = await report(async () => {
        if (tableOnly) {
          if (!tableDigest || (client !== "codex" && client !== "antigravity" && client !== "claude")) return null;
          const request: ResearchTableAccessRequest = {
            preset: "saved-table-only", client, saved_table_sha256: tableDigest, expires_at: expiresAt, limits,
          };
          const value = await api.createAgentAccess!(request);
          return value === null ? null : exactTableReceipt(value, request);
        }
        if (!validation) return null;
        const resolvedPermissionMode = permissionMode === "default" ? undefined : permissionMode;
        const request: ResearchAgentAccessRequest = {
          ...(client === "antigravity" || client === "codex" ? { client } : {}),
          ...(tableDigest ? { saved_table_sha256: tableDigest } : {}),
          ...(otherZooModels.length ? { zoo_models: otherZooModels } : {}),
          ...(puma ? { tissue_model: { ...puma, working_bytes: limits.memory_bytes } } : {}),
          ...(grantModel ? { allow_nuclei_model: true } : {}),
          ...(grantCellpose ? { allow_cellpose_model: true, cellpose_profile_id: cellposeProfile, cellpose_measurement_channels: cellposeChannels } : {}),
          ...(grantCellposeSetup ? { allow_cellpose_setup_request: true } : {}),
          source_id: source.id,
          selection,
          recipe: agentRecipe,
          ...(resolvedPermissionMode ? { permission_mode: resolvedPermissionMode } : {}),
          ...(volumeViews ? { volume_views: volumeViews } : {}),
          allow_preview: allowPreview,
          allow_run: allowRun,
          ...(allowWorkflowGraph ? { allow_workflow_graph: true } : {}),
          ...(allowTaskRecords ? { allow_task_records: true } : {}),
          allow_export: allowExport,
          export_names: allowExport && exportMode === "listed" ? names! : [],
          disclosures,
          limits,
          ...(delegated ? { delegation: {
            client_id: client,
            expires_at: expiresAt,
            result_scope: resultScope,
            allow_review: allowReview,
          } } : {}),
          ...(delegated ? { actions, export_scope: exportMode } : {}),
          ...(sourceMode === "study" ? { source_scope: { mode: "study-sources", sources: scopedSources.map(item => ({ id: item.id, sha256: item.sha256 })) } } : {}),
          ...(interactive ? { interactive: {
            allow_image: allowImage, allow_display: allowDisplay, allow_handoff: allowHandoff,
            channels: imageScope ? [...displayChannels].sort((a, b) => a - b) : [],
            handoff_names: allowHandoff ? handoffNames! : [], parameters: experiment ? parameters : {},
          } } : {}),
        };
        const value = await api.createAgentAccess!(request);
        if (value?.schema === "loci.agent-policy/v10") throw new Error("The grant did not match the source scope.");
        if (value !== null && !same(value.zoo_models, request.zoo_models))
          throw new Error("The shared models did not match your selection.");
        if (value !== null && value.nuclei_model_sha256 !== (grantModel ? NUCLEI_MODEL_INSTALL.packageSha256 : undefined))
          throw new Error("The model identity in the new grant did not match the selected package.");
        if (value !== null && (value.cellpose_model_sha256 !== (grantCellpose ? CELLPOSE_ZOO_FAMILY[cellposeProfile].sha256 : undefined) ||
            !same(value.cellpose_scope, grantCellpose ? { source_id: source.id, selection, measurement_channels: cellposeChannels,
              ...(cellposeProfile === "cellpose-sam" ? { profile_id: cellposeProfile } : {}) } : undefined)))
          throw new Error("The Cellpose grant did not match the selected model, plane, or measurement channels.");
        if (client === "antigravity" && value !== null && (
          value.antigravity_workspace !== "antigravity-workspace" ||
          value.antigravity_config_filename !== "antigravity-workspace/.agents/mcp_config.json"
        )) throw new Error("The Antigravity workspace was not created.");
        return value === null ? null : exactReceipt(
          value,
          validation,
          source.id,
          selection,
          disclosures,
          anticipatedOperations,
          interactive,
          request.delegation,
          actions,
          request.source_scope?.sources ?? [{ id: source.id, sha256: source.sha256 }],
          exportMode,
          resolvedPermissionMode,
          volumeViews,
          grantCellpose,
          tableDigest,
          request.tissue_model,
        );
      }, "Could not create bounded local agent access.");
      if (output && generation === creationGeneration.current && currentGrant.current === authorizedGrant) {
        setReceipt(output);
        onCreated?.();
      }
    } finally {
      setLocalBusy(false);
      onBusyChange(false);
    }
  };

  const changes = [
    allowPreview && "previews",
    allowRun && "analysis jobs",
    allowTaskRecords && "plans and assessments",
    allowWorkflowGraph && "reusable workflows",
    allowDisplay && "display settings",
    allowVolumeWrite && "3D views",
    allowHandoff && "image handoffs",
    allowReview && "result decisions",
    allowExport && "exports",
    grantCellposeSetup && "model setup requests",
  ].filter(Boolean);
  const shared = DISCLOSURES.filter(item => disclosures.includes(item.id)).map(item => item.title);
  const resourceLimits = (
    <section className="research-agent-card" aria-label="Agent resource limits">
      <h3>Resource limits</h3>
      <div className="research-grid">
        <label>CPU seconds<input aria-label="Agent CPU seconds" type="number" min="1" max="86400" step="1" value={cpuSeconds} onChange={(event) => setCpuSeconds(event.target.value)} /></label>
        <label>Memory MiB<input aria-label="Agent memory MiB" type="number" min="64" max="8192" step="1" value={memoryMiB} onChange={(event) => setMemoryMiB(event.target.value)} /></label>
        <label>Concurrency<input aria-label="Agent concurrency" type="number" min="1" max="64" step="1" value={concurrency} onChange={(event) => setConcurrency(event.target.value)} /></label>
      </div>
      {!limitsValid && <p role="alert">{!tableOnly && memory !== null && memory * MIB < agentRecipe.working_bytes
        ? `This recipe needs at least ${Math.ceil(agentRecipe.working_bytes / MIB).toLocaleString()} MiB per task.`
        : "Use integer limits of 1–86,400 CPU seconds, 64–8,192 MiB, and 1–64 concurrent tasks."}</p>}
    </section>
  );
  const expiryControl = (
    <label>Access expires<select aria-label="Agent access expiry" value={expiryHours} onChange={(event) => setExpiryHours(event.target.value)}>
      <option value="0">When revoked</option><option value="24">After 24 hours</option><option value="168">After 7 days</option>
    </select></label>
  );
  const GrantSettings = receipt ? "details" : "div";
  return (
    <div className="research-panel research-agent">
      <label>Assistant client <select aria-label="Assistant client" value={client} onChange={(event) => setClient(event.target.value)}>
        <option value="codex">Codex</option><option value="antigravity">Antigravity</option>
        <option value="claude">Claude Desktop</option><option value="web">Web chat (file handoff)</option>
      </select></label>
      {client === "web" ? <>
        <p>Save the current image and its display settings, then attach them to your chat.</p>
        {imageTools?.(true)}
      </> : <>
      {!receipt && sourcePolicies.length > 0 && onOpenWorkspace && <button onClick={onOpenWorkspace}>
        {connectedHere ? "View connected assistant" : "Manage existing access"}
      </button>}
      {receipt && <AgentConnectionReceipt key={receipt.policy_sha256} receipt={receipt} sessions={agentSessions}
        client={client} onCheck={onCheckConnection} onReveal={api.revealAgentSetup} onCopyLaunch={api.copyAgentLaunch}
        onCanOpenHost={api.canOpenAgentHost} onOpenHost={api.openAgentHost} onCopyWorkspacePath={api.copyAgentWorkspacePath}
        onOpenWorkspace={onOpenWorkspace} />}
      {tableOnly && receipt ? <button onClick={() => setSelectedDigest("")}>Create another grant</button> :
      <GrantSettings key={receipt ? `settings-${receipt.policy_sha256}` : "new-grant"} className="research-agent-grant-settings">
      {receipt && <summary>Create another grant</summary>}
      <label>Access level<select aria-label="Assistant access level" value={preset} onChange={(event) => applyPreset(event.target.value)}>
        <option value="custom">Custom permissions</option>
        {(tableAvailable || tableOnly) && <option value="saved-table-only" disabled={!tableAvailable}>Saved Cells table only</option>}
        <option value="inspect">Inspect</option>
        <option value="analyze" disabled={!actionChoices.length}>Analyze</option><option value="full" disabled={!actionChoices.length}>Full study</option>
      </select></label>
      {tableOnly ? <>
        <p className="research-agent-preset-summary">Share one saved table, read only. Your assistant provider may receive the measurements, identifiers and verification hashes. No images, names, geometry, models, other results, edits or exports are included.</p>
        {tableAvailable ? <AgentSavedTableGrant key={client} api={api} digest={tableDigest} onSelect={setSelectedDigest} required />
          : <p role="alert">Saved table access is unavailable.</p>}
        {expiryControl}
        <details className="research-agent-custom"><summary>Resource limits{!limitsValid && " (check values)"}</summary>{resourceLimits}</details>
      </> : <>
      <label>Session permissions<select aria-label="Session permission mode" value={permissionMode} onChange={(event) => setPermissionMode(event.target.value as "default" | ResearchAgentPermissionMode)}>
        <option value="default">By access level</option>
        <option value="ask_approval">Confirm changes in Loci</option>
        <option value="full_access">Allow granted changes</option>
        <option value="inspect_only">Read only</option>
      </select></label>
      {delegated && expiryControl}
      {preset === "custom" ? <div className="research-agent-scope-note">
        {changes.length === 0 && !shared.length && !allowVolumeRead && !actions.length
          ? <p>Source and recipe checks only. Choose Inspect to share images and measurements.</p>
          : <>
            {shared.length > 0 && <p>Your assistant provider may receive {shared.join(", ")}.</p>}
            {changes.length > 0 && <p>Selected permissions include {changes.join(", ")}.</p>}
          </>}
      </div> : <p className="research-agent-scope-note">{preset === "inspect"
        ? "Read images, measurements and history in this region."
        : preset === "analyze"
          ? "Share a plan, analyze this region and adjust its display."
          : `Analyze all ${scopedSources.length} current sources, record decisions and export results.`
      } Your assistant provider may receive these images and records.</p>}
      {changes.length > 0 && (permissionMode === "inspect_only"
        ? <p role="note">Read-only mode blocks analysis jobs and changes to images and results.</p>
        : permissionMode === "default" && (allowPreview || allowRun || allowDisplay || allowVolumeWrite || allowHandoff || allowReview || allowExport) &&
          <p className="research-agent-permission-note">Changes within this grant can run without confirmation. Select Confirm changes in Loci to approve each request.</p>)}

      {canChooseTable && <AgentSavedTableGrant key={validationFingerprint + client + sourceMode + actionMode} api={api} digest={tableDigest} onSelect={setSelectedDigest} />}
      {availableZoo.length > 0 && <AgentZooGrant key={validationFingerprint + client + sourceMode}
        api={api} source={source} selection={selection} study={sourceMode === "study"} browsing={modelLibraryOpen}
        busy={busy || localBusy} available={availableZoo} selected={zooModels} pumaIssue={pumaIssue} onChange={setZooModels} onBrowse={onChooseZooModel} />}
      {zooUnavailable && <p role="alert">{zooUnavailable}</p>}
      {canOfferModel && (nucleiModelReady ? <>
        <label className="research-check"><input type="checkbox" checked={allowNucleiModel} onChange={event => setAllowNucleiModel(event.target.checked)} />
          Use installed nuclei ONNX model</label>
        {grantModel && (modelUnavailable ? <p role="alert">{modelUnavailable}</p> : <p>Inspect the predicted outlines in Loci before accepting a result.</p>)}
      </> : onChooseNucleiModel && <button onClick={onChooseNucleiModel}>Choose a nuclei model in Model Zoo</button>)}
      {canOfferCellpose && <label>Cellpose checkpoint
        <select value={cellposeProfile} disabled={busy || localBusy} onChange={event => {
          if (!isCellposeProfileId(event.target.value)) return;
          setAllowCellpose(false); setAllowCellposeSetup(false); setCellposeChannels([]);
          setCellposeProfile(event.target.value);
        }}>
          {Object.entries(CELLPOSE_ZOO_FAMILY).map(([id, item]) =>
            <option key={id} value={id}>{item.title} ({item.checkpoint})</option>)}
        </select>
      </label>}
      {canOfferCellpose && <AgentCellposeGrant source={source} profile={cellposeProfile} availability={cellposeStatus} selected={allowCellpose}
        channels={cellposeChannels} unavailableReason={cellposeUnavailable} onSelect={enabled => {
          setAllowCellpose(enabled);
          if (!enabled) setCellposeChannels([]);
        }} onChannels={setCellposeChannels} onChooseModel={onChooseCellposeModel} />}
      {canRequestCellposeSetup && <label className="research-check" title="Each request requires your approval. Install the checkpoint in Model Zoo, then grant inference separately.">
        <input type="checkbox" checked={allowCellposeSetup} onChange={event => setAllowCellposeSetup(event.target.checked)} />
        Let this assistant request Cellpose-SAM v2 setup
      </label>}
      {grantCellpose && !cellposeUnavailable && <p>Cellpose uses {sourceChannelLabel(source, selection.c)} on Z {selection.z + 1}, T {selection.t + 1} of {source.name}. Inspect the outlines before saving.</p>}
      <section className="research-agent-card" aria-label="Exact agent source and scope">
        <h3>Source and scope</h3>
        {transmitted && <p>Transmitted light ({transmitted.modality === "brightfield" ? "brightfield" : "phase contrast"}) with {String(transmitted.polarity)} interiors, {String(transmitted.diameter_px)} px diameter and {seedCount} seed {seedCount === 1 ? "edit" : "edits"}</p>}
        {incompatibleSeedScope && <p role="alert">For this seed correction, select just the original source region and channel.</p>}
        <dl className="research-kv">
          <div><dt>{sourceMode === "study" ? "Active image" : "Image"}</dt><dd>{source.name}</dd></div>
          <div><dt>Crop and axes</dt><dd>{sourceMode === "study" ? `All pixels, channels, Z planes and timepoints in ${scopedSources.length} current sources` : researcherScopeLabel(source, selection)}</dd></div>
          {puma && <div><dt>PUMA output (H&amp;E)</dt><dd>{researcherScopeLabel(source, puma.output_selection)}</dd></div>}
          {imageScope && sourceMode !== "study" && <div><dt>Display channels</dt><dd>
            {displayChannels.length ? displayChannels.map(channel => sourceChannelLabel(source, channel)).join(", ") : "Choose at least one"}
          </dd></div>}
          <div><dt>Measurement channels</dt><dd>{sourceMode === "study" ? "All acquisition channels" : agentRecipe.input_transform === "rgb_intensity" ? "RGB-derived intensity" : agentRecipe.measurement_channels.map((channel) => sourceChannelLabel(source, channel)).join(", ")}</dd></div>
        </dl>
        {sourceMode === "study" && <details><summary>Included sources ({scopedSources.length})</summary><ul>{scopedSources.map(item => <li key={item.id}>{item.name}</li>)}</ul><p>Sources added later require a new grant.</p></details>}
        {hasReferences && <p role="alert">Agent recipes currently reject flat-field and dark-field references. Remove those bindings from this recipe before validation.</p>}
        {canCheckScope && !currentCheck && <p role="status">Checking source and recipe…</p>}
        {currentCheck?.error && <div>
          <p role="alert">{currentCheck.error}</p>
          <button type="button" disabled={busy || localBusy}
            onClick={() => setScopeCheckAttempt(attempt => attempt + 1)}>Retry scope check</button>
        </div>}
        <div className="research-agent-check" aria-label={validation ? "Exact recipe validation" : undefined}>
          {validation && <span>Scope and settings checked</span>}
          <details>
            <summary>Technical record</summary>
            <dl className="research-kv">
              <div><dt>Memory limit</dt><dd>{Number(memoryMiB).toLocaleString()} MiB per task</dd></div>
              <div><dt>API coordinates (zero-based)</dt><dd>{scopeSummary(selection)}</dd></div>
              <div><dt>Coordinate basis</dt><dd>X/Y use zero-based pixel offsets. API intervals exclude their upper endpoint. C/Z/T above start at 1.</dd></div>
              <div><dt>Source ID</dt><dd>{source.id}</dd></div>
              <div><dt>Source SHA-256</dt><dd>{source.sha256}</dd></div>
              {validation && <>
                <div><dt>Estimate</dt><dd>{validation.estimated_working_bytes.toLocaleString()} bytes, {validation.resolved_device}</dd></div>
                <div><dt>Recipe SHA-256</dt><dd>{validation.recipe_sha256}</dd></div>
                <div><dt>Method validation</dt><dd>{validation.scientific_validation}</dd></div>
              </>}
            </dl>
            <h3>Displayed recipe settings</h3>
            <pre>{JSON.stringify(agentRecipe, null, 2)}</pre>
            <p><strong>Resulting tool scope:</strong> catalog and recipe_guide (static), {anticipatedOperations.join(", ")}</p>
          </details>
        </div>
      </section>

      <details className="research-agent-custom" open={advanced} onToggle={(event) => setAdvanced(event.currentTarget.open)} onChange={() => setPreset("custom")}><summary>Customize permissions</summary>
      <section className="research-agent-card" aria-label="Agent operation grants">
        <h3>Operation grants</h3>
        <label className="research-check"><input type="checkbox" checked={allowPreview} onChange={(event) => setAllowPreview(event.target.checked)} /> Allow display-only recipe previews</label>
        <label className="research-check"><input type="checkbox" checked={allowRun} onChange={(event) => {
          setAllowRun(event.target.checked);
          if (!event.target.checked && !delegated) setAllowExport(false);
        }} /> Allow durable recipe runs and result reads</label>
        <label className="research-check"><input type="checkbox" checked={allowWorkflowGraph} onChange={(event) => setAllowWorkflowGraph(event.target.checked)} /> Compose reusable workflows from granted actions</label>
        {allowWorkflowGraph && <p>Each workflow step keeps its existing source and action permissions. Workflow changes and execution also require run access.</p>}
        {allowWorkflowGraph && (resultScope !== "granted-sources" || !DISCLOSURES.every(item => disclosures.includes(item.id))) && <p role="alert">Workflow access requires source-scoped results and every response disclosure below.</p>}
        <label className="research-check"><input type="checkbox" checked={allowTaskRecords} onChange={(event) => setAllowTaskRecords(event.target.checked)} /> Share plans and assessments</label>
        {allowTaskRecords && <p>Let the external agent record editable plans and evidence-linked assessments. This does not run jobs or review results.</p>}
        {allowTaskRecords && (resultScope !== "granted-sources" || !DISCLOSURES.every(item => disclosures.includes(item.id))) && <p role="alert">Plans and assessments require source-scoped results and every response disclosure below.</p>}
        <label className="research-check"><input type="checkbox" checked={allowExport} disabled={!allowRun && !delegated} onChange={(event) => setAllowExport(event.target.checked)} /> Allow exact reviewed-result export</label>
        {allowPreview && !disclosures.includes("previews") && <p role="alert">Preview execution also requires the previews response disclosure.</p>}
      </section>

      <section className="research-agent-card" aria-label="Delegated review grants">
        <h3>Result access and review</h3>
        <label>Source access<select aria-label="Agent source access" value={sourceMode} onChange={(event) => setSourceMode(event.target.value as typeof sourceMode)}>
          <option value="selected">Selected source region</option><option value="study">All current study sources</option>
        </select></label>
        <label>Shared research actions<select aria-label="Agent research actions" value={actionMode} onChange={(event) => setActionMode(event.target.value as typeof actionMode)}>
          <option value="none">Approved recipe only</option><option value="inspect" disabled={!actionChoices.length}>Inspect saved results</option>
          <option value="analyze" disabled={!actionChoices.length}>Analyze, annotate and correct</option>
        </select></label>
        {actions.length > 0 && <details><summary>Included actions ({actions.length})</summary><ul>{actions.map(name => <li key={name}>{operations?.[name].summary}</li>)}</ul></details>}
        <label>Results the assistant may inspect<select aria-label="Agent result scope" value={resultScope} onChange={(event) => {
          setResultScope(event.target.value as typeof resultScope);
          if (event.target.value === "pinned-recipes" && !allowRun && !allowReview) setAllowExport(false);
        }}>
          <option value="pinned-recipes">This approved recipe</option>
          <option value="granted-sources">Any method within the granted source region and channels</option>
        </select></label>
        <label className="research-check"><input type="checkbox" checked={allowReview} onChange={(event) => setAllowReview(event.target.checked)} /> Allow the assistant to approve or exclude result revisions</label>
        {allowReview && <p>Decisions are labelled Reviewed by agent. The assistant records its reason and coverage; your later decision keeps the earlier history.</p>}
        {delegated && <>
          <p>Client identity is declared as {client}; Loci does not authenticate the model behind the connection.</p>
          {!delegationValid && <p role="alert">Shared research actions require access to any method in the granted sources, all response disclosures, and run permission for analysis or corrections. Review access requires analysis context disclosure.</p>}
        </>}
      </section>

      <section className="research-agent-card" aria-label="Interactive assistant grants">
        <h3>Images and display</h3>
        <label className="research-check"><input type="checkbox" checked={allowImage} onChange={(event) => setAllowImage(event.target.checked)} /> Allow source images for vision analysis</label>
        <label className="research-check"><input type="checkbox" checked={allowDisplay} onChange={(event) => setAllowDisplay(event.target.checked)} /> Allow reversible channel display changes</label>
        <label className="research-check"><input type="checkbox" checked={allowHandoff} onChange={(event) => setAllowHandoff(event.target.checked)} /> Allow local vision handoff export</label>
        {imageScope && <>
          <p>Image reads stay inside the approved region. Display changes apply to the selected channels across this source. The analysis channel ({selection.c + 1}) remains in the source scope. Channel numbers here start at 1; saved requests use zero-based indices.</p>
          {sourceMode === "study" ? <p>All acquisition channels of the listed sources are included. Each image response can display up to 16 channels.</p> : <div className="research-agent-channels">{Array.from({ length: Math.min(channelCount, 256) }, (_, channel) => <label className="research-check" key={channel}>
            <input aria-label={`Grant display channel ${channel + 1}`} type="checkbox" checked={displayChannels.includes(channel)}
              disabled={!displayChannels.includes(channel) && displayChannels.length >= 16}
              onChange={(event) => setDisplayChannels((old) => event.target.checked ? [...old, channel] : old.filter((item) => item !== channel))} /> Channel {channel + 1}
          </label>)}</div>}
          {channelCount > 256 && <p>For channel indices above 256, create an explicit access request with the CLI.</p>}
          {!displayChannels.length && <p role="alert">Select at least one display channel.</p>}
        </>}
        {allowHandoff && <label>Exact handoff directory names<input aria-label="Exact vision handoff names" value={handoffNameText}
          onChange={(event) => setHandoffNameText(event.target.value)} placeholder="candidate-01.loci-vision" /></label>}
        {(allowImage || allowHandoff) && !disclosures.includes("previews") && <p role="alert">Image access requires previews disclosure.</p>}
        {(allowDisplay || allowHandoff) && !contextDisclosed && <p role="alert">Display and handoff access require geometry, provenance and analysis context disclosures.</p>}
        {allowDisplay && <p>Open Agent → Follow assistant display to see changes in this window. Display changes preserve source pixels and numerical analysis.</p>}
        {allowHandoff && <p>Handoffs are provisional image/context files. They do not require or confer result review. Names must end in .loci-vision.</p>}
      </section>

      <section className="research-agent-card" aria-label="Shared 3D workspace grants">
        <h3>Shared 3D workspace</h3>
        <p>These permissions are separate from source-image access and start off.</p>
        <label className="research-check"><input type="checkbox" checked={allowVolumeRead} onChange={(event) => {
          setAllowVolumeRead(event.target.checked);
          if (!event.target.checked) { setAllowVolumeWrite(false); setAllowVolumeImage(false); setVolumeFields([]); }
        }} /> Allow shared 3D scene inspection</label>
        <label className="research-check"><input type="checkbox" checked={allowVolumeWrite} disabled={!allowVolumeRead} onChange={(event) => {
          setAllowVolumeWrite(event.target.checked); if (!event.target.checked) setVolumeFields([]);
        }} /> Allow changes to selected 3D view settings</label>
        <label className="research-check"><input type="checkbox" checked={allowVolumeImage} disabled={!allowVolumeRead}
          onChange={(event) => setAllowVolumeImage(event.target.checked)} /> Allow images from the live 3D workspace</label>
        {allowVolumeRead && <>
          <p>The shared view includes the complete source volume, even when clipping or focus hides part of it. Its source grant must cover full native XY and Z, the displayed time point, and every displayed channel.</p>
          <p>{sourceMode === "study" ? "All acquisition channels in the listed study sources are granted." : `Currently granted channels: ${volumeChannels.map((channel) => sourceChannelLabel(source, channel)).join(", ")}. The shared view must use only these channels.`}</p>
          {!volumeAvailable && <p role="alert">Choose a scalar source with at least two Z planes for shared 3D access.</p>}
          {!volumeWholeScope && <p role="alert">Select the full native XY and Z volume, or explicitly choose all current study sources under Source access.</p>}
          {!contextDisclosed && <p role="alert">Shared 3D access requires geometry, provenance and analysis context disclosures.</p>}
        </>}
        {allowVolumeWrite && <>
          <p>Choose the settings the assistant may change. Changes appear in the same workspace; source pixels and measurements stay unchanged.</p>
          <div className="research-agent-channels" role="group" aria-label="Permitted 3D view settings">
            {VOLUME_FIELDS.map((field) => <label key={field.id} className="research-check"><input type="checkbox" checked={volumeFields.includes(field.id)}
              onChange={(event) => setVolumeFields((current) => event.target.checked ? [...current, field.id] : current.filter((item) => item !== field.id))} />{field.label}</label>)}
          </div>
          {!volumeFields.length && <p role="alert">Select at least one 3D view setting to allow changes.</p>}
        </>}
        {allowVolumeImage && <>
          <p>Images come from the actual live GUI panes and include the current scene record. Loci must have an available 3D workspace open.</p>
          {!disclosures.includes("previews") && <p role="alert">Live 3D images also require previews disclosure.</p>}
        </>}
      </section>

      <section className="research-agent-card" aria-label="Experimental recipe grants">
        <h3>Experimental analysis</h3>
        {!transmitted && <label className="research-check"><input type="checkbox" checked={experiment} onChange={(event) => setExperiment(event.target.checked)} /> Allow bounded recipe exploration</label>}
        {experiment && <>
          <p>Allow a numeric range for either setting below. Leave both fields blank to keep that setting fixed. Each range must contain the displayed recipe value; all other recipe fields and the source region stay fixed.</p>
          <div className="research-grid">
            <label>Threshold minimum<input aria-label="Threshold minimum" type="number" step="any" value={thresholdRange[0]} onChange={(event) => setThresholdRange([event.target.value, thresholdRange[1]])} /></label>
            <label>Threshold maximum<input aria-label="Threshold maximum" type="number" step="any" value={thresholdRange[1]} onChange={(event) => setThresholdRange([thresholdRange[0], event.target.value])} /></label>
            <label>Minimum size lower bound<input aria-label="Minimum size lower bound" type="number" step="any" min="0" value={sizeRange[0]} onChange={(event) => setSizeRange([event.target.value, sizeRange[1]])} /></label>
            <label>Minimum size upper bound<input aria-label="Minimum size upper bound" type="number" step="any" min="0" value={sizeRange[1]} onChange={(event) => setSizeRange([sizeRange[0], event.target.value])} /></label>
          </div>
          <p>Threshold uses processed intensity units. Minimum size uses calibrated area or volume when available; otherwise pixels or voxels. Check the recipe guide before choosing a range.</p>
          {(!rangesValid || !Object.keys(parameters).length) && <p role="alert">Enter at least one valid range containing its current recipe value.</p>}
          {(!contextDisclosed || !(allowPreview || allowRun)) && <p role="alert">Exploration requires geometry, provenance and analysis context, plus preview or run access.</p>}
        </>}
      </section>

      <section className="research-agent-card" aria-label="Agent disclosure grants">
        <h3>Response disclosures</h3>
        <p>Only selected categories appear in tool responses. All start off.</p>
        {DISCLOSURES.map((item) => <label className="research-agent-disclosure" key={item.id}>
          <span><input aria-label={`Disclose ${item.id}`} type="checkbox" checked={disclosures.includes(item.id)} onChange={(event) => setDisclosures((old) => event.target.checked ? [...old, item.id] : old.filter((value) => value !== item.id))} /> <strong>{item.title}</strong></span>
          <small>{item.detail}</small>
        </label>)}
        <p className="research-derived-notice">
          Loci does not send data to a cloud service. If you connect the generated local MCP
          configuration to a cloud-hosted agent, that client may transmit every category you
          disclose. Confirm the client, account, and data authorization separately.
        </p>
      </section>

      {allowExport && <section className="research-agent-card" aria-label="Agent export grant">
        <h3>Reviewed-result export</h3>
        {delegated && <label>Export names<select aria-label="Agent export scope" value={exportMode} onChange={(event) => setExportMode(event.target.value as typeof exportMode)}>
          <option value="listed">Only the listed names</option><option value="directory">Any new name inside the chosen folder</option>
        </select></label>}
        {exportMode === "listed" && <>
        <label>Exact export directory names
          <input aria-label="Exact export names" value={exportNameText} onChange={(event) => setExportNameText(event.target.value)} placeholder="experiment-01-reviewed" />
        </label>
        <p>Use comma-separated, unique single-component names. After this form, a native dialog chooses one existing export root. The agent can only create these names and cannot overwrite them.</p>
        </>}
        {exportMode === "directory" && <p>Choose one existing export folder in the next dialog. Every export uses a new name; existing files are preserved.</p>}
        {!hasExportDisclosures && <p role="alert">Full research export requires geometry, source names, previews, measurements, and provenance disclosures.</p>}
      </section>}

      {resourceLimits}
      </details>
      {!permissionsValid && !advanced && <p role="alert">Open Customize permissions to check the selected limits and permissions.</p>}
      </>}
      <button className="research-primary" aria-label={tableOnly ? "Grant selected access to saved Cells table" : `Grant selected access to ${source.name}`}
        disabled={!canCreate} onClick={() => void create()}>
        Grant selected access
      </button>
      {!api.createAgentAccess && <p role="alert">This desktop build does not provide the native policy-bundle creator.</p>}
      <details className="research-agent-access-help"><summary>Where access is saved</summary><p>Choose a new folder for the access bundle. You can revoke access in the Agent workspace.
        {!tableOnly && allowExport && <> Exports require review of the exact result revision. {allowReview ? "This grant permits agent review." : "Review stays with the researcher."}</>}</p></details>
      </GrantSettings>}

      {!tableOnly && imageTools?.(false)}
      </>}
    </div>
  );
}
