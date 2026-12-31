import { useId, useState } from "react";
import { displayMolecularId } from "./molecular-row";
import type { Marker } from "../shared/molecular";

export function MarkerPicker({ features, chosen, onChange, label = "Feature", onSearch }: {
  features: Marker[]; chosen?: Marker; onChange: (id: string) => void; label?: string; onSearch?(active: boolean): void;
}) {
  const [query, changeQuery] = useState<string | null>(null);
  function setQuery(value: string | null) { changeQuery(value); onSearch?.(value !== null); }
  const [highlight, setHighlight] = useState(0);
  const list = useId();
  const term = (query ?? "").trim().toLowerCase();
  const matches = query === null ? [] : features.filter(f =>
    f.id.toLowerCase().includes(term) || f.label.toLowerCase().includes(term));
  const exact = term ? matches.find(f => f.id === query)
    ?? matches.find(f => f.id.toLowerCase() === term)
    ?? matches.find(f => f.label.toLowerCase() === term) : undefined;
  const options = (exact ? [exact, ...matches.filter(f => f !== exact)] : matches).slice(0, 24);
  const choose = (row: Marker) => { onChange(row.id); setQuery(null); };
  return <div className="mol-picker" onBlur={e => {
    if (!e.currentTarget.contains(e.relatedTarget)) setQuery(null);
  }}>
    <label>{label}
      <input role="combobox" placeholder="Name or feature ID" aria-expanded={query !== null}
        autoComplete="off" aria-controls={list} aria-autocomplete="list"
        aria-activedescendant={options[highlight] ? list + highlight : undefined}
        value={query ?? chosen?.label ?? ""} title={chosen?.id}
        onFocus={e => e.currentTarget.select()}
        onClick={e => { if (query === null) { e.currentTarget.select(); setQuery(""); setHighlight(0); } }}
        onChange={e => { setQuery(e.target.value); setHighlight(0); }}
        onKeyDown={e => {
          if (e.key === "Escape" && query !== null) {
            e.preventDefault(); e.stopPropagation(); setQuery(null);
          } else if (e.key === "Enter" && options[highlight]) {
            e.preventDefault(); choose(options[highlight]); e.currentTarget.select();
          } else if (["ArrowDown", "ArrowUp"].includes(e.key)) {
            e.preventDefault();
            const i = query === null ? 0 : Math.max(0, Math.min(options.length - 1, highlight + (e.key === "ArrowDown" ? 1 : -1)));
            setQuery(query ?? ""); setHighlight(i);
            document.getElementById(list + i)?.scrollIntoView({ block: "nearest" });
          }
        }}/>
    </label>
    {query !== null && <div role="listbox" id={list} aria-label="Matching features">
      {options.map((f,i) => <button type="button" role="option" id={list+i} key={f.id}
        aria-selected={i === highlight} onMouseDown={e => e.preventDefault()} tabIndex={-1}
        onClick={() => choose(f)}><strong>{displayMolecularId(f.label)}</strong>{f.id !== f.label && <span>{displayMolecularId(f.id)}</span>}</button>)}
      {!matches.length && <p>No matching feature in this matrix.</p>}
      {matches.length > options.length && <p>Showing 24 of {matches.length.toLocaleString()}. Type to narrow.</p>}
    </div>}
    {chosen && <small title={chosen.id}>{displayMolecularId(chosen.id)}</small>}
  </div>;
}
