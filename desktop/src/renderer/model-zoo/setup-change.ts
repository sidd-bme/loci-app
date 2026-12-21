import { useLayoutEffect, useRef } from "react";
import type { ModelLibrarySelectionId } from "../../shared/model-library";
import { isSpotiflowId } from "../../shared/spotiflow";

// These profiles share the StarDist runtime installer in provision.ts. A failed
// checkpoint download can still have completed the shared runtime installation.
const sharedRuntime = new Set<ModelLibrarySelectionId>([
  "stardist-2d-versatile-fluo", "stardist-2d-paper-dsb2018", "stardist-tapenade-3d", "care-planaria-3d",
]);
const listeners = new Set<(changed: ModelLibrarySelectionId) => void>();

/** Signal a possible change only. Each mounted tool re-reads its own trusted status. */
export function notifyZooSetupChanged(id: ModelLibrarySelectionId): void {
  for (const listener of [...listeners]) listener(id);
}

/** Coalesce notifications during a local operation without disturbing its ownership. */
export function useZooSetupChange(id: ModelLibrarySelectionId, defer: boolean, refresh: () => void) {
  const pending = useRef<ModelLibrarySelectionId | null>(null);
  useLayoutEffect(() => {
    if (pending.current !== id) pending.current = null;
    if (pending.current && !defer) {
      pending.current = null;
      refresh();
    }
    const listener = (changed: ModelLibrarySelectionId) => {
      if (changed !== id && !(sharedRuntime.has(changed) && sharedRuntime.has(id)) &&
          !(isSpotiflowId(changed) && isSpotiflowId(id))) return;
      if (defer) pending.current = id;
      else refresh();
    };
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }, [id, defer, refresh]);
}
