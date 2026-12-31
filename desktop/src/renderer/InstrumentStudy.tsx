import { useEffect, useState } from "react";
import { ChartSpline, ChevronRight, Grid3X3, Table2 } from "lucide-react";
import type { ResearchDesktopApi, ResearchSnapshot } from "../shared/research-contracts";
import type { SavedRun } from "../shared/instrument";
import { runNames } from "./instrument/run-title";
import { differenceLabel, selectedWells, signalLabel } from "../shared/instrument";

export function isInstrumentDrop(files: File[]) {
  return files.length > 0 && files.every(file => /\.(?:tsv|csv|txt)$/i.test(file.name));
}

/** A local inventory does not open, parse or grant access to the linked exports. */
export function InstrumentStudy({ api, project, disabled, onError }: {
  api: ResearchDesktopApi; project: ResearchSnapshot["project"]; disabled: boolean; onError(error: unknown): void;
}) {
  const [items, setItems] = useState<{ project: string; runs: SavedRun[] } | null>(null);
  const id = project.project_id;
  const count = project.counts?.instrument_runs ?? 0;
  useEffect(() => {
    let current = true;
    if (!id || !api.instrumentRuns) return;
    const refresh = () => void api.instrumentRuns!(id).then(runs => {
      if (current) setItems({ project: id, runs });
    }).catch(() => { if (current) setItems(null); });
    refresh();
    const stop = api.onInstrumentStudyChanged?.(study => { if (study === id) refresh(); });
    return () => { current = false; stop?.(); };
  }, [id, count, api]);
  const runs = items?.project === id ? items?.runs ?? [] : [];
  const runTitle = runNames(runs);
  return <div className="run-home">
    <h2>{count === 1 ? "Instrument run" : "Instrument runs"}</h2>
    <div className="run-home-list">
      {runs.map(run => {
        const { sha256, revision, count: readings, members, view, linked } = run;
        const Icon = members.plate ? Grid3X3 : members.spectra || view.trace ? ChartSpline : Table2;
        const name = runTitle(run);
        const groups = Object.keys(view.groups ?? {}).length;
        const signal = view.signal && run.signals?.[view.signal - 1];
        const badge = view.trace ? (members.rdml ? "RDML " : "RDES ") + view.trace : members.plate ? "Plate" : members.spectra ? (members.summary ? "Spectra and summary" : "Spectra") : "Summary";
        return <button key={sha256} type="button" disabled={disabled}
          onClick={() => void api.openData!({ sha256, revision }).catch(onError)}
          title={name.length > 36 ? name : undefined} aria-label={runs.length === 1 ? "Open Data Analysis" : "Open " + name}>
          <Icon aria-hidden/><span><strong>{name}</strong>
            <small>{badge}, {readings} {view.trace ? (readings === 1 ? "reaction" : "reactions") : members.plate ? "wells" : readings === 1 ? "reading" : "readings"}
              {signal ? ", " + signalLabel(signal) : ""}
              {view.interval && `, rounds ${view.interval[0] + 1}–${view.interval[1] + 1}`}
              {view.reference_group ? ", " + differenceLabel(view.reference_group)
                : groups > 0 && (groups === 1 ? ", 1 group" : ", 2 groups")}</small></span>
          <span>{linked ? members.plate ? selectedWells(readings, view) : (view.trace ? "Reaction" : "Reading") +
            (view.compare === null ? " " + (view.reading + 1) : "s " + (view.reading + 1) + " and " + (view.compare + 1)) : "Relink"}</span>
          <ChevronRight aria-hidden/>
        </button>;
      })}
    </div>
    {!runs.length && <button disabled={disabled} onClick={() => void api.openData!().catch(onError)}>Open Data Analysis</button>}
  </div>;
}
