import { useMemo, useState } from "react";
import type { CytAssistRegionEvaluation, CytAssistRegionSpotRow, CytAssistRegionSummary } from "../shared/cytassist-region";

type Row = CytAssistRegionSpotRow;
const pageSize = 5;

function tally(rows: Row[]) {
  let measured = 0, zeros = 0, umi = 0;
  for (const row of rows) {
    if (row.umi === null) continue;
    measured++;
    if (row.umi === 0) zeros++;
    umi += row.umi;
  }
  return { measured, zeros, excluded: rows.length - measured, umi };
}

function describe({ measured, zeros, excluded, umi }: ReturnType<typeof tally>) {
  if (!measured) return excluded ? `${excluded} excluded, no measured spots` : "no positions";
  return `${measured} measured (including ${zeros} at zero), ${excluded} excluded, ${umi} raw UMIs`;
}

export function regionUmi(summary: CytAssistRegionSummary) {
  return summary.selected_in_tissue_count ? summary.total_umi.toLocaleString() : "No measured spots";
}

function coverage(summary: CytAssistRegionSummary) {
  return `${summary.selected_in_tissue_count.toLocaleString()} measured, ${summary.selected_excluded_count.toLocaleString()} excluded`;
}

export function compareMembership(saved: CytAssistRegionEvaluation, current: CytAssistRegionEvaluation) {
  const original = new Map(saved.rows.map((row) => [row.barcode, row]));
  const revised = new Map(current.rows.map((row) => [row.barcode, row]));
  const entered = current.rows.filter((row) => !original.has(row.barcode));
  const left = saved.rows.filter((row) => !revised.has(row.barcode));
  const retained = saved.rows.filter((row) => revised.has(row.barcode));
  // A boundary change can only change membership, never the measurement at a retained position.
  if (!saved.summary || !current.summary || current.id !== saved.id || current.source_id !== saved.source_id ||
      current.source_sha256 !== saved.source_sha256 || current.feature_id !== saved.feature_id ||
      current.coordinate_mapping !== saved.coordinate_mapping || saved.summary.position_count !== current.summary.position_count ||
      retained.some((row) => {
        const match = revised.get(row.barcode)!;
        return row.umi !== match.umi || row.x !== match.x || row.y !== match.y ||
          row.array_col !== match.array_col || row.array_row !== match.array_row ||
          row.fullres_col !== match.fullres_col || row.fullres_row !== match.fullres_row;
      })) return null;
  return { entered, left, retained };
}

type Changes = NonNullable<ReturnType<typeof compareMembership>>;

export type SpotListPosition = { count: string; open: boolean; page: number };
export type SpotListState = [SpotListPosition | null, (next: SpotListPosition) => void];

export function CytAssistCountReview({ result, comparison, changes, barcode, onInspect, disabled, spotList }: {
  spotList: SpotListState;
  result: CytAssistRegionEvaluation;
  comparison?: CytAssistRegionEvaluation;
  changes: Changes | null;
  barcode: string | null;
  onInspect: (row: Row) => void;
  disabled: boolean;
}) {
  const [group, setGroup] = useState<"entered" | "left">(changes?.entered.length ? "entered" : "left");
  const [localPage, setLocalPage] = useState(0);
  const rows = changes ? changes[group] : result.rows;
  const [position, remember] = spotList;
  const count = changes ? undefined : result.count_sha256;
  const match = count && position?.count === count ? position : null;
  const page = count ? match?.page ?? 0 : localPage;
  const setPage = (next: number) => count ? remember({ count, open: true, page: next }) : setLocalPage(next);
  const offset = page * pageSize;
  const saved = result.summary, current = comparison?.summary;
  const stats = useMemo(() => changes ? {
    entered: tally(changes.entered), left: tally(changes.left), retained: tally(changes.retained),
  } : null, [changes]);
  const list = <>
    {rows.slice(offset, offset + pageSize).map((row) => (
      <button key={row.barcode} type="button" className="cytassist-member" disabled={disabled}
        aria-pressed={barcode === row.barcode} aria-label={`Inspect spot ${row.barcode}`}
        data-spot-member={row.barcode} onClick={() => onInspect(row)}>
        <span>{row.barcode}</span>
        <span>{row.umi === null ? "Excluded" : `${row.umi} UMI`}</span>
      </button>
    ))}
    {rows.length > pageSize && <div className="cytassist-row">
      <button type="button" disabled={!page} onClick={() => setPage(page - 1)}>Previous</button>
      <span>{offset + 1}–{Math.min(offset + pageSize, rows.length)} of {rows.length}</span>
      <button type="button" disabled={offset + pageSize >= rows.length} onClick={() => setPage(page + 1)}>Next</button>
    </div>}
  </>;
  if (!changes || !stats || !saved || !current) return rows.length ? <details className="cytassist-members"
    open={count ? !!match?.open : undefined}>
    <summary onClick={event => {
      if (!count) return;
      event.preventDefault();
      remember({ count, open: !match?.open, page });
    }}>Inspect {rows.length.toLocaleString()} {rows.length === 1 ? "position" : "positions"}</summary>{list}
  </details> : null;
  const changed = changes.entered.length + changes.left.length;
  // Empty sums in a count record are exact integers, but they do not measure expression.
  const delta = saved.selected_in_tissue_count && current.selected_in_tissue_count
    ? current.total_umi - saved.total_umi : null;
  const change = delta === null ? "Unavailable" : (delta > 0 ? "+" : "") + delta.toLocaleString();
  const summary = [
    `${result.symbol || result.feature_id}, raw UMIs. Saved ${regionUmi(saved)} (${coverage(saved)}). Current ${regionUmi(current)} (${coverage(current)}).`,
    delta === null ? "Change unavailable. Both regions need measured spots." : `Change ${change} raw UMIs.`,
    `Entered — ${describe(stats.entered)}.`,
    `Left — ${describe(stats.left)}.`,
    `Retained — ${describe(stats.retained)}.`,
    "Same section and feature. Spot centres on the boundary count. Off-tissue positions have no filtered measurement.",
    changed ? "Only spot membership changed." : "Spot membership is unchanged.",
  ].join("\n");
  const selected = stats[group];
  return <div className="cytassist-members" data-cytassist-entry-count={changes.entered.length}
    data-cytassist-exit-count={changes.left.length} data-cytassist-comparison-umi={current.total_umi}>
    <strong>Raw UMIs for {result.symbol || result.feature_id}</strong>
    <dl className="cytassist-totals" aria-label="Raw UMI comparison" aria-live="polite">
      <div><dt>Saved</dt> <dd>{regionUmi(saved)} <small>{coverage(saved)}</small></dd></div>
      <div><dt>Current</dt> <dd>{regionUmi(current)} <small>{coverage(current)}</small></dd></div>
      <div><dt>Change</dt> <dd>{change}</dd></div>
    </dl>
    <p className="cytassist-hint">Saved regions use dashed lines, current regions use solid lines.</p>
    {!changed && <p role="status">No positions entered or left.</p>}
    <div className="cytassist-groups">
      {(["entered", "left"] as const).map((key) => <button key={key} type="button"
        aria-pressed={group === key} disabled={!changes[key].length} onClick={() => { setGroup(key); setPage(0); }}>
        <span>{key === "entered" ? "Entered" : "Left"} {changes[key].length}</span>{" "}
        {stats[key].measured > 0 && <span>{stats[key].umi === 0 ? "" : key === "entered" ? "+" : "−"}{stats[key].umi.toLocaleString()} UMIs</span>}
        {stats[key].excluded > 0 && !stats[key].measured && <span>Excluded only</span>}
      </button>)}
    </div>
    {changed > 0 && <>
      <p className="cytassist-hint">{selected.measured} measured ({selected.zeros} at zero), {selected.excluded} excluded</p>
      {list}
    </>}
    <details>
      <summary>Comparison summary</summary>
      <p className="cytassist-copy-summary">{summary}</p>
    </details>
  </div>;
}
