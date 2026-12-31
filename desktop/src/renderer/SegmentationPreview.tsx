import { useEffect, useRef, useState } from "react";
import { INSTANSEG_MODEL_ID, INSTANSEG_WEIGHTS_SHA256 } from "../shared/instanseg";
import { checkBoxMask, type BoxMask } from "./microsam-comparison";
import { isMicrosamId, MICROSAM_ID, MICROSAM_VARIANTS, type MicrosamId, type MicrosamRequest } from "../shared/microsam";
import { PLANTSEG_WEIGHTS } from "../shared/plantseg";
import { TAPENADE_ARCHIVE_SHA256, TAPENADE_MODEL_ID } from "../shared/tapenade";
import type { ResearchSelection } from "../shared/research-contracts";

export type PreviewModel = "microsam" | "instanseg" | "plantseg" | "tapenade";
interface SelectionRequest {
  source_id: string;
  source_sha256: string;
  series?: number;
  selection: ResearchSelection;
  model_id?: MicrosamId;
}
export interface SegmentationPreviewJobs {
  run: (model: PreviewModel, request: SelectionRequest, key: string) => Promise<unknown>;
  cancel: (model: PreviewModel, key: string) => Promise<unknown>;
}
interface View {
  name: string;
  objects_on_plane: number;
  overlay: string;
}
function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function equal(a: unknown, b: unknown): boolean {
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((v, i) => equal(v, b[i]));
  if (record(a))
    return (
      record(b) &&
      Object.keys(a).length === Object.keys(b).length &&
      Object.keys(a).every((k) => Object.hasOwn(b, k) && equal(a[k], b[k]))
    );
  return a === b;
}
const expectedLayers = {
  microsam: ["Box mask"],
  instanseg: ["Nuclei", "Cells"],
  plantseg: ["Cells"],
  tapenade: ["Nuclei"],
};
function checkpoint(model: PreviewModel, request: SelectionRequest, r: unknown) {
  if (!record(r)) return false;
  if (model === "instanseg")
    return r.model_id === INSTANSEG_MODEL_ID && r.weights_sha256 === INSTANSEG_WEIGHTS_SHA256;
  if (model === "microsam") {
    const expectedId =
      !Object.hasOwn(request, "model_id") ? MICROSAM_ID : isMicrosamId(request.model_id) ? request.model_id : null;
    if (!expectedId) return false;
    const variant = MICROSAM_VARIANTS[expectedId];
    return r.model === variant.id && r.weights_sha256 === variant.sha256;
  }
  if (model === "tapenade")
    return r.model_id === TAPENADE_MODEL_ID && r.archive_sha256 === TAPENADE_ARCHIVE_SHA256;
  return (
    record(r.decoder) &&
    record(r.decoder.boundary) &&
    r.decoder.boundary.weights_sha256 === PLANTSEG_WEIGHTS.sha256
  );
}
export function checkedSegmentationPreview(
  model: PreviewModel,
  request: SelectionRequest,
  key: string,
  reply: unknown,
) {
  if (!record(reply) || !record(reply.job)) throw new Error("The preview job is missing.");
  const job = reply.job;
  if (
    typeof job.id !== "string" ||
    !/^[a-f0-9]{32}$/.test(job.id) ||
    job.owner != null ||
    job.operation !== model + "_preview" ||
    job.request_key !== key ||
    !equal(job.request, { source_id: request.source_id, task_request: request }) ||
    !Array.isArray(job.result_ids) ||
    job.result_ids.length !== 0 ||
    reply.result !== undefined
  )
    throw new Error("The preview job belongs to another request.");
  if (job.state === "cancelled" && job.cancel_requested === true) return null;
  const s = request.selection,
    z = s.z + (typeof s.z_stop === "number" ? Math.floor((s.z_stop - s.z) / 2) : 0);
  if (
    job.state !== "succeeded" ||
    !equal(reply.request, request) ||
    !checkpoint(model, request, reply.receipt) ||
    reply.source_z !== z ||
    !Array.isArray(reply.layers) ||
    reply.layers.length !== expectedLayers[model].length
  )
    throw new Error("The preview differs from the selected model, region or plane.");
  const views: View[] = reply.layers.map((v, i) => {
    if (
      !record(v) ||
      v.name !== expectedLayers[model][i] ||
      typeof v.objects_on_plane !== "number" ||
      !Number.isSafeInteger(v.objects_on_plane) ||
      v.objects_on_plane < 0 ||
      typeof v.overlay !== "string" ||
      v.overlay.length > 1_500_000 ||
      !v.overlay.startsWith("data:image/png;base64,iVBORw0KGgo")
    )
      throw new Error("Invalid native label preview.");
    return { name: expectedLayers[model][i], objects_on_plane: v.objects_on_plane, overlay: v.overlay };
  });
  return { views, z };
}

export function SegmentationPreview({
  model,
  request,
  disabled,
  jobs,
  descriptionId,
  onActiveChange,
  onBoxMask,
}: {
  model: PreviewModel;
  request: SelectionRequest;
  disabled: boolean;
  jobs: SegmentationPreviewJobs;
  descriptionId?: string;
  onActiveChange?: (active: boolean) => void;
  onBoxMask?: (mask: BoxMask | null) => void;
}) {
  const [active, setActive] = useState(false),
    [error, setError] = useState<{ binding: string; message: string } | null>(null);
  const [display, setDisplay] = useState<{
    binding: string;
    value: NonNullable<ReturnType<typeof checkedSegmentationPreview>>;
  } | null>(null);
  const pending = useRef(""),
    live = useRef(true);
  const onActiveChangeRef = useRef(onActiveChange);
  onActiveChangeRef.current = onActiveChange;
  const binding = JSON.stringify([model, request]);
  const current = useRef(binding);
  current.current = binding;
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      if (pending.current) {
        pending.current = "";
        onActiveChangeRef.current?.(false);
      }
    };
  }, []);
  async function preview() {
    if (disabled || pending.current) return;
    const key = model + "-preview:" + crypto.randomUUID();
    pending.current = key;
    setActive(true);
    onActiveChangeRef.current?.(true);
    setDisplay(null);
    onBoxMask?.(null);
    setError(null);
    try {
      const reply = await jobs.run(model, request, key);
      if (live.current && current.current === binding && reply) {
        const value = checkedSegmentationPreview(model, request, key, reply);
        if (value) {
          if (model === "microsam" && onBoxMask) {
            const mask = await checkBoxMask(request as MicrosamRequest, reply);
            if (!live.current || current.current !== binding || pending.current !== key) return;
            if (value.views[0].objects_on_plane !== Number(mask.count > 0)) throw new Error("The µSAM mask count changed.");
            onBoxMask(mask);
          }
          setDisplay({ binding, value });
        }
      }
    } catch (e) {
      if (live.current && current.current === binding)
        setError({ binding, message: e instanceof Error ? e.message : "The preview failed." });
    } finally {
      if (pending.current === key) {
        pending.current = "";
        if (live.current) {
          setActive(false);
          onActiveChangeRef.current?.(false);
        }
      }
    }
  }
  return (
    <div className="research-preview">
      {(model === "tapenade" || model === "plantseg") && (
        <p role="status">{active
          ? "Processing the selected volume for preview. This can take several minutes."
          : "Preview processes the selected volume and shows one plane. Saving runs the model again."}</p>
      )}
      <button type="button" aria-describedby={descriptionId} disabled={disabled || active} onClick={() => void preview()}>
        Preview segmentation
      </button>
      {active && (
        <button
          type="button"
          onClick={() =>
            void jobs.cancel(model, pending.current).catch((e) => {
              if (live.current)
                setError({
                  binding: current.current,
                  message: e instanceof Error ? e.message : "Could not cancel the preview.",
                });
            })
          }
        >
          Cancel preview
        </button>
      )}
      {error?.binding === binding && <p role="alert">{error.message}</p>}
      {display?.binding === binding && (
        <section aria-label="Segmentation preview">
          {display.value.views.map((view) => (
            <figure key={view.name}>
              <img alt={view.name + " preview on original channel"} src={view.overlay} />
              <figcaption>
                {view.name}, {view.objects_on_plane} {view.objects_on_plane === 1 ? "object" : "objects"} on
                source Z {display.value.z + 1}
              </figcaption>
            </figure>
          ))}
        </section>
      )}
    </div>
  );
}
