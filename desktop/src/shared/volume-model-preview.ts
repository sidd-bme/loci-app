import { DYNACELL_NUCLEUS, type VirtualStainRequest } from "./dynacell";
import { mindGrabArchive, type MindGrabSelection } from "./mindgrab";

export type VolumePreviewModel = "dynacell" | "mindgrab";
export type VolumePreviewRequest = VirtualStainRequest | MindGrabSelection;
export interface NativeVolumePreview {
  raw: string;
  predicted: string;
  z: number;
}
function record(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}
function sameRequest(v: unknown, request: VolumePreviewRequest) {
  return (
    record(v) &&
    Object.keys(v).length === Object.keys(request).length &&
    Object.entries(request).every(([k, n]) => v[k] === n)
  );
}
export function checkedVolumePreview(
  model: VolumePreviewModel,
  request: VolumePreviewRequest,
  key: string,
  jobId: string,
  value: unknown,
  platform: string,
): NativeVolumePreview | null {
  if (!record(value) || !record(value.job)) throw new Error("Missing native preview job.");
  const job = value.job;
  if (
    job.id !== jobId ||
    typeof job.id !== "string" ||
    !/^[a-f0-9]{32}$/.test(job.id) ||
    job.owner != null ||
    job.operation !== model + "_preview" ||
    job.request_key !== key ||
    !record(job.request) ||
    job.request.source_id !== request.source_id ||
    !sameRequest(job.request.task_request, request) ||
    !Array.isArray(job.result_ids) ||
    job.result_ids.length ||
    value.result !== undefined
  )
    throw new Error("The native volume preview belongs to another request.");
  if (job.state === "cancelled" && job.cancel_requested === true) return null;
  const r = value.receipt;
  if (job.state !== "succeeded" || !sameRequest(value.request, request) || !record(r))
    throw new Error("The native preview does not match the selected volume.");
  const archive = mindGrabArchive(platform);
  const shape = model === "mindgrab" ? r.shape_zyx : r.end_exclusive_zyx;
  const digest = (v: unknown) => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
  if (
    model === "mindgrab"
      ? r.model !== "MindGrab" ||
        r.version !== "1.1.3" ||
        r.platform !== archive.platform ||
        r.archive_sha256 !== archive.sha256 ||
        r.executable_sha256 !== archive.executableSha256 ||
        !digest(r.mask_pixels_sha256)
      : !record(r.profile) ||
        r.profile.weights_sha256 !== DYNACELL_NUCLEUS.sha256 ||
        r.source_id !== request.source_id ||
        r.source_sha256 !== request.source_sha256 ||
        !("channel" in request) ||
        r.channel !== request.channel ||
        r.timepoint !== request.timepoint ||
        !digest(r.prediction_pixels_sha256)
  )
    throw new Error("The native model or specimen differs from the preview.");
  const png = (x: unknown): x is string =>
    typeof x === "string" && x.length < 1_500_000 && x.startsWith("data:image/png;base64,iVBORw0KGgo");
  if (
    !Array.isArray(shape) ||
    shape.length !== 3 ||
    !shape.every((d) => Number.isSafeInteger(d) && d > 0) ||
    value.source_z !== Math.floor(shape[0] / 2) ||
    !png(value.raw) ||
    !png(value.predicted)
  )
    throw new Error("Invalid native preview section.");
  return { raw: value.raw, predicted: value.predicted, z: Number(value.source_z) };
}
