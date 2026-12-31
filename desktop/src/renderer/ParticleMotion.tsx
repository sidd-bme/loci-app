import { memo, useMemo, useState } from "react";
import { Download } from "lucide-react";
import type { ResearchDesktopApi, ResearchSnapshot } from "../shared/research-contracts";
import type { TrackingRecord, TrackViewer } from "./ResearchTemporalPanel";
import type { Trajectory } from "./TemporalEventSeries";
import { trackScope, type TrackScope } from "./track-measurements";
import { checkedMotion, type MotionSettings, type MotionView, type MotionLag } from "./particle-motion";
import { sanitizeRendererError } from "./ContextHelp";
import { displayMeasurementUnit } from "./measurement-unit";
import { ResultPager } from "./ResultPager";
import "./ParticleMotion.css";

type Controls = {
  api: ResearchDesktopApi; busy: boolean; onBusy: (value: boolean) => void;
  onOpenFrame: (id: string) => void; onReview?: () => void; selected?: TrackViewer["selected"];
};
const format = (n: number) => String(Number(n.toPrecision(9)));
// Keep closely spaced frame times distinct. Compact distance labels retain
// the exact number in the data element and in the export.
const reading = (n: number, label = format(n)) => <data value={n} title={String(n)}>{label}</data>;
const distance = (n: number) => reading(n, String(Number(n.toPrecision(5))));
const pageSize = 50;

export function ParticleMotionPanel({ record, snapshot, points, ...controls }: Controls & {
  record: TrackingRecord; snapshot: ResearchSnapshot; points: Trajectory;
}) {
  const scope = useMemo(() => trackScope(record, points, snapshot), [record, points, snapshot]);
  return <details className="particle-motion">
    <summary>Particle motion</summary>
    {typeof scope === "string" ? <p>{scope}</p> :
      scope.rows.some(r => r.sourceT !== null && scope.results.get(r.id)?.selection?.c !== scope.plane.c)
        ? <p>Choose a track with all masks on one channel.</p>
        : <MotionEditor {...controls} scope={scope} key={JSON.stringify([snapshot.project.project_id,
          scope.graph.id, scope.graph.revision_hash, scope.graphHash, scope.graph.review, points[0].frame_id, points[0].label])} />}
  </details>;
}

function MotionEditor({ api, scope, busy, onBusy, onReview, ...navigation }: Controls & { scope: TrackScope }) {
  const [by, setBy] = useState<MotionSettings["lag_by"]>("seconds");
  const [view, setView] = useState<MotionView | null>(null);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const locked = busy || pending;
  const { graph, unit, rows } = scope;
  function reset() { setView(null); setMessage(""); setError(""); }

  async function run(exporting: boolean) {
    if (locked || (exporting && !view?.reviewed)) return;
    const settings = { start_frame_id: rows[0].id, start_label: Number(rows[0].object), unit, lag_by: by };
    const request = { result_id: graph.id, revision_hash: graph.revision_hash, particle_motion: settings };
    setPending(true);
    onBusy(true);
    if (!exporting) setView(null);
    setError("");
    setMessage(exporting ? "Exporting motion…" : "Checking original masks…");
    try {
      if (exporting && view) {
        const receipt = await api.execute("particle_motion_export", { ...request, motion_sha256: view.motion_sha256 }) as
          { motion_sha256: string; frames: number; lags: number } | null;
        if (receipt !== null && (receipt?.motion_sha256 !== view.motion_sha256 ||
            receipt.frames !== view.frames.length || receipt.lags !== view.lags.length))
          throw new Error("The export differs from this motion measurement.");
        setMessage(receipt ? `Exported ${receipt.frames} frames and ${receipt.lags} ${receipt.lags === 1 ? "lag" : "lags"} with tracking history.` : "");
      } else {
        setView(checkedMotion(await api.execute("tracking_result", request), scope, settings));
        setMessage("");
      }
    } catch (cause) {
      reset();
      setError(sanitizeRendererError(cause instanceof Error ? cause.message : "Inspect the saved track and measure again."));
    } finally {
      setPending(false);
      onBusy(false);
    }
  }

  return <>
    <label>Group displacements by<select disabled={locked} value={by}
      onChange={e => { reset(); setBy(e.target.value as MotionSettings["lag_by"]); }}>
      <option value="seconds">Saved elapsed time (s)</option>
      <option value="schedule">Scheduled frames</option>
    </select></label>
    {by === "schedule" && <p>Equal frame counts can span different times. Check the elapsed range for each lag.</p>}
    {unit === "pixel" && <p>Pixel size unavailable. Distances use pixels.</p>}
    <div className="research-actions">
      <button type="button" disabled={locked} onClick={() => void run(false)}>Measure motion</button>
      {view?.reviewed && <button type="button" disabled={locked} onClick={() => void run(true)}>
        <Download size={15} aria-hidden />Export motion</button>}
    </div>
    {message && <p role="status">{message}</p>}
    {error && <p role="alert">{error}</p>}
    {view && <>
      <MotionResults view={view} scope={scope} busy={locked} {...navigation} />
      {!view.reviewed && <>
        <p>To export, review the saved track and measure again.</p>
        {onReview && <button type="button" disabled={locked} onClick={onReview}>Open tracking result</button>}
      </>}
    </>}
  </>;
}

const LagPlot = memo(function LagPlot({ view }: { view: MotionView }) {
  const max = Math.max(...view.lags.map(row => row.msd));
  const end = view.lags.at(-1)!.lag;
  const seconds = view.settings.lag_by === "seconds";
  return <figure>
    <figcaption>Mean squared displacement ({displayMeasurementUnit(view.msd_unit)})</figcaption>
    <div className="motion-chart">
      <div>{max > 0 && distance(max)}<span>0</span></div>
      <svg viewBox="0 0 300 108" aria-hidden="true">
        <path d="M1 5V102H299" stroke="var(--ink-secondary)" fill="none" />
        {view.lags.map(row => <circle key={row.lag} cx={1 + 293 * (row.lag / end)}
          cy={102 - (max > 0 ? 96 * (row.msd / max) : 0)} r={view.lags.length > 200 ? 2 : 3}
          stroke="var(--ink)" fill={row.pairs === 1 ? "var(--surface-2)" : "var(--ink)"} />)}
      </svg>
      <div><span>0</span><span>{seconds ? "Lag (s)" : "Lag (frames)"}</span>{reading(end)}</div>
    </div>
    {view.lags.some(r => r.pairs === 1) && <small>Open circles show one pair.</small>}
  </figure>;
});

function LagRow({ row, schedule }: { row: MotionLag; schedule: boolean }) {
  return <tr>
    <td>{reading(row.lag)}</td>
    {schedule && <td>{reading(row.min_s)}
      {format(row.max_s) !== format(row.min_s) && <>–{reading(row.max_s)}</>}</td>}
    <td data-align="numeric">{distance(row.msd)}</td>
    <td data-align="numeric">{row.pairs}
      {row.gap_pairs > 0 && <small>{row.gap_pairs} across gaps</small>}
      {row.skipped_t_pairs > 0 && <small>{row.skipped_t_pairs} across T jumps</small>}
      {row.uncertain_pairs > 0 && <small>{row.uncertain_pairs} uncertain</small>}
    </td>
  </tr>;
}

function MotionResults({ view, scope, busy, onOpenFrame, selected }: Pick<Controls, "busy" | "onOpenFrame" | "selected"> & {
  view: MotionView; scope: TrackScope;
}) {
  const [frames, setFrames] = useState(false);
  const [page, setPage] = useState(0);
  const unit = displayMeasurementUnit(scope.unit);
  const schedule = view.settings.lag_by === "schedule";
  const start = page * pageSize;
  const stop = start + pageSize;
  const n = view.frames.filter(row => row.status === "observed").length;
  return <>
    <p>{n} observations over {reading(view.frames.at(-1)!.elapsed_s - view.frames[0].elapsed_s)} s.
      {" "}Net displacement {distance(view.frames.at(-1)!.from_start!)} {unit}.</p>
    <p>Timing from {view.time_declaration}</p>
    {view.registration === "translation" && <p>Positions include the saved registration shifts.</p>}
    <LagPlot view={view} />
    <div className="research-actions" role="group" aria-label="Motion table">
      <button type="button" aria-pressed={!frames} onClick={() => { setFrames(false); setPage(0); }}>MSD by lag</button>
      <button type="button" aria-pressed={frames} onClick={() => { setFrames(true); setPage(0); }}>Steps by frame</button>
    </div>
    <div key={String(frames) + page} className="research-result-table" role="region" aria-label="Motion measurements" tabIndex={0}>
      {frames ? <table aria-label="Displacements by frame">
        <thead><tr><th>Frame</th><th>Time (s)</th><th>Step ({unit})</th><th data-align="numeric">From start ({unit})</th></tr></thead>
        <tbody>{view.frames.slice(start, stop).map((row, index) => {
          const current = selected?.painted && row.result_id === selected.id &&
            row.revision_hash === selected.revision && row.label === selected.label;
          const { step } = row;
          return <tr key={row.frame} className={current ? "selected" : undefined}>
            <td>{row.t === null ? row.frame : <>
              <button type="button" disabled={busy} aria-current={current ? "true" : undefined}
                aria-label={`Show motion frame ${row.frame}, T ${row.t + 1}`}
                onClick={e => {
                  e.currentTarget.closest("tr")?.scrollIntoView?.({ block: "nearest" });
                  onOpenFrame(row.result_id!);
                }}>{row.frame}</button>
              <small>T {row.t + 1}</small>
            </>}</td>
            <td>{reading(row.elapsed_s)}{step && <small>Δt {reading(step.dt_s)}</small>}
              {row.status === "observed" && scope.rows[start + index].notes.map(note => <small key={note}>{note}</small>)}
            </td>
            {row.status === "observed" ? <>
              <td>{step ? <>{distance(step.distance)}<small>ΔX {distance(step.dx)}</small><small>ΔY {distance(step.dy)}</small></> : "—"}
                {row.mask_touches_edge && <small>Mask at edge</small>}
                {step && step.skipped_t > 0 && <small>From T {row.t! - step.skipped_t}</small>}
              </td>
              <td data-align="numeric">{distance(row.from_start!)}</td>
            </> : <td colSpan={2}>{scope.rows[start + index].notes.join(". ")}</td>}
          </tr>;
        })}</tbody>
      </table> : <table aria-label="Mean squared displacement by lag">
        <thead><tr><th>{schedule ? "Frames" : "Lag (s)"}</th>{schedule && <th>Time (s)</th>}
          <th data-align="numeric">MSD ({displayMeasurementUnit(view.msd_unit)})</th><th data-align="numeric">Pairs</th></tr></thead>
        <tbody>{view.lags.slice(start, stop).map(row => <LagRow key={row.lag} row={row} schedule={schedule} />)}</tbody>
      </table>}
    </div>
    <ResultPager page={page} size={pageSize} total={frames ? view.frames.length : view.lags.length}
      label={frames ? "Motion frames" : "Motion lags"} onChange={setPage} />
    {frames ? <p>Each step starts at the previous observation. Select a frame to inspect its mask.</p> :
      <p>Pairs can overlap on this track. Gaps and uncertain links count when both endpoints are observed.</p>}
    <details>
      <summary>How to read motion</summary>
      <p>Gaps skip scheduled observations. T jumps skip source frames. No positions are interpolated.
        Mask changes and drift can move the centre. No diffusion coefficient is fitted.</p>
    </details>
  </>;
}
