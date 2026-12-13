import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import type {
  ResearchBatchTask,
  ResearchJob,
  ResearchSource,
} from "../shared/research-contracts";
import { researchBatchAction, researchBatchFields, researchBatchIdForJob } from "../shared/research-batch-fields";

export { researchBatchIdForJob };

const HEX_32 = /^[a-f0-9]{32}$/u;
const SHA_256 = /^[a-f0-9]{64}$/u;
const OPERATIONS = new Set<ResearchBatchTask["operation"]>([
  "run_recipe",
  "classical_run",
  "cellpose_run",
  "workflow_run",
]);

export const MAX_RESEARCH_BATCH_TASKS = 10_000;
export const MAX_RESEARCH_BATCH_BYTES = 32 * 1024 * 1024;

function record(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label} must be an object.`);
  }
  return value as Record<string, unknown>;
}

function exactKeys(value: Record<string, unknown>, keys: string[], label: string): void {
  if (Object.keys(value).sort().join(",") !== [...keys].sort().join(",")) {
    throw new Error(`${label} contains unsupported fields.`);
  }
}

export function requireResearchBatchId(value: unknown): string {
  if (typeof value !== "string" || !HEX_32.test(value)) {
    throw new Error("Choose a valid durable batch.");
  }
  return value;
}

export function requireResearchJobId(value: unknown): string {
  if (typeof value !== "string" || !HEX_32.test(value)) {
    throw new Error("Choose a valid durable batch job.");
  }
  return value;
}

export function createResearchBatchId(): string {
  return randomUUID().replaceAll("-", "");
}

export function createResearchBatchKey(
  batchIdValue: unknown,
  phase: "initial" | "resume" | "retry",
  positionOrPriorJobId: number | string,
): string {
  const batchId = requireResearchBatchId(batchIdValue);
  // Repeating a submission after a lost acknowledgement must resolve to the
  // same durable key. A subsequent failure has its own, new job ID.
  if (phase !== "initial") return `loci-batch:${batchId}:${phase}:${requireResearchJobId(positionOrPriorJobId)}`;
  if (typeof positionOrPriorJobId !== "number" || !Number.isSafeInteger(positionOrPriorJobId) ||
      positionOrPriorJobId < 0 || positionOrPriorJobId >= MAX_RESEARCH_BATCH_TASKS) {
    throw new Error("The durable batch item position is invalid.");
  }
  return `loci-batch:${batchId}:initial:${String(positionOrPriorJobId).padStart(5, "0")}`;
}

export function researchJobsForBatch(
  jobs: readonly ResearchJob[],
  batchIdValue: unknown,
): ResearchJob[] {
  const batchId = requireResearchBatchId(batchIdValue);
  return jobs.filter((job) => researchBatchIdForJob(job) === batchId);
}

export function validateResearchBatchTasks(
  value: unknown,
  sources: readonly ResearchSource[],
): ResearchBatchTask[] {
  let serialized: string;
  try {
    serialized = JSON.stringify(value);
  } catch {
    throw new Error("The durable batch request is not serializable.");
  }
  if (!serialized || Buffer.byteLength(serialized, "utf8") > MAX_RESEARCH_BATCH_BYTES) {
    throw new Error("The durable batch request exceeds its safe size limit.");
  }
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_RESEARCH_BATCH_TASKS) {
    throw new Error("Choose between 1 and 10,000 sources for a durable batch.");
  }
  const available = new Map(sources.map((source) => [source.id, source] as const));
  const seen = new Set<string>();
  const checked = value.map((candidate, index) => {
    const task = record(candidate, `Batch task ${index + 1}`);
    exactKeys(task, ["operation", "source", "request"], `Batch task ${index + 1}`);
    if (typeof task.operation !== "string" ||
        !OPERATIONS.has(task.operation as ResearchBatchTask["operation"])) {
      throw new Error("A durable study batch supports saved workflows, generic recipes, Loci Adaptive Watershed, or Cellpose runs.");
    }
    const source = record(task.source, `Batch task ${index + 1} source binding`);
    exactKeys(source, ["id", "sha256"], `Batch task ${index + 1} source binding`);
    if (typeof source.id !== "string" || !HEX_32.test(source.id) ||
        typeof source.sha256 !== "string" || !SHA_256.test(source.sha256)) {
      throw new Error("Every durable batch item needs an exact source ID and SHA-256.");
    }
    if (seen.has(source.id)) {
      throw new Error("A source can appear only once in a durable batch.");
    }
    seen.add(source.id);
    const current = available.get(source.id);
    if (!current || current.sha256 !== source.sha256) {
      throw new Error("A durable batch source no longer matches the current study snapshot.");
    }
    const request = record(task.request, `Batch task ${index + 1} request`);
    if (request.source_id !== source.id) {
      throw new Error("The durable task request disagrees with its source binding.");
    }
    return structuredClone({
      operation: task.operation,
      source: { id: source.id, sha256: source.sha256 },
      request,
    }) as ResearchBatchTask;
  });
  if (checked.some(task => "channel_roles" in task.request)) {
    const intents = checked.map(task => {
      if (task.operation !== "workflow_run" || !task.request.channel_roles)
        throw new Error("Every field in a mapped batch requires explicit workflow channel assignments.");
      const roles = record(task.request.channel_roles, "Workflow channel roles");
      const reference = typeof roles.reference_source_id === "string" && available.get(roles.reference_source_id);
      if (!reference || roles.reference_source_sha256 !== reference.sha256)
        throw new Error("The mapping reference source changed or is unavailable. Check the fields and plan a new batch.");
      const selection = record(task.request.selection, "Workflow selection");
      // A plane can arrive over Electron IPC with an explicit undefined end.
      // The JSON worker protocol omits it. Preserve every supplied numeric bound.
      if (selection.z_stop === undefined) delete selection.z_stop;
      return {
        workflow: [task.request.workflow_id, task.request.workflow_revision, task.request.definition_sha256],
        reference: [roles.reference_source_id, roles.reference_source_sha256],
        segmentation: record(roles.segmentation, "Segmentation assignment").reference,
        measurement: record(roles.measurement, "Measurement assignment").reference,
        scope: { ...selection, c: undefined },
      };
    });
    if (!intents.every(intent => isDeepStrictEqual(intent, intents[0])))
      throw new Error("A mapped batch requires one workflow revision, reference, role intent and XYZT scope.");
  }
  return checked;
}

function storedTask(
  job: ResearchJob,
  sources: ReadonlyMap<string, ResearchSource>,
): ResearchBatchTask {
  if (job.owner || !SHA_256.test(job.request_hash))
    throw new Error("The job does not have a valid local batch binding.");
  const operation = job.operation as ResearchBatchTask["operation"];
  if (!OPERATIONS.has(operation)) {
    throw new Error("The durable batch contains an unsupported operation.");
  }
  const normalized = record(job.request, "Stored durable batch request");
  const sourceId = normalized.source_id;
  const request = job.operation === "run_recipe"
    ? normalized
    : record(normalized.task_request, "Stored durable task request");
  const source = typeof sourceId === "string" && sources.get(sourceId);
  if (!source || request.source_id !== source.id || !SHA_256.test(source.sha256)) {
    throw new Error("The durable batch source cannot be rebound to the current study.");
  }
  if (job.operation === "workflow_run" && request.source_sha256 !== source.sha256) {
    throw new Error("The workflow source changed. Check the fields and plan a new batch.");
  }
  if (job.operation === "workflow_run" && normalized.workflow_context !== undefined &&
      !isDeepStrictEqual(record(normalized.workflow_context, "Stored workflow context").channel_roles, request.channel_roles))
    throw new Error("The stored workflow channel assignments disagree. Check the fields and plan a new batch.");
  return { operation, source: { id: source.id, sha256: source.sha256 }, request };
}

export function originalResearchBatchTasks(
  jobs: readonly ResearchJob[],
  sources: readonly ResearchSource[],
): ResearchBatchTask[] {
  const available = new Map(sources.map(source => [source.id, source]));
  const tasks = jobs.map(job => storedTask(job, available));
  // Recheck the common reference, scope and role intent across the entire
  // recovery set. Other batch families keep their per-request validation.
  if (tasks.some(task => "channel_roles" in task.request))
    return validateResearchBatchTasks(tasks, sources);
  return tasks.map(task => validateResearchBatchTasks([task], [available.get(task.source.id)!])[0]);
}

export function originalResearchBatchTask(job: ResearchJob, sources: readonly ResearchSource[]): ResearchBatchTask {
  return originalResearchBatchTasks([job], sources)[0];
}

export function assertMappedBatchPreflight(task: ResearchBatchTask, value: unknown, prior?: ResearchJob): void {
  if (!("channel_roles" in task.request)) return;
  const resolved = record(value, "Mapped workflow preflight");
  const workflow = record(resolved.workflow, "Preflight workflow");
  const recipe = record(resolved.recipe, "Preflight recipe");
  const roles = record(task.request.channel_roles, "Workflow channel roles");
  const measurement = record(record(roles.measurement, "Measurement assignment").assigned, "Assigned channel");
  const binding = {
    workflow_id: workflow.id, workflow_revision: workflow.revision, definition_sha256: workflow.definition_sha256,
    source_id: resolved.source_id, source_sha256: resolved.source_sha256,
    selection: resolved.selection, channel_roles: resolved.channel_roles,
  };
  // Mirror the engine's persisted workflow_context, including the resolved
  // recipe. The saved workflow alone does not pin a field's executed channels.
  const context = { ...binding, definition: resolved.definition, recipe_sha256: resolved.recipe_sha256 };
  if (resolved.source_sha256 !== task.source.sha256 ||
      !isDeepStrictEqual(binding, task.request) ||
      !isDeepStrictEqual(recipe.measurement_channels, [measurement.index]) ||
      typeof resolved.recipe_sha256 !== "string" || !SHA_256.test(resolved.recipe_sha256) ||
      (prior && !isDeepStrictEqual(context, prior.request.workflow_context))) {
    throw new Error("The mapped workflow or its inputs changed. Check the fields and plan a new batch.");
  }
}

export function researchBatchRetryCandidates(
  jobs: readonly ResearchJob[],
  batchIdValue: unknown,
  phase: "resume" | "retry",
): ResearchJob[] {
  return researchBatchFields(jobs, requireResearchBatchId(batchIdValue))
    .map(field => field.job)
    .filter(job => job.state !== "queued" && researchBatchAction(job) === phase);
}
