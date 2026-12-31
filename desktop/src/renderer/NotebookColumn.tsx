import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ResearchDesktopApi, ResearchResult } from "../shared/research-contracts";
import type { PopulationResponse } from "./ResearchPopulationExplorer";
import { domainFraction } from "./population-chart-view";
import {
  agreesWithPage, linkNotebookColumn, MAX_CSV_BYTES, NotebookInputError, notebookTemplate, readNotebookTarget,
  supportsNotebook, type NotebookColumn,
} from "./notebook-column";
import "./NotebookColumn.css";

function download(csv: ArrayBuffer | string, name: string) {
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

function colour(fraction: number) {
  return `rgb(${Math.round(81 + 170 * fraction)}, ${Math.round(121 + 102 * fraction)}, ${Math.round(186 - 83 * fraction)})`;
}

export function NotebookValue({ column, label }: { column: NotebookColumn; label: number }) {
  const { text, value } = column.readings.get(label)!;
  return <span className="notebook-value">
    <span aria-hidden="true" style={{ backgroundColor: value === null ? "transparent" : colour(domainFraction(value, column.range)) }} />
    {value === null ? "Missing" : text}
  </span>;
}

type Locate = (row: Record<string, unknown>) => void;

function NotebookMap({ column, selected, disabled, onLocate }: {
  column: NotebookColumn; selected: number | null; disabled: boolean; onLocate: Locate;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const [low, high] = column.range;
  const [height, width] = column.target.shape;
  const scale = 320 / Math.max(width, height);
  const inspect = hover ?? selected;
  const gradient = low === high ? colour(0.5) : `linear-gradient(to right, ${colour(0)}, ${colour(1)})`;
  // A pointer readout should not rebuild up to 2,000 SVG points.
  const plot = useMemo(() => {
    const objects = Array.from(column.target.objects.values());
    const radius = objects.length > 500 ? 2.7 : 4;
    return <svg role="group" aria-label="Notebook values at object centroids"
      viewBox={`-8 -8 ${width * scale + 16} ${height * scale + 16}`}>
      {objects.map(({ label, centroid_index }, index) => {
        const { value, text } = column.readings.get(label)!;
        const locate = () => { if (!disabled) onLocate({ label, centroid_index, index_axes: "YX" }); };
        return <circle key={label} role="button" aria-pressed={label === selected} aria-disabled={disabled}
          aria-label={`Locate object #${label}, ${column.name} ${value === null ? "missing" : text}`}
          tabIndex={!disabled && label === (selected ?? objects[0].label) ? 0 : -1}
          cx={(centroid_index[1] + 0.5) * scale} cy={(centroid_index[0] + 0.5) * scale} r={radius}
          fill={value === null ? "none" : colour(domainFraction(value, column.range))}
          stroke={value === null ? "white" : "none"}
          onClick={locate} onPointerEnter={() => setHover(label)} onPointerLeave={() => setHover(null)}
          onFocus={() => setHover(label)} onBlur={() => setHover(null)}
          onKeyDown={event => {
            if (disabled || event.altKey || event.ctrlKey || event.metaKey) return;
            if ([" ", "Enter"].includes(event.key)) {
              event.preventDefault(); event.stopPropagation(); locate();
            } else if (["ArrowRight", "ArrowLeft", "ArrowUp", "ArrowDown"].includes(event.key)) {
              event.preventDefault(); event.stopPropagation();
              const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : -1;
              const next = (index + objects.length + step) % objects.length;
              event.currentTarget.ownerSVGElement?.querySelectorAll("circle")[next]?.focus();
            }
          }} />;
      })}
    </svg>;
  }, [column, disabled, height, onLocate, scale, selected, width]);
  return <div className="notebook-map">
    {plot}
    <div>
      <strong>{column.name}</strong>
      <div className="notebook-scale">
        <span>{low}</span><span aria-hidden="true" style={{ background: gradient }} />
        <span>{low === high ? "Constant" : high}</span>
      </div>
      <p className="population-note">{low !== high && "Linear scale. "}Hollow points are missing.</p>
      <p className="population-note">All object centroids on the result grid. Select a point to locate it on the image.</p>
      {inspect !== null && <p>#{inspect} <NotebookValue column={column} label={inspect} /></p>}
    </div>
  </div>;
}

// Scope is owned by the exact-result keyed explorer. Hide an old link before
// paint on API changes or a mismatched page, and invalidate pending file reads.
export function useNotebookColumn(api: ResearchDesktopApi, result: ResearchResult, data: PopulationResponse | null,
  ready: boolean, failed: boolean, onLocate: Locate) {
  const [linked, setLinked] = useState<{ api: ResearchDesktopApi; column: NotebookColumn } | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const generation = useRef(0);
  const mismatch = Boolean(linked && data && !agreesWithPage(linked.column.target, data));
  const column = linked?.api === api && !failed && !mismatch && data ? linked.column : null;
  useLayoutEffect(() => {
    generation.current++;
    setPending(false);
    return () => { generation.current++; };
  }, [api, ready, failed]);
  useLayoutEffect(() => {
    if (linked && (failed || mismatch || linked.api !== api)) {
      setLinked(null);
      setError("The current objects could not be verified. Reopen this result and link the CSV again.");
    }
  }, [failed, mismatch, api, linked]);

  if (!data || !supportsNotebook(result)) return { column: null, panel: null };
  async function run(action: "template" | "export" | "import", file?: File) {
    if (!ready || !data || pending || failed) return;
    const token = ++generation.current;
    const current = () => token === generation.current;
    setPending(true); setError("");
    if (action === "import") setLinked(null);
    try {
      if (file && (!file.name.toLowerCase().endsWith(".csv") || file.size > MAX_CSV_BYTES))
        throw new NotebookInputError("Choose a CSV up to 1 MiB.");
      const bytes = file ? await file.arrayBuffer() : column?.bytes;
      if (!current()) return;
      const target = await readNotebookTarget(api, result, current);
      if (!current()) return;
      if (!agreesWithPage(target, data)) throw new Error();
      const suffix = result.revision_hash.slice(0, 12);
      if (action === "template") {
        download(notebookTemplate(target), `loci-objects-${suffix}.csv`);
      } else if (bytes) {
        const checked = await linkNotebookColumn(target, bytes);
        if (!current()) return;
        if (action === "export") {
          if (checked.sha256 !== column?.sha256) throw new Error();
          download(bytes, `loci-column-${suffix}.csv`);
        } else setLinked({ api, column: checked });
      }
    } catch (caught) {
      if (!current()) return;
      setLinked(null);
      // File system and worker errors may contain private names or paths.
      setError(caught instanceof NotebookInputError ? caught.message :
        "Could not verify the CSV, image and current masks. Check the files and reopen the result.");
    } finally { if (current()) setPending(false); }
  }

  const disabled = pending || !ready;
  const count = column ? column.readings.size - column.missing : 0;
  const panel = <details className="notebook-column">
    <summary>Python or R column{column && ` · ${column.name}`}</summary>
    {column ? <>
      <p role="status">{count} {count === 1 ? "value" : "values"} ({column.zeros} {column.zeros === 1 ? "zero" : "zeros"}), {column.missing} missing</p>
      <NotebookMap key={column.sha256} column={column} selected={ready ? data.selected?.row.label ?? null : null}
        disabled={disabled} onLocate={onLocate} />
      <p className="population-note">Linked in this view only. Reopen the CSV on this result to restore the column.</p>
      <details><summary>CSV identity</summary><p>SHA-256 {column.sha256}</p><p>Mask SHA-256 {column.target.binding[4]}</p></details>
    </> : <p className="population-note">The template includes every object in this result. Fill the last column in Python or R and keep the other columns unchanged. Leave missing values blank. Use a UTF-8 CSV up to 1 MiB.</p>}
    <div className="population-actions">
      {column
        ? <button type="button" disabled={disabled} onClick={() => void run("export")}>Download linked CSV</button>
        : <button type="button" disabled={disabled} onClick={() => void run("template")}>Download object template</button>}
      <button type="button" disabled={disabled} onClick={() => input.current?.click()}>{column ? "Replace CSV…" : "Link CSV…"}</button>
      {column && <button type="button" disabled={disabled} onClick={() => setLinked(null)}>Unlink</button>}
      <input hidden type="file" ref={input} accept=".csv,text/csv" disabled={disabled} aria-label="Notebook CSV"
        onChange={event => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (file) void run("import", file);
        }} />
    </div>
    {pending && <p role="status">Checking the image, masks and object labels…</p>}
    {error && <p role="alert">{error}</p>}
  </details>;
  return { column, panel };
}
