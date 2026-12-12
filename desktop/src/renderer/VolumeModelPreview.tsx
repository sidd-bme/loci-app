import { useEffect, useRef, useState } from "react";
import type {
  NativeVolumePreview,
  VolumePreviewModel,
  VolumePreviewRequest,
} from "../shared/volume-model-preview";

export interface VolumePreviewJobs {
  run: (
    model: VolumePreviewModel,
    request: VolumePreviewRequest,
    key: string,
  ) => Promise<NativeVolumePreview | null>;
  cancel: (model: VolumePreviewModel, key: string) => Promise<unknown>;
}
export function VolumeModelPreview({
  model,
  request,
  jobs,
  disabled,
  descriptionId,
}: {
  model: VolumePreviewModel;
  request: VolumePreviewRequest;
  jobs: VolumePreviewJobs;
  disabled: boolean;
  descriptionId?: string;
}) {
  const [shown, setShown] = useState<{ bound: string; view: NativeVolumePreview } | null>(null);
  const [pending, setPending] = useState(""),
    [error, setError] = useState("");
  const active = useRef(""),
    mounted = useRef(true);
  const binding = JSON.stringify(request),
    current = useRef(binding);
  current.current = binding;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  async function preview() {
    if (active.current || disabled) return;
    const key = model + "-preview:" + crypto.randomUUID();
    active.current = key;
    setPending(key);
    setShown(null);
    setError("");
    try {
      const view = await jobs.run(model, request, key);
      if (view && mounted.current && binding === current.current) setShown({ bound: binding, view });
    } catch (e) {
      if (mounted.current && binding === current.current)
        setError(e instanceof Error ? e.message : "The model preview failed.");
    } finally {
      active.current = "";
      if (mounted.current) setPending("");
    }
  }
  const prediction = model === "dynacell" ? "Predicted nuclear signal" : "Predicted brain mask";
  return (
    <div>
      <button aria-describedby={descriptionId} disabled={disabled || Boolean(pending)} onClick={() => void preview()}>
        {model === "dynacell" ? "Preview nuclear stain" : "Choose runtime and preview mask…"}
      </button>
      {pending && (
        <button
          onClick={() =>
            void jobs.cancel(model, pending).catch((e) => {
              if (mounted.current) setError(e instanceof Error ? e.message : "Could not cancel the preview.");
            })
          }
        >
          Cancel preview
        </button>
      )}
      {error && <p role="alert">{error}</p>}
      {shown?.bound === binding && (
        <figure aria-label="Native model preview" className="model-pilot-comparison">
          <img
            alt={model === "dynacell" ? "Measured Phase3D" : "Original MRI section"}
            src={shown.view.raw}
          />
          <img alt={prediction} src={shown.view.predicted} />
          <figcaption>
            {prediction}, native Z {shown.view.z + 1}
          </figcaption>
        </figure>
      )}
    </div>
  );
}
