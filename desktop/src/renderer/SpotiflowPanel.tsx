import { useEffect, useRef, useState } from "react";
import type { ResearchDesktopApi, ResearchResult } from "../shared/research-contracts";
import { SPOT_MODEL_NAME, compatibleSpotMask, sameSpotPlane, type SpotCounts, type SpotPage, type SpotPlane, type SpotPointOverlay, type SpotRow, type SpotTable } from "../shared/spotiflow";

const TABLE_PAGE = 25;
const OVERLAY_PAGE = 1000;
const shortError = (e: unknown) => e instanceof Error ? e.message : "Could not load the detected points.";

function Pager({ page, total, size, label, onChange }: { page: number; total: number; size: number; label: string; onChange: (n: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / size));
  if (pages === 1) return null;
  return <nav className="research-actions" aria-label={label}>
    <button disabled={page === 0} onClick={() => onChange(page - 1)}>Previous</button>
    <form onSubmit={event => {
      event.preventDefault();
      const next = Number(new FormData(event.currentTarget).get("page"));
      if (Number.isSafeInteger(next) && next >= 1 && next <= pages) onChange(next - 1);
    }}><label>Page <input key={page} type="number" name="page" min={1} max={pages} required defaultValue={page + 1}
      aria-label={label + " page"} /> of {pages}</label> <button type="submit">Go</button></form>
    <button disabled={page + 1 >= pages} onClick={() => onChange(page + 1)}>Next</button>
  </nav>;
}

export function SpotiflowPanel({ api, binding, name, results, busy, onOverlay, onLocate }: {
  api: ResearchDesktopApi; binding: SpotPlane; name: string; results: ResearchResult[]; busy: boolean;
  onOverlay: (value: SpotPointOverlay | null) => void; onLocate: (row: SpotRow) => void;
}) {
  const [tables, setTables] = useState<SpotTable[]>([]);
  const [id, setId] = useState("");
  const [model, setModel] = useState("unspecified");
  const [confirmed, setConfirmed] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState("");
  const [page, setPage] = useState(0);
  const [batch, setBatch] = useState<SpotPage | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [maskId, setMaskId] = useState("");
  const [objectPage, setObjectPage] = useState(0);
  const [counts, setCounts] = useState<SpotCounts | null>(null);
  const table = tables.find(t => t.id === id);
  const block = Math.floor(page * TABLE_PAGE / OVERLAY_PAGE) * OVERLAY_PAGE;
  const activeBatch = batch && table && sameSpotPlane(batch.table, binding) && batch.table.document_sha256 === table.document_sha256 && batch.offset === block ? batch : null;
  const row = activeBatch?.rows.find(r => r.point_id === selected);
  const masks = results.filter(r => compatibleSpotMask(binding, r));
  const mask = masks.find(r => r.id === maskId);
  const alive = useRef(false), activePicker = useRef(false), listRevision = useRef(0);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  useEffect(() => {
    let current = true;
    const revision = listRevision.current;
    api.listSpotiflow?.(binding).then(output => {
      if (!current || revision !== listRevision.current) return;
      if (!output.tables.every(t => sameSpotPlane(t, binding))) throw new Error("Point table belongs to a different source plane.");
      setTables(output.tables); setId(output.tables[0]?.id ?? "");
    }).catch(e => { if (current) setError(shortError(e)); });
    return () => { current = false; };
  }, [api, binding]);
  useEffect(() => {
    let current = true;
    setError(""); setBatch(null);
    if (table) api.spotiflowPoints?.(binding, table.id, block, OVERLAY_PAGE).then(value => {
      if (!current) return;
      if (!sameSpotPlane(value.table, binding) || value.table.id !== table.id || value.table.document_sha256 !== table.document_sha256 ||
          value.total !== table.point_count || value.offset !== block || value.rows.length !== Math.min(OVERLAY_PAGE, value.total - block) ||
          value.rows.some((p, i) => p.point_id !== block + i + 1 ||
            !Number.isFinite(p.x) || !Number.isFinite(p.y) || !Number.isSafeInteger(p.pixel_x) || !Number.isSafeInteger(p.pixel_y) ||
            p.pixel_x < 0 || p.pixel_x >= binding.width || p.pixel_y < 0 || p.pixel_y >= binding.height))
        throw new Error("The point page did not match the registered table.");
      setBatch(value);
    }).catch(e => { if (current) setError(shortError(e)); });
    return () => { current = false; };
  }, [api, binding, table, block]);
  useEffect(() => {
    onOverlay(activeBatch ? { table: activeBatch.table, rows: activeBatch.rows, selected } : null);
    return () => onOverlay(null);
  }, [activeBatch, selected, onOverlay]);
  const maskChannel = mask?.selection?.c, maskRevision = mask?.revision_hash, reviewEvent = mask?.review?.event_id;
  useEffect(() => {
    let current = true;
    setCounts(null);
    if (table && maskId && maskRevision) api.spotiflowCounts?.(binding, table.id, maskId, maskRevision, objectPage * TABLE_PAGE, TABLE_PAGE).then(value => {
      if (!current) return;
      if (value.table.id !== table.id || value.table.document_sha256 !== table.document_sha256 || !sameSpotPlane(value.table, binding) ||
          value.result_id !== maskId || value.revision_hash !== maskRevision || value.offset !== objectPage * TABLE_PAGE ||
          value.point_count !== table.point_count || value.point_channel !== binding.c || value.label_channel !== maskChannel ||
          !Number.isSafeInteger(value.background_count) || value.background_count < 0 || value.background_count > value.point_count ||
          !Number.isSafeInteger(value.total) || value.total < 0 || value.rows.length !== Math.min(TABLE_PAGE, value.total - value.offset) ||
          value.rows.some(r => !Number.isSafeInteger(r.object_id) || r.object_id <= 0 || !Number.isSafeInteger(r.spot_count) || r.spot_count < 0) ||
          (value.total === value.rows.length && value.rows.reduce((sum, r) => sum + r.spot_count, value.background_count) !== value.point_count)) throw new Error("Counts do not match the selected table and mask revision.");
      setCounts(value);
    }).catch(e => { if (current) setError(shortError(e)); });
    return () => { current = false; };
  }, [api, binding, table, maskId, maskRevision, maskChannel, reviewEvent, objectPage]);
  const chooseTable = (next: string) => { setId(next); setPage(0); setSelected(null); setMaskId(""); setObjectPage(0); };
  const choose = async () => {
    if (!confirmed || busy || activePicker.current || !api.importSpotiflow) return;
    activePicker.current = true; setImporting(true); setError("");
    try {
      const receipt = await api.importSpotiflow(binding, model.trim());
      if (!alive.current || !receipt) return;
      if (!sameSpotPlane(receipt, binding)) throw new Error("The imported point table belongs to a different plane.");
      listRevision.current++;
      setTables(old => [receipt, ...old.filter(t => t.id !== receipt.id)]); chooseTable(receipt.id); setConfirmed(false);
    } catch (e) { if (alive.current) setError(shortError(e)); }
    finally { activePicker.current = false; if (alive.current) setImporting(false); }
  };
  const currentCounts = mask && counts && counts.result_id === mask.id && counts.revision_hash === mask.revision_hash &&
    counts.table.document_sha256 === table?.document_sha256 && counts.offset === objectPage * TABLE_PAGE ? counts : null;
  return <section className="research-panel spotiflow-panel" aria-label="Detected points">
    <h2>Detected points</h2>
    <p>{name} · {binding.width} × {binding.height} px · series {binding.series + 1}, T {binding.t + 1}, C {binding.c + 1}, Z {binding.z + 1}</p>
    <details open={!tables.length || undefined}><summary>Import Spotiflow CLI table</summary>
      <label>Model reported by producer <input aria-label="Spotiflow model" value={model} maxLength={80} onChange={e => setModel(e.target.value)} /></label>
      <label><input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} /> I confirm the CSV coordinates refer to this full source plane.</label>
      <button disabled={!confirmed || busy || importing || !api.importSpotiflow || !SPOT_MODEL_NAME.test(model.trim())} onClick={() => void choose()}>Import Spotiflow CSV…</button>
    </details>
    {error && <p role="alert">{error}</p>}
    {tables.length > 1 && <label>Point table <select value={id} onChange={e => chooseTable(e.target.value)}>{tables.map(t => <option key={t.id} value={t.id}>{t.model} · {t.point_count} points · {t.file_sha256.slice(0, 8)} · {t.id.slice(0, 8)}</option>)}</select></label>}
    {table && <><h3>{table.point_count.toLocaleString()} detected points</h3>
      <p>{table.model} · CSV SHA-256 {table.file_sha256.slice(0, 12)}</p>
      {row && <section aria-label={`Point ${row.point_id} measurements`}><h3>Point {row.point_id}</h3>
        <p>Detector probability {row.detector_probability ?? "unreported"} · Upstream intensity {row.upstream_intensity ?? "unreported"}</p>
        <p>Raw source value {row.raw_value ?? "unavailable"} at Y {row.pixel_y}, X {row.pixel_x}</p>
        <button disabled={busy} onClick={() => onLocate(row)}>Locate point</button></section>}
      {activeBatch && <><p>Y and X are zero-based pixel centres.</p>{table.point_count > OVERLAY_PAGE && <p>Overlay shows points {block + 1}–{block + activeBatch.rows.length}.</p>}
        <div className="spotiflow-coordinates"><table aria-label="Detected point coordinates"><thead><tr><th>Point</th><th>Y (px)</th><th>X (px)</th></tr></thead>
          <tbody>{activeBatch.rows.slice(page * TABLE_PAGE - block, (page + 1) * TABLE_PAGE - block).map(p => <tr key={p.point_id}>
            <td><button aria-label={`Select point ${p.point_id}`} aria-pressed={p.point_id === selected} disabled={busy} onClick={() => setSelected(p.point_id)}>{p.point_id}</button></td>
            <td>{p.y_text}</td><td>{p.x_text}</td></tr>)}</tbody></table></div>
        <Pager label="Detected points" size={TABLE_PAGE} total={table.point_count} page={page} onChange={n => { setPage(n); setSelected(null); }} />
      </>}
      <h3>Counts per object</h3>
      {masks.length ? <label>Reviewed mask <select aria-label="Reviewed mask" value={mask?.id ?? ""} disabled={busy} onChange={e => { setError(""); setMaskId(e.target.value); setObjectPage(0); }}>
        <option value="">Choose a mask revision</option>{masks.map(r => <option key={r.id} value={r.id}>{r.kind} · C {(r.selection?.c ?? 0) + 1} · {r.object_count} objects · {r.revision_hash.slice(0, 8)}</option>)}</select></label> :
        <p>Review a segmentation mask on this exact plane to count detections per object.</p>}
      {currentCounts && <><p>Detection C {currentCounts.point_channel + 1} · Mask C {currentCounts.label_channel + 1}</p><p>Background: {currentCounts.background_count} · Assigned: {currentCounts.point_count - currentCounts.background_count}</p>
        <table aria-label="Points per reviewed object"><thead><tr><th>Object</th><th>Points</th></tr></thead>
        <tbody>{currentCounts.rows.map(r => <tr key={r.object_id}><td>{r.object_id}</td><td>{r.spot_count}</td></tr>)}</tbody></table>
        <Pager label="Reviewed objects" total={currentCounts.total} size={TABLE_PAGE} page={objectPage} onChange={setObjectPage} /></>}
    </>}
  </section>;
}
