import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ResearchDesktopApi, ResearchResult } from "../shared/research-contracts";
import type { SpotPlane } from "../shared/spotiflow";
import { SPOTIFLOW_3D } from "../shared/spotiflow3d";
import { stackMarker, type StackPoint, type StackPointOverlay } from "./stack-spots";
import { checkedComparison, sides, spotBinding, type Comparison, type Side, type SpotPairDraft, type SpotRow } from "./spot-comparison";
import { researcherReviewed, reviewLabel } from "./ResearchReviewHistory";
import { SpotAxialProfile } from "./SpotAxialProfile";

const pageSize = 5;
const compact = (v: number) => Number(v.toPrecision(4)).toString();
export const detectionLabel = (r: ResearchResult) =>
  (r.spotiflow3d ? SPOTIFLOW_3D[r.spotiflow3d.model_id].label + " · " : "LoG · ") +
  `${r.object_count} ${r.object_count === 1 ? "spot" : "spots"}, Z ${r.selection!.z + 1}–${r.selection!.z_stop}, ${r.created_at.slice(5, 16).replace("T", " ")}Z (${r.revision_hash.slice(0, 6)})`;
const defaultCategories = { near: "Nearby", only_a: "A only", only_b: "B only", crowded: "Crowded", same: "Same voxel" };
type Filter = keyof typeof defaultCategories | "all" | "differences";

export function StackSpotComparison({ api, first, others, draft, plane, units, locked, onOverlay, onBusy,
  onLocate, onResult, onBack }: {
  api: ResearchDesktopApi; first: ResearchResult; others: ResearchResult[]; plane: SpotPlane;
  units: string; locked: boolean; draft?: SpotPairDraft; onOverlay: (overlay: StackPointOverlay | null) => void;
  onBusy: (busy: boolean) => void; onLocate: (point: StackPoint, z?: number) => void;
  onResult: (r: ResearchResult, pair: SpotPairDraft) => void; onBack: () => void;
}) {
  const [target, setTarget] = useState(draft?.b.result_id ?? others[0].id);
  const [input, setInput] = useState(draft?.radius ?? "0");
  const [reply, setReply] = useState<{ view: Comparison; scope: string } | null>(null);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [filter, setFilter] = useState<Filter>("differences");
  const [page, setPage] = useState(0);
  const [chosen, setChosen] = useState<{ side: Side; row: SpotRow } | null>(null);
  const [rings, setRings] = useState(true);
  const active = useRef(false);
  const detail = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  const keyTarget = useRef<HTMLButtonElement>(null);
  const keyboard = useRef(false);
  useLayoutEffect(() => {
    if (keyboard.current) keyTarget.current?.focus({ preventScroll: true });
    keyboard.current = false;
    if (chosen) detail.current?.scrollIntoView?.({ block: "nearest" });
  }, [chosen]);
  const second = others.find(r => r.id === target);
  const blocked = pending || locked;
  const fractional = Boolean(first.spotiflow3d || second?.spotiflow3d);
  const categories = fractional ? { ...defaultCategories, same: "Same center" } : defaultCategories;
  const radius = input.trim() ? Number(input) : NaN;
  const unit = units === "px" ? "pixel" : units === "µm" ? "um" : units;
  const valid = Number.isFinite(radius) && radius >= 0 && radius <= 1e9 && second;
  const scope = JSON.stringify([first, second].map(r => r && [r.id, r.revision_hash,
    r.review?.event_id, r.review?.reviewed_at, r.review?.disposition]));
  const changed = reply && reply.scope !== scope;
  const current = reply && !changed && reply.view.unit === unit && reply.view.radius === radius ? reply.view : null;
  const rows = useMemo(() => current?.rows.filter(row => filter === "all" ||
    (filter === "differences" ? row.state !== "same" : row.state === filter)) ?? [], [current, filter]);
  const side = chosen?.side ?? (filter === "only_b" ? "b" : "a");
  const selected = current && chosen ? current[side].points[chosen.row[side]! - 1] : null;

  function reset() {
    setChosen(null); setPage(0); setStatus(""); setError(""); setReply(null);
  }

  async function run(exporting: boolean) {
    if (blocked || !second || !valid || (exporting && !current)) return;
    const request = { a: spotBinding(first), b: spotBinding(second), unit, radius };
    setError(""); setPending(true); onBusy(true);
    if (!exporting) reset();
    setStatus(exporting ? "Exporting…" : "Checking the original stack…");
    try {
      if (exporting && current) {
        const receipt = await api.execute("stack_spots_export", {
          ...request, comparison_sha256: current.comparison_sha256,
        }) as { comparison_sha256: string; rows: number } | null;
        if (!active.current) return;
        if (receipt && (receipt.comparison_sha256 !== current.comparison_sha256 || receipt.rows !== current.rows.length))
          throw new Error("The export does not match this comparison.");
        setStatus(receipt ? "Spot comparison exported." : "");
      } else {
        const result = await api.execute("stack_spots_compare", request);
        if (!active.current) return;
        const data = checkedComparison(result, { a: first, b: second }, plane, radius, unit);
        setReply({ view: data, scope });
        setFilter(data.rows.some(row => row.state !== "same") ? "differences" : "all");
        setStatus("");
      }
    } catch (err) {
      if (active.current) {
        reset();
        setError(err instanceof Error ? err.message : "Could not verify these spot detections.");
      }
    } finally {
      if (active.current) setPending(false);
      onBusy(false);
    }
  }

  function focus(row: SpotRow, key: Side) {
    if (!current || blocked || !row[key]) return;
    setChosen({ row, side: key });
    setPage(Math.floor(rows.indexOf(row) / pageSize));
    onLocate(current[key].points[row[key]! - 1]);
  }
  function navigate(event: React.KeyboardEvent<HTMLButtonElement>, row: SpotRow, key: Side) {
    if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey || blocked || !current) return;
    const direction = event.key;
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(direction)) return;
    event.preventDefault();
    event.stopPropagation();
    let target = row, next = key;
    if (direction === "ArrowLeft" || direction === "ArrowRight") {
      next = direction === "ArrowLeft" ? "a" : "b";
      if (key === next || !row[next]) return;
    } else {
      target = rows[rows.indexOf(row) + (direction === "ArrowDown" ? 1 : -1)];
      if (!target) return;
      if (!target[next]) next = next === "a" ? "b" : "a";
    }
    keyboard.current = true;
    focus(target, next);
  }
  useLayoutEffect(() => {
    if (!current || !rings || blocked) { onOverlay(null); return; }
    const visible = rows.flatMap(row => {
      const n = row[side];
      if (!n) return [];
      const p = current[side].points[n - 1];
      return p.z_index === plane.z ? [stackMarker(p)] : [];
    });
    onOverlay(visible.length ? { stack: current.comparison_sha256 + side + filter, plane, rows: visible,
      selected: selected?.label ?? null, onPick: id => {
        const row = rows.find(r => r[side] === id);
        if (row) focus(row, side);
      } } : null);
    return () => onOverlay(null);
  }, [current, plane, rows, side, selected, filter, rings, blocked, onOverlay]);

  const count = (kind: SpotRow["state"]) => current?.rows.filter(r => r.state === kind).length ?? 0;
  const start = page * pageSize;
  return <section className="research-panel stack-spots stack-pair" aria-label="Compare spot detections">
    <div className="stack-row">
      <h2>Compare spots</h2>
      <button type="button" disabled={blocked} onClick={onBack}>Back to spots</button>
    </div>
    <p className="stack-note"><strong>A</strong> {detectionLabel(first)}</p>
    <label>Detection B
      <select value={target} disabled={blocked} onChange={e => { reset(); setTarget(e.target.value); }}>
        {others.map(r => <option key={r.id} value={r.id}>{detectionLabel(r)}</option>)}
      </select>
    </label>
    <form onSubmit={e => { e.preventDefault(); void run(false); }}>
      <label>Radius ({units})
        <input type="number" value={input} min={0} max={1e9} step="any" disabled={blocked}
          onChange={e => { setInput(e.target.value); reset(); }} />
      </label>
      <button className="research-primary" disabled={blocked || !valid}>Compare</button>
    </form>
    {!current && <p className="stack-note">Zero compares the same {fractional ? "fractional center" : "voxel"}. A larger radius pairs two peaks only when each has one candidate. Crowded peaks stay separate.</p>}
    {error && <p role="alert">{error}</p>}
    {changed ? <p role="status">A detection or review changed. Compare again.</p> : status && <p role="status">{status}</p>}
    {current && second && <>
      <details><summary>{"model_id" in current.a.settings || "model_id" in current.b.settings ||
        current.a.settings.sigma === current.b.settings.sigma ? "Detection settings" :
        `Spot scale  A ${current.a.settings.sigma}, B ${current.b.settings.sigma} ${units}`}</summary>
        {sides.map(k => {
          const m = current[k].settings;
          if ("model_id" in m) return <p key={k} className="stack-note"><strong>{k.toUpperCase()}</strong>{" "}
            {SPOTIFLOW_3D[m.model_id].label}, score &gt; {m.response_threshold}.</p>;
          return <p key={k} className="stack-note"><strong>{k.toUpperCase()}</strong> σ {m.sigma} {units},
            response &gt; {m.response_threshold}, raw &gt; {m.raw_threshold}, separation {m.minimum_distance} {units},
            {m.exclude_border ? ` edge margin ${m.aperture_radius} ${units}` : " edge included"}.</p>;
        })}
        <p className="stack-note">Spacing XYZ {[...current.spacing_zyx].reverse().map(compact).join(" × ")} {units}.
          Proximity alone cannot identify the same object.</p>
      </details>
      <p role="status" className="stack-pair-counts">{count("same")} same {fractional ? "center" : "voxel"}, {count("near")} nearby<br />
        {count("only_a")} only in A, {count("only_b")} only in B{count("crowded") > 0 && `, ${count("crowded")} crowded`}</p>
      {!!count("crowded") && <p className="stack-note">Crowded peaks have competing matches. Each is listed separately.</p>}
      {!!current.rows.length && <div className="stack-review">
        <div className="stack-row">
          <select aria-label="Filter spot comparison" value={filter} disabled={blocked}
            onChange={e => { setChosen(null); setPage(0); setFilter(e.target.value as Filter); }}>
            <option value="differences">Differences</option>
            {Object.entries(categories).map(([k,label]) =>
              <option value={k} key={k}>{label} ({count(k as SpotRow["state"])})</option>)}
            <option value="all">All rows</option>
          </select>
          <label className="research-check"><input type="checkbox" checked={rings} onChange={e => setRings(e.target.checked)} />
            Show {side.toUpperCase()} on Z {plane.z + 1}</label>
        </div>
        {rows.length ? <table aria-label="Spot correspondence">
          <thead><tr><th>Location</th><th>A</th><th>B</th><th>{units}</th></tr></thead>
          <tbody>{rows.slice(start,start+pageSize).map((row, i) => <tr key={i} className={chosen?.row === row ? "selected" : ""}>
            <th scope="row">{categories[row.state]}</th>
            {sides.map(k => {
              const p = row[k] && current[k].points[row[k]! - 1];
              return <td key={k}>{p ? <button type="button" aria-disabled={blocked}
                ref={chosen?.row === row && chosen.side === k ? keyTarget : undefined}
                aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown"
                onKeyDown={e => navigate(e, row, k)}
                aria-label={`Show ${k.toUpperCase()} spot ${p.label} on Z ${p.z_index + 1}`}
                aria-pressed={chosen?.row === row && chosen.side === k}
                onClick={() => focus(row,k)}>#{p.label}</button> : "–"}</td>;
            })}
            <td title={row.distance === null ? undefined : String(row.distance)}>{row.distance === null ? "–" : compact(row.distance)}</td>
          </tr>)}</tbody>
        </table> : <p className="stack-note">No peaks in this group.</p>}
        {rows.length > pageSize && <nav className="stack-row" aria-label="Comparison pages">
          <button disabled={blocked || !page} onClick={() => { setChosen(null); setPage(page - 1); }}>Previous</button>
          <span>{start + 1}–{Math.min(start + pageSize,rows.length)} of {rows.length}</span>
          <button disabled={blocked || start + pageSize >= rows.length} onClick={() => { setChosen(null); setPage(page + 1); }}>Next</button>
        </nav>}
        {chosen && selected ? <div className="stack-position" ref={detail}>
          <div className="stack-row">
            <button disabled={blocked} onClick={() => focus(chosen.row,side)}>{side.toUpperCase()} #{selected.label}, Z {selected.z_index + 1}</button>
            <span>X {selected.x_px}, Y {selected.y_px} px (from 0)</span>
          </div>
          {selected.z !== undefined && <span title={[selected.z, selected.y, selected.x].join(", ")}>
            Center ZYX {[selected.z, selected.y!, selected.x!].map(v => Number(v.toFixed(4))).join(", ")} (from 0)</span>}
          <span>Raw {selected.raw}, {selected.z !== undefined ? "score" : "response"} {compact(selected.response)}</span>
          {current.integer_max === selected.raw && <span>At the maximum for the stored pixel type.</span>}
          {chosen.row.state === "crowded" && <span>{chosen.row.candidates === 1 ? "The other peak has multiple candidates." :
            `${chosen.row.candidates} candidates within the radius.`}</span>}
          <SpotAxialProfile key={current.comparison_sha256 + side + selected.label} api={api} plane={plane}
            survey={{ input: { selection: current.selection }, points: current[side].points }}
            point={selected} retained={current[side].points.length} locked={blocked} onPlane={z => onLocate(selected,z)} />
        </div> : <p className="stack-note">Choose a number to see the original voxel. Spot numbers are local to each detection.</p>}
      </div>}
      {researcherReviewed(first) && researcherReviewed(second) && sides.every(k => current[k].review === "reviewed") ?
        <button type="button" className="stack-action" disabled={blocked} onClick={() => void run(true)}>Export comparison…</button> :
        <div className="research-actions">
          <span>A {first.review?.actor === "agent" ? reviewLabel(first.review) : current.a.review}, B {second.review?.actor === "agent" ? reviewLabel(second.review) : current.b.review}. Both need researcher review to export.</span>
          {sides.filter(k => (k === "a" ? !researcherReviewed(first) : !researcherReviewed(second)) || current[k].review !== "reviewed").map(k =>
            <button key={k} disabled={blocked} onClick={() => onResult(k === "a" ? first : second, { a: spotBinding(first), b: spotBinding(second), radius: input })}>Review {k.toUpperCase()}</button>)}
        </div>}
    </>}
  </section>;
}
