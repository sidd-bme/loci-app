import { Fragment, useState, type ReactNode } from "react";
import type { ResearchResult } from "../shared/research-contracts";

const PAGE_SIZE = 50;

export function ResultHistoryPage({ results, selectedId, renderResult }: {
  results: ReadonlyArray<ResearchResult>;
  selectedId?: string | null;
  renderResult: (result: ResearchResult) => ReactNode;
}) {
  return <RecordPage records={results} selectedId={selectedId} label="Result history pages" noun="Results">
    {page => page.map(result => <Fragment key={result.id}>{renderResult(result)}</Fragment>)}
  </RecordPage>;
}

/** Show the selected revision or the most recent page. Keep ordinals global across pages. */
export function RecordPage<T extends { id: string }>({ records, selectedId, label, noun, children }: {
  records: readonly T[];
  selectedId?: string | null;
  label: string;
  noun: string;
  children: (visible: readonly T[], start: number) => ReactNode;
}) {
  const [browsing, setBrowsing] = useState<{ page: number; selectedId: typeof selectedId }>();
  if (browsing && browsing.selectedId !== selectedId) setBrowsing(undefined);
  const lastPage = Math.max(0, Math.ceil(records.length / PAGE_SIZE) - 1);
  const selectedIndex = selectedId ? records.findIndex((result) => result.id === selectedId) : -1;
  const defaultPage = selectedIndex < 0 ? lastPage : Math.floor(selectedIndex / PAGE_SIZE);
  const page = browsing && browsing.selectedId === selectedId ? Math.min(browsing.page, lastPage) : defaultPage;
  const start = page * PAGE_SIZE;
  const end = Math.min(start + PAGE_SIZE, records.length);

  return <>
    {lastPage > 0 && <div className="research-result-pagination" role="group" aria-label={label}>
      <span role="status">{noun} {end === start + 1 ? end : `${start + 1}–${end}`} of {records.length}</span>
      <button type="button" disabled={page === 0} onClick={() => setBrowsing({ page: page - 1, selectedId })}>Previous</button>
      <button type="button" disabled={page === lastPage} onClick={() => setBrowsing({ page: page + 1, selectedId })}>Next</button>
    </div>}
    {children(records.slice(start, end), start)}
  </>;
}
