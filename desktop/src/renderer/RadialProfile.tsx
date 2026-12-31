import { useLayoutEffect, useMemo, useState } from "react";
import { Download } from "lucide-react";
import type { ResearchDesktopApi, ResearchSnapshot } from "../shared/research-contracts";
import type { TrackingRecord, TrackViewer } from "./ResearchTemporalPanel";
import { radialFootprint } from "./radial-footprint";
import type { Trajectory } from "./TemporalEventSeries";
import { ResultPager } from "./ResultPager";
import { displayMeasurementUnit } from "./measurement-unit";
import { sanitizeRendererError } from "./ContextHelp";
import { checkedProfile, radialScope, type RadialProfile, type RadialScope, type Ring } from "./radial-profile";
import "./RadialProfile.css";

type Controls = {
  api: ResearchDesktopApi; busy: boolean; onBusy: (value: boolean) => void;
  onOpenFrame: (id: string) => void; onReview?: () => void;
  viewer?: Pick<TrackViewer, "selected" | "onFootprint">;
};
const format = (value: number) => String(Number(value.toPrecision(9)));
const reading = (value: number) => <data value={value} title={String(value)}>{format(value)}</data>;
const pageSize = 50;

export function RadialProfilePanel({ record, points, snapshot, ...controls }: Controls & {
  record: TrackingRecord; points: Trajectory; snapshot: ResearchSnapshot;
}) {
  const scope = useMemo(() => radialScope(record, points, snapshot), [record, points, snapshot]);
  const [open, setOpen] = useState(false);
  return <details className="radial-profile" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>Radial intensity over time</summary>
    {typeof scope === "string" ? <p>{scope}</p> :
      <ProfileEditor {...controls} viewer={open ? controls.viewer : undefined} scope={scope} key={JSON.stringify([snapshot.project.project_id,
        scope.graph.revision_hash, scope.graph.review, points[0].frame_id, points[0].label])} />}
  </details>;
}

function ProfileEditor({ scope, api, busy, onBusy, onOpenFrame, onReview, viewer }: Controls & { scope: RadialScope }) {
  const { source, graph, plane, rows, spacing } = scope;
  const [channel, setChannel] = useState(plane.c);
  const [width, setWidth] = useState(String(Math.max(...spacing)));
  const [rings, setRings] = useState("5");
  const [profile, setProfile] = useState<RadialProfile | null>(null);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const locked = busy || pending;
  const unit = displayMeasurementUnit(scope.unit);
  const validWidth = /^(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/iu.test(width.trim()) &&
    Number(width) >= 1e-12 && Number(width) <= 1e9;
  const validRings = /^\d+$/u.test(rings.trim()) && Number(rings) >= 2 && Number(rings) <= 32;
  const valid = validWidth && validRings && channel >= 0 && channel < scope.channels;
  const reset = () => { setProfile(null); setError(""); setMessage(""); };

  async function run(exporting: boolean) {
    if (locked || !valid || (exporting && !profile?.reviewed)) return;
    const settings = { start_frame_id: rows[0].id, start_label: Number(rows[0].object),
      channel, width: Number(width), unit: scope.unit, rings: Number(rings) };
    const request = { result_id: graph.id, revision_hash: graph.revision_hash, radial_profile: settings };
    setPending(true);
    onBusy(true);
    if (!exporting) setProfile(null);
    setError("");
    setMessage(exporting ? "Exporting profile…" : "Reading original pixels…");
    try {
      if (exporting && profile) {
        const receipt = await api.execute("radial_profile_export", { ...request, profile_sha256: profile.profile_sha256 }) as
          { profile_sha256: string; rows: number } | null;
        if (receipt !== null && (receipt?.profile_sha256 !== profile.profile_sha256 ||
            receipt.rows !== profile.frames.length * settings.rings)) throw new Error("The export differs from this profile.");
        setMessage(receipt ? `Exported ${receipt.rows} rows with settings and review history.` : "");
      } else {
        setProfile(checkedProfile(await api.execute("tracking_result", request), scope, settings));
        setMessage("");
      }
    } catch (cause) {
      reset();
      setError(sanitizeRendererError(cause instanceof Error ? cause.message : "Check the tracking result and measure again."));
    } finally {
      setPending(false);
      onBusy(false);
    }
  }

  function field(label: string, value: string, change: (draft: string) => void, ok: boolean) {
    return <label>{label}<input value={value} disabled={locked} aria-invalid={!ok} inputMode="decimal"
      onFocus={e => { e.currentTarget.dataset.initial = value; }}
      onChange={e => { reset(); change(e.target.value); }} onKeyDown={e => {
        if (e.key === "Escape") {
          e.preventDefault(); e.stopPropagation();
          if (e.currentTarget.dataset.initial !== undefined) change(e.currentTarget.dataset.initial);
        }
      }} /></label>;
  }
  return <>
    <p>Measure all pixels around each mask centre, including pixels outside the mask.</p>
    <label>Raw signal<select value={channel} disabled={locked} onChange={e => { reset(); setChannel(Number(e.target.value)); }}>
      {Array.from({ length: scope.channels }, (_, c) => <option key={c} value={c}>
        Ch {c + 1}{source.metadata.channel_names?.[c] && ` (${source.metadata.channel_names[c]})`}
      </option>)}
    </select></label>
    <div className="research-grid">
      {field(`Ring width (${unit})`, width, setWidth, validWidth)}
      {field("Rings", rings, setRings, validRings)}
    </div>
    {valid ? <p>Radius {format(Number(width) * Number(rings))} {unit}. {scope.unit === "pixel"
      ? "Pixel distances only. Physical spacing is unavailable."
      : <>Pixels {format(spacing[1])} × {format(spacing[0])} {unit} (X × Y).</>}</p>
      : <p role="alert">Enter a width from 1e-12 to 1e9 {unit} and 2–32 whole rings.</p>}
    <div className="research-actions">
      <button type="button" disabled={locked || !valid} onClick={() => void run(false)}>Measure rings</button>
      {profile?.reviewed && <button type="button" disabled={locked} onClick={() => void run(true)}>
        <Download size={15} aria-hidden />Export profile</button>}
    </div>
    {error && <p role="alert">{error}</p>}
    {message && <p role="status">{message}</p>}
    {profile && <>
      <ProfileTable view={profile} scope={scope} onOpenFrame={onOpenFrame} busy={locked} viewer={viewer} />
      {!profile.reviewed && <>
        <p>For export, review the saved track and measure again.</p>
        {onReview && <button type="button" disabled={locked} onClick={onReview}>Open tracking result</button>}
      </>}
    </>}
  </>;
}

function Trace({ view, compare }: { view: RadialProfile; compare: number }) {
  const times = view.frames.map(f => f.elapsed_s);
  const values = view.frames.flatMap(f => f.rings ? [f.rings[0].mean, f.rings[compare].mean] : [])
    .filter((n): n is number => n !== null);
  if (!values.length) return <p>No pixels in either band. Increase the width or choose another ring.</p>;
  const min = Math.min(...values), max = Math.max(...values);
  const x = (n: number) => 6 + 288 * (n - times[0]) / (times.at(-1)! - times[0]);
  const y = (n: number) => min === max ? 50 : 94 - 88 * (n - min) / (max - min);
  return <figure>
    <figcaption>Raw mean intensity. Circles show the centre and squares show ring {compare + 1}. Open marks indicate clipping.</figcaption>
    <div className="radial-chart">
    <div className="radial-scale">{reading(max)}{max !== min && reading(min)}</div>
    <svg viewBox="0 0 300 100" aria-hidden="true">
      <path d="M1 1V99H299" stroke="var(--ink-secondary)" fill="none" />
      {view.frames.map(frame => {
        const centre = frame.rings?.[0], outer = frame.rings?.[compare];
        return <g key={frame.frame} transform={`translate(${x(frame.elapsed_s)} 0)`}>
          {outer && outer.mean !== null && <rect x={-4} y={y(outer.mean) - 4} width={8} height={8}
            fill={outer.clipped ? "none" : "var(--mineral)"} stroke="var(--mineral)" />}
          {centre && centre.mean !== null && <circle cy={y(centre.mean)} r={2.5}
            fill={centre.clipped ? "none" : "var(--ink)"} stroke="var(--ink)" />}
        </g>;
      })}
    </svg>
    <div className="radial-axis"><span>{reading(times[0])} s</span>Elapsed<span>{reading(times.at(-1)!)} s</span></div>
    </div>
  </figure>;
}

function signal(ring: Ring) {
  return <>{ring.mean === null ? "Empty" : reading(ring.mean)}
    <small>{ring.count} px{ring.clipped ? ", clipped" : ""}</small></>;
}

function ProfileTable({ view, scope, busy, onOpenFrame, viewer }: Pick<Controls, "busy" | "onOpenFrame" | "viewer"> & {
  scope: RadialScope; view: RadialProfile;
}) {
  const [compare, setCompare] = useState(view.settings.rings - 1);
  const [inspected, setInspected] = useState<number | null>(null);
  const [page, setPage] = useState(0);
  const { selected, onFootprint } = viewer ?? {};
  const current = selected?.painted && onFootprint ? view.frames.find(row =>
    row.result_id === selected.id && row.revision_hash === selected.revision && row.label === selected.label) : undefined;
  const rows = view.frames.slice(page * pageSize, (page + 1) * pageSize);
  const active = inspected !== null && onFootprint ? current?.frame : inspected;
  const detail = rows.find(row => row.frame === active);
  const footprint = useMemo(() => radialFootprint(view, current, compare), [view, current, compare]);
  useLayoutEffect(() => {
    if (!footprint || !onFootprint) return;
    onFootprint(footprint);
    return () => onFootprint(null);
  }, [footprint, onFootprint]);
  const unit = displayMeasurementUnit(scope.unit);
  const range = (i: number) => `${format(view.edges[i])}–${format(view.edges[i + 1])}`;
  return <>
    <label>Compare centre (0–{format(view.edges[1])} {unit}) with
      <select value={compare} onChange={e => setCompare(Number(e.target.value))}>
        {view.edges.slice(1,-1).map((_, i) => <option key={i} value={i + 1}>Ring {i + 2}, {range(i + 1)} {unit}</option>)}
      </select>
    </label>
    <Trace view={view} compare={compare} />
    <p>Clipped means use available pixels only. Select a frame to inspect all rings.</p>
    {footprint && current && <p className="radial-key">
      Frame {current.frame} on Ch {current.mask_channel! + 1}.
      {current.mask_channel !== view.settings.channel && ` Signal from Ch ${view.settings.channel + 1}.`}
      {footprint.centre.length > 0 && <span>Centre</span>}
      {footprint.ring.length > 0 && <span className="radial-outer">Ring {compare + 1}</span>}
    </p>}
    <div className="research-result-table" tabIndex={0} role="region" aria-label="Radial measurement rows">
      <table aria-label="Raw means by elapsed time"><thead>
        <tr><th>Frame</th><th>Elapsed (s)</th><th>Centre</th><th>Ring {compare + 1}</th></tr>
      </thead><tbody>
        {rows.map((row, index) => {
          const ref = scope.rows[index + page * pageSize];
          return <tr key={row.frame} className={row === detail ? "selected" : undefined}>
            <td>{row.t === null ? row.frame : <>
              <button type="button" disabled={busy} aria-label={`Inspect frame ${row.frame}, T ${row.t + 1}`}
                aria-current={row === detail ? "true" : undefined}
                onClick={event => {
                  event.currentTarget.closest("tr")?.scrollIntoView?.({ block: "nearest" });
                  setInspected(row.frame);
                  onOpenFrame(ref.id);
                }}>{row.frame}</button>
              <small>T {row.t + 1}</small>
            </>}</td>
            <td>{reading(row.elapsed_s)}{row.rings && ref.notes.map(note => <small key={note}>{note}</small>)}
              {row.mask_touches_edge && <small>Mask at edge</small>}</td>
            {row.rings ? <><td>{signal(row.rings[0])}</td><td>{signal(row.rings[compare])}</td></>
              : <td colSpan={2}>{ref.notes.join(". ")}</td>}
          </tr>;
        })}
      </tbody></table>
    </div>
    <ResultPager page={page} size={pageSize} total={view.frames.length} label="Radial frames" onChange={setPage} />
    {detail?.rings && <div className="research-result-table radial-rings" tabIndex={0}
      role="region" aria-label="Selected frame measurements">
      <table aria-label={`All rings for frame ${detail.frame}`}>
        <caption>Frame {detail.frame}, object {detail.label} at {format(detail.elapsed_s)} s</caption>
        <thead><tr><th>Radius ({unit})</th><th>Raw mean</th></tr></thead>
        <tbody>{detail.rings.map((ring, i) => <tr key={i}><td>{range(i)}</td><td>{signal(ring)}</td></tr>)}</tbody>
      </table>
    </div>}
    <p>Optical attenuation can change the profile. Each frame follows the same track.</p>
  </>;
}
