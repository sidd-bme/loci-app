import { Slider } from "../Slider";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { type Desk, type Detail, isId, prettyError, request, safeImage } from "./contracts";

type Region = { x: number; y: number; width: number; height: number };
type Tile = Region & { token: string; layers: string[] };
type Props = {
  api: Desk["api"]; detail: Detail; layers: readonly [string, string][]; title: string; initial: number;
};
function crop(detail: Detail, x: number, y: number): Region {
  const width = Math.min(detail.width, detail.side), height = Math.min(detail.height, detail.side);
  return { width, height, x: Math.min(detail.width - width, Math.max(0, x - Math.floor(width / 2))),
    y: Math.min(detail.height - height, Math.max(0, y - Math.floor(height / 2))) };
}
function readTile(tile: Tile, detail: Detail, area: Region, count: number) {
  if (tile?.token !== detail.token || tile.width !== area.width || tile.height !== area.height ||
      tile.x !== area.x || tile.y !== area.y || !Array.isArray(tile.layers) || tile.layers.length !== count)
    throw new Error("The worker returned a different region. Preview the field again.");
  tile.layers.forEach(safeImage);
  return tile;
}

export function NativeInspection(props: Props) {
  const { api, detail } = props;
  const [open, setOpen] = useState(false);
  const last = useRef<{ token: string; cleanup: number } | null>(null);
  useEffect(() => {
    // A development Strict Mode remount reuses the same handle.
    if (last.current?.token === detail.token) clearTimeout(last.current.cleanup);
    return () => {
      const cleanup = window.setTimeout(() => {
        void request(api,"release",{token:detail.token}).catch(() => {});
      }, 0);
      last.current = { token: detail.token, cleanup };
    };
  }, [api, detail.token]);
  if (!isId(detail.token) || detail.side !== 512 ||
      ![detail.height, detail.width].every(n => Number.isSafeInteger(n) && n > 0 && n <= 65536)) return null;
  return <>
    <button type="button" onClick={() => setOpen(true)}>Inspect native detail</button>
    {open && <NativeDialog {...props} close={() => setOpen(false)} />}
  </>;
}

function NativeDialog({ api, detail, layers, title, initial, close }: Props & { close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [position, setPosition] = useState({x:Math.floor(detail.width/2),y:Math.floor(detail.height/2)});
  const [tile, setTile] = useState<Tile>();
  const [error, setError] = useState("");
  const [layer, setLayer] = useState(initial);
  const [compare, setCompare] = useState(false);
  const [other, setOther] = useState(initial === 0 ? 1 : layers.length > 2 && initial === 1 ? 2 : 0);
  const [divider, setDivider] = useState(50);
  const coordsId = useId();
  const area = crop(detail, position.x, position.y);
  const canPan = area.width < detail.width || area.height < detail.height;
  const move = (x: number, y: number) => setPosition({
    x: Math.min(detail.width - 1, Math.max(0,Math.floor(x))),
    y: Math.min(detail.height - 1, Math.max(0,Math.floor(y))),
  });
  const { x, y } = area;
  useLayoutEffect(() => {
    const dialog = ref.current!;
    const target = document.activeElement;
    if (dialog.showModal) dialog.showModal(); else dialog.setAttribute("open", "");
    return () => {
      if (dialog.open && dialog.close) dialog.close();
      if (target instanceof HTMLElement && target.isConnected) target.focus({ preventScroll:true });
    };
  }, []);
  const [again, retry] = useState(0);
  useEffect(() => {
    let live = true;
    setError(""); setTile(undefined);
    // Coalesce arrow-key repeats. A slow previous crop must never replace the latest.
    const timer = window.setTimeout(() => {
      void request<Tile>(api,"detail",{token:detail.token,x:x + Math.floor(area.width / 2),y:y + Math.floor(area.height / 2)})
        .then(data => readTile(data, detail, {x,y,width:area.width,height:area.height}, layers.length))
        .then(data => { if (live) setTile(data); })
        .catch(e => { if (live) setError(prettyError(e)); });
    }, 45);
    return () => { live = false; clearTimeout(timer); };
  }, [api, detail, x, y, again, area.width, area.height, layers.length]);
  const current = tile?.x === x && tile.y === y ? tile : null;
  function select(i: number) {
    if (i === other) setOther(layer);
    setLayer(i);
  }
  function key(e: React.KeyboardEvent) {
    e.stopPropagation();
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement || e.altKey || e.metaKey || e.ctrlKey) return;
    const step = e.shiftKey ? 8 : Math.floor(detail.side / 2);
    const dx = Number(e.key === "ArrowRight") - Number(e.key === "ArrowLeft");
    const dy = Number(e.key === "ArrowDown") - Number(e.key === "ArrowUp");
    const i = Number(e.key) - 1;
    if (canPan && (dx || dy)) {
      e.preventDefault();
      move(x + Math.floor(area.width / 2) + dx*step, y + Math.floor(area.height / 2) + dy*step);
    } else if (i >= 0 && i < layers.length) {
      e.preventDefault(); select(i);
    }
  }
  const at = (e: React.MouseEvent<HTMLElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    move((e.clientX-rect.left)*detail.width/rect.width,(e.clientY-rect.top)*detail.height/rect.height);
  };
  return <dialog className="cs-native" ref={ref} aria-label="Native detail" onKeyDown={key}
    onCancel={e => {e.preventDefault(); e.stopPropagation(); close();}}>
    <div className="cs-between">
      <h3>Native detail</h3>
      <button type="button" onClick={close}>Done</button>
    </div>
    <div className="cs-native-columns">
      <div className="cs-native-nav">
        <h4>{title}</h4>
        {canPan ? <>
          <button className="cs-map" aria-label="Position inspection area" type="button" aria-describedby={coordsId}
            onClick={e => e.detail ? at(e) : move(detail.width/2,detail.height/2)}>
            <img alt="" src={safeImage(layers[0][1])} draggable={false} />
            <span style={{left:x*100/detail.width+"%",top:y*100/detail.height+"%",
              width:area.width*100/detail.width+"%",height:area.height*100/detail.height+"%"}} />
          </button>
          <p id={coordsId}>Click the image or use arrow keys. Hold Shift for 8 px steps. Coordinates start at the top left of the selected field.</p>
        </> : <>
          <div className="cs-map"><img alt="Source image overview" src={safeImage(layers[0][1])} /></div>
          <p>The whole field fits at native resolution.</p>
        </>}
        <p aria-live="polite" className="cs-origin">X {x}–{x+area.width-1} &nbsp; Y {y}–{y+area.height-1}</p>
        <label className="cs-check"><input type="checkbox" checked={compare} onChange={e => setCompare(e.target.checked)} />
          Compare with a second layer</label>
        {compare && <label>Right side<select value={other} onChange={e => setOther(Number(e.target.value))}>
          {layers.map(([name],i) => i !== layer && <option key={name} value={i}>{name}</option>)}
        </select></label>}
        <p>Pixel-aligned outlines over a contrast-scaled image. Only the original values are measured.</p>
      </div>
      <div className="cs-native-panel">
        <div className="cs-segment" role="group" aria-label={compare ? "Left side" : "Display native layer"}>
          {layers.map(([name],i) => <button type="button" key={name} aria-pressed={i === layer}
            onClick={() => select(i)}>{name}</button>)}
        </div>
        <div className="cs-native-plane">
          {error ? <div className="cs-actions"><p role="alert">{error}</p>
            <button onClick={() => retry(n => n+1)}>Retry</button></div>
            : !current ? <span role="status">Loading pixels…</span>
            : <div className="cs-native-grid" style={{ width:current.width,aspectRatio:current.width+"/"+current.height }}
              onPointerDown={e => {
                if (!compare) return;
                e.currentTarget.setPointerCapture(e.pointerId);
                const rect = e.currentTarget.getBoundingClientRect();
                setDivider(Math.round((e.clientX - rect.left)*100/rect.width));
              }}
              onPointerMove={e => {
                if (!compare || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
                const rect = e.currentTarget.getBoundingClientRect();
                setDivider(Math.min(100,Math.max(0,Math.round((e.clientX - rect.left)*100/rect.width))));
              }}>
              <img src={current.layers[layer]} draggable={false} alt={layers[layer][0]+" at native resolution"} />
              {compare && <>
                <img src={current.layers[other]} alt={layers[other][0]+" at native resolution"} draggable={false}
                  style={{clipPath:"inset(0 0 0 "+divider+"%)"}} />
                <i aria-hidden="true" style={{left:divider+"%"}} />
              </>}
            </div>}
        </div>
        {compare && <div className="cs-swiper"><span>{layers[layer][0]}</span>
          <Slider min={0} max={100} step={1} value={divider} aria-label="Layer divider"
            aria-valuetext={layers[layer][0]+" "+divider+" percent, "+layers[other][0]+" "+(100-divider)+" percent"}
            onChange={e => setDivider(Number(e.target.value))} />
          <span>{layers[other][0]}</span></div>}
      </div>
    </div>
  </dialog>;
}
