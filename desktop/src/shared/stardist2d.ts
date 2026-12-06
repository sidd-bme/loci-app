import type { ResearchResult, ResearchSelection, ResearchSource } from "./research-contracts";

export const STARDIST2D_ARCHIVE = "python_2D_versatile_fluo.zip";
export const STARDIST2D_ARCHIVE_BYTES = 5_320_433;
export const STARDIST2D_ARCHIVE_SHA256 =
  "4ad678d0758eed6e55625f1b5ae30771e59adb79f1239e09b9772eac8846c3dd";
export const STARDIST2D_DEFAULT_PROB_THRESH = 0.479071463157368;
export const STARDIST2D_DEFAULT_NMS_THRESH = 0.3;
export const STARDIST2D_MIN_EDGE = 32;
export const STARDIST2D_MAX_EDGE = 4096;
export const STARDIST2D_MAX_PIXELS = 4_194_304;
export const STARDIST2D_PILOT_EDGE = 256;

export interface StarDist2DStatus {
  platform_supported: boolean;
  runtime_ready: boolean;
  runtime_shared: boolean;
  model_ready: boolean;
  ready: boolean;
}

export interface StarDist2DSelection {
  t: number;
  c: number;
  z: number;
  level: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface StarDist2DRequest {
  source_id: string;
  source_sha256: string;
  series: number;
  selection: StarDist2DSelection;
  prob_thresh: number;
  nms_thresh: number;
}

export interface StarDist2DPreviewResult {
  source_id: string;
  source_sha256: string;
  series: number;
  preview_overlay: string;
  object_count: number;
  foreground_pixels: number;
  selection: StarDist2DSelection;
  stardist2d: {
    model_id: string;
    model_version: string;
    output_sha256: string;
    parameters: {
      prob_thresh: number;
      nms_thresh: number;
      percentile_window: [number, number];
      n_tiles: [number, number];
    };
  };
}

export function checkedStarDist2DStatus(value: unknown): StarDist2DStatus {
  const item = value as Partial<StarDist2DStatus> | null;
  if (
    !item ||
    typeof item.platform_supported !== "boolean" ||
    typeof item.runtime_ready !== "boolean" ||
    typeof item.model_ready !== "boolean" ||
    (item.runtime_shared !== undefined && typeof item.runtime_shared !== "boolean") ||
    item.ready !== (item.runtime_ready && item.model_ready)
  ) {
    throw new Error("Invalid StarDist 2D setup status.");
  }
  return {
    platform_supported: item.platform_supported,
    runtime_ready: item.runtime_ready,
    runtime_shared: Boolean(item.runtime_shared),
    model_ready: item.model_ready,
    ready: item.ready,
  };
}

export function validStarDist2DThreshold(value: number): boolean {
  return typeof value === "number" && Number.isFinite(value) && value > 0 && value < 1;
}

export function boundedPilotSelection(selection: StarDist2DSelection): StarDist2DSelection {
  const width = Math.min(selection.width, STARDIST2D_PILOT_EDGE);
  const height = Math.min(selection.height, STARDIST2D_PILOT_EDGE);
  const x = selection.x + Math.floor((selection.width - width) / 2);
  const y = selection.y + Math.floor((selection.height - height) / 2);
  return { ...selection, x, y, width, height };
}

export function stardist2DTarget(
  source: ResearchSource,
  selection: ResearchSelection,
  options?: { prob_thresh?: number; nms_thresh?: number; pilot?: boolean },
): string | StarDist2DRequest {
  const d = source.metadata.dimensions;
  if (
    !d ||
    source.source_kind !== "native" ||
    source.locator_state ||
    source.derivation != null ||
    !Number.isSafeInteger(source.metadata.selected_series) ||
    source.metadata.sample_semantics !== "none" ||
    source.metadata.axes?.includes("S") ||
    (d.s ?? 1) !== 1 ||
    source.metadata.palette
  ) {
    return "Choose a linked native scalar 2D nuclear fluorescence image.";
  }
  if (selection.z_stop !== undefined) {
    return "Select a single 2D Z plane rather than a 3D Z slab.";
  }
  const base: StarDist2DSelection = {
    t: selection.t,
    c: selection.c,
    z: selection.z,
    level: selection.level,
    x: selection.x,
    y: selection.y,
    width: selection.width,
    height: selection.height,
  };
  const s = options?.pilot ? boundedPilotSelection(base) : base;
  if (
    s.level !== 0 ||
    ![s.t, s.c, s.z, s.x, s.y, s.width, s.height].every(Number.isSafeInteger) ||
    s.t < 0 ||
    s.t >= d.t ||
    s.c < 0 ||
    s.c >= d.c ||
    s.z < 0 ||
    s.z >= d.z ||
    s.x < 0 ||
    s.y < 0 ||
    s.x + s.width > d.x ||
    s.y + s.height > d.y
  ) {
    return "Choose a valid native level-0 2D region, channel, Z plane and time point.";
  }
  if (
    s.width < STARDIST2D_MIN_EDGE ||
    s.height < STARDIST2D_MIN_EDGE ||
    s.width > STARDIST2D_MAX_EDGE ||
    s.height > STARDIST2D_MAX_EDGE ||
    s.width * s.height > STARDIST2D_MAX_PIXELS
  ) {
    return "Select a 2D region of 32–4,096 pixels per axis, up to 4,194,304 native pixels.";
  }
  if (!["uint8", "uint16", "float32"].includes(source.metadata.channel_dtypes?.[s.c] ?? "")) {
    return "Choose a uint8, uint16 or float32 scalar channel.";
  }
  const prob = options?.prob_thresh ?? STARDIST2D_DEFAULT_PROB_THRESH;
  const nms = options?.nms_thresh ?? STARDIST2D_DEFAULT_NMS_THRESH;
  if (!validStarDist2DThreshold(prob) || !validStarDist2DThreshold(nms)) {
    return "Probability and NMS thresholds must be finite values strictly between 0 and 1.";
  }
  return {
    source_id: source.id,
    source_sha256: source.sha256,
    series: source.metadata.selected_series!,
    selection: s,
    prob_thresh: prob,
    nms_thresh: nms,
  };
}

export function checkedStarDist2DPreview(
  value: unknown,
  request: StarDist2DRequest,
): StarDist2DPreviewResult {
  const item = value as Partial<StarDist2DPreviewResult> | null;
  const s = request.selection;
  const stored = item?.selection;
  const receipt = item?.stardist2d;
  if (
    !item ||
    item.source_id !== request.source_id ||
    item.source_sha256 !== request.source_sha256 ||
    item.series !== request.series ||
    typeof item.preview_overlay !== "string" ||
    !item.preview_overlay.startsWith("data:image/png;base64,") ||
    !Number.isSafeInteger(item.object_count) ||
    Number(item.object_count) < 0 ||
    !Number.isSafeInteger(item.foreground_pixels) ||
    Number(item.foreground_pixels) < 0 ||
    !stored ||
    (Object.keys(s) as (keyof StarDist2DSelection)[]).some((key) => s[key] !== stored[key]) ||
    !receipt ||
    receipt.model_id !== "stardist-2d-versatile-fluo" ||
    receipt.parameters?.prob_thresh !== request.prob_thresh ||
    receipt.parameters.nms_thresh !== request.nms_thresh ||
    !/^[a-f0-9]{64}$/.test(receipt.output_sha256)
  ) {
    throw new Error("The StarDist 2D preview did not match the requested native plane.");
  }
  return item as StarDist2DPreviewResult;
}

export function checkedStarDist2DResult(
  result: ResearchResult | undefined,
  request: StarDist2DRequest,
): ResearchResult {
  const s = request.selection;
  const stored = result?.selection;
  const shape = result?.arrays?.labels?.shape;
  if (
    !result ||
    !stored ||
    result.kind !== "stardist-nuclei-2d" ||
    result.schema !== "loci.research-result/v1" ||
    result.source_id !== request.source_id ||
    result.source_sha256 !== request.source_sha256 ||
    !/^[a-f0-9]{32}$/.test(result.id) ||
    !/^[a-f0-9]{64}$/.test(result.revision_hash) ||
    !Number.isSafeInteger(result.object_count) ||
    result.object_count < 0 ||
    (Object.keys(s) as (keyof StarDist2DSelection)[]).some((key) => s[key] !== stored[key]) ||
    shape?.length !== 2 ||
    shape[0] !== s.height ||
    shape[1] !== s.width
  ) {
    throw new Error("The saved StarDist 2D labels did not match the requested source plane.");
  }
  return result;
}

export function assertStarDist2DRequest(value: Record<string, unknown>): void {
  const s = value.selection as Record<string, unknown> | undefined;
  if (
    Object.keys(value).sort().join(",") !==
      "nms_thresh,prob_thresh,selection,series,source_id,source_sha256" ||
    typeof value.source_id !== "string" ||
    !/^[a-f0-9]{32}$/.test(value.source_id) ||
    typeof value.source_sha256 !== "string" ||
    !/^[a-f0-9]{64}$/.test(value.source_sha256) ||
    !Number.isSafeInteger(value.series) ||
    Number(value.series) < 0 ||
    !validStarDist2DThreshold(value.prob_thresh as number) ||
    !validStarDist2DThreshold(value.nms_thresh as number) ||
    !s ||
    typeof s !== "object" ||
    Object.keys(s).sort().join(",") !== "c,height,level,t,width,x,y,z" ||
    !Object.values(s).every((v) => Number.isSafeInteger(v) && Number(v) >= 0) ||
    s.level !== 0
  ) {
    throw new Error("Choose an exact native 2D plane and valid thresholds for StarDist 2D.");
  }
}
