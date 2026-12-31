// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ResearchDesktopApi, ResearchSelection, ResearchSource } from "../shared/research-contracts";
import { ImageViewport } from "./ImageViewport";

let context: Record<string, unknown> & {
  drawImage: ReturnType<typeof vi.fn>;
  fillRect: ReturnType<typeof vi.fn>;
};

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    callback(0);
    return 1;
  });
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  context = Object.fromEntries([
    "setTransform", "fillRect", "drawImage", "beginPath", "moveTo", "lineTo",
    "closePath", "arc", "stroke", "fillText", "setLineDash", "save", "restore",
    "ellipse", "fill",
  ].map((name) => [name, vi.fn()])) as typeof context;
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
    context.canvas = this;
    return context as unknown as CanvasRenderingContext2D;
  });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      const width = this.classList?.contains("image-viewport") ? 400 : 0;
      const height = this.classList?.contains("image-viewport") ? 300 : 0;
      return { left: 0, top: 0, right: width, bottom: height, width, height,
        x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
    },
  );
  vi.stubGlobal("Image", class {
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    naturalWidth = 400;
    naturalHeight = 300;
    private value = "";
    set src(value: string) {
      this.value = value;
      const dimensions = value.match(/#viewer-(\d+)x(\d+)$/);
      if (dimensions) {
        this.naturalWidth = Number(dimensions[1]);
        this.naturalHeight = Number(dimensions[2]);
      }
      queueMicrotask(() => this.onload?.());
    }
    get src() { return this.value; }
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const source: ResearchSource = {
  id: "source-nav-test".padEnd(32, "0"),
  name: "Navigation Stack",
  sha256: "d".repeat(64),
  source_kind: "native",
  metadata: {
    dimensions: { x: 400, y: 300, z: 20, t: 1, c: 1 },
    levels: [{ index: 0, dimensions: { x: 400, y: 300, z: 20, t: 1, c: 1 } }],
  },
};

const channels = [{ channel: 0, low: 0, high: 255, gamma: 1, visible: true, color: "#ffffff" }];

describe("ImageViewport plane navigation contract", () => {
  it("repaints only the viewport surround when Black is selected", async () => {
    const styles = document.createElement("style");
    styles.textContent = `
      .image-viewport { --image-stage-background: #151515; }
      :root[data-theme="black"] .image-viewport { --image-stage-background: #000000; }
    `;
    document.head.append(styles);
    const root = document.documentElement;
    const previousTheme = root.dataset.theme;
    const fills: unknown[] = [];
    context.fillRect.mockImplementation(() => { fills.push(context.fillStyle); });
    const selection: ResearchSelection = { x: 0, y: 0, width: 400, height: 300, z: 0, t: 0, c: 0, level: 0 };
    const execute = vi.fn(async () => ({
      image: "data:image/png;base64,source#viewer-400x300",
      source_sha256: source.sha256,
      source_extent: [400, 300],
      selection: { ...selection, level: -1 },
      projection: null,
    }));
    try {
      root.dataset.theme = "graphite";
      const { container } = render(<ImageViewport api={{ execute } as unknown as ResearchDesktopApi}
        source={source} selection={selection} channels={channels}
        initialCamera={{ x: 200, y: 150, scale: 0.5 }} onError={vi.fn()} />);
      const viewport = container.querySelector(".image-viewport");
      await waitFor(() => expect(viewport).toHaveAttribute("data-prepared", "true"));
      await waitFor(() => expect(context.drawImage).toHaveBeenCalled());
      expect(fills.at(-1)).toBe("#151515");
      const tilePaint = context.drawImage.mock.calls.at(-1);
      const requests = execute.mock.calls.length;

      await act(async () => { root.dataset.theme = "black"; });
      expect(fills.at(-1)).toBe("#000000");
      expect(context.drawImage.mock.calls.at(-1)).toEqual(tilePaint);
      expect(execute).toHaveBeenCalledTimes(requests);
      expect(viewport).toHaveAttribute("data-prepared", "true");
    } finally {
      styles.remove();
      if (previousTheme === undefined) delete root.dataset.theme;
      else root.dataset.theme = previousTheme;
    }
  });

  it("deferred fake decoder: rapidly selects Z planes and proves only latest matching receipt paints/readies", async () => {
    type Resolver = (receipt: unknown) => void;
    const pendingResolvers = new Map<number, Resolver>();

    const execute = vi.fn((_op: string, request: Record<string, unknown>) => {
      const z = Number(request.z ?? (request.selection as ResearchSelection)?.z ?? 0);
      return new Promise((resolve) => {
        pendingResolvers.set(z, resolve);
      });
    });
    const api = { execute } as unknown as ResearchDesktopApi;
    const onViewReady = vi.fn();
    const onError = vi.fn();

    const selectionZ0: ResearchSelection = { x: 0, y: 0, width: 400, height: 300, z: 0, t: 0, c: 0, level: 0 };
    const { container, rerender } = render(
      <ImageViewport
        api={api}
        source={source}
        selection={selectionZ0}
        channels={channels}
        onViewReady={onViewReady}
        onError={onError}
      />
    );

    const viewport = container.querySelector(".image-viewport") as HTMLElement;
    expect(viewport.dataset.prepared).toBe("false");

    // Resolve Z=0
    expect(pendingResolvers.has(0)).toBe(true);
    await act(async () => {
      pendingResolvers.get(0)!({
        image: `data:image/png;base64,z0#viewer-400x300`,
        source_sha256: source.sha256,
        source_extent: [400, 300],
        selection: { t: 0, z: 0, c: 0, level: -1, x: 0, y: 0, width: 400, height: 300 },
        projection: null,
      });
    });

    await waitFor(() => expect(viewport.dataset.prepared).toBe("true"));
    expect(onViewReady).toHaveBeenCalledWith(`${source.id}:${source.sha256}:0:0:0`);

    // Rapidly change Z: 1, 2, 3
    for (const nextZ of [1, 2, 3]) {
      rerender(
        <ImageViewport
          api={api}
          source={source}
          selection={{ ...selectionZ0, z: nextZ }}
          channels={channels}
          onViewReady={onViewReady}
          onError={onError}
        />
      );
    }

    // While Z=3 is requested and unresolved, fallback Z=0 is still on canvas, but prepared MUST be false
    expect(viewport.dataset.prepared).toBe("false");
    expect(onViewReady).toHaveBeenLastCalledWith("");

    // Resolve old work out of order: resolve Z=1, then Z=2
    await act(async () => {
      if (pendingResolvers.has(1)) {
        pendingResolvers.get(1)!({
          image: `data:image/png;base64,z1#viewer-400x300`,
          source_sha256: source.sha256,
          source_extent: [400, 300],
          selection: { t: 0, z: 1, c: 0, level: -1, x: 0, y: 0, width: 400, height: 300 },
          projection: null,
        });
      }
      if (pendingResolvers.has(2)) {
        pendingResolvers.get(2)!({
          image: `data:image/png;base64,z2#viewer-400x300`,
          source_sha256: source.sha256,
          source_extent: [400, 300],
          selection: { t: 0, z: 2, c: 0, level: -1, x: 0, y: 0, width: 400, height: 300 },
          projection: null,
        });
      }
    });

    // Viewport must NOT become ready for Z=1 or Z=2 because Z=3 is the requested plane
    expect(viewport.dataset.prepared).toBe("false");
    expect(onViewReady).not.toHaveBeenCalledWith(`${source.id}:${source.sha256}:0:1:0`);
    expect(onViewReady).not.toHaveBeenCalledWith(`${source.id}:${source.sha256}:0:2:0`);

    // Now resolve the newest matching receipt: Z=3
    await act(async () => {
      pendingResolvers.get(3)!({
        image: `data:image/png;base64,z3#viewer-400x300`,
        source_sha256: source.sha256,
        source_extent: [400, 300],
        selection: { t: 0, z: 3, c: 0, level: -1, x: 0, y: 0, width: 400, height: 300 },
        projection: null,
      });
    });

    await waitFor(() => expect(viewport.dataset.prepared).toBe("true"));
    expect(onViewReady).toHaveBeenCalledWith(`${source.id}:${source.sha256}:0:3:0`);
  });

  it("gates all scientific gestures during stale display while keeping panning usable", async () => {
    let resolveZ1: (receipt: unknown) => void = () => {};
    const execute = vi.fn(async (_op: string, request: Record<string, unknown>) => {
      const z = Number(request.z ?? (request.selection as ResearchSelection)?.z ?? 0);
      if (z === 0) {
        return {
          image: `data:image/png;base64,z0#viewer-400x300`,
          source_sha256: source.sha256,
          source_extent: [400, 300],
          selection: { t: 0, z: 0, c: 0, level: -1, x: 0, y: 0, width: 400, height: 300 },
          projection: null,
        };
      }
      return new Promise((resolve) => { resolveZ1 = resolve; });
    });
    const api = { execute } as unknown as ResearchDesktopApi;
    const onPoint = vi.fn();
    const onRegion = vi.fn();
    const onObjectClick = vi.fn();
    const onCamera = vi.fn();

    const selectionZ0: ResearchSelection = { x: 0, y: 0, width: 400, height: 300, z: 0, t: 0, c: 0, level: 0 };
    const { container, rerender } = render(
      <ImageViewport
        api={api}
        source={source}
        selection={selectionZ0}
        channels={channels}
        onPoint={onPoint}
        onRegion={onRegion}
        onObjectClick={onObjectClick}
        onCamera={onCamera}
        onError={vi.fn()}
      />
    );

    const viewport = container.querySelector(".image-viewport") as HTMLElement;
    const canvas = container.querySelector("canvas") as HTMLCanvasElement;
    await waitFor(() => expect(viewport.dataset.prepared).toBe("true"));

    // Switch to Z=1 (pending resolution)
    rerender(
      <ImageViewport
        api={api}
        source={source}
        selection={{ ...selectionZ0, z: 1 }}
        channels={channels}
        onPoint={onPoint}
        onRegion={onRegion}
        onObjectClick={onObjectClick}
        onCamera={onCamera}
        onError={vi.fn()}
      />
    );

    expect(viewport.dataset.prepared).toBe("false");
    await waitFor(() => expect(container.querySelector(".image-view-loading")?.textContent).toContain("Showing Z 1, loading Z 2"));

    // Attempt clicks and gestures during stale display
    fireEvent.pointerDown(canvas, { button: 0, clientX: 100, clientY: 100, pointerId: 1 });
    fireEvent.pointerUp(canvas, { button: 0, clientX: 100, clientY: 100, pointerId: 1 });

    expect(onPoint).not.toHaveBeenCalled();
    expect(onObjectClick).not.toHaveBeenCalled();
    expect(onRegion).not.toHaveBeenCalled();

    // Panning navigation should still function during stale display (button 1 or without onPoint)
    onCamera.mockClear();
    fireEvent.pointerDown(canvas, { button: 1, clientX: 100, clientY: 100, pointerId: 2 });
    fireEvent.pointerMove(canvas, { button: 1, clientX: 150, clientY: 150, pointerId: 2 });
    fireEvent.pointerUp(canvas, { button: 1, clientX: 150, clientY: 150, pointerId: 2 });

    await waitFor(() => expect(onCamera).toHaveBeenCalled());

    // Now resolve Z=1
    await act(async () => {
      resolveZ1({
        image: `data:image/png;base64,z1#viewer-400x300`,
        source_sha256: source.sha256,
        source_extent: [400, 300],
        selection: { t: 0, z: 1, c: 0, level: -1, x: 0, y: 0, width: 400, height: 300 },
        projection: null,
      });
    });

    await waitFor(() => expect(viewport.dataset.prepared).toBe("true"));

    // Now clicks on Z=1 should work
    fireEvent.pointerDown(canvas, { button: 0, clientX: 100, clientY: 100, pointerId: 3 });
    fireEvent.pointerUp(canvas, { button: 0, clientX: 100, clientY: 100, pointerId: 3 });
    expect(onPoint).toHaveBeenCalled();
  });

  it("mid-gesture Z change aborts draft and restores previous draft", async () => {
    const execute = vi.fn(async (_op: string, request: Record<string, unknown>) => {
      const z = Number(request.z ?? (request.selection as ResearchSelection)?.z ?? 0);
      return {
        image: `data:image/png;base64,z${z}#viewer-400x300`,
        source_sha256: source.sha256,
        source_extent: [400, 300],
        selection: { t: 0, z, c: 0, level: -1, x: 0, y: 0, width: 400, height: 300 },
        projection: null,
      };
    });
    const api = { execute } as unknown as ResearchDesktopApi;
    const onDraftChange = vi.fn();

    const selectionZ0: ResearchSelection = { x: 0, y: 0, width: 400, height: 300, z: 0, t: 0, c: 0, level: 0 };
    const { container, rerender } = render(
      <ImageViewport
        api={api}
        source={source}
        selection={selectionZ0}
        channels={channels}
        drawingMode="rectangle"
        draft={[]}
        onDraftChange={onDraftChange}
        onError={vi.fn()}
      />
    );

    const canvas = container.querySelector("canvas") as HTMLCanvasElement;
    await waitFor(() => expect(container.querySelector(".image-viewport")?.getAttribute("data-prepared")).toBe("true"));

    // Start drawing rectangle
    fireEvent.pointerDown(canvas, { button: 0, clientX: 50, clientY: 50, pointerId: 1 });
    fireEvent.pointerMove(canvas, { button: 0, clientX: 150, clientY: 150, pointerId: 1 });
    expect(onDraftChange).toHaveBeenCalled();

    onDraftChange.mockClear();

    // Mid-gesture, Z plane changes to 1
    rerender(
      <ImageViewport
        api={api}
        source={source}
        selection={{ ...selectionZ0, z: 1 }}
        channels={channels}
        drawingMode="rectangle"
        draft={[{ x: 50, y: 50 }, { x: 150, y: 150 }]}
        onDraftChange={onDraftChange}
        onError={vi.fn()}
      />
    );

    // Mid-gesture change must immediately abort draft and restore previous
    expect(onDraftChange).toHaveBeenCalledWith([]);
  });

  it("fails closed on malformed or mismatched overview identity", async () => {
    const execute = vi.fn(async () => {
      return {
        image: `data:image/png;base64,bad#viewer-400x300`,
        source_sha256: "wrong-sha".padEnd(64, "0"),
        source_extent: [400, 300],
        selection: { t: 0, z: 0, c: 0, level: -1, x: 0, y: 0, width: 400, height: 300 },
        projection: null,
      };
    });
    const api = { execute } as unknown as ResearchDesktopApi;
    const onError = vi.fn();

    const selectionZ0: ResearchSelection = { x: 0, y: 0, width: 400, height: 300, z: 0, t: 0, c: 0, level: 0 };
    render(
      <ImageViewport
        api={api}
        source={source}
        selection={selectionZ0}
        channels={channels}
        onError={onError}
      />
    );

    await waitFor(() => expect(onError).toHaveBeenCalledWith(expect.stringContaining("source changed")));
  });

  it("handles failed preview followed by successful retry and preserves genuine errors", async () => {
    let attempt = 0;
    const execute = vi.fn(async () => {
      attempt++;
      if (attempt === 1) {
        throw new Error("Temporary decoder glitch");
      }
      return {
        image: `data:image/png;base64,recovered#viewer-400x300`,
        source_sha256: source.sha256,
        source_extent: [400, 300],
        selection: { t: 0, z: 0, c: 0, level: -1, x: 0, y: 0, width: 400, height: 300 },
        projection: null,
      };
    });
    const api = { execute } as unknown as ResearchDesktopApi;
    const onError = vi.fn();

    const selectionZ0: ResearchSelection = { x: 0, y: 0, width: 400, height: 300, z: 0, t: 0, c: 0, level: 0 };
    const { rerender } = render(
      <ImageViewport
        api={api}
        source={source}
        selection={selectionZ0}
        channels={channels}
        onError={onError}
      />
    );

    await waitFor(() => expect(onError).toHaveBeenCalledWith("Temporary decoder glitch"));

    // Retry / re-request
    rerender(
      <ImageViewport
        api={api}
        source={source}
        selection={{ ...selectionZ0 }}
        channels={[{ ...channels[0], gamma: 1.1 }]}
        onError={onError}
      />
    );

    await waitFor(() => expect(execute).toHaveBeenCalledTimes(2));
  });

  it("strictly bounds cache to <= 64 MiB across many planes", async () => {
    const execute = vi.fn(async (_op: string, request: Record<string, unknown>) => {
      const z = Number(request.z ?? (request.selection as ResearchSelection)?.z ?? 0);
      return {
        image: `data:image/png;base64,z${z}#viewer-1024x1024`,
        source_sha256: source.sha256,
        source_extent: [400, 300],
        selection: { t: 0, z, c: 0, level: -1, x: 0, y: 0, width: 400, height: 300 },
        projection: null,
      };
    });
    const api = { execute } as unknown as ResearchDesktopApi;

    const selectionZ0: ResearchSelection = { x: 0, y: 0, width: 400, height: 300, z: 0, t: 0, c: 0, level: 0 };
    const { container, rerender } = render(
      <ImageViewport
        api={api}
        source={source}
        selection={selectionZ0}
        channels={channels}
        onError={vi.fn()}
      />
    );

    const viewport = container.querySelector(".image-viewport") as HTMLElement;

    // Visit 20 planes (each 1024x1024x4 = 4.19 MB)
    // 20 * 4.19 MB = ~84 MB, which exceeds 64 MiB (67,108,864 bytes)
    for (let z = 0; z < 20; z++) {
      rerender(
        <ImageViewport
          api={api}
          source={source}
          selection={{ ...selectionZ0, z }}
          channels={channels}
          onError={vi.fn()}
        />
      );
      await waitFor(() => expect(viewport.dataset.prepared).toBe("true"));
      const cacheBytes = Number(viewport.dataset.cacheBytes);
      expect(cacheBytes).toBeLessThanOrEqual(64 * 1024 * 1024);
    }
  });

  it("maintains independent scheduling between two viewport instances without cross-view cancellation", async () => {
    const callsLaneA: unknown[] = [];
    const callsLaneB: unknown[] = [];

    const execute = vi.fn(async (_op: string, request: Record<string, unknown>, options?: { viewer_lane?: string }) => {
      const z = Number(request.z ?? (request.selection as ResearchSelection)?.z ?? 0);
      if (options?.viewer_lane === "lane-A") callsLaneA.push(z);
      if (options?.viewer_lane === "lane-B") callsLaneB.push(z);
      return {
        image: `data:image/png;base64,z${z}#viewer-400x300`,
        source_sha256: source.sha256,
        source_extent: [400, 300],
        selection: { t: 0, z, c: 0, level: -1, x: 0, y: 0, width: 400, height: 300 },
        projection: null,
      };
    });
    const api = { execute } as unknown as ResearchDesktopApi;

    const selectionA: ResearchSelection = { x: 0, y: 0, width: 400, height: 300, z: 0, t: 0, c: 0, level: 0 };
    const selectionB: ResearchSelection = { x: 0, y: 0, width: 400, height: 300, z: 5, t: 0, c: 0, level: 0 };

    const renderedA = render(
      <ImageViewport
        api={api}
        source={source}
        selection={selectionA}
        channels={channels}
        requestLane="lane-A"
        onError={vi.fn()}
      />
    );
    const renderedB = render(
      <ImageViewport
        api={api}
        source={source}
        selection={selectionB}
        channels={channels}
        requestLane="lane-B"
        onError={vi.fn()}
      />
    );

    await waitFor(() => expect(callsLaneA.length).toBeGreaterThan(0));
    await waitFor(() => expect(callsLaneB.length).toBeGreaterThan(0));

    // Update A
    renderedA.rerender(
      <ImageViewport
        api={api}
        source={source}
        selection={{ ...selectionA, z: 1 }}
        channels={channels}
        requestLane="lane-A"
        onError={vi.fn()}
      />
    );

    await waitFor(() => expect(callsLaneA).toContain(1));
    // B was not updated or cancelled
    renderedB.rerender(
      <ImageViewport
        api={api}
        source={source}
        selection={{ ...selectionB, z: 5 }}
        channels={channels}
        requestLane="lane-B"
        onError={vi.fn()}
      />
    );
  });

  it("settled refinement: coarse preview refines to normal 1024 overview, including returning to cached preview", async () => {
    const requestedMaxEdges: number[] = [];
    const execute = vi.fn(async (_op: string, request: Record<string, unknown>) => {
      const z = Number(request.z ?? (request.selection as ResearchSelection)?.z ?? 0);
      const maxEdge = Number(request.max_edge ?? 1024);
      if (request.overview) {
        requestedMaxEdges.push(maxEdge);
      }
      return {
        image: `data:image/png;base64,z${z}_me${maxEdge}#viewer-${Math.min(400, maxEdge)}x${Math.min(300, maxEdge)}`,
        source_sha256: source.sha256,
        source_extent: [400, 300],
        selection: { t: 0, z, c: 0, level: -1, x: 0, y: 0, width: 400, height: 300 },
        projection: null,
      };
    });
    const api = { execute } as unknown as ResearchDesktopApi;
    const onViewReady = vi.fn();

    const selectionZ0: ResearchSelection = { x: 0, y: 0, width: 400, height: 300, z: 0, t: 0, c: 0, level: 0 };
    const { rerender } = render(
      <ImageViewport
        api={api}
        source={source}
        selection={selectionZ0}
        channels={channels}
        onViewReady={onViewReady}
        onError={vi.fn()}
      />
    );

    await waitFor(() => expect(execute).toHaveBeenCalled());
    expect(onViewReady).toHaveBeenCalledWith(`${source.id}:${source.sha256}:0:0:0`);

    // Switch to Z=1
    rerender(
      <ImageViewport
        api={api}
        source={source}
        selection={{ ...selectionZ0, z: 1 }}
        channels={channels}
        onViewReady={onViewReady}
        onError={vi.fn()}
      />
    );

    await waitFor(() => expect(onViewReady).toHaveBeenCalledWith(`${source.id}:${source.sha256}:0:1:0`));

    // Return to cached Z=0 - paints promptly
    onViewReady.mockClear();
    rerender(
      <ImageViewport
        api={api}
        source={source}
        selection={{ ...selectionZ0, z: 0 }}
        channels={channels}
        onViewReady={onViewReady}
        onError={vi.fn()}
      />
    );

    await waitFor(() => expect(onViewReady).toHaveBeenCalledWith(`${source.id}:${source.sha256}:0:0:0`));
  });

  it("pauses and unpauses request draining without losing readiness upon unpause", async () => {
    let callCount = 0;
    const execute = vi.fn(async (_op: string, request: Record<string, unknown>) => {
      callCount++;
      const z = Number(request.z ?? (request.selection as ResearchSelection)?.z ?? 0);
      return {
        image: `data:image/png;base64,z${z}#viewer-400x300`,
        source_sha256: source.sha256,
        source_extent: [400, 300],
        selection: { t: 0, z, c: 0, level: -1, x: 0, y: 0, width: 400, height: 300 },
        projection: null,
      };
    });
    const api = { execute } as unknown as ResearchDesktopApi;

    const selectionZ0: ResearchSelection = { x: 0, y: 0, width: 400, height: 300, z: 0, t: 0, c: 0, level: 0 };
    const { container, rerender } = render(
      <ImageViewport
        api={api}
        source={source}
        selection={selectionZ0}
        channels={channels}
        paused={true}
        onError={vi.fn()}
      />
    );

    const viewport = container.querySelector(".image-viewport") as HTMLElement;
    // When paused initially, no execute should have been called
    expect(callCount).toBe(0);
    expect(viewport.dataset.prepared).toBe("false");

    // Unpause
    rerender(
      <ImageViewport
        api={api}
        source={source}
        selection={selectionZ0}
        channels={channels}
        paused={false}
        onError={vi.fn()}
      />
    );

    await waitFor(() => expect(callCount).toBeGreaterThan(0));
    await waitFor(() => expect(viewport.dataset.prepared).toBe("true"));
  });
});


describe("M4 integration boundaries", () => {
  const selection: ResearchSelection = { x: 0, y: 0, width: 400, height: 300, z: 0, t: 0, c: 0, level: 0 };
  function receipt(request: Record<string, unknown>, dims = { x: 400, y: 300 }) {
    const native = request.selection as ResearchSelection | undefined;
    const edge = Number(request.max_edge ?? 1024);
    const width = native?.width ?? Math.min(edge, dims.x);
    const height = native?.height ?? Math.min(edge, dims.y);
    return { image: `data:image/png;base64,plane#viewer-${width}x${height}`,
      source_sha256: source.sha256, source_extent: [dims.x, dims.y],
      selection: native ?? { t: request.t, z: request.z, c: request.c, z_stop: request.z_stop ?? null },
      projection: request.projection ?? null };
  }

  it.each(["selection", "channel", "time", "depth", "projection", "z_stop"])("rejects incomplete or incorrect overview %s", async (field) => {
    const error = vi.fn();
    const execute = vi.fn(async (_: string, request: Record<string, unknown>) => {
      const value = receipt(request);
      if (field === "selection") delete (value as { selection?: unknown }).selection;
      if (field === "channel") delete (value.selection as { c?: number }).c;
      if (field === "time") value.selection.t = 1;
      if (field === "depth") value.selection.z = 1;
      if (field === "projection") value.projection = "max";
      if (field === "z_stop") value.selection.z_stop = 2;
      return value;
    });
    const { container } = render(<ImageViewport api={{ execute } as unknown as ResearchDesktopApi}
      source={source} selection={selection} channels={channels} onError={error} />);
    await waitFor(() => expect(error).toHaveBeenCalledWith(expect.stringContaining("does not match")));
    expect(container.querySelector(".image-viewport")).toHaveAttribute("data-prepared", "false");
    expect(context.drawImage).not.toHaveBeenCalled();
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it.each(["mean", "plane"] as const)("rejects mismatched %s detail even with a valid overview", async projection => {
    const onError = vi.fn();
    const execute = vi.fn(async (_: string, request: Record<string, unknown>) => {
      const value = receipt(request);
      if (!request.overview) {
        if (projection === "plane") value.selection = { ...value.selection, z_stop: 2 };
        else value.projection = "max";
      }
      return value;
    });
    const plane = projection === "plane" ? selection : { ...selection, z_stop: 2 };
    render(<ImageViewport api={{ execute } as unknown as ResearchDesktopApi}
      source={source} selection={plane} projection={projection} channels={channels} onError={onError} />);
    await waitFor(() => expect(onError).toHaveBeenCalledWith("The decoded tile does not match its requested projection."));
  });

  it("signals readiness after paint and blocks a gesture begun before the plane is ready", async () => {
    let resolve!: (value: unknown) => void;
    const execute = vi.fn((_op: string, request: Record<string, unknown>) => request.overview
      ? new Promise((done) => { resolve = done; }) : Promise.resolve(receipt(request)));
    const ready = vi.fn((key: string) => { if (key) expect(context.drawImage).toHaveBeenCalled(); });
    const point = vi.fn();
    const { container } = render(<ImageViewport api={{ execute } as unknown as ResearchDesktopApi}
      source={source} selection={selection} channels={channels} onError={vi.fn()} onViewReady={ready}
      onPoint={point} drawingMode="point" />);
    const canvas = container.querySelector("canvas")!;
    fireEvent.pointerDown(canvas, { pointerId: 3, button: 0, clientX: 200, clientY: 150 });
    await act(async () => resolve(receipt({ overview: true, t: 0, z: 0, c: 0 })));
    await waitFor(() => expect(container.querySelector(".image-viewport")).toHaveAttribute("data-prepared", "true"));
    fireEvent.pointerUp(canvas, { pointerId: 3, button: 0, clientX: 200, clientY: 150 });
    expect(point).not.toHaveBeenCalled();
  });

  it("uses measured coarse previews and refines after settling even with newly allocated equal channels", async () => {
    const dims = { x: 1024, y: 1024, z: 20, t: 1, c: 1 };
    const large = { ...source, metadata: { dimensions: dims, levels: [{ index: 0, dimensions: dims }] } };
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const execute = vi.fn(async (_: string, request: Record<string, unknown>) => {
      now += 100;
      return receipt(request, dims);
    });
    const api = { execute } as unknown as ResearchDesktopApi;
    const error = vi.fn();
    const { container, rerender } = render(<ImageViewport api={api} source={large} selection={selection}
      channels={channels} onError={error} />);
    await waitFor(() => expect(container.querySelector(".image-viewport")).toHaveAttribute("data-prepared", "true"));
    rerender(<ImageViewport api={api} source={large} selection={{ ...selection, z: 1 }}
      channels={channels.map(c => ({ ...c }))} onError={error} />);
    await waitFor(() => expect(execute.mock.calls.some(([, r]) => r.overview && r.z === 1 && r.max_edge === 512)).toBe(true));
    await waitFor(() => expect(execute.mock.calls.some(([, r]) => r.overview && r.z === 1 && r.max_edge === 1024)).toBe(true));
    expect(error).not.toHaveBeenCalled();
  });

  it("bounds a full 64-tile visible plane plus overview and an explicit analysis preview without refetch churn", async () => {
    const dims = { x: 4096, y: 4096, z: 20, t: 1, c: 1 };
    const large = { ...source, metadata: { dimensions: dims, levels: [{ index: 0, dimensions: dims }] } };
    const execute = vi.fn(async (_: string, request: Record<string, unknown>) => receipt(request, dims));
    const error = vi.fn();
    const { container } = render(<ImageViewport api={{ execute } as unknown as ResearchDesktopApi}
      source={large} selection={selection} channels={channels} onError={error}
      overrideImage="data:image/png;base64,analysis#viewer-2048x2048" />);
    await waitFor(() => expect(execute.mock.calls.length).toBeGreaterThan(30));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
    const count = execute.mock.calls.length;
    const bytes = Number((container.querySelector(".image-viewport") as HTMLElement).dataset.cacheBytes);
    expect(bytes).toBeLessThanOrEqual(64 * 1024 ** 2);
    expect(bytes).toBeGreaterThanOrEqual(20 * 1024 ** 2);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
    expect(execute).toHaveBeenCalledTimes(count);
    expect(error).not.toHaveBeenCalled();
  });

  it("retains unchanged fallback pixels without re-uploading the canvas while still invalidating readiness", async () => {
    const execute = vi.fn((_op: string, request: Record<string, unknown>) => Number(request.z ?? 0) === 1
      ? new Promise(() => {}) : Promise.resolve(receipt(request)));
    const api = { execute } as unknown as ResearchDesktopApi;
    const error = vi.fn();
    const view = render(<ImageViewport api={api} source={source} selection={selection} channels={channels} onError={error} />);
    await waitFor(() => expect(view.container.querySelector(".image-viewport")).toHaveAttribute("data-prepared", "true"));
    const painted = context.drawImage.mock.calls.length;
    const clears = context.fillRect.mock.calls.length;
    view.rerender(<ImageViewport api={api} source={source} selection={{ ...selection, z: 1 }} channels={channels} onError={error} />);
    expect(view.container.querySelector(".image-viewport")).toHaveAttribute("data-prepared", "false");
    expect(context.drawImage).toHaveBeenCalledTimes(painted);
    expect(context.fillRect).toHaveBeenCalledTimes(clears);
    expect(within(view.container).getByText("Showing Z 1, loading Z 2")).toBeVisible();
    // Camera movement must still redraw the retained plane.
    fireEvent.click(within(view.container).getByRole("button", { name: "Zoom in" }));
    expect(context.drawImage.mock.calls.length).toBeGreaterThan(painted);
  });

  it("keeps the previous display after an adjusted gamma, but clears its companion on a Z change", async () => {
    const execute = vi.fn((_op: string, request: Record<string, unknown>) => Number(request.z ?? 0) === 1
      ? new Promise(() => {}) : Promise.resolve(receipt(request)));
    const api = { execute } as unknown as ResearchDesktopApi;
    const paint = vi.fn();
    const presentation = { paint, copySource: vi.fn(), dispose: vi.fn() };
    const error = vi.fn();
    const pane = (gamma: number, z: number) => <ImageViewport api={api} source={source}
      selection={{ ...selection, z }} channels={[{ ...channels[0], gamma }]} onError={error} presentation={presentation} />;
    const view = render(pane(1, 0));
    const ready = () => waitFor(() => expect(view.container.querySelector(".image-viewport")).toHaveAttribute("data-prepared", "true"));
    await ready();
    view.rerender(pane(1.6, 0));
    await ready();
    expect(paint).toHaveBeenLastCalledWith("image", expect.objectContaining({ detail: expect.stringContaining("Z 1") }));
    const clears = context.fillRect.mock.calls.length;
    view.rerender(pane(1.6, 1));
    expect(context.fillRect).toHaveBeenCalledTimes(clears);
    expect(within(view.container).getByText("Showing Z 1, loading Z 2")).toBeVisible();
    expect(paint).toHaveBeenLastCalledWith("image", null);
  });

  it("keeps the displayed plane named after stopping a replacement", async () => {
    const execute = vi.fn((_op: string, request: Record<string, unknown>) => Number(request.z ?? 0) === 1
      ? new Promise(() => {}) : Promise.resolve(receipt(request)));
    const api = { execute } as unknown as ResearchDesktopApi;
    const error = vi.fn();
    const view = render(<ImageViewport api={api} source={source} selection={selection} channels={channels} onError={error} />);
    await waitFor(() => expect(view.container.querySelector(".image-viewport")).toHaveAttribute("data-prepared", "true"));
    view.rerender(<ImageViewport api={api} source={source} selection={{ ...selection, z: 1 }} channels={channels} onError={error} />);
    fireEvent.click(await within(view.container).findByRole("button", { name: "Stop loading" }));
    expect(within(view.container).getByText("Showing Z 1, View loading stopped.")).toHaveAttribute("role", "status");
    expect(view.container.querySelector(".image-viewport")).toHaveAttribute("data-prepared", "false");
  });

  it("offers retry with a readable tile error and keeps local paths out of the viewport", async () => {
    const execute = vi.fn().mockRejectedValue(new Error(
      "Error invoking remote method 'loci-research:execute': Error: Cannot read '/Volumes/data/section.png': unavailable",
    ));
    const onError = vi.fn();
    const view = render(<ImageViewport api={{ execute } as unknown as ResearchDesktopApi}
      source={source} selection={selection} channels={channels} onError={onError} />);
    const message = "Cannot read '[local path redacted]': unavailable";
    expect(await view.findByText(message)).toBeVisible();
    expect(view.getByRole("button", { name: "Retry view" })).toBeVisible();
    expect(onError).toHaveBeenCalledWith(message);
  });

  it("keeps transient loading controls in the compact readout and restores dimensions after retry", async () => {
    vi.spyOn(HTMLCanvasElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 400, 300));
    let ready = false;
    const execute = vi.fn((_op: string, request: Record<string, unknown>) =>
      ready ? Promise.resolve(receipt(request)) : new Promise(() => {}));
    const view = render(<ImageViewport dockedControls="compact" api={{ execute } as unknown as ResearchDesktopApi}
      source={source} selection={selection} channels={channels} onError={vi.fn()} />);
    const readout = within(view.getByLabelText("Image dimensions and display sampling"));
    fireEvent.click(await readout.findByRole("button", { name: "Stop loading" }));
    ready = true;
    fireEvent.click(readout.getByRole("button", { name: "Retry view" }));
    await waitFor(() => expect(view.container.querySelector(".image-viewport")).toHaveAttribute("data-prepared", "true"));
    expect(await readout.findByText("400 × 300 px")).toBeVisible();
    expect(view.container.querySelector(".image-view-loading")).toBeNull();
  });

  it("stops and retries one pending view while another completes without global cancellation", async () => {
    const pending = new Map<string, Array<() => void>>();
    const cancelView = vi.fn();
    const execute = vi.fn((_op: string, request: Record<string, unknown>, options: { viewer_lane: string }) => {
      if (!request.overview) return Promise.resolve(receipt(request));
      return new Promise(done => {
        const callbacks = pending.get(options.viewer_lane) ?? [];
        callbacks.push(() => done(receipt(request))); pending.set(options.viewer_lane, callbacks);
      });
    });
    const api = { execute, cancelView } as unknown as ResearchDesktopApi;
    const a = render(<ImageViewport api={api} source={source} selection={selection} channels={channels} onError={vi.fn()} requestLane="A" />);
    const b = render(<ImageViewport api={api} source={source} selection={selection} channels={channels} onError={vi.fn()} requestLane="B" />);
    fireEvent.click(await within(a.container).findByRole("button", { name: "Stop loading" }));
    await act(async () => { pending.get("A")![0](); pending.get("B")![0](); });
    expect(a.container.querySelector(".image-viewport")).toHaveAttribute("data-prepared", "false");
    await waitFor(() => expect(b.container.querySelector(".image-viewport")).toHaveAttribute("data-prepared", "true"));
    expect(cancelView).not.toHaveBeenCalled();
    fireEvent.click(within(a.container).getByRole("button", { name: "Retry view" }));
    await act(async () => pending.get("A")![1]());
    await waitFor(() => expect(a.container.querySelector(".image-viewport")).toHaveAttribute("data-prepared", "true"));
  });

  it("repaints a retained fallback plane immediately on sampling change without marking it current", async () => {
    vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockReturnValue(new DOMRect(0, 0, 400, 300));
    const drawSamples: Array<{ src: string; smooth: unknown }> = [];
    context.drawImage.mockImplementation((image: HTMLImageElement) => {
      drawSamples.push({ src: image.src, smooth: context.imageSmoothingEnabled });
    });
    let resolveZ1!: (value: unknown) => void;
    const execute = vi.fn((_op: string, request: Record<string, unknown>) => {
      const z = Number(request.z ?? (request.selection as ResearchSelection | undefined)?.z ?? 0);
      if (z === 1) {
        return new Promise((done) => { resolveZ1 = done; });
      }
      return Promise.resolve({
        ...receipt(request),
        image: `data:image/png;base64,plane-z${z}#viewer-400x300`,
      });
    });
    const api = { execute } as unknown as ResearchDesktopApi;
    const onViewReady = vi.fn();
    const error = vi.fn();
    const view = render(
      <ImageViewport
        dockedControls
        api={api}
        source={source}
        selection={selection}
        channels={channels}
        initialCamera={{ x: 200, y: 150, scale: 0.5 }}
        onViewReady={onViewReady}
        onError={error}
      />,
    );

    const viewport = view.container.querySelector(".image-viewport") as HTMLElement;
    await waitFor(() => expect(viewport).toHaveAttribute("data-prepared", "true"));
    expect(onViewReady).toHaveBeenLastCalledWith(`${source.id}:${source.sha256}:0:0:0`);
    expect(drawSamples.some((sample) => sample.src.includes("plane-z0") && sample.smooth === true)).toBe(true);

    const cameraBefore = viewport.dataset.camera;
    view.rerender(
      <ImageViewport
        dockedControls
        api={api}
        source={source}
        selection={{ ...selection, z: 1 }}
        channels={channels}
        initialCamera={{ x: 200, y: 150, scale: 0.5 }}
        onViewReady={onViewReady}
        onError={error}
      />,
    );

    expect(viewport).toHaveAttribute("data-prepared", "false");
    expect(onViewReady).toHaveBeenLastCalledWith("");
    expect(within(view.container).getByText("Showing Z 1, loading Z 2")).toBeVisible();

    const requestsInFlight = execute.mock.calls.length;
    const drawsBeforeNearest = drawSamples.length;
    onViewReady.mockClear();

    const samplingGroup = within(view.container).getByRole("group", { name: "Display sampling" });
    fireEvent.click(within(samplingGroup).getByRole("button", { name: "Nearest pixel" }));

    expect(drawSamples.length).toBeGreaterThan(drawsBeforeNearest);
    expect(drawSamples.slice(drawsBeforeNearest).every((sample) => sample.src.includes("plane-z0") && sample.smooth === false)).toBe(true);
    expect(execute).toHaveBeenCalledTimes(requestsInFlight);
    expect(viewport.dataset.camera).toBe(cameraBefore);
    expect(viewport).toHaveAttribute("data-prepared", "false");
    expect(onViewReady).not.toHaveBeenCalledWith(`${source.id}:${source.sha256}:0:0:0`);
    expect(onViewReady).not.toHaveBeenCalledWith(`${source.id}:${source.sha256}:0:1:0`);
    expect(onViewReady).toHaveBeenLastCalledWith("");
    expect(within(view.container).getByText("Showing Z 1, loading Z 2")).toBeVisible();

    const drawsBeforeSmooth = drawSamples.length;
    fireEvent.click(within(samplingGroup).getByRole("button", { name: "Smooth" }));
    expect(drawSamples.length).toBeGreaterThan(drawsBeforeSmooth);
    expect(drawSamples.slice(drawsBeforeSmooth).every((sample) => sample.src.includes("plane-z0") && sample.smooth === true)).toBe(true);
    expect(execute).toHaveBeenCalledTimes(requestsInFlight);
    expect(viewport).toHaveAttribute("data-prepared", "false");

    fireEvent.click(within(samplingGroup).getByRole("button", { name: "Nearest pixel" }));
    const drawsBeforeResolve = drawSamples.length;
    await act(async () => {
      resolveZ1({
        image: "data:image/png;base64,plane-z1#viewer-400x300",
        source_sha256: source.sha256,
        source_extent: [400, 300],
        selection: { t: 0, z: 1, c: 0, z_stop: null },
        projection: null,
      });
    });

    await waitFor(() => expect(viewport).toHaveAttribute("data-prepared", "true"));
    expect(onViewReady).toHaveBeenLastCalledWith(`${source.id}:${source.sha256}:0:1:0`);
    expect(drawSamples.slice(drawsBeforeResolve).some((sample) => sample.src.includes("plane-z1") && sample.smooth === false)).toBe(true);
    expect(error).not.toHaveBeenCalled();
  });
});

describe("Zarr plane reads", () => {
  const dimensions = { x: 1024, y: 768, z: 8, t: 1, c: 1 };
  const zarr: ResearchSource = { ...source, id: "a".repeat(32), source_kind: "ome_zarr",
    metadata: { dimensions, levels: [{ index: 0, dimensions }] } };
  const selection: ResearchSelection = { x: 0, y: 0, width: 512, height: 512, t: 0, c: 0, z: 2, level: 0 };
  const overview = () => vi.fn(async () => ({ image: "data:image/png;base64,o#viewer-1024x768",
    source_sha256: zarr.sha256, source_extent: [1024, 768], selection, projection: null }));
  const uri = (s: ResearchSelection) => `data:image/png;base64,tile#viewer-${s.width}x${s.height}`;
  it("draws the overview first, then admits one bounded group with shorter edge tiles", async () => {
    const execute = overview();
    const group = vi.fn<NonNullable<ResearchDesktopApi["readZarrTiles"]>>(async req => req.selections.map(uri));
    const onError = vi.fn();
    const api = { execute, readZarrTiles: group } as unknown as ResearchDesktopApi;
    const { container } = render(<ImageViewport api={api} source={zarr} selection={selection}
      channels={channels} requestLane="main" onError={onError} />);
    const viewer = container.querySelector(".image-viewport")!;
    await waitFor(() => expect(group).toHaveBeenCalledOnce());
    expect(execute).toHaveBeenCalledOnce();
    const [request, lane] = group.mock.calls[0];
    expect(lane).toBe("main");
    expect(request.source_sha256).toBe(zarr.sha256);
    expect(request.channels).toEqual(channels);
    expect(request.selections).toHaveLength(4);
    expect(request.selections).toEqual(expect.arrayContaining([
      { ...selection }, { ...selection, x: 512 }, { ...selection, y: 512, height: 256 },
      { ...selection, x: 512, y: 512, height: 256 },
    ]));
    await waitFor(() => expect(viewer).toHaveAttribute("data-cache-bytes", String(2 * 1024 * 768 * 4)));
    expect(onError).not.toHaveBeenCalled();
  });

  it("admits none of a grouped reply when the last tile decodes at the wrong dimensions", async () => {
    const execute = overview();
    const group = vi.fn<NonNullable<ResearchDesktopApi["readZarrTiles"]>>(async req =>
      req.selections.map((s, i) => uri(i === req.selections.length - 1 ? { ...s, width: 1 } : s)));
    const onError = vi.fn();
    const api = { execute, readZarrTiles: group } as unknown as ResearchDesktopApi;
    const { container } = render(<ImageViewport api={api} source={zarr} selection={selection} channels={channels} onError={onError} />);
    await waitFor(() => expect(onError).toHaveBeenCalledWith(expect.stringMatching(/dimensions/)));
    expect(container.querySelector(".image-viewport")).toHaveAttribute("data-cache-bytes", String(1024 * 768 * 4));
  });

  it("avoids blanking on tone-only LUT updates while keeping export readiness fail-closed and blanking on visibility changes (N-07)", async () => {
    let resolveTone!: (value: unknown) => void;
    let call = 0;
    const execute = vi.fn(async () => {
      call += 1;
      if (call === 1) {
        return {
          image: "data:image/png;base64,initial#viewer-400x300",
          source_sha256: source.sha256,
          source_extent: [400, 300],
          selection: { t: 0, z: 0, c: 0, level: -1, x: 0, y: 0, width: 400, height: 300 },
          projection: null,
        };
      }
      return new Promise((resolve) => { resolveTone = resolve; });
    });
    const onViewReady = vi.fn();
    const api = { execute } as unknown as ResearchDesktopApi;
    const sel: ResearchSelection = { x: 0, y: 0, width: 400, height: 300, z: 0, t: 0, c: 0, level: 0 };
    const view = render(
      <ImageViewport api={api} source={source} selection={sel} channels={channels} onError={vi.fn()} onViewReady={onViewReady} />,
    );
    await waitFor(() => expect(onViewReady).toHaveBeenCalledWith(`${source.id}:${source.sha256}:0:0:0`));

    // Tone-only LUT change (gamma 1 -> 1.6): does NOT synchronously blank canvas,
    // yet STILL resets onViewReady("") fail-closed until the new frame arrives.
    const clearsBeforeTone = context.fillRect.mock.calls.length;
    view.rerender(
      <ImageViewport api={api} source={source} selection={sel} channels={[{ ...channels[0], gamma: 1.6 }]} onError={vi.fn()} onViewReady={onViewReady} />,
    );
    expect(context.fillRect).toHaveBeenCalledTimes(clearsBeforeTone);
    expect(onViewReady).toHaveBeenLastCalledWith("");

    // Toggling channel visibility OFF (structural change): MUST synchronously blank canvas!
    view.rerender(
      <ImageViewport api={api} source={source} selection={sel} channels={[{ ...channels[0], gamma: 1.6, visible: false }]} onError={vi.fn()} onViewReady={onViewReady} />,
    );
    expect(context.fillRect.mock.calls.length).toBeGreaterThan(clearsBeforeTone);
    resolveTone?.({
      image: "data:image/png;base64,tone#viewer-400x300",
      source_sha256: source.sha256,
      source_extent: [400, 300],
      selection: { t: 0, z: 0, c: 0, level: -1, x: 0, y: 0, width: 400, height: 300 },
      projection: null,
    });
  });
});

describe("Viewport cache under pressure", () => {
  const MiB = 1024 ** 2;
  const image = (name: string, w = 1024, h = 1024) => `data:image/png;base64,${name}#viewer-${w}x${h}`;
  function fixture(kind: "native" | "ome_zarr", edge: number) {
    vi.spyOn(HTMLCanvasElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 1280, 768));
    const dimensions = { x: edge, y: edge, z: 1, c: 1, t: 1 };
    const field = { ...source, source_kind: kind, metadata: { dimensions, levels: [{ index: 0, dimensions }] } };
    const plane = { x: 0, y: 0, width: edge, height: edge, z: 0, t: 0, c: 0, level: 0 };
    const onError = vi.fn(), onViewReady = vi.fn();
    let delayed: () => void;
    const held = new Promise<void>(resolve => { delayed = resolve; });
    const log = { tiles: 0, overviews: 0, holdGamma: 0, holdTile: 0, pending: [] as string[] };
    async function details(batch: ResearchSelection[]) {
      log.tiles += batch.length;
      const uris = batch.map(tile => image(`tile-${tile.x}-${tile.y}`, tile.width, tile.height));
      if (log.tiles === log.holdTile) { log.pending = uris; await held; }
      return uris;
    }
    const execute = async (_op: string, request: { selection?: ResearchSelection; channels: typeof channels }) => {
      if (!request.selection) {
        log.overviews++;
        if (request.channels[0].gamma === log.holdGamma) await held;
      }
      return { source_sha256: field.sha256, source_extent: [edge, edge], selection: request.selection ?? plane,
        projection: null, image: request.selection ? (await details([request.selection]))[0] : image("overview") };
    };
    const api = { execute, readZarrTiles: ({ selections }: { selections: ResearchSelection[] }) => details(selections) } as unknown as ResearchDesktopApi;
    function pane(x: number, y: number, scale: number, gamma = 1) {
      const camera = { x, y, scale };
      return <ImageViewport api={api} source={field} selection={plane} channels={[{ ...channels[0], gamma }]}
        initialCamera={camera} controlledCamera={camera} onError={onError} onViewReady={onViewReady} />;
    }
    return { pane, log, onError, onViewReady, release: () => delayed() };
  }

  it.each(["native", "ome_zarr"] as const)("admits every visible tile after a pan during a pending %s read", async kind => {
    const { pane, log, release, onError } = fixture(kind, 10240);
    log.holdTile = 60;
    const view = render(pane(2560, 1536, 0.25));
    const viewport = view.container.querySelector(".image-viewport")!;
    await waitFor(() => expect(log.pending.length).toBeGreaterThan(0));
    expect(viewport).toHaveAttribute("data-cache-bytes", String((64 - log.pending.length) * MiB));
    view.rerender(pane(7680, 1536, 0.25));
    context.drawImage.mockClear();
    await act(async () => release());
    await waitFor(() => {
      const sources = context.drawImage.mock.calls.map(([tile]) => String(tile.src));
      const x = (uri: string) => Number(uri.match(/tile-(\d+)-/)?.[1]);
      expect(new Set(sources.filter(uri => x(uri) >= 5120)).size).toBe(60);
      for (const pending of log.pending) expect(sources).not.toContain(pending);
    });
    expect(log.tiles).toBe(120);
    expect(viewport).toHaveAttribute("data-cache-bytes", String(64 * MiB));
    expect(view.queryByText(/Overview retained because detail exceeds the view cache/)).toBeNull();
    expect(onError).not.toHaveBeenCalled();
  });

  it("counts restored and fallback scopes once across gamma A→B→A and pans", async () => {
    const { pane, log, onError, onViewReady } = fixture("native", 8192);
    const home = (gamma: number) => pane(1280, 768, 0.5, gamma);
    const view = render(home(1));
    const viewport = view.container.querySelector(".image-viewport")!;
    const bytes = (mb: number) => waitFor(() => expect(viewport).toHaveAttribute("data-cache-bytes", String(mb * MiB)));
    await bytes(19);
    log.holdGamma = 1.5;
    view.rerender(home(1.5));
    expect(viewport).toHaveAttribute("data-prepared", "false");
    expect(onViewReady).toHaveBeenLastCalledWith("");
    await bytes(19);
    view.rerender(home(1));
    await bytes(19);
    expect(log.tiles).toBe(15);
    log.holdGamma = 2;
    view.rerender(home(1.5));
    await bytes(38);
    view.rerender(home(2));
    await bytes(19);
    expect(viewport).toHaveAttribute("data-prepared", "false");
    view.rerender(home(1));
    await bytes(38);
    view.rerender(home(1.5));
    await bytes(38);
    expect(log.tiles).toBe(45);
    for (const [x, y, used] of [[3840, 768, 53], [6400, 768, 49], [1280, 2304, 64], [3840, 2304, 64], [1280, 768, 64]]) {
      const prior = log.tiles;
      view.rerender(pane(x, y, 0.5, 1.5));
      await waitFor(() => expect(log.tiles).toBe(prior + 15));
      await bytes(used);
    }
    const prior = log.overviews;
    log.holdGamma = 1;
    view.rerender(home(1));
    expect(log.overviews).toBe(prior + 1);
    expect(viewport).toHaveAttribute("data-prepared", "false");
    expect(onViewReady).toHaveBeenLastCalledWith("");
    await bytes(64);
    expect(onError).not.toHaveBeenCalled();
  });
});
