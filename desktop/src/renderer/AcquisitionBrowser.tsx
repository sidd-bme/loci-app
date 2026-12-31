import { ArrowLeft, ArrowRight, Columns2, ZoomIn } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type {
  Acquisition, AcquisitionRequest, AcquisitionSamples, AcquisitionSeries, PlaneCoordinates,
} from "../shared/acquisition";
import type { ResearchDesktopApi } from "../shared/research-contracts";
import { detailEdge, type DetailOrigin } from "../shared/acquisition";
import { Slider } from "./Slider";
import "./AcquisitionBrowser.css";

interface Sample extends AcquisitionSamples { data: Uint8Array | Uint16Array; maximum: number }
const pageLength = 8;

export function decodeSamples(plane: AcquisitionSamples, field: AcquisitionSeries): Sample {
  const binary = atob(plane.samples);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i);
  const data = field.dtype === "uint8" ? bytes : new Uint16Array(bytes.buffer);
  if (data.length !== plane.width * plane.height) throw new Error("The preview is incomplete.");
  let maximum = 0;
  for (const value of data) if (value > maximum) maximum = value;
  return { ...plane, data, maximum };
}

export function AcquisitionDialog({ children, title, close }: {
  children: ReactNode; title: string; close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const element = dialog.current!;
    const prior = document.activeElement;
    if (element.showModal) element.showModal();
    else element.setAttribute("open", "");
    return () => {
      if (element.open) element.close?.();
      if (prior instanceof HTMLElement && prior.isConnected) prior.focus();
    };
  }, []);
  return <dialog ref={dialog} aria-label={title} className="acquisition-browser"
    onKeyDown={event => event.stopPropagation()}
    onCancel={event => { event.preventDefault(); close(); }}>{children}</dialog>;
}

function scale(value: number) {
  return Number(value.toPrecision(4)).toString();
}

function spacing(field: AcquisitionSeries) {
  const [x, y, z] = field.spacing_um;
  if (!x || !y) return "Pixel size unavailable";
  return (x === y ? scale(x) : scale(x) + " × " + scale(y)) + " µm/px" +
    (field.depth > 1 && z ? ", Z step " + scale(z) + " µm" : "");
}

function extent(field: AcquisitionSeries) {
  const [x, y] = field.spacing_um;
  if (!x || !y) return null;
  const width = field.width * x, height = field.height * y;
  return Number.isFinite(width + height) && width > 0 && height > 0 ? { width, height } : null;
}

// Both preview stages have the same CSS size. Fit the physical bounding rectangle
// of the pair, without claiming that the two coordinate systems are registered.
export function comparisonScale(a: AcquisitionSeries, b: AcquisitionSeries) {
  const first = extent(a), second = extent(b);
  if (!first || !second) return null;
  const width = Math.max(first.width, second.width);
  const height = Math.max(first.height, second.height);
  if (first.width === second.width && first.height === second.height) return null;
  return { width, height };
}

function title(s: AcquisitionSeries) {
  const name = "Series " + (s.index + 1);
  return s.tile === null ? name : name + ", tile " + (s.tile + 1);
}

function address(series: number, coords: PlaneCoordinates, detail?: DetailOrigin) {
  const plane = [series, coords.c, coords.z, coords.t].join("/");
  return detail ? plane + "/" + detail.x + "/" + detail.y : plane;
}

function patch(field: AcquisitionSeries) {
  return { ...field, width: Math.min(field.width, detailEdge), height: Math.min(field.height, detailEdge) };
}

function centred(field: AcquisitionSeries, x = field.width / 2, y = field.height / 2) {
  const limit = (centre: number, size: number) =>
    Math.max(0, Math.min(size - detailEdge, Math.floor(centre) - detailEdge / 2));
  return { x: limit(x, field.width), y: limit(y, field.height) };
}

function SampleImage({ sample, upper, label, probe = false, inspect }: {
  sample: Sample; upper: number; label: string; probe?: boolean;
  inspect?: (x: number, y: number) => void;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [point, setPoint] = useState<[number,number] | null>(null);
  const { width, height, data, step, detail } = sample;
  const { x: left, y: top } = detail ?? { x: 0, y: 0 };
  useLayoutEffect(() => {
    const context = ref.current?.getContext("2d");
    if (!context) return;
    const image = context.createImageData(width, height);
    const multiplier = 255 / Math.max(1, upper);
    for (let i = 0; i < data.length; i++) {
      const gray = data[i] * multiplier;
      image.data[4*i] = image.data[4*i+1] = image.data[4*i+2] = gray;
      image.data[4*i+3] = 255;
    }
    context.putImageData(image, 0, 0);
  }, [data, width, height, upper]);
  function locate(event: React.MouseEvent<HTMLCanvasElement>): [number, number] | null {
    const box = event.currentTarget.getBoundingClientRect();
    const x = Math.floor(width * (event.clientX - box.left) / box.width);
    const y = Math.floor(height * (event.clientY - box.top) / box.height);
    return x < width && y < height && x >= 0 && y >= 0 ? [x,y] : null;
  }
  return <>
    <canvas ref={ref} width={width} height={height} aria-label={label} role="img"
      onPointerLeave={() => setPoint(null)} onPointerMove={probe ? event => setPoint(locate(event)) : undefined}
      onClick={inspect ? event => {
        const p = locate(event);
        if (p) inspect(left + p[0] * step, top + p[1] * step);
      } : undefined} />
    {probe && <span className="acq-probe">{point
      ? "X " + (left + point[0] * step) + "  Y " + (top + point[1] * step) + "   Value " + data[point[1] * width + point[0]]
      : detail ? `X ${left}–${left + width - 1}  Y ${top}–${top + height - 1}`
      : step === 1 ? "Original grid" : "Every " + step + " px"}</span>}
  </>;
}

function DetailMap({ field, overview, origin, change }: {
  field: AcquisitionSeries; overview: Sample; origin: DetailOrigin; change: (point: DetailOrigin) => void;
}) {
  const crop = patch(field);
  const size = extent(field) ?? field;
  const ratio = Math.min(96 / size.width, 64 / size.height);
  const fraction = (n: number, total: number) => n * 100 / total + "%";
  return <button type="button" className="acq-map" aria-label={"Move pixel detail for " + title(field)}
    title="Click or use arrow keys to move. Press Enter to centre."
    style={{ width: size.width * ratio, height: size.height * ratio }}
    onClick={event => {
      const box = event.currentTarget.getBoundingClientRect();
      change(!event.detail ? centred(field) : centred(field,
        field.width * (event.clientX - box.left) / box.width, field.height * (event.clientY - box.top) / box.height));
    }}
    onKeyDown={e => {
      const dx = Number(e.key === "ArrowRight") - Number(e.key === "ArrowLeft");
      const dy = Number(e.key === "ArrowDown") - Number(e.key === "ArrowUp");
      if (!dx && !dy) return;
      e.preventDefault();
      const amount = e.shiftKey ? 1 : detailEdge / 4;
      change(centred(field, origin.x + crop.width / 2 + dx * amount, origin.y + crop.height / 2 + dy * amount));
    }}>
    <SampleImage sample={overview} upper={overview.maximum} label="Field overview"/>
    <span aria-hidden="true" style={{ left: fraction(origin.x, field.width), top: fraction(origin.y, field.height),
      width: fraction(crop.width, field.width), height: fraction(crop.height, field.height) }} />
  </button>;
}

function PlaneControl({ name, current, count, onChange }: {
  name: string; current: number; count: number; onChange: (n: number) => void;
}) {
  if (count === 1) return null;
  return <label className="acq-axis">{name}
    <Slider min={1} max={count} value={current+1} aria-label={name}
      onChange={event => onChange(Number(event.currentTarget.value)-1)} />
    <output>{current+1} / {count}</output>
  </label>;
}

interface Props {
  acquisition: Acquisition;
  api: ResearchDesktopApi;
  busy: boolean;
  onOpen: (series: number, plane: PlaneCoordinates) => Promise<void>;
  onClose: () => void;
}

export function AcquisitionBrowser({ acquisition, api, busy, onOpen, onClose }: Props) {
  const { series, source_name, acquisition_id } = acquisition;
  const [index, select] = useState(0);
  const [reference, pin] = useState<number | null>(null);
  const [matchScale, setMatchScale] = useState(true);
  const [inspect, setInspect] = useState(false);
  const [localContrast, setLocalContrast] = useState(false);
  const [origins, setOrigins] = useState<Record<number, DetailOrigin>>({});
  const [position, move] = useState({ c: 0, z: Math.floor(series[0].depth/2), t: 0 });
  const currentButton = useRef<HTMLButtonElement>(null);
  const [planes, setPlanes] = useState<Map<string, Sample>>(new Map());
  const [failure, setFailure] = useState("");
  const [attempt, retry] = useState(0);
  const [opening, open] = useState(false);
  const [openError, setOpenError] = useState("");
  const active = series[index], fixed = reference === null ? null : series[reference];
  const pair = fixed && fixed.index !== index ? fixed : null;
  const start = Math.floor(index / pageLength) * pageLength;
  const page = series.slice(start, start + pageLength);
  const { c, z, t } = position;
  const canInspect = Math.max(active.width, active.height, pair?.width ?? 0, pair?.height ?? 0) > detailEdge;
  const inspecting = canInspect && inspect;
  const origin = (s: AcquisitionSeries) => inspecting ? origins[s.index] ?? centred(s) : undefined;
  const frame = (s: AcquisitionSeries) => inspecting ? patch(s) : s;
  const signal = planes.get(address(index, position, origin(active)));
  const anchor = pair ? planes.get(address(pair.index, position, origin(pair))) : undefined;
  const matched = pair && pair.dtype === active.dtype;
  const bounds = pair && comparisonScale(frame(active), frame(pair));
  const locked = opening || busy;

  useLayoutEffect(() => {
    currentButton.current?.scrollIntoView?.({ block: "nearest" });
  }, [index]);

  function choose(next: number) {
    const target = series[next];
    if (!target) return;
    setOpenError("");
    select(next);
    move({
      c: Math.min(c, target.channels-1, (fixed ?? active).channels-1),
      z: Math.min(z, target.depth-1, (fixed ?? active).depth-1),
      t: Math.min(t, target.frames-1, (fixed ?? active).frames-1),
    });
  }

  // One request at a time. Prioritise the comparison, then visible thumbnails.
  // Stale slider requests cannot paint the newly selected plane.
  useEffect(() => {
    let stopped = false;
    const waiting = new Map<string, Sample>();
    const pending: [string, AcquisitionRequest][] = [];
    const queue = (field: AcquisitionSeries, coords: PlaneCoordinates, thumbnail: boolean, detail?: DetailOrigin) => {
      const key = thumbnail ? "thumb/" + field.index : address(field.index, coords, detail);
      const cached = planes.get(key);
      if (cached) waiting.set(key, cached);
      else pending.push([key, { acquisition_id, series: field.index, ...coords, thumbnail, ...(detail && { detail }) }]);
    };
    if (locked) return;
    setFailure("");
    queue(active, { c, z, t }, false);
    if (pair) queue(pair, { c, z, t }, false);
    if (inspecting) {
      queue(active, position, false, origin(active));
      if (pair) queue(pair, position, false, origin(pair));
    }
    if (series.length > 1) {
      for (const field of page) queue(field, { c: 0, z: Math.floor(field.depth/2), t: 0 }, true);
    }
    const timer = setTimeout(async () => {
      try {
        for (const [key, request] of pending) {
          if (stopped) return;
          const result = await api.previewAcquisition!(request);
          if (stopped) return;
          waiting.set(key, decodeSamples(result, series[request.series]));
          setPlanes(new Map(waiting));
        }
      } catch (error) {
        if (!stopped) setFailure(error instanceof Error ? error.message : "Could not load the preview.");
      }
    }, 45);
    return () => { stopped = true; clearTimeout(timer); };
  }, [acquisition_id, api, index, reference, c, z, t, locked, attempt, inspecting, origins]);

  function maximum(s: AcquisitionSeries, sample?: Sample) {
    if (inspecting && localContrast) return sample?.maximum ?? 0;
    return Math.max(planes.get(address(s.index, position))?.maximum ?? 0, sample?.maximum ?? 0);
  }
  const common = pair && matched ? Math.max(maximum(pair, anchor), maximum(active, signal)) : undefined;
  function figure(field: AcquisitionSeries, sample: Sample | undefined, pinned: boolean) {
    const upper = common ?? maximum(field, sample);
    const region = frame(field);
    const physical = extent(region);
    const size = physical ?? region;
    const point = origin(field);
    const overview = planes.get(address(field.index, position));
    const focus = (next: DetailOrigin) => {
      setOrigins(prev => ({ ...prev, [field.index]: next }));
      setInspect(true);
    };
    const box = matchScale && bounds ? bounds : size;
    const geometry = {
      "--acq-aspect": String(box.width / box.height),
      "--acq-x": String(size.width / box.width),
      "--acq-y": String(size.height / box.height),
    } as React.CSSProperties;
    return <figure key={field.index}>
      <figcaption>
        {point && overview && <DetailMap field={field} overview={overview} origin={point} change={focus} />}
        <strong>{title(field)}{pinned && " (reference)"}</strong>
        {(pair || point) && physical && <span>{scale(physical.width)} × {scale(physical.height)} µm</span>}
      </figcaption>
      <div className="acq-raster" style={geometry}>
        {sample ? <SampleImage key={address(field.index, position, point)} sample={sample} upper={upper}
          inspect={canInspect ? (x,y) => focus(centred(field, x, y)) : undefined}
          label={title(field) + ", channel " + (c+1) + ", Z " + (z+1) + ", frame " + (t+1)} probe /> :
          <span>{failure ? "Preview unavailable" : "Reading…"}</span>}
      </div>
      <div className="acq-key"><span>{spacing(field)}</span>
        {sample && <span>{upper === 0 ? "All sampled values zero" : "Display 0–" + upper}</span>}
      </div>
    </figure>;
  }
  const close = () => { if (!locked) onClose(); };
  return <AcquisitionDialog title="Browse acquisition" close={close}>
    <header><h2>{source_name}</h2><span>{series.length} series</span></header>
    <div className="acq-body" inert={locked}>
      {series.length > 1 && <aside aria-label="Acquisition series">
        <div className="acq-index">
          <label>Series <input aria-label="Go to series" type="number" min={1} max={series.length}
            key={index} defaultValue={index+1} disabled={locked}
            onBlur={event => { const input = event.currentTarget;
              if (input.validity.valid && input.value) choose(input.valueAsNumber-1);
              else input.value = String(index+1); }}
            onKeyDown={event => {
              if (event.key === "Enter") event.currentTarget.blur();
              if (event.key === "Escape") { event.preventDefault(); event.currentTarget.value=String(index+1); event.currentTarget.blur(); }
            }} /></label>
          <button aria-label="Previous series" disabled={index === 0 || locked} onClick={() => choose(index-1)}><ArrowLeft size={16}/></button>
          <button aria-label="Next series" disabled={index === series.length-1 || locked} onClick={() => choose(index+1)}><ArrowRight size={16}/></button>
        </div>
        <div className="acq-list">
          {page.map(s => {
            const thumb = planes.get("thumb/"+s.index);
            return <button key={s.index} type="button" disabled={locked} ref={index === s.index ? currentButton : null}
              aria-label={"Select " + title(s)} aria-pressed={index === s.index} onClick={() => choose(s.index)}>
              <span className="acq-thumb" aria-hidden="true">{thumb &&
                <SampleImage sample={thumb} upper={thumb.maximum} label={title(s)} />}</span>
              <span><strong>{title(s)}</strong>
                {s.width} × {s.height}
                <small>{s.channels} C &nbsp; {s.depth} Z &nbsp; {s.frames} T</small>
              </span>
            </button>;
          })}
        </div>
      </aside>}
      <section aria-label="Plane preview">
        <div className="acq-tools">
          {active.channels > 1 && <label>Channel <select aria-label="Channel" value={c+1} disabled={locked}
            onChange={e => move({c:Number(e.currentTarget.value)-1,z,t})}>
            {Array.from({ length: Math.min(active.channels,pair?.channels ?? Infinity) }, (_,i) =>
              <option key={i} value={i+1}>{i+1}</option>)}
          </select></label>}
          <span>{active.dtype}</span>
          {active.interval_s && <span>Frame step {scale(active.interval_s)} s</span>}
          {canInspect && <button type="button" aria-pressed={inspecting} disabled={locked}
            title={inspecting ? "Return to the full field" : "Inspect a native crop. Click the image to choose its centre."}
            onClick={() => { setInspect(!inspecting); setLocalContrast(false); }}><ZoomIn size={15}/>Pixel detail</button>}
          {inspecting && <button type="button" aria-pressed={localContrast} disabled={locked}
            title={matched ? "Use the brightest pixel across both crops as white." : "Use the brightest pixel in each crop as white."}
            onClick={() => setLocalContrast(!localContrast)}>Local contrast</button>}
          {bounds && <button aria-pressed={matchScale} disabled={locked}
            onClick={() => setMatchScale(!matchScale)}>Match physical scale</button>}
          {series.length > 1 && <button className="acq-pair" aria-pressed={reference !== null} disabled={locked}
            onClick={() => {
              if (reference !== null) { pin(null); return; }
              pin(index);
              choose((index+1) % series.length);
            }}><Columns2 size={15}/>{reference !== null ? "End comparison" : "Compare series"}</button>}
        </div>
        <div className="acq-images" data-paired={!!pair} data-scaled={!!bounds && matchScale}>
          {pair && figure(pair,anchor,true)}
          {figure(active,signal,false)}
        </div>
        {(inspecting || fixed) && <p className="acq-note">{inspecting
          ? "Click to recenter. Use arrows on the overview to move, or Shift and arrows for one pixel."
          : pair ? (matched
          ? "Matched display limits. Channels, Z and time are linked by index."
          : "Different pixel types. Independent display limits.") : "Choose a second series to compare."}</p>}
        <div className="acq-planes">
          <PlaneControl name="Z" count={Math.min(active.depth,pair?.depth ?? Infinity)} current={z}
            onChange={z => move({c,z,t})}/>
          <PlaneControl name="Frame" count={Math.min(active.frames,pair?.frames ?? Infinity)} current={t}
            onChange={t => move({c,z,t})}/>
        </div>
      </section>
    </div>
    <footer>
      {failure || openError ? <span role="alert">{openError || failure}
        {failure && <button onClick={() => retry(attempt+1)}>Retry</button>}</span>
        : <span>{active.width} × {active.height} px, {active.channels} {active.channels === 1 ? "channel" : "channels"}</span>}
      <button onClick={close} disabled={locked}>Cancel</button>
      <button className="acq-open" disabled={locked || !signal || !!failure}
        onClick={async () => {
          open(true);
          try { await onOpen(index,position); }
          catch (error) { setOpenError(error instanceof Error ? error.message : "Could not open this series."); }
          finally { open(false); }
        }}>{opening ? "Opening…" : "Open series " + (index + 1)}</button>
    </footer>
  </AcquisitionDialog>;
}
