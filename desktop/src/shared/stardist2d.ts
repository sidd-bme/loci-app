import type { ResearchResult, ResearchSelection, ResearchSource } from "./research-contracts";

export const STARDIST2D_ARCHIVE = "python_2D_versatile_fluo.zip";
export const STARDIST2D_ARCHIVE_BYTES = 5_320_433;
export const STARDIST2D_ARCHIVE_SHA256 =
  "4ad678d0758eed6e55625f1b5ae30771e59adb79f1239e09b9772eac8846c3dd";
export const STARDIST2D_DEFAULT_PROB_THRESH = 0.479071463157368;
export const STARDIST2D_DEFAULT_NMS_THRESH = 0.3;
export const STARDIST2D_DEFAULT_ID = "stardist-2d-versatile-fluo";
export const STARDIST2D_MODELS = {
  [STARDIST2D_DEFAULT_ID]: {
    version: "2D_versatile_fluo · stardist-models v0.1",
    archive: STARDIST2D_ARCHIVE,
    sizeBytes: STARDIST2D_ARCHIVE_BYTES,
    sha256: STARDIST2D_ARCHIVE_SHA256,
    weightsSha256: "42202bd269c8106782316f1a2c75afb3f5ffa65e525c2e155ee0ced3a95da349",
    prob_thresh: STARDIST2D_DEFAULT_PROB_THRESH,
    nms_thresh: STARDIST2D_DEFAULT_NMS_THRESH,
  },
  "stardist-2d-paper-dsb2018": {
    version: "2D_paper_dsb2018 · stardist-models v0.1",
    archive: "python_2D_paper_dsb2018.zip",
    sizeBytes: 5_231_396,
    sha256: "4c11cf68512341d9e8ce3d1278c64ceb8ac400582739f85fcab079a2e82840d2",
    weightsSha256: "784816ab04540be9d5069bea3de1183e1843c1a4a91abbec0b373e31f037fd39",
    prob_thresh: 0.4178193636640508,
    nms_thresh: 0.5,
  },
} as const;
export type StarDist2DId = keyof typeof STARDIST2D_MODELS;

export function isStarDist2DId(value: unknown): value is StarDist2DId {
  return typeof value === "string" && Object.hasOwn(STARDIST2D_MODELS, value);
}

export function starDist2DIdentity(modelId: StarDist2DId) {
  if (!isStarDist2DId(modelId)) throw new Error("Invalid StarDist 2D model.");
  const model = STARDIST2D_MODELS[modelId];
  return {
    model_id: modelId,
    model_version: model.version,
    archive_name: model.archive,
    archive_size_bytes: model.sizeBytes,
    archive_sha256: model.sha256,
    default_prob_thresh: model.prob_thresh,
    default_nms_thresh: model.nms_thresh,
  };
}

export const STARDIST2D_MIN_EDGE = 32;
export const STARDIST2D_MAX_EDGE = 4096;
export const STARDIST2D_MAX_PIXELS = 4_194_304;
export const STARDIST2D_PILOT_EDGE = 256;

export interface StarDist2DStatus extends Partial<ReturnType<typeof starDist2DIdentity>> {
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
  model_id?: StarDist2DId;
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
    model_id: StarDist2DId;
    model_version: string;
    archive_sha256: string;
    weights_sha256: string;
    output_sha256: string;
    parameters: {
      prob_thresh: number;
      nms_thresh: number;
      percentile_window: [number, number];
      n_tiles: [number, number];
    };
  };
}

export function checkedStarDist2DWorkerStatus(
  value: unknown,
  modelId: StarDist2DId = STARDIST2D_DEFAULT_ID,
): StarDist2DStatus {
  if (!value || typeof value !== "object" || !Object.hasOwn(value, "model_id")) {
    throw new Error("Missing StarDist 2D setup identity.");
  }
  return checkedStarDist2DStatus(value, modelId);
}

export function checkedStarDist2DStatus(
  value: unknown,
  modelId: StarDist2DId = STARDIST2D_DEFAULT_ID,
): StarDist2DStatus {
  const item = value as (Partial<StarDist2DStatus> & Record<string, unknown>) | null;
  const identity = starDist2DIdentity(modelId);
  // Legacy renderer statuses contain only readiness flags. Worker responses must carry pins.
  const needsIdentity = modelId !== STARDIST2D_DEFAULT_ID ||
    (item && Object.keys(identity).some(key => Object.hasOwn(item, key)));
  if (
    !item ||
    (needsIdentity && Object.entries(identity).some(([key, expected]) =>
      !Object.hasOwn(item, key) || item[key] !== expected)) ||
    typeof item.platform_supported !== "boolean" ||
    typeof item.runtime_ready !== "boolean" ||
    typeof item.model_ready !== "boolean" ||
    (item.runtime_shared !== undefined && typeof item.runtime_shared !== "boolean") ||
    item.ready !== (item.runtime_ready && item.model_ready)
  ) {
    throw new Error("Invalid StarDist 2D setup status.");
  }
  return {
    ...(modelId === STARDIST2D_DEFAULT_ID ? {} : identity),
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
  options?: { model_id?: StarDist2DId; prob_thresh?: number; nms_thresh?: number; pilot?: boolean },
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
  const modelId = options?.model_id === undefined ? STARDIST2D_DEFAULT_ID : options.model_id;
  if (!isStarDist2DId(modelId)) return "Choose a supported StarDist 2D model.";
  const model = STARDIST2D_MODELS[modelId];
  const prob = options?.prob_thresh ?? model.prob_thresh;
  const nms = options?.nms_thresh ?? model.nms_thresh;
  if (!validStarDist2DThreshold(prob) || !validStarDist2DThreshold(nms)) {
    return "Probability and NMS thresholds must be finite values strictly between 0 and 1.";
  }
  return {
    ...(options?.model_id === undefined ? {} : { model_id: modelId }),
    source_id: source.id,
    source_sha256: source.sha256,
    series: source.metadata.selected_series!,
    selection: s,
    prob_thresh: prob,
    nms_thresh: nms,
  };
}

function matchesReceipt(
  receipt: StarDist2DPreviewResult["stardist2d"] | undefined,
  request: StarDist2DRequest,
): boolean {
  const modelId = request.model_id === undefined ? STARDIST2D_DEFAULT_ID : request.model_id;
  if (!isStarDist2DId(modelId)) return false;
  const model = STARDIST2D_MODELS[modelId];
  return receipt?.model_id === modelId &&
    receipt.model_version === model.version &&
    receipt.archive_sha256 === model.sha256 &&
    receipt.weights_sha256 === model.weightsSha256 &&
    receipt.parameters?.prob_thresh === request.prob_thresh &&
    receipt.parameters.nms_thresh === request.nms_thresh &&
    typeof receipt.output_sha256 === "string" && /^[a-f0-9]{64}$/.test(receipt.output_sha256);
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
    !matchesReceipt(receipt, request)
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
    !matchesReceipt(result.stardist2d, request) ||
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
  const hasModel = Object.hasOwn(value, "model_id");
  if (
    (hasModel && !isStarDist2DId(value.model_id)) ||
    Object.keys(value).sort().join(",") !==
      (hasModel ? "model_id," : "") + "nms_thresh,prob_thresh,selection,series,source_id,source_sha256" ||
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
