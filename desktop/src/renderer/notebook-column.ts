import type { ResearchDesktopApi, ResearchResult } from "../shared/research-contracts";
import type { PopulationResponse, PopulationRow } from "./ResearchPopulationExplorer";
import type { NumericDomain } from "./population-chart-view";

const MAX_OBJECTS = 2_000;
const PAGE_SIZE = 1_000;
export const MAX_CSV_BYTES = 1024 * 1024;
const id = (v: unknown): v is string => typeof v === "string" && /^[a-f0-9]{32}$/.test(v);
const hash = (v: unknown): v is string => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
const positive = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v > 0;
const keys = ["source_id", "source_sha256", "result_id", "revision_hash", "label_sha256", "label", "pixel_count"];
const stale = "The saved objects or masks changed. Reopen the result and download a fresh template.";

type ObjectPosition = { label: number; centroid_index: [number, number]; pixels: number };
export type NotebookTarget = {
  binding: string[];
  shape: [number, number];
  objects: Map<number, ObjectPosition>;
};
type Reading = { text: string; value: number | null };
export type NotebookColumn = {
  target: NotebookTarget;
  name: string;
  readings: Map<number, Reading>;
  range: NumericDomain;
  missing: number;
  zeros: number;
  bytes: ArrayBuffer;
  sha256: string;
};

export function supportsNotebook(result: ResearchResult) {
  const labels = result.arrays?.labels;
  const shape = labels?.shape;
  return result.schema === "loci.research-result/v1" && id(result.id) && id(result.source_id) &&
    hash(result.revision_hash) && hash(result.source_sha256) && hash(labels?.sha256) &&
    labels?.dtype === "uint32" && Array.isArray(shape) && shape.length === 2 && shape.every(positive) &&
    shape[0] * shape[1] <= 16_777_216 && result.arrays?.image?.shape?.length === 2 &&
    shape.every((n, i) => n === result.arrays?.image?.shape?.[i]) &&
    positive(result.object_count) && result.object_count <= MAX_OBJECTS;
}

// Read all stored measurements, never a scatter sample, filtered page or preview.
// correction_info strictly verifies the source and opens the checked array. Its
// logical uint32 digest is distinct from the .npy artifact hash in the catalog.
export async function readNotebookTarget(api: ResearchDesktopApi, result: ResearchResult, current: () => boolean): Promise<NotebookTarget> {
  if (!supportsNotebook(result)) throw new Error(stale);
  const [height, width] = result.arrays!.labels.shape!;
  const objects = new Map<number, ObjectPosition>();
  let pixelTotal = 0;
  for (let offset = 0; offset < result.object_count; offset += PAGE_SIZE) {
    if (!current()) throw new Error(stale);
    const page = await api.execute("result", { result_id: result.id, offset, limit: PAGE_SIZE }) as {
      result: ResearchResult; total_rows: number; measurements: Record<string, unknown>[];
    };
    const saved = page?.result;
    if (!saved || !supportsNotebook(saved) || saved.id !== result.id || saved.revision_hash !== result.revision_hash ||
        saved.source_id !== result.source_id || saved.source_sha256 !== result.source_sha256 ||
        saved.arrays!.labels.sha256 !== result.arrays!.labels.sha256 ||
        saved.arrays!.labels.shape![0] !== height || saved.arrays!.labels.shape![1] !== width ||
        saved.object_count !== result.object_count || page.total_rows !== result.object_count ||
        !Array.isArray(page.measurements) || page.measurements.length !== Math.min(PAGE_SIZE, result.object_count - offset))
      throw new Error(stale);
    for (const row of page.measurements) {
      const { label, centroid_index: center, voxel_count: pixels } = row;
      if (!positive(label) || label > 0xffffffff || objects.has(label) || !positive(pixels) ||
          row.index_axes !== "YX" || row.measure_kind !== "area" || !Array.isArray(center) || center.length !== 2 ||
          !Number.isFinite(center[0]) || !Number.isFinite(center[1]) ||
          center[0] < 0 || center[0] > height - 1 || center[1] < 0 || center[1] > width - 1)
        throw new Error(stale);
      pixelTotal += pixels;
      objects.set(label, { label, centroid_index: [center[0], center[1]], pixels });
    }
  }
  if (!current() || pixelTotal > height * width) throw new Error(stale);
  const mask = await api.execute("correction_info", { result_id: result.id, revision_hash: result.revision_hash }) as {
    result_id: string; revision_hash: string; label_sha256: string; shape: number[]; label_ids: number[];
  };
  if (!current() || mask?.result_id !== result.id || mask.revision_hash !== result.revision_hash ||
      !hash(mask.label_sha256) || !Array.isArray(mask.shape) || mask.shape.length !== 2 ||
      mask.shape[0] !== height || mask.shape[1] !== width || !Array.isArray(mask.label_ids) ||
      mask.label_ids.length !== objects.size || new Set(mask.label_ids).size !== objects.size ||
      mask.label_ids.some(label => !objects.has(label))) throw new Error(stale);
  const target: NotebookTarget = {
    binding: [result.source_id, result.source_sha256!, result.id, result.revision_hash, mask.label_sha256],
    shape: [height, width], objects,
  };
  // The visible page might predate a relink. Check the current registered
  // source against the result after correction_info verified the source bytes.
  // This read is for identity only. Never use its plot sample as membership.
  const live = await api.execute("population_query", {
    result_id: result.id, revision_hash: result.revision_hash, offset: 0, limit: 1, plot_limit: 1,
  }) as PopulationResponse;
  if (!current() || live?.schema !== "loci.population/v1" || live.filtered_count !== objects.size ||
      !Array.isArray(live.rows) || live.rows.length !== 1 || !agreesWithPage(target, live)) throw new Error(stale);
  return target;
}

export function agreesWithPage(target: NotebookTarget, data: PopulationResponse) {
  const matches = (row: PopulationRow) => {
    const object = target.objects.get(row.label);
    return object && row.index_axes === "YX" && object.pixels === row.values.voxel_count &&
      object.centroid_index.every((n, index) => n === row.centroid_index[index]);
  };
  const [source, sourceHash, result, revision] = target.binding;
  return data.source_id === source && data.source_sha256 === sourceHash && data.result_id === result &&
    data.revision_hash === revision && data.total_count === target.objects.size &&
    data.rows.every(matches) && (!data.selected || Boolean(matches(data.selected.row)));
}

export function notebookTemplate(target: NotebookTarget) {
  const prefix = target.binding.join(",");
  const lines = [keys.join(",") + ",score"];
  for (const { label, pixels } of target.objects.values()) lines.push(`${prefix},${label},${pixels},`);
  return lines.join("\r\n") + "\r\n";
}

export class NotebookInputError extends Error {}

// Deliberately narrow CSV profile. All fields may be quoted (R write.csv),
// but no supported value contains a literal quote, comma or line break.
function fields(line: string) {
  if (line.length <= 512) {
    const cells = line.split(",");
    if (cells.length === keys.length + 1 && cells.every(cell => /^[^"]*$|^"[^"]*"$/.test(cell)))
      return cells.map(cell => cell.startsWith('"') ? cell.slice(1, -1) : cell);
  }
  throw new NotebookInputError("Keep the CSV columns from the template and use a decimal point for numbers.");
}

function reading(text: string, label: number): Reading {
  if (text === "" || text === "NA") return { text, value: null };
  const value = Number(text);
  if (text.length > 64 || !/^[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$/.test(text) ||
      !Number.isFinite(value) || (value === 0 && /[1-9]/.test(text.split(/[eE]/)[0])))
    throw new NotebookInputError(`Object #${label} needs a finite decimal value or a blank cell.`);
  // The numeric copy drives the colour scale only. Display the original spelling.
  return { text, value };
}

export async function linkNotebookColumn(target: NotebookTarget, bytes: ArrayBuffer): Promise<NotebookColumn> {
  if (bytes.byteLength > MAX_CSV_BYTES) throw new NotebookInputError("Choose a CSV up to 1 MiB.");
  let csv: string;
  try { csv = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch { throw new NotebookInputError("Save the CSV as UTF-8 and try again."); }
  const lines = csv.split(/\r?\n/, MAX_OBJECTS + 3);
  if (lines.at(-1) === "") lines.pop();
  const header = fields(lines.shift() ?? "");
  const name = header[keys.length];
  if (keys.some((key, index) => header[index] !== key) || keys.includes(name) ||
      !/^[A-Za-z](?:[A-Za-z0-9_ ]{0,38}[A-Za-z0-9_])?(?: \([A-Za-z0-9%µ²³^.-]{1,12}\))?$/.test(name) ||
      name.includes("  "))
    throw new NotebookInputError("Keep the first seven template headings. Name the last column like score or Cell area (µm²).");
  const readings = new Map<number, Reading>();
  let min = Infinity, max = -Infinity, missing = 0, zeros = 0;
  for (const line of lines) {
    const row = fields(line);
    if (row[0] !== target.binding[0] || row[1] !== target.binding[1])
      throw new NotebookInputError("This CSV belongs to another image. Choose the source used for the template.");
    if (row[2] !== target.binding[2] || row[3] !== target.binding[3])
      throw new NotebookInputError("The result or revision differs. Open the original result or download a new template.");
    if (row[4] !== target.binding[4])
      throw new NotebookInputError("The masks differ. Download a new template for the current masks.");
    const label = Number(row[5]);
    const object = target.objects.get(label);
    if (!object || row[5] !== String(label)) throw new NotebookInputError("A label is absent from this mask. Keep the original label numbers.");
    if (readings.has(label)) throw new NotebookInputError(`Object #${label} appears twice. Keep one row per object.`);
    if (row[6] !== String(object.pixels)) throw new NotebookInputError(`Pixel count changed for object #${label}. Keep the original counts.`);
    const cell = reading(row[7], label);
    readings.set(label, cell);
    if (cell.value === null) missing++;
    else {
      if (cell.value === 0) zeros++;
      min = Math.min(min, cell.value);
      max = Math.max(max, cell.value);
    }
  }
  if (readings.size !== target.objects.size)
    throw new NotebookInputError(`Found ${readings.size} of ${target.objects.size} rows. Keep every object and leave missing values blank.`);
  if (missing === readings.size) throw new NotebookInputError("Enter at least one number in the last column before linking.");
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const sha256 = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
  return { target, name, readings, range: [min, max], missing, zeros, bytes, sha256 };
}
