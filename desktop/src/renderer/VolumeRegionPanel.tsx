import { useEffect, useRef, useState } from "react";
import type { VolumeLabelPayload } from "./volume-label-display";
import type { RegionBox } from "./volume-region";
import type { Vec3 } from "./mpr-reslice";

export type RegionExecute = (operation: string, request: Record<string, unknown>) => Promise<unknown>;
type Row = { label: number; inside: number; total: number; included: boolean };
type Response = { binding: { schema: string; result_id: string; source_id: string; source_sha256: string; revision_hash: string; label_sha256: string;
  selection: { t: number; x: number; y: number; z: number }; dimensions_xyz: Vec3; geometry: {affine: number[][]; unit: string; frame: string} };
  revision: number; boxes: RegionBox[]; rows: Row[] | null };
type Props = { payload: VolumeLabelPayload; execute: RegionExecute; onLocate: (box: RegionBox) => void; onBox: (box: RegionBox | null) => void };

export function VolumeRegionPanel({payload, execute, onBox, onLocate}: Props) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [record, setRecord] = useState<Response | null>(null);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [page, setPage] = useState(0);
  const [name, setName] = useState("Region 1");
  const [rule, setRule] = useState<RegionBox["rule"]>("any");
  const [coords, setCoords] = useState(() => [payload.source_offset_xyz,
    payload.dimensions_xyz.map((n, a) => n + payload.source_offset_xyz[a])].map(v => v.map(String)));
  const token = useRef(0);
  const clearOverlay = useRef(onBox); clearOverlay.current = onBox;
  useEffect(() => () => { token.current++; clearOverlay.current(null); }, []);
  function clear() { setRows(null); setPage(0); onBox(null); setError(""); }
  async function run(operation: string, box?: RegionBox) {
    const id = ++token.current;
    setBusy(true); setError(""); setRows(null); setPage(0); onBox(null);
    try {
      const result = await execute(operation, { source_id: payload.source_id, source_sha256: payload.source_sha256,
        ...payload.result, t: payload.t, ...(box ? {box} : {}),
        ...(operation === "volume_region_save" ? {expected_revision: record?.revision} : {}) }) as Response;
      if (id !== token.current) return;
      const binding = result?.binding;
      if (!binding || binding.schema !== "loci.source-grid-boxes/v1" || binding.source_id !== payload.source_id ||
          binding.source_sha256 !== payload.source_sha256 || binding.result_id !== payload.result.result_id ||
          binding.revision_hash !== payload.result.revision_hash || binding.label_sha256 !== payload.result.label_sha256 ||
          binding.selection.t !== payload.t || binding.geometry.unit !== payload.unit || binding.geometry.frame !== payload.frame ||
          !Array.isArray(binding.geometry.affine) || binding.geometry.affine.length !== 4 ||
          binding.geometry.affine.some((row, r) => !Array.isArray(row) || row.length !== 4 ||
            row.some((v, c) => !Number.isFinite(v) || Math.abs(v - payload.affine_4x4[r][c]) > 1e-7)) ||
          JSON.stringify(binding.dimensions_xyz) !== JSON.stringify(payload.dimensions_xyz) ||
          JSON.stringify([binding.selection.x, binding.selection.y, binding.selection.z]) !== JSON.stringify(payload.source_offset_xyz) ||
          !Array.isArray(result.boxes) || result.boxes.length > 64 || result.revision !== result.boxes.length)
        throw new Error("The region response does not match the displayed label grid.");
      if (box && (!Array.isArray(result.rows) || result.rows.length > 4096 ||
          result.rows.some((r, i, all) => !Number.isSafeInteger(r.label) || r.label < 1 || r.label > 0xffffffff ||
            (i > 0 && r.label <= all[i-1].label) || !Number.isSafeInteger(r.inside) || !Number.isSafeInteger(r.total) ||
            r.inside < 0 || r.inside > r.total || r.total < 1 ||
            r.included !== (box.rule === "full" ? r.inside === r.total : r.inside > 0))))
        throw new Error("Invalid object membership for this box.");
      setRecord(result); setRows(result.rows); onBox(box ?? null);
    } catch (e) { if (id === token.current) setError(e instanceof Error ? e.message : "Could not inspect the region"); }
    finally { if (id === token.current) setBusy(false); }
  }
  const draft = (): RegionBox => ({name: name.trim(), rule,
    start_xyz: coords[0].map(v => v.trim() ? Number(v) : NaN) as Vec3,
    stop_xyz: coords[1].map(v => v.trim() ? Number(v) : NaN) as Vec3});
  const full = rows?.filter(r => r.inside === r.total).length ?? 0;
  const partial = rows?.filter(r => r.inside > 0 && r.inside < r.total).length ?? 0;
  return <section className="volume-region-panel" aria-label="Quantitative 3D region">
    <button type="button" aria-expanded={open} onClick={() => {
      if (open) { token.current++; clear(); setRecord(null); }
      else void run("volume_region_list");
      setOpen(!open);
    }}>3D region</button>
    {open && <div>
      <p>Level-zero source voxel centres · XYZ start inclusive, stop exclusive · T {payload.t}. Counts use all voxels of each stored label in this result.</p>
      <p>Result origin ({payload.origin_xyz.join(", ")}) · XYZ spacing ({payload.spacing_xyz.join(", ")}) {payload.unit} · {payload.frame} frame.</p>
      <details><summary>Source and result identity</summary><dl>
        <dt>Raw source ID / SHA-256</dt><dd>{payload.source_id} / {payload.source_sha256}</dd>
        <dt>Result ID / revision</dt><dd>{payload.result.result_id} / {payload.result.revision_hash}</dd>
        <dt>Numerical label SHA-256</dt><dd>{payload.result.label_sha256}</dd>
        <dt>Result offset in source XYZ</dt><dd>{payload.source_offset_xyz.join(", ")}</dd>
        <dt>Local XYZ voxel centre to world affine</dt><dd>{payload.affine_4x4.map((row,i) => <div key={i}>{row.join("  ")}</div>)}</dd>
      </dl></details>
      <fieldset disabled={busy || !record}>
        <label>Saved box <select aria-label="Saved box" value="" onChange={e => {
          const box = record?.boxes.find(b => b.name === e.target.value); if (!box) return;
          setName(box.name); setRule(box.rule); setCoords([box.start_xyz, box.stop_xyz].map(v => v.map(String)));
          void run("volume_region_inspect", box);
        }}><option value="">Reopen a region…</option>{record?.boxes.map(b => <option key={b.name}>{b.name}</option>)}</select></label>
        <label>Box name <input aria-label="Box name" value={name} maxLength={80} onChange={e => { clear(); setName(e.target.value); }} /></label>
        {coords.map((values, end) => <div key={end}>{["X","Y","Z"].map((axis, a) => <label key={axis}>{axis} {end ? "stop" : "start"} <input type="number" value={values[a]} step="1" onChange={e => {
          clear(); setCoords(coords.map((v,i) => i === end ? v.map((n,j) => j === a ? e.target.value : n) : v));
        }} /></label>)}</div>)}
        <label>Include objects <select value={rule} onChange={e => { clear(); setRule(e.target.value as RegionBox["rule"]); }}>
          <option value="any">At least one voxel centre inside</option><option value="full">Every voxel centre inside</option>
        </select></label>
        <button type="button" onClick={() => void run("volume_region_inspect", draft())}>Inspect box</button>
        <button type="button" onClick={() => void run("volume_region_save", draft())}>Save named box</button>
      </fieldset>
      {busy && <p role="status">Checking stored label voxels…</p>}
      {error && <p role="alert">{error}</p>}
      {rows && <><button type="button" onClick={() => onLocate(draft())}>Show box centre in four panes</button><p role="status">{rows.filter(r => r.included).length} included · {full} fully enclosed · {partial} partial · {rows.length - full - partial} outside</p>
        <table aria-label="Box membership"><thead><tr>{["Raw label","Inside voxels","Result voxels","Included"].map(t => <th key={t}>{t}</th>)}</tr></thead>
        <tbody>{rows.slice(page*50,page*50+50).map(r => <tr key={r.label}><td>{r.label}</td><td>{r.inside}</td><td>{r.total}</td><td>{r.included ? "Yes" : "No"}</td></tr>)}</tbody></table>
        {rows.length > 50 && <><button disabled={page === 0} onClick={() => setPage(page-1)}>Previous objects</button><button disabled={(page+1)*50 >= rows.length} onClick={() => setPage(page+1)}>Next objects</button></>}
      </>}
    </div>}
  </section>;
}
