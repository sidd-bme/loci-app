/** Renderer supplies identities and bounded options; trusted engine owns all data/artwork. */
export type StatisticsFigureQuery = {
  x_metric: string | null; y_metric: string | null;
  filters: Array<{ metric: string; min?: number; max?: number }>;
  sort: { metric: string; direction: "asc" | "desc" } | null;
  offset: number; limit: number; plot_limit: number; bins: number; selected_label: number | null;
};
type FigureBounds = { x: [number, number]; y: [number, number] };
export type StatisticsFigureDomain = { mode: "full" } | ({ mode: "current" } & FigureBounds);
export type StatisticsFigureAxes = Record<"x" | "y", "linear" | "log10">;
/** Log scatter limits travel as fractions. Only the engine reconstructs the canonical display domain. */
export type StatisticsFigureView = { mode: "full" } | ({ mode: "view" } & FigureBounds);
type FigureBinding = {
  source_id: string; source_sha256: string; result_id: string; revision_hash: string;
  query_sha256: string; membership_sha256: string; width_mm: number; height_mm: number;
};
type LogFigure = { axes: StatisticsFigureAxes; domain: StatisticsFigureView };
export type StatisticsFigureExportRequest = FigureBinding & {
  query: StatisticsFigureQuery; preset: "publication-monochrome";
} & StatisticsFigurePlot;
export type StatisticsFigurePlot =
  | { schema_version: "loci.statistics-figure-request/v1"; chart: "histogram" | "scatter"; domain: StatisticsFigureDomain }
  | ({ schema_version: "loci.statistics-figure-request/v2"; chart: "scatter" } & LogFigure);
export type StatisticsFigureArtifact = { sha256: string; size_bytes: number };
export type StatisticsFigureExportReceipt = FigureBinding & {
  basename: string; width_px: number; height_px: number; dpi: 600;
  artifacts: Record<"figure.svg" | "figure.png" | "manifest.json", StatisticsFigureArtifact>;
} & (
  | { schema_version: "loci.statistics-figure-receipt/v1" }
  | ({ schema_version: "loci.statistics-figure-receipt/v2" } & LogFigure)
);

export const FIGURE_BINDINGS = ["source_id", "source_sha256", "result_id", "revision_hash", "query_sha256", "membership_sha256"] as const;
const FIGURE_ARTIFACT_LIMITS = { "figure.svg": 4 * 1024 * 1024, "figure.png": 32 * 1024 * 1024, "manifest.json": 1024 * 1024 };
const STATISTICS_FIGURE_MAX_EDGE = 8192;
export const STATISTICS_FIGURE_MAX_PIXELS = 16_000_000;
const HASH = /^[a-f0-9]{64}$/u;
const ID = /^[a-f0-9]{32}$/u;
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid statistics figure record.");
  return value as Record<string, unknown>;
}
function keys(value: Record<string, unknown>, expected: readonly string[]): void {
  if (Object.keys(value).length !== expected.length || expected.some(key => !Object.hasOwn(value, key)))
    throw new Error("Unsupported statistics figure fields.");
}
function finite(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new Error("Statistics figure numbers must be finite.");
  return value;
}
function integer(value: unknown, low: number, high: number): void {
  const number = finite(value);
  if (!Number.isSafeInteger(number) || number < low || number > high) throw new Error("Statistics figure integer is out of bounds.");
}
function metric(value: unknown, nullable = false): void {
  if (nullable && value === null) return;
  // Intensity identifiers are hex encoded UTF-8 source channel names.
  if (typeof value !== "string" || !value.length || value.length > 560 || /[\u0000-\u001f\u007f]/u.test(value))
    throw new Error("Invalid statistics metric identity.");
}
export function statisticsFigurePixels(widthMm: number, heightMm: number): [number, number] {
  if (finite(widthMm) < 40 || widthMm > 300 || finite(heightMm) < 40 || heightMm > 300)
    throw new Error("Choose statistics figure dimensions between 40 and 300 mm.");
  const dimensions: [number, number] = [Math.round(widthMm / 25.4 * 600), Math.round(heightMm / 25.4 * 600)];
  if (dimensions.some((edge) => edge > STATISTICS_FIGURE_MAX_EDGE) || dimensions[0] * dimensions[1] > STATISTICS_FIGURE_MAX_PIXELS)
    throw new Error("Statistics figure exceeds the bounded raster allocation.");
  return dimensions;
}
export function checkedStatisticsFigureRequest(value: unknown): StatisticsFigureExportRequest {
  const request = object(value);
  const log = request.schema_version === "loci.statistics-figure-request/v2";
  keys(request, ["schema_version", ...FIGURE_BINDINGS, "query", "chart", "domain", "width_mm", "height_mm", "preset", ...(log ? ["axes"] : [])]);
  if ((!log && request.schema_version !== "loci.statistics-figure-request/v1") || request.preset !== "publication-monochrome" ||
      !(request.chart === "scatter" || (!log && request.chart === "histogram")))
    throw new Error("Unsupported statistics figure options.");
  if (log) {
    const axes = object(request.axes);
    keys(axes, ["x", "y"]);
    if ([axes.x, axes.y].some(scale => scale !== "linear" && scale !== "log10") || (axes.x !== "log10" && axes.y !== "log10"))
      throw new Error("Choose a log10 relationship axis.");
  }
  for (const key of ["source_id", "result_id"]) if (typeof request[key] !== "string" || !ID.test(request[key] as string)) throw new Error("Invalid statistics figure identity.");
  for (const key of ["source_sha256", "revision_hash", "query_sha256", "membership_sha256"]) if (typeof request[key] !== "string" || !HASH.test(request[key] as string)) throw new Error("Invalid statistics figure hash.");
  statisticsFigurePixels(request.width_mm as number, request.height_mm as number);
  const query = object(request.query);
  keys(query, ["x_metric", "y_metric", "filters", "sort", "offset", "limit", "plot_limit", "bins", "selected_label"]);
  metric(query.x_metric, true); metric(query.y_metric, true);
  if (!Array.isArray(query.filters) || query.filters.length > 8) throw new Error("Invalid statistics filters.");
  for (const item of query.filters) {
    const filter = object(item);
    keys(filter, ["metric", ...(Object.hasOwn(filter, "min") ? ["min"] : []), ...(Object.hasOwn(filter, "max") ? ["max"] : [])]);
    metric(filter.metric);
    if (!Object.hasOwn(filter, "min") && !Object.hasOwn(filter, "max")) throw new Error("Statistics filter needs a bound.");
    if (Object.hasOwn(filter, "min")) finite(filter.min);
    if (Object.hasOwn(filter, "max")) finite(filter.max);
    if (Object.hasOwn(filter, "min") && Object.hasOwn(filter, "max") && Number(filter.min) > Number(filter.max)) throw new Error("Unordered statistics filter.");
  }
  if (query.sort !== null) {
    const sort = object(query.sort); keys(sort, ["metric", "direction"]); metric(sort.metric);
    if (sort.direction !== "asc" && sort.direction !== "desc") throw new Error("Invalid statistics sort.");
  }
  integer(query.offset, 0, 100000); integer(query.limit, 1, 200); integer(query.plot_limit, 1, 2000); integer(query.bins, 1, 64);
  if (query.selected_label !== null) integer(query.selected_label, 1, 0xffffffff);
  const domain = object(request.domain);
  if (domain.mode === "full") keys(domain, ["mode"]);
  else if (domain.mode === (log ? "view" : "current")) {
    keys(domain, ["mode", "x", "y"]);
    for (const axis of ["x", "y"]) {
      const extent = domain[axis];
      if (!Array.isArray(extent) || extent.length !== 2) throw new Error("Invalid statistics figure domain.");
      const low = finite(extent[0]), high = finite(extent[1]);
      // A 1e-7 zoom span starting near 1 can round down by a fraction of one ulp.
      if (low > high || (log && (low < 0 || high > 1 || high - low < 9.9999999e-8)))
        throw new Error("Invalid statistics figure domain.");
    }
  } else throw new Error("Invalid statistics figure domain mode.");
  return value as StatisticsFigureExportRequest;
}

/** Both callers reject stale bindings. Only the main process knows the chosen path. */
export function checkedFigurePublication(value: unknown, request: StatisticsFigureExportRequest,
  expectedName?: string): StatisticsFigureExportReceipt {
  const receipt = object(value);
  const log = request.schema_version === "loci.statistics-figure-request/v2";
  keys(receipt, ["schema_version", ...FIGURE_BINDINGS, "basename", "width_mm", "height_mm", "width_px", "height_px",
    "dpi", "artifacts", ...(log ? ["axes", "domain"] : [])]);
  if (receipt.schema_version !== (log ? "loci.statistics-figure-receipt/v2" : "loci.statistics-figure-receipt/v1") ||
      typeof receipt.basename !== "string" || !receipt.basename || /[/\\\u0000-\u001f\u007f]/u.test(receipt.basename) ||
      (expectedName !== undefined && receipt.basename !== expectedName) || FIGURE_BINDINGS.some(key => receipt[key] !== request[key]))
    throw new Error("The saved figure does not match the requested population.");
  if (log) {
    const axes = object(receipt.axes), domain = object(receipt.domain);
    keys(axes, ["x", "y"]);
    if (domain.mode !== request.domain.mode)
      throw new Error("The saved figure does not match the requested axes and view.");
    keys(domain, request.domain.mode === "full" ? ["mode"] : ["mode", "x", "y"]);
    for (const axis of ["x", "y"] as const) {
      const bounds = domain[axis];
      if (axes[axis] !== request.axes[axis] ||
          (request.domain.mode === "view" && (!Array.isArray(bounds) || bounds.length !== 2 ||
            bounds[0] !== request.domain[axis][0] || bounds[1] !== request.domain[axis][1])))
        throw new Error("The saved figure does not match the requested axes and view.");
    }
  }
  const [width, height] = statisticsFigurePixels(request.width_mm, request.height_mm);
  if (receipt.width_mm !== request.width_mm || receipt.height_mm !== request.height_mm ||
      receipt.width_px !== width || receipt.height_px !== height || receipt.dpi !== 600)
    throw new Error("Statistics figure receipt dimensions disagree with the request.");
  const artifacts = object(receipt.artifacts);
  keys(artifacts, Object.keys(FIGURE_ARTIFACT_LIMITS));
  for (const [name, limit] of Object.entries(FIGURE_ARTIFACT_LIMITS)) {
    const artifact = object(artifacts[name]);
    keys(artifact, ["sha256", "size_bytes"]);
    if (typeof artifact.sha256 !== "string" || !HASH.test(artifact.sha256)) throw new Error("Invalid statistics figure artifact identity.");
    integer(artifact.size_bytes, 1, limit);
  }
  return value as StatisticsFigureExportReceipt;
}
