import { useEffect, useState } from "react";
import type { ResearchDesktopApi } from "../shared/research-contracts";
import type { VolumeLabelPayload } from "./volume-label-display";

type LabelRequest = {
  source_id: string;
  result_id: string;
  revision_hash: string;
  t: number;
  source_extent_xyzxyz?: number[];
};

export function useVolumeLabelRead(api: Pick<ResearchDesktopApi, "execute">, request: LabelRequest | null) {
  const [read, setRead] = useState<{
    request: LabelRequest;
    payload: VolumeLabelPayload | null;
    error: string | null;
  } | null>(null);

  useEffect(() => {
    setRead(null);
    if (!request) return;
    let current = true;
    void api.execute("volume_labels", request).then(value => {
      if (current) setRead({ request, payload: value as VolumeLabelPayload, error: null });
    }, cause => {
      if (current) setRead({ request, payload: null, error: cause instanceof Error
        ? cause.message : "These labels cannot be aligned to this volume." });
    });
    return () => { current = false; };
  }, [api, request]);

  // The new extent reaches the viewport in the render before the old effect is cleaned up.
  const active = read?.request === request ? read : null;
  return { payload: active?.payload ?? null, error: active?.error ?? null, loading: Boolean(request && !active) };
}
