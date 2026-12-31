import type { RadialFrame, RadialProfile } from "./radial-profile";

type Run = [x: number, y: number, width: number, height: number];

export type RadialFootprint = {
  sourceId: string; sourceSha256: string; resultId: string; revisionHash: string;
  label: number; width: number; height: number; centre: Run[]; ring: Run[]; counts: string;
};

/** Rasterize the two displayed bands on the checked crop, independent of zoom and display sampling. */
export function radialFootprint(view: RadialProfile, row: RadialFrame | undefined, compare: number): RadialFootprint | null {
  if (!row?.centre_yx || row.status !== "observed" || !row.result_id || !row.revision_hash ||
      !row.label || compare < 1 || !row.rings?.[compare]) return null;
  const { width, height } = view.region;
  if (width * height > 4_194_304) return null;
  // Walk the shorter dimension. Each disc cuts a scanline in at most one span,
  // so even a ring as wide as the crop needs at most 2048 scanlines.
  const transpose = height > width;
  const [rows, columns] = transpose ? [width, height] : [height, width];
  const [cy, cx] = transpose ? [...row.centre_yx].reverse() : row.centre_yx;
  const [sy, sx] = transpose ? [...view.spacing_yx].reverse() : view.spacing_yx;
  const outer = view.edges[compare + 1], pivot = Math.ceil(cx);
  const centre: Run[] = [], ring: Run[] = [];
  let centreCount = 0, ringCount = 0;
  const last = Math.min(rows - 1, Math.ceil(cy + outer / sy));
  for (let y = Math.max(0, Math.floor(cy - outer / sy)); y <= last; y++) {
    const dy = (y - cy) * sy;
    // The first included pixel on the left and first excluded pixel on the
    // right implement the engine's half-open distances at fractional centres.
    const boundary = (radius: number, left: boolean) => {
      let lo = left ? 0 : pivot, hi = left ? pivot : columns;
      while (lo < hi) {
        const mid = Math.floor((lo + hi) / 2);
        const inside = Math.hypot(dy, (mid - cx) * sx) < radius;
        if (inside === left) hi = mid;
        else lo = mid + 1;
      }
      return lo;
    };
    const span = (runs: Run[], a: number, b: number) => {
      if (b > a) runs.push(transpose ? [y, a, 1, b - a] : [a, y, b - a, 1]);
      return b - a;
    };
    centreCount += span(centre, boundary(view.edges[1], true), boundary(view.edges[1], false));
    ringCount += span(ring, boundary(outer, true), boundary(view.edges[compare], true));
    ringCount += span(ring, boundary(view.edges[compare], false), boundary(outer, false));
  }
  // Do not draw if boundary rounding disagrees with the measured population.
  if (centreCount !== row.rings[0].count || ringCount !== row.rings[compare].count || !(centreCount + ringCount)) return null;
  return { sourceId: view.source_id, sourceSha256: view.source_sha256, resultId: row.result_id,
    revisionHash: row.revision_hash, label: row.label, width, height, centre, ring, counts: `${centreCount},${ringCount}` };
}
