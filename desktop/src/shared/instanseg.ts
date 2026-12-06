import type { ResearchResult, ResearchSelection, ResearchSource } from "./research-contracts";

export const INSTANSEG_MODEL_ID = "instanseg-fluorescence";
export const INSTANSEG_ARTIFACT_ID = "fluorescence_nuclei_and_cells";
export const INSTANSEG_MODEL_VERSION = "fluorescence_nuclei_and_cells 0.1.1 · model 1827669";
export const INSTANSEG_ARCHIVE = "fluorescence_nuclei_and_cells.zip";
export const INSTANSEG_ARCHIVE_URL =
  "https://github.com/instanseg/instanseg/releases/download/instanseg_models_v0.1.1/" +
  INSTANSEG_ARCHIVE;
export const INSTANSEG_ARCHIVE_BYTES = 19_173_946;
export const INSTANSEG_ARCHIVE_SHA256 =
  "d5289ce1c74bc33e72b60551782210a3842d23c820dee86103c9a4fae5f0526e";
export const INSTANSEG_WEIGHTS_SHA256 =
  "636833d26b5afcc03bde1357b3e669cf015e91dd1edda863aa51c19eee986562";

const MIN_EDGE = 32;
const MAX_EDGE = 1024;
const MAX_CHANNELS = 32;
const MAX_INPUT_ELEMENTS = 8 * MAX_EDGE * MAX_EDGE;
const SCALAR_DTYPES = new Set(["uint8", "uint16", "float32"]);

export interface InstanSegStatus {
  runtime_ready: boolean;
  model_present: boolean;
  model_ready: boolean;
  ready: boolean;
}

export interface InstanSegRequest {
  source_id: string;
  source_sha256: string;
  series: number;
  selection: Omit<ResearchSelection, "level" | "z_stop"> & { level: 0 };
  input_channels: number[];
}

interface InstanSegReceipt {
  model_id: typeof INSTANSEG_MODEL_ID;
  archive_sha256: typeof INSTANSEG_ARCHIVE_SHA256;
  weights_sha256: typeof INSTANSEG_WEIGHTS_SHA256;
  parameters: {
    device: "cpu";
    channel_percentile_windows: [number, number][];
    acquisition_pixel_size_um: [number, number] | null;
    resampled_for_inference: boolean;
    working_shape_yx: [number, number];
  };
}

interface InstanSegResult extends ResearchResult {
  series: number;
  measurement_channels: number[];
  instanseg_layer: "nuclei" | "cells";
  instanseg_pair: { nuclei: string; cells: string };
  instanseg: InstanSegReceipt;
}

export interface InstanSegPair {
  nuclei: InstanSegResult;
  cells: InstanSegResult;
}

export function checkedInstanSegStatus(value: unknown): InstanSegStatus {
  const item = value as (Partial<InstanSegStatus> & Record<string, unknown>) | null;
  if (
    !item ||
    item.model_id !== INSTANSEG_MODEL_ID ||
    item.artifact_id !== INSTANSEG_ARTIFACT_ID ||
    item.model_version !== INSTANSEG_MODEL_VERSION ||
    item.archive_name !== INSTANSEG_ARCHIVE ||
    item.archive_bytes !== INSTANSEG_ARCHIVE_BYTES ||
    item.archive_sha256 !== INSTANSEG_ARCHIVE_SHA256 ||
    item.weights_sha256 !== INSTANSEG_WEIGHTS_SHA256 ||
    typeof item.runtime_ready !== "boolean" ||
    typeof item.model_present !== "boolean" ||
    typeof item.model_ready !== "boolean" ||
    (item.model_ready && !item.model_present) ||
    item.ready !== (item.runtime_ready && item.model_ready)
  ) {
    throw new Error("Invalid InstanSeg setup status.");
  }
  return {
    runtime_ready: item.runtime_ready,
    model_present: item.model_present,
    model_ready: item.model_ready,
    ready: item.ready,
  };
}

export function assertInstanSegRequest(value: unknown): asserts value is InstanSegRequest {
  const request = value as Partial<InstanSegRequest> | null;
  const plane = request?.selection;
  const channels = request?.input_channels;
  if (
    !request || typeof request !== "object" ||
    Object.keys(request).sort().join(",") !== "input_channels,selection,series,source_id,source_sha256" ||
    typeof request.source_id !== "string" || !/^[a-f0-9]{32}$/.test(request.source_id) ||
    typeof request.source_sha256 !== "string" || !/^[a-f0-9]{64}$/.test(request.source_sha256) ||
    request.series === undefined || !Number.isSafeInteger(request.series) || request.series < 0 ||
    !plane || typeof plane !== "object" ||
    Object.keys(plane).sort().join(",") !== "c,height,level,t,width,x,y,z" ||
    !Object.values(plane).every((index) => Number.isSafeInteger(index) && index >= 0) ||
    plane.level !== 0 ||
    plane.width < MIN_EDGE || plane.width > MAX_EDGE ||
    plane.height < MIN_EDGE || plane.height > MAX_EDGE ||
    !Number.isSafeInteger(plane.x + plane.width) || !Number.isSafeInteger(plane.y + plane.height) ||
    !Array.isArray(channels) || channels.length < 1 || channels.length > MAX_CHANNELS ||
    channels[0] !== plane.c || new Set(channels).size !== channels.length ||
    Array.from(channels).some((channel) => !Number.isSafeInteger(channel) || channel < 0) ||
    channels.length * plane.width * plane.height > MAX_INPUT_ELEMENTS
  ) {
    throw new Error("Choose distinct registered channels on one bounded native InstanSeg region.");
  }
}

export function instanSegTarget(
  source: ResearchSource,
  selection: ResearchSelection,
  inputChannels: readonly number[],
): InstanSegRequest | string {
  const metadata = source.metadata;
  const d = metadata.dimensions;
  const series = metadata.selected_series;
  if (
    source.source_kind !== "native" || source.locator_state || source.derivation != null ||
    !d || (d.s ?? 1) !== 1 || metadata.sample_semantics !== "none" ||
    metadata.axes?.includes("S") || metadata.palette ||
    series === undefined || !Number.isSafeInteger(series) || series < 0 ||
    !/^[a-f0-9]{64}$/.test(source.sha256)
  ) {
    return "Choose a linked native image with scalar fluorescence channels.";
  }
  const { t, c, z, x, y, width, height, level, z_stop } = selection;
  if (
    level !== 0 || z_stop !== undefined ||
    ![t, c, z, x, y, width, height].every(Number.isSafeInteger) ||
    t < 0 || t >= d.t || c < 0 || c >= d.c || z < 0 || z >= d.z ||
    x < 0 || y < 0 || x + width > d.x || y + height > d.y
  ) {
    return "Select a native level-0 region at one Z slice and time point.";
  }
  if (width < MIN_EDGE || height < MIN_EDGE || width > MAX_EDGE || height > MAX_EDGE) {
    return "Set a region between 32 and 1,024 pixels on each side using the workbench ROI controls.";
  }
  if (
    inputChannels[0] !== c || inputChannels.length > MAX_CHANNELS ||
    new Set(inputChannels).size !== inputChannels.length ||
    inputChannels.some((index) => !Number.isSafeInteger(index) || index < 0 || index >= d.c)
  ) {
    return "Select up to 32 distinct channels, starting with the displayed channel.";
  }
  const dtype = metadata.channel_dtypes?.[c] ?? "";
  if (!SCALAR_DTYPES.has(dtype) || inputChannels.some((index) => metadata.channel_dtypes?.[index] !== dtype)) {
    return "Use scalar channels of the same type (uint8, uint16 or float32).";
  }
  if (inputChannels.length * width * height > MAX_INPUT_ELEMENTS) {
    return "Reduce the region or the number of input channels to fit the CPU run limit.";
  }
  return {
    source_id: source.id,
    source_sha256: source.sha256,
    series,
    selection: { t, c, z, x, y, width, height, level },
    input_channels: [...inputChannels],
  };
}

export function checkedInstanSegPair(value: unknown, request: InstanSegRequest): InstanSegPair | null {
  const output = value as {
    job?: { operation?: string; state?: string; cancel_requested?: boolean; result_ids?: unknown[] };
    result?: InstanSegResult;
    results?: [InstanSegResult, InstanSegResult];
  } | null;
  const job = output?.job;
  if (job?.state === "cancelled") {
    if (
      job.operation === "instanseg_segment" && job.cancel_requested === true &&
      Array.isArray(job.result_ids) && job.result_ids.length === 0 &&
      !output?.result && !output?.results
    ) return null;
    throw new Error("The cancelled InstanSeg job reported an inconsistent result.");
  }
  const [nuclei, cells] = Array.isArray(output?.results) ? output.results : [];
  const selection = request.selection;
  function matches(result: InstanSegResult | undefined, layer: "nuclei" | "cells"): result is InstanSegResult {
    const shape = result?.arrays?.labels?.shape;
    const stored = result?.selection;
    return Boolean(
      result && stored &&
      result.schema === "loci.research-result/v1" &&
      result.kind === `instanseg-${layer}-2d` &&
      result.instanseg_layer === layer &&
      result.instanseg_pair?.nuclei === nuclei?.id &&
      result.instanseg_pair?.cells === cells?.id &&
      result.instanseg?.model_id === INSTANSEG_MODEL_ID &&
      result.instanseg?.archive_sha256 === INSTANSEG_ARCHIVE_SHA256 &&
      result.instanseg?.weights_sha256 === INSTANSEG_WEIGHTS_SHA256 &&
      validParameters(result.instanseg?.parameters, request.input_channels.length) &&
      result.series === request.series && Array.isArray(result.measurement_channels) &&
      result.measurement_channels.length === request.input_channels.length &&
      result.measurement_channels.every((channel, i) => channel === request.input_channels[i]) &&
      result.source_id === request.source_id &&
      result.source_sha256 === request.source_sha256 &&
      /^[a-f0-9]{32}$/.test(result.id) &&
      /^[a-f0-9]{64}$/.test(result.revision_hash) &&
      Number.isSafeInteger(result.object_count) &&
      result.object_count >= 0 &&
      stored.z_stop === undefined &&
      (Object.keys(selection) as (keyof InstanSegRequest["selection"])[]).every((key) =>
        selection[key] === stored[key]) &&
      shape?.length === 2 &&
      shape[0] === selection.height &&
      shape[1] === selection.width &&
      result.arrays?.labels?.dtype === "uint32" &&
      /^[a-f0-9]{64}$/.test(result.arrays?.labels?.sha256 ?? ""),
    );
  }
  if (
    output?.results?.length !== 2 ||
    !matches(nuclei, "nuclei") || !matches(cells, "cells") || nuclei.id === cells.id ||
    !matches(output.result, "nuclei") || output.result.id !== nuclei.id ||
    output.result.revision_hash !== nuclei.revision_hash
  ) {
    throw new Error("The saved InstanSeg pair did not match the requested source region.");
  }
  return { nuclei, cells };
}

function validParameters(parameters: InstanSegReceipt["parameters"] | undefined, channelCount: number): boolean {
  const finitePair = (pair: unknown): pair is [number, number] =>
    Array.isArray(pair) && pair.length === 2 && Number.isFinite(pair[0]) && Number.isFinite(pair[1]);
  const scale = parameters?.acquisition_pixel_size_um;
  const shape = parameters?.working_shape_yx;
  const windows = parameters?.channel_percentile_windows;
  return parameters?.device === "cpu" &&
    typeof parameters.resampled_for_inference === "boolean" &&
    (scale === null || (finitePair(scale) && scale.every((value) => value > 0))) &&
    finitePair(shape) && shape.every((value) => Number.isSafeInteger(value) && value >= MIN_EDGE && value <= MAX_EDGE) &&
    Array.isArray(windows) && windows.length === channelCount &&
    windows.every((pair) => finitePair(pair) && pair[0] <= pair[1]);
}
