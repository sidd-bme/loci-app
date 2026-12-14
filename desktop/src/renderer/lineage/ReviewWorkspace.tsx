import { probabilityValue } from "./probability";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowLeft, ArrowRight, Check, Redo2, Undo2 } from "lucide-react";
import type { ResearchDesktopApi } from "../../shared/research-contracts";
import type { OrganoidGraph, OrganoidNode } from "../../shared/organoidtracker";
import type { LineageEdit, LineageReview } from "../../shared/lineage-review";
import { layoutLineages } from "./layout";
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
type Pick = { node: number } | { edge: readonly [number, number] };
type Mode = "link" | "reroute" | "division";
type Change = { mode: Mode; slots: (number | null)[]; original: [number, number] | null };
const labels = { link: "New link", reroute: "Reroute", division: "Set division" };
const linkName = (from: number, to: number) => `#${from + 1} → #${to + 1}`;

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
  const [picked, setPicked] = useState<Pick>(() => ({ edge: [graph.edges[start]?.[0] ?? 0, graph.edges[start]?.[1] ?? 1] }));
  const [find, setFind] = useState("");
  const [filter, setFilter] = useState("all");
  const [stale, setStale] = useState(false);
  const token = useRef(0);
  const inFlight = useRef(false);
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
      const byPair = new Map(layout.edges.map(e => [e.from * 50_000 + e.to, e.index]));
      const accepted = new Set<number>();
      for (const [a,b] of review.accepted) {
        const id = byPair.get(a * 50_000 + b);
        if (id === undefined) throw new Error("A reviewed link is missing.");
        accepted.add(id);
      }
      return { layout, byPair, accepted };
    } catch (e) { return { error: fault(e) }; }
  }, [review, graph]);
  const filtered = useMemo(() => {
    if (!state?.layout) return [];
    return state.layout.edges.filter(e => {
      if (filter === "unreviewed") return !state.accepted.has(e.index);
      if (filter === "branches") return e.isDivision;
      if (filter === "gaps") return e.isGap;
      if (filter === "low") return e.marginalProbability !== null && e.marginalProbability < 0.99;
      if (filter === "missing") return e.marginalProbability === null;
      return true;
    });
  }, [filter, state]);
  async function commit(edit: LineageEdit) {
    if (!review || disabled || inFlight.current) return;
    const id = ++token.current;
    inFlight.current = true;
    clock.pause();
    setPending(true); setIssue(""); setNotice("");
    try {
      const expected = { revision: review.revision, history_sha256: review.history_sha256 };
      const action = { edit, request_id: crypto.randomUUID().replaceAll("-", ""), review_ms: clock.read() };
      const result = await api.appendLineageEdit!(binding, expected, action);
      if (token.current !== id) return;
      setReview(result); setChange(null); clock.reset();
      if (edit.op === "link" || edit.op === "accept") setPicked({ edge: [edit.from, edit.to] });
      if (edit.op === "break") setPicked({ node: edit.from });
      if (edit.op === "division") setPicked({ node: edit.parent });
      if (edit.op === "reroute") setPicked({ edge: [edit.new_from, edit.new_to] });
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
  const index = "edge" in picked ? byPair.get(picked.edge[0] * 50_000 + picked.edge[1]) : undefined;
  const primary = "node" in picked ? picked.node : picked.edge[0];
  const node = layout.nodes[primary];
  const edge = index === undefined ? undefined : layout.edges[index];
  const position = filtered.findIndex(e => e.index === index);
  const next = filtered[position + 1], previous = filtered[position - 1];
  const go = (n: number) => {
    if (disabled) return;
    setPicked({ node: n });
    if (canNavigate) onPlane(layout.nodes[n].frame, graph.nodes[n]);
  };
  const selectEdge = (i: number) => {
    if (disabled) return;
    const e = layout.edges[i];
    setPicked({ edge: [e.from, e.to] });
    if (canNavigate) onPlane(layout.nodes[e.from].frame, graph.nodes[e.from]);
  };
  const tree = <LineageTree layout={layout} acceptedEdges={accepted} selectedNode={edge ? null : primary}
    selectedEdge={index ?? null} onSelectNode={go} onSelectEdge={selectEdge} />;
  const locate = (n: number) => {
    if (canNavigate) onPlane(layout.nodes[n].frame, graph.nodes[n]);
  };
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
        accepted.has(byPair.get(parent * 50_000 + id)!))) return "Both daughters are already reviewed.";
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
  const selected = edge ? [edge.from, edge.to] : [primary];
  const ids = (n: number) => `#${n + 1} at frame ${layout.nodes[n].frame + 1}`;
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
        <select aria-label="Links to review" value={filter} onChange={e => setFilter(e.target.value)}>
          <option value="all">All links</option>
          <option value="unreviewed">Unreviewed</option>
          <option value="branches">Daughters</option>
          <option value="gaps">Frame gaps</option>
          <option value="low">Marginal below 0.99</option>
          <option value="missing">No marginal value</option>
        </select>
        <button type="button" aria-label="Previous review link" disabled={!previous} onClick={() => selectEdge(previous.index)}><ArrowLeft /></button>
        <button type="button" aria-label="Next review link" disabled={!next} onClick={() => selectEdge(next.index)}><ArrowRight /></button>
      </div>
      <p>{position >= 0 ? `Link ${position + 1} of ${filtered.length}` : `${filtered.length} matching links`}
        {filter === "low" && ". This threshold prioritizes inspection and does not establish an error."}</p>
      <form className="lineage-actions" onSubmit={e => {
        e.preventDefault();
        if (Number.isInteger(navId) && navId >= 1 && navId <= graph.nodes.length) go(navId - 1);
      }}>
        <input type="number" min="1" max={graph.nodes.length} step="1" placeholder="Node number"
          aria-label="Node number" value={find} onChange={e => setFind(e.target.value)} />
        <button type="submit" disabled={!Number.isInteger(navId) || navId < 1 || navId > graph.nodes.length}>Find node</button>
      </form>
    </fieldset>
    <div className="lineage-selection">
      <h4>{edge ? linkName(edge.from, edge.to) : `Node #${primary + 1}`}</h4>
      <p>Family {node.familyIndex + 1}, generation {node.generation + 1}
        {edge && `, ${edge.durationSeconds} s${edge.isGap ? ` across ${edge.frameDelta} frames` : ""}`}</p>
      {selected.map(n => <button type="button" key={n} className="lineage-location" disabled={!canNavigate || disabled}
        onClick={() => locate(n)} aria-label={`Show node ${n + 1} on image`}>
        <strong>{ids(n)}</strong><span>{layout.nodes[n].seconds} s</span>
        <span>XYZ {graph.nodes[n].slice(1).join(", ")} px</span>
      </button>)}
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
    </div>
    {change && <fieldset className="lineage-change" disabled={!canEdit}>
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
