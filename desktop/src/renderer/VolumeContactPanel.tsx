import { ChevronDown, Crosshair, Download } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Vec3 } from "./mpr-reslice";
import type { RegionExecute } from "./VolumeRegionPanel";
import type { VolumeLabelPayload } from "./volume-label-display";
import {
  checkMeasurements, checkPreview, checkSave, contactBinding, inside, MAX_BRUSH_POINTS,
  type Edit, type Measurements, type Preview, type SphereEdit,
} from "./volume-contact-data";
import "./VolumeContactPanel.css";

export type StrokeController = {
  payload: VolumeLabelPayload;
  points: Vec3[];
  from: number;
  radius: number;
  drawing: boolean;
  finish: (points: Vec3[] | null, reason?: string) => void;
};

export type CorrectionOutline = { payload: VolumeLabelPayload; sphere: SphereEdit };

export type PendingCorrection = { identity: string; draft: Draft; data: Measurements };

type Props = {
  host?: HTMLElement | null;
  payload: VolumeLabelPayload;
  execute: RegionExecute;
  selectedLabel: number | null;
  onLocate: (label: number, sourceXYZ: Vec3) => void;
  onCorrected?: (id: string, revision: string) => void;
  getCrosshair?: () => Vec3 | null;
  onCenter?: (point: Vec3, resume: PendingCorrection, needsDetail: boolean) => void;
  resume?: PendingCorrection | null;
  onBrush?: (brush: StrokeController | null) => void;
  onShowSlices?: () => void;
  slicesVisible?: boolean;
  onOutline?: (outline: CorrectionOutline | null) => void;
};
type Draft = { from: string; to: string; start: string[]; stop: string[]; sphere: boolean; brush?: Vec3[]; radius: string };
type Mode = "Contacts" | "Objects" | "Correct labels";
const pageSize = 20;
const axes = ["X", "Y", "Z"];
const measure = new Intl.NumberFormat(undefined, { maximumSignificantDigits: 7 });

function voxelBox(point: Vec3) {
  return { start: point.map(String), stop: point.map(v => String(v + 1)) };
}

function physicalRadius(text: string) {
  const radius = Number(text);
  return Number.isFinite(radius) && radius > 0 && /^(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(text)
    ? radius : null;
}

function readSphere(draft: Draft, payload: VolumeLabelPayload): SphereEdit | null {
  const center = draft.start.map(value => /^\d+$/.test(value) ? Number(value) : NaN);
  const radius = physicalRadius(draft.radius);
  if (payload.unit === "pixel" || !inside(center, payload) || radius === null) return null;
  return { center_source_xyz: center, radius, unit: payload.unit };
}

function parseEdit(draft: Draft, payload: VolumeLabelPayload, data: Measurements): Edit {
  const parse = (value: string) => /^\d+$/.test(value) ? Number(value) : NaN;
  const from_label = parse(draft.from), to_label = parse(draft.to);
  if ([from_label, to_label].some(id => id !== 0 && !data.objects.some(obj => obj.label === id))) {
    throw new Error("Enter two existing label IDs or use 0 for background.");
  }
  if (from_label === to_label) throw new Error("Choose two different labels.");
  if (draft.brush) {
    const radius = physicalRadius(draft.radius);
    if (payload.unit === "pixel" || radius === null) throw new Error("Choose a positive physical radius.");
    if (!draft.brush.length || draft.brush.length > MAX_BRUSH_POINTS || !draft.brush.every(point => inside(point, payload))) {
      throw new Error("Draw a stroke or add a crosshair point inside the result.");
    }
    return { from_label, to_label, points_source_xyz: draft.brush, radius, unit: payload.unit };
  }
  if (draft.sphere) {
    const sphere = readSphere(draft, payload);
    if (!sphere) throw new Error("Choose a voxel center inside the result and a positive physical radius.");
    return { from_label, to_label, ...sphere };
  }
  const start_xyz = draft.start.map(parse) as Vec3, stop_xyz = draft.stop.map(parse) as Vec3;
  if (!inside(start_xyz, payload) || !inside(stop_xyz.map(v => v - 1), payload) ||
      start_xyz.some((v, i) => v >= stop_xyz[i])) {
    throw new Error("Use whole source coordinates within the result. Each stop must be greater than its start.");
  }
  return { from_label, to_label, start_xyz, stop_xyz };
}

function gridIdentity(payload: VolumeLabelPayload) {
  // A crop may move while the same complete retained grid stays selected.
  const identity = [contactBinding(payload), payload.unit, payload.source_offset_xyz, payload.dimensions_xyz, payload.affine_4x4];
  return JSON.stringify(identity);
}

function outsideDetail(sphere: SphereEdit, payload: VolumeLabelPayload) {
  const bounds = payload.region?.source_extent_xyzxyz;
  if (!bounds) return false;
  return sphere.center_source_xyz.some((v, i) => {
    const start = payload.source_offset_xyz[i];
    const end = start + payload.dimensions_xyz[i] - 1;
    const reach = Math.floor(sphere.radius / payload.spacing_xyz[i] * (1 + 1e-6));
    return Math.max(start, v - reach) < bounds[2*i] || Math.min(end, v + reach) > bounds[2*i+1];
  });
}

export function VolumeContactPanel(props: Props) {
  const identity = gridIdentity(props.payload);
  return <BoundContacts key={identity} {...props} resume={props.resume?.identity === identity ? props.resume : null} />;
}

function BoundContacts({ host, payload, resume, execute, onLocate, onCorrected, selectedLabel, getCrosshair, onCenter, onOutline,
  onBrush, onShowSlices, slicesVisible = true }: Props) {
  const panelId = useId();
  const [open, setOpen] = useState(Boolean(resume));
  const [data, setData] = useState<Measurements | undefined>(resume?.data);
  const [mode, setMode] = useState<Mode>(resume ? "Correct labels" : "Contacts");
  const [filter, setFilter] = useState("");
  const [page, setPage] = useState(0);
  const [draft, setDraft] = useState<Draft | undefined>(resume?.draft);
  const [drawing, setDrawing] = useState(false);
  const [preview, setPreview] = useState<Preview>();
  const [busy, setBusy] = useState("");
  const [feedback, setFeedback] = useState("");
  const [error, setError] = useState("");
  const ticket = useRef(0);
  const previewTicket = useRef<number | undefined>(undefined);
  useLayoutEffect(() => () => { ticket.current++; }, []);
  useLayoutEffect(() => {
    setDrawing(false);
    setPreview(undefined);
    if (previewTicket.current === ticket.current) {
      ticket.current++;
      setBusy("");
    }
  }, [selectedLabel]);

  useLayoutEffect(() => {
    if (!onOutline || !open || mode !== "Correct labels" || !draft?.sphere) return;
    const sphere = readSphere(draft, payload);
    if (!sphere) return;
    onOutline({ payload, sphere });
    return () => onOutline(null);
  }, [open, draft, mode, payload, onOutline]);

  // A preview belongs to one exact stroke. Stop listening before accepting
  // another gesture, switching revisions, or publishing a pending correction.
  useLayoutEffect(() => {
    if (!open || mode !== "Correct labels" || !draft?.brush || !slicesVisible || busy) {
      setDrawing(false);
    }
  }, [open, mode, draft, slicesVisible, busy]);
  useLayoutEffect(() => {
    if (!onBrush || !open || mode !== "Correct labels" || !draft?.brush || !slicesVisible) return;
    let current = true;
    onBrush({
      payload, points: draft.brush, radius: physicalRadius(draft.radius) ?? 0,
      from: /^\d+$/.test(draft.from) ? Number(draft.from) : -1,
      drawing: drawing && !busy,
      finish(points, reason) {
        if (!current || !drawing || busy) return;
        current = false;
        setDrawing(false);
        if (points) {
          if (points.length && points.length <= MAX_BRUSH_POINTS && points.every(point => inside(point, payload))) {
            edit({ brush: points });
          } else setError("The stroke must stay inside the loaded labels.");
        } else if (reason) setError(reason);
      },
    });
    return () => { current = false; onBrush(null); };
  }, [onBrush, payload, open, mode, draft, drawing, slicesVisible, busy]);

  function clear() {
    setPreview(undefined);
    setFeedback("");
    setError("");
  }

  async function request(message: string, operation: string, params: Record<string, unknown>, accept: (value: unknown) => void) {
    const id = ++ticket.current;
    if (operation === "volume_relabel_preview") previewTicket.current = id;
    clear();
    setBusy(message);
    try {
      const value = await execute(operation, { ...contactBinding(payload), ...params });
      if (ticket.current === id) accept(value);
    } catch (reason) {
      if (ticket.current === id) setError(reason instanceof Error ? reason.message : "The worker could not verify these labels.");
    } finally {
      if (previewTicket.current === id) previewTicket.current = undefined;
      if (ticket.current === id) setBusy("");
    }
  }

  function scan() {
    void request("Checking the complete label grid…", "volume_contacts", {}, response => {
      const result = checkMeasurements(response, payload);
      setData(result);
      if (!result.contacts.length) setMode("Objects");
    });
  }

  function exportTable() {
    void request("Preparing CSV…", "volume_contacts_export", {}, response => {
      const receipt = response as { cancelled: boolean; filename?: string };
      if (receipt?.cancelled === true) return;
      if (receipt?.cancelled !== false || typeof receipt.filename !== "string" || !receipt.filename || /[/\\]/.test(receipt.filename)) {
        throw new Error("Could not confirm the CSV export.");
      }
      setFeedback("Exported " + receipt.filename);
    });
  }

  function show(next: Mode) {
    clear();
    setMode(next);
    setPage(0);
    if (next === "Correct labels" && data?.objects.length) {
      const obj = data.objects.find(row => row.label === selectedLabel) ?? data.objects[0];
      setDraft({ from: String(obj.label), to: "0", ...voxelBox(obj.anchor_xyz),
        sphere: false, radius: String(Math.max(...payload.spacing_xyz)) });
    }
  }

  function edit(change: Partial<Draft>) {
    setDrawing(false);
    clear();
    if (draft) setDraft({ ...draft, ...change });
  }

  function chooseShape(sphere: boolean) {
    if (!draft || (!draft.brush && draft.sphere === sphere)) return;
    const point = sphere ? getCrosshair?.() : draft.start.map(v => /^\d+$/.test(v) ? Number(v) : NaN);
    edit({ sphere, brush: undefined, ...(inside(point, payload) ? voxelBox(point) : {}) });
  }

  function draw() {
    if (!draft || !physicalRadius(draft.radius)) {
      setError("Choose a positive physical radius.");
      return;
    }
    clear();
    onShowSlices?.();
    setDrawing(true);
  }

  function appendPoint() {
    if (!draft?.brush) return;
    const point = getCrosshair?.();
    if (!inside(point, payload)) {
      setError("Position the crosshair inside the label result.");
      return;
    }
    if (draft.brush.at(-1)?.every((n, i) => n === point[i])) {
      setError("Move the crosshair before adding another point.");
      return;
    }
    setDrawing(false);
    edit({ brush: [...draft.brush, point] });
  }

  function usePoint() {
    const point = getCrosshair?.();
    clear();
    if (inside(point, payload)) edit(voxelBox(point));
    else setError("Move the crosshair to a source voxel inside this result.");
  }

  function jumpToCenter() {
    if (!draft || !data) return;
    const region = readSphere(draft, payload);
    if (!region) setError("Choose a voxel center inside the result and a positive physical radius.");
    else {
      onOutline?.({ payload, sphere: region });
      onCenter?.(region.center_source_xyz, { identity: gridIdentity(payload), draft, data }, outsideDetail(region, payload));
    }
  }

  function correct(save: boolean) {
    if (!data || !draft || !onCorrected || busy) return;
    let change: Edit;
    try {
      change = parseEdit(draft, payload, data);
      if ("center_source_xyz" in change) onOutline?.({ payload, sphere: change });
    } catch (reason) {
      setPreview(undefined);
      setError((reason as Error).message);
      return;
    }
    if (save) {
      if (!preview) return;
      void request("Saving a new result…", "volume_relabel", {
        ...change, output_sha256: preview.output_sha256,
        ...(preview.edit_sha256 && { edit_sha256: preview.edit_sha256 }),
      }, value => {
        const saved = checkSave(value, data.binding, preview);
        setFeedback("Saved revision " + saved.revision_hash.slice(0, 8));
        onCorrected(saved.result_id, saved.revision_hash);
      });
    } else {
      void request("Checking the correction…", "volume_relabel_preview", change, value => {
        setPreview(checkPreview(value, data, change, payload));
      });
    }
  }

  const unit = payload.unit === "um" ? "µm" : payload.unit === "pixel" ? "px" : payload.unit;
  const id = /^\d+$/.test(filter) ? Number(filter) : NaN;
  const rows = mode === "Contacts"
    ? (filter ? data?.contacts.filter(row => row.a === id || row.b === id) : data?.contacts)
    : (filter ? data?.objects.filter(row => row.label === id) : data?.objects);
  const sphere = draft?.sphere ? readSphere(draft, payload) : null;
  const removesLabel = preview && draft && data?.objects.some(row =>
    row.label === Number(draft.from) && row.voxels === preview.changed_voxels);
  const start = page * pageSize;
  const locate = (label: number, point: Vec3, other?: number) => {
    const name = `Locate object ${label}` + (other ? ` next to ${other}` : "");
    return <button type="button" aria-label={name} title={name + " at " + point.join(", ")}
      className={selectedLabel === label ? "is-selected" : ""} onClick={() => onLocate(label, point)}>
      <Crosshair aria-hidden="true" />{label}
    </button>;
  };
  // Keep the draft and request guards in one component even when the user
  // switches inspector tabs, hides the inspector, or moves it off this window.
  const panel = <section className="volume-contact-panel" aria-label="Object contacts">
    <button type="button" className="volume-contact-toggle" aria-expanded={open} aria-controls={panelId}
      disabled={Boolean(busy)} onClick={() => {
        clear();
        if (!open && !data) scan();
        setOpen(!open);
      }}>
      <ChevronDown aria-hidden="true" />Object contacts
    </button>
    {open && data && <span className="volume-contact-summary">
      {data.objects.length.toLocaleString()} {data.objects.length === 1 ? "object" : "objects"}, {data.contacts.length.toLocaleString()} {data.contacts.length === 1 ? "pair" : "pairs"} in the complete result
    </span>}
    <div id={panelId} hidden={!open} aria-busy={Boolean(busy)}>
      {open && data && <>
        <fieldset className="volume-contact-tools" disabled={Boolean(busy)} aria-label="Contact controls">
          <div className="raw-volume-segment">
            {(["Contacts", "Objects", "Correct labels"] as const).map(name =>
              (name !== "Correct labels" || (onCorrected && data.objects.length > 0)) &&
              <button key={name} type="button" aria-pressed={name === mode}
                onClick={() => { if (name !== mode) show(name); }}>{name}</button>)}
          </div>
          {mode !== "Correct labels" && data.objects.length > 0 && <>
            <input type="search" aria-label="Filter by label ID" placeholder="Label ID" inputMode="numeric" maxLength={10}
              value={filter} onChange={e => { setFilter(e.target.value.trim()); setPage(0); }} />
            {selectedLabel && <button type="button" onClick={() => { setFilter(String(selectedLabel)); setPage(0); }}>
              Show {selectedLabel}
            </button>}
            <button type="button" className="volume-contact-export" onClick={exportTable}
              title="Export all object volumes and contacts for this result">
              <Download aria-hidden="true" />Export CSV…
            </button>
          </>}
        </fieldset>
        {mode === "Correct labels" && draft ? <>
          <p>Only the source label changes in a new result. Use 0 for background.</p>
          <fieldset disabled={Boolean(busy)} className="volume-contact-editor" aria-label={draft.brush ? "Correction brush" : draft.sphere ? "Correction sphere" : "Correction box"}>
            {payload.unit !== "pixel" && <div role="group" aria-label="Correction shape" className="raw-volume-segment">
              <button type="button" aria-pressed={!draft.sphere && !draft.brush} onClick={() => chooseShape(false)}>Box</button>
              <button type="button" aria-pressed={draft.sphere} onClick={() => chooseShape(true)}>Sphere</button>
              {onBrush && <button type="button" aria-pressed={Boolean(draft.brush)} onClick={() => {
                if (!draft.brush) edit({ sphere: false, brush: [] });
              }}>Brush</button>}
            </div>}
            <div className="volume-contact-labels">
              <label>From label<input inputMode="numeric" value={draft.from} onChange={e => edit({ from: e.target.value })} /></label>
              <label>To label<input inputMode="numeric" value={draft.to} onChange={e => edit({ to: e.target.value })} /></label>
            </div>
            {draft.brush ? <div className="volume-contact-brush">
              <label>Radius ({unit})<input inputMode="decimal" value={draft.radius}
                onChange={e => edit({ radius: e.target.value })} /></label>
              <button type="button" aria-pressed={drawing} onClick={() => drawing ? setDrawing(false) : draw()}>
                {drawing ? "Cancel drawing" : draft.brush.length ? "Redraw stroke" : "Draw on slices"}
              </button>
              <div className="volume-contact-actions volume-stroke-actions">
                {getCrosshair && <button type="button" className="volume-contact-add" disabled={drawing || draft.brush.length >= MAX_BRUSH_POINTS}
                  onClick={appendPoint}>Add crosshair point</button>}
                <button type="button" disabled={drawing || !draft.brush.length}
                  onClick={() => edit({ brush: draft.brush!.slice(0, -1) })}>Undo point</button>
                <button type="button" disabled={drawing || !draft.brush.length}
                  onClick={() => edit({ brush: [] })}>Clear stroke</button>
              </div>
              <output>{drawing ? "Drag on a slice, then release. Escape cancels." : draft.brush.length
                ? `${draft.brush.length} ${draft.brush.length === 1 ? "point" : "points"} · Last XYZ ${draft.brush.at(-1)!.join(", ")}`
                : "Start a stroke or add a point at the crosshair."}</output>
            </div> : draft.sphere ? <div className="volume-contact-coordinates">
              {axes.map((axis, i) => <label key={axis}>{axis} center<input inputMode="numeric" value={draft.start[i]}
                onChange={e => edit({ start: draft.start.with(i, e.target.value) })} /></label>)}
              <label className="volume-contact-radius">Radius ({unit})<input inputMode="decimal" value={draft.radius}
                onChange={e => edit({ radius: e.target.value })} /></label>
            </div> : <div className="volume-contact-coordinates">
              {(["start", "stop"] as const).map(edge => axes.map((axis, i) =>
                <label key={axis + edge}>{axis} {edge}<input inputMode="numeric" value={draft[edge][i]}
                  onChange={e => edit({ [edge]: draft[edge].with(i, e.target.value) })} /></label>
              ))}
            </div>}
            <div className="volume-contact-actions">
              {getCrosshair && !draft.brush && <button type="button" onClick={usePoint}>Use crosshair</button>}
              {draft.sphere && onCenter && <button type="button" onClick={jumpToCenter}>Go to center</button>}
              <button type="button" className="volume-contact-preview" disabled={Boolean(draft.brush && (drawing || !draft.brush.length))} onClick={() => correct(false)}>Preview correction</button>
              {preview && <button type="button" className="volume-contact-save" onClick={() => correct(true)}>Save new result</button>}
            </div>
          </fieldset>
          {preview && <p role="status">
            <strong>{preview.changed_voxels.toLocaleString()} {preview.changed_voxels === 1 ? "voxel" : "voxels"}</strong> will change from {draft.from} to {draft.to}.
            {removesLabel && <strong> This removes label {draft.from} from the new result.</strong>}
          </p>}
          {sphere && outsideDetail(sphere, payload) && <p role="status">
            <strong>Part of this sphere is outside the loaded labels.</strong> Use Go to center to load detail.
            Preview and save include matching voxels beyond the view.
          </p>}
          {draft.brush && payload.region && draft.brush.some(point => outsideDetail({
            center_source_xyz: point, radius: physicalRadius(draft.radius) ?? 0, unit: payload.unit,
          }, payload)) && <p role="status"><strong>This stroke may reach beyond the loaded detail.</strong> Preview and save cover the entire label result.</p>}
          <p>{draft.brush
            ? "Gold marks matching samples. The brush extends through adjacent slices. Preview counts native voxels in 3D."
            : draft.sphere
            ? "Only voxel centers inside or on the sphere count. Center coordinates start at zero."
            : "Source voxel indices, zero-based, stops excluded."} {axes.map((name, i) =>
            name + " " + payload.source_offset_xyz[i] + " to " + (payload.source_offset_xyz[i] + payload.dimensions_xyz[i] - 1)).join(", ")}.</p>
        </> : rows && <>
          {mode === "Contacts" && <p>Area sums shared voxel faces. Choose a label to locate its side of the contact.</p>}
          {mode === "Objects" && data.objects.length > 0 && <p>Each label ID counts once, including disconnected pieces.</p>}
          {payload.unit === "pixel" && <p>Uncalibrated grid. Measurements are in pixel units.</p>}
          {!rows.length ? <p role="status">{filter ? "No matching rows." : !data.objects.length ?
            "This result has no foreground objects." : "No objects share a voxel face."}</p> : <>
            <div className="volume-contact-table" key={mode + filter + page}>
              <table className={mode === "Contacts" ? "is-pairs" : ""} aria-label={mode === "Contacts" ? "Shared faces" : "Object volumes"}>
                <thead><tr>{mode === "Contacts" ? <>
                  <th scope="col">Label A</th><th scope="col">Label B</th><th scope="col">Faces (X, Y, Z)</th><th scope="col">Area ({unit}²)</th>
                </> : <>
                  <th scope="col">Label</th><th scope="col">Voxels</th><th scope="col">Volume ({unit}³)</th>
                </>}</tr></thead>
                <tbody>{rows.slice(start, start + pageSize).map(row => "a" in row ?
                  <tr key={row.a + "-" + row.b}>
                    <td>{locate(row.a, row.anchor_a_xyz, row.b)}</td><td>{locate(row.b, row.anchor_b_xyz, row.a)}</td>
                    <td>{row.faces_xyz.join(", ")}</td><td title={String(row.area)}>{measure.format(row.area)}</td>
                  </tr> :
                  <tr key={row.label}>
                    <td>{locate(row.label, row.anchor_xyz)}</td><td>{row.voxels.toLocaleString()}</td>
                    <td title={String(row.volume)}>{measure.format(row.volume)}</td>
                  </tr>)}</tbody>
              </table>
            </div>
            {rows.length > pageSize && <div className="volume-contact-pages">
              <button type="button" disabled={!page} onClick={() => setPage(page - 1)}>Previous</button>
              <span role="status">{start + 1}–{Math.min(rows.length, start + pageSize)} of {rows.length}</span>
              <button type="button" disabled={start + pageSize >= rows.length} onClick={() => setPage(page + 1)}>Next</button>
            </div>}
          </>}
        </>}
      </>}
      {busy && <p role="status">{busy}</p>}
      {feedback && <p role="status">{feedback}</p>}
      {error && <p role="alert">{error} {!data && <button type="button" onClick={scan}>Retry</button>}</p>}
    </div>
  </section>;
  return host ? createPortal(panel, host) : panel;
}
