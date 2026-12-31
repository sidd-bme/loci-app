import { Download } from "lucide-react";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ResearchDesktopApi } from "../shared/research-contracts";
import { checkedFigurePublication, statisticsFigurePixels, type StatisticsFigureExportReceipt, type StatisticsFigureExportRequest, type StatisticsFigurePlot } from "../shared/statistics-figure-contracts";
import type { PopulationResponse } from "./ResearchPopulationExplorer";
import { hasLogAxis, logScatterPlot, pointsInView, populationChartDomains, type ScatterAxes } from "./PopulationChart";
import { viewedDomain, type ChartView } from "./population-chart-view";

export default function PopulationFigureExport({ api, data, histogramView, scatterView, scatterAxes, disabled }: {
  api: ResearchDesktopApi; data: PopulationResponse; histogramView: ChartView; scatterView: ChartView; scatterAxes: ScatterAxes; disabled: boolean;
}) {
  const [chart, setChart] = useState<"histogram" | "scatter">("histogram");
  const [domainMode, setDomainMode] = useState<"full" | "current">("full");
  const [size, setSize] = useState("single");
  const [width, setWidth] = useState("85");
  const [height, setHeight] = useState("65");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<StatisticsFigureExportReceipt | null>(null);
  const [cancelled, setCancelled] = useState(false);
  const log = useMemo(() => chart === "scatter" && hasLogAxis(scatterAxes) ? logScatterPlot(data, scatterAxes) : null,
    [chart, data, scatterAxes]);
  const current = domainMode === "current";
  const full = populationChartDomains(data, chart === "histogram");
  const view = chart === "histogram" ? histogramView : scatterView;
  const visible = useMemo(() => log && current ? pointsInView(log.points, log.domains, view).length : log?.points.length,
    [log, current, view]);
  const omitted = log ? data.scatter.points.length - log.points.length : 0;
  const output: StatisticsFigurePlot = log ? {
    schema_version: "loci.statistics-figure-request/v2", chart: "scatter", axes: scatterAxes,
    domain: current ? { mode: "view", x: view.x, y: view.y } : { mode: "full" },
  } : {
    schema_version: "loci.statistics-figure-request/v1", chart,
    domain: current ? { mode: "current", x: viewedDomain(full.x, view.x), y: viewedDomain(full.y, view.y) } : { mode: "full" },
  };
  const binding = JSON.stringify([data.result_id, data.revision_hash, data.source_id, data.source_sha256, data.query_sha256,
    data.membership_sha256, output, width, height]);
  const scope = useRef(0);
  const mounted = useRef(true);
  useLayoutEffect(() => {
    mounted.current = true;
    setReceipt(null); setCancelled(false); setError(null);
    return () => { mounted.current = false; scope.current++; };
  }, [binding]);
  let pixels: [number, number] | null = null;
  let dimensionError: string | null = null;
  try { pixels = statisticsFigurePixels(width.trim() ? Number(width) : NaN, height.trim() ? Number(height) : NaN); }
  catch (caught) { dimensionError = caught instanceof Error ? caught.message : "Choose valid figure dimensions."; }
  const hasValues = chart === "histogram" ? data.histogram.finite_count > 0 : !log?.precisionIssue && (visible ?? data.scatter.displayed_count) > 0;
  const exportFigure = async (event: React.FormEvent) => {
    event.preventDefault();
    if (dimensionError) { setError(dimensionError); return; }
    if (disabled || busy || !api.exportStatisticsFigure || !pixels || !hasValues) return;
    setBusy(true); setError(null); setReceipt(null); setCancelled(false);
    const originalScope = scope.current;
    const request: StatisticsFigureExportRequest = {
      ...output, source_id: data.source_id, source_sha256: data.source_sha256,
      result_id: data.result_id, revision_hash: data.revision_hash, query: { ...data.query, sort: data.query.sort ?? null },
      query_sha256: data.query_sha256, membership_sha256: data.membership_sha256,
      width_mm: Number(width), height_mm: Number(height), preset: "publication-monochrome",
    };
    try {
      const result = await api.exportStatisticsFigure(request);
      if (!mounted.current || scope.current !== originalScope) return;
      if (result === null) { setCancelled(true); return; }
      setReceipt(checkedFigurePublication(result, request));
    } catch (caught) { if (mounted.current && scope.current === originalScope) setError(caught instanceof Error ? caught.message : "Could not export this figure. Try again."); }
    finally { if (mounted.current) setBusy(false); }
  };
  return <details className="population-figure-export">
    <summary><Download size={15} />Export figure</summary>
    <form onSubmit={(event) => void exportFigure(event)} aria-label="Statistics figure export">
      <div className="population-export-fields">
        <label>Chart<select aria-label="Figure chart" value={chart} disabled={busy} onChange={(event) => { setChart(event.target.value as typeof chart); setReceipt(null); }}>
          <option value="histogram">Distribution</option><option value="scatter">Relationship</option></select></label>
        <label>Range<select aria-label="Figure display domain" value={domainMode} disabled={busy} onChange={(event) => setDomainMode(event.target.value as typeof domainMode)}>
          <option value="full">Full data range</option>
          <option value="current">Current chart view</option></select></label>
        <label className="population-export-size">Size<select aria-label="Figure size preset" value={size} disabled={busy} onChange={(event) => {
          const next = event.target.value; setSize(next); setError(null);
          if (next === "single") { setWidth("85"); setHeight("65"); }
          if (next === "double") { setWidth("180"); setHeight("110"); }
        }}><option value="single">Single column, 85 × 65 mm</option><option value="double">Double column, 180 × 110 mm</option><option value="custom">Custom size</option></select></label>
        {size === "custom" && <div className="population-export-dimensions">
          <label>Width (mm)<input aria-label="Figure width in millimetres" inputMode="decimal" value={width} disabled={busy}
            onChange={(event) => { setWidth(event.target.value); setError(null); }} /></label>
          <label>Height (mm)<input aria-label="Figure height in millimetres" inputMode="decimal" value={height} disabled={busy}
            onChange={(event) => { setHeight(event.target.value); setError(null); }} /></label>
        </div>}
      </div>
      {log && !log.precisionIssue && <p className="population-note">X {scatterAxes.x}, Y {scatterAxes.y}. {visible?.toLocaleString()} {visible === 1 ? "point" : "points"} in figure.
        {omitted > 0 && ` ${omitted.toLocaleString()} omitted for nonpositive values.`}
        {current && visible !== undefined && visible < log.points.length && ` ${(log.points.length - visible).toLocaleString()} outside this view.`}</p>}
      {current && chart === "histogram" && <p className="population-note">Clips the original bins to the visible range.</p>}
      {chart === "scatter" && data.scatter.sampled && <p className="population-note">Uses the {data.scatter.displayed_count.toLocaleString()}-point sample from {data.scatter.total_count.toLocaleString()} valid pairs.</p>}
      {!hasValues && <p className="population-note">{log?.precisionIssue ? log.precisionIssue : log ? log.points.length
        ? "No points in this view. Choose Full data range or reset the chart."
        : "No positive pairs for these axes. Choose Linear in Axes, gates & groups or change the metrics."
        : "No finite values to export. Change the metrics or ranges."}</p>}
      {!api.exportStatisticsFigure && <p className="population-note">Figure export is unavailable in this session.</p>}
      <div className="population-export-submit">
        <button type="submit" className="btn-primary" disabled={disabled || busy || !hasValues || !api.exportStatisticsFigure}>
          <Download size={15} />{busy ? "Exporting figure…" : "Export SVG + PNG…"}</button>
        {error ? <p role="alert">{error}</p>
          : busy ? <p role="status">Verifying the query…</p>
          : receipt ? <p role="status">Saved {receipt.basename}</p>
          : cancelled ? <p role="status">Export cancelled.</p>
          : <p className="population-note">{pixels
            ? `Monochrome, ${pixels[0].toLocaleString()} × ${pixels[1].toLocaleString()} px at 600 dpi, with provenance`
            : dimensionError}</p>}
      </div>
    </form>
  </details>;
}
