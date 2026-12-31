import type { CaptureGrid, HdArea, RegionBox, RegionScale } from "../shared/molecular";

export type Square = { x: number; y: number };
export const clamp = (value: number, max: number) => Math.min(max, Math.max(0, value));
export function centered(point: Square, size: Pick<RegionBox, "width" | "height">, grid: CaptureGrid): RegionBox {
  const { width, height } = size;
  return { x: clamp(point.x - Math.floor(width / 2), grid.width - width),
    y: clamp(point.y - Math.floor(height / 2), grid.height - height), width, height };
}
export const center = (r: RegionBox) => ({ x: r.x + Math.floor(r.width / 2), y: r.y + Math.floor(r.height / 2) });

export function decodeBytes(s: string) {
  const binary = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
  const values = new Uint8Array(binary.length);
  for (let i = 0; i < values.length; i++) values[i] = binary.charCodeAt(i);
  return values;
}

export function counts(s: string) {
  const view = new DataView(decodeBytes(s).buffer), data = new Uint32Array(view.byteLength / 4);
  for (let i = 0; i < data.length; i++) data[i] = view.getUint32(i * 4, true);
  return data;
}

// Evaluate membership on section edges rather than treating a cropped grid as a new origin.
export function decodeGrid(area: HdArea, level: RegionScale) {
  const { frame, region } = area;
  const step = level.bin_um / 2;
  const cols = Math.ceil(frame.width / step);
  const raw = counts(level.counts), support = decodeBytes(level.tissue);
  const included = new Uint8Array(raw.length);
  let maximum = 0;
  for (let i = 0; i < raw.length; i++) {
    const x = (i % cols) * step, y = Math.floor(i / cols) * step;
    const cx = frame.x + x + Math.min(frame.width - x, step) / 2;
    const cy = frame.y + y + Math.min(frame.height - y, step) / 2;
    if (cx >= region.x && cx < region.x + region.width && cy >= region.y && cy < region.y + region.height) {
      included[i] = 1;
      if (support[i]) maximum = Math.max(maximum, raw[i]);
    }
  }
  return { frame, region, step, cols, raw, support, included, maximum };
}
export type DisplayGrid = ReturnType<typeof decodeGrid>;

export function levelInterpretation(grid: DisplayGrid, level: RegionScale) {
  let occupiedSquares = 0;
  for (let i = 0; i < grid.raw.length; i++) {
    if (grid.included[i] && grid.support[i]) occupiedSquares += grid.support[i];
  }
  const coveredBins = level.bins + level.excluded;
  const occupiedAreaUm2 = occupiedSquares * 4;
  const umi = level.umi;
  return {
    coveredBins,
    occupiedBins: level.bins,
    occupiedSquares,
    occupiedAreaUm2,
    umiPerBin: umi !== null && level.bins > 0 ? umi / level.bins : null,
    umiPerUm2Tissue: umi !== null && occupiedAreaUm2 > 0 ? umi / occupiedAreaUm2 : null,
  };
}

export function binAt(grid: DisplayGrid, { x, y }: Square) {
  const { step, cols, frame, support, raw, included } = grid;
  const col = Math.floor((x - frame.x) / step), row = Math.floor((y - frame.y) / step);
  const i = row * cols + col;
  const width = Math.min(step, frame.width - col * step), height = Math.min(step, frame.height - row * step);
  return { x: frame.x + col * step, y: frame.y + row * step, width, height,
    col: frame.x / step + col, row: frame.y / step + row, count: raw[i], tissue: support[i],
    included: Boolean(included[i]) };
}

export function bar(width: number) {
  const target = width * 2 / 4;
  return [1000, 500, 200, 100, 50, 20, 10, 5, 2, 1].find(scale => scale <= target) ?? 1;
}

// A fixed sequential ramp applied to scaled, positive counts. Only the display
// uses a square root, never the source counts, comparisons or export.
export function ink(value: number, maximum: number) {
  const t = maximum === 1 ? 1 : Math.sqrt((value - 1) / (maximum - 1));
  return [Math.round(50 + 205 * t), Math.round(144 + 81 * t), Math.round(209 - 117 * t)];
}

export function paintRegion(grid: DisplayGrid, image: Uint8Array, opacity: number, context: CanvasRenderingContext2D) {
  const { step, frame, raw, included, support, maximum, cols } = grid;
  const { width, height } = frame;
  const bitmap = context.createImageData(width, height);
  for (let i = 0; i < raw.length; i++) {
    const color = included[i] && support[i] && raw[i] ? ink(raw[i], maximum) : null;
    const x = (i % cols) * step, y = Math.floor(i / cols) * step;
    const alpha = !included[i] ? 0.27 : !support[i] ? 0.52 : 1;
    for (let r = y; r < Math.min(y + step, height); r++) {
      for (let c = x; c < Math.min(x + step, width); c++) {
        const j = r * width + c, gray = image[j] * (1 - opacity * (color ? 1 : 1 - alpha));
        for (let b = 0; b < 3; b++) bitmap.data[j * 4 + b] = gray + (color ? color[b] * opacity : 0);
        bitmap.data[j * 4 + 3] = 255;
      }
    }
  }
  context.putImageData(bitmap, 0, 0);
}

export type Contribution = "gained" | "off_mask" | "lost";
export const contributionText = {
  gained: "From tissue beyond the region", off_mask: "From squares outside the tissue mask", lost: "Omitted inside the region",
};

// Use the exact native counts and masks sent with this measurement. Expose the
// underlying squares only if the links account for the entire published delta.
export function contributions(area: HdArea, level: RegionScale, grid: DisplayGrid) {
  const native = decodeGrid(area, area.levels[0]);
  const sets: Record<Contribution, number[]> = { gained: [], off_mask: [], lost: [] };
  const sums = { gained: 0, off_mask: 0, lost: 0 };
  const { width } = grid.frame;
  for (let n = 0; n < native.raw.length; n++) {
    const value = native.raw[n];
    if (!value) continue;
    const parent = Math.floor(n / (width * grid.step)) * grid.cols + Math.floor((n % width) / grid.step);
    const eligible = grid.included[parent] && grid.support[parent];
    const reason = !native.support[n] ? (eligible ? "off_mask" : null)
      : native.included[n] ? (eligible ? null : "lost") : (eligible ? "gained" : null);
    if (!reason) continue;
    sets[reason].push(n);
    sums[reason] += value;
  }
  for (const key of Object.keys(sets) as Contribution[]) {
    if (sums[key] !== level[key]) return null;
    sets[key].sort((a,b) => native.raw[b] - native.raw[a]);
  }
  return { native, sets };
}

export function traceGrid(native: DisplayGrid, indices: number[]): DisplayGrid {
  // The counted pixels can sit just beyond the selected rectangle or tissue
  // mask. Highlight those explicitly, keeping unselected pixels grayscale.
  const included = new Uint8Array(native.raw.length);
  for (const n of indices) included[n] = 1;
  return { ...native, included, support: included, maximum: native.raw[indices[0]] };
}
