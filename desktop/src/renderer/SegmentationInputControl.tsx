import { useId } from "react";
import type { ResearchRecipe, ResearchSelection } from "../shared/research-contracts";
import type { PreprocessInput, PreprocessInputEdit } from "../shared/preprocess-inspector-api";

export function SegmentationInputControl({ channelCount, channelNames, selection, disabled, onChange, preview = false, hidden = false }: {
  channelCount: number; channelNames?: string[]; selection: ResearchSelection; disabled: boolean;
  onChange: (channel: number) => void; preview?: boolean; hidden?: boolean;
}) {
  const scopeId = useId();
  const label = preview ? "Recipe input" : "Segmentation input";
  return <div className="research-segmentation-input">
    <label>{label}<select aria-label={label} aria-describedby={scopeId} disabled={disabled} value={selection.c}
      onChange={(event) => {
        if (disabled) return;
        const value = event.target.value;
        const channel = /^\d+$/.test(value) ? Number(value) : NaN;
        if (Number.isSafeInteger(channel) && channel >= 0 && channel < channelCount) onChange(channel);
      }}>
      {Array.from({ length: channelCount }, (_, index) => <option key={index} value={index}>
        {index + 1}: {channelNames?.[index]?.trim() || `Channel ${index + 1}`}
      </option>)}
    </select>
    <small id={scopeId}>{hidden && <span className="input-hidden-notice">Hidden in view. </span>}
      {preview ? "Raw input for segmentation." : <>Raw source channel, T {selection.t + 1}, {selection.z_stop === undefined
        ? `Z ${selection.z + 1}` : `Z ${selection.z + 1}–${selection.z_stop}`}</>}</small></label>
  </div>;
}

export function withRgbIntensity(recipe: ResearchRecipe, enabled: boolean): ResearchRecipe {
  const { input_transform: _conversion, ...base } = recipe;
  return enabled ? { ...base, input_transform: "rgb_intensity", measurement_channels: [], gates: [],
    segmentation: recipe.segmentation && { ...recipe.segmentation, threshold: 0.5 } } : { ...base, measurement_channels: [0] };
}

export function RgbIntensityInput({ converted, disabled, singlePlane, onChange, preview = false }: {
  converted: boolean; disabled: boolean; singlePlane: boolean; preview?: boolean; onChange: (enabled: boolean) => void;
}) {
  const hint = useId();
  return <label>Intensity input<select aria-label={preview ? "RGB preview input" : "RGB analysis input"}
    value={converted ? "rgb_intensity" : ""} disabled={disabled || !singlePlane} aria-describedby={hint}
    onChange={event => onChange(event.target.value === "rgb_intensity")}>
    <option value="">Choose conversion…</option>
    <option value="rgb_intensity">Weighted RGB intensity</option>
  </select>
  <small id={hint}>{!singlePlane ? "Select a single Z plane for RGB intensity."
    : preview ? "0–1 intensity for classical segmentation." : "Derived intensity, 0–1"}</small></label>;
}

export function PreprocessInputControl({ input, selection, disabled, onEdit }: {
  input: PreprocessInput; selection: ResearchSelection; disabled: boolean; onEdit: (edit: PreprocessInputEdit) => void;
}) {
  if (input.kind === "rgb") return <RgbIntensityInput preview converted={input.converted} disabled={disabled}
    singlePlane={selection.z_stop === undefined} onChange={enabled => onEdit({ kind: "rgb-intensity", enabled })} />;
  if (input.names.length <= 1 && !input.hidden) return null;
  return <SegmentationInputControl preview hidden={input.hidden} channelCount={input.names.length} channelNames={input.names}
    selection={selection} disabled={disabled || input.names.length <= 1} onChange={channel => onEdit({ kind: "channel", channel })} />;
}
