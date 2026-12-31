import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { canRemeasureScalarLabels } from "../shared/producer-capabilities";
import { STANDARD_ALLOWANCE } from "../shared/recipe-resources";
import { ValidatedNumberInput, useNumericValidity } from "./ValidatedNumberInput";
import { displayMeasurementUnit } from "./measurement-unit";
import { maskChoiceTitle } from "./result-title";
import { sanitizeRendererError } from "./ContextHelp";
import type {
  ResearchDesktopApi,
  ResearchResult,
} from "../shared/research-contracts";

export type Plane = "XY" | "XZ" | "YZ";
export type Point = { u: number; v: number };
export type CorrectionObjectTarget = {
  result_id: string; revision_hash: string; label: number;
  picked?: Point & { plane: Plane; index: number };
};
type Seed3D = { x: number; y: number; z: number };
export type CorrectionPreview =
  | { kind: "pick"; savedSeeds: [] }
  | {
      kind: "brush";
      radiusU: number;
      radiusV: number;
      unit: string;
      savedSeeds: Point[];
    }
  | { kind: "polygon"; savedSeeds: Point[] }
  | { kind: "seeds"; savedSeeds: Point[] }
  | {
      kind: "vertices";
      savedSeeds: Point[];
      sourceVertices: Point[];
      selectedIndex: number;
      onSelectVertex: (index: number) => void;
      onMoveVertex: (index: number, point: Point) => void;
    };
type Boundary = {
  label: number;
  plane: Plane;
  index: number;
  plane_axes_uv: [string, string];
  vertices_uv: Point[];
  world_vertices_xyz: [number, number, number][];
  geometry_sha256: string;
  distance_unit: string;
  world_frame: string;
  coordinate_convention: string;
  simplified: boolean;
};
type Info = {
  result_id: string;
  revision_hash: string;
  label_sha256: string | null;
  shape: number[];
  label_ids: number[];
  parent_id: string | null;
  measurement_channels: Array<{ index: number; name: string; basis: string }>;
  derived_measurement_arrays: string[] | null;
};

const MAX_LABEL = 0xffffffff;

function smallestUnused(labels: number[]): number | null {
  let candidate = 1;
  for (const label of [...labels].sort((a, b) => a - b)) {
    if (label < candidate) continue;
    if (label > candidate) break;
    candidate += 1;
  }
  return candidate <= MAX_LABEL ? candidate : null;
}

// Keep selected labels reachable when a filter hides their neighbours.
function mergeCandidates(labels: number[], query: string, chosen: number[]): number[] {
  if (labels.length <= 100) return labels;
  const matches = new Set(chosen);
  const prefix = query.trim();
  for (const id of labels) {
    if (String(id).startsWith(prefix)) matches.add(id);
    if (matches.size === 100) break;
  }
  return [...matches];
}

function normalSize(shape: number[], plane: Plane): number {
  if (shape.length === 2) return 1;
  return plane === "XY" ? shape[0] : plane === "XZ" ? shape[1] : shape[2];
}

function planeSize(shape: number[], plane: Plane): { width: number; height: number } {
  if (shape.length === 2) return { width: shape[1], height: shape[0] };
  if (plane === "XY") return { width: shape[2], height: shape[1] };
  if (plane === "XZ") return { width: shape[2], height: shape[0] };
  return { width: shape[1], height: shape[0] };
}

function pointToSeed(point: Point, plane: Plane, index: number): Seed3D {
  if (plane === "XY") return { x: point.u, y: point.v, z: index };
  if (plane === "XZ") return { x: point.u, y: index, z: point.v };
  return { x: index, y: point.u, z: point.v };
}

function seedOnPlane(seed: Seed3D, plane: Plane, index: number): Point | null {
  if (plane === "XY") return seed.z === index ? { u: seed.x, v: seed.y } : null;
  if (plane === "XZ") return seed.y === index ? { u: seed.x, v: seed.z } : null;
  return seed.x === index ? { u: seed.y, v: seed.z } : null;
}

function safeMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message
    ? sanitizeRendererError(error.message)
    : fallback;
}

function childFrom(output: unknown, parent: ResearchResult) {
  if (!output || typeof output !== "object")
    throw new Error(
      "The correction did not return an immutable child revision.",
    );
  const record = output as {
    result?: ResearchResult;
    measurements?: Array<Record<string, unknown>>;
  };
  const child = record.result;
  if (
    !child ||
    typeof child.id !== "string" ||
    child.id === parent.id ||
    child.parent_id !== parent.id ||
    child.source_id !== parent.source_id ||
    typeof child.revision_hash !== "string" ||
    child.review != null
  )
    throw new Error(
      "The correction response was not a new unreviewed child of the selected revision.",
    );
  return { result: child, measurements: record.measurements };
}

export function ResearchCorrectionPanel({
  api,
  result,
  points,
  setPoints,
  report,
  onResult,
  onUndo,
  onRedo,
  onViewChange,
  onPreviewChange,
  onMutationBusyChange,
  planeSpacing,
  viewReady,
  busy,
  canUndo,
  canRedo,
  selectedObject,
  onLabelChange,
  currentPlane,
}: {
  api: ResearchDesktopApi;
  result: ResearchResult | null;
  points: Point[];
  setPoints: React.Dispatch<React.SetStateAction<Point[]>>;
  report: <T>(
    work: () => Promise<T>,
    fallback: string,
  ) => Promise<T | undefined>;
  onResult: (
    result: ResearchResult,
    measurements?: Array<Record<string, unknown>>,
  ) => Promise<boolean>;
  onUndo: () => Promise<void>;
  onRedo: () => Promise<void>;
  onViewChange: (plane: Plane, index: number) => void;
  onPreviewChange: (preview: CorrectionPreview | null) => void;
  onMutationBusyChange: (busy: boolean) => void;
  planeSpacing: { u: number; v: number; unit: string } | null;
  viewReady: boolean;
  busy: boolean;
  canUndo: boolean;
  canRedo: boolean;
  selectedObject?: CorrectionObjectTarget | null;
  onLabelChange?: (label: number | null) => void;
  currentPlane?: { plane: Plane; index: number };
}): React.JSX.Element {
  const [info, setInfo] = useState<Info | null>(null);
  const [infoError, setInfoError] = useState<string | null>(null);
  const [plane, setPlane] = useState<Plane>("XY");
  const [index, setIndex] = useState(0);
  const [label, setLabel] = useState(0);
  const [mergeFilter, setMergeFilter] = useState("");
  const [newLabel, setNewLabel] = useState(1);
  const [mergeLabels, setMergeLabels] = useState<number[]>([]);
  const [mergeTarget, setMergeTarget] = useState(1);
  const [radius, setRadius] = useState(1);
  const [tool, setTool] = useState("pick");
  const [boundary, setBoundary] = useState<Boundary | null>(null);
  const [boundaryLoading, setBoundaryLoading] = useState(false);
  const [boundaryError, setBoundaryError] = useState<string | null>(null);
  const [selectedVertex, setSelectedVertex] = useState(0);
  const [seedPoints2D, setSeedPoints2D] = useState<{
    plane: Plane;
    index: number;
    points: Point[];
  } | null>(null);
  const [seedPoints3D, setSeedPoints3D] = useState<Seed3D[]>([]);
  const [splitMode, setSplitMode] = useState<"2D" | "3D">("2D");
  const [roiId, setRoiId] = useState("roi-1");
  const [slabStart, setSlabStart] = useState(0);
  const [slabStop, setSlabStop] = useState(1);
  const [roiChannels, setRoiChannels] = useState<number[]>([0]);
  const [remeasureChannels, setRemeasureChannels] = useState<number[]>([0]);
  const [mutationBusy, setMutationBusy] = useState(false);
  const [targetError, setTargetError] = useState<string | null>(null);
  const requestedPlane = useRef(currentPlane);
  requestedPlane.current = currentPlane;
  const requestedObject = useRef(selectedObject);
  requestedObject.current = selectedObject;
  const locked = busy || mutationBusy || Boolean(targetError);
  const deletionScope = useId();
  const { valid, setValidity } = useNumericValidity();
  const commitLocked = locked || !valid;
  // The engine limits a stroke to 512 voxels on either in-plane axis.
  const radiusLimit = planeSpacing ? Math.min(1e12, 512 * Math.min(planeSpacing.u, planeSpacing.v)) : 1e12;

  useEffect(() => {
    let active = true;
    setPoints([]);
    setSeedPoints2D(null);
    setSeedPoints3D([]);
    setBoundary(null);
    setBoundaryError(null);
    setBoundaryLoading(false);
    setSelectedVertex(0);
    setInfo(null);
    setInfoError(null);
    setMergeLabels([]);
    setMergeFilter("");
    setLabel(0);
    if (!result) return () => void (active = false);
    void api
      .execute("correction_info", {
        result_id: result.id,
        revision_hash: result.revision_hash,
      })
      .then((value) => {
        if (!active) return;
        const next = value as Info;
        if (
          next.result_id !== result.id ||
          next.revision_hash !== result.revision_hash ||
          !Array.isArray(next.shape) ||
          !Array.isArray(next.label_ids) ||
          !Array.isArray(next.measurement_channels) ||
          (next.label_sha256 !== null && typeof next.label_sha256 !== "string")
        )
          throw new Error(
            "Correction information did not match the selected exact revision.",
          );
        const requested = requestedObject.current;
        const existing = requested
          ? requested.result_id === next.result_id && requested.revision_hash === next.revision_hash && next.label_ids.includes(requested.label) ? requested.label : 0
          : 0;
        const view = requestedPlane.current;
        const preservePlane = view && next.shape.length === 3 &&
          Number.isInteger(view.index) && view.index >= 0 && view.index < normalSize(next.shape, view.plane);
        const nextPlane = preservePlane ? view.plane : "XY";
        const nextIndex = preservePlane ? view.index : 0;
        setPlane(nextPlane);
        setIndex(nextIndex);
        setSlabStart(nextIndex);
        setSlabStop(nextIndex + 1);
        if (view?.plane !== nextPlane || view.index !== nextIndex) onViewChange(nextPlane, nextIndex);
        setInfo(next);
        setTool(!next.label_sha256 ? "roi" : existing ? "paint" : next.label_ids.length ? "pick" : "add");
        setLabel(existing);
        setNewLabel(smallestUnused(next.label_ids) ?? 1);
        const defaultChannels = next.measurement_channels.slice(0, 1).map((c) => c.index);
        setRemeasureChannels(defaultChannels.length ? defaultChannels : [0]);
        setMergeTarget(existing);
        setRoiChannels(
          next.measurement_channels.length ? [next.measurement_channels[0].index] : [],
        );
      })
      .catch((caught) => {
        if (active)
          setInfoError(
            safeMessage(
              caught,
              "Could not bind corrections to this exact result revision.",
            ),
          );
      });
    return () => {
      active = false;
    };
  }, [
    api,
    result?.id,
    result?.revision_hash,
    onViewChange,
    setPoints,
  ]);

  // A population selection is an explicit target, not a request to reinitialize
  // correction drafts. Validate against the engine's complete exact-revision IDs.
  // Apply it before the picker becomes interactive so a late reset cannot
  // discard a label chosen on the first frame.
  useLayoutEffect(() => {
    setTargetError(null);
    if (!info) return;
    if (!selectedObject) {
      // Keep a partially typed ID editable. Clear a previous valid target when
      // the image selection is cleared or a background pixel is picked.
      setLabel((previous) => info.label_ids.includes(previous) ? 0 : previous);
      return;
    }
    if (selectedObject.result_id !== info.result_id || selectedObject.revision_hash !== info.revision_hash ||
        !Number.isSafeInteger(selectedObject.label) || !info.label_ids.includes(selectedObject.label)) {
      setTargetError("The selected object is absent from this exact correction revision. Return to Statistics & objects and select it again.");
      return;
    }
    setLabel(selectedObject.label);
  }, [info, selectedObject?.result_id, selectedObject?.revision_hash, selectedObject?.label]);

  const availableLabels = useMemo(() => new Set(info?.label_ids), [info?.label_ids]);
  const selected = !targetError && availableLabels.has(label);
  const savedSeeds = useMemo(() => {
    if (splitMode === "2D")
      return seedPoints2D?.plane === plane && seedPoints2D.index === index
        ? seedPoints2D.points
        : [];
    return seedPoints3D
      .map((seed) => seedOnPlane(seed, plane, index))
      .filter((point): point is Point => point !== null);
  }, [index, plane, seedPoints2D, seedPoints3D, splitMode]);

  useEffect(() => {
    if (tool !== "vertex" || !result || !info || !selected || !viewReady) {
      setBoundary(null);
      setBoundaryError(null);
      setBoundaryLoading(false);
      return;
    }
    let active = true;
    setBoundary(null);
    setBoundaryError(null);
    setBoundaryLoading(true);
    setSelectedVertex(0);
    setPoints([]);
    void api
      .execute("correction_info", {
        result_id: result.id,
        revision_hash: result.revision_hash,
        label,
        plane,
        index,
      })
      .then((value) => {
        if (!active) return;
        const response = value as Info & { boundary?: Boundary };
        const next = response.boundary;
        if (
          response.result_id !== result.id ||
          response.revision_hash !== result.revision_hash ||
          response.label_sha256 !== info.label_sha256 ||
          !next ||
          next.label !== label ||
          next.plane !== plane ||
          next.index !== index ||
          !Array.isArray(next.vertices_uv) ||
          next.vertices_uv.length < 3 ||
          next.vertices_uv.length > 96 ||
          next.vertices_uv.some(
            (point) => !Number.isFinite(point.u) || !Number.isFinite(point.v),
          )
        )
          throw new Error(
            "Editable boundary did not match the selected exact label revision.",
          );
        setBoundary(next);
        setPoints(next.vertices_uv.map((point) => ({ ...point })));
      })
      .catch((caught) => {
        if (active)
          setBoundaryError(
            safeMessage(caught, "Could not load this label's editable boundary."),
          );
      })
      .finally(() => {
        if (active) setBoundaryLoading(false);
      });
    return () => {
      active = false;
    };
  }, [api, index, info, label, plane, result, selected, setPoints, tool, viewReady]);

  const moveVertex = useCallback(
    (vertexIndex: number, point: Point) => {
      if (!boundary || locked || vertexIndex < 0 || vertexIndex >= boundary.vertices_uv.length)
        return;
      const size = planeSize(info?.shape ?? [], plane);
      const next = boundary.vertices_uv.map((value) => ({ ...value }));
      next[vertexIndex] = {
        u: Math.min(size.width - 1, Math.max(0, point.u)),
        v: Math.min(size.height - 1, Math.max(0, point.v)),
      };
      setSelectedVertex(vertexIndex);
      setPoints(next);
    },
    [boundary, info?.shape, locked, plane, setPoints],
  );

  // The canvas must already use the indicated action on the first visible frame.
  useLayoutEffect(() => {
    if (!result || !info || tool === "channels" || tool === "merge" ||
        (tool === "vertex" && selected && !boundary) || targetError) {
      onPreviewChange(null);
      return;
    }
    if (tool === "pick" || (!selected && tool !== "add" && tool !== "roi")) {
      onPreviewChange({ kind: "pick", savedSeeds: [] });
      return;
    }
    if (tool === "paint" || tool === "erase")
      onPreviewChange({
        kind: "brush",
        radiusU: planeSpacing ? radius / planeSpacing.u : 0,
        radiusV: planeSpacing ? radius / planeSpacing.v : 0,
        unit: planeSpacing?.unit ?? "physical units",
        savedSeeds: [],
      });
    else if (tool === "split") onPreviewChange({ kind: "seeds", savedSeeds });
    else if (tool === "vertex" && boundary)
      onPreviewChange({
        kind: "vertices",
        savedSeeds: [],
        sourceVertices: boundary.vertices_uv,
        selectedIndex: selectedVertex,
        onSelectVertex: setSelectedVertex,
        onMoveVertex: moveVertex,
      });
    else onPreviewChange({ kind: "polygon", savedSeeds: [] });
  }, [
    boundary,
    info,
    selected,
    targetError,
    moveVertex,
    onPreviewChange,
    planeSpacing,
    radius,
    result,
    savedSeeds,
    selectedVertex,
    tool,
  ]);

  useLayoutEffect(() => () => onPreviewChange(null), [onPreviewChange]);

  if (!result)
    return (
      <div className="research-panel">
        <h2>Edit labels & ROIs</h2>
        <p>Select a segmentation result to edit labels or add an ROI.</p>
      </div>
    );
  if (!info)
    return (
      <div className="research-panel">
        <h2>Edit labels & ROIs</h2>
        {infoError ? (
          <p role="alert">{infoError}</p>
        ) : (
          <p>Loading labels…</p>
        )}
      </div>
    );

  const drawing = tool !== "pick" && tool !== "merge" && tool !== "channels" &&
    (selected || tool === "add" || tool === "roi");
  const targetsLabel = !["add", "merge", "roi", "channels"].includes(tool);
  const selectLabel = (value: number) => {
    if (label === value) return;
    setLabel(value);
    setPoints([]);
    setSeedPoints2D(null);
    setSeedPoints3D([]);
    onLabelChange?.(availableLabels.has(value) ? value : null);
  };
  const hasLabels = typeof info.label_sha256 === "string";
  const polygon = points.length >= 3;
  const movedVertices = boundary
    ? points.flatMap((point, pointIndex) => {
        const source = boundary.vertices_uv[pointIndex];
        return source && (source.u !== point.u || source.v !== point.v)
          ? [pointIndex]
          : [];
      })
    : [];
  const vertexValid =
    Boolean(boundary) &&
    points.length === boundary?.vertices_uv.length &&
    movedVertices.length === 1;
  const planeLimit = normalSize(info.shape, plane);
  const newLabelValid =
    Number.isInteger(newLabel) &&
    newLabel >= 1 &&
    newLabel <= MAX_LABEL &&
    !availableLabels.has(newLabel);
  const mergeValid =
    mergeLabels.length >= 2 &&
    mergeLabels.length <= 32 &&
    mergeLabels.includes(mergeTarget);
  const seeds = splitMode === "3D" ? seedPoints3D : savedSeeds;
  const splitValid = seeds.length >= 2 && seeds.length <= 32;
  const slabValid =
    Number.isInteger(slabStart) &&
    Number.isInteger(slabStop) &&
    slabStart >= 0 &&
    slabStart <= index &&
    slabStop > index &&
    slabStop <= planeLimit;

  const setMutation = (value: boolean) => {
    setMutationBusy(value);
    onMutationBusyChange(value);
  };
  const mutate = async (work: () => Promise<void>) => {
    if (commitLocked) return;
    setMutation(true);
    try {
      await work();
    } finally {
      setMutation(false);
    }
  };
  // An extended local model allowance belongs to inference. Editing uses
  // the ordinary working limit and leaves the parent receipt untouched.
  const editingBudget = typeof result.working_bytes === "number"
    ? { working_bytes: Math.min(result.working_bytes, STANDARD_ALLOWANCE) }
    : {};
  const apply = async (operation: Record<string, unknown>) => {
    if (!info.label_sha256) return;
    const child = await report(async () => {
      const output = await api.execute("correct_result", {
        result_id: result.id,
        revision_hash: result.revision_hash,
        operations: [
          { ...operation, expected_input_sha256: info.label_sha256 },
        ],
        ...editingBudget,
      });
      return childFrom(output, result);
    }, "Correction could not be applied to this exact revision.");
    if (child) await onResult(child.result, child.measurements);
  };
  const planeOperation = (op: "brush" | "polygon_add" | "polygon_replace") =>
    op === "brush"
      ? {
          op,
          mode: tool === "erase" ? "erase" : "paint",
          plane,
          index,
          points,
          radius,
          label,
        }
      : {
          op,
          plane,
          index,
          points,
          label: op === "polygon_add" ? newLabel : label,
        };
  const addRoi = async () => {
    const child = await report(async () => {
      const output = await api.execute("roi_add", {
        result_id: result.id,
        revision_hash: result.revision_hash,
        roi: {
          annotation_id: roiId,
          plane,
          index,
          points,
          slab_start: slabStart,
          slab_stop_exclusive: slabStop,
        },
        measurement_channels: roiChannels,
        ...editingBudget,
      });
      return childFrom(output, result);
    }, "ROI could not be added to this exact revision.");
    if (child) await onResult(child.result, child.measurements);
  };
  const changePlane = (next: Plane) => {
    if (next === plane) return;
    setPlane(next);
    setIndex(0);
    setSlabStart(0);
    setSlabStop(1);
    setPoints([]);
    if (splitMode === "2D") setSeedPoints2D(null);
    onViewChange(next, 0);
  };
  const changeIndex = (next: number) => {
    if (next === index) return true;
    setIndex(next);
    setSlabStart(next);
    setSlabStop(next + 1);
    setPoints([]);
    if (splitMode === "2D") setSeedPoints2D(null);
    onViewChange(plane, next);
    return true;
  };
  const changeSplitMode = (next: "2D" | "3D") => {
    setSplitMode(next);
    setPoints([]);
    setSeedPoints2D(null);
  };
  const addSeeds = () => {
    if (!points.length) return;
    if (splitMode === "3D")
      setSeedPoints3D((old) => [
        ...old,
        ...points.map((point) => pointToSeed(point, plane, index)),
      ]);
    else setSeedPoints2D({ plane, index, points });
    setPoints([]);
  };

  return (
    <div className="research-panel research-correction">
      <strong className="correction-result" title={`${result.created_at}, revision ${result.revision_hash}`}>
        {maskChoiceTitle(result)}
      </strong>
      {targetError && <p role="alert">{targetError}</p>}
      <p>Edits save a new revision.</p>
      <div className="research-actions">
        <button
          disabled={commitLocked || !canUndo}
          onClick={() => void mutate(onUndo)}
        >
          Undo revision
        </button>
        <button
          disabled={commitLocked || !canRedo}
          onClick={() => void mutate(onRedo)}
        >
          Redo revision
        </button>
      </div>
      {info.shape.length === 3 && <div className="research-grid">
        <label>
          Plane
          <select
            aria-label="Correction plane"
            value={plane}
            disabled={locked}
            onChange={(event) => changePlane(event.target.value as Plane)}
          >
            <option>XY</option>
            <option>XZ</option>
            <option>YZ</option>
          </select>
        </label>
        <label>
          Plane index
          <ValidatedNumberInput key={plane} label="Correction plane index" integer stepper commitOnChange
            minimum={0} maximum={planeLimit - 1} value={index} disabled={locked}
            onValidity={ok => setValidity("index", ok)} onValue={changeIndex} />
        </label>
      </div>}
      {targetsLabel && info.label_ids.length > 0 && (
        <label>
          Label
          {info.label_ids.length <= 1000 ? (
            <select aria-label="Correction label" value={selected ? label : ""} disabled={locked || !viewReady}
              onChange={(event) => selectLabel(Number(event.target.value))}>
              <option value="">{targetError ? "Selected object unavailable" : "Choose a label"}</option>
              {info.label_ids.map((value) => <option key={value} value={value}>{value}</option>)}
            </select>
          ) : (
            <input type="number" min={1} max={MAX_LABEL} step={1} aria-label="Correction label"
              placeholder="Label ID" value={label || ""} disabled={locked || !viewReady}
              onChange={(event) => selectLabel(Number(event.target.value))} />
          )}
          {label !== 0 && !selected && !targetError && <span role="alert">No such label in this result.</span>}
        </label>
      )}
      <label>
        Tool
        <select
          aria-label="Correction tool"
          value={tool}
          disabled={locked}
          onChange={(event) => {
            setTool(event.target.value);
            setPoints([]);
            setMergeLabels([]);
            setMergeFilter("");
          }}
        >
            {hasLabels && <option value="pick" disabled={!info.label_ids.length}>Select on image</option>}
            <option value="paint" disabled={!hasLabels}>Paint brush</option>
            <option value="erase" disabled={!hasLabels}>Erase brush</option>
            <option value="add" disabled={!hasLabels}>Add polygon</option>
            <option value="replace" disabled={!hasLabels}>Replace boundary polygon</option>
            <option value="vertex" disabled={!hasLabels}>Move one boundary vertex</option>
            <option value="split" disabled={!hasLabels}>Seeded watershed split</option>
            {info.label_ids.length > 1 && <option value="merge">Merge labels</option>}
            {canRemeasureScalarLabels(result) && (
              <option value="channels" disabled={!hasLabels || !info.measurement_channels.length}>
                Measure raw channels
              </option>
            )}
          <option value="roi">Measure ROI</option>
        </select>
      </label>
      {targetsLabel && !selected && !targetError && info.label_ids.length > 0 && (
        <p>Click an object on the image or choose its label.</p>
      )}
      {(tool === "paint" || tool === "erase") && (
        <label>
          Brush radius ({planeSpacing ? displayMeasurementUnit(planeSpacing.unit) : "declared unit"})
          <ValidatedNumberInput label="Physical brush radius" value={radius} minimum={1e-12} maximum={radiusLimit}
            disabled={locked} commitOnChange onValue={value => { setRadius(value); return true; }}
            onValidity={ok => setValidity("radius", ok)} />
          {radius > radiusLimit && <small role="alert">At this scale the maximum radius is {radiusLimit}.</small>}
        </label>
      )}
      {tool === "add" && (
        <label>
          New unused label ID
          <ValidatedNumberInput label="New unused label ID" integer stepper commitOnChange
            minimum={1} maximum={MAX_LABEL} value={newLabel} disabled={locked}
            onValidity={ok => setValidity("newLabel", ok)} onValue={value => { setNewLabel(value); return true; }} />
        </label>
      )}
      {tool === "vertex" && selected && (
        <fieldset className="research-vertex-editor" disabled={locked}>
          <legend>Selected boundary vertex</legend>
          {boundaryLoading ? (
            <p role="status">Loading exact label boundary…</p>
          ) : boundaryError ? (
            <p role="alert">{boundaryError}</p>
          ) : boundary ? (
            <>
              <p>
                Vertex {selectedVertex + 1} of {boundary.vertices_uv.length} on {boundary.plane}{" "}
                {boundary.index}. Drag the selected handle on the image or move it one voxel.
              </p>
              {boundary.simplified && (
                <p>The displayed outer boundary is deterministically simplified to a bounded vertex set.</p>
              )}
              <div className="research-actions">
                <button
                  aria-label="Select previous boundary vertex"
                  onClick={() =>
                    setSelectedVertex(
                      (selectedVertex - 1 + boundary.vertices_uv.length) %
                        boundary.vertices_uv.length,
                    )
                  }
                >
                  Previous vertex
                </button>
                <button
                  aria-label="Select next boundary vertex"
                  onClick={() =>
                    setSelectedVertex((selectedVertex + 1) % boundary.vertices_uv.length)
                  }
                >
                  Next vertex
                </button>
                {([
                  ["left", -1, 0],
                  ["right", 1, 0],
                  ["up", 0, -1],
                  ["down", 0, 1],
                ] as const).map(([direction, du, dv]) => (
                  <button
                    key={direction}
                    aria-label={`Nudge selected vertex ${direction} one voxel`}
                    onClick={() => {
                      const current =
                        points[selectedVertex] ?? boundary.vertices_uv[selectedVertex];
                      moveVertex(selectedVertex, { u: current.u + du, v: current.v + dv });
                    }}
                  >
                    {direction[0].toUpperCase() + direction.slice(1)} 1
                  </button>
                ))}
              </div>
              <div className="research-actions">
                <button
                  onClick={() =>
                    setPoints(boundary.vertices_uv.map((point) => ({ ...point })))
                  }
                >
                  Reset boundary vertex
                </button>
                <button
                  className="vertex-commit-button"
                  disabled={!valid || !viewReady || !vertexValid}
                  onClick={() =>
                    void mutate(() =>
                      apply({
                        op: "move_boundary_vertex",
                        plane,
                        index,
                        label,
                        source_vertices: boundary.vertices_uv,
                        vertices: points,
                      }),
                    )
                  }
                >
                  Commit boundary vertex
                </button>
              </div>
            </>
          ) : null}
        </fieldset>
      )}
      {drawing && <div className="research-actions">
        <button
          disabled={locked || !points.length}
          onClick={() => setPoints([])}
        >
          Clear drawn points
        </button>
        {(tool === "paint" || tool === "erase") && (
          <button className="research-primary"
            disabled={commitLocked || !viewReady || !points.length || !selected || radius < 1e-12 || radius > radiusLimit}
            onClick={() => void mutate(() => apply(planeOperation("brush")))}
          >
            Commit brush
          </button>
        )}
        {tool === "add" && (
          <button className="research-primary"
            disabled={commitLocked || !hasLabels || !viewReady || !polygon || !newLabelValid}
            onClick={() =>
              void mutate(() => apply(planeOperation("polygon_add")))
            }
          >
            Commit add polygon
          </button>
        )}
        {tool === "replace" && (
          <button className="research-primary"
            disabled={commitLocked || !viewReady || !polygon || !selected}
            onClick={() =>
              void mutate(() => apply(planeOperation("polygon_replace")))
            }
          >
            Commit boundary polygon
          </button>
        )}
      </div>}

      {hasLabels && targetsLabel && <div className="correction-whole-label">
        <button type="button" className="correction-delete"
          disabled={commitLocked || !selected || !viewReady}
          aria-describedby={selected ? deletionScope : undefined}
          onClick={() => void mutate(() => apply({ op: "delete", label }))}
        >
          Delete selected label
        </button>
        {selected && <small id={deletionScope}>#{label}{info.shape.length === 3 ? " across all planes" : " in this mask"}</small>}
      </div>}
      {tool === "merge" && <fieldset disabled={locked || !hasLabels || !viewReady}>
        <legend>Merge labels</legend>
        {info.label_ids.length > 100 && <label>
          Find label
          <input type="search" value={mergeFilter} onChange={(event) => setMergeFilter(event.target.value)} />
        </label>}
        <div className="research-label-list">
          {mergeCandidates(info.label_ids, mergeFilter, mergeLabels).map((value) => (
            <label className="research-check" key={value}>
              <input
                type="checkbox"
                aria-label={`Merge label ${value}`}
                checked={mergeLabels.includes(value)}
                disabled={mergeLabels.length >= 32 && !mergeLabels.includes(value)}
                onChange={(event) => {
                  const next = event.target.checked
                    ? [...mergeLabels, value]
                    : mergeLabels.filter((item) => item !== value);
                  setMergeLabels(next);
                  if (!next.includes(mergeTarget)) setMergeTarget(next[0] ?? 1);
                }}
              />
              Label {value}
            </label>
          ))}
        </div>
        <p>{mergeLabels.length} selected of 32 maximum{info.label_ids.length > 100 ? ". Showing up to 100 matches." : ""}</p>
        <label>
          Retained merge label
          <select
            aria-label="Retained merge label"
            value={mergeLabels.includes(mergeTarget) ? mergeTarget : ""}
            onChange={(event) => setMergeTarget(Number(event.target.value))}
          >
            {!mergeLabels.length && (
              <option value="">Select merge labels</option>
            )}
            {mergeLabels.map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </select>
        </label>
        <button
          className="research-primary" disabled={!valid || !mergeValid}
          onClick={() =>
            void mutate(() =>
              apply({
                op: "merge",
                source_labels: mergeLabels,
                target_label: mergeTarget,
              }),
            )
          }
        >
          Merge selected labels
        </button>
      </fieldset>}

      {tool === "split" && (
        <fieldset disabled={locked}>
          <legend>Watershed seeds</legend>
          <label>
            Split mode
            <select
              aria-label="Split mode"
              value={splitMode}
              onChange={(event) =>
                changeSplitMode(event.target.value as "2D" | "3D")
              }
            >
              <option value="2D">2D selected plane</option>
              <option value="3D" disabled={info.shape.length < 3}>
                3D ZYX across planes
              </option>
            </select>
          </label>
          <div className="research-actions">
            <button
              disabled={!valid || !points.length || seeds.length + points.length > 32}
              onClick={addSeeds}
            >
              {splitMode === "3D" ? "Add drawn 3D seeds" : "Use drawn 2D seeds"}
            </button>
            <button
              disabled={!seeds.length}
              onClick={() => {
                setSeedPoints2D(null);
                setSeedPoints3D([]);
              }}
            >
              Clear saved seeds
            </button>
            <button
              className="research-primary" disabled={!valid || !viewReady || !selected || !splitValid}
              onClick={() =>
                void mutate(() =>
                  apply(
                    splitMode === "3D"
                      ? {
                          op: "watershed_split",
                          label,
                          mode: "3D",
                          seeds: seedPoints3D,
                        }
                      : {
                          op: "watershed_split",
                          label,
                          mode: "2D",
                          plane,
                          index,
                          seeds: savedSeeds,
                        },
                  ),
                )
              }
            >
              Commit seeded split
            </button>
          </div>
          <p>
            {seeds.length} saved {splitMode === "3D" ? "XYZ" : "plane"} seeds;
            draw voxel centers on the current exact plane.
          </p>
        </fieldset>
      )}

      {tool === "channels" && canRemeasureScalarLabels(result) && (
        <>
          <h3>Measure raw scalar channels</h3>
          <fieldset disabled={locked}>
            <legend>Reporter channels (up to 32)</legend>
            <div className="research-label-list">
              {info.measurement_channels.slice(0, 32).map((channel) => (
                <label className="research-check" key={channel.index}>
                  <input
                    type="checkbox"
                    aria-label={`Remeasure ${channel.name}`}
                    checked={remeasureChannels.includes(channel.index)}
                    onChange={(event) =>
                      setRemeasureChannels((old) =>
                        event.target.checked
                          ? [...old, channel.index].sort((a, b) => a - b)
                          : old.filter((value) => value !== channel.index),
                      )
                    }
                  />
                  {channel.name}
                </label>
              ))}
            </div>
          </fieldset>
          <p className="research-derived-notice">
            Reads only selected raw scalar channels on this exact saved label grid and saves a new
            child revision without mutating the original mask.
          </p>
          <button
            type="button"
            className="research-primary" disabled={commitLocked || !remeasureChannels.length}
            onClick={() =>
              void mutate(async () => {
                const output = await report(
                  () =>
                    api.execute("remeasure_labels", {
                      result_id: result.id,
                      revision_hash: result.revision_hash,
                      measurement_channels: remeasureChannels,
                    }),
                  "Could not measure selected raw channels.",
                );
                if (!output) return;
                const child = childFrom(output, result);
                await onResult(child.result, child.measurements);
              })
            }
          >
            Measure selected channels
          </button>
        </>
      )}

      {tool === "roi" && (
        <>
          <h3>Polygon ROI</h3>
          <label>
            ROI ID
            <input
              aria-label="ROI ID"
              value={roiId}
              disabled={locked}
              onChange={(event) => setRoiId(event.target.value)}
            />
          </label>
          {info.shape.length === 3 && <div className="research-grid">
            <label>
              Slab start
              <ValidatedNumberInput label="ROI slab start" integer stepper commitOnChange
                minimum={0} maximum={index} value={slabStart} disabled={locked} restoreToken={index}
                onValidity={ok => setValidity("slabStart", ok)} onValue={value => { setSlabStart(value); return true; }} />
            </label>
            <label>
              Slab stop exclusive
              <ValidatedNumberInput label="ROI slab stop" integer stepper commitOnChange
                minimum={index + 1} maximum={planeLimit} value={slabStop} disabled={locked} restoreToken={index}
                onValidity={ok => setValidity("slabStop", ok)} onValue={value => { setSlabStop(value); return true; }} />
            </label>
          </div>}
          <fieldset disabled={locked}>
            <legend>Exact result measurement values (up to 16)</legend>
            <div className="research-label-list">
              {info.measurement_channels.slice(0, 16).map((channel) => (
                  <label className="research-check" key={channel.index}>
                    <input
                      type="checkbox"
                      aria-label={`Measure ${channel.name}`}
                      checked={roiChannels.includes(channel.index)}
                      onChange={(event) =>
                        setRoiChannels((old) =>
                          event.target.checked
                            ? [...old, channel.index].sort((a, b) => a - b)
                            : old.filter((value) => value !== channel.index),
                        )
                      }
                    />
                    {channel.name}
                  </label>
                ))}
            </div>
          </fieldset>
          {info.measurement_channels[0] && (
            <p className="research-derived-notice">
              Measurement basis: {info.measurement_channels[0].basis}. ROI statistics
              remain bound to these exact result values.
            </p>
          )}
          <button className="research-primary"
            disabled={
              commitLocked ||
              !viewReady ||
              !polygon ||
              !roiId.trim() ||
              !slabValid ||
              !roiChannels.length
            }
            onClick={() => void mutate(addRoi)}
          >
            Add measured ROI
          </button>
        </>
      )}
      {!viewReady && <p role="status">Loading selected plane…</p>}
      {drawing && (points.length > 0 || !info.label_sha256) && (
        <p>{!info.label_sha256 && "ROI measurements only. This result has no labels. "}{points.length} drawn {points.length === 1 ? "point" : "points"}</p>
      )}
      <details><summary>Technical record</summary>
        <p>Result <code style={{ overflowWrap: "anywhere" }}>{result.id}</code></p>
        <p>Revision <code style={{ overflowWrap: "anywhere" }}>{result.revision_hash}</code></p>
        {info.label_sha256 && <p>Label fingerprint <code style={{ overflowWrap: "anywhere" }}>{info.label_sha256}</code></p>}
        <p>Drawn points use voxel-centre coordinates on the displayed result.</p>
      </details>
    </div>
  );
}
