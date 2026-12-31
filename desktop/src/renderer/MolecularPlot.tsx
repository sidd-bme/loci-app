import { useEffect, useRef, useState, type PointerEvent } from "react";

type XY = [number, number];
type Box = [XY, XY];
function plane(points: XY[], size: number) {
  const xs = points.map(p => p[0]), ys = points.map(p => p[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const scale = (size - 32) / Math.max(x1-x0, y1-y0, Number.EPSILON);
  return points.map(([x,y]) => [size/2 + (x-(x0+x1)/2)*scale, size/2 - (y-(y0+y1)/2)*scale] as XY);
}

// The same transform positions point centres, hit tests and the inclusive brush.
export function inside([x,y]: XY, [[a,b], [c,d]]: Box) {
  return x >= Math.min(a,c) && x <= Math.max(a,c) && y >= Math.min(b,d) && y <= Math.max(b,d);
}

export function MolecularPlot({ points, values, rows, current, selected, onSelect, onInspect, name }: {
  points: XY[]; values: number[]; rows: number[]; current: number | null; name: string;
  selected: Set<number> | null; onSelect: (ids: Set<number> | null) => void; onInspect: (row: number) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [box, setBox] = useState<Box>();
  const [size, setSize] = useState(360);
  const layout = plane(points, size);
  const low = Math.min(...values), high = Math.max(...values);
  useEffect(() => {
    const node = canvas.current!;
    const resize = new ResizeObserver(() => setSize(Math.max(48, node.clientWidth)));
    resize.observe(node);
    return () => resize.disconnect();
  }, []);
  useEffect(() => {
    const node = canvas.current!;
    const ctx = node.getContext("2d");
    if (!ctx) return;
    const ratio = Math.min(devicePixelRatio || 1, 3);
    node.width = node.height = Math.round(size * ratio);
    ctx.scale(ratio, ratio);
    const focus = selected ?? new Set(rows);
    const line = getComputedStyle(node).getPropertyValue("--ink");
    ctx.strokeStyle = line;
    ctx.globalAlpha = 0.4;
    ctx.beginPath();
    ctx.moveTo(9,6); ctx.lineTo(9,size-9); ctx.lineTo(size-6,size-9); ctx.stroke();
    // Keep unselected observations visible as context. A higher marker value
    // paints on top of a lower one at exactly coincident coordinates.
    const order = rows.slice().sort((a,b) => values[a]-values[b]);
    for (const i of order) {
      const t = high === low ? 0 : (values[i]-low)/(high-low);
      const [x,y] = layout[i];
      ctx.globalAlpha = focus.has(i) ? 0.9 : 0.14;
      ctx.fillStyle = `rgb(${Math.round(80+t*173)},${Math.round(125+t*88)},${Math.round(159-t*72)})`;
      ctx.beginPath(); ctx.arc(x,y,2.5,0,2*Math.PI); ctx.fill();
    }
    ctx.globalAlpha = 1;
    if (current !== null) {
      const [x,y] = layout[current];
      ctx.beginPath(); ctx.arc(x,y,6,0,2*Math.PI);
      ctx.lineWidth=4; ctx.strokeStyle="#161a1d"; ctx.stroke();
      ctx.lineWidth=2; ctx.strokeStyle="#fafafa"; ctx.stroke();
    }
    if (box) {
      const [[x,y],[x1,y1]] = box;
      ctx.lineWidth=1; ctx.strokeStyle=line; ctx.fillStyle="#7ab7ad22";
      ctx.strokeRect(x,y,x1-x,y1-y); ctx.fillRect(x,y,x1-x,y1-y);
    }
  }, [box, layout, rows, size, current, values, selected, low, high]);
  const xy = (event: PointerEvent<HTMLCanvasElement>): XY => {
    const bounds = event.currentTarget.getBoundingClientRect();
    return [(event.clientX-bounds.left)*size/bounds.width, (event.clientY-bounds.top)*size/bounds.height];
  };
  return <>
    <div className="mol-plot-holder">
      <canvas ref={canvas} aria-label={name + " embedding, components 1 and 2"}
        onPointerDown={event => {
          if (event.button !== 0 || !event.isPrimary) return;
          event.currentTarget.setPointerCapture(event.pointerId); setBox([xy(event),xy(event)]);
        }}
        onPointerMove={event => { if (box) setBox([box[0],xy(event)]); }}
        onPointerCancel={() => setBox(undefined)}
        onPointerUp={event => {
          if (!box || !event.isPrimary) return;
          const [x,y] = xy(event);
          setBox(undefined);
          if (Math.hypot(x-box[0][0],y-box[0][1]) < 4) {
            const nearest = rows.map(i => ({ i, d: Math.hypot(layout[i][0]-x,layout[i][1]-y) }))
              .filter(p => p.d <= 7).sort((a,b) => a.d-b.d);
            if (!nearest.length) onSelect(null);
            else {
              const matches = nearest.filter(p => p.d === nearest[0].d);
              if (matches.length > 1) onSelect(new Set(matches.map(p => p.i)));
              else onInspect(matches[0].i);
            }
          } else onSelect(new Set(rows.filter(i => inside(layout[i], [box[0], [x,y]]))));
        }}/>
    </div>
    <div className="mol-scale">
      <span>File range</span><span>{Number(low.toPrecision(5))}</span>
      <i data-constant={low === high}/>{low !== high && <span>{Number(high.toPrecision(5))}</span>}
    </div>
    <p className="mol-hint">Drag a rectangle to select observations. Click a point to locate it in the table.</p>
  </>;
}
