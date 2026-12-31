import { useEffect, useState, type ReactNode } from "react";
import { ScientificNumberRow } from "./ScientificNumber";
import type { ResearchDesktopApi } from "../shared/research-contracts";
import {
  checkedSpatialDensityPage, type SpatialDensityInput, type SpatialDensityPage, type SpatialDensityTable,
  type SpatialDensityTables, type SpatialDensityTarget, type SpatialDensityViewSummary,
} from "../shared/spatial-density-contracts";

type Row<T extends SpatialDensityTable> = SpatialDensityTables[T][number];
export type DensityTableProps = {
  api: ResearchDesktopApi;
  target: SpatialDensityTarget;
  summary: SpatialDensityViewSummary;
  enabled: boolean;
  disabled: boolean;
};

type TableProps<T extends SpatialDensityTable> = DensityTableProps & {
  table: T;
  inputs?: SpatialDensityInput[];
  name: string;
  headings: string[];
  renderRow: (row: Row<T>) => ReactNode[];
  group?: {
    key: (row: Row<T>) => string;
    label: (row: Row<T>) => ReactNode;
  };
};

// Preserve the verified order. Repeat the field identity when a page starts in the middle of its bands.
function pageGroups<T>(rows: T[], key?: (row: T) => string) {
  const groups: { start: number; rows: T[] }[] = [];
  rows.forEach((row, i) => {
    if (i === 0 || (key && key(row) !== key(rows[i - 1]))) groups.push({ start: i, rows: [] });
    groups[groups.length - 1].rows.push(row);
  });
  return groups;
}

export function PagedTable<T extends SpatialDensityTable>({
  api, target, summary, table, name, headings, renderRow, enabled, disabled, inputs, group,
}: TableProps<T>) {
  const [offset, setOffset] = useState(0);
  const [previous, setPrevious] = useState<number[]>([]);
  const [page, setPage] = useState<SpatialDensityPage<T> | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [retry, setRetry] = useState(0);
  const targetKey = JSON.stringify(target), hash = summary.report_hash, total = summary.tables[table].total;
  useEffect(() => {
    if (!enabled || !total) return;
    let current = true;
    setLoading(true);
    setError("");
    setPage(null);
    void api.execute("spatial_density_query", { ...target, table, offset, limit: 50 })
      .then(response => {
        const next = checkedSpatialDensityPage(response, summary, table, offset, 50, inputs);
        if (current) setPage(next);
      })
      .catch(caught => {
        if (current) setError(caught instanceof Error ? caught.message.replace(/^Error invoking remote method '[^']+':\s*/u, "") :
          "Could not read this page. Try again.");
      })
      .finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
    // The target and hash identify the immutable report. Pages keep independent cursors.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, targetKey, hash, table, offset, enabled, retry, inputs, total]);
  if (!total) return null;
  const shown = page?.offset === offset ? page : null;
  const next = shown?.next_offset;
  // A byte-limited reply may paginate even a small table. Keep the range live for assistive technology.
  const paginated = previous.length > 0 || next != null || total > 50;
  return <>
    <div className="density-table" data-table={table} role="region" aria-label={name} aria-busy={loading || !enabled} tabIndex={0}>
      <table>
        <caption>{name}</caption>
        <thead><tr>{headings.map((heading, i) => <th scope="col" key={i}>{heading}</th>)}</tr></thead>
        {shown && pageGroups<Row<T>>(shown.rows, group?.key).map(({ start, rows }) =>
          <tbody key={offset + start}>
            {group && <tr><th scope="rowgroup" colSpan={headings.length}>{group.label(rows[0])}</th></tr>}
            {rows.map((row, index) => <ScientificNumberRow key={index}>{renderRow(row).map((cell, column) =>
              column === 0 ? <th scope="row" key={column}>{cell}</th> : <td key={column}>{cell}</td>)}</ScientificNumberRow>)}
          </tbody>
        )}
      </table>
      {(!enabled || loading) && <p role="status">Reading {name.toLowerCase()}…</p>}
      {error && <p role="alert">{error} <button type="button" disabled={disabled || loading}
        onClick={() => setRetry(n => n + 1)}>Retry {name.toLowerCase()}</button></p>}
    </div>
    <div className={paginated ? "density-pages" : "sr-only"} role="group" aria-label={name + " pages"}>
      {paginated && <button type="button" disabled={disabled || loading || !previous.length} onClick={() => {
          setOffset(previous.at(-1)!);
          setPrevious(old => old.slice(0, -1));
      }}>Previous</button>}
      <span aria-live="polite">{shown ? "Rows " + (shown.offset + 1) + "–" + (shown.offset + shown.returned) + " of " + shown.total : total + " rows"}</span>
      {paginated && <button type="button" disabled={disabled || loading || next == null} onClick={() => {
          if (next != null) { setPrevious(old => [...old, offset]); setOffset(next); }
      }}>Next</button>}
    </div>
  </>;
}
