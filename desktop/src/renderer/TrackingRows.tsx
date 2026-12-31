import { useState, type ReactNode } from "react";
import { ResultPager } from "./ResultPager";

const PAGE_ROWS = 100;

/** The full graph stays immutable. Only the visible page becomes DOM rows or options. */
export function TrackingRows<T>({ label, items, children }: {
  label: string;
  items: readonly T[];
  children: (rows: readonly T[]) => ReactNode;
}) {
  const [page, setPage] = useState(0);
  const visible = Math.max(0, Math.min(page, Math.ceil(items.length / PAGE_ROWS) - 1));
  const start = visible * PAGE_ROWS;

  return <>
    <div key={visible} className="research-result-table" role="region" aria-label={label} tabIndex={0}>
      {children(items.slice(start, start + PAGE_ROWS))}
    </div>
    <ResultPager label={label} total={items.length} page={visible} size={PAGE_ROWS} onChange={setPage} />
  </>;
}

export function AssociationPicker<T>({ name, label, placeholder, items, value, onChange, option }: {
  name: string;
  label: string;
  placeholder: string;
  items: readonly T[];
  value: string;
  onChange: (id: string) => void;
  option: (item: T, index: number) => ReactNode;
}) {
  const [page, setPage] = useState(0);
  const start = page * PAGE_ROWS;
  return <>
    <label>
      {label}
      <select aria-label={name} value={value} onChange={event => onChange(event.target.value)}>
        <option value="">{placeholder}</option>
        {items.slice(start, start + PAGE_ROWS).map((item, index) => option(item, index + start))}
      </select>
    </label>
    <ResultPager label={name + " options"} total={items.length} page={page} size={PAGE_ROWS} onChange={next => {
      if (next !== page) { onChange(""); setPage(next); }
    }} />
  </>;
}
