import type { ResearchSelection, ResearchSource } from "../shared/research-contracts";

export const DEFAULT_SELECTION: ResearchSelection = {
  x: 0,
  y: 0,
  width: 512,
  height: 512,
  t: 0,
  c: 0,
  z: 0,
  level: 0,
};

export function selectionKey({ x, y, width, height, z, t, c, level, z_stop }: ResearchSelection) {
  return JSON.stringify({ x, y, width, height, z, t, c, level, z_stop });
}

export function planeAvailable(source: ResearchSource, selection: ResearchSelection) {
  const { x, y, width, height, z, t, c, level, z_stop } = selection;
  const dims = source.metadata.levels?.find(item => item.index === 0)?.dimensions ?? source.metadata.dimensions;
  return level === 0 && z_stop === undefined && [x, y, width, height, z, t, c].every(n => Number.isSafeInteger(n) && n >= 0)
    && width > 0 && height > 0 && (!dims || (x + width <= dims.x && y + height <= dims.y && z < dims.z && t < dims.t && c < dims.c));
}

export function sourceMetadata(source: ResearchSource) {
  const value = source.metadata ?? {};
  const shape = value.shape ?? [];
  return {
    ...value,
    dimensions: value.dimensions ?? {
      t: 1,
      c: 1,
      z: shape.length === 3 ? shape[0] : 1,
      y: shape.at(-2) ?? 1,
      x: shape.at(-1) ?? 1,
    },
  };
}

/** Apply only a verified overlay's geometry. Detector channels, the recipe
 * and any result-specific metadata stay independent of the source crop. */
export function matchingAnalysisRegion(
  source: ResearchSource, input: ResearchSelection, overlay: ResearchSelection,
): ResearchSelection | null {
  if (!planeAvailable(source, overlay) || input.z_stop !== undefined) return null;
  const { x, y, width, height, t, z, level } = overlay;
  const region = { x, y, width, height, t, z, level, c: input.c };
  return selectionKey(region) === selectionKey(input) ? null : region;
}

export function clampSelection(
  value: ResearchSelection,
  d: { t: number; c: number; z: number; y: number; x: number },
): ResearchSelection {
  const x = Math.min(Math.max(0, Math.round(value.x)), d.x - 1),
    y = Math.min(Math.max(0, Math.round(value.y)), d.y - 1),
    z = Math.min(Math.max(0, value.z), d.z - 1),
    zStop =
      value.z_stop === undefined
        ? undefined
        : Math.min(d.z, Math.max(z + 1, Math.round(value.z_stop)));
  return {
    ...value,
    x,
    y,
    c: Math.min(Math.max(0, value.c), d.c - 1),
    z,
    t: Math.min(Math.max(0, value.t), d.t - 1),
    width: Math.max(1, Math.min(value.width, d.x - x)),
    height: Math.max(1, Math.min(value.height, d.y - y)),
    ...(zStop === undefined ? {} : { z_stop: zStop }),
  };
}
