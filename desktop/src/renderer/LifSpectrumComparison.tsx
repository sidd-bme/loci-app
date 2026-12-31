import { useMemo, useRef, useState } from "react";
import type { LifEmissionScan, LifRegion, LifValues } from "../shared/lif-emission";
import {
  comparisonTable, format, intersect, interval, maxTableBytes, pixels, regionIssue,
  restoreComparison, roles, signal, type Plot, type ReadRegion, type Regions, type Role,
} from "./lif-comparison";

export type RunMeasurement = (task: (read: ReadRegion, current: () => boolean) => Promise<void>) => void;
export type Trace = ReturnType<typeof signal> & { role: Role };

export function useComparison(scan: LifEmissionScan, run: RunMeasurement | undefined, select: (index: number) => void) {
  const [active, setActive] = useState<Role | null>(null);
  const [regions, setRegions] = useState<Regions>({});
  const [plot, setPlot] = useState<Plot>("raw");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const { A, B, Background } = regions;
  const traces = useMemo(() => {
    const result: Trace[] = [];
    if (A) result.push({ role: "A", ...signal(A, Background) });
    if (B) result.push({ role: "B", ...signal(B, Background) });
    return result;
  }, [A, B, Background]);

  function choose(role: Role | null) {
    setActive(role);
    setError("");
    setNotice("");
  }
  function start() {
    if (!A && !B && !Background && (scan.roi[2] !== scan.width || scan.roi[3] !== scan.height)) {
      // The ordinary measurement has already been verified. Keep its original view intact.
      setRegions({ A: { ...scan, bands: scan.bands.map(({ preview: _, ...band }) => band) } });
      choose("B");
    } else choose(A && !B ? "B" : "A");
  }
  function measure(roi: LifRegion) {
    if (!active || !run) return;
    const problem = regionIssue({ A: A?.roi, B: B?.roi, Background: Background?.roi, [active]: roi });
    setNotice("");
    setError(problem ?? "");
    if (problem) return;
    run(async read => {
      const value = await read(roi);
      setRegions({ ...regions, [active]: value });
      if (active === "Background" && !Background) setPlot("net");
      if (active === "A" && !B) choose("B");
    });
  }
  function removeBackground() {
    setRegions({ A, B });
    setPlot("raw");
    choose("A");
  }
  function changePlot(next: Plot) {
    setPlot(next);
    setNotice("");
  }
  function save(selected: number, copy: boolean) {
    setError("");
    setNotice("");
    run?.(async (read, current) => {
      try {
        const text = await comparisonTable(regions, selected, plot);
        // Never hand off a stale displayed result. Replay against the same open preview first.
        await restoreComparison(text, scan, read);
        if (!current()) return;
        if (copy) {
          await navigator.clipboard.writeText(text);
          setNotice("Comparison copied as TSV.");
        } else {
          const url = URL.createObjectURL(new Blob([text], { type: "text/tab-separated-values;charset=utf-8" }));
          const link = document.createElement("a");
          link.href = url;
          link.download = `Loci-emission-${scan.source_sha256.slice(0, 12)}.tsv`;
          try { link.click(); } finally { setTimeout(() => URL.revokeObjectURL(url), 0); }
          setNotice("TSV download requested.");
        }
      } catch {
        setError(copy ? "Couldn’t verify or copy the comparison. Check the scan and clipboard access."
          : "Couldn’t verify or download the comparison. Check the scan and try again.");
      }
    });
  }
  function restore(file: File) {
    setNotice("");
    setError("");
    run?.(async (read, current) => {
      try {
        if (file.size > maxTableBytes) throw new Error();
        const result = await restoreComparison(await file.text(), scan, read);
        if (!current()) return;
        setRegions(result.regions);
        setPlot(result.plot);
        choose("A");
        select(result.selected);
        setNotice("Comparison reopened and verified.");
      } catch {
        setError("Couldn’t match the table. Open an unchanged Loci comparison TSV from this scan.");
      }
    });
  }
  return { active, regions, plot, traces, error, notice, choose, start, measure, removeBackground, changePlot, save, restore };
}

type Comparison = ReturnType<typeof useComparison>;

export function RegionTools({ comparison: c, busy }: { comparison: Comparison; busy: boolean }) {
  const { A, B, Background } = c.regions;
  const active = c.active!;
  const area = c.regions[active];
  return <div className="lif-region-tools">
    <div className="lif-options" role="group" aria-label="Region to measure">
      {roles.map(role => <button type="button" key={role} disabled={busy} aria-pressed={active === role}
        onClick={() => c.choose(role)}>
        <span className="lif-key" data-role={role} aria-hidden="true" />
        {role === "Background" ? role : `Region ${role}`}
      </button>)}
    </div>
    <div className="lif-spectrum-row">
      <span>{area ? `${active} at (${area.roi[0]}, ${area.roi[1]}) · ${area.roi[2]} × ${area.roi[3]} px`
        : active === "Background" ? "Choose a clear area outside A and B." : `Draw region ${active} or enter coordinates.`}</span>
      {Background && <button type="button" className="lif-inline" disabled={busy}
        onClick={c.removeBackground}>Remove background</button>}
    </div>
    {A && B && intersect(A.roi, B.roi) && <span className="lif-caution">Regions A and B share pixels.</span>}
    {c.error && <p role="alert">{c.error}</p>}
  </div>;
}

function Strongest({ trace, plot, scan, index, select }: {
  trace: Trace; plot: Plot; scan: LifValues; index: number; select: (i: number) => void;
}) {
  const best = plot === "net" ? trace.netBest! : trace.rawBest;
  if (!best.length) return <span>{plot === "net" ? "None above background" : "All zero"}</span>;
  const ties = best.length > 1;
  const next = best[(best.indexOf(index) + 1) % best.length];
  const label = interval(scan.bands[next]);
  return <button type="button" className="lif-inline" onClick={() => select(next)}
    aria-label={`${trace.role} strongest measured band${ties ? `, ${best.length} tied, show next` : ""}, ${label}`}>
    {ties ? `${best.length} tied · Next` : label}
  </button>;
}

export function ComparisonReadout({ comparison: c, scan, index, select }: {
  comparison: Comparison; scan: LifValues; index: number; select: (i: number) => void;
}) {
  const bg = c.regions.Background;
  const best = c.traces.map(t => c.plot === "raw" ? t.rawBest : t.netBest!);
  const atEdge = best.some(indices => indices.includes(0) || indices.includes(scan.bands.length - 1));
  const [a, b] = best.map(indices => indices.length === 1 ? scan.bands[indices[0]] : null);
  const overlap = a && b && a !== b && a.start_nm < b.end_nm && b.start_nm < a.end_nm;
  const clipped = roles.flatMap(role => {
    const area = c.regions[role];
    if (!area) return [];
    const count = area.bands.filter(b => b.at_ceiling).length;
    if (!count) return [];
    const here = area.bands[index].at_ceiling;
    return [`${role} in ${count} band${count === 1 ? "" : "s"}${here ? ` (${here} px here)` : ""}`];
  });
  return <div className="lif-spectrum-readout">
    <div className="lif-spectrum-row">
      <strong>{interval(scan.bands[index])}</strong>
      {bg ? <div className="lif-options" role="group" aria-label="Plotted means">
        <button type="button" aria-pressed={c.plot === "raw"} onClick={() => c.changePlot("raw")}>Raw</button>
        <button type="button" aria-pressed={c.plot === "net"} onClick={() => c.changePlot("net")}>Minus background</button>
      </div> : <span>Raw means</span>}
    </div>
    <table className="lif-means" aria-label="Means at the selected band">
      <thead><tr><th>Region</th><th>Raw</th>{bg && <th>Net</th>}<th>Strongest {c.plot} band</th></tr></thead>
      <tbody>
        {(["A", "B"] as const).map(role => {
          const trace = c.traces.find(t => t.role === role);
          return <tr key={role}>
            <th scope="row"><span className="lif-key" data-role={role} />{role}</th>
            {trace ? <>
              <td>{format(trace.raw[index])}</td>
              {bg && <td>{format(trace.net![index])}</td>}
              <td><Strongest trace={trace} plot={c.plot} scan={scan} index={index} select={select} /></td>
            </> : <td colSpan={bg ? 3 : 2}>Not measured</td>}
          </tr>;
        })}
      </tbody>
    </table>
    {bg && <span>Net = raw mean − background mean ({format(bg.bands[index].sum / pixels(bg))} here).</span>}
    {overlap && <span>The two strongest intervals overlap.</span>}
    {atEdge && <span>A maximum falls at the edge of the scan.</span>}
    {clipped.length > 0 && <p className="lif-caution">Digital ceiling reached by {clipped.join(", ")}. Clipping may change the ranking.</p>}
  </div>;
}

export function ComparisonFiles({ comparison: c, selected, busy }: {
  comparison: Comparison; selected: number; busy: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  const ready = !!c.regions.A && !!c.regions.B;
  return <>
    <div className="lif-spectrum-actions lif-files">
      <button type="button" disabled={busy || !ready} onClick={() => c.save(selected, true)}>Copy table</button>
      <button type="button" disabled={busy || !ready} onClick={() => c.save(selected, false)}>Download TSV</button>
      <button type="button" disabled={busy} onClick={() => input.current?.click()}>Open TSV…</button>
      <input hidden type="file" accept=".tsv" aria-label="Open comparison TSV" ref={input} disabled={busy}
        onChange={event => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (file) c.restore(file);
        }} />
    </div>
    {c.notice ? <p role="status">{c.notice}</p> : <p>{ready
      ? "Reopen the TSV with this scan to verify both regions."
      : "Measure A and B to export. Background is optional."}</p>}
  </>;
}
