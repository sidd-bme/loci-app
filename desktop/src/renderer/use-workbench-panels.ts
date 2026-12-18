import { useCallback, useLayoutEffect, useState, type SetStateAction } from "react";

type Panel = "sources" | "tools";
type Panels = {
  compact: boolean;
  active: Panel | null;
  wide: Record<Panel, boolean>;
};

function changePanel(current: Panels, panel: Panel, action: SetStateAction<boolean>): Panels {
  const hidden = current.compact ? current.active !== panel : !current.wide[panel];
  const next = typeof action === "function" ? action(hidden) : action;
  if (next === hidden) return current;
  return current.compact
    ? { ...current, active: next ? null : panel }
    : { ...current, wide: { ...current.wide, [panel]: !next } };
}

/** A snapped Windows view starts with the image. Keep wide preferences and
 * mounted controls intact so returning to the previous layout preserves drafts. */
export function useWorkbenchPanels() {
  const [state, set] = useState<Panels>({
    compact: false, active: null, wide: { sources: true, tools: true },
  });
  useLayoutEffect(() => {
    if (window.loci?.platform !== "win32" || !window.matchMedia) return;
    const size = window.matchMedia("(min-width: 580px) and (max-width: 979px)");
    function sync() {
      const compact = size.matches;
      const focus = document.activeElement;
      const active = focus?.closest("#research-tools-pane") ? "tools"
        : focus?.closest("#research-image-list") ? "sources" : null;
      set(old => old.compact === compact ? old : { ...old, compact, active });
    }
    sync();
    size.addEventListener("change", sync);
    return () => size.removeEventListener("change", sync);
  }, []);
  const setSourcesHidden = useCallback((action: SetStateAction<boolean>) =>
    set(old => changePanel(old, "sources", action)), []);
  const setToolsHidden = useCallback((action: SetStateAction<boolean>) =>
    set(old => changePanel(old, "tools", action)), []);
  return {
    compactPanels: state.compact,
    sourcesHidden: state.compact ? state.active !== "sources" : !state.wide.sources,
    toolsHidden: state.compact ? state.active !== "tools" : !state.wide.tools,
    setSourcesHidden, setToolsHidden,
  };
}
