import { validLifRegion, type LifRegion } from "./lif-emission";

const roles = ["A", "B", "background", "sample"] as const;
export type LifAreas = Record<typeof roles[number], LifRegion>;
export interface MapLifRequest { preview_id: string; areas: LifAreas }
export interface ExportLifRequest extends MapLifRequest { result_sha256: string }
export type LifLayer = "mix" | "A" | "B" | "error";
export interface LifFit {
  source_sha256: string;
  result_sha256: string;
  areas: LifAreas;
  sample_pixels: number;
  omitted: number;
  condition: number;
  rms: number;
  mean_peaks: [number, number];
  peak_max: number;
  rms_max: number;
  observed: number[];
  fitted: number[];
  band_rms: number[];
  maps: Record<LifLayer, string>;
}
export type LifMapResponse = LifFit | { unresolved: string };

function exact(value: unknown, keys: string) {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    && Object.keys(value).sort().join(",") === keys;
}

export function validAreas(value: LifAreas, w: number, h: number) {
  return exact(value, roles.join(",")) && roles.every(k => validLifRegion(value[k], w, h));
}

export function checkedFit(value: unknown, areas: LifAreas, source: {
  sha: string; width: number; height: number; bands: number;
}): LifMapResponse {
  const v = value as LifFit;
  if (exact(value, "unresolved")) {
    const { unresolved } = value as { unresolved: unknown };
    if (typeof unresolved === "string" && /^[A-Za-z0-9 ,.]{1,150}$/u.test(unresolved)) return { unresolved };
  }
  const { width, height, bands } = source;
  const vector = (v: unknown, n: number, nonnegative: boolean) =>
    Array.isArray(v) && v.length === n && Array.from(v).every(x => Number.isFinite(x) && (!nonnegative || x >= 0));
  const size = areas.sample[2] * areas.sample[3];
  if (!exact(v, "areas,band_rms,condition,fitted,maps,mean_peaks,observed,omitted,peak_max,result_sha256,rms,rms_max,sample_pixels,source_sha256")
    || v.source_sha256 !== source.sha || typeof v.result_sha256 !== "string" || !/^[0-9a-f]{64}$/u.test(v.result_sha256)
    || !validAreas(v.areas, width, height) || roles.some(k => v.areas[k].some((x,i) => x !== areas[k][i]))
    || bands < 3 || !Number.isFinite(v.condition) || v.condition < 1 || v.condition > 10
    || !Number.isInteger(v.omitted) || v.omitted < 0 || v.omitted >= width * height
    || !Number.isInteger(v.sample_pixels) || v.sample_pixels < Math.max(1, size - v.omitted)
    || v.sample_pixels > Math.min(size, width * height - v.omitted)
    || ![v.rms, v.peak_max, v.rms_max].every(x => Number.isFinite(x) && x >= 0)
    || !vector(v.mean_peaks, 2, true) || !vector(v.band_rms, bands, true)
    || !vector(v.observed, bands, false) || !vector(v.fitted, bands, false)
    || !exact(v.maps, "A,B,error,mix") || !Object.values(v.maps).every(p => typeof p === "string"
      && p.length <= 1_100_000 && /^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/]+={0,2}$/u.test(p)))
    throw new Error("Couldn’t verify the spectral maps. Reopen this scan.");
  return v;
}
