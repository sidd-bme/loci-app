import { signalLabel, type InstrumentPage, type InstrumentView, type PlateSignal } from "../../shared/instrument";
import { cellText } from "./plate";

type Props = {
  signals: PlateSignal[];
  page: InstrumentPage;
  busy: boolean;
  onRead(view: InstrumentView): void;
};

export function SignalMenu({ signals, page: { view }, busy, onRead }: Props) {
  const block = signals[view.signal! - 1];
  const gaps = [block.overflow && block.overflow + (block.overflow === 1 ? " overflow" : " overflows"), block.missing && block.missing + " missing"].filter(Boolean);
  return <div className="plate-signal">
    <select aria-label="Plate signal" disabled={busy} value={view.signal}
      title={`Signal ${view.signal} of ${signals.length}. ${signalLabel(block.settings)}`}
      onChange={e => onRead({ ...view, signal: Number(e.target.value) })}>
      {signals.map(({ settings }, i) => <option value={i + 1} key={i}>
        {i + 1}. {signalLabel(settings)}
      </option>)}
    </select>
    {!!gaps.length && <span className="plate-notice" role="status">{gaps.join(", ")}</span>}
  </div>;
}

/** A well keeps its address across settings. Each row opens its own map and scale. */
export function SignalReadings({ signals, page: { current, comparison, view }, busy, onRead }: Props) {
  const optics = new Set(signals.flatMap(({ settings: s }) => "gain" in s ? [s.excitation_nm + "/" + s.emission_nm] : []));
  const numbered = new Set(signals.map(s => signalLabel(s.settings))).size < signals.length;
  return <div className="well-signals" role="group" aria-label="Readings by signal">
    <div aria-hidden="true"><span>Signal</span><span>{current.sample}</span>
      {comparison && <span>{comparison.sample}</span>}
    </div>
    {signals.map(({ settings, current: a, comparison: b }, i) => {
      const label = signalLabel(settings);
      const compact = "gain" in settings
        ? (optics.size > 1 ? settings.excitation_nm + "/" + settings.emission_nm + " nm, " : "") + "Gain " + settings.gain
        : settings.wavelength_nm + " nm";
      const description = [`Signal ${i + 1}, ${label}`, current.sample + " " + cellText(a),
        ...(b && comparison ? [comparison.sample + " " + cellText(b)] : [])].join(", ");
      return <button key={i} type="button" aria-pressed={view.signal === i + 1}
        aria-label={description} title={description} disabled={busy} onClick={() => onRead({ ...view, signal: i + 1 })}>
        <span>{numbered && i + 1 + ". "}{compact}</span>
        {[a, ...(b ? [b] : [])].map((cell, j) => <span key={j} data-state={cell.state}>{cellText(cell)}</span>)}
      </button>;
    })}
  </div>;
}
