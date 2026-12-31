import { displayMeasurementUnit } from "./measurement-unit";
import { ScientificNumber } from "./ScientificNumber";

export type ChannelBadge = { index: number; name: string };

/** Some importers prefix the fallback name with the same one-based index. */
export function channelTag({ index, name }: ChannelBadge) {
  const number = index + 1;
  const caption = name === `${number}: Channel ${number}` || name === `Channel ${number}` ? "" : name;
  return caption ? `Ch ${number} (${caption})` : `Channel ${number}`;
}
export type RankBy = "saved" | "differing_pixels" | "abs_mean_delta" | "abs_sum_delta" | "abs_area_delta";
type Field = "mean" | "sum" | "area";
type Side = "reference" | "prediction";
export type PairedMeasurements = Record<`${Side | "delta"}_${Field}`, number | null> & {
  intensity_unit: string | null;
  area_unit: string | null;
  reference_area_unit?: string | null;
  prediction_area_unit?: string | null;
  statuses?: Partial<Record<`${Side}_${Field}`, "value" | "null" | "missing">>;
  undefined_reasons?: Partial<Record<Field, string>>;
};
export type Ranking = {
  by: RankBy;
  channel?: ChannelBadge;
  channels?: ChannelBadge[];
  unavailable?: string;
};

const labels = {
  saved: "Saved order",
  differing_pixels: "Differing pixels",
  abs_mean_delta: "|Δ| Raw mean",
  abs_sum_delta: "|Δ| Integrated sum",
  abs_area_delta: "|Δ| Area",
};
export const metricFor = (by: RankBy): Field | null =>
  by === "abs_mean_delta" ? "mean" : by === "abs_sum_delta" ? "sum" : by === "abs_area_delta" ? "area" : null;

export function needsSignal(by: RankBy) {
  return by === "abs_mean_delta" || by === "abs_sum_delta";
}

export function rankParams({ by, channel }: Ranking) {
  if (by === "saved") return {};
  return { rank_by: by, ...(needsSignal(by) && channel && { channel_index: channel.index }) };
}

export function channelOptionsValid(channels: ChannelBadge[], channel?: ChannelBadge | null) {
  const valid = (c: ChannelBadge) => c && Number.isSafeInteger(c.index) && c.index >= 0 && c.index < 256 && typeof c.name === "string";
  return Array.isArray(channels) && channels.every(valid) && new Set(channels.map(c => c.index)).size === channels.length &&
    (!channel || (valid(channel) && channels.some(c => c.index === channel.index && c.name === channel.name)));
}

export function validMeasurements(m: PairedMeasurements | undefined, by: RankBy) {
  const field = metricFor(by);
  if (!field) return true;
  if (!m || typeof m !== "object") return false;
  const a = m[`prediction_${field}`], b = m[`reference_${field}`], delta = m[`delta_${field}`];
  if (![a, b, delta].every(v => v === null || Number.isFinite(v))) return false;
  if (delta === null) return typeof m.undefined_reasons?.[field] === "string";
  return a !== null && b !== null && delta === a - b &&
    (field === "area" ? typeof m.area_unit === "string" && m.area_unit.length > 0 : m.intensity_unit === "source-intensity");
}

export function ChannelChoice({ channels, channel, disabled, label, onChange }: {
  channels: ChannelBadge[]; channel?: ChannelBadge | null; disabled?: boolean;
  label: string; onChange: (channel: ChannelBadge) => void;
}) {
  if (channels.length < 2) return null;
  return <label className="agreement-channel-choice">Raw channel
    <select aria-label={label} disabled={disabled} value={channel?.index ?? ""} onChange={event => {
      const choice = channels.find(c => String(c.index) === event.target.value);
      if (choice) onChange(choice);
    }}>
      <option disabled value="">Choose channel…</option>
      {channels.map(c => <option key={c.index} value={c.index}>{channelTag(c)}</option>)}
    </select>
  </label>;
}

export function RankControls({ ranking, changed, disabled, rows, onChange }: {
  ranking: Ranking; changed: boolean; disabled?: boolean; rows?: boolean; onChange: (choice: Ranking) => void;
}) {
  const { by, channels, channel } = ranking;
  return <>
    <label className="agreement-rank-choice">Rank by
      <select aria-label={rows ? "Rank matched rows by" : "Rank differences by"} disabled={disabled}
        value={by} onChange={e => onChange({ by: e.target.value as RankBy, channel, channels })}>
        {(Object.keys(labels) as RankBy[]).filter(k => k !== "saved" || !changed)
          .map(k => <option key={k} value={k}>{labels[k]}</option>)}
      </select>
    </label>
    {needsSignal(by) && <ChannelChoice channels={channels ?? []} channel={channel} disabled={disabled}
      label={rows ? "Match table channel" : "Difference channel"}
      onChange={choice => onChange({ by, channel: choice, channels })} />}
  </>;
}

export function rankingMessage(ranking: Ranking) {
  if (!needsSignal(ranking.by) || ranking.channel || !ranking.unavailable) return null;
  if (ranking.unavailable === "select-shared-channel") return "Choose a shared raw channel to rank these pairs.";
  if (ranking.unavailable === "missing-raw-measurements") return "Raw measurements are missing. Measure both masks or rank by pixels.";
  return "The masks have no compatible raw channel. Rank by pixels or area.";
}

export function MeasureValue({ data, field, side }: {
  data: PairedMeasurements; field: Field; side: Side | "delta";
}) {
  const value = data[`${side}_${field}`];
  if (value === null) {
    if (side === "delta") return <span title={data.undefined_reasons?.[field]?.replaceAll("-", " ")}>Undefined</span>;
    return <span>{data.statuses?.[`${side}_${field}`] === "null" ? "Null" : "Missing"}</span>;
  }
  const unit = side === "delta" ? data.area_unit : (data[`${side}_area_unit`] ?? data.area_unit);
  return <ScientificNumber value={value} signed={side === "delta"}
    unit={field === "area" && unit ? displayMeasurementUnit(unit) : undefined} />;
}

export function PairedReadout({ ranking, data, prediction, reference }: {
  ranking: Ranking; data: PairedMeasurements; prediction: string; reference: string;
}) {
  const field = metricFor(ranking.by);
  if (!field) return null;
  const channel = needsSignal(ranking.by) && ranking.channel;
  return <div className="agreement-paired-readout" role="group" aria-label="Paired measurements">
    <strong>{field === "area" ? "Area" : field === "sum" ? "Integrated sum" : "Raw mean"}</strong>
    {channel && <span>{channelTag(channel)}, source intensity</span>}
    <dl>
      <div><dt>{prediction}</dt><dd><MeasureValue data={data} field={field} side="prediction" /></dd></div>
      <div><dt>{reference}</dt><dd><MeasureValue data={data} field={field} side="reference" /></dd></div>
      <div><dt>Δ {prediction} − {reference}</dt><dd><MeasureValue data={data} field={field} side="delta" /></dd></div>
    </dl>
    {data.undefined_reasons?.[field] && <span>{data.undefined_reasons[field]?.replaceAll("-", " ")}</span>}
  </div>;
}
