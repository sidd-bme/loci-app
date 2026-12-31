import type { ResearchJob, ResearchResult, ResearchSelection, ResearchSource } from "./research-contracts";

export const SPOTIFLOW_3D_RUN = "spotiflow3d_run";
export const STACK_BYTES = 512 * 1024 ** 2;

function release(stem: string, label: string, sizeBytes: number, sha256: string, weightsSha256: string,
  prob_thresh: number, spacing: [number, number, number]) {
  return {
    filename: stem + ".zip", label, version: stem + " 0.6.0 best", sizeBytes, sha256, weightsSha256,
    prob_thresh, spacing,
    url: "https://github.com/weigertlab/spotiflow-models/releases/download/0.6.0/" + stem + ".zip",
  } as const;
}

export const SPOTIFLOW_3D = {
  "spotiflow-synth-3d": release("synth_3d", "Synthetic 3D", 263_107_693,
    "2468125c8c1a8bb6f6364f439d50ff08e24a15e6fa4c0c2cf43b26667393038b",
    "846d1ef438f872d50f160ad6cfb8be5b99f3f837600c52843a1391ca4eae7d4c", .3, [.2, .2, .2]),
  "spotiflow-smfish-3d": release("smfish_3d", "smFISH 3D", 263_106_200,
    "a6c79f767eaddff7e4c85ba370b370ffdb752829ea0a06d7ca71e5556b554775",
    "1fdfd62c89a007094870782c27da163052ed72952a72d29f12e6730514d3ad6d", .4, [.48, .13, .13]),
} as const;

export type Spotiflow3DId = keyof typeof SPOTIFLOW_3D;
export type Spotiflow3DStatus = {
  model_id: Spotiflow3DId; sha256: string; size_bytes: number;
  platform_supported: boolean; model_ready: boolean; runtime_ready: boolean; ready: boolean;
};
export type Spotiflow3DRequest = {
  model_id: Spotiflow3DId; source_id: string; source_sha256: string; series: number;
  selection: ResearchSelection; working_bytes: number;
};
export type Spotiflow3DBinding = { model_id: Spotiflow3DId; archive_sha256: string; binding_sha256: string };

export const isSpotiflow3D = (id: unknown): id is Spotiflow3DId =>
  typeof id === "string" && Object.hasOwn(SPOTIFLOW_3D, id);

export function requireSpotiflow3D(id: unknown) {
  if (!isSpotiflow3D(id)) throw Error("Choose a registered Spotiflow 3D detector.");
  return id;
}

export function checkedSpotiflow3DStatus(id: Spotiflow3DId, value: unknown): Spotiflow3DStatus {
  const model = SPOTIFLOW_3D[requireSpotiflow3D(id)], v = value as Spotiflow3DStatus;
  if (v?.model_id !== id || v.sha256 !== model.sha256 || v.size_bytes !== model.sizeBytes ||
      ![v.platform_supported, v.model_ready, v.runtime_ready].every(x => typeof x === "boolean") ||
      v.ready !== (v.platform_supported && v.model_ready && v.runtime_ready)) {
    throw Error("Could not verify the selected Spotiflow 3D model.");
  }
  return { model_id: id, sha256: model.sha256, size_bytes: model.sizeBytes, platform_supported: v.platform_supported,
    model_ready: v.model_ready, runtime_ready: v.runtime_ready, ready: v.ready };
}

const index = (x: unknown): x is number => typeof x === "number" && Number.isSafeInteger(x) && x >= 0 && x < 2 ** 31;
const identifier = (x: unknown) => typeof x === "string" && /^[a-f0-9]{32}$/u.test(x);
export const isDigest = (x: unknown) => typeof x === "string" && /^[a-f0-9]{64}$/u.test(x);

export function stackSampling(source: ResearchSource) {
  const cal = source.metadata.levels?.find(l => l.index === 0)?.calibration;
  const scale = cal && ({ nm: .001, um: 1, "µm": 1, "μm": 1, mm: 1000, m: 1e6 } as Record<string, number>)[cal.unit];
  if (cal?.axes !== "ZYX" || !scale || !Array.isArray(cal.spacing) || cal.spacing.length !== 3 ||
      !cal.spacing.every(Number.isFinite)) return null;
  const spacing = cal.spacing.map(n => n * scale);
  return spacing.every(n => n > 0 && Number.isFinite(n)) ? spacing : null;
}

export function spotiflow3DSourceIssue(source: ResearchSource, s: ResearchSelection) {
  const m = source.metadata;
  if (source.source_kind !== "native" || source.locator_state || source.derivation || m.palette ||
      !index(m.selected_series) || m.sample_semantics !== "none" || m.axes?.includes("S") ||
      !m.axes?.includes("Z") || !m.dimensions || m.dimensions.z < 2 || (m.dimensions.s ?? 1) !== 1)
    return "Open an original scalar Z stack.";
  if (m.dimensions.x * m.dimensions.y > 4 * 1024 ** 2) return "Choose a native plane with at most 4,194,304 pixels.";
  if (!stackSampling(source)) return "Choose a stack with calibrated Z, Y and X spacing.";
  if (!["uint8", "uint16", "float32", "|u1", "<u2", ">u2", "<f4", ">f4"].includes(m.channel_dtypes?.[s.c] ?? ""))
    return "Choose a uint8, uint16 or float32 channel.";
  return null;
}

export function stackBlockIssue(s: ResearchSelection) {
  if (!s || Object.keys(s).sort().join() !== "c,height,level,t,width,x,y,z,z_stop" ||
      !Object.values(s).every(index) || s.level !== 0) return "Choose a native region and valid Z planes.";
  const depth = s.z_stop! - s.z;
  if (depth < 2 || depth > 128) return "Choose 2–128 Z planes.";
  if (Math.min(s.width, s.height) < 32 || Math.max(s.width, s.height) > 256)
    return "Choose a region with 32–256 pixels on each side.";
  const padded = (n: number) => Math.ceil(n / 32) * 32;
  if (padded(depth) * padded(s.height) * padded(s.width) > 2 ** 21)
    return "Choose fewer planes or a smaller region. Padding exceeds 2,097,152 voxels.";
  return null;
}

export function assertSpotiflow3DRequest(value: unknown): asserts value is Spotiflow3DRequest {
  const r = value as Spotiflow3DRequest;
  if (!r || Object.keys(r).sort().join() !== "model_id,selection,series,source_id,source_sha256,working_bytes" ||
      !isSpotiflow3D(r.model_id) || !index(r.series) || !identifier(r.source_id) ||
      !isDigest(r.source_sha256) || r.working_bytes !== STACK_BYTES) throw Error("Invalid Spotiflow 3D request.");
  const issue = stackBlockIssue(r.selection);
  if (issue) throw Error(issue);
}

export function readSpotiflow3DJob(reply: unknown, r: Spotiflow3DRequest, key: string) {
  const { job, result } = (reply ?? {}) as { job?: ResearchJob; result?: ResearchResult };
  const request = job?.request?.task_request;
  assertSpotiflow3DRequest(r);
  assertSpotiflow3DRequest(request);
  const matches = (s?: ResearchSelection | null) => s && Object.keys(s).length === Object.keys(r.selection).length &&
    Object.entries(r.selection).every(([k, v]) => s[k as keyof ResearchSelection] === v);
  if (!job || !identifier(job.id) || job.owner != null || job.request_key !== key || !Array.isArray(job.result_ids) ||
      job.operation !== SPOTIFLOW_3D_RUN || job.request.source_id !== r.source_id || request.source_id !== r.source_id ||
      request.model_id !== r.model_id || request.series !== r.series || request.source_sha256 !== r.source_sha256 ||
      !matches(request.selection)) throw Error("The task belongs to another detector or stack.");
  if (job.state === "cancelled" && job.cancel_requested === true && !job.result_ids.length && result === undefined) return null;
  const image = result?.arrays?.image, shape = image?.shape;
  const { z, z_stop, height, width } = r.selection;
  if (job.state !== "succeeded" || job.cancel_requested !== false || job.result_ids.length !== 1 ||
      result?.kind !== "puncta-centers-3d" || result.schema !== "loci.research-result/v1" ||
      !identifier(result.id) || job.result_ids[0] !== result.id || !isDigest(result.revision_hash) ||
      result.source_id !== r.source_id || result.source_sha256 !== r.source_sha256 || result.series !== r.series ||
      !matches(result.selection) || !isDigest(image?.sha256) || !Array.isArray(shape) ||
      shape.length !== 3 || [z_stop! - z, height, width].some((n, i) => shape[i] !== n) ||
      !Number.isSafeInteger(result.object_count) || result.object_count < 0 || result.object_count > 4096 ||
      result.spotiflow3d?.model_id !== r.model_id || result.spotiflow3d.archive_sha256 !== SPOTIFLOW_3D[r.model_id].sha256 ||
      !isDigest(result.spotiflow3d.binding_sha256)) throw Error("The saved spots do not match this model and stack.");
  return result;
}
