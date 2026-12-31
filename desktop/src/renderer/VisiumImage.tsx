import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import type { HdArea, RegionBox, VisiumSection } from "../shared/molecular";
import { bar, binAt, center, centered, clamp, counts, decodeBytes, ink, paintRegion, type DisplayGrid, type Square } from "./visium-grid";

function position(event: React.MouseEvent, frame: RegionBox) {
  const bounds = event.currentTarget.getBoundingClientRect();
  return {
    x: frame.x + clamp(Math.floor((event.clientX - bounds.left) / bounds.width * frame.width), frame.width - 1),
    y: frame.y + clamp(Math.floor((event.clientY - bounds.top) / bounds.height * frame.height), frame.height - 1),
  };
}

function move(event: KeyboardEvent, point: Square, step: number, frame: RegionBox) {
  if (!["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight"].includes(event.key)) return;
  event.preventDefault();
  const pixels = event.shiftKey ? step * 8 : step;
  return {
    x: frame.x + clamp(point.x - frame.x + pixels * (Number(event.key === "ArrowRight") - Number(event.key === "ArrowLeft")), frame.width - 1),
    y: frame.y + clamp(point.y - frame.y + pixels * (Number(event.key === "ArrowDown") - Number(event.key === "ArrowUp")), frame.height - 1),
  };
}
function rect(area: RegionBox, frame: RegionBox) {
  return { left: (area.x - frame.x) * 100 / frame.width + "%", top: (area.y - frame.y) * 100 / frame.height + "%",
    width: area.width * 100 / frame.width + "%", height: area.height * 100 / frame.height + "%" };
}
function size(frame: RegionBox, zoom = 1) {
  const ratio = frame.width / frame.height;
  return { aspectRatio: String(ratio), width: `calc(min(100cqw, ${ratio * 100}cqh) * ${zoom})` };
}

function Scale({ width }: { width: number }) {
  const scale = bar(width);
  return <span className="hd-scale-bar" style={{ width: 100 * scale / (width * 2) + "%" }}>{scale >= 1000 ? scale / 1000 + " mm" : scale + " µm"}</span>;
}

export function TissueMap({ data, region, heat, opacity, onRegion, onError, onInspect, pinned, small = false }: {
  data: VisiumSection; region: RegionBox; pinned?: RegionBox; heat?: string; opacity: number; small?: boolean;
  onRegion(r: RegionBox): void; onError(message: string): void; onInspect?(): void;
}) {
  const overlay = useRef<HTMLCanvasElement>(null);
  const start = useRef<{ point: Square; x: number; y: number; pointer: number } | null>(null);
  const [drag, setDrag] = useState<RegionBox>();
  const frame = { x: 0, y: 0, width: data.source.width, height: data.source.height };
  const cols = Math.ceil(frame.width / 8), rows = Math.ceil(frame.height / 8);
  const maximum = useMemo(() => heat && counts(heat).reduce((a, b) => Math.max(a, b), 0), [heat]);
  useEffect(() => {
    const ctx = overlay.current?.getContext("2d");
    if (!ctx || !heat || !maximum) return;
    const bitmap = ctx.createImageData(cols, rows);
    counts(heat).forEach((v, i) => {
      if (v) bitmap.data.set([...ink(v, maximum), 255], i * 4);
    });
    ctx.putImageData(bitmap, 0, 0);
  }, [heat, cols, rows, maximum]);

  function placement(event: PointerEvent) {
    const down = start.current;
    if (!down || down.pointer !== event.pointerId) return;
    const end = position(event, frame);
    if (Math.hypot(event.clientX - down.x, event.clientY - down.y) < 4)
      return centered(end, region, data.source);
    return { x: Math.min(down.point.x, end.x), y: Math.min(down.point.y, end.y),
      width: 1 + Math.abs(end.x - down.point.x), height: 1 + Math.abs(end.y - down.point.y) };
  }
  function reset() { start.current = null; setDrag(undefined); }
  const shown = drag ?? region;
  const large = shown.width > 512 || shown.height > 512;
  return <div className="hd-viewport" data-small={small}>
    <div className="hd-image" style={size(frame)} tabIndex={0} role="group"
      aria-label="Tissue map. Click to center, drag a region or use arrow keys. Enter to inspect."
      onKeyDown={e => {
        if (e.key === "Escape") reset();
        if (e.key === "Enter") onInspect?.();
        const next = move(e, center(region), 1, frame);
        if (next) onRegion(centered(next, region, data.source));
      }}
      onPointerDown={e => {
        if (e.button !== 0 || start.current) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        start.current = { point: position(e, frame), x: e.clientX, y: e.clientY, pointer: e.pointerId };
      }}
      onPointerMove={e => { if (start.current) setDrag(placement(e)); }}
      onLostPointerCapture={reset} onPointerCancel={reset}
      onPointerUp={e => {
        const next = placement(e);
        reset();
        if (!next) return;
        if (next.width > 512 || next.height > 512) {
          onError("That selection is larger than 1,024 µm. Draw a smaller rectangle or click to move the current one.");
          return;
        }
        onRegion(next);
      }}>
      <img alt="Registered microscope image" draggable={false} src={"data:image/png;base64," + data.overview}/>
      {!!maximum && <canvas ref={overlay} width={cols} height={rows} style={{ opacity, ...rect({ ...frame, width: cols * 8, height: rows * 8 }, frame) }}/>}
      {pinned && <span className="hd-region-outline hd-pinned" style={rect(pinned, frame)}><b>A</b></span>}
      <span className="hd-region-outline" data-invalid={large} style={rect(shown, frame)}>{pinned && <b>B</b>}</span>
      {!small && <Scale width={frame.width}/>}
      {drag && <span className="hd-drag-info">{drag.width * 2} × {drag.height * 2} µm{large ? " (too large)" : ""}</span>}
    </div>
    {!small && !!maximum && opacity > 0 && <span className="hd-map-key">16 µm bins <i data-one={maximum === 1}/> {maximum === 1 ? "1" : "1–" + maximum} UMIs</span>}
  </div>;
}

export function RegionImage({ area, grid, selected, onSelect, opacity, zoom }: {
  area: HdArea; grid: DisplayGrid; selected?: Square; onSelect(v?: Square): void; opacity: number; zoom: number;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const image = useMemo(() => decodeBytes(area.image), [area.image]);
  const { frame } = grid;
  const cursor = selected && binAt(grid, selected);
  useEffect(() => {
    const ctx = canvas.current?.getContext("2d");
    if (ctx) paintRegion(grid, image, opacity, ctx);
  }, [grid, image, opacity]);
  useEffect(() => {
    const container = viewport.current, picture = canvas.current;
    if (!container || !picture) return;
    const focus = selected ?? center(frame);
    const offsets = [[(focus.x - frame.x + 0.5) / frame.width * picture.clientWidth, container.clientWidth],
      [(focus.y - frame.y + 0.5) / frame.height * picture.clientHeight, container.clientHeight]];
    container.scrollLeft = offsets[0][0] - offsets[0][1] / 2;
    container.scrollTop = offsets[1][0] - offsets[1][1] / 2;
  }, [zoom, frame]); // Recenter only on a zoom change or new measurement.
  useEffect(() => {
    const box = viewport.current, picture = canvas.current;
    if (!box || !picture || !selected || zoom === 1) return;
    const bounds = box.getBoundingClientRect(), rect = picture.getBoundingClientRect();
    const x = rect.left + (selected.x - frame.x + 0.5) * rect.width / frame.width;
    const y = rect.top + (selected.y - frame.y + 0.5) * rect.height / frame.height;
    if (x < bounds.left || x >= bounds.right) box.scrollLeft += x - bounds.left - box.clientWidth / 2;
    if (y < bounds.top || y >= bounds.bottom) box.scrollTop += y - bounds.top - box.clientHeight / 2;
  }, [selected, frame, zoom]);
  return <div className="hd-viewport hd-detail" ref={viewport}>
    <div className="hd-image" style={size(frame, zoom)}>
      <canvas width={frame.width} height={frame.height} ref={canvas} tabIndex={0}
        aria-label="Inspect a bin. Click or use arrows to move. Escape clears the selection."
        onKeyDown={e => {
          if (e.key === "Escape") onSelect();
          const next = move(e, selected ?? center(area.region), grid.step, frame);
          if (next) onSelect(next);
        }}
        onClick={e => onSelect(position(e, frame))}/>
      <span className="hd-region-outline" data-detail="true" style={rect(grid.region, frame)}/>
      {cursor && <span className="hd-bin" style={rect(cursor, frame)}/>}
      <Scale width={frame.width}/>
    </div>
  </div>;
}
