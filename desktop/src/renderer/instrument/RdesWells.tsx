import { useMemo, useState, type CSSProperties, type KeyboardEvent } from "react";
import type { InstrumentPage, InstrumentView, Reading } from "../../shared/instrument";

function layout(rows: Reading[]) {
  const wells = new Map<string, number[]>();
  let height = 0, width = 0;
  rows.forEach(({ well_id }, i) => {
    const address = well_id!;
    height = Math.max(height, address.charCodeAt(0) - 64);
    width = Math.max(width, Number(address.slice(1)));
    wells.set(address, [...(wells.get(address) ?? []), i]);
  });
  return { wells, height, width };
}

// RDES shows the observed extent. RDML declares the plate dimensions.
export function RdesWells({ page, busy, onRead }: {
  page: InstrumentPage; busy: boolean; onRead(view: InstrumentView): void;
}) {
  const rows = page.readings!, { view } = page;
  const { wells, height: observedRows, width: observedColumns } = useMemo(() => layout(rows), [rows]);
  const width = page.rdes?.rdml?.columns ?? observedColumns, height = page.rdes?.rdml?.rows ?? observedRows;
  const [hover, setHover] = useState<string>();
  const [choice, setChoice] = useState<{ name: string; compare: boolean }>();
  const active = hover ?? page.current.well_id!;
  const indices = wells.get(active)!;
  const metric = view.trace === "melting" ? "Tm" : "Cq";
  const describe = (index: number) => {
    const row = rows[index], r = row.reaction!;
    return "Sample " + row.sample + ", " + r.target + ", " + metric + " " +
      (r.state === "reported" ? r.raw_call : r.state) + (r.excluded ? ", excluded in RDML" : "");
  };
  function select(i: number, compare: boolean) {
    setChoice(undefined);
    if (compare) {
      if (i !== view.reading) onRead({ ...view, compare: view.compare === i ? null : i });
    } else {
      onRead({ ...view, reading: i, compare: i === view.compare ? view.reading : view.compare });
    }
  }
  function step(e: KeyboardEvent<HTMLButtonElement>, r: number, c: number) {
    const dy = Number(e.key === "ArrowDown") - Number(e.key === "ArrowUp");
    const dx = Number(e.key === "ArrowRight") - Number(e.key === "ArrowLeft");
    if (!dx && !dy) return;
    e.preventDefault();
    // Move over empty coordinates without changing the scientist's selection.
    for (let y = r + dy, x = c + dx; y >= 0 && y < height && x >= 0 && x < width; y += dy, x += dx) {
      const button = e.currentTarget.closest('[role="grid"]')?.querySelector<HTMLButtonElement>(`[data-address="${String.fromCharCode(65 + y)}${x + 1}"]`);
      if (button) { button.focus(); break; }
    }
  }
  return <div className="reaction-wells">
    <div role="grid" aria-label="Recorded wells" style={{ "--columns": width } as CSSProperties}
      onMouseLeave={() => setHover(undefined)} onBlur={() => setHover(undefined)}>
      <div role="row"><span role="columnheader" aria-label="Row"/>
        {Array.from({ length: width }, (_, c) => <span role="columnheader" key={c}>{c + 1}</span>)}</div>
      {Array.from({ length: height }, (_, r) => {
        const letter = String.fromCharCode(65 + r);
        return <div role="row" key={letter}>
          <span role="rowheader">{letter}</span>
          {Array.from({ length: width }, (_, c) => {
            const name = letter + (c + 1), list = wells.get(name);
            if (!list) return <span role="gridcell" key={name} aria-label={name + ", no record"}/>;
            const primary = list.includes(view.reading);
            const other = view.compare !== null && list.includes(view.compare);
            const state = list.length > 1 ? "multiple" : rows[list[0]].reaction!.state;
            const excluded = list.some(i => rows[i].reaction!.excluded);
            const summary = list.length > 1 ? list.length + " targets" + (excluded ? ", includes exclusion" : "") : describe(list[0]);
            return <span role="gridcell" key={name} aria-selected={primary || other}>
              <button type="button" disabled={busy} data-address={name} data-state={state} data-excluded={excluded || undefined} tabIndex={primary ? 0 : -1}
                aria-label={name + ", " + summary + (other ? ", comparison" : "")}
                aria-current={primary || undefined} data-compare={other || undefined}
                onFocus={() => setHover(name)} onMouseEnter={() => setHover(name)}
                onKeyDown={e => step(e, r, c)} onClick={e => list.length === 1
                  ? select(list[0], e.shiftKey) : setChoice({ name, compare: e.shiftKey })}>
                {state === "multiple" ? list.length : excluded ? "!" : state === "failed" ? "×"
                  : state === "unavailable" ? "?" : state === "missing" ? "–" : ""}
              </button>
            </span>;
          })}
        </div>;
      })}
    </div>
    <div className="reaction-well-guide">
      {choice ? <>
        <label>{choice.compare ? "Compare " : ""}{choice.name}
          <select aria-label="Target in well" value="" onChange={e => select(Number(e.target.value), choice.compare)}>
            <option disabled value="">Choose target…</option>
            {wells.get(choice.name)!.map(i => <option key={i} value={i}>{describe(i)}</option>)}
          </select>
        </label>
        <button type="button" onClick={() => setChoice(undefined)}>Cancel</button>
      </> : <>
        <strong>{active}</strong>
        <span>{indices.length > 1 ? indices.length + " targets" : describe(indices[0])}</span>
        {rows.some(row => row.reaction!.excluded) && <span>! Excluded in RDML</span>}
        {rows.some(row => row.reaction!.state === "unavailable") && <span>? Unavailable {metric}</span>}
        {rows.some(row => row.reaction!.state === "failed") && <span>× {metric} calculation failed (not failed amplification)</span>}
        {rows.some(row => row.reaction!.state === "missing") && <span>– No reported value</span>}
        <span>Shift-click to compare</span>
      </>}
    </div>
  </div>;
}
