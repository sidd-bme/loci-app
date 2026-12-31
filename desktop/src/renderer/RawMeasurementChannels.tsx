import { useId } from "react";
import type { ResearchRecipe } from "../shared/research-contracts";

export const MEASUREMENT_CHANNEL_LIMIT = 32;
const LIMIT = MEASUREMENT_CHANNEL_LIMIT;

export function channelKey(index: number, name: string) {
  return `${index + 1}: ${name}`;
}

export function RawMeasurementChannels({ names, recipe, setRecipe, disabled }: {
  names: string[];
  recipe: ResearchRecipe;
  setRecipe: React.Dispatch<React.SetStateAction<ResearchRecipe>>;
  disabled: boolean;
}) {
  return <MeasurementChannelPicker names={names} selected={recipe.measurement_channels}
    locked={recipe.gates.map(gate => gate.channel)} disabled={disabled}
    onAll={channels => setRecipe(current => ({ ...current, measurement_channels: channels }))}
    onToggle={(index, checked) => setRecipe(current => {
      if (current.gates.some(gate => gate.channel === channelKey(index, names[index])) && !checked) return current;
      const channels = toggleChannel(current.measurement_channels, index, checked);
      return channels === current.measurement_channels ? current : { ...current, measurement_channels: channels };
    })} />;
}

export function toggleChannel(channels: number[], index: number, checked: boolean) {
  if (checked === channels.includes(index) || (checked ? channels.length >= LIMIT : channels.length === 1)) return channels;
  return checked ? [...channels, index].sort((a, b) => a - b) : channels.filter(channel => channel !== index);
}

export function MeasurementChannelPicker({ names, selected, locked = [], disabled, onToggle, onAll }: {
  names: string[];
  selected: number[];
  locked?: string[];
  disabled: boolean;
  onToggle: (index: number, checked: boolean) => void;
  onAll: (channels: number[]) => void;
}) {
  const headingId = useId();
  const unavailableGate = locked.some(key => !selected.some(index =>
    index < names.length && channelKey(index, names[index]) === key));
  if (!names.length) return null;
  return (
    <fieldset className="raw-measurements" aria-labelledby={headingId} disabled={disabled}>
      <legend>
        <span id={headingId}>Raw measurement channels</span>
        {names.length >= 3 && names.length <= LIMIT && !unavailableGate &&
          selected.every(index => index >= 0 && index < names.length) &&
          <button type="button" className="raw-measurement-all" aria-label="Select all raw channels"
            disabled={disabled || selected.length === names.length}
            onClick={() => onAll(names.map((_, index) => index))}>Select all</button>}
      </legend>
      <div className="raw-measurement-list">
        {names.map((name, index) => {
          const label = channelKey(index, name.trim() || `Channel ${index + 1}`);
          if (names.length === 1 && selected.length === 1 && selected[0] === index) return <span key={index} data-channel={index}>{label}</span>;
          const checked = selected.includes(index);
          const required = checked && locked.includes(channelKey(index, name));
          const reason = required ? "Used by a marker gate" :
            checked && selected.length === 1 ? "Select another channel first" :
            !checked && selected.length >= LIMIT ? "Up to 32 channels" : undefined;
          return <label className="research-check" key={index} title={reason}>
            <input type="checkbox" value={index} checked={checked} disabled={!!reason}
              aria-label={label} aria-description={reason} onChange={event => onToggle(index, event.target.checked)} />
            <span>{label}</span>{required && <small>Gate</small>}
          </label>;
        })}
        {selected.filter(index => index >= names.length).map(index =>
          <label className="research-check" key={index}>
            <input type="checkbox" value={index} checked disabled={selected.length === 1}
              onChange={() => onToggle(index, false)} />
            Channel {index + 1} unavailable
          </label>)}
      </div>
      {unavailableGate && <p role="alert">A marker gate needs a different channel. Check the recipe in Quantify.</p>}
      {names.length > LIMIT && selected.length >= LIMIT && <small>32 channels selected. Clear one to include another.</small>}
    </fieldset>
  );
}
