import { assertMicrosamRequest, MICROSAM_ID, MICROSAM_VARIANTS, microsamIsEM, type MicrosamId, type MicrosamRequest } from "../shared/microsam";
import { decodeVolumeBytes, volumeByteDigest } from "./volume-bytes";

export interface BoxMask {
  request: MicrosamRequest;
  model: MicrosamId;
  raw: string;
  digest: string;
  count: number;
  pixels: Uint8Array;
}

export interface BoxMaskLayer {
  current: BoxMask;
  reference: BoxMask | null;
  solo?: "reference";
}

const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const hash = (v: unknown): v is string => typeof v === "string" && /^[a-f0-9]{64}$/u.test(v);
const same = (v: unknown, expected: number[]) =>
  Array.isArray(v) && expected.length === v.length && expected.every((x, i) => x === v[i]);

// The thumbnail is resampled. Only the verified, row-major, native mask may be
// used for overlap counts, the zoomable overlay or confirming a saved mask.
export async function checkBoxMask(request: MicrosamRequest, reply: unknown): Promise<BoxMask> {
  assertMicrosamRequest(request);
  const model = request.model_id ?? MICROSAM_ID;
  const { width, height } = request.selection;
  const n = width * height, size = Math.ceil(n / 8);
  const invalid = new Error("The µSAM mask does not match this preview. Preview the box again.");
  if (!record(reply) || !record(reply.receipt)) throw invalid;
  const r = reply.receipt, data = reply.mask_yx_lsb;
  if (r.model !== model || r.weights_sha256 !== MICROSAM_VARIANTS[model].sha256 ||
      r.axes !== "YX" || !same(r.shape_yx, [height, width]) ||
      !record(r.prompt) || r.prompt.kind !== "box" || r.prompt.frame !== "zero-based native pixel centres" ||
      !same(r.prompt.xyxy, request.box_xyxy) || !hash(r.mask_sha256) || !hash(r.source_sha256) ||
      typeof data !== "string" || data.length !== 4 * Math.ceil(size / 3) ||
      !/^[A-Za-z0-9+/]+={0,2}$/u.test(data)) throw invalid;
  const packed = decodeVolumeBytes(data, size);
  if (n % 8 && (packed[size - 1] >> (n % 8))) throw invalid;
  const pixels = new Uint8Array(n);
  let count = 0;
  for (let i = 0; i < n; ++i) {
    pixels[i] = (packed[i >> 3] >> (i & 7)) & 1;
    count += pixels[i];
  }
  if (count !== r.foreground_pixels || await volumeByteDigest(pixels) !== r.mask_sha256) throw invalid;
  return { request, model, raw: r.source_sha256, digest: r.mask_sha256, count, pixels };
}

export function sameBox(a: MicrosamRequest, b: MicrosamRequest) {
  return a.source_id === b.source_id && a.source_sha256 === b.source_sha256 &&
    same(a.box_xyxy, b.box_xyxy) &&
    (Object.keys(a.selection) as (keyof MicrosamRequest["selection"])[]).every(k => a.selection[k] === b.selection[k]);
}

export function compareBoxMasks(reference: BoxMask, current: BoxMask) {
  if (microsamIsEM(reference.model) !== microsamIsEM(current.model)) return null;
  if (reference.model === current.model || reference.raw !== current.raw ||
      reference.pixels.length !== current.pixels.length || !sameBox(reference.request, current.request)) return null;
  let shared = 0;
  for (let i = 0; i < current.pixels.length; ++i) shared += reference.pixels[i] & current.pixels[i];
  return { shared, reference: reference.count - shared, current: current.count - shared };
}

export const maskColors = {
  reference: [255, 167, 70, 225],
  current: [31, 212, 202, 218],
  shared: [242, 244, 247, 76],
} as const;

export function paintBoxMask(rgba: Uint8ClampedArray, current: BoxMask, reference: BoxMask | null, solo?: "reference") {
  rgba.fill(0);
  for (let i = 0; i < current.pixels.length; ++i) {
    const a = reference?.pixels[i], b = current.pixels[i];
    if (!a && !b) continue;
    const color = a ? (b ? maskColors.shared : maskColors.reference) : maskColors[solo ?? "current"];
    const start = i * 4;
    rgba[start] = color[0];
    rgba[start + 1] = color[1];
    rgba[start + 2] = color[2];
    rgba[start + 3] = reference ? color[3] : 106;
  }
}

export function boxMaskCanvas(layer: BoxMaskLayer) {
  const { width, height } = layer.current.request.selection;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const image = ctx.createImageData(width, height);
  paintBoxMask(image.data, layer.current, layer.reference, layer.solo);
  ctx.putImageData(image, 0, 0);
  return canvas;
}
