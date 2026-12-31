/** Detector intervals in nm. ROI uses zero-based pixel edges on the native XY grid. */
export type LifRegion = [number, number, number, number];
export interface LifSignal {
  start_nm: number;
  end_nm: number;
  sum: number;
  minimum: number;
  maximum: number;
  at_ceiling: number;
}

export interface LifValues {
  schema: "loci.lif-emission/v1";
  source_sha256: string;
  width: number;
  height: number;
  bit_depth: number;
  roi: LifRegion;
  display_max: number;
  bands: LifSignal[];
}

export interface LifEmissionScan extends LifValues {
  bands: (LifSignal & { preview: string })[];
}

export interface LifPreview {
  source_name: string;
  preview_id: string;
  scan: LifEmissionScan;
}

export interface LifRegionRequest {
  preview_id: string;
  roi: LifRegion;
}

function whole(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max;
}

export function validLifRegion(roi: unknown, width: number, height: number): roi is LifRegion {
  if (!Array.isArray(roi) || roi.length !== 4) return false;
  const [x, y, w, h] = roi;
  return whole(x, 0, width - 1) && whole(y, 0, height - 1)
    && whole(w, 1, width - x) && whole(h, 1, height - y);
}

function fields(value: unknown, keys: string): boolean {
  return !!value && typeof value === "object" && !Array.isArray(value)
    && Object.keys(value).sort().join(",") === keys;
}

type BoundArea = { roi: LifRegion; sha: string };
export function checkedLifScan(value: unknown): LifEmissionScan;
export function checkedLifScan(value: unknown, expected: BoundArea): LifValues;
export function checkedLifScan(value: unknown, expected?: BoundArea): LifValues {
  const invalid = () => { throw new Error("Could not verify the selected Leica spectrum."); };
  const s = value as LifEmissionScan;
  if (!fields(s, "bands,bit_depth,display_max,height,roi,schema,source_sha256,width")
    || s.schema !== "loci.lif-emission/v1" || typeof s.source_sha256 !== "string"
    || !/^[0-9a-f]{64}$/u.test(s.source_sha256) || !whole(s.width, 1, 16384)
    || !whole(s.height, 1, 16384) || !validLifRegion(s.roi, s.width, s.height)
    || (s.bit_depth !== 8 && s.bit_depth !== 16)
    || !Array.isArray(s.bands) || !whole(s.bands.length, 2, 64)
    || s.width * s.height * s.bands.length * (s.bit_depth / 8) > 128 * 1024 * 1024) invalid();
  const region = expected?.roi ?? [0, 0, s.width, s.height];
  const count = s.roi[2] * s.roi[3];
  const ceiling = 2 ** s.bit_depth - 1;
  if (!whole(s.display_max, 1, ceiling) || (expected && s.source_sha256 !== expected.sha)
    || s.roi.some((v, i) => v !== region[i])) invalid();
  let max = 0;
  const keys = expected ? "at_ceiling,end_nm,maximum,minimum,start_nm,sum"
    : "at_ceiling,end_nm,maximum,minimum,preview,start_nm,sum";
  for (const [i, band] of s.bands.entries()) {
    if (!fields(band, keys)
      || !Number.isFinite(band.start_nm) || !Number.isFinite(band.end_nm)
      || band.start_nm <= 0 || band.start_nm >= band.end_nm || band.end_nm > 100_000
      || (i && band.start_nm <= s.bands[i - 1].start_nm)
      || !whole(band.minimum, 0, s.display_max) || !whole(band.maximum, band.minimum, s.display_max)
      || !whole(band.sum, band.minimum * count, band.maximum * count)
      || !whole(band.at_ceiling, 0, count) || (band.at_ceiling > 0) !== (band.maximum === ceiling)
      || (!expected && (typeof band.preview !== "string" || band.preview.length > 360_000
        || !/^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/]+={0,2}$/u.test(band.preview)))) invalid();
    max = Math.max(max, band.maximum);
    const step = i ? s.bands[1].start_nm - s.bands[0].start_nm : 0;
    if (Math.abs(band.start_nm - s.bands[0].start_nm - i * step) > 1e-7
      || Math.abs(band.end_nm - s.bands[0].end_nm - i * step) > 1e-7) invalid();
  }
  if (!expected && Math.max(1, max) !== s.display_max) invalid();
  return s;
}
