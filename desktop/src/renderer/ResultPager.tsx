import { ChevronLeft, ChevronRight } from "lucide-react";

export function ResultPager({ page, total, size, label, onChange }: { page: number; total: number; size: number; label: string; onChange: (n: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / size));
  if (pages === 1) return null;
  return <nav className="result-pages" aria-label={label}>
    <button type="button" title="Previous page" aria-label="Previous" disabled={page === 0} onClick={() => onChange(page - 1)}>
      <ChevronLeft aria-hidden size={15} />
    </button>
    <form onSubmit={event => {
      event.preventDefault();
      const next = Number(new FormData(event.currentTarget).get("page"));
      if (Number.isSafeInteger(next) && next >= 1 && next <= pages) onChange(next - 1);
    }}><label>Page <input key={page} type="number" name="page" min={1} max={pages} required defaultValue={page + 1}
      aria-label={label + " page"} /> of {pages}</label> <button type="submit">Go</button></form>
    <button type="button" title="Next page" aria-label="Next" disabled={page + 1 >= pages} onClick={() => onChange(page + 1)}>
      <ChevronRight aria-hidden size={15} />
    </button>
  </nav>;
}
