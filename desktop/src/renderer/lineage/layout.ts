/**
 * Pure, dependency-free family tree and elapsed-time layout for a source-bound
 * OrganoidTracker directed forest.
 *
 * Scientific and structural invariants:
 * - Source node coordinates (including fractional XYZ), upstream frame offsets,
 *   unequal frame intervals, true multi-frame gaps, and exact zero vs `null`
 *   link/marginal probabilities are preserved verbatim without mutation.
 * - Graph topology is validated strictly as a forward-in-time directed binary
 *   forest (at most one parent and at most two children per node, no duplicate
 *   `(upstreamTime, x, y, z)` identities, bounded to 50,000 nodes and edges).
 * - Sibling, family, and division orderings are canonical and independent of
 *   input edge order.
 * - All tree traversals and spatial index operations are strictly iterative
 *   (no recursion) with O(N + E) memory and no per-node descendant lists,
 *   handling 50,000-node deep chains and combs without stack overflow.
 */

import type { OrganoidEdge, OrganoidGraph, OrganoidNode } from "../../shared/organoidtracker";

export type { OrganoidEdge, OrganoidNode };

/** Maximum supported node count per layout call. */
export const MAX_LINEAGE_NODES = 50_000;

/** Maximum supported edge count per layout call. */
export const MAX_LINEAGE_EDGES = 50_000;

/** Minimal source-bound OrganoidTracker graph slice required for lineage layout. */
export type LineageGraphInput = Pick<OrganoidGraph, "nodes" | "edges" | "first" | "interval_s">;

/** Provenance of elapsed seconds on laid-out nodes. */
export type LineageTimeSource = "explicit-elapsed-seconds" | "uniform-interval";

/**
 * Laid-out node corresponding 1:1 to `graph.nodes[index]` in original input order.
 */
export interface LineageLayoutNode {
  /** Original index in `graph.nodes`. */
  readonly index: number;
  /** Original upstream time index (`graph.nodes[index][0]`). */
  readonly upstreamTime: number;
  /** Zero-based source frame index (`upstreamTime - graph.first`). */
  readonly frame: number;
  /** Elapsed time in seconds at `frame`. */
  readonly seconds: number;
  /** Preserved native-grid fractional coordinates `[x, y, z]`. */
  readonly position: readonly [x: number, y: number, z: number];
  /** Original index of the parent node, or `null` for a family root or isolate. */
  readonly parentIndex: number | null;
  /** Original index in `graph.edges` of the incoming edge from `parentIndex`, or `null` for a root. */
  readonly parentEdgeIndex: number | null;
  /** Deterministically ordered original indices of child nodes (length 0, 1, or 2). */
  readonly children: readonly number[];
  /** Original indices in `graph.edges` aligned 1:1 with `children`. */
  readonly childEdgeIndices: readonly number[];
  /** Original node index of this node's family root (equals `index` for roots and isolates). */
  readonly rootIndex: number;
  /** Position of this node's family in `layout.families`. */
  readonly familyIndex: number;
  /** Division generation count from root (0 at root; increments by 1 only across a 2-child division). */
  readonly generation: number;
  /** Y-axis lane coordinate (float; constant on unary chains, midpoint between children at divisions). */
  readonly lane: number;
}

/**
 * Laid-out edge corresponding 1:1 to `graph.edges[index]` in original input order.
 */
export interface LineageLayoutEdge {
  /** Original index in `graph.edges`. */
  readonly index: number;
  /** Original parent node index (`graph.edges[index][0]`). */
  readonly from: number;
  /** Original child node index (`graph.edges[index][1]`). */
  readonly to: number;
  /** Preserved reported link probability in `[0, 1]`, or `null` when unavailable. */
  readonly linkProbability: number | null;
  /** Preserved marginal probability in `[0, 1]`, or `null` when unavailable. */
  readonly marginalProbability: number | null;
  /** Position of this edge's family in `layout.families`. */
  readonly familyIndex: number;
  /** Original root node index for both endpoints. */
  readonly rootIndex: number;
  /** True iff `from` is a binary division parent (`nodes[from].children.length === 2`). */
  readonly isDivision: boolean;
  /** Positive source frame difference `nodes[to].frame - nodes[from].frame` (`> 1` indicates a true gap). */
  readonly frameDelta: number;
  /** True iff `frameDelta > 1` (at least one intermediate source frame has no observation on this link). */
  readonly isGap: boolean;
  /** Elapsed duration `nodes[to].seconds - nodes[from].seconds` (`> 0`). */
  readonly durationSeconds: number;
}

/**
 * Metadata for one disconnected rooted tree (or single-node isolate) in deterministic display order.
 * Disconnected families occupy strictly disjoint contiguous lane ranges `[minLane, maxLane]`.
 */
export interface LineageFamily {
  /** Zero-based position of this family in `layout.families`. */
  readonly familyIndex: number;
  /** Original node index of the family root. */
  readonly rootIndex: number;
  /** Total nodes in this family (`>= 1`; `1` for an isolate). */
  readonly nodeCount: number;
  /** Total edges in this family (`nodeCount - 1`). */
  readonly edgeCount: number;
  /** Number of terminal leaf branches in this family (`divisionCount + 1`). */
  readonly leafCount: number;
  /** Number of binary divisions in this family. */
  readonly divisionCount: number;
  /** True iff `nodeCount === 1`. */
  readonly isIsolate: boolean;
  /** Maximum division generation reached in this family (`>= 0`). */
  readonly maxGeneration: number;
  /** Earliest source frame in this family (always the root's frame). */
  readonly minFrame: number;
  /** Latest source frame reached in this family. */
  readonly maxFrame: number;
  /** Earliest elapsed seconds in this family (always the root's seconds). */
  readonly minSeconds: number;
  /** Latest elapsed seconds reached in this family. */
  readonly maxSeconds: number;
  /** Lowest lane occupied by this family (inclusive integer leaf lane). */
  readonly minLane: number;
  /** Highest lane occupied by this family (inclusive integer leaf lane). */
  readonly maxLane: number;
  /** Lane coordinate of the family root (`minLane <= rootLane <= maxLane`). */
  readonly rootLane: number;
}

/**
 * Metadata for one binary division parent, ordered deterministically by
 * `(frame asc, lane asc, familyIndex asc, parentIndex asc)`.
 */
export interface LineageDivision {
  /** Original node index of the dividing parent. */
  readonly parentIndex: number;
  /** Deterministically ordered original node indices of the two daughters `[upper, lower]`. */
  readonly children: readonly [number, number];
  /** Original indices in `graph.edges` aligned 1:1 with `children`. */
  readonly childEdgeIndices: readonly [number, number];
  /** Position of the containing family in `layout.families`. */
  readonly familyIndex: number;
  /** Original node index of the containing family root. */
  readonly rootIndex: number;
  /** Parent generation (both daughters have `generation + 1`). */
  readonly generation: number;
  /** Parent source frame. */
  readonly frame: number;
  /** Parent elapsed seconds. */
  readonly seconds: number;
  /** Parent lane coordinate (`(daughterLanes[0] + daughterLanes[1]) / 2`). */
  readonly lane: number;
  /** Daughter source frames aligned with `children`. */
  readonly daughterFrames: readonly [number, number];
  /** Daughter elapsed seconds aligned with `children`. */
  readonly daughterSeconds: readonly [number, number];
  /** Daughter lane coordinates aligned with `children`. */
  readonly daughterLanes: readonly [number, number];
}

/**
 * Global time, lane, and generation bounds across all nodes in a non-empty layout.
 */
export interface LineageBounds {
  readonly minUpstreamTime: number;
  readonly maxUpstreamTime: number;
  readonly minFrame: number;
  readonly maxFrame: number;
  readonly minSeconds: number;
  readonly maxSeconds: number;
  readonly minLane: number;
  readonly maxLane: number;
  readonly maxGeneration: number;
  readonly totalLeaves: number;
}

/**
 * Closed axis-aligned viewport window in `(seconds, lane)` layout space.
 */
export interface LineageVisibleWindow {
  readonly minSeconds: number;
  readonly maxSeconds: number;
  readonly minLane: number;
  readonly maxLane: number;
}

/**
 * Original node and edge indices intersecting a visible window, each sorted ascending.
 */
export interface LineageVisibleRange {
  readonly nodeIndices: readonly number[];
  readonly edgeIndices: readonly number[];
}

/**
 * Complete deterministic lineage layout and indexed spatial query handle.
 */
export interface LineageLayout {
  /** Upstream time index corresponding to source frame 0 (`graph.first`). */
  readonly first: number;
  /** Time axis provenance (`"explicit-elapsed-seconds"` or `"uniform-interval"`). */
  readonly timeSource: LineageTimeSource;
  /** Laid-out nodes in original `graph.nodes` order. */
  readonly nodes: readonly LineageLayoutNode[];
  /** Laid-out edges in original `graph.edges` order. */
  readonly edges: readonly LineageLayoutEdge[];
  /** Disconnected families (including isolates) in deterministic top-to-bottom order. */
  readonly families: readonly LineageFamily[];
  /** Binary division events ordered deterministically by `(frame, lane, familyIndex, parentIndex)`. */
  readonly divisions: readonly LineageDivision[];
  /** Global extent across all nodes, or `null` when `graph.nodes` is empty. */
  readonly bounds: LineageBounds | null;
  /**
   * Fast indexed visible-range query for a closed `(seconds, lane)` window.
   *
   * - Returns every original node index whose `(seconds, lane)` lies in
   *   `[minSeconds, maxSeconds] x [minLane, maxLane]`.
   * - Returns every original edge index whose axis-aligned bounding box
   *   `[from.seconds, to.seconds] x [min(from.lane, to.lane), max(from.lane, to.lane)]`
   *   intersects the closed window, preserving crossing edges even when both
   *   endpoints lie outside the window (sound for straight-line, orthogonal elbow,
   *   and monotonic Bezier connectors).
   * - Both returned index arrays are sorted ascending by original graph index.
   */
  queryVisible(window: LineageVisibleWindow): LineageVisibleRange;
}

const EMPTY_INDICES: readonly number[] = Object.freeze([]);
const RTREE_BLOCK_SIZE = 16;

interface PreliminaryFamily {
  readonly rootIndex: number;
  readonly nodeCount: number;
  readonly leafCount: number;
  readonly divisionCount: number;
  readonly maxGeneration: number;
  readonly minFrame: number;
  readonly maxFrame: number;
  readonly minSeconds: number;
  readonly maxSeconds: number;
}

/**
 * Static, iterative Sort-Tile-Recursive (STR) packed R-tree over 2D points
 * `(seconds, lane)`. Uses flat typed arrays with O(N) memory and zero recursion.
 */
class FlatPointRTree {
  private readonly count: number;
  private readonly leafIds: Int32Array;
  private readonly leafS: Float64Array;
  private readonly leafL: Float64Array;
  private readonly nodeMinS: Float64Array;
  private readonly nodeMaxS: Float64Array;
  private readonly nodeMinL: Float64Array;
  private readonly nodeMaxL: Float64Array;
  private readonly nodeChildStart: Int32Array;
  private readonly nodeChildEnd: Int32Array;
  private readonly nodeIsLeaf: Uint8Array;
  private readonly rootIndex: number;

  constructor(seconds: Float64Array, lanes: Float64Array) {
    const count = seconds.length;
    this.count = count;
    if (count === 0) {
      this.leafIds = new Int32Array(0);
      this.leafS = new Float64Array(0);
      this.leafL = new Float64Array(0);
      this.nodeMinS = new Float64Array(0);
      this.nodeMaxS = new Float64Array(0);
      this.nodeMinL = new Float64Array(0);
      this.nodeMaxL = new Float64Array(0);
      this.nodeChildStart = new Int32Array(0);
      this.nodeChildEnd = new Int32Array(0);
      this.nodeIsLeaf = new Uint8Array(0);
      this.rootIndex = -1;
      return;
    }

    const order = packStrOrder(count, seconds, lanes);
    const leafIds = new Int32Array(count);
    const leafS = new Float64Array(count);
    const leafL = new Float64Array(count);
    for (let k = 0; k < count; k++) {
      const id = order[k];
      leafIds[k] = id;
      leafS[k] = seconds[id];
      leafL[k] = lanes[id];
    }

    const levelCounts = computeLevelCounts(count);
    let totalNodes = 0;
    for (let i = 0; i < levelCounts.length; i++) {
      totalNodes += levelCounts[i];
    }

    const nodeMinS = new Float64Array(totalNodes);
    const nodeMaxS = new Float64Array(totalNodes);
    const nodeMinL = new Float64Array(totalNodes);
    const nodeMaxL = new Float64Array(totalNodes);
    const nodeChildStart = new Int32Array(totalNodes);
    const nodeChildEnd = new Int32Array(totalNodes);
    const nodeIsLeaf = new Uint8Array(totalNodes);

    const leafBlockCount = levelCounts[0];
    for (let b = 0; b < leafBlockCount; b++) {
      const start = b * RTREE_BLOCK_SIZE;
      const end = Math.min(start + RTREE_BLOCK_SIZE, count);
      let minS = leafS[start];
      let maxS = minS;
      let minL = leafL[start];
      let maxL = minL;
      for (let k = start + 1; k < end; k++) {
        const s = leafS[k];
        const l = leafL[k];
        if (s < minS) minS = s;
        if (s > maxS) maxS = s;
        if (l < minL) minL = l;
        if (l > maxL) maxL = l;
      }
      nodeMinS[b] = minS;
      nodeMaxS[b] = maxS;
      nodeMinL[b] = minL;
      nodeMaxL[b] = maxL;
      nodeChildStart[b] = start;
      nodeChildEnd[b] = end;
      nodeIsLeaf[b] = 1;
    }

    buildInternalLevels(
      levelCounts,
      nodeMinS,
      nodeMaxS,
      nodeMinL,
      nodeMaxL,
      nodeChildStart,
      nodeChildEnd,
      nodeIsLeaf,
    );

    this.leafIds = leafIds;
    this.leafS = leafS;
    this.leafL = leafL;
    this.nodeMinS = nodeMinS;
    this.nodeMaxS = nodeMaxS;
    this.nodeMinL = nodeMinL;
    this.nodeMaxL = nodeMaxL;
    this.nodeChildStart = nodeChildStart;
    this.nodeChildEnd = nodeChildEnd;
    this.nodeIsLeaf = nodeIsLeaf;
    this.rootIndex = totalNodes - 1;
  }

  query(minS: number, maxS: number, minL: number, maxL: number): number[] {
    if (this.count === 0) {
      return [];
    }
    const root = this.rootIndex;
    if (
      this.nodeMinS[root] > maxS ||
      this.nodeMaxS[root] < minS ||
      this.nodeMinL[root] > maxL ||
      this.nodeMaxL[root] < minL
    ) {
      return [];
    }

    const out: number[] = [];
    const stack: number[] = [root];
    const {
      leafIds,
      leafS,
      leafL,
      nodeMinS,
      nodeMaxS,
      nodeMinL,
      nodeMaxL,
      nodeChildStart,
      nodeChildEnd,
      nodeIsLeaf,
    } = this;

    while (stack.length > 0) {
      const idx = stack.pop()!;
      const start = nodeChildStart[idx];
      const end = nodeChildEnd[idx];
      if (nodeIsLeaf[idx] === 1) {
        for (let k = start; k < end; k++) {
          const s = leafS[k];
          const l = leafL[k];
          if (s >= minS && s <= maxS && l >= minL && l <= maxL) {
            out.push(leafIds[k]);
          }
        }
      } else {
        for (let c = start; c < end; c++) {
          if (
            nodeMinS[c] <= maxS &&
            nodeMaxS[c] >= minS &&
            nodeMinL[c] <= maxL &&
            nodeMaxL[c] >= minL
          ) {
            stack.push(c);
          }
        }
      }
    }

    out.sort(compareAscendingNumber);
    return out;
  }
}

/**
 * Static, iterative Sort-Tile-Recursive (STR) packed R-tree over 2D axis-aligned
 * edge bounding boxes `[minS, maxS] x [minL, maxL]`. Uses flat typed arrays with
 * O(E) memory and zero recursion.
 */
class FlatBoxRTree {
  private readonly count: number;
  private readonly leafIds: Int32Array;
  private readonly leafMinS: Float64Array;
  private readonly leafMaxS: Float64Array;
  private readonly leafMinL: Float64Array;
  private readonly leafMaxL: Float64Array;
  private readonly nodeMinS: Float64Array;
  private readonly nodeMaxS: Float64Array;
  private readonly nodeMinL: Float64Array;
  private readonly nodeMaxL: Float64Array;
  private readonly nodeChildStart: Int32Array;
  private readonly nodeChildEnd: Int32Array;
  private readonly nodeIsLeaf: Uint8Array;
  private readonly rootIndex: number;

  constructor(
    minS: Float64Array,
    maxS: Float64Array,
    minL: Float64Array,
    maxL: Float64Array,
  ) {
    const count = minS.length;
    this.count = count;
    if (count === 0) {
      this.leafIds = new Int32Array(0);
      this.leafMinS = new Float64Array(0);
      this.leafMaxS = new Float64Array(0);
      this.leafMinL = new Float64Array(0);
      this.leafMaxL = new Float64Array(0);
      this.nodeMinS = new Float64Array(0);
      this.nodeMaxS = new Float64Array(0);
      this.nodeMinL = new Float64Array(0);
      this.nodeMaxL = new Float64Array(0);
      this.nodeChildStart = new Int32Array(0);
      this.nodeChildEnd = new Int32Array(0);
      this.nodeIsLeaf = new Uint8Array(0);
      this.rootIndex = -1;
      return;
    }

    const midS = new Float64Array(count);
    const midL = new Float64Array(count);
    for (let i = 0; i < count; i++) {
      midS[i] = minS[i] + (maxS[i] - minS[i]) * 0.5;
      midL[i] = minL[i] + (maxL[i] - minL[i]) * 0.5;
    }

    const order = packStrOrder(count, midS, midL);
    const leafIds = new Int32Array(count);
    const leafMinS = new Float64Array(count);
    const leafMaxS = new Float64Array(count);
    const leafMinL = new Float64Array(count);
    const leafMaxL = new Float64Array(count);
    for (let k = 0; k < count; k++) {
      const id = order[k];
      leafIds[k] = id;
      leafMinS[k] = minS[id];
      leafMaxS[k] = maxS[id];
      leafMinL[k] = minL[id];
      leafMaxL[k] = maxL[id];
    }

    const levelCounts = computeLevelCounts(count);
    let totalNodes = 0;
    for (let i = 0; i < levelCounts.length; i++) {
      totalNodes += levelCounts[i];
    }

    const nodeMinS = new Float64Array(totalNodes);
    const nodeMaxS = new Float64Array(totalNodes);
    const nodeMinL = new Float64Array(totalNodes);
    const nodeMaxL = new Float64Array(totalNodes);
    const nodeChildStart = new Int32Array(totalNodes);
    const nodeChildEnd = new Int32Array(totalNodes);
    const nodeIsLeaf = new Uint8Array(totalNodes);

    const leafBlockCount = levelCounts[0];
    for (let b = 0; b < leafBlockCount; b++) {
      const start = b * RTREE_BLOCK_SIZE;
      const end = Math.min(start + RTREE_BLOCK_SIZE, count);
      let bMinS = leafMinS[start];
      let bMaxS = leafMaxS[start];
      let bMinL = leafMinL[start];
      let bMaxL = leafMaxL[start];
      for (let k = start + 1; k < end; k++) {
        if (leafMinS[k] < bMinS) bMinS = leafMinS[k];
        if (leafMaxS[k] > bMaxS) bMaxS = leafMaxS[k];
        if (leafMinL[k] < bMinL) bMinL = leafMinL[k];
        if (leafMaxL[k] > bMaxL) bMaxL = leafMaxL[k];
      }
      nodeMinS[b] = bMinS;
      nodeMaxS[b] = bMaxS;
      nodeMinL[b] = bMinL;
      nodeMaxL[b] = bMaxL;
      nodeChildStart[b] = start;
      nodeChildEnd[b] = end;
      nodeIsLeaf[b] = 1;
    }

    buildInternalLevels(
      levelCounts,
      nodeMinS,
      nodeMaxS,
      nodeMinL,
      nodeMaxL,
      nodeChildStart,
      nodeChildEnd,
      nodeIsLeaf,
    );

    this.leafIds = leafIds;
    this.leafMinS = leafMinS;
    this.leafMaxS = leafMaxS;
    this.leafMinL = leafMinL;
    this.leafMaxL = leafMaxL;
    this.nodeMinS = nodeMinS;
    this.nodeMaxS = nodeMaxS;
    this.nodeMinL = nodeMinL;
    this.nodeMaxL = nodeMaxL;
    this.nodeChildStart = nodeChildStart;
    this.nodeChildEnd = nodeChildEnd;
    this.nodeIsLeaf = nodeIsLeaf;
    this.rootIndex = totalNodes - 1;
  }

  query(minS: number, maxS: number, minL: number, maxL: number): number[] {
    if (this.count === 0) {
      return [];
    }
    const root = this.rootIndex;
    if (
      this.nodeMinS[root] > maxS ||
      this.nodeMaxS[root] < minS ||
      this.nodeMinL[root] > maxL ||
      this.nodeMaxL[root] < minL
    ) {
      return [];
    }

    const out: number[] = [];
    const stack: number[] = [root];
    const {
      leafIds,
      leafMinS,
      leafMaxS,
      leafMinL,
      leafMaxL,
      nodeMinS,
      nodeMaxS,
      nodeMinL,
      nodeMaxL,
      nodeChildStart,
      nodeChildEnd,
      nodeIsLeaf,
    } = this;

    while (stack.length > 0) {
      const idx = stack.pop()!;
      const start = nodeChildStart[idx];
      const end = nodeChildEnd[idx];
      if (nodeIsLeaf[idx] === 1) {
        for (let k = start; k < end; k++) {
          if (
            leafMinS[k] <= maxS &&
            leafMaxS[k] >= minS &&
            leafMinL[k] <= maxL &&
            leafMaxL[k] >= minL
          ) {
            out.push(leafIds[k]);
          }
        }
      } else {
        for (let c = start; c < end; c++) {
          if (
            nodeMinS[c] <= maxS &&
            nodeMaxS[c] >= minS &&
            nodeMinL[c] <= maxL &&
            nodeMaxL[c] >= minL
          ) {
            stack.push(c);
          }
        }
      }
    }

    out.sort(compareAscendingNumber);
    return out;
  }
}

function compareAscendingNumber(a: number, b: number): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function packStrOrder(count: number, keyS: Float64Array, keyL: Float64Array): Int32Array {
  const order = new Int32Array(count);
  for (let i = 0; i < count; i++) {
    order[i] = i;
  }
  if (count <= RTREE_BLOCK_SIZE) {
    return order;
  }

  order.sort((a, b) => {
    const ds = compareAscendingNumber(keyS[a], keyS[b]);
    if (ds !== 0) return ds;
    const dl = compareAscendingNumber(keyL[a], keyL[b]);
    if (dl !== 0) return dl;
    return a - b;
  });

  const leafBlockCount = Math.ceil(count / RTREE_BLOCK_SIZE);
  const blocksPerStrip = Math.ceil(Math.sqrt(leafBlockCount));
  const stripSize = blocksPerStrip * RTREE_BLOCK_SIZE;

  for (let start = 0; start < count; start += stripSize) {
    const end = Math.min(start + stripSize, count);
    if (end - start <= RTREE_BLOCK_SIZE) {
      continue;
    }
    order.subarray(start, end).sort((a, b) => {
      const dl = compareAscendingNumber(keyL[a], keyL[b]);
      if (dl !== 0) return dl;
      const ds = compareAscendingNumber(keyS[a], keyS[b]);
      if (ds !== 0) return ds;
      return a - b;
    });
  }

  return order;
}

function computeLevelCounts(itemCount: number): number[] {
  const counts: number[] = [];
  let levelCount = Math.ceil(itemCount / RTREE_BLOCK_SIZE);
  counts.push(levelCount);
  while (levelCount > 1) {
    levelCount = Math.ceil(levelCount / RTREE_BLOCK_SIZE);
    counts.push(levelCount);
  }
  return counts;
}

function buildInternalLevels(
  levelCounts: readonly number[],
  nodeMinS: Float64Array,
  nodeMaxS: Float64Array,
  nodeMinL: Float64Array,
  nodeMaxL: Float64Array,
  nodeChildStart: Int32Array,
  nodeChildEnd: Int32Array,
  nodeIsLeaf: Uint8Array,
): void {
  let prevOffset = 0;
  let prevCount = levelCounts[0];
  let currOffset = prevCount;

  for (let lvl = 1; lvl < levelCounts.length; lvl++) {
    const currCount = levelCounts[lvl];
    for (let b = 0; b < currCount; b++) {
      const start = prevOffset + b * RTREE_BLOCK_SIZE;
      const end = Math.min(start + RTREE_BLOCK_SIZE, prevOffset + prevCount);
      let bMinS = nodeMinS[start];
      let bMaxS = nodeMaxS[start];
      let bMinL = nodeMinL[start];
      let bMaxL = nodeMaxL[start];
      for (let c = start + 1; c < end; c++) {
        if (nodeMinS[c] < bMinS) bMinS = nodeMinS[c];
        if (nodeMaxS[c] > bMaxS) bMaxS = nodeMaxS[c];
        if (nodeMinL[c] < bMinL) bMinL = nodeMinL[c];
        if (nodeMaxL[c] > bMaxL) bMaxL = nodeMaxL[c];
      }
      const target = currOffset + b;
      nodeMinS[target] = bMinS;
      nodeMaxS[target] = bMaxS;
      nodeMinL[target] = bMinL;
      nodeMaxL[target] = bMaxL;
      nodeChildStart[target] = start;
      nodeChildEnd[target] = end;
      nodeIsLeaf[target] = 0;
    }
    prevOffset = currOffset;
    prevCount = currCount;
    currOffset += currCount;
  }
}

function assertFiniteNumber(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`${label} must be a finite number.`);
  }
  return value;
}

function assertSafeInteger(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    throw new Error(`${label} must be a safe integer.`);
  }
  return value;
}

function assertProbability(value: unknown, label: string): number | null {
  if (value === null) {
    return null;
  }
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) {
    throw new Error(`${label} must be null or a finite number in [0, 1].`);
  }
  return value;
}

function validateWindow(window: LineageVisibleWindow): void {
  if (window === null || typeof window !== "object") {
    throw new Error("Visible query window must be an object.");
  }
  const minS = assertFiniteNumber(window.minSeconds, "window.minSeconds");
  const maxS = assertFiniteNumber(window.maxSeconds, "window.maxSeconds");
  const minL = assertFiniteNumber(window.minLane, "window.minLane");
  const maxL = assertFiniteNumber(window.maxLane, "window.maxLane");
  if (minS > maxS) {
    throw new Error("window.minSeconds must be less than or equal to window.maxSeconds.");
  }
  if (minL > maxL) {
    throw new Error("window.minLane must be less than or equal to window.maxLane.");
  }
}

/**
 * Compute a deterministic family-tree and elapsed-time layout for an already
 * source-bound OrganoidTracker graph, along with an indexed visible-range query.
 *
 * @param graph Source-bound graph slice (`nodes`, `edges`, `first`, `interval_s`).
 * @param elapsedSeconds Optional explicit elapsed seconds indexed by zero-based
 *   SOURCE frame (`node[0] - graph.first`). Must start at `0`, contain finite
 *   numbers, be strictly increasing, and cover every node's source frame. When
 *   omitted, elapsed seconds are computed as `(node[0] - graph.first) * graph.interval_s`.
 * @returns Deterministic layout with original-order nodes/edges, family/division/bounds
 *   metadata, and a fast `queryVisible(window)` spatial query.
 * @throws Error if the graph, time axis, topology, coordinates, or probabilities are malformed.
 */
export function layoutLineages(
  graph: LineageGraphInput,
  elapsedSeconds?: readonly number[],
): LineageLayout {
  if (graph === null || typeof graph !== "object") {
    throw new Error("Lineage graph must be an object.");
  }
  const rawNodes = graph.nodes;
  const rawEdges = graph.edges;
  if (!Array.isArray(rawNodes)) {
    throw new Error("Lineage graph nodes must be an array.");
  }
  if (!Array.isArray(rawEdges)) {
    throw new Error("Lineage graph edges must be an array.");
  }

  const nodeCount = rawNodes.length;
  const edgeCount = rawEdges.length;
  if (nodeCount > MAX_LINEAGE_NODES) {
    throw new Error(`Lineage graph exceeds the ${MAX_LINEAGE_NODES} node limit.`);
  }
  if (edgeCount > MAX_LINEAGE_EDGES) {
    throw new Error(`Lineage graph exceeds the ${MAX_LINEAGE_EDGES} edge limit.`);
  }

  const first = assertSafeInteger(graph.first, "graph.first");
  const useExplicitTimes = elapsedSeconds !== undefined;
  let uniformInterval = 0;

  if (useExplicitTimes) {
    if (!Array.isArray(elapsedSeconds) || elapsedSeconds.length === 0) {
      throw new Error("elapsedSeconds must be a non-empty array starting at 0.");
    }
    const firstTime = assertFiniteNumber(elapsedSeconds[0], "elapsedSeconds[0]");
    if (firstTime !== 0) {
      throw new Error("elapsedSeconds must start at 0.");
    }
    let previous = 0;
    for (let k = 1; k < elapsedSeconds.length; k++) {
      const current = assertFiniteNumber(elapsedSeconds[k], `elapsedSeconds[${k}]`);
      if (!(current > previous)) {
        throw new Error("elapsedSeconds must be strictly increasing.");
      }
      previous = current;
    }
  } else {
    uniformInterval = assertFiniteNumber(graph.interval_s, "graph.interval_s");
    if (!(uniformInterval > 0)) {
      throw new Error("graph.interval_s must be a positive finite number.");
    }
  }

  const timeSource: LineageTimeSource = useExplicitTimes
    ? "explicit-elapsed-seconds"
    : "uniform-interval";

  // Validate nodes and compute frames and elapsed seconds.
  const upstreamTimes = new Float64Array(nodeCount);
  const frames = new Float64Array(nodeCount);
  const seconds = new Float64Array(nodeCount);
  const posX = new Float64Array(nodeCount);
  const posY = new Float64Array(nodeCount);
  const posZ = new Float64Array(nodeCount);
  const seenPositions = new Set<string>();

  for (let i = 0; i < nodeCount; i++) {
    const rawNode = rawNodes[i];
    if (!Array.isArray(rawNode) || rawNode.length !== 4) {
      throw new Error(`Node ${i} must be a 4-tuple [upstreamTime, x, y, z].`);
    }
    const upstreamTime = assertSafeInteger(rawNode[0], `Node ${i} upstreamTime`);
    const frame = upstreamTime - first;
    if (!Number.isSafeInteger(frame) || frame < 0) {
      throw new Error(
        `Node ${i} source frame (${upstreamTime} - ${first}) must be a non-negative safe integer.`,
      );
    }

    let nodeSeconds: number;
    if (useExplicitTimes) {
      if (frame >= elapsedSeconds.length) {
        throw new Error(
          `Node ${i} source frame ${frame} is outside elapsedSeconds length ${elapsedSeconds.length}.`,
        );
      }
      const explicit = elapsedSeconds[frame];
      nodeSeconds = explicit === 0 ? 0 : explicit;
    } else {
      nodeSeconds = frame === 0 ? 0 : frame * uniformInterval;
      if (!Number.isFinite(nodeSeconds)) {
        throw new Error(`Node ${i} elapsed seconds overflowed finite range.`);
      }
    }

    const x = assertFiniteNumber(rawNode[1], `Node ${i} x`);
    const y = assertFiniteNumber(rawNode[2], `Node ${i} y`);
    const z = assertFiniteNumber(rawNode[3], `Node ${i} z`);

    // String(number) is bijective for distinct finite IEEE-754 numbers and normalizes -0 to "0".
    const key = `${upstreamTime},${x},${y},${z}`;
    if (seenPositions.has(key)) {
      throw new Error(`Duplicate node position identity at node ${i} (${key}).`);
    }
    seenPositions.add(key);

    upstreamTimes[i] = upstreamTime;
    frames[i] = frame;
    seconds[i] = nodeSeconds;
    posX[i] = x;
    posY[i] = y;
    posZ[i] = z;
  }
  seenPositions.clear();

  // Validate edges and build compact fixed-degree forest adjacency.
  const parentOf = new Int32Array(nodeCount).fill(-1);
  const parentEdgeOf = new Int32Array(nodeCount).fill(-1);
  const child0 = new Int32Array(nodeCount).fill(-1);
  const child1 = new Int32Array(nodeCount).fill(-1);
  const childEdge0 = new Int32Array(nodeCount).fill(-1);
  const childEdge1 = new Int32Array(nodeCount).fill(-1);
  const childCount = new Uint8Array(nodeCount);

  const edgeFrom = new Int32Array(edgeCount);
  const edgeTo = new Int32Array(edgeCount);
  const edgeLinks = new Array<number | null>(edgeCount);
  const edgeMarginals = new Array<number | null>(edgeCount);

  for (let e = 0; e < edgeCount; e++) {
    const rawEdge = rawEdges[e];
    if (!Array.isArray(rawEdge) || rawEdge.length !== 4) {
      throw new Error(`Edge ${e} must be a 4-tuple [from, to, link, marginal].`);
    }
    const from = assertSafeInteger(rawEdge[0], `Edge ${e} from`);
    const to = assertSafeInteger(rawEdge[1], `Edge ${e} to`);
    if (from < 0 || from >= nodeCount || to < 0 || to >= nodeCount) {
      throw new Error(`Edge ${e} endpoint index (${from} -> ${to}) is out of range.`);
    }
    if (!(frames[to] > frames[from])) {
      throw new Error(
        `Edge ${e} (${from} -> ${to}) must advance strictly forward in time (${frames[from]} -> ${frames[to]}).`,
      );
    }
    if (!(seconds[to] > seconds[from])) {
      throw new Error(
        `Edge ${e} (${from} -> ${to}) must advance strictly forward in elapsed seconds (${seconds[from]} -> ${seconds[to]}).`,
      );
    }
    if (parentOf[to] !== -1) {
      throw new Error(`Node ${to} has more than one parent (edge ${e}).`);
    }
    const currentChildren = childCount[from];
    if (currentChildren >= 2) {
      throw new Error(`Node ${from} has more than two children (edge ${e}).`);
    }

    const linkProbability = assertProbability(rawEdge[2], `Edge ${e} link probability`);
    const marginalProbability = assertProbability(rawEdge[3], `Edge ${e} marginal probability`);

    parentOf[to] = from;
    parentEdgeOf[to] = e;
    if (currentChildren === 0) {
      child0[from] = to;
      childEdge0[from] = e;
      childCount[from] = 1;
    } else {
      child1[from] = to;
      childEdge1[from] = e;
      childCount[from] = 2;
    }

    edgeFrom[e] = from;
    edgeTo[e] = to;
    edgeLinks[e] = linkProbability;
    edgeMarginals[e] = marginalProbability;
  }

  // Canonical node comparator independent of input edge order (and node order).
  const compareNodeIdentity = (a: number, b: number): number => {
    const df = compareAscendingNumber(frames[a], frames[b]);
    if (df !== 0) return df;
    const dx = compareAscendingNumber(posX[a], posX[b]);
    if (dx !== 0) return dx;
    const dy = compareAscendingNumber(posY[a], posY[b]);
    if (dy !== 0) return dy;
    const dz = compareAscendingNumber(posZ[a], posZ[b]);
    if (dz !== 0) return dz;
    return a - b;
  };

  // Canonical sibling ordering for all binary divisions (edge-order independent).
  for (let u = 0; u < nodeCount; u++) {
    if (childCount[u] === 2) {
      const a = child0[u];
      const b = child1[u];
      if (compareNodeIdentity(a, b) > 0) {
        child0[u] = b;
        child1[u] = a;
        const edgeA = childEdge0[u];
        childEdge0[u] = childEdge1[u];
        childEdge1[u] = edgeA;
      }
    }
  }

  // Iterative DFS from each root to compute rootOf, generationOf, and family summaries.
  const rootOf = new Int32Array(nodeCount);
  const generationOf = new Int32Array(nodeCount);
  const stack = new Int32Array(nodeCount);
  const preliminaryFamilies: PreliminaryFamily[] = [];
  let totalVisited = 0;

  for (let r = 0; r < nodeCount; r++) {
    if (parentOf[r] !== -1) {
      continue;
    }

    let top = 0;
    stack[top++] = r;
    rootOf[r] = r;
    generationOf[r] = 0;

    let famNodeCount = 0;
    let famLeafCount = 0;
    let famDivisionCount = 0;
    let famMaxGen = 0;
    const famMinFrame = frames[r];
    let famMaxFrame = famMinFrame;
    const famMinSec = seconds[r];
    let famMaxSec = famMinSec;

    while (top > 0) {
      const u = stack[--top];
      famNodeCount++;
      totalVisited++;

      const f = frames[u];
      const s = seconds[u];
      const g = generationOf[u];
      if (f > famMaxFrame) famMaxFrame = f;
      if (s > famMaxSec) famMaxSec = s;
      if (g > famMaxGen) famMaxGen = g;

      const cc = childCount[u];
      if (cc === 0) {
        famLeafCount++;
      } else if (cc === 1) {
        const c = child0[u];
        rootOf[c] = r;
        generationOf[c] = g;
        stack[top++] = c;
      } else {
        famDivisionCount++;
        const nextGen = g + 1;
        const c1 = child1[u];
        const c0 = child0[u];
        rootOf[c1] = r;
        generationOf[c1] = nextGen;
        rootOf[c0] = r;
        generationOf[c0] = nextGen;
        stack[top++] = c1;
        stack[top++] = c0;
      }
    }

    preliminaryFamilies.push({
      rootIndex: r,
      nodeCount: famNodeCount,
      leafCount: famLeafCount,
      divisionCount: famDivisionCount,
      maxGeneration: famMaxGen,
      minFrame: famMinFrame,
      maxFrame: famMaxFrame,
      minSeconds: famMinSec,
      maxSeconds: famMaxSec,
    });
  }

  if (totalVisited !== nodeCount) {
    throw new Error("Lineage graph must be an acyclic directed forest.");
  }

  // Deterministic family ordering independent of input edge order.
  preliminaryFamilies.sort((a, b) => {
    const dStart = a.minFrame - b.minFrame;
    if (dStart !== 0) return dStart;
    const dLeaves = b.leafCount - a.leafCount;
    if (dLeaves !== 0) return dLeaves;
    const dNodes = b.nodeCount - a.nodeCount;
    if (dNodes !== 0) return dNodes;
    const dEnd = b.maxFrame - a.maxFrame;
    if (dEnd !== 0) return dEnd;
    return compareNodeIdentity(a.rootIndex, b.rootIndex);
  });

  // Iterative post-order DFS to assign familyIndex and lane coordinates.
  // Disconnected families occupy strictly disjoint integer leaf lane ranges.
  const laneOf = new Float64Array(nodeCount);
  const familyOf = new Int32Array(nodeCount);
  const visitState = new Uint8Array(nodeCount);
  const families: LineageFamily[] = new Array(preliminaryFamilies.length);
  let nextLane = 0;

  for (let famIdx = 0; famIdx < preliminaryFamilies.length; famIdx++) {
    const prelim = preliminaryFamilies[famIdx];
    const familyMinLane = nextLane;
    let top = 0;
    stack[top++] = prelim.rootIndex;

    while (top > 0) {
      const u = stack[top - 1];
      if (visitState[u] === 0) {
        visitState[u] = 1;
        familyOf[u] = famIdx;
        const cc = childCount[u];
        if (cc === 0) {
          laneOf[u] = nextLane++;
          top--;
        } else if (cc === 1) {
          stack[top++] = child0[u];
        } else {
          // Push child1 first so child0 is visited first and receives lower lanes.
          stack[top++] = child1[u];
          stack[top++] = child0[u];
        }
      } else {
        top--;
        if (childCount[u] === 1) {
          laneOf[u] = laneOf[child0[u]];
        } else {
          laneOf[u] = (laneOf[child0[u]] + laneOf[child1[u]]) / 2;
        }
      }
    }

    const familyMaxLane = nextLane - 1;
    families[famIdx] = {
      familyIndex: famIdx,
      rootIndex: prelim.rootIndex,
      nodeCount: prelim.nodeCount,
      edgeCount: prelim.nodeCount - 1,
      leafCount: prelim.leafCount,
      divisionCount: prelim.divisionCount,
      isIsolate: prelim.nodeCount === 1,
      maxGeneration: prelim.maxGeneration,
      minFrame: prelim.minFrame,
      maxFrame: prelim.maxFrame,
      minSeconds: prelim.minSeconds,
      maxSeconds: prelim.maxSeconds,
      minLane: familyMinLane,
      maxLane: familyMaxLane,
      rootLane: laneOf[prelim.rootIndex],
    };
  }

  // Materialize original-order nodes, global bounds, and division records.
  const nodes: LineageLayoutNode[] = new Array(nodeCount);
  const divisions: LineageDivision[] = [];

  let minUpstreamTime = Infinity;
  let maxUpstreamTime = -Infinity;
  let minFrame = Infinity;
  let maxFrame = -Infinity;
  let minSeconds = Infinity;
  let maxSeconds = -Infinity;
  let minLane = Infinity;
  let maxLane = -Infinity;
  let maxGeneration = 0;

  for (let i = 0; i < nodeCount; i++) {
    const cc = childCount[i];
    const children: readonly number[] =
      cc === 0 ? EMPTY_INDICES : cc === 1 ? [child0[i]] : [child0[i], child1[i]];
    const childEdgeIndices: readonly number[] =
      cc === 0 ? EMPTY_INDICES : cc === 1 ? [childEdge0[i]] : [childEdge0[i], childEdge1[i]];

    const uTime = upstreamTimes[i];
    const f = frames[i];
    const s = seconds[i];
    const l = laneOf[i];
    const g = generationOf[i];
    const famIdx = familyOf[i];
    const rootIdx = rootOf[i];

    if (uTime < minUpstreamTime) minUpstreamTime = uTime;
    if (uTime > maxUpstreamTime) maxUpstreamTime = uTime;
    if (f < minFrame) minFrame = f;
    if (f > maxFrame) maxFrame = f;
    if (s < minSeconds) minSeconds = s;
    if (s > maxSeconds) maxSeconds = s;
    if (l < minLane) minLane = l;
    if (l > maxLane) maxLane = l;
    if (g > maxGeneration) maxGeneration = g;

    nodes[i] = {
      index: i,
      upstreamTime: uTime,
      frame: f,
      seconds: s,
      position: [posX[i], posY[i], posZ[i]],
      parentIndex: parentOf[i] === -1 ? null : parentOf[i],
      parentEdgeIndex: parentEdgeOf[i] === -1 ? null : parentEdgeOf[i],
      children,
      childEdgeIndices,
      rootIndex: rootIdx,
      familyIndex: famIdx,
      generation: g,
      lane: l,
    };

    if (cc === 2) {
      const c0 = child0[i];
      const c1 = child1[i];
      divisions.push({
        parentIndex: i,
        children: [c0, c1],
        childEdgeIndices: [childEdge0[i], childEdge1[i]],
        familyIndex: famIdx,
        rootIndex: rootIdx,
        generation: g,
        frame: f,
        seconds: s,
        lane: l,
        daughterFrames: [frames[c0], frames[c1]],
        daughterSeconds: [seconds[c0], seconds[c1]],
        daughterLanes: [laneOf[c0], laneOf[c1]],
      });
    }
  }

  divisions.sort((a, b) => {
    const df = a.frame - b.frame;
    if (df !== 0) return df;
    const dl = a.lane - b.lane;
    if (dl !== 0) return dl;
    const dfam = a.familyIndex - b.familyIndex;
    if (dfam !== 0) return dfam;
    return a.parentIndex - b.parentIndex;
  });

  // Materialize original-order edges and build edge AABBs for spatial indexing.
  const edges: LineageLayoutEdge[] = new Array(edgeCount);
  const edgeMinS = new Float64Array(edgeCount);
  const edgeMaxS = new Float64Array(edgeCount);
  const edgeMinL = new Float64Array(edgeCount);
  const edgeMaxL = new Float64Array(edgeCount);

  for (let e = 0; e < edgeCount; e++) {
    const from = edgeFrom[e];
    const to = edgeTo[e];
    const fromSec = seconds[from];
    const toSec = seconds[to];
    const fromLane = laneOf[from];
    const toLane = laneOf[to];
    const frameDelta = frames[to] - frames[from];

    edges[e] = {
      index: e,
      from,
      to,
      linkProbability: edgeLinks[e],
      marginalProbability: edgeMarginals[e],
      familyIndex: familyOf[from],
      rootIndex: rootOf[from],
      isDivision: childCount[from] === 2,
      frameDelta,
      isGap: frameDelta > 1,
      durationSeconds: toSec - fromSec,
    };

    edgeMinS[e] = fromSec;
    edgeMaxS[e] = toSec;
    if (fromLane <= toLane) {
      edgeMinL[e] = fromLane;
      edgeMaxL[e] = toLane;
    } else {
      edgeMinL[e] = toLane;
      edgeMaxL[e] = fromLane;
    }
  }

  const bounds: LineageBounds | null =
    nodeCount === 0
      ? null
      : {
          minUpstreamTime,
          maxUpstreamTime,
          minFrame,
          maxFrame,
          minSeconds,
          maxSeconds,
          minLane,
          maxLane,
          maxGeneration,
          totalLeaves: nextLane,
        };

  const nodeIndex = new FlatPointRTree(seconds, laneOf);
  const edgeIndex = new FlatBoxRTree(edgeMinS, edgeMaxS, edgeMinL, edgeMaxL);

  return {
    first,
    timeSource,
    nodes,
    edges,
    families,
    divisions,
    bounds,
    queryVisible(window: LineageVisibleWindow): LineageVisibleRange {
      validateWindow(window);
      if (nodeCount === 0) {
        return { nodeIndices: EMPTY_INDICES, edgeIndices: EMPTY_INDICES };
      }
      return {
        nodeIndices: nodeIndex.query(
          window.minSeconds,
          window.maxSeconds,
          window.minLane,
          window.maxLane,
        ),
        edgeIndices: edgeIndex.query(
          window.minSeconds,
          window.maxSeconds,
          window.minLane,
          window.maxLane,
        ),
      };
    },
  };
}
