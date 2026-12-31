/** All indices are zero-based. Only main holds the ephemeral local file identity. */
export interface AcquisitionSeries {
  index: number;
  field: number;
  tile: number | null;
  width: number;
  height: number;
  channels: number;
  depth: number;
  frames: number;
  dtype: "uint8" | "uint16";
  spacing_um: [number | null, number | null, number | null];
  interval_s: number | null;
}

interface Catalogue {
  format: "LIF" | "CZI";
  size_bytes: number;
  series: AcquisitionSeries[];
}
export interface Acquisition extends Catalogue {
  acquisition_id: string;
  source_name: string;
}
export interface AcquisitionChoice {
  acquisition_id: string;
  series: number;
}
export interface PlaneCoordinates {
  c: number;
  z: number;
  t: number;
}
export const detailEdge = 160;
export interface DetailOrigin { x: number; y: number }
export type AcquisitionRequest = AcquisitionChoice & PlaneCoordinates & { thumbnail: boolean; detail?: DetailOrigin };
export interface AcquisitionSamples extends PlaneCoordinates {
  detail?: DetailOrigin;
  series: number;
  step: number;
  width: number;
  height: number;
  samples: string;
}

const index = (n: number, size: number) => Number.isSafeInteger(n) && n >= 0 && n < size;
const size = (n: number) => Number.isSafeInteger(n) && n > 0;
const scale = (n: unknown) => n === null || (typeof n === "number" && n > 0 && Number.isFinite(n));

export function checkedCatalogue(data: unknown): Catalogue & { identity: string } {
  const value = data as Catalogue & { identity: string };
  const fail = () => new Error("Unable to verify this acquisition. Choose Convert vendor images.");
  if (!value || (value.format !== "LIF" && value.format !== "CZI") ||
      !size(value.size_bytes) || typeof value.identity !== "string" || !/^[a-f0-9]{64}$/u.test(value.identity) ||
      !Array.isArray(value.series) || !value.series.length || value.series.length > 4096) throw fail();
  const series = value.series.map((s, i) => {
    if (!s || s.index !== i || !index(s.field, 4096) || (s.tile !== null && !index(s.tile, 4096)) ||
        ![s.width, s.height, s.channels, s.depth, s.frames].every(n => size(n) && n <= 1_000_000) ||
        s.channels > 64 || (s.dtype !== "uint8" && s.dtype !== "uint16") || !Array.isArray(s.spacing_um) ||
        s.spacing_um.length !== 3 || !s.spacing_um.every(scale) || !scale(s.interval_s)) throw fail();
    const { field, tile, width, height, channels, depth, frames, dtype, spacing_um, interval_s } = s;
    return { index: i, field, tile, width, height, channels, depth, frames, dtype, spacing_um, interval_s };
  });
  return { format: value.format, size_bytes: value.size_bytes, identity: value.identity, series };
}

export function checkedChoice(grant: Acquisition | undefined, input: unknown, sample: boolean): AcquisitionSeries {
  const req = input as AcquisitionRequest;
  const detail = sample && Object.hasOwn(req ?? {}, "detail");
  const fields = detail ? "acquisition_id,c,detail,series,t,thumbnail,z" : "acquisition_id,c,series,t,thumbnail,z";
  if (!grant || !req || req.acquisition_id !== grant.acquisition_id || !index(req.series, grant.series.length) ||
      Object.keys(req).sort().join(",") !== (sample ? fields : "acquisition_id,series"))
    throw new Error("Choose a series in the current acquisition.");
  const s = grant.series[req.series];
  if (sample && (typeof req.thumbnail !== "boolean" || !index(req.c, s.channels) ||
      !index(req.t, s.frames) || !index(req.z, s.depth)))
    throw new Error("Choose a channel, plane and frame in this series.");
  if (detail && (req.thumbnail || !req.detail || Object.keys(req.detail).sort().join(",") !== "x,y" ||
      !index(req.detail.x, Math.max(1, s.width - detailEdge + 1)) ||
      !index(req.detail.y, Math.max(1, s.height - detailEdge + 1))))
    throw new Error("Choose a pixel detail inside this field.");
  return s;
}

export function checkedSamples(input: unknown, request: AcquisitionRequest, s: AcquisitionSeries): AcquisitionSamples {
  const plane = input as AcquisitionSamples;
  const { detail } = request;
  const edge = detail ? detailEdge : request.thumbnail ? 128 : 640;
  const widthPx = detail ? Math.min(s.width, edge) : s.width;
  const heightPx = detail ? Math.min(s.height, edge) : s.height;
  if (!plane || plane.series !== request.series || plane.c !== request.c || plane.z !== request.z ||
      (detail ? (plane.detail?.x !== detail.x || plane.detail?.y !== detail.y || plane.step !== 1)
        : plane.detail !== undefined) ||
      plane.t !== request.t || !size(plane.step) || plane.width !== Math.ceil(widthPx / plane.step) ||
      plane.height !== Math.ceil(heightPx / plane.step) || plane.width > edge || plane.height > edge ||
      typeof plane.samples !== "string" ||
      plane.samples.length !== 4 * Math.ceil(plane.width * plane.height * (s.dtype === "uint8" ? 1 : 2) / 3) ||
      !/^[A-Za-z0-9+/]+={0,2}$/u.test(plane.samples)) throw new Error("Could not verify the selected preview.");
  const { series, c, z, t, step, width, height, samples } = plane;
  return { series, c, z, t, step, width, height, samples, ...(detail && { detail }) };
}
