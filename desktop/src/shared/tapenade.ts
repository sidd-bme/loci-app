import type {
  ManagedRuntimeInstallPlan,
  ManagedRuntimeInstallProgress,
} from "./managed-runtime-install";
import type { ResearchResult, ResearchSelection, ResearchSource } from "./research-contracts";

export const TAPENADE_MODEL_ID = "stardist-tapenade-3d";
export const TAPENADE_ARCHIVE = "stardist_tapenade_model.zip";
export const TAPENADE_ARCHIVE_BYTES = 12_628_555;
export const TAPENADE_ARCHIVE_SHA256 =
  "c1b109a685254396838640b0f1dc48a8f5fda9a5a053ff17b23dac8703888ac8";
export const TAPENADE_ARCHIVE_URL =
  "https://zenodo.org/records/14748083/files/stardist_tapenade_model.zip?download=1";
export const TAPENADE_ARCHIVE_ARTIFACT = {
  id: TAPENADE_MODEL_ID,
  sizeBytes: TAPENADE_ARCHIVE_BYTES,
  sha256: TAPENADE_ARCHIVE_SHA256,
  url: TAPENADE_ARCHIVE_URL,
} as const;
export type StarDistInstallPlan = ManagedRuntimeInstallPlan;
export type StarDistInstallProgress = ManagedRuntimeInstallProgress;
export interface TapenadeStatus { platform_supported: boolean; runtime_ready: boolean; model_ready: boolean; ready: boolean }
export interface TapenadeRequest {
  source_id: string; source_sha256: string; series: number; selection: ResearchSelection & { z_stop: number };
}
export function checkedTapenadeStatus(value: unknown): TapenadeStatus {
  const item = value as (Partial<TapenadeStatus> & { model_id?: unknown }) | null;
  if (!item || (item.model_id !== undefined && item.model_id !== TAPENADE_MODEL_ID) ||
      typeof item.platform_supported !== "boolean" || typeof item.runtime_ready !== "boolean" || typeof item.model_ready !== "boolean" ||
      item.ready !== (item.runtime_ready && item.model_ready)) throw new Error("Invalid Tapenade setup status.");
  return { platform_supported: item.platform_supported, runtime_ready: item.runtime_ready, model_ready: item.model_ready, ready: item.ready };
}

export function tapenadeTarget(source: ResearchSource, selection: ResearchSelection): string | TapenadeRequest {
  const d = source.metadata.dimensions;
  if (!d || source.source_kind !== "native" || source.locator_state || source.derivation != null || !Number.isSafeInteger(source.metadata.selected_series) ||
      source.metadata.sample_semantics !== "none" || !source.metadata.axes?.includes("Z") || source.metadata.axes.includes("S") || (d.s ?? 1) !== 1 || source.metadata.palette)
    return "Choose a linked native scalar nuclear fluorescence stack.";
  const s = { ...selection, z: selection.z_stop === undefined ? 0 : selection.z, z_stop: selection.z_stop ?? d.z };
  const depth = s.z_stop - s.z;
  if (selection.level !== 0 || ![s.t, s.c, s.z, s.z_stop, s.x, s.y, depth, s.width, s.height].every(Number.isSafeInteger) ||
      s.t < 0 || s.t >= d.t || s.c < 0 || s.c >= d.c || s.z < 0 || s.z_stop > d.z ||
      s.x < 0 || s.y < 0 || s.x + s.width > d.x || s.y + s.height > d.y)
    return "Choose a valid native level-0 region, channel and time point.";
  if (depth < 16 || depth > 64 || s.width < 32 || s.height < 32 || s.width > 512 || s.height > 512 || depth * s.width * s.height > 6_500_000)
    return "Select 16–64 Z planes and 32–512 pixels per XY axis, up to 6,500,000 native voxels.";
  if (!["uint8", "uint16", "float32"].includes(source.metadata.channel_dtypes?.[s.c] ?? ""))
    return "Choose a uint8, uint16 or float32 scalar channel.";
  const cal = source.metadata.physical_calibration;
  const factor = ({ "µm": 1, "μm": 1, um: 1, nm: .001, mm: 1000, m: 1_000_000 } as Record<string, number>)[cal?.unit?.trim() ?? ""];
  if (!factor || cal?.axes !== "ZYX" || cal.spacing?.length !== 3 ||
      !cal.spacing.every(v => Number.isFinite(v) && Math.abs(v * factor - .7) <= 1e-6))
    return "Choose a stack with recorded 0.7 µm spacing on Z, Y and X.";
  return { source_id: source.id, source_sha256: source.sha256, series: source.metadata.selected_series!, selection: s };
}
export function checkedTapenadeResult(result: ResearchResult | undefined, request: TapenadeRequest) {
  const s = request.selection, stored = result?.selection, shape = result?.arrays?.labels?.shape;
  if (!result || !stored || result.kind !== "tapenade-nuclei-3d" || result.schema !== "loci.research-result/v1" || result.source_id !== request.source_id ||
      result.source_sha256 !== request.source_sha256 || !/^[a-f0-9]{32}$/.test(result.id) ||
      !/^[a-f0-9]{64}$/.test(result.revision_hash) || !Number.isSafeInteger(result.object_count) || result.object_count < 0 ||
      (Object.keys(s) as (keyof ResearchSelection)[]).some(key => s[key] !== stored[key]) ||
      shape?.length !== 3 || shape[0] !== s.z_stop - s.z || shape[1] !== s.height || shape[2] !== s.width)
    throw new Error("The saved instance labels did not match the requested source volume.");
  return result;
}

export function assertTapenadeRequest(value: Record<string, unknown>) {
  const s = value.selection as Record<string, unknown> | undefined;
  if (Object.keys(value).sort().join(",") !== "selection,series,source_id,source_sha256" ||
      typeof value.source_id !== "string" || !/^[a-f0-9]{32}$/.test(value.source_id) ||
      typeof value.source_sha256 !== "string" || !/^[a-f0-9]{64}$/.test(value.source_sha256) ||
      !Number.isSafeInteger(value.series) || Number(value.series) < 0 || !s || typeof s !== "object" ||
      Object.keys(s).sort().join(",") !== "c,height,level,t,width,x,y,z,z_stop" ||
      !Object.values(s).every(v => Number.isSafeInteger(v) && Number(v) >= 0) || s.level !== 0)
    throw new Error("Choose an exact native volume for Tapenade.");
}
