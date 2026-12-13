import { useEffect, useState } from "react";
import { NativeInspection } from "./NativeInspection";
import type { Desk, Detail, Rights } from "./contracts";
import { safeImage } from "./contracts";

export const noRights = (): Rights => ({
  private_training: false, remote_training: false, export_weights: false, basis: "",
});

export function Permissions({ value, onChange, limit }: { value: Rights; onChange: (v: Rights) => void; limit?: Rights }) {
  const options = [
    ["private_training", limit ? "I trust this source and may use this model for private research" : "I may train on all of these images and masks"],
    ["remote_training", "Allow training on a chosen remote computer"],
    ["export_weights", "Allow export of the weights"],
  ] as const;
  return <div className="cs-form">
    <h4>Permissions</h4>
    {options.map(([key, text]) => <label key={key} className="cs-check">
      <input type="checkbox" checked={value[key]} disabled={limit && !limit[key]}
        onChange={e => onChange({ ...value, [key]: e.currentTarget.checked })} />
      <span>{text}{limit && !limit[key] && " (withheld by source)"}</span>
    </label>)}
    <label>Permission basis
      <textarea rows={3} value={value.basis} maxLength={240} placeholder="e.g. Lab-owned images, internal research"
        onChange={e => onChange({ ...value, basis: e.currentTarget.value.replace(/[\r\n]+/g, " ") })} />
    </label>
    <p>Use no personal details or paths. Exported model cards include this text. Permission to export does not establish redistribution rights.</p>
  </div>;
}

export function Pager({ count, index, setIndex, size = 25 }: {
  count: number; index: number; setIndex: (n: number) => void; size?: number;
}) {
  if (count <= size) return null;
  return <div className="cs-actions cs-pager">
    <button type="button" disabled={!index} onClick={() => setIndex(index - 1)}>Previous</button>
    <span>{index * size + 1}–{Math.min(count, (index + 1) * size)} of {count}</span>
    <button type="button" disabled={(index + 1) * size >= count} onClick={() => setIndex(index + 1)}>Next</button>
  </div>;
}

export function ImageSwitch({ title, layers, initial = 1, api, detail }: {
  api?: Desk["api"]; detail?: Detail;
  title: string; layers: readonly [string, string][]; initial?: number;
}) {
  const [layer, setLayer] = useState(initial);
  const [zoom, setZoom] = useState(1);
  const current = layers[layer] ?? layers[0];
  if (!current) return null;
  return <figure className="cs-image">
    <figcaption>
      <span className="cs-segment" role="group" aria-label="Display layer">
        {layers.map(([label], index) => <button key={label} type="button"
          aria-pressed={layer === index} onClick={() => setLayer(index)}>{label}</button>)}
      </span>
      <select aria-label="Preview zoom" value={zoom} onChange={e => setZoom(Number(e.target.value))}>
        <option value={1}>Fit</option><option value={2}>2×</option><option value={4}>4×</option>
      </select>
    </figcaption>
    <div className="cs-image-frame" tabIndex={0} aria-label="Magnified preview"
      onKeyDown={e => {
        const i = Number(e.key) - 1;
        if (Number.isInteger(i) && i >= 0 && i < layers.length) { e.preventDefault(); setLayer(i); }
      }}>
      <img alt={title + " — " + current[0]} src={safeImage(current[1])} draggable={false}
        style={{ width: zoom * 100 + "%", height: zoom * 100 + "%" }} />
    </div>
    {api && detail && <NativeInspection key={detail.token} api={api} detail={detail} title={title} layers={layers} initial={layer} />}
  </figure>;
}

export function Empty({ title, children }: { title: string; children: React.ReactNode }) {
  return <section className="cs-empty"><h3>{title}</h3>{children}</section>;
}

export function ScopeNote({ teacher, exploratory }: { teacher: number; exploratory: boolean }) {
  if (!teacher && !exploratory) return <p>Reviewed references. Verify that acquisition groups represent independent samples.</p>;
  return <p className="cs-advisory">{exploratory && "Exploratory. "}{teacher > 0 &&
    `${teacher} machine-labelled ${teacher === 1 ? "field" : "fields"}. Agreement with a model cannot establish biological accuracy.`}</p>;
}

export function useRunChoice(desk: Desk, runId: string, setRunId: (id: string) => void) {
  const latest = desk.library.runs.at(-1)?.id;
  useEffect(() => { if (!runId && latest) setRunId(latest); }, [runId, latest, setRunId]);
  return desk.library.runs.find(item => item.id === runId);
}

export function Info({ values }: { values: [string, React.ReactNode][] }) {
  return <dl className="cs-info">{values.map(([name, value]) =>
    <div key={name}><dt>{name}</dt><dd>{value ?? "Unavailable"}</dd></div>)}</dl>;
}

export function Numeric({ label, value, min, max, step = 1, change }: {
  label: string; value: number; min: number; max: number; step?: number | "any"; change: (n: number) => void;
}) {
  return <label>{label}<input type="number" min={min} max={max} step={step}
    value={Number.isFinite(value) ? value : ""} onChange={e => change(e.currentTarget.valueAsNumber)} /></label>;
}
