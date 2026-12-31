import { type CSSProperties, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Minus, Plus } from "lucide-react";
import type { FocusChannel, Molecule, TissueField } from "../shared/molecular";
import { focusImage, paint, position, pointIndex, type Brush, type XY } from "./boundary";

// The view is enlarged for legibility only. All brush and point coordinates
// remain on the field's native grid, independent of zoom or screen density.
const MAG = 4;
type Stroke = { id: number; mask: Uint8Array; last: XY; message: string };

function renderMask(canvas: HTMLCanvasElement, image: HTMLCanvasElement, mask: Uint8Array,
  base: Uint8Array, label: number, outlines: boolean, points: Molecule[], picked: Molecule | undefined,
  field: TissueField, zoom: number) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const n = field.size;
  ctx.setTransform(MAG, 0, 0, MAG, 0, 0);
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(image, 0, 0);
  for (let i = 0; i < mask.length; i++) {
    const k = mask[i], x = i%n, y = Math.floor(i/n);
    if (k !== base[i]) {
      ctx.fillStyle = k === label ? "#69e0b990" : "#ff8556ab";
      ctx.fillRect(x,y,1,1);
    }
    if (!outlines || !k) continue;
    ctx.fillStyle = k === label ? "#79f5de" : "#b5caea90";
    const d = k === label ? 0.65 : 0.34;
    if (!x || mask[i-1] !== k) ctx.fillRect(x,y,d,1);
    if (x === n-1 || mask[i+1] !== k) ctx.fillRect(x+1-d,y,d,1);
    if (mask[i-n] !== k) ctx.fillRect(x,y,1,d);
    if (mask[i+n] !== k) ctx.fillRect(x,y+1-d,1,d);
  }
  const magnification = Math.sqrt(zoom);
  for (const p of points) {
    const xy = position(field, p);
    const c = mask[pointIndex(n, xy)];
    ctx.beginPath();
    ctx.arc(xy[0],xy[1],1.1/magnification,0,2*Math.PI);
    ctx.fillStyle = p[6] < 20 ? "#d39cfb" : c === label ? "#ffdd54" : c ? "#72b8fa" : "#ff916b";
    ctx.fill();
    ctx.strokeStyle = "#161717";
    ctx.lineWidth = 0.38/magnification;
    ctx.stroke();
  }
  if (picked) {
    const [x,y] = position(field, picked);
    ctx.beginPath();
    ctx.arc(x,y,2.6/magnification,0,Math.PI*2);
    ctx.strokeStyle = "#15191b";
    ctx.lineWidth = 1.05/magnification;
    ctx.stroke();
    ctx.strokeStyle = "white";
    ctx.lineWidth = 0.6/magnification;
    ctx.stroke();
  }
}

interface CanvasProps {
  field: TissueField; channel: FocusChannel; base: Uint8Array; mask: Uint8Array; label: number;
  tool: Brush; radius: number; transfer: boolean; outlines: boolean; points: Molecule[];
  selected?: Molecule; select: (point?: Molecule) => void; selectCell: (index: number) => void;
  commit: (mask: Uint8Array, notice: string) => void;
}

export function FieldCanvas({ field, channel, base, mask, label, tool, radius, transfer,
  outlines, points, selected, select, selectCell, commit }: CanvasProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const stroke = useRef<Stroke | null>(null);
  const [cursor, setCursor] = useState<XY>();
  const [zoom, setZoom] = useState(1);
  const n = field.size;
  const image = useMemo(() => focusImage(n, field.stains[channel]), [field, channel, n]);
  const redraw = (m: Uint8Array) => renderMask(canvas.current!, image, m, base, label, outlines, points, selected, field, zoom);
  useLayoutEffect(() => {
    stroke.current = null;
    redraw(mask);
  }, [field, image, mask, base, label, outlines, points, selected, tool, radius, transfer, zoom]);
  useLayoutEffect(() => {
    const area = host.current!, node = canvas.current!;
    const [x, y] = selected ? position(field, selected) : [n/2, n/2];
    area.scrollLeft = node.offsetWidth*x/n - area.clientWidth/2;
    area.scrollTop = node.offsetHeight*y/n - area.clientHeight/2;
  }, [zoom, selected, field]);

  const clamp = (v: number) => Math.min(n-1,Math.max(0,Math.floor(v)));
  const local = (e: React.PointerEvent<HTMLCanvasElement>): XY => {
    const r = e.currentTarget.getBoundingClientRect();
    return [clamp((e.clientX-r.left) * n / r.width),clamp((e.clientY-r.top) * n / r.height)];
  };
  // Arrow keys move on the native grid. If a pan hid the cursor, reveal it
  // before allowing a stroke at that position.
  function revealPixel(xy: XY) {
    setCursor(xy);
    const area = host.current!;
    const frame = area.getBoundingClientRect(), image = canvas.current!.getBoundingClientRect();
    const x = image.left + (xy[0]+0.5)*image.width/n;
    const y = image.top + (xy[1]+0.5)*image.height/n;
    const outsideX = x < frame.left || x > frame.right;
    const outsideY = y < frame.top || y > frame.bottom;
    if (outsideX) area.scrollLeft += x - (frame.left+frame.right)/2;
    if (outsideY) area.scrollTop += y - (frame.top+frame.bottom)/2;
    return !outsideX && !outsideY;
  }
  const inspect = (p: XY) => {
    let best: Molecule | undefined;
    let delta = 2.6;
    for (const point of points) {
      const [x,y] = position(field, point);
      const d = Math.hypot(x-p[0]-0.5,y-p[1]-0.5);
      if (d < delta) { delta = d; best = point; }
    }
    select(best);
    const cell = mask[pointIndex(n,p)];
    if (!best && cell) selectCell(cell);
  };
  function draw(active: Stroke, xy: XY) {
    const message = paint(field,base,active.mask,label,tool,radius,transfer,active.last,xy);
    if (message) active.message = message;
    active.last = xy;
    redraw(active.mask);
  }
  function abort() {
    if (stroke.current) { stroke.current = null; redraw(mask); }
  }
  const microns = [0.1,0.2,0.5,1,2,5,10,20,50,100,200].filter(s => s <= n*field.pixel_size*0.23/zoom).at(-1) ?? 0.1;
  return <>
    <div className="field-frame" style={{ "--field-zoom": zoom } as CSSProperties}>
      <div className="field-viewport" ref={host}>
        <div className="field-image">
          <canvas ref={canvas} width={n*MAG} height={n*MAG} tabIndex={0} data-tool={tool}
            aria-label={`${channel} field. ${tool}. Move with arrows, Shift for ten pixels. Press Space to apply.`}
            onPointerDown={e => {
              if (e.button !== 0 || stroke.current) return;
              const p = local(e);
              setCursor(p);
              if (tool === "Inspect") { inspect(p); return; }
              e.currentTarget.setPointerCapture(e.pointerId);
              stroke.current = { id: e.pointerId, mask: mask.slice(), last: p, message: "" };
              draw(stroke.current, p);
            }}
            onPointerMove={e => {
              const p = local(e);
              setCursor(p);
              if (stroke.current?.id === e.pointerId) draw(stroke.current,p);
            }}
            onPointerUp={e => {
              const current = stroke.current;
              if (current?.id !== e.pointerId) return;
              draw(current,local(e));
              stroke.current = null;
              commit(current.mask,current.message);
            }}
            onLostPointerCapture={abort} onPointerCancel={abort}
            onPointerLeave={() => { if (!stroke.current) setCursor(undefined); }}
            onBlur={() => { abort(); setCursor(undefined); }}
            onFocus={() => setCursor(c => c ?? [n/2,n/2])}
            onKeyDown={e => {
              if (e.key === "Escape") { abort(); setCursor(undefined); return; }
              if (e.metaKey || e.altKey || e.ctrlKey || stroke.current) return;
              const [x,y] = cursor ?? [n/2,n/2];
              const step = e.shiftKey ? 10 : 1;
              const delta: Record<string,XY> = { ArrowRight: [step,0], ArrowLeft: [-step,0],
                ArrowUp: [0,-step], ArrowDown: [0,step] };
              if (delta[e.key]) {
                e.preventDefault();
                const [dx,dy] = delta[e.key];
                revealPixel([clamp(x+dx),clamp(y+dy)]);
              } else if (e.key === " " || e.key === "Enter") {
                e.preventDefault();
                if (e.repeat || !revealPixel([x,y]) || !cursor) return;
                if (tool === "Inspect") inspect([x,y]);
                else {
                  const next = mask.slice();
                  const msg = paint(field,base,next,label,tool,radius,transfer,[x,y],[x,y]);
                  commit(next,msg);
                }
              }
            }}/>
          {cursor && <i className="field-brush" aria-hidden style={{
            left: (cursor[0]+0.5)*100/n+"%", top: (cursor[1]+0.5)*100/n+"%",
            width: (tool === "Inspect" ? 3 : radius*2+1)*100/n+"%",
          }}/>}
        </div>
      </div>
      <span className="field-scale" style={{ width: `calc(var(--extent) * ${microns/(n*field.pixel_size)})` }}>{microns} µm</span>
    </div>
    <div className="field-footer">
      <span className="field-zoom">
        <button type="button" aria-label="Zoom out" disabled={zoom === 1} onClick={() => setZoom(zoom/2)}><Minus size={14}/></button>
        <button type="button" aria-label="Fit field" onClick={() => setZoom(1)}>{zoom === 1 ? "Fit" : zoom+"×"}</button>
        <button type="button" aria-label="Zoom in" disabled={zoom >= 4} onClick={() => setZoom(zoom*2)}><Plus size={14}/></button>
      </span>
      <span>{cursor ? `X ${field.x+cursor[0]}, Y ${field.y+cursor[1]} px` : `${n} × ${n} px`}</span>
      <span>{field.pixel_size} µm/px</span>
    </div>
  </>;
}
