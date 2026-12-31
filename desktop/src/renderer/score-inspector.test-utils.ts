import { vi } from "vitest";
import type { DisplayInspectorApi, DisplayInspectorLifecycle, DisplayInspectorOwnerApi, DisplayInspectorState } from "../shared/display-inspector-api";

export function inspectorPair() {
  const lifecycle = new Set<Parameters<DisplayInspectorOwnerApi["onLifecycle"]>[0]>();
  const edits = new Set<Parameters<DisplayInspectorOwnerApi["onEdit"]>[0]>();
  let state!: DisplayInspectorState;
  let receive: ((value: DisplayInspectorState) => void) | undefined;
  const closed = (reason: DisplayInspectorLifecycle["reason"]) =>
    lifecycle.forEach(fn => fn({ binding: state.binding, status: "closed", reason }));
  const owner: DisplayInspectorOwnerApi = {
    open: vi.fn(async (target, snapshot) => {
      const binding = { ...target, generation: 9 };
      state = { binding, snapshot, sequence: 0 };
      lifecycle.forEach(fn => fn({ binding, status: "open" }));
      return binding;
    }),
    publish: vi.fn(async (binding, snapshot) => {
      state = { binding, snapshot, sequence: state.sequence + 1 };
      receive?.(state);
    }),
    onLifecycle: fn => { lifecycle.add(fn); return () => lifecycle.delete(fn); },
    onEdit: fn => { edits.add(fn); return () => edits.delete(fn); },
    focus: vi.fn(async () => {}), revoke: vi.fn(async () => {}), dock: vi.fn(async () => {}),
  };
  const child: DisplayInspectorApi = {
    state: async () => state,
    onState: fn => { receive = fn; return () => { receive = undefined; }; },
    edit: vi.fn(async (binding, action) => edits.forEach(fn => fn({ binding, action }))),
    dock: vi.fn(async () => closed("dock")),
  };
  vi.stubGlobal("lociDisplayInspectorOwner", owner);
  return { owner, child, closed };
}
