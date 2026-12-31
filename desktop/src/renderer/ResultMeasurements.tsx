import { Fragment, memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ChartNoAxesColumn, ChevronDown, ChevronRight } from "lucide-react";
import { displayMeasurementUnit } from "./measurement-unit";
import { formatStatValue } from "./result-stats";

function formatCellValue(value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return String(value);
    if (value !== 0 && Math.abs(value) < 0.001) return value.toExponential(2);
    return Number.isInteger(value) ? String(value) : value.toFixed(3);
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => (typeof v === "number" && Number.isFinite(v) ? formatStatValue(v) : String(v))).join(", ")}]`;
  }
  if (typeof value === "object") {
    return JSON.stringify(value);
  }
  return String(value);
}

const measurementHeadings: Record<string, string> = {
  label: "Object", measure: "Measure", measure_unit: "Unit", measure_kind: "Quantity",
  area: "Area", volume: "Volume", centroid_index: "Centroid (index)",
  centroid_world_xyz: "Centroid (x, y, z)", intensity: "Channel intensity",
};
const numericalMeasurementFields = new Set(["measure", "area", "volume", "centroid_index", "centroid_world_xyz"]);
const intensityHeadings: Record<string, string> = {
  mean: "Mean", sum: "Sum", min: "Minimum", max: "Maximum", std_population: "Population SD", value: "Value",
};

function coordinateText(row: Row, field: string, value: unknown[]) {
  const world = field === "centroid_world_xyz";
  const axes = world ? "xyz" : indexOrder(row);
  const unit = world && typeof row.distance_unit === "string" ? displayMeasurementUnit(row.distance_unit) : "";
  const exact = value.map((n, i) => {
    const number = n == null ? "—" : String(n);
    return axes?.length === value.length ? `${axes[i]} = ${number}` : number;
  }).join(", ");
  return unit ? `${exact} (${unit})` : exact;
}

function ExactMeasurements({ row }: { row: Row }) {
  const unit = typeof row.measure_unit === "string" ? displayMeasurementUnit(row.measure_unit) : "";
  const kind = row.measure_kind === "area" || row.measure_kind === "volume" ? row.measure_kind : "measure";
  return <dl className="measurement-exact">{[...numericalMeasurementFields].map(field => {
    const value = row[field];
    if (value === undefined || (field === kind && field !== "measure" && row.measure === value)) return null;
    const label = field === "measure" ? measurementHeadings[kind] : measurementHeadings[field];
    const measured = field === "measure" || field === kind;
    const formatted = Array.isArray(value) ? coordinateText(row, field, value)
      : value === null ? "—" : `${value}${unit && measured ? ` ${unit}` : ""}`;
    return <Fragment key={field}><dt>{label}</dt><dd>{formatted}</dd></Fragment>;
  })}</dl>;
}

function MeasurementCell({ field, value, row }: { field: string; value: unknown; row: Row }): React.JSX.Element {
  if (Array.isArray(value) && (field === "centroid_index" || field === "centroid_world_xyz")) {
    return <span title={coordinateText(row, field, value)}>{formatCellValue(value)}</span>;
  }
  if (field === "intensity" && isRow(value)) return <span>—</span>;
  if (field === "label" && typeof value === "number" && Number.isSafeInteger(value)) return <span>{String(value)}</span>;
  if (field === "measure_unit" && typeof value === "string") {
    return <span title={value}>{displayMeasurementUnit(value)}</span>;
  }
  return <span title={typeof value === "number" ? String(value) : undefined}>{formatCellValue(value)}</span>;
}

type Row = Record<string, unknown>;
const isRow = (value: unknown): value is Row => value !== null && typeof value === "object" && !Array.isArray(value);

// Mount statistics only for the object being inspected. They share the full
// visible width even when the grid has many more channels than fit on screen.
function ChannelStatistics({ channels, object, row }: { channels: Row; object: string; row: Row }) {
  const [precise, setPrecise] = useState(false);
  const entries = Object.entries(channels).map(([name, stats]) => ({
    name, values: isRow(stats) ? stats : { value: stats },
  }));
  const tables = [];
  // Pair channels on the same statistic, including sparse legacy records.
  // Each pair shares row headings so values line up at inspector width.
  // A single channel has room for the full stored number without wrapping.
  const width = precise ? 1 : 2;
  for (let i = 0; i < entries.length; i += width) {
    const pair = entries.slice(i, i + width);
    const fields = new Set(pair.flatMap(({ values }) => Object.keys(values)));
    const order = [...new Set([...Object.keys(intensityHeadings), ...fields])].filter(field => fields.has(field));
    tables.push(<table key={pair[0].name} aria-label={pair.map(({ name }) => name).join(", ")}>
      <thead><tr><th scope="col">Statistic</th>
        {pair.map(({ name }) => <th key={name} scope="col">{name}</th>)}
      </tr></thead>
      <tbody>{order.map(field => <tr key={field}>
        <th scope="row">{intensityHeadings[field] ?? field.replaceAll("_", " ")}</th>
        {pair.map(({ name, values }) => {
          const value = Object.hasOwn(values, field) ? values[field] : null;
          const exact = typeof value === "number" ? String(value) : undefined;
          return <td key={name} title={precise ? undefined : exact}>{precise && exact ? exact : formatCellValue(value)}</td>;
        })}
      </tr>)}</tbody>
    </table>);
  }
  return <div className="research-intensity-values" role="group" aria-label={`Channel statistics for ${object}`}>
    <div className="measurement-precision">
      <strong>{object}</strong>
      <button type="button" aria-pressed={precise} onClick={() => setPrecise(current => !current)}>Full precision</button>
    </div>
    {tables}
    {precise && <ExactMeasurements row={row} />}
  </div>;
}

type Column = {
  field: string;
  heading: string;
  title?: string;
  unit?: string;
  numeric: boolean;
  read: (row: Row) => unknown;
};

function indexOrder(row: Row): string | undefined {
  const axes = row.index_axes;
  return (axes === "YX" || axes === "ZYX") && Array.isArray(row.centroid_index) && row.centroid_index.length === axes.length
    ? axes : undefined;
}

function measurementColumns(rows: Row[]): Column[] {
  if (!rows.length) return [];
  const present = (keys: string[]): Column[] => keys.filter(key => rows.some(row => Object.hasOwn(row, key))).map(field => ({
    field, heading: measurementHeadings[field], numeric: numericalMeasurementFields.has(field), read: row => row[field],
  }));
  const centroids = present(["centroid_index", "centroid_world_xyz"]);
  // Never borrow a neighbouring object's axes or infer distance units from its area.
  const axes = indexOrder(rows[0]);
  const distance = rows[0].distance_unit;
  for (const column of centroids) {
    if (column.field === "centroid_index" && axes && rows.every(row => indexOrder(row) === axes)) {
      column.heading = `Centroid index (${[...axes].join(", ")})`;
    }
    if (column.field === "centroid_world_xyz" && typeof distance === "string" && distance.trim() &&
        rows.every(row => row.distance_unit === distance && Array.isArray(row.centroid_world_xyz) && row.centroid_world_xyz.length === 3)) {
      column.heading = "Centroid x, y, z";
      column.unit = distance;
    }
  }
  const means = new Map<string, Column>();
  for (const { intensity } of rows) {
    if (!isRow(intensity)) continue;
    for (const [channel, stats] of Object.entries(intensity)) {
      if (!isRow(stats) || !Object.hasOwn(stats, "mean") || means.has(channel)) continue;
      const number = /^(\d+): /.exec(channel)?.[1];
      means.set(channel, {
        field: `mean:${channel}`,
        title: `Mean intensity, ${channel}`,
        heading: number ? `Mean C${number}` : `Mean ${channel}`,
        numeric: true,
        read: row => {
          const values = isRow(row.intensity) && Object.hasOwn(row.intensity, channel) ? row.intensity[channel] : null;
          return isRow(values) ? values.mean : null;
        },
      });
    }
    // A merged or legacy preview may have a different set of channels per row.
    // Keep all details available without materializing a sparse, unbounded grid.
    if (means.size > 32) break;
  }
  const columns = means.size <= 32 ? [...means.values()] : [];
  const seen = new Set<string>();
  for (const col of columns) {
    if (seen.has(col.heading)) {
      for (const c of columns) c.heading = c.title!;
      break;
    }
    seen.add(col.heading);
  }
  // Only move the unit into a shared heading when every recorded quantity and
  // unit agrees exactly, before any display aliases such as um^2 → µm².
  const kind = rows[0]?.measure_kind, unit = rows[0]?.measure_unit;
  const shared = (kind === "area" || kind === "volume") && typeof unit === "string" && unit.length > 0 &&
    rows.every(row => Object.hasOwn(row, "measure") && !Object.hasOwn(row, kind) &&
      row.measure_kind === kind && row.measure_unit === unit);
  const measurements: Column[] = shared
    ? [{ field: "measure", heading: measurementHeadings[kind], unit, numeric: true, read: row => row.measure }]
    : present(["measure", "measure_unit"]);
  return [
    ...present(["label"]), ...measurements, ...present(["area", "volume"]), ...columns,
    ...(!shared ? present(["measure_kind"]) : []),
    ...centroids, ...present(["intensity"]),
  ];
}

// Scroll just far enough to read the next column between the pinned ID
// and statistics button, without changing the active object or the image.
function revealColumn(view: HTMLElement, row: HTMLTableRowElement, right: boolean) {
  const cells = Array.from(row.cells);
  const start = view.getBoundingClientRect().left + view.clientLeft;
  const first = cells[0], last = cells.at(-1);
  const leftEdge = first?.dataset.field === "label" ? first.getBoundingClientRect().right : start;
  const rightEdge = last?.dataset.field === "intensity" ? last.getBoundingClientRect().left : start + view.clientWidth;
  const width = rightEdge - leftEdge;
  if (width <= 0) return;
  for (const cell of right ? cells : cells.reverse()) {
    if (cell.dataset.field === "label" || cell.dataset.field === "intensity") continue;
    const rect = cell.getBoundingClientRect();
    const missing = right ? rect.right - rightEdge : leftEdge - rect.left;
    if (missing > 0.5) {
      view.scrollLeft += (right ? 1 : -1) * Math.min(width, Math.ceil(missing));
      return;
    }
  }
}

const RESULT_TABLE_INITIAL_ROWS = 50;

function limitIncluding(limit: number, index: number | null) {
  return index !== null && index >= limit ? index + 25 : limit;
}

export const ResultTable = memo(function ResultTable({
  rows,
  selected,
  onSelect,
}: {
  rows: Array<Record<string, unknown>>;
  selected: number | null;
  onSelect?: (row: number) => void;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const selectedRowRef = useRef<HTMLTableRowElement | null>(null);
  const expandedRef = useRef<HTMLTableRowElement | null>(null);
  const pendingFocus = useRef<number | null>(null);
  const [expanded, setExpanded] = useState<Row | null>(null);
  const [visibleLimit, setVisibleLimit] = useState(RESULT_TABLE_INITIAL_ROWS);

  useLayoutEffect(() => {
    setVisibleLimit(RESULT_TABLE_INITIAL_ROWS);
    setExpanded(null);
  }, [rows]);

  // Keep the newly revealed rows mounted on the way back. Removing a focused
  // row before the next one takes focus hands keyboard input to the document.
  useLayoutEffect(() => {
    if (selected !== null) setVisibleLimit(limit => limitIncluding(limit, selected));
  }, [selected, rows]);

  const effectiveLimit = Math.min(rows.length, limitIncluding(visibleLimit, selected));

  useEffect(() => {
    if (selected !== null && selectedRowRef.current) {
      const prefersReducedMotion =
        document.documentElement.dataset.motion === "reduced" ||
        window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      selectedRowRef.current.scrollIntoView({
        block: "nearest",
        behavior: prefersReducedMotion ? "auto" : "smooth",
      });
      const active = document.activeElement;
      if (active?.closest("tr") && containerRef.current?.contains(active) && !selectedRowRef.current.contains(active)) {
        selectedRowRef.current.focus({ preventScroll: true });
      }
    }
  }, [selected, rows]);

  useLayoutEffect(() => {
    // The requested object was outside the mounted preview. Focusing it
    // need not select an object or change the image plane.
    if (pendingFocus.current !== null) {
      containerRef.current?.querySelector<HTMLElement>(`tr[data-preview-row="${pendingFocus.current}"]`)?.focus();
      pendingFocus.current = null;
    }
  }, [visibleLimit]);

  useLayoutEffect(() => {
    const viewport = containerRef.current, detail = expandedRef.current;
    const row = detail?.previousElementSibling;
    if (!viewport || !detail || !row) return;
    // Reveal the values without moving the outer inspector or losing the
    // object ID when many channels extend below the first screenful.
    const top = viewport.getBoundingClientRect().top + viewport.clientTop;
    const heading = viewport.querySelector("thead")?.getBoundingClientRect().height ?? 0;
    const room = row.getBoundingClientRect().top - top - heading;
    const overflow = detail.getBoundingClientRect().bottom - top - viewport.clientHeight;
    viewport.scrollTop += Math.min(room, Math.max(0, overflow));
  }, [expanded]);

  const columns = useMemo(() => measurementColumns(rows), [rows]);
  if (!rows.length) return <p>No measurements yet.</p>;

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const row = (event.target as HTMLElement).closest<HTMLTableRowElement>("tr[data-preview-row]");
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === "Escape" && expanded) {
      event.preventDefault();
      event.stopPropagation();
      if (!row) (expandedRef.current?.previousElementSibling as HTMLElement | null)?.focus();
      setExpanded(null);
      return;
    }
    if (!row && event.target !== event.currentTarget) return;
    const currentIdx = row ? Number(row.dataset.previewRow) : selected ?? -1;
    if (row && (event.key === "ArrowRight" || event.key === "ArrowLeft")) {
      event.preventDefault();
      revealColumn(event.currentTarget, row, event.key === "ArrowRight");
      return;
    }
    if (row && event.target === row && (event.key === "Enter" || event.key === " ")) {
      event.preventDefault();
      const disclosure = row.querySelector("button");
      if (event.key === "Enter" && disclosure) disclosure.click();
      else onSelect?.(currentIdx);
      return;
    }
    const next = event.key === "ArrowDown" ? Math.min(rows.length - 1, currentIdx + 1)
      : event.key === "ArrowUp" ? Math.max(0, currentIdx - 1)
      : event.key === "Home" ? 0 : event.key === "End" ? rows.length - 1 : null;
    if (next !== null) {
      event.preventDefault();
      // Row navigation moves keyboard focus even for an unsaved preview.
      // A command addressed to the region keeps its existing focus there.
      if (row || !onSelect) {
        const target = event.currentTarget.querySelector<HTMLElement>(`tr[data-preview-row="${next}"]`);
        if (target) target.focus();
        else {
          pendingFocus.current = next;
          setVisibleLimit(limitIncluding(visibleLimit, next));
        }
      }
      onSelect?.(next);
    }
  };

  const renderedRows = rows.slice(0, effectiveLimit);
  const remaining = rows.length - effectiveLimit;
  const openIndex = expanded ? renderedRows.indexOf(expanded) : -1;
  const tabIndexRow = selected !== null && renderedRows[selected] ? selected : 0;

  return (
    <div
      ref={containerRef}
      className="research-result-table measurement-preview"
      tabIndex={-1}
      onKeyDown={handleKeyDown}
      role="region"
      aria-label="Result measurements"
    >
      <table role="grid" aria-label="Measurements and object table" aria-rowcount={rows.length + 1 + Number(openIndex >= 0)}>
        <thead>
          <tr role="row">
            {columns.map(({ field, heading, title, unit, numeric }) => (
              <th key={field} role="columnheader" scope="col" data-field={field}
                title={field === "intensity" ? "Expand a row for channel statistics" : title}
                aria-label={field === "intensity" ? heading : title} data-align={numeric ? "numeric" : undefined}>
                {field === "intensity" ? <ChartNoAxesColumn size={14} aria-hidden="true" /> : heading}
                {unit && <> (<span title={unit}>{displayMeasurementUnit(unit)}</span>)</>}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {renderedRows.map((row, index) => {
            const isSelected = selected === index;
            const channels = isRow(row.intensity) && Object.keys(row.intensity).length ? row.intensity : null;
            const object = row.label == null ? `row ${index + 1}` : `object ${row.label}`;
            const open = index === openIndex;
            const position = index + 2 + Number(openIndex >= 0 && index > openIndex);
            return <Fragment key={index}>
              <tr
                data-preview-row={index}
                ref={isSelected ? selectedRowRef : null}
                className={isSelected ? "selected" : ""}
                role="row"
                aria-rowindex={position}
                aria-description={channels
                  ? onSelect ? "Enter shows channel statistics. Space selects the object." : "Enter shows channel statistics."
                  : undefined}
                aria-selected={onSelect ? isSelected : undefined}
                tabIndex={index === tabIndexRow ? 0 : -1}
                onClick={onSelect ? () => onSelect(index) : undefined}
              >
                {columns.map(({ field, numeric, read }) => (
                  <td key={field} role="gridcell" data-field={field} data-align={numeric ? "numeric" : undefined}>
                    {field === "intensity" && channels ? <button type="button" tabIndex={-1}
                      aria-label={`Channel statistics for ${object}`} aria-expanded={open}
                      title={open ? "Collapse channel statistics" : "Show channel statistics"}
                      onClick={event => { event.stopPropagation(); setExpanded(open ? null : row); }}>
                      {open ? <ChevronDown /> : <ChevronRight />}
                    </button> : <MeasurementCell field={field} value={read(row)} row={row} />}
                  </td>
                ))}
              </tr>
              {open && channels && <tr ref={expandedRef} role="row" aria-rowindex={position + 1}>
                <td role="gridcell" colSpan={columns.length} className="measurement-channel-panel">
                  <ChannelStatistics channels={channels} object={object} row={row} />
                </td>
              </tr>}
            </Fragment>;
          })}
        </tbody>
      </table>
      {remaining > 0 && (
        <div className="research-result-table-more">
          <button
            type="button"
            onClick={() => { pendingFocus.current = effectiveLimit; setVisibleLimit(rows.length); }}
          >
            Show {remaining.toLocaleString()} more {remaining === 1 ? "row" : "rows"}
          </button>
        </div>
      )}
    </div>
  );
});
