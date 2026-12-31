import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ResearchDesktopApi, ResearchResult, ResearchSource } from "../shared/research-contracts";
import type { SpotPlane } from "../shared/spotiflow";
import { researcherReviewed } from "./ResearchReviewHistory";
import { SpotAxialProfile } from "./SpotAxialProfile";
import { spotBinding } from "./spot-comparison";
import { checkedCounts, checkedOutline, labelMode, type CountDraft, type ObjectOutline, type SpotCounts } from "./spot-counts";
import { stackMarker, type StackPoint, type StackPointOverlay, type StackSurvey } from "./stack-spots";

const PAGE = 6;
const plural = (n: number, singular: string) => `${n.toLocaleString()} ${singular}${n === 1 ? "" : "s"}`;
type Location = Pick<StackPoint, "x_px" | "y_px" | "z_index">;
const identity = (r: ResearchResult) => [r.id, r.revision_hash, r.review?.event_id, r.review?.reviewed_at, r.review?.disposition];

function channelDisplay(source: ResearchSource | undefined, index: number | undefined) {
  if (typeof index !== "number") return "";
  const name = source?.metadata.channel_names?.[index];
  return name ? `Ch ${index + 1} (${name})` : `Ch ${index + 1}`;
}

export function StackSpotCounts({ api, source, detection, candidates, crossChannelCandidates = [], survey, plane, locked, draft,
  onBack, onOverlay, onBusy, onLocate, onResult, onLabels, onChoice }: {
  api: ResearchDesktopApi; source?: ResearchSource; detection: ResearchResult; candidates: ResearchResult[];
  crossChannelCandidates?: ResearchResult[];
  survey: StackSurvey; plane: SpotPlane; locked: boolean; draft?: CountDraft;
  onBack: () => void; onOverlay: (layer: StackPointOverlay | null) => void;
  onBusy: (busy: boolean) => void; onLocate: (point: Location, z?: number) => void;
  onChoice: (choice: CountDraft) => void;
  onResult: (result: ResearchResult, draft: CountDraft) => void; onLabels?: (volume: boolean) => void;
}) {
  const draftIsCrossChannel = Boolean(draft && crossChannelCandidates.some(r => r.id === draft.labels.result_id));
  const [includeCrossChannel, setIncludeCrossChannel] = useState(draftIsCrossChannel);
  const availableCandidates = useMemo(
    () => includeCrossChannel ? [...candidates, ...crossChannelCandidates] : candidates,
    [candidates, crossChannelCandidates, includeCrossChannel],
  );
  const [target, setTarget] = useState(draft?.labels.result_id ?? availableCandidates[0]?.id ?? "");
  const [reply, setReply] = useState<{ view: SpotCounts; key: string } | null>(null);
  const [pending, setPending] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [filter, setFilter] = useState("with");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const [focused, setFocused] = useState<number | null>(null);
  const [peak, setPeak] = useState<number | null>(null);
  const [outlines, setOutlines] = useState(true);
  const [outline, setOutline] = useState<ObjectOutline | null>(null);
  const [warning, setWarning] = useState("");
  const [seek, setSeek] = useState(false);
  const active = useRef(false);
  const resume = useRef(!!draft && !draft.awaitChoice);
  const back = useRef<HTMLButtonElement>(null);
  const selectedButton = useRef<HTMLButtonElement>(null);
  const keyboard = useRef(false);
  const origin = useRef<number | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const returnFocus = useRef(false);
  const locate = useRef(onLocate);
  useLayoutEffect(() => { locate.current = onLocate; });
  useLayoutEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  const selected = availableCandidates.find(r => r.id === target);
  const isCrossChannel = Boolean(selected && detection.selection && selected.selection && selected.selection.c !== detection.selection.c);
  const options = useMemo(() => {
    const names = availableCandidates.map(r => {
      const name = (!r.parent_id && r.label_import?.file_name) || r.method_label || "Labels";
      const diffChannel = detection.selection && r.selection && r.selection.c !== detection.selection.c;
      const axes = labelMode(detection, r, { allowCrossChannel: Boolean(diffChannel) }) === "volume" ? "3D" : "XY";
      const ch = diffChannel ? ` · ${channelDisplay(source, r.selection?.c)}` : "";
      return `${axes}${ch} — ${name}, ${plural(r.object_count,"object")}`;
    });
    const seen = new Set<string>(), duplicates = new Set<string>();
    for (const name of names) {
      if (seen.has(name)) duplicates.add(name);
      seen.add(name);
    }
    return names.map((name, i) => duplicates.has(name) ? `${name} (${availableCandidates[i].revision_hash.slice(0,8)})` : name);
  }, [availableCandidates, detection, source]);
  const mode = selected && labelMode(detection, selected, { allowCrossChannel: isCrossChannel });
  const key = JSON.stringify([identity(detection), selected && identity(selected)]);
  const blocked = locked || pending;
  const current = reply?.key === key ? reply.view : null;
  const points = useMemo(() => current ? survey.points.filter((_, i) =>
    focused === null || focused === current.assignments[i]) : [], [current, focused, survey]);
  const chosen = peak != null && points.find(p => p.label === peak);
  const sorted = useMemo(() => (current?.objects.slice() ?? [])
    .sort((a, b) => b.count - a.count || a.label - b.label), [current]);
  const withPeaks = useMemo(() => sorted.filter(r => r.count > 0), [sorted]);
  const filtered = useMemo(() => search ? sorted.filter(r => String(r.label) === search.trim()) :
    filter === "with" ? withPeaks : filter === "empty" ? sorted.filter(r => !r.count) : sorted,
    [filter, search, sorted, withPeaks]);
  const [spotPage, setSpotPage] = useState(0);
  const start = survey.input.selection.z, stop = survey.input.selection.z_stop!;
  const inStack = plane.z >= start && plane.z < stop;
  const showOutline = current && focused && outlines && (inStack || seek) ? focused : null;
  const z = seek ? null : mode === "footprint" ? selected!.selection!.z : plane.z;
  const visible = outline && current && outline.label_sha256 === current.labels.label_sha256 &&
    outline.labels.result_id === selected?.id && outline.object_id === showOutline && outline.z_index === z ? outline : null;

  function leave() {
    setFocused(null); setPeak(null); setSeek(false); setSpotPage(0); setOutline(null); setWarning("");
  }
  function reset() {
    leave(); setPage(0); setSearch(""); setReply(null); setError(""); setStatus("");
  }
  async function run(exporting: boolean) {
    if (blocked || !selected || !mode || (exporting && !current)) return;
    const inputs = {
      spots: spotBinding(detection),
      labels: spotBinding(selected),
      mode,
      ...(isCrossChannel ? { allow_cross_channel: true } : {}),
    };
    if (!exporting) reset();
    setPending(true); onBusy(true); setStatus(exporting ? "Exporting…" : "Checking spots and labels…");
    try {
      if (exporting && current) {
        const result = await api.execute("stack_spots_counts_export", { ...inputs, counts_sha256: current.counts_sha256 }) as
          { counts_sha256: string; peaks: number; objects: number } | null;
        if (!active.current) return;
        if (result && (result.counts_sha256 !== current.counts_sha256 || result.peaks !== current.assignments.length ||
            result.objects !== current.objects.length)) throw new Error("The export does not match these counts.");
        setStatus(result ? "Spot counts exported." : "");
      } else {
        const data = await api.execute("stack_spots_count", inputs);
        if (!active.current) return;
        const view = checkedCounts(data, survey, detection, selected, plane);
        remember(selected);
        setReply({ key, view }); setStatus("");
        setFilter(view.objects.some(r => r.count) ? "with" : "all");
      }
    } catch (err) {
      if (active.current) {
        reset(); setError(err instanceof Error ? err.message : "Check the two saved results and count again.");
      }
    } finally {
      if (active.current) setPending(false);
      onBusy(false);
    }
  }
  useEffect(() => {
    if (resume.current && !blocked && mode) { resume.current = false; void run(false); }
  }, [blocked, mode]);

  function focus(point: StackPoint) {
    setSpotPage(Math.floor(points.indexOf(point) / PAGE));
    setPeak(point.label); locate.current(point);
  }
  function chooseObject(id: number) {
    if (!current || blocked) return;
    origin.current = id;
    setFocused(id); setSpotPage(0); setOutlines(true);
    const first = survey.points[current.assignments.indexOf(id)];
    setPeak(first?.label ?? null); setSeek(!first && id > 0);
    if (first) locate.current(first);
  }
  useLayoutEffect(() => {
    if (focused !== null) back.current?.focus({ preventScroll: true });
    if (returnFocus.current) list.current?.querySelector<HTMLButtonElement>(`[data-spot-object="${origin.current}"]`)?.focus({ preventScroll: true });
    returnFocus.current = false;
  }, [focused]);
  useLayoutEffect(() => {
    if (keyboard.current && selectedButton.current) {
      selectedButton.current.focus({ preventScroll: true }); keyboard.current = false;
    }
  }, [peak, spotPage]);

  useEffect(() => {
    if (!current || !showOutline || blocked || visible) return;
    let cancelled = false;
    setWarning("");
    const request = { labels: { result_id: current.labels.result_id, revision_hash: current.labels.revision_hash },
      label_sha256: current.labels.label_sha256, object_id: showOutline, z_index: z };
    void api.execute("stack_spots_outline", request).then(raw => {
      if (cancelled) return;
      const layer = checkedOutline(raw, current, showOutline, z);
      setOutline(layer);
      if (z === null && layer.anchor_xy) {
        setSeek(false);
        locate.current({ x_px: layer.anchor_xy[0], y_px: layer.anchor_xy[1], z_index: layer.z_index });
      }
    }).catch(err => {
      if (!cancelled) setWarning(err instanceof Error ? err.message : "Could not open this object outline.");
    });
    return () => { cancelled = true; };
  }, [current, showOutline, blocked, z, visible, api]);

  useLayoutEffect(() => {
    if (!current || !inStack || blocked) { onOverlay(null); return; }
    const rows = points.filter(p => p.z_index === plane.z).map(stackMarker);
    const layer = visible?.pixels ? { label: visible.object_id, edges: visible.edges } : undefined;
    onOverlay(rows.length || layer ? {
      stack: current.counts_sha256 + "/" + focused, plane, rows, selected: peak, outline: layer,
      onPick: id => {
        const point = points.find(p => p.label === id);
        if (!point) return;
        if (focused === null) {
          const objectId = current.assignments[id-1];
          setSpotPage(Math.floor(current.assignments.slice(0,id-1).filter(n => n === objectId).length / PAGE));
          origin.current = objectId; setFocused(objectId); setPeak(id); setOutlines(true); locate.current(point);
        }
        else focus(point);
      },
    } : null);
    return () => onOverlay(null);
  }, [current, points, blocked, plane, peak, visible, focused, inStack, onOverlay]);

  function pages(n: number, index: number, change: (i: number) => void) {
    return n > PAGE && <nav className="stack-row" aria-label={focused === null ? "Object pages" : "Peak pages"}>
      <button disabled={blocked || index === 0} onClick={() => change(index-1)}>Previous</button>
      <span>{index*PAGE+1}–{Math.min(n, (index+1)*PAGE)} of {n.toLocaleString()}</span>
      <button disabled={blocked || (index+1)*PAGE >= n} onClick={() => change(index+1)}>Next</button>
    </nav>;
  }
  function returnToList() {
    returnFocus.current = true; leave();
  }
  const count = survey.points.length;
  const actions = onLabels && <div className="research-actions">
    <button disabled={blocked} onClick={() => onLabels(false)}>Add XY labels…</button>
    <button disabled={blocked} onClick={() => onLabels(true)}>Add 3D labels…</button>
  </div>;
  const needsSpots = !researcherReviewed(detection);
  const needsLabels = !researcherReviewed(selected);
  function remember(labels: ResearchResult) {
    onChoice({ spots: spotBinding(detection), labels: spotBinding(labels), awaitChoice: true });
  }
  function review(r: ResearchResult) {
    if (selected) onResult(r, { spots: spotBinding(detection), labels: spotBinding(selected) });
  }

  return <section className="research-panel stack-spots stack-pair stack-counts" aria-label="Spots by object">
    <div className="stack-row">
      <h2>Spots by object</h2>
      <button disabled={blocked} onClick={onBack}>Back to spots</button>
    </div>
    <p className="stack-note">{plural(count,"spot")} on Z {start + 1}–{stop}</p>
    {crossChannelCandidates.length > 0 && focused === null && (
      <label className="research-check">
        <input
          type="checkbox"
          checked={includeCrossChannel}
          disabled={blocked}
          onChange={e => {
            const next = e.target.checked;
            reset();
            setIncludeCrossChannel(next);
            const nextList = next ? [...candidates, ...crossChannelCandidates] : candidates;
            if (!nextList.some(r => r.id === target)) {
              setTarget(nextList[0]?.id ?? "");
            }
          }}
        />
        Include labels from other channels (same native grid)
      </label>
    )}
    {!availableCandidates.length ? <>
      <p>Use labels on this field, channel and time. Choose one plane for XY footprints or Z {start + 1}–{stop} for 3D objects.</p>
      {actions ?? <p className="stack-note">For a cropped field, use Segment &amp; measure on the same region.</p>}
    </> : <>
      <label>Object labels
        <select aria-label="Object labels" value={target} title={selected && options[availableCandidates.indexOf(selected)]}
          disabled={blocked} onChange={e => {
            const next = availableCandidates.find(r => r.id === e.target.value);
            if (next) { reset(); setTarget(next.id); remember(next); }
          }}>
          {!selected && <option value="">Choose labels</option>}
          {availableCandidates.map((r, i) => <option key={r.id} value={r.id}>{options[i]}</option>)}
        </select>
      </label>
      {actions && !current && <details><summary>Add different labels</summary>{actions}</details>}
      {selected && mode && <>
        {isCrossChannel && (
          <p className="stack-note">
            Cross-channel on shared native grid: spots {channelDisplay(source, detection.selection?.c)} (rev {detection.revision_hash.slice(0, 8)}) · labels {channelDisplay(source, selected.selection?.c)} (rev {selected.revision_hash.slice(0, 8)}). Does not establish biological co-registration.
          </p>
        )}
        <p className="stack-note">{mode === "footprint" ?
          `XY footprints from Z ${selected.selection!.z + 1} apply at every depth. Overlap cannot establish 3D containment.` :
          detection.spotiflow3d ? "Each spot uses the label at its nearest voxel." :
          "Each spot uses the label at its exact X, Y and Z."}</p>
        {!current && <button className="research-primary stack-action" disabled={blocked} onClick={() => void run(false)}>
          {mode === "volume" ? "Count in 3D" : "Count by footprint"}
        </button>}
      </>}
    </>}
    {current && !inStack && <p role="status">Z {plane.z + 1} is outside the counted range. Choose Z {start + 1}–{stop} to see overlays.</p>}
    {error && <p role="alert">{error}</p>}
    {reply && !current ? <p role="status">A result or review changed. Count again.</p> : status && <p role="status">{status}</p>}
    {current && selected && <div className="stack-review" ref={list}>
      {focused === null ? <>
        <div className="stack-row stack-totals">
          <span>{count - current.outside} of {count} in {plural(withPeaks.length,mode === "footprint" ? "footprint" : "object")} ({mode === "volume" ? "3D voxels" : `XY footprint Z ${selected.selection!.z + 1}`})</span>
          <button disabled={blocked || !current.outside} data-spot-object={0} onClick={() => chooseObject(0)}>{current.outside} outside</button>
        </div>
        <div className="stack-row">
          <select aria-label="Show objects" value={search ? "all" : filter} disabled={blocked}
            onChange={e => { setPage(0); setFilter(e.target.value); setSearch(""); }}>
            <option value="with">With spots ({withPeaks.length})</option>
            <option value="empty">No spots ({sorted.length-withPeaks.length})</option>
            <option value="all">All objects ({sorted.length})</option>
          </select>
          <input aria-label="Find object ID" type="search" placeholder="Object ID" inputMode="numeric" maxLength={10}
            disabled={blocked} value={search} onChange={e => { setPage(0); setSearch(e.target.value); }} />
        </div>
        {filtered.length ? <table aria-label="Object counts">
          <thead><tr><th>Object</th><th>Spots</th></tr></thead>
          <tbody>{filtered.slice(page*PAGE,(page+1)*PAGE).map(o =>
            <tr key={o.label}>
              <th scope="row" colSpan={2}>
                <button className="stack-object-row" disabled={blocked} aria-label={`Object ${o.label}, ${plural(o.count,"spot")}`}
                  data-spot-object={o.label} onClick={() => chooseObject(o.label)}>
                  <span>#{o.label}</span><span>{o.count}</span>
                </button>
              </th>
            </tr>)}</tbody>
        </table> : <p className="stack-note">{search ? "No object with this ID." : "No objects in this group."}</p>}
        {pages(filtered.length,page,setPage)}
      </> : <div onKeyDown={e => { if (e.key === "Escape" && !blocked) { e.stopPropagation(); returnToList(); } }}>
        <div className="stack-row">
          <strong>{focused ? `Object ${focused}` : "Outside labels"}, {plural(points.length,"spot")}</strong>
          <button disabled={blocked} ref={back} onClick={returnToList}>All counts</button>
        </div>
        {!!focused && inStack && <label className="research-check">
          <input type="checkbox" checked={outlines} disabled={blocked || seek}
            onChange={e => { setWarning(""); setOutlines(e.target.checked); }} />
          {mode === "footprint" ? `XY outline from Z ${selected.selection!.z + 1}` : `Outline on Z ${plane.z+1}`}
        </label>}
        {warning && <p role="alert">{warning}</p>}
        {visible && !visible.pixels && <p className="stack-note">This object is absent on Z {plane.z+1}.</p>}
        {!!points.length && <table aria-label="Spots in selection">
          <thead><tr><th>Spot</th><th>Z</th><th>X</th><th>Y</th><th>Raw</th></tr></thead>
          <tbody>{points.slice(spotPage*PAGE,(spotPage+1)*PAGE).map((p,i) =>
            <tr key={p.label} className={peak === p.label ? "selected" : ""}>
              <th scope="row"><button aria-label={`Show spot ${p.label} on Z ${p.z_index+1}`} aria-pressed={peak === p.label}
                ref={peak === p.label ? selectedButton : undefined} aria-disabled={blocked}
                aria-keyshortcuts="ArrowUp ArrowDown" onKeyDown={e => {
                  if (blocked || !["ArrowDown","ArrowUp"].includes(e.key)) return;
                  e.preventDefault();
                  const next = points[spotPage*PAGE+i+(e.key === "ArrowUp" ? -1 : 1)];
                  if (next) { keyboard.current = true; focus(next); }
                }} onClick={() => { if (!blocked) focus(p); }}>#{p.label}</button></th>
              <td>{p.z_index+1}</td><td>{p.x_px}</td><td>{p.y_px}</td>
              <td title={String(p.raw)}>{Number(p.raw.toPrecision(5))}</td>
            </tr>)}</tbody>
        </table>}
        {pages(points.length,spotPage, n => focus(points[n*PAGE]))}
        {!!points.length && <p className="stack-note">{detection.spotiflow3d && "Nearest voxel. "}X and Y in pixels from 0. Z starts at 1.</p>}
        {chosen && plane.z !== chosen.z_index && <button disabled={blocked} onClick={() => focus(chosen)}>
          Return to spot {chosen.label} on Z {chosen.z_index + 1}
        </button>}
        {chosen && inStack && <SpotAxialProfile key={current.counts_sha256 + "/" + chosen.label}
          api={api} plane={plane} survey={survey} point={chosen}
          retained={count} locked={blocked} onPlane={index => onLocate(chosen, index)} />}
      </div>}
      <div className="research-actions">
        {needsSpots && <button disabled={blocked} onClick={() => review(detection)}>Review spots</button>}
        <button disabled={blocked} onClick={() => review(selected)}>{needsLabels ? "Review labels" : "Inspect labels"}</button>
        {!needsSpots && !needsLabels && <button className="research-primary" disabled={blocked}
          onClick={() => void run(true)}>Export counts…</button>}
      </div>
      {(needsSpots || needsLabels) && <p className="stack-note">Review both results to export.</p>}
    </div>}
  </section>;
}
