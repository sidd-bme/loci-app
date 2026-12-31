import { useMemo, useState } from "react";
import type { InstrumentPage } from "../../shared/instrument";
import { coordinateText, differenceText, differenceTsv, direction, visibleDifference } from "./trace-difference";
import "./trace-difference.css";

export function SelectedDifference({ page }: { page: InstrumentPage }) {
  const i = page.view.cursor;
  if (!page.trace_difference || i === null) return null;
  return <p className="selected-difference">
    <span>Difference <bdi>{direction(page)}</bdi></span>
    <bdi>{differenceText(page.trace_difference[i])}</bdi>
  </p>;
}

function CopyRange({ page, busy }: { page: InstrumentPage; busy: boolean }) {
  const [state, setState] = useState<"idle" | "copying" | "copied" | "error">("idle");
  async function copy() {
    setState("copying");
    try {
      await navigator.clipboard.writeText(differenceTsv(page));
      setState("copied");
    } catch {
      setState("error");
    }
  }
  return <>
    <button type="button" className="difference-copy" onClick={copy} disabled={busy || state === "copying"}
      aria-label="Copy differences in range as TSV" title="Copy the range with both readings, gaps and source positions">
      <span aria-live="polite">{state === "copied" ? "Copied" : state === "copying" ? "Copying…" : "Copy TSV"}</span>
    </button>
    {state === "error" && <span role="alert">Couldn’t copy. Save the view and export the ZIP.</span>}
  </>;
}

export function DifferenceRange({ page, busy, onPick }: {
  page: InstrumentPage; busy: boolean; onPick(i: number): void;
}) {
  const { view, trace_difference: pairs } = page;
  const summary = useMemo(() => visibleDifference(pairs!, view.window), [pairs, view.window]);
  const { first, last, paired, missing, absent, minimum, maximum } = summary;
  const bounds = first === last ? coordinateText(page, first)
    : coordinateText(page, first) + " – " + coordinateText(page, last);
  function jump(label: string, i: number) {
    const delta = differenceText(pairs![i]);
    const at = coordinateText(page, i);
    return <button type="button" onClick={() => onPick(i)} disabled={busy}
      aria-label={label + " difference " + delta + " at " + at} title={"Select " + at}>
      {label} <bdi>{delta}</bdi><span>at {at}</span>
    </button>;
  }
  return <section className="difference-range" aria-label="Differences in range">
    <div>
      <h3>{page.rdes ? "Range" : "Reading " + (view.reading + 1) + " grid"}</h3>
      <span>{bounds}</span>
      <span>{paired} paired</span>
      {!!missing && <span>{missing} missing</span>}
      {!!absent && <span>{absent} absent</span>}
      <CopyRange key={[page.sha256, view.trace, view.reading, view.compare, first, last].join("/")} page={page} busy={busy}/>
    </div>
    {minimum === null || maximum === null
      ? <p>No paired values in range. Check the recorded coordinates in Table.</p>
      : <div>
        {minimum === maximum && paired > 1
          ? <p>All paired differences equal {differenceText(pairs![minimum])}</p>
          : minimum === maximum ? jump("Only pair", minimum)
          : <>{jump("Min", minimum)}{jump("Max", maximum)}</>}
      </div>}
  </section>;
}
