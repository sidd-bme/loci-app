import { Fragment, useState, type ReactNode } from "react";
import type { ResearchResult } from "../shared/research-contracts";

const PAGE_SIZE = 50;

export function ResultHistoryPage({ results, selectedId, renderResult }: {
  results: ReadonlyArray<ResearchResult>;
  selectedId?: string | null;
  renderResult: (result: ResearchResult) => ReactNode;
}) {
  const [browsing, setBrowsing] = useState<{ page: number; selectedId: typeof selectedId }>();
  if (browsing && browsing.selectedId !== selectedId) setBrowsing(undefined);
  const lastPage = Math.max(0, Math.ceil(results.length / PAGE_SIZE) - 1);
  const selectedIndex = selectedId ? results.findIndex((result) => result.id === selectedId) : -1;
  const defaultPage = selectedIndex < 0 ? lastPage : Math.floor(selectedIndex / PAGE_SIZE);
  const page = browsing && browsing.selectedId === selectedId ? Math.min(browsing.page, lastPage) : defaultPage;
  const start = page * PAGE_SIZE;
  const end = Math.min(start + PAGE_SIZE, results.length);

  return <>
    {lastPage > 0 && <div className="research-result-pagination" role="group" aria-label="Result history pages">
      <span role="status">Results {start + 1}–{end} of {results.length}</span>
      <button type="button" disabled={page === 0} onClick={() => setBrowsing({ page: page - 1, selectedId })}>Previous</button>
      <button type="button" disabled={page === lastPage} onClick={() => setBrowsing({ page: page + 1, selectedId })}>Next</button>
    </div>}
    {results.slice(start, end).map((result) => <Fragment key={result.id}>{renderResult(result)}</Fragment>)}
  </>;
}
