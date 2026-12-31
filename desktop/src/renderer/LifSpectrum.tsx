import { useId, useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import type { LifEmissionScan, LifPreview, LifRegion as Region } from "../shared/lif-emission";
import type { ResearchDesktopApi } from "../shared/research-contracts";
import { FitReadout, MapTools, mapPreview, useUnmix } from "./LifUnmix";
import {
  center, format, interval, matchRegion, pixels, roles, sameArea, spacing, type Regions, type Role,
} from "./lif-comparison";
import {
  ComparisonFiles, ComparisonReadout, RegionTools, useComparison, type RunMeasurement,
} from "./LifSpectrumComparison";
import "./LifSpectrum.css";

type Point = [number, number];
type Props = {
  sourceName: string;
  scan: LifEmissionScan;
  busy: boolean;
  onRegion: (roi: Region) => void;
};

function table(scan: LifEmissionScan) {
  const n = pixels(scan);
  return [
    ["source_sha256", "roi_x", "roi_y", "roi_width", "roi_height", "n", "start_nm", "end_nm",
      "sum", "mean", "minimum", "maximum", "at_ceiling"],
    ...scan.bands.map(b => [scan.source_sha256, ...scan.roi, n, b.start_nm, b.end_nm,
      b.sum, b.sum / n, b.minimum, b.maximum, b.at_ceiling]),
  ].map(row => row.join("\t")).join("\n");
}

function CopyTable({ scan, busy }: Pick<Props, "scan" | "busy">) {
  const [status, setStatus] = useState<"idle" | "copying" | "copied" | "failed">("idle");
  async function copy() {
    setStatus("copying");
    try {
      await navigator.clipboard.writeText(table(scan));
      setStatus("copied");
    } catch {
      setStatus("failed");
    }
  }
  return <>
    <button type="button" disabled={busy || status === "copying"} onClick={copy}>Copy table</button>
    {status === "copied" && <span role="status">Copied as TSV</span>}
    {status === "failed" && <span role="alert">Couldn’t copy the table. Check clipboard access.</span>}
  </>;
}

function nativePoint(event: PointerEvent<HTMLImageElement>, scan: LifEmissionScan): Point | null {
  const box = event.currentTarget.getBoundingClientRect();
  if (!box.width || !box.height) return null;
  return [
    Math.max(0, Math.min(scan.width, (event.clientX - box.left) * scan.width / box.width)),
    Math.max(0, Math.min(scan.height, (event.clientY - box.top) * scan.height / box.height)),
  ];
}

// Include intersected native pixels. A drag ending exactly on an edge excludes the next pixel.
function rectangle(a: Point, b: Point): Region | null {
  if (a[0] === b[0] || a[1] === b[1]) return null;
  const x = Math.floor(Math.min(a[0], b[0]));
  const y = Math.floor(Math.min(a[1], b[1]));
  return [x, y, Math.ceil(Math.max(a[0], b[0])) - x, Math.ceil(Math.max(a[1], b[1])) - y];
}

function FieldPreview({ scan, busy, onRegion, index, active, regions, image, sample }: Omit<Props, "sourceName"> & {
  index: number; active: Role | null; regions: Regions; image?: ReturnType<typeof mapPreview>; sample?: Region;
}) {
  const { width, height } = scan;
  const [drag, setDrag] = useState<{ id: number; start: Point; area: Region | null } | null>(null);
  const target = sample ?? (active ? regions[active]?.roi : scan.roi);
  const outlines: { area: Region; role?: Role; draft?: boolean }[] = [];
  if (active) {
    for (const role of roles) {
      const area = regions[role]?.roi;
      if (area && !(drag?.area && role === active)) outlines.push({ area, role });
    }
  } else if (!drag?.area && target && (target[2] !== width || target[3] !== height)) outlines.push({ area: target });
  if (drag?.area) outlines.push({ area: drag.area, role: active ?? undefined, draft: true });
  const hint = useId();
  function move(event: PointerEvent<HTMLImageElement>, finish: boolean) {
    if (!drag || drag.id !== event.pointerId || busy) return;
    const point = nativePoint(event, scan);
    const area = point && rectangle(drag.start, point);
    if (!finish) return setDrag({ ...drag, area });
    setDrag(null);
    if (area && (!target || !sameArea(area, target))) onRegion(area);
  }
  function cancel(event: PointerEvent<HTMLImageElement>) {
    if (drag?.id === event.pointerId) setDrag(null);
  }
  return <>
    <div className="lif-spectrum-field" style={{ aspectRatio: `${width} / ${height}`, maxWidth: `min(var(--field-width), var(--field-height) * ${width / height})` }}>
      <img src={image?.src ?? scan.bands[index].preview} alt={image?.alt ?? "Emission preview"} draggable={false}
        tabIndex={-1} aria-describedby={hint}
        onPointerDown={event => {
          if (busy || drag || event.button !== 0 || !event.isPrimary) return;
          const start = nativePoint(event, scan);
          if (!start) return;
          event.currentTarget.focus({ preventScroll: true });
          event.currentTarget.setPointerCapture?.(event.pointerId);
          setDrag({ id: event.pointerId, start, area: null });
        }}
        onPointerMove={event => move(event, false)}
        onPointerUp={event => move(event, true)}
        onPointerCancel={cancel}
        onLostPointerCapture={cancel}
        onBlur={() => setDrag(null)}
        onKeyDown={event => {
          if (event.key === "Escape" && drag) {
            event.stopPropagation();
            setDrag(null);
          }
        }} />
      {!busy && outlines.map(({ area: [x, y, w, h], role, draft }) =>
        <svg key={role ?? "area"} data-role={role} viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" aria-hidden="true">
          <rect x={x} y={y} width={w} height={h} stroke="black" strokeWidth="3.5" />
          <rect x={x} y={y} width={w} height={h} stroke="white" strokeWidth="1.5"
            strokeDasharray={draft ? "4 3" : role === "B" ? "7 4" : role === "Background" ? "2 3" : undefined} />
        </svg>)}
      {!busy && active && outlines.map(({ area: [x, y, , h], role }) =>
        <span aria-hidden="true" className="lif-overlay" key={role} style={{
          left: `min(${100 * x / width}%, 100% - 2em)`,
          top: y / height > 0.15 ? `calc(${100 * y / height}% - 1.6em)` : `min(${100 * (y + h) / height}%, 100% - 1.6em)`,
        }}>{role === "Background" ? "Bg" : role}</span>)}
    </div>
    <div className="lif-spectrum-row" id={hint}>
      {!busy && <span>{drag?.area ? `${drag.area[2]} × ${drag.area[3]} px`
        : active ? `Drag to measure ${active}` : sample ? "Drag to sample" : "Drag to measure"}</span>}
      <span>{image?.scale ?? `Shared display 0–${scan.display_max}`}</span>
    </div>
  </>;
}

function Coordinates({ scan, busy, onRegion, active, target }: Omit<Props, "sourceName"> & {
  active: Role | "Sample" | null; target?: Region;
}) {
  const initial = () => target?.map(String) ?? ["", "", "", ""];
  const [draft, setDraft] = useState(initial);
  const hint = useId();
  const [x, y, w, h] = draft.map(Number);
  const area: Region = [x, y, w, h];
  const valid = draft.every(value => /^\d+$/u.test(value)) && w > 0 && h > 0 &&
    x + w <= scan.width && y + h <= scan.height;
  const ready = valid && !busy && (!target || !sameArea(area, target));
  return <form className="lif-spectrum-coordinates"
    onKeyDown={event => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setDraft(initial());
      }
    }}
    onSubmit={event => {
      event.preventDefault();
      if (ready) onRegion(area);
    }}>
    <p id={hint}>Top left is (0, 0). Use whole pixels within {scan.width} × {scan.height}.</p>
    {["X", "Y", "Width", "Height"].map((name, i) => <label key={name}>{name}
      <input aria-label={`${active ?? "Area"} ${name}`} aria-describedby={hint} type="text" inputMode="numeric"
        disabled={busy} value={draft[i]}
        onChange={event => setDraft(draft.map((v, j) => i === j ? event.target.value : v))} />
    </label>)}
    {!valid && (target || draft.every(Boolean)) && <p role="alert">Enter a nonempty area inside the field.</p>}
    <button type="submit" disabled={!ready}>Measure {active ?? "area"}</button>
  </form>;
}

/** Only the opaque preview identifier and native pixel bounds go back to the reader. */
type MeasurementProps = {
  initial: LifPreview;
  api: ResearchDesktopApi;
  busy: boolean;
  onBusyChange: (pending: boolean) => void;
};

export function LifMeasurement(props: MeasurementProps) {
  if (!props.initial.scan.bands.length) return <p role="status">No emission bands available.</p>;
  return <Session key={`${props.initial.preview_id}:${props.initial.scan.source_sha256}`} {...props} />;
}

function Session({ initial, api, busy, onBusyChange }: MeasurementProps) {
  const [scan, setScan] = useState(initial.scan);
  const [failed, setFailed] = useState(false);
  const pending = useRef(false);
  const mounted = useRef(false);
  const resume = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useLayoutEffect(() => {
    if (busy) return;
    if (document.activeElement === document.body) resume.current?.();
    resume.current = null;
  }, [busy]);
  const run: RunMeasurement = async task => {
    if (busy || pending.current || failed || !api.measureLifRegion) return;
    const focus = document.activeElement;
    const panel = focus?.closest(".lif-spectrum");
    if (panel && focus instanceof HTMLElement) {
      const coordinates = focus.closest(".lif-spectrum-coordinates");
      // A new measurement can replace the form or temporarily disable the invoking button.
      resume.current = () => {
        if (coordinates) panel.querySelector<HTMLInputElement>("details[open] input")?.focus();
        else if (focus.isConnected && !focus.matches(":disabled")) focus.focus({ preventScroll: true });
        else panel.querySelector<SVGSVGElement>('[role="slider"]')?.focus({ preventScroll: true });
      };
    }
    pending.current = true;
    onBusyChange(true);
    try {
      await task(async roi => {
        try {
          if (!mounted.current) throw new Error();
          const value = await api.measureLifRegion!({ preview_id: initial.preview_id, roi });
          if (!mounted.current) throw new Error();
          return matchRegion(initial.scan, roi, value);
        } catch {
          if (mounted.current) {
            setFailed(true);
            void api.closeLifPreview?.(initial.preview_id).catch(() => {});
          }
          throw new Error("Couldn’t verify this measurement.");
        }
      }, () => mounted.current);
    } catch {
      setFailed(true);
    } finally {
      pending.current = false;
      if (mounted.current) onBusyChange(false);
    }
  };
  if (failed) return <p role="alert">Couldn’t verify this measurement. Reopen the original Leica file.</p>;
  return <Spectrum sourceName={initial.source_name} scan={scan} busy={busy} run={api.measureLifRegion && run}
    api={api} id={initial.preview_id}
    onRegion={roi => run(async read => {
      const next = await read(roi);
      setScan({ ...next, bands: next.bands.map((band, i) => ({ ...band, preview: initial.scan.bands[i].preview })) });
    })} />;
}

export function LifSpectrum(props: Props) {
  if (!props.scan.bands.length) return <p role="status">No emission bands available.</p>;
  return <Spectrum key={props.scan.source_sha256} {...props} />;
}

function Spectrum({ sourceName, scan, busy, onRegion, run, api, id }: Props & {
  run?: RunMeasurement; api?: ResearchDesktopApi; id?: string;
}) {
  const { bands, roi } = scan;
  // Begin on the band with the most signal. A new region never moves the selected band.
  const [selected, setSelected] = useState(() =>
    bands.reduce((best, b, i) => b.sum > bands[best].sum ? i : best, 0));
  const [hover, setHover] = useState<number | null>(null);
  const last = bands.length - 1;
  const index = Math.min(hover ?? selected, last);
  const band = bands[index];
  const label = interval(band);
  const n = pixels(scan);
  const field: Region = [0, 0, scan.width, scan.height];
  const whole = sameArea(roi, field);
  const comparison = useComparison(scan, run, select);
  const { active, regions, traces, plot } = comparison;
  const maps = useUnmix(api, id, run, regions);
  const { fit } = maps;
  const target = fit?.areas.sample ?? (active ? regions[active]?.roi : roi);
  const editor = fit ? "Sample" : active;
  const measure = fit ? maps.measure : active ? comparison.measure : onRegion;
  const { width, step, overlap } = spacing(bands);
  const means = bands.map(b => b.sum / n);
  const lines = fit ? [{ role: "A", values: fit.observed }, { role: "B", values: fit.fitted }]
    : active ? traces.map(t => ({ role: t.role, values: t[plot]! })) : [{ role: "field", values: means }];
  const values = lines.flatMap(line => line.values);
  const bottom = Math.min(0, ...values);
  const top = values.every(v => v === 0) ? 1 : Math.max(0, ...values);
  const firstCenter = center(bands[0]);
  const span = center(bands[last]) - firstCenter;
  const xs = bands.map(b => span ? 100 * (center(b) - firstCenter) / span : 50);
  const y = (value: number) => 98 - 96 * (value - bottom) / (top - bottom);
  const valueText = fit ? `${label}, net ${format(fit.observed[index])}, fit ${format(fit.fitted[index])}, RMS ${format(fit.band_rms[index])}`
    : active ? [label, ...lines.map(line => `${line.role} ${plot} mean ${format(line.values[index])}`)].join(", ")
    : `${label}, raw mean ${format(means[index])}`;
  const hint = useId();
  const keys = useId();
  const measurement = `${editor}-${target?.join(",")}-${busy}`;
  // A busy transition can remove the plot without sending pointerleave.
  useLayoutEffect(() => setHover(null), [measurement]);

  function nearest(event: React.MouseEvent<SVGSVGElement>) {
    const box = event.currentTarget.getBoundingClientRect();
    const x = (event.clientX - box.left) * 100 / box.width;
    return xs.reduce((best, value, i) => Math.abs(value - x) < Math.abs(xs[best] - x) ? i : best, 0);
  }
  function select(i: number) {
    setHover(null);
    setSelected(Math.max(0, Math.min(last, i)));
  }

  return <section className="research-vendor-card lif-spectrum" aria-label="Emission scan" aria-busy={busy}>
    <div>
      <div className="lif-spectrum-row"><h3>Emission scan</h3><span>{bands.length} {last ? "bands" : "band"}</span></div>
      <span className="lif-spectrum-source">{sourceName}</span>
      {fit ? <div className="lif-spectrum-row lif-mode">
        <h3>Unmixed field</h3>
        <button type="button" disabled={busy} onClick={maps.reset}>Edit references</button>
      </div> : run && <div className="lif-options lif-mode" role="group" aria-label="Measurement mode">
        <button type="button" disabled={busy} aria-pressed={!active} onClick={() => { maps.reset(); comparison.choose(null); }}>Single area</button>
        <button type="button" disabled={busy} aria-pressed={!!active}
          onClick={() => { if (!active) comparison.start(); }}>Compare regions</button>
      </div>}
    </div>
    <div className="lif-spectrum-visual">
      {fit ? <MapTools maps={maps} busy={busy} /> : active && <RegionTools comparison={comparison} busy={busy} />}
      <FieldPreview key={measurement} scan={scan} busy={busy} index={index} onRegion={measure} active={fit ? null : active}
        sample={fit?.areas.sample} image={fit ? mapPreview(fit, maps.layer) : undefined} regions={regions} />
      {active && !fit && maps.available && bands.length >= 3 && <div className="lif-spectrum-row lif-fit-start">
        <span>{regions.Background ? "Use A and B as reference spectra." : "Choose a background to unmix A and B."}</span>
        {regions.Background && <button type="button" disabled={busy} onClick={() => maps.measure(field)}>Unmix field</button>}
      </div>}
      {maps.error && <p role="alert">{maps.error}</p>}
    </div>
    {busy ? <p className="lif-spectrum-updating" role="status">Updating scan…</p> : <>
      {fit ? <FitReadout fit={fit} label={label} index={index}
        inspect={i => { select(i); maps.setLayer("raw"); }} /> :
      active ? <ComparisonReadout comparison={comparison} scan={scan} index={index} select={select} /> :
      <div className="lif-spectrum-readout">
        <div className="lif-spectrum-row">
          <span>{whole ? "Whole field" : `Area ${roi[2]} × ${roi[3]}`}</span>
          <span>n = {n.toLocaleString()} px</span>
        </div>
        <div className="lif-spectrum-row">
          <strong>{label}</strong>
          <span>Raw mean <strong>{format(means[index])}</strong></span>
        </div>
      </div>}
      <div className="lif-spectrum-chart">
        <div className="lif-spectrum-scale" aria-hidden="true">
          <span>{lines.length ? format(top) : ""}</span>
          {bottom < 0 && y(0) > 18 && y(0) < 82 && <span className="lif-zero" style={{ top: `${y(0)}%` }}>0</span>}
          <span>{lines.length ? format(bottom) : ""}</span>
        </div>
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" role="slider" aria-label="Emission band"
          tabIndex={0} aria-valuemin={1} aria-valuemax={bands.length} aria-valuenow={index + 1}
          aria-valuetext={valueText} aria-describedby={`${keys} ${hint}`}
          onKeyDown={event => {
            const targets: Record<string, number> = {
              ArrowRight: index + 1, ArrowUp: index + 1, ArrowLeft: index - 1, ArrowDown: index - 1,
              Home: 0, End: last, PageUp: index + 5, PageDown: index - 5, Escape: selected,
            };
            if (!Object.hasOwn(targets, event.key)) return;
            event.preventDefault();
            event.stopPropagation();
            select(targets[event.key]);
          }}
          onPointerMove={event => setHover(nearest(event))}
          onPointerLeave={() => setHover(null)} onPointerCancel={() => setHover(null)} onBlur={() => setHover(null)}
          onClick={event => { event.currentTarget.focus({ preventScroll: true }); select(nearest(event)); }}>
          <path d="M0 2H100 M0 50H100 M0 98H100" stroke="var(--border-strong)" />
          {bottom < 0 && <line x1="0" x2="100" y1={y(0)} y2={y(0)} stroke="var(--ink-muted)" />}
          <line x1={xs[index]} x2={xs[index]} y1="0" y2="100" stroke="var(--accent)" strokeWidth="1.5" />
          {lines.map(({ role, values }) => {
            const color = role === "B" ? "var(--processing)" : "var(--ink)";
            return <polyline key={role} data-role={role} points={xs.map((x, i) => `${x},${y(values[i])}`).join(" ")}
              stroke={color} strokeDasharray={role === "B" ? "7 4" : undefined} strokeWidth="1.7" />;
          })}
          {lines.map(({ role, values }) => <line key={role} x1={xs[index] - 1} x2={xs[index] + 1}
            y1={y(values[index])} y2={y(values[index])} strokeLinecap="round"
            stroke={role === "B" ? "var(--processing)" : "var(--ink)"} strokeWidth="4" />)}
        </svg>
        <div className="lif-spectrum-row" aria-hidden="true">
          {last > 0 && <span>{format(firstCenter)}</span>}
          <span>Band center (nm)</span>
          <span>{format(center(bands[last]))}</span>
        </div>
      </div>
      <span hidden id={keys}>Use the arrow keys to select a band, or Home and End to jump to the first and last.</span>
      <p id={hint}>{fit
        ? <>Peaks are fitted counts above background. Dye identity requires independent controls. </>
        : active
        ? <>Bands are {format(width)} nm wide, {format(step)} nm step{overlap > 0 ? `, ${format(overlap)} nm overlap` : ""}. </>
        : overlap > 0 && "Bands overlap. "}Means use native {scan.bit_depth}-bit pixels.
        {!active && band.at_ceiling > 0 && <span> {band.at_ceiling.toLocaleString()} at the digital ceiling.</span>}</p>
    </>}
    <details>
      <summary>{editor ? `${editor} coordinates` : "Area coordinates"}</summary>
      <Coordinates key={`${editor}-${target?.join(",")}`} scan={scan} busy={busy} onRegion={measure} active={editor} target={target} />
    </details>
    {fit ? <div className="lif-spectrum-actions">
      <button type="button" disabled={busy || sameArea(fit.areas.sample, field)} onClick={() => maps.measure(field)}>Reset to field</button>
      <button type="button" disabled={busy} onClick={maps.save}>Export maps</button>
      {maps.notice && <span role="status">{maps.notice}</span>}
    </div> : active ? <ComparisonFiles comparison={comparison} busy={busy} selected={selected} /> :
      <div className="lif-spectrum-actions">
        <button type="button" disabled={busy || whole} onClick={() => onRegion(field)}>Reset to field</button>
        <CopyTable key={measurement} scan={scan} busy={busy} />
      </div>}
  </section>;
}
