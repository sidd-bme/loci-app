import { Fragment, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import type {
  ResearchDesktopApi,
  ResearchResult,
  ResearchSnapshot,
} from "../shared/research-contracts";

import { displayMeasurementUnit } from "./measurement-unit";
import { resultSummary } from "./result-presentation";
import { selectionKey } from "./source-selection";
import { maskChoiceTitle } from "./result-title";
import { TrajectoryMetrics } from "./TrajectoryMetrics";
import { TemporalEventTrace } from "./TemporalEventTrace";
import { RadialProfilePanel } from "./RadialProfile";
import { ParticleMotionPanel } from "./ParticleMotion";
import type { RadialFootprint } from "./radial-footprint";
import { AssociationPicker, TrackingRows } from "./TrackingRows";
import type { ZooTransfer } from "./model-zoo/ZooSetup";
import { TrackastraComparison } from "./TrackastraComparison";
import "./ResearchTemporalPanel.css";

type Report = <T>(
  work: () => Promise<T>,
  fallback: string,
) => Promise<T | undefined>;

type DraftFrame =
  | { key: string; kind: "observed"; resultId: string; revisionHash: string; time: string }
  | {
      key: string;
      kind: "missing";
      frameId: string;
      time: string;
      reason: string;
    };

type Detection = {
  label: string;
  centroid_world_xyz: number[];
  measure: number | null;
};
type TrackFrame = { frame_id: string; time_s: number; detections: Detection[] };
type TrackEdge = {
  source_frame_id: string;
  source_label: string;
  target_frame_id: string;
  target_label: string;
  cost: number;
  gap: number;
  identity_uncertain: boolean;
  provenance: "automatic" | "manual";
};
type TrackHypothesis = {
  kind: string;
  frame_id: string;
  label: string;
  candidate_frame_id: string;
  candidate_labels: string[];
  reason: string;
};
type TrajectoryPoint = {
  frame_id: string;
  label: string;
  time_s: number;
  centroid_world_xyz: number[];
  measure: number | null;
  speed: number | null;
  displacement: number;
  path_length: number;
  gap_before: number | null;
};
export type TrackingGraph = {
  frames: TrackFrame[];
  edges: TrackEdge[];
  hypotheses: TrackHypothesis[];
  trajectories: TrajectoryPoint[][];
};
type GapInteropSummary = {
  edge_count: number;
  gap_edge_count: number;
  max_observed_gap_frames: number;
  uncertain_edge_count: number;
  hypothesis_count: number;
  missing_frame_count: number;
  adjacent_only_interop: {
    adjacent_frames_only: boolean;
    exports_aut: false;
    note: string;
  };
};
export type TrackingRecord = {
  result: ResearchResult;
  tracking: TrackingGraph;
  inputs?: Array<Record<string, unknown>>;
  settings?: Record<string, unknown>;
  units?: { position?: string; time?: string; speed?: string };
  trajectory_metrics?: unknown;
  gap_summary?: GapInteropSummary;
};

export type TrackObservation = {
  result: ResearchResult;
  label: number;
  measurements: Record<string, unknown>[];
};

export type TrackViewer = {
  onFootprint?: (value: RadialFootprint | null) => void;
  sourceId: string | null;
  locked: boolean;
  selected: { id: string; revision: string; label: number; painted: boolean } | null;
  begin: () => () => boolean;
  show: (observation: TrackObservation, current: () => boolean) => Promise<boolean>;
  open: (result: ResearchResult) => void;
};

const MAX_FRAMES = 1000;
const WORKING_BYTES = 512 * 1024 ** 2;

function finite(value: string): number | null {
  if (!value.trim()) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function verifiedElapsedTime(
  result: ResearchResult,
  snapshot: ResearchSnapshot,
): number | null {
  const direct = result.selection?.elapsed_time_s;
  if (typeof direct === "number" && Number.isFinite(direct)) return direct;
  const t = result.selection?.t;
  const timing = snapshot.sources.find((item) => item.id === result.source_id)
    ?.metadata.timing;
  if (!Number.isSafeInteger(t) || t! < 0 || timing?.interval_unit !== "s") return null;
  const value = timing.elapsed_times?.[t!];
  if (typeof value === "number" && Number.isFinite(value)) return value;
  // Only the explicit OME cadence route declares a uniform acquisition grid.
  // Never fill a missing per-plane time from another source's average interval.
  const interval = timing.uniform_interval;
  if (timing.source !== "ome-time-increment" || typeof interval !== "number" ||
    !Number.isFinite(interval) || interval <= 0) return null;
  const elapsed = t! * interval;
  return Number.isFinite(elapsed) ? elapsed : null;
}

function validResult(value: unknown, parent?: ResearchResult): ResearchResult {
  if (!value || typeof value !== "object")
    throw new Error("Temporal processing returned no immutable result.");
  const result = value as ResearchResult;
  if (
    typeof result.id !== "string" ||
    typeof result.revision_hash !== "string" ||
    typeof result.source_id !== "string" ||
    (parent && (result.id === parent.id || result.parent_id !== parent.id))
  )
    throw new Error("Temporal processing returned an invalid result revision.");
  return result;
}

function validTracking(value: unknown): TrackingGraph {
  if (!value || typeof value !== "object")
    throw new Error("The engine returned no temporal observation graph.");
  const graph = value as Partial<TrackingGraph>;
  if (
    !Array.isArray(graph.frames) ||
    !Array.isArray(graph.edges) ||
    !Array.isArray(graph.hypotheses) ||
    !Array.isArray(graph.trajectories)
  )
    throw new Error("The temporal observation graph is incomplete.");
  return graph as TrackingGraph;
}

function frameName(result: ResearchResult, ordinal: number, snapshot: ResearchSnapshot): string {
  const source = snapshot.sources.find((item) => item.id === result.source_id);
  if (result.kind === "temporal-tracking" || result.kind === "tracking") {
    return `Run ${ordinal}, ${resultSummary(result)}${result.tracking_summary?.edited ? " (edited)" : ""}, ${source?.name ?? "Image unavailable"}`;
  }
  const t = result.selection?.t;
  const prefix = t != null ? "T " + (t + 1) + ", " : "";
  return `${prefix}${source?.name ?? "Image unavailable"}, ${maskChoiceTitle(result)}, ${resultSummary(result)}, Run ${ordinal}`;
}

/** Preserve every ordered frame occurrence; referenced but unlisted identities stay distinct. */
export function trackingFrameLabels(graph: TrackingGraph, includeTime = true): ReadonlyMap<string, string> {
  const labels = new Map<string, string>();
  graph.frames.forEach((frame, index) => {
    const elapsed = Number.isFinite(frame.time_s) ? `${frame.time_s} s` : "time unavailable";
    const label = `Frame ${index + 1}` + (includeTime ? ", " + elapsed : "");
    const previous = labels.get(frame.frame_id);
    labels.set(frame.frame_id, previous ? `${previous} / ${label}` : label);
  });
  if (!includeTime) return labels;
  let unlisted = 0;
  const remember = (id: string) => {
    if (!labels.has(id)) labels.set(id, `Unlisted frame ${++unlisted}`);
  };
  graph.edges.forEach((edge) => { remember(edge.source_frame_id); remember(edge.target_frame_id); });
  graph.hypotheses.forEach((item) => { remember(item.frame_id); remember(item.candidate_frame_id); });
  graph.trajectories.forEach((trajectory) => trajectory.forEach((point) => remember(point.frame_id)));
  return labels;
}

function hypothesisLabel(kind: string): string {
  return ({ ambiguous: "Ambiguous association", split_or_merge: "Possible split or merge" } as Record<string, string>)[kind]
    ?? "Unresolved association";
}

function acquisitionKey(result: ResearchResult): string {
  const selection = result.selection;
  if (!selection) return result.id;
  return JSON.stringify([
    result.source_id,
    selection.t,
    selection.z,
    selection.x,
    selection.y,
    selection.width,
    selection.height,
    selection.level,
  ]);
}

function observedFrame(result: ResearchResult, time: string): DraftFrame {
  return { key: "observed-" + result.id, kind: "observed", resultId: result.id, revisionHash: result.revision_hash, time };
}

// Match the worker's physical-grid rule using the selected revisions, even
// when a different original image is currently visible in the workspace.
function trackingGrid(result: ResearchResult) {
  const { axes, unit, frame, affine } = result.geometry ?? {};
  return JSON.stringify([result.arrays?.labels?.shape, axes, unit, frame, affine]);
}

/** Offer a shortcut only for a single, unambiguous acquisition. No clock or gap inference. */
function timedSeries(results: ResearchResult[], snapshot: ResearchSnapshot): DraftFrame[] | null {
  if (results.length < 2 || results.length > MAX_FRAMES) return null;
  const [first] = results;
  const source = snapshot.sources.find((item) => item.id === first.source_id);
  if (!source || !first.selection || !first.arrays?.labels.shape?.length) return null;
  const geometry = (item: ResearchResult) => {
    if (!item.selection) return null;
    const { x, y, z, z_stop, width, height, level, c } = item.selection;
    return JSON.stringify([item.source_id, x, y, z, z_stop, width, height, level, c,
      trackingGrid(item), item.channel_mapping?.map((channel) => channel.source_channel)]);
  };
  const key = geometry(first);
  const ordered = [...results].sort((a, b) => (a.selection?.t ?? -1) - (b.selection?.t ?? -1));
  const frames: DraftFrame[] = [];
  let lastTime = -Infinity;
  let lastPlane: number | null = null;
  for (const result of ordered) {
    const plane = result.selection?.t;
    if (plane == null || !Number.isSafeInteger(plane) || plane < 0 ||
      (lastPlane !== null && plane !== lastPlane + 1) || geometry(result) !== key ||
      (result.source_sha256 && result.source_sha256 !== source.sha256)) return null;
    const time = verifiedElapsedTime(result, snapshot);
    if (time === null || time <= lastTime || Math.abs(time) > 1e15) return null;
    frames.push(observedFrame(result, String(time)));
    lastTime = time;
    lastPlane = plane;
  }
  return frames;
}

export function ResearchTemporalPanel({
  api,
  snapshot,
  report,
  busy,
  onBusyChange,
  onSegment,
  onOpenResult,
  onPublished,
  activeResult,
  comparison,
  trackViewer,
}: {
  comparison?: { transfer: ZooTransfer; focused: boolean };
  trackViewer?: TrackViewer;
  api: ResearchDesktopApi;
  snapshot: ResearchSnapshot;
  report: Report;
  busy: boolean;
  onBusyChange: (busy: boolean) => void;
  onSegment?: () => void;
  activeResult?: ResearchResult | null;
  onOpenResult: (result: ResearchResult) => Promise<void>;
  onPublished: (result: ResearchResult) => Promise<void>;
}): React.JSX.Element {
  const { candidates, trackingResults, choices, names, series } = useMemo(() => {
    const candidates = snapshot.results.filter((result) =>
      result.kind !== "temporal-tracking" && result.kind !== "tracking" && result.arrays?.image && result.arrays?.labels);
    return {
      candidates,
      trackingResults: snapshot.results.filter((item) => item.kind === "temporal-tracking"),
      choices: new Map(candidates.map((item) => [item.id, item])),
      names: new Map(snapshot.results.map((item, i) => [item.id, frameName(item, i + 1, snapshot)])),
      series: timedSeries(candidates, snapshot),
    };
  }, [snapshot]);
  const [frames, setFrames] = useState<DraftFrame[]>([]);
  const [declaration, setDeclaration] = useState(
    "Elapsed seconds from source metadata or manual entries.",
  );
  const [distanceMode, setDistanceMode] = useState<"fixed" | "time-aware">("fixed");
  const [maxDistance, setMaxDistance] = useState("10");
  const [maxSpeed, setMaxSpeed] = useState("2");
  const [maxGap, setMaxGap] = useState("0");
  const [maxGapSeconds, setMaxGapSeconds] = useState("");
  const [ambiguityDistance, setAmbiguityDistance] = useState("0.000000001");
  const [registration, setRegistration] = useState<"none" | "translation">("none");
  const [upsample, setUpsample] = useState("20");
  const [minimumCorrelation, setMinimumCorrelation] = useState("0.25");
  const [setupOpen, setSetupOpen] = useState(trackingResults.length === 0);
  const [loaded, setLoaded] = useState<{ data: TrackingRecord; pending?: ResearchResult[] } | null>(null);
  const [inspectId, setInspectId] = useState(trackingResults[0]?.id ?? "");
  const [removeEdge, setRemoveEdge] = useState("");
  const [sourceNode, setSourceNode] = useState("");
  const [targetNode, setTargetNode] = useState("");
  const [uncertain, setUncertain] = useState(true);
  const [editMode, setEditMode] = useState<"remove" | "add">("remove");

  const selectedGraph = trackingResults.find((item) => item.id === inspectId);
  const record = loaded && loaded.data.result.id === inspectId &&
    (selectedGraph ? loaded.data.result.revision_hash === selectedGraph.revision_hash
      : loaded.pending === snapshot.results) ? loaded.data : null;

  const resetEdit = () => {
    setRemoveEdge("");
    setSourceNode("");
    setTargetNode("");
    setUncertain(true);
  };
  const showGraph = (next: TrackingRecord) => {
    resetEdit();
    setLoaded({ data: next, pending: next.result.id === selectedGraph?.id ? undefined : snapshot.results });
    setInspectId(next.result.id);
    setSetupOpen(false);
  };
  const frameLabels = useMemo(() => record ? trackingFrameLabels(record.tracking) : new Map<string, string>(), [record]);
  const trajectoryFrames = useMemo(() => record ? trackingFrameLabels(record.tracking, false) : null, [record]);
  const graphFrameName = (id: string) => frameLabels.get(id) ?? "Frame unavailable";
  const openObservedFrame = (frameId: string) => {
    if (busy || !record) return;
    void report(async () => {
      const index = record.tracking.frames.findIndex(frame => frame.frame_id === frameId);
      const input = record.inputs?.[index];
      const exact = input && snapshot.results.find(item => item.id === frameId && item.revision_hash === input.revision_hash);
      const selection = input?.selection as ResearchResult["selection"];
      if (!exact || !selection || !exact.selection || input.result_id !== frameId || "missing_reason" in input ||
          input.time_s !== record.tracking.frames[index].time_s || input.source_id !== exact.source_id ||
          !exact.source_sha256 || input.source_sha256 !== exact.source_sha256 ||
          !snapshot.sources.some(source => source.id === exact.source_id && source.sha256 === exact.source_sha256) ||
          selectionKey(selection) !== selectionKey(exact.selection))
        throw new Error("The exact observed frame is unavailable. Restore the bound input revision before opening it.");
      await onOpenResult(exact);
    }, "Could not open the exact observed frame.");
  };
  const points = useMemo(() => record?.tracking.trajectories.flatMap((trajectory, trackIndex) =>
    trajectory.map((point) => ({ point, trackIndex }))) ?? [], [record]);
  const nodes = useMemo(() => {
    if (!record || editMode !== "add") return [];
    return record.tracking.frames.flatMap((frame, frameIndex) =>
      frame.detections.map(({ label }) => ({
        value: JSON.stringify([frame.frame_id, label]),
        frameId: frame.frame_id,
        frameIndex, label,
        text: frameLabels.get(frame.frame_id) + ", object " + label,
      })),
    );
  }, [record, frameLabels, editMode]);
  const source = nodes.find((node) => node.value === sourceNode);
  const target = nodes.find((node) => node.value === targetNode);
  const addValid = Boolean(source && target && source.frameIndex < target.frameIndex);
  const parsedTimes = frames.map((frame) => finite(frame.time));
  const observed = frames.filter((frame) => frame.kind === "observed");
  const observedCount = observed.length;
  const frameIds = frames.map((frame) => frame.kind === "observed" ? frame.resultId : frame.frameId.trim());
  const missingComplete = new Set(frameIds).size === frames.length && frames.every(
    (frame) =>
      frame.kind === "observed" || Boolean(frame.frameId.trim() && frame.reason.trim()),
  );
  const selectedFrames = observed.map(frame => choices.get(frame.resultId));
  const framesCurrent = selectedFrames.every((result, index) => result?.revision_hash === observed[index].revisionHash);
  const grids = new Set(selectedFrames.flatMap(result => result?.geometry ? [trackingGrid(result)] : []));
  const incompatible = framesCurrent && grids.size > 1;
  const rawUnit = framesCurrent && !incompatible && selectedFrames.every(result => result?.geometry?.unit)
    ? selectedFrames[0]?.geometry?.unit : undefined;
  const distanceUnit = rawUnit ? displayMeasurementUnit(rawUnit) : incompatible ? "grids differ" : "unit unverified";
  const timesValid =
    parsedTimes.every((time) => time !== null && Math.abs(time) <= 1e15) &&
    parsedTimes.every((time, index) => index === 0 || time! > parsedTimes[index - 1]!);
  const parsedMaxGapSeconds = maxGapSeconds.trim() === "" ? null : finite(maxGapSeconds);
  const gapSecondsValid = maxGapSeconds.trim() === "" || (parsedMaxGapSeconds !== null && parsedMaxGapSeconds > 0);
  const distanceValid = distanceMode === "fixed"
    ? finite(maxDistance) !== null && finite(maxDistance)! >= 0
    : finite(maxSpeed) !== null && finite(maxSpeed)! >= 0 &&
      (maxDistance.trim() === "" || (finite(maxDistance) !== null && finite(maxDistance)! >= 0));
  const settingsValid =
    distanceValid &&
    gapSecondsValid &&
    finite(maxGap) !== null && Number.isSafeInteger(Number(maxGap)) &&
    Number(maxGap) >= 0 &&
    Number(maxGap) <= 1000 &&
    finite(ambiguityDistance) !== null &&
    finite(ambiguityDistance)! >= 0 &&
    (registration === "none" ||
      (Number.isSafeInteger(Number(upsample)) &&
        Number(upsample) >= 1 &&
        Number(upsample) <= 200 &&
        finite(minimumCorrelation) !== null &&
        finite(minimumCorrelation)! >= -1 &&
        finite(minimumCorrelation)! <= 1));
  const canTrack =
    !busy &&
    observedCount >= 2 &&
    frames.length <= MAX_FRAMES &&
    timesValid &&
    missingComplete &&
    framesCurrent && !incompatible &&
    Boolean(declaration.trim()) &&
    settingsValid;

  const addObserved = (result: ResearchResult) => {
    if (frames.some((frame) => frame.kind === "observed" && frame.resultId === result.id && frame.revisionHash === result.revision_hash))
      return;
    const known = verifiedElapsedTime(result, snapshot);
    setFrames((old) => {
      const replacement = old.findIndex((frame) => {
        if (frame.kind !== "observed") return false;
        const prior = choices.get(frame.resultId);
        return prior ? acquisitionKey(prior) === acquisitionKey(result) : false;
      });
      const next = observedFrame(result, known !== null ? String(known) : (replacement < 0 ? "" : old[replacement].time));
      if (replacement < 0 && old.length >= MAX_FRAMES) return old;
      if (replacement < 0) return [...old, next];
      return old.map((frame, index) => (index === replacement ? next : frame));
    });
  };
  const move = (index: number, direction: -1 | 1) => {
    const nextIndex = index + direction;
    if (nextIndex < 0 || nextIndex >= frames.length) return;
    const next = [...frames];
    [next[index], next[nextIndex]] = [next[nextIndex], next[index]];
    setFrames(next);
  };
  const patchFrame = (key: string, patch: Partial<DraftFrame>) =>
    setFrames((old) =>
      old.map((frame) =>
        frame.key === key ? ({ ...frame, ...patch } as DraftFrame) : frame,
      ),
    );

  const track = async () => {
    if (!canTrack) return;
    onBusyChange(true);
    try {
      const output = await report(async () => {
        const value = (await api.execute("track_results", {
          frames: frames.map((frame, index) => {
            const time_s = parsedTimes[index]!;
            if (frame.kind === "missing")
              return {
                frame_id: frame.frameId.trim(),
                time_s,
                missing_reason: frame.reason.trim(),
              };
            return {
              result_id: frame.resultId,
              revision_hash: frame.revisionHash,
              time_s,
            };
          }),
          time_declaration: declaration.trim(),
          ...(distanceMode === "fixed"
            ? { max_distance: finite(maxDistance) }
            : {
                distance_mode: "time-aware",
                max_speed: finite(maxSpeed),
                ...(maxDistance.trim() !== "" ? { max_distance: finite(maxDistance) } : {}),
              }),
          max_gap_frames: Number(maxGap),
          ...(parsedMaxGapSeconds !== null ? { max_gap_seconds: parsedMaxGapSeconds } : {}),
          ambiguity_distance: finite(ambiguityDistance),
          registration:
            registration === "none"
              ? { method: "none" }
              : {
                  method: "translation",
                  upsample_factor: Number(upsample),
                  min_normalized_correlation: finite(minimumCorrelation),
                },
          working_bytes: WORKING_BYTES,
        })) as Partial<TrackingRecord>;
        return {
          ...value,
          result: validResult(value.result),
          tracking: validTracking(value.tracking),
        } as TrackingRecord;
      }, "Could not create an exact temporal observation graph.");
      if (output) {
        showGraph(output);
        await onPublished(output.result);
      }
    } finally {
      onBusyChange(false);
    }
  };

  const inspect = async (result = selectedGraph, fromLayer = false) => {
    if (!result || busy) return;
    onBusyChange(true);
    try {
      const output = await report(async () => {
        const value = (await api.execute("tracking_result", {
          result_id: result.id,
          revision_hash: result.revision_hash,
        })) as Partial<TrackingRecord>;
        if (value.result?.id !== result.id || value.result.revision_hash !== result.revision_hash)
          throw new Error("Tracking inspection did not match the exact selected revision.");
        return { ...value, result, tracking: validTracking(value.tracking) } as TrackingRecord;
      }, "Could not inspect the exact tracking result.");
      if (output) {
        showGraph(output);
        if (!fromLayer && activeResult?.id !== result.id) await onOpenResult(result);
      }
    } finally {
      onBusyChange(false);
    }
  };

  // An explicit choice in Layers opens its measurements. Subsequent frame
  // navigation keeps the graph and any draft setup available.
  const focused = activeResult?.kind === "temporal-tracking" ? activeResult : null;
  const followed = useRef<string | null>(null);
  const followLayer = useEffectEvent((result: ResearchResult) => {
    if (record?.result.id === result.id && record.result.revision_hash === result.revision_hash) return;
    resetEdit();
    setLoaded(null);
    setInspectId(result.id);
    void inspect(result, true);
  });
  useEffect(() => {
    if (!focused) { followed.current = null; return; }
    const key = focused.id + "/" + focused.revision_hash;
    if (busy || followed.current === key) return;
    followed.current = key;
    followLayer(focused);
  }, [focused, busy]);

  const correct = async () => {
    if (!record || busy) return;
    let change: Record<string, unknown> | null = null;
    if (editMode === "remove") {
      if (removeEdge === "") return;
      const edge = record.tracking.edges[Number(removeEdge)];
      if (edge)
        change = {
          op: "remove",
          source_frame_id: edge.source_frame_id,
          source_label: edge.source_label,
          target_frame_id: edge.target_frame_id,
          target_label: edge.target_label,
        };
    } else if (source && target && addValid) {
      change = {
        op: "add",
        source_frame_id: source.frameId,
        source_label: source.label,
        target_frame_id: target.frameId,
        target_label: target.label,
        identity_uncertain: uncertain,
      };
    }
    if (!change) return;
    onBusyChange(true);
    try {
      const parent = record.result;
      const output = await report(async () => {
        const value = (await api.execute("correct_tracks", {
          result_id: parent.id,
          revision_hash: parent.revision_hash,
          changes: [change],
        })) as Partial<TrackingRecord>;
        return {
          ...value,
          result: validResult(value.result, parent),
          tracking: validTracking(value.tracking),
        } as TrackingRecord;
      }, "Could not publish this exact association correction.");
      if (output) {
        showGraph(output);
        await onPublished(output.result);
      }
    } finally {
      onBusyChange(false);
    }
  };

  const method = <details><summary>Tracking method</summary>
    <p>Associations describe observations, not biological lineage or identity. Check the elapsed times against the acquisition record. Missing observations retain their reason.</p>
  </details>;
  if (!candidates.length && !trackingResults.length && !frames.length && !record) {
    return <div className="research-panel research-temporal">
      <h2 className="sr-only">Track over time</h2>
      {comparison?.focused && <h3>Compare links with Trackastra</h3>}
      <p>Start with labeled objects from at least two time points. Save each frame as a result, then return here to link them.</p>
      {onSegment && <button type="button" disabled={busy} onClick={onSegment}>Segment &amp; measure</button>}
      {method}
    </div>;
  }
  return (
    <div className="research-panel research-temporal">
      <h2 className="sr-only">Track over time</h2>
      {comparison?.focused && !trackingResults.length && <p>Link your frames first to compare them with Trackastra.</p>}
      {(trackingResults.length > 0 || record) && (
        <button aria-expanded={setupOpen} onClick={() => setSetupOpen(!setupOpen)}>
          {setupOpen ? "Hide frame setup" : "Frame setup"}
        </button>
      )}
      {(setupOpen || (!record && !trackingResults.length)) && <>
      <h3>Available results</h3>
      {!frames.length && series && (
        <button type="button" disabled={busy} onClick={() => setFrames(series)}>Add {series.length} frames in time order</button>
      )}
      <p>Check elapsed seconds in acquisition order. Include a missing observation for each gap.</p>
      <div className="research-compact-list">
        {candidates.map((result) => (
          <div key={result.id}>
            <button disabled={busy} onClick={() => void onOpenResult(result)}>
              Open
            </button>
            <span>{names.get(result.id)}</span>
            <button
              disabled={
                busy ||
                frames.some(
                  (frame) => frame.kind === "observed" && frame.resultId === result.id && frame.revisionHash === result.revision_hash,
                )
              }
              onClick={() => addObserved(result)}
            >
              Add frame
            </button>
          </div>
        ))}
      </div>
      <button
        disabled={busy || frames.length >= MAX_FRAMES}
        onClick={() =>
          setFrames((old) => [
            ...old,
            {
              key: `missing-${Date.now()}-${old.length}`,
              kind: "missing",
              frameId: `missing-${old.length + 1}`,
              time: "",
              reason: "",
            },
          ])
        }
      >
        Add missing observation
      </button>
      <ol className="research-frame-list">
        {frames.map((frame, index) => {
          const result =
            frame.kind === "observed"
              ? choices.get(frame.resultId)
              : null;
          const current = result && frame.kind === "observed" && frame.revisionHash === result.revision_hash;
          const known = current ? verifiedElapsedTime(result, snapshot) : null;
          return (
            <li key={frame.key}>
              <strong>
                {frame.kind === "observed"
                  ? current ? names.get(frame.resultId) : "Frame revision unavailable"
                  : "Missing observation"}
              </strong>
              <div className="research-actions">
                <button disabled={busy || index === 0} onClick={() => move(index, -1)}>
                  Earlier
                </button>
                <button
                  disabled={busy || index === frames.length - 1}
                  onClick={() => move(index, 1)}
                >
                  Later
                </button>
                <button
                  disabled={busy}
                  onClick={() => setFrames((old) => old.filter((item) => item.key !== frame.key))}
                >
                  Remove
                </button>
              </div>
              {frame.kind === "missing" && (
                <>
                  <label>
                    Missing frame ID
                    <input
                      aria-label={`Missing frame ID ${index + 1}`}
                      value={frame.frameId}
                      onChange={(event) => patchFrame(frame.key, { frameId: event.target.value })}
                    />
                  </label>
                  <label>
                    Missing reason
                    <input
                      aria-label={`Missing frame reason ${index + 1}`}
                      value={frame.reason}
                      onChange={(event) => patchFrame(frame.key, { reason: event.target.value })}
                    />
                  </label>
                </>
              )}
              <label>
                Elapsed time (s)
                <input
                  aria-label={`Frame ${index + 1} elapsed seconds`}
                  type="number"
                  step="any"
                  value={frame.time}
                  onChange={(event) => patchFrame(frame.key, { time: event.target.value })}
                />
              </label>
              {known !== null && finite(frame.time) !== known && <small>Source time was {known} s</small>}
            </li>
          );
        })}
      </ol>
      {frames.length > 0 && !timesValid && (
        <p role="alert">Every frame needs a finite time, strictly increasing in this order.</p>
      )}
      {frames.length >= MAX_FRAMES && <p role="status">Tracking supports up to {MAX_FRAMES} frames. Remove a frame to add another.</p>}
      {!missingComplete && (
        <p role="alert">Every missing observation needs a unique ID and explicit reason.</p>
      )}
      {incompatible && <p role="alert">Choose frames with the same image dimensions, calibration and coordinate system.</p>}
      {!framesCurrent && <p role="alert">A selected frame is unavailable. Remove it or choose its current result revision.</p>}
      <label>
        Time calibration declaration
        <textarea
          aria-label="Time calibration declaration"
          value={declaration}
          onChange={(event) => setDeclaration(event.target.value)}
        />
      </label>
      <div className="research-grid">
        <label>
          Distance gate mode
          <select
            aria-label="Tracking distance gate mode"
            value={distanceMode}
            onChange={(event) => setDistanceMode(event.target.value as "fixed" | "time-aware")}
          >
            <option value="fixed">Fixed distance</option>
            <option value="time-aware">Speed over elapsed time</option>
          </select>
        </label>
        {distanceMode === "time-aware" && (
          <label>
            Maximum speed ({rawUnit ? distanceUnit + "/s" : distanceUnit})
            <input
              aria-label="Tracking maximum speed"
              type="number"
              min="0"
              step="any"
              value={maxSpeed}
              onChange={(event) => setMaxSpeed(event.target.value)}
            />
          </label>
        )}
        <label>
          {distanceMode === "time-aware" ? "Distance cap" : "Maximum distance"} ({distanceUnit}{distanceMode === "time-aware" && ", optional"})
          <input
            aria-label="Tracking maximum physical distance"
            type="number"
            min="0"
            step="any"
            value={maxDistance}
            onChange={(event) => setMaxDistance(event.target.value)}
          />
        </label>
        <label>
          Maximum missing-frame gap
          <input
            aria-label="Tracking maximum gap frames"
            type="number"
            min="0"
            max="1000"
            step="1"
            value={maxGap}
            onChange={(event) => setMaxGap(event.target.value)}
          />
        </label>
        <label>
          Maximum gap duration (s, optional)
          <input
            aria-label="Tracking maximum gap seconds"
            type="number"
            min="0"
            step="any"
            placeholder="No elapsed-time cap"
            value={maxGapSeconds}
            onChange={(event) => setMaxGapSeconds(event.target.value)}
          />
        </label>
        <label>
          Ambiguity distance ({distanceUnit})
          <input
            aria-label="Tracking ambiguity distance"
            type="number"
            min="0"
            step="any"
            value={ambiguityDistance}
            onChange={(event) => setAmbiguityDistance(event.target.value)}
          />
        </label>
        <label>
          Drift adjustment
          <select
            aria-label="Tracking drift adjustment"
            value={registration}
            onChange={(event) => setRegistration(event.target.value as "none" | "translation")}
          >
            <option value="none">None</option>
            <option value="translation">Phase-correlation translation</option>
          </select>
        </label>
        {registration === "translation" && (
          <>
            <label>
              Translation upsample factor
              <input
                aria-label="Tracking translation upsample factor"
                type="number"
                min="1"
                max="200"
                value={upsample}
                onChange={(event) => setUpsample(event.target.value)}
              />
            </label>
            <label>
              Minimum normalized correlation
              <input
                aria-label="Tracking minimum normalized correlation"
                type="number"
                min="-1"
                max="1"
                step="any"
                value={minimumCorrelation}
                onChange={(event) => setMinimumCorrelation(event.target.value)}
              />
            </label>
          </>
        )}
      </div>
      <button className="research-primary" disabled={!canTrack} onClick={() => void track()}>
        Track using elapsed seconds
      </button>

      </>}
      {method}
      {trackingResults.length > 0 && <>
      <h3>Saved tracks</h3>
      <div className="research-actions">
        <select
          aria-label="Tracking result revision"
          value={inspectId}
          disabled={busy}
          onChange={(event) => {
            resetEdit();
            setLoaded(null);
            setInspectId(event.target.value);
          }}
        >
          <option value="">Choose result…</option>
          {trackingResults.map((result) => (
            <option key={result.id} value={result.id}>
              {names.get(result.id)}
            </option>
          ))}
        </select>
        {!record && <button disabled={busy || !selectedGraph} onClick={() => void inspect()}>
          Inspect graph
        </button>}
      </div>
      {comparison && selectedGraph && <TrackastraComparison
        key={selectedGraph.revision_hash}
        api={api} result={selectedGraph} results={snapshot.results}
        transfer={comparison.transfer} focused={comparison.focused}
        busy={busy} onBusy={onBusyChange} onOpen={onOpenResult}
      />}
      </>}
      {record && (
        <Fragment key={record.result.revision_hash}>
          {(() => {
            const gapEdges = record.gap_summary?.gap_edge_count ?? record.tracking.edges.filter((edge) => edge.gap > 0).length;
            const uncertainEdges = record.gap_summary?.uncertain_edge_count ?? record.tracking.edges.filter((edge) => edge.identity_uncertain).length;
            const maxObsGap = record.gap_summary?.max_observed_gap_frames ?? record.tracking.edges.reduce((m, edge) => Math.max(m, edge.gap), 0);
            const interopNote = record.gap_summary?.adjacent_only_interop.note ?? (
              gapEdges > 0
                ? `Contains ${gapEdges} multi-frame gap link(s) (max gap ${maxObsGap}). Adjacent-only formats such as OrganoidTracker v1 .aut require frame-to-frame links without skipped frames; Loci never invents detections and does not export .aut files.`
                : null
            );
            return (gapEdges > 0 || uncertainEdges > 0) ? (
              <div className="research-temporal-gaps" role="status">
                {uncertainEdges > 0 && <p>{uncertainEdges} uncertain association{uncertainEdges === 1 ? "" : "s"}</p>}
                {gapEdges > 0 && interopNote && <p>{interopNote}</p>}
              </div>
            ) : null;
          })()}
          {record.trajectory_metrics != null && <TrajectoryMetrics api={api} result={record.result}
            summary={record.trajectory_metrics} graph={record.tracking} busy={busy}
            onOpenFrame={openObservedFrame}
            follow={trackViewer && record.result.geometry?.axes === "YX" ? { record, snapshot, viewer: trackViewer } : undefined}
            renderTrackDetail={(points, number, inspectFrame) => record.result.geometry?.axes === "YX" && points.length > 1 &&
              <Fragment key={number}>
                <TemporalEventTrace points={points} trackNumber={number} record={record}
                  snapshot={snapshot} busy={busy} onOpenFrame={openObservedFrame} />
                <ParticleMotionPanel api={api} points={points} record={record} snapshot={snapshot} selected={trackViewer?.selected}
                  busy={busy || !!trackViewer?.locked} onBusy={onBusyChange} onOpenFrame={inspectFrame}
                  onReview={trackViewer && (() => trackViewer.open(record.result))} />
                <RadialProfilePanel api={api} points={points} record={record} snapshot={snapshot} viewer={trackViewer}
                  busy={busy || !!trackViewer?.locked} onBusy={onBusyChange} onOpenFrame={inspectFrame}
                  onReview={trackViewer && (() => trackViewer.open(record.result))} />
              </Fragment>} />}
          <h3>Observed associations</h3>
          <TrackingRows label="Association rows" items={record.tracking.edges}>{(rows) =>
          <table>
            <thead>
              <tr>
                <th>From</th>
                <th>To</th>
                <th>Distance</th>
                <th>Gap</th>
                <th>Uncertain</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((edge, index) => (
                <tr key={`${edge.source_frame_id}-${edge.source_label}-${index}`}>
                  <td>{graphFrameName(edge.source_frame_id)} / {edge.source_label}</td>
                  <td>{graphFrameName(edge.target_frame_id)} / {edge.target_label}</td>
                  <td>{edge.cost}</td>
                  <td>{edge.gap}</td>
                  <td>{edge.identity_uncertain ? "yes" : "no"}</td>
                </tr>
              ))}
            </tbody>
          </table>
          }</TrackingRows>
          {record.tracking.hypotheses.length > 0 && <>
            <h3>Unresolved automatic hypotheses</h3>
            <p>Review candidates before publishing an association edit.</p>
            <TrackingRows label="Ambiguous association rows" items={record.tracking.hypotheses}>{(rows) =>
            <ul>
              {rows.map((hypothesis, index) => (
                <li key={`${hypothesis.kind}-${index}`}>
                  <strong>{hypothesisLabel(hypothesis.kind)}</strong>: {graphFrameName(hypothesis.frame_id)}, object{" "}
                  {hypothesis.label} → {graphFrameName(hypothesis.candidate_frame_id)} candidates{" "}
                  {hypothesis.candidate_labels.join(", ")} ({hypothesis.reason}).
                </li>
              ))}
            </ul>
            }</TrackingRows>
          </>}
          <h3>Trajectories</h3>
          <TrackingRows label="Trajectory rows" items={points}>{(rows) =>
          <table>
            <thead>
              <tr>
                <th>Track</th>
                <th>Frame</th>
                <th>Object</th>
                <th>Time (s)</th>
                <th>XYZ ({record.units?.position ? displayMeasurementUnit(record.units.position) : "unit unavailable"})</th>
                <th>Speed ({record.units?.speed ? displayMeasurementUnit(record.units.speed) : "unit unavailable"})</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ point, trackIndex }, pointIndex) => (
                  <tr key={`${trackIndex}-${pointIndex}-${point.frame_id}-${point.label}`}>
                    <td>{trackIndex + 1}</td>
                    <td>{trajectoryFrames?.get(point.frame_id) ?? graphFrameName(point.frame_id)}</td>
                    <td>{point.label}</td>
                    <td>{point.time_s}</td>
                    <td>{point.centroid_world_xyz.join(", ")}</td>
                    <td>{point.speed ?? "—"}</td>
                  </tr>
                ))}
            </tbody>
          </table>
          }</TrackingRows>
          <details><summary>Technical record</summary>
            {record.gap_summary?.adjacent_only_interop.adjacent_frames_only && <p>{record.gap_summary.adjacent_only_interop.note}</p>}
            <p>Result <code>{record.result.id}</code><br />Revision <code>{record.result.revision_hash}</code></p>
            <ol>{[...frameLabels].map(([id, label]) => <li key={id}>{label}<br /><code>{id}</code></li>)}</ol>
            {record.tracking.hypotheses.length > 0 && <p>Recorded hypothesis types: {[...new Set(record.tracking.hypotheses.map((item) => item.kind))].join(", ")}</p>}
          </details>
          <h3>Edit an association</h3>
          <label>
            Edit
            <select
              aria-label="Track edit operation"
              value={editMode}
              onChange={(event) => { resetEdit(); setEditMode(event.target.value as "remove" | "add"); }}
            >
              <option value="remove">Remove an existing edge</option>
              <option value="add">Add an observed association</option>
            </select>
          </label>
          {editMode === "remove" ? (
            <AssociationPicker label="Existing association" name="Association to remove" placeholder="Choose edge…"
              items={record.tracking.edges} value={removeEdge} onChange={setRemoveEdge}
              option={(edge, index) => (
                <option key={index} value={index}>
                  {graphFrameName(edge.source_frame_id)}, object {edge.source_label} →{" "}
                  {graphFrameName(edge.target_frame_id)}, object {edge.target_label}
                </option>
              )} />
          ) : (
            <>
              <AssociationPicker label="Source observation" name="Association source observation" placeholder="Choose source…"
                items={nodes} value={sourceNode} onChange={setSourceNode}
                option={(node) => <option key={node.value} value={node.value}>{node.text}</option>} />
              <AssociationPicker label="Later target observation" name="Association target observation" placeholder="Choose target…"
                items={nodes} value={targetNode} onChange={setTargetNode}
                option={(node) => <option key={node.value} value={node.value}>{node.text}</option>} />
              <label className="research-check">
                <input
                  type="checkbox"
                  aria-label="Manual association identity uncertain"
                  checked={uncertain}
                  onChange={(event) => setUncertain(event.target.checked)}
                />
                This manual identity association is uncertain.
              </label>
            </>
          )}
          <button
            disabled={
              busy || (editMode === "remove" ? removeEdge === "" : !addValid)
            }
            onClick={() => void correct()}
          >
            Publish corrected graph revision
          </button>
        </Fragment>
      )}
    </div>
  );
}
