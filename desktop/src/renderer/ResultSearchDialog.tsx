import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowRight, ChevronLeft, ChevronRight, RotateCcw, Search, X } from "lucide-react";
import type { ResearchDesktopApi, ResearchResult, ResearchSnapshot, ResearchWorkspaceChange } from "../shared/research-contracts";
import {
  SEARCH_PAGE_SIZE, checkedResultPage, resultQuery,
  type ResultHit, type ResultPage, type ResultQuery, type ReviewFilter, type SearchCursor,
} from "../shared/result-search";
import "./ResultSearchDialog.css";

type Filters = Pick<ResultQuery, "visibility" | "disposition" | "query" | "source_id">;
const defaults: Filters = { visibility: "visible", disposition: "all", query: "", source_id: null };
const states = { all: "Any review state", pending: "Pending", reviewed: "Reviewed", excluded: "Excluded" };
const stale = "These results changed. Refresh to search the current study.";
const scopeChanged = "Current image changed. Showing all images.";
const MAX_QUERY_LENGTH = 120;
const MAX_QUERY_TERMS = 20;
const date = new Intl.DateTimeFormat(undefined, {
  day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit",
});

function normalizeQuerySeparators(value: string): string {
  return value.replace(/[\t\r\n]+/gu, (separator, offset: number) =>
    offset === 0 || offset + separator.length === value.length ? "" : " ");
}

function queryValidationError(value: string): string {
  if (/\p{Cc}/u.test(value))
    return "Remove unsupported control characters from the search text, or clear the search.";
  if (value.length > MAX_QUERY_LENGTH)
    return `Use up to ${MAX_QUERY_LENGTH} characters. Shorten or clear the search.`;
  const trimmed = value.normalize("NFKC").trim();
  if (trimmed && trimmed.split(/\s+/u).length > MAX_QUERY_TERMS)
    return `Use up to ${MAX_QUERY_TERMS} search terms. Shorten or clear the search.`;
  return "";
}

export type SearchNavigation = {
  onClose: () => void;
  onInspect: (item: ResearchResult) => Promise<void>;
  onRefresh: () => Promise<void>;
};
type Props = SearchNavigation & {
  api: Pick<ResearchDesktopApi, "searchResults" | "cancelResultSearch">;
  snapshot: ResearchSnapshot;
  sourceId: string | null;
  disabled: boolean;
  restore?: (request: ResearchWorkspaceChange) => Promise<boolean>;
};

type Request = { filters: Filters; trail: SearchCursor[]; window?: string };
type Response = { request: Request; page?: ResultPage; error?: string };

function index(snapshot: ResearchSnapshot) {
  const sources = new Map(snapshot.sources.map(item => [item.id, item]));
  const closed = new Map(snapshot.workspace?.closed_sources.map(item => [item.id, item]));
  const visible = new Map(snapshot.results.map(item => [item.id, item]));
  const hidden = new Map(snapshot.workspace?.hidden_results.map(item => [item.id, item]));
  return (hit: ResultHit, cleared: boolean) => {
    const item = (cleared ? hidden : visible).get(hit.id);
    const source = sources.get(hit.source_id) ?? (cleared ? closed.get(hit.source_id) : undefined);
    // Never substitute a newer run with the same title or rely on display hashes.
    if (!item || !source || item.revision_hash !== hit.revision_hash || item.source_id !== source.id ||
        source.sha256 !== hit.source_sha256 || item.source_sha256 !== source.sha256 ||
        item.kind !== hit.kind || item.created_at !== hit.created_at || (item.parent_id ?? null) !== hit.parent_id ||
        (item.review?.disposition ?? "pending") !== hit.disposition || (item.method_label && item.method_label !== hit.method_label))
      return null;
    return { hit, item, source, reopen: closed.has(source.id) };
  };
}

export function ResultSearchDialog({ api, snapshot, sourceId, disabled, onClose, onInspect, onRefresh, restore }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const title = useId();
  const [request, setRequest] = useState<Request>({ filters: defaults, trail: [] });
  const [response, setResponse] = useState<Response>();
  const [opening, setOpening] = useState(false);
  const [issue, setIssue] = useState("");
  const [active, setActive] = useState(0);
  const [record, setRecord] = useState(false);
  const [refreshPending, setRefreshPending] = useState(false);
  const [scopeNotice, setScopeNotice] = useState("");
  const refreshSettled = useRef(true);
  const pendingCaret = useRef<number | null>(null);
  const [pasteTooLarge, setPasteTooLarge] = useState(false);
  const project = snapshot.project.project_id;
  const initialSource = useRef(sourceId).current;
  const revision = snapshot.workspace?.revision ?? 0;
  const { filters, trail } = request;
  const cleared = filters.visibility === "hidden";
  const sourceDrifted = !!filters.source_id && (filters.source_id !== sourceId || sourceId !== initialSource);
  const queryError = pasteTooLarge
    ? "Paste a shorter selection of up to 120 characters. Your search text is unchanged."
    : queryValidationError(filters.query);
  const find = useMemo(() => index(snapshot),
    [snapshot.results, snapshot.sources, snapshot.workspace?.closed_sources, snapshot.workspace?.hidden_results]);
  const page = response?.request === request ? response.page : undefined;
  const rows = page?.items.map(hit => find(hit, cleared)) ?? [];
  const changed = !!page && (page.project_id !== project || page.workspace_revision !== revision ||
    sourceDrifted || rows.some(row => !row));
  const error = issue || queryError || (changed ? stale : response?.request === request ? response.error : "");
  const invalidQuery = !issue && !!queryError;
  const pending = refreshPending || (!page && !error);
  const locked = opening || disabled;
  const selected = rows[active];
  const start = trail.length * SEARCH_PAGE_SIZE;
  const filter = (updates: Partial<Filters>) => {
    refreshSettled.current = true;
    setPasteTooLarge(false);
    setIssue("");
    setScopeNotice("");
    setRequest({ filters: { ...filters, ...updates }, trail: [] });
  };
  const run = async (work: () => Promise<void>) => {
    if (locked) return;
    setOpening(true);
    setIssue("");
    try { await work(); }
    catch (failure) { setIssue(failure instanceof Error ? failure.message : "Could not open this result. Refresh to try again."); }
    finally { setOpening(false); }
  };
  const choose = (position: number) => {
    const row = rows[position];
    if (!row || locked || error || pending || !page) return;
    void run(async () => {
      if (cleared) {
        if (!restore) return;
        const ok = await restore({
          expected_revision: page.workspace_revision,
          sources: row.reopen ? [{ id: row.source.id, sha256: row.source.sha256, visible: true }] : [],
          results: [{ id: row.item.id, revision_hash: row.item.revision_hash, visible: true }],
        });
        if (!ok) { setIssue("This result could not be restored. Refresh to check the working list."); return; }
      } else {
        await onInspect(row.item);
      }
      onClose();
    });
  };

  useLayoutEffect(() => {
    const shell = dialog.current!;
    const previous = document.activeElement;
    shell.showModal();
    input.current?.focus();
    return () => {
      shell.close();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true });
    };
  }, []);

  useLayoutEffect(() => {
    if (!refreshPending) {
      if (!refreshSettled.current && sourceDrifted) {
        refreshSettled.current = true;
        setIssue("");
        setScopeNotice(scopeChanged);
        setRequest({ filters: { ...filters, source_id: null }, trail: [] });
      }
      return;
    }
    setRefreshPending(false);
    setIssue("");
    if (sourceDrifted) {
      refreshSettled.current = true;
      setScopeNotice(scopeChanged);
      setRequest({ filters: { ...filters, source_id: null }, trail: [] });
      return;
    }
    setScopeNotice("");
    setRequest({ filters, trail: [] });
  }, [refreshPending, sourceDrifted, filters]);

  useEffect(() => {
    if (!refreshPending && page && !changed && !error) refreshSettled.current = true;
  }, [refreshPending, page, changed, error]);

  useLayoutEffect(() => {
    if (pendingCaret.current === null) return;
    const position = pendingCaret.current;
    pendingCaret.current = null;
    try { input.current?.setSelectionRange(position, position); } catch { /* Ignore non-selectable inputs. */ }
  }, [filters.query]);

  useEffect(() => {
    if (queryError) return;
    if (!api.searchResults || !project) { setResponse({ request, error: "Reopen the study to load its result index." }); return; }
    const id = crypto.randomUUID().replaceAll("-", "");
    const query: ResultQuery = {
      ...request.filters, project_id: project, cursor: request.trail.at(-1) ?? null, limit: SEARCH_PAGE_SIZE,
    };
    let alive = true;
    let outstanding = false;
    const search = async () => {
      try {
        resultQuery(query);
        outstanding = true;
        const result = await api.searchResults!(id, query);
        if (!alive) return;
        const next = checkedResultPage(result, query);
        if (request.window && next.window !== request.window) throw new Error(stale);
        setResponse({ request, page: next });
      } catch {
        if (alive) setResponse({ request, error: queryValidationError(query.query) ||
          (request.window ? stale : "Could not read the saved results. Refresh the study and try again.") });
      } finally { outstanding = false; }
    };
    const timer = window.setTimeout(() => void search(), request.filters.query && !request.trail.length ? 180 : 0);
    return () => {
      alive = false;
      window.clearTimeout(timer);
      if (outstanding) void api.cancelResultSearch?.(id).catch(() => undefined);
    };
  }, [api, project, request, queryError]);

  useLayoutEffect(() => {
    setActive(0);
    setRecord(false);
    if (list.current) list.current.scrollTop = 0;
  }, [request]);

  const refresh = () => void run(async () => {
    await onRefresh();
    refreshSettled.current = false;
    setRefreshPending(true);
  });
  const move = (position: number) => {
    const next = Math.max(0, Math.min(rows.length - 1, position));
    list.current?.querySelectorAll("button")[next]?.focus();
  };
  const action = cleared ? selected?.reopen ? "Reopen image and restore" : "Restore result" : "Open result";
  return createPortal(<dialog ref={dialog} className="result-finder" aria-labelledby={title}
    onCancel={event => { event.preventDefault(); if (!opening) onClose(); }}
    onKeyDown={event => event.stopPropagation()}>
    <header>
      <h2 id={title}>Find saved results</h2>
      <button type="button" aria-label="Refresh study results" title="Refresh study results" disabled={locked} onClick={refresh}><RotateCcw /></button>
      <button type="button" aria-label="Close result search" disabled={opening} onClick={onClose}><X /></button>
    </header>
    <div className="finder-controls">
      <label className="finder-query">
        <Search aria-hidden="true" />
        <input ref={input} type="search" aria-label="Search saved results" aria-invalid={invalidQuery || undefined}
          maxLength={MAX_QUERY_LENGTH} placeholder="Image, method, date or revision" disabled={opening} value={filters.query}
          onChange={event => filter({ query: normalizeQuerySeparators(event.currentTarget.value) })}
          onPaste={event => {
            if (opening) return;
            const pasted = event.clipboardData?.getData("text/plain") || event.clipboardData?.getData("text");
            if (!pasted) return;
            event.preventDefault();
            // Reject whole-sheet pastes before transforming or retaining their contents.
            if (pasted.length > 4096) {
              setIssue("");
              setPasteTooLarge(true);
              return;
            }
            const target = event.currentTarget;
            const from = target.selectionStart ?? filters.query.length;
            const to = target.selectionEnd ?? from;
            const after = filters.query.slice(to);
            const next = normalizeQuerySeparators(filters.query.slice(0, from) + pasted + after);
            if (next !== filters.query) {
              pendingCaret.current = Math.max(0, next.length - after.length);
              filter({ query: next });
            } else setPasteTooLarge(false);
          }}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing || error || pending || !rows.length) return;
            if (event.key === "ArrowDown" || event.key === "Enter") { event.preventDefault(); move(0); }
          }} />
      </label>
      <select aria-label="Search in" disabled={opening} value={filters.source_id ?? ""}
        onChange={event => filter({ source_id: event.currentTarget.value || null })}>
        <option value="">All images</option>
        {initialSource && initialSource === sourceId && <option value={initialSource}>Current image</option>}
        {sourceDrifted && filters.source_id && <option value={filters.source_id} disabled>Previous image</option>}
      </select>
      <select aria-label="Review state" disabled={opening} value={filters.disposition}
        onChange={event => filter({ disposition: event.currentTarget.value as ReviewFilter })}>
        {Object.entries(states).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select>
      <select aria-label="Working list" disabled={opening} value={filters.visibility}
        onChange={event => filter({ visibility: event.currentTarget.value as Filters["visibility"] })}>
        <option value="visible">In workspace</option><option value="hidden">Cleared results</option>
      </select>
    </div>
    <div className="finder-status">
      <span role="status">{pending ? "Searching…" : error ? "Search paused" :
        rows.length === 1 && !page?.next_cursor ? start === 0 ? "1 result" : `Result ${start + 1} of ${start + 1}` :
        rows.length ? `Results ${start + 1}–${start + rows.length}${page?.next_cursor ? "" : " of " + (start + rows.length)}` : "No matches"}</span>
      <span aria-live={scopeNotice ? "polite" : undefined}>{scopeNotice || (cleared ? "Restore a result to see it in your working list." : "Newest first")}</span>
    </div>
    <div ref={list} className="finder-rows" aria-busy={pending} aria-label="Matching results" role="group">
      {error ? <div className="finder-empty"><p role="alert">{error}</p>
        {invalidQuery
          ? <button type="button" disabled={opening} onClick={() => { filter({ query: "" }); input.current?.focus(); }}>Clear search</button>
          : <button disabled={locked} onClick={refresh}><RotateCcw />Refresh study</button>}</div> :
      page && !rows.length ? <div className="finder-empty"><p>{cleared ? "No cleared results match these filters." : "No saved results match these filters."}</p>
        <button disabled={opening} onClick={() => { filter(defaults); input.current?.focus(); }}>Clear filters</button></div> :
      rows.map((row, position) => row && <button key={row.hit.id} type="button"
        className="finder-row" data-active={active === position} tabIndex={active === position ? 0 : -1}
        disabled={locked || (cleared && !restore)} aria-current={active === position || undefined}
        aria-label={`${cleared ? row.reopen ? "Select cleared result on closed image" : "Select cleared result" : "Open"} ${row.hit.method_label}, ${row.source.name}, ${states[row.hit.disposition]}, revision ${row.hit.revision_hash.slice(0, 12)}`}
        onFocus={() => setActive(position)} onClick={() => cleared ? setActive(position) : choose(position)}
        onKeyDown={event => {
          switch (event.key) {
            case "ArrowUp": if (position === 0) input.current?.focus(); else move(position - 1); break;
            case "ArrowDown": move(position + 1); break;
            case "Home": move(0); break;
            case "End": move(rows.length - 1); break;
            default: return;
          }
          event.preventDefault();
        }}>
        <span className="finder-title"><strong title={row.hit.method_label}>{row.hit.method_label}</strong>
          <span title={row.source.name}>{row.source.name}{row.reopen ? " (closed)" : ""}</span></span>
        <span className="finder-state" data-state={row.hit.disposition}>{states[row.hit.disposition]}</span>
        <span className="finder-date"><time dateTime={row.hit.created_at}
          title={row.hit.created_at}>{date.format(new Date(row.hit.created_at))}</time>
          <code>{row.hit.revision_hash.slice(0, 12)}</code></span>
        {cleared ? <RotateCcw aria-hidden="true" /> : <ArrowRight aria-hidden="true" />}
      </button>)}
    </div>
    {selected && !error && record && <div className="finder-binding">
      <span>Image</span><code>{selected.source.id}</code>
      <span>Result</span><code>{selected.item.id}</code>
      <span>Revision</span><code>{selected.item.revision_hash}</code>
      <span>Saved</span><code>{selected.item.created_at}</code>
    </div>}
    <footer>
      <button aria-label="Previous result page" disabled={!trail.length || !page || !!error || locked}
        onClick={() => setRequest({ filters, trail: trail.slice(0, -1), window: page?.window })}><ChevronLeft /></button>
      <span>Page {trail.length + 1}</span>
      <button aria-label="Next result page" disabled={!page?.next_cursor || !!error || locked}
        onClick={() => setRequest({ filters, trail: [...trail, page!.next_cursor!], window: page?.window })}><ChevronRight /></button>
      <button disabled={!selected || !!error} aria-expanded={record && !error} onClick={() => setRecord(!record)}>Record</button>
      <button disabled={!selected || !!error || locked || (cleared && !restore)} onClick={() => choose(active)}>{action}</button>
    </footer>
  </dialog>, document.body);
}
