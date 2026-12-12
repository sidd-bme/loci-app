import { useMemo, useState, type ReactNode } from "react";
import type { ResearchResult, ResearchSnapshot } from "../shared/research-contracts";

export const resultKey = (result: Pick<ResearchResult, "id" | "revision_hash">) =>
  JSON.stringify([result.id, result.revision_hash]);

type Choice = { result: ResearchResult; position: number; caption: string; ordinal: number };

export function useResultChoices({ sources, results }: ResearchSnapshot) {
  const sourceById = useMemo(() => new Map(sources.map((source) => [source.id, source])), [sources]);
  return useMemo(() => {
    const describe = (row: ResearchResult) =>
      `${sourceById.get(row.source_id)?.name ?? "Unavailable source"}, ${row.method_label ?? row.kind}`;
    const byKey = new Map<string, Choice>();
    const counts = new Map<string, number>();
    // Ordinals follow the entire snapshot, including results on other pages and
    // distinct sources with the same filename. Only repeated captions get a suffix.
    results.forEach((result, position) => {
      const caption = describe(result);
      const ordinal = (counts.get(caption) ?? 0) + 1;
      counts.set(caption, ordinal);
      byKey.set(resultKey(result), { result, position, caption, ordinal });
    });
    const resultLabel = (result: ResearchResult) => {
      const choice = byKey.get(resultKey(result));
      if (!choice) return describe(result);
      return counts.get(choice.caption)! > 1 ? `${choice.caption}, result ${choice.ordinal}` : choice.caption;
    };
    return { results, sourceById, byKey, resultLabel };
  }, [results, sourceById]);
}

export type ResultChoices = ReturnType<typeof useResultChoices>;

const PAGE_SIZE = 50;

// Match ResultHistoryPage's controls and newest-page default, but anchor by
// exact revision and keep the pager outside the scrollable checkbox list.
export function ResultChoicePage({ choices, anchor, label, className, renderResult }: {
  choices: ResultChoices;
  anchor?: ResearchResult | null;
  label: string;
  className: string;
  renderResult: (result: ResearchResult, key: string, caption: string) => ReactNode;
}) {
  const { results, byKey, resultLabel } = choices;
  const [browsing, setBrowsing] = useState<number>();
  const lastPage = Math.max(0, Math.ceil(results.length / PAGE_SIZE) - 1);
  const position = anchor && byKey.get(resultKey(anchor))?.position;
  const page = Math.min(browsing ?? (position == null ? lastPage : Math.floor(position / PAGE_SIZE)), lastPage);
  const start = page * PAGE_SIZE;
  const end = Math.min(start + PAGE_SIZE, results.length);
  return <>
    {lastPage > 0 && <div className="research-result-pagination" role="group" aria-label={label}>
      <span role="status">Results {start + 1}–{end} of {results.length}</span>
      <button type="button" disabled={page === 0} onClick={() => setBrowsing(page - 1)}>Previous</button>
      <button type="button" disabled={page === lastPage} onClick={() => setBrowsing(page + 1)}>Next</button>
    </div>}
    <div key={page} className={className}>
      {results.slice(start, end).map((result) => renderResult(result, resultKey(result), resultLabel(result)))}
    </div>
  </>;
}
