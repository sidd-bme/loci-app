import type { BoundaryEdit, BoundaryResult, FocusChannel, Molecule, TissueField, TissueSection } from "../shared/molecular";

export type XY = [x: number, y: number];
export type Brush = "Inspect" | "Add" | "Erase" | "Restore";
export const bytes = (s: string) => Uint8Array.from(atob(s.replaceAll("-", "+").replaceAll("_", "/")), c => c.charCodeAt(0));
export const encodeMask = (mask: Uint8Array) => btoa(String.fromCharCode(...mask)).replaceAll("+", "-").replaceAll("/", "_");
export const sameMask = (a: Uint8Array, b: Uint8Array) => a === b || a.every((v, i) => v === b[i]);

export function position(field: TissueField, point: Molecule): XY {
  return [point[3] * field.pixels_per_um - field.x, point[4] * field.pixels_per_um - field.y];
}

export function pointIndex(size: number, [x, y]: XY) {
  return Math.floor(y) * size + Math.floor(x);
}

export function nearest(centers: TissueSection["centers"], x: number, y: number) {
  let best = centers[0], distance = Infinity;
  for (const item of centers) {
    const d = (item[1] - x) ** 2 + (item[2] - y) ** 2;
    if (d < distance) { best = item; distance = d; }
  }
  return best;
}

export function preferredFeature(field: TissueField, label: number) {
  const counts = field.cells[label - 1]?.counts ?? [];
  const top = counts.filter(([i]) => field.features[i].kind === "Gene Expression").sort((a, b) => b[1] - a[1])[0];
  return top ? field.features[top[0]].id : (field.features.find(f => f.kind === "Gene Expression") ?? field.features[0]).id;
}

export function makeEdit(target: string, feature: string, channel: FocusChannel,
  mask: Uint8Array, transfer: boolean): BoundaryEdit {
  return { target, feature, focus_channel: channel, mask: encodeMask(mask), allow_transfer: transfer };
}

// Interpolate between pointer events on the original pixel grid. A stroke is one
// undo step. Erasing an added neighbour pixel returns it to its original owner.
export function paint(field: TissueField, base: Uint8Array, mask: Uint8Array, target: number,
  tool: Brush, radius: number, transfer: boolean, from: XY, to: XY) {
  const n = field.size;
  const steps = Math.max(1, Math.ceil(Math.hypot(to[0]-from[0], to[1]-from[1])));
  let blocked = "";
  for (let i = 0; i <= steps; i++) {
    const sx = Math.round(from[0] + (to[0]-from[0]) * i / steps);
    const sy = Math.round(from[1] + (to[1]-from[1]) * i / steps);
    for (let y = sy-radius; y <= sy+radius; y++) for (let x = sx-radius; x <= sx+radius; x++) {
      if ((x-sx)**2 + (y-sy)**2 > radius**2) continue;
      if (x < 1 || y < 1 || x >= n-1 || y >= n-1) {
        blocked = "The outermost field pixels are protected.";
        continue;
      }
      const k = y*n + x;
      const original = base[k];
      if (tool === "Add") {
        if (original && original !== target) {
          if (!field.cells[original-1].complete) { blocked = "Partial cells are protected."; continue; }
          if (!transfer) { blocked = "Neighbour protected. Allow transfers to include its pixels."; continue; }
        }
        mask[k] = target;
      } else if (tool === "Erase" && mask[k] === target) mask[k] = original === target ? 0 : original;
      else if (tool === "Restore") mask[k] = original;
    }
  }
  return blocked;
}

export function grayscale(canvas: HTMLCanvasElement, values: Uint8Array) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const image = ctx.createImageData(canvas.width, canvas.height);
  for (let i = 0; i < values.length; i++) {
    image.data[i*4] = image.data[i*4+1] = image.data[i*4+2] = values[i];
    image.data[i*4+3] = 255;
  }
  ctx.putImageData(image, 0, 0);
}

export function focusImage(size: number, encoded: string) {
  const raw = bytes(encoded);
  const view = new DataView(raw.buffer);
  const values = Uint16Array.from({ length: size*size }, (_, i) => view.getUint16(i*2, true));
  const hi = Math.max(1, values.slice().sort()[Math.floor(values.length*0.998)]);
  const image = document.createElement("canvas");
  image.width = image.height = size;
  grayscale(image, Uint8Array.from(values, v => Math.min(255, Math.round(v*222/hi))));
  return image;
}

export interface ZGroupStats {
  count: number;
  missingZCount: number;
  minUm: number | null;
  q25Um: number | null;
  medianUm: number | null;
  q75Um: number | null;
  maxUm: number | null;
  iqrUm: number | null;
}

export interface ZDistributionSummary {
  changedQ20Count: number;
  retainedQ20Count: number;
  affectedQ20Total: number;
  changed: ZGroupStats;
  retained: ZGroupStats;
  status: "insufficient-data" | "constant-z" | "compared";
  medianShiftUm: number | null;
  cliffsDelta: number | null;
  rangeOverlap: boolean | null;
  zDiscordanceFlagged: boolean;
  note: string;
}

function quantile(sorted: number[], p: number): number {
  const pos = (sorted.length - 1) * p;
  const lo = Math.floor(pos), hi = Math.ceil(pos);
  return lo === hi ? sorted[lo] : sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

function zStats(values: number[], missingZCount: number): ZGroupStats {
  if (!values.length) {
    return { count: 0, missingZCount, minUm: null, q25Um: null, medianUm: null, q75Um: null, maxUm: null, iqrUm: null };
  }
  const sorted = [...values].sort((a, b) => a - b);
  const q25Um = quantile(sorted, 0.25), medianUm = quantile(sorted, 0.5), q75Um = quantile(sorted, 0.75);
  return {
    count: sorted.length,
    missingZCount,
    minUm: sorted[0],
    q25Um,
    medianUm,
    q75Um,
    maxUm: sorted[sorted.length - 1],
    iqrUm: q75Um - q25Um,
  };
}

export function describeZDistribution(
  field: TissueField,
  result: BoundaryResult,
  minGroupSize = 5,
): ZDistributionSummary {
  const affected = new Set(result.cells.map((c) => c.cell));
  const changedIds = new Set(result.changes.filter((c) => c.quality >= 20).map((c) => c.transcript));
  const changedZ: number[] = [];
  const retainedZ: number[] = [];
  let changedMissing = 0, retainedMissing = 0, changedQ20 = 0, retainedQ20 = 0;

  for (const m of field.molecules) {
    if (m[6] < 20) continue;
    const isChanged = changedIds.has(m[0]);
    const cellId = m[2] >= 0 ? field.cells[m[2]]?.id ?? null : null;
    if (isChanged) {
      changedQ20++;
      if (typeof m[5] === "number" && Number.isFinite(m[5])) changedZ.push(m[5]);
      else changedMissing++;
    } else if (cellId && affected.has(cellId)) {
      retainedQ20++;
      if (typeof m[5] === "number" && Number.isFinite(m[5])) retainedZ.push(m[5]);
      else retainedMissing++;
    }
  }
  const changed = zStats(changedZ, changedMissing);
  const retained = zStats(retainedZ, retainedMissing);
  const base = {
    changedQ20Count: changedQ20,
    retainedQ20Count: retainedQ20,
    affectedQ20Total: changedQ20 + retainedQ20,
    changed,
    retained,
  };
  if (changedZ.length < minGroupSize || retainedZ.length < minGroupSize) {
    return {
      ...base,
      status: "insufficient-data",
      medianShiftUm: null,
      cliffsDelta: null,
      rangeOverlap: null,
      zDiscordanceFlagged: false,
      note: `Need at least ${minGroupSize} finite Z detections (Q ≥ 20) in both changed and retained groups for descriptive Z comparison. Official assignments use 2D XY masks only.`,
    };
  }
  const combined = [...changedZ, ...retainedZ].sort((a, b) => a - b);
  if (combined[combined.length - 1] - combined[0] === 0) {
    return {
      ...base,
      status: "constant-z",
      medianShiftUm: 0,
      cliffsDelta: 0,
      rangeOverlap: true,
      zDiscordanceFlagged: false,
      note: "All finite Z coordinates are identical; no depth variation present. Official assignments use 2D XY masks only.",
    };
  }
  let gt = 0, lt = 0;
  for (const cz of changedZ) {
    for (const rz of retainedZ) {
      if (cz > rz) gt++;
      else if (cz < rz) lt++;
    }
  }
  const cliffsDelta = (gt - lt) / (changedZ.length * retainedZ.length);
  const medianShiftUm = changed.medianUm! - retained.medianUm!;
  const rangeOverlap = changed.minUm! <= retained.maxUm! && retained.minUm! <= changed.maxUm!;
  const combinedIqr = quantile(combined, 0.75) - quantile(combined, 0.25);
  const zDiscordanceFlagged =
    Math.abs(cliffsDelta) >= 0.33 && Math.abs(medianShiftUm) >= Math.max(1.0, 0.5 * combinedIqr);
  return {
    ...base,
    status: "compared",
    medianShiftUm,
    cliffsDelta,
    rangeOverlap,
    zDiscordanceFlagged,
    note: zDiscordanceFlagged
      ? "Descriptive Z-depth separation observed between changed and retained Q ≥ 20 molecules; inspect whether reassigned transcripts lie in another focal plane. Official counts remain 2D XY mask-based."
      : "Descriptive Z-depth distributions overlap without strong shift between changed and retained Q ≥ 20 molecules. Official counts remain 2D XY mask-based.",
  };
}
