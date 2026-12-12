import type { SpotiflowInstallPlan as SharedRuntimePlan, SpotiflowInstallProgress as SharedRuntimeProgress } from "./spotiflow";
import type { ResearchResult, ResearchSelection, ResearchSource } from "./research-contracts";

export const CARE_PLANARIA_ID = "care-planaria-3d";
export const CARE_PLANARIA_OPERATION = "care_planaria_restore";
export const CARE_PLANARIA_ARCHIVE = "model-planaria.zip";
export const CARE_PLANARIA_SHA256 = "429e400ad7da95c34a1c1d636d29a18094e400f3ab5321bbb07e5a04fd488b41";
export const CARE_PLANARIA_DEMO = {
  id: CARE_PLANARIA_ARCHIVE,
  url: "https://csbdeep.bioimagecomputing.com/model-planaria.zip",
  sizeBytes: 3_707_769,
  sha256: CARE_PLANARIA_SHA256,
} as const;
export const CARE_PLANARIA_JOB_PREFIX = "care-planaria-run:";
const axesLimit = "Select 8–128 voxels on each axis in multiples of 8, up to 221,184 voxels total.";

// These are the same bounded runtime plan/progress payloads used by the shared CPU installer.
export interface CareRuntimeInstaller {
  stardistInstallPlan(): Promise<SharedRuntimePlan>;
  installStarDistRuntime(): Promise<unknown>;
  stardistInstallProgress(): Promise<SharedRuntimeProgress | null>;
  cancelStarDistInstall(): Promise<boolean>;
}
export type CareLayerField = "image" | "scale" | "raw";

export interface CarePlanariaStatus {
  model_id: typeof CARE_PLANARIA_ID;
  platform_supported: boolean;
  runtime_ready: boolean;
  model_ready: boolean;
  ready: boolean;
}
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const keys = (value: Record<string, unknown>, expected: string) =>
  Object.keys(value).sort().join(",") === expected;
const index = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= 2 ** 31 - 1;
const sha = (value: unknown) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const id = (value: unknown) => typeof value === "string" && /^[a-f0-9]{32}$/.test(value);

export function checkedCarePlanariaStatus(value: unknown): CarePlanariaStatus {
  if (!record(value) || !keys(value, "model_id,model_ready,platform_supported,ready,runtime_ready") ||
      value.model_id !== CARE_PLANARIA_ID || typeof value.platform_supported !== "boolean" ||
      typeof value.runtime_ready !== "boolean" || typeof value.model_ready !== "boolean" ||
      (!value.platform_supported && value.runtime_ready) ||
      value.ready !== (value.platform_supported && value.model_ready && value.runtime_ready))
    throw new Error("Invalid CARE setup status.");
  return value as unknown as CarePlanariaStatus;
}

export interface CarePlanariaTarget {
  source_id: string;
  source_sha256: string;
  series: number;
  selection: ResearchSelection & { z_stop: number };
}
export interface CarePlanariaRequest extends CarePlanariaTarget { planaria_nuclear_confirmed: true }
const selectionKeys = ["c", "height", "level", "t", "width", "x", "y", "z", "z_stop"] as const;
const nativeSelection = (value: unknown): value is CarePlanariaTarget["selection"] =>
  record(value) && keys(value, selectionKeys.join(",")) && Object.values(value).every(index) && value.level === 0;
function blockFits(s: CarePlanariaTarget["selection"]) {
  const depth = s.z_stop - s.z;
  return [depth, s.height, s.width].every(n => n >= 8 && n <= 128 && n % 8 === 0) &&
    depth * s.width * s.height <= 221_184;
}

export function assertCarePlanariaRequest(value: unknown): asserts value is CarePlanariaRequest {
  if (!record(value) || !keys(value, "planaria_nuclear_confirmed,selection,series,source_id,source_sha256") ||
      value.planaria_nuclear_confirmed !== true || !id(value.source_id) || !sha(value.source_sha256) ||
      !index(value.series) || !nativeSelection(value.selection) || !blockFits(value.selection))
    throw new Error("Choose and confirm a bounded native Planaria nuclear fluorescence volume.");
}

export function carePlanariaSourceIssue(source: ResearchSource, s: ResearchSelection): string | null {
  const m = source.metadata, level = m.levels?.[0], d = level?.dimensions;
  if (source.source_kind !== "native" || source.locator_state || source.derivation != null ||
      !id(source.id) || !sha(source.sha256) || !index(m.selected_series) || level?.index !== 0 || !d ||
      ![d.x, d.y, d.z, d.c, d.t].every(n => index(n) && n > 0) ||
      !m.axes || !["Z", "Y", "X"].every(axis => m.axes!.includes(axis)) ||
      m.axes.includes("S") || d.s !== 1 || m.sample_semantics !== "none" || m.palette)
    return "Open an original scalar Z stack of low-light Planaria nuclear fluorescence.";
  if (s.level !== 0 || !index(s.t) || s.t >= d.t || !index(s.c) || s.c >= d.c ||
      !["uint16", ">u2", "<u2", "=u2", "u2"].includes(m.channel_dtypes?.[s.c] ?? ""))
    return "Choose a native level-0 uint16 channel and time point.";
  const cal = level.calibration;
  if (cal !== null && (!cal || cal.axes !== "ZYX" || cal.spacing?.length !== 3 ||
      !cal.spacing.every(n => Number.isFinite(n) && n > 0) ||
      !["pixel", "um", "µm", "μm", "micrometer", "micrometers", "nm", "mm", "m"].includes(cal.unit)))
    return "Choose a source with complete ZYX voxel spacing or an explicitly uncalibrated native grid.";
  if (Math.min(d.x, d.y, d.z) < 8) return "CARE needs at least eight native voxels along X, Y and Z.";
  return null;
}

export function carePlanariaTarget(source: ResearchSource, s: ResearchSelection): CarePlanariaTarget | string {
  const issue = carePlanariaSourceIssue(source, s);
  if (issue) return issue;
  const m = source.metadata, d = m.levels![0].dimensions!;
  if (!index(s.z_stop)) return "Select the first and last Z planes for this region.";
  const selection = {level: s.level, t: s.t, c: s.c, x: s.x, y: s.y, z: s.z,
    width: s.width, height: s.height, z_stop: s.z_stop};
  if (!Object.values(selection).every(index) || s.width <= 0 || s.height <= 0 || s.z_stop <= s.z ||
      s.x + s.width > d.x || s.y + s.height > d.y || s.z_stop > d.z)
    return "Select an XY region and Z range inside the source stack.";
  if (!blockFits(selection)) return axesLimit;
  return { source_id: source.id, source_sha256: source.sha256, series: m.selected_series!, selection };
}

const modelUnit = "dimensionless normalized model intensity";
const expectedLayers = {
  image: { role: "predicted Laplace location", unit: modelUnit, measured: false },
  scale: { role: "predicted Laplace scale", unit: modelUnit, measured: false },
  raw: { role: "original detector values", unit: "as supplied detector values", measured: true },
} as const;

export interface CarePlanariaResult extends ResearchResult {
  kind: "care-planaria-restoration-3d";
  care_planaria: {
    schema: "loci.care-planaria-region/v1"; model_id: typeof CARE_PLANARIA_ID;
    model_archive_sha256: typeof CARE_PLANARIA_SHA256; series: number;
    sample: { axes: "ZYX"; shape_zyx: number[]; crop_zyx_half_open: number[][]; resampled: false };
    measured: { voxels_sha256: string };
    restoration: { location_zyx_sha256: string; scale_zyx_sha256: string; valid_for_measured_intensity: false };
    layers: typeof expectedLayers;
  };
}
const sameNumbers = (value: unknown, expected: number[]) =>
  Array.isArray(value) && value.length === expected.length && expected.every((n, i) => value[i] === n);

export function checkedCarePlanariaResult(value: unknown, target: CarePlanariaTarget): CarePlanariaResult {
  const s = target.selection, shape = [s.z_stop - s.z, s.height, s.width];
  const result = record(value) ? value : {};
  const receipt = record(result.care_planaria) ? result.care_planaria : {};
  const sample = record(receipt.sample) ? receipt.sample : {};
  const bounds = sample.crop_zyx_half_open;
  const arrays = record(result.arrays) ? result.arrays : {};
  const layers = record(receipt.layers) ? receipt.layers : {};
  const measured = receipt.measured, restored = receipt.restoration;
  const stored = result.selection;
  if (result.kind !== "care-planaria-restoration-3d" || result.schema !== "loci.research-result/v1" ||
      !id(result.id) || !sha(result.revision_hash) || result.object_count !== 0 ||
      result.source_id !== target.source_id || result.source_sha256 !== target.source_sha256 ||
      !record(stored) || !selectionKeys.every(k => stored[k] === s[k]) ||
      receipt.schema !== "loci.care-planaria-region/v1" || receipt.model_id !== CARE_PLANARIA_ID ||
      receipt.model_archive_sha256 !== CARE_PLANARIA_SHA256 || receipt.series !== target.series ||
      sample.axes !== "ZYX" || sample.resampled !== false || !sameNumbers(sample.shape_zyx, shape) ||
      !Array.isArray(bounds) || bounds.length !== 3 || !sameNumbers(bounds[0], [s.z, s.z_stop]) ||
      !sameNumbers(bounds[1], [s.y, s.y + s.height]) || !sameNumbers(bounds[2], [s.x, s.x + s.width]) ||
      !record(measured) || !sha(measured.voxels_sha256) || !record(restored) ||
      !sha(restored.location_zyx_sha256) || !sha(restored.scale_zyx_sha256) || restored.valid_for_measured_intensity !== false ||
      !keys(arrays, "image,raw,scale") || !keys(layers, "image,raw,scale") ||
      !Object.entries(expectedLayers).every(([field, expected]) => {
        const array = arrays[field], layer = layers[field];
        return record(array) && array.dtype === (field === "raw" ? "uint16" : "float32") &&
          sameNumbers(array.shape, shape) && sha(array.sha256) && record(layer) &&
          layer.role === expected.role && layer.unit === expected.unit && layer.measured === expected.measured;
      })) throw new Error("The saved CARE restoration does not match the selected source volume.");
  return value as CarePlanariaResult;
}

export interface CarePlanariaPreview {
  raw: string;
  restored: string;
  nativeZ: number;
}

export function checkedCarePlanariaPreview(value: unknown, target: CarePlanariaTarget, key: string): CarePlanariaPreview | null {
  if (!record(value) || !record(value.job) || value.job.operation !== "care_planaria_preview" ||
      value.job.request_key !== key || value.job.owner != null || !id(value.job.id) ||
      !Array.isArray(value.job.result_ids) || value.job.result_ids.length ||
      !record(value.job.request) || value.job.request.source_id !== target.source_id)
    throw new Error("Invalid CARE preview job.");
  const submitted = value.job.request.task_request;
  assertCarePlanariaRequest(submitted);
  const sameTarget = (s: unknown) => nativeSelection(s) && selectionKeys.every(k => s[k] === target.selection[k]);
  if (submitted.source_id !== target.source_id || submitted.source_sha256 !== target.source_sha256 ||
      submitted.series !== target.series || !sameTarget(submitted.selection))
    throw new Error("The CARE preview job belongs to another source region.");
  if (value.job.state === "cancelled" && value.job.cancel_requested === true && value.planes === undefined) return null;
  const receipt = value.care_planaria, planes = value.planes;
  const nativeZ = target.selection.z + Math.floor((target.selection.z_stop - target.selection.z) / 2);
  if (value.job.state !== "succeeded" || value.adopted !== false || !sameTarget(value.selection) ||
      value.native_z_index !== nativeZ || value.source_id !== target.source_id || value.series !== target.series ||
      value.source_sha256 !== target.source_sha256 || !record(receipt) || receipt.model_id !== CARE_PLANARIA_ID ||
      receipt.model_archive_sha256 !== CARE_PLANARIA_SHA256 || !record(planes) ||
      !record(planes.raw) || !record(planes.image))
    throw new Error("The CARE preview did not match this model and source region.");
  const png = (v: unknown): v is string => typeof v === "string" && v.startsWith("data:image/png;base64,") && v.length <= 180_000;
  if (!png(planes.raw.png) || !png(planes.image.png)) throw new Error("Invalid CARE preview images.");
  return {raw: planes.raw.png, restored: planes.image.png, nativeZ};
}

/** A null result denotes confirmed job cancellation before any output was published. */
export function checkedCarePlanariaRun(value: unknown, target: CarePlanariaTarget, requestKey?: string): CarePlanariaResult | null {
  const reply = record(value) ? value : {};
  if (reply.job !== undefined || requestKey !== undefined) {
    const job = reply.job;
    if (!record(job) || !id(job.id) || job.operation !== CARE_PLANARIA_OPERATION || !Array.isArray(job.result_ids) ||
        job.owner != null || !record(job.request) || job.request.source_id !== target.source_id ||
        (requestKey !== undefined && job.request_key !== requestKey))
      throw new Error("Invalid CARE job response.");
    const submitted = job.request.task_request;
    assertCarePlanariaRequest(submitted);
    if (submitted.source_id !== target.source_id || submitted.source_sha256 !== target.source_sha256 ||
        submitted.series !== target.series || !selectionKeys.every(k => submitted.selection[k] === target.selection[k]))
      throw new Error("The CARE job belongs to another source region.");
    if (job.state === "cancelled" && job.cancel_requested === true && job.result_ids.length === 0 &&
        reply.result === undefined && reply.results === undefined &&
        (reply.measurements === undefined || (Array.isArray(reply.measurements) && reply.measurements.length === 0))) return null;
    if (job.state !== "succeeded" || job.result_ids.length !== 1 || !record(reply.result) ||
        job.result_ids[0] !== reply.result.id) throw new Error("The CARE job did not confirm a saved restoration.");
  }
  if (!Array.isArray(reply.measurements) || reply.measurements.length !== 0)
    throw new Error("Unexpected measurements in the CARE restoration response.");
  return checkedCarePlanariaResult(reply.result, target);
}
