import { useLayoutEffect, useMemo, useState } from "react";
import { ArrowLeft, Check, Pencil, Redo2, Save, Undo2 } from "lucide-react";
import { focusChannels, type BoundaryPreview, type BoundaryReceipt, type FocusChannel, type MolecularWindowApi,
  type Molecule, type SavedComparison, type StudyComparisons, type TissueField, type TissueSection } from "../shared/molecular";
import { bytes, makeEdit, preferredFeature, sameMask, type Brush } from "./boundary";
import type { RunBoundaryTask } from "./BoundaryWorkspace";
import { FieldCanvas } from "./FieldCanvas";
import { DetectionList, FieldCounts, PointDetail } from "./FieldResults";
import { MarkerPicker } from "./MarkerPicker";

export type FieldStudy = {
  study: StudyComparisons | null;
  onRetained: () => Promise<StudyComparisons | null>;
  openSaved: (sha: string) => Promise<void>;
};

type Props = FieldStudy & {
  field: TissueField; data: TissueSection | SavedComparison; api: MolecularWindowApi;
  run: RunBoundaryTask; clearProblem: () => void; back: () => void; open: (id: string) => void;
};

export function FieldReview({ field, data, api, run, clearProblem, back, open, study, onRetained, openSaved }: Props) {
  const saved = data.kind === "comparison" ? data : undefined;
  const { token } = data;
  const base = useMemo(() => bytes(field.mask), [field]);
  const [history, setHistory] = useState<Uint8Array[]>(() => [saved ? bytes(saved.edit.mask) : base]);
  const [index, setIndex] = useState(0);
  const mask = history[index];
  const changed = !sameMask(mask, base);
  const [label, setLabel] = useState(() => 1+field.cells.findIndex(c => c.id === (saved?.edit.target ?? field.center)));
  const cell = field.cells[label-1];
  const [note, setNote] = useState(saved?.note ?? "");
  const [preview, setPreview] = useState<BoundaryPreview & { feature: string; focus_channel: FocusChannel }>();
  const [receipt, setReceipt] = useState<BoundaryReceipt>();
  const [inStudy, setInStudy] = useState(false);
  const [exported, setExported] = useState<BoundaryReceipt>();
  const [access, setAccess] = useState<Awaited<ReturnType<MolecularWindowApi["grantCounts"]>>>();
  const result = saved?.result ?? preview?.result;
  const compared = saved?.edit ?? preview;
  const [inspected, setInspected] = useState<number>();
  const activeLabel = result && inspected ? inspected : label;
  const active = field.cells[activeLabel-1];
  const [verified, setVerified] = useState(false);
  const dirty = !saved && !receipt && (changed || note.length > 0);
  const [channel, setChannel] = useState<FocusChannel>(saved?.edit.focus_channel ?? "DAPI");
  const [outlines, setOutlines] = useState(true);
  const [original, setOriginal] = useState(false);
  const [tool, setTool] = useState<Brush>("Inspect");
  const [radius, setRadius] = useState(4);
  const [transfer, setTransfer] = useState(saved?.edit.allow_transfer ?? false);
  const [notice, setNotice] = useState("");
  const [feature, setFeature] = useState(() => saved?.edit.feature ?? preferredFeature(field, label));
  const [selected, setSelected] = useState<Molecule>();
  const [showLow, setLow] = useState(false);
  const [mode, setMode] = useState<"marker" | "moved" | "off">(saved ? "moved" : "marker");
  const [tab, setTab] = useState<"counts" | "points">("counts");

  useLayoutEffect(() => {
    if (!saved) void api.setDraft(token,dirty).catch(() => setNotice("Reopen this section before editing."));
  }, [dirty, saved, api, token]);

  const catalog = useMemo(() => new Map(field.features.map(row => [row.id,row])), [field]);
  const markers = useMemo(() => {
    const counts = new Map(active.counts);
    return field.features.map((f,i) => ({ ...f, index: i, count: counts.get(i) ?? 0 }))
      .sort((a,b) => Number(b.kind === "Gene Expression") - Number(a.kind === "Gene Expression") || b.count - a.count);
  }, [active, field]);
  const marker = markers.find(m => m.id === feature)!;
  const updated = result?.cells.find(c => c.cell === active.id)?.features.find(f => f.feature === feature);
  const markerPoints = useMemo(() => field.molecules.filter(p => p[1] === marker.index), [field, marker]);
  const moved = useMemo(() => {
    if (!result) return [];
    const ids = new Set(result.changes.map(m => m.transcript));
    return field.molecules.filter(p => ids.has(p[0]));
  }, [result, field]);
  const points = useMemo(() => mode === "off" ? [] : mode === "moved" ? moved
    : markerPoints.filter(p => showLow || p[6] >= 20), [markerPoints, mode, moved, showLow]);
  const hasTransfer = useMemo(() => mask.some((c,i) => c === label && base[i] !== 0 && base[i] !== label),
    [mask, base, label]);
  const current = cell.id === field.center;
  const low = markerPoints.filter(p => p[6] < 20).length;
  const count = field.molecules.length.toLocaleString();
  function show(id: string) { setFeature(id); setSelected(undefined); setMode("marker"); }
  function choose(next: number) {
    if (result) {
      if (result.cells.some(c => c.cell === field.cells[next-1].id)) {
        setInspected(next); setSelected(undefined); setTool("Inspect"); setTab("counts");
      }
      return;
    }
    if (saved || changed || next === label) return;
    if (note) { setNotice("Clear the comparison note before switching cells."); return; }
    setLabel(next); setSelected(undefined); setNotice(""); clearProblem();
    setTool("Inspect"); setTransfer(false); setHistory([base]); setIndex(0);
  }
  function move(steps: Uint8Array[], at: number) {
    setHistory(steps); setIndex(at); setPreview(undefined); setReceipt(undefined); setExported(undefined); setInspected(undefined);
    setOriginal(false); setSelected(undefined); setTab("counts"); setNotice(""); clearProblem();
    if (mode === "moved") setMode("marker");
  }
  function commit(next: Uint8Array, message: string) {
    if (!sameMask(mask,next)) {
      const steps = [...history.slice(0,index+1),next].slice(-61);
      move(steps,steps.length-1);
    }
    setNotice(message);
  }
  function brush(next: Brush) {
    setTool(next); setNotice(""); setSelected(undefined);
    if (next !== "Inspect") { setOriginal(false); setOutlines(true); }
  }
  function inspect(point?: Molecule) {
    setSelected(point);
    if (point) { setTab("points"); setTool("Inspect"); }
  }
  function compare() {
    void run("Comparing counts", async () => {
      const next = await api.compareBoundary({ token, field_sha256: field.field_sha256,
        edit: makeEdit(cell.id, feature, channel, mask, transfer) });
      setPreview({ ...next, feature, focus_channel: channel }); setTab("counts"); setOriginal(false); brush("Inspect");
      setMode(next.result.changes.length ? "moved" : "marker");
    });
  }
  function save(retain: boolean) {
    if (!preview) return;
    void run("Checking original and saving", async () => {
      const request = { token, field_sha256: field.field_sha256, result_sha256: preview.result_sha256, note };
      const out = retain ? await api.retain(request) : await api.saveComparison(request);
      if (!out) return;
      setReceipt(out);
      setInStudy(retain);
      if (retain) await onRetained();
    });
  }
  const exportButton = <button type="button" onClick={() => void run("Exporting comparison", async () => {
    const out = await api.exportComparison(token);
    if (out) setExported(out);
  })}>Export JSON…</button>;
  const exportStatus = exported && <small role="status" title={"SHA-256 " + exported.sha256}>Exported {exported.name}</small>;
  async function leave() {
    if (dirty && !(await api.confirmLeave())) return;
    await api.setDraft(token,false);
    back();
  }

  return <div className="field-grid" data-center={field.center} data-saved={!!saved}>
    <section className="field-stage" aria-label="Field image">
      <div className="field-tools">
        {!saved && <button type="button" onClick={() => void leave()}><ArrowLeft size={15}/>Section</button>}
        <select aria-label="Focus channel" title={channel} value={channel} onChange={e => setChannel(e.target.value as FocusChannel)}>
          {focusChannels.map(name => <option key={name}>{name}</option>)}</select>
        <label className="mol-spots"><input type="checkbox" checked={outlines}
          onChange={e => setOutlines(e.target.checked)}/>Outlines</label>
        {changed && <div className="field-segments" role="group" aria-label="Displayed boundary">
          {["Original","Proposed"].map((name,i) => <button type="button" key={name}
            aria-pressed={original === (i===0)} onClick={() => { setOriginal(i===0); setTool("Inspect"); }}>{name}</button>)}
        </div>}
      </div>
      <FieldCanvas field={field} channel={channel} base={base} mask={original ? base : mask} label={activeLabel}
        tool={tool} radius={radius} transfer={transfer} outlines={outlines} points={points} selected={selected}
        select={inspect} selectCell={choose} commit={commit}/>
    </section>
    {!saved && active !== cell && <div className="field-paint">
      <div className="field-tools">
        <button type="button" onClick={() => choose(label)}>Return to {cell.id} to edit</button>
      </div>
      <div className="field-instruction">Inspecting {active.id}</div>
    </div>}
    {!saved && active === cell && cell.complete && <div className="field-paint">
      <div className="field-tools">
        <div className="field-segments" role="group" aria-label="Boundary tools">
          {(["Inspect", "Add", "Erase", "Restore"] as const).map(name => <button type="button" key={name}
            aria-pressed={tool === name} onClick={() => brush(name)}>{name}</button>)}
        </div>
        {tool !== "Inspect" && <select aria-label="Brush diameter" value={radius}
          onChange={e => setRadius(+e.target.value)}>
          {[0,1,2,4,8,12].map(r => <option key={r} value={r}>{2*r+1} px</option>)}
        </select>}
        <span className="field-zoom">
          <button type="button" title="Undo stroke" aria-label="Undo stroke" disabled={!index}
            onClick={() => move(history,index-1)}><Undo2 size={15}/></button>
          <button type="button" title="Redo stroke" aria-label="Redo stroke" disabled={index === history.length-1}
            onClick={() => move(history,index+1)}><Redo2 size={15}/></button>
        </span>
        {changed && <button type="button" onClick={() => {
          commit(base,""); setNote(""); setTransfer(false); brush("Inspect");
        }}>Reset</button>}
      </div>
      <div className="field-instruction">
        {tool === "Add" && <label className="mol-spots"><input type="checkbox" checked={transfer}
          disabled={hasTransfer} onChange={e => { setTransfer(e.target.checked); setNotice(""); }}/>
          Allow transfers from complete cells</label>}
        <span role="status">{notice || (tool === "Inspect"
          ? changed ? "Add, erase or restore pixels to refine the proposal." : "Select a cell or detection. Use Add or Erase along a cell edge."
          : tool === "Restore" ? "Paint to restore the original labels."
          : tool === "Erase" ? "Paint inward from the edge. Removed pixels become unassigned."
          : "Paint outward from the selected cell.")}</span>
      </div>
    </div>}
    <aside className="mol-panel field-inspector mol-xenium" aria-label="Boundary review">
      <div className="field-context">
        {changed || saved ? <h3>{active.id}</h3> :
          <label>Cell <select aria-label="Selected cell" value={label} onChange={e => choose(+e.target.value)}>
            {field.cells.map((c,i) => <option key={c.id} value={i+1}>{c.id}{c.complete ? "" : " (partial)"}</option>)}
          </select></label>}
        <small>{count} field detections</small>
      </div>
      {active !== cell && <small>Neighbour of the edited cell {cell.id}</small>}
      {!cell.complete && <div className="mol-detail">
        Partial cell. Counts and edits need the entire mask.
        {!current && !saved && <button type="button" onClick={() => open(cell.id)}>Centre field on cell</button>}
      </div>}
      {saved && <div className="field-evidence">
        <strong>Counts recomputed from saved data</strong>
        {saved.note && <p>{saved.note}</p>}
        {verified && <span role="status"><Check size={14}/> Original section and field verified</span>}
        {(!verified || saved.study_id) && <div className="field-save-actions">
          {!verified && <button type="button" onClick={() => void run("Checking original", async () => {
            setVerified(await api.verifyOriginal(token));
          })}>Verify with original ZIP…</button>}
          {saved.study_id && exportButton}
        </div>}
        {exportStatus}
      </div>}
      {!changed && !saved && note && <div className="field-evidence">
        <p>Unsaved note. Redo the edit to compare and save.</p>
        <p>{note}</p>
        <button type="button" onClick={() => setNote("")}>Clear note</button>
      </div>}
      {changed && !saved && <div className="field-evidence">
        {preview ? <>
          <input aria-label="Comparison note" type="text" placeholder="Why change this boundary? (optional)"
            value={note} maxLength={480} onChange={e => { setNote(e.target.value); setReceipt(undefined); setExported(undefined); }}/>
          {receipt ? <>
            <span role="status" title={"SHA-256 "+receipt.sha256}><Check size={14}/> Saved {inStudy ? "in " : ""}{receipt.name}</span>
            {inStudy && study?.items.some(item => item.content_sha256 === receipt.content_sha256) &&
              <div className="field-save-actions">
                {exportButton}
                <button type="button" onClick={() => void openSaved(receipt.content_sha256)}>Open saved comparison</button>
              </div>}
            {exportStatus}
          </> : study ? <>
            <div className="field-save-actions">
              <button type="button" className="field-primary" onClick={() => save(true)}><Save size={15}/>Save in study</button>
              <button type="button" onClick={() => save(false)}>Save JSON…</button>
            </div>
            <small>Includes the field image, detections and both masks in {study.title}.</small>
          </> : <button type="button" className="field-primary" onClick={() => save(false)}><Save size={15}/>Save comparison…</button>}
        </> : <button className="field-primary" type="button" onClick={compare}>Compare counts</button>}
      </div>}
      <div className="field-feature">
        <MarkerPicker features={markers} chosen={marker} onChange={show}/>
        {cell.complete && <div className="field-count"><small>Q ≥ 20</small>
          <strong>{marker.count}{result && " → "+(updated?.after ?? marker.count)}</strong></div>}
      </div>
      {marker.kind !== "Gene Expression" && <small>{marker.kind}</small>}
      {compared && (compared.feature !== feature || compared.focus_channel !== channel) && <small>
        Compared with {catalog.get(compared.feature)?.label} on {compared.focus_channel}
      </small>}
      <div className="field-context">
        <select aria-label="Detection overlay" value={mode} onChange={e => {
          setMode(e.target.value as typeof mode); setSelected(undefined);
        }}>
          <option value="marker">Selected feature</option>
          {result && <option value="moved">Moved detections</option>}
          <option value="off">Hide detections</option>
        </select>
        {mode === "marker" && <label className="mol-spots"><input type="checkbox" checked={showLow}
          onChange={e => { setLow(e.target.checked); setSelected(undefined); }}/>Below Q20 ({low})</label>}
      </div>
      {mode !== "off" && <div className="mol-key field-key">
        <span className="counted"><i/>Selected cell</span><span className="other"><i/>Other cell</span>
        <span className="outside"><i/>Outside</span>
        {(showLow || mode === "moved") && <span className="low"><i/>Below Q20</span>}
      </div>}
      {result && <div className="field-impact" role="status">
        <strong>{moved.length} moved</strong>
        <span>{result.changed_pixels} pixels changed</span>
        <small>{moved.filter(p => p[6]>=20).length} at Q ≥ 20, {moved.filter(p => p[6]<20).length} excluded</small>
      </div>}
      <div className="field-segments" role="group" aria-label="Review details">
        <button type="button" aria-pressed={tab === "counts"} onClick={() => setTab("counts")}>Counts</button>
        <button type="button" aria-pressed={tab === "points"} onClick={() => setTab("points")}>
          Detections ({points.length})</button>
      </div>
      {tab === "points" ? <>
        {selected && <PointDetail field={field} point={selected} proposal={mask}/>}
        <DetectionList key={mode+"/"+feature} field={field} points={points} proposal={mask}
          selected={selected} select={inspect}/>
      </> : result ? <FieldCounts result={result} field={field} catalog={catalog} active={active.id}
        choose={choose} feature={feature} show={show}/> : <>
          {cell.complete && <div className="field-metrics">
            <strong>Original cell</strong>
            <span>{(cell.area_px*field.pixel_size**2).toFixed(2)} µm²</span>
            <span>{markers.reduce((sum,g) => sum+(g.kind === "Gene Expression" ? g.count : 0),0).toLocaleString()} gene detections at Q ≥ 20</span>
          </div>}
          <div className="field-results" aria-label={cell.complete ? "Most abundant genes in cell" : "Complete cells"}>
            {cell.complete ? markers.filter(m => m.count && m.kind === "Gene Expression").slice(0,12).map(m =>
              <button key={m.id} type="button" aria-pressed={m === marker} onClick={() => show(m.id)}>
                <span>{m.label}</span><span>{m.count}</span></button>)
              : field.cells.map((c,i) => c.complete && <button key={c.id} type="button" onClick={() => choose(i+1)}>
                <span>{c.id}</span><Pencil size={14} aria-hidden/></button>)}
          </div>
        </>}
      {saved?.study_id && <div className="field-saved">
        <details>
          <summary>Assistant access</summary>
          <p>Share only this field’s Q20 totals and movement counts for one hour. No images, cell IDs, molecule IDs, coordinates or notes.</p>
          <button type="button" onClick={() => void run("Creating access bundle", async () => {
            const grant = await api.grantCounts(token);
            if (grant) setAccess(grant);
          })}>Create private access…</button>
          {access && <small role="status" title={access.policy_sha256}>Created {access.name}. Expires at {new Date(access.expires_at).toLocaleTimeString()}. Connect a local client using mcp-config.json. Manage in the Agent workspace.</small>}
        </details>
      </div>}
    </aside>
  </div>;
}
