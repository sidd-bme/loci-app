import { CELLPOSE_SAM_SHA256, CELLPOSE_SAM_SIZE_BYTES } from "../../shared/model-registry";
import type { ResearchDesktopApi, ResearchResult, ResearchSelection, ResearchSource } from "../../shared/research-contracts";
import type { ComputeProfile } from "../ResearchCompute";
import { sanitizeRendererError } from "../ContextHelp";

export type Page = "Examples" | "Train" | "Runs" | "Compare" | "My models";
export const pages: readonly Page[] = ["Examples", "Train", "Runs", "Compare", "My models"];
export type Partition = "train" | "validation" | "test";
export type Reference = "teacher" | "reviewed";
export type Architecture = "compact" | "large" | "cpsam_neck";
export const modelNames: Record<Architecture, string> = {
  compact: "Compact", large: "Large", cpsam_neck: "Cellpose-SAM adaptation",
};
// A form choice only. Never pass this value as a model ID to the worker.
export const ORIGINAL = "cellpose-sam-original";
export const originalProfile = {
  profile: "cellpose-sam", bytes: CELLPOSE_SAM_SIZE_BYTES, sha256: CELLPOSE_SAM_SHA256,
  fixed: "encoder.patch_embed+encoder.pos_embed+encoder.blocks[0:24]",
  trainable: "encoder.neck+instance-head", use: "private-research",
} as const;
export type Pretrained = typeof originalProfile;
export function knownOriginal(v: unknown): v is Pretrained {
  if (typeof v !== "object" || !v || Array.isArray(v)) return false;
  const keys = Object.keys(originalProfile) as (keyof Pretrained)[];
  return Object.keys(v).length === keys.length &&
    keys.every(k => Object.hasOwn(v, k) && (v as Partial<Pretrained>)[k] === originalProfile[k]);
}
// A round-trip across IPC changes object identity and may change key order.
export function sameSettings(a: Config, b: Config, adjustable: object = {}): boolean {
  if (!a || !b || Object.keys(a).length !== Object.keys(b).length) return false;
  const transfer = a.architecture === "cpsam_neck";
  if (transfer ? !knownOriginal(a.pretrained) || !knownOriginal(b.pretrained) ||
      a.patch_size !== 256 || b.patch_size !== 256 : Object.hasOwn(a, "pretrained") || Object.hasOwn(b, "pretrained"))
    return false;
  return (Object.keys(a) as (keyof Config)[]).every(k => Object.hasOwn(b, k) &&
    (k === "pretrained" || Object.hasOwn(adjustable, k) || a[k] === b[k]));
}
export type Baseline = "dark" | "bright" | "brightfield_dark" | "brightfield_bright" | "parent" | "unadapted";
export const baselines: Record<Baseline, string> = {
  brightfield_dark: "Brightfield (dark interior)",
  brightfield_bright: "Brightfield (bright interior)",
  dark: "Otsu (dark objects)",
  bright: "Otsu (bright objects)",
  parent: "Parent model",
  unadapted: "Original readout",
};
export type Rights = { private_training: boolean; remote_training: boolean; export_weights: boolean; basis: string };
export type Config = {
  architecture: Architecture; pretrained?: Pretrained; device: "cpu" | "cuda"; diameter_px: number; min_area_px: number;
  foreground_threshold?: number; epochs: number; patience: number; learning_rate: number; patch_size: number; patches_per_field: number;
  batch_size: number; seed: number; augment: boolean; downsample: number; working_bytes: number;
};
export type Binding = {
  id: string; revision_hash: string; source_id: string; source_sha256: string; review_sha256: string | null;
  mapping: { mode: "channel" | "rgb_intensity"; channel?: number }; selection: ResearchSelection;
  objects: number; border_objects: number; width: number; height: number; minutes: number | null;
  geometry: { unit?: string; axes?: string };
  saturation: { minimum: number; maximum: number; samples: number } | null;
};
export type Detail = { token: string; width: number; height: number; side: number };
export type FieldCheck = { detail?: Detail; field: Binding; human_reviewed: boolean; image: string; raw: string };
export type Field = {
  result_id: string; revision_hash: string; review_sha256: string | null;
  group: string; split: Partition; reference: Reference; coverage: "complete" | "negative"; minutes: number | null;
};
export type Chosen = { binding: Binding; field: Field; reviewed: boolean };
export type Counts = Record<Partition, number>;
export type Dataset = {
  id: string; name: string; digest: string; counts: Counts; rights: Rights; created_at: string;
  warnings: string[]; exploratory: boolean;
};
export type Frozen = {
  bindings: Record<string, Binding>;
  split: { rows: (Pick<Field, "group" | "reference" | "split" | "coverage"> & { id: string })[] };
  digest: string; name: string;
};
export type Card = {
  name: string; config: Config; weights_sha256: string; epoch: number; plan_sha256: string; runtime_sha256: string;
  split_sha256: string; parent_sha256: string | null; exploratory: boolean; teacher_fields: number;
  train_fields: number; validation_fields: number; rights: Rights;
};
export type Model = { id: string; run_id: string; card: Card; created_at: string; origin: "import" | "study" | "worker";
  review_id: string | null; review_sha256: string | null; package_sha256?: string };
export type PackageChoice = { card: Card; token: string; sha256: string; bytes: number };
export type RunRow = { id: string; dataset_id: string; architecture: Architecture; created_at: string; target: string | null };
export type Library = { datasets: Dataset[]; models: Model[]; runs: RunRow[]; defaults: Config; local_training: boolean;
  local_inference: boolean; pretrained?: Pretrained };
export type Spec = { dataset_id: string; dataset_sha256: string; config: Config; target: string | null; base_model_id: string | null };
export type Plan = {
  spec: Spec; authorization_sha256: string; base_sha256: string | null; split_sha256: string; counts: Counts;
  exploratory: boolean; warnings: string[]; rights: Rights;
  target: null | { alias: string; scheduler: string; resources: ComputeProfile["resources"]; profile_sha256: string };
  estimate: { peak_estimate_bytes: number; transfer_upper_bytes: number; disk_upper_bytes: number;
    target_disk_upper_bytes: number; parameters: number; samples_per_epoch: number; steps_per_epoch: number; max_steps: number };
};
export type Epoch = { epoch: number; train_loss: number; validation_loss: number | null };
export type Progress = {
  epoch: number; epochs: number; stage: string; examples: number; total: number; last: Epoch | null;
  checkpoint_epoch: number; best_epoch: number | null; batch_seconds: number | null;
  elapsed_seconds: number; loss: number | null; peak_rss_bytes: number | null; peak_cuda_bytes: number | null;
};
export type RemoteStatus = {
  state: string; attempt: number; job_id: string | null; checked_at: string; has_checkpoint: boolean;
  checkpoint_epoch?: number | null; cancel_requested?: boolean; archived_from?: "preparing" | "unknown";
  request_sha256: string; error: string | null; progress: Progress | null; bytes: number;
};
export type Run = {
  id: string; plan: Plan; curve: Epoch[]; progress: Progress | null; remote: RemoteStatus | null; checkpoint_epoch: number | null;
  error: string | null; job: { id: string; progress: number; state: string; cancel_requested: boolean; launch_stage?: string } | null;
  receipt: null | { result: { curve: Epoch[]; model: { bytes: number; sha256: string; epoch: number };
    selection: string; steps: number; stopped: string; runtime: { accelerator: string | null; torch: string; platform: string; device: string } } };
};
export type Score = { reference_count: number; prediction_count: number; count_delta: number; splits: number;
  merges: number; f1_50: number | null; f1_75: number | null; object_jaccard_50: number | null;
  object_jaccard_75: number | null; foreground_iou: number | null };
export type ScoredField = { id: string; group: string; split: Partition; reference: Reference; minutes: number | null;
  metrics: Score; baseline: Score };
export type ReviewItem = { id: string; digest: string; created_at: string; baseline: Baseline; scope: string };
type Picked = { id: string; rank: number; reasons: string[]; priority: number | null };
export type Comparison = {
  id: string; digest: string; run_id: string; request: { scope: string; baseline: Baseline; weights_sha256: string; decoder?: Decoder };
  priorities: { suggested: Picked[]; random: Picked[]; eligible_count: number; seed: number };
  fields: ScoredField[];
};
export type Overlay = { detail?: Detail; id: string; image: string; reference: string; candidate: string; baseline: string; inspection_sha256: string };
export type FinalTest = { state: "unavailable" | "locked_elsewhere" | "ready" | "locked" | "complete";
  choice_sha256?: string; fields?: number; groups?: number; baseline?: Baseline; note?: string;
  evaluation?: { rows: ScoredField[]; evaluated_at: string; digest: string } | null };
export type Prediction = { detail?: Detail; preview_sha256: string; objects: number; basis: string; image: string; overlay: string;
  labels_sha256: string; estimated_bytes: number };
export type ResultReply = { result: ResearchResult };
export type Activity = { message: string; key?: string };
export type Desk = {
  api: ResearchDesktopApi; library: Library; profiles: ComputeProfile[]; sources: Map<string, ResearchSource>;
  results: ResearchResult[]; pending: Activity | null;
  run: <T>(label: string, action: () => Promise<T>, onSuccess: (data: T) => void, key?: string) => void;
  error: (text: string) => void; refresh: () => void; navigate: (page: Page) => void;
  openDataset: (id: string) => void; openRun: (id: string) => void; openModel: (id: string) => void;
  openComparison: (runId: string, data?: Comparison) => void;
  onInspect: (id: string) => void; onSetup: () => void; onOriginal?: () => void;
};
export const prettyError = (error: unknown) => sanitizeRendererError(error instanceof Error ? error.message : String(error));
export const isDigest = (v: unknown) => typeof v === "string" && /^[0-9a-f]{64}$/u.test(v);
export const isId = (v: unknown) => typeof v === "string" && /^[0-9a-f]{32}$/u.test(v);
export const id = () => crypto.randomUUID().replaceAll("-", "");
export const jobKey = (action: string) => "training-" + action + ":" + crypto.randomUUID();
export const bytes = (n: number | null | undefined) => {
  if (n == null) return "Unavailable";
  if (!n) return "0 B";
  const exp = Math.min(4, Math.max(0, Math.floor(Math.log(n) / Math.log(1024))));
  return (n / 1024 ** exp).toLocaleString(undefined, { maximumFractionDigits: 1 }) + " " +
    ["B", "KiB", "MiB", "GiB", "TiB"][exp];
};
export const when = (date: string) => new Date(date).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
export const fieldName = (desk: Desk, resultId: string) => {
  const field = desk.results.find(row => row.id === resultId);
  return (field && desk.sources.get(field.source_id)?.name) || "Field " + resultId.slice(0, 8);
};
export const safeImage = (src: string) => {
  if (typeof src !== "string" || !src.startsWith("data:image/png;base64,") || src.length > 8 * 1024 ** 2)
    throw new Error("Preview missing. Check this field again.");
  return src;
};
export async function request<T>(api: ResearchDesktopApi, name: string, body: Record<string, unknown> = {}, key?: string) {
  const reply = await api.execute("training_" + name, body, key ? { request_key: key } : undefined);
  if (reply === null && name.startsWith("package_")) return reply as T;
  if (!reply || typeof reply !== "object" || Array.isArray(reply))
    throw new Error("Incomplete training response. Reopen the saved study.");
  return reply as T;
}
export function validateRun(value: Run, runId: string) {
  if (value?.id !== runId || !isDigest(value.plan?.authorization_sha256) ||
      (value.receipt && !isDigest(value.receipt.result?.model?.sha256)))
    throw new Error("The worker returned a different training run.");
  return value;
}
export async function inspect(api: ResearchDesktopApi, row: ResearchResult, detail = false) {
  const reply = await request<FieldCheck>(api, "field", { result_id: row.id, revision_hash: row.revision_hash,
    ...(detail ? { include_detail: true } : {}) });
  const f = reply.field;
  if (f?.id !== row.id || f.source_id !== row.source_id || f.revision_hash !== row.revision_hash ||
      (row.source_sha256 && f.source_sha256 !== row.source_sha256) ||
      !Number.isSafeInteger(f.objects) || f.objects < 0 || typeof reply.human_reviewed !== "boolean")
    throw new Error("This field changed. Refresh the results before including it.");
  // No review event is bound as explicit null, including when the example is frozen.
  const review = row.review;
  if ((review == null ? f.review_sha256 !== null : !isDigest(f.review_sha256)) ||
      review?.disposition === "excluded" || (review?.revision_hash != null && review.revision_hash !== row.revision_hash) ||
      (review?.result_id != null && review.result_id !== row.id) ||
      reply.human_reviewed !== (review?.actor === "human" && review.disposition === "reviewed"))
    throw new Error("The field review changed. Refresh the results before including it.");
  safeImage(reply.raw); safeImage(reply.image);
  return reply;
}
export function launch(plan: Plan, runId: string) {
  return { spec: plan.spec, run_id: runId, authorization_sha256: plan.authorization_sha256,
    train: true, transfer: !!plan.target, retrieve: !!plan.target };
}

export type Decoder = { foreground_threshold: number; min_area_px: number };
export type Trial = Decoder & { f1_50: number; f1_75: number; mean_absolute_count_error: number;
  mean_count_delta: number; defined_fields: number; objective: number };
export type Calibration = { reference: Reference; field_ids: string[]; groups: number; objective: string; trials: Trial[] };
