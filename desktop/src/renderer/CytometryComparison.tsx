import { Fragment, useEffect, useMemo, useState } from "react";
import type { CytometryDocument, CytometryPair } from "../shared/cytometry";
import { sampleLabel } from "./CytometryPanels";
import { at, axisName, compact, CytometryPlot, fraction, PlotGates, Ticks } from "./CytometryPlot";

// The worker bins each sample over its own transformed domain. Use the native
// edges for drawing and inspection. Each bar's area is its population percentage.
function histograms(samples: CytometryDocument[]) {
  const rows = samples.map(sample => {
    const { ranges, bins, count, counts } = sample.plot;
    const [low, high] = ranges[0];
    const width = (high - low) / bins;
    const edges = Array.from({ length: bins + 1 }, (_, i) => i === bins ? high : low + i * width);
    const density = count ? counts.map((n, i) => 100 * n / count / (edges[i + 1] - edges[i])) : [];
    return { sample, label: sampleLabel(sample, samples), width, edges, density };
  });
  const range: CytometryPair = [Math.min(...rows.map(r => r.edges[0])), Math.max(...rows.map(r => r.edges.at(-1)!))];
  const x = (value: number) => 100 * fraction(value, range);
  // Round up to four tick intervals with room for the tallest step below the gate.
  const peak = Math.max(0, ...rows.flatMap(r => r.density));
  const unit = peak ? 4 * 10 ** (Math.floor(Math.log10(peak)) - 1) : 1;
  const top = Math.ceil(peak * 1.05 / unit) * unit;
  if (!Number.isFinite(top) || !Number.isFinite(range[1] - range[0]) ||
      rows.some(({ edges }) => edges.some((v, i) => i > 0 && x(v) <= x(edges[i - 1])))) return null;
  return { range, top, x, rows: rows.map(row => {
    const { edges, density } = row;
    const steps = density.map((d, i) => `V${100 * (1 - d / top)}H${x(edges[i + 1])}`).join("");
    return { ...row, path: `M${x(edges[0])} 100${steps}V100` };
  }) };
}

function binAt(edges: number[], value: number) {
  const last = edges.length - 1;
  if (value < edges[0] || value > edges[last]) return -1;
  return value === edges[last] ? last - 1 : edges.findLastIndex(edge => edge <= value);
}

const events = (n: number) => `${n.toLocaleString()} ${n === 1 ? "event" : "events"}`;

export function CytometryComparison({ samples, active }: { samples: CytometryDocument[]; active: CytometryDocument }) {
  const chart = useMemo(() => histograms(samples), [samples]);
  const [cursor, setCursor] = useState<{ value: number; keyboard: boolean }>();
  useEffect(() => {
    const reset = () => setCursor(undefined);
    window.addEventListener("blur", reset);
    return () => window.removeEventListener("blur", reset);
  }, []);
  if (!chart) return <>
    <p className="cy-notice cy-warning" role="alert">These ranges can’t share a precise scale. Showing the active sample.</p>
    <CytometryPlot data={active} disabled change={() => {}}/>
  </>;
  const { range, top, x, rows } = chart;
  const axis = axisName(active, 0);
  const inspected = rows.map(row => ({ ...row, bin: cursor ? binAt(row.edges, cursor.value) : -1 }));
  return <figure className="cy-figure cy-comparison" aria-label="Paired histograms">
    <div className="cy-chart">
      <div className="cy-y-label">Population % per X unit</div>
      {inspected.map(({ sample, label, width, edges, path, bin }) => {
        const current = sample === active;
        const { count, bins } = sample.plot;
        return <Fragment key={sample.token}>
          <div className="cy-row cy-comparison-heading" data-current={current}>
            <strong title={label}>{label}</strong>
            {current && <span>Active</span>}
            <small>{events(count)}</small>
            <small title={String(width)}>Bin width {compact(width, 9)}</small>
          </div>
          {top ? <Ticks vertical range={[0, top]}/> : <div/>}
          <div className="cy-surface" role="img" tabIndex={0}
            aria-label={current ? "Histogram plot" : `Histogram plot for ${label}`}
            aria-description={`${axis}, ${count} events. ${label}${current ? ", active" : ""}. Population percentage per X unit. Use arrow keys to inspect both samples.`}
            onPointerMove={e => {
              const box = e.currentTarget.getBoundingClientRect();
              if (box.width) setCursor({ value: at((e.clientX - box.left) / box.width, range), keyboard: false });
            }}
            onPointerLeave={() => setCursor(undefined)} onPointerCancel={() => setCursor(undefined)}
            onBlur={() => setCursor(undefined)}
            onKeyDown={e => {
              if (e.key === "Escape") { setCursor(undefined); return; }
              if (!["ArrowRight", "ArrowLeft", "ArrowUp", "ArrowDown", "Home", "End"].includes(e.key)) return;
              e.preventDefault();
              const step = Number(e.key === "ArrowRight") - Number(e.key === "ArrowLeft");
              const i = e.key === "End" ? bins - 1 : e.key === "Home" ? 0 : Math.min(bins - 1, Math.max(0, bin + step));
              setCursor({ value: at(.5, [edges[i], edges[i + 1]]), keyboard: true });
            }}>
            {count > 0 && <svg aria-hidden viewBox="0 0 100 100" preserveAspectRatio="none">
              <path className="cy-histogram" d={path} vectorEffect="non-scaling-stroke"/>
            </svg>}
            <PlotGates request={sample.request} ranges={[range]}/>
            {!count && <span className="cy-empty-plot">No events in this population</span>}
            {bin >= 0 && <div className="cy-bin" style={{ left: x(edges[bin]) + "%",
              width: x(edges[bin + 1]) - x(edges[bin]) + "%" }}/>}
            {cursor && <div className="cy-guide" style={{ left: x(cursor.value) + "%" }}/>}
          </div>
        </Fragment>;
      })}
      <Ticks range={range}/>
      <div className="cy-x-label">{axis}</div>
    </div>
    <figcaption aria-live={cursor?.keyboard ? "polite" : "off"} aria-atomic="true">
      {cursor ? inspected.map(({ sample, label, edges, density, bin }) =>
        <div className="cy-readout" key={sample.token}>
          <span title={label}>{label}</span>{" "}
          {bin < 0 ? <span>Outside sample range</span> : <>
            <span>X [{edges[bin]}, {edges[bin + 1]}{bin === sample.plot.bins - 1 ? "]" : ")"}</span>{" "}
            <strong>{events(sample.plot.counts[bin])}</strong>{" "}
            <span>{sample.plot.count ? `${compact(density[bin])}% per X unit` : "—"}</span>
          </>}
        </div>)
        : <><span>Each bar’s area shows its share of the selected population.</span>
          <span>Point or use arrow keys to inspect both samples.</span></>}
    </figcaption>
  </figure>;
}
