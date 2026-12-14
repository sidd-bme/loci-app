// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { layoutLineages, type LineageGraphInput, type LineageLayout } from "./layout";
import { LineageTree } from "./LineageTree";

interface CanvasCallLog {
  dashes: number[][];
  strokes: number;
  arcs: number;
  fills: number;
  lineTos: Array<[number, number]>;
  moveTos: Array<[number, number]>;
  nonFiniteArgs: number;
}

function createMockCanvasContext(): {
  ctx: CanvasRenderingContext2D;
  log: CanvasCallLog;
} {
  const log: CanvasCallLog = {
    dashes: [],
    strokes: 0,
    arcs: 0,
    fills: 0,
    lineTos: [],
    moveTos: [],
    nonFiniteArgs: 0,
  };

  let currentDash: number[] = [];

  const trackFinite = (...vals: number[]) => {
    for (let i = 0; i < vals.length; i++) {
      if (!Number.isFinite(vals[i])) log.nonFiniteArgs++;
    }
  };

  const ctx = {
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    globalAlpha: 1,
    lineCap: "butt",
    lineJoin: "miter",
    save: vi.fn(),
    restore: vi.fn(),
    setTransform: vi.fn((...args: number[]) => trackFinite(...args)),
    fillRect: vi.fn((x: number, y: number, w: number, h: number) => trackFinite(x, y, w, h)),
    strokeRect: vi.fn((x: number, y: number, w: number, h: number) => trackFinite(x, y, w, h)),
    clearRect: vi.fn((x: number, y: number, w: number, h: number) => trackFinite(x, y, w, h)),
    beginPath: vi.fn(),
    closePath: vi.fn(),
    moveTo: vi.fn((x: number, y: number) => {
      trackFinite(x, y);
      log.moveTos.push([x, y]);
    }),
    lineTo: vi.fn((x: number, y: number) => {
      trackFinite(x, y);
      log.lineTos.push([x, y]);
    }),
    arc: vi.fn((x: number, y: number, r: number, s: number, e: number) => {
      trackFinite(x, y, r, s, e);
      log.arcs++;
    }),
    setLineDash: vi.fn((segments: number[]) => {
      currentDash = [...segments];
    }),
    stroke: vi.fn(() => {
      log.strokes++;
      log.dashes.push([...currentDash]);
    }),
    fill: vi.fn(() => {
      log.fills++;
    }),
  } as unknown as CanvasRenderingContext2D;

  return { ctx, log };
}

class MockResizeObserver {
  static instances: MockResizeObserver[] = [];
  private callback: ResizeObserverCallback;
  private targets = new Set<Element>();

  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    MockResizeObserver.instances.push(this);
  }

  observe(target: Element) {
    this.targets.add(target);
  }

  unobserve(target: Element) {
    this.targets.delete(target);
  }

  disconnect() {
    this.targets.clear();
  }

  trigger(width: number, height: number) {
    const entries = [...this.targets].map((target) => ({
      target,
      contentRect: {
        width,
        height,
        x: 0,
        y: 0,
        top: 0,
        left: 0,
        right: width,
        bottom: height,
        toJSON: () => ({}),
      } as DOMRectReadOnly,
      borderBoxSize: [],
      contentBoxSize: [],
      devicePixelContentBoxSize: [],
    }));
    this.callback(entries, this as unknown as ResizeObserver);
  }
}

function mockStageRect(stage: HTMLElement, width: number, height: number) {
  vi.spyOn(stage, "getBoundingClientRect").mockReturnValue({
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    right: width,
    bottom: height,
    width,
    height,
    toJSON: () => ({}),
  });
}

function buildSampleGraph(): LineageLayout {
  // Family 0: node 0 (t=0) -> node 1 (t=10, division) -> [node 2 (t=20), node 3 (t=40, gap)]
  // Family 1: node 4 (t=10) -> node 5 (t=30, gap, missing prob)
  const graph: LineageGraphInput = {
    first: 10,
    interval_s: 10,
    nodes: [
      [10, 10, 10, 1], // 0: f0, 0s
      [11, 11, 10, 1], // 1: f1, 10s (division parent)
      [12, 12, 8, 1], // 2: f2, 20s (upper daughter)
      [14, 12, 14, 1], // 3: f4, 40s (lower daughter, gap frameDelta=3)
      [11, 50, 50, 2], // 4: f1, 10s (family 1 root)
      [13, 52, 51, 2], // 5: f3, 30s (family 1 child, gap frameDelta=2)
    ],
    edges: [
      [0, 1, 0.995, 0.998], // 0: normal
      [1, 2, 0.999, 0.999], // 1: division upper
      [1, 3, 0, 0], // 2: division lower, gap + exact zero prob
      [4, 5, null, null], // 3: family 1 gap + missing prob
    ],
  };
  return layoutLineages(graph);
}

// Compute expected full-viewport screen position matching LineageTree padding.
function expectedFullPos(
  layout: LineageLayout,
  seconds: number,
  lane: number,
  width: number,
  height: number,
): { x: number; y: number } {
  const b = layout.bounds!;
  const rawS = b.maxSeconds - b.minSeconds;
  const padS = rawS > 0 ? Math.max(rawS * 0.05, 1e-6) : 0.5;
  const minS = b.minSeconds - padS;
  const maxS = b.maxSeconds + padS;

  const rawL = b.maxLane - b.minLane;
  const padL = rawL > 0 ? Math.max(0.65, rawL * 0.07) : 0.8;
  const minL = b.minLane - padL;
  const maxL = b.maxLane + padL;

  const plotW = Math.max(1, width - 32);
  const plotH = Math.max(1, height - 28);
  return {
    x: 16 + ((seconds - minS) / (maxS - minS)) * plotW,
    y: 14 + ((lane - minL) / (maxL - minL)) * plotH,
  };
}

let activeCanvasLog: CanvasCallLog;

beforeEach(() => {
  MockResizeObserver.instances = [];
  vi.stubGlobal("ResizeObserver", MockResizeObserver);

  const mock = createMockCanvasContext();
  activeCanvasLog = mock.log;
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation((type: string) => {
    return type === "2d" ? mock.ctx : null;
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("LineageTree contract and pointer interaction", () => {
  it("selects 0-based node and edge indices on click, reflects acceptedEdges, and never mutates inputs", () => {
    const layout = buildSampleGraph();
    const accepted = new Set<number>([1]);
    const onSelectNode = vi.fn();
    const onSelectEdge = vi.fn();

    render(
      <LineageTree
        layout={layout}
        selectedNode={null}
        selectedEdge={null}
        onSelectNode={onSelectNode}
        onSelectEdge={onSelectEdge}
        acceptedEdges={accepted}
      />,
    );

    const stage = screen.getByRole("application");
    mockStageRect(stage, 800, 320);
    act(() => {
      MockResizeObserver.instances[0]?.trigger(800, 320);
    });

    // Click directly on node 1 (division parent).
    const n1 = layout.nodes[1];
    const p1 = expectedFullPos(layout, n1.seconds, n1.lane, 800, 320);
    fireEvent.pointerDown(stage, { button: 0, pointerId: 1, clientX: p1.x, clientY: p1.y });
    fireEvent.pointerUp(stage, { button: 0, pointerId: 1, clientX: p1.x, clientY: p1.y });
    expect(onSelectNode).toHaveBeenCalledTimes(1);
    expect(onSelectNode).toHaveBeenCalledWith(1);
    expect(onSelectEdge).not.toHaveBeenCalled();

    // Click midpoint of edge 1 (1 -> 2 horizontal leg, well away from endpoints).
    const n2 = layout.nodes[2];
    const p2 = expectedFullPos(layout, n2.seconds, n2.lane, 800, 320);
    const edgeMidX = (p1.x + p2.x) / 2;
    fireEvent.click(stage, { clientX: edgeMidX, clientY: p2.y });
    expect(onSelectEdge).toHaveBeenCalledTimes(1);
    expect(onSelectEdge).toHaveBeenCalledWith(1);

    // Accepted edges set must remain untouched.
    expect([...accepted]).toEqual([1]);
    expect(activeCanvasLog.nonFiniteArgs).toBe(0);
  });

  it("handles out-of-range stale selection indices safely without crashing", () => {
    const layout = buildSampleGraph();
    render(
      <LineageTree
        layout={layout}
        selectedNode={999}
        selectedEdge={-3}
        onSelectNode={vi.fn()}
        onSelectEdge={vi.fn()}
      />,
    );

    expect(screen.getByRole("status")).toHaveTextContent(/2 families · 6 nodes · 4 links/);
    expect(screen.getByRole("button", { name: "Fit family" })).toBeDisabled();
  });
});

describe("LineageTree keyboard navigation", () => {
  it("navigates parent, daughters, siblings, adjacent families, root, and edge toggle", () => {
    const layout = buildSampleGraph();
    const onSelectNode = vi.fn();
    const onSelectEdge = vi.fn();

    const { rerender } = render(
      <LineageTree
        layout={layout}
        selectedNode={null}
        selectedEdge={null}
        onSelectNode={onSelectNode}
        onSelectEdge={onSelectEdge}
      />,
    );

    const stage = screen.getByRole("application");

    // Nothing selected -> ArrowRight selects family 0 root (0).
    fireEvent.keyDown(stage, { key: "ArrowRight" });
    expect(onSelectNode).toHaveBeenLastCalledWith(0);

    // From node 0 (root): ArrowDown jumps to family 1 root (4).
    rerender(
      <LineageTree
        layout={layout}
        selectedNode={0}
        selectedEdge={null}
        onSelectNode={onSelectNode}
        onSelectEdge={onSelectEdge}
      />,
    );
    fireEvent.keyDown(stage, { key: "ArrowDown" });
    expect(onSelectNode).toHaveBeenLastCalledWith(4);

    // From node 1 (division parent): ArrowRight -> upper daughter (2), ArrowLeft -> parent (0).
    rerender(
      <LineageTree
        layout={layout}
        selectedNode={1}
        selectedEdge={null}
        onSelectNode={onSelectNode}
        onSelectEdge={onSelectEdge}
      />,
    );
    fireEvent.keyDown(stage, { key: "ArrowRight" });
    expect(onSelectNode).toHaveBeenLastCalledWith(2);
    fireEvent.keyDown(stage, { key: "ArrowLeft" });
    expect(onSelectNode).toHaveBeenLastCalledWith(0);

    // Between sister daughters: 2 --ArrowDown--> 3, 3 --ArrowUp--> 2, Home -> root 0, Enter -> parent edge 2.
    rerender(
      <LineageTree
        layout={layout}
        selectedNode={2}
        selectedEdge={null}
        onSelectNode={onSelectNode}
        onSelectEdge={onSelectEdge}
      />,
    );
    fireEvent.keyDown(stage, { key: "ArrowDown" });
    expect(onSelectNode).toHaveBeenLastCalledWith(3);

    rerender(
      <LineageTree
        layout={layout}
        selectedNode={3}
        selectedEdge={null}
        onSelectNode={onSelectNode}
        onSelectEdge={onSelectEdge}
      />,
    );
    fireEvent.keyDown(stage, { key: "ArrowUp" });
    expect(onSelectNode).toHaveBeenLastCalledWith(2);
    fireEvent.keyDown(stage, { key: "Home" });
    expect(onSelectNode).toHaveBeenLastCalledWith(0);
    fireEvent.keyDown(stage, { key: "Enter" });
    expect(onSelectEdge).toHaveBeenLastCalledWith(2);

    // On selected division edge 1 (1 -> 2): ArrowDown switches to sister edge 2, ArrowLeft -> 1, ArrowRight -> 2.
    rerender(
      <LineageTree
        layout={layout}
        selectedNode={null}
        selectedEdge={1}
        onSelectNode={onSelectNode}
        onSelectEdge={onSelectEdge}
      />,
    );
    fireEvent.keyDown(stage, { key: "ArrowDown" });
    expect(onSelectEdge).toHaveBeenLastCalledWith(2);
    fireEvent.keyDown(stage, { key: "ArrowLeft" });
    expect(onSelectNode).toHaveBeenLastCalledWith(1);
    fireEvent.keyDown(stage, { key: "ArrowRight" });
    expect(onSelectNode).toHaveBeenLastCalledWith(2);
  });
});

describe("LineageTree focus, external selection following, zoom/pan, and unequal SI ticks", () => {
  it("preserves unequal elapsed-time intervals in SI tick positions and hit mapping", () => {
    // Unequal elapsed times: 0s, 5s, 55s, 60s.
    const layout = layoutLineages(
      {
        first: 0,
        interval_s: 1,
        nodes: [
          [0, 1, 1, 0],
          [1, 2, 1, 0],
          [2, 3, 1, 0],
          [3, 4, 1, 0],
        ],
        edges: [
          [0, 1, 0.99, 0.99],
          [1, 2, 0.99, 0.99],
          [2, 3, 0.99, 0.99],
        ],
      },
      [0, 5, 55, 60],
    );
    const onSelectNode = vi.fn();
    const { container } = render(
      <LineageTree
        layout={layout}
        selectedNode={null}
        selectedEdge={null}
        onSelectNode={onSelectNode}
        onSelectEdge={vi.fn()}
      />,
    );

    const stage = screen.getByRole("application");
    mockStageRect(stage, 700, 260);
    act(() => {
      MockResizeObserver.instances[0]?.trigger(700, 260);
    });

    const tickEls = [...container.querySelectorAll<HTMLElement>(".lineage-tree-tick")];
    expect(tickEls.length).toBeGreaterThanOrEqual(3);
    const labels = tickEls.map((el) => el.textContent);
    expect(labels[0]).toBe("0 s");
    // Ensure ticks are strictly ordered left-to-right.
    const lefts = tickEls.map((el) => Number.parseFloat(el.style.left));
    for (let i = 1; i < lefts.length; i++) {
      expect(lefts[i]).toBeGreaterThan(lefts[i - 1]);
    }

    // Node 1 is at 5 s (close to 0 s), NOT at 20 s (uniform frame spacing).
    const pNode1 = expectedFullPos(layout, 5, 0, 700, 260);
    const pUniformFake = expectedFullPos(layout, 20, 0, 700, 260);
    expect(Math.abs(pUniformFake.x - pNode1.x)).toBeGreaterThan(30);

    fireEvent.click(stage, { clientX: pNode1.x, clientY: pNode1.y });
    expect(onSelectNode).toHaveBeenCalledWith(1);
  });

  it("fits current family, safely follows external off-screen selection, and supports wheel zoom and drag pan", () => {
    // 10 families spread across lanes 0..9 and times 0..1000s.
    const nodes: Array<[number, number, number, number]> = [];
    const edges: Array<[number, number, number, number]> = [];
    for (let f = 0; f < 10; f++) {
      const base = f * 2;
      nodes.push([f * 10, f * 5, f * 5, 0]);
      nodes.push([f * 10 + 2, f * 5 + 1, f * 5, 0]);
      edges.push([base, base + 1, 0.99, 0.99]);
    }
    const layout = layoutLineages({ first: 0, interval_s: 10, nodes, edges });
    const querySpy = vi.spyOn(layout, "queryVisible");

    const onSelectNode = vi.fn();
    const { rerender } = render(
      <LineageTree
        layout={layout}
        selectedNode={0}
        selectedEdge={null}
        onSelectNode={onSelectNode}
        onSelectEdge={vi.fn()}
      />,
    );

    const stage = screen.getByRole("application");
    mockStageRect(stage, 800, 320);
    act(() => {
      MockResizeObserver.instances[0]?.trigger(800, 320);
    });

    // Fit family 0 (seconds 0..20, lane 0).
    querySpy.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Fit family" }));
    const fittedWindow = querySpy.mock.calls.at(-1)?.[0];
    expect(fittedWindow).toBeDefined();
    expect(fittedWindow!.maxSeconds).toBeLessThan(100);
    expect(fittedWindow!.maxLane).toBeLessThan(3);

    // Externally select node 18 in distant family 9 (seconds 900, lane 9).
    querySpy.mockClear();
    rerender(
      <LineageTree
        layout={layout}
        selectedNode={18}
        selectedEdge={null}
        onSelectNode={onSelectNode}
        onSelectEdge={vi.fn()}
      />,
    );
    const followedWindow = querySpy.mock.calls.at(-1)?.[0];
    expect(followedWindow).toBeDefined();
    expect(followedWindow!.minSeconds).toBeLessThanOrEqual(layout.nodes[18].seconds);
    expect(followedWindow!.maxSeconds).toBeGreaterThanOrEqual(layout.nodes[18].seconds);
    expect(followedWindow!.minLane).toBeLessThanOrEqual(layout.nodes[18].lane);
    expect(followedWindow!.maxLane).toBeGreaterThanOrEqual(layout.nodes[18].lane);

    // Fit all, then wheel zoom in and verify span shrinks.
    fireEvent.click(screen.getByRole("button", { name: "Fit all" }));
    const fullWin = querySpy.mock.calls.at(-1)![0];
    const fullSpanS = fullWin.maxSeconds - fullWin.minSeconds;

    fireEvent.wheel(stage, { deltaY: -120, clientX: 400, clientY: 160 });
    const zoomedWin = querySpy.mock.calls.at(-1)![0];
    expect(zoomedWin.maxSeconds - zoomedWin.minSeconds).toBeLessThan(fullSpanS);

    // Drag pan shifts viewport horizontally without firing accidental node selection.
    const beforePanMinS = zoomedWin.minSeconds;
    onSelectNode.mockClear();
    fireEvent.pointerDown(stage, { button: 0, pointerId: 2, clientX: 300, clientY: 160 });
    fireEvent.pointerMove(stage, { button: 0, pointerId: 2, clientX: 420, clientY: 160 });
    fireEvent.pointerUp(stage, { button: 0, pointerId: 2, clientX: 420, clientY: 160 });
    const afterPanWin = querySpy.mock.calls.at(-1)![0];
    expect(afterPanWin.minSeconds).toBeLessThan(beforePanMinS);
    expect(onSelectNode).not.toHaveBeenCalled();
  });

  it("formats millisecond and multi-hour recordings with distinct elapsed-time ticks", () => {
    const narrow = layoutLineages(
      {
        first: 0,
        interval_s: 0.001,
        nodes: [
          [0, 0, 0, 0],
          [4, 1, 0, 0],
        ],
        edges: [[0, 1, 0.99, 0.99]],
      },
      [0, 0.001, 0.002, 0.003, 0.004],
    );
    const { container, rerender } = render(
      <LineageTree
        layout={narrow}
        selectedNode={null}
        selectedEdge={null}
        onSelectNode={vi.fn()}
        onSelectEdge={vi.fn()}
      />,
    );
    const narrowLabels = [...container.querySelectorAll(".lineage-tree-tick-label")].map(
      (n) => n.textContent,
    );
    expect(narrowLabels.some((l) => l?.endsWith(" ms"))).toBe(true);
    expect(new Set(narrowLabels).size).toBe(narrowLabels.length);

    const wide = layoutLineages({
      first: 0,
      interval_s: 720,
      nodes: [
        [0, 0, 0, 0],
        [50, 1, 0, 0],
      ],
      edges: [[0, 1, 0.99, 0.99]],
    });
    rerender(
      <LineageTree
        layout={wide}
        selectedNode={null}
        selectedEdge={null}
        onSelectNode={vi.fn()}
        onSelectEdge={vi.fn()}
      />,
    );
    const wideLabels = [...container.querySelectorAll(".lineage-tree-tick-label")].map(
      (n) => n.textContent,
    );
    expect(wideLabels.some((l) => l?.endsWith(" h"))).toBe(true);
    expect(new Set(wideLabels).size).toBe(wideLabels.length);
  });

  it("adapts canvas dimensions and fitted tick count across 500x230 to 1300x700 resizes and follows off-screen edges", () => {
    const nodes: Array<[number, number, number, number]> = [];
    const edges: Array<[number, number, number, number]> = [];
    for (let f = 0; f < 8; f++) {
      const base = f * 2;
      nodes.push([f * 10, f, 0, 0]);
      nodes.push([f * 10 + 5, f + 1, 0, 0]);
      edges.push([base, base + 1, 0.99, 0.99]);
    }
    const layout = layoutLineages({ first: 0, interval_s: 10, nodes, edges });
    const querySpy = vi.spyOn(layout, "queryVisible");

    const { container, rerender } = render(
      <LineageTree
        layout={layout}
        selectedNode={null}
        selectedEdge={0}
        onSelectNode={vi.fn()}
        onSelectEdge={vi.fn()}
      />,
    );

    const stage = screen.getByRole("application");
    const canvas = container.querySelector("canvas")!;

    mockStageRect(stage, 500, 230);
    act(() => {
      MockResizeObserver.instances[0]?.trigger(500, 230);
    });
    const narrowTickCount = container.querySelectorAll(".lineage-tree-tick").length;
    expect(canvas.width).toBe(500);
    expect(canvas.height).toBe(230);

    mockStageRect(stage, 1300, 700);
    act(() => {
      MockResizeObserver.instances[0]?.trigger(1300, 700);
    });
    const wideTickCount = container.querySelectorAll(".lineage-tree-tick").length;
    expect(canvas.width).toBe(1300);
    expect(canvas.height).toBe(700);
    expect(wideTickCount).toBeGreaterThanOrEqual(narrowTickCount);

    // Fit family 0, then externally select edge 7 in distant family 7 and verify viewport follows it.
    fireEvent.keyDown(stage, { key: "f" });
    querySpy.mockClear();
    rerender(
      <LineageTree
        layout={layout}
        selectedNode={null}
        selectedEdge={7}
        onSelectNode={vi.fn()}
        onSelectEdge={vi.fn()}
      />,
    );
    const followed = querySpy.mock.calls.at(-1)?.[0];
    expect(followed).toBeDefined();
    const e7 = layout.edges[7];
    expect(followed!.minSeconds).toBeLessThanOrEqual(layout.nodes[e7.from].seconds);
    expect(followed!.maxSeconds).toBeGreaterThanOrEqual(layout.nodes[e7.to].seconds);
    expect(followed!.minLane).toBeLessThanOrEqual(layout.nodes[e7.from].lane);
    expect(followed!.maxLane).toBeGreaterThanOrEqual(layout.nodes[e7.to].lane);

    // Selecting an already-visible node does not reset or jolt viewport.
    const beforeInView = querySpy.mock.calls.at(-1)![0];
    rerender(
      <LineageTree
        layout={layout}
        selectedNode={e7.from}
        selectedEdge={null}
        onSelectNode={vi.fn()}
        onSelectEdge={vi.fn()}
      />,
    );
    const afterInView = querySpy.mock.calls.at(-1)![0];
    expect(afterInView.minSeconds).toBeCloseTo(beforeInView.minSeconds, 6);
    expect(afterInView.maxSeconds).toBeCloseTo(beforeInView.maxSeconds, 6);
  });
});

describe("LineageTree missing vs zero probabilities, gaps, and ARIA", () => {
  it("strictly distinguishes exact 0 probability from null unavailable probability and marks gaps without interpolation", () => {
    const layout = layoutLineages({
      first: 0,
      interval_s: 10,
      nodes: [
        [0, 0, 0, 0], // 0
        [1, 1, 0, 0], // 1
        [2, 2, 0, 0], // 2
        [4, 3, 0, 0], // 3 (gap frameDelta=2)
        [5, 4, 0, 0], // 4
      ],
      edges: [
        [0, 1, 0, 0], // 0: exact zero finite
        [1, 2, null, null], // 1: missing
        [2, 3, 0, null], // 2: gap + zero link + missing marginal
        [3, 4, 0.995, 0.999], // 3: accepted normal
      ],
    });

    const accepted = new Set([3]);
    const { rerender } = render(
      <LineageTree
        layout={layout}
        selectedNode={null}
        selectedEdge={0}
        onSelectNode={vi.fn()}
        onSelectEdge={vi.fn()}
        acceptedEdges={accepted}
      />,
    );

    const status = screen.getByRole("status");
    expect(status).toHaveAttribute("aria-live", "polite");
    // Exact zero must be shown as "0", NEVER "unavailable".
    expect(status).toHaveTextContent(/Link 1 \(1 → 2\).*Probability below 0\.99.*link 0 · marginal 0/);
    expect(status).not.toHaveTextContent(/unavailable/);

    // Verify distinct stroke dash patterns were used for uncertain [5, 3], missing [2, 3.5], and gap [7, 5].
    expect(activeCanvasLog.dashes).toContainEqual([5, 3]);
    expect(activeCanvasLog.dashes).toContainEqual([2, 3.5]);
    expect(activeCanvasLog.dashes).toContainEqual([7, 5]);

    // Missing probabilities must be shown as "unavailable", NEVER "0".
    rerender(
      <LineageTree
        layout={layout}
        selectedNode={null}
        selectedEdge={1}
        onSelectNode={vi.fn()}
        onSelectEdge={vi.fn()}
        acceptedEdges={accepted}
      />,
    );
    expect(status).toHaveTextContent(/Link 2 \(2 → 3\).*Missing probability.*link unavailable · marginal unavailable/);

    // Gap edge with mixed zero + missing reports gap missing-frame count and preserves exact 0 vs unavailable.
    rerender(
      <LineageTree
        layout={layout}
        selectedNode={null}
        selectedEdge={2}
        onSelectNode={vi.fn()}
        onSelectEdge={vi.fn()}
        acceptedEdges={accepted}
      />,
    );
    expect(status).toHaveTextContent(/Gap \(1 missing frame\).*link 0 · marginal unavailable/);

    // Accepted normal link reports Accepted status.
    rerender(
      <LineageTree
        layout={layout}
        selectedNode={null}
        selectedEdge={3}
        onSelectNode={vi.fn()}
        onSelectEdge={vi.fn()}
        acceptedEdges={accepted}
      />,
    );
    expect(status).toHaveTextContent(/Accepted.*link 0\.995 · marginal 0\.999/);
  });

  it("exposes accessible region, toolbar, live status, instructions, and honors reduced-motion context", () => {
    document.documentElement.setAttribute("data-reduced-motion", "true");
    const layout = buildSampleGraph();
    render(
      <LineageTree
        layout={layout}
        selectedNode={1}
        selectedEdge={null}
        onSelectNode={vi.fn()}
        onSelectEdge={vi.fn()}
      />,
    );

    expect(screen.getByRole("region", { name: "Lineage family tree" })).toBeInTheDocument();
    expect(screen.getByRole("toolbar", { name: "Lineage tree view controls" })).toBeInTheDocument();
    const stage = screen.getByRole("application", { name: /node 2 selected/i });
    expect(stage).toHaveAttribute("aria-roledescription", "lineage tree");
    expect(stage).toHaveAttribute("tabindex", "0");
    expect(stage).toHaveAccessibleDescription(/Left arrow for parent.*Node 2 \(Division parent\)/);

    document.documentElement.removeAttribute("data-reduced-motion");
  });
});

describe("LineageTree empty, singleton, stress 50k, and graph revisions", () => {
  it("handles empty layout and all zero-time singleton cleanly without NaN coordinates", () => {
    const empty = layoutLineages({ first: 0, interval_s: 10, nodes: [], edges: [] });
    const onSelectNode = vi.fn();
    const { container, rerender } = render(
      <LineageTree
        layout={empty}
        selectedNode={null}
        selectedEdge={null}
        onSelectNode={onSelectNode}
        onSelectEdge={vi.fn()}
      />,
    );

    expect(screen.getByRole("status")).toHaveTextContent("No lineage tracks in this view.");
    expect(screen.getByRole("button", { name: "Zoom in" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Fit all" })).toBeDisabled();
    fireEvent.keyDown(screen.getByRole("application"), { key: "ArrowRight" });
    expect(onSelectNode).not.toHaveBeenCalled();

    // Switch to all zero-time singleton at t=0.
    const singleton = layoutLineages({
      first: 5,
      interval_s: 60,
      nodes: [[5, 42.5, 18.25, 3.5]],
      edges: [],
    });
    rerender(
      <LineageTree
        layout={singleton}
        selectedNode={0}
        selectedEdge={null}
        onSelectNode={onSelectNode}
        onSelectEdge={vi.fn()}
      />,
    );

    const tickLabels = [...container.querySelectorAll(".lineage-tree-tick-label")].map(
      (n) => n.textContent,
    );
    expect(tickLabels).toEqual(["0 s"]);
    expect(screen.getByRole("status")).toHaveTextContent(/Node 1 \(Isolate\).*t 0 s/);
    expect(activeCanvasLog.nonFiniteArgs).toBe(0);

    // Click center of singleton stage selects node 0.
    const stage = screen.getByRole("application");
    mockStageRect(stage, 500, 230);
    act(() => {
      MockResizeObserver.instances[0]?.trigger(500, 230);
    });
    const center = expectedFullPos(singleton, 0, 0, 500, 230);
    fireEvent.click(stage, { clientX: center.x, clientY: center.y });
    expect(onSelectNode).toHaveBeenCalledWith(0);
  });

  it("bounds DOM and canvas draw work on a 50,000-node graph using queryVisible and handles revision swaps", () => {
    // 500 families x 100 time steps = 50,000 nodes, 49,500 edges.
    const families = 500;
    const steps = 100;
    const nodes: Array<[number, number, number, number]> = new Array(families * steps);
    const edges: Array<[number, number, number, number]> = [];
    for (let f = 0; f < families; f++) {
      for (let t = 0; t < steps; t++) {
        const idx = f * steps + t;
        nodes[idx] = [t, f, t, 0];
        if (t > 0) {
          edges.push([idx - 1, idx, 0.995, 0.995]);
        }
      }
    }
    const largeLayout = layoutLineages({ first: 0, interval_s: 60, nodes, edges });
    const querySpy = vi.spyOn(largeLayout, "queryVisible");

    const { container, rerender } = render(
      <LineageTree
        layout={largeLayout}
        selectedNode={0}
        selectedEdge={null}
        onSelectNode={vi.fn()}
        onSelectEdge={vi.fn()}
      />,
    );

    // Strictly O(1) DOM elements (no per-node or per-edge DOM sprawl).
    expect(container.querySelectorAll("*").length).toBeLessThan(80);
    expect(querySpy).toHaveBeenCalled();
    // Bounded canvas geometry work well below 50k edges + 50k nodes.
    expect(activeCanvasLog.strokes).toBeLessThan(15_000);
    expect(activeCanvasLog.nonFiniteArgs).toBe(0);
    expect(screen.getByRole("status")).toHaveTextContent(/Overview sampling active/);

    // Fit family 0 zooms into just 100 nodes and exits downsampling.
    fireEvent.click(screen.getByRole("button", { name: "Fit family" }));
    expect(screen.getByRole("status")).not.toHaveTextContent(/Overview sampling active/);

    // Swap to a completely different graph revision and verify clean reset.
    const smallRevision = buildSampleGraph();
    rerender(
      <LineageTree
        layout={smallRevision}
        selectedNode={null}
        selectedEdge={null}
        onSelectNode={vi.fn()}
        onSelectEdge={vi.fn()}
      />,
    );
    expect(screen.getByRole("status")).toHaveTextContent(/2 families · 6 nodes · 4 links/);
    expect(activeCanvasLog.nonFiniteArgs).toBe(0);
  });

  it("handles a 50,000-node deep single-family chain without stack overflow or unbounded work", () => {
    const count = 50_000;
    const nodes: Array<[number, number, number, number]> = new Array(count);
    const edges: Array<[number, number, number, number]> = new Array(count - 1);
    for (let i = 0; i < count; i++) {
      nodes[i] = [i, i * 0.1, 0, 0];
      if (i > 0) {
        edges[i - 1] = [i - 1, i, 0.995, 0.995];
      }
    }
    const deepLayout = layoutLineages({ first: 0, interval_s: 1, nodes, edges });
    const onSelectNode = vi.fn();

    render(
      <LineageTree
        layout={deepLayout}
        selectedNode={49_999}
        selectedEdge={null}
        onSelectNode={onSelectNode}
        onSelectEdge={vi.fn()}
      />,
    );

    expect(activeCanvasLog.nonFiniteArgs).toBe(0);
    expect(activeCanvasLog.strokes).toBeLessThan(15_000);
    const stage = screen.getByRole("application");
    fireEvent.keyDown(stage, { key: "ArrowLeft" });
    expect(onSelectNode).toHaveBeenCalledWith(49_998);
    fireEvent.keyDown(stage, { key: "Home" });
    expect(onSelectNode).toHaveBeenCalledWith(0);
  });
});
