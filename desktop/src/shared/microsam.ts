import type { ResearchResult, ResearchSelection, ResearchSource } from "./research-contracts";

export const MICROSAM_ID = "micro-sam-vit-b-lm";
export const MICROSAM_FAMILY_TITLE = "μSAM for light and electron microscopy";
export type MicrosamId = keyof typeof MICROSAM_VARIANTS;
export const MICROSAM_KIND = "microsam-box-2d";
export const MICROSAM_FILE = "vit_b.pt";
export const MICROSAM_VARIANTS = Object.freeze({
  "micro-sam-vit-t-lm": Object.freeze({
    id: "micro-sam-vit-t-lm",
    file: "vit_t.pt",
    name: "ViT-T",
    url: "https://hypha.aicell.io/bioimage-io/artifacts/faithful-chicken/files/vit_t.pt?version=v3",
    sizeBytes: 40_677_198,
    sha256: "32b92ab64959088878a1cc3e52b9b64aaa0ba4b24c98e9959746d7390bec7b7a",
  } as const),
  "micro-sam-vit-b-lm": Object.freeze({
    id: MICROSAM_ID,
    file: MICROSAM_FILE,
    name: "ViT-B",
    url: "https://hypha.aicell.io/bioimage-io/artifacts/diplomatic-bug/files/vit_b.pt?version=v3",
    sizeBytes: 375_023_499,
    sha256: "ffe862fa5b58d78375506041faf0eb3927ced5b5391e8be383e6d7ac07aed924",
  } as const),
  "micro-sam-vit-l-lm": Object.freeze({
    id: "micro-sam-vit-l-lm",
    file: "vit_l.pt",
    name: "ViT-L",
    url: "https://hypha.aicell.io/bioimage-io/artifacts/idealistic-rat/files/vit_l.pt?version=v3",
    sizeBytes: 1_249_494_635,
    sha256: "cf8dfed81398808d2463e40f1520e8f285a1822bff1fe2f5517a0c35aedbe9e0",
  } as const),
  "micro-sam-vit-t-em-organelles": Object.freeze({
    id: "micro-sam-vit-t-em-organelles",
    file: "vit_t.pt",
    name: "ViT-T",
    url: "https://hypha.aicell.io/bioimage-io/artifacts/greedy-whale/files/vit_t.pt?version=v3",
    sizeBytes: 40_677_198,
    sha256: "3bc964e07d284cbd88d2c2c92b39d3565376f6fe1cac635474978000d2c57258",
  } as const),
  "micro-sam-vit-b-em-organelles": Object.freeze({
    id: "micro-sam-vit-b-em-organelles",
    file: "vit_b.pt",
    name: "ViT-B",
    url: "https://hypha.aicell.io/bioimage-io/artifacts/noisy-ox/files/vit_b.pt?version=v3",
    sizeBytes: 375_023_499,
    sha256: "0e08dd7bf3761df3f2440dcf74b3bc7156dd3c61ced65e838c845dd06102a7ac",
  } as const),
  "micro-sam-vit-l-em-organelles": Object.freeze({
    id: "micro-sam-vit-l-em-organelles",
    file: "vit_l.pt",
    name: "ViT-L",
    url: "https://hypha.aicell.io/bioimage-io/artifacts/humorous-crab/files/vit_l.pt?version=v3",
    sizeBytes: 1_249_494_635,
    sha256: "90f436ceb160b8b8edc8f688c4015a27fde3c2a1b7bf2d40c1a438fb669557e8",
  } as const),
} as const);

export function microsamIsEM(id: MicrosamId): boolean {
  return id.endsWith("-em-organelles");
}
export const MICROSAM_WEIGHTS = {
  id: MICROSAM_VARIANTS[MICROSAM_ID].id,
  url: MICROSAM_VARIANTS[MICROSAM_ID].url,
  sizeBytes: MICROSAM_VARIANTS[MICROSAM_ID].sizeBytes,
  sha256: MICROSAM_VARIANTS[MICROSAM_ID].sha256,
} as const;

export function isMicrosamId(value: unknown): value is MicrosamId {
  return typeof value === "string" && Object.hasOwn(MICROSAM_VARIANTS, value);
}

export type MicrosamBox = [x0: number, y0: number, x1: number, y1: number];
type MicrosamPlane = Omit<ResearchSelection, "z_stop">;
export interface MicrosamRequest {
  source_id: string;
  source_sha256: string;
  selection: MicrosamPlane;
  box_xyxy: MicrosamBox;
  model_id?: MicrosamId;
  expected_mask_sha256?: string;
}
export interface MicrosamStatus {
  model_id: MicrosamId;
  runtime_ready: boolean;
  model_ready: boolean;
  ready: boolean;
}
export interface MicrosamReceipt {
  model: MicrosamId;
  weights_sha256: string;
  prompt: { xyxy: MicrosamBox };
  mask_sha256: string;
}
type Rectangle = Pick<ResearchSelection, "x" | "y" | "width" | "height">;

const fileSha = /^[a-f0-9]{64}$/u;
const recordId = /^[a-f0-9]{32}$/u;
const maxPixels = 4_194_304;
const maxSide = 4096;
const index = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0;
const planeSize = (width: number, height: number) =>
  [width, height].every(n => index(n) && n >= 2 && n <= maxSide) && width * height <= maxPixels;

export function checkedMicrosamStatus(value: unknown, expected: MicrosamId = MICROSAM_ID): MicrosamStatus {
  if (!isMicrosamId(expected)) throw new Error("Invalid µSAM setup status.");
  const s = value as Partial<MicrosamStatus> | null;
  if (!s || typeof s !== "object" || Array.isArray(s) ||
      Object.keys(s).sort().join(",") !== "model_id,model_ready,ready,runtime_ready" ||
      s.model_id !== expected || typeof s.runtime_ready !== "boolean" ||
      typeof s.model_ready !== "boolean" || s.ready !== (s.runtime_ready && s.model_ready)) {
    throw new Error("Invalid µSAM setup status.");
  }
  return s as MicrosamStatus;
}

export function microsamPlane(source: ResearchSource, selection: ResearchSelection): MicrosamPlane | string {
  const m = source.metadata, d = m.dimensions;
  if (!d || source.source_kind !== "native" || source.locator_state || source.derivation || m.palette ||
      m.axes?.includes("S") || (d.s ?? 1) !== 1 || m.sample_semantics !== "none") {
    return "Open an original scalar microscopy image.";
  }
  const { c, z, t, level } = selection;
  if (selection.z_stop !== undefined && selection.z_stop !== z + 1) return "Choose a single Z plane for a µSAM box.";
  if (level !== 0 || !index(c) || c >= d.c || !index(z) || z >= d.z || !index(t) || t >= d.t ||
      !["uint8", "uint16", "float32"].includes(m.channel_dtypes?.[c] ?? "")) {
    return "Choose a native uint8, uint16 or float32 source plane.";
  }
  if (!planeSize(d.x, d.y)) return "µSAM supports native planes of 2–4,096 pixels per side and up to 4,194,304 pixels total.";
  return { t, c, z, level: 0, x: 0, y: 0, width: d.x, height: d.y };
}

export function validMicrosamBox(box: unknown, plane: Pick<ResearchSelection, "width" | "height">): box is MicrosamBox {
  if (!Array.isArray(box) || box.length !== 4 || ![...box].every(index)) return false;
  const [x0, y0, x1, y1] = box;
  return x1 > x0 && y1 > y0 && x1 < plane.width && y1 < plane.height;
}

export const microsamBoxFromRegion = ({ x, y, width, height }: Rectangle): MicrosamBox =>
  [x, y, x + width - 1, y + height - 1];

export const microsamRegionFromBox = ([x0, y0, x1, y1]: MicrosamBox): Rectangle =>
  ({ x: x0, y: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 });

export function assertMicrosamRequest(value: unknown, saving = false): asserts value is MicrosamRequest {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Choose a box within one complete native µSAM source plane.");
  }
  const r = value as Partial<MicrosamRequest>;
  if (Object.hasOwn(r, "expected_mask_sha256") &&
      (!saving || typeof r.expected_mask_sha256 !== "string" || !fileSha.test(r.expected_mask_sha256))) {
    throw new Error("Use the exact µSAM preview mask when saving.");
  }
  const keys = Object.keys(r).filter(k => k !== "expected_mask_sha256").sort().join(",");
  const hasModelId = keys === "box_xyxy,model_id,selection,source_id,source_sha256";
  if (keys !== "box_xyxy,selection,source_id,source_sha256" && !hasModelId) {
    throw new Error("Choose a box within one complete native µSAM source plane.");
  }
  if (hasModelId && !isMicrosamId(r.model_id)) {
    throw new Error("Choose a supported µSAM model.");
  }
  const s = r.selection;
  if (typeof r.source_id !== "string" || !recordId.test(r.source_id) ||
      typeof r.source_sha256 !== "string" || !fileSha.test(r.source_sha256) ||
      !s || typeof s !== "object" || Array.isArray(s) ||
      Object.keys(s).sort().join(",") !== "c,height,level,t,width,x,y,z" ||
      !Object.values(s).every(index) || s.level !== 0 || s.x !== 0 || s.y !== 0 ||
      !planeSize(s.width, s.height) || !validMicrosamBox(r.box_xyxy, s)) {
    throw new Error("Choose a box within one complete native µSAM source plane.");
  }
}

export function checkedMicrosamResult(result: ResearchResult | undefined, request: MicrosamRequest): ResearchResult {
  const { selection, source_id, source_sha256, box_xyxy } = request;
  const requestedModel = Object.hasOwn(request, "model_id") ? request.model_id : MICROSAM_ID;
  const labels = result?.arrays?.labels;
  const receipt = result?.microsam;
  if (!isMicrosamId(requestedModel) || !result || result.kind !== MICROSAM_KIND || result.schema !== "loci.research-result/v1" ||
      !recordId.test(result.id) || !fileSha.test(result.revision_hash) ||
      result.source_id !== source_id || result.source_sha256 !== source_sha256 ||
      !result.selection || result.selection.z_stop !== undefined ||
      (Object.keys(selection) as (keyof MicrosamPlane)[]).some(k => result.selection?.[k] !== selection[k]) ||
      ![0, 1].includes(result.object_count) || labels?.dtype !== "uint32" ||
      labels.shape?.length !== 2 || labels.shape[0] !== selection.height || labels.shape[1] !== selection.width ||
      !labels.sha256 || !fileSha.test(labels.sha256) ||
      receipt?.model !== requestedModel || receipt.weights_sha256 !== MICROSAM_VARIANTS[requestedModel].sha256 ||
      typeof receipt.mask_sha256 !== "string" || !fileSha.test(receipt.mask_sha256) ||
      (request.expected_mask_sha256 !== undefined && receipt.mask_sha256 !== request.expected_mask_sha256) ||
      !validMicrosamBox(receipt.prompt?.xyxy, selection) ||
      box_xyxy.some((coordinate, i) => receipt.prompt.xyxy[i] !== coordinate)) {
    throw new Error("The saved µSAM mask does not match the requested source plane and box.");
  }
  return result;
}
