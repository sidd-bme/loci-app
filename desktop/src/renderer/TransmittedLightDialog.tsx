import { CircleMinus, CirclePlus, Hand, Ruler, Undo2, X } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from "react";
import type { ResearchSelection } from "../shared/research-contracts";
import { objectCount, samePoint, type CellPreview, type Point, type Preview, type SeedEdit } from "./TransmittedLightPreview";

function displayPixelRatio() {
  const ratio = typeof window === "undefined" ? 1 : window.devicePixelRatio;
  return Number.isFinite(ratio) && ratio > 0 ? ratio : 1;
}

function clampScroll(value: number, contentSpan: number, viewportSpan: number) {
  if (!Number.isFinite(value)) return 0;
  const max = Math.max(0, contentSpan - viewportSpan);
  return Math.max(0, Math.min(max, value));
}

function centerSourcePoint(
  pane: HTMLDivElement,
  sourceX: number,
  sourceY: number,
  contentWidth: number,
  contentHeight: number,
  dpr: number,
) {
  if (!(pane.clientWidth > 0 && pane.clientHeight > 0)) return;
  pane.scrollLeft = clampScroll(sourceX / dpr - pane.clientWidth / 2, contentWidth, pane.clientWidth);
  pane.scrollTop = clampScroll(sourceY / dpr - pane.clientHeight / 2, contentHeight, pane.clientHeight);
}

type Tool = "pan" | "measure" | "add" | "remove";
type Layer = "raw" | "outlines" | "otsu";
type Props = {
  preview: CellPreview; current: boolean; baseline: Preview | null; selection: ResearchSelection; rgb: boolean;
  diameter: number; edits: SeedEdit[]; busy: boolean; pending: string | null; error: string;
  opener: RefObject<HTMLButtonElement | null>;
  onClose: () => void; onRefresh: () => void; onCompare: () => void; onInvalidImage: (comparison: boolean) => void;
  onMeasure: (value: number) => void; onEdits: (next: SeedEdit[]) => void;
};

export function TransmittedLightDialog({ preview, current, baseline, selection, rgb, diameter, edits, busy,
  pending, error, opener, onClose, onRefresh, onCompare, onInvalidImage, onMeasure, onEdits }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; x: number; y: number; left: number; top: number } | null>(null);
  const help = useId();
  const [native, setNative] = useState(false);
  const [tool, setTool] = useState<Tool>("pan");
  const [layer, setLayer] = useState<Layer>("outlines");
  const [cursor, setCursor] = useState<Point | null>(null);
  const [line, setLine] = useState<Point[]>([]);
  const [notice, setNotice] = useState("");
  const [, setDprTick] = useState(0);
  const { width, height, t, z } = selection;
  const dpr = displayPixelRatio();
  const nativeWidth = width / dpr;
  const nativeHeight = height / dpr;
  const nativeRef = useRef(native);
  nativeRef.current = native;
  const cursorRef = useRef(cursor);
  cursorRef.current = cursor;
  const previousView = useRef<{ native: boolean; dpr: number; width: number; height: number } | null>(null);
  const correcting = tool === "add" || tool === "remove";
  const visible = !current ? "raw" : layer === "otsu" && !baseline ? "outlines" : layer;
  const countDifference = baseline ? preview.object_count - baseline.object_count : 0;
  const additions = edits.filter(edit => edit.action === "add").length;
  const removals = edits.length - additions;
  const layers: [Layer, string | undefined][] = [
    ["raw", preview.image], ["outlines", current ? preview.label_image : undefined], ["otsu", baseline?.label_image],
  ];

  useEffect(() => {
    const node = dialog.current!;
    const previous = opener.current;
    if (typeof node.showModal === "function") node.showModal();
    else node.setAttribute("open", "");
    close.current?.focus();
    return () => {
      if (node.open && typeof node.close === "function") node.close();
      if (previous?.isConnected) previous.focus();
    };
  }, [opener]);

  useEffect(() => {
    const onMediaChange = () => setDprTick(tick => tick + 1);
    const onResize = () => {
      const nextDpr = displayPixelRatio();
      if (nextDpr !== dpr) {
        setDprTick(tick => tick + 1);
        return;
      }
      const pane = viewport.current;
      if (pane && nativeRef.current) {
        pane.scrollLeft = clampScroll(pane.scrollLeft, width / nextDpr, pane.clientWidth);
        pane.scrollTop = clampScroll(pane.scrollTop, height / nextDpr, pane.clientHeight);
      }
    };
    window.addEventListener("resize", onResize);
    const media = typeof window.matchMedia === "function"
      ? window.matchMedia(`(resolution: ${dpr}dppx)`)
      : null;
    media?.addEventListener?.("change", onMediaChange);
    return () => {
      window.removeEventListener("resize", onResize);
      media?.removeEventListener?.("change", onMediaChange);
    };
  }, [dpr, width, height]);

  useLayoutEffect(() => {
    const pane = viewport.current;
    const prev = previousView.current;
    previousView.current = { native, dpr, width, height };
    if (!pane) return;
    if (!prev) {
      pane.scrollLeft = 0;
      pane.scrollTop = 0;
      return;
    }
    if (prev.native === native && prev.dpr === dpr && prev.width === width && prev.height === height) return;
    drag.current = null;
    if (!native) {
      pane.scrollLeft = 0;
      pane.scrollTop = 0;
      return;
    }
    if (!prev.native || prev.width !== width || prev.height !== height) {
      const focus = cursorRef.current;
      const targetX = focus ? focus[0] + 0.5 : width / 2;
      const targetY = focus ? focus[1] + 0.5 : height / 2;
      centerSourcePoint(pane, targetX, targetY, nativeWidth, nativeHeight, dpr);
      return;
    }
    if (pane.clientWidth > 0 && pane.clientHeight > 0) {
      const prevWidth = prev.width / prev.dpr;
      const prevHeight = prev.height / prev.dpr;
      const centerX = prevWidth > pane.clientWidth ? (pane.scrollLeft + pane.clientWidth / 2) * prev.dpr : width / 2;
      const centerY = prevHeight > pane.clientHeight ? (pane.scrollTop + pane.clientHeight / 2) * prev.dpr : height / 2;
      centerSourcePoint(pane, centerX, centerY, nativeWidth, nativeHeight, dpr);
    } else {
      pane.scrollLeft = clampScroll(pane.scrollLeft, nativeWidth, pane.clientWidth);
      pane.scrollTop = clampScroll(pane.scrollTop, nativeHeight, pane.clientHeight);
    }
  }, [native, dpr, width, height, nativeWidth, nativeHeight]);

  // One SVG path, independent of the number of automatic seed markers in the field.
  const markers = useMemo(() => {
    if (!correcting) return "";
    const removed = new Set(edits.filter(edit => edit.action === "remove").map(({ point: [x, y] }) => y * width + x));
    return preview.automatic.filter(([x, y]) => !removed.has(y * width + x))
      .map(([x, y]) => `M${x + 0.5} ${y + 0.5}h.001`).join("");
  }, [correcting, edits, preview.automatic, width]);

  function choose(next: Tool) {
    drag.current = null;
    setTool(next); setLine([]); setCursor(null); setNotice("");
    if (next === "measure") setLayer("raw");
    if (next === "add" || next === "remove") setLayer("outlines");
  }

  function changeEdits(next: SeedEdit[]) {
    setLayer("outlines"); setNotice(""); onEdits(next);
  }

  function mark(point: Point, hitRadius = 0) {
    if (busy || tool === "pan") return;
    setNotice("");
    if (tool === "measure") {
      if (line.length !== 1) { setLine([point]); return; }
      const length = Math.hypot(point[0] - line[0][0], point[1] - line[0][1]);
      if (length < 6 || length > 256) {
        setNotice("Choose a second point 6–256 px from the first."); return;
      }
      setLine([line[0], point]); onMeasure(length);
      return;
    }
    if (diameter !== preview.diameter) return;
    if ((tool === "add" ? additions : removals) >= 128) {
      setNotice("You can add and remove up to 128 centers each."); return;
    }
    // Only the marker's exact native coordinates go to the worker, including at fit zoom.
    if (tool === "remove") {
      let nearest: Point | undefined;
      let distance = Infinity;
      for (const center of preview.automatic) {
        const d = Math.hypot(center[0] - point[0], center[1] - point[1]);
        if (d < distance) { nearest = center; distance = d; }
        else if (d === distance) nearest = undefined;
      }
      if (!nearest || distance > hitRadius) { setNotice("Select one automatic center to remove it."); return; }
      point = nearest;
    }
    if (edits.some(edit => samePoint(edit.point, point)) ||
      (tool === "add" && preview.automatic.some(center => samePoint(center, point)))) {
      setNotice("That pixel already has a center or an edit."); return;
    }
    changeEdits([...edits, { action: tool, point }]);
  }

  function position([x, y]: Point) {
    return { left: `${(x + 0.5) / width * 100}%`, top: `${(y + 0.5) / height * 100}%` };
  }

  const hint = tool === "measure" ? line.length === 1 ? "Mark the opposite edge." :
    "Mark two opposite edges of one cell. A new diameter clears seed edits." :
    tool === "add" ? "Add only inside detected foreground. Update preview to verify." :
    tool === "remove" ? "Select an automatic center to remove it." :
    native ? "Drag, scroll or use arrows to pan." : "Choose 1:1 to inspect native pixels.";

  return <dialog className="tl-dialog" data-testid="transmitted-light-dialog" ref={dialog}
    aria-label="Transmitted light preview" aria-modal="true"
    onCancel={event => { event.preventDefault(); onClose(); }}
    onKeyDown={event => {
      event.stopPropagation();
      if (event.key === "Escape") { event.preventDefault(); onClose(); return; }
      if (!event.ctrlKey && !event.metaKey && !event.altKey) {
        if (event.key === "1") { event.preventDefault(); setNative(true); return; }
        if (event.key === "0" || event.key === "f" || event.key === "F") { event.preventDefault(); setNative(false); return; }
      }
      if (event.key !== "Tab") return;
      const items = dialog.current!.querySelectorAll<HTMLElement>(":is(button, [tabindex='0']):not(:disabled)");
      const first = items[0], last = items[items.length - 1];
      if (event.shiftKey && event.target === first) { event.preventDefault(); last.focus(); }
      if (!event.shiftKey && event.target === last) { event.preventDefault(); first.focus(); }
    }}>
    <header>
      <h2>Transmitted light preview</h2>
      <span>{width} × {height} px, {rgb ? "RGB-derived intensity" : `C ${selection.c + 1}`}, Z {z + 1}, T {t + 1}</span>
      <button ref={close} type="button" aria-label="Close preview" onClick={onClose}><X />Close</button>
    </header>
    <div className="tl-tools">
      <div role="group" aria-label="Display">
        <button type="button" aria-pressed={visible === "raw"} onClick={() => setLayer("raw")}>Raw</button>
        <button type="button" aria-pressed={visible === "outlines"} disabled={!current} onClick={() => setLayer("outlines")}>Outlines</button>
        <button type="button" aria-pressed={visible === "otsu"} disabled={!current || busy} onClick={() => {
          choose("pan"); setLayer("otsu"); if (!baseline) onCompare();
        }}>{baseline ? "Otsu" : pending === "compare" ? "Comparing…" : "Compare Otsu"}</button>
      </div>
      <div role="group" aria-label="Zoom">
        <button type="button" title="Fit the complete preview (F)" aria-pressed={!native} onClick={() => setNative(false)}>Fit</button>
        <button type="button" aria-label="Native 1:1" title="One source pixel per display pixel (1)" aria-pressed={native} onClick={() => setNative(true)}>1:1</button>
      </div>
      <div role="group" aria-label="Preview tools">
        <button type="button" aria-pressed={tool === "pan"} onClick={() => choose("pan")}><Hand />Pan</button>
        <button type="button" aria-pressed={tool === "measure"} disabled={busy} onClick={() => choose("measure")}><Ruler />Measure diameter</button>
        <button type="button" aria-pressed={tool === "add"} disabled={busy || preview.diameter !== diameter}
          onClick={() => choose("add")}><CirclePlus />Add seed</button>
        <button type="button" aria-pressed={tool === "remove"} disabled={busy || preview.diameter !== diameter}
          onClick={() => choose("remove")}><CircleMinus />Remove seed</button>
      </div>
    </div>
    <div className="tl-viewport" ref={viewport} data-testid="transmitted-light-viewport" data-zoom={native ? "native" : "fit"}>
      <div className="tl-frame" data-testid="transmitted-light-image" data-layer={visible} data-tool={tool}
        data-zoom={native ? "native" : "fit"}
        style={native
          ? { width: `${nativeWidth}px`, height: `${nativeHeight}px` }
          : ({ "--tl-width": String(width), "--tl-height": String(height), aspectRatio: `${width} / ${height}` } as CSSProperties)}
        tabIndex={0} role={tool === "pan" ? "region" : "button"} aria-label="Preview pixels" aria-describedby={help}
        onFocus={event => {
          if (tool !== "pan" && !cursor && event.currentTarget.matches(":focus-visible")) {
            const initial: Point = [Math.floor(width / 2), Math.floor(height / 2)];
            setCursor(initial);
            if (native && viewport.current) {
              centerSourcePoint(viewport.current, initial[0] + 0.5, initial[1] + 0.5, nativeWidth, nativeHeight, dpr);
            }
          }
        }}
        onPointerDown={event => {
          if (!native || tool !== "pan" || event.button !== 0 || drag.current) return;
          const { scrollLeft: left, scrollTop: top } = viewport.current!;
          drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, left, top };
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={event => {
          const start = drag.current;
          if (!start || start.id !== event.pointerId || !native || tool !== "pan") return;
          const pane = viewport.current!;
          pane.scrollLeft = clampScroll(start.left + start.x - event.clientX, nativeWidth, pane.clientWidth);
          pane.scrollTop = clampScroll(start.top + start.y - event.clientY, nativeHeight, pane.clientHeight);
        }}
        onPointerUp={event => {
          if (drag.current?.id === event.pointerId) {
            drag.current = null;
            if (event.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
          }
        }}
        onPointerCancel={event => { if (drag.current?.id === event.pointerId) drag.current = null; }}
        onLostPointerCapture={event => { if (drag.current?.id === event.pointerId) drag.current = null; }}
        onClick={event => {
          const rect = event.currentTarget.getBoundingClientRect();
          if (!(rect.width > 0 && rect.height > 0)) return;
          const x = Math.floor((event.clientX - rect.left) * width / rect.width);
          const y = Math.floor((event.clientY - rect.top) * height / rect.height);
          if (!(x >= 0 && y >= 0 && x < width && y < height)) return;
          setCursor(null); mark([x, y], 3 * width / rect.width);
        }}
        onKeyDown={event => {
          if (tool === "pan") {
            if (!native || !["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
            event.preventDefault();
            const pane = viewport.current!;
            const step = event.shiftKey ? 160 : 40;
            const dx = event.key === "ArrowLeft" ? -step : event.key === "ArrowRight" ? step : 0;
            const dy = event.key === "ArrowUp" ? -step : event.key === "ArrowDown" ? step : 0;
            pane.scrollLeft = clampScroll(pane.scrollLeft + dx, nativeWidth, pane.clientWidth);
            pane.scrollTop = clampScroll(pane.scrollTop + dy, nativeHeight, pane.clientHeight);
            return;
          }
          if (busy) return;
          const [x, y] = cursor ?? [Math.floor(width / 2), Math.floor(height / 2)];
          const step = event.shiftKey ? 10 : 1;
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault(); setCursor([x, y]); mark([x, y]); return;
          }
          if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
          event.preventDefault();
          const nextX = Math.max(0, Math.min(width - 1, x + (event.key === "ArrowLeft" ? -step : event.key === "ArrowRight" ? step : 0)));
          const nextY = Math.max(0, Math.min(height - 1, y + (event.key === "ArrowUp" ? -step : event.key === "ArrowDown" ? step : 0)));
          setCursor([nextX, nextY]);
          if (native) centerSourcePoint(viewport.current!, nextX + 0.5, nextY + 0.5, nativeWidth, nativeHeight, dpr);
        }}>
        {layers.map(([key, image]) =>
          image && <img key={key} alt="" data-layer={key} hidden={key !== "raw" && visible !== key} draggable={false} src={image}
            onError={() => onInvalidImage(key === "otsu")} onLoad={event => {
              if (event.currentTarget.naturalWidth !== width || event.currentTarget.naturalHeight !== height) onInvalidImage(key === "otsu");
            }} />)}
        {(markers || line.length === 2) && <svg aria-hidden="true" viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none">
          {markers && <path d={markers} vectorEffect="non-scaling-stroke" strokeLinecap="round" strokeWidth="6" />}
          {line.length === 2 && <line x1={line[0][0] + .5} y1={line[0][1] + .5} x2={line[1][0] + .5} y2={line[1][1] + .5}
            vectorEffect="non-scaling-stroke" strokeWidth="2" />}
        </svg>}
        {correcting && edits.map(({ action, point }) => <span key={point.join()} aria-hidden="true"
          className={`tl-mark tl-${action}`} style={position(point)}>{action === "add" ? "+" : "×"}</span>)}
        {line.map(point => <span aria-hidden="true" key={point.join()} className="tl-mark tl-end" style={position(point)} />)}
        {tool !== "pan" && cursor && <span aria-hidden="true" className="tl-mark tl-cursor" style={position(cursor)} />}
      </div>
    </div>
    <footer>
      <div className="tl-readout" role="status">
        <strong>{current ? objectCount(preview.object_count) : "Update preview to check changes"}</strong>
        {baseline && <span>Otsu {baseline.object_count.toLocaleString()}, difference {countDifference > 0 ? "+" : ""}{countDifference.toLocaleString()} (method − Otsu)</span>}
        <span>Diameter {Number(diameter.toFixed(2))} px</span>
        {(correcting || edits.length > 0) && <span>{additions} added, {removals} removed</span>}
        {correcting && current && preview.automatic.length + additions - removals > preview.object_count &&
          <span>Some centers belong to filtered regions.</span>}
        {cursor && <span>X {cursor[0]}, Y {cursor[1]}</span>}
      </div>
      <div className="tl-tools">
        <p id={help}>{hint}{tool !== "pan" && " On the image, use arrows to move, Shift for 10 px and Enter to mark."}</p>
        {(correcting || edits.length > 0) && <div role="group" aria-label="Seed edits">
          <button type="button" disabled={busy || !edits.length} onClick={() => changeEdits(edits.slice(0, -1))}><Undo2 />Undo</button>
          <button type="button" disabled={busy || !edits.length} onClick={() => changeEdits([])}>Clear edits</button>
        </div>}
        <button type="button" disabled={busy} className="research-primary" onClick={() => { choose("pan"); setLayer("outlines"); onRefresh(); }}>
          {pending === "preview" ? "Updating…" : "Update preview"}
        </button>
      </div>
      {(error || notice) && <p role="alert">{error || notice}</p>}
    </footer>
  </dialog>;
}
