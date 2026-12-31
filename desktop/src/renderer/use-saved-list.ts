import { useCallback, useEffect, useRef, useState } from "react";

type SavedList<T> = { status: "loading" | "failed" | "ready"; items: T[] };

// Keep a failed or pending read distinct from an empty study. Closing the
// disclosure or starting a new read retires the previous response.
export function useSavedList<T>(open: boolean, read: () => Promise<T[]>) {
  const [list, setList] = useState<SavedList<T>>({ status: "loading", items: [] });
  const version = useRef(0);
  const active = useRef(false);
  const refresh = useCallback(async () => {
    if (!active.current) return;
    const request = ++version.current;
    setList({ status: "loading", items: [] });
    try {
      const items = await read();
      if (version.current === request) setList({ status: "ready", items });
    } catch {
      if (version.current === request) setList({ status: "failed", items: [] });
    }
  }, [read]);
  useEffect(() => {
    active.current = open;
    if (open) void refresh();
    return () => { active.current = false; version.current++; };
  }, [open, refresh]);
  return { ...list, refresh };
}
