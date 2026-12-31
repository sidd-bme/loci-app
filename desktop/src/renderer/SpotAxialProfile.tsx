import { Slider } from "./Slider";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ResearchDesktopApi } from "../shared/research-contracts";
import type { SpotPlane } from "../shared/spotiflow";
import { sameRegion, type StackPoint, type StackSurvey } from "./stack-spots";

/** Read only the selected native column. The camera may move independently of the detection. */
export function SpotAxialProfile({ api, plane, survey, point, retained, locked, onPlane }: {
  api: ResearchDesktopApi; plane: SpotPlane; point: StackPoint;
  survey: { input: Pick<StackSurvey["input"], "selection">; points: StackPoint[] };
  retained: number; locked: boolean; onPlane: (z: number) => void;
}) {
  const [open, setOpen] = useState(false);
  const [values, setValues] = useState<number[] | null>(null);
  const [error, setError] = useState(false);
  const s = survey.input.selection;
  const n = s.z_stop! - s.z;
  const column = survey.points.slice(0, retained).filter(p => p.x_px === point.x_px && p.y_px === point.y_px);
  const repeated = column.length > 1;
  const within = plane.z >= s.z && plane.z < s.z_stop!;
  const index = (within ? plane.z : point.z_index) - s.z;
  const { source_id, source_sha256, series } = plane;

  useEffect(() => {
    if (!open || values || n > 512) return;
    let active = true;
    const selection = { ...s, x: point.x_px, y: point.y_px, width: 1, height: 1 };
    setError(false);
    void api.execute("viewer_stack_profile", { source_id, source_sha256, series, selection },
      { viewer_lane: "spot-profile" }).then(reply => {
      if (!active) return;
      const data = reply as { source_id: string; source_sha256: string; series: number;
        selection: typeof selection; values: number[] };
      if (data.source_id !== source_id || data.source_sha256 !== source_sha256 || data.series !== series ||
          !data.selection || !sameRegion(data.selection, selection) || !Array.isArray(data.values) ||
          data.values.length !== n || !data.values.every(Number.isFinite) ||
          data.values[point.z_index - s.z] !== point.raw) {
        setError(true);
        return;
      }
      setValues(data.values);
    }).catch(() => { if (active) setError(true); });
    return () => { active = false; };
  }, [api, source_id, source_sha256, series, n, s, open, point, values]);

  const details = useRef<HTMLDetailsElement>(null);
  useLayoutEffect(() => {
    if (open && (values || error)) details.current?.scrollIntoView?.({ block: "nearest" });
  }, [open, values, error]);

  const min = values ? Math.min(...values) : 0;
  const max = values ? Math.max(...values) : 1;
  const x = (i: number) => 4 + (292 * i) / (n - 1);
  const y = (v: number) => max === min ? 40 : 74 - 68 * (v - min) / (max - min);
  return <details ref={details} className="stack-profile" onToggle={e => setOpen(e.currentTarget.open)}>
    <summary>{repeated ? `${column.length} peaks at this XY` : "Intensity through Z"}</summary>
    {open && (n > 512 ? <p>Choose at most 512 planes to inspect the trace.</p> :
      error ? <p role="alert">Could not verify this trace against the source. Reopen the profile to retry.</p> :
      !values ? <p role="status">Reading original pixels…</p> : <>
        <p>Raw range {min} to {max}. Circles mark detected peaks.</p>
        <svg viewBox="0 0 300 80" preserveAspectRatio="none" aria-hidden="true" onClick={e => {
          if (locked) return;
          const box = e.currentTarget.getBoundingClientRect();
          const ratio = (300 * (e.clientX - box.left) / box.width - 4) / 292;
          onPlane(s.z + Math.round(Math.max(0, Math.min(1, ratio)) * (n - 1)));
        }}>
          <polyline points={values.map((v, i) => `${x(i)},${y(v)}`).join(" ")} fill="none" stroke="var(--accent)" strokeWidth="1.6" />
          {column.map(p => <circle key={p.label} cx={x(p.z_index - s.z)} cy={y(p.raw)} r={3.5} fill="var(--accent)" />)}
          {within && <path d={`M${x(index)} 0V80`} stroke="currentColor" />}
        </svg>
        <Slider disabled={locked} aria-label="Inspect raw intensity by Z" min={s.z + 1} max={s.z + n}
          aria-valuetext={`Z ${index + s.z + 1}, intensity ${values[index]}`} value={index + s.z + 1}
          onChange={event => onPlane(Number(event.target.value) - 1)} />
        <div><span>Z {s.z + 1}</span><strong>{within ? `Z ${plane.z + 1}, raw ${values[index]}` : "Outside scan"}</strong><span>Z {s.z_stop}</span></div>
      </>)}
  </details>;
}
