import { useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import {
  sameDisplayTarget, type DisplayInspectorAction, type DisplayInspectorBinding,
  type DisplayInspectorLifecycle, type DisplayInspectorSnapshot, type DisplayInspectorTarget,
  type LocateLabel, type ScoreInspectorSnapshot,
} from "../shared/display-inspector-api";
import type { PreprocessInspectorEdit, PreprocessInspectorSnapshot } from "../shared/preprocess-inspector-api";
import type { PanelOpenOptions } from "../shared/panel-open-options";

type Closed = (reason: DisplayInspectorLifecycle["reason"], binding: DisplayInspectorBinding) => void;
type Candidate<Snapshot, Edit> = {
  target: DisplayInspectorTarget | null;
  snapshot: Snapshot | null;
  apply: (edit: Edit) => boolean;
  onClosed: Closed;
};

export function useDisplayInspectorOwner(
  display: Candidate<DisplayInspectorSnapshot, DisplayInspectorAction>,
  preprocess: Candidate<PreprocessInspectorSnapshot, PreprocessInspectorEdit>,
  onError: (error: string) => void,
) {
  return useInspectorOwner({ display, preprocess }, onError);
}

export function useScoreInspectorOwner(scores: Candidate<ScoreInspectorSnapshot, LocateLabel>, onError: (error: string) => void) {
  return useInspectorOwner({ scores }, onError);
}

// The table lives only as long as the scored result. Route lifecycle events to the
// component owning that kind, while native still permits just one inspector.
function useInspectorOwner(candidates: {
  display?: Candidate<DisplayInspectorSnapshot, DisplayInspectorAction>;
  preprocess?: Candidate<PreprocessInspectorSnapshot, PreprocessInspectorEdit>;
  scores?: Candidate<ScoreInspectorSnapshot, LocateLabel>;
}, onError: (error: string) => void) {
  const api = window.lociDisplayInspectorOwner;
  const live = useRef({ candidates, onError });
  const session = useRef<DisplayInspectorLifecycle | null>(null);
  const [lifecycle, setLifecycle] = useState<DisplayInspectorLifecycle | null>(null);
  const subscription = useRef(0);
  const pendingOpen = useRef(false);
  const applyingPreprocess = useRef(false);
  const currentCandidate = (kind: DisplayInspectorTarget["kind"]) => live.current.candidates[kind ?? "display"];

  useLayoutEffect(() => { live.current = { candidates, onError }; });
  useLayoutEffect(() => {
    if (!api) return;
    subscription.current++;
    const onLifecycle = api.onLifecycle((next) => {
      const { binding, status } = next;
      const candidate = currentCandidate(binding.kind);
      if (!candidate) return;
      if (status === "closed") {
        if (session.current?.binding.generation !== binding.generation) return;
        session.current = null;
        setLifecycle(null);
        candidate.onClosed(next.reason, binding);
      } else if (!sameDisplayTarget(binding, candidate.target)) {
        void api.revoke(binding).catch(() => {});
      } else {
        session.current = next;
        setLifecycle(next);
      }
    });
    const onEdit = api.onEdit(({ binding, action }) => {
      const candidate = currentCandidate(binding.kind);
      if (!candidate || session.current?.status !== "open" || binding.generation !== session.current.binding.generation ||
          !sameDisplayTarget(binding, candidate.target)) return;
      const isPreprocess = action.kind === "preprocess";
      if (isPreprocess !== (binding.kind === "preprocess") || (action.kind === "locate-label") !== (binding.kind === "scores")) return;
      // Native IPC has no React input boundary. Commit each edit before the next
      // intent, then acknowledge the exact, current owner state to Preprocess.
      let accepted = false;
      applyingPreprocess.current = isPreprocess;
      try {
        flushSync(() => {
          const { display, preprocess, scores } = live.current.candidates;
          accepted = action.kind === "preprocess" ? !!preprocess?.apply(action.edit)
            : action.kind === "locate-label" ? !!scores?.apply(action) : !!display?.apply(action);
        });
      } finally {
        applyingPreprocess.current = false;
      }
      const updated = currentCandidate(binding.kind);
      if (!updated?.snapshot || !sameDisplayTarget(binding, updated.target)) return;
      if (action.kind === "preprocess") void api.publish(binding, updated.snapshot, !accepted, action.request).catch(() => {});
      else if (!accepted) void api.publish(binding, updated.snapshot, true).catch(() => {});
    });
    return () => {
      subscription.current++;
      onLifecycle();
      onEdit();
      if (session.current) void api.revoke(session.current.binding).catch(() => {});
      session.current = null;
    };
  }, [api]);

  const active = candidates[lifecycle?.binding.kind ?? "display"];
  useLayoutEffect(() => {
    const current = session.current;
    if (!api || !current) return;
    const { binding } = current;
    const { target, snapshot } = currentCandidate(binding.kind) ?? {};
    if (!snapshot || !sameDisplayTarget(binding, target ?? null)) {
      // Fence queued edits immediately and let native close the old window.
      session.current = null;
      setLifecycle(null);
      // Native knows whether the retiring editor had an unacknowledged edit.
      const subscribed = subscription.current;
      const closed = (reason: "revoked" | "unavailable") => {
        if (subscription.current === subscribed) currentCandidate(binding.kind)?.onClosed(reason, binding);
      };
      void api.revoke(binding).then((reason) => closed(reason ?? "revoked"), () => closed("unavailable"));
    } else if (!applyingPreprocess.current) {
      void api.publish(binding, snapshot).catch(() => {
        if (binding.kind !== "scores" || session.current?.binding.generation !== binding.generation) return;
        session.current = null;
        setLifecycle(null);
        live.current.onError("The score table lost its connection. Open the table again.");
        void api.revoke(binding).catch(() => {});
      });
    }
  }, [api, active?.target, active?.snapshot, lifecycle?.binding.generation]);

  const open = (kind: DisplayInspectorTarget["kind"], options?: PanelOpenOptions) => {
    const { target, snapshot } = currentCandidate(kind) ?? {};
    if (!api || !target || !snapshot || pendingOpen.current || session.current) return;
    pendingOpen.current = true;
    const subscribed = subscription.current;
    const opening = options ? api.open(target, snapshot, options) : api.open(target, snapshot);
    void opening.then((binding) => {
      if (subscribed !== subscription.current || !sameDisplayTarget(binding, currentCandidate(kind)?.target ?? null))
        return api.revoke(binding);
    }).catch(() => {
      if (subscribed === subscription.current && sameDisplayTarget(target, currentCandidate(kind)?.target ?? null))
        live.current.onError(kind === "scores" ? "Could not open the score table."
          : kind ? "Could not open the Preprocess inspector." : "Could not open the Display inspector.");
    }).finally(() => { pendingOpen.current = false; });
  };
  const binding = lifecycle && sameDisplayTarget(lifecycle.binding, active?.target ?? null) ? lifecycle.binding : null;
  const focus = () => { if (api && binding) void api.focus(binding).catch(() => {}); };
  const dock = () => { if (api && binding) void api.dock(binding).catch(() => {}); };
  return { available: Boolean(api),
    detached: Boolean(binding && lifecycle?.status === "open"), binding, open, focus, dock };
}
