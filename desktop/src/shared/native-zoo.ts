import type { ResearchResult, ResearchSelection, ResearchSource } from "./research-contracts";

export const nativeZooModels = {
  livecell: {
    modelId: "livecell-phase-contrast",
    name: "LIVECell phase contrast",
    resultKind: "livecell-cells-2d",
    preview: "livecell_preview",
    run: "livecell_segment",
    previewKey: "livecell-preview",
    runKey: "livecell-run",
    action: "Run and save cell labels",
    weightsLicense: "CC BY 4.0",
    artifact: {
      id: "weights-torchscript.pt",
      sizeBytes: 115_905_637,
      url: "https://zenodo.org/api/records/6647688/files/weights-torchscript.pt/content",
      sha256: "4453051c9604d68390b1a61b24a8d947f5af380e4f90c6065d8430b89150ef5c",
    },
  },
  embryo: {
    modelId: "mouse-embryo-live-3d",
    name: "Mouse embryo boundaries",
    resultKind: "embryo-boundary-probability-3d",
    preview: "embryo_boundary_preview",
    run: "embryo_boundary_predict",
    previewKey: "embryo-preview",
    runKey: "embryo-run",
    action: "Run and save boundary volume",
    weightsLicense: "MIT",
    artifact: {
      id: "unet-bce-dice-cell-boundary-311021.pytorch",
      sizeBytes: 65_906_813,
      url: "https://zenodo.org/records/7774490/files/unet-bce-dice-cell-boundary-311021.pytorch?download=1",
      sha256: "dc267bebbd34da4a66ae55c15a4e056ae883f0bcc30176e5548625491690baf7",
    },
  },
} as const;

export type NativeZooModel = keyof typeof nativeZooModels;
export type NativeZooMode = "download" | "weights";
export interface NativeZooSetup {
  model_id: string;
  platform_supported: boolean;
  runtime_ready: boolean;
  model_ready: boolean;
  ready: boolean;
}
export interface NativeZooRequest {
  source_id: string;
  source_sha256: string;
  series: number;
  selection: ResearchSelection;
  embryo_membrane_confirmed?: true;
}
export interface NativeZooPreview {
  predicted: string;
  raw?: string;
  caption: string;
}

function record(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}
const integer = (v: unknown): v is number =>
  Number.isSafeInteger(v) && Number(v) >= 0 && Number(v) <= 2 ** 31 - 1;
const digest = (v: unknown) => typeof v === "string" && /^[\da-f]{64}$/.test(v);
const id = (v: unknown) => typeof v === "string" && /^[\da-f]{32}$/.test(v);

export function nativeZooKey(v: unknown): NativeZooModel {
  if (v === "livecell" || v === "embryo") return v;
  throw new Error("Choose an available native model.");
}
export function checkedNativeZooStatus(key: NativeZooModel, v: unknown): NativeZooSetup {
  if (
    !record(v) ||
    v.model_id !== nativeZooModels[key].modelId ||
    typeof v.platform_supported !== "boolean" ||
    typeof v.model_ready !== "boolean" ||
    typeof v.runtime_ready !== "boolean" ||
    v.ready !== (v.platform_supported && v.runtime_ready && v.model_ready)
  )
    throw new Error("The installed model identity or readiness could not be verified.");
  return {
    model_id: nativeZooModels[key].modelId,
    platform_supported: v.platform_supported,
    runtime_ready: v.runtime_ready,
    model_ready: v.model_ready,
    ready: v.platform_supported && v.runtime_ready && v.model_ready,
  };
}
export function nativeZooSourceIssue(
  kind: NativeZooModel,
  source: ResearchSource,
  selection: ResearchSelection,
): string | null {
  const m = source.metadata,
    d = m.levels?.[0]?.dimensions;
  if (
    source.source_kind !== "native" ||
    source.locator_state ||
    source.derivation ||
    !id(source.id) ||
    !digest(source.sha256) ||
    !integer(m.selected_series) ||
    !d ||
    m.levels?.[0]?.index !== 0 ||
    m.sample_semantics !== "none" ||
    m.palette ||
    m.axes?.includes("S") ||
    d.s !== 1 ||
    !m.axes?.includes("Y") ||
    !m.axes.includes("X")
  )
    return "Open an original scalar microscopy series.";
  const t = selection.t,
    c = selection.c,
    z = selection.z;
  if (!integer(t) || t >= d.t || !integer(c) || c >= d.c || !integer(z) || z >= d.z)
    return "Choose a channel, time point and plane inside the series.";
  const dtype = m.channel_dtypes?.[c];
  if (kind === "livecell")
    return d.y >= 32 && d.x >= 32 && ["uint8", "|u1"].includes(dtype ?? "")
      ? null
      : "LIVECell requires a native uint8 phase-contrast plane at least 32 × 32 pixels.";
  if (
    !m.axes.includes("Z") ||
    d.z < 32 ||
    d.y < 128 ||
    d.x < 128 ||
    !["uint8", "uint16", "float32", "|u1", "<u2", ">u2", "<f4", ">f4"].includes(dtype ?? "")
  )
    return "Choose a native scalar stack with at least 32 × 128 × 128 voxels (Z × Y × X).";
  return null;
}
export function assertNativeZooRequest(kind: NativeZooModel, v: unknown): asserts v is NativeZooRequest {
  const embryo = kind === "embryo";
  if (
    !record(v) ||
    Object.keys(v).sort().join(",") !==
      (embryo ? "embryo_membrane_confirmed," : "") + "selection,series,source_id,source_sha256" ||
    !id(v.source_id) ||
    !digest(v.source_sha256) ||
    !integer(v.series) ||
    !record(v.selection)
  )
    throw new Error("Invalid native source binding.");
  const s = v.selection;
  if (
    Object.keys(s).sort().join(",") !== "c,height,level,t,width,x,y,z" + (embryo ? ",z_stop" : "") ||
    !Object.values(s).every(integer) ||
    s.level !== 0 ||
    (embryo
      ? v.embryo_membrane_confirmed !== true ||
        s.width !== 128 ||
        s.height !== 128 ||
        Number(s.z_stop) - Number(s.z) !== 32
      : [Number(s.width), Number(s.height)].some((n) => n < 32 || n > 512))
  )
    throw new Error("Select a supported region on the native image.");
}
function sameSelection(returned: unknown, target: ResearchSelection) {
  return (
    record(returned) &&
    Object.keys(returned).length === Object.keys(target).length &&
    Object.entries(target).every(([k, v]) => returned[k] === v)
  );
}
export function readNativeZooJob(
  kind: NativeZooModel,
  phase: "preview" | "run",
  reply: unknown,
  target: NativeZooRequest,
  key: string,
): NativeZooPreview | ResearchResult | null {
  const model = nativeZooModels[kind];
  if (!record(reply) || !record(reply.job)) throw new Error("The model did not return a study job.");
  const job = reply.job,
    saved = reply.result;
  if (
    !id(job.id) ||
    job.owner != null ||
    job.operation !== model[phase] ||
    job.request_key !== key ||
    !record(job.request) ||
    job.request.source_id !== target.source_id ||
    !Array.isArray(job.result_ids)
  )
    throw new Error("The model job belongs to another request.");
  const request = job.request.task_request;
  assertNativeZooRequest(kind, request);
  if (
    request.source_id !== target.source_id ||
    request.source_sha256 !== target.source_sha256 ||
    request.series !== target.series ||
    !sameSelection(request.selection, target.selection)
  )
    throw new Error("The model job belongs to another image or crop.");
  if (
    job.state === "cancelled" &&
    job.cancel_requested === true &&
    !job.result_ids.length &&
    saved === undefined
  )
    return null;
  const subject = phase === "preview" ? reply : saved;
  if (
    job.state !== "succeeded" ||
    !record(subject) ||
    subject.source_id !== target.source_id ||
    subject.source_sha256 !== target.source_sha256 ||
    !sameSelection(subject.selection, target.selection)
  )
    throw new Error("The model output does not match the native source crop.");
  const receipt = subject[kind === "embryo" ? "embryo_boundary" : "livecell"];
  if (
    !record(receipt) ||
    receipt.model_id !== model.modelId ||
    receipt[kind === "embryo" ? "checkpoint_sha256" : "weights_sha256"] !== model.artifact.sha256
  )
    throw new Error("The model output carries a different checkpoint identity.");
  if (phase === "run") {
    const { height, width } = target.selection;
    const isVolume = kind === "embryo";
    const shape = isVolume ? [32, height, width] : [height, width];
    const arrays = subject.arrays;
    const expectedFields = isVolume ? ["image", "raw"] : ["image", "labels", "foreground", "boundary"];
    if (
      !record(arrays) ||
      Object.keys(arrays).length !== expectedFields.length ||
      !expectedFields.every((field) => {
        const a = arrays[field];
        return (
          record(a) &&
          digest(a.sha256) &&
          Array.isArray(a.shape) &&
          a.shape.length === shape.length &&
          shape.every((n, i) => (a.shape as unknown[])[i] === n)
        );
      })
    )
      throw new Error("The saved image layers differ from the selected native grid.");
    if (
      subject.schema !== "loci.research-result/v1" ||
      (isVolume ? receipt.series !== target.series : subject.series !== target.series) ||
      subject.kind !== model.resultKind ||
      !id(subject.id) ||
      !digest(subject.revision_hash) ||
      job.result_ids.length !== 1 ||
      job.result_ids[0] !== subject.id ||
      !record(subject.arrays)
    )
      throw new Error("The study did not save the expected result revision.");
    return subject as unknown as ResearchResult;
  }
  if (saved !== undefined || job.result_ids.length || subject.series !== target.series)
    throw new Error("Invalid preview binding.");
  const png = (v: unknown): v is string =>
    typeof v === "string" && v.length <= 2_000_000 && v.startsWith("data:image/png;base64,");
  if (kind === "livecell" && png(subject.preview_overlay) && integer(subject.object_count))
    return {
      predicted: subject.preview_overlay,
      caption: `${subject.object_count} predicted cells on the selected region.`,
    };
  if (kind === "embryo" && png(subject.image) && png(subject.raw_image) && subject.index === 16)
    return {
      raw: subject.raw_image,
      predicted: subject.image,
      caption: `Acquired signal and predicted boundary probability at source Z ${target.selection.z + 17}.`,
    };
  throw new Error("The model did not return the expected preview images.");
}
