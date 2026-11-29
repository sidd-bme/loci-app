// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ResearchDesktopApi, ResearchSource } from "../shared/research-contracts";
import { ImageViewport } from "./ImageViewport";
import type { ViewportSpotOverlay } from "./cytassist-overlay";

let context: Record<string, ReturnType<typeof vi.fn>> & {
  globalAlpha: number;
  fillStyle: string;
  strokeStyle: string;
  lineWidth: number;
};

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    callback(0);
    return 1;
  });
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  context = {
    ...Object.fromEntries(
      [
        "setTransform", "fillRect", "drawImage", "beginPath", "moveTo", "lineTo",
        "closePath", "arc", "stroke", "fillText", "setLineDash", "save", "restore", "ellipse", "fill", "rect", "clip",
      ].map((name) => [name, vi.fn()]),
    ),
    globalAlpha: 1,
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
  } as typeof context;
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
    return context as unknown as CanvasRenderingContext2D;
  });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const isStage = this.classList?.contains("image-viewport") || this.tagName === "CANVAS";
    const width = isStage ? 400 : 0;
    const height = isStage ? 300 : 0;
    return {
      left: 0, top: 0, right: width, bottom: height, width, height,
      x: 0, y: 0, toJSON: () => ({}),
    } as DOMRect;
  });
  Object.defineProperty(HTMLElement.prototype, "setPointerCapture", { configurable: true, value: vi.fn() });
  Object.defineProperty(HTMLElement.prototype, "releasePointerCapture", { configurable: true, value: vi.fn() });
  vi.stubGlobal("Image", class {
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    naturalWidth = 400;
    naturalHeight = 300;
    private value = "";
    set src(value: string) {
      this.value = value;
      queueMicrotask(() => this.onload?.());
    }
    get src() { return this.value; }
  });
});

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(HTMLElement.prototype, "setPointerCapture");
  Reflect.deleteProperty(HTMLElement.prototype, "releasePointerCapture");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const source: ResearchSource = {
  id: "a".repeat(32),
  name: "tissue_hires_image.png",
  sha256: "b".repeat(64),
  source_kind: "native",
  metadata: {
    format: "PNG",
    dimensions: { x: 400, y: 300, z: 1, t: 1, c: 3 },
    levels: [{ index: 0, dimensions: { x: 400, y: 300, z: 1, t: 1, c: 3 } }],
  },
};

function makeApi(): ResearchDesktopApi {
  return {
    createStudy: vi.fn(),
    openStudy: vi.fn(),
    getSnapshot: vi.fn(),
    addSources: vi.fn(),
    execute: vi.fn(async (_op, request: Record<string, unknown>) => ({
      image: "data:image/png;base64,overview",
      source_sha256: source.sha256,
      source_extent: [400, 300],
      selection: { t: Number(request.t ?? 0), z: Number(request.z ?? 0), c: Number(request.c ?? 0), level: 0, x: 0, y: 0, width: 400, height: 300 },
      projection: null,
    })),
    reviewResult: vi.fn(),
    exportResult: vi.fn(),
    cancelJob: vi.fn(),
  };
}

const spotOverlay: ViewportSpotOverlay = {
  key: "sec-1:gene-1",
  sectionRecordId: "sec-1",
  sectionId: "A1",
  libraryId: "CytAssist_FFPE_Mouse_Brain_Rep1",
  featureId: "ENSMUSG00000070570",
  sourceId: source.id,
  sourceSha256: source.sha256,
  width: 400,
  height: 300,
  spotDiameterHiresPx: 20,
  opacity: 0.75,
  selectedBarcode: "ZERO-1",
  spots: [
    {
      barcode: "POS-1",
      x: 120,
      y: 90,
      fullres_col: 1200,
      fullres_row: 900,
      in_tissue: true,
      state: "measured",
      umi: 55,
      fillColor: "rgb(253, 231, 37)",
      strokeColor: "rgba(15, 20, 24, 0.55)",
    },
    {
      barcode: "ZERO-1",
      x: 240,
      y: 160,
      fullres_col: 2400,
      fullres_row: 1600,
      in_tissue: true,
      state: "measured",
      umi: 0,
      fillColor: "rgba(44, 54, 66, 0.30)",
      strokeColor: "#94a3b8",
    },
    {
      barcode: "EXCL-1",
      x: 310,
      y: 210,
      fullres_col: 3100,
      fullres_row: 2100,
      in_tissue: false,
      state: "excluded",
      umi: null,
      fillColor: "transparent",
      strokeColor: "rgba(182, 178, 168, 0.72)",
    },
    {
      barcode: "EXCL-NEG-OOB",
      x: -42.5,
      y: -6.5,
      fullres_col: -518,
      fullres_row: -81,
      in_tissue: false,
      state: "excluded",
      umi: null,
      fillColor: "transparent",
      strokeColor: "rgba(182, 178, 168, 0.72)",
    },
  ],
};

describe("ImageViewport CytAssist spot overlay", () => {
  it("draws registered hires spot circles at exact transformed coordinates and tracks camera zoom/pan", async () => {
    const onSpotClick = vi.fn();
    render(
      <ImageViewport
        api={makeApi()}
        source={source}
        selection={{ x: 0, y: 0, width: 400, height: 300, z: 0, t: 0, c: 0, level: 0 }}
        channels={[{ channel: 0, low: 0, high: 255, gamma: 1, visible: true, color: "#ffffff" }]}
        initialCamera={{ x: 200, y: 150, scale: 1 }}
        spotOverlay={spotOverlay}
        onSpotClick={onSpotClick}
        onError={vi.fn()}
      />,
    );

    const viewport = screen.getByLabelText("Image viewer: tissue_hires_image.png");
    await waitFor(() => expect(viewport).toHaveAttribute("data-prepared", "true"));
    expect(viewport).toHaveAttribute("data-spot-overlay", "sec-1:gene-1");
    expect(viewport).toHaveAttribute("data-spot-section", "sec-1");
    expect(viewport).toHaveAttribute("data-spot-feature-id", "ENSMUSG00000070570");
    expect(viewport).toHaveAttribute("data-spot-count", "4");
    expect(viewport).toHaveAttribute("data-spot-selected", "ZERO-1");
    expect(viewport).toHaveAttribute("data-spot-diameter-px", "20");

    // Paint clips to the native image frame while keeping signed excluded rows in the overlay count.
    expect(context.rect).toHaveBeenCalledWith(0, 0, 400, 300);
    expect(context.clip).toHaveBeenCalled();

    // At camera {x:200, y:150, scale:1} on 400x300 viewport, source (x,y) maps 1:1 to screen (x,y), radius = 10.
    expect(context.ellipse).toHaveBeenCalledWith(120, 90, 10, 10, 0, 0, Math.PI * 2);
    expect(context.ellipse).toHaveBeenCalledWith(240, 160, 10, 10, 0, 0, Math.PI * 2);
    expect(context.ellipse).toHaveBeenCalledWith(310, 210, 10, 10, 0, 0, Math.PI * 2);
    // Out-of-canvas negative excluded spot is skipped on paint rather than clamped to 0.
    expect(context.ellipse).not.toHaveBeenCalledWith(0, 0, 10, 10, 0, 0, Math.PI * 2);
    // Selected spot halo at radius + 2.5.
    expect(context.ellipse).toHaveBeenCalledWith(240, 160, 12.5, 12.5, 0, 0, Math.PI * 2);

    // Click on POS-1 at (120, 90) selects POS-1.
    const canvas = screen.getByLabelText("Source image and bound annotations");
    fireEvent.pointerDown(canvas, { pointerId: 1, button: 0, clientX: 120, clientY: 90 });
    fireEvent.pointerUp(canvas, { pointerId: 1, button: 0, clientX: 120, clientY: 90 });
    expect(onSpotClick).toHaveBeenLastCalledWith(
      expect.objectContaining({ barcode: "POS-1", umi: 55 }),
      { x: 120, y: 90 },
    );

    // Zoom in via keyboard '+' (factor 1.25 -> scale 1.25, radius = 12.5, POS-1 screen = 200 + (120-200)*1.25 = 100, 150 + (90-150)*1.25 = 75).
    context.ellipse.mockClear();
    fireEvent.keyDown(viewport, { key: "+" });
    await waitFor(() =>
      expect(context.ellipse).toHaveBeenCalledWith(100, 75, 12.5, 12.5, 0, 0, Math.PI * 2),
    );
  });

  it("refuses to draw spot circles when overlay source fingerprint does not match the displayed source", async () => {
    render(
      <ImageViewport
        api={makeApi()}
        source={source}
        selection={{ x: 0, y: 0, width: 400, height: 300, z: 0, t: 0, c: 0, level: 0 }}
        channels={[{ channel: 0, low: 0, high: 255, gamma: 1, visible: true, color: "#ffffff" }]}
        initialCamera={{ x: 200, y: 150, scale: 1 }}
        spotOverlay={{ ...spotOverlay, sourceSha256: "f".repeat(64) }}
        onError={vi.fn()}
      />,
    );

    const viewport = screen.getByLabelText("Image viewer: tissue_hires_image.png");
    await waitFor(() => expect(viewport).toHaveAttribute("data-prepared", "true"));
    expect(context.ellipse).not.toHaveBeenCalled();
  });
});
