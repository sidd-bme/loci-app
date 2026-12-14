import type { OrganoidEdge } from "./organoidtracker";

export type LineageBinding = {
  source_id: string;
  source_sha256: string;
  graph_id: string;
  graph_sha256: string;
};
export type ReviewTip = { revision: number; history_sha256: string };
export type LineageEdit =
  | { op: "accept" | "link" | "break"; from: number; to: number }
  | { op: "reroute"; from: number; to: number; new_from: number; new_to: number }
  | { op: "division"; parent: number; daughters: [number, number] }
  | { op: "undo" | "redo" };
export type ReviewAction = { request_id: string; edit: LineageEdit; review_ms: number | null };
type Pair = [number, number];
export type ReviewEvent = ReviewAction & { before: string; recorded_at: string };
export type LineageReview = LineageBinding & ReviewTip & {
  schema: "loci.lineage-review/v1";
  events: ReviewEvent[];
  edges: OrganoidEdge[];
  accepted: Pair[];
  divisions: number[];
  gaps: Pair[];
  active: number[];
  redo: number[];
};
export type LineageReceipt = { sha256: string; bytes: number; history_sha256: string };

const exact = (value: unknown, names: string): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value) &&
  Object.keys(value).length === names.split(" ").length && names.split(" ").every(k => Object.hasOwn(value, k));
const id = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{32}$/.test(v);
const digest = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{64}$/.test(v);
const integer = (v: unknown, limit: number): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 0 && v < limit;
const node = (v: unknown): v is number => integer(v, 50_000);
const pair = (v: unknown): v is Pair =>
  Array.isArray(v) && v.length === 2 && node(v[0]) && node(v[1]) && v[0] !== v[1];
function validEdit(value: unknown): value is LineageEdit {
  if (!value || typeof value !== "object" || !Object.hasOwn(value, "op")) return false;
  const v = value as Record<string, unknown>;
  switch (v.op) {
    case "undo": case "redo": return exact(v, "op");
    case "link": case "accept": case "break":
      return exact(v, "from op to") && node(v.from) && node(v.to) && v.from !== v.to;
    case "reroute":
      return exact(v, "from new_from new_to op to") && node(v.from) && node(v.to) &&
        node(v.new_from) && node(v.new_to) && v.from !== v.to && v.new_from !== v.new_to;
    case "division": return exact(v, "daughters op parent") && node(v.parent) &&
      pair(v.daughters) && !v.daughters.includes(v.parent);
    default: return false;
  }
}

export function reviewBinding(v: unknown): asserts v is LineageBinding {
  if (!exact(v, "graph_id graph_sha256 source_id source_sha256") || !id(v.source_id) ||
      !digest(v.source_sha256) || !id(v.graph_id) || !digest(v.graph_sha256) || !v.graph_sha256.startsWith(v.graph_id))
    throw new Error("Select the exact saved graph on the linked image.");
}
export function reviewTip(v: unknown): asserts v is ReviewTip {
  if (!exact(v, "history_sha256 revision") || !integer(v.revision, 10_001) || !digest(v.history_sha256))
    throw new Error("Reload the saved lineage revision.");
}
function actionFields(v: Record<string, unknown>) {
  return id(v.request_id) && validEdit(v.edit) && (v.review_ms === null || integer(v.review_ms, 86_400_001));
}
export function reviewAction(v: unknown): asserts v is ReviewAction {
  if (!exact(v, "edit request_id review_ms") || !actionFields(v))
    throw new Error("Choose a valid lineage correction.");
}

const probability = (v: unknown) => v === null || (typeof v === "number" && v >= 0 && v <= 1);
function sequence(v: unknown, length: number, test: (item: unknown) => boolean) {
  if (!Array.isArray(v) || v.length > length) return false;
  for (const item of v) if (!test(item)) return false;
  return true;
}
export function checkedReview(v: unknown, binding: LineageBinding, prior?: ReviewTip, action?: ReviewAction): LineageReview {
  if (!exact(v, "accepted active divisions edges events gaps graph_id graph_sha256 history_sha256 redo revision schema source_id source_sha256") ||
      v.schema !== "loci.lineage-review/v1" || !digest(v.history_sha256) || !integer(v.revision, 10_001) ||
      Object.entries(binding).some(([k, value]) => v[k] !== value) ||
      !Array.isArray(v.events) || v.events.length !== v.revision ||
      !sequence(v.events, 10_000, e => exact(e, "before edit recorded_at request_id review_ms") && actionFields(e) &&
        digest(e.before) && typeof e.recorded_at === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,6})?\+00:00$/.test(e.recorded_at)) ||
      !sequence(v.edges, 50_000, e => Array.isArray(e) && e.length === 4 && node(e[0]) && node(e[1]) &&
        e[0] !== e[1] && probability(e[2]) && probability(e[3])) ||
      !sequence(v.accepted, 50_000, pair) || !sequence(v.gaps, 50_000, pair) ||
      !sequence(v.divisions, 50_000, node))
    throw new Error("The worker returned an invalid or mismatched lineage history.");
  const revision = v.revision;
  if (![v.redo, v.active].every(list => sequence(list, revision, index => integer(index, revision))))
    throw new Error("Reload the lineage undo history.");
  if (prior && action) {
    const last: ReviewEvent | undefined = v.events.at(-1);
    if (revision !== prior.revision + 1 || last?.before !== prior.history_sha256 ||
        last.request_id !== action.request_id || last.review_ms !== action.review_ms ||
        Object.entries(action.edit).some(([key, value]) =>
          JSON.stringify(last.edit[key as keyof LineageEdit]) !== JSON.stringify(value)))
      throw new Error("Reload to confirm whether the lineage action was saved.");
  }
  return v as LineageReview;
}

export function checkedReceipt(v: unknown, prior: ReviewTip): LineageReceipt {
  if (!exact(v, "bytes history_sha256 sha256") || !digest(v.sha256) || v.history_sha256 !== prior.history_sha256 ||
      !integer(v.bytes, 16 * 1024 ** 2 + 2) || v.bytes === 0)
    throw new Error("The lineage export receipt does not match the requested revision.");
  return v as LineageReceipt;
}
