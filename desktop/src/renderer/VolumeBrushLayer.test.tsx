// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { indexToWorld, planeGrid, sourceGridPlanes, type Vec3 } from "./mpr-reslice";
import { VolumeBrushLayer } from "./VolumeBrushLayer";
import { labelGeometry, type VolumeLabelPayload } from "./volume-label-display";
import type { StrokeController } from "./VolumeContactPanel";

const payload = {
  dimensions_xyz: [9, 7, 5], source_offset_xyz: [17, 10, 2], spacing_xyz: [0.5, 1.5, 3],
  direction_3x3: [0,1,0, -1,0,0, 0,0,1], origin_xyz: [120, -512, 17], unit: "um",
} as VolumeLabelPayload;
const labels = { payload, values: new Uint32Array(9 * 7 * 5) };
const finish = vi.fn();
const stroke: StrokeController = { points: [], payload, drawing: true, from: 0, radius: 1, finish };
let drawing = false;
const ctx = {
  clearRect: vi.fn(), fill: vi.fn(), stroke: vi.fn(), arc: vi.fn(), beginPath: vi.fn(),
  lineTo: vi.fn(), moveTo: vi.fn(), putImageData: vi.fn(),
  createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(4 * w * h) }),
};
beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  drawing = false;
});

function open(id = 0, active = stroke) {
  const geometry = labelGeometry(payload);
  const plane = sourceGridPlanes(geometry.direction_3x3)[id];
  const grid = planeGrid(geometry, plane, indexToWorld(geometry, [4,3,2]));
  const props = { stroke: active, labels, plane, grid };
  const tree = render(<VolumeBrushLayer {...props} />);
  const canvas = screen.getByLabelText(/ brush (drawing|guide)$/) as HTMLCanvasElement;
  canvas.setPointerCapture = vi.fn(() => { drawing = true; });
  canvas.hasPointerCapture = vi.fn(() => drawing);
  canvas.releasePointerCapture = vi.fn(() => { drawing = false; });
  let left = 100;
  canvas.getBoundingClientRect = () => ({ left, top: 50, width: 400, height: 300 }) as DOMRect;
  function pointer(type: string, x = 0, y = 0, key = 1, samples: [number, number][] = []) {
    const event = new MouseEvent("pointer" + type, { clientX: left + x, clientY: 50 + y, button: 0, bubbles: true });
    Object.assign(event, {
      pointerId: key, isPrimary: key === 1,
      getCoalescedEvents: () => samples.map(([u,v]) => ({ clientX: left + u, clientY: 50 + v })),
    });
    fireEvent(canvas, event);
  }
  return { canvas, pointer, tree, props, shift: () => { left += 1; } };
}

it.each([0,1,2])("keeps coalesced turns, the final endpoint and exact absolute XYZ in slice %i", id => {
  const { canvas, pointer } = open(id);
  pointer("down", 0,0,2);
  expect(canvas.setPointerCapture).not.toHaveBeenCalled();
  pointer("down"); pointer("move", 0,0);
  pointer("move", 200, 150, 1, [[200,0],[200,0]]);
  pointer("move", 300, 120, 2);
  expect(finish).not.toHaveBeenCalled();
  pointer("up", 400,300);
  const points = [
    [[17,10,4],[21,10,4],[21,13,4],[25,16,4]],
    [[17,13,6],[21,13,6],[21,13,4],[25,13,2]],
    [[21,10,6],[21,13,6],[21,13,4],[21,16,2]],
  ];
  expect(finish).toHaveBeenCalledExactlyOnceWith(points[id]);
  fireEvent.lostPointerCapture(canvas, { pointerId:1 });
  expect(finish).toHaveBeenCalledOnce();
});

it.each(["cancel","escape","blur","resize","outside","too many"])("does not truncate or accept the path after %s", mode => {
  const { pointer, shift } = open();
  pointer("down");
  if (mode === "cancel") pointer("cancel");
  if (mode === "escape") fireEvent.keyDown(window, { key:"Escape" });
  if (mode === "blur") fireEvent(window, new Event("blur"));
  if (mode === "resize") { shift(); pointer("move"); }
  if (mode === "outside") pointer("move", -1, 300);
  if (mode === "too many") pointer("move", 0,0,1, Array.from({ length: 2049 }, (_, i) => [i % 2 * 400, 0]));
  pointer("up");
  expect(finish).toHaveBeenCalledOnce();
  expect(finish.mock.calls[0][0]).toBeNull();
});

it("releases capture across scope changes and displays a read-only guide separately from the image", () => {
  const { canvas, pointer, tree, props } = open();
  pointer("down");
  const points: Vec3[] = [[17,10,4]];
  tree.rerender(<VolumeBrushLayer {...props} stroke={{ ...stroke, drawing: false, points }} />);
  expect(canvas.releasePointerCapture).toHaveBeenCalledWith(1);
  expect(ctx.putImageData).toHaveBeenCalledOnce();
  expect(canvas.style.pointerEvents).toBe("none");
  pointer("up", 400,300);
  expect(finish).not.toHaveBeenCalled();
});
