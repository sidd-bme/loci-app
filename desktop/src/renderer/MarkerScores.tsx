import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { MonitorUp, PictureInPicture2 } from "lucide-react";
import { scoreIdentity, type ScoreInspectorSnapshot, type ScoreSort } from "../shared/display-inspector-api";
import type { ResearchResult, ResearchSource } from "../shared/research-contracts";
import { specialist, specialistAcceptsType } from "../shared/specialists";
import { verifyScores, wholeFieldMasks, type Scores } from "../shared/marker-scores";
import { maskChoiceTitle } from "./result-title";
import { useScoreInspectorOwner } from "./use-display-inspector-owner";

const profile = specialist("nimbus-v1");
export { verifyScores, wholeFieldMasks, type Scores } from "../shared/marker-scores";

// Keep exact values and acquisition bindings. Free-text metadata doesn't belong in spreadsheet formulas.
export function scoreTable(s: Scores) {
  return [
    ["label", "nimbus_score", "mean_detector_value", "area_px", "channel_index_0_based", "single_field_q999_positive",
      "mask_id", "mask_revision", "source_sha256", "model_id", "model_sha256"],
    ...s.rows.map(r => [r.label, r.score, r.mean_intensity, r.area_px, s.channel, s.normalization_value,
      s.result_id, s.revision_hash, s.source_sha256, s.model_id, s.model_sha256]),
  ].map(columns => columns.join("\t")).join("\n");
}

type InspectorScope = { studyGeneration: number; documentGeneration: number; otherDisplayAvailable: boolean };
// One verified field per open source. Never persist raw scores as a saved result.
export type MarkerSession = { scores?: Scores; sort?: ScoreSort };
interface Props {
  session?: MarkerSession;
  inspectorScope?: InspectorScope;
  source: ResearchSource;
  results: readonly ResearchResult[];
  selected: ResearchResult | null;
  activeLabel: number | null;
  initialChannel: number;
  busy: boolean;
  onSelect: (r: ResearchResult) => void;
  onScore: (r: ResearchResult, channel: number) => Promise<unknown>;
  onLocate: (label: number) => void;
}

export function MarkerScores({ source, results, selected, activeLabel, initialChannel, busy, onSelect, onScore, onLocate, inspectorScope, session }: Props) {
  const available = wholeFieldMasks(source, results);
  const mask = available.find(r => r.id === selected?.id && r.revision_hash === selected.revision_hash) ??
    (available.length === 1 ? available[0] : null);
  const channels = source.metadata.channel_dtypes?.flatMap((dt, i) => specialistAcceptsType(profile, dt) ? [i] : []) ?? [];
  const [channel, setChannel] = useState(() => {
    const previous = session?.scores;
    return previous && previous.result_id === mask?.id && previous.revision_hash === mask.revision_hash &&
      previous.source_id === source.id && previous.source_sha256 === source.sha256 && channels.includes(previous.channel)
      ? previous.channel : channels.includes(initialChannel) ? initialChannel : channels[0];
  });
  const [run, setRun] = useState<Scores | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const token = useRef(0);
  useEffect(() => {
    token.current++;
    let restored: Scores | null = null;
    if (session?.scores && mask && !source.locator_state && channels.includes(channel)) {
      try { restored = verifyScores(session.scores, mask, channel); }
      catch { /* This session belongs to a different mask revision or channel. */ }
    }
    if (session && !restored) { delete session.scores; delete session.sort; }
    setRun(restored); setError(""); setPending(false);
    return () => { token.current++; };
  }, [source.id, source.sha256, mask?.id, mask?.revision_hash, channel, source.locator_state, session]);
  if (!available.length)
    return <p>Segment the whole field or import a registered cell mask first. Use 1–1,024 cells.</p>;
  const current = run && mask && run.result_id === mask.id && run.revision_hash === mask.revision_hash &&
    run.channel === channel && run.source_sha256 === source.sha256 && run.source_id === source.id ? run : null;
  const displayed = selected?.id === mask?.id && selected?.revision_hash === mask?.revision_hash;
  const disabled = busy || pending;
  async function score() {
    if (!mask || disabled || !channels.includes(channel)) return;
    const sequence = ++token.current;
    if (session) { delete session.scores; delete session.sort; }
    setPending(true); setError(""); setRun(null);
    try {
      const output = verifyScores(await onScore(mask, channel), mask, channel);
      if (token.current === sequence) {
        if (session) session.scores = output;
        setRun(output);
      }
    } catch (e) {
      if (token.current === sequence) setError(e instanceof Error ? e.message : "Could not score this marker.");
    } finally {
      if (token.current === sequence) setPending(false);
    }
  }
  return <>
    <label>Whole-cell masks
      <select value={mask?.id ?? ""} disabled={disabled} onChange={e => {
        const target = available.find(r => r.id === e.target.value);
        if (target) onSelect(target);
      }}>
        {!mask && <option value="" disabled>Choose a mask…</option>}
        {available.map(r => <option key={r.id} value={r.id}>{maskChoiceTitle(r)} ({r.object_count} {r.object_count === 1 ? "cell" : "cells"}){available.length > 1 ? ", " + r.id.slice(0, 6) : ""}</option>)}
      </select>
    </label>
    <label>Marker channel
      <select value={channel} disabled={disabled} onChange={e => setChannel(Number(e.target.value))}>
        {channels.map(i => <option key={i} value={i}>{source.metadata.channel_names?.[i]?.trim() || "Channel " + (i + 1)}</option>)}
      </select>
    </label>
    {!current && <>
      <small>Use this field as its own dataset. Scores depend on its intensity range and cell boundaries.</small>
      <div className="research-actions">
        <button type="button" className="research-primary" disabled={disabled || !mask || !channels.includes(channel)}
          onClick={() => void score()}>{pending ? "Scoring cells…" : "Score this field"}</button>
      </div>
    </>}
    {error && <p role="alert">{error}</p>}
    {current && !displayed && mask && <div className="research-actions">
      <button type="button" disabled={disabled} onClick={() => onSelect(mask)}>Show masks</button>
    </div>}
    {current && <ScoreResults initialSort={session?.sort} onSort={session ? sort => { session.sort = sort; } : undefined} key={current.result_id + ":" + current.channel} data={current}
      scope={displayed && source.locator_state !== "relink-required" && channels.includes(current.channel) && inspectorScope
        ? { ...inspectorScope, name: source.name } : undefined}
      selected={displayed ? activeLabel : null} busy={disabled || !displayed} onLocate={onLocate}/>}
  </>;
}

const columns = [
  ["label", "Cell"], ["score", "Score"], ["mean_intensity", "Mean"], ["area_px", "px²"],
] as const;
const compact = (v: number) => Number(v.toPrecision(4)).toString();

type TableProps = {
  data: Scores; selected: number | null; busy: boolean; onLocate: (label: number) => void;
};
type TableScope = InspectorScope & { name: string };

function ScoreTableAction({ scope, data, selected, busy, onLocate, sort }: TableProps & { scope: TableScope; sort: ScoreSort }) {
  const { name, studyGeneration, documentGeneration, otherDisplayAvailable } = scope;
  const button = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  const [error, setError] = useState("");
  const target = useMemo(() => ({ ...scoreIdentity(data), studyGeneration, documentGeneration }),
    [data, studyGeneration, documentGeneration]);
  const snapshot = useMemo<ScoreInspectorSnapshot>(() => ({
    kind: "scores", source: { id: data.source_id, sha256: data.source_sha256, name }, data, selected, busy, initialSort: sort,
  }), [data, selected, busy, name, sort]);
  const inspector = useScoreInspectorOwner({
    target, snapshot,
    apply: ({ label }) => {
      if (busy || !data.rows.some(row => row.label === label)) return false;
      onLocate(label);
      return true;
    },
    onClosed: reason => {
      if (reason === "revoked") return;
      restoreFocus.current = true;
      if (reason === "unavailable") setError("The score window is unavailable. Check the mask and try again.");
    },
  }, setError);
  useLayoutEffect(() => {
    if (restoreFocus.current && !inspector.binding) {
      restoreFocus.current = false;
      button.current?.focus();
    }
  }, [inspector.binding]);
  const opening = !!inspector.binding && !inspector.detached;
  return <>
    <button ref={button} type="button" disabled={opening || (busy && !inspector.detached)}
      onClick={() => {
        setError("");
        if (inspector.detached) inspector.focus();
        else inspector.open("scores");
      }}>
      {otherDisplayAvailable && !inspector.detached ? <MonitorUp aria-hidden /> : <PictureInPicture2 aria-hidden />}
      {inspector.detached ? "Focus table" : opening ? "Opening table…" : otherDisplayAvailable ? "Table on other display" : "Detach table"}
    </button>
    {error && <small role="alert">{error}</small>}
  </>;
}

export function ScoreResults({ data, selected, busy, onLocate, scope, initialSort, onSort }: TableProps & {
  scope?: TableScope; initialSort?: ScoreSort; onSort?: (value: ScoreSort) => void;
}) {
  const [sort, setSort] = useState<ScoreSort>(initialSort ?? { by: "score", direction: -1 });
  const [copied, setCopied] = useState("");
  const active = useRef<HTMLTableRowElement>(null);
  useEffect(() => { if (selected) active.current?.scrollIntoView?.({ block: "nearest" }); }, [selected, sort]);
  const ordered = [...data.rows].sort((a, b) => (a[sort.by] - b[sort.by]) * sort.direction || a.label - b.label);
  return <>
    <small role="status">{data.total} {data.total === 1 ? "cell" : "cells"}. Compare scores (0–1) with mean raw intensity. Scores alone cannot establish expression.</small>
    <div className="research-result-table marker-scores" tabIndex={0} role="region" aria-label="Marker scores">
      <table>
        <thead><tr>{columns.map(([key, name]) => <th key={key} data-align="numeric"
          aria-sort={sort.by !== key ? undefined : sort.direction === 1 ? "ascending" : "descending"}>
          <button type="button" onClick={() => {
            setCopied("");
            const next: ScoreSort = { by: key, direction: sort.by === key && sort.direction === -1 ? 1 : -1 };
            setSort(next);
            onSort?.(next);
          }}>
            {name}{sort.by === key && <span aria-hidden>{sort.direction === 1 ? " ↑" : " ↓"}</span>}
          </button>
        </th>)}</tr></thead>
        <tbody>{ordered.map(r => <tr key={r.label} ref={selected === r.label ? active : undefined}
          aria-selected={selected === r.label} onClick={() => { if (!busy) onLocate(r.label); }}>
          <td data-align="numeric"><button type="button" aria-label={"Locate cell " + r.label} disabled={busy}>{r.label}</button></td>
          <td data-align="numeric" title={String(r.score)}>{r.score.toFixed(3)}</td>
          <td data-align="numeric" title={String(r.mean_intensity)}>{compact(r.mean_intensity)}</td>
          <td data-align="numeric">{r.area_px}</td>
        </tr>)}</tbody>
      </table>
    </div>
    <div className="research-actions">
      <button type="button" onClick={async () => {
        try { await navigator.clipboard.writeText(scoreTable({ ...data, rows: ordered })); setCopied("Table copied"); }
        catch { setCopied("Clipboard unavailable"); }
      }}>Copy table</button>
      {scope && window.lociDisplayInspectorOwner && <ScoreTableAction {...{ scope, data, selected, busy, onLocate, sort }} />}
      {copied && <small role="status">{copied}</small>}
    </div>
    <details><summary>Score calculation</summary><p>Nimbus V1 divides {data.marker} by the 99.9th percentile of positive pixels in this field ({compact(data.normalization_value)}). Each score is the mean model output inside the original mask. The detector mean uses the original values.</p></details>
  </>;
}
