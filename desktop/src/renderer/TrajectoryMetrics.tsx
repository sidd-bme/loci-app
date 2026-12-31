import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Pause, Play } from "lucide-react";
import type { ResearchDesktopApi, ResearchResult, ResearchSnapshot } from "../shared/research-contracts";
import type { TrackingGraph, TrackingRecord, TrackObservation, TrackViewer } from "./ResearchTemporalPanel";
import { eventSeries, type Trajectory } from "./TemporalEventSeries";
import { Slider } from "./Slider";
import { selectionKey } from "./source-selection";
import { sanitizeRendererError } from "./ContextHelp";
import "./TrajectoryMetrics.css";

type Summary = {
  schema: "loci.trajectory-summary/v1"; metrics_schema: "loci.trajectory-metrics/v1"; graph_sha256: string;
  units: { position: string; time: "s"; velocity: string; directionality: "dimensionless" };
  track_count: number; interval_count: number; observation_count: number;
  storage: "persisted" | "derived-from-legacy-graph"; rules: Record<string, string>; numerical_policy: string;
};
type Track = {
  track_key: string; start_frame_id: string; start_label: string; end_frame_id: string; end_label: string;
  observation_count: number; interval_count: number; elapsed_s: number; observed_path_length: number;
  net_displacement: number; net_displacement_xyz: number[]; mean_velocity_xyz: number[] | null;
  mean_speed: number | null; directionality_ratio: number | null; directionality_status: string;
  gap_frames: number; uncertain_edge_count: number; hypothesis_indices: number[];
};
type Interval = {
  track_key: string; source_frame_id: string; source_label: string; target_frame_id: string; target_label: string;
  elapsed_s: number; displacement_xyz: number[]; velocity_xyz: number[]; speed: number; chord_length: number;
  gap_frames: number; identity_uncertain: boolean; association_provenance: string;
};
type Page = { rows: Array<Track | Interval>; total: number; next_offset: number | null };
const integer = (v: unknown): v is number => Number.isSafeInteger(v) && Number(v) >= 0;
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const vector = (v: unknown): v is number[] => Array.isArray(v) && v.length === 3 && v.every(finite);
const text = (v: unknown): v is string => typeof v === "string" && v.length > 0;
const positive = (v: unknown): v is number => finite(v) && v >= 0;
const format = (v: number | null) => v === null ? "—" : Number(v.toPrecision(6)).toString();
const xyz = (v: number[] | null) => v === null ? "—" : v.map(format).join(", ");

function trackFlags(gaps: number, uncertain: number, hypotheses: number): string {
  return [
    gaps && (gaps === 1 ? "1 skipped frame" : gaps + " skipped frames"),
    uncertain && (uncertain === 1 ? "1 uncertain link" : uncertain + " uncertain links"),
    hypotheses && (hypotheses === 1 ? "1 hypothesis" : hypotheses + " hypotheses"),
  ].filter(Boolean).join(", ") || "None";
}

function checkSummary(value: unknown): Summary {
  const v = value as Summary | null;
  if (!v || v.schema !== "loci.trajectory-summary/v1" || v.metrics_schema !== "loci.trajectory-metrics/v1" ||
      !/^[a-f0-9]{64}$/u.test(v.graph_sha256) || !["pixel", "nm", "um", "mm", "m"].includes(v.units?.position) ||
      v.units.time !== "s" || v.units.velocity !== `${v.units.position}/s` || v.units.directionality !== "dimensionless" ||
      ![v.track_count, v.interval_count, v.observation_count].every(integer) || v.observation_count > 100_000 ||
      v.track_count + v.interval_count !== v.observation_count ||
      !["persisted", "derived-from-legacy-graph"].includes(v.storage) || !text(v.numerical_policy) ||
      !v.rules || Array.isArray(v.rules) || !Object.values(v.rules).every(text))
    throw new Error("Trajectory measurements have an inconsistent graph identity. Inspect the saved graph again.");
  return v;
}
function summaryKey(v: Summary) {
  return JSON.stringify([v.graph_sha256, v.units, v.track_count, v.interval_count, v.observation_count,
    v.storage, Object.entries(v.rules).sort(), v.numerical_policy]);
}
function checkPage(value: unknown, result: ResearchResult, summary: Summary, table: string, offset: number): Page {
  const v = value as Page & { schema: string; result_id: string; revision_hash: string; summary: unknown; table: string; offset: number; limit: number };
  if (!v || v.schema !== "loci.trajectory-page/v1" || v.result_id !== result.id || v.revision_hash !== result.revision_hash ||
      v.table !== table || v.offset !== offset || v.limit !== 12 || summaryKey(checkSummary(v.summary)) !== summaryKey(summary) ||
      v.total !== (table === "tracks" ? summary.track_count : summary.interval_count) || !Array.isArray(v.rows) || v.rows.length > 12 ||
      v.rows.length > Math.max(0, v.total - offset) ||
      (offset < v.total && v.rows.length === 0) ||
      v.next_offset !== (offset + v.rows.length < v.total ? offset + v.rows.length : null))
    throw new Error("Trajectory page does not match the exact saved graph. Inspect the graph again.");
  const keys = new Set<string>();
  for (const raw of v.rows) {
    let key: string;
    if (table === "tracks") {
      const row = raw as Track;
      key = row.track_key;
      if (![row.start_frame_id, row.start_label, row.end_frame_id, row.end_label].every(text) ||
          row.track_key !== JSON.stringify([row.start_frame_id, row.start_label]) ||
          ![row.observation_count, row.interval_count, row.gap_frames, row.uncertain_edge_count].every(integer) ||
          row.observation_count !== row.interval_count + 1 || ![row.elapsed_s, row.observed_path_length, row.net_displacement].every(positive) ||
          !vector(row.net_displacement_xyz) || (row.mean_velocity_xyz !== null && !vector(row.mean_velocity_xyz)) ||
          (row.mean_speed !== null && !positive(row.mean_speed)) ||
          (row.directionality_ratio !== null && (!positive(row.directionality_ratio) || row.directionality_ratio > 1)) ||
          !["defined", "stationary", "single-observation"].includes(row.directionality_status) ||
          (row.directionality_status === "defined") !== (row.directionality_ratio !== null) ||
          !Array.isArray(row.hypothesis_indices) || !row.hypothesis_indices.every(integer))
        throw new Error("A saved track contains invalid measurements. Reload its exact graph.");
    } else {
      const row = raw as Interval;
      key = JSON.stringify([row.source_frame_id, row.source_label, row.target_frame_id, row.target_label]);
      if (![row.track_key, row.source_frame_id, row.source_label, row.target_frame_id, row.target_label].every(text) ||
          !finite(row.elapsed_s) || row.elapsed_s <= 0 || !vector(row.displacement_xyz) || !vector(row.velocity_xyz) ||
          !positive(row.speed) || !positive(row.chord_length) || !integer(row.gap_frames) ||
          typeof row.identity_uncertain !== "boolean" || !["automatic", "manual"].includes(row.association_provenance))
        throw new Error("A saved interval contains invalid measurements. Reload its exact graph.");
    }
    if (keys.has(key)) throw new Error("Trajectory page repeats an observation identity.");
    keys.add(key);
  }
  return v;
}

type TrackChoice = { key: string; keyboard: boolean };
type TrajectoryProps = {
  api: ResearchDesktopApi; result: ResearchResult; summary: unknown; graph: TrackingGraph;
  busy: boolean; onOpenFrame: (frameId: string) => void;
  follow?: { record: TrackingRecord; snapshot: ResearchSnapshot; viewer: TrackViewer };
  renderTrackDetail?: (points: Trajectory, trackNumber: number, inspect: (frameId: string) => void) => React.ReactNode;
};

export function TrajectoryMetrics(props: TrajectoryProps) {
  try {
    const summary = checkSummary(props.summary);
    return <TrajectoryPages key={`${props.result.id}:${props.result.revision_hash}:${summary.graph_sha256}`} {...props} summary={summary} />;
  } catch (e) { return <p role="alert">{sanitizeRendererError(e instanceof Error ? e.message : "Invalid trajectory measurements.")}</p>; }
}

function TrajectoryPages({ api, result, summary, graph, busy, onOpenFrame, renderTrackDetail, follow }: TrajectoryProps & { summary: Summary }) {
  const [table, setTable] = useState<"tracks" | "intervals">("tracks");
  const [offsets, setOffsets] = useState([0]); const offset = offsets[offsets.length - 1];
  const [retry, setRetry] = useState(0);
  const [response, setResponse] = useState<{ key: string; page?: Page; error?: string } | null>(null);
  const [selection, setSelected] = useState<TrackChoice | null>(null);
  const selected = selection?.key;
  const key = `${table}:${offset}:${retry}:${summaryKey(summary)}`;
  useEffect(() => {
    let live = true;
    void api.execute("tracking_result", { result_id: result.id, revision_hash: result.revision_hash, table, offset, limit: 12 })
      .then((value) => { const page = checkPage(value, result, summary, table, offset); if (live) setResponse({ key, page }); })
      .catch((e) => { if (live) setResponse({ key, error: sanitizeRendererError(e instanceof Error ? e.message : "Could not read trajectory measurements.") }); });
    return () => { live = false; };
  }, [api, result.id, result.revision_hash, key, table, offset]); // key binds the complete summary.
  const state = response?.key === key ? response : null;
  const page = state?.page;
  const trackIndex = useMemo(() => selected ? graph.trajectories.findIndex((points) => points.length &&
    JSON.stringify([points[0].frame_id, points[0].label]) === selected) : -1, [selected, graph]);
  const trajectory = graph.trajectories[trackIndex];
  return <section className="trajectory-metrics" aria-label="Trajectory measurements">
    <h3>Migration measurements</h3>
    <p>{summary.track_count} tracks, {summary.interval_count} observed intervals, {summary.observation_count} observations</p>
    <p>Gaps are not interpolated. Uncertain links are flagged.</p>
    {summary.units.position === "pixel" && <p role="note">Uncalibrated positions: distances use pixels and velocities use pixels per second.</p>}
    {summary.storage === "derived-from-legacy-graph" && <p>Calculated from the retained graph. The original saved result remains unchanged.</p>}
    <label>Measurement table<select aria-label="Trajectory measurement table" value={table} disabled={busy} onChange={(e) => { setTable(e.target.value as typeof table); setOffsets([0]); setSelected(null); }}>
      <option value="tracks">Track summaries</option><option value="intervals">Velocity between observations</option>
    </select></label>
    {!state && <p role="status">Loading exact trajectory measurements…</p>}
    {state?.error && <div role="alert">{state.error} <button disabled={busy} onClick={() => setRetry((v) => v + 1)}>Retry measurement page</button></div>}
    {page && <>
      <div className="research-result-table trajectory-table-scroll" tabIndex={0} role="region" aria-label="Trajectory measurement rows">
        <table><thead><tr>{table === "tracks" ? <>
          <th>Track</th><th>Path ({summary.units.position})</th><th>Mean speed ({summary.units.velocity})</th><th>Directionality</th><th>Flags</th>
        </> : <><th>Interval</th><th>Elapsed (s)</th><th>XYZ velocity ({summary.units.velocity})</th><th>Speed ({summary.units.velocity})</th><th>Association</th></>}</tr></thead><tbody>
          {page.rows.map((raw, index) => table === "tracks" ? (() => { const row = raw as Track; return <tr key={row.track_key} className={selected === row.track_key ? "selected" : undefined}>
            <td><button disabled={busy} aria-pressed={selected === row.track_key}
              onClick={event => setSelected({ key: row.track_key, keyboard: event.detail === 0 })}>Track {offset + index + 1}</button>
              <small>{row.observation_count} {row.observation_count === 1 ? "observation" : "observations"}</small></td>
            <td title={String(row.observed_path_length)}>{format(row.observed_path_length)}</td><td title={String(row.mean_speed)}>{format(row.mean_speed)}</td>
            <td>{row.directionality_ratio === null ? row.directionality_status.replaceAll("-", " ") : format(row.directionality_ratio)}</td>
            <td>{trackFlags(row.gap_frames, row.uncertain_edge_count, row.hypothesis_indices.length)}</td>
          </tr>; })() : (() => { const row = raw as Interval; return <tr key={JSON.stringify([row.source_frame_id, row.source_label, row.target_frame_id, row.target_label])}>
            <td><button disabled={busy} onClick={() => onOpenFrame(row.target_frame_id)}>Open destination frame</button><small>Objects {row.source_label} → {row.target_label}</small></td>
            <td>{format(row.elapsed_s)}</td><td title={row.velocity_xyz.join(", ")}>{xyz(row.velocity_xyz)}</td><td>{format(row.speed)}</td>
            <td>{row.association_provenance}{(row.gap_frames > 0 || row.identity_uncertain) && <small>{trackFlags(row.gap_frames, Number(row.identity_uncertain), 0)}</small>}</td>
          </tr>; })())}
        </tbody></table>
      </div>
      {!page.total && <p>No observed {table} in this graph.</p>}
      {(offset > 0 || page.next_offset !== null) && <nav className="trajectory-pages" aria-label="Trajectory measurement pages">
        <button type="button" title="Previous measurements" disabled={busy || offsets.length === 1} onClick={() => setOffsets((old) => old.slice(0, -1))}>
          <ChevronLeft aria-hidden /><span className="sr-only">Previous measurements</span>
        </button>
        <span>{page.total ? `${offset + 1}–${offset + page.rows.length} of ${page.total}` : "0 rows"}</span>
        <button type="button" title="Next measurements" disabled={busy || page.next_offset === null} onClick={() => { if (page.next_offset !== null) setOffsets((old) => [...old, page.next_offset!]); }}>
          <ChevronRight aria-hidden /><span className="sr-only">Next measurements</span>
        </button>
      </nav>}
    </>}
    {selection && trajectory && trajectory.length <= 1000 && <SelectedTrack key={selected} selection={selection} points={trajectory} trackNumber={trackIndex + 1}
      unit={summary.units.position} busy={busy} onOpenFrame={onOpenFrame} follow={follow}
      renderTrackDetail={renderTrackDetail} />}
    <details><summary>Migration definitions</summary><p>Directionality is net displacement divided by observed path length. Mean speed uses elapsed time.</p><dl>{Object.entries(summary.rules).map(([name, rule]) => <div key={name}><dt>{name.replaceAll("_", " ")}</dt><dd>{rule}</dd></div>)}</dl><p>{summary.numerical_policy}</p></details>
  </section>;
}

type Observation = TrackObservation & { t: number; time: number; notes: string[] };

// Follow only a verified 2D series on one source. Scheduled gaps and acquired
// planes without an association remain visible as context, never slider stops.
function observations(record: TrackingRecord, points: Trajectory, snapshot: ResearchSnapshot): Observation[] | null {
  const series = eventSeries(record, points, snapshot);
  if ("error" in series) return null;
  const results = new Map(snapshot.results.map(result => [result.id, result]));
  const source = snapshot.sources.find(item => item.id === record.result.source_id);
  const observed: Observation[] = [];
  let missing = 0, unlinked = 0;
  for (const row of series.rows) {
    if (row.sourceT === null) { missing++; continue; }
    if (row.object === null) { unlinked++; continue; }
    const result = results.get(row.id);
    const input = record.inputs?.[row.frame - 1];
    const selection = input?.selection as ResearchResult["selection"];
    const dimensions = source?.metadata.levels?.find(level => level.index === selection?.level)?.dimensions;
    if (!result?.selection || result.source_id !== source?.id || !result.source_sha256 ||
        result.source_sha256 !== record.result.source_sha256 || !Array.isArray(input?.raw_object_measurements) ||
        !selection || selectionKey(selection) !== selectionKey(result.selection) || !dimensions ||
        row.sourceT >= dimensions.t || !integer(selection.z) || selection.z >= dimensions.z ||
        (selection.c !== undefined && (!integer(selection.c) || selection.c >= dimensions.c)) ||
        selection.z_stop !== undefined || Number(row.object) > 0xffffffff) return null;
    const previous = observed.at(-1);
    const notes = row.notes.filter(note => !note.startsWith("Link skips") && note !== "Area unavailable");
    if (missing) notes.push(`${missing} frame${missing === 1 ? "" : "s"} marked missing`);
    if (unlinked) notes.push(`${unlinked} frame${unlinked === 1 ? "" : "s"} without a track observation`);
    if (previous && row.sourceT > previous.t + 1) notes.push(`Previous observation at T ${previous.t + 1}`);
    observed.push({ result, label: Number(row.object), measurements: input.raw_object_measurements,
      t: row.sourceT, time: row.elapsed, notes });
    missing = unlinked = 0;
  }
  return observed;
}

type TrackProps = Pick<TrajectoryProps, "busy" | "onOpenFrame" | "follow" | "renderTrackDetail"> & {
  selection: TrackChoice; points: Trajectory; trackNumber: number; unit: string;
};

function SelectedTrack(props: TrackProps) {
  const { follow, points, renderTrackDetail, trackNumber, unit, busy, onOpenFrame } = props;
  const frames = useMemo(() => follow ? observations(follow.record, points, follow.snapshot) : null,
    [follow?.record, follow?.snapshot, points]);
  if (!frames?.length || !follow) return <>{renderTrackDetail?.(points, trackNumber, onOpenFrame)}
    <TrajectoryPlot points={points} unit={unit} busy={busy} onSelect={index => onOpenFrame(points[index].frame_id)} />
  </>;
  return <ObservationControls {...props} frames={frames} viewer={follow.viewer} />;
}

function ObservationControls({ selection, points, unit, renderTrackDetail, onOpenFrame, frames, viewer, busy, trackNumber }: TrackProps & {
  frames: Observation[]; viewer: TrackViewer;
}) {
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const controls = useRef<HTMLDivElement>(null);
  const slider = useRef<HTMLInputElement>(null);
  const queued = useRef<(() => Promise<void>) | null>(null);
  const reading = useRef(false);
  const frame = frames[index];
  const locked = busy || viewer.locked || viewer.sourceId !== frame.result.source_id;
  const shown = viewer.selected?.id === frame.result.id && viewer.selected.revision === frame.result.revision_hash &&
    viewer.selected.label === frame.label;
  const painted = shown && viewer.selected?.painted;
  const last = index === frames.length - 1;

  // One read at a time. Scrubbing replaces the destination, never a queue
  // of intermediate frames. A superseded read cannot change the image or error.
  const seek = async (next: number, automatic = false) => {
    if (locked || !frames[next]) return;
    if (!automatic) setPlaying(false);
    setError("");
    setIndex(next);
    setLoading(true);
    const active = viewer.begin();
    const current = () => queued.current === read && active();
    const read = async () => {
      try {
        const ok = await viewer.show(frames[next], current);
        if (queued.current === read && !ok) setPlaying(false);
      } catch (caught) {
        if (!current()) return;
        setPlaying(false);
        setError(sanitizeRendererError(caught instanceof Error ? caught.message : "Could not show this observation."));
      }
    };
    queued.current = read;
    if (reading.current) return;
    reading.current = true;
    while (queued.current) {
      const job: () => Promise<void> = queued.current;
      await job();
      if (queued.current === job) { queued.current = null; setLoading(false); }
    }
    reading.current = false;
  };
  useLayoutEffect(() => {
    if (selection.keyboard) slider.current?.focus({ preventScroll: true });
    controls.current?.scrollIntoView?.({ block: "nearest" });
    // Re-selecting the same track returns to its current point and event reference.
    void seek(index);
    return () => { queued.current = null; };
  }, [selection]);
  useLayoutEffect(() => {
    if (locked) { queued.current = null; setLoading(false); setPlaying(false); }
  }, [locked]);

  const advance = useEffectEvent(() => {
    if (playing && !loading && painted && !document.hidden) void seek(index + 1, true);
  });
  useEffect(() => {
    if (!playing || loading) return;
    if (locked || !shown || last) { setPlaying(false); return; }
    if (!painted) return;
    const timer = window.setTimeout(advance, 650);
    return () => window.clearTimeout(timer);
  }, [playing, loading, locked, shown, last, painted, index]);
  useEffect(() => {
    if (!playing) return;
    const pause = () => setPlaying(false);
    window.addEventListener("blur", pause);
    document.addEventListener("visibilitychange", pause);
    return () => {
      window.removeEventListener("blur", pause);
      document.removeEventListener("visibilitychange", pause);
    };
  }, [playing]);

  const position = `${index + 1} of ${frames.length}`;
  const description = `${position}, T ${frame.t + 1}, ${frame.time} s, object ${frame.label}`;
  return <>
    <div className="trajectory-observations" role="group" aria-label={`Track ${trackNumber} observations`} ref={controls}
      aria-busy={loading || (shown && !painted)}>
      <div className="trajectory-position">
        <strong>Track {trackNumber}</strong>
        <span>{position}</span>
        <button type="button" disabled={busy || viewer.locked} onClick={() => viewer.open(frame.result)}>Open result</button>
      </div>
      {frames.length > 1 && <div className="trajectory-scrub">
        <button type="button" aria-label={playing ? "Pause observations" : "Play observations"}
          title={playing ? "Pause" : "Advance after each image loads, independent of acquisition time"}
          disabled={!playing && (locked || last || !painted || loading)} onClick={() => setPlaying(!playing)}>
          {playing ? <Pause aria-hidden /> : <Play aria-hidden />}
        </button>
        <button type="button" aria-label="Previous observation" title="Previous observation" disabled={locked || !index}
          onClick={() => void seek(index - 1)}><ChevronLeft aria-hidden /></button>
        <Slider ref={slider} min={1} max={frames.length} step={1} value={index + 1} aria-label="Track observation"
          aria-valuetext={description} disabled={locked} onChange={event => void seek(Number(event.target.value) - 1)} />
        <button type="button" aria-label="Next observation" title="Next observation" disabled={locked || last}
          onClick={() => void seek(index + 1)}><ChevronRight aria-hidden /></button>
      </div>}
      <div className="trajectory-frame" aria-live={playing ? "off" : "polite"} aria-atomic="true">
        <span>T {frame.t + 1}</span>
        <span title={`Elapsed time ${frame.time} s`}>{Number(frame.time.toPrecision(10))} s</span>
        <span>{loading || (shown && !painted) ? "Loading…" : shown ? `Object ${frame.label}` : "Not shown"}</span>
      </div>
      {frame.notes.length > 0 && <div>{frame.notes.join(". ")}</div>}
      {error && <div role="alert">{error}</div>}
    </div>
    {renderTrackDetail?.(points, trackNumber, id => {
      const next = frames.findIndex(item => item.result.id === id);
      if (next < 0 || viewer.sourceId !== frame.result.source_id) onOpenFrame(id);
      else void seek(next);
    })}
    <TrajectoryPlot points={points} unit={unit} busy={locked} position={index} onSelect={i => void seek(i)} />
  </>;
}

function TrajectoryPlot({ points, unit, busy, position, onSelect }: {
  points: Trajectory; unit: string; busy: boolean; position?: number; onSelect: (index: number) => void;
}) {
  if (!points.length || points.some((point) => !vector(point.centroid_world_xyz) || !finite(point.time_s))) return <p role="alert">The retained trajectory has invalid coordinates.</p>;
  const xs = points.map((p) => p.centroid_world_xyz[0]), ys = points.map((p) => p.centroid_world_xyz[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const scale = Math.min(300 / (x1 - x0 || 1), 180 / (y1 - y0 || 1));
  const xy = points.map((p) => [190 + (p.centroid_world_xyz[0] - (x0 + (x1 - x0) / 2)) * scale, 115 - (p.centroid_world_xyz[1] - (y0 + (y1 - y0) / 2)) * scale]);
  return <figure className="trajectory-plot"><figcaption>Selected track, world XY projection ({unit}), equal axis scale. Dashed segments span skipped frames. Select an observation to open its source frame.</figcaption>
    <svg viewBox="0 0 380 230" role="group" aria-label="Selected trajectory in world XY coordinates">
      {xy.slice(1).map((p, index) => <line key={index} x1={xy[index][0]} y1={xy[index][1]} x2={p[0]} y2={p[1]} strokeDasharray={points[index + 1].gap_before ? "5 4" : undefined} />)}
      {xy.map((p, index) => <g key={index} className="trajectory-point" role="button" tabIndex={busy ? -1 : 0} aria-disabled={busy}
        aria-pressed={position === undefined ? undefined : position === index}
        aria-label={`Open frame at ${points[index].time_s} seconds, object ${points[index].label}`}
        onClick={() => { if (!busy) onSelect(index); }} onKeyDown={(e) => { if (!busy && ["Enter", " "].includes(e.key)) { e.preventDefault(); onSelect(index); } }}>
        <circle className="trajectory-hit" cx={p[0]} cy={p[1]} r={10} /><circle cx={p[0]} cy={p[1]} r={3} />
        <title>{`${points[index].time_s} s; XYZ ${points[index].centroid_world_xyz.join(", ")} ${unit}`}</title>
      </g>)}
      <text x="8" y="220">X {format(x0)} to {format(x1)}, Y {format(y0)} to {format(y1)}</text>
    </svg>
  </figure>;
}
