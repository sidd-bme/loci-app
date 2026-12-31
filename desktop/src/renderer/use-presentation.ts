import { useEffect, useRef, useState } from "react";
import type { PresentationState } from "../shared/presentation-api";
import { presentationStream, type PresentationStream } from "./presentation-stream";

export function usePresentation(onError: (message: string) => void) {
  const api = window.lociPresentationOwner;
  const [pending, setPending] = useState(false);
  const [stream, setStream] = useState<PresentationStream>();
  const state = useRef<PresentationState>({ open: false, generation: -1 });
  const seq = useRef(0);
  useEffect(() => {
    if (!api) return;
    let current: PresentationStream | undefined;
    let live = true;
    const update = ({ generation, open }: PresentationState) => {
      if (!live || generation < state.current.generation) return;
      if (state.current.generation === generation && (current || !state.current.open) && open) return;
      state.current = { generation, open };
      current?.dispose();
      current = open ? presentationStream(
        frame => api.publish(generation, ++seq.current, frame),
        () => {
          if (!live || state.current.generation !== generation || !state.current.open) return;
          void api.close(generation).catch(() => {});
          onError("The presentation stopped. Reopen it to follow the current view.");
        },
      ) : undefined;
      setStream(current);
    };
    const unsubscribe = api.onState(update);
    void api.state().then(update, () => {});
    return () => {
      live = false;
      current?.dispose();
      unsubscribe();
    };
  }, [api, onError]);

  async function toggle() {
    if (!api || pending) return;
    setPending(true);
    try {
      if (state.current.open) await api.close(state.current.generation);
      else if (!(await api.open()).open) onError("The presentation could not open. Try again.");
    } catch {
      onError("The presentation window did not respond. Try again.");
    } finally {
      setPending(false);
    }
  }
  return { available: Boolean(api), stream, pending, toggle };
}
