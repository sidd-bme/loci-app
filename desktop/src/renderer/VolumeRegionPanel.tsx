import { useEffect, useRef, useState } from "react";
import { labelGeometry, type VolumeLabelPayload } from "./volume-label-display";
import type { RegionBox, RegionSphere, VolumeRegion } from "./volume-region";
import { indexToWorld, type Vec3 } from "./mpr-reslice";

export type RegionExecute = (operation: string, request: Record<string, unknown>) => Promise<unknown>;
type Row = { label: number; inside: number; total: number; included: boolean };
type Response = { binding: { schema: string; result_id: string; source_id: string; source_sha256: string; revision_hash: string; label_sha256: string;
  selection: { t: number; x: number; y: number; z: number }; dimensions_xyz: Vec3; geometry: {affine: number[][]; unit: string; frame: string} };
  saved_region_sha256?: string | null; revision: number; boxes?: RegionBox[]; spheres?: RegionSphere[]; rows: Row[] | null };
type Props = { payload: VolumeLabelPayload; execute: RegionExecute; onLocate: (box: VolumeRegion) => void; onBox: (box: VolumeRegion | null) => void };

export function VolumeRegionPanel({payload, execute, onBox, onLocate}: Props) {
  const [open, setOpen] = useState(false);
  const [shape, setShape] = useState<"box" | "sphere">("box");
  const [center, setCenter] = useState(() => payload.source_offset_xyz.map((v,i) => String(v + Math.floor(payload.dimensions_xyz[i]/2))));
  const [radius, setRadius] = useState(String(Math.min(...payload.spacing_xyz)));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [record, setRecord] = useState<Response | null>(null);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [exportStatus, setExportStatus] = useState("");
  const [page, setPage] = useState(0);
  const [name, setName] = useState("Region 1");
  const [rule, setRule] = useState<RegionBox["rule"]>("any");
  const [coords, setCoords] = useState(() => [payload.source_offset_xyz,
    payload.dimensions_xyz.map((n, a) => n + payload.source_offset_xyz[a])].map(v => v.map(String)));
  const token = useRef(0);
  const clearOverlay = useRef(onBox); clearOverlay.current = onBox;
  useEffect(() => () => { token.current++; clearOverlay.current(null); }, []);
  function clear() { setExportStatus(""); setRows(null); setPage(0); onBox(null); setError(""); }
  async function run(action: "list" | "inspect" | "save", box?: VolumeRegion, kind = shape) {
    const id = ++token.current;
    setBusy(true); setExportStatus(""); setError(""); setRows(null); setPage(0); onBox(null);
    try {
      const operation = (kind === "box" ? "volume_region_" : "volume_sphere_") + action;
      const result = await execute(operation, { source_id: payload.source_id, source_sha256: payload.source_sha256,
        ...payload.result, t: payload.t, ...(box ? {[kind]: box} : {}),
        ...(action === "save" ? {expected_revision: record?.revision} : {}) }) as Response;
      if (id !== token.current) return;
      const binding = result?.binding;
      const entries = kind === "box" ? result.boxes : result.spheres;
      if (!binding || binding.schema !== (kind === "box" ? "loci.source-grid-boxes/v1" : "loci.physical-spheres/v1") || binding.source_id !== payload.source_id ||
          binding.source_sha256 !== payload.source_sha256 || binding.result_id !== payload.result.result_id ||
          binding.revision_hash !== payload.result.revision_hash || binding.label_sha256 !== payload.result.label_sha256 ||
          binding.selection.t !== payload.t || binding.geometry.unit !== payload.unit || binding.geometry.frame !== payload.frame ||
          !Array.isArray(binding.geometry.affine) || binding.geometry.affine.length !== 4 ||
          binding.geometry.affine.some((row, r) => !Array.isArray(row) || row.length !== 4 ||
            row.some((v, c) => !Number.isFinite(v) || Math.abs(v - payload.affine_4x4[r][c]) > 1e-7)) ||
          JSON.stringify(binding.dimensions_xyz) !== JSON.stringify(payload.dimensions_xyz) ||
          JSON.stringify([binding.selection.x, binding.selection.y, binding.selection.z]) !== JSON.stringify(payload.source_offset_xyz) ||
          !Array.isArray(entries) || entries.length > 64 || result.revision !== entries.length)
        throw new Error("The region response does not match the displayed label grid.");
      if (box && (!Array.isArray(result.rows) || result.rows.length > 4096 ||
          result.rows.some((r, i, all) => !Number.isSafeInteger(r.label) || r.label < 1 || r.label > 0xffffffff ||
            (i > 0 && r.label <= all[i-1].label) || !Number.isSafeInteger(r.inside) || !Number.isSafeInteger(r.total) ||
            r.inside < 0 || r.inside > r.total || r.total < 1 ||
            r.included !== (box.rule === "full" ? r.inside === r.total : r.inside > 0))))
        throw new Error("Invalid object membership for this region.");
      setRecord(result); setRows(result.rows); onBox(box ?? null);
    } catch (e) { if (id === token.current) setError(e instanceof Error ? e.message : "Could not inspect the region"); }
    finally { if (id === token.current) setBusy(false); }
  }
  const draft = (): VolumeRegion => shape === "sphere" ? {name: name.trim(), rule,
    center_source_xyz: center.map(v => v.trim() ? Number(v) : NaN) as Vec3, radius: Number(radius), unit: payload.unit} : ({name: name.trim(), rule,
    start_xyz: coords[0].map(v => v.trim() ? Number(v) : NaN) as Vec3,
    stop_xyz: coords[1].map(v => v.trim() ? Number(v) : NaN) as Vec3});
  const inspected = rows ? draft() : null;
  const savedDigest = record?.saved_region_sha256;
  async function exportRegion() {
    if (!inspected || !record || !savedDigest) return;
    const id = ++token.current;
    setBusy(true); setError(""); setExportStatus("");
    try {
      const receipt = await execute("volume_region_export", {
        source_id: payload.source_id, source_sha256: payload.source_sha256, ...payload.result, t: payload.t,
        [shape]: inspected, expected_revision: record.revision, saved_region_sha256: savedDigest,
      }) as {rows: number} | null;
      if (id === token.current && receipt)
        setExportStatus(`Exported membership for ${receipt.rows} objects.`);
    } catch (e) {
      if (id === token.current) setError(e instanceof Error ? e.message : "Could not export the saved region.");
    } finally { if (id === token.current) setBusy(false); }
  }
  const worldCenter = inspected && "center_source_xyz" in inspected
    ? indexToWorld(labelGeometry(payload), inspected.center_source_xyz.map((v,i) => v - payload.source_offset_xyz[i]) as Vec3)
    : null;
  const full = rows?.filter(r => r.inside === r.total).length ?? 0;
  const partial = rows?.filter(r => r.inside > 0 && r.inside < r.total).length ?? 0;
  return <section className="volume-region-panel" aria-label="Quantitative 3D region">
    <button type="button" aria-expanded={open} onClick={() => {
      if (open) { token.current++; clear(); setRecord(null); }
      else void run("list");
      setOpen(!open);
    }}>3D region</button>
    {open && <div>
      <p>{shape === "box" ? "Level-zero source voxel centres · XYZ start inclusive, stop exclusive" :
        "Centre at an absolute level-zero XYZ voxel. Includes stored voxel centres at or within the physical radius, clipped to the result grid"} · T {payload.t}.{payload.region
        ? " Counts and bounds cover the complete retained result, not the displayed detail crop."
        : " Counts use all voxels of each stored label in this result."}</p>
      <p>Result origin ({payload.origin_xyz.join(", ")}) · XYZ spacing ({payload.spacing_xyz.join(", ")}) {payload.unit} · {payload.frame} frame.</p>
      <details><summary>Source and result identity</summary><dl>
        <dt>Raw source ID / SHA-256</dt><dd>{payload.source_id} / {payload.source_sha256}</dd>
        <dt>Result ID / revision</dt><dd>{payload.result.result_id} / {payload.result.revision_hash}</dd>
        <dt>Numerical label SHA-256</dt><dd>{payload.result.label_sha256}</dd>
        <dt>Result offset in source XYZ</dt><dd>{payload.source_offset_xyz.join(", ")}</dd>
        <dt>Local XYZ voxel centre to world affine</dt><dd>{payload.affine_4x4.map((row,i) => <div key={i}>{row.join("  ")}</div>)}</dd>
      </dl></details>
      <label>Region shape <select disabled={busy} value={shape} onChange={e => {
          const next = e.target.value as typeof shape;
          setShape(next); clear(); setRecord(null); void run("list", undefined, next);
        }}><option value="box">Source-grid box</option><option value="sphere" disabled={payload.unit === "pixel"}>Physical sphere{payload.unit === "pixel" ? " (XYZ calibration required)" : ""}</option></select></label>
      <fieldset disabled={busy || !record}>
        <label>Saved {shape} <select aria-label={`Saved ${shape}`} value="" onChange={e => {
          const box = (record?.boxes ?? record?.spheres)?.find(b => b.name === e.target.value); if (!box) return;
          setName(box.name); setRule(box.rule);
          if ("center_source_xyz" in box) { setCenter(box.center_source_xyz.map(String)); setRadius(String(box.radius)); }
          else setCoords([box.start_xyz, box.stop_xyz].map(v => v.map(String)));
          void run("inspect", box);
        }}><option value="">Reopen a region…</option>{(record?.boxes ?? record?.spheres)?.map(b => <option key={b.name}>{b.name}</option>)}</select></label>
        <label>{shape === "box" ? "Box name" : "Sphere name"} <input aria-label={shape === "box" ? "Box name" : "Sphere name"} value={name} maxLength={80} onChange={e => { clear(); setName(e.target.value); }} /></label>
        {shape === "sphere" && <div>{["X","Y","Z"].map((axis, i) => <label key={axis}>{axis} centre <input type="number" step="1" value={center[i]} onChange={e => {
          clear(); setCenter(center.map((v,j) => j === i ? e.target.value : v));
        }} /></label>)}<label>Radius ({payload.unit}) <input aria-label="Sphere radius" type="number" step="any" value={radius}
          onChange={e => { clear(); setRadius(e.target.value); }} /></label></div>}
        {shape === "box" && coords.map((values, end) => <div key={end}>{["X","Y","Z"].map((axis, a) => <label key={axis}>{axis} {end ? "stop" : "start"} <input type="number" value={values[a]} step="1" onChange={e => {
          clear(); setCoords(coords.map((v,i) => i === end ? v.map((n,j) => j === a ? e.target.value : n) : v));
        }} /></label>)}</div>)}
        <label>Include objects <select value={rule} onChange={e => { clear(); setRule(e.target.value as RegionBox["rule"]); }}>
          <option value="any">At least one voxel centre inside</option><option value="full">Every voxel centre inside</option>
        </select></label>
        <button type="button" onClick={() => void run("inspect", draft())}>Inspect {shape}</button>
        <button type="button" onClick={() => void run("save", draft())}>Save named {shape}</button>
      </fieldset>
      {busy && <p role="status">Checking stored label voxels…</p>}
      {exportStatus && <p role="status">{exportStatus}</p>}
      {inspected && savedDigest && /^[a-f0-9]{64}$/u.test(savedDigest) &&
        <button type="button" disabled={busy} onClick={() => void exportRegion()}>Export membership JSON…</button>}
      {error && <p role="alert">{error}</p>}
      {worldCenter && <p>Sphere centre in {payload.frame} XYZ ({worldCenter.map(v => Number(v.toPrecision(10))).join(", ")}) {payload.unit}</p>}
      {rows && <><button type="button" onClick={() => onLocate(draft())}>Show {shape} centre in four panes</button><p role="status">{rows.filter(r => r.included).length} included · {full} fully enclosed · {partial} partial · {rows.length - full - partial} outside</p>
        <table aria-label={shape === "box" ? "Box membership" : "Sphere membership"}><thead><tr>{["Raw label","Inside voxels","Result voxels","Included"].map(t => <th key={t}>{t}</th>)}</tr></thead>
        <tbody>{rows.slice(page*50,page*50+50).map(r => <tr key={r.label}><td>{r.label}</td><td>{r.inside}</td><td>{r.total}</td><td>{r.included ? "Yes" : "No"}</td></tr>)}</tbody></table>
        {rows.length > 50 && <><button disabled={page === 0} onClick={() => setPage(page-1)}>Previous objects</button><button disabled={(page+1)*50 >= rows.length} onClick={() => setPage(page+1)}>Next objects</button></>}
      </>}
    </div>}
  </section>;
}
