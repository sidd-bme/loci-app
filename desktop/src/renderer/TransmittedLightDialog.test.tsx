// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createRef, type ComponentProps } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ResearchSelection } from "../shared/research-contracts";
import { TransmittedLightDialog } from "./TransmittedLightDialog";
import type { CellPreview } from "./TransmittedLightPreview";

const originalDpr = Object.getOwnPropertyDescriptor(window, "devicePixelRatio");
const originalMatchMedia = window.matchMedia;

afterEach(() => {
  cleanup();
  if (originalDpr) Object.defineProperty(window, "devicePixelRatio", originalDpr);
  else delete (window as unknown as Record<string, unknown>).devicePixelRatio;
  window.matchMedia = originalMatchMedia;
  vi.restoreAllMocks();
});

const selection: ResearchSelection = { x: 0, y: 0, width: 864, height: 1292, c: 0, z: 0, t: 0, level: 0 };
const preview: CellPreview = {
  image: "data:image/png;base64,AA==",
  label_image: "data:image/png;base64,AQ==",
  object_count: 6,
  automatic: [[580, 422], [120, 200]],
  edits: [],
  diameter: 210,
  workingBytes: 512 * 1024 ** 2,
};

type Props = ComponentProps<typeof TransmittedLightDialog>;

function setDpr(value: number) {
  Object.defineProperty(window, "devicePixelRatio", { configurable: true, writable: true, value });
}

function setViewportSize(pane: HTMLElement, width: number, height: number) {
  Object.defineProperties(pane, {
    clientWidth: { configurable: true, value: width },
    clientHeight: { configurable: true, value: height },
  });
}

function setup(overrides: Partial<Props> = {}) {
  const opener = createRef<HTMLButtonElement>();
  const props: Props = {
    preview,
    current: true,
    baseline: { image: preview.image, label_image: "data:image/png;base64,Ag==", object_count: 44285 },
    selection,
    rgb: true,
    diameter: 210,
    edits: [],
    busy: false,
    pending: null,
    error: "",
    opener,
    onClose: vi.fn(),
    onRefresh: vi.fn(),
    onCompare: vi.fn(),
    onInvalidImage: vi.fn(),
    onMeasure: vi.fn(),
    onEdits: vi.fn(),
    ...overrides,
  };
  const view = render(<TransmittedLightDialog {...props} />);
  const pane = screen.getByTestId("transmitted-light-viewport");
  const frame = screen.getByTestId("transmitted-light-image");
  return { ...props, view, pane, frame };
}

describe("TransmittedLightDialog physical pixel zoom and registration", () => {
  it.each([1, 2, 1.25, 1.5, 1.75, 2.5])(
    "sizes Native 1:1 to exact physical display pixels at DPR %s",
    (dpr) => {
      setDpr(dpr);
      const { frame } = setup();
      fireEvent.click(screen.getByRole("button", { name: "Native 1:1" }));

      expect(frame).toHaveAttribute("data-zoom", "native");
      const cssWidth = Number.parseFloat(frame.style.width);
      const cssHeight = Number.parseFloat(frame.style.height);
      expect(cssWidth * dpr).toBeCloseTo(selection.width, 8);
      expect(cssHeight * dpr).toBeCloseTo(selection.height, 8);
    },
  );

  it("falls back to DPR 1 when devicePixelRatio is invalid", () => {
    for (const bad of [0, -2, Number.NaN]) {
      setDpr(bad);
      const { frame } = setup();
      fireEvent.click(screen.getByRole("button", { name: "Native 1:1" }));
      expect(frame.style.width).toBe("864px");
      expect(frame.style.height).toBe("1292px");
      cleanup();
    }
  });

  it("centers Native 1:1 when overflowing, clamps to 0 when fitting, and resets scroll on Fit", () => {
    setDpr(2);
    const { pane, frame } = setup();
    setViewportSize(pane, 400, 400);

    fireEvent.click(screen.getByRole("button", { name: "Native 1:1" }));
    // 864 / 2 = 432 CSS px (max scroll 32, center 16); 1292 / 2 = 646 CSS px (max scroll 246, center 123).
    expect(pane.scrollLeft).toBeCloseTo(16, 6);
    expect(pane.scrollTop).toBeCloseTo(123, 6);

    // Returning to Fit resets scroll to (0, 0), clears native CSS pixel overrides, and preserves exact aspect.
    fireEvent.click(screen.getByRole("button", { name: "Fit" }));
    expect(frame).toHaveAttribute("data-zoom", "fit");
    expect(pane).toHaveAttribute("data-zoom", "fit");
    expect(pane.scrollLeft).toBe(0);
    expect(pane.scrollTop).toBe(0);
    expect(frame.style.width).toBe("");
    expect(frame.style.height).toBe("");
    expect(frame.style.getPropertyValue("--tl-width")).toBe("864");
    expect(frame.style.getPropertyValue("--tl-height")).toBe("1292");

    // In a viewport larger than the physical 1:1 size (432 x 646 CSS px), scroll stays clamped at 0.
    setViewportSize(pane, 800, 800);
    fireEvent.click(screen.getByRole("button", { name: "Native 1:1" }));
    expect(pane.scrollLeft).toBe(0);
    expect(pane.scrollTop).toBe(0);
  });

  it("clamps pointer panning to physical 1:1 bounds and preserves scroll across layer toggles", () => {
    setDpr(2);
    const { pane, frame } = setup();
    setViewportSize(pane, 400, 400);
    frame.setPointerCapture = vi.fn();

    fireEvent.click(screen.getByRole("button", { name: "Native 1:1" }));
    expect(pane.scrollLeft).toBeCloseTo(16, 6);
    expect(pane.scrollTop).toBeCloseTo(123, 6);

    // Drag far past top-left -> clamps to (0, 0).
    fireEvent.pointerDown(frame, { pointerId: 1, button: 0, clientX: 50, clientY: 50 });
    fireEvent.pointerMove(frame, { pointerId: 1, clientX: 500, clientY: 500 });
    expect(pane.scrollLeft).toBe(0);
    expect(pane.scrollTop).toBe(0);

    // Drag far past bottom-right -> clamps to (32, 246).
    fireEvent.pointerMove(frame, { pointerId: 1, clientX: -500, clientY: -500 });
    expect(pane.scrollLeft).toBeCloseTo(32, 6);
    expect(pane.scrollTop).toBeCloseTo(246, 6);
    fireEvent.lostPointerCapture(frame, { pointerId: 1 });

    // Switching layers preserves both Native 1:1 zoom and scroll offset.
    for (const name of ["Raw", "Outlines", "Otsu"]) {
      fireEvent.click(screen.getByRole("button", { name }));
      expect(pane.scrollLeft).toBeCloseTo(32, 6);
      expect(pane.scrollTop).toBeCloseTo(246, 6);
      expect(screen.getByRole("button", { name: "Native 1:1" })).toHaveAttribute("aria-pressed", "true");
    }
  });

  it("recomputes Native 1:1 size and keeps the centered source pixel clamped across DPR changes", () => {
    const listeners = new Map<string, Set<() => void>>();
    window.matchMedia = vi.fn((query: string) => ({
      matches: true,
      media: query,
      onchange: null,
      addEventListener: (_type: string, cb: () => void) => {
        const group = listeners.get(query) ?? new Set();
        group.add(cb);
        listeners.set(query, group);
      },
      removeEventListener: (_type: string, cb: () => void) => {
        listeners.get(query)?.delete(cb);
      },
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })) as unknown as typeof window.matchMedia;

    setDpr(1);
    const { pane, frame } = setup();
    setViewportSize(pane, 500, 500);
    fireEvent.click(screen.getByRole("button", { name: "Native 1:1" }));
    expect(frame.style.width).toBe("864px");
    // Center at DPR 1: (864 - 500) / 2 = 182, (1292 - 500) / 2 = 396.
    expect(pane.scrollLeft).toBeCloseTo(182, 6);
    expect(pane.scrollTop).toBeCloseTo(396, 6);

    // Move viewport center to source (450, 700).
    pane.scrollLeft = 200;
    pane.scrollTop = 450;

    // Transition to fractional DPR 1.5 via matchMedia resolution change.
    setDpr(1.5);
    act(() => {
      for (const cb of listeners.get("(resolution: 1dppx)") ?? []) cb();
    });
    expect(Number.parseFloat(frame.style.width)).toBeCloseTo(864 / 1.5, 6);
    expect(Number.parseFloat(frame.style.height)).toBeCloseTo(1292 / 1.5, 6);
    // Source (450, 700) -> CSS (300, 466.667) -> scroll (50, 216.667), within [0, 76] x [0, 361.333].
    expect(pane.scrollLeft).toBeCloseTo(50, 6);
    expect(pane.scrollTop).toBeCloseTo(700 / 1.5 - 250, 6);

    // Transition to DPR 2 via window resize: width 432 fits in 500px so scrollLeft clamps to 0.
    setDpr(2);
    fireEvent(window, new Event("resize"));
    expect(frame.style.width).toBe("432px");
    expect(frame.style.height).toBe("646px");
    expect(pane.scrollLeft).toBe(0);
    expect(pane.scrollTop).toBeCloseTo(700 / 2 - 250, 6);

    // Growing the viewport at the same DPR clamps scrollTop to the smaller max scroll.
    pane.scrollTop = 146;
    setViewportSize(pane, 500, 600);
    fireEvent(window, new Event("resize"));
    expect(pane.scrollTop).toBeCloseTo(46, 6);
  });

  it("supports keyboard 1/F/0 zoom shortcuts, clamped keyboard pan, and DPR-aware cursor tracking", () => {
    setDpr(2);
    const { pane, frame } = setup();
    setViewportSize(pane, 400, 400);

    // Keyboard zoom shortcuts mirror the main viewer contract.
    fireEvent.keyDown(frame, { key: "1" });
    expect(frame).toHaveAttribute("data-zoom", "native");
    expect(pane.scrollLeft).toBeCloseTo(16, 6);
    expect(pane.scrollTop).toBeCloseTo(123, 6);

    // Keyboard pan in Pan tool moves and clamps within physical 1:1 bounds.
    fireEvent.keyDown(frame, { key: "ArrowRight" });
    expect(pane.scrollLeft).toBeCloseTo(32, 6);
    fireEvent.keyDown(frame, { key: "ArrowLeft", shiftKey: true });
    expect(pane.scrollLeft).toBe(0);
    fireEvent.keyDown(frame, { key: "ArrowDown", shiftKey: true });
    expect(pane.scrollTop).toBeCloseTo(246, 6);
    fireEvent.keyDown(frame, { key: "ArrowUp", shiftKey: true });
    expect(pane.scrollTop).toBeCloseTo(86, 6);

    // Switch to Fit via 'f', then back to 1:1 via '1', and Fit via '0'.
    fireEvent.keyDown(frame, { key: "f" });
    expect(frame).toHaveAttribute("data-zoom", "fit");
    expect(pane.scrollLeft).toBe(0);
    expect(pane.scrollTop).toBe(0);
    fireEvent.keyDown(frame, { key: "1" });
    expect(frame).toHaveAttribute("data-zoom", "native");
    fireEvent.keyDown(frame, { key: "0" });
    expect(frame).toHaveAttribute("data-zoom", "fit");

    // In Measure mode at DPR 2 Native 1:1, cursor scrolling converts source pixels to CSS pixels and clamps.
    fireEvent.click(screen.getByRole("button", { name: "Measure diameter" }));
    fireEvent.keyDown(frame, { key: "1" });
    fireEvent.keyDown(frame, { key: "ArrowRight" });
    // Cursor moved from (432, 646) to (433, 646); center in CSS px is (433.5/2, 646.5/2) = (216.75, 323.25).
    expect(screen.getByText("X 433, Y 646")).toBeVisible();
    expect(pane.scrollLeft).toBeCloseTo(16.75, 6);
    expect(pane.scrollTop).toBeCloseTo(123.25, 6);

    // Moving all the way to the top-left edge clamps scroll to 0 (never negative).
    for (let i = 0; i < 50; i++) fireEvent.keyDown(frame, { key: "ArrowLeft", shiftKey: true });
    for (let i = 0; i < 70; i++) fireEvent.keyDown(frame, { key: "ArrowUp", shiftKey: true });
    expect(screen.getByText("X 0, Y 0")).toBeVisible();
    expect(pane.scrollLeft).toBe(0);
    expect(pane.scrollTop).toBe(0);

    // Moving all the way to the bottom-right edge clamps scroll to (32, 246).
    for (let i = 0; i < 90; i++) fireEvent.keyDown(frame, { key: "ArrowRight", shiftKey: true });
    for (let i = 0; i < 135; i++) fireEvent.keyDown(frame, { key: "ArrowDown", shiftKey: true });
    expect(screen.getByText("X 863, Y 1291")).toBeVisible();
    expect(pane.scrollLeft).toBeCloseTo(32, 6);
    expect(pane.scrollTop).toBeCloseTo(246, 6);
  });

  it("centers Native 1:1 on an active keyboard cursor and tracks fractional DPR cursor steps accurately", () => {
    setDpr(1.5);
    const { pane, frame } = setup();
    setViewportSize(pane, 400, 400);

    // Move keyboard cursor while in Fit mode to (532, 746), then enter Native 1:1.
    fireEvent.click(screen.getByRole("button", { name: "Measure diameter" }));
    for (let i = 0; i < 10; i++) {
      fireEvent.keyDown(frame, { key: "ArrowRight", shiftKey: true });
      fireEvent.keyDown(frame, { key: "ArrowDown", shiftKey: true });
    }
    expect(screen.getByText("X 532, Y 746")).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: "Native 1:1" }));
    // CSS size at DPR 1.5 is 576 x 861.333... (max scroll 176 x 461.333...).
    // Cursor center (532.5, 746.5) -> CSS (355, 497.667) -> scroll (155, 297.667).
    expect(pane.scrollLeft).toBeCloseTo(532.5 / 1.5 - 200, 6);
    expect(pane.scrollTop).toBeCloseTo(746.5 / 1.5 - 200, 6);

    fireEvent.keyDown(frame, { key: "ArrowRight" });
    expect(screen.getByText("X 533, Y 746")).toBeVisible();
    expect(pane.scrollLeft).toBeCloseTo(533.5 / 1.5 - 200, 6);
    expect(pane.scrollTop).toBeCloseTo(746.5 / 1.5 - 200, 6);
  });

  it("keeps image, outlines, SVG markers and click picking registered at DPR 2 and fractional DPR", () => {
    for (const dpr of [2, 1.5]) {
      setDpr(dpr);
      const onEdits = vi.fn();
      const { frame } = setup({ onEdits });
      fireEvent.click(screen.getByRole("button", { name: "Native 1:1" }));
      fireEvent.click(screen.getByRole("button", { name: "Remove seed" }));

      const cssWidth = selection.width / dpr;
      const cssHeight = selection.height / dpr;
      vi.spyOn(frame, "getBoundingClientRect").mockReturnValue(new DOMRect(100, 50, cssWidth, cssHeight));

      const raw = frame.querySelector('img[data-layer="raw"]');
      const outlines = frame.querySelector('img[data-layer="outlines"]');
      const svg = frame.querySelector("svg");
      expect(raw).not.toBeNull();
      expect(outlines).not.toBeNull();
      expect(svg).toHaveAttribute("viewBox", "0 0 864 1292");
      expect(svg).toHaveAttribute("preserveAspectRatio", "none");

      // Click the exact physical center of automatic seed [580, 422].
      fireEvent.click(frame, {
        clientX: 100 + 580.5 / dpr,
        clientY: 50 + 422.5 / dpr,
      });
      expect(onEdits).toHaveBeenCalledExactlyOnceWith([{ action: "remove", point: [580, 422] }]);
      cleanup();
    }
  });
});
