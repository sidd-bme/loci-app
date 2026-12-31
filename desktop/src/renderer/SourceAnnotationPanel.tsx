import { MousePointer2, Pentagon, Redo2, Ruler, BetweenHorizontalStart, Lasso, Square, Trash2, Undo2 } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ResearchDesktopApi, ResearchSelection, ResearchSource } from "../shared/research-contracts";
import type { AnnotationTool, EpidermalTransectMetadata, ImageAnnotation, ImagePoint } from "./ImageViewport";
import { DEFAULT_ANNOTATION_DRAFT_FIELDS, type AnnotationDraftControl, type AnnotationDraftFields } from "./annotation-draft";
import {
  ANNOTATION_DRAFT_RETENTION_DAYS, MAX_ANNOTATION_DRAFTS, annotationDraftDimensions, annotationDraftFitsSource,
  annotationDraftKey, annotationPointLimit, hasDraftFields, isAnnotationDraftData,
  type AnnotationDraftData, type AnnotationDraftList,
} from "../shared/annotation-drafts";
import { scientificNumber } from "./ScientificNumber";
import "./SourceAnnotationPanel.css";

export type { AnnotationTool } from "./ImageViewport";

type MeasuredAnnotation = ImageAnnotation & {
  length: number | null; area: number | null; unit: string;
  world_xyz?: number[][];
};
type Receipt = {
  source_id: string; source_sha256: string; revision: number;
  annotations: MeasuredAnnotation[];
  geometry?: { axes: string; frame: string };
  can_undo: boolean; can_redo: boolean;
};
const ANNOTATION_TOOLS = [
  ["navigate", "Navigate", MousePointer2], ["point", "Point", PlusPoint],
  ["line", "Distance", Ruler], ["transect", "Epidermal Transect", BetweenHorizontalStart],
  ["rectangle", "Rectangle", Square], ["polygon", "Polygon", Pentagon],
  ["freehand", "Freehand region", Lasso],
] as const;
const COORDINATE_PAGE_SIZE = 100;

function DraftCoordinates({ dimensions, points, limit, disabled, onPoints }: {
  dimensions: { x: number; y: number }; points: ImagePoint[]; limit: number;
  disabled: boolean; onPoints: (points: ImagePoint[]) => void;
}) {
  const [x, setX] = useState("");
  const [y, setY] = useState("");
  const [notice, setNotice] = useState("");
  const xInput = useRef<HTMLInputElement>(null);
  const removePoint = useRef<HTMLButtonElement>(null);
  const focusAfterEdit = useRef(false);
  useLayoutEffect(() => {
    if (!focusAfterEdit.current) return;
    focusAfterEdit.current = false;
    (points.length < limit ? xInput.current : removePoint.current)?.focus();
  });
  const parseCoordinate = (value: string) => {
    const trimmed = value.trim();
    return /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/iu.test(trimmed) ? Number(trimmed) : NaN;
  };
  const append = () => {
    if (disabled || points.length >= limit) return;
    const point = { x: parseCoordinate(x), y: parseCoordinate(y) };
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y) || point.x < 0 || point.x > dimensions.x ||
      point.y < 0 || point.y > dimensions.y) {
      setNotice(`Enter X from 0 to ${dimensions.x} and Y from 0 to ${dimensions.y}.`);
      return;
    }
    focusAfterEdit.current = true;
    onPoints([...points, point]);
    setX(""); setY(""); setNotice("");
  };
  return <details className="annotation-coordinate-entry">
    <summary>Enter exact coordinates</summary>
    <p>Use level-0 pixel edges. X is the column axis and Y is the row axis.</p>
    <div className="annotation-coordinate-inputs" onKeyDown={(event) => {
      if (event.key !== "Enter") return;
      event.preventDefault(); event.stopPropagation(); append();
    }}>
      <label>X (px)<input ref={xInput} inputMode="decimal" maxLength={32} value={x} disabled={disabled || points.length >= limit}
        onChange={(event) => { setX(event.target.value); setNotice(""); }} /></label>
      <label>Y (px)<input inputMode="decimal" maxLength={32} value={y} disabled={disabled || points.length >= limit}
        onChange={(event) => { setY(event.target.value); setNotice(""); }} /></label>
    </div>
    <div className="research-actions">
      <button type="button" disabled={disabled || points.length >= limit} onClick={append}>Add point</button>
      <button ref={removePoint} type="button" disabled={disabled || points.length === 0} onClick={() => {
        focusAfterEdit.current = true;
        onPoints(points.slice(0, -1)); setNotice("");
      }}>Remove last point</button>
    </div>
    {notice && <p role="alert">{notice}</p>}
    <p role="status">{points.length} placed{points.length > 0 &&
      `. Last point X ${scientificNumber(points.at(-1)!.x).exact}, Y ${scientificNumber(points.at(-1)!.y).exact}`}</p>
  </details>;
}

function AnnotationMeasurements({ annotation, geometry }: {
  annotation: MeasuredAnnotation; geometry: Receipt["geometry"];
}) {
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState(0);
  useEffect(() => setPage(0), [annotation]);
  const lastPage = Math.max(0, Math.ceil(annotation.points.length / COORDINATE_PAGE_SIZE) - 1);
  const currentPage = Math.min(page, lastPage);
  const start = currentPage * COORDINATE_PAGE_SIZE;
  const end = Math.min(start + COORDINATE_PAGE_SIZE, annotation.points.length);
  const exact = (value: number) => scientificNumber(value).exact;
  return <details className="annotation-measurements" open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary>Measurements & coordinates</summary>
    {open && <>
    <dl>
      {annotation.length !== null && <div><dt>{annotation.area !== null ? "Perimeter" : "Length"}</dt><dd><code>{exact(annotation.length)}</code> {annotation.unit}</dd></div>}
      {annotation.area !== null && <div><dt>Area</dt><dd><code>{exact(annotation.area)}</code> {annotation.unit}²</dd></div>}
      <div><dt>Plane indices</dt><dd>Z <code>{exact(annotation.z)}</code>, T <code>{exact(annotation.t)}</code> (zero-based)</dd></div>
      {geometry && <div><dt>Geometry array axes</dt><dd><code>{geometry.axes}</code></dd></div>}
    </dl>
    <p>X is the column axis; Y is the row axis. Points use level-0 pixel-edge coordinates, not array row/column order.</p>
    <div className="annotation-coordinate-table" role="region" aria-label="Exact annotation coordinates" tabIndex={0}>
      <table>
        <caption>Stored points, level0-pixel-edges</caption>
        <thead><tr><th scope="col">Point</th><th scope="col">X (px)</th><th scope="col">Y (px)</th></tr></thead>
        <tbody>{annotation.points.slice(start, end).map((point, index) => <tr key={index}><th scope="row">{start + index + 1}</th><td><code>{exact(point.x)}</code></td><td><code>{exact(point.y)}</code></td></tr>)}</tbody>
      </table>
      {annotation.world_xyz && <table>
        <caption>World coordinates, XYZ, {annotation.unit}{geometry?.frame ? `, ${geometry.frame}` : ""}</caption>
        <thead><tr><th scope="col">Point</th><th scope="col">X</th><th scope="col">Y</th><th scope="col">Z</th></tr></thead>
        <tbody>{annotation.world_xyz.slice(start, end).map((point, index) => <tr key={index}><th scope="row">{start + index + 1}</th>{point.map((value, axis) => <td key={axis}><code>{exact(value)}</code></td>)}</tr>)}</tbody>
      </table>}
    </div>
    {lastPage > 0 && <div className="annotation-coordinate-pages" role="group" aria-label="Coordinate pages">
      <button disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>Previous points</button>
      <span aria-live="polite">Points {start + 1}–{end} of {annotation.points.length}</span>
      <button disabled={currentPage === lastPage} onClick={() => setPage(currentPage + 1)}>Next points</button>
    </div>}
    </>}
  </details>;
}
type TransectDetails = Omit<EpidermalTransectMetadata, "schema"> & {
  metadata_status: "structured" | "legacy-unverified";
};

function transectDetails(annotation: MeasuredAnnotation): TransectDetails | null {
  if (annotation.transect) {
    const { schema: _schema, ...details } = annotation.transect;
    return { ...details, metadata_status: "structured" };
  }
  const legacyClass = annotation.label.match(/\[transect:(suprapapillary|ridge-base|custom)\]/)?.[1];
  if (!legacyClass) return null;
  return {
    class: legacyClass as TransectDetails["class"],
    upper_boundary: "",
    lower_boundary: "",
    orientation_rule: "",
    exclusions: "",
    review: { status: "unverified", reviewer: null },
    metadata_status: "legacy-unverified",
  };
}

function csvCell(value: string | number | null): string {
  const text = value === null ? "" : String(value);
  const safe = /^[\t\r\n ]*[=+\-@]/u.test(text) ? `'${text}` : text;
  return `"${safe.replaceAll('"', '""')}"`;
}

export function serializeTransectsCsv(
  source: Pick<ResearchSource, "id" | "name" | "sha256">,
  annotations: MeasuredAnnotation[],
): string {
  const header = [
    "source_name", "source_id", "source_sha256", "transect_id", "class",
    "start_x", "start_y", "end_x", "end_y", "z", "t", "coordinate_space", "length", "unit",
    "upper_boundary", "lower_boundary", "orientation_rule", "exclusions",
    "review_status", "reviewer", "metadata_status", "label",
  ];
  const rows = annotations.flatMap((annotation) => {
    const details = transectDetails(annotation);
    if (!details) return [];
    const start = annotation.points[0] ?? { x: 0, y: 0 };
    const end = annotation.points[1] ?? { x: 0, y: 0 };
    return [[
      source.name, source.id, source.sha256, annotation.id, details.class,
      start.x, start.y, end.x, end.y, annotation.z, annotation.t, "level0-pixel-edges", annotation.length, annotation.unit,
      details.upper_boundary, details.lower_boundary, details.orientation_rule,
      details.exclusions, details.review.status, details.review.reviewer,
      details.metadata_status, annotation.label,
    ].map(csvCell).join(",")];
  });
  return [header.map(csvCell).join(","), ...rows].join("\n") + "\n";
}

export function SourceAnnotationPanel({ api, source, selection, tool, onTool, points, onPoints,
  onAnnotations, onRegionAdded, onError, measurementMode = "general", draftControl, projectId, onRestoreDraft, coordinatePlacement = true,
}: {
  api: ResearchDesktopApi; source: ResearchSource; selection: ResearchSelection;
  tool: AnnotationTool; onTool: (tool: AnnotationTool) => void;
  points: ImagePoint[]; onPoints: (points: ImagePoint[]) => void;
  onRegionAdded?: (id: string, revision: number) => void;
  onAnnotations: (annotations: ImageAnnotation[]) => void; onError: (message: string) => void;
  measurementMode?: "general" | "epidermis";
  draftControl?: AnnotationDraftControl;
  projectId?: string;
  onRestoreDraft?: (draft: AnnotationDraftData) => void;
  coordinatePlacement?: boolean;
}) {
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const sourceRevision = receipt?.source_id === source.id && receipt.source_sha256 === source.sha256
    ? receipt.revision : null;
  const [busy, setBusy] = useState(false);
  const [localFields, setLocalFields] = useState(DEFAULT_ANNOTATION_DRAFT_FIELDS);
  const fields = draftControl?.fields ?? localFields;
  const { label, transectClass, upperBoundary, lowerBoundary, orientationRule, exclusions, transectReviewer } = fields;
  const updateFields = (change: Partial<AnnotationDraftFields>) => {
    if (draftControl) draftControl.updateFields(change);
    else setLocalFields((previous) => ({ ...previous, ...change }));
  };
  const setLabel = (label: string) => updateFields({ label });
  const setTransectClass = (transectClass: AnnotationDraftFields["transectClass"]) => updateFields({ transectClass });
  const setUpperBoundary = (upperBoundary: string) => updateFields({ upperBoundary });
  const setLowerBoundary = (lowerBoundary: string) => updateFields({ lowerBoundary });
  const setOrientationRule = (orientationRule: string) => updateFields({ orientationRule });
  const setExclusions = (exclusions: string) => updateFields({ exclusions });
  const setTransectReviewer = (transectReviewer: string) => updateFields({ transectReviewer });
  const [interchangeStatus, setInterchangeStatus] = useState("");
  const draftsManaged = Boolean(draftControl);
  const [checkpointState, setCheckpointState] = useState<{ scope: string; value: AnnotationDraftList } | null>(null);
  const [checkpointStatus, setCheckpointStatus] = useState("");
  const [checkpointAttempt, setCheckpointAttempt] = useState(0);
  const [checkpointBusy, setCheckpointBusy] = useState(false);
  const [coordinateReset, setCoordinateReset] = useState(0);
  const checkpointScope = JSON.stringify([projectId, source.id, source.sha256]);
  const checkpoint = checkpointState?.scope === checkpointScope && checkpointState.value.revision === sourceRevision
    ? checkpointState.value : null;
  const checkpointBinding = projectId && api.annotationDrafts && onRestoreDraft
    ? { projectId, sourceId: source.id, sourceSha256: source.sha256 } : null;
  const onPointsRef = useRef(onPoints);
  onPointsRef.current = onPoints;
  const activeScope = JSON.stringify([source.id, source.sha256, selection.z, selection.t, tool, measurementMode]);
  const liveDraft = useRef({ scope: activeScope, points });
  liveDraft.current = { scope: activeScope, points };
  const draftPlane = useRef({ z: selection.z, t: selection.t });
  useEffect(() => {
    const previous = draftPlane.current;
    draftPlane.current = { z: selection.z, t: selection.t };
    if (!draftsManaged && (previous.z !== selection.z || previous.t !== selection.t)) onPointsRef.current([]);
  }, [selection.z, selection.t, draftsManaged]);
  const generation = useRef(0);
  const adopt = useCallback((value: Receipt) => {
    if (value.source_id !== source.id || value.source_sha256 !== source.sha256) throw new Error("Annotation source identity changed.");
    setReceipt(value); onAnnotations(value.annotations);
  }, [source.id, source.sha256, onAnnotations]);
  useEffect(() => {
    const token = ++generation.current;
    setReceipt(null); if (!draftsManaged) onPointsRef.current([]); setBusy(false); setCheckpointBusy(false); setInterchangeStatus("");
    void api.execute("source_annotations", { source_id: source.id }).then((value) => {
      if (generation.current === token) adopt(value as Receipt);
    }).catch((error) => { if (generation.current === token) onError(error.message); });
    return () => { generation.current++; };
  }, [api, source.id, source.sha256, adopt, onError, draftsManaged]);
  const checkpointSupported = Boolean(checkpointBinding);
  useEffect(() => {
    if (!projectId || !checkpointSupported || sourceRevision === null) return;
    let active = true;
    setCheckpointStatus("");
    void api.annotationDrafts!({ action: "list", projectId, sourceId: source.id, sourceSha256: source.sha256 })
      .then((value) => {
        if (!active) return;
        if (value.revision !== sourceRevision) throw new Error("Source annotations changed. Reopen the image to check kept drafts.");
        setCheckpointState({ scope: checkpointScope, value });
      })
      .catch(() => { if (active) {
        setCheckpointState(null);
        setCheckpointStatus("Kept drafts are unavailable. Current edits are retained in this session.");
      } });
    return () => { active = false; };
  }, [api, projectId, source.id, source.sha256, checkpointScope, checkpointSupported, sourceRevision, checkpointAttempt]);
  const matchingCheckpoint = checkpoint?.drafts.find((entry) => annotationDraftKey(entry.draft) === draftControl?.key);
  const exactCheckpoint = matchingCheckpoint && draftControl?.draft &&
    JSON.stringify(draftControl.draft) === JSON.stringify(matchingCheckpoint.draft);
  const updateCheckpoint = async (action: "keep" | "discard" | "discard-stale", id?: string) => {
    if (!checkpointBinding || !checkpoint || checkpointBusy || busy || sourceRevision === null) return;
    const draft = draftControl?.draft;
    if ((action === "keep" && !draft) || (action === "discard" && !id)) return;
    const token = generation.current;
    const owner = checkpoint.owner;
    setCheckpointBusy(true); setCheckpointStatus("");
    try {
      const value = await api.annotationDrafts!({ ...checkpointBinding, owner,
        ...(action === "keep" ? { action, draft: draft!, revision: sourceRevision, replaces: matchingCheckpoint?.id ?? null }
          : action === "discard" ? { action, id: id! } : { action }),
      });
      if (generation.current === token) setCheckpointState({ scope: checkpointScope, value });
    } catch (error) {
      if (generation.current === token)
        setCheckpointStatus(error instanceof Error ? error.message : "Could not update the local draft.");
    } finally {
      if (generation.current === token) setCheckpointBusy(false);
    }
  };
  const reconcileCheckpoint = async (value: Receipt, adding: boolean) => {
    if (!checkpointBinding || !checkpoint || sourceRevision === null || value.revision !== sourceRevision + 1) return;
    const draft = adding ? draftControl?.draft : null;
    const submitted = draft ? { mode: draft.mode, tool: draft.tool, z: draft.z, t: draft.t, id: matchingCheckpoint?.id ?? null } : null;
    const token = generation.current;
    try {
      const next = await api.annotationDrafts!({ ...checkpointBinding, owner: checkpoint.owner,
        action: "reconcile", revision: value.revision, submitted });
      if (generation.current === token) setCheckpointState({ scope: checkpointScope, value: next });
    } catch {
      if (generation.current === token) onError("The annotation change was saved. Loci could not update the kept drafts.");
    }
  };
  const change = async (action: string, annotationId?: string, reviewed = false) => {
    if (!receipt || busy || checkpointBusy) return;
    const token = generation.current;
    const finishSubmittedDraft = action === "add" ? draftControl?.captureCommit() : undefined;
    const submittedScope = activeScope;
    const submittedPoints = points;
    const required = { point: 1, line: 2, rectangle: 2, polygon: 3, freehand: 3,
      transect: 2, navigate: Infinity }[tool];
    if (action === "add" && points.length < required) return;
    if (reviewed && (tool !== "transect" || points.length !== 2 || !transectReviewer.trim()
      || ![upperBoundary, lowerBoundary, orientationRule, exclusions].every((value) => value.trim()))) return;
    const polygon = action === "add" && tool === "rectangle" ? [points[0], { x: points[1].x, y: points[0].y },
      points[1], { x: points[0].x, y: points[1].y }] : points;
    setBusy(true);
    const annotationKind = tool === "transect" ? "line" : tool === "freehand" ? "polygon" : tool;
    const annotationColor = tool === "transect"
      ? (transectClass === "suprapapillary" ? "#84cf91" : transectClass === "ridge-base" ? "#86b9ec" : "#ffd36a")
      : "#ffd36a";
    const annotationLabel = tool === "transect"
      ? `[transect:${transectClass}] ${label.trim() || transectClass}`.slice(0, 120)
      : label;
    const transect = tool === "transect" ? {
      schema: "loci.epidermal-transect/v1" as const,
      class: transectClass,
      upper_boundary: upperBoundary.trim(),
      lower_boundary: lowerBoundary.trim(),
      orientation_rule: orientationRule.trim(),
      exclusions: exclusions.trim(),
      review: reviewed
        ? { status: "approved" as const, reviewer: transectReviewer.trim() }
        : { status: "unverified" as const, reviewer: null },
    } : null;
    try {
      const result = await api.execute("annotate_source", {
        source_id: source.id, source_sha256: source.sha256, expected_revision: receipt.revision,
        action, ...(annotationId ? { annotation_id: annotationId } : {}),
        ...(action === "add" ? { annotation: { kind: annotationKind, points: polygon,
          label: annotationLabel, color: annotationColor, z: selection.z, t: selection.t,
          ...(transect ? { transect } : {}) } } : {}),
      }) as Receipt;
      if (result.source_id !== source.id || result.source_sha256 !== source.sha256) throw new Error("Annotation source identity changed.");
      if (action === "add") finishSubmittedDraft?.();
      await reconcileCheckpoint(result, action === "add");
      if (generation.current === token) {
        adopt(result);
        if (onRegionAdded && action === "add" && (annotationKind === "rectangle" || annotationKind === "polygon")) {
          const prior = new Set(receipt.annotations.map(item => item.id));
          const added = result.annotations.filter(item => !prior.has(item.id));
          if (added.length === 1 && added[0].kind === annotationKind && result.revision === receipt.revision + 1) {
            onRegionAdded(added[0].id, result.revision);
          }
        }
        const draftUnchanged = liveDraft.current.scope === submittedScope && liveDraft.current.points === submittedPoints;
        if (action === "add" && draftUnchanged) {
          if (!draftsManaged) onPointsRef.current([]);
        }
      }
    } catch (error) { if (generation.current === token) onError(error instanceof Error ? error.message : "Could not save the annotation."); }
    finally { if (generation.current === token) setBusy(false); }
  };
  const interchange = async (action: "import" | "export") => {
    if (!receipt || busy || checkpointBusy) return;
    const token = generation.current;
    setBusy(true); setInterchangeStatus("");
    try {
      const binding = { source_id: source.id, source_sha256: source.sha256, expected_revision: receipt.revision };
      if (action === "import") {
        const result = await api.importSourceAnnotations?.(binding);
        if (result && generation.current === token) {
          const imported = result as Receipt;
          if (imported.source_id !== source.id || imported.source_sha256 !== source.sha256)
            throw new Error("Annotation source identity changed.");
          await reconcileCheckpoint(imported, false);
          if (generation.current === token) { adopt(imported); setInterchangeStatus("Annotations imported. Undo is available."); }
        }
      } else {
        const result = await api.exportSourceAnnotations?.(binding);
        if (result && generation.current === token) setInterchangeStatus(`Exported ${result.annotation_count} annotations to ${result.basename}.`);
      }
    } catch (error) { if (generation.current === token) onError(error instanceof Error ? error.message : "Could not transfer annotations."); }
    finally { if (generation.current === token) setBusy(false); }
  };
  const enough = tool === "point" ? points.length === 1 : tool === "line" || tool === "rectangle" || tool === "transect" ? points.length === 2 :
    (tool === "polygon" || tool === "freehand") && points.length >= 3;
  const transectProtocolComplete = tool !== "transect" || [upperBoundary, lowerBoundary,
    orientationRule, exclusions].every((value) => value.trim().length > 0);
  const hasDraft = Boolean(draftControl?.draft || points.length || hasDraftFields(fields));
  const keptDrafts = checkpoint?.drafts.filter(({ draft, revision }) => draft.mode === measurementMode &&
    revision === sourceRevision && isAnnotationDraftData(draft) && annotationDraftFitsSource(draft, source)) ?? [];
  const dimensions = annotationDraftDimensions(source);
  return <div className="research-panel source-annotations">
    <h2>{measurementMode === "epidermis" ? "Epidermal thickness" : "Annotate"}</h2>
    {measurementMode === "epidermis" && <p className="annotation-workflow-intro">Define the boundaries, draw across the epidermis, then review and save each transect. Rete ridges and spaces between them remain separate measurement classes.</p>}
    <div className={`annotation-tools${measurementMode === "general" ? " annotation-tools-icons" : ""}`} aria-label="Annotation tools">
      {ANNOTATION_TOOLS.filter(([value]) => measurementMode !== "epidermis" || value === "navigate" || value === "transect").map(([value, title, Icon]) => <button key={value} title={title} aria-label={title}
        aria-pressed={tool === value} className={tool === value ? "active" : ""}
        disabled={busy || checkpointBusy} onClick={() => { onTool(value); if (!draftsManaged) { onPoints([]); setLocalFields(DEFAULT_ANNOTATION_DRAFT_FIELDS); } }}><Icon />{measurementMode === "epidermis" ? (value === "navigate" ? "Navigate" : "Draw transect") : null}</button>)}
    </div>
    {measurementMode === "general" && <p className="annotation-current-tool" aria-label="Current annotation tool" aria-live="polite">{ANNOTATION_TOOLS.find(([value]) => value === tool)?.[1]}</p>}
    {tool !== "navigate" && <>
      {hasDraft && <p className="annotation-draft-binding" role="status">
        Unfinished draft, Z {selection.z + 1}, T {selection.t + 1}. {exactCheckpoint ? "Kept locally." : "Current edits are session only."}
      </p>}
      {draftControl?.notice && <p role="alert">{draftControl.notice}</p>}
      {tool === "transect" ? (
        <div className="transect-form">
          <h3>Measurement protocol</h3>
          <p className="annotation-instruction">Click one boundary, then the opposite boundary. {points.length} / 2 endpoints placed.</p>
          <label>Transect class
            <select aria-label="Transect class" value={transectClass} onChange={(e) => setTransectClass(e.target.value as "suprapapillary" | "ridge-base" | "custom")}>
              <option value="suprapapillary">Suprapapillary, between ridges</option>
              <option value="ridge-base">Ridge-base</option>
              <option value="custom">Custom protocol site</option>
            </select>
          </label>
          <label>Upper boundary<input aria-label="Upper boundary" maxLength={240} value={upperBoundary} onChange={(e) => setUpperBoundary(e.target.value)} /></label>
          <label>Lower boundary<input aria-label="Lower boundary" maxLength={240} value={lowerBoundary} onChange={(e) => setLowerBoundary(e.target.value)} /></label>
          <label>Orientation rule<input aria-label="Orientation rule" maxLength={240} value={orientationRule} onChange={(e) => setOrientationRule(e.target.value)} /></label>
          <label>Exclusion criteria<input aria-label="Exclusion criteria" maxLength={240} value={exclusions} onChange={(e) => setExclusions(e.target.value)} /></label>
          <label>Reviewer name<input aria-label="Transect reviewer" maxLength={120} value={transectReviewer} onChange={(e) => setTransectReviewer(e.target.value)} placeholder="Required for reviewed measurement" /></label>
          <p className="annotation-instruction">Review the two boundaries and orientation before saving reviewed.</p>
        </div>
      ) : (
        <p className="annotation-instruction">{tool === "polygon" ? "Click around the region. Click the first point, double-click, or press Enter to close it, then save." :
          tool === "freehand" ? "Drag around the region and release to close it, then save." :
          tool === "rectangle" ? "Drag across the region, or click two opposite corners." :
          tool === "line" ? "Click the start and end." : "Click a point in the image."} Right-drag to pan. Press Esc to clear the draft.</p>
      )}
      {dimensions && <DraftCoordinates key={`${activeScope}:${coordinateReset}`} dimensions={dimensions} points={points}
        limit={annotationPointLimit(tool)} disabled={busy || checkpointBusy || !coordinatePlacement} onPoints={onPoints} />}
      <label>Label <input aria-label="Annotation label" maxLength={120} value={label} onChange={(event) => setLabel(event.target.value)} placeholder="Optional" /></label>
      <div className="research-actions">
        <button disabled={!enough || !transectProtocolComplete || busy || checkpointBusy || !receipt} onClick={() => void change("add")}>{tool === "transect" ? "Save transect" : "Save annotation"}</button>
        {tool === "transect" && <button disabled={!enough || !transectProtocolComplete || !transectReviewer.trim() || busy || checkpointBusy || !receipt}
          onClick={() => void change("add", undefined, true)}>Save reviewed transect</button>}
        <button disabled={!hasDraft || busy || checkpointBusy} onClick={() => {
          if (matchingCheckpoint) void updateCheckpoint("discard", matchingCheckpoint.id);
          if (draftControl) draftControl.clear();
          else { onPoints([]); setLocalFields(DEFAULT_ANNOTATION_DRAFT_FIELDS); }
          setCoordinateReset((previous) => previous + 1);
        }}>Clear draft</button>
        {checkpointSupported && <button disabled={!draftControl?.draft || !checkpoint || exactCheckpoint || busy || checkpointBusy}
          onClick={() => void updateCheckpoint("keep")}>Keep draft locally</button>}
      </div>
    </>}
    {checkpointStatus && <p role="alert">{checkpointStatus}</p>}
    {checkpointSupported && checkpointStatus &&
      <button type="button" onClick={() => setCheckpointAttempt((attempt) => attempt + 1)}>Reload kept drafts</button>}
    {checkpointSupported && (keptDrafts.length > 0 || Boolean(checkpoint?.staleCount)) && <details className="annotation-kept-drafts">
      <summary>Kept drafts for this image ({keptDrafts.length})</summary>
      <p>Local copies are available for {ANNOTATION_DRAFT_RETENTION_DAYS} days after keeping them. Restore a copy to continue editing.</p>
      {Boolean(checkpoint?.staleCount) && <>
        <p>Some kept drafts are unavailable because their image, plane, or annotation revision changed.</p>
        <button type="button" disabled={busy || checkpointBusy}
          onClick={() => void updateCheckpoint("discard-stale")}>Discard unavailable drafts</button>
      </>}
      {(draftControl?.activeKeys.size ?? 0) >= MAX_ANNOTATION_DRAFTS &&
        <p>Clear a working draft to restore another.</p>}
      <ul>{keptDrafts.map(({ id, draft }) => {
        const label = `${ANNOTATION_TOOLS.find(([value]) => value === draft.tool)?.[1]}, Z ${draft.z + 1}, T ${draft.t + 1}`;
        const alreadyEditing = draftControl?.activeKeys.has(annotationDraftKey(draft)) ?? false;
        return <li key={id}>
          <span>{label}{alreadyEditing && " (editing)"}</span>
          <div className="research-actions">
            <button type="button" aria-label={`Restore ${label}`} disabled={alreadyEditing || busy || checkpointBusy ||
              (draftControl?.activeKeys.size ?? 0) >= MAX_ANNOTATION_DRAFTS}
              onClick={() => onRestoreDraft?.(draft)}>Restore</button>
            <button type="button" aria-label={`Discard kept ${label}`} disabled={busy || checkpointBusy}
              onClick={() => void updateCheckpoint("discard", id)}>Discard local copy</button>
          </div>
        </li>;
      })}</ul>
    </details>}
    <div className="research-actions">
      <button title="Undo annotation change" aria-label="Undo annotation" disabled={!receipt?.can_undo || busy || checkpointBusy} onClick={() => void change("undo")}><Undo2 /></button>
      <button title="Redo annotation change" aria-label="Redo annotation" disabled={!receipt?.can_redo || busy || checkpointBusy} onClick={() => void change("redo")}><Redo2 /></button>
      <span>{receipt ? `${receipt.annotations.length} saved` : "Loading annotations…"}</span>
    </div>
    <ol className="annotation-list">
      {receipt?.annotations.map((item) => <li key={item.id}>
        <div><strong>{item.label || item.kind}</strong><small>
          {typeof item.area === "number" ? `${Number(item.area.toPrecision(5))} ${item.unit}²` : typeof item.length === "number" ? `${Number(item.length.toPrecision(5))} ${item.unit}` : item.points[0] ? `X ${item.points[0].x.toFixed(1)}, Y ${item.points[0].y.toFixed(1)}` : ""}
          {source.metadata.dimensions && source.metadata.dimensions.z > 1 ? `, Z ${item.z + 1}` : ""}
          {source.metadata.dimensions && source.metadata.dimensions.t > 1 ? `, T ${item.t + 1}` : ""}
          {transectDetails(item)?.metadata_status === "legacy-unverified" ? ", Legacy protocol metadata unavailable; unverified" : item.transect?.review.status === "approved" ? `, Approved by ${item.transect.review.reviewer}` : item.transect ? ", Unverified" : ""}
        </small>
        <AnnotationMeasurements annotation={item} geometry={receipt.geometry} />
        </div>
        <button title="Remove this annotation (undo available)" aria-label={`Remove ${item.label || item.kind}`} disabled={busy} onClick={() => void change("remove", item.id)}><Trash2 /></button>
      </li>)}
    </ol>
    {(() => {
      const transectAnnotations = receipt?.annotations.filter((annotation) => transectDetails(annotation)) ?? [];
      const planeTransects = transectAnnotations.filter((item) => item.z === selection.z && item.t === selection.t);

      const exportTransectsCsv = () => {
        if (!transectAnnotations.length) return;
        const blob = new Blob([serializeTransectsCsv(source, transectAnnotations)], { type: "text/csv;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = `${source.name.replace(/\.[^/.]+$/, "")}-transects.csv`;
        link.click();
        URL.revokeObjectURL(url);
      };

      if (!transectAnnotations.length) return null;
      const approvedCount = planeTransects.filter((annotation) =>
        transectDetails(annotation)?.review.status === "approved").length;
      const unit = transectAnnotations[0]?.unit ?? "px";
      return (
        <div className="transects-summary">
          <h3>Epidermal transects ({transectAnnotations.length})</h3>
          <p>
            {["px", "pixel", "pixels"].includes(unit) ? "Uncalibrated pixel lengths." : `Calibrated lengths (${unit}).`} Descriptive summaries of sampled transects.
            {` Current Z ${selection.z + 1}, T ${selection.t + 1}: ${approvedCount} approved; ${planeTransects.length - approvedCount} unverified.`}
          </p>
          <div className="transect-class-summaries">
            {([ ["suprapapillary", "Suprapapillary"], ["ridge-base", "Ridge-base"] ] as const).map(([kind, title]) => {
              const members = planeTransects.filter((item) => transectDetails(item)?.class === kind);
              const protocols = new Set(members.map((item) => item.transect ? JSON.stringify([
                item.unit, item.transect.upper_boundary, item.transect.lower_boundary,
                item.transect.orientation_rule, item.transect.exclusions,
              ]) : null));
              const comparable = protocols.size <= 1 && !protocols.has(null);
              const lengths = members.map((item) => item.length).filter((value): value is number => value !== null && Number.isFinite(value));
              return <div key={kind}>
                <strong>{title} ({members.length})</strong>
                {comparable ? <>
                  <div>Mean: {lengths.length ? (lengths.reduce((a, b) => a + b, 0) / lengths.length).toFixed(2) : "—"} {unit}</div>
                  <div>Range: {lengths.length ? `${Math.min(...lengths).toFixed(1)} – ${Math.max(...lengths).toFixed(1)}` : "—"}</div>
                </> : <p>Different or missing protocols. Review individual measurements in the CSV.</p>}
              </div>;
            })}
          </div>
          <button type="button" onClick={exportTransectsCsv}>Export transects CSV</button>
        </div>
      );
    })()}
    <details><summary>Source drawings</summary>
      <p>Vector coordinates and calibration bound to this exact source. Image pixels are not included.</p>
      <div className="research-actions">
        <button disabled={!receipt || busy || checkpointBusy || !api.exportSourceAnnotations} onClick={() => void interchange("export")}>Export annotations</button>
        <button disabled={!receipt || busy || checkpointBusy || !api.importSourceAnnotations} onClick={() => void interchange("import")}>Import annotations</button>
      </div>
      {interchangeStatus && <p role="status">{interchangeStatus}</p>}
    </details>
  </div>;
}

function PlusPoint() { return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M12 4v16M4 12h16" /><circle cx="12" cy="12" r="4" /></svg>; }
