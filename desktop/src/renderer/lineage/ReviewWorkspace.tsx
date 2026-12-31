import { probabilityValue } from "./probability";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowLeft, ArrowRight, Check, Redo2, Undo2 } from "lucide-react";
import type { ResearchDesktopApi } from "../../shared/research-contracts";
import type { OrganoidGraph, OrganoidNode } from "../../shared/organoidtracker";
import type { LineageEdit, LineageReview } from "../../shared/lineage-review";
import { layoutLineages, MAX_LINEAGE_NODES, type LineageLayoutEdge } from "./layout";
import { LineageTree } from "./LineageTree";
import { ReviewClock, useReviewClock } from "./ReviewClock";
import "./ReviewWorkspace.css";

type Props = {
  graph: OrganoidGraph;
  api: ResearchDesktopApi;
  host: HTMLElement | null;
  busy: boolean;
  canNavigate: boolean;
  start: number;
  onPlane: (frame: number, node: OrganoidNode) => void;
  onClearFocus?: () => void;
  onClose: () => void;
};
// Review edges are ordered by parent and child. Their array indices change on edits.
const pairKey = (from: number, to: number) => from * MAX_LINEAGE_NODES + to;
type Pick = { node: number | null; cursor: number | null; resumeFrom?: number };
type Mode = "link" | "reroute" | "division";
type Change = { mode: Mode; slots: (number | null)[]; original: [number, number] | null };
const labels = { link: "New link", reroute: "Reroute", division: "Set division" };
const linkName = (from: number, to: number) => `#${from + 1} → #${to + 1}`;

// Follow only the edit being undone or redone. The worker's pre-edit stacks
// identify the original command, even after several undo/redo cycles.
function afterHistory(pick: Pick, review: LineageReview, undo: boolean, all: boolean): Pick {
  const index = undo ? review.active.at(-1) : review.redo[0];
  const edit = index === undefined ? undefined : review.events[index]?.edit;
  if (edit?.op === "reroute") {
    const original = pairKey(edit.from, edit.to);
    const changed = pairKey(edit.new_from, edit.new_to);
    if (pick.node === null && pick.cursor === (undo ? changed : original)) {
      return { node: null, cursor: undo ? original : changed, resumeFrom: original };
    }
  }
  if (edit?.op === "link" || edit?.op === "break") {
    const key = pairKey(edit.from, edit.to);
    if (pick.cursor === key && (pick.node === null || pick.node === edit.from)) {
      const removed = (edit.op === "link") === undo;
      return { node: removed && all ? edit.from : null, cursor: key };
    }
  }
  return pick;
}

function matches(edge: LineageLayoutEdge, filter: string, accepted: ReadonlySet<number>) {
  switch (filter) {
    case "unreviewed": return !accepted.has(edge.index);
    case "branches": return edge.isDivision;
    case "gaps": return edge.isGap;
    case "low": return edge.marginalProbability !== null && edge.marginalProbability < 0.99;
    case "missing": return edge.marginalProbability === null;
    default: return true;
  }
}

function reviewQueue(links: readonly LineageLayoutEdge[], picked: Pick) {
  const position = picked.node === null && picked.cursor !== null ?
    links.findIndex(e => pairKey(e.from, e.to) === picked.cursor) : -1;
  if (position >= 0) return {
    position, edge: links[position], previous: links[position - 1], next: links[position + 1],
  };
  // A removed or reviewed pair can still locate its neighbors without becoming an edit target.
  const anchor = picked.resumeFrom ?? picked.cursor;
  const previous = anchor === null ? undefined : links.findLast(e => pairKey(e.from, e.to) < anchor);
  const next = anchor === null ? links[0] : links.find(e => pairKey(e.from, e.to) >= anchor);
  return { position, edge: undefined, previous, next };
}

function describe(edit: LineageEdit) {
  switch (edit.op) {
    case "undo": return "Undo";
    case "redo": return "Redo";
    case "link": return "Link " + linkName(edit.from, edit.to);
    case "accept": return "Accept " + linkName(edit.from, edit.to);
    case "break": return "Break " + linkName(edit.from, edit.to);
    case "reroute": return `Reroute ${linkName(edit.from, edit.to)} to ${linkName(edit.new_from, edit.new_to)}`;
    case "division": return `Division at #${edit.parent + 1} into #${edit.daughters[0] + 1} and #${edit.daughters[1] + 1}`;
  }
}

function History({ review }: { review: LineageReview }) {
  const [page, setPage] = useState(0);
  const end = Math.max(0, review.events.length - page * 20);
  const start = Math.max(0, end - 20);
  const active = new Set(review.active), next = new Set(review.redo);
  const timed = review.events.filter(e => e.review_ms !== null);
  const ms = timed.reduce((sum, e) => sum + e.review_ms!, 0);
  return <details className="lineage-history">
    <summary>History ({review.events.length})</summary>
    <p>{timed.length ? `${ms / 1000} s recorded across ${timed.length} timed actions.` : "No timed actions."}
      {" "}{review.events.length - timed.length} untimed.</p>
    <ol reversed start={end}>{review.events.slice(start, end).reverse().map((event, i) => {
      const index = end - 1 - i;
      const op = event.edit.op;
      return <li key={event.request_id}><strong>{describe(event.edit)}</strong>
        {op !== "undo" && op !== "redo" && !active.has(index) && (next.has(index) ? " (undone)" : " (earlier branch)")}
        <time dateTime={event.recorded_at}>{new Date(event.recorded_at).toLocaleString()}
          {event.review_ms !== null && `, ${event.review_ms / 1000} s`}</time>
      </li>;
    })}</ol>
    {review.events.length > 20 && <div className="lineage-actions">
      <button type="button" disabled={start === 0} onClick={() => setPage(page + 1)}>Older</button>
      <button type="button" disabled={page === 0} onClick={() => setPage(page - 1)}>Newer</button>
    </div>}
    <p>History SHA-256 <code>{review.history_sha256}</code></p>
    {review.revision > 0 && <p>Use this hash and the original graph identity to share these exact links with a permitted assistant. Edit times stay private.</p>}
  </details>;
}

function plannedEdit(change: Change | null): LineageEdit | null {
  if (!change) return null;
  const [a, b, c] = change.slots;
  if (a == null || b == null || a === b) return null;
  if (change.mode === "division") return c == null || a === c || b === c ? null :
    { op: "division", parent: a, daughters: [b, c] };
  if (change.mode === "link") return { op: "link", from: a, to: b };
  if (!change.original) return null;
  return { op: "reroute", from: change.original[0], to: change.original[1], new_from: a, new_to: b };
}

function fault(e: unknown) {
  return e instanceof Error ? e.message : "The review could not be verified. Reload the saved history.";
}

export function ReviewWorkspace({ graph, api, host, busy, canNavigate, start, onPlane, onClearFocus, onClose }: Props) {
  const binding = useMemo(() => ({
    source_id: graph.source_id, source_sha256: graph.source_sha256, graph_id: graph.id, graph_sha256: graph.graph_sha256,
  }), [graph]);
  const [review, setReview] = useState<LineageReview | null>(null);
  const [pending, setPending] = useState(false);
  const [issue, setIssue] = useState("");
  const [notice, setNotice] = useState("");
  const [change, setChange] = useState<Change | null>(null);
  const [picked, setPicked] = useState<Pick>(() => {
    const first = graph.edges[start];
    return { node: null, cursor: first ? pairKey(first[0], first[1]) : null };
  });
  const [find, setFind] = useState("");
  const [filter, setFilter] = useState("all");
  const [stale, setStale] = useState(false);
  const token = useRef(0);
  const inFlight = useRef(false);
  const located = useRef<number | null>(null);
  const queue = useRef<HTMLDivElement>(null);
  const filterInput = useRef<HTMLSelectElement>(null);
  const resumeQueue = useRef(false);
  const clock = useReviewClock();
  const reload = useCallback(async () => {
    const id = ++token.current;
    inFlight.current = true;
    setPending(true); setIssue(""); setNotice(""); setChange(null);
    try {
      const saved = await api.lineageReview!(binding);
      if (token.current === id) { setReview(saved); setStale(false); }
    } catch (error) {
      if (token.current === id) { setIssue(fault(error)); setStale(true); }
    } finally {
      if (token.current === id) { inFlight.current = false; setPending(false); }
    }
  }, [api, binding]);
  useEffect(() => {
    void reload();
    return () => { token.current++; };
  }, [reload]);
  useEffect(() => () => onClearFocus?.(), [onClearFocus]);
  const disabled = pending || busy || stale || !review;
  const state = useMemo(() => {
    if (!review) return null;
    try {
      const layout = layoutLineages({ ...graph, edges: review.edges }, graph.elapsed_s);
      const byPair = new Map(layout.edges.map(e => [pairKey(e.from, e.to), e.index]));
      const accepted = new Set<number>();
      for (const [a,b] of review.accepted) {
        const id = byPair.get(pairKey(a, b));
        if (id === undefined) throw new Error("A reviewed link is missing.");
        accepted.add(id);
      }
      return { layout, byPair, accepted };
    } catch (e) { return { error: fault(e) }; }
  }, [review, graph]);
  const filtered = useMemo(() => {
    if (!state?.layout) return [];
    return state.layout.edges.filter(e => matches(e, filter, state.accepted));
  }, [filter, state]);
  const { position, edge, next, previous } = useMemo(() => reviewQueue(filtered, picked), [filtered, picked]);
  const selectedNode = filter === "all" || filtered.length ? picked.node : null;
  const primary = edge?.from ?? selectedNode;
  useEffect(() => {
    if (located.current === null || located.current === primary || located.current === edge?.to) return;
    located.current = null;
    onClearFocus?.();
  }, [primary, edge, onClearFocus]);
  // Restore keyboard navigation in the same commit that removes the action.
  useLayoutEffect(() => {
    if (pending || !resumeQueue.current) return;
    resumeQueue.current = false;
    // Only recover focus if the action disappeared or was disabled during the write.
    if (document.activeElement === document.body || document.activeElement?.matches(":disabled"))
      (filtered.length ? queue.current : filterInput.current)?.focus();
  }, [pending, review, filtered]);
  async function commit(edit: LineageEdit) {
    if (!review || disabled || inFlight.current) return;
    const id = ++token.current;
    inFlight.current = true;
    resumeQueue.current = !!document.activeElement?.matches(".lineage-selection button, .lineage-change button");
    clock.pause();
    setPending(true); setIssue(""); setNotice("");
    try {
      const expected = { revision: review.revision, history_sha256: review.history_sha256 };
      const action = { edit, request_id: crypto.randomUUID().replaceAll("-", ""), review_ms: clock.read() };
      const result = await api.appendLineageEdit!(binding, expected, action);
      if (token.current !== id) return;
      setReview(result); setChange(null); clock.reset();
      if (edit.op === "undo" || edit.op === "redo")
        setPicked(previous => afterHistory(previous, review, edit.op === "undo", filter === "all"));
      if (edit.op === "link") setPicked({ node: null, cursor: pairKey(edit.from, edit.to),
        resumeFrom: picked.cursor ?? undefined });
      if (edit.op === "reroute") setPicked({ node: null, cursor: pairKey(edit.new_from, edit.new_to),
        resumeFrom: pairKey(edit.from, edit.to) });
      if (edit.op === "break" || edit.op === "division") {
        const parent = edit.op === "division" ? edit.parent : edit.from;
        setPicked({ node: filter === "all" ? parent : null, cursor: picked.cursor });
      }
      setNotice(`Saved revision ${result.revision}. ${describe(edit)}.`);
    } catch (error) {
      if (token.current === id) {
        // A lost response can mean the write succeeded. Reconcile the authoritative
        // record before allowing a second edit or displacement of a different link.
        try {
          const latest = await api.lineageReview!(binding);
          if (token.current !== id) return;
          const moved = latest.history_sha256 !== review.history_sha256;
          if (moved) { setReview(latest); setChange(null); clock.reset(); }
          setIssue(moved ? `The history changed. Check saved revision ${latest.revision} before continuing.` : fault(error));
        } catch {
          if (token.current === id) { setStale(true); setIssue("Connection lost. Reload before editing again."); }
        }
      }
    } finally {
      if (token.current === id) { inFlight.current = false; setPending(false); }
    }
  }
  async function exportAudit() {
    if (disabled || inFlight.current || !review) return;
    const id = ++token.current;
    inFlight.current = true;
    setPending(true); setIssue(""); setNotice("");
    try {
      const receipt = await api.exportLineageAudit!(binding, { revision: review.revision, history_sha256: review.history_sha256 });
      if (id === token.current && receipt) setNotice(`Exported revision ${review.revision} with its full history. SHA-256 ${receipt.sha256}`);
    } catch (e) { if (id === token.current) setIssue(fault(e)); }
    finally { if (id === token.current) { inFlight.current = false; setPending(false); } }
  }

  const top = <div className="lineage-actions">
    <button type="button" disabled={pending} onClick={onClose}>Original graph</button>
    <button type="button" disabled={busy || pending} onClick={() => { clock.reset(); void reload(); }}>Reload review</button>
  </div>;
  if (!review || !state?.layout) return <section className="lineage-review" aria-label="Review links">
    {top}
    {pending && <p role="status">Opening saved lineage…</p>}
    {(state?.error || issue) && <p role="alert">{state?.error || issue}</p>}
  </section>;
  const { layout, accepted, byPair } = state;
  const node = primary === null ? null : layout.nodes[primary];
  const locate = (n: number) => {
    if (!canNavigate || disabled) return;
    located.current = n;
    onPlane(layout.nodes[n].frame, graph.nodes[n]);
  };
  const go = (n: number) => {
    if (disabled) return;
    if (!filtered.length) setFilter("all");
    setPicked({ node: n, cursor: picked.cursor });
    locate(n);
  };
  const selectEdge = (i: number) => {
    if (disabled) return;
    const e = layout.edges[i];
    if (!matches(e, filter, accepted)) setFilter("all");
    setPicked({ node: null, cursor: pairKey(e.from, e.to) });
    locate(e.from);
  };
  const step = (target: LineageLayoutEdge | undefined) => {
    if (disabled || !target) return;
    // Keep arrow navigation available when the focused button reaches its limit.
    if ((target === filtered[0] || target === filtered.at(-1)) && queue.current?.contains(document.activeElement))
      queue.current.focus({ preventScroll: true });
    selectEdge(target.index);
  };
  const tree = <LineageTree layout={layout} acceptedEdges={accepted} selectedNode={selectedNode}
    selectedEdge={edge?.index ?? null} onSelectNode={go} onSelectEdge={selectEdge} />;
  const navId = Number(find);
  const draft = plannedEdit(change);
  const problem = (() => {
    if (!change || !draft) return "";
    const [parent, ...targets] = change.slots as number[];
    const startNode = layout.nodes[parent];
    const willReplace = change.mode === "division";
    const old = change.original;
    if (targets.some(id => layout.nodes[id].frame <= startNode.frame)) return "Choose a later frame for each child.";
    if (targets.some(id => layout.nodes[id].parentIndex !== null &&
        !(willReplace && layout.nodes[id].parentIndex === parent) && old?.[1] !== id))
      return "This child already has a parent. Break or reroute that link first.";
    if (willReplace && targets.every(id => startNode.children.includes(id) &&
        accepted.has(byPair.get(pairKey(parent, id))!))) return "Both daughters are already reviewed.";
    if (!willReplace && startNode.children.length >= 2 && old?.[0] !== parent) return "This node already has two daughters.";
    if (old && old[0] === parent && old[1] === targets[0]) return "Choose a different parent or child.";
    return "";
  })();
  const begin = (mode: Mode) => {
    setIssue(""); setNotice("");
    setChange({ mode, slots: mode === "division" ? [primary, null, null] : [primary, null],
      original: mode === "reroute" && edge ? [edge.from, edge.to] : null });
  };
  const canEdit = !disabled && review.events.length < 10_000;
  const selected = edge ? [edge.from, edge.to] : primary === null ? [] : [primary];
  const ids = (n: number) => `#${n + 1} at frame ${layout.nodes[n].frame + 1}`;
  const count = `${filtered.length} matching ${filtered.length === 1 ? "link" : "links"}`;
  const progress = edge ? `Link ${position + 1} of ${filtered.length}` :
    !layout.edges.length ? "No links. Select a node to create one." :
    !filtered.length && filter === "unreviewed" ? "All links reviewed." :
    !filtered.length ? "No links match. Choose another filter." :
    node ? count : `${count}. Choose ${previous && next ? "Previous or Next" : next ? "Next" : "Previous"}.`;
  return <section className="lineage-review" aria-label="Review links" aria-busy={pending}>
    {host ? createPortal(tree, host) : <div className="lineage-embedded">{tree}</div>}
    <div className="lineage-head"><h4>Review links</h4><span>Revision {review.revision}</span></div>
    {top}
    <p>Review copy {graph.id.slice(0, 10)}. The original stays intact.</p>
    <div className="lineage-counts">
      <span><strong>{layout.families.length.toLocaleString()}</strong> {layout.families.length === 1 ? "family" : "families"}</span>
      <span><strong>{layout.divisions.length.toLocaleString()}</strong> {layout.divisions.length === 1 ? "division" : "divisions"}</span>
      <span><strong>{review.gaps.length.toLocaleString()}</strong> {review.gaps.length === 1 ? "gap" : "gaps"}</span>
      <span><strong>{accepted.size.toLocaleString()} of {review.edges.length.toLocaleString()}</strong> reviewed</span>
    </div>
    <p>{graph.elapsed_s ? "Measured frame times from OME Plane DeltaT" : `Uniform interval of ${graph.interval_s} s`}</p>
    <div className="lineage-actions">
      <button type="button" disabled={!canEdit || !review.active.length || !!change} onClick={() => void commit({ op: "undo" })}><Undo2 />Undo</button>
      <button type="button" disabled={!canEdit || !review.redo.length || !!change} onClick={() => void commit({ op: "redo" })}><Redo2 />Redo</button>
      <button type="button" disabled={disabled || !!change} onClick={() => void exportAudit()}>Export audit…</button>
    </div>
    {review.events.length >= 10_000 && <p role="alert">History is full. Export all 10,000 recorded actions here.</p>}
    {issue && <p role="alert">{issue}</p>}
    {notice && <p role="status">{notice}</p>}
    <fieldset className="lineage-navigate" disabled={disabled}>
      <legend>Find a link</legend>
      <div className="lineage-actions">
        <select ref={filterInput} aria-label="Links to review" value={filter} disabled={!!change} onChange={e => {
          const value = e.target.value;
          setFilter(value);
          if (!edge || !matches(edge, value, accepted)) setPicked({ node: null, cursor: null });
        }}>
          <option value="all">All links</option>
          <option value="unreviewed">Unreviewed</option>
          <option value="branches">Daughters</option>
          <option value="gaps">Frame gaps</option>
          <option value="low">Marginal below 0.99</option>
          <option value="missing">No marginal value</option>
        </select>
        <div className="lineage-actions lineage-steps" role="group" aria-label="Review link navigation"
          ref={queue} tabIndex={-1} aria-keyshortcuts="ArrowLeft ArrowRight Home End" onKeyDown={event => {
            if (disabled || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
                event.nativeEvent.isComposing) return;
            const { key } = event;
            if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(key)) return;
            event.preventDefault();
            event.stopPropagation();
            step(key === "ArrowLeft" ? previous : key === "ArrowRight" ? next : key === "Home" ? filtered[0] : filtered.at(-1));
          }}>
          <button type="button" aria-label="Previous review link" aria-keyshortcuts="ArrowLeft" title="Previous link (←)"
            disabled={!previous} onClick={() => step(previous)}><ArrowLeft /></button>
          <button type="button" aria-label="Next review link" aria-keyshortcuts="ArrowRight" title="Next link (→)"
            disabled={!next} onClick={() => step(next)}><ArrowRight /></button>
        </div>
      </div>
      <p role="status" aria-atomic="true">{progress}</p>
      {filter === "low" && <p>This threshold prioritizes inspection and does not establish an error.</p>}
      <form className="lineage-actions" onSubmit={e => {
        e.preventDefault();
        if (Number.isInteger(navId) && navId >= 1 && navId <= graph.nodes.length) go(navId - 1);
      }}>
        <input type="number" min="1" max={graph.nodes.length} step="1" placeholder="Node number"
          aria-label="Node number" value={find} onChange={e => setFind(e.target.value)} />
        <button type="submit" disabled={!Number.isInteger(navId) || navId < 1 || navId > graph.nodes.length}>Find node</button>
      </form>
    </fieldset>
    {node && primary !== null && <div className="lineage-selection">
      <h4>{edge ? linkName(edge.from, edge.to) : `Node #${primary + 1}`}</h4>
      <p>Family {node.familyIndex + 1}, generation {node.generation + 1}
        {edge && `, ${edge.durationSeconds} s${edge.isGap ? ` across ${edge.frameDelta} frames` : ""}`}</p>
      {selected.map(n => {
        const label = edge ? `${n === edge.from ? "Parent" : "Child"} ${ids(n)}` : ids(n);
        const time = `${layout.nodes[n].seconds} s`;
        const xyz = `XYZ ${graph.nodes[n].slice(1).join(", ")} px`;
        return <button type="button" key={n} className="lineage-location" disabled={!canNavigate || disabled}
          onClick={() => locate(n)} aria-label={`Show node ${n + 1} on image`} aria-description={`${label}, ${time}, ${xyz}`}>
          <strong>{label}</strong><span>{time}</span>
          <span>{xyz}</span>
        </button>;
      })}
      {!canNavigate && <p>Return to the source plane to locate nodes.</p>}
      {edge && <div className="lineage-probability" role="group" aria-label="Reported probabilities">
        <span>Link {probabilityValue(edge.linkProbability, "Link probability")}</span>
        <span>Marginal {probabilityValue(edge.marginalProbability, "Marginal probability")}</span>
        {accepted.has(edge.index) && <span className="lineage-accepted"><Check aria-hidden="true" />Reviewed</span>}
      </div>}
      {!edge && <div className="lineage-actions">
        {node.parentEdgeIndex !== null && <button type="button" disabled={disabled} onClick={() => selectEdge(node.parentEdgeIndex!)}>Incoming link</button>}
        {node.childEdgeIndices.map(i => <button key={i} type="button" disabled={disabled} onClick={() => selectEdge(i)}>To #{layout.edges[i].to + 1}</button>)}
      </div>}
      {!change && <div className="lineage-actions">
        {edge && <>
          <button type="button" disabled={!canEdit || accepted.has(edge.index)}
            onClick={() => void commit({ op: "accept", from: edge.from, to: edge.to })}><Check />Accept link</button>
          <button type="button" disabled={!canEdit} onClick={() => void commit({ op: "break", from: edge.from, to: edge.to })}>Break link</button>
        </>}
        {(["link", "reroute", "division"] as const).map(mode => (mode !== "reroute" || edge) &&
          <button key={mode} type="button" disabled={!canEdit} onClick={() => begin(mode)}>{labels[mode]}…</button>)}
      </div>}
    </div>}
    {change && primary !== null && <fieldset className="lineage-change" disabled={!canEdit}>
      <legend>{labels[change.mode]}</legend>
      {change.original && <p>Replaces {linkName(...change.original)} in one edit.</p>}
      <p>Pick a node in the tree or enter its number above, then assign it here.</p>
      {change.slots.map((v, i) => {
        const name = i === 0 ? "Parent" : change.mode === "division" ? `Daughter ${i}` : "Child";
        return <div key={name} className="lineage-slot">
          <span>{name}<strong>{v === null ? "Choose node" : ids(v)}</strong></span>
          <button type="button" disabled={v === primary} aria-label={`Assign selected node as ${name}`}
            onClick={() => setChange({ ...change, slots: change.slots.with(i, primary) })}>Use #{primary + 1}</button>
        </div>;
      })}
      {change.mode === "division" && change.slots[0] !== null && <p>
        Current children {layout.nodes[change.slots[0]].children.map(id => "#" + (id + 1)).join(", ") || "none"}.
        This replaces this parent’s outgoing links with both daughters.</p>}
      {problem && <p role="alert">{problem}</p>}
      {draft && !problem && <p>{describe(draft)}. {change.slots.slice(1).some(id => layout.nodes[id!].frame > layout.nodes[change.slots[0]!].frame + 1) &&
        "This creates a gap without inventing observations."}</p>}
      <div className="lineage-actions">
        <button type="button" disabled={!draft || !!problem} onClick={() => draft && void commit(draft)}>Save edit</button>
        <button type="button" onClick={() => setChange(null)}>Cancel</button>
      </div>
    </fieldset>}
    {review.redo.length > 0 && <p>A new change keeps the earlier history and ends this redo branch.</p>}
    <ReviewClock clock={clock} disabled={!canEdit} />
    <History key={review.history_sha256} review={review}/>
  </section>;
}
