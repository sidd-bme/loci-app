import type { ChannelEdit } from "../shared/display-inspector-api";
import { histogramBounds, type HistogramRecord } from "./DisplayHistogram";
import type { ViewerChannel } from "./ImageViewport";
import { Slider } from "./Slider";
import { ValidatedNumberInput } from "./ValidatedNumberInput";

/** Keep the editable number mounted while a histogram loads, changes plane or closes. */
export function DisplayLevels({ channel, rgbMaximum, medical, records, onEdit, restoreToken }: {
  channel: ViewerChannel;
  rgbMaximum: number | null;
  medical: boolean;
  records: HistogramRecord[];
  onEdit: (edit: ChannelEdit) => boolean;
  restoreToken?: number;
}) {
  const rgb = rgbMaximum !== null;
  const name = rgb ? "RGB" : `Channel ${channel.channel + 1}`;
  const low = channel.low ?? 0;
  const high = channel.high ?? rgbMaximum ?? 1;
  const { start, end } = histogramBounds(records, low, high);
  const limits = rgb ? { minimum: 0, maximum: rgbMaximum } : {};
  return <div className="display-levels">
    {(["low", "high"] as const).map(field => {
      const black = field === "low";
      const value = black ? low : high;
      const point = black ? "black point" : "white point";
      const onValue = (next: number) => onEdit({ field, value: next });
      return <div key={field} className="display-level display-point">
        <span>{rgb ? (black ? "Black" : "White") : (black ? "Low" : "High")}</span>
        {(rgb || records.length > 0) && <Slider aria-label={`${rgb ? "RGB tone" : name} ${point}`}
          min={rgb ? 0 : start} max={rgb ? rgbMaximum : end}
          step="any" value={value} onChange={event => onValue(Number(event.target.value))} />}
        <ValidatedNumberInput showLongValue key={field} label={`${name} ${rgb ? point : field}`} value={value}
          restoreToken={restoreToken} {...limits} onValue={onValue}
          rejectionHint={black ? (rgb ? "Black point must be below white point." : "Low must be below high.")
            : (rgb ? "White point must be above black point." : "High must be above low.")} />
      </div>;
    })}
    <div className="display-level">
      <span>Gamma</span>
      <Slider aria-label={`${name} gamma slider`} min={0.1} max={10} step="any" value={channel.gamma}
        onChange={event => onEdit({ field: "gamma", value: Number(event.target.value) })} />
      <ValidatedNumberInput showLongValue label={`${name} gamma`} value={channel.gamma} minimum={0.1} maximum={10}
        restoreToken={restoreToken} onValue={value => onEdit({ field: "gamma", value })} />
    </div>
    {medical && <>
      <div className="display-level">
        <span>Window</span>
        <ValidatedNumberInput showLongValue label={`${name} window`} value={high - low} minimum={Number.MIN_VALUE}
          restoreToken={restoreToken} onValue={value => onEdit({ field: "window", value })} />
      </div>
      <div className="display-level">
        <span>Level</span>
        <ValidatedNumberInput showLongValue label={`${name} level`} value={(high + low) / 2}
          restoreToken={restoreToken} onValue={value => onEdit({ field: "level", value })} />
      </div>
    </>}
  </div>;
}
