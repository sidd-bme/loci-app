import { version } from "../../package.json";
import { checkedLifScan, validLifRegion, type LifRegion, type LifSignal, type LifValues } from "../shared/lif-emission";

export const roles = ["A", "B", "Background"] as const;
export type Role = typeof roles[number];
export type Regions = Partial<Record<Role, LifValues>>;
export type Plot = "raw" | "net";
export type ReadRegion = (roi: LifRegion) => Promise<LifValues>;

export const pixels = (scan: LifValues) => scan.roi[2] * scan.roi[3];
export const sameArea = (a: LifRegion, b: LifRegion) => a.every((value, i) => value === b[i]);
export const center = (band: LifSignal) => (band.start_nm + band.end_nm) / 2;
export const format = (n: number) => n !== 0 && Math.abs(n) < 0.001 ? n.toExponential(3) :
  n.toLocaleString(undefined, { maximumSignificantDigits: 6, useGrouping: false });
export const interval = (band: LifSignal) => `${format(band.start_nm)}–${format(band.end_nm)} nm`;

export function matchRegion(scan: LifValues, roi: LifRegion, value: unknown) {
  const next = checkedLifScan(value, { sha: scan.source_sha256, roi });
  if (next.width !== scan.width || next.height !== scan.height || next.bit_depth !== scan.bit_depth
    || next.display_max !== scan.display_max || next.bands.length !== scan.bands.length
    || next.bands.some((b, i) => b.start_nm !== scan.bands[i].start_nm || b.end_nm !== scan.bands[i].end_nm))
    throw new Error("The scan changed.");
  return next;
}

export function intersect([x, y, w, h]: LifRegion, [u, v, s, t]: LifRegion) {
  return x < u + s && u < x + w && y < v + t && v < y + h;
}

export function regionIssue({ A, B, Background }: Partial<Record<Role, LifRegion>>) {
  if (A && B && sameArea(A, B)) return "Choose different areas for A and B.";
  if (Background && ((A && intersect(A, Background)) || (B && intersect(B, Background))))
    return "Keep the background outside both regions.";
  return null;
}

function strongest(values: bigint[]) {
  const best = values.reduce((a, b) => a > b ? a : b);
  return best <= 0n ? [] : values.flatMap((v, i) => v === best ? [i] : []);
}

/** Each trace has a constant denominator. Rank exact numerators even when the products
 * exceed Number.MAX_SAFE_INTEGER or two displayed means round to the same value. */
export function signal(area: LifValues, background?: LifValues) {
  if (background) matchRegion(area, background.roi, background);
  const n = pixels(area);
  const m = background ? pixels(background) : 1;
  const sums = area.bands.map(b => BigInt(b.sum));
  const numerators = background
    ? sums.map((s, i) => s * BigInt(m) - BigInt(background.bands[i].sum) * BigInt(n))
    : null;
  return {
    raw: area.bands.map(b => b.sum / n),
    net: numerators?.map(v => Number(v) / (n * m)) ?? null,
    rawBest: strongest(sums),
    netBest: numerators && strongest(numerators),
    ceiling: area.bands.flatMap((b, i) => b.at_ceiling > 0 ? [i] : []),
  };
}

export function spacing(bands: LifSignal[]) {
  const width = bands[0].end_nm - bands[0].start_nm;
  // Compare the reported edges directly. Subtracting rounded centres can invent
  // a tiny overlap between two abutting intervals (for example a 0.2 nm step).
  const step = bands.length > 1 ? bands[1].start_nm - bands[0].start_nm : 0;
  const overlap = bands.length > 1 ? Math.max(0, bands[0].end_nm - bands[1].start_nm) : 0;
  return { width, step, overlap };
}

const schema = "loci.lif-comparison/v1";
const columns = [
  "schema", "desktop_version", "source_sha256", "width_px", "height_px", "bit_depth", "display_max",
  "plot", "selected_band_1based", "region", "roi_x", "roi_y", "roi_width", "roi_height", "n",
  "band_1based", "start_nm", "end_nm", "center_nm", "step_nm", "adjacent_overlap_nm",
  "sum", "raw_mean", "minimum", "maximum", "at_ceiling", "net_mean",
  "raw_rank", "net_rank", "raw_ceiling_any_band", "net_input_ceiling_any_band",
];
const header = columns.join("\t");
export const maxTableBytes = 128 * 1024;

function rank(indices: number[], i: number) {
  if (!indices.length) return "no_positive";
  return !indices.includes(i) ? "other" : indices.length === 1 ? "strongest" : "tied";
}

function rows({ A, B, Background }: Regions, selected: number, plot: Plot, producer: string) {
  if (!A || !B || (plot === "net" && !Background) || !Number.isInteger(selected)
    || selected < 0 || selected >= A.bands.length || regionIssue({ A: A.roi, B: B.roi, Background: Background?.roi }))
    throw new Error("Incomplete comparison.");
  matchRegion(A, A.roi, A);
  matchRegion(A, B.roi, B);
  const { step, overlap } = spacing(A.bands);
  const bgCeiling = Background?.bands.some(b => b.at_ceiling > 0);
  const lines: string[] = [];
  for (const [role, scan] of [["A", A], ["B", B], ["Background", Background]] as const) {
    if (!scan) continue;
    const trace = signal(scan, role === "Background" ? undefined : Background);
    const clipped = trace.ceiling.length > 0;
    scan.bands.forEach((b, i) => {
      lines.push([schema, producer, scan.source_sha256, scan.width, scan.height, scan.bit_depth, scan.display_max,
        plot, selected + 1, role, ...scan.roi, pixels(scan), i + 1, b.start_nm, b.end_nm, center(b), step, overlap,
        b.sum, trace.raw[i], b.minimum, b.maximum, b.at_ceiling, trace.net?.[i] ?? "",
        rank(trace.rawBest, i), trace.netBest ? rank(trace.netBest, i) : "",
        Number(clipped), trace.net ? Number(clipped || bgCeiling) : ""].join("\t"));
    });
  }
  return lines;
}

async function checksum(lines: string[]) {
  const bytes = new TextEncoder().encode([header, ...lines].join("\n"));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
}

export async function comparisonTable(regions: Regions, selected: number, plot: Plot) {
  const lines = rows(regions, selected, plot, version);
  const sha = await checksum(lines);
  return [header + "\ttable_sha256", ...lines.map(line => line + "\t" + sha)].join("\n");
}

/** Trust only bounded coordinates as requests. Reconstruct every field from new, verified
 * native reads, including ranks, subtraction, counts and every individual interval. */
export async function restoreComparison(text: string, scan: LifValues, read: ReadRegion) {
  const invalid = () => new Error("Use an unchanged comparison TSV from this scan.");
  if (text.length > maxTableBytes) throw invalid();
  const [keys, ...records] = text.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n");
  const n = scan.bands.length;
  if (keys !== header + "\ttable_sha256" || (records.length !== 2 * n && records.length !== 3 * n)) throw invalid();
  const sha = records[0].slice(-64);
  if (!/^[0-9a-f]{64}$/u.test(sha) || records.some(row => !row.endsWith("\t" + sha))) throw invalid();
  const lines = records.map(row => row.slice(0, -65));
  if (sha !== await checksum(lines)) throw invalid();
  const first = lines[0].split("\t");
  const get = (name: string) => first[columns.indexOf(name)];
  const selected = Number(get("selected_band_1based")) - 1;
  const plot = get("plot");
  const producer = get("desktop_version");
  if (get("schema") !== schema || !/^\d{1,9}\.\d{1,9}\.\d{1,9}$/u.test(producer) || get("source_sha256") !== scan.source_sha256
    || !Number.isInteger(selected) || selected < 0 || selected >= n
    || (plot !== "raw" && !(plot === "net" && lines.length === 3 * n))) throw invalid();
  const bounds: Partial<Record<Role, LifRegion>> = {};
  const start = columns.indexOf("roi_x");
  for (let i = 0; i < lines.length / n; i++) {
    const roi = lines[i * n].split("\t").slice(start, start + 4).map(Number);
    if (!validLifRegion(roi, scan.width, scan.height)) throw invalid();
    bounds[roles[i]] = roi;
  }
  if (regionIssue(bounds)) throw invalid();
  const regions: Regions = {};
  for (const role of roles) {
    const roi = bounds[role];
    if (roi) regions[role] = matchRegion(scan, roi, await read(roi));
  }
  const fresh = rows(regions, selected, plot, producer);
  if (fresh.some((row, i) => row !== lines[i])) throw invalid();
  return { regions, selected, plot } as const;
}
