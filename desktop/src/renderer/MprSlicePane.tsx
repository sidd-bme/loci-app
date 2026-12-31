import { ArrowLeftRight, Maximize2, Minimize2 } from "lucide-react";
import { useId, useEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import type { RawVolumeComponent, RawVolumePayload } from "./RawVolumeViewport";
import { dot, planeGrid, planePoint, renderMpr, type MprPlane, type MprScalars, type Vec3 } from "./mpr-reslice";
import { boxSection, sphereSection, type VolumeRegion } from "./volume-region";
import { compositeLabelPlane, labelAtWorld, mprCanvasSignature, type VerifiedVolumeLabels, type VolumeLabelPayload, type VolumeLabelStyle } from "./volume-label-display";

import type { StrokeController } from "./VolumeContactPanel";
import { VolumeBrushLayer } from "./VolumeBrushLayer";

type Props = {
  stroke?: StrokeController | null;
  payload: RawVolumePayload; values: MprScalars; plane: MprPlane; crosshair: Vec3;
  transfers: RawVolumeComponent[]; expanded: boolean; onExpand: () => void;
  visible?: boolean;
  onCrosshair: (point: Vec3) => void;
  onSwap?: () => void;
  region?: VolumeRegion | null;
  regionPayload?: VolumeLabelPayload | null;
  labels?: VerifiedVolumeLabels | null;
  labelStyle?: VolumeLabelStyle;
  selectedLabel?: number | null;
  onSelectLabel?: (label: number | null) => void;
};

export function MprSlicePane({ payload, values, plane, crosshair, transfers, expanded, visible = true, onExpand, onCrosshair, onSwap,
  stroke, region, regionPayload, labels, labelStyle, selectedLabel = null, onSelectLabel }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const imageDataRef = useRef<{ width: number; height: number; frame: ImageData } | null>(null);
  const renderFailedRef = useRef(false);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [error, setError] = useState<string | null>(null);
  const normalPosition = dot(crosshair, plane.normal);
  const grid = useMemo(() => planeGrid(payload, plane, crosshair), [payload, plane, normalPosition]);
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const measure = () => { const rect = stage.getBoundingClientRect(); setSize({ width: rect.width, height: rect.height }); };
    const observer = new ResizeObserver(measure); observer.observe(stage); measure();
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !visible) return;
    try {
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("The slice canvas is unavailable.");
      const requiredBytes = grid.width * grid.height * 4;
      let cached = imageDataRef.current;
      if (!cached || cached.width !== grid.width || cached.height !== grid.height || cached.frame.data.length !== requiredBytes) {
        cached = { width: grid.width, height: grid.height, frame: ctx.createImageData(grid.width, grid.height) };
        imageDataRef.current = cached;
      }
      const { frame } = cached;
      const pixels = renderMpr(payload, values, plane, grid, transfers, frame.data);
      if (labels && labelStyle) compositeLabelPlane(pixels, labels, plane, grid, labelStyle, selectedLabel);
      if (canvas.width !== grid.width) canvas.width = grid.width;
      if (canvas.height !== grid.height) canvas.height = grid.height;
      if (pixels !== frame.data) frame.data.set(pixels);
      ctx.putImageData(frame, 0, 0);
      renderFailedRef.current = false;
      setError(null);
      canvas.dataset.renderBinding = mprCanvasSignature(payload, plane, crosshair, transfers, labels, labelStyle, selectedLabel);
    } catch (caught) {
      renderFailedRef.current = true;
      setError(caught instanceof Error ? caught.message : "Could not render this slice.");
    }
  }, [grid, payload, plane, transfers, values, visible, labels, labelStyle, selectedLabel]);
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !visible || renderFailedRef.current) return;
    canvas.dataset.renderBinding = mprCanvasSignature(payload, plane, crosshair, transfers, labels, labelStyle, selectedLabel);
  }, [payload, plane, crosshair, transfers, labels, labelStyle, selectedLabel, visible]);
  const clipId = useId();
  const regionGrid = regionPayload ?? labels?.payload ?? null;
  const sphere = regionGrid && region && "center_source_xyz" in region ? sphereSection(region, regionGrid, plane, grid) : null;
  const section = regionGrid && region && "start_xyz" in region ? boxSection(region, regionGrid, plane, grid) : [];
  const horizontal = grid.uMax === grid.uMin ? 0.5 : (dot(crosshair, plane.u) - grid.uMin) / (grid.uMax - grid.uMin);
  const vertical = grid.vMax === grid.vMin ? 0.5 : (dot(crosshair, plane.v) - grid.vMin) / (grid.vMax - grid.vMin);
  // One step moves at least one context voxel even for anisotropic/oblique grids.
  const navigation = labels?.payload ?? payload;
  const step = 1 / Math.max(...[0, 1, 2].map((col) => Math.abs(dot(plane.normal,
    navigation.direction_3x3.slice(col * 3, col * 3 + 3) as Vec3)) / navigation.spacing_xyz[col]));
  const aspect = Math.max(grid.uMax - grid.uMin, Math.min(...payload.spacing_xyz)) / Math.max(grid.vMax - grid.vMin, Math.min(...payload.spacing_xyz));
  const imageHeight = Math.min(size.height, size.width / aspect);
  const move = (delta: number) => onCrosshair(crosshair.map((value, axis) => value + plane.normal[axis] * step * delta) as Vec3);
  const moveRef = useRef(move); moveRef.current = move;
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const wheel = (event: WheelEvent) => {
      event.preventDefault(); event.stopPropagation();
      if (event.deltaY) moveRef.current(event.deltaY > 0 ? 1 : -1);
    };
    stage.addEventListener("wheel", wheel, { passive: false });
    return () => stage.removeEventListener("wheel", wheel);
  }, []);
  const position = (event: PointerEvent<HTMLCanvasElement>, pick = false) => {
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width && rect.height) {
      const point = planePoint(plane, grid, Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)), Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height)));
      onCrosshair(point);
      if (pick && labels && labelStyle?.visible && labelStyle.opacity > 0) {
        const label = labelAtWorld(labels, point);
        if (!labelStyle.selected_only || label === selectedLabel) onSelectLabel?.(label || null);
      }
    }
  };
  return <section className={`mpr-pane mpr-pane-${plane.id}`} aria-label={`${plane.label} view`} data-pane={plane.id}
    data-brush={visible && !error && labels && stroke?.drawing ? "armed" : undefined}>
    <header className="mpr-pane-header"><span className="mpr-plane-mark" /><strong>{plane.label}</strong>
      {visible && !error && labels && stroke?.drawing && <span className="mpr-draw-status">Draw</span>}
      <span className="mpr-plane-position">{grid.normalPosition.toFixed(2)} {payload.unit === "um" ? "µm" : payload.unit}</span>
      {onSwap ? (
        <button
          type="button"
          className="mpr-swap"
          aria-label={`Swap ${plane.label} position`}
          title="Swap with next quadrant"
          onClick={onSwap}
        >
          <ArrowLeftRight size={13} aria-hidden="true" />
        </button>
      ) : null}
      <button type="button" className="mpr-expand" aria-label={`${expanded ? "Restore" : "Expand"} ${plane.label} view`} onClick={onExpand}>
        {expanded ? <Minimize2 aria-hidden="true" /> : <Maximize2 aria-hidden="true" />}
      </button>
    </header>
    <div className="mpr-slice-stage" ref={stageRef} tabIndex={0} aria-label={`${plane.label} slice navigation`}
      onKeyDown={(event) => { if (["ArrowUp", "ArrowDown", "PageUp", "PageDown"].includes(event.key)) {
        event.preventDefault(); move((["ArrowUp", "PageUp"].includes(event.key) ? 1 : -1) * (event.key.startsWith("Page") ? 5 : 1));
      } }}>
      <div className="mpr-slice-image" style={{ width: imageHeight * aspect, height: imageHeight }}>
        <canvas ref={canvasRef} aria-label={`${plane.label} resliced image`} onPointerDown={(event) => {
          if (event.button !== 0) return;
          stageRef.current?.focus({ preventScroll: true });
          event.currentTarget.setPointerCapture?.(event.pointerId); position(event, true);
        }} onPointerMove={(event) => { if (event.buttons === 1) position(event); }} />
        {visible && !error && labels && stroke && <VolumeBrushLayer
          labels={labels} plane={plane} grid={grid} stroke={stroke} />}
        {sphere && <svg className="mpr-region-section" aria-label={region!.name + " sphere section"} viewBox="0 0 1 1" preserveAspectRatio="none">
          <defs><clipPath id={clipId}><path d={"M" + sphere.extent.map(p => p.join(",")).join(" L") + " Z"} /></clipPath></defs>
          <g clipPath={`url(#${clipId})`}>{sphere.rx > 0
            ? <ellipse cx={sphere.cx} cy={sphere.cy} rx={sphere.rx} ry={sphere.ry} vectorEffect="non-scaling-stroke" />
            : <line x1={sphere.cx} x2={sphere.cx} y1={sphere.cy} y2={sphere.cy} stroke="#ffd354" strokeWidth="2" strokeLinecap="round" vectorEffect="non-scaling-stroke" />}</g>
        </svg>}
        {section.length > 2 && <svg className="mpr-region-section" aria-label={region!.name + " box section"} viewBox="0 0 1 1" preserveAspectRatio="none">
          <polygon points={section.map(p => p.join(",")).join(" ")} vectorEffect="non-scaling-stroke" />
        </svg>}
        <span className="mpr-crosshair-horizontal" style={{ top: `${vertical * 100}%` }} />
        <span className="mpr-crosshair-vertical" style={{ left: `${horizontal * 100}%` }} />
      </div>
      {plane.edges.map((label, index) => <span key={index} className={`mpr-orientation mpr-orientation-${index}`}>{label}</span>)}
      {error ? <p className="mpr-slice-error" role="alert">{error}</p> : null}
    </div>
    <footer className="mpr-pane-footer" aria-label={`${plane.label} sampling`}>
      <span title={`Raw data uses linear interpolation at display level ${payload.level}`}>Raw: linear, L{payload.level}</span>
      {labels && labelStyle?.visible && labelStyle.opacity > 0 && (!labelStyle.selected_only || selectedLabel !== null) &&
        <span title="Label IDs use nearest native sampling">Labels: native</span>}
    </footer>
  </section>;
}
