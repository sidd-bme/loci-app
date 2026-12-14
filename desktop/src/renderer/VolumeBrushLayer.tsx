import { useLayoutEffect, useRef, type PointerEvent } from "react";
import type { MprGrid, MprPlane, Vec3 } from "./mpr-reslice";
import { MAX_BRUSH_POINTS } from "./volume-contact-data";
import type { StrokeController } from "./VolumeContactPanel";
import type { VerifiedVolumeLabels } from "./volume-label-display";
import { brushPoint, paintBrushSamples } from "./volume-brush-display";

type Props = {
  stroke: StrokeController; labels: VerifiedVolumeLabels; plane: MprPlane; grid: MprGrid;
};
type Gesture = {
  id: number; box: DOMRect; points: Vec3[]; previous: [number, number] | null;
};

// Keep guides on a separate surface. Never include them in the numerical
// slice texture, native intensities, saved figures or label bytes.
export function VolumeBrushLayer({ stroke, labels, plane, grid }: Props) {
  const ref = useRef<HTMLCanvasElement>(null);
  const active = useRef<Gesture | null>(null);
  useLayoutEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const { width, height } = grid;
    ctx.clearRect(0, 0, width, height);
    if (stroke.drawing) {
      const cancel = (reason?: string) => {
        active.current = null;
        stroke.finish(null, reason);
      };
      const escape = (event: KeyboardEvent) => {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        event.preventDefault();
        cancel();
      };
      const blur = () => cancel("Drawing stopped when the window lost focus.");
      const wheel = (event: WheelEvent) => {
        if (!active.current) return;
        event.preventDefault();
        event.stopPropagation();
      };
      window.addEventListener("keydown", escape, true);
      window.addEventListener("blur", blur);
      canvas.addEventListener("wheel", wheel, { passive: false });
      return () => {
        window.removeEventListener("keydown", escape, true);
        window.removeEventListener("blur", blur);
        canvas.removeEventListener("wheel", wheel);
        const current = active.current;
        if (current) {
          active.current = null;
          if (canvas.hasPointerCapture?.(current.id)) canvas.releasePointerCapture(current.id);
          ctx.clearRect(0, 0, width, height);
        }
      };
    }
    if (!stroke.points.length || !stroke.radius || stroke.from < 0) return;
    const frame = ctx.createImageData(width, height);
    const paint = paintBrushSamples(frame.data, labels, plane, grid, stroke);
    let handle = 0;
    const step = () => {
      const end = performance.now() + 4;
      do {
        if (paint.next().done) {
          ctx.putImageData(frame, 0, 0);
          return;
        }
      } while (performance.now() < end);
      handle = requestAnimationFrame(step);
    };
    step();
    return () => cancelAnimationFrame(handle);
  }, [stroke, labels, grid, plane]);

  function cancel(pointerId: number, reason: string) {
    if (active.current?.id !== pointerId) return;
    active.current = null;
    stroke.finish(null, reason);
  }

  function sample(event: PointerEvent<HTMLCanvasElement>, final = false) {
    const gesture = active.current;
    if (!stroke.drawing || !gesture || gesture.id !== event.pointerId) return;
    const canvas = event.currentTarget;
    const box = canvas.getBoundingClientRect(), ctx = canvas.getContext("2d");
    if (!ctx || !box.width || !box.height || box.left !== gesture.box.left || box.top !== gesture.box.top ||
        box.width !== gesture.box.width || box.height !== gesture.box.height) {
      cancel(gesture.id, "The slice moved during drawing. Try the stroke again.");
      return;
    }
    const samples = event.nativeEvent.getCoalescedEvents?.() ?? [];
    // Include the actual pointerup. Release may be ahead of the last move.
    for (const pos of [...samples, event.nativeEvent]) {
      const u = (pos.clientX - box.left) / box.width, v = (pos.clientY - box.top) / box.height;
      const point = brushPoint(labels.payload, plane, grid, u, v);
      if (!point) {
        cancel(gesture.id, "The stroke left the loaded labels. Draw within the current detail.");
        return;
      }
      if (gesture.points.at(-1)?.every((n, i) => n === point[i])) continue;
      if (gesture.points.length === MAX_BRUSH_POINTS) {
        cancel(gesture.id, "The stroke exceeds 2,048 points. Use a shorter stroke.");
        return;
      }
      gesture.points.push(point);
      const x = u * grid.width, y = v * grid.height;
      ctx.strokeStyle = "#ffd354"; ctx.fillStyle = "#ffd354";
      ctx.lineCap = "round";
      ctx.lineWidth = Math.max(1.5, 2.5 * grid.width / box.width);
      ctx.beginPath();
      if (gesture.previous) {
        ctx.moveTo(...gesture.previous);
        ctx.lineTo(x, y);
        ctx.stroke();
      } else {
        ctx.arc(x, y, ctx.lineWidth, 0, 2 * Math.PI);
        ctx.fill();
      }
      gesture.previous = [x, y];
    }
    if (final) {
      active.current = null;
      stroke.finish(gesture.points);
    }
  }
  return <canvas ref={ref} width={grid.width} height={grid.height} className="volume-brush-layer"
    aria-label={plane.label + (stroke.drawing ? " brush drawing" : " brush guide")}
    style={{ pointerEvents: stroke.drawing ? "auto" : "none" }}
    onPointerDown={event => {
      if (!stroke.drawing || event.button !== 0 || !event.isPrimary || active.current) return;
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      active.current = { id: event.pointerId, box: event.currentTarget.getBoundingClientRect(), points: [], previous: null };
      sample(event);
    }}
    onPointerMove={event => sample(event)}
    onPointerUp={event => sample(event, true)}
    onLostPointerCapture={event => cancel(event.pointerId, "Pointer capture ended. Try the stroke again.")}
    onPointerCancel={event => cancel(event.pointerId, "Drawing cancelled.")} />;
}
