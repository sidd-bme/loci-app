import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  observationRowKey,
  type ObservationBinding,
  type ObservationCompartment,
  type ObservationFeature,
  type ObservationPlotPoint,
  type ObservationPlotResponse,
  type ObservationRepresentativeRole,
} from "../shared/observation-contracts";
import { chartTicks, domainFraction, populationNumber } from "./population-chart-view";
import { ScientificNumber, scientificNumber } from "./ScientificNumber";
import "./StudyCellsPlot.css";

export interface StudyCellsPlotProps {
  plot: ObservationPlotResponse | null;
  loading: boolean;
  error: string;
  selectedRowKey: string | null;
  disabled?: boolean;
  onSelectPoint: (point: ObservationPlotPoint) => void;
  onRetry?: () => void;
}

const COMPARTMENT_LABELS: Record<ObservationCompartment, string> = {
  object: "Object",
  cell: "Whole cell",
  nuclear: "Nuclear intersection",
  cytoplasm: "Remaining cytoplasm",
};

const ROLE_LABELS: Record<ObservationRepresentativeRole, string> = {
  min: "Min",
  q25: "Q1 (25%)",
  median: "Median",
  q75: "Q3 (75%)",
  max: "Max",
};

const CONDITION_STYLES = [
  { color: "var(--mineral)", dash: undefined },
  { color: "var(--warning)", dash: "6 3" },
  { color: "var(--processing)", dash: "2 2" },
  { color: "var(--ink)", dash: "8 3 2 3" },
  { color: "var(--mineral-bright)", dash: "10 3" },
  { color: "var(--ink-secondary)", dash: "4 2 1 2" },
] as const;

const Y_TICKS = [0, 0.25, 0.5, 0.75, 1] as const;

function formatRoles(roles: ObservationRepresentativeRole[]): string {
  return roles.map((role) => ROLE_LABELS[role]).join(" / ");
}

function formatChannel(feature: ObservationFeature | undefined): string {
  if (!feature) return "Raw channel";
  const prefix = feature.channel_index !== null ? `C${feature.channel_index + 1}: ` : "";
  return `${prefix}${feature.channel_name || "Unnamed channel"}`;
}

function describePlotPoint(
  point: ObservationPlotPoint,
  bindingByResultId: Map<string, ObservationBinding>,
  featureById: Map<string, ObservationFeature>,
  condValidByName: Map<string, number>,
  totalValidCount: number,
) {
  const binding = bindingByResultId.get(point.result_id);
  const feature = featureById.get(point.feature_id);
  const sourceName = binding?.source_name ?? point.source_id;
  const channelText = formatChannel(feature);
  const repText = point.biological_replicate ?? "Unassigned replicate";
  const pct = (point.ecdf_fraction * 100).toFixed(1);
  const condPct = (point.condition_ecdf_fraction * 100).toFixed(1);
  const condValid = condValidByName.get(point.condition) ?? totalValidCount;
  const { exact } = scientificNumber(point.value);
  return { sourceName, channelText, repText, pct, condPct, condValid, exact };
}

function stepPath(
  steps: Array<[number, number]>,
  xPos: (value: number) => number,
  yPos: (fraction: number) => number,
  leftX: number,
  rightX: number,
  baselineY: number,
): string {
  if (steps.length === 0) return "";
  const parts: string[] = [];
  let prevY = baselineY;
  for (let i = 0; i < steps.length; i++) {
    const [value, frac] = steps[i];
    const x = xPos(value);
    const y = yPos(frac);
    if (i === 0) {
      if (x > leftX + 0.01) {
        parts.push(`M${leftX.toFixed(2)} ${baselineY.toFixed(2)}L${x.toFixed(2)} ${baselineY.toFixed(2)}L${x.toFixed(2)} ${y.toFixed(2)}`);
      } else {
        parts.push(`M${x.toFixed(2)} ${baselineY.toFixed(2)}L${x.toFixed(2)} ${y.toFixed(2)}`);
      }
    } else {
      parts.push(`L${x.toFixed(2)} ${prevY.toFixed(2)}L${x.toFixed(2)} ${y.toFixed(2)}`);
    }
    prevY = y;
  }
  const [lastValue, lastFrac] = steps[steps.length - 1];
  const lastX = xPos(lastValue);
  if (Math.abs(lastFrac - 1) <= 1e-12 && rightX > lastX + 0.01) {
    parts.push(`L${rightX.toFixed(2)} ${prevY.toFixed(2)}`);
  }
  return parts.join("");
}

export function StudyCellsPlot({
  plot,
  loading,
  error,
  selectedRowKey,
  disabled = false,
  onSelectPoint,
  onRetry,
}: StudyCellsPlotProps) {
  const [conditionFilter, setConditionFilter] = useState<string>("__all__");
  const [focusedKey, setFocusedKey] = useState<string | null>(null);
  const [readoutPoint, setReadoutPoint] = useState<ObservationPlotPoint | null>(null);
  const [width, setWidth] = useState(520);
  const hostRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const clipId = useId().replace(/:/g, "");

  // Reset local condition filter and readout when switching saved tables
  useEffect(() => {
    setConditionFilter("__all__");
    setReadoutPoint(null);
    setFocusedKey(null);
  }, [plot?.table_id]);

  useLayoutEffect(() => {
    const measure = () => {
      const next = hostRef.current?.getBoundingClientRect().width;
      if (next && next > 160) setWidth(next);
    };
    measure();
    if (typeof ResizeObserver === "undefined" || !hostRef.current) return;
    const observer = new ResizeObserver(measure);
    observer.observe(hostRef.current);
    return () => observer.disconnect();
  }, [plot?.table_id]);

  const bindingByResultId = useMemo(() => {
    const map = new Map<string, ObservationBinding>();
    if (!plot) return map;
    for (const binding of plot.bindings) map.set(binding.result_id, binding);
    return map;
  }, [plot]);

  const featureById = useMemo(() => {
    const map = new Map<string, ObservationFeature>();
    if (!plot) return map;
    for (const feature of plot.features) map.set(feature.id, feature);
    return map;
  }, [plot]);

  const conditionColorMap = useMemo(() => {
    const map = new Map<string, (typeof CONDITION_STYLES)[number]>();
    if (!plot) return map;
    plot.conditions.forEach((cond, idx) => {
      map.set(cond.condition, CONDITION_STYLES[idx % CONDITION_STYLES.length]);
    });
    return map;
  }, [plot]);

  const visiblePoints = useMemo(() => {
    if (!plot) return [];
    if (conditionFilter === "__all__") return plot.distribution.points;
    return plot.distribution.points.filter((point) => point.condition === conditionFilter);
  }, [plot, conditionFilter]);

  const visibleCurves = useMemo(() => {
    if (!plot) return [];
    if (conditionFilter === "__all__") {
      return plot.distribution.condition_curves.filter((curve) => curve.steps.length > 0);
    }
    return plot.distribution.condition_curves.filter(
      (curve) => curve.condition === conditionFilter && curve.steps.length > 0,
    );
  }, [plot, conditionFilter]);

  const activeConditionCurve = useMemo(() => {
    if (!plot || conditionFilter === "__all__") return null;
    return plot.distribution.condition_curves.find((c) => c.condition === conditionFilter) ?? null;
  }, [plot, conditionFilter]);

  const condValidByName = useMemo(() => {
    const map = new Map<string, number>();
    if (!plot) return map;
    for (const curve of plot.distribution.condition_curves) {
      map.set(curve.condition, curve.valid_objects);
    }
    return map;
  }, [plot]);

  const height = 212;
  const box = { left: 56, top: 14, right: Math.max(120, width - 18), bottom: height - 48 };
  const plotWidth = Math.max(60, box.right - box.left);
  const plotHeight = Math.max(60, box.bottom - box.top);
  const domainMin = plot?.distribution.quantiles ? plot.distribution.quantiles.min : 0;
  const domainMax = plot?.distribution.quantiles ? plot.distribution.quantiles.max : 0;
  const multiConditionLayout = Boolean(plot && plot.conditions.length > 1);
  const totalValidCount = plot?.distribution.total_valid_count ?? 0;

  const computedCurves = useMemo(() => {
    const xPos = (value: number) => box.left + domainFraction(value, [domainMin, domainMax]) * plotWidth;
    const yPos = (fraction: number) => box.bottom - fraction * plotHeight;
    return visibleCurves.map((curve) => {
      const style = multiConditionLayout
        ? (conditionColorMap.get(curve.condition) ?? CONDITION_STYLES[0])
        : CONDITION_STYLES[0];
      return {
        condition: curve.condition,
        stepCount: curve.steps.length,
        d: stepPath(curve.steps, xPos, yPos, box.left, box.right, box.bottom),
        color: style.color,
        dash: style.dash,
      };
    });
  }, [visibleCurves, multiConditionLayout, conditionColorMap, box.left, box.right, box.bottom, plotWidth, plotHeight, domainMin, domainMax]);

  const computedPoints = useMemo(() => {
    const xPos = (value: number) => box.left + domainFraction(value, [domainMin, domainMax]) * plotWidth;
    const yPos = (fraction: number) => box.bottom - fraction * plotHeight;
    return visiblePoints.map((point) => {
      const key = observationRowKey(point);
      const info = describePlotPoint(point, bindingByResultId, featureById, condValidByName, totalValidCount);
      const style = conditionColorMap.get(point.condition) ?? CONDITION_STYLES[0];
      const cx = xPos(point.value);
      const cy = yPos(multiConditionLayout ? point.condition_ecdf_fraction : point.ecdf_fraction);
      const ecdfDescription = multiConditionLayout
        ? `Condition ECDF F(x) ${info.condPct}% (ordinal ${point.condition_rank} of ${info.condValid}), Overall ECDF F(x) ${info.pct}% (ordinal ${point.rank} of ${totalValidCount})`
        : `ECDF F(x) ${info.pct}% (ordinal ${point.rank} of ${totalValidCount})`;
      return {
        key,
        point,
        cx,
        cy,
        color: style.color,
        titleText: `Object #${point.label}, ${info.sourceName}, ${info.channelText}: ${info.exact}, ${ecdfDescription}`,
        ariaLabel: `Object #${point.label} in ${info.sourceName} (${point.condition}, ${info.repText}): ${info.channelText} ${info.exact}, ${ecdfDescription}. Activate to locate in table and image`,
      };
    });
  }, [
    visiblePoints,
    bindingByResultId,
    featureById,
    condValidByName,
    conditionColorMap,
    multiConditionLayout,
    totalValidCount,
    box.left,
    box.bottom,
    plotWidth,
    plotHeight,
    domainMin,
    domainMax,
  ]);

  const activePointKeySet = useMemo(() => {
    const set = new Set<string>();
    for (const item of computedPoints) set.add(item.key);
    return set;
  }, [computedPoints]);

  if (loading && !plot) {
    return (
      <section className="cells-plot-section" aria-label="Cell distribution and condition summary" aria-busy="true">
        <p className="cells-hint" role="status">Loading saved cell distribution and hierarchical summary…</p>
      </section>
    );
  }

  if (error && !plot) {
    return (
      <section className="cells-plot-section" aria-label="Cell distribution and condition summary">
        <p role="alert">{error}</p>
        {onRetry && (
          <button type="button" disabled={disabled} onClick={onRetry}>
            Retry distribution
          </button>
        )}
      </section>
    );
  }

  if (!plot) return null;

  const { denominators, distribution, conditions, replicates, images, endpoint } = plot;
  const quantiles = activeConditionCurve ? activeConditionCurve.quantiles : distribution.quantiles;
  const domain: [number, number] = distribution.quantiles
    ? [distribution.quantiles.min, distribution.quantiles.max]
    : [0, 0];

  const yPos = (fraction: number) => box.bottom - fraction * plotHeight;
  const xTicks = distribution.quantiles
    ? chartTicks(domain, [0, 1], width < 420 ? 2 : 4)
    : [];

  const rovingKey =
    focusedKey && activePointKeySet.has(focusedKey)
      ? focusedKey
      : selectedRowKey && activePointKeySet.has(selectedRowKey)
        ? selectedRowKey
        : computedPoints[0]?.key ?? null;

  const activeReadout =
    readoutPoint ??
    visiblePoints.find((pt) => observationRowKey(pt) === selectedRowKey) ??
    null;

  const describePoint = (point: ObservationPlotPoint) =>
    describePlotPoint(point, bindingByResultId, featureById, condValidByName, distribution.total_valid_count);

  // Replicate dot-and-mean strip domain (only declared valid replicate & condition means)
  const stripValues = [
    ...replicates.map((row) => row.mean),
    ...conditions.map((row) => row.mean),
  ].filter((value): value is number => value !== null);
  const hasReplicateStrip = stripValues.length > 0;
  const stripLow = hasReplicateStrip ? Math.min(...stripValues) : 0;
  const stripHigh = hasReplicateStrip ? Math.max(...stripValues) : 0;
  const stripScale = Math.max(Math.abs(stripLow), Math.abs(stripHigh), 1);
  const stripPercent = (value: number) =>
    4 +
    (stripHigh === stripLow
      ? 0.5
      : (value / stripScale - stripLow / stripScale) / (stripHigh / stripScale - stripLow / stripScale)) *
      92;

  const multiCondition = conditions.length > 1;
  const activeConditionCount = distribution.condition_curves.filter((c) => c.valid_objects > 0).length;
  const representedConditionCount = new Set(distribution.points.map((pt) => pt.condition)).size;
  const anyCurveSampled = distribution.condition_curves.some((c) => c.sampled);
  const hasGeometry = visiblePoints.length > 0 || visibleCurves.length > 0;

  return (
    <section
      className="cells-plot-section"
      aria-label="Cell distribution and condition summary"
      aria-busy={loading}
      data-cells-plot-table-id={plot.table_id}
      data-cells-plot-sampled={distribution.sampled ? "true" : "false"}
    >
      <div className="cells-plot-header">
        <div>
          <h4>Raw-channel distribution &amp; hierarchy</h4>
          <p className="cells-hint">
            {COMPARTMENT_LABELS[endpoint.compartment]} raw-channel mean ({endpoint.unit}), all{" "}
            {denominators.total_objects.toLocaleString()}{" "}
            {denominators.total_objects === 1 ? "saved row" : "saved rows"} across all pages.
          </p>
        </div>
        {multiCondition && (
          <label className="cells-plot-filter">
            <span>Condition view</span>
            <select
              aria-label="Filter cell distribution by condition"
              value={conditionFilter}
              disabled={disabled}
              onChange={(event) => {
                setConditionFilter(event.target.value);
                setReadoutPoint(null);
              }}
            >
              <option value="__all__">All conditions ({conditions.length})</option>
              {conditions.map((cond) => (
                <option key={cond.condition} value={cond.condition}>
                  {cond.condition} ({cond.valid_object_count.toLocaleString()} valid)
                </option>
              ))}
            </select>
          </label>
        )}
      </div>

      <dl className="cells-plot-denominators" aria-label="Cell table population denominators">
        <div data-denominator="total-objects">
          <dt>Saved rows</dt>
          <dd>{denominators.total_objects.toLocaleString()}</dd>
        </div>
        <div data-denominator="valid-objects">
          <dt>Valid finite</dt>
          <dd>{denominators.valid_objects.toLocaleString()}</dd>
        </div>
        <div data-denominator="null-objects">
          <dt>Null (recorded)</dt>
          <dd>{denominators.null_objects.toLocaleString()}</dd>
        </div>
        <div data-denominator="missing-objects">
          <dt>Missing (absent)</dt>
          <dd>{denominators.missing_objects.toLocaleString()}</dd>
        </div>
        <div data-denominator="fields">
          <dt>Fields (valid/total)</dt>
          <dd>
            {denominators.valid_field_count}/{denominators.field_count}
          </dd>
        </div>
        <div data-denominator="replicates">
          <dt>Declared replicates</dt>
          <dd>
            {denominators.declared_replicate_count > 0
              ? `${denominators.valid_replicate_count}/${denominators.declared_replicate_count}`
              : `0 (${denominators.unassigned_field_count} unassigned ${denominators.unassigned_field_count === 1 ? "field" : "fields"})`}
          </dd>
        </div>
      </dl>

      <div className="cells-plot-ecdf" role="region" aria-label="Saved raw-channel ECDF">
        <p className="cells-plot-disclosure" data-sampling-policy={distribution.sampling_policy}>
          {denominators.valid_objects === 0
            ? `No finite raw-channel values are available to plot (${denominators.null_objects.toLocaleString()} null, ${denominators.missing_objects.toLocaleString()} missing across ${denominators.total_objects.toLocaleString()} saved rows).`
            : distribution.sampled
              ? `Displayed interactive points: ${distribution.displayed_count.toLocaleString()} of ${distribution.total_valid_count.toLocaleString()} valid objects (global cap ${distribution.max_points}, evenly spaced by sorted value). Denominators, quantiles, upper ECDF F(x)=count(≤x)/N, and hierarchical means use all ${denominators.total_objects.toLocaleString()} saved rows.${
                  representedConditionCount < activeConditionCount
                    ? ` ${representedConditionCount} of ${activeConditionCount} non-empty conditions have selectable points under the ${distribution.max_points}-point cap; per-condition ECDF curves remain displayed.`
                    : ""
                }${anyCurveSampled ? ` Step curves show up to ${distribution.max_points} distinct values per condition.` : ""}`
              : `All ${distribution.displayed_count.toLocaleString()} valid finite observed cells are plotted (${denominators.null_objects.toLocaleString()} null, ${denominators.missing_objects.toLocaleString()} missing excluded from ECDF F(x)=count(≤x)/N).`}
        </p>

        {multiCondition && visibleCurves.length > 0 && (
          <ul className="cells-plot-legend" aria-label="Condition curve legend">
            {visibleCurves.map((curve) => {
              const style = conditionColorMap.get(curve.condition) ?? CONDITION_STYLES[0];
              return (
                <li key={curve.condition}>
                  <svg width="20" height="10" aria-hidden="true">
                    <line
                      x1="1"
                      y1="5"
                      x2="19"
                      y2="5"
                      stroke={style.color}
                      strokeWidth="2"
                      strokeDasharray={style.dash}
                    />
                  </svg>
                  <span>
                    {curve.condition} ({curve.valid_objects.toLocaleString()} valid)
                  </span>
                </li>
              );
            })}
          </ul>
        )}

        {hasGeometry ? (
          <div ref={hostRef} className="cells-plot-host">
            <svg
              ref={svgRef}
              className="cells-ecdf-svg"
              viewBox={`0 0 ${width} ${height}`}
              role="group"
              aria-label={`Empirical cumulative distribution of ${COMPARTMENT_LABELS[endpoint.compartment].toLowerCase()} raw mean intensity`}
              data-ecdf-points={String(visiblePoints.length)}
              data-ecdf-curves={String(visibleCurves.length)}
              data-ecdf-domain={`${domain[0]},${domain[1]}`}
              onPointerLeave={() => setReadoutPoint(null)}
            >
              <defs>
                <clipPath id={clipId}>
                  <rect
                    x={box.left - 6}
                    y={box.top - 6}
                    width={plotWidth + 12}
                    height={plotHeight + 12}
                  />
                </clipPath>
              </defs>

              {Y_TICKS.map((fraction) => {
                const y = yPos(fraction);
                return (
                  <g key={fraction} className="cells-ecdf-tick">
                    <line
                      className="cells-ecdf-grid"
                      x1={box.left}
                      x2={box.right}
                      y1={y}
                      y2={y}
                    />
                    <text x={box.left - 8} y={y + 4} textAnchor="end">
                      {Math.round(fraction * 100)}%
                    </text>
                  </g>
                );
              })}

              <path
                className="cells-ecdf-axis"
                d={`M${box.left} ${box.top}V${box.bottom}H${box.right}`}
              />

              {xTicks.map(({ value, position }) => {
                const x = box.left + position * plotWidth;
                return (
                  <g key={value} className="cells-ecdf-tick">
                    <line
                      className="cells-ecdf-axis"
                      x1={x}
                      x2={x}
                      y1={box.bottom}
                      y2={box.bottom + 4}
                    />
                    <text
                      x={x}
                      y={box.bottom + 18}
                      textAnchor={position === 0 ? "start" : position === 1 ? "end" : "middle"}
                    >
                      {populationNumber(value)}
                    </text>
                  </g>
                );
              })}

              <g clipPath={`url(#${clipId})`}>
                {computedCurves.map((curve) => (
                  <path
                    key={curve.condition}
                    className="cells-ecdf-curve"
                    data-curve-condition={curve.condition}
                    data-curve-steps={String(curve.stepCount)}
                    d={curve.d}
                    stroke={curve.color}
                    strokeDasharray={curve.dash}
                  />
                ))}

                {computedPoints.map(({ key, point, cx, cy, color, titleText, ariaLabel }, index) => {
                  const isSelected = selectedRowKey === key;

                  return (
                    <circle
                      key={key}
                      role="button"
                      tabIndex={!disabled && key === rovingKey ? 0 : -1}
                      className={isSelected ? "cells-ecdf-point is-selected" : "cells-ecdf-point"}
                      cx={cx}
                      cy={cy}
                      r={isSelected ? 5 : 3.5}
                      style={!isSelected ? { fill: color } : undefined}
                      data-plot-point-key={key}
                      data-source-id={point.source_id}
                      data-result-id={point.result_id}
                      data-revision-hash={point.revision_hash}
                      data-label={String(point.label)}
                      data-row-index={String(point.row_index)}
                      data-condition={point.condition}
                      data-selected={isSelected ? "true" : "false"}
                      aria-pressed={isSelected}
                      aria-disabled={disabled}
                      aria-label={ariaLabel}
                      onPointerEnter={() => setReadoutPoint(point)}
                      onFocus={() => {
                        setFocusedKey(key);
                        setReadoutPoint(point);
                      }}
                      onClick={() => {
                        if (!disabled) {
                          setFocusedKey(key);
                          onSelectPoint(point);
                        }
                      }}
                      onKeyDown={(event) => {
                        if (disabled) return;
                        if (event.key === "Enter" || event.key === " ") {
                          event.preventDefault();
                          event.stopPropagation();
                          setFocusedKey(key);
                          onSelectPoint(point);
                        } else if (
                          event.key === "ArrowRight" ||
                          event.key === "ArrowLeft" ||
                          event.key === "Home" ||
                          event.key === "End"
                        ) {
                          event.preventDefault();
                          event.stopPropagation();
                          const nextIndex =
                            event.key === "Home"
                              ? 0
                              : event.key === "End"
                                ? computedPoints.length - 1
                                : event.key === "ArrowRight"
                                  ? Math.min(computedPoints.length - 1, index + 1)
                                  : Math.max(0, index - 1);
                          const nextKey = computedPoints[nextIndex].key;
                          setFocusedKey(nextKey);
                          const nodes = svgRef.current?.querySelectorAll<SVGCircleElement>(
                            "circle[data-plot-point-key]",
                          );
                          nodes?.[nextIndex]?.focus();
                        }
                      }}
                    >
                      <title>{titleText}</title>
                    </circle>
                  );
                })}
              </g>

              <text
                className="cells-ecdf-axis-title"
                x={(box.left + box.right) / 2}
                y={height - 6}
                textAnchor="middle"
              >
                Raw mean intensity ({endpoint.unit})
              </text>
              <text
                className="cells-ecdf-axis-title"
                transform={`translate(14 ${(box.top + box.bottom) / 2}) rotate(-90)`}
                textAnchor="middle"
              >
                ECDF
              </text>
            </svg>

            <p className="cells-plot-readout" aria-live="polite" data-cells-plot-readout="true">
              {activeReadout
                ? (() => {
                    const info = describePoint(activeReadout);
                    return multiCondition
                      ? `Observed cell: ${info.sourceName}, Object #${activeReadout.label}, ${activeReadout.condition}, ${info.repText}, ${info.channelText} = ${info.exact}, Condition ECDF F(x) = ${info.condPct}% (ordinal ${activeReadout.condition_rank}/${info.condValid}), Overall F(x) = ${info.pct}% (ordinal ${activeReadout.rank}/${distribution.total_valid_count})`
                      : `Observed cell: ${info.sourceName}, Object #${activeReadout.label}, ${activeReadout.condition}, ${info.repText}, ${info.channelText} = ${info.exact}, ECDF F(x) = ${info.pct}% (ordinal ${activeReadout.rank}/${distribution.total_valid_count})`;
                  })()
                : visiblePoints.length === 0 && activeConditionCurve
                  ? `Per-condition ECDF curve shown (${activeConditionCurve.valid_objects.toLocaleString()} valid objects); no individual observed points from "${activeConditionCurve.condition}" fall within the current ${distribution.max_points}-point display cap.`
                  : "Click a point or use Arrow keys, Home, End, and Enter to locate an exact observed cell in the table and image."}
            </p>
          </div>
        ) : (
          denominators.valid_objects > 0 && (
            <p className="cells-hint">No valid observations match the selected condition filter.</p>
          )
        )}

        {quantiles && (
          <dl className="cells-plot-quantiles" aria-label="Full-population descriptive quantiles">
            <div><dt>Min</dt><dd><ScientificNumber value={quantiles.min} /></dd></div>
            <div><dt>Q1 (25%)</dt><dd><ScientificNumber value={quantiles.q25} /></dd></div>
            <div><dt>Median</dt><dd><ScientificNumber value={quantiles.median} /></dd></div>
            <div><dt>Q3 (75%)</dt><dd><ScientificNumber value={quantiles.q75} /></dd></div>
            <div><dt>Max</dt><dd><ScientificNumber value={quantiles.max} /></dd></div>
          </dl>
        )}

        {distribution.representatives.length > 0 && (
          <details className="cells-details">
            <summary>
              Observed quantile representatives ({distribution.representatives.length}) — numeric
              alternative
            </summary>
            <div
              className="cells-table-scroll"
              role="region"
              aria-label="Observed quantile representatives"
              tabIndex={0}
            >
              <table>
                <caption>
                  Actual observed cells at full-population order statistics (distinct by source,
                  revision, and label)
                </caption>
                <thead>
                  <tr>
                    <th scope="col">Order</th>
                    <th scope="col">Field</th>
                    <th scope="col">Object</th>
                    <th scope="col">Condition &amp; replicate</th>
                    <th scope="col">Raw channel</th>
                    <th scope="col">Value</th>
                    <th scope="col">ECDF F(x), ordinal</th>
                    <th scope="col">Locate</th>
                  </tr>
                </thead>
                <tbody>
                  {distribution.representatives.map((rep) => {
                    const key = observationRowKey(rep);
                    const isSelected = selectedRowKey === key;
                    const info = describePoint(rep);
                    const roleText = formatRoles(rep.roles);
                    return (
                      <tr
                        key={key}
                        data-representative-roles={rep.roles.join(",")}
                        data-rep-source-id={rep.source_id}
                        data-rep-result-id={rep.result_id}
                        data-rep-revision-hash={rep.revision_hash}
                        data-rep-label={String(rep.label)}
                        data-rep-selected={isSelected ? "true" : "false"}
                      >
                        <th scope="row">{roleText}</th>
                        <td>
                          <span className="cells-cell-primary">{info.sourceName}</span>
                          <span className="cells-cell-secondary">rev {rep.revision_hash.slice(0, 8)}</span>
                        </td>
                        <td>#{rep.label}</td>
                        <td>
                          <span className="cells-cell-primary">{rep.condition}</span>
                          <span className="cells-cell-secondary">{info.repText}</span>
                        </td>
                        <td>{info.channelText}</td>
                        <td><ScientificNumber value={rep.value} /></td>
                        <td>
                          {info.pct}% (#{rep.rank.toLocaleString()}/{distribution.total_valid_count.toLocaleString()})
                        </td>
                        <td>
                          <button
                            type="button"
                            disabled={disabled}
                            aria-label={`Locate observed ${roleText} object ${rep.label} in ${info.sourceName}`}
                            onClick={() => onSelectPoint(rep)}
                          >
                            Locate in table &amp; image
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </details>
        )}
      </div>

      <div
        className="cells-plot-hierarchy"
        role="region"
        aria-label="Condition and biological replicate summary"
      >
        <h4>Condition &amp; biological replicate summary</h4>
        <p className="cells-hint">
          Descriptive hierarchy: equal weight of finite objects → fields → declared biological
          replicates → conditions. Unassigned fields remain excluded from condition means. No
          statistical independence, significance test, or accuracy is claimed.
        </p>

        {hasReplicateStrip ? (
          <div
            className="cells-replicate-strip"
            role="region"
            aria-label="Declared replicate means by condition"
            tabIndex={0}
          >
            {conditions.map((cond) => {
              const condReps = replicates.filter(
                (rep) => rep.condition === cond.condition && rep.mean !== null,
              );
              return (
                <div className="cells-replicate-row" key={cond.condition}>
                  <span className="cells-replicate-label" title={cond.condition}>
                    {cond.condition}
                  </span>
                  <div className="cells-replicate-lane">
                    {condReps.map((rep, idx) => (
                      <span
                        key={rep.biological_replicate}
                        className="cells-replicate-dot"
                        style={{
                          left: `${stripPercent(rep.mean!)}%`,
                          top: `${18 + ((idx % 5) - 2) * 4}px`,
                        }}
                        title={`${cond.condition}, ${rep.biological_replicate}: ${scientificNumber(rep.mean).exact}`}
                      />
                    ))}
                    {cond.mean !== null && (
                      <span
                        className="cells-replicate-mean"
                        style={{ left: `${stripPercent(cond.mean)}%` }}
                        title={`${cond.condition} replicate-weighted mean: ${scientificNumber(cond.mean).exact}`}
                      />
                    )}
                  </div>
                </div>
              );
            })}
            <div className="cells-replicate-range">
              <span>{scientificNumber(stripLow).display}</span>
              <span>{scientificNumber(stripHigh).display}</span>
            </div>
            <p className="cells-hint">
              Circles: declared replicate means. Vertical rule: replicate-weighted condition mean.
            </p>
          </div>
        ) : (
          <p className="cells-unassigned-note" data-unassigned-replicates-only="true">
            No declared biological replicates in this saved table ({denominators.unassigned_field_count}{" "}
            unassigned {denominators.unassigned_field_count === 1 ? "field" : "fields"}). Condition
            replicate-weighted means are not estimable; per-field means remain inspectable below.
          </p>
        )}

        <div
          className="cells-table-scroll"
          role="region"
          aria-label="Condition hierarchical means"
          tabIndex={0}
        >
          <table>
            <caption>
              Equal-weight replicate means per condition ({endpoint.unit}); descriptive sample SD
              requires ≥2 valid declared replicates
            </caption>
            <thead>
              <tr>
                <th scope="col">Condition</th>
                <th scope="col">Replicate mean</th>
                <th scope="col">Sample SD</th>
                <th scope="col">Declared replicates (valid/total)</th>
                <th scope="col">Fields (valid/total)</th>
                <th scope="col">Unassigned fields</th>
                <th scope="col">Objects (valid/total)</th>
              </tr>
            </thead>
            <tbody>
              {conditions.map((row) => (
                <tr
                  key={row.condition}
                  data-condition-summary={row.condition}
                  data-condition-mean={row.mean === null ? "null" : String(row.mean)}
                  data-unassigned-images={String(row.unassigned_image_count)}
                >
                  <th scope="row">{row.condition}</th>
                  <td><ScientificNumber value={row.mean} /></td>
                  <td><ScientificNumber value={row.sd} /></td>
                  <td>
                    {row.valid_replicate_count} / {row.declared_replicate_count}
                  </td>
                  <td>
                    {row.valid_image_count} / {row.image_count}
                  </td>
                  <td>{row.unassigned_image_count}</td>
                  <td>
                    {row.valid_object_count.toLocaleString()} / {row.object_count.toLocaleString()}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <details className="cells-details">
          <summary>
            Contributing replicates &amp; fields ({replicates.length}{" "}
            {replicates.length === 1 ? "replicate" : "replicates"}, {images.length}{" "}
            {images.length === 1 ? "field" : "fields"})
          </summary>

          {replicates.length > 0 && (
            <div
              className="cells-table-scroll"
              role="region"
              aria-label="Contributing biological replicates"
              tabIndex={0}
            >
              <table>
                <caption>
                  Equal-weight field means within each declared (condition, biological replicate)
                </caption>
                <thead>
                  <tr>
                    <th scope="col">Condition</th>
                    <th scope="col">Declared replicate</th>
                    <th scope="col">Replicate mean</th>
                    <th scope="col">Fields (valid/total)</th>
                    <th scope="col">Objects (valid/total)</th>
                  </tr>
                </thead>
                <tbody>
                  {replicates.map((row) => (
                    <tr
                      key={JSON.stringify([row.condition, row.biological_replicate])}
                      data-replicate-condition={row.condition}
                      data-replicate-id={row.biological_replicate}
                    >
                      <th scope="row">{row.condition}</th>
                      <td>{row.biological_replicate}</td>
                      <td><ScientificNumber value={row.mean} /></td>
                      <td>
                        {row.valid_image_count} / {row.image_count}
                      </td>
                      <td>
                        {row.valid_object_count.toLocaleString()} / {row.object_count.toLocaleString()}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <div
            className="cells-table-scroll"
            role="region"
            aria-label="Contributing field means"
            tabIndex={0}
          >
            <table>
              <caption>
                Equal-weight finite object means per field; unknown replicates stay unassigned
              </caption>
              <thead>
                <tr>
                  <th scope="col">Field</th>
                  <th scope="col">Sample, condition, replicate</th>
                  <th scope="col">Field mean</th>
                  <th scope="col">Objects (valid / null / missing)</th>
                  <th scope="col">Status</th>
                </tr>
              </thead>
              <tbody>
                {images.map((row) => {
                  const binding = bindingByResultId.get(row.result_id);
                  const fieldName = binding?.source_name ?? row.source_id;
                  return (
                    <tr
                      key={row.result_id}
                      data-image-result-id={row.result_id}
                      data-image-source-id={row.source_id}
                      data-image-reason={row.reason}
                    >
                      <th scope="row">
                        <span className="cells-cell-primary">{fieldName}</span>
                        <span className="cells-cell-secondary">rev {row.revision_hash.slice(0, 8)}</span>
                      </th>
                      <td>
                        <span className="cells-cell-primary">
                          {row.sample}, {row.condition}
                        </span>
                        <span className="cells-cell-secondary">
                          {row.biological_replicate ?? "Unassigned replicate"}
                          {row.well ? `, Well ${row.well}` : ""}
                        </span>
                      </td>
                      <td><ScientificNumber value={row.mean} /></td>
                      <td>
                        {row.valid_object_count.toLocaleString()} /{" "}
                        {row.null_object_count.toLocaleString()} /{" "}
                        {row.missing_object_count.toLocaleString()}
                      </td>
                      <td>
                        <span className="cells-cell-secondary">{row.reason}</span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </details>
      </div>
    </section>
  );
}
