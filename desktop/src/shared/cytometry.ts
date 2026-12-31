// Only bounded aggregates and opaque file handles cross into the desktop window.
export type CytometryPair = [number, number];
export interface CytometryAxis { channel: string; transform: "linear" | "logicle" }
export type CytometryGate = { id: string; parent: string; axes: CytometryAxis[] } & (
  | { kind: "rectangle"; bounds: CytometryPair[] }
  | { kind: "polygon"; vertices: CytometryPair[] }
);
export interface CytometryRequest {
  panel_sha256: string;
  compensation: "recorded" | "embedded";
  gates: CytometryGate[];
  population: string;
  axes: CytometryAxis[];
  bins: number;
}

export interface CytometryChannel {
  id: string;
  name: string;
  index: number;
  unit: "recorded channel" | "log channel" | "time ticks" | "compensated scale";
  range: CytometryPair;
  bits: number;
  pnr: number;
  gain: number;
  amplification: CytometryPair;
  logicle: { t: number; m: number; w: number; a: number };
  compensated: boolean;
}
export interface CytometryPopulation {
  id: string;
  parent: string | null;
  count: number;
  percent_total: number;
  percent_parent: number | null;
  statistics: { channel: string; mean: number | null; median: number | null }[];
  membership_sha256: string;
}
export interface CytometryResult {
  schema: "loci.cytometry/v1";
  engine_version: string;
  flowio_version: string;
  flowutils_version: string;
  numpy_version: string;
  sha256: string;
  byte_length: number;
  version: string;
  datatype: "I" | "F" | "D";
  timestep_seconds: number | null;
  event_count: number;
  panel_sha256: string;
  channels: CytometryChannel[];
  spillover: { channels: string[]; matrix: number[][] } | null;
  request: CytometryRequest;
  populations: CytometryPopulation[];
  // Full-sample axis ranges. Rows increase in Y, with X varying fastest.
  plot: { ranges: CytometryPair[]; counts: number[]; bins: number; count: number };
  warnings: string[];
}
export interface CytometryDocument extends CytometryResult { name: string; token: string }
export type CytometryFormat = "csv" | "json";
export interface CytometryApi {
  open(): Promise<CytometryDocument[]>;
  analyze(token: string, request: CytometryRequest): Promise<CytometryDocument>;
  loadStrategy(token: string): Promise<CytometryDocument | null>;
  cancel(): Promise<void>;
  setDirty(dirty: boolean): Promise<void>;
  export(tokens: string[], request: CytometryRequest, format: CytometryFormat): Promise<boolean>;
}
declare global {
  interface Window { lociCytometry?: CytometryApi }
}

export const MAX_CYTOMETRY_GATES = 16;
export const MAX_CYTOMETRY_VERTICES = 64;

function check(condition: unknown, message = "Invalid FCS analysis. Reopen the sample."): asserts condition {
  if (!condition) throw new Error(message);
}
function record(value: unknown, fields?: string[]) {
  check(typeof value === "object" && value !== null && !Array.isArray(value));
  if (fields) check(Object.keys(value).length === fields.length && fields.every(k => Object.hasOwn(value, k)));
  return value as Record<string, unknown>;
}
function list(value: unknown, min: number, max = min): unknown[] {
  check(Array.isArray(value) && value.length >= min && value.length <= max);
  for (let i = 0; i < value.length; i++) check(Object.hasOwn(value, i));
  return value;
}
function token(value: unknown, pattern: RegExp) {
  check(typeof value === "string" && value.length <= 128 && pattern.test(value));
  return value;
}
const hash = (value: unknown) => token(value, /^[0-9a-f]{64}$/);
const channelId = (value: unknown) => token(value, /^c[0-9a-f]{16}$/);
const softwareVersion = (value: unknown) => token(value, /^[0-9][0-9.a-zA-Z+_-]{0,47}$/);
function finite(value: unknown) {
  check(typeof value === "number" && Number.isFinite(value));
  return value;
}
function integer(value: unknown, min: number, max: number) {
  const n = finite(value);
  check(Number.isSafeInteger(n) && n >= min && n <= max);
  return n;
}
function pair(value: unknown): CytometryPair {
  const [a, b] = list(value, 2);
  return [finite(a), finite(b)];
}
function coordinates(value: unknown) {
  const p = pair(value);
  // An integer in the JSON sent to Python must also round-trip exactly through JS.
  check(p.every(x => Math.abs(x) <= 1e30 && (!Number.isInteger(x) || Number.isSafeInteger(x) || Math.abs(x) >= 1e21)),
    "Gate coordinates exceed the supported precision.");
  return p;
}
function axes(value: unknown): CytometryAxis[] {
  const result = list(value, 1, 2).map((item): CytometryAxis => {
    const axis = record(item, ["channel", "transform"]);
    check(axis.transform === "linear" || axis.transform === "logicle");
    return { channel: channelId(axis.channel), transform: axis.transform };
  });
  check(result[0].channel !== result[1]?.channel, "Choose two different channels.");
  return result;
}

// The worker accepts simple polygons only. Check drafts before sending any operation.
function polygon(value: unknown) {
  const vertices = list(value, 3, MAX_CYTOMETRY_VERTICES).map(coordinates);
  const cross = ([x, y]: CytometryPair, [u, v]: CytometryPair, [a, b]: CytometryPair) =>
    (u - x) * (b - y) - (v - y) * (a - x);
  const n = vertices.length;
  for (let i = 0; i < n; i++) {
    const a = vertices[i], b = vertices[(i + 1) % n];
    check(cross(a, b, vertices[(i + n - 1) % n]) !== 0, "Remove repeated points and straight-line vertices.");
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      const c = vertices[j], d = vertices[(j + 1) % n];
      if ([0, 1].some(k => Math.max(a[k], b[k]) < Math.min(c[k], d[k]) ||
        Math.max(c[k], d[k]) < Math.min(a[k], b[k]))) continue;
      check(cross(a, b, c) * cross(a, b, d) > 0 || cross(c, d, a) * cross(c, d, b) > 0,
        "Move the vertices so the polygon edges do not cross.");
    }
  }
  return vertices;
}

export function validateCytometryRequest(value: unknown): CytometryRequest {
  const r = record(value, ["panel_sha256", "compensation", "gates", "population", "axes", "bins"]);
  check(r.compensation === "recorded" || r.compensation === "embedded");
  const ids = new Set(["all"]);
  const gates = list(r.gates, 0, MAX_CYTOMETRY_GATES).map((item): CytometryGate => {
    const { kind } = record(item);
    check(kind === "rectangle" || kind === "polygon");
    const g = record(item, ["id", "parent", "kind", "axes", kind === "rectangle" ? "bounds" : "vertices"]);
    const id = token(g.id, /^g[1-9][0-9]{0,3}$/);
    check(!ids.has(id) && typeof g.parent === "string" && ids.has(g.parent));
    ids.add(id);
    const base = { id, parent: g.parent, axes: axes(g.axes) };
    if (kind === "polygon") {
      check(base.axes.length === 2);
      return { ...base, kind, vertices: polygon(g.vertices) };
    }
    const bounds = list(g.bounds, base.axes.length).map(coordinates);
    check(bounds.every(([a, b]) => a < b), "Each minimum must be below its maximum.");
    return { ...base, kind, bounds };
  });
  check(typeof r.population === "string" && ids.has(r.population));
  return { panel_sha256: hash(r.panel_sha256), compensation: r.compensation,
    gates, population: r.population, axes: axes(r.axes), bins: integer(r.bins, 8, 128) };
}

// Match the reader's limited detector vocabulary. Neither $PnS nor arbitrary TEXT is display data.
const detector = /^(?:time|[A-Z]|[FS]SC(?:[- ]?[A-Z])?|FL\d{1,2}|(?:CH|CD|[BRVYG])\d{1,3}|(?:BUV|BV|BB|AF|APC|FITC|PE|PerCP|Pacific Blue|Alexa(?: Fluor)?|AmCyan|DAPI|PI|GFP|YFP|RFP)(?:[ -]?(?:Cy|eFluor|H)?\d{1,3}(?:\.5)?)?)(?:[ -]?[AHW])?$/i;
const knownWarnings = new Set([
  "Check prior processing. Acquisition or transformation metadata is present.",
  "Physical calibration metadata is present. No unit conversion was applied.",
  "Recorded log channels already contain instrument log amplification.",
  "Some detector names are hidden. Check their parameter numbers in the source.",
  "Verify the matrix and prior processing before using compensated values.",
  "Embedded spillover is available and has not been applied.",
]);

function channel(value: unknown, index: number, datatype: CytometryResult["datatype"]): CytometryChannel {
  const c = record(value);
  const name = c.name === `Parameter ${index}` ? String(c.name) : token(c.name, detector);
  const bits = integer(c.bits, 8, 64);
  check(c.index === index && (datatype === "I" ? [8, 16, 24, 32].includes(bits) : bits === (datatype === "F" ? 32 : 64)));
  const pnr = integer(c.pnr, 2, Math.min(2 ** bits, 2 ** 32));
  const gain = finite(c.gain);
  const amplification = pair(c.amplification);
  const [decades, zero] = amplification;
  check(gain > 0 && gain <= 1e30 && ((decades === 0 && zero === 0) ||
    (datatype === "I" && gain === 1 && decades > 0 && decades <= 15 && zero > 0 && zero <= 1e30)));
  const range = pair(c.range);
  check(range[0] <= range[1] && range.every(x => Math.abs(x) <= 1e30));
  const logicle = record(c.logicle);
  check(logicle.t === pnr && logicle.m === 4.5 && logicle.w === 0.5 && logicle.a === 0);
  const unit = c.compensated ? "compensated scale" : name.toLowerCase() === "time" ? "time ticks"
    : decades ? "log channel" : "recorded channel";
  check(typeof c.compensated === "boolean" && c.unit === unit);
  return { id: channelId(c.id), name, index, unit, range, bits, pnr, gain, amplification,
    logicle: { t: pnr, m: logicle.m, w: logicle.w, a: logicle.a }, compensated: c.compensated };
}

function readSpillover(value: unknown, ids: Set<string>) {
  if (value === null) return null;
  const s = record(value);
  const channels = list(s.channels, 2, ids.size).map(channelId);
  const n = channels.length;
  check(new Set(channels).size === n && channels.every(id => ids.has(id)));
  const matrix = list(s.matrix, n).map((row, i) => {
    const entries = list(row, n).map(finite);
    check(entries[i] === 1 && entries.every(x => Math.abs(x) <= 1e30));
    return entries;
  });
  return { channels, matrix };
}

function readPopulations(value: unknown, request: CytometryRequest, channels: CytometryChannel[], total: number) {
  const counts = new Map<string, number>();
  return list(value, request.gates.length + 1).map((item, i): CytometryPopulation => {
    const p = record(item);
    const { id, parent } = i ? request.gates[i - 1] : { id: "all", parent: null };
    check(p.id === id && p.parent === parent);
    const denominator = parent ? counts.get(parent)! : total;
    const count = integer(p.count, parent ? 0 : total, denominator);
    counts.set(id, count);
    const percent_total = 100 * count / total;
    const percent_parent = parent && denominator ? 100 * count / denominator : null;
    check(p.percent_total === percent_total && p.percent_parent === percent_parent);
    const statistics = list(p.statistics, channels.length).map((entry, j) => {
      const s = record(entry);
      const { id: channel, range: [low, high] } = channels[j];
      check(s.channel === channel);
      if (!count) {
        check(s.mean === null && s.median === null);
        return { channel, mean: null, median: null };
      }
      const mean = finite(s.mean), median = finite(s.median);
      // The worker sums float64 values. Allow roundoff for the mean of a constant column.
      const tolerance = Math.max(Math.abs(low), Math.abs(high)) * 1e-12;
      check(median >= low && median <= high && mean >= low - tolerance && mean <= high + tolerance);
      return { channel, mean, median };
    });
    return { id, parent, count, percent_total, percent_parent, statistics, membership_sha256: hash(p.membership_sha256) };
  });
}

/** Rebuild the permitted renderer payload. Do not forward additional worker or source fields. */
export function sanitizeCytometryResult(
  value: unknown, expectedRequest?: CytometryRequest, expectedSha256?: string,
): CytometryResult {
  const r = record(value);
  check(r.schema === "loci.cytometry/v1" && (r.version === "3.0" || r.version === "3.1"));
  const datatype = r.datatype;
  check(datatype === "I" || datatype === "F" || datatype === "D");
  const sha256 = hash(r.sha256), panel_sha256 = hash(r.panel_sha256);
  const request = validateCytometryRequest(r.request);
  check(request.panel_sha256 === panel_sha256 && (expectedSha256 === undefined || expectedSha256 === sha256) &&
    (expectedRequest === undefined || JSON.stringify(request) === JSON.stringify(validateCytometryRequest(expectedRequest))),
  "The FCS source or analysis changed. Reopen the sample.");
  const event_count = integer(r.event_count, 1, 2_000_000);
  const channels = list(r.channels, 1, 64).map((item, i) => channel(item, i + 1, datatype));
  const ids = new Set(channels.map(c => c.id));
  check(event_count * channels.length <= 16_000_000 && ids.size === channels.length);
  check([request, ...request.gates].every(g => g.axes.every(a => ids.has(a.channel))));
  const spillover = readSpillover(r.spillover, ids);
  check(request.compensation === "recorded" || spillover);
  for (const c of channels) {
    const matched = !!spillover?.channels.includes(c.id);
    check(!(matched && c.name.toLowerCase() === "time") && c.compensated === (request.compensation === "embedded" && matched));
  }
  const populations = readPopulations(r.populations, request, channels, event_count);
  const plot = record(r.plot);
  const { bins } = request;
  const count = populations.find(p => p.id === request.population)!.count;
  check(plot.bins === bins && plot.count === count);
  const ranges = list(plot.ranges, request.axes.length).map(pair);
  check(ranges.every(([a, b]) => b > a && Number.isFinite(b - a)));
  request.axes.forEach((axis, i) => {
    if (axis.transform !== "linear") return;
    const [lo, hi] = channels.find(c => c.id === axis.channel)!.range;
    const [left, right] = ranges[i];
    // The worker expands constant or nearly constant domains to keep histogram edges distinct.
    const pad = Math.max(Math.abs(lo) * .01, .5);
    const nearConstant = hi - lo <= 256 * Math.max(Number.MIN_VALUE, Math.max(Math.abs(lo), Math.abs(hi)) * Number.EPSILON);
    check((left === lo && right === hi) || (nearConstant && left === lo - pad && right === hi + pad));
  });
  const counts = list(plot.counts, bins ** ranges.length).map(n => integer(n, 0, count));
  check(counts.reduce((sum, n) => sum + n, 0) === count);
  const timestep_seconds = r.timestep_seconds === null ? null : finite(r.timestep_seconds);
  check(timestep_seconds === null || (timestep_seconds > 0 && timestep_seconds <= 1e30));
  const warnings = list(r.warnings, 0, knownWarnings.size).map(note => {
    check(typeof note === "string" && knownWarnings.has(note));
    return note;
  });
  return {
    schema: r.schema, engine_version: softwareVersion(r.engine_version), flowio_version: softwareVersion(r.flowio_version),
    flowutils_version: softwareVersion(r.flowutils_version), numpy_version: softwareVersion(r.numpy_version),
    sha256, byte_length: integer(r.byte_length, 1, 128 * 1024 * 1024), version: r.version,
    datatype, timestep_seconds, event_count, panel_sha256, channels, spillover, request,
    populations, plot: { ranges, counts, bins, count }, warnings,
  };
}
