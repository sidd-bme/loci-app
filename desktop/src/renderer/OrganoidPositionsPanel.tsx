import { useZooSetupChange } from "./model-zoo/setup-change";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ResearchSelection, ResearchSource } from "../shared/research-contracts";
import {
  checkedOrganoidPositionsRequest, matchesOrganoidPositionsRequest, organoidPositionsTarget,
  ORGANOID_POSITIONS_ARCHIVE, ORGANOID_POSITIONS_MAX_DEPTH, ORGANOID_POSITIONS_MAX_SIDE,
  ORGANOID_POSITIONS_MIN_SIDE, ORGANOID_POSITIONS_TASK_PREFIX,
  type OrganoidPosition, type OrganoidPositionsApi, type OrganoidPositionsPreview, type OrganoidPositionsRequest,
  type OrganoidPositionsSet, type OrganoidPositionsStatus, type OrganoidPositionsSummary,
} from "../shared/organoid-positions";
import "./OrganoidPositionsPanel.css";

const positionsPerPage = 20;
const regionFields = ["x", "y", "width", "height", "z", "z_stop"] as const;
type RegionField = typeof regionFields[number];
type RegionFields = Record<RegionField, string>;
type ReviewedPreview = { data: OrganoidPositionsPreview; request: OrganoidPositionsRequest };
type Activity = "download" | "weights" | "preview" | "save" | "open";
interface PreviewOwner { scope: string; key: string }

interface Props {
  api: OrganoidPositionsApi;
  source: ResearchSource;
  view: ResearchSelection;
  viewScope: string;
  locked: boolean;
  canNavigate: boolean;
  drawing: boolean;
  onPreview: (request: OrganoidPositionsRequest, key: string) => Promise<OrganoidPositionsPreview | null>;
  onCancel: (key: string) => Promise<boolean>;
  onDraw: () => void;
  onAxis: (axis: "t" | "c", index: number) => void;
  onLocate: (request: OrganoidPositionsRequest, point: OrganoidPosition) => string | null;
  onClearFocus: () => void;
  onActivate: () => void;
  onRegionChange: (scope: string, value: Pick<ResearchSelection, "x" | "y" | "width" | "height"> | null) => void;
}

function format(value: number) { return Number(value.toPrecision(8)).toString(); }

function regionDefaults(target: OrganoidPositionsRequest): RegionFields {
  const { x, y, width, height, z, z_stop } = target.selection;
  return { x: String(x), y: String(y), width: String(width), height: String(height), z: String(z + 1), z_stop: String(z_stop) };
}

function prepareRequest(target: OrganoidPositionsRequest, fields: RegionFields, dimensions: NonNullable<ResearchSource["metadata"]["dimensions"]>) {
  const s = target.selection;
  const values = regionFields.map(k => fields[k].trim() ? Number(fields[k]) : NaN);
  const [x, y, width, height, firstZ, z_stop] = values;
  try {
    const selection = { ...s, x, y, width, height, z: firstZ - 1, z_stop };
    const request = checkedOrganoidPositionsRequest({ ...target, selection });
    if (x + width > dimensions.x || y + height > dimensions.y || z_stop > dimensions.z)
      return "Keep the region inside the source image.";
    return request;
  } catch {
    return "Choose 32–256 pixels across X and Y and 2–32 Z sections.";
  }
}

function PreviewSection({ preview }: { preview: OrganoidPositionsPreview }) {
  const { index, image, points } = preview;
  const z = index;
  const section = points.filter(point => point.z === z);
  return <figure className="organoid-position-figure" data-testid="organoid-positions-preview">
    <img src={image} alt={`Raw nuclear channel with predicted centers at Z ${z + 1}`} />
    <figcaption>Raw section at Z {z + 1}. {section.length} {section.length === 1 ? "center" : "centers"} on this section.</figcaption>
  </figure>;
}

export function OrganoidPositionsPanel({
  api, source, view, viewScope, locked, canNavigate, drawing, onDraw, onPreview, onCancel, onAxis, onLocate, onClearFocus, onActivate, onRegionChange,
}: Props) {
  const binding = useMemo(() => ({ source_id: source.id, source_sha256: source.sha256 }), [source.id, source.sha256]);
  const [status, setStatus] = useState<OrganoidPositionsStatus | null>(null);
  const [sets, setSets] = useState<OrganoidPositionsSummary[]>([]);
  const [chosenId, setChosenId] = useState("");
  const [editingRegion, setEditingRegion] = useState(false);
  const [loaded, setLoaded] = useState<OrganoidPositionsSet | null>(null);
  const [preview, setPreview] = useState<ReviewedPreview | null>(null);
  const [settings, setSettings] = useState<{ scope: string; fields: RegionFields } | null>(null);
  const [activity, setActivity] = useState<Activity | null>(null);
  const [statusCheck, setStatusCheck] = useState(0);
  useZooSetupChange("organoidtracker-2", activity !== null, () => setStatusCheck(n => n + 1));
  const [cancelling, setCancelling] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [page, setPage] = useState(0);
  const [selectedRow, setSelectedRow] = useState<number | null>(null);
  const owner = useRef<PreviewOwner | null>(null);
  const mounted = useRef(false);
  const latest = useRef({ api, viewScope, canNavigate });
  latest.current = { api, viewScope, canNavigate };

  function releaseOwner() {
    const current = owner.current;
    owner.current = null;
    if (current) void api.revokeOrganoidPositionsPreview?.(current.key).catch(() => undefined);
  }

  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      releaseOwner();
      onClearFocus();
    };
  }, [api, onClearFocus]);

  useLayoutEffect(() => {
    if (owner.current && (owner.current.scope !== viewScope || !canNavigate)) {
      releaseOwner();
      setPreview(null);
      setSelectedRow(null);
      onClearFocus();
    }
  }, [viewScope, canNavigate, api, onClearFocus]);

  useEffect(() => {
    let current = true;
    api.organoidPositionsStatus?.().then(value => {
      if (current) setStatus(value);
    }).catch(() => { if (current) setError("OrganoidTracker setup status could not be read."); });
    return () => { current = false; };
  }, [api, binding, statusCheck]);
  useEffect(() => {
    let current = true;
    api.listOrganoidPositions?.(binding).then(value => {
      if (current) setSets(previous => [...previous, ...value.filter(v => !previous.some(item => item.id === v.id))]);
    }).catch(() => { if (current) setError("Saved nuclear positions could not be listed."); });
    return () => { current = false; };
  }, [api, binding]);

  const defaultTarget = organoidPositionsTarget(source, view);
  const dimensions = source.metadata.dimensions;
  const fields = typeof defaultTarget === "string" ? null
    : settings?.scope === viewScope ? settings.fields : regionDefaults(defaultTarget);
  const target = typeof defaultTarget === "string" ? defaultTarget : dimensions && fields
    ? prepareRequest(defaultTarget, fields, dimensions) : "Open a calibrated nuclear fluorescence movie.";
  const activePreview = owner.current?.scope === viewScope && canNavigate ? preview : null;
  const inspection = activePreview?.data ?? loaded;
  // A default crop is only a proposal. Keep it off the image during lineage review.
  const proposing = editingRegion || drawing || activity === "preview";
  const bounds = proposing && !activePreview
    ? (typeof target === "string" ? null : target.selection)
    : inspection?.selection;
  const region = bounds?.t === view.t && bounds.c === view.c && view.z >= bounds.z && view.z < bounds.z_stop
    ? bounds : null;
  const { x, y, width, height } = region ?? {};
  useLayoutEffect(() => {
    onRegionChange(viewScope, x === undefined || y === undefined || width === undefined || height === undefined
      ? null : { x, y, width, height });
  }, [onRegionChange, viewScope, x, y, width, height]);
  const chosen = sets.find(item => item.id === chosenId) ?? sets[0];
  const unavailable = locked || activity !== null;
  const total = inspection?.points.length ?? 0;
  const pageCount = Math.max(1, Math.ceil(total / positionsPerPage));
  const first = page * positionsPerPage;

  function resetPreview() {
    releaseOwner();
    setPreview(null);
    setSelectedRow(null);
    setPage(0);
    setError("");
    setNotice("");
    onClearFocus();
  }

  async function perform(action: Activity, run: (current: () => boolean) => Promise<void>) {
    const usedApi = api;
    const current = () => mounted.current && latest.current.api === usedApi;
    setActivity(action);
    setError("");
    setNotice("");
    try { await run(current); }
    catch (caught) {
      if (current()) setError(caught instanceof Error ? caught.message : "OrganoidTracker could not complete the operation.");
    } finally {
      if (current()) { setActivity(null); setCancelling(false); }
    }
  }

  async function setup(mode: "download" | "weights") {
    if (unavailable || !api.setupOrganoidPositions) return;
    await perform(mode, async current => {
      const result = await api.setupOrganoidPositions?.(mode);
      if (current() && result) setStatus(result);
    });
  }

  async function runPreview() {
    if (unavailable || typeof target === "string" || !status?.ready || !canNavigate || drawing) return;
    resetPreview();
    setLoaded(null);
    const token = { key: `${ORGANOID_POSITIONS_TASK_PREFIX}:${crypto.randomUUID()}`, scope: viewScope };
    owner.current = token;
    await perform("preview", async current => {
      const result = await onPreview(target, token.key);
      if (!current() || owner.current !== token || token.scope !== latest.current.viewScope || !latest.current.canNavigate) return;
      if (result === null) {
        releaseOwner();
        setNotice("No preview was retained.");
        return;
      }
      if (!matchesOrganoidPositionsRequest(result, target)) {
        releaseOwner();
        throw new Error("The preview belongs to another source region.");
      }
      setPreview({ data: result, request: target });
    });
  }

  async function cancel() {
    if (cancelling) return;
    setCancelling(true);
    try {
      if (activity === "download") await api.cancelOrganoidPositionsDownload?.();
      if (activity === "preview" && owner.current) {
        const token = owner.current;
        const stopped = await onCancel(token.key);
        if (mounted.current && owner.current === token) {
          resetPreview();
          setNotice(stopped ? "Preview cancelled." : "Preview cleared.");
        }
      }
    } catch (caught) {
      if (mounted.current) setError(caught instanceof Error ? caught.message : "Cancellation failed.");
    } finally { if (mounted.current) setCancelling(false); }
  }

  async function save() {
    if (unavailable || !activePreview || !api.saveOrganoidPositions || drawing) return;
    const reviewed = activePreview;
    const token = owner.current;
    if (!token || token.scope !== latest.current.viewScope || !latest.current.canNavigate) return;
    await perform("save", async current => {
      const saved = await api.saveOrganoidPositions!(reviewed.request, reviewed.data.preview_id, reviewed.data.preview_sha256);
      if (!current()) return;
      setSets(previous => [
        { id: saved.id, positions_sha256: saved.positions_sha256, selection: saved.selection, point_count: saved.points.length },
        ...previous.filter(item => item.id !== saved.id),
      ]);
      setChosenId(saved.id);
      if (owner.current !== token || token.scope !== latest.current.viewScope || !latest.current.canNavigate) return;
      releaseOwner();
      setLoaded(saved);
      setPreview(null);
      setNotice("Positions saved to this study.");
    });
  }

  async function openSaved() {
    if (unavailable || !chosen || !api.loadOrganoidPositions) return;
    resetPreview();
    setLoaded(null);
    await perform("open", async current => {
      const opened = await api.loadOrganoidPositions!(binding, chosen.id);
      if (!current()) return;
      if (opened.id !== chosen.id || opened.positions_sha256 !== chosen.positions_sha256 || opened.points.length !== chosen.point_count)
        throw new Error("The saved positions differ from the selected set.");
      setLoaded(opened);
    });
  }

  function locate(point: OrganoidPosition, row: number) {
    if (!inspection || unavailable || !canNavigate) return;
    const nextScope = onLocate(inspection, point);
    if (nextScope === null) return;
    if (activePreview && owner.current) {
      owner.current.scope = nextScope;
      if (fields) setSettings({ scope: nextScope, fields });
    }
    setSelectedRow(row);
  }

  const regionLabels: Record<RegionField, string> = {
    x: "X start (px)", y: "Y start (px)", width: "Width (px)", height: "Height (px)", z: "First Z section", z_stop: "Last Z section",
  };
  const detector = <>
    <p>Detect nuclear centers in one time point using the selected channel and the following frame.</p>
    {dimensions && fields && <>
      <div className="organoid-position-fields">
        <label>Time point
          <input aria-label="Detection time point" type="number" min={1} max={dimensions.t} step={1} value={view.t + 1}
            disabled={unavailable} onChange={event => {
              const t = event.currentTarget.valueAsNumber - 1;
              if (Number.isSafeInteger(t) && t >= 0 && t < dimensions.t) onAxis("t", t);
            }} />
        </label>
        <label>Nuclear channel
          <select aria-label="Detection channel" value={view.c} disabled={unavailable}
            onChange={event => onAxis("c", Number(event.currentTarget.value))}>
            {Array.from({ length: dimensions.c }, (_, c) => <option key={c} value={c}>{source.metadata.channel_names?.[c] ?? `Channel ${c + 1}`}</option>)}
          </select>
        </label>
      </div>
      {view.t === dimensions.t - 1 && <p>The final time point is reused as context.</p>}
      <details className="organoid-position-region" onToggle={event => setEditingRegion(event.currentTarget.open)}>
        <summary>{typeof target === "string" ? "Native region" : `Region ${target.selection.width} × ${target.selection.height} px, Z ${target.selection.z + 1}–${target.selection.z_stop}`}</summary>
        <div className="organoid-position-fields">
          {regionFields.map(k => <label key={k}>{regionLabels[k]}
            <input type="number" min={k === "z" || k === "z_stop" ? 1 : k === "x" || k === "y" ? 0 : ORGANOID_POSITIONS_MIN_SIDE}
              max={k === "z" || k === "z_stop" ? dimensions.z : k === "x" ? dimensions.x - 1 : k === "y" ? dimensions.y - 1
                : Math.min(ORGANOID_POSITIONS_MAX_SIDE, k === "width" ? dimensions.x : dimensions.y)}
              disabled={unavailable} step={1} value={fields[k]} onChange={event => {
                resetPreview();
                setSettings({ scope: viewScope, fields: { ...fields, [k]: event.currentTarget.value } });
              }} />
          </label>)}
        </div>
        <div className="research-actions">
          <button type="button" aria-pressed={drawing} disabled={unavailable} onClick={onDraw}>{drawing ? "Cancel drawing" : "Draw XY region"}</button>
          <button type="button" disabled={unavailable || settings?.scope !== viewScope} onClick={() => { resetPreview(); setSettings(null); }}>Reset region</button>
        </div>
        <p>Choose up to {ORGANOID_POSITIONS_MAX_DEPTH} Z sections. XY offsets use zero-based pixels and Z uses one-based section numbers.</p>
      </details>
    </>}
    {typeof target === "string" && <p>{target}</p>}
    {status && !status.ready && <>
      {!status.platform_supported || !status.runtime_ready ? <p>{status.platform_supported
        ? "The OrganoidTracker CPU runtime is unavailable in this installation."
        : "Native OrganoidTracker requires Windows x64 or an Apple silicon Mac."}</p>
        : <>
          <p>The publisher checkpoint is {(ORGANOID_POSITIONS_ARCHIVE.sizeBytes / 1_000_000).toFixed(0)} MB under CC BY 4.0.</p>
          <div className="research-actions">
            <button type="button" disabled={unavailable || !api.setupOrganoidPositions} onClick={() => void setup("download")}>Download checkpoint</button>
            <button type="button" disabled={unavailable || !api.setupOrganoidPositions} onClick={() => void setup("weights")}>Choose checkpoint…</button>
          </div>
        </>}
    </>}
    <div className="research-actions">
      <button type="button" className="research-primary" disabled={unavailable || !canNavigate || !status?.ready || typeof target === "string" || drawing}
        onClick={() => void runPreview()}>Preview positions</button>
      {activePreview && <button type="button" disabled={unavailable || !canNavigate || drawing || !api.saveOrganoidPositions}
        onClick={() => void save()}>Save positions</button>}
    </div>
  </>;
  return <section className="research-panel organoid-positions-panel" aria-label="OrganoidTracker positions"
    onClickCapture={onActivate} onChangeCapture={onActivate}>
    {typeof defaultTarget === "string"
      ? <details className="tracking-requirements"><summary>OrganoidTracker positions</summary>{detector}</details>
      : <><h3>OrganoidTracker positions</h3>{detector}</>}
    {(activity === "preview" || activity === "download") &&
      <button type="button" disabled={cancelling} onClick={() => void cancel()}>{activity === "preview" ? "Cancel preview" : "Cancel download"}</button>}
    {activity && <p role="status">{{
      download: "Downloading and verifying checkpoint…", weights: "Verifying selected checkpoint…",
      preview: "Detecting nuclear centers…", save: "Saving nuclear positions…", open: "Opening saved positions…",
    }[activity]}</p>}
    {error && <p role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {activePreview && <PreviewSection preview={activePreview.data} />}
    {sets.length > 0 && <div className="organoid-position-saved">
      <label>Saved positions
        <select value={chosen?.id ?? ""} disabled={unavailable} onChange={event => setChosenId(event.currentTarget.value)}>
          {sets.map(set => <option key={set.id} value={set.id}>
            Time {set.selection.t + 1}, Z {set.selection.z + 1}–{set.selection.z_stop}, {set.point_count} positions ({set.id.slice(0, 8)})
          </option>)}
        </select>
      </label>
      <button type="button" disabled={unavailable || !chosen || !api.loadOrganoidPositions}
        onClick={() => void openSaved()}>Open saved positions</button>
    </div>}
    {inspection && <section aria-label={loaded ? "Saved nuclear positions" : "Previewed nuclear positions"}>
      <h4>{inspection.points.length} {inspection.points.length === 1 ? "position" : "positions"}</h4>
      <p>Time {inspection.selection.t + 1} ({format(inspection.selection.t * inspection.interval_s)} s), channel {source.metadata.channel_names?.[inspection.selection.c] ?? inspection.selection.c + 1}. Choose a position to locate it on the raw image.</p>
      {total > 0 && <ol className="organoid-position-list" start={first + 1}>
        {inspection.points.slice(first, first + positionsPerPage).map((point, i) => {
          const index = first + i;
          const [sz, sy, sx] = inspection.spacing_zyx_um;
          return <li key={index}><button type="button" data-testid="organoid-position-row" aria-pressed={selectedRow === index}
            disabled={unavailable || !canNavigate} onClick={() => locate(point, index)}>
            <strong>Position {index + 1}, Z {point.z + 1}</strong>
            <span>Native XYZ {format(point.x * sx)}, {format(point.y * sy)}, {format(point.z * sz)} µm</span>
            <span>Raw detector value <data value={Object.is(point.raw_value, -0) ? "-0" : String(point.raw_value)}>{Object.is(point.raw_value, -0) ? "-0" : String(point.raw_value)}</data></span>
          </button></li>;
        })}
      </ol>}
      {pageCount > 1 && <div className="research-actions">
        <button type="button" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous positions</button>
        <span>{first + 1}–{Math.min(total, first + positionsPerPage)} of {total}</span>
        <button type="button" disabled={page + 1 >= pageCount} onClick={() => setPage(page + 1)}>Next positions</button>
      </div>}
    </section>}
  </section>;
}
