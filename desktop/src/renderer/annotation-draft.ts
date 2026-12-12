import { useCallback, useState } from "react";
import type { ResearchSelection, ResearchSource } from "../shared/research-contracts";
import {
  MAX_ANNOTATION_DRAFTS, DEFAULT_ANNOTATION_DRAFT_FIELDS, annotationDraftFitsSource, annotationDraftKey,
  hasDraftFields, isAnnotationDraftData,
  type AnnotationDraftData, type AnnotationDraftFields, type AnnotationDraftMode,
} from "../shared/annotation-drafts";
import type { AnnotationTool, ImagePoint } from "./ImageViewport";

export { DEFAULT_ANNOTATION_DRAFT_FIELDS, type AnnotationDraftFields } from "../shared/annotation-drafts";

const EMPTY_POINTS: ImagePoint[] = [];
type Draft = { data: AnnotationDraftData; version: number };
type Store = {
  epoch: number; fingerprints: string; drafts: Record<string, Draft>; tools: Record<string, AnnotationTool>;
  notice: string | null; version: number;
};
export type AnnotationDraftControl = {
  key: string; fields: AnnotationDraftFields; notice: string | null;
  draft: AnnotationDraftData | null; activeKeys: ReadonlySet<string>;
  clear: () => void;
  updateFields: (fields: Partial<AnnotationDraftFields>) => void;
  captureCommit: () => () => void;
};

/** Working drafts are scoped to the live document. Local checkpoints require an explicit Keep action. */
export function useAnnotationDrafts(epoch: number, sources: ResearchSource[], source: ResearchSource | null,
  selection: Pick<ResearchSelection, "z" | "t">, mode: AnnotationDraftMode = "general") {
  const fingerprints = JSON.stringify(sources.map((item) => [item.id, item.sha256]));
  const [store, setStore] = useState<Store>(() => ({ epoch, fingerprints, drafts: {}, tools: {}, notice: null, version: 0 }));
  let current = store;
  if (store.epoch !== epoch || store.fingerprints !== fingerprints) {
    const exactSources = new Set(sources.map((item) => JSON.stringify([item.id, item.sha256])));
    current = { epoch, fingerprints, notice: null, version: store.version,
      drafts: store.epoch === epoch ? Object.fromEntries(Object.entries(store.drafts)
        .filter(([, { data }]) => exactSources.has(JSON.stringify([data.sourceId, data.sourceSha256])))) : {},
      tools: store.epoch === epoch ? Object.fromEntries(Object.entries(store.tools).filter(([key]) => {
        const [id, hash] = JSON.parse(key) as string[];
        return exactSources.has(JSON.stringify([id, hash]));
      })) : {},
    };
    // Synchronize derived identity before children can receive an old document's draft.
    setStore(current);
  }
  const sourceKey = source ? JSON.stringify([source.id, source.sha256, mode]) : "";
  const tool = current.tools[sourceKey] ?? (mode === "epidermis" ? "transect" : "navigate");
  const scope = source && tool !== "navigate" ? {
    sourceId: source.id, sourceSha256: source.sha256, mode, tool, z: selection.z, t: selection.t,
  } : null;
  const key = scope ? annotationDraftKey(scope) : "";
  const draft = current.drafts[key];
  const exactSourceStillExists = (state: Store) => state.epoch === epoch && source !== null &&
    (JSON.parse(state.fingerprints) as string[][]).some(([id, hash]) => id === source.id && hash === source.sha256);
  const setTool = useCallback((next: AnnotationTool) => {
    setStore((state) => exactSourceStillExists(state) ? { ...state, tools: { ...state.tools, [sourceKey]: next } } : state);
  }, [epoch, sourceKey]);

  const put = (state: Store, target: string, data: AnnotationDraftData): Store => {
    if (!state.drafts[target] && Object.keys(state.drafts).length >= MAX_ANNOTATION_DRAFTS)
      return { ...state, notice: "128 unfinished drafts are retained. Save or clear a draft before starting another." };
    const version = state.version + 1;
    return { ...state, notice: null, version, drafts: { ...state.drafts, [target]: { data, version } } };
  };
  const remove = (state: Store): Store => {
    if (!state.drafts[key]) return state;
    const { [key]: _removed, ...drafts } = state.drafts;
    return { ...state, drafts, notice: null };
  };
  const update = useCallback((change: (previous: AnnotationDraftData) => AnnotationDraftData) => {
    setStore((state) => {
      if (!scope || !source || !exactSourceStillExists(state)) return state;
      const previous = state.drafts[key]?.data ?? { ...scope, points: EMPTY_POINTS, fields: DEFAULT_ANNOTATION_DRAFT_FIELDS };
      const next = change(previous);
      if (next === previous) return state;
      if (!next.points.length && !hasDraftFields(next.fields)) return remove(state);
      return isAnnotationDraftData(next) && annotationDraftFitsSource(next, source) ? put(state, key, next) : state;
    });
  }, [epoch, key, source?.metadata, source?.locator_state]);
  const setPoints = useCallback((next: ImagePoint[] | ((previous: ImagePoint[]) => ImagePoint[])) => {
    update((previous) => ({
      ...previous, points: typeof next === "function" ? next(previous.points) : next,
    }));
  }, [update]);
  const updateFields = useCallback((fields: Partial<AnnotationDraftFields>) => {
    update((previous) => ({ ...previous, fields: { ...previous.fields, ...fields } }));
  }, [update]);
  const clear = useCallback(() => {
    setStore((state) => exactSourceStillExists(state) ? remove(state) : state);
  }, [epoch, key]);
  const version = draft?.version;
  const captureCommit = useCallback(() => () => {
    setStore((state) => exactSourceStillExists(state) && state.drafts[key]?.version === version ? remove(state) : state);
  }, [epoch, key, version]);
  const restore = useCallback((data: AnnotationDraftData) => {
    if (!source || data.mode !== mode || !isAnnotationDraftData(data) || !annotationDraftFitsSource(data, source)) return;
    const target = annotationDraftKey(data);
    setStore((state) => {
      if (!exactSourceStillExists(state) || state.drafts[target]) return state;
      const next = put(state, target, data);
      return next.drafts[target] ? { ...next, tools: { ...next.tools, [sourceKey]: data.tool } } : next;
    });
  }, [epoch, sourceKey, source?.metadata, source?.locator_state]);
  return {
    tool, setTool, points: draft?.data.points ?? EMPTY_POINTS, setPoints, restore,
    control: { key, fields: draft?.data.fields ?? DEFAULT_ANNOTATION_DRAFT_FIELDS, draft: draft?.data ?? null,
      activeKeys: new Set(Object.keys(current.drafts)), notice: current.notice,
      clear, updateFields, captureCommit } satisfies AnnotationDraftControl,
  };
}
