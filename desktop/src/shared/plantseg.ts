import type { ResearchResult, ResearchSelection, ResearchSource } from "./research-contracts";

export const PLANTSEG_ID = "plantseg-ovules-ds1x";
export const PLANTSEG_FILE = "unet3d-arabidopsis-ovules-confocal-ds1x.pytorch";
export const PLANTSEG_WEIGHTS = {
  id: PLANTSEG_ID,
  sizeBytes: 16_345_313,
  sha256: "9fd5bdb05f01b6eb284c2aac278570a5563dab5c2356d044a95e4c2df179d308",
  url: `https://zenodo.org/records/7772553/files/${PLANTSEG_FILE}?download=1`,
} as const;

export interface PlantSegStatus {
  model_id: typeof PLANTSEG_ID;
  platform_supported: boolean;
  runtime_ready: boolean;
  model_ready: boolean;
  ready: boolean;
}

export function checkedPlantSegStatus(value: unknown): PlantSegStatus {
  const s = value as Partial<PlantSegStatus> | null;
  if (!s || Object.keys(s).sort().join(",") !== "model_id,model_ready,platform_supported,ready,runtime_ready" ||
      s.model_id !== PLANTSEG_ID || typeof s.platform_supported !== "boolean" ||
      typeof s.model_ready !== "boolean" || typeof s.runtime_ready !== "boolean" ||
      s.ready !== (s.platform_supported && s.model_ready && s.runtime_ready)) {
    throw new Error("Invalid PlantSeg setup status.");
  }
  return s as PlantSegStatus;
}

export interface PlantSegRequest {
  source_id: string;
  source_sha256: string;
  series: number;
  selection: ResearchSelection & { z_stop: number };
}

export function assertPlantSegRequest(value: unknown): asserts value is PlantSegRequest {
  const r = value as Partial<PlantSegRequest> | null;
  const s = r?.selection;
  if (!r || Object.keys(r).sort().join(",") !== "selection,series,source_id,source_sha256" ||
      typeof r.source_id !== "string" || !/^[a-f0-9]{32}$/.test(r.source_id) ||
      typeof r.source_sha256 !== "string" || !/^[a-f0-9]{64}$/.test(r.source_sha256) ||
      !Number.isSafeInteger(r.series) || r.series! < 0 || !s ||
      Object.keys(s).sort().join(",") !== "c,height,level,t,width,x,y,z,z_stop" ||
      !Object.values(s).every(v => Number.isSafeInteger(v) && v >= 0) || s.level !== 0 ||
      s.width <= 0 || s.height <= 0 || s.z_stop <= s.z || s.width > 224 || s.height > 224 || s.z_stop - s.z > 64) {
    throw new Error("Choose an exact native PlantSeg volume.");
  }
}

export function plantSegSource(source: ResearchSource, selection: ResearchSelection) {
  const m = source.metadata, d = m.dimensions;
  if (!d || source.source_kind !== "native" || source.locator_state || source.derivation != null ||
      !Number.isSafeInteger(m.selected_series) || m.selected_series! < 0 ||
      !m.axes?.includes("Z") || m.axes.includes("S") || (d.s ?? 1) !== 1 || m.sample_semantics !== "none" || m.palette ||
      ![d.x,d.y,d.z,d.c,d.t].every(n => Number.isSafeInteger(n) && n > 0)) {
    return "Open an original scalar confocal Z stack with recorded voxel spacing.";
  }
  if (selection.level !== 0 || !Number.isSafeInteger(selection.t) || selection.t < 0 || selection.t >= d.t ||
      !Number.isSafeInteger(selection.c) || selection.c < 0 || selection.c >= d.c ||
      !["uint8","uint16","float32"].includes(m.channel_dtypes?.[selection.c] ?? "")) {
    return "Choose a level-0 uint8, uint16 or float32 signal channel and time point.";
  }
  const cal = m.physical_calibration;
  const unit = ({ um: 1, "µm": 1, "μm": 1, nm: 0.001, mm: 1000, m: 1e6 } as Record<string, number>)[cal?.unit?.trim() ?? ""];
  const spacing = cal?.spacing?.map(v => v * unit);
  if (cal?.axes !== "ZYX" || spacing?.length !== 3 || !spacing.every(Number.isFinite) ||
      Math.abs(spacing[0] - 0.235) > 1e-9) return spacingIssue;
  const xy = [0.075, 0.15].find(v => Math.abs(v - spacing[1]) <= 1e-9 && Math.abs(v - spacing[2]) <= 1e-9);
  if (!xy) return spacingIssue;
  const factor = xy === 0.15 ? 2 : 1;
  if (d.z < 32 || d.y * factor < 128 || d.x * factor < 128) return "The source is too small for the PlantSeg model grid.";
  return { d, xy, factor };
}
const spacingIssue = "PlantSeg requires recorded ZYX spacing of 0.235 × 0.075 × 0.075 or 0.235 × 0.15 × 0.15 µm.";

export function centralPlantSegCrop(source: ResearchSource, selection: ResearchSelection) {
  const grid = plantSegSource(source, selection);
  if (typeof grid === "string") return null;
  const { d, factor } = grid;
  const width = Math.min(192 / factor, d.x);
  const height = Math.min(192 / factor, d.y);
  const depth = Math.min(48, d.z);
  const z = Math.floor((d.z - depth) / 2);
  return {
    ...selection, x: Math.floor((d.x - width) / 2), y: Math.floor((d.y - height) / 2),
    width, height, z, z_stop: z + depth,
  };
}

export function plantSegTarget(source: ResearchSource, selection: ResearchSelection) {
  const grid = plantSegSource(source, selection);
  if (typeof grid === "string") return grid;
  const { d, factor } = grid;
  const s = { ...selection, z: selection.z_stop === undefined ? 0 : selection.z, z_stop: selection.z_stop ?? d.z };
  if (![s.x,s.y,s.width,s.height,s.z,s.z_stop].every(Number.isSafeInteger) ||
      s.x < 0 || s.y < 0 || s.z < 0 || s.width <= 0 || s.height <= 0 || s.z_stop <= s.z ||
      s.x+s.width > d.x || s.y+s.height > d.y || s.z_stop > d.z) return "Choose a region inside the original stack.";
  const sizeWithContext = (start: number, end: number, limit: number) => Math.min(limit, end + 8) - Math.max(0, start - 8);
  const context = [
    sizeWithContext(s.z, s.z_stop, d.z), sizeWithContext(s.y, s.y + s.height, d.y), sizeWithContext(s.x, s.x + s.width, d.x),
  ];
  const model = [context[0], context[1] * factor, context[2] * factor];
  if (model[0] < 32 || model[0] > 64 || model.slice(1).some(v => v < 128 || v > 224)) {
    return "Choose a smaller or larger region so its context spans 32–64 Z and 128–224 Y and X voxels on the model grid.";
  }
  return { request: { source_id: source.id, source_sha256: source.sha256, series: source.metadata.selected_series!, selection: s }, context, model, xy: grid.xy };
}

export function checkedPlantSegRun(value: unknown, request: PlantSegRequest): ResearchResult | null {
  const reply = value as {
    result?: ResearchResult;
    results?: unknown;
    job?: { operation?: string; state?: string; cancel_requested?: boolean; result_ids?: unknown };
  } | null;
  const job = reply?.job;
  if (job?.state === "cancelled") {
    if (job.operation === "plantseg_segment" && job.cancel_requested === true &&
        Array.isArray(job.result_ids) && job.result_ids.length === 0 &&
        reply?.result === undefined && reply?.results === undefined) return null;
    throw new Error("The cancelled PlantSeg job reported an inconsistent result.");
  }
  return checkedPlantSegResult(reply?.result, request);
}

export function checkedPlantSegResult(result: ResearchResult | undefined, request: PlantSegRequest): ResearchResult {
  const s = request.selection;
  const p = result?.plantseg;
  const labels = result?.arrays?.labels;
  if (!result || result.kind !== "plantseg-cells-3d" || result.schema !== "loci.research-result/v1" ||
      !/^[a-f0-9]{32}$/.test(result.id) || !/^[a-f0-9]{64}$/.test(result.revision_hash) ||
      result.source_id !== request.source_id || result.source_sha256 !== request.source_sha256 ||
      !Number.isSafeInteger(result.object_count) || result.object_count < 0 ||
      !result.selection || (Object.keys(s) as (keyof ResearchSelection)[]).some(k => result.selection?.[k] !== s[k]) ||
      labels?.shape?.join(",") !== [s.z_stop-s.z,s.height,s.width].join(",") || labels.dtype !== "uint32" ||
      p?.model_id !== PLANTSEG_ID || p.series !== request.series || p.weights_sha256 !== PLANTSEG_WEIGHTS.sha256 || p.measurements_scope !== "analysis-crop-only" ||
      !Number.isSafeInteger(p.crop_boundary_object_count) || p.crop_boundary_object_count < 0 || p.crop_boundary_object_count > result.object_count) {
    throw new Error("The saved PlantSeg labels do not match the requested source volume.");
  }
  return result;
}
