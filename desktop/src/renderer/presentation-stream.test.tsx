// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { PresentationApi, PresentationFrame } from "../shared/presentation-api";
import type { ResearchSelection, ResearchSource } from "../shared/research-contracts";
import { comparisonDetail, comparisonLabel, placeMasks, presentationCaption, presentationSize, presentationStream } from "./presentation-stream";
import { PresentationWindow } from "./PresentationWindow";
import type { ResolvedResultPlaneOverlay } from "./result-plane-overlay";

const view = (title: string) => ({ title, detail: "", surface: document.createElement("canvas") });
const frame = (title: string): PresentationFrame => ({
  title, detail: "Ch 1", panes: [{ label: "", width: 1, height: 1, rgba: Uint8Array.of(1, 2, 3, 255) }],
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("coalesces before any pixel copies and a clear overtakes an unacknowledged frame", async () => {
  vi.useFakeTimers();
  let finish!: (ok: boolean) => void;
  const first = new Promise<boolean>(resolve => { finish = resolve; });
  const send = vi.fn(async (_frame: PresentationFrame | null) => true).mockImplementationOnce(() => first);
  const compose = vi.fn((v: ReturnType<typeof view>) => frame(v.title));
  const fail = vi.fn();
  const stream = presentationStream(send, fail, compose);
  stream.paint("image", view("A"));
  stream.paint("image", view("B"));
  await vi.runAllTimersAsync();
  expect(send).toHaveBeenCalledExactlyOnceWith(frame("B"));
  stream.paint("image", view("next plane"));
  await vi.advanceTimersByTimeAsync(300);
  expect(compose).toHaveBeenCalledTimes(1);
  stream.paint("image", null);
  expect(send).toHaveBeenLastCalledWith(null);
  finish(false);
  await vi.runAllTimersAsync();
  expect(fail).not.toHaveBeenCalled();
  expect(send).toHaveBeenCalledTimes(2);
  stream.paint("image", view("new study"));
  stream.dispose();
  await vi.runAllTimersAsync();
  expect(compose).toHaveBeenCalledTimes(1);
});

it("requires both linked paints for the latest gesture and drops a revoked pane", async () => {
  vi.useFakeTimers();
  const send = vi.fn(async () => true);
  const stream = presentationStream(send, vi.fn(), (a, b) => frame(a.title + b?.title));
  const linked = { x: 1, y: 2, scale: 0.5 };
  stream.paint("A", { ...view("A"), linked });
  stream.paint("B", { ...view("stale"), linked: { ...linked, x: 42 } });
  await vi.runAllTimersAsync();
  expect(send).not.toHaveBeenCalled();
  stream.paint("B", { ...view("B"), linked });
  await vi.runAllTimersAsync();
  expect(send).toHaveBeenCalledExactlyOnceWith(frame("AB"));
  stream.paint("B", null);
  stream.paint("A", view("A"));
  await vi.runAllTimersAsync();
  expect(send).toHaveBeenCalledTimes(2);
  expect(send).toHaveBeenLastCalledWith(null);
});

it("places asymmetric pair pixel edges on a cropped, non-square lower level", () => {
  const pair = { bbox_start: [3, 5], shape: [7, 9] } as Parameters<typeof placeMasks>[0]["pair"];
  const overlay = { left: 23, top: 11, width: 200, height: 120, pixelWidth: 100, pixelHeight: 40 } as ResolvedResultPlaneOverlay;
  const placed = placeMasks({ pair, roles: ["Mask A", "Mask B"] }, overlay,
    { x: 13, y: 10, scale: 2 }, { width: 400, height: 320 }, { width: 1024, height: 768, aspectY: 1.5 }, 2);
  expect(placed).toMatchObject({ x: 480, y: 380, w: 72, h: 126 });
  for (const count of [1, 2] as const) {
    const { width, height } = presentationSize(6789, 4367, count);
    expect(width * height * count).toBeLessThanOrEqual(4_194_304);
    expect(width / height).toBeCloseTo(6789 / 4367, 2);
  }
});

it("exposes a basename and only visible display channels, time and projection", () => {
  const caption = presentationCaption({ name: "/studies/a/b.tif", metadata: {} } as ResearchSource,
    { z: 3, t: 1, z_stop: 7 } as ResearchSelection, [0, 1, 2].map(channel =>
      ({ channel, visible: true, opacity: channel === 1 ? 0 : 1, color: "#fff", gamma: 1 })), "max", "");
  expect(caption).toEqual({ title: "b.tif", detail: "Ch 1, 3   Max Z 4–7   T 2" });
});

it("puts differing display adjustments ahead of the source name and drops them after a match", () => {
  const channel = { channel: 0, visible: true, color: "#fff", gamma: 1, low: 10, high: 500 };
  const source = { name: "field.tiff", metadata: { dimensions: { c: 1, z: 1, t: 1 } } } as ResearchSource;
  const base = { ...view(source.name), ...presentationCaption(source, { z: 0, t: 0 } as ResearchSelection, [channel], "plane", "") };
  const left = { ...base, channels: [channel] };
  const right = { ...base, channels: [{ ...channel, gamma: 1.85, high: 300 }] };
  expect(comparisonLabel("A", left, right)).toBe("A   Gamma 1, Range 10–500   Ch 1   field.tiff");
  expect(comparisonLabel("B", right, left)).toBe("B   Gamma 1.85, Range 10–300   Ch 1   field.tiff");
  expect(comparisonLabel("A", left, left)).toBe("A   Ch 1   field.tiff");
  expect(comparisonLabel("A", left, { ...left, channels: [channel, { ...channel, channel: 1, gamma: 2, opacity: 0 }] })).not.toContain("Gamma");
});

it("shows a differing scalar LUT without treating colour components or hidden channels as LUTs", () => {
  const green = { channel: 0, visible: true, gamma: 1, color: "#00ff00" };
  const a = { ...view("field.tif"), channels: [green] };
  const b = { ...a, channels: [{ ...green, color: "#abcdef" }] };
  expect(comparisonLabel("A", a, b)).toBe("A   LUT #00FF00   field.tif");
  expect(comparisonLabel("B", b, a)).toBe("B   LUT #ABCDEF   field.tif");
  expect(comparisonLabel("A", a, { ...b, rgb: true })).not.toContain("LUT");
  expect(comparisonLabel("A", a, { ...b, channels: [{ ...green, color: "#00FF00" }] })).not.toContain("LUT");
  expect(comparisonLabel("A", a, { ...b, channels: [{ ...b.channels[0], visible: false }] })).not.toContain("LUT");
  expect(comparisonLabel("A", { ...a, channels: [{ ...green, color: "/private/path" }] }, b)).toBe("A   LUT differs   field.tif");
});

it("reports a matched display only for both exact copied channel arrays, independently of linked navigation", () => {
  const channel = { channel: 0, visible: true, gamma: 1, color: "#ffffff" };
  const a = { ...view("A"), channels: [channel] };
  const b = { ...view("B"), channels: [{ ...channel }] };
  const displayMatch = { a: a.channels, b: b.channels };
  const left = { ...a, displayMatch }, right = { ...b, displayMatch };
  const linked = { x: 1, y: 2, scale: 2 };
  expect(comparisonDetail(a, b)).toBe("Independent views");
  expect(comparisonDetail(left, right)).toBe("Independent views   Display settings matched (A → B)");
  expect(comparisonDetail({ ...left, linked }, { ...right, linked })).toBe("Linked pan and zoom   Display settings matched (A → B)");
  expect(comparisonDetail(left, { ...right, channels: [...b.channels] })).toBe("Independent views");
  expect(comparisonDetail(left, { ...right, displayMatch: { ...displayMatch } })).toBe("Independent views");
  expect(comparisonDetail(left, b)).toBe("Independent views");
});

it("waits for both panes across a match, a subsequent match and its removal", async () => {
  vi.useFakeTimers();
  const send = vi.fn(async () => true);
  const stream = presentationStream(send, vi.fn(), (a, b) => frame(comparisonDetail(a, b!)));
  const a = { ...view("A"), channels: [] }, b = { ...view("B"), channels: [] };
  const first = { a: a.channels, b: b.channels };
  const second = { ...first };
  stream.paint("A", { ...a, displayMatch: first });
  stream.paint("B", b);
  await vi.runAllTimersAsync();
  expect(send).not.toHaveBeenCalled();
  stream.paint("B", { ...b, displayMatch: second });
  await vi.runAllTimersAsync();
  expect(send).not.toHaveBeenCalled();
  stream.paint("A", { ...a, displayMatch: second });
  await vi.runAllTimersAsync();
  expect(send).toHaveBeenCalledExactlyOnceWith(frame("Independent views   Display settings matched (A → B)"));
  stream.paint("B", b);
  await vi.runAllTimersAsync();
  expect(send).toHaveBeenCalledTimes(1);
  stream.paint("A", a);
  await vi.runAllTimersAsync();
  expect(send).toHaveBeenLastCalledWith(frame("Independent views"));
});

it("names the logical channel of an RGB stack without treating components as channels", () => {
  const source = { name: "composite", metadata: { dimensions: { c: 2 }, sample_semantics: "RGB" } } as ResearchSource;
  const caption = presentationCaption(source, { z: 0, t: 0, c: 1 } as ResearchSelection, [], "plane", "");
  expect(caption.detail).toContain("RGB Ch 2");
});

it("pins only a valid current view, resumes from the newest, and clears on revocation", () => {
  vi.stubGlobal("ImageData", class {});
  const write = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ putImageData: write } as unknown as CanvasRenderingContext2D);
  let publish!: Parameters<PresentationApi["onFrame"]>[0];
  const api: PresentationApi = { ready: vi.fn(async () => {}), close: vi.fn(async () => {}), ack: vi.fn(),
    onFrame(listener) { publish = listener; return () => {}; } };
  const page = render(<PresentationWindow api={api} />);
  act(() => publish(0, frame("A")));
  fireEvent.click(page.getByRole("button", { name: "Pin view" }));
  act(() => publish(1, frame("B")));
  expect(write).toHaveBeenCalledTimes(1);
  expect(page.getByText("A")).toBeVisible();
  fireEvent.click(page.getByRole("button", { name: "Pinned" }));
  expect(page.getByText("B")).toBeVisible();
  fireEvent.click(page.getByRole("button", { name: "Pin view" }));
  act(() => publish(2, null));
  expect(api.ack).toHaveBeenCalledTimes(3);
  expect(page.getByRole("button", { name: "Pin view" })).toBeDisabled();
  expect(page.queryByRole("img")).toBeNull();
  fireEvent.keyDown(window, { key: "Escape" });
  expect(api.close).toHaveBeenCalledTimes(1);
});
