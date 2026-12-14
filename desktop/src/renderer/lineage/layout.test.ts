import { describe, expect, it } from "vitest";
import {
  MAX_LINEAGE_EDGES,
  MAX_LINEAGE_NODES,
  layoutLineages,
  type LineageGraphInput,
  type LineageLayout,
  type LineageVisibleWindow,
  type OrganoidEdge,
  type OrganoidNode,
} from "./layout";

/** Deterministic PRNG (Mulberry32) for reproducible randomized parity and stress tests. */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffleWithRng<T>(items: readonly T[], rng: () => number): T[] {
  const out = items.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = out[i];
    out[i] = out[j];
    out[j] = tmp;
  }
  return out;
}

/** Independent brute-force linear oracle for `queryVisible`. */
function bruteForceVisible(
  layout: LineageLayout,
  window: LineageVisibleWindow,
): { nodeIndices: number[]; edgeIndices: number[] } {
  const nodeIndices: number[] = [];
  for (const node of layout.nodes) {
    if (
      node.seconds >= window.minSeconds &&
      node.seconds <= window.maxSeconds &&
      node.lane >= window.minLane &&
      node.lane <= window.maxLane
    ) {
      nodeIndices.push(node.index);
    }
  }
  const edgeIndices: number[] = [];
  for (const edge of layout.edges) {
    const from = layout.nodes[edge.from];
    const to = layout.nodes[edge.to];
    const minL = Math.min(from.lane, to.lane);
    const maxL = Math.max(from.lane, to.lane);
    if (
      from.seconds <= window.maxSeconds &&
      to.seconds >= window.minSeconds &&
      minL <= window.maxLane &&
      maxL >= window.minLane
    ) {
      edgeIndices.push(edge.index);
    }
  }
  return { nodeIndices, edgeIndices };
}

/**
 * Independent recursive reference oracle for small/medium graphs to verify
 * layoutLineages against a completely separate implementation.
 */
function referenceRecursiveLayout(
  graph: LineageGraphInput,
  elapsedSeconds?: readonly number[],
) {
  const n = graph.nodes.length;
  const frames = graph.nodes.map((node) => node[0] - graph.first);
  const seconds = frames.map((frame) =>
    elapsedSeconds !== undefined
      ? elapsedSeconds[frame] === 0
        ? 0
        : elapsedSeconds[frame]
      : frame === 0
        ? 0
        : frame * graph.interval_s,
  );
  const parent = new Array<number | null>(n).fill(null);
  const children: number[][] = Array.from({ length: n }, () => []);
  for (const [from, to] of graph.edges) {
    parent[to] = from;
    children[from].push(to);
  }
  const cmpNode = (a: number, b: number): number => {
    if (frames[a] !== frames[b]) return frames[a] - frames[b];
    if (graph.nodes[a][1] !== graph.nodes[b][1]) return graph.nodes[a][1] - graph.nodes[b][1];
    if (graph.nodes[a][2] !== graph.nodes[b][2]) return graph.nodes[a][2] - graph.nodes[b][2];
    if (graph.nodes[a][3] !== graph.nodes[b][3]) return graph.nodes[a][3] - graph.nodes[b][3];
    return a - b;
  };
  for (let i = 0; i < n; i++) {
    children[i].sort(cmpNode);
  }

  const rootOf = new Array<number>(n).fill(-1);
  const generation = new Array<number>(n).fill(0);
  const summarize = (
    u: number,
    root: number,
    gen: number,
  ): { nodes: number; leaves: number; divs: number; maxFrame: number; maxGen: number } => {
    rootOf[u] = root;
    generation[u] = gen;
    const ch = children[u];
    if (ch.length === 0) {
      return { nodes: 1, leaves: 1, divs: 0, maxFrame: frames[u], maxGen: gen };
    }
    if (ch.length === 1) {
      const sub = summarize(ch[0], root, gen);
      return {
        nodes: 1 + sub.nodes,
        leaves: sub.leaves,
        divs: sub.divs,
        maxFrame: Math.max(frames[u], sub.maxFrame),
        maxGen: Math.max(gen, sub.maxGen),
      };
    }
    const left = summarize(ch[0], root, gen + 1);
    const right = summarize(ch[1], root, gen + 1);
    return {
      nodes: 1 + left.nodes + right.nodes,
      leaves: left.leaves + right.leaves,
      divs: 1 + left.divs + right.divs,
      maxFrame: Math.max(frames[u], left.maxFrame, right.maxFrame),
      maxGen: Math.max(gen, left.maxGen, right.maxGen),
    };
  };

  const roots: Array<{
    rootIndex: number;
    minFrame: number;
    leafCount: number;
    nodeCount: number;
    maxFrame: number;
    divisionCount: number;
    maxGeneration: number;
  }> = [];
  for (let i = 0; i < n; i++) {
    if (parent[i] === null) {
      const s = summarize(i, i, 0);
      roots.push({
        rootIndex: i,
        minFrame: frames[i],
        leafCount: s.leaves,
        nodeCount: s.nodes,
        maxFrame: s.maxFrame,
        divisionCount: s.divs,
        maxGeneration: s.maxGen,
      });
    }
  }
  roots.sort((a, b) => {
    if (a.minFrame !== b.minFrame) return a.minFrame - b.minFrame;
    if (a.leafCount !== b.leafCount) return b.leafCount - a.leafCount;
    if (a.nodeCount !== b.nodeCount) return b.nodeCount - a.nodeCount;
    if (a.maxFrame !== b.maxFrame) return b.maxFrame - a.maxFrame;
    return cmpNode(a.rootIndex, b.rootIndex);
  });

  const lane = new Array<number>(n).fill(0);
  const familyOf = new Array<number>(n).fill(0);
  let nextLane = 0;
  const assignLane = (u: number, famIdx: number): number => {
    familyOf[u] = famIdx;
    const ch = children[u];
    if (ch.length === 0) {
      const l = nextLane++;
      lane[u] = l;
      return l;
    }
    if (ch.length === 1) {
      const l = assignLane(ch[0], famIdx);
      lane[u] = l;
      return l;
    }
    const l0 = assignLane(ch[0], famIdx);
    const l1 = assignLane(ch[1], famIdx);
    const mid = (l0 + l1) / 2;
    lane[u] = mid;
    return mid;
  };
  const familyRanges = roots.map((r, famIdx) => {
    const minLane = nextLane;
    const rootLane = assignLane(r.rootIndex, famIdx);
    const maxLane = nextLane - 1;
    return { ...r, familyIndex: famIdx, minLane, maxLane, rootLane };
  });

  return { frames, seconds, parent, children, rootOf, generation, lane, familyOf, familyRanges };
}

/** Generate a deterministic random valid directed binary forest. */
function makeRandomForest(
  seed: number,
  targetNodes: number,
  options: {
    first?: number;
    maxGap?: number;
    divisionProb?: number;
    isolateProb?: number;
    startRootCount?: number;
  } = {},
): { nodes: OrganoidNode[]; edges: OrganoidEdge[]; maxFrame: number } {
  const rng = mulberry32(seed);
  const first = options.first ?? 0;
  const maxGap = options.maxGap ?? 3;
  const divisionProb = options.divisionProb ?? 0.25;
  const isolateProb = options.isolateProb ?? 0.08;
  const startRootCount = options.startRootCount ?? 4;

  const nodes: OrganoidNode[] = [];
  const edges: OrganoidEdge[] = [];
  const activeTips: Array<{ index: number; frame: number }> = [];
  let maxFrame = 0;

  const addNode = (frame: number): number => {
    if (frame > maxFrame) maxFrame = frame;
    const idx = nodes.length;
    const x = Math.round((rng() * 500 + idx * 0.001) * 1000) / 1000;
    const y = Math.round(rng() * 500 * 1000) / 1000;
    const z = Math.round(rng() * 40 * 1000) / 1000;
    nodes.push([first + frame, x, y, z]);
    return idx;
  };

  const randomProb = (): number | null => {
    const r = rng();
    if (r < 0.15) return null;
    if (r < 0.25) return 0;
    if (r < 0.35) return 1;
    return Math.round(rng() * 10000) / 10000;
  };

  for (let i = 0; i < Math.min(startRootCount, targetNodes); i++) {
    const frame = i < 2 ? 0 : Math.floor(rng() * 5);
    const id = addNode(frame);
    activeTips.push({ index: id, frame });
  }

  while (nodes.length < targetNodes) {
    if (activeTips.length === 0 || rng() < isolateProb) {
      const frame = Math.floor(rng() * (maxFrame + 4));
      const id = addNode(frame);
      if (rng() > 0.5) {
        activeTips.push({ index: id, frame });
      }
      continue;
    }

    const pick = Math.floor(rng() * activeTips.length);
    const tip = activeTips[pick];
    // Swap-remove tip.
    activeTips[pick] = activeTips[activeTips.length - 1];
    activeTips.pop();

    const remaining = targetNodes - nodes.length;
    const doDivide = remaining >= 2 && rng() < divisionProb;
    if (doDivide) {
      const f0 = tip.frame + 1 + Math.floor(rng() * maxGap);
      const f1 = tip.frame + 1 + Math.floor(rng() * maxGap);
      const c0 = addNode(f0);
      const c1 = addNode(f1);
      edges.push([tip.index, c0, randomProb(), randomProb()]);
      edges.push([tip.index, c1, randomProb(), randomProb()]);
      activeTips.push({ index: c0, frame: f0 });
      activeTips.push({ index: c1, frame: f1 });
    } else {
      const nextFrame = tip.frame + 1 + Math.floor(rng() * maxGap);
      const c = addNode(nextFrame);
      edges.push([tip.index, c, randomProb(), randomProb()]);
      if (rng() > 0.1) {
        activeTips.push({ index: c, frame: nextFrame });
      }
    }
  }

  return { nodes, edges, maxFrame };
}

describe("layoutLineages", () => {
  describe("empty graphs, isolates, and basic preservation", () => {
    it("handles an empty graph cleanly with null bounds and empty visible query", () => {
      const layout = layoutLineages({
        first: 5,
        interval_s: 60,
        nodes: [],
        edges: [],
      });
      expect(layout.first).toBe(5);
      expect(layout.timeSource).toBe("uniform-interval");
      expect(layout.nodes).toEqual([]);
      expect(layout.edges).toEqual([]);
      expect(layout.families).toEqual([]);
      expect(layout.divisions).toEqual([]);
      expect(layout.bounds).toBeNull();
      expect(
        layout.queryVisible({ minSeconds: 0, maxSeconds: 100, minLane: 0, maxLane: 10 }),
      ).toEqual({ nodeIndices: [], edgeIndices: [] });
    });

    it("handles roots and isolates with upstream offset, unequal elapsedSeconds, gaps, fractional positions, and zero/null probabilities", () => {
      const nodes: OrganoidNode[] = [
        [17, 10.25, 20.5, 3.125], // frame 0 -> 0s (root of unary chain with gap)
        [20, 11.75, 21.125, 3.875], // frame 3 -> 42.5s (gap of 3 frames)
        [18, 4.5, 9.25, 1.5], // frame 1 -> 5.25s (isolate)
        [17, 1.5, 2.25, 0.75], // frame 0 -> 0s (isolate at frame 0)
      ];
      const edges: OrganoidEdge[] = [
        [0, 1, 0, null], // zero link probability and null marginal probability
      ];
      const elapsedSeconds = [0, 5.25, 19.75, 42.5, 100];

      // Even when interval_s is 0 (non-uniform source), explicit elapsedSeconds succeeds.
      const layout = layoutLineages(
        { first: 17, interval_s: 0, nodes, edges },
        elapsedSeconds,
      );

      expect(layout.timeSource).toBe("explicit-elapsed-seconds");
      expect(layout.first).toBe(17);
      expect(layout.nodes).toHaveLength(4);
      expect(layout.edges).toHaveLength(1);
      expect(layout.divisions).toEqual([]);

      // Node order is strictly preserved (original indices 0, 1, 2, 3).
      expect(layout.nodes.map((n) => n.index)).toEqual([0, 1, 2, 3]);
      expect(layout.nodes[0]).toMatchObject({
        index: 0,
        upstreamTime: 17,
        frame: 0,
        seconds: 0,
        position: [10.25, 20.5, 3.125],
        parentIndex: null,
        parentEdgeIndex: null,
        children: [1],
        childEdgeIndices: [0],
        rootIndex: 0,
        generation: 0,
      });
      expect(layout.nodes[1]).toMatchObject({
        index: 1,
        upstreamTime: 20,
        frame: 3,
        seconds: 42.5,
        position: [11.75, 21.125, 3.875],
        parentIndex: 0,
        parentEdgeIndex: 0,
        children: [],
        childEdgeIndices: [],
        rootIndex: 0,
        generation: 0, // unary gap does not increment generation
      });
      // Unary chain stays on one lane.
      expect(layout.nodes[0].lane).toBe(layout.nodes[1].lane);

      // Edge preserves exact 0 vs null probabilities and true gap metadata.
      expect(layout.edges[0]).toEqual({
        index: 0,
        from: 0,
        to: 1,
        linkProbability: 0,
        marginalProbability: null,
        familyIndex: 0,
        rootIndex: 0,
        isDivision: false,
        frameDelta: 3,
        isGap: true,
        durationSeconds: 42.5,
      });
      expect(Object.is(layout.edges[0].linkProbability, 0)).toBe(true);
      expect(layout.edges[0].marginalProbability).toBeNull();

      // Family ordering: frame 0 with 2 nodes (root 0) -> frame 0 isolate (root 3) -> frame 1 isolate (root 2).
      expect(layout.families.map((f) => f.rootIndex)).toEqual([0, 3, 2]);
      expect(layout.families[0]).toMatchObject({
        familyIndex: 0,
        rootIndex: 0,
        nodeCount: 2,
        edgeCount: 1,
        leafCount: 1,
        divisionCount: 0,
        isIsolate: false,
        minLane: 0,
        maxLane: 0,
        rootLane: 0,
        minFrame: 0,
        maxFrame: 3,
        minSeconds: 0,
        maxSeconds: 42.5,
      });
      expect(layout.families[1]).toMatchObject({
        familyIndex: 1,
        rootIndex: 3,
        isIsolate: true,
        minLane: 1,
        maxLane: 1,
        rootLane: 1,
      });
      expect(layout.families[2]).toMatchObject({
        familyIndex: 2,
        rootIndex: 2,
        isIsolate: true,
        minLane: 2,
        maxLane: 2,
        rootLane: 2,
      });

      expect(layout.bounds).toEqual({
        minUpstreamTime: 17,
        maxUpstreamTime: 20,
        minFrame: 0,
        maxFrame: 3,
        minSeconds: 0,
        maxSeconds: 42.5,
        minLane: 0,
        maxLane: 2,
        maxGeneration: 0,
        totalLeaves: 3,
      });
    });

    it("supports negative upstream first offset and computes uniform elapsed seconds from interval_s", () => {
      const layout = layoutLineages({
        first: -10,
        interval_s: 7.5,
        nodes: [
          [-10, 0, 0, 0],
          [-8, 1, 0, 0],
          [-7, 2, 0, 0],
        ],
        edges: [
          [0, 1, null, 0],
          [1, 2, 1, 0.5],
        ],
      });
      expect(layout.nodes.map((n) => n.frame)).toEqual([0, 2, 3]);
      expect(layout.nodes.map((n) => n.seconds)).toEqual([0, 15, 22.5]);
      expect(layout.edges[0].linkProbability).toBeNull();
      expect(layout.edges[0].marginalProbability).toBe(0);
      expect(layout.edges[0].frameDelta).toBe(2);
      expect(layout.edges[0].isGap).toBe(true);
      expect(layout.edges[1].frameDelta).toBe(1);
      expect(layout.edges[1].isGap).toBe(false);
    });

    it("does not mutate frozen input graphs, tuples, or elapsedSeconds", () => {
      const nodes: OrganoidNode[] = [
        Object.freeze([10, 5.5, 6.5, 1.25]) as OrganoidNode,
        Object.freeze([11, 8.5, 6.5, 1.25]) as OrganoidNode,
        Object.freeze([11, 2.5, 6.5, 1.25]) as OrganoidNode,
      ];
      const edges: OrganoidEdge[] = [
        Object.freeze([0, 1, 0.9, 0.8]) as OrganoidEdge,
        Object.freeze([0, 2, 0.95, 0.85]) as OrganoidEdge,
      ];
      const graph = Object.freeze({
        first: 10,
        interval_s: 30,
        nodes: Object.freeze(nodes) as OrganoidNode[],
        edges: Object.freeze(edges) as OrganoidEdge[],
      });
      const elapsedSeconds = Object.freeze([0, 45]);

      const layout = layoutLineages(graph, elapsedSeconds);
      // Node 2 has smaller x (2.5 < 8.5), so children order is [2, 1].
      expect(layout.nodes[0].children).toEqual([2, 1]);
      expect(layout.nodes[0].lane).toBe(0.5);
    });
  });

  describe("layout geometry, generation semantics, and deterministic tie-breaking", () => {
    it("keeps unary chains on one lane, centers parents between children, increments generation only on division, and separates disconnected families", () => {
      // Family A (root 0, starts frame 0, 3 leaves, 2 divisions):
      // 0 -> 1 (unary, gen 0) -> divides into 2 (gen 1) and 3 (gen 1)
      // 2 -> 4 (unary, gen 1)
      // 3 -> divides into 5 (gen 2) and 6 (gen 2)
      //
      // Family B (root 7, starts frame 5 — disjoint in time from Family A's root, still separate lane):
      // 7 -> 8 (unary, gen 0)
      const nodes: OrganoidNode[] = [
        [0, 5, 5, 0], // 0: root A
        [1, 5, 5, 0], // 1: unary child of 0, divides into 2 & 3
        [2, 2, 5, 0], // 2: upper daughter (x=2 < x=8)
        [2, 8, 5, 0], // 3: lower daughter, divides into 5 & 6
        [4, 2, 5, 0], // 4: unary continuation of 2 across a gap (frame 2 -> 4)
        [3, 7, 1, 0], // 5: upper granddaughter (x=7)
        [3, 9, 1, 0], // 6: lower granddaughter (x=9)
        [5, 1, 1, 0], // 7: root B (starts after Family A finishes!)
        [6, 1, 1, 0], // 8: unary child of 7
      ];
      const edges: OrganoidEdge[] = [
        [0, 1, 0.99, 0.99],
        [1, 3, 0.9, 0.85], // intentionally reversed order vs canonical sibling order
        [1, 2, 0.95, 0.92],
        [2, 4, 0.8, 0.75],
        [3, 6, 0.91, 0.88],
        [3, 5, 0.93, 0.9],
        [7, 8, 1, 1],
      ];

      const layout = layoutLineages({ first: 0, interval_s: 10, nodes, edges });

      // Generations:
      expect(layout.nodes.map((n) => n.generation)).toEqual([0, 0, 1, 1, 1, 2, 2, 0, 0]);

      // Canonical children order:
      expect(layout.nodes[1].children).toEqual([2, 3]);
      expect(layout.nodes[1].childEdgeIndices).toEqual([2, 1]);
      expect(layout.nodes[3].children).toEqual([5, 6]);
      expect(layout.nodes[3].childEdgeIndices).toEqual([5, 4]);

      // Exact lanes:
      // Leaf 4 -> lane 0; unary chain [2, 4] -> lane 0
      // Leaf 5 -> lane 1; Leaf 6 -> lane 2; parent 3 -> (1 + 2) / 2 = 1.5
      // Parent 1 -> (0 + 1.5) / 2 = 0.75; unary root 0 -> 0.75
      // Family B (separate!): unary chain [7, 8] -> lane 3
      expect(layout.nodes.map((n) => n.lane)).toEqual([0.75, 0.75, 0, 1.5, 0, 1, 2, 3, 3]);

      // Disconnected families occupy strictly disjoint lane intervals:
      expect(layout.families).toHaveLength(2);
      expect(layout.families[0]).toMatchObject({
        familyIndex: 0,
        rootIndex: 0,
        minLane: 0,
        maxLane: 2,
        rootLane: 0.75,
        leafCount: 3,
        divisionCount: 2,
        maxGeneration: 2,
      });
      expect(layout.families[1]).toMatchObject({
        familyIndex: 1,
        rootIndex: 7,
        minLane: 3,
        maxLane: 3,
        rootLane: 3,
        leafCount: 1,
        divisionCount: 0,
        maxGeneration: 0,
      });
      expect(layout.families[0].maxLane).toBeLessThan(layout.families[1].minLane);

      // Divisions ordered by (frame, lane, familyIndex, parentIndex):
      expect(layout.divisions).toEqual([
        {
          parentIndex: 1,
          children: [2, 3],
          childEdgeIndices: [2, 1],
          familyIndex: 0,
          rootIndex: 0,
          generation: 0,
          frame: 1,
          seconds: 10,
          lane: 0.75,
          daughterFrames: [2, 2],
          daughterSeconds: [20, 20],
          daughterLanes: [0, 1.5],
        },
        {
          parentIndex: 3,
          children: [5, 6],
          childEdgeIndices: [5, 4],
          familyIndex: 0,
          rootIndex: 0,
          generation: 1,
          frame: 2,
          seconds: 20,
          lane: 1.5,
          daughterFrames: [3, 3],
          daughterSeconds: [30, 30],
          daughterLanes: [1, 2],
        },
      ]);
    });

    it("breaks sibling ties deterministically by (frame, x, y, z) regardless of edge order", () => {
      // Test each tie-break level: frame -> x -> y -> z.
      const nodes: OrganoidNode[] = [
        [0, 0, 0, 0], // parent 0: daughters differ by frame (frame 1 vs frame 2)
        [2, 0, 0, 0], // later frame but smaller x
        [1, 9, 9, 9], // earlier frame -> MUST come first

        [0, 10, 0, 0], // parent 3: same frame, differ by x
        [1, 10.5, 0, 0],
        [1, 10.25, 9, 9], // smaller x -> MUST come first

        [0, 20, 0, 0], // parent 6: same frame & x, differ by y
        [1, 20, 5.5, 0],
        [1, 20, 5.25, 9], // smaller y -> MUST come first

        [0, 30, 0, 0], // parent 9: same frame, x & y, differ by z
        [1, 30, 5, 2.5],
        [1, 30, 5, 2.25], // smaller z -> MUST come first
      ];
      const edges: OrganoidEdge[] = [
        [0, 1, 0.5, 0.5],
        [0, 2, 0.5, 0.5],
        [3, 4, 0.5, 0.5],
        [3, 5, 0.5, 0.5],
        [6, 7, 0.5, 0.5],
        [6, 8, 0.5, 0.5],
        [9, 10, 0.5, 0.5],
        [9, 11, 0.5, 0.5],
      ];

      const forward = layoutLineages({ first: 0, interval_s: 1, nodes, edges });
      const reversed = layoutLineages({
        first: 0,
        interval_s: 1,
        nodes,
        edges: edges.slice().reverse(),
      });

      expect(forward.nodes[0].children).toEqual([2, 1]);
      expect(forward.nodes[3].children).toEqual([5, 4]);
      expect(forward.nodes[6].children).toEqual([8, 7]);
      expect(forward.nodes[9].children).toEqual([11, 10]);

      expect(reversed.nodes.map((n) => n.children)).toEqual(forward.nodes.map((n) => n.children));
      expect(reversed.nodes.map((n) => n.lane)).toEqual(forward.nodes.map((n) => n.lane));
      expect(reversed.families).toEqual(forward.families);
    });

    it("is completely invariant to arbitrary input edge permutations and node permutations", () => {
      const { nodes, edges, maxFrame } = makeRandomForest(20261214, 140, {
        first: 12,
        maxGap: 4,
        divisionProb: 0.3,
        isolateProb: 0.1,
        startRootCount: 6,
      });
      const elapsedSeconds: number[] = [0];
      const rngTime = mulberry32(99);
      for (let f = 1; f <= maxFrame; f++) {
        elapsedSeconds.push(elapsedSeconds[f - 1] + 5 + Math.floor(rngTime() * 25));
      }

      const baseline = layoutLineages({ first: 12, interval_s: 10, nodes, edges }, elapsedSeconds);
      const rng = mulberry32(4242);

      // Edge-order invariance over 8 distinct permutations.
      for (let trial = 0; trial < 8; trial++) {
        const shuffledEdges =
          trial === 0 ? edges.slice().reverse() : shuffleWithRng(edges, rng);
        const variant = layoutLineages(
          { first: 12, interval_s: 10, nodes, edges: shuffledEdges },
          elapsedSeconds,
        );

        expect(variant.bounds).toEqual(baseline.bounds);
        expect(variant.families).toEqual(baseline.families);
        expect(variant.nodes.length).toBe(baseline.nodes.length);
        for (let i = 0; i < baseline.nodes.length; i++) {
          const a = baseline.nodes[i];
          const b = variant.nodes[i];
          expect({
            index: b.index,
            upstreamTime: b.upstreamTime,
            frame: b.frame,
            seconds: b.seconds,
            position: b.position,
            parentIndex: b.parentIndex,
            children: b.children,
            rootIndex: b.rootIndex,
            familyIndex: b.familyIndex,
            generation: b.generation,
            lane: b.lane,
          }).toEqual({
            index: a.index,
            upstreamTime: a.upstreamTime,
            frame: a.frame,
            seconds: a.seconds,
            position: a.position,
            parentIndex: a.parentIndex,
            children: a.children,
            rootIndex: a.rootIndex,
            familyIndex: a.familyIndex,
            generation: a.generation,
            lane: a.lane,
          });
        }
        expect(
          variant.divisions.map(({ childEdgeIndices: _ignore, ...rest }) => rest),
        ).toEqual(baseline.divisions.map(({ childEdgeIndices: _ignore, ...rest }) => rest));

        // Visible-range queries return identical nodeIndices and identical (from, to) edge sets.
        const win: LineageVisibleWindow = {
          minSeconds: baseline.bounds!.maxSeconds * 0.2,
          maxSeconds: baseline.bounds!.maxSeconds * 0.7,
          minLane: baseline.bounds!.maxLane * 0.15,
          maxLane: baseline.bounds!.maxLane * 0.75,
        };
        const baseVis = baseline.queryVisible(win);
        const varVis = variant.queryVisible(win);
        expect(varVis.nodeIndices).toEqual(baseVis.nodeIndices);
        const baseEdgeKeys = baseVis.edgeIndices
          .map((e) => `${baseline.edges[e].from}->${baseline.edges[e].to}`)
          .sort();
        const varEdgeKeys = varVis.edgeIndices
          .map((e) => `${variant.edges[e].from}->${variant.edges[e].to}`)
          .sort();
        expect(varEdgeKeys).toEqual(baseEdgeKeys);
      }

      // Node-order permutation invariance (under bijection oldIdx -> newIdx).
      const perm = shuffleWithRng(
        Array.from({ length: nodes.length }, (_, i) => i),
        rng,
      );
      const oldToNew = new Int32Array(nodes.length);
      for (let newIdx = 0; newIdx < perm.length; newIdx++) {
        oldToNew[perm[newIdx]] = newIdx;
      }
      const permNodes: OrganoidNode[] = perm.map((oldIdx) => nodes[oldIdx]);
      const permEdges: OrganoidEdge[] = shuffleWithRng(
        edges.map(([u, v, p, m]): OrganoidEdge => [oldToNew[u], oldToNew[v], p, m]),
        rng,
      );
      const permuted = layoutLineages(
        { first: 12, interval_s: 10, nodes: permNodes, edges: permEdges },
        elapsedSeconds,
      );
      expect(permuted.bounds).toEqual(baseline.bounds);
      for (let oldIdx = 0; oldIdx < nodes.length; oldIdx++) {
        const a = baseline.nodes[oldIdx];
        const b = permuted.nodes[oldToNew[oldIdx]];
        expect(b.lane).toBe(a.lane);
        expect(b.generation).toBe(a.generation);
        expect(b.familyIndex).toBe(a.familyIndex);
        expect(b.rootIndex).toBe(oldToNew[a.rootIndex]);
        expect(b.children).toEqual(a.children.map((c) => oldToNew[c]));
      }
    });
  });

  describe("independent oracle parity across randomized forests and visible queries", () => {
    it("matches the independent recursive reference oracle and brute-force spatial oracle across 25 random forests", () => {
      for (let seed = 1; seed <= 25; seed++) {
        const rng = mulberry32(seed * 977);
        const count = 1 + Math.floor(rng() * 180);
        const first = Math.floor(rng() * 50) - 20;
        const { nodes, edges, maxFrame } = makeRandomForest(seed * 131, count, {
          first,
          maxGap: 4,
          divisionProb: 0.28,
          isolateProb: 0.12,
          startRootCount: 5,
        });
        const shuffledEdges = shuffleWithRng(edges, rng);

        const useExplicit = seed % 2 === 0;
        let elapsedSeconds: number[] | undefined;
        if (useExplicit) {
          elapsedSeconds = [0];
          for (let f = 1; f <= maxFrame; f++) {
            elapsedSeconds.push(elapsedSeconds[f - 1] + 0.5 + Math.round(rng() * 300) / 10);
          }
        }

        const graph: LineageGraphInput = {
          first,
          interval_s: useExplicit ? 0 : 2.5 + (seed % 7),
          nodes,
          edges: shuffledEdges,
        };
        const actual = layoutLineages(graph, elapsedSeconds);
        const oracle = referenceRecursiveLayout(graph, elapsedSeconds);

        expect(actual.nodes.length).toBe(count);
        for (let i = 0; i < count; i++) {
          const n = actual.nodes[i];
          expect(n.index).toBe(i);
          expect(n.frame).toBe(oracle.frames[i]);
          expect(n.seconds).toBe(oracle.seconds[i]);
          expect(n.parentIndex).toBe(oracle.parent[i]);
          expect(n.children).toEqual(oracle.children[i]);
          expect(n.rootIndex).toBe(oracle.rootOf[i]);
          expect(n.familyIndex).toBe(oracle.familyOf[i]);
          expect(n.generation).toBe(oracle.generation[i]);
          expect(n.lane).toBe(oracle.lane[i]);
        }

        expect(actual.families.length).toBe(oracle.familyRanges.length);
        for (let f = 0; f < actual.families.length; f++) {
          const af = actual.families[f];
          const of = oracle.familyRanges[f];
          expect(af.rootIndex).toBe(of.rootIndex);
          expect(af.nodeCount).toBe(of.nodeCount);
          expect(af.leafCount).toBe(of.leafCount);
          expect(af.divisionCount).toBe(of.divisionCount);
          expect(af.maxGeneration).toBe(of.maxGeneration);
          expect(af.minLane).toBe(of.minLane);
          expect(af.maxLane).toBe(of.maxLane);
          expect(af.rootLane).toBe(of.rootLane);
          if (f > 0) {
            expect(actual.families[f - 1].maxLane).toBeLessThan(af.minLane);
          }
        }

        // Verify queryVisible matches bruteForceVisible on 12 diverse windows per forest.
        const b = actual.bounds!;
        const windows: LineageVisibleWindow[] = [
          // Full bounds
          { minSeconds: b.minSeconds, maxSeconds: b.maxSeconds, minLane: b.minLane, maxLane: b.maxLane },
          // Outside left / right / top / bottom
          { minSeconds: b.minSeconds - 10, maxSeconds: b.minSeconds - 1, minLane: b.minLane, maxLane: b.maxLane },
          { minSeconds: b.maxSeconds + 1, maxSeconds: b.maxSeconds + 10, minLane: b.minLane, maxLane: b.maxLane },
          { minSeconds: b.minSeconds, maxSeconds: b.maxSeconds, minLane: b.maxLane + 1, maxLane: b.maxLane + 5 },
          // Degenerate point on node 0
          {
            minSeconds: actual.nodes[0].seconds,
            maxSeconds: actual.nodes[0].seconds,
            minLane: actual.nodes[0].lane,
            maxLane: actual.nodes[0].lane,
          },
        ];
        for (let w = 0; w < 7; w++) {
          const sA = b.minSeconds + rng() * Math.max(1, b.maxSeconds - b.minSeconds);
          const sB = b.minSeconds + rng() * Math.max(1, b.maxSeconds - b.minSeconds);
          const lA = b.minLane + rng() * Math.max(1, b.maxLane - b.minLane);
          const lB = b.minLane + rng() * Math.max(1, b.maxLane - b.minLane);
          windows.push({
            minSeconds: Math.min(sA, sB),
            maxSeconds: Math.max(sA, sB),
            minLane: Math.min(lA, lB),
            maxLane: Math.max(lA, lB),
          });
        }
        for (const win of windows) {
          expect(actual.queryVisible(win)).toEqual(bruteForceVisible(actual, win));
        }
      }
    });

    it("preserves crossing unary and division edges when both endpoints lie strictly outside the window", () => {
      // Root 0 at (0s, lane 0.5) divides to:
      //   child 1 at (100s, lane 0) -> child 3 at (200s, lane 0)
      //   child 2 at (100s, lane 1) -> child 4 at (200s, lane 1)
      // Plus a separate unary gap track:
      //   node 5 at (0s, lane 2) -> node 6 at (200s, lane 2)
      const nodes: OrganoidNode[] = [
        [0, 5, 5, 0], // 0: t=0, s=0, lane=0.5
        [10, 1, 5, 0], // 1: t=10, s=100, lane=0
        [10, 9, 5, 0], // 2: t=10, s=100, lane=1
        [20, 1, 5, 0], // 3: t=20, s=200, lane=0
        [20, 9, 5, 0], // 4: t=20, s=200, lane=1
        [0, 50, 50, 0], // 5: t=0, s=0, lane=2
        [20, 50, 50, 0], // 6: t=20, s=200, lane=2
      ];
      const edges: OrganoidEdge[] = [
        [0, 1, 0.9, 0.9], // edge 0: [0, 100] x [0, 0.5]
        [0, 2, 0.9, 0.9], // edge 1: [0, 100] x [0.5, 1]
        [1, 3, 0.9, 0.9], // edge 2: [100, 200] x [0, 0]
        [2, 4, 0.9, 0.9], // edge 3: [100, 200] x [1, 1]
        [5, 6, 0.5, null], // edge 4: [0, 200] x [2, 2]
      ];
      const layout = layoutLineages({ first: 0, interval_s: 10, nodes, edges });

      // 1. Window strictly inside the gap of unary edge 4 (no nodes inside, both endpoints at 0s and 200s outside):
      expect(
        layout.queryVisible({ minSeconds: 50, maxSeconds: 150, minLane: 1.8, maxLane: 2.2 }),
      ).toEqual({ nodeIndices: [], edgeIndices: [4] });

      // 2. Window strictly inside division edge 0's AABB (both endpoints (0, 0.5) and (100, 0) outside horizontally AND vertically):
      expect(
        layout.queryVisible({ minSeconds: 20, maxSeconds: 80, minLane: 0.1, maxLane: 0.4 }),
      ).toEqual({ nodeIndices: [], edgeIndices: [0] });

      // 3. Window strictly on the orthogonal vertical stem of division edges 0 and 1 (at s=0, between lanes 0.1 and 0.9, excluding parent at 0.5? Wait: 0.5 IS inside [0.1, 0.9], test [0.6, 0.9] where NO endpoint is inside):
      expect(
        layout.queryVisible({ minSeconds: 0, maxSeconds: 0, minLane: 0.6, maxLane: 0.9 }),
      ).toEqual({ nodeIndices: [], edgeIndices: [1] });

      // 4. Window strictly on the orthogonal horizontal branch of edge 0 (lane 0, s in [20, 80], neither endpoint inside):
      expect(
        layout.queryVisible({ minSeconds: 20, maxSeconds: 80, minLane: 0, maxLane: 0 }),
      ).toEqual({ nodeIndices: [], edgeIndices: [0] });

      // 5. Narrow vertical slice at s=150 crossing edges 2, 3, 4 (all endpoints at 100 or 200 outside!):
      expect(
        layout.queryVisible({ minSeconds: 140, maxSeconds: 160, minLane: -1, maxLane: 3 }),
      ).toEqual({ nodeIndices: [], edgeIndices: [2, 3, 4] });
    });

    it("exercises exact R-tree multi-level block boundaries (1, 15, 16, 17, 256, 257, 4097 nodes)", () => {
      for (const n of [1, 15, 16, 17, 256, 257, 4097]) {
        const nodes: OrganoidNode[] = Array.from({ length: n }, (_, i) => [i, i * 0.5, 0, 0]);
        const edges: OrganoidEdge[] = Array.from({ length: n - 1 }, (_, i) => [i, i + 1, 1, 1]);
        const layout = layoutLineages({ first: 0, interval_s: 2, nodes, edges });
        const mid = Math.floor(n / 2) * 2;
        const win: LineageVisibleWindow = {
          minSeconds: Math.max(0, mid - 3),
          maxSeconds: mid + 3,
          minLane: -0.5,
          maxLane: 0.5,
        };
        expect(layout.queryVisible(win)).toEqual(bruteForceVisible(layout, win));
      }
    });
  });

  describe("malformed input rejection", () => {
    const validBase = (): LineageGraphInput => ({
      first: 0,
      interval_s: 10,
      nodes: [
        [0, 1, 2, 3],
        [1, 1, 2, 3],
      ],
      edges: [[0, 1, 0.9, 0.8]],
    });

    it("rejects non-object graphs, non-array collections, and oversized node/edge counts", () => {
      expect(() => layoutLineages(null as unknown as LineageGraphInput)).toThrow();
      expect(() =>
        layoutLineages({ ...validBase(), nodes: null as unknown as OrganoidNode[] }),
      ).toThrow();
      expect(() =>
        layoutLineages({ ...validBase(), edges: {} as unknown as OrganoidEdge[] }),
      ).toThrow();

      const tooManyNodes = new Array<OrganoidNode>(MAX_LINEAGE_NODES + 1);
      expect(() =>
        layoutLineages({ first: 0, interval_s: 1, nodes: tooManyNodes, edges: [] }),
      ).toThrow(/50000/);

      const tooManyEdges = new Array<OrganoidEdge>(MAX_LINEAGE_EDGES + 1);
      expect(() =>
        layoutLineages({ first: 0, interval_s: 1, nodes: [], edges: tooManyEdges }),
      ).toThrow(/50000/);
    });

    it("rejects invalid first offset, interval_s, and explicit elapsedSeconds", () => {
      expect(() => layoutLineages({ ...validBase(), first: 1.5 })).toThrow();
      expect(() => layoutLineages({ ...validBase(), first: Number.NaN })).toThrow();
      expect(() => layoutLineages({ ...validBase(), first: 1 })).toThrow(/non-negative/);

      // Uniform interval validation when elapsedSeconds is omitted.
      expect(() => layoutLineages({ ...validBase(), interval_s: 0 })).toThrow();
      expect(() => layoutLineages({ ...validBase(), interval_s: -5 })).toThrow();
      expect(() => layoutLineages({ ...validBase(), interval_s: Number.NaN })).toThrow();
      expect(() => layoutLineages({ ...validBase(), interval_s: Number.POSITIVE_INFINITY })).toThrow();
      expect(() =>
        layoutLineages({
          first: 0,
          interval_s: Number.MAX_VALUE,
          nodes: [[2, 0, 0, 0]],
          edges: [],
        }),
      ).toThrow(/overflow/i);

      // Explicit elapsedSeconds validation.
      expect(() => layoutLineages(validBase(), [])).toThrow();
      expect(() => layoutLineages(validBase(), [1, 2])).toThrow(/start at 0/);
      expect(() => layoutLineages(validBase(), [0, 0, 5])).toThrow(/strictly increasing/);
      expect(() => layoutLineages(validBase(), [0, 5, 4])).toThrow(/strictly increasing/);
      expect(() => layoutLineages(validBase(), [0, Number.NaN])).toThrow(/finite/);
      expect(() => layoutLineages(validBase(), [0, Number.POSITIVE_INFINITY])).toThrow(/finite/);
      expect(() => layoutLineages(validBase(), [0])).toThrow(/outside elapsedSeconds/);

      // Sparse elapsedSeconds array with hole.
      const sparse: number[] = [];
      sparse[0] = 0;
      sparse[2] = 10;
      expect(() => layoutLineages(validBase(), sparse)).toThrow();
    });

    it("rejects malformed nodes, non-finite coordinates, and duplicate positions (including -0 vs +0)", () => {
      expect(() =>
        layoutLineages({
          first: 0,
          interval_s: 1,
          nodes: [[0, 1, 2] as unknown as OrganoidNode],
          edges: [],
        }),
      ).toThrow();
      expect(() =>
        layoutLineages({
          first: 0,
          interval_s: 1,
          nodes: [[0.5, 1, 2, 3]],
          edges: [],
        }),
      ).toThrow();
      expect(() =>
        layoutLineages({
          first: 0,
          interval_s: 1,
          nodes: [[0, Number.NaN, 2, 3]],
          edges: [],
        }),
      ).toThrow();
      expect(() =>
        layoutLineages({
          first: 0,
          interval_s: 1,
          nodes: [[0, 1, Number.POSITIVE_INFINITY, 3]],
          edges: [],
        }),
      ).toThrow();

      // Exact duplicate position.
      expect(() =>
        layoutLineages({
          first: 0,
          interval_s: 1,
          nodes: [
            [0, 1.25, 2.5, 3.75],
            [0, 1.25, 2.5, 3.75],
          ],
          edges: [],
        }),
      ).toThrow(/Duplicate/);

      // -0 vs +0 duplicate position.
      expect(() =>
        layoutLineages({
          first: 0,
          interval_s: 1,
          nodes: [
            [0, -0, 2.5, 3.75],
            [0, 0, 2.5, 3.75],
          ],
          edges: [],
        }),
      ).toThrow(/Duplicate/);

      // Distinct tiny fractional difference is ACCEPTED.
      expect(() =>
        layoutLineages({
          first: 0,
          interval_s: 1,
          nodes: [
            [0, 1.25, 2.5, 3.75],
            [0, 1.25, 2.5, 3.7500001],
          ],
          edges: [],
        }),
      ).not.toThrow();
    });

    it("rejects malformed edges, non-forward links, merges, >2 children, and out-of-range probabilities", () => {
      const threeNodes: OrganoidNode[] = [
        [0, 0, 0, 0],
        [1, 1, 0, 0],
        [1, 2, 0, 0],
      ];
      // Out of range / non-integer endpoint
      expect(() =>
        layoutLineages({ first: 0, interval_s: 1, nodes: threeNodes, edges: [[0, 3, 1, 1]] }),
      ).toThrow();
      expect(() =>
        layoutLineages({ first: 0, interval_s: 1, nodes: threeNodes, edges: [[-1, 1, 1, 1]] }),
      ).toThrow();
      expect(() =>
        layoutLineages({ first: 0, interval_s: 1, nodes: threeNodes, edges: [[0.5, 1, 1, 1]] }),
      ).toThrow();

      // Self-loop, same-frame, backward edge
      expect(() =>
        layoutLineages({ first: 0, interval_s: 1, nodes: threeNodes, edges: [[0, 0, 1, 1]] }),
      ).toThrow(/forward/);
      expect(() =>
        layoutLineages({ first: 0, interval_s: 1, nodes: threeNodes, edges: [[1, 2, 1, 1]] }),
      ).toThrow(/forward/);
      expect(() =>
        layoutLineages({ first: 0, interval_s: 1, nodes: threeNodes, edges: [[1, 0, 1, 1]] }),
      ).toThrow(/forward/);

      // Duplicate edge & multi-parent merge
      expect(() =>
        layoutLineages({
          first: 0,
          interval_s: 1,
          nodes: threeNodes,
          edges: [
            [0, 1, 1, 1],
            [0, 1, 0.5, 0.5],
          ],
        }),
      ).toThrow(/more than one parent/);
      expect(() =>
        layoutLineages({
          first: 0,
          interval_s: 1,
          nodes: [
            [0, 0, 0, 0],
            [0, 1, 0, 0],
            [1, 0, 0, 0],
          ],
          edges: [
            [0, 2, 1, 1],
            [1, 2, 1, 1],
          ],
        }),
      ).toThrow(/more than one parent/);

      // More than two children (trifurcation)
      expect(() =>
        layoutLineages({
          first: 0,
          interval_s: 1,
          nodes: [
            [0, 0, 0, 0],
            [1, 1, 0, 0],
            [1, 2, 0, 0],
            [1, 3, 0, 0],
          ],
          edges: [
            [0, 1, 1, 1],
            [0, 2, 1, 1],
            [0, 3, 1, 1],
          ],
        }),
      ).toThrow(/more than two children/);

      // Invalid probabilities
      for (const bad of [-0.001, 1.001, Number.NaN, Number.POSITIVE_INFINITY, undefined, "0.5"]) {
        expect(() =>
          layoutLineages({
            first: 0,
            interval_s: 1,
            nodes: threeNodes,
            edges: [[0, 1, bad as unknown as number | null, 0.5]],
          }),
        ).toThrow(/probability/);
        expect(() =>
          layoutLineages({
            first: 0,
            interval_s: 1,
            nodes: threeNodes,
            edges: [[0, 1, 0.5, bad as unknown as number | null]],
          }),
        ).toThrow(/probability/);
      }
    });

    it("rejects malformed queryVisible windows", () => {
      const layout = layoutLineages(validBase());
      expect(() => layout.queryVisible(null as unknown as LineageVisibleWindow)).toThrow();
      expect(() =>
        layout.queryVisible({ minSeconds: Number.NaN, maxSeconds: 10, minLane: 0, maxLane: 1 }),
      ).toThrow();
      expect(() =>
        layout.queryVisible({
          minSeconds: 0,
          maxSeconds: Number.POSITIVE_INFINITY,
          minLane: 0,
          maxLane: 1,
        }),
      ).toThrow();
      expect(() =>
        layout.queryVisible({ minSeconds: 10, maxSeconds: 5, minLane: 0, maxLane: 1 }),
      ).toThrow();
      expect(() =>
        layout.queryVisible({ minSeconds: 0, maxSeconds: 10, minLane: 2, maxLane: 1 }),
      ).toThrow();
    });
  });

  describe("50,000-node stress tests (deep chain, deep combs, and large multi-family forest)", () => {
    it("handles a 50,000-node deep unary chain without stack overflow and matches visible oracle", () => {
      const n = MAX_LINEAGE_NODES;
      const nodes: OrganoidNode[] = new Array(n);
      const edges: OrganoidEdge[] = new Array(n - 1);
      for (let i = 0; i < n; i++) {
        nodes[i] = [100 + i, 12.5, 34.25, 1.5];
        if (i > 0) {
          edges[i - 1] = [i - 1, i, 0.99, i % 10 === 0 ? 0 : 0.95];
        }
      }

      const layout = layoutLineages({ first: 100, interval_s: 30, nodes, edges });
      expect(layout.nodes).toHaveLength(n);
      expect(layout.edges).toHaveLength(n - 1);
      expect(layout.families).toHaveLength(1);
      expect(layout.divisions).toHaveLength(0);
      expect(layout.families[0]).toMatchObject({
        rootIndex: 0,
        nodeCount: n,
        edgeCount: n - 1,
        leafCount: 1,
        divisionCount: 0,
        maxGeneration: 0,
        minLane: 0,
        maxLane: 0,
        rootLane: 0,
      });
      expect(layout.bounds).toEqual({
        minUpstreamTime: 100,
        maxUpstreamTime: 100 + n - 1,
        minFrame: 0,
        maxFrame: n - 1,
        minSeconds: 0,
        maxSeconds: (n - 1) * 30,
        minLane: 0,
        maxLane: 0,
        maxGeneration: 0,
        totalLeaves: 1,
      });

      // Spot-check start, middle, and end nodes.
      expect(layout.nodes[0].lane).toBe(0);
      expect(layout.nodes[25_000].lane).toBe(0);
      expect(layout.nodes[25_000].generation).toBe(0);
      expect(layout.nodes[n - 1].lane).toBe(0);
      expect(layout.nodes[n - 1].rootIndex).toBe(0);

      // Visible-range oracle parity on narrow, crossing-only, and boundary windows.
      const windows: LineageVisibleWindow[] = [
        { minSeconds: 25_000 * 30, maxSeconds: 25_010 * 30, minLane: -0.5, maxLane: 0.5 },
        { minSeconds: 12_345 * 30 + 1, maxSeconds: 12_345 * 30 + 29, minLane: 0, maxLane: 0 }, // single crossing edge, 0 nodes
        { minSeconds: 0, maxSeconds: 60, minLane: 0, maxLane: 0 },
        { minSeconds: (n - 3) * 30, maxSeconds: (n - 1) * 30, minLane: 0, maxLane: 0 },
        { minSeconds: 0, maxSeconds: (n - 1) * 30, minLane: 1, maxLane: 2 }, // empty
      ];
      for (const win of windows) {
        expect(layout.queryVisible(win)).toEqual(bruteForceVisible(layout, win));
      }
    });

    it("handles 50,000-node deep right-leaning and left-leaning combs without stack overflow", () => {
      // 24,999 divisions -> 24,999 * 2 + 1 = 49,999 nodes + 1 root continuation = 50,000 nodes.
      for (const direction of ["right-leaning", "left-leaning"] as const) {
        const divisionsCount = 24_999;
        const nodes: OrganoidNode[] = [[0, 100, 0, 0]]; // node 0: root
        const edges: OrganoidEdge[] = [];
        let spine = 0;

        for (let step = 0; step < divisionsCount; step++) {
          const frame = step + 1;
          const leafX = direction === "right-leaning" ? 1 : 200;
          const spineX = direction === "right-leaning" ? 200 : 1;
          const leafIdx = nodes.length;
          nodes.push([frame, leafX, step, 0]);
          const nextSpineIdx = nodes.length;
          nodes.push([frame, spineX, step, 0]);
          edges.push([spine, leafIdx, 0.9, 0.85]);
          edges.push([spine, nextSpineIdx, 0.95, 0.9]);
          spine = nextSpineIdx;
        }
        // Add 1 final unary tail node to hit exactly 50,000 nodes (49,999 edges).
        const tailIdx = nodes.length;
        nodes.push([divisionsCount + 1, 50, 0, 0]);
        edges.push([spine, tailIdx, 1, 1]);

        expect(nodes.length).toBe(MAX_LINEAGE_NODES);
        expect(edges.length).toBe(MAX_LINEAGE_NODES - 1);

        const layout = layoutLineages({ first: 0, interval_s: 5, nodes, edges });
        expect(layout.families).toHaveLength(1);
        expect(layout.divisions).toHaveLength(divisionsCount);
        expect(layout.families[0]).toMatchObject({
          nodeCount: MAX_LINEAGE_NODES,
          leafCount: divisionsCount + 1,
          divisionCount: divisionsCount,
          maxGeneration: divisionsCount,
          minLane: 0,
          maxLane: divisionsCount,
        });
        expect(layout.nodes[tailIdx].generation).toBe(divisionsCount);
        expect(layout.nodes[tailIdx].lane).toBe(layout.nodes[spine].lane);

        // Verify exact midpoint and strict ordering on EVERY division in the 50k comb.
        for (let d = 0; d < layout.divisions.length; d++) {
          const div = layout.divisions[d];
          expect(div.frame).toBe(d);
          expect(div.generation).toBe(d);
          expect(div.lane).toBe((div.daughterLanes[0] + div.daughterLanes[1]) / 2);
          expect(div.daughterLanes[0]).toBeLessThan(div.lane);
          expect(div.lane).toBeLessThan(div.daughterLanes[1]);
        }

        // Verify visible query parity against brute-force oracle.
        const midFrame = 12_500;
        const windows: LineageVisibleWindow[] = [
          {
            minSeconds: midFrame * 5,
            maxSeconds: (midFrame + 20) * 5,
            minLane: midFrame - 5,
            maxLane: midFrame + 25,
          },
          {
            minSeconds: midFrame * 5 + 1,
            maxSeconds: midFrame * 5 + 4,
            minLane: 0,
            maxLane: divisionsCount,
          },
          {
            minSeconds: 0,
            maxSeconds: (divisionsCount + 1) * 5,
            minLane: divisionsCount - 10,
            maxLane: divisionsCount,
          },
        ];
        for (const win of windows) {
          expect(layout.queryVisible(win)).toEqual(bruteForceVisible(layout, win));
        }
      }
    });

    it("handles a 50,000-node multi-family forest with unequal intervals, gaps, shuffled edges, and visible oracle parity", () => {
      const { nodes, edges, maxFrame } = makeRandomForest(50000, MAX_LINEAGE_NODES, {
        first: 5,
        maxGap: 4,
        divisionProb: 0.06,
        isolateProb: 0.02,
        startRootCount: 80,
      });
      const rng = mulberry32(777);
      const shuffledEdges = shuffleWithRng(edges, rng);
      const elapsedSeconds: number[] = [0];
      for (let f = 1; f <= maxFrame; f++) {
        elapsedSeconds.push(elapsedSeconds[f - 1] + 10 + (f % 5) * 3);
      }

      const layout = layoutLineages(
        { first: 5, interval_s: 15, nodes, edges: shuffledEdges },
        elapsedSeconds,
      );

      expect(layout.nodes).toHaveLength(MAX_LINEAGE_NODES);
      expect(layout.edges).toHaveLength(shuffledEdges.length);
      expect(layout.bounds).not.toBeNull();

      // Verify disjoint family lane intervals cover [0, totalLeaves - 1] contiguously.
      let expectedMinLane = 0;
      let sumNodes = 0;
      let sumDivisions = 0;
      for (const fam of layout.families) {
        expect(fam.minLane).toBe(expectedMinLane);
        expect(fam.maxLane).toBe(fam.minLane + fam.leafCount - 1);
        expect(fam.rootLane).toBeGreaterThanOrEqual(fam.minLane);
        expect(fam.rootLane).toBeLessThanOrEqual(fam.maxLane);
        expectedMinLane = fam.maxLane + 1;
        sumNodes += fam.nodeCount;
        sumDivisions += fam.divisionCount;
      }
      expect(sumNodes).toBe(MAX_LINEAGE_NODES);
      expect(sumDivisions).toBe(layout.divisions.length);
      expect(expectedMinLane).toBe(layout.bounds!.totalLeaves);

      // Verify queryVisible parity against brute-force oracle across 10 varied windows.
      const b = layout.bounds!;
      const windows: LineageVisibleWindow[] = [
        { minSeconds: b.minSeconds, maxSeconds: b.maxSeconds, minLane: b.minLane, maxLane: b.maxLane },
        {
          minSeconds: b.minSeconds,
          maxSeconds: b.maxSeconds,
          minLane: Math.floor(b.maxLane * 0.4),
          maxLane: Math.floor(b.maxLane * 0.4) + 15,
        },
        {
          minSeconds: b.maxSeconds * 0.5,
          maxSeconds: b.maxSeconds * 0.5 + 40,
          minLane: b.minLane,
          maxLane: b.maxLane,
        },
      ];
      for (let w = 0; w < 7; w++) {
        const s0 = b.minSeconds + rng() * (b.maxSeconds - b.minSeconds);
        const s1 = Math.min(b.maxSeconds, s0 + rng() * (b.maxSeconds - b.minSeconds) * 0.15);
        const l0 = b.minLane + rng() * (b.maxLane - b.minLane);
        const l1 = Math.min(b.maxLane, l0 + rng() * (b.maxLane - b.minLane) * 0.15);
        windows.push({ minSeconds: s0, maxSeconds: s1, minLane: l0, maxLane: l1 });
      }
      for (const win of windows) {
        expect(layout.queryVisible(win)).toEqual(bruteForceVisible(layout, win));
      }
    });
  });
});
