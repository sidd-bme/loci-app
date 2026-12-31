import { useEffect, useState } from "react";
import type { ImageWindowPresentation } from "../shared/image-window-api";
import type { ResearchDesktopApi, ResearchSource } from "../shared/research-contracts";
import { checkedHistogram, HistogramPlot, type SourceHistogram } from "./DisplayHistogram";
import { ValidatedNumberInput } from "./ValidatedNumberInput";

type HistogramProps = Pick<ImageWindowPresentation, "selection" | "channels" | "mode" | "projection"> & {
  api: Pick<ResearchDesktopApi, "execute">;
  source: ResearchSource;
  active: boolean;
  label: string;
  rgbMaximum: number | null;
  onRange: (channel: number, low: number, high: number) => void;
};

const formatValue = (value: number) => value.toLocaleString(undefined, { maximumSignificantDigits: 6 });

/** The controller is keyed by the full native target. Keep its choice local to that view. */
export function DetachedHistogram(props: HistogramProps) {
  const { label, source, channels, selection, mode, projection, rgbMaximum } = props;
  const [scalarIndex, setScalarIndex] = useState(() => channels.find(channel => channel.visible)?.channel ?? 0);
  const index = rgbMaximum === null ? scalarIndex : selection.c;
  const name = (c: number) => {
    const recorded = source.metadata.channel_names?.[c];
    return recorded ? `C${c + 1}  ${recorded}` : `Channel ${c + 1}`;
  };
  return <section className="detached-histogram" aria-label={`Histogram & levels for ${label}`}>
    <div className="detached-section-heading">
      <div>
        <h3>Histogram &amp; levels</h3>
        <p>Source plane Z {selection.z + 1}, T {selection.t + 1}{rgbMaximum !== null && `, C ${selection.c + 1}`}</p>
      </div>
      {channels.length > 1 ? <select aria-label={`${label} histogram channel`} value={index}
        onChange={event => setScalarIndex(Number(event.target.value))}>
        {channels.map(channel => <option key={channel.channel} value={channel.channel}>
          {name(channel.channel)}{!channel.visible && " (hidden)"}
        </option>)}
      </select> : <span>{rgbMaximum !== null ? "RGB tone" : name(index)}</span>}
    </div>
    {mode === "volume" ? <p>Only this plane is sampled. Levels apply to the 3D view.</p>
      : projection !== "plane" && <p>Sampled before projection. Levels apply to the projected view.</p>}
    <PlaneLevels key={`${selection.t}:${selection.z}:${selection.c}`} {...props} index={index} />
  </section>;
}

function PlaneLevels({ api, active, label, source, channels, selection, index, rgbMaximum, onRange }: HistogramProps & { index: number }) {
  const [data, setData] = useState<SourceHistogram | "unavailable" | null>(null);
  const { t, z, c } = selection;
  const rgb = rgbMaximum !== null;
  // One bounded sample per current plane covers every scalar channel. Changing
  // exposure, colour, camera, or the inspected channel never re-reads pixels.
  useEffect(() => {
    if (!active || data !== null) return;
    let current = true;
    const read = async () => {
      try {
        const response = await api.execute("viewer_histogram", {
          source_id: source.id, t, z, ...(rgb ? { c } : {}), bins: 256,
        });
        if (!current) return;
        const result = checkedHistogram(response, source, t, z, c);
        const components = rgb ? (source.metadata.sample_semantics === "RGBA" ? 4 : 3) : channels.length;
        if (result.sample_semantics !== (rgb ? source.metadata.sample_semantics : "none") ||
          result.histograms.length !== components || result.histograms.some(record =>
            record.component >= components || record.min < record.bin_range[0] || record.max > record.bin_range[1] ||
            rgb && (record.min < 0 || record.max > rgbMaximum))) {
          throw new Error("Histogram components do not match this image.");
        }
        setData(result);
      } catch {
        if (current) setData("unavailable");
      }
    };
    // Do not queue every intermediate plane while stepping quickly through a stack.
    const timer = window.setTimeout(read, 120);
    return () => { current = false; window.clearTimeout(timer); };
  }, [active, api, data, source.id, source.sha256, source.metadata.sample_semantics, t, z, c, channels.length, rgbMaximum]);

  if (!active) return null;
  if (!data) return <p role="status">Sampling source plane…</p>;
  if (data === "unavailable") return <div className="detached-histogram-error">
    <p role="status">Histogram unavailable for this plane.</p>
    <button onClick={() => setData(null)}>Retry histogram</button>
  </div>;

  // Alpha is neither a colour component nor part of the shared RGB tone curve.
  const records = data.histograms.filter(record => rgb ? record.component < 3 : record.component === index)
    .sort((a, b) => a.component - b.component);
  const channel = channels.find(item => item.channel === index);
  if (!channel) return <p role="alert">No display settings for this image channel.</p>;
  const low = channel.low ?? 0;
  const high = channel.high ?? rgbMaximum ?? 1;
  const min = Math.min(...records.map(record => record.min));
  const max = Math.max(...records.map(record => record.max));
  const update = (black: number, white: number) => {
    if (!(black < white) || !Number.isFinite(white - black) || rgb && (black < 0 || white > rgbMaximum)) return false;
    onRange(index, black, white);
    return true;
  };
  const title = rgb ? `${label} RGB tone` : `${label} channel ${index + 1}`;
  return <>
    <div className="detached-histogram-plot">
      <HistogramPlot records={records} label={title} low={low} high={high} onRange={update}
        colors={rgb ? ["#f47d7d", "#84cf91", "#86b9ec"] : [`color-mix(in srgb, ${channel.color} 72%, white)`]} />
      <div className="detached-point-input is-black" key={`low-${index}`}>
        <ValidatedNumberInput label={`${title} black point value`} value={low}
          minimum={rgb ? 0 : undefined} maximum={rgbMaximum ?? undefined} onValue={value => update(value, high)}
          rejectionHint="Enter a value below the white point." />
      </div>
      <div className="detached-point-input is-white" key={`high-${index}`}>
        <ValidatedNumberInput label={`${title} white point value`} value={high}
          minimum={rgb ? 0 : undefined} maximum={rgbMaximum ?? undefined} onValue={value => update(low, value)}
          rejectionHint="Enter a value above the black point." />
      </div>
    </div>
    <div className="detached-sample-summary">
      <span>Sample range <strong>{formatValue(min)} to {formatValue(max)}</strong></span>
      <button type="button" disabled={records.every(record => record.min === record.max) || low === min && high === max}
        title="Set the display range to the minimum and maximum sampled values."
        onClick={() => update(min, max)}>Fit sample</button>
    </div>
    <p>{rgb ? source.metadata.palette ? "Palette RGB values" : "Stored RGB values" : "Native scalar values"},{" "}
      {data.sample.sample_count_per_component.toLocaleString()} samples{rgb && " per component"} at level {data.sample.level}.</p>
  </>;
}
