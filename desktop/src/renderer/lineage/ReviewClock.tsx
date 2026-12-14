import { useEffect, useRef, useState } from "react";

type Reading = { started: number | null; recorded: number; enabled: boolean };
function total(value: Reading) {
  return value.recorded + (value.started === null ? 0 : Math.max(0, performance.now() - value.started));
}

export function useReviewClock() {
  const value = useRef<Reading>({ started: null, recorded: 0, enabled: false });
  const [mode, setMode] = useState<"off" | "timing" | "paused">("off");
  function pause() {
    const v = value.current;
    if (v.started !== null) {
      v.recorded = total(v);
      v.started = null;
      setMode("paused");
    }
  }
  useEffect(() => {
    const visibility = () => { if (document.hidden) pause(); };
    window.addEventListener("blur", pause);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      window.removeEventListener("blur", pause);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, []);
  const read = () => value.current.enabled ? Math.round(total(value.current)) : null;
  return {
    mode, read,
    pause,
    resume: () => {
      const v = value.current;
      if (v.started !== null || document.hidden) return;
      v.enabled = true;
      v.started = performance.now();
      setMode("timing");
    },
    reset: () => {
      value.current = { started: null, recorded: 0, enabled: false };
      setMode("off");
    },
  };
}

export function ReviewClock({ clock, disabled }: { clock: ReturnType<typeof useReviewClock>; disabled: boolean }) {
  const [, redraw] = useState(0);
  useEffect(() => {
    if (clock.mode !== "timing") return;
    const timer = window.setInterval(() => redraw(n => n + 1), 500);
    return () => window.clearInterval(timer);
  }, [clock.mode]);
  const elapsed = clock.read();
  return <div className="lineage-clock">
    <button type="button" disabled={disabled} onClick={clock.mode === "timing" ? clock.pause : clock.resume}>
      {clock.mode === "timing" ? "Pause timer" : clock.mode === "paused" ? "Resume timer" : "Time next edit"}
    </button>
    {elapsed !== null && <><span>{Math.floor(elapsed / 1000)} s</span>
      <button type="button" disabled={disabled} onClick={clock.reset}>Discard time</button></>}
    <p>{elapsed !== null ? "Pauses on window blur. Time is saved with the next edit." :
      "Optional. Use the timer to record time spent correcting a link."}</p>
  </div>;
}
