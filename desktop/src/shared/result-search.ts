/** Desktop only. These handles locate immutable results. They never authorize a scientific read. */
export const SEARCH_PAGE_SIZE = 50;
export type ReviewFilter = "all" | "pending" | "reviewed" | "excluded";
export type SearchCursor = { before: string; window: string; scope: string };
export type ResultQuery = {
  project_id: string;
  source_id: string | null;
  visibility: "visible" | "hidden";
  disposition: ReviewFilter;
  query: string;
  limit: number;
  cursor: SearchCursor | null;
};
export type ResultHit = {
  id: string;
  revision_hash: string;
  source_id: string;
  source_sha256: string;
  kind: string;
  method_label: string;
  parent_id: string | null;
  created_at: string;
  disposition: Exclude<ReviewFilter, "all">;
};
export type ResultPage = {
  project_id: string;
  workspace_revision: number;
  window: string;
  items: ResultHit[];
  next_cursor: SearchCursor | null;
};

function exact(x: unknown, keys: string): x is Record<string, unknown> {
  if (!x || typeof x !== "object" || Array.isArray(x)) return false;
  const fields = keys.split(" ");
  return Object.keys(x).length === fields.length && fields.every(k => Object.hasOwn(x, k));
}
export const searchId = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{32}$/u.test(v);
const hash = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{64}$/u.test(v);
const cursor = (v: unknown): v is SearchCursor =>
  exact(v, "before scope window") && searchId(v.before) && hash(v.scope) && hash(v.window);
const state = (v: unknown) => v === "pending" || v === "reviewed" || v === "excluded";

export function resultQuery(q: unknown): asserts q is ResultQuery {
  if (!exact(q, "project_id source_id visibility disposition query limit cursor") ||
      !searchId(q.project_id) || !(q.source_id === null || searchId(q.source_id)) ||
      (q.visibility !== "visible" && q.visibility !== "hidden") ||
      (q.disposition !== "all" && !state(q.disposition)) ||
      typeof q.query !== "string" || q.query.length > 120 || /\p{Cc}/u.test(q.query) ||
      q.query.normalize("NFKC").trim().split(/\s+/u).length > 20 ||
      typeof q.limit !== "number" || !Number.isInteger(q.limit) || q.limit < 1 || q.limit > SEARCH_PAGE_SIZE ||
      (q.cursor !== null && !cursor(q.cursor))) throw new Error("Choose a valid result search and page.");
}

export function checkedResultPage(page: unknown, q: ResultQuery): ResultPage {
  const invalid = () => new Error("The result search returned a different or incomplete page. Refresh the search.");
  if (!exact(page, "project_id workspace_revision window items next_cursor") ||
      page.project_id !== q.project_id || !hash(page.window) ||
      typeof page.workspace_revision !== "number" || !Number.isSafeInteger(page.workspace_revision) ||
      page.workspace_revision < 0 || (q.cursor && page.window !== q.cursor.window) ||
      !Array.isArray(page.items) || page.items.length > q.limit) throw invalid();
  const seen = new Set<string>();
  for (const hit of page.items as unknown[]) {
    if (!exact(hit, "id revision_hash source_id source_sha256 parent_id created_at kind method_label disposition") ||
        !searchId(hit.id) || seen.has(hit.id) || hit.id === q.cursor?.before ||
        !hash(hit.revision_hash) || !searchId(hit.source_id) || (q.source_id && hit.source_id !== q.source_id) ||
        !hash(hit.source_sha256) || (hit.parent_id !== null && !searchId(hit.parent_id)) ||
        typeof hit.created_at !== "string" || hit.created_at.length > 64 || !Number.isFinite(Date.parse(hit.created_at)) ||
        typeof hit.kind !== "string" || !/^[a-zA-Z0-9._-]{1,64}$/u.test(hit.kind) ||
        typeof hit.method_label !== "string" || !hit.method_label || hit.method_label.length > 120 ||
        /[\\/\p{Cc}]/u.test(hit.method_label) ||
        !state(hit.disposition) || (q.disposition !== "all" && hit.disposition !== q.disposition)) throw invalid();
    seen.add(hit.id);
  }
  const next = page.next_cursor;
  if (next !== null && (!cursor(next) || next.window !== page.window ||
      (q.cursor && next.scope !== q.cursor.scope) || page.items.length !== q.limit ||
      next.before !== page.items.at(-1)?.id)) throw invalid();
  return page as ResultPage;
}
