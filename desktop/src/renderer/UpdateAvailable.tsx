import { ArrowDownToLine } from "lucide-react";
import { useEffect, useState } from "react";
import type { UpdateState } from "../shared/update-api";

/** A quiet shortcut in the application header. Never interrupt an active study. */
export function UpdateAvailable({ onOpen }: { onOpen?: () => void }) {
  const [build, setBuild] = useState<number>();
  useEffect(() => {
    const api = window.lociUpdates;
    if (!api) return;
    let changed = false;
    const apply = (state: UpdateState) => setBuild(state.status === "available" ? state.release?.build : undefined);
    const unsubscribe = api.onChange((state) => { changed = true; apply(state); });
    void api.getState().then(state => { if (!changed) apply(state); }).catch(() => undefined);
    return () => { changed = true; unsubscribe(); };
  }, []);
  if (!build || !onOpen) return null;
  return <button type="button" className="shell-panel-toggle update-available"
    aria-label="Update available" title={`Loci build ${build} is available. Review update`} onClick={onOpen}>
    <ArrowDownToLine aria-hidden="true" />
  </button>;
}
