import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import type {
  LineageBounds,
  LineageFamily,
  LineageLayout,
  LineageLayoutEdge,
  LineageLayoutNode,
  LineageVisibleWindow,
} from "./layout";
import "./LineageTree.css";

export interface LineageTreeProps {
  layout: LineageLayout;
  selectedNode: number | null;
  selectedEdge: number | null;
  onSelectNode: (nodeIndex: number) => void;
  onSelectEdge: (edgeIndex: number) => void;
  acceptedEdges?: ReadonlySet<number>;
}

interface Viewport {
  minSeconds: number;
  maxSeconds: number;
  minLane: number;
  maxLane: number;
}

interface StageSize {
  width: number;
  height: number;
}

interface TimeTick {
  seconds: number;
  x: number;
  label: string;
}

interface ResolvedTheme {
  surface1: string;
  surface2: string;
  ink: string;
  inkSecondary: string;
  inkMuted: string;
  mineral: string;
  mineralBright: string;
  mineralWash: string;
  actionBackground: string;
  actionForeground: string;
  processing: string;
  warning: string;
  line: string;
  lineStrong: string;
  focus: string;
}

type HoverTarget =
  | { kind: "node"; index: number }
  | { kind: "edge"; index: number }
  | null;

const FALLBACK_WIDTH = 640;
const FALLBACK_HEIGHT = 280;
const PAD_LEFT = 16;
const PAD_RIGHT = 16;
const PAD_TOP = 14;
const PAD_BOTTOM = 14;
const NODE_HIT_RADIUS_PX = 10;
const EDGE_HIT_DISTANCE_PX = 7;
const DRAG_THRESHOLD_PX = 4;
const ZOOM_STEP_FACTOR = 0.7;
const MIN_SPAN_SECONDS = 1e-6;
const MIN_SPAN_LANES = 0.6;
const UNCERTAIN_PROB_THRESHOLD = 0.99;

// Strict per-frame geometry and hit-test caps keep 50k+ forests responsive.
const MAX_DRAW_EDGES = 5000;
const MAX_DRAW_NODES = 3500;
const MAX_HIT_CANDIDATES = 2500;

const DEFAULT_THEME: ResolvedTheme = {
  surface1: "#171916",
  surface2: "#1b1e1a",
  ink: "#f1eee6",
  inkSecondary: "#bdc0b7",
  inkMuted: "#92998f",
  mineral: "#72aea4",
  mineralBright: "#91c9bf",
  mineralWash: "rgba(114, 174, 164, 0.12)",
  actionBackground: "#68b9ab",
  actionForeground: "#10201d",
  processing: "#79cbd8",
  warning: "#d7b373",
  line: "rgba(244, 240, 228, 0.085)",
  lineStrong: "rgba(244, 240, 228, 0.14)",
  focus: "#91c9bf",
};

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function readCssToken(styles: CSSStyleDeclaration | null, name: string, fallback: string): string {
  if (!styles) return fallback;
  const value = styles.getPropertyValue(name).trim();
  return value || fallback;
}

function resolveTheme(element: HTMLElement | null): ResolvedTheme {
  if (!element || typeof window === "undefined" || typeof window.getComputedStyle !== "function") {
    return DEFAULT_THEME;
  }
  const styles = window.getComputedStyle(element);
  return {
    surface1: readCssToken(styles, "--surface-1", DEFAULT_THEME.surface1),
    surface2: readCssToken(styles, "--surface-2", DEFAULT_THEME.surface2),
    ink: readCssToken(styles, "--ink", DEFAULT_THEME.ink),
    inkSecondary: readCssToken(styles, "--ink-secondary", DEFAULT_THEME.inkSecondary),
    inkMuted: readCssToken(styles, "--ink-muted", DEFAULT_THEME.inkMuted),
    mineral: readCssToken(styles, "--mineral", DEFAULT_THEME.mineral),
    mineralBright: readCssToken(styles, "--mineral-bright", DEFAULT_THEME.mineralBright),
    mineralWash: readCssToken(styles, "--mineral-wash", DEFAULT_THEME.mineralWash),
    actionBackground: readCssToken(styles, "--action-background", DEFAULT_THEME.actionBackground),
    actionForeground: readCssToken(styles, "--action-foreground", DEFAULT_THEME.actionForeground),
    processing: readCssToken(styles, "--processing", DEFAULT_THEME.processing),
    warning: readCssToken(styles, "--warning", DEFAULT_THEME.warning),
    line: readCssToken(styles, "--line", DEFAULT_THEME.line),
    lineStrong: readCssToken(styles, "--line-strong", DEFAULT_THEME.lineStrong),
    focus: readCssToken(styles, "--focus", DEFAULT_THEME.focus),
  };
}

function computeFullViewport(bounds: LineageBounds | null): Viewport | null {
  if (!bounds) return null;
  const rawSpanS = bounds.maxSeconds - bounds.minSeconds;
  const padS = rawSpanS > 0 ? Math.max(rawSpanS * 0.05, 1e-6) : 0.5;
  const rawSpanL = bounds.maxLane - bounds.minLane;
  const padL = rawSpanL > 0 ? Math.max(0.65, rawSpanL * 0.07) : 0.8;
  return {
    minSeconds: bounds.minSeconds - padS,
    maxSeconds: bounds.maxSeconds + padS,
    minLane: bounds.minLane - padL,
    maxLane: bounds.maxLane + padL,
  };
}

function computeFamilyViewport(family: LineageFamily, bounds: LineageBounds): Viewport {
  const rawSpanS = family.maxSeconds - family.minSeconds;
  const fallbackSpanS = Math.max(bounds.maxSeconds - bounds.minSeconds, 1);
  const padS = rawSpanS > 0 ? Math.max(rawSpanS * 0.06, 1e-6) : Math.min(0.5, fallbackSpanS * 0.25);
  const rawSpanL = family.maxLane - family.minLane;
  const padL = rawSpanL > 0 ? Math.max(0.65, rawSpanL * 0.1) : 0.8;
  return {
    minSeconds: family.minSeconds - padS,
    maxSeconds: family.maxSeconds + padS,
    minLane: family.minLane - padL,
    maxLane: family.maxLane + padL,
  };
}

function boundsCompatibleForViewport(
  prev: LineageBounds | null,
  next: LineageBounds,
): boolean {
  if (!prev) return false;
  const prevSpanS = prev.maxSeconds - prev.minSeconds;
  const nextSpanS = next.maxSeconds - next.minSeconds;
  const prevSpanL = prev.maxLane - prev.minLane;
  const nextSpanL = next.maxLane - next.minLane;
  if ((prevSpanS === 0) !== (nextSpanS === 0)) return false;
  if (prevSpanS > 0 && (nextSpanS / prevSpanS > 2.5 || prevSpanS / nextSpanS > 2.5)) return false;
  if (prevSpanL > 0 && nextSpanL > 0 && (nextSpanL / prevSpanL > 2.5 || prevSpanL / nextSpanL > 2.5)) {
    return false;
  }
  return (
    prev.maxSeconds >= next.minSeconds &&
    prev.minSeconds <= next.maxSeconds &&
    prev.maxLane >= next.minLane &&
    prev.minLane <= next.maxLane
  );
}

function viewportsOverlap(a: Viewport, bounds: LineageBounds): boolean {
  return (
    a.maxSeconds >= bounds.minSeconds &&
    a.minSeconds <= bounds.maxSeconds &&
    a.maxLane >= bounds.minLane &&
    a.minLane <= bounds.maxLane
  );
}

function normalizeViewport(view: Viewport, bounds: LineageBounds): Viewport {
  const fullSpanS = Math.max(bounds.maxSeconds - bounds.minSeconds, 1);
  const fullSpanL = Math.max(bounds.maxLane - bounds.minLane, 1);
  const maxSpanS = Math.max(fullSpanS * 4, 4);
  const maxSpanL = Math.max(fullSpanL * 4, 6);

  let spanS = view.maxSeconds - view.minSeconds;
  if (!Number.isFinite(spanS) || spanS <= 0) spanS = fullSpanS;
  spanS = clamp(spanS, MIN_SPAN_SECONDS, maxSpanS);

  let spanL = view.maxLane - view.minLane;
  if (!Number.isFinite(spanL) || spanL <= 0) spanL = fullSpanL;
  spanL = clamp(spanL, MIN_SPAN_LANES, maxSpanL);

  const centerS = (view.minSeconds + view.maxSeconds) / 2;
  const centerL = (view.minLane + view.maxLane) / 2;
  const minCenterS = bounds.minSeconds - spanS * 0.45;
  const maxCenterS = bounds.maxSeconds + spanS * 0.45;
  const minCenterL = bounds.minLane - spanL * 0.45;
  const maxCenterL = bounds.maxLane + spanL * 0.45;

  const clampedCenterS = Number.isFinite(centerS)
    ? clamp(centerS, minCenterS, maxCenterS)
    : (bounds.minSeconds + bounds.maxSeconds) / 2;
  const clampedCenterL = Number.isFinite(centerL)
    ? clamp(centerL, minCenterL, maxCenterL)
    : (bounds.minLane + bounds.maxLane) / 2;

  return {
    minSeconds: clampedCenterS - spanS / 2,
    maxSeconds: clampedCenterS + spanS / 2,
    minLane: clampedCenterL - spanL / 2,
    maxLane: clampedCenterL + spanL / 2,
  };
}

function ensureBoxInViewport(
  view: Viewport,
  bounds: LineageBounds,
  targetMinS: number,
  targetMaxS: number,
  targetMinL: number,
  targetMaxL: number,
): Viewport {
  let spanS = view.maxSeconds - view.minSeconds;
  let spanL = view.maxLane - view.minLane;
  const marginS = spanS * 0.08;
  const marginL = spanL * 0.08;

  const insideS =
    targetMinS >= view.minSeconds + marginS && targetMaxS <= view.maxSeconds - marginS;
  const insideL =
    targetMinL >= view.minLane + marginL && targetMaxL <= view.maxLane - marginL;

  if (insideS && insideL) {
    return view;
  }

  let nextMinS = view.minSeconds;
  let nextMaxS = view.maxSeconds;
  if (!insideS) {
    const targetSpanS = targetMaxS - targetMinS;
    if (targetSpanS > spanS * 0.8) {
      spanS = Math.max(targetSpanS * 1.25, MIN_SPAN_SECONDS);
    }
    const centerS = (targetMinS + targetMaxS) / 2;
    nextMinS = centerS - spanS / 2;
    nextMaxS = centerS + spanS / 2;
  }

  let nextMinL = view.minLane;
  let nextMaxL = view.maxLane;
  if (!insideL) {
    const targetSpanL = targetMaxL - targetMinL;
    if (targetSpanL > spanL * 0.8) {
      spanL = Math.max(targetSpanL * 1.25, MIN_SPAN_LANES);
    }
    const centerL = (targetMinL + targetMaxL) / 2;
    nextMinL = centerL - spanL / 2;
    nextMaxL = centerL + spanL / 2;
  }

  return normalizeViewport(
    { minSeconds: nextMinS, maxSeconds: nextMaxS, minLane: nextMinL, maxLane: nextMaxL },
    bounds,
  );
}

function formatTimeUnit(seconds: number, unitScale: number, unitLabel: string, decimals: number): string {
  const cleanZero = Object.is(seconds, -0) || Math.abs(seconds) < 1e-12 * unitScale;
  if (cleanZero) return "0 s";
  const scaled = seconds / unitScale;
  const rounded = Number(scaled.toFixed(decimals));
  const valueStr = Object.is(rounded, -0) ? "0" : String(rounded);
  return `${valueStr} ${unitLabel}`;
}

function formatElapsed(seconds: number): string {
  if (!Number.isFinite(seconds)) return "unavailable";
  const abs = Math.abs(seconds);
  if (abs === 0) return "0 s";
  if (abs >= 3600) return `${Number((seconds / 3600).toPrecision(6))} h`;
  if (abs >= 60) return `${Number((seconds / 60).toPrecision(6))} min`;
  if (abs < 1e-3) return `${Number((seconds * 1e6).toPrecision(5))} µs`;
  if (abs < 1) return `${Number((seconds * 1e3).toPrecision(5))} ms`;
  return `${Number(seconds.toPrecision(5))} s`;
}

function formatProbability(value: number | null): string {
  if (value === null) return "unavailable";
  if (value === 0) return "0";
  if (value === 1) return "1";
  return String(Number(value.toPrecision(4)));
}

function computeTimeTicks(
  view: Viewport | null,
  bounds: LineageBounds | null,
  plotWidth: number,
): TimeTick[] {
  if (!view || !bounds || plotWidth <= 0) return [];
  const span = view.maxSeconds - view.minSeconds;
  if (!(span > 0)) return [];

  const toX = (sec: number) => PAD_LEFT + ((sec - view.minSeconds) / span) * plotWidth;

  if (bounds.minSeconds === bounds.maxSeconds) {
    const x = toX(bounds.minSeconds);
    if (x < PAD_LEFT - 24 || x > PAD_LEFT + plotWidth + 24) return [];
    return [{ seconds: bounds.minSeconds, x, label: formatElapsed(bounds.minSeconds) }];
  }

  const minTickS = bounds.minSeconds >= 0 ? Math.max(0, view.minSeconds) : view.minSeconds;
  const maxTickS = view.maxSeconds;
  if (!(maxTickS > minTickS)) {
    const x = toX(bounds.minSeconds);
    return [{ seconds: bounds.minSeconds, x, label: formatElapsed(bounds.minSeconds) }];
  }

  const maxTicks = clamp(Math.floor(plotWidth / 86), 2, 14);
  const minPixelGap = 70;
  const rawStep = (maxTickS - minTickS) / maxTicks;
  const minStepForPixels = (minPixelGap / plotWidth) * span;
  const targetStep = Math.max(rawStep, minStepForPixels, 1e-9);

  const exp = Math.floor(Math.log10(targetStep));
  const base = Math.pow(10, exp);
  const multipliers = [1, 2, 2.5, 5, 10];
  let step = base * 10;
  for (let i = 0; i < multipliers.length; i++) {
    const candidate = multipliers[i] * base;
    if (candidate >= targetStep - 1e-12 * targetStep) {
      step = candidate;
      break;
    }
  }

  // Choose natural minute/hour/day intervals before positioning the ticks.
  // Dividing second ticks by sixty after the fact creates rounded, uneven labels.
  if (targetStep >= 12) {
    const intervals = [15, 30, 60, 120, 180, 300, 600, 900, 1200, 1800,
      3600, 7200, 10800, 14400, 21600, 43200, 86400, 172800, 259200, 604800];
    step = intervals.find(seconds => seconds >= targetStep) ??
      Math.ceil(targetStep / 604800) * 604800;
  }

  const firstIndex = Math.ceil((minTickS - 1e-9 * step) / step);
  const lastIndex = Math.floor((maxTickS + 1e-9 * step) / step);
  const rawValues: number[] = [];
  for (let k = firstIndex; k <= lastIndex && rawValues.length < 24; k++) {
    const v = Math.abs(k * step) < 1e-12 * step ? 0 : k * step;
    if (bounds.minSeconds >= 0 && v < 0) continue;
    rawValues.push(v);
  }

  if (rawValues.length === 0) {
    const mid = clamp((minTickS + maxTickS) / 2, bounds.minSeconds, bounds.maxSeconds);
    const x = toX(mid);
    return [{ seconds: mid, x, label: formatElapsed(mid) }];
  }

  let maxAbs = 0;
  for (let i = 0; i < rawValues.length; i++) {
    const a = Math.abs(rawValues[i]);
    if (a > maxAbs) maxAbs = a;
  }

  let unitScale = 1;
  let unitLabel = "s";
  if (step >= 86400) {
    unitScale = 86400;
    unitLabel = "d";
  } else if (step >= 1800) {
    unitScale = 3600;
    unitLabel = "h";
  } else if (step >= 60) {
    unitScale = 60;
    unitLabel = "min";
  } else if (maxAbs > 0 && maxAbs < 1e-3) {
    unitScale = 1e-6;
    unitLabel = "µs";
  } else if (maxAbs > 0 && maxAbs < 1) {
    unitScale = 1e-3;
    unitLabel = "ms";
  }

  const stepInUnit = step / unitScale;
  // Preserve fractional steps such as 2.5 s and 0.25 ms.
  let decimals = 0;
  while (decimals < 9 && Math.abs(stepInUnit - Number(stepInUnit.toFixed(decimals))) > 1e-8 * stepInUnit) {
    decimals++;
  }

  const ticks: TimeTick[] = [];
  let lastX = -Infinity;
  const seenLabels = new Set<string>();
  for (let i = 0; i < rawValues.length; i++) {
    const sec = rawValues[i];
    const x = toX(sec);
    if (x < PAD_LEFT - 4 || x > PAD_LEFT + plotWidth + 4) continue;
    if (x - lastX < 56) continue;
    const label = formatTimeUnit(sec, unitScale, unitLabel, decimals);
    if (seenLabels.has(label)) continue;
    seenLabels.add(label);
    ticks.push({ seconds: sec, x, label });
    lastX = x;
  }

  return ticks;
}

function pointToSegmentDistanceSq(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-9) {
    const ex = px - x1;
    const ey = py - y1;
    return ex * ex + ey * ey;
  }
  const t = clamp(((px - x1) * dx + (py - y1) * dy) / lenSq, 0, 1);
  const cx = x1 + t * dx;
  const cy = y1 + t * dy;
  const ex = px - cx;
  const ey = py - cy;
  return ex * ex + ey * ey;
}

function pointToElbowDistanceSq(
  px: number,
  py: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): number {
  const horiz = pointToSegmentDistanceSq(px, py, x0, y1, x1, y1);
  if (Math.abs(y1 - y0) <= 1e-6) return horiz;
  const vert = pointToSegmentDistanceSq(px, py, x0, y0, x0, y1);
  return vert < horiz ? vert : horiz;
}

function edgeHasMissingProbability(edge: LineageLayoutEdge): boolean {
  return edge.linkProbability === null || edge.marginalProbability === null;
}

function edgeHasUncertainProbability(edge: LineageLayoutEdge): boolean {
  return (
    (edge.linkProbability !== null && edge.linkProbability < UNCERTAIN_PROB_THRESHOLD) ||
    (edge.marginalProbability !== null && edge.marginalProbability < UNCERTAIN_PROB_THRESHOLD)
  );
}

function describeNodeRole(node: LineageLayoutNode): string {
  if (node.parentIndex === null && node.children.length === 0) return "Isolate";
  if (node.children.length === 2) return node.parentIndex === null ? "Root division" : "Division parent";
  if (node.parentIndex === null) return "Family root";
  if (node.children.length === 0) return "Leaf";
  return "Observation";
}

function describeSelection(
  layout: LineageLayout,
  selectedNode: number | null,
  selectedEdge: number | null,
  acceptedEdges: ReadonlySet<number> | undefined,
  downsampled: boolean,
): string {
  if (layout.nodes.length === 0 || !layout.bounds) {
    return "No lineage tracks in this view.";
  }

  const parts: string[] = [];

  if (selectedNode !== null) {
    const node = layout.nodes[selectedNode];
    const role = describeNodeRole(node);
    const daughters =
      node.children.length === 2
        ? " · 2 daughters"
        : node.children.length === 1
          ? " · 1 child"
          : "";
    parts.push(
      `Node ${node.index + 1} (${role}) · Family ${node.familyIndex + 1} · t ${formatElapsed(node.seconds)} · frame ${node.frame + 1} (u${node.upstreamTime}) · gen ${node.generation + 1}${daughters}`,
    );
  }

  if (selectedEdge !== null) {
    const edge = layout.edges[selectedEdge];
    const tags: string[] = [];
    if (edge.isDivision) tags.push("Division");
    if (edge.isGap) {
      const missing = edge.frameDelta - 1;
      tags.push(`Gap (${missing} missing ${missing === 1 ? "frame" : "frames"})`);
    }
    if (acceptedEdges?.has(edge.index)) tags.push("Accepted");
    if (edgeHasMissingProbability(edge)) {
      tags.push("Missing probability");
    } else if (edgeHasUncertainProbability(edge)) {
      tags.push("Probability below 0.99");
    }
    const tagStr = tags.length > 0 ? ` · ${tags.join(" · ")}` : "";
    parts.push(
      `Link ${edge.index + 1} (${edge.from + 1} → ${edge.to + 1}) · Δ${formatElapsed(edge.durationSeconds)}${tagStr} · link ${formatProbability(edge.linkProbability)} · marginal ${formatProbability(edge.marginalProbability)}`,
    );
  }

  if (parts.length === 0) {
    const timeLabel =
      layout.timeSource === "explicit-elapsed-seconds" ? "explicit elapsed time" : "uniform interval";
    parts.push(
      `${layout.families.length} ${layout.families.length === 1 ? "family" : "families"} · ${layout.nodes.length} ${layout.nodes.length === 1 ? "node" : "nodes"} · ${layout.edges.length} ${layout.edges.length === 1 ? "link" : "links"} · ${layout.divisions.length} ${layout.divisions.length === 1 ? "division" : "divisions"} · ${timeLabel}`,
    );
  }

  if (downsampled) {
    parts.push("Overview sampling active — zoom in for full detail");
  }

  return parts.join(" | ");
}

function findFirstFamilyAtOrAfterLane(families: readonly LineageFamily[], minLane: number): number {
  let lo = 0;
  let hi = families.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (families[mid].maxLane < minLane) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

function drawEdgeStroke(
  ctx: CanvasRenderingContext2D,
  edge: LineageLayoutEdge,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  theme: ResolvedTheme,
  isSelected: boolean,
  isHovered: boolean,
  isAccepted: boolean,
  dimmed: boolean,
): void {
  const hasMissing = edgeHasMissingProbability(edge);
  const isUncertain = edgeHasUncertainProbability(edge);
  const isGap = edge.isGap;

  let strokeColor = theme.inkSecondary;
  let lineWidth = 1.5;
  let dash: number[] = [];

  if (isAccepted) {
    strokeColor = theme.mineralBright;
    lineWidth = 2.4;
  } else if (isGap || hasMissing || isUncertain) {
    strokeColor = theme.warning;
    lineWidth = 1.65;
  } else if (!dimmed) {
    strokeColor = theme.ink;
  }

  if (isGap) {
    dash = [7, 5];
  } else if (hasMissing) {
    dash = [2, 3.5];
  } else if (isUncertain) {
    dash = [5, 3];
  }

  const traceElbow = () => {
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    if (Math.abs(y1 - y0) > 0.25) {
      ctx.lineTo(x0, y1);
    }
    ctx.lineTo(x1, y1);
  };

  ctx.save();
  ctx.globalAlpha = dimmed ? 0.34 : 1;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  if (isSelected || isHovered) {
    ctx.save();
    ctx.setLineDash([]);
    ctx.strokeStyle = isSelected ? theme.actionBackground : theme.inkMuted;
    ctx.globalAlpha = isSelected ? 0.32 : 0.22;
    ctx.lineWidth = isSelected ? 6.5 : 4.5;
    traceElbow();
    ctx.stroke();
    ctx.restore();
  }

  ctx.setLineDash(dash);
  ctx.strokeStyle = isSelected ? theme.actionBackground : strokeColor;
  ctx.lineWidth = isSelected ? Math.max(2.6, lineWidth + 0.5) : lineWidth;
  traceElbow();
  ctx.stroke();

  // Non-color geometric markers on horizontal segment when legible.
  const segLen = x1 - x0;
  const midX = (x0 + x1) / 2;
  ctx.setLineDash([]);

  if (isGap && segLen >= 16) {
    // Double-slash break glyph "//" indicates missing intermediate frames without interpolation.
    ctx.fillStyle = theme.surface1;
    ctx.fillRect(midX - 5, y1 - 5, 10, 10);
    ctx.strokeStyle = isSelected ? theme.actionBackground : isAccepted ? theme.mineralBright : theme.warning;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(midX - 3.5, y1 + 4);
    ctx.lineTo(midX - 0.5, y1 - 4);
    ctx.moveTo(midX + 0.5, y1 + 4);
    ctx.lineTo(midX + 3.5, y1 - 4);
    ctx.stroke();
  } else if (hasMissing && segLen >= 22) {
    // Hollow open circle indicates missing/unavailable probability.
    ctx.fillStyle = theme.surface1;
    ctx.strokeStyle = isSelected ? theme.actionBackground : theme.warning;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.arc(midX, y1, 2.8, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  } else if (isUncertain && segLen >= 22) {
    // Hollow small diamond indicates low reported finite probability (< 0.99, including 0).
    ctx.fillStyle = theme.surface1;
    ctx.strokeStyle = isSelected ? theme.actionBackground : theme.warning;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(midX, y1 - 3.4);
    ctx.lineTo(midX + 3.4, y1);
    ctx.lineTo(midX, y1 + 3.4);
    ctx.lineTo(midX - 3.4, y1);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }

  if (isAccepted && segLen >= 22) {
    // Crisp checkmark glyph distinguishes accepted links without relying only on color.
    const checkX = isGap ? midX + 11 : hasMissing || isUncertain ? midX + 10 : midX;
    if (checkX < x1 - 7 && checkX > x0 + 7) {
      const checkY = y1 - 6.5;
      ctx.strokeStyle = isSelected ? theme.actionBackground : theme.mineralBright;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(checkX - 3, checkY);
      ctx.lineTo(checkX - 0.8, checkY + 2.4);
      ctx.lineTo(checkX + 3.4, checkY - 2.4);
      ctx.stroke();
    }
  }

  ctx.restore();
}

function drawNodeGlyph(
  ctx: CanvasRenderingContext2D,
  node: LineageLayoutNode,
  x: number,
  y: number,
  baseR: number,
  theme: ResolvedTheme,
  isSelected: boolean,
  isHovered: boolean,
  dimmed: boolean,
): void {
  const isDivision = node.children.length === 2;
  const isRoot = node.parentIndex === null;
  const isIsolate = isRoot && node.children.length === 0;

  ctx.save();
  ctx.globalAlpha = dimmed && !isSelected && !isHovered ? 0.36 : 1;

  if (isSelected) {
    ctx.strokeStyle = theme.focus;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(x, y, baseR + 5.2, 0, Math.PI * 2);
    ctx.stroke();

    ctx.fillStyle = theme.surface1;
    ctx.beginPath();
    ctx.arc(x, y, baseR + 3.2, 0, Math.PI * 2);
    ctx.fill();
  } else if (isHovered) {
    ctx.strokeStyle = theme.ink;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.arc(x, y, baseR + 3.6, 0, Math.PI * 2);
    ctx.stroke();
  }

  const r = isSelected ? baseR + 1.1 : baseR;
  const fill = isSelected
    ? theme.actionBackground
    : isDivision
      ? theme.processing
      : isRoot
        ? theme.ink
        : dimmed
          ? theme.inkMuted
          : theme.inkSecondary;

  if (isDivision) {
    const dr = r + 1.4;
    ctx.fillStyle = fill;
    ctx.strokeStyle = theme.surface1;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(x, y - dr);
    ctx.lineTo(x + dr, y);
    ctx.lineTo(x, y + dr);
    ctx.lineTo(x - dr, y);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  } else if (isIsolate) {
    const half = r + 0.5;
    ctx.fillStyle = theme.surface1;
    ctx.strokeStyle = isSelected ? theme.actionBackground : theme.ink;
    ctx.lineWidth = 1.8;
    ctx.fillRect(x - half, y - half, half * 2, half * 2);
    ctx.strokeRect(x - half, y - half, half * 2, half * 2);
  } else if (isRoot) {
    const half = r + 0.4;
    ctx.fillStyle = fill;
    ctx.strokeStyle = theme.surface1;
    ctx.lineWidth = 1.1;
    ctx.fillRect(x - half, y - half, half * 2, half * 2);
    ctx.strokeRect(x - half, y - half, half * 2, half * 2);
  } else {
    ctx.fillStyle = fill;
    ctx.strokeStyle = theme.surface1;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }

  ctx.restore();
}

export function LineageTree({
  layout,
  selectedNode,
  selectedEdge,
  onSelectNode,
  onSelectEdge,
  acceptedEdges,
}: LineageTreeProps) {
  const rootRef = useRef<HTMLElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const helpId = useId();
  const statusId = useId();

  const validSelectedNode =
    selectedNode !== null &&
    Number.isInteger(selectedNode) &&
    selectedNode >= 0 &&
    selectedNode < layout.nodes.length
      ? selectedNode
      : null;

  const validSelectedEdge =
    selectedEdge !== null &&
    Number.isInteger(selectedEdge) &&
    selectedEdge >= 0 &&
    selectedEdge < layout.edges.length
      ? selectedEdge
      : null;

  const focusedFamilyIndex = useMemo(() => {
    if (validSelectedNode !== null) return layout.nodes[validSelectedNode].familyIndex;
    if (validSelectedEdge !== null) return layout.edges[validSelectedEdge].familyIndex;
    return null;
  }, [layout, validSelectedNode, validSelectedEdge]);

  const [stageSize, setStageSize] = useState<StageSize>({
    width: FALLBACK_WIDTH,
    height: FALLBACK_HEIGHT,
  });
  const [viewport, setViewport] = useState<Viewport | null>(() =>
    computeFullViewport(layout.bounds),
  );
  const [hover, setHover] = useState<HoverTarget>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [themeRevision, setThemeRevision] = useState(0);

  const userAdjustedRef = useRef(false);
  const prevLayoutRef = useRef<LineageLayout>(layout);
  const lastFollowedRef = useRef<{
    layout: LineageLayout;
    node: number | null;
    edge: number | null;
  }>({
    layout,
    node: validSelectedNode,
    edge: validSelectedEdge,
  });

  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    startViewport: Viewport;
    moved: boolean;
  } | null>(null);
  const suppressClickAtRef = useRef<{ x: number; y: number } | null>(null);

  // Measure stage reliably on mount and resize (500-1300px x 230-700px and beyond).
  useLayoutEffect(() => {
    const el = stageRef.current;
    if (!el) return;

    const measure = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        const nextW = Math.round(rect.width);
        const nextH = Math.round(rect.height);
        setStageSize((prev) =>
          prev.width === nextW && prev.height === nextH ? prev : { width: nextW, height: nextH },
        );
      }
    };

    measure();

    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      for (let i = 0; i < entries.length; i++) {
        const { width, height } = entries[i].contentRect;
        if (width > 0 && height > 0) {
          const nextW = Math.round(width);
          const nextH = Math.round(height);
          setStageSize((prev) =>
            prev.width === nextW && prev.height === nextH ? prev : { width: nextW, height: nextH },
          );
        }
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Repaint canvas when Loci theme / density / text-size attributes change.
  useEffect(() => {
    if (typeof MutationObserver === "undefined" || typeof document === "undefined") return;
    const target = document.documentElement;
    const observer = new MutationObserver(() => {
      setThemeRevision((rev) => rev + 1);
    });
    observer.observe(target, {
      attributes: true,
      attributeFilter: ["data-theme", "data-text-size", "data-density", "data-reduced-motion", "class", "style"],
    });
    return () => observer.disconnect();
  }, []);

  // Reconcile viewport safely across graph revisions and external selection changes.
  useEffect(() => {
    const bounds = layout.bounds;
    const prevLayout = prevLayoutRef.current;
    const layoutChanged = prevLayout !== layout;
    prevLayoutRef.current = layout;

    if (!bounds) {
      userAdjustedRef.current = false;
      setViewport(null);
      setHover(null);
      lastFollowedRef.current = { layout, node: null, edge: null };
      return;
    }

    const selectionChanged =
      lastFollowedRef.current.node !== validSelectedNode ||
      lastFollowedRef.current.edge !== validSelectedEdge ||
      lastFollowedRef.current.layout !== layout;

    lastFollowedRef.current = {
      layout,
      node: validSelectedNode,
      edge: validSelectedEdge,
    };

    setViewport((prev) => {
      let next: Viewport;
      if (!prev || layoutChanged) {
        const compatible =
          prev !== null &&
          userAdjustedRef.current &&
          boundsCompatibleForViewport(prevLayout.bounds, bounds) &&
          viewportsOverlap(prev, bounds);
        if (compatible && prev !== null) {
          next = normalizeViewport(prev, bounds);
        } else {
          userAdjustedRef.current = false;
          next = computeFullViewport(bounds)!;
        }
      } else {
        next = prev;
      }

      if (selectionChanged) {
        if (validSelectedNode !== null) {
          const node = layout.nodes[validSelectedNode];
          next = ensureBoxInViewport(
            next,
            bounds,
            node.seconds,
            node.seconds,
            node.lane,
            node.lane,
          );
        } else if (validSelectedEdge !== null) {
          const edge = layout.edges[validSelectedEdge];
          const fromNode = layout.nodes[edge.from];
          const toNode = layout.nodes[edge.to];
          next = ensureBoxInViewport(
            next,
            bounds,
            Math.min(fromNode.seconds, toNode.seconds),
            Math.max(fromNode.seconds, toNode.seconds),
            Math.min(fromNode.lane, toNode.lane),
            Math.max(fromNode.lane, toNode.lane),
          );
        }
      }

      return next;
    });

    if (layoutChanged) {
      setHover(null);
    }
  }, [layout, validSelectedNode, validSelectedEdge]);

  const effectiveViewport = useMemo(() => {
    if (!layout.bounds) return null;
    if (viewport && viewportsOverlap(viewport, layout.bounds)) return viewport;
    return computeFullViewport(layout.bounds);
  }, [layout.bounds, viewport]);

  const plotWidth = Math.max(1, stageSize.width - PAD_LEFT - PAD_RIGHT);
  const plotHeight = Math.max(1, stageSize.height - PAD_TOP - PAD_BOTTOM);

  const secondsToPx = useCallback(
    (seconds: number, view: Viewport) => {
      const span = view.maxSeconds - view.minSeconds;
      if (!(span > 0)) return PAD_LEFT + plotWidth / 2;
      return PAD_LEFT + ((seconds - view.minSeconds) / span) * plotWidth;
    },
    [plotWidth],
  );

  const laneToPx = useCallback(
    (lane: number, view: Viewport) => {
      const span = view.maxLane - view.minLane;
      if (!(span > 0)) return PAD_TOP + plotHeight / 2;
      return PAD_TOP + ((lane - view.minLane) / span) * plotHeight;
    },
    [plotHeight],
  );

  const pxToWorld = useCallback(
    (px: number, py: number, view: Viewport) => {
      const spanS = view.maxSeconds - view.minSeconds;
      const spanL = view.maxLane - view.minLane;
      const seconds = view.minSeconds + ((px - PAD_LEFT) / plotWidth) * spanS;
      const lane = view.minLane + ((py - PAD_TOP) / plotHeight) * spanL;
      return { seconds, lane };
    },
    [plotWidth, plotHeight],
  );

  const ticks = useMemo(
    () => computeTimeTicks(effectiveViewport, layout.bounds, plotWidth),
    [effectiveViewport, layout.bounds, plotWidth],
  );

  const visibleRange = useMemo(() => {
    if (!effectiveViewport || !layout.bounds) {
      return { nodeIndices: [] as readonly number[], edgeIndices: [] as readonly number[] };
    }
    const spanS = effectiveViewport.maxSeconds - effectiveViewport.minSeconds;
    const spanL = effectiveViewport.maxLane - effectiveViewport.minLane;
    const marginS = (spanS / plotWidth) * 14;
    const marginL = (spanL / plotHeight) * 14;
    const windowBox: LineageVisibleWindow = {
      minSeconds: effectiveViewport.minSeconds - marginS,
      maxSeconds: effectiveViewport.maxSeconds + marginS,
      minLane: effectiveViewport.minLane - marginL,
      maxLane: effectiveViewport.maxLane + marginL,
    };
    return layout.queryVisible(windowBox);
  }, [effectiveViewport, layout, plotWidth, plotHeight]);

  const isDownsampled =
    visibleRange.edgeIndices.length > MAX_DRAW_EDGES ||
    visibleRange.nodeIndices.length > MAX_DRAW_NODES;

  const liveDescription = useMemo(
    () =>
      describeSelection(
        layout,
        validSelectedNode,
        validSelectedEdge,
        acceptedEdges,
        isDownsampled,
      ),
    [layout, validSelectedNode, validSelectedEdge, acceptedEdges, isDownsampled],
  );

  // Render tree onto the HiDPI canvas with strictly bounded geometry work.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dpr = Math.min(typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1, 3);
    const targetW = Math.max(1, Math.round(stageSize.width * dpr));
    const targetH = Math.max(1, Math.round(stageSize.height * dpr));
    if (canvas.width !== targetW) canvas.width = targetW;
    if (canvas.height !== targetH) canvas.height = targetH;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const theme = resolveTheme(rootRef.current);

    ctx.fillStyle = theme.surface1;
    ctx.fillRect(0, 0, stageSize.width, stageSize.height);

    if (!effectiveViewport || !layout.bounds || layout.nodes.length === 0) {
      return;
    }

    const view = effectiveViewport;
    const spanS = view.maxSeconds - view.minSeconds;
    const spanL = view.maxLane - view.minLane;
    const toX = (s: number) => PAD_LEFT + ((s - view.minSeconds) / spanS) * plotWidth;
    const toY = (l: number) => PAD_TOP + ((l - view.minLane) / spanL) * plotHeight;

    // 1. Focused family background band (makes active lineage readable in dense forests).
    if (focusedFamilyIndex !== null && focusedFamilyIndex < layout.families.length) {
      const fam = layout.families[focusedFamilyIndex];
      const topY = toY(fam.minLane - 0.45);
      const bottomY = toY(fam.maxLane + 0.45);
      ctx.save();
      ctx.fillStyle = theme.surface2;
      ctx.fillRect(0, topY, stageSize.width, Math.max(2, bottomY - topY));
      ctx.strokeStyle = theme.lineStrong;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, Math.round(topY) + 0.5);
      ctx.lineTo(stageSize.width, Math.round(topY) + 0.5);
      ctx.moveTo(0, Math.round(bottomY) + 0.5);
      ctx.lineTo(stageSize.width, Math.round(bottomY) + 0.5);
      ctx.stroke();
      ctx.restore();
    }

    // 2. Subtle family separators for visible disconnected families (binary search bounded).
    const lanePx = plotHeight / spanL;
    if (layout.families.length > 1 && lanePx >= 8) {
      const startFam = findFirstFamilyAtOrAfterLane(layout.families, view.minLane - 1);
      ctx.save();
      ctx.strokeStyle = theme.line;
      ctx.lineWidth = 1;
      let drawnSeparators = 0;
      for (let f = startFam; f < layout.families.length && drawnSeparators < 200; f++) {
        const fam = layout.families[f];
        if (fam.minLane > view.maxLane + 1) break;
        if (f > 0) {
          const sepY = Math.round(toY(fam.minLane - 0.5)) + 0.5;
          ctx.beginPath();
          ctx.moveTo(0, sepY);
          ctx.lineTo(stageSize.width, sepY);
          ctx.stroke();
          drawnSeparators++;
        }
      }
      ctx.restore();
    }

    // 3. Vertical elapsed-time gridlines aligned with SI ruler ticks.
    ctx.save();
    ctx.strokeStyle = theme.line;
    ctx.lineWidth = 1;
    for (let i = 0; i < ticks.length; i++) {
      const tx = Math.round(ticks[i].x) + 0.5;
      ctx.beginPath();
      ctx.moveTo(tx, 0);
      ctx.lineTo(tx, stageSize.height);
      ctx.stroke();
    }
    ctx.restore();

    // 4. Selected node vertical time hairline for crisp ruler alignment.
    if (validSelectedNode !== null) {
      const selNode = layout.nodes[validSelectedNode];
      const sx = Math.round(toX(selNode.seconds)) + 0.5;
      ctx.save();
      ctx.strokeStyle = theme.focus;
      ctx.globalAlpha = 0.35;
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(sx, 0);
      ctx.lineTo(sx, stageSize.height);
      ctx.stroke();
      ctx.restore();
    }

    const hasFocus = focusedFamilyIndex !== null;

    // 5. Bounded edge pass (unfocused pass, then focused family, then priority edges on top).
    const visEdges = visibleRange.edgeIndices;
    const edgeStep =
      visEdges.length > MAX_DRAW_EDGES ? Math.ceil(visEdges.length / MAX_DRAW_EDGES) : 1;

    const drawEdgeIndex = (edgeIdx: number, dimmed: boolean) => {
      const edge = layout.edges[edgeIdx];
      const from = layout.nodes[edge.from];
      const to = layout.nodes[edge.to];
      drawEdgeStroke(
        ctx,
        edge,
        toX(from.seconds),
        toY(from.lane),
        toX(to.seconds),
        toY(to.lane),
        theme,
        validSelectedEdge === edgeIdx,
        hover?.kind === "edge" && hover.index === edgeIdx,
        acceptedEdges?.has(edgeIdx) ?? false,
        dimmed,
      );
    };

    if (hasFocus) {
      for (let i = 0; i < visEdges.length; i += edgeStep) {
        const edgeIdx = visEdges[i];
        if (edgeIdx === validSelectedEdge) continue;
        if (layout.edges[edgeIdx].familyIndex !== focusedFamilyIndex) {
          drawEdgeIndex(edgeIdx, true);
        }
      }
      for (let i = 0; i < visEdges.length; i += edgeStep) {
        const edgeIdx = visEdges[i];
        if (edgeIdx === validSelectedEdge) continue;
        if (layout.edges[edgeIdx].familyIndex === focusedFamilyIndex) {
          drawEdgeIndex(edgeIdx, false);
        }
      }
    } else {
      for (let i = 0; i < visEdges.length; i += edgeStep) {
        const edgeIdx = visEdges[i];
        if (edgeIdx === validSelectedEdge) continue;
        drawEdgeIndex(edgeIdx, false);
      }
    }

    // Priority overlay: always draw incident edges of selected node and selected/hovered edge.
    const priorityEdges = new Set<number>();
    if (validSelectedNode !== null) {
      const sn = layout.nodes[validSelectedNode];
      if (sn.parentEdgeIndex !== null) priorityEdges.add(sn.parentEdgeIndex);
      for (let i = 0; i < sn.childEdgeIndices.length; i++) {
        priorityEdges.add(sn.childEdgeIndices[i]);
      }
    }
    if (hover?.kind === "edge") priorityEdges.add(hover.index);
    if (validSelectedEdge !== null) priorityEdges.add(validSelectedEdge);

    for (const edgeIdx of priorityEdges) {
      if (edgeIdx >= 0 && edgeIdx < layout.edges.length && edgeIdx !== validSelectedEdge) {
        drawEdgeIndex(edgeIdx, false);
      }
    }
    if (validSelectedEdge !== null) {
      drawEdgeIndex(validSelectedEdge, false);
    }

    // 6. Bounded node pass (adaptive marker radius + priority overlay).
    const baseR = clamp(lanePx * 0.2, 2.2, 4.2);
    const visNodes = visibleRange.nodeIndices;
    const nodeStep =
      visNodes.length > MAX_DRAW_NODES ? Math.ceil(visNodes.length / MAX_DRAW_NODES) : 1;

    const drawNodeIndex = (nodeIdx: number, dimmed: boolean) => {
      const node = layout.nodes[nodeIdx];
      drawNodeGlyph(
        ctx,
        node,
        toX(node.seconds),
        toY(node.lane),
        baseR,
        theme,
        validSelectedNode === nodeIdx,
        hover?.kind === "node" && hover.index === nodeIdx,
        dimmed,
      );
    };

    if (hasFocus) {
      for (let i = 0; i < visNodes.length; i += nodeStep) {
        const nodeIdx = visNodes[i];
        if (nodeIdx === validSelectedNode) continue;
        if (layout.nodes[nodeIdx].familyIndex !== focusedFamilyIndex) {
          drawNodeIndex(nodeIdx, true);
        }
      }
      for (let i = 0; i < visNodes.length; i += nodeStep) {
        const nodeIdx = visNodes[i];
        if (nodeIdx === validSelectedNode) continue;
        if (layout.nodes[nodeIdx].familyIndex === focusedFamilyIndex) {
          drawNodeIndex(nodeIdx, false);
        }
      }
    } else {
      for (let i = 0; i < visNodes.length; i += nodeStep) {
        const nodeIdx = visNodes[i];
        if (nodeIdx === validSelectedNode) continue;
        drawNodeIndex(nodeIdx, false);
      }
    }

    // Priority overlay: always draw endpoints of selected edge, immediate neighbors, hover & selection.
    const priorityNodes = new Set<number>();
    if (validSelectedEdge !== null) {
      const se = layout.edges[validSelectedEdge];
      priorityNodes.add(se.from);
      priorityNodes.add(se.to);
    }
    if (validSelectedNode !== null) {
      const sn = layout.nodes[validSelectedNode];
      if (sn.parentIndex !== null) priorityNodes.add(sn.parentIndex);
      for (let i = 0; i < sn.children.length; i++) {
        priorityNodes.add(sn.children[i]);
      }
    }
    if (hover?.kind === "node") priorityNodes.add(hover.index);

    for (const nodeIdx of priorityNodes) {
      if (nodeIdx >= 0 && nodeIdx < layout.nodes.length && nodeIdx !== validSelectedNode) {
        drawNodeIndex(nodeIdx, false);
      }
    }
    if (validSelectedNode !== null) {
      drawNodeIndex(validSelectedNode, false);
    }
  }, [
    layout,
    effectiveViewport,
    stageSize,
    plotWidth,
    plotHeight,
    ticks,
    visibleRange,
    focusedFamilyIndex,
    validSelectedNode,
    validSelectedEdge,
    acceptedEdges,
    hover,
    themeRevision,
  ]);

  // Bounded spatial hit-testing around a local canvas CSS coordinate.
  const hitTest = useCallback(
    (px: number, py: number): HoverTarget => {
      if (!effectiveViewport || !layout.bounds || layout.nodes.length === 0) return null;
      const view = effectiveViewport;
      const spanS = view.maxSeconds - view.minSeconds;
      const spanL = view.maxLane - view.minLane;
      if (!(spanS > 0) || !(spanL > 0)) return null;

      const world = pxToWorld(px, py, view);
      const tolS = (NODE_HIT_RADIUS_PX / plotWidth) * spanS;
      const tolL = (NODE_HIT_RADIUS_PX / plotHeight) * spanL;

      const hitWindow: LineageVisibleWindow = {
        minSeconds: world.seconds - tolS,
        maxSeconds: world.seconds + tolS,
        minLane: world.lane - tolL,
        maxLane: world.lane + tolL,
      };
      const nearby = layout.queryVisible(hitWindow);

      // 1. Prefer nodes within NODE_HIT_RADIUS_PX.
      let bestNode = -1;
      let bestNodeDistSq = NODE_HIT_RADIUS_PX * NODE_HIT_RADIUS_PX;
      const nodeStride =
        nearby.nodeIndices.length > MAX_HIT_CANDIDATES
          ? Math.ceil(nearby.nodeIndices.length / MAX_HIT_CANDIDATES)
          : 1;

      for (let i = 0; i < nearby.nodeIndices.length; i += nodeStride) {
        const nodeIdx = nearby.nodeIndices[i];
        const node = layout.nodes[nodeIdx];
        const nx = secondsToPx(node.seconds, view);
        const ny = laneToPx(node.lane, view);
        const dx = px - nx;
        const dy = py - ny;
        const distSq = dx * dx + dy * dy;
        if (distSq < bestNodeDistSq || (distSq === bestNodeDistSq && (bestNode === -1 || nodeIdx < bestNode))) {
          bestNodeDistSq = distSq;
          bestNode = nodeIdx;
        }
      }

      if (bestNode !== -1) {
        return { kind: "node", index: bestNode };
      }

      // 2. Otherwise check orthogonal elbow edges within EDGE_HIT_DISTANCE_PX.
      let bestEdge = -1;
      let bestEdgeDistSq = EDGE_HIT_DISTANCE_PX * EDGE_HIT_DISTANCE_PX;
      const edgeStride =
        nearby.edgeIndices.length > MAX_HIT_CANDIDATES
          ? Math.ceil(nearby.edgeIndices.length / MAX_HIT_CANDIDATES)
          : 1;

      for (let i = 0; i < nearby.edgeIndices.length; i += edgeStride) {
        const edgeIdx = nearby.edgeIndices[i];
        const edge = layout.edges[edgeIdx];
        const from = layout.nodes[edge.from];
        const to = layout.nodes[edge.to];
        const distSq = pointToElbowDistanceSq(
          px,
          py,
          secondsToPx(from.seconds, view),
          laneToPx(from.lane, view),
          secondsToPx(to.seconds, view),
          laneToPx(to.lane, view),
        );
        if (distSq < bestEdgeDistSq || (distSq === bestEdgeDistSq && (bestEdge === -1 || edgeIdx < bestEdge))) {
          bestEdgeDistSq = distSq;
          bestEdge = edgeIdx;
        }
      }

      if (bestEdge !== -1) {
        return { kind: "edge", index: bestEdge };
      }

      return null;
    },
    [effectiveViewport, layout, plotWidth, plotHeight, pxToWorld, secondsToPx, laneToPx],
  );

  const zoomAround = useCallback(
    (factorS: number, factorL: number, anchorS?: number, anchorL?: number) => {
      if (!layout.bounds) return;
      userAdjustedRef.current = true;
      setViewport((prev) => {
        const current = prev ?? computeFullViewport(layout.bounds)!;
        const curSpanS = current.maxSeconds - current.minSeconds;
        const curSpanL = current.maxLane - current.minLane;
        const pivS = anchorS ?? (current.minSeconds + current.maxSeconds) / 2;
        const pivL = anchorL ?? (current.minLane + current.maxLane) / 2;
        const fracS = curSpanS > 0 ? (pivS - current.minSeconds) / curSpanS : 0.5;
        const fracL = curSpanL > 0 ? (pivL - current.minLane) / curSpanL : 0.5;
        const nextSpanS = curSpanS * factorS;
        const nextSpanL = curSpanL * factorL;
        return normalizeViewport(
          {
            minSeconds: pivS - fracS * nextSpanS,
            maxSeconds: pivS + (1 - fracS) * nextSpanS,
            minLane: pivL - fracL * nextSpanL,
            maxLane: pivL + (1 - fracL) * nextSpanL,
          },
          layout.bounds!,
        );
      });
    },
    [layout.bounds],
  );

  const handleZoomIn = useCallback(() => {
    if (!effectiveViewport || !layout.bounds) return;
    if (validSelectedNode !== null) {
      const node = layout.nodes[validSelectedNode];
      zoomAround(ZOOM_STEP_FACTOR, ZOOM_STEP_FACTOR, node.seconds, node.lane);
      return;
    }
    if (validSelectedEdge !== null) {
      const edge = layout.edges[validSelectedEdge];
      const from = layout.nodes[edge.from];
      const to = layout.nodes[edge.to];
      zoomAround(
        ZOOM_STEP_FACTOR,
        ZOOM_STEP_FACTOR,
        (from.seconds + to.seconds) / 2,
        (from.lane + to.lane) / 2,
      );
      return;
    }
    zoomAround(ZOOM_STEP_FACTOR, ZOOM_STEP_FACTOR);
  }, [effectiveViewport, layout, validSelectedNode, validSelectedEdge, zoomAround]);

  const handleZoomOut = useCallback(() => {
    zoomAround(1 / ZOOM_STEP_FACTOR, 1 / ZOOM_STEP_FACTOR);
  }, [zoomAround]);

  const handleFitFamily = useCallback(() => {
    if (!layout.bounds || focusedFamilyIndex === null) return;
    const fam = layout.families[focusedFamilyIndex];
    if (!fam) return;
    userAdjustedRef.current = true;
    setViewport(computeFamilyViewport(fam, layout.bounds));
  }, [layout, focusedFamilyIndex]);

  const handleFitAll = useCallback(() => {
    if (!layout.bounds) return;
    userAdjustedRef.current = false;
    setViewport(computeFullViewport(layout.bounds));
  }, [layout.bounds]);

  const getLocalCoords = useCallback((clientX: number, clientY: number) => {
    const el = stageRef.current;
    if (!el) return { x: clientX, y: clientY };
    const rect = el.getBoundingClientRect();
    return {
      x: clientX - rect.left,
      y: clientY - rect.top,
    };
  }, []);

  const handlePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.button !== 0 || !effectiveViewport || !layout.bounds) return;
      suppressClickAtRef.current = null;
      stageRef.current?.focus();
      const { x, y } = getLocalCoords(event.clientX, event.clientY);
      dragRef.current = {
        pointerId: event.pointerId,
        startX: x,
        startY: y,
        startViewport: effectiveViewport,
        moved: false,
      };
      event.currentTarget.setPointerCapture?.(event.pointerId);
    },
    [effectiveViewport, layout.bounds, getLocalCoords],
  );

  const handlePointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (!effectiveViewport || !layout.bounds) return;
      const { x, y } = getLocalCoords(event.clientX, event.clientY);
      const drag = dragRef.current;
      if (drag && drag.pointerId === event.pointerId) {
        const dx = x - drag.startX;
        const dy = y - drag.startY;
        if (!drag.moved && Math.hypot(dx, dy) >= DRAG_THRESHOLD_PX) {
          drag.moved = true;
          setIsDragging(true);
          setHover(null);
        }
        if (drag.moved) {
          const spanS = drag.startViewport.maxSeconds - drag.startViewport.minSeconds;
          const spanL = drag.startViewport.maxLane - drag.startViewport.minLane;
          const deltaS = (dx / plotWidth) * spanS;
          const deltaL = (dy / plotHeight) * spanL;
          userAdjustedRef.current = true;
          setViewport(
            normalizeViewport(
              {
                minSeconds: drag.startViewport.minSeconds - deltaS,
                maxSeconds: drag.startViewport.maxSeconds - deltaS,
                minLane: drag.startViewport.minLane - deltaL,
                maxLane: drag.startViewport.maxLane - deltaL,
              },
              layout.bounds,
            ),
          );
        }
        return;
      }

      const target = hitTest(x, y);
      setHover((prev) => {
        if (prev === null && target === null) return prev;
        if (prev && target && prev.kind === target.kind && prev.index === target.index) return prev;
        return target;
      });
    },
    [effectiveViewport, layout.bounds, getLocalCoords, plotWidth, plotHeight, hitTest],
  );

  const handlePointerUp = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      dragRef.current = null;
      setIsDragging(false);
      const { x, y } = getLocalCoords(event.clientX, event.clientY);
      suppressClickAtRef.current = { x, y };
      event.currentTarget.releasePointerCapture?.(event.pointerId);

      if (!drag.moved) {
        const hit = hitTest(x, y);
        if (hit?.kind === "node") {
          onSelectNode(hit.index);
        } else if (hit?.kind === "edge") {
          onSelectEdge(hit.index);
        }
      }
    },
    [getLocalCoords, hitTest, onSelectNode, onSelectEdge],
  );

  const handleStageClick = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      const { x, y } = getLocalCoords(event.clientX, event.clientY);
      const suppressed = suppressClickAtRef.current;
      suppressClickAtRef.current = null;
      if (suppressed && Math.hypot(x - suppressed.x, y - suppressed.y) <= DRAG_THRESHOLD_PX) {
        return;
      }
      if (!effectiveViewport || !layout.bounds) return;
      stageRef.current?.focus();
      const hit = hitTest(x, y);
      if (hit?.kind === "node") {
        onSelectNode(hit.index);
      } else if (hit?.kind === "edge") {
        onSelectEdge(hit.index);
      }
    },
    [effectiveViewport, layout.bounds, getLocalCoords, hitTest, onSelectNode, onSelectEdge],
  );

  const handlePointerCancel = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (dragRef.current?.pointerId === event.pointerId) {
      dragRef.current = null;
      setIsDragging(false);
    }
  }, []);

  const handlePointerLeave = useCallback(() => {
    if (!dragRef.current) {
      setHover(null);
    }
  }, []);

  const handleWheel = useCallback(
    (event: WheelEvent) => {
      if (!effectiveViewport || !layout.bounds || event.deltaY === 0) return;
      event.preventDefault();
      const { x, y } = getLocalCoords(event.clientX, event.clientY);
      const world = pxToWorld(x, y, effectiveViewport);
      const factor = event.deltaY < 0 ? 0.85 : 1 / 0.85;
      const factorS = event.altKey ? 1 : factor;
      const factorL = event.shiftKey ? 1 : factor;
      zoomAround(factorS, factorL, world.seconds, world.lane);
    },
    [effectiveViewport, layout.bounds, getLocalCoords, pxToWorld, zoomAround],
  );

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    // React delegates wheel passively. Keep the inspector still while zooming.
    stage.addEventListener("wheel", handleWheel, { passive: false });
    return () => stage.removeEventListener("wheel", handleWheel);
  }, [handleWheel]);

  const handleKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (layout.nodes.length === 0 || layout.families.length === 0) return;

      if (event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented) return;
      const key = event.key;
      if (["+", "=", "-", "_", "0", "f", "F", "ArrowLeft", "ArrowRight", "ArrowUp",
        "ArrowDown", "Home", "Enter", " "].includes(key)) event.stopPropagation();

      // View zoom / fit shortcuts.
      if (key === "+" || key === "=") {
        event.preventDefault();
        handleZoomIn();
        return;
      }
      if (key === "-" || key === "_") {
        event.preventDefault();
        handleZoomOut();
        return;
      }
      if (key === "0") {
        event.preventDefault();
        handleFitAll();
        return;
      }
      if (key === "f" || key === "F") {
        if (focusedFamilyIndex !== null) {
          event.preventDefault();
          handleFitFamily();
        }
        return;
      }

      const isNavKey =
        key === "ArrowLeft" ||
        key === "ArrowRight" ||
        key === "ArrowUp" ||
        key === "ArrowDown" ||
        key === "Home" ||
        key === "Enter" ||
        key === " ";

      if (!isNavKey) return;
      event.preventDefault();

      // If nothing selected yet, start at the first family's root.
      if (validSelectedNode === null && validSelectedEdge === null) {
        onSelectNode(layout.families[0].rootIndex);
        return;
      }

      // Edge-focused navigation when an edge is selected without a node.
      if (validSelectedNode === null && validSelectedEdge !== null) {
        const edge = layout.edges[validSelectedEdge];
        if (key === "ArrowLeft") {
          onSelectNode(edge.from);
          return;
        }
        if (key === "ArrowRight" || key === "Enter" || key === " ") {
          onSelectNode(edge.to);
          return;
        }
        if (key === "Home") {
          onSelectNode(edge.rootIndex);
          return;
        }
        if (key === "ArrowUp" || key === "ArrowDown") {
          const parent = layout.nodes[edge.from];
          if (parent.childEdgeIndices.length === 2) {
            if (key === "ArrowUp" && parent.childEdgeIndices[1] === edge.index) {
              onSelectEdge(parent.childEdgeIndices[0]);
              return;
            }
            if (key === "ArrowDown" && parent.childEdgeIndices[0] === edge.index) {
              onSelectEdge(parent.childEdgeIndices[1]);
              return;
            }
          }
          const deltaFam = key === "ArrowUp" ? -1 : 1;
          const nextFam = edge.familyIndex + deltaFam;
          if (nextFam >= 0 && nextFam < layout.families.length) {
            onSelectNode(layout.families[nextFam].rootIndex);
          }
        }
        return;
      }

      // Node-focused navigation between parent, daughters, siblings, and adjacent families.
      const node = layout.nodes[validSelectedNode!];

      if (key === "ArrowLeft") {
        if (node.parentIndex !== null) {
          onSelectNode(node.parentIndex);
        }
        return;
      }

      if (key === "ArrowRight") {
        if (node.children.length > 0) {
          onSelectNode(node.children[0]);
        }
        return;
      }

      if (key === "ArrowUp") {
        if (node.parentIndex !== null) {
          const parent = layout.nodes[node.parentIndex];
          if (parent.children.length === 2 && parent.children[1] === node.index) {
            onSelectNode(parent.children[0]);
            return;
          }
        }
        if (node.familyIndex > 0) {
          onSelectNode(layout.families[node.familyIndex - 1].rootIndex);
        }
        return;
      }

      if (key === "ArrowDown") {
        if (node.parentIndex !== null) {
          const parent = layout.nodes[node.parentIndex];
          if (parent.children.length === 2 && parent.children[0] === node.index) {
            onSelectNode(parent.children[1]);
            return;
          }
        }
        if (node.familyIndex + 1 < layout.families.length) {
          onSelectNode(layout.families[node.familyIndex + 1].rootIndex);
        }
        return;
      }

      if (key === "Home") {
        if (node.rootIndex !== node.index) {
          onSelectNode(node.rootIndex);
        }
        return;
      }

      if (key === "Enter" || key === " ") {
        if (node.parentEdgeIndex !== null) {
          onSelectEdge(node.parentEdgeIndex);
        } else if (node.childEdgeIndices.length > 0) {
          onSelectEdge(node.childEdgeIndices[0]);
        }
      }
    },
    [
      layout,
      validSelectedNode,
      validSelectedEdge,
      focusedFamilyIndex,
      onSelectNode,
      onSelectEdge,
      handleZoomIn,
      handleZoomOut,
      handleFitAll,
      handleFitFamily,
    ],
  );

  const isEmpty = layout.nodes.length === 0 || !layout.bounds;
  const cursorClass = isDragging
    ? "lineage-tree-stage--grabbing"
    : hover
      ? "lineage-tree-stage--pointer"
      : isEmpty
        ? ""
        : "lineage-tree-stage--grab";

  const stageAriaLabel = isEmpty
    ? "Lineage family tree, empty"
    : validSelectedNode !== null
      ? `Lineage family tree, node ${validSelectedNode + 1} selected`
      : validSelectedEdge !== null
        ? `Lineage family tree, link ${validSelectedEdge + 1} selected`
        : `Lineage family tree, ${layout.nodes.length} nodes, ${layout.edges.length} links`;

  return (
    <section
      ref={rootRef}
      className="lineage-tree"
      aria-label="Lineage family tree"
      data-empty={isEmpty ? "true" : "false"}
      data-time-source={layout.timeSource}
    >
      <header className="lineage-tree-header">
        <div className="lineage-tree-summary">
          <span className="lineage-tree-title">Lineage tree</span>
          {!isEmpty && (
            <span className="lineage-tree-counts">
              {layout.nodes.length.toLocaleString()} {layout.nodes.length === 1 ? "position" : "positions"}
              {", "}{layout.edges.length.toLocaleString()} {layout.edges.length === 1 ? "link" : "links"}
            </span>
          )}
        </div>
        <div className="lineage-tree-toolbar" role="toolbar" aria-label="Lineage tree view controls">
          <button
            type="button"
            className="lineage-tree-btn"
            onClick={handleZoomIn}
            disabled={isEmpty}
            aria-label="Zoom in"
            title="Zoom in (+)"
          >
            +
          </button>
          <button
            type="button"
            className="lineage-tree-btn"
            onClick={handleZoomOut}
            disabled={isEmpty}
            aria-label="Zoom out"
            title="Zoom out (-)"
          >
            −
          </button>
          <button
            type="button"
            className="lineage-tree-btn lineage-tree-btn--label"
            onClick={handleFitFamily}
            disabled={isEmpty || focusedFamilyIndex === null}
            title="Fit selected family (F)"
          >
            Fit family
          </button>
          <button
            type="button"
            className="lineage-tree-btn lineage-tree-btn--label"
            onClick={handleFitAll}
            disabled={isEmpty}
            title="Fit all families (0)"
          >
            Fit all
          </button>
        </div>
      </header>

      <div className="lineage-tree-axis" aria-hidden="true">
        {ticks.map((tick) => {
          const align =
            tick.x < 34 ? "start" : tick.x > stageSize.width - 34 ? "end" : "center";
          return (
            <span
              key={`${tick.seconds}-${tick.label}`}
              className="lineage-tree-tick"
              style={{ left: `${tick.x}px` }}
              data-seconds={String(tick.seconds)}
              data-align={align}
            >
              <span className="lineage-tree-tick-mark" />
              <span className="lineage-tree-tick-label">{tick.label}</span>
            </span>
          );
        })}
      </div>

      <div
        ref={stageRef}
        className={`lineage-tree-stage ${cursorClass}`}
        tabIndex={0}
        role="application"
        aria-roledescription="lineage tree"
        aria-label={stageAriaLabel}
        aria-describedby={`${helpId} ${statusId}`}
        onClick={handleStageClick}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
        onPointerLeave={handlePointerLeave}
        onKeyDown={handleKeyDown}
      >
        <canvas ref={canvasRef} className="lineage-tree-canvas" aria-hidden="true" />
        {isEmpty && (
          <div className="lineage-tree-empty">
            <p>No lineage tracks in this view.</p>
          </div>
        )}
      </div>

      <p id={helpId} className="lineage-tree-sr-only">
        Use Left arrow for parent, Right arrow for daughter, Up and Down arrows for siblings or
        adjacent families, Home for family root, Enter or Space to switch between node and link,
        Plus and Minus to zoom, F to fit family, and 0 to fit all.
      </p>

      <footer className="lineage-tree-footer">
        <div
          id={statusId}
          title={liveDescription}
          className="lineage-tree-status"
          role="status"
          aria-live="polite"
          aria-atomic="true"
        >
          {liveDescription}
        </div>
        <ul className="lineage-tree-legend" aria-label="Lineage tree symbols">
          <li title="Division parent (two daughters)">
            <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
              <polygon points="5,1 9,5 5,9 1,5" className="lineage-legend-division" />
            </svg>
            <span>Division</span>
          </li>
          <li title="Gap across missing intermediate frames">
            <svg width="16" height="10" viewBox="0 0 16 10" aria-hidden="true">
              <line x1="0" y1="5" x2="16" y2="5" className="lineage-legend-gap" />
              <line x1="6.5" y1="8.5" x2="8.5" y2="1.5" className="lineage-legend-gap-slash" />
              <line x1="9" y1="8.5" x2="11" y2="1.5" className="lineage-legend-gap-slash" />
            </svg>
            <span>Gap</span>
          </li>
          <li title="Accepted link">
            <svg width="16" height="10" viewBox="0 0 16 10" aria-hidden="true">
              <line x1="0" y1="7" x2="16" y2="7" className="lineage-legend-accepted" />
              <polyline points="5.5,3 7.3,4.8 10.5,1.2" className="lineage-legend-check" />
            </svg>
            <span>Accepted</span>
          </li>
          <li title="Link or marginal probability below 0.99">
            <svg width="16" height="10" viewBox="0 0 16 10" aria-hidden="true">
              <line x1="0" y1="5" x2="16" y2="5" className="lineage-legend-uncertain" />
              <polygon points="8,2 11,5 8,8 5,5" className="lineage-legend-uncertain-mark" />
            </svg>
            <span>Below 0.99</span>
          </li>
          <li title="Missing/unavailable probability">
            <svg width="16" height="10" viewBox="0 0 16 10" aria-hidden="true">
              <line x1="0" y1="5" x2="16" y2="5" className="lineage-legend-missing" />
              <circle cx="8" cy="5" r="2.4" className="lineage-legend-missing-mark" />
            </svg>
            <span>Missing</span>
          </li>
        </ul>
      </footer>
    </section>
  );
}
