import { PopulationGroups, type PopulationHighlight } from "./PopulationGroups";
import { memo, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, LocateFixed, Maximize2, Plus, SlidersHorizontal } from "lucide-react";
import type { ResearchDesktopApi, ResearchResult } from "../shared/research-contracts";
import PopulationChart, { linearScatterAxes, populationMetricName } from "./PopulationChart";
import { displayMeasurementUnit } from "./measurement-unit";
import PopulationChartDialog from "./PopulationChartDialog";
import PopulationFigureExport from "./PopulationFigureExport";
import { NotebookValue, useNotebookColumn } from "./NotebookColumn";
import { reviewLabel } from "./ResearchReviewHistory";
import { ScientificNumber } from "./ScientificNumber";
import { resultTitle } from "./result-title";
import { fullChartView, populationNumber, type ChartView } from "./population-chart-view";
import "./ResearchPopulationExplorer.css";

export type PopulationMetric = { id: string; label: string; kind: string; unit: string; channel?: string; statistic?: string };
export type PopulationRow = Record<string, unknown> & { label: number; values: Record<string, number | null>; centroid_index: number[]; index_axes: string };
export type PopulationFilter = { metric: string; min?: number; max?: number };
type PopulationSummary = { metric: string | null; count: number; missing_count: number; min: number | null; max: number | null; mean: number | null; median: number | null };
type PopulationQuery = { x_metric?: string; y_metric?: string; filters: PopulationFilter[]; sort?: { metric: string; direction: "asc" | "desc" }; offset: number; bins: number };
export type PopulationResponse = {
  schema: "loci.population/v1"; result_id: string; revision_hash: string; source_id: string; source_sha256: string;
  metrics: PopulationMetric[]; query: { x_metric: string | null; y_metric: string | null; filters: PopulationFilter[]; sort: PopulationQuery["sort"] | null;
    offset: number; limit: number; bins: number; plot_limit: number; selected_label: number | null };
  total_count: number; filtered_count: number;
  accounting: { filter_excluded_count: number; filter_missing_count: number; scatter_missing_count: number; metric_missing_counts: Record<string, number> };
  rows: PopulationRow[]; selected: { row: PopulationRow; filtered_index: number | null } | null;
  scatter_log10: Record<"x" | "y", { min: number | null; max: number | null; values: (number | null)[] }>;
  scatter: { points: Array<{ label: number; x: number; y: number }>; total_count: number; displayed_count: number; sampled: boolean; sampling: string };
  histogram: { metric: string | null; edges: number[]; counts: number[]; finite_count: number; missing_count: number; endpoints: "left-closed-right-open-last-closed" };
  summaries: { x: PopulationSummary; y: PopulationSummary };
  membership_sha256: string; query_sha256: string;
};
export type ResearchPopulationExplorerProps = {
  api: ResearchDesktopApi; result: ResearchResult; selectedLabel: number | null;
  onSelect: (row: Record<string, unknown>) => void; onLocate: (row: Record<string, unknown>) => void;
  onEdit?: (target: { result_id: string; revision_hash: string; label: number }) => void;
  onMeasureCompartments?: () => void;
  onOpenReviewExport?: () => void;
  onHighlight?: (membership: PopulationHighlight | null) => void;
  active?: boolean; focused?: boolean; onToggleFocus?: () => void;
};
type FilterDraft = { key: number; metric: string; min: string; max: string };
const PAGE_SIZE = 25;
const PLOT_LIMIT = 500;
const MAX_LABEL = 0xffffffff;
const initialQuery = (): PopulationQuery => ({ filters: [], offset: 0, bins: 16 });
// A measured distance can exist even when the object is excluded from density.
const bandMetric = "spatial:band_index";
const number = populationNumber;
const metricName = populationMetricName;
const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0;
function checkedRow(value: unknown): value is PopulationRow {
  if (!value || typeof value !== "object") return false;
  const row = value as PopulationRow;
  return Number.isSafeInteger(row.label) && row.label > 0 && row.label <= MAX_LABEL && Boolean(row.values) && typeof row.values === "object" && !Array.isArray(row.values) &&
    Object.values(row.values).every((entry) => entry === null || (typeof entry === "number" && Number.isFinite(entry))) &&
    Array.isArray(row.centroid_index) && [2, 3].includes(row.centroid_index.length) && row.centroid_index.every(Number.isFinite) &&
    row.index_axes === (row.centroid_index.length === 2 ? "YX" : "ZYX");
}
// Check the engine projection against the raw pair without replacing its last
// bit. The worker also uses these coordinates for inclusive gates and figures.
function matchesLog(raw: number | null, projected: number | null): boolean {
  if (raw == null || raw <= 0) return projected === null;
  if (projected == null || !Number.isFinite(projected)) return false;
  const expected = Math.log10(raw);
  return Math.abs(projected - expected) <= 4 * Number.EPSILON * Math.abs(expected);
}

function validLogAxes(data: PopulationResponse): boolean {
  return (["x", "y"] as const).every(axis => {
    const log = data.scatter_log10?.[axis];
    return Array.isArray(log?.values) && log.values.length === data.scatter.points.length &&
      matchesLog(data.summaries[axis].min, log.min) && matchesLog(data.summaries[axis].max, log.max) &&
      data.scatter.points.every((point, i) => matchesLog(point[axis], log.values[i]));
  });
}

const normalizedFilters = (filters: PopulationFilter[]) => JSON.stringify(filters.map((filter) => [filter.metric, filter.min ?? null, filter.max ?? null]).sort());
function checkedResponse(value: unknown, result: ResearchResult, expected: PopulationQuery, selectedLabel: number | null): PopulationResponse {
  const data = value as PopulationResponse | null;
  if (!data || data.schema !== "loci.population/v1" || data.result_id !== result.id || data.revision_hash !== result.revision_hash ||
    data.source_id !== result.source_id || (result.source_sha256 !== undefined && data.source_sha256 !== result.source_sha256) ||
    !Array.isArray(data.metrics) || data.metrics.some((metric) => typeof metric.id !== "string" || typeof metric.label !== "string" || typeof metric.unit !== "string") ||
    new Set(data.metrics.map((metric) => metric.id)).size !== data.metrics.length ||
    !data.query || data.query.offset !== expected.offset || data.query.limit !== PAGE_SIZE || data.query.selected_label !== selectedLabel ||
    !isCount(data.total_count) || !isCount(data.filtered_count) || data.filtered_count > data.total_count ||
    !Array.isArray(data.rows) || data.rows.length > PAGE_SIZE || data.rows.some((row) => !checkedRow(row)) || new Set(data.rows.map((row) => row.label)).size !== data.rows.length ||
    !data.accounting || ![data.accounting.filter_excluded_count, data.accounting.filter_missing_count, data.accounting.scatter_missing_count].every(isCount) ||
    !data.scatter || !Array.isArray(data.scatter.points) || data.scatter.points.length > PLOT_LIMIT ||
    data.scatter.points.some((point) => !Number.isSafeInteger(point.label) || point.label < 1 || !Number.isFinite(point.x) || !Number.isFinite(point.y)) ||
    !isCount(data.scatter.total_count) || data.scatter.displayed_count !== data.scatter.points.length || typeof data.scatter.sampled !== "boolean" ||
    !data.histogram || !Array.isArray(data.histogram.edges) || !Array.isArray(data.histogram.counts) || data.histogram.edges.some((edge) => !Number.isFinite(edge)) ||
    data.histogram.counts.some((count) => !isCount(count)) || (data.histogram.counts.length > 0 && data.histogram.edges.length !== data.histogram.counts.length + 1) ||
    !isCount(data.histogram.finite_count) || !isCount(data.histogram.missing_count) || data.histogram.endpoints !== "left-closed-right-open-last-closed" ||
    (data.selected !== null && (!data.selected || !checkedRow(data.selected.row) || data.selected.row.label !== selectedLabel ||
      (data.selected.filtered_index !== null && (!isCount(data.selected.filtered_index) || data.selected.filtered_index >= data.filtered_count)))) ||
    !/^[a-f0-9]{64}$/.test(data.membership_sha256) || !/^[a-f0-9]{64}$/.test(data.query_sha256)) {
    throw new Error("The population response does not match this exact result, page and selection. Retry the query.");
  }
  const metricIds = new Set(data.metrics.map((metric) => metric.id));
  const metricValid = (metric: string | null) => metric === null ? metricIds.size === 0 : metricIds.has(metric);
  const edges = data.histogram.edges;
  const constantBin = data.histogram.counts.length === 1 && edges[0] === edges[1];
  const summaryValid = (summary: PopulationSummary | undefined, metric: string | null) => Boolean(summary && summary.metric === metric &&
    isCount(summary.count) && isCount(summary.missing_count) && summary.count + summary.missing_count === data.filtered_count &&
    (summary.count === 0 ? summary.min === null && summary.max === null && summary.mean === null && summary.median === null :
      [summary.min, summary.max, summary.mean, summary.median].every((value) => typeof value === "number" && Number.isFinite(value)) && summary.min! <= summary.max!));
  if (!metricValid(data.query.x_metric) || !metricValid(data.query.y_metric) || data.histogram.metric !== data.query.x_metric ||
    (expected.x_metric !== undefined && data.query.x_metric !== expected.x_metric) || (expected.y_metric !== undefined && data.query.y_metric !== expected.y_metric) ||
    data.query.plot_limit !== PLOT_LIMIT || data.query.bins !== expected.bins || !Array.isArray(data.query.filters) ||
    normalizedFilters(data.query.filters) !== normalizedFilters(expected.filters) ||
    (data.query.sort?.metric ?? null) !== (expected.sort?.metric ?? null) || (data.query.sort?.direction ?? null) !== (expected.sort?.direction ?? null) ||
    data.filtered_count + data.accounting.filter_excluded_count !== data.total_count || data.accounting.filter_missing_count > data.accounting.filter_excluded_count ||
    data.scatter.total_count + data.accounting.scatter_missing_count !== data.filtered_count || data.scatter.displayed_count > data.scatter.total_count ||
    data.scatter.sampled !== (data.scatter.total_count > PLOT_LIMIT) || data.scatter.displayed_count !== Math.min(data.scatter.total_count, PLOT_LIMIT) ||
    new Set(data.scatter.points.map((point) => point.label)).size !== data.scatter.points.length ||
    data.histogram.counts.reduce((sum, count) => sum + count, 0) !== data.histogram.finite_count ||
    data.histogram.finite_count + data.histogram.missing_count !== data.filtered_count ||
    (data.histogram.counts.length === 0 && edges.length !== 0) || (!constantBin && edges.some((edge, index) => index > 0 && edge <= edges[index - 1])) ||
    !data.accounting.metric_missing_counts || [...metricIds].some((metric) => !isCount(data.accounting.metric_missing_counts[metric]) || data.accounting.metric_missing_counts[metric] > data.filtered_count) ||
    data.rows.length !== Math.min(PAGE_SIZE, Math.max(0, data.filtered_count - expected.offset)) ||
    data.rows.some((row) => [...metricIds].some((metric) => !(metric in row.values))) ||
    (data.selected?.filtered_index !== null && data.selected?.filtered_index !== undefined &&
      data.selected.filtered_index >= expected.offset && data.selected.filtered_index < expected.offset + data.rows.length &&
      data.rows[data.selected.filtered_index - expected.offset]?.label !== selectedLabel) ||
    !summaryValid(data.summaries?.x, data.query.x_metric) || !summaryValid(data.summaries?.y, data.query.y_metric) ||
    data.summaries.x.count !== data.histogram.finite_count || data.summaries.x.missing_count !== data.histogram.missing_count ||
    data.scatter.points.some((point) => point.x < data.summaries.x.min! || point.x > data.summaries.x.max! || point.y < data.summaries.y.min! || point.y > data.summaries.y.max!))
    throw new Error("Population counts, metric units or query binding are inconsistent. Retry the query.");
  if (!validLogAxes(data)) throw new Error("Plot coordinates do not match the measured values. Retry the query.");
  // The inspector, highlighted point and selected table row must agree. A
  // sampled-out or filtered-out object need not have a point or a page row.
  if (selectedLabel !== null) {
    const { selected, query } = data;
    const index = data.rows.findIndex(row => row.label === selectedLabel);
    const row = data.rows[index];
    const point = data.scatter.points.find(item => item.label === selectedLabel);
    if ((selected && data.metrics.some(metric => !(metric.id in selected.row.values))) ||
      (row && (!selected || selected.filtered_index !== expected.offset + index || row.index_axes !== selected.row.index_axes ||
        row.centroid_index.some((value, axis) => value !== selected.row.centroid_index[axis]) ||
        data.metrics.some(metric => row.values[metric.id] !== selected.row.values[metric.id]))) ||
      (point && (!selected || selected.filtered_index === null || !query.x_metric || !query.y_metric ||
        point.x !== selected.row.values[query.x_metric] || point.y !== selected.row.values[query.y_metric])))
      throw new Error("The selected object does not match the population table or chart. Retry the query.");
  }
  return data;
}

function checkSamePopulation(current: PopulationResponse, next: PopulationResponse) {
  if (next.source_sha256 !== current.source_sha256 || next.membership_sha256 !== current.membership_sha256 ||
    next.total_count !== current.total_count || next.filtered_count !== current.filtered_count ||
    next.query.x_metric !== current.query.x_metric || next.query.y_metric !== current.query.y_metric ||
    (next.query.offset === current.query.offset && next.rows.some((row, index) => row.label !== current.rows[index]?.label)))
    throw new Error("The filtered population changed. Retry the population before navigating.");
}

// Match a right-open histogram bin using an inclusive numeric filter without
// inadvertently including objects on the next bin's lower edge.
export function previousFloat(value: number): number {
  if (value === 0) return -Number.MIN_VALUE;
  const bytes = new DataView(new ArrayBuffer(8));
  bytes.setFloat64(0, value);
  bytes.setBigUint64(0, bytes.getBigUint64(0) + (value > 0 ? -1n : 1n));
  return bytes.getFloat64(0);
}

function MeasurementSummary({ data, axes }: { data: PopulationResponse; axes: PopulationMetric[] }) {
  if (!axes.length) return null;
  return <div className="population-summary">
    <table aria-label="Measurement summary">
      <thead><tr><th scope="col">Metric</th><th scope="col">Valid</th>
        <th scope="col">Mean</th><th scope="col">Median</th><th scope="col">Min</th><th scope="col">Max</th></tr></thead>
      <tbody>{axes.map(metric => {
        const stats = metric.id === data.summaries.x.metric ? data.summaries.x : data.summaries.y;
        return <tr key={metric.id} data-metric={metric.id}>
          <th scope="row">{metric.label} <span>{displayMeasurementUnit(metric.unit)}</span></th>
          <td>{number(stats.count)}{stats.missing_count > 0 && <small>{number(stats.missing_count)} missing</small>}</td>
          {(["mean", "median", "min", "max"] as const).map(key => {
            const value = stats[key];
            return <td key={key} data-statistic={key} title={value === null ? "No finite values" : String(value)}>
              {value === null ? "Missing" : number(value)}
            </td>;
          })}
        </tr>;
      })}</tbody>
    </table>
  </div>;
}

export const ResearchPopulationExplorer = memo(function ResearchPopulationExplorer(props: ResearchPopulationExplorerProps) {
  // Keying the inner component makes revision/source invalidation synchronous,
  // including filter drafts and any old plot's event handlers.
  const { result } = props;
  return <PopulationExplorer key={JSON.stringify([result.id, result.revision_hash, result.source_id, result.source_sha256,
    result.selection, result.schema, result.object_count, result.arrays?.labels?.sha256, result.arrays?.labels?.shape,
    result.arrays?.labels?.dtype, result.arrays?.image?.shape])} {...props} />;
});

function PopulationExplorer({ api, result, selectedLabel, onSelect, onLocate, onEdit, onHighlight, onMeasureCompartments, onOpenReviewExport, active = true, focused = false, onToggleFocus }: ResearchPopulationExplorerProps) {
  const [query, setQuery] = useState<PopulationQuery>(initialQuery);
  const [retry, setRetry] = useState(0);
  // Only selected_label can change without changing the verified page. Even
  // returning to a previous label needs its own current, exact query receipt.
  const pageScope = useMemo(() => ({ api, query, retry, active }), [api, query, retry, active]);
  const requestScope = useMemo(() => ({ pageScope, selectedLabel }), [pageScope, selectedLabel]);
  const [verified, setVerified] = useState<{ scope: typeof requestScope; response: PopulationResponse } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lookupPending, setLookupPending] = useState(false);
  const data = verified?.scope.pageScope.api === api ? verified.response : null;
  const pageReady = active && data !== null && verified?.scope.pageScope === pageScope;
  const ready = pageReady && verified.scope === requestScope && data.query.selected_label === selectedLabel;
  const loading = active && !pageReady && !error;
  const selectionPending = lookupPending || (pageReady && !ready);
  const [drafts, setDrafts] = useState<FilterDraft[]>([]);
  const [filterError, setFilterError] = useState<string | null>(null);
  const [labelDraft, setLabelDraft] = useState("");
  const [labelInvalid, setLabelInvalid] = useState(false);
  const [navigationMessage, setNavigationMessage] = useState<string | null>(null);
  const [histogramView, setHistogramView] = useState<ChartView>(fullChartView);
  const [scatterAxes, setScatterAxes] = useState(linearScatterAxes);
  const [scatterView, setScatterView] = useState<ChartView>(fullChartView);
  const [enlarged, setEnlarged] = useState<{ kind: "histogram" | "scatter"; labels?: ReadonlySet<number> } | null>(null);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const generation = useRef(0);
  const selectionGeneration = useRef(0);
  const nextFilter = useRef(0);
  const table = useRef<HTMLDivElement>(null);
  const locatingRow = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (focused || locatingRow.current === null) return;
    const label = locatingRow.current;
    locatingRow.current = null;
    if (label === selectedLabel) table.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: "nearest" });
  }, [focused, selectedLabel]);
  const restoreTableFocus = useRef(false);
  const prefetched = useRef<{ api: ResearchDesktopApi; key: string; response: PopulationResponse } | null>(null);
  const id = useId();
  const request = (label: number | null, page = query) => ({ result_id: result.id, revision_hash: result.revision_hash, ...page,
    limit: PAGE_SIZE, plot_limit: PLOT_LIMIT, selected_label: label });
  const scopeKey = (label: number | null, page = query) => JSON.stringify([
    result.id, result.revision_hash, result.source_id, result.source_sha256 ?? "", retry, page, label,
  ]);
  useLayoutEffect(() => {
    const handoff = prefetched.current;
    prefetched.current = null;
    setLookupPending(false); setError(null);
    if (!active) { setEnlarged(null); return; }
    const token = ++generation.current;
    selectionGeneration.current++;
    if (handoff?.api === api && handoff.key === scopeKey(selectedLabel)) {
      setVerified({ scope: requestScope, response: handoff.response });
    } else {
      // StrictMode can replay the effect before the microtask. Only dispatch
      // the live request, and invalidate old lookups at commit, before paint.
      void Promise.resolve().then(async () => {
        if (token !== generation.current) return;
        try {
          const value = await api.execute("population_query", request(selectedLabel));
          if (token !== generation.current) return;
          const response = checkedResponse(value, result, query, selectedLabel);
          if (pageReady) checkSamePopulation(data, response);
          setVerified({ scope: requestScope, response });
        } catch (caught) {
          if (token !== generation.current) return;
          setVerified(null); setEnlarged(null);
          setError(caught instanceof Error && caught.message ? caught.message : "Could not read this population. Retry the query.");
        }
      });
    }
    return () => { generation.current++; selectionGeneration.current++; };
    // The keyed component binds result/source. A reply must not trigger a read.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestScope]);
  const selectLabel = async (label: number) => {
    if (!ready || selectionPending) return;
    prefetched.current = null;
    const row = data.rows.find((item) => item.label === label) ?? (data.selected?.row.label === label ? data.selected.row : null);
    if (row) { onSelect(row); return; }
    const token = ++selectionGeneration.current;
    const scope = generation.current;
    setLookupPending(true); setError(null);
    try {
      const value = await api.execute("population_query", request(label));
      if (token !== selectionGeneration.current || scope !== generation.current) return;
      const checked = checkedResponse(value, result, query, label);
      checkSamePopulation(data, checked);
      const selected = checked.selected;
      if (!selected) throw new Error("This object is absent from the selected revision. Retry the query.");
      prefetched.current = { api, key: scopeKey(label), response: checked };
      onSelect(selected.row);
    } catch (caught) {
      if (token === selectionGeneration.current && scope === generation.current) {
        prefetched.current = null;
        setError(caught instanceof Error && caught.message ? caught.message : "Could not select this exact object.");
      }
    } finally { if (token === selectionGeneration.current && scope === generation.current) setLookupPending(false); }
  };
  const metrics = data?.metrics ?? [];
  const xMetric = metrics.find((metric) => metric.id === (query.x_metric ?? data?.query.x_metric));
  const yMetric = metrics.find((metric) => metric.id === (query.y_metric ?? data?.query.y_metric));
  const update = (patch: Partial<PopulationQuery>) => {
    setNavigationMessage(null); setLabelInvalid(false);
    if (patch.x_metric !== undefined || patch.y_metric !== undefined) setScatterAxes(linearScatterAxes);
    if (patch.x_metric !== undefined || patch.y_metric !== undefined || patch.filters !== undefined || patch.bins !== undefined) {
      setHistogramView(fullChartView()); setScatterView(fullChartView());
    }
    setQuery((current) => ({ ...current, ...patch, offset: patch.offset ?? 0 }));
  };
  const chooseNavigationRow = (row: PopulationRow, offset: number) => {
    table.current?.focus({ preventScroll: true });
    if (row.label === selectedLabel && offset === query.offset) {
      table.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: "nearest" });
      return;
    }
    restoreTableFocus.current = true;
    if (offset !== query.offset) update({ offset });
    onSelect(row);
  };
  const navigateToIndex = async (index: number) => {
    if (!ready || selectionPending || index < 0 || index >= data.filtered_count) return;
    prefetched.current = null;
    setNavigationMessage(null);
    const offset = Math.floor(index / PAGE_SIZE) * PAGE_SIZE;
    if (offset === query.offset) { chooseNavigationRow(data.rows[index - offset], offset); return; }
    const token = ++selectionGeneration.current;
    const scope = generation.current;
    const page = { ...query, offset };
    setLookupPending(true); setError(null);
    try {
      const value = await api.execute("population_query", request(selectedLabel, page));
      if (token !== selectionGeneration.current || scope !== generation.current) return;
      const response = checkedResponse(value, result, page, selectedLabel);
      checkSamePopulation(data, response);
      // A controlled parent may acknowledge the new label after the page
      // changes. Only that intermediate render can reuse this exact read.
      prefetched.current = { api, key: scopeKey(selectedLabel, page), response };
      chooseNavigationRow(response.rows[index - offset], offset);
    } catch (caught) {
      if (token === selectionGeneration.current && scope === generation.current) {
        prefetched.current = null;
        setError(caught instanceof Error && caught.message ? caught.message : "Could not read the next object. Retry the population.");
      }
    } finally { if (token === selectionGeneration.current && scope === generation.current) setLookupPending(false); }
  };
  const navigate = (direction: -1 | 1) => {
    if (!data) return;
    const index = data.selected?.filtered_index;
    void navigateToIndex(index === null || index === undefined
      ? query.offset + (direction === 1 ? 0 : data.rows.length - 1) : index + direction);
  };
  const goToLabel = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!ready || selectionPending) return;
    prefetched.current = null;
    const text = labelDraft.trim();
    const label = Number(text);
    if (!/^[0-9]+$/.test(text) || !Number.isSafeInteger(label) || label < 1 || label > MAX_LABEL) {
      setLabelInvalid(true);
      setNavigationMessage("Enter an object label from 1 to 4294967295 using whole-number digits."); return;
    }
    const visible = data.rows.find((item) => item.label === label);
    if (visible) {
      setLabelInvalid(false); setNavigationMessage(null); setError(null);
      chooseNavigationRow(visible, query.offset);
      return;
    }
    const token = ++selectionGeneration.current;
    const scope = generation.current;
    setLookupPending(true); setLabelInvalid(false); setNavigationMessage(null); setError(null);
    try {
      let target = data.selected;
      if (label !== selectedLabel) {
        const value = await api.execute("population_query", request(label));
        if (token !== selectionGeneration.current || scope !== generation.current) return;
        const response = checkedResponse(value, result, query, label);
        checkSamePopulation(data, response);
        target = response.selected;
      }
      if (!target) { setNavigationMessage(`Object #${label} is absent from this result revision. Check the label.`); return; }
      if (target.filtered_index === null) {
        setNavigationMessage(`Object #${label} is outside the current ranges. Clear or widen the filters to navigate to it.`); return;
      }
      const targetOffset = Math.floor(target.filtered_index / PAGE_SIZE) * PAGE_SIZE;
      chooseNavigationRow(target.row, targetOffset);
    } catch (caught) {
      if (token === selectionGeneration.current && scope === generation.current)
        setError(caught instanceof Error && caught.message ? caught.message : "Could not find this object. Retry the population.");
    } finally { if (token === selectionGeneration.current && scope === generation.current) setLookupPending(false); }
  };
  const resetDrafts = () => { setDrafts(query.filters.map((filter) => ({ key: nextFilter.current++, metric: filter.metric,
    min: filter.min === undefined ? "" : String(filter.min), max: filter.max === undefined ? "" : String(filter.max) }))); setFilterError(null); };
  const applyFilters = (event: React.FormEvent) => {
    event.preventDefault();
    try {
      const filters = drafts.map((draft): PopulationFilter => {
        const min = draft.min.trim() ? Number(draft.min) : undefined;
        const max = draft.max.trim() ? Number(draft.max) : undefined;
        if (!metrics.some((metric) => metric.id === draft.metric) || (min === undefined && max === undefined) ||
          (min !== undefined && !Number.isFinite(min)) || (max !== undefined && !Number.isFinite(max)) ||
          (min !== undefined && max !== undefined && min > max)) throw new Error("Each range needs a finite bound and minimum ≤ maximum.");
        return { metric: draft.metric, ...(min === undefined ? {} : { min }), ...(max === undefined ? {} : { max }) };
      });
      applyRanges(filters);
    } catch (caught) { setFilterError(caught instanceof Error ? caught.message : "Check the numeric ranges."); }
  };
  const applyRanges = (filters: PopulationFilter[]) => {
    setDrafts(filters.map((entry) => ({ key: nextFilter.current++, metric: entry.metric,
      min: entry.min === undefined ? "" : String(entry.min), max: entry.max === undefined ? "" : String(entry.max) })));
    setFilterError(null);
    update({ filters });
  };
  const binFilter = (index: number) => {
    if (!ready || selectionPending || !data.histogram.metric) return;
    const { edges, counts, metric } = data.histogram;
    const max = index === counts.length - 1 ? edges[index + 1] : previousFloat(edges[index + 1]);
    const prior = query.filters.filter((filter) => filter.metric === metric);
    const filter = { metric, min: Math.max(edges[index], ...prior.map((entry) => entry.min ?? -Infinity)),
      max: Math.min(max, ...prior.map((entry) => entry.max ?? Infinity)) };
    const filters = [...query.filters.filter((entry) => entry.metric !== metric), filter];
    if (filters.length > 8) { setFiltersOpen(true); setFilterError("Remove a range before adding this histogram range; at most eight ranges can apply."); return; }
    setFiltersOpen(true);
    applyRanges(filters);
  };
  const handleTableKey = (event: React.KeyboardEvent) => {
    if (!ready || selectionPending || event.altKey || event.ctrlKey || event.metaKey) return;
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    if (event.key === "ArrowDown" || event.key === "ArrowUp") navigate(event.key === "ArrowDown" ? 1 : -1);
    else void navigateToIndex(query.offset + (event.key === "Home" ? 0 : data.rows.length - 1));
  };
  // Only table navigation should pull the inspector down to the active row.
  // Picking an object in a plot must leave that plot in view.
  useEffect(() => {
    if (ready && !selectionPending && restoreTableFocus.current) {
      restoreTableFocus.current = false;
      table.current?.focus({ preventScroll: true });
      table.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: "nearest" });
    }
  }, [ready, selectionPending, data, selectedLabel]);
  const selected = ready ? data.selected : null;
  const highlightedLabel = selected?.row.label ?? null;
  const receiptReady = ready && !selectionPending && !error;
  const { column: notebook, panel: notebookPanel } = useNotebookColumn(api, result, data, receiptReady, !!error, onLocate);
  const axes = [xMetric, yMetric].filter((metric, index): metric is PopulationMetric =>
    !!metric && (index === 0 || metric.id !== xMetric?.id));
  const count = data?.filtered_count ?? 0;
  const paged = count > PAGE_SIZE || query.offset > 0;
  const hasRanges = drafts.length > 0 || query.filters.length > 0;
  function tableScope(total: number, rows: number) {
    if (count === 0) return "No matches";
    if (paged) {
      const range = `${number(query.offset + 1)}–${number(query.offset + rows)} of ${number(count)}`;
      return query.filters.length ? `${range} matches (${number(total)} total)` : range;
    }
    if (query.filters.length) return `${number(count)} of ${number(total)} in range`;
    return `${number(count)} ${count === 1 ? "object" : "objects"} in table`;
  }
  const excludedFromBands = result.kind === "spatial-distance-bands" && metrics.some(m => m.id === bandMetric)
    ? data?.accounting.metric_missing_counts[bandMetric] : undefined;
  const countedOnly = query.filters.length === 1 && query.filters[0].metric === bandMetric &&
    query.filters[0].min === 0 && query.filters[0].max === undefined;
  const draftChanged = JSON.stringify(drafts.map(({ metric, min, max }) => ({ metric, min, max }))) !==
    JSON.stringify(query.filters.map(({ metric, min, max }) => ({ metric, min: min === undefined ? "" : String(min), max: max === undefined ? "" : String(max) })));
  const downloadReceipt = () => {
    if (!receiptReady || draftChanged) return;
    const receipt = { schema: "loci.population-query-receipt/v1", result_id: data.result_id, revision_hash: data.revision_hash,
      source_id: data.source_id, source_sha256: data.source_sha256, source_selection: result.selection ?? null,
      query: data.query, metrics: data.metrics, total_count: data.total_count, filtered_count: data.filtered_count,
      accounting: data.accounting, scatter_sampling: { total_count: data.scatter.total_count, displayed_count: data.scatter.displayed_count,
        sampled: data.scatter.sampled, sampling: data.scatter.sampling }, membership_sha256: data.membership_sha256, query_sha256: data.query_sha256 };
    const url = URL.createObjectURL(new Blob([JSON.stringify(receipt, null, 2)], { type: "application/json" }));
    const anchor = document.createElement("a"); anchor.href = url; anchor.download = `loci-population-${data.revision_hash.slice(0, 12)}.json`;
    document.body.appendChild(anchor); anchor.click(); anchor.remove(); setTimeout(() => URL.revokeObjectURL(url), 0);
  };
  const chartProps = (kind: "histogram" | "scatter") => ({ kind, data: data!,
    view: kind === "histogram" ? histogramView : scatterView,
    onViewChange: kind === "histogram" ? setHistogramView : setScatterView,
    selectedLabel: highlightedLabel, onSelect: (label: number) => void selectLabel(label), onBinChoose: draftChanged ? undefined : binFilter,
    disabled: !ready || selectionPending,
  });
  return <section className="research-panel population-explorer" aria-label="Object population explorer" aria-busy={loading || selectionPending}>
    <header className="population-heading"><div><h2 className="sr-only">Statistics &amp; objects</h2>
      <strong className="population-binding" title={`Revision ${result.revision_hash}`}>{resultTitle(result)}
        {result.review && result.review.disposition !== "pending" && `, ${reviewLabel(result.review)}`}</strong>
      <p className="population-scope">{result.selection ? `T ${result.selection.t + 1}, Z ${result.selection.z + 1}${result.selection.z_stop === undefined ? "" : `–${result.selection.z_stop}`}` : "Source plane scope unavailable"}, {result.arrays?.labels?.shape?.length === 3 || result.arrays?.image?.shape?.length === 3 ? "3D objects" : "2D objects"}</p>
    </div>
      <div className="population-heading-actions">
        {pageReady && data.total_count > 0 && <button type="button" onClick={() => {
          table.current?.scrollIntoView?.({ block: "center" });
          table.current?.focus({ preventScroll: true });
        }}>Object table</button>}
        {onOpenReviewExport && <button type="button" onClick={onOpenReviewExport} title={query.filters.length ? "Choose full results or saved groups for export. Ranges apply to charts and figures." : undefined}>Export data</button>}
        {onToggleFocus && <button type="button" onClick={onToggleFocus} aria-pressed={focused}
          aria-label={focused ? "Return to image and statistics" : "Focus statistics workspace"}>
          {focused ? <ArrowLeft size={15} /> : <Maximize2 size={15} />}{focused ? "Show image" : "Focus statistics"}</button>}
      </div>
    </header>
    <div className="population-metrics">
      <label>X axis<select title={metricName(xMetric)} aria-label="Population X metric" value={xMetric?.id ?? ""} disabled={!metrics.length || loading}
        onChange={(event) => update({ x_metric: event.target.value })}>{!metrics.length && <option value="">No numeric metrics</option>}{metrics.map((metric) => <option key={metric.id} value={metric.id}>{metricName(metric)}</option>)}</select></label>
      <label>Y axis<select title={metricName(yMetric)} aria-label="Population Y metric" value={yMetric?.id ?? ""} disabled={!metrics.length || loading}
        onChange={(event) => update({ y_metric: event.target.value })}>{!metrics.length && <option value="">No numeric metrics</option>}{metrics.map((metric) => <option key={metric.id} value={metric.id}>{metricName(metric)}</option>)}</select></label>
    </div>
    <div className="population-filter-heading">
      {pageReady && !query.filters.length && <span role="status" className="population-counts">
        {number(data.total_count)} {data.total_count === 1 ? "object" : "objects"}
      </span>}
      {pageReady && query.filters.length > 0 && <p role="status" className="population-counts">{number(data.filtered_count)} of {number(data.total_count)} objects {countedOnly ? "counted in distance bands" : "match"}{!countedOnly ? `, ${number(data.accounting.filter_excluded_count)} excluded by ranges, ${number(data.accounting.filter_missing_count)} missing filter values` : ""}.</p>}
      {hasRanges && <button type="button" aria-expanded={filtersOpen} aria-controls={`${id}-filters`} onClick={() => setFiltersOpen((value) => !value)}>
        <SlidersHorizontal size={15} />{query.filters.length ? `Filters (${query.filters.length})` : "Filter objects"}</button>}
      <button type="button" disabled={loading || !metrics.length || drafts.length >= 8}
        onClick={() => { setFiltersOpen(true); setDrafts((current) => [...current, { key: nextFilter.current++, metric: xMetric?.id ?? metrics[0].id, min: "", max: "" }]); }}><Plus size={15} />Add range</button>
      {query.filters.length > 0 && <button type="button" disabled={loading} onClick={() => { setDrafts([]); setFilterError(null); setFiltersOpen(false); update({ filters: [] }); }}>Clear filters</button>}
    </div>
    <form id={`${id}-filters`} hidden={!filtersOpen || !hasRanges} className="population-filters" onChange={() => setFilterError(null)} onSubmit={applyFilters}
      onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); resetDrafts(); } }} aria-label="Population numeric filters">
      {!drafts.length && <p className="population-note">Apply to remove all ranges, or reset to keep the current filters.</p>}
      {drafts.map((draft, index) => <div className="population-filter" key={draft.key}>
        <label>Metric<select aria-label={`Range ${index + 1} metric`} disabled={loading} value={draft.metric}
          onChange={(event) => setDrafts((current) => current.map((entry) => entry.key === draft.key ? { ...entry, metric: event.target.value } : entry))}>{metrics.map((metric) => <option key={metric.id} value={metric.id}>{metricName(metric)}</option>)}</select></label>
        <div className="population-range-inputs"><label>Minimum<input inputMode="decimal" aria-label={index === 0 ? "Population minimum" : `Range ${index + 1} minimum`} value={draft.min} disabled={loading}
          aria-invalid={Boolean(filterError)} aria-describedby={filterError ? `${id}-filter-error` : undefined}
          onChange={(event) => setDrafts((current) => current.map((entry) => entry.key === draft.key ? { ...entry, min: event.target.value } : entry))} /></label>
          <label>Maximum<input inputMode="decimal" aria-label={index === 0 ? "Population maximum" : `Range ${index + 1} maximum`} value={draft.max} disabled={loading}
            aria-invalid={Boolean(filterError)} aria-describedby={filterError ? `${id}-filter-error` : undefined}
            onChange={(event) => setDrafts((current) => current.map((entry) => entry.key === draft.key ? { ...entry, max: event.target.value } : entry))} /></label>
          <button type="button" aria-label={`Remove range ${index + 1}`} disabled={loading} onClick={() => { setFilterError(null); setDrafts((current) => current.filter((entry) => entry.key !== draft.key)); }}>Remove</button></div>
      </div>)}
      {drafts.length > 0 && <p className="population-note">Ranges include both endpoints and exclude missing values.</p>}
      {filterError && <p id={`${id}-filter-error`} role="alert">{filterError}</p>}
      {draftChanged && <div className="population-actions"><button type="submit" className="btn-primary" disabled={loading}>Apply filter</button>
        <button type="button" disabled={loading} onClick={resetDrafts}>Reset draft</button></div>}
    </form>
    {draftChanged && <p className="population-note" role="status">Unapplied ranges. Apply or reset the draft before filtering from the chart or exporting a figure.</p>}
    {loading && <div className="population-loading" role="status"><p>Reading the complete population…</p><div className="population-skeleton" aria-hidden="true" /></div>}
    {selectionPending && <p role="status">Reading the selected object…</p>}
    {error && <p role="alert">{error} <button type="button" onClick={() => setRetry((value) => value + 1)}>Retry population</button></p>}
    {data && <div hidden={!pageReady}>
      {excludedFromBands !== undefined && excludedFromBands > 0 && <div className="population-filter-heading">
        <span className="population-note">{number(count - excludedFromBands)} counted in bands, {number(excludedFromBands)} excluded</span>
        {count > excludedFromBands && query.filters.length < 8 && <button type="button" disabled={draftChanged || selectionPending}
          onClick={() => applyRanges([...query.filters, { metric: bandMetric, min: 0 }])}>Show counted objects</button>}
      </div>}
      {axes.some(metric => metric.unit.startsWith("pixel") && ["area", "volume"].includes(metric.kind)) &&
        <p className="population-note population-unit-note">Pixel units: this size measurement is uncalibrated.</p>}
      <MeasurementSummary data={data} axes={axes} />
      {selected && <div className="population-selected" aria-label="Selected population object"><div className="population-selected-heading"><h3>Object #{selected.row.label}</h3>
        <button type="button" aria-label="Locate selected object" disabled={selectionPending} onClick={() => onLocate(selected.row)}>Locate</button>
        {onEdit && <button type="button" aria-label="Edit selected object" disabled={selectionPending} onClick={() => onEdit({ result_id: result.id, revision_hash: result.revision_hash, label: selected.row.label })}>Edit</button>}</div>
        {excludedFromBands !== undefined && selected.row.values[bandMetric] !== undefined &&
          <p className="population-note">{selected.row.values[bandMetric] === null ? "Excluded from distance band counts" : "Counted in a distance band"}</p>}
        {!countedOnly && selected.filtered_index === null && <p role="status">This selected object is outside the current ranges.</p>}
        {selected.filtered_index !== null && Math.floor(selected.filtered_index / PAGE_SIZE) * PAGE_SIZE !== query.offset && <button type="button" disabled={selectionPending}
          onClick={() => update({ offset: Math.floor(selected.filtered_index! / PAGE_SIZE) * PAGE_SIZE })}>Show selected object's page</button>}
        <dl className="population-object-values">
          {axes.map(metric => <div key={metric.id}><dt>{metricName(metric)}</dt>
            <dd>{selected.row.values[metric.id] == null ? "Missing" : <ScientificNumber value={selected.row.values[metric.id]} />}</dd></div>)}
          {notebook && <div><dt>Notebook · {notebook.name}</dt>
            <dd><NotebookValue column={notebook} label={selected.row.label} /></dd></div>}
        </dl>
      </div>}
      {ready && selectedLabel !== null && !selected && <p role="status">Object #{selectedLabel} is absent from this exact result revision.</p>}
      {!data.total_count ? <div className="population-empty"><h3>No measured objects</h3><p>This result contains no measured objects. Select a segmentation result with objects to explore.</p></div> : <>
        <div hidden={!receiptReady}><div className="population-chart-options">
          <PopulationFigureExport api={api} data={data} histogramView={histogramView} scatterView={scatterView} scatterAxes={scatterAxes} disabled={!receiptReady || draftChanged} />
          <div className="population-bin-setting"><label>Histogram bins<select aria-label="Histogram bins" value={query.bins} disabled={selectionPending}
          onChange={(event) => update({ bins: Number(event.target.value) })}>{[8, 16, 32, 64].map((bins) => <option key={bins} value={bins}>{bins}</option>)}</select></label></div>
        </div></div>
        <div className="population-charts">
          <PopulationChart {...chartProps("histogram")} onEnlarge={() => setEnlarged({ kind: "histogram" })} />
          <PopulationGroups key={`${result.id}:${result.revision_hash}`} api={api} result={result} data={data} disabled={!ready || selectionPending}
            scatterAxes={scatterAxes} onAxesChange={setScatterAxes}
            onLocate={selected ? () => onLocate(selected.row) : undefined}
            selectedLabel={highlightedLabel} onSelect={(label) => void selectLabel(label)} onHighlight={onHighlight} view={scatterView} onViewChange={setScatterView} onEnlarge={labels => setEnlarged({ kind: "scatter", labels })} />
        </div>
        <div className="population-section-heading"><h3>Objects</h3>
          <span>{tableScope(data.total_count, data.rows.length)}</span>
        </div>
        {notebookPanel}
        <div className="population-navigation">
          <form onSubmit={goToLabel} aria-label="Go to object" className="population-label-search">
            <label htmlFor={`${id}-object-label`}>Go to object label</label>
            <div><input id={`${id}-object-label`} inputMode="numeric" value={labelDraft} disabled={selectionPending}
              aria-invalid={labelInvalid}
              aria-describedby={navigationMessage ? `${id}-navigation-message` : undefined}
              onChange={(event) => { setLabelDraft(event.target.value); setLabelInvalid(false); setNavigationMessage(null); }} />
              <button type="submit" disabled={selectionPending}>Go</button></div>
          </form>
          <div className="population-object-steps" role="group" aria-label="Traverse filtered objects">
            <button type="button" disabled={selectionPending || !count || data.selected?.filtered_index === 0} onClick={() => navigate(-1)}>Previous object</button>
            <button type="button" disabled={selectionPending || !count || data.selected?.filtered_index === count - 1} onClick={() => navigate(1)}>Next object</button>
          </div>
          <div className="population-sort">
            <label>Sort<select aria-label="Population sort metric" value={query.sort?.metric ?? "label"} disabled={selectionPending}
            onChange={(event) => update({ sort: { metric: event.target.value, direction: query.sort?.direction ?? "asc" } })}><option value="label">Object label</option>{metrics.map((metric) => <option key={metric.id} value={metric.id}>{metricName(metric)}</option>)}</select></label>
            <label>Order<select aria-label="Population sort direction" value={query.sort?.direction ?? "asc"} disabled={selectionPending}
              onChange={(event) => update({ sort: { metric: query.sort?.metric ?? "label", direction: event.target.value as "asc" | "desc" } })}><option value="asc">Ascending</option><option value="desc">Descending</option></select></label>
          </div>
        </div>
        {navigationMessage && <p id={`${id}-navigation-message`} role="status" className="population-note">{navigationMessage}</p>}
        <div ref={table} className="population-table" role="region" aria-label="Filtered object measurements" tabIndex={0} aria-describedby={`${id}-traversal`} onKeyDown={handleTableKey}>
          <table aria-label="Population object table"><thead><tr><th scope="col">Object</th>
            {notebook && <th scope="col">Notebook · {notebook.name}</th>}
            <th scope="col">{metricName(xMetric)}</th>{yMetric?.id !== xMetric?.id && <th scope="col">{metricName(yMetric)}</th>}</tr></thead>
            <tbody>{data.rows.map((row) => <tr key={row.label} data-label={row.label} aria-selected={row.label === highlightedLabel}>
              <th scope="row"><button type="button" disabled={selectionPending} aria-pressed={row.label === highlightedLabel} onClick={() => void selectLabel(row.label)}>#{row.label}</button>
                {selected && row.label === highlightedLabel && <button type="button" disabled={selectionPending}
                  aria-label={`Locate object #${row.label}`} title="Locate on image" onClick={() => { if (focused) locatingRow.current = row.label; onLocate(selected.row); }}>
                  <LocateFixed size={15} aria-hidden="true" />
                </button>}
              </th>
              {notebook && <td><NotebookValue column={notebook} label={row.label} /></td>}
              <td>{xMetric && row.values[xMetric.id] !== null && row.values[xMetric.id] !== undefined ? number(row.values[xMetric.id]!) : "Missing"}</td>
              {yMetric?.id !== xMetric?.id && <td>{yMetric && row.values[yMetric.id] !== null && row.values[yMetric.id] !== undefined ? number(row.values[yMetric.id]!) : "Missing"}</td>}
            </tr>)}</tbody></table>
          {!data.rows.length && <p>No objects match. Clear or widen the numeric ranges.</p>}
        </div>
        {paged && <div className="population-pagination"><button type="button" disabled={!query.offset || selectionPending} onClick={() => update({ offset: Math.max(0, query.offset - PAGE_SIZE) })}>Previous page</button>
          <button type="button" disabled={query.offset + PAGE_SIZE >= count || selectionPending} onClick={() => update({ offset: query.offset + PAGE_SIZE })}>Next page</button></div>}
        {onMeasureCompartments && <details className="population-measurement-guide"><summary>Raw channels &amp; compartments</summary>
          <p className="population-note">Compare whole-cell, nuclear and remaining-area measurements from compatible nucleus and cell labels.</p>
          <button type="button" onClick={onMeasureCompartments}>Connect nucleus &amp; cell results</button>
        </details>}
      </>}
      <details className="population-receipt"><summary>Source &amp; query details</summary>
        <p>Objects here are observations. Use sample metadata for biological replicate counts.</p>
        <p id={`${id}-traversal`}>Arrow keys move through the filtered order. Home and End select the first and last object on this page. Missing values sort last.</p>
        <p>Revision {result.revision_hash}, Source {result.source_id}</p>
        {selected && <p>Selected centroid ({selected.row.index_axes.split("").join(", ")}), {selected.row.centroid_index.map(number).join(", ")}</p>}
        <button type="button" disabled={!receiptReady || draftChanged} onClick={downloadReceipt}>Download query receipt</button>
        {receiptReady && <dl><dt>Membership SHA-256</dt><dd>{data.membership_sha256}</dd><dt>Query SHA-256</dt><dd>{data.query_sha256}</dd></dl>}
      </details>
    </div>}
    {enlarged && pageReady && <PopulationChartDialog title={enlarged.kind === "histogram" ? "Distribution, enlarged chart" : "Relationship, enlarged chart"} onClose={() => setEnlarged(null)}>
      <PopulationChart {...chartProps(enlarged.kind)} highlightedLabels={enlarged.labels} scatterAxes={scatterAxes} expanded />
      {selected && <div className="population-dialog-selection"><span>Selected object #{selected.row.label}</span>
        <button type="button" disabled={!ready || selectionPending} onClick={() => { setEnlarged(null); onLocate(selected.row); }}>Locate selected object</button></div>}
    </PopulationChartDialog>}
  </section>;
}
