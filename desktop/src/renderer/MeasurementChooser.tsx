import { ChevronRight } from "lucide-react";
import { useLayoutEffect, useRef } from "react";
import type { ResearchChannelMetadata } from "../shared/research-contracts";

const groups = [
  ["Image", [
    ["puncta", "Puncta"],
    ["colocalisation", "Colocalisation"],
    ["field-assay", "Field assay"],
  ]],
  ["Objects", [
    ["association", "Cell compartments"],
    ["perinuclear", "Perinuclear enrichment"],
    ["spatial", "Tissue distances"],
  ]],
  ["Setup", [
    ["recipe", "Recipe & marker gates"],
    ["channels", "Edit channel identities"],
  ]],
] as const;

export type MeasurementMode = "overview" | typeof groups[number][1][number][0];

/** An open method takes the space of the list. Keep keyboard navigation at
 * the same point when moving between the list and the method selector. */
export function MeasurementChooser({ mode, onChange }: {
  mode: MeasurementMode;
  onChange: (method: MeasurementMode) => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const focusAfterChange = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (focusAfterChange.current) {
      root.current?.querySelector<HTMLElement>(focusAfterChange.current)?.focus();
      focusAfterChange.current = null;
    }
  }, [mode]);
  return <div ref={root}>
    {mode === "overview" ? <div className="measurement-choices" role="group" aria-label="Measurements">
      {groups.map(([label, choices]) => <div key={label}>
        <h3>{label}</h3>
        {choices.map(([key, name]) => <button type="button" key={key} value={key} onClick={() => {
          focusAfterChange.current = "select";
          onChange(key);
        }}>
          {name}<ChevronRight size={14} aria-hidden />
        </button>)}
      </div>)}
    </div> : <label className="measurement-method">Measurement
      <select aria-label="Measurement method" value={mode} onChange={event => {
        const method = event.target.value as MeasurementMode;
        if (method === "overview") focusAfterChange.current = `button[value="${mode}"]`;
        onChange(method);
      }}>
        <option value="overview">All measurements</option>
        {groups.map(([label, choices]) => <optgroup key={label} label={label}>
          {choices.map(([key, name]) => <option key={key} value={key}>{name}</option>)}
        </optgroup>)}
      </select>
    </label>}
  </div>;
}

export function AcquisitionChannels({ metadata }: { metadata: ResearchChannelMetadata }) {
  const row = ({ index, name }: ResearchChannelMetadata["channels"][number]) => (
    <li key={index}>
      <span>Ch {index + 1}</span>
      <div>{name}{name !== metadata.original_names[index] &&
        <small>original: {metadata.original_names[index]}</small>}</div>
    </li>
  );
  const channels = metadata.channels;
  return <div className="measurement-channels">
    <ol aria-label="Saved channels">{channels.slice(0, 4).map(row)}</ol>
    {channels.length > 4 && <details>
      <summary>{channels.length - 4} more {channels.length === 5 ? "channel" : "channels"}</summary>
      <ol start={5}>{channels.slice(4).map(row)}</ol>
    </details>}
  </div>;
}
