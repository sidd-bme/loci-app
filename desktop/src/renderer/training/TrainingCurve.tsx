import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import "./TrainingCurve.css";

export interface TrainingCurvePoint {
  epoch: number;
  train_loss: number;
  validation_loss: number | null;
}

export interface TrainingCurveProps {
  curve: readonly TrainingCurvePoint[];
  selectedEpoch?: number | null;
}

interface NormalizedPoint {
  epoch: number;
  train_loss: number;
  validation_loss: number | null;
}

interface SegmentPoint {
  epoch: number;
  value: number;
}

interface AxisTick {
  value: number;
  label: string;
}

const DEFAULT_WIDTH = 480;
const MIN_MEASURE_WIDTH = 200;

function normalizeZero(value: number): number {
  return Object.is(value, -0) ? 0 : value;
}

function formatExactNumber(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "Not recorded";
  return String(normalizeZero(value));
}

function formatAxisLoss(value: number): string {
  const clean = normalizeZero(value);
  if (clean === 0) return "0";
  const abs = Math.abs(clean);
  if (abs >= 1e5 || abs < 1e-3) {
    return clean.toExponential(2).replace(/\.?0+e/, "e");
  }
  return Number(clean.toPrecision(4)).toString();
}

function formatAxisEpoch(value: number): string {
  return normalizeZero(value).toLocaleString("en-US");
}

function normalizeCurve(curve: readonly TrainingCurvePoint[]): NormalizedPoint[] {
  const byEpoch = new Map<number, NormalizedPoint>();
  for (const raw of curve) {
    if (!Number.isFinite(raw.epoch) || !Number.isFinite(raw.train_loss)) continue;
    const epoch = normalizeZero(raw.epoch);
    const trainLoss = normalizeZero(raw.train_loss);
    const valLoss =
      raw.validation_loss !== null && Number.isFinite(raw.validation_loss)
        ? normalizeZero(raw.validation_loss)
        : null;
    byEpoch.set(epoch, {
      epoch,
      train_loss: trainLoss,
      validation_loss: valLoss,
    });
  }
  return Array.from(byEpoch.values()).sort((a, b) => a.epoch - b.epoch);
}

function computeNiceYScale(
  rawMin: number,
  rawMax: number,
  targetIntervals: number,
): { domain: [number, number]; ticks: AxisTick[] } {
  const intervals = Math.max(2, targetIntervals);
  let low = rawMin;
  let high = rawMax;

  if (low === high) {
    if (low === 0) {
      low = 0;
      high = 1;
    } else {
      const pad = Math.max(Math.abs(low) * 0.2, 1e-6);
      low = low > 0 ? Math.max(0, low - pad) : low - pad;
      high = rawMax + pad;
    }
  } else {
    const span = high - low;
    const pad = span * 0.06;
    low = rawMin >= 0 ? (rawMin <= span * 0.25 ? 0 : Math.max(0, rawMin - pad)) : rawMin - pad;
    high = rawMax + pad;
  }

  const range = high - low || 1;
  const roughStep = range / intervals;
  const magnitude = Math.pow(10, Math.floor(Math.log10(roughStep)));
  const candidates = [1, 2, 2.5, 5, 10];
  let step = candidates[candidates.length - 1] * magnitude;
  for (const mult of candidates) {
    const candidate = mult * magnitude;
    if (candidate >= roughStep - 1e-12) {
      step = candidate;
      break;
    }
  }

  let niceMin = Math.floor(low / step + 1e-9) * step;
  if (rawMin >= 0 && niceMin < 0) niceMin = 0;
  if (niceMin > rawMin) niceMin -= step;

  let niceMax = Math.ceil(high / step - 1e-9) * step;
  if (niceMax < rawMax) niceMax += step;
  if (niceMax <= niceMin) niceMax = niceMin + step;

  const ticks: AxisTick[] = [];
  const tickCount = Math.min(8, Math.max(2, Math.round((niceMax - niceMin) / step) + 1));
  for (let i = 0; i < tickCount; i++) {
    const val = Number((niceMin + i * step).toPrecision(12));
    if (val > niceMax + step * 1e-6) break;
    ticks.push({ value: normalizeZero(val), label: formatAxisLoss(val) });
  }

  return {
    domain: [Number(niceMin.toPrecision(12)), Number(niceMax.toPrecision(12))],
    ticks,
  };
}

function computeEpochTicks(minEpoch: number, maxEpoch: number, maxTicks: number): AxisTick[] {
  if (minEpoch === maxEpoch) {
    return [{ value: minEpoch, label: formatAxisEpoch(minEpoch) }];
  }

  const span = maxEpoch - minEpoch;
  if (span <= maxTicks - 1 && Number.isInteger(minEpoch) && Number.isInteger(maxEpoch)) {
    const ticks: AxisTick[] = [];
    for (let e = minEpoch; e <= maxEpoch; e += 1) {
      ticks.push({ value: e, label: formatAxisEpoch(e) });
    }
    return ticks;
  }

  const targetIntervals = Math.max(1, maxTicks - 1);
  const roughStep = span / targetIntervals;
  const pow10 = Math.pow(10, Math.floor(Math.log10(Math.max(1, roughStep))));
  const bases = [1, 2, 2.5, 5, 10];
  let step = 10 * pow10;
  for (const base of bases) {
    const candidate = Math.max(1, Math.round(base * pow10));
    if (Math.floor(span / candidate) + 1 <= maxTicks) {
      step = candidate;
      break;
    }
  }

  const values: number[] = [minEpoch];
  const firstMultiple = Math.ceil((minEpoch + 0.001) / step) * step;
  for (let v = firstMultiple; v < maxEpoch; v += step) {
    if (v - minEpoch >= step * 0.55 && maxEpoch - v >= step * 0.55) {
      values.push(v);
    }
  }
  values.push(maxEpoch);

  return values.map((v) => ({ value: v, label: formatAxisEpoch(v) }));
}

function buildSegments(
  points: readonly NormalizedPoint[],
  getValue: (point: NormalizedPoint) => number | null,
): SegmentPoint[][] {
  const segments: SegmentPoint[][] = [];
  let current: SegmentPoint[] = [];

  for (const point of points) {
    const val = getValue(point);
    if (val === null) {
      if (current.length > 0) {
        segments.push(current);
        current = [];
      }
      continue;
    }
    const prev = current[current.length - 1];
    // Preserve gaps when intermediate integer epochs are missing; never bridge or extrapolate.
    if (prev && point.epoch - prev.epoch > 1) {
      segments.push(current);
      current = [];
    }
    current.push({ epoch: point.epoch, value: val });
  }
  if (current.length > 0) {
    segments.push(current);
  }
  return segments;
}

function segmentToPath(
  segment: readonly SegmentPoint[],
  xPos: (epoch: number) => number,
  yPos: (value: number) => number,
): string {
  return segment
    .map((pt, idx) => `${idx === 0 ? "M" : "L"}${xPos(pt.epoch).toFixed(2)} ${yPos(pt.value).toFixed(2)}`)
    .join("");
}

function findNearestPointIndex(points: readonly NormalizedPoint[], targetEpoch: number): number {
  if (points.length <= 1) return 0;
  let lo = 0;
  let hi = points.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid].epoch < targetEpoch) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  if (lo > 0) {
    const prevDist = Math.abs(targetEpoch - points[lo - 1].epoch);
    const currDist = Math.abs(points[lo].epoch - targetEpoch);
    if (prevDist <= currDist) return lo - 1;
  }
  return lo;
}

export function TrainingCurve({ curve, selectedEpoch = null }: TrainingCurveProps) {
  const [width, setWidth] = useState(DEFAULT_WIDTH);
  const [hoveredEpoch, setHoveredEpoch] = useState<number | null>(null);
  const [pinnedEpoch, setPinnedEpoch] = useState<number | null>(null);
  const [inputDraft, setInputDraft] = useState<string | null>(null);
  const [prevSelectedProp, setPrevSelectedProp] = useState<number | null | undefined>(selectedEpoch);

  const hostRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const clipId = useId().replace(/:/g, "");
  const readoutId = useId();

  if (selectedEpoch !== prevSelectedProp) {
    setPrevSelectedProp(selectedEpoch);
    setPinnedEpoch(null);
    setInputDraft(null);
  }

  useLayoutEffect(() => {
    const measure = () => {
      const measured = hostRef.current?.getBoundingClientRect().width;
      if (measured && measured >= MIN_MEASURE_WIDTH) {
        setWidth(Math.round(measured));
      }
    };
    measure();
    if (typeof ResizeObserver === "undefined" || !hostRef.current) return;
    const observer = new ResizeObserver(measure);
    observer.observe(hostRef.current);
    return () => observer.disconnect();
  }, [curve.length]);

  const points = useMemo(() => normalizeCurve(curve), [curve]);

  const validSelectedEpoch =
    selectedEpoch !== null && selectedEpoch !== undefined && Number.isFinite(selectedEpoch)
      ? normalizeZero(selectedEpoch)
      : null;

  const hasValidation = useMemo(
    () => points.some((pt) => pt.validation_loss !== null),
    [points],
  );

  const epochIndexMap = useMemo(() => {
    const map = new Map<number, number>();
    points.forEach((pt, idx) => map.set(pt.epoch, idx));
    return map;
  }, [points]);

  const svgHeight = width < 400 ? 192 : 210;

  const chart = useMemo(() => {
    if (points.length === 0) return null;

    const minEpoch = points[0].epoch;
    const maxEpoch = points[points.length - 1].epoch;

    let rawMin = Infinity;
    let rawMax = -Infinity;
    for (const pt of points) {
      if (pt.train_loss < rawMin) rawMin = pt.train_loss;
      if (pt.train_loss > rawMax) rawMax = pt.train_loss;
      if (pt.validation_loss !== null) {
        if (pt.validation_loss < rawMin) rawMin = pt.validation_loss;
        if (pt.validation_loss > rawMax) rawMax = pt.validation_loss;
      }
    }

    const yScale = computeNiceYScale(rawMin, rawMax, width < 380 ? 3 : 4);
    const xTicks = computeEpochTicks(minEpoch, maxEpoch, width < 380 ? 4 : 6);
    const maxTickChars = Math.max(3, ...yScale.ticks.map((t) => t.label.length));

    const left = Math.min(84, Math.max(width < 380 ? 50 : 56, Math.ceil(22 + maxTickChars * 6.4)));
    const right = Math.max(left + 60, width - 14);
    const top = 12;
    const bottom = svgHeight - 40;
    const plotWidth = right - left;
    const plotHeight = bottom - top;

    const xPos = (epoch: number) =>
      minEpoch === maxEpoch
        ? left + plotWidth / 2
        : left + ((epoch - minEpoch) / (maxEpoch - minEpoch)) * plotWidth;

    const ySpan = yScale.domain[1] - yScale.domain[0] || 1;
    const yPos = (value: number) => bottom - ((value - yScale.domain[0]) / ySpan) * plotHeight;

    const trainSegments = buildSegments(points, (pt) => pt.train_loss);
    const validationSegments = buildSegments(points, (pt) => pt.validation_loss);

    return {
      minEpoch,
      maxEpoch,
      box: { left, right, top, bottom, plotWidth, plotHeight },
      yDomain: yScale.domain,
      yTicks: yScale.ticks,
      xTicks,
      xPos,
      yPos,
      trainSegments,
      validationSegments,
    };
  }, [points, width, svgHeight]);

  const latestEpoch = points.length > 0 ? points[points.length - 1].epoch : null;
  const activeEpoch = hoveredEpoch ?? pinnedEpoch ?? validSelectedEpoch ?? latestEpoch;
  const activeIndex = activeEpoch !== null ? (epochIndexMap.get(activeEpoch) ?? null) : null;
  const activePoint = activeIndex !== null ? points[activeIndex] : null;
  const selectedPoint =
    validSelectedEpoch !== null
      ? (points[epochIndexMap.get(validSelectedEpoch) ?? -1] ?? null)
      : null;

  useEffect(() => {
    if (hoveredEpoch !== null && !epochIndexMap.has(hoveredEpoch)) {
      setHoveredEpoch(null);
    }
  }, [hoveredEpoch, epochIndexMap]);

  if (curve.length === 0) {
    return (
      <div className="training-curve training-curve--pending" role="status">
        <p className="training-curve-pending">
          No epoch loss recorded yet. Values will appear after the first epoch completes.
        </p>
      </div>
    );
  }

  if (!chart || points.length === 0) {
    return (
      <div className="training-curve training-curve--pending" role="status">
        <p className="training-curve-pending">
          Recorded loss values are not finite and cannot be plotted.
        </p>
      </div>
    );
  }

  const { minEpoch, maxEpoch, box, yDomain, yTicks, xTicks, xPos, yPos, trainSegments, validationSegments } =
    chart;
  const showAllMarkers = points.length <= 24;

  const inspectClientX = (clientX: number): number | null => {
    const svg = svgRef.current;
    if (!svg) return null;
    const rect = svg.getBoundingClientRect();
    const svgX =
      rect.width > 0
        ? ((clientX - rect.left) / rect.width) * width
        : Math.max(box.left, Math.min(box.right, clientX));

    if (minEpoch === maxEpoch) return points[0].epoch;
    const clampedX = Math.max(box.left, Math.min(box.right, svgX));
    const fraction = (clampedX - box.left) / box.plotWidth;
    const approxEpoch = minEpoch + fraction * (maxEpoch - minEpoch);
    const nearestIdx = findNearestPointIndex(points, approxEpoch);
    return points[nearestIdx].epoch;
  };

  const stepByIndex = (delta: number) => {
    const baseIdx =
      activeIndex !== null
        ? activeIndex
        : activeEpoch !== null
          ? findNearestPointIndex(points, activeEpoch)
          : points.length - 1;
    const nextIdx = Math.max(0, Math.min(points.length - 1, baseIdx + delta));
    setHoveredEpoch(null);
    setInputDraft(null);
    setPinnedEpoch(points[nextIdx].epoch);
  };

  const handleSvgKeyDown = (event: React.KeyboardEvent<SVGSVGElement>) => {
    const jump = Math.max(10, Math.round(points.length / 20));
    switch (event.key) {
      case "ArrowRight":
      case "ArrowUp":
        event.preventDefault();
        stepByIndex(event.shiftKey ? jump : 1);
        break;
      case "ArrowLeft":
      case "ArrowDown":
        event.preventDefault();
        stepByIndex(-(event.shiftKey ? jump : 1));
        break;
      case "PageUp":
        event.preventDefault();
        stepByIndex(jump);
        break;
      case "PageDown":
        event.preventDefault();
        stepByIndex(-jump);
        break;
      case "Home":
        event.preventDefault();
        setHoveredEpoch(null);
        setInputDraft(null);
        setPinnedEpoch(points[0].epoch);
        break;
      case "End":
        event.preventDefault();
        setHoveredEpoch(null);
        setInputDraft(null);
        setPinnedEpoch(points[points.length - 1].epoch);
        break;
      case "Escape":
        event.preventDefault();
        setHoveredEpoch(null);
        setInputDraft(null);
        setPinnedEpoch(null);
        break;
    }
  };

  const handleEpochInputChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const raw = event.target.value;
    setInputDraft(raw);
    setHoveredEpoch(null);
    if (raw.trim() === "") return;
    const parsed = Number(raw);
    if (Number.isFinite(parsed)) {
      setPinnedEpoch(normalizeZero(parsed));
    }
  };

  const handleEpochInputBlur = () => {
    setInputDraft(null);
  };

  const handleEpochInputKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      setInputDraft(null);
      setHoveredEpoch(null);
      setPinnedEpoch(null);
    }
  };

  const selectedInDomain =
    validSelectedEpoch !== null && validSelectedEpoch >= minEpoch && validSelectedEpoch <= maxEpoch;

  const activeInDomain =
    activeEpoch !== null && activeEpoch >= minEpoch && activeEpoch <= maxEpoch;

  const sliderValueText = activePoint
    ? `Epoch ${activePoint.epoch}: train loss ${formatExactNumber(activePoint.train_loss)}, validation loss ${formatExactNumber(activePoint.validation_loss)}`
    : activeEpoch !== null
      ? `Epoch ${activeEpoch}: not recorded`
      : "No epoch selected";

  const displayedInputValue =
    inputDraft !== null ? inputDraft : activeEpoch !== null ? String(activeEpoch) : "";

  const sliderValueNow = Math.max(
    minEpoch,
    Math.min(maxEpoch, activePoint ? activePoint.epoch : (activeEpoch ?? minEpoch)),
  );

  return (
    <div ref={hostRef} className="training-curve" data-point-count={points.length}>
      <ul className="training-curve-legend" aria-label="Loss curve legend">
        <li className="training-curve-legend-item">
          <svg className="training-curve-swatch" width="20" height="10" aria-hidden="true">
            <line className="training-curve-line training-curve-line--train" x1="1" y1="5" x2="19" y2="5" />
          </svg>
          <span>Train loss</span>
        </li>
        {hasValidation ? (
          <li className="training-curve-legend-item">
            <svg className="training-curve-swatch" width="20" height="10" aria-hidden="true">
              <line
                className="training-curve-line training-curve-line--validation"
                x1="1"
                y1="5"
                x2="19"
                y2="5"
              />
            </svg>
            <span>Validation loss</span>
          </li>
        ) : (
          <li className="training-curve-legend-item training-curve-legend-item--muted">
            <span>Validation loss: not recorded</span>
          </li>
        )}
        {validSelectedEpoch !== null && (
          <li className="training-curve-legend-item">
            <svg className="training-curve-swatch" width="12" height="12" aria-hidden="true">
              <line className="training-curve-selected-marker" x1="6" y1="1" x2="6" y2="11" />
            </svg>
            <span>Selected epoch {formatAxisEpoch(validSelectedEpoch)}</span>
          </li>
        )}
      </ul>

      <svg
        ref={svgRef}
        className="training-curve-svg"
        viewBox={`0 0 ${width} ${svgHeight}`}
        role="slider"
        tabIndex={0}
        aria-label="Epoch loss chart"
        aria-valuemin={minEpoch}
        aria-valuemax={maxEpoch}
        aria-valuenow={sliderValueNow}
        aria-valuetext={sliderValueText}
        aria-describedby={readoutId}
        data-epoch-domain={`${minEpoch},${maxEpoch}`}
        data-loss-domain={`${yDomain[0]},${yDomain[1]}`}
        onKeyDown={handleSvgKeyDown}
        onPointerMove={(event) => {
          const epoch = inspectClientX(event.clientX);
          if (epoch !== null) setHoveredEpoch(epoch);
        }}
        onMouseMove={(event) => {
          const epoch = inspectClientX(event.clientX);
          if (epoch !== null) setHoveredEpoch(epoch);
        }}
        onPointerLeave={() => setHoveredEpoch(null)}
        onMouseLeave={() => setHoveredEpoch(null)}
        onClick={(event) => {
          const epoch = inspectClientX(event.clientX);
          if (epoch !== null) {
            setHoveredEpoch(null);
            setInputDraft(null);
            setPinnedEpoch(epoch);
          }
          svgRef.current?.focus();
        }}
      >
        <defs>
          <clipPath id={clipId}>
            <rect
              x={box.left - 1}
              y={box.top - 2}
              width={box.plotWidth + 2}
              height={box.plotHeight + 4}
            />
          </clipPath>
        </defs>

        {yTicks.map((tick) => {
          const y = yPos(tick.value);
          const isZero = tick.value === 0;
          return (
            <g key={`y-${tick.value}`}>
              <line
                className={isZero ? "training-curve-grid training-curve-grid--zero" : "training-curve-grid"}
                x1={box.left}
                x2={box.right}
                y1={y}
                y2={y}
              />
              <text className="training-curve-tick-label" x={box.left - 8} y={y + 3.5} textAnchor="end">
                {tick.label}
              </text>
            </g>
          );
        })}

        <path
          className="training-curve-axis"
          d={`M${box.left} ${box.top}V${box.bottom}H${box.right}`}
        />

        {xTicks.map((tick, index) => {
          const x = xPos(tick.value);
          const anchor =
            xTicks.length === 1
              ? "middle"
              : index === 0
                ? "start"
                : index === xTicks.length - 1
                  ? "end"
                  : "middle";
          return (
            <g key={`x-${tick.value}`}>
              <line
                className="training-curve-axis"
                x1={x}
                x2={x}
                y1={box.bottom}
                y2={box.bottom + 4}
              />
              <text
                className="training-curve-tick-label"
                x={x}
                y={box.bottom + 16}
                textAnchor={anchor}
              >
                {tick.label}
              </text>
            </g>
          );
        })}

        {selectedInDomain && validSelectedEpoch !== null && (
          <line
            className="training-curve-selected-marker"
            data-selected-epoch={validSelectedEpoch}
            x1={xPos(validSelectedEpoch)}
            x2={xPos(validSelectedEpoch)}
            y1={box.top}
            y2={box.bottom}
          />
        )}

        {activeInDomain && activeEpoch !== null && activeEpoch !== validSelectedEpoch && (
          <line
            className="training-curve-cursor-line"
            x1={xPos(activeEpoch)}
            x2={xPos(activeEpoch)}
            y1={box.top}
            y2={box.bottom}
          />
        )}

        <g clipPath={`url(#${clipId})`}>
          {trainSegments.map((segment, index) =>
            segment.length >= 2 ? (
              <path
                key={`train-seg-${index}`}
                className="training-curve-line training-curve-line--train"
                data-series="train"
                d={segmentToPath(segment, xPos, yPos)}
              />
            ) : null,
          )}

          {validationSegments.map((segment, index) =>
            segment.length >= 2 ? (
              <path
                key={`val-seg-${index}`}
                className="training-curve-line training-curve-line--validation"
                data-series="validation"
                d={segmentToPath(segment, xPos, yPos)}
              />
            ) : null,
          )}
        </g>

        {trainSegments.map((segment) =>
          segment
            .filter(() => showAllMarkers || segment.length === 1)
            .map((pt) => (
              <circle
                key={`train-pt-${pt.epoch}`}
                className="training-curve-point training-curve-point--train"
                data-series="train"
                data-epoch={pt.epoch}
                cx={xPos(pt.epoch)}
                cy={yPos(pt.value)}
                r={points.length > 100 ? 1.75 : segment.length === 1 ? 3.5 : 2.25}
              />
            )),
        )}

        {validationSegments.map((segment) =>
          segment
            .filter(() => showAllMarkers || segment.length === 1)
            .map((pt) => (
              <circle
                key={`val-pt-${pt.epoch}`}
                className="training-curve-point training-curve-point--validation"
                data-series="validation"
                data-epoch={pt.epoch}
                cx={xPos(pt.epoch)}
                cy={yPos(pt.value)}
                r={points.length > 100 ? 1.75 : segment.length === 1 ? 3.5 : 2.25}
              />
            )),
        )}

        {selectedPoint && (
          <>
            <circle
              className="training-curve-point-focus training-curve-point-focus--train"
              cx={xPos(selectedPoint.epoch)}
              cy={yPos(selectedPoint.train_loss)}
              r={4.25}
            />
            {selectedPoint.validation_loss !== null && (
              <circle
                className="training-curve-point-focus training-curve-point-focus--validation"
                cx={xPos(selectedPoint.epoch)}
                cy={yPos(selectedPoint.validation_loss)}
                r={4.25}
              />
            )}
          </>
        )}

        {activePoint && activePoint.epoch !== validSelectedEpoch && (
          <>
            <circle
              className="training-curve-point-focus training-curve-point-focus--train"
              cx={xPos(activePoint.epoch)}
              cy={yPos(activePoint.train_loss)}
              r={4}
            />
            {activePoint.validation_loss !== null && (
              <circle
                className="training-curve-point-focus training-curve-point-focus--validation"
                cx={xPos(activePoint.epoch)}
                cy={yPos(activePoint.validation_loss)}
                r={4}
              />
            )}
          </>
        )}

        <text
          className="training-curve-axis-title"
          x={(box.left + box.right) / 2}
          y={svgHeight - 6}
          textAnchor="middle"
        >
          Epoch
        </text>
        <text
          className="training-curve-axis-title"
          transform={`translate(12 ${(box.top + box.bottom) / 2}) rotate(-90)`}
          textAnchor="middle"
        >
          Loss
        </text>
      </svg>

      <div className="training-curve-readout">
        {points.length > 1 ? (
          <label className="training-curve-epoch-picker">
            <span>Epoch</span>
            <input
              type="number"
              aria-label="Inspect epoch"
              min={minEpoch}
              max={maxEpoch}
              step={1}
              value={displayedInputValue}
              onChange={handleEpochInputChange}
              onBlur={handleEpochInputBlur}
              onKeyDown={handleEpochInputKeyDown}
            />
          </label>
        ) : (
          <span className="training-curve-epoch-static">Epoch {formatAxisEpoch(points[0].epoch)}</span>
        )}

        <span id={readoutId} className="training-curve-readout-values" role="status" aria-live="polite">
          {activePoint ? (
            <>
              <span>
                Train <strong className="training-curve-value">{formatExactNumber(activePoint.train_loss)}</strong>
              </span>
              <span>
                Validation{" "}
                <strong className="training-curve-value">
                  {activePoint.validation_loss !== null
                    ? formatExactNumber(activePoint.validation_loss)
                    : "not recorded"}
                </strong>
              </span>
              {validSelectedEpoch === activePoint.epoch && (
                <span className="training-curve-tag">Selected</span>
              )}
            </>
          ) : activeEpoch !== null ? (
            <span className="training-curve-missing">
              Epoch {formatAxisEpoch(activeEpoch)}: not recorded
            </span>
          ) : null}
        </span>
      </div>
    </div>
  );
}
