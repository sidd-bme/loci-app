// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { readFileSync } from "node:fs";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  ResearchDesktopApi,
  ResearchResult,
  ResearchSnapshot,
} from "../shared/research-contracts";
import { ResearchTemporalPanel, trackingFrameLabels, type TrackingGraph, type TrackingRecord } from "./ResearchTemporalPanel";

afterEach(cleanup);

const ids = ["1".repeat(32), "2".repeat(32), "3".repeat(32)];
const sourceId = "a".repeat(32);
const results: ResearchResult[] = ids.slice(0, 2).map((id, index) => ({
  id,
  source_id: sourceId,
  kind: index ? "corrected-labels" : "segmentation",
  created_at: "now",
  revision_hash: String(index + 4).repeat(64),
  object_count: 1,
  parent_id: index ? ids[0] : null,
  arrays: {
    image: { shape: [8, 10], dtype: "float64" },
    labels: { shape: [8, 10], dtype: "uint32" },
  },
  selection: {
    x: 0,
    y: 0,
    width: 10,
    height: 8,
    t: index,
    c: 0,
    z: 0,
    level: 0,
  },
}));
const snapshot: ResearchSnapshot = {
  project: { title: "Timed study" },
  sources: [
    {
      id: sourceId,
      name: "Time series",
      sha256: "b".repeat(64),
      metadata: {
        timing: { source: "ome-plane-delta-t", elapsed_times: [0, 7], interval_unit: "s" },
      },
    },
  ],
  results,
  samples: [],
  recipes: [],
  displays: [],
  selections: [],
  jobs: [],
  operations: {},
};
const graph: TrackingGraph = {
  frames: [
    {
      frame_id: ids[0],
      time_s: 0,
      detections: [{ label: "1", centroid_world_xyz: [1, 2, 0], measure: 3 }],
    },
    {
      frame_id: ids[1],
      time_s: 7,
      detections: [{ label: "2", centroid_world_xyz: [2, 2, 0], measure: 4 }],
    },
  ],
  edges: [
    {
      source_frame_id: ids[0],
      source_label: "1",
      target_frame_id: ids[1],
      target_label: "2",
      cost: 1,
      gap: 0,
      identity_uncertain: true,
      provenance: "automatic",
    },
  ],
  hypotheses: [
    {
      kind: "ambiguous",
      frame_id: ids[0],
      label: "1",
      candidate_frame_id: ids[1],
      candidate_labels: ["2", "3"],
      reason: "near-tied distance-gated candidates",
    },
    {
      kind: "split_or_merge",
      frame_id: ids[0],
      label: "1",
      candidate_frame_id: ids[1],
      candidate_labels: ["2", "3"],
      reason: "one source has multiple plausible targets",
    },
    {
      kind: "split_or_merge",
      frame_id: ids[1],
      label: "2",
      candidate_frame_id: ids[0],
      candidate_labels: ["1", "4"],
      reason: "one target has multiple plausible sources",
    },
  ],
  trajectories: [
    [
      {
        frame_id: ids[0],
        label: "1",
        time_s: 0,
        centroid_world_xyz: [1, 2, 0],
        measure: 3,
        displacement: 0,
        path_length: 0,
        speed: null,
        gap_before: null,
      },
    ],
  ],
};

function api(execute: ResearchDesktopApi["execute"]): ResearchDesktopApi {
  return {
    createStudy: vi.fn(),
    openStudy: vi.fn(),
    getSnapshot: vi.fn(),
    addSources: vi.fn(),
    execute,
    reviewResult: vi.fn(),
    exportResult: vi.fn(),
    cancelJob: vi.fn(),
  };
}

function renderPanel(execute: ResearchDesktopApi["execute"], custom = snapshot, onSegment?: () => void) {
  const onPublished = vi.fn().mockResolvedValue(undefined);
  render(
    <ResearchTemporalPanel
      api={api(execute)}
      snapshot={custom}
      report={async (work) => work()}
      busy={false}
      onSegment={onSegment}
      onBusyChange={vi.fn()}
      onOpenResult={vi.fn().mockResolvedValue(undefined)}
      onPublished={onPublished}
    />,
  );
  return onPublished;
}

describe("ResearchTemporalPanel", () => {
  it.each([["um", "µm"], ["pixel", "px"], ["nm", "nm"]])("labels distance and speed from %s frame geometry", (unit, shown) => {
    renderPanel(vi.fn(), { ...snapshot, results: results.map(item => ({ ...item, geometry: { axes: "YX", unit } })) });
    fireEvent.click(screen.getByRole("button", { name: "Add 2 frames in time order" }));
    expect(screen.getByText(`Maximum distance (${shown})`)).toBeVisible();
    expect(screen.getByText(`Ambiguity distance (${shown})`)).toBeVisible();
    fireEvent.change(screen.getByLabelText("Tracking distance gate mode"), { target: { value: "time-aware" } });
    expect(screen.getByText(`Maximum speed (${shown}/s)`)).toBeVisible();
    expect(screen.getByText(`Distance cap (${shown}, optional)`)).toBeVisible();
  });

  it("declines mixed physical grids before a tracking attempt", () => {
    renderPanel(vi.fn(), { ...snapshot, results: results.map((item, index) =>
      ({ ...item, geometry: { axes: "YX", unit: index ? "nm" : "um" } })) });
    expect(screen.queryByText("Add 2 frames in time order")).toBeNull();
    screen.getAllByText("Add frame").forEach(button => fireEvent.click(button));
    expect(screen.getByRole("alert")).toHaveTextContent("same image dimensions, calibration and coordinate system");
    expect(screen.getByText("Track using elapsed seconds")).toBeDisabled();
  });

  it("offers one timed series in acquisition order without running an analysis or hiding an override", () => {
    const execute = vi.fn();
    renderPanel(execute, { ...snapshot, results: [...results].reverse() });
    fireEvent.click(screen.getByRole("button", { name: "Add 2 frames in time order" }));
    expect(screen.getByLabelText("Frame 1 elapsed seconds")).toHaveValue(0);
    expect(screen.getByLabelText("Frame 2 elapsed seconds")).toHaveValue(7);
    fireEvent.change(screen.getByLabelText("Frame 2 elapsed seconds"), { target: { value: "7.5" } });
    expect(screen.getByText("Source time was 7 s")).toBeVisible();
    expect(screen.getByText("Maximum distance (unit unverified)")).toBeVisible();
    fireEvent.change(screen.getByLabelText("Tracking maximum gap frames"), { target: { value: "" } });
    expect(screen.getByText("Track using elapsed seconds")).toBeDisabled();
    expect(execute).not.toHaveBeenCalled();
  });

  it.each([{ c: 1 }, { z: 1 }, { z_stop: 2 }, { t: 0 }, { t: 2, elapsed_time_s: 15 },
    { elapsed_time_s: -1 }, { width: 9 }, { level: 1 }])(
    "does not offer batch setup with incompatible acquisitions or times %j", (change) => {
      renderPanel(vi.fn(), { ...snapshot, results: [results[0], {
        ...results[1], selection: { ...results[1].selection!, ...change },
      }] });
      expect(screen.queryByRole("button", { name: /frames in time order/ })).toBeNull();
      expect(screen.getAllByText("Add frame")).toHaveLength(2);
    },
  );

  it("binds drafts to the chosen revision until an explicit replacement", () => {
    const props = { api: api(vi.fn()), busy: false, onBusyChange: vi.fn(), onOpenResult: vi.fn(),
      onPublished: vi.fn(), report: vi.fn() };
    const { rerender } = render(<ResearchTemporalPanel {...props} snapshot={snapshot} />);
    fireEvent.click(screen.getByText("Add 2 frames in time order"));
    rerender(<ResearchTemporalPanel {...props} snapshot={{ ...snapshot,
      results: [{ ...results[0], revision_hash: "a".repeat(64) }, results[1]] }} />);
    expect(screen.getByText("Frame revision unavailable")).toBeVisible();
    expect(screen.getByText("Track using elapsed seconds")).toBeDisabled();
    fireEvent.click(screen.getAllByText("Add frame")[0]);
    expect(screen.getByText("Track using elapsed seconds")).toBeEnabled();
    expect(screen.queryByText("Frame revision unavailable")).toBeNull();
  });

  it("opens the active tracking layer once after loading and ignores unrelated updates", async () => {
    const track = { ...results[0], id: ids[2], kind: "temporal-tracking" };
    const execute = vi.fn().mockResolvedValue({ result: track, tracking: graph });
    const props = { api: api(execute), activeResult: track, snapshot: { ...snapshot, results: [...results, track] },
      onBusyChange: vi.fn(), onOpenResult: vi.fn(), onPublished: vi.fn(), report: async <T,>(work: () => Promise<T>) => work() };
    const { rerender } = render(<ResearchTemporalPanel {...props} busy />);
    expect(execute).not.toHaveBeenCalled();
    rerender(<ResearchTemporalPanel {...props} busy={false} />);
    expect(await screen.findByRole("region", { name: "Trajectory rows" })).toBeVisible();
    expect(execute).toHaveBeenCalledWith("tracking_result", { result_id: track.id, revision_hash: track.revision_hash });
    rerender(<ResearchTemporalPanel {...props} activeResult={{ ...track }} busy={false} />);
    expect(execute).toHaveBeenCalledOnce();
    expect(props.onOpenResult).not.toHaveBeenCalled();
  });

  it("pages observations and edits with global indices, dropping stale choices between graph revisions", async () => {
    const tracks = ["c", "d"].map((char) => ({ ...results[0], id: char.repeat(32),
      revision_hash: char.repeat(64), kind: "temporal-tracking" }));
    const edges = Array.from({ length: 123 }, (_, i) => ({ ...graph.edges[0], source_label: String(i + 1) }));
    const trajectories = edges.map(() => graph.trajectories[0]);
    const execute = vi.fn().mockResolvedValueOnce({ result: tracks[0], tracking: { ...graph, edges, trajectories } })
      .mockResolvedValueOnce({ result: tracks[1], tracking: graph });
    renderPanel(execute, { ...snapshot, results: [...results, ...tracks] });
    fireEvent.click(screen.getByText("Inspect graph"));
    const selector = await screen.findByLabelText("Association to remove");
    expect(within(selector).getAllByRole("option")).toHaveLength(101);
    expect(within(screen.getByRole("region", { name: "Association rows" })).getAllByRole("row")).toHaveLength(101);
    expect(within(screen.getByRole("region", { name: "Trajectory rows" })).getAllByRole("row")).toHaveLength(101);
    fireEvent.change(selector, { target: { value: "0" } });
    const publish = screen.getByText("Publish corrected graph revision");
    expect(publish).toBeEnabled();
    const pager = within(screen.getByRole("navigation", { name: "Association to remove options" }));
    fireEvent.click(pager.getByRole("button", { name: "Next" }));
    expect(within(selector).getAllByRole("option")).toHaveLength(24);
    expect(publish).toBeDisabled();
    fireEvent.change(selector, { target: { value: "122" } });
    expect(selector).toHaveValue("122");
    expect(publish).toBeEnabled();
    fireEvent.change(screen.getByLabelText("Tracking result revision"), { target: { value: tracks[1].id } });
    expect(screen.queryByLabelText("Association to remove")).toBeNull();
    fireEvent.click(screen.getByText("Inspect graph"));
    expect(await screen.findByLabelText("Association to remove")).toHaveValue("");
    expect(screen.getByText("Publish corrected graph revision")).toBeDisabled();
    expect(execute).toHaveBeenCalledTimes(2);
  });

  it("offers the first step without running analysis when no labeled frames exist", () => {
    const execute = vi.fn();
    const open = vi.fn();
    renderPanel(execute, { ...snapshot, results: [] }, open);
    expect(screen.getByText(/at least two time points/)).toBeVisible();
    expect(screen.queryByText("Available results")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Segment & measure" }));
    expect(open).toHaveBeenCalledOnce();
    expect(execute).not.toHaveBeenCalled();
  });

  it("runs only when clicked with the current elapsed seconds and keeps invalid edits blocked", async () => {
    const temporal: ResearchResult = { ...results[0], id: ids[2], revision_hash: "6".repeat(64), kind: "temporal-tracking", parent_id: results[0].id };
    const execute = vi.fn().mockResolvedValue({ result: temporal, tracking: graph });
    const onPublished = renderPanel(execute);
    screen.getAllByText("Add frame").forEach((button) => fireEvent.click(button));
    const action = screen.getByRole("button", { name: "Track using elapsed seconds" });
    expect(execute).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("Frame 2 elapsed seconds"), { target: { value: "11" } });
    expect(execute).not.toHaveBeenCalled();
    fireEvent.click(action);
    await waitFor(() => expect(onPublished).toHaveBeenCalledTimes(1));
    expect(execute).toHaveBeenLastCalledWith("track_results", expect.objectContaining({
      frames: [
        { result_id: results[0].id, revision_hash: results[0].revision_hash, time_s: 0 },
        { result_id: results[1].id, revision_hash: results[1].revision_hash, time_s: 11 },
      ],
    }));
    fireEvent.click(screen.getByRole("button", { name: "Frame setup" }));
    const next = screen.getByRole("button", { name: "Track using elapsed seconds" });
    fireEvent.change(screen.getByLabelText("Frame 2 elapsed seconds"), { target: { value: "" } });
    expect(next).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Frame 2 elapsed seconds"), { target: { value: "19" } });
    expect(execute).toHaveBeenCalledTimes(1);
    fireEvent.click(next);
    await waitFor(() => expect(onPublished).toHaveBeenCalledTimes(2));
    expect(execute).toHaveBeenLastCalledWith("track_results", expect.objectContaining({
      frames: [
        { result_id: results[0].id, revision_hash: results[0].revision_hash, time_s: 0 },
        { result_id: results[1].id, revision_hash: results[1].revision_hash, time_s: 19 },
      ],
    }));
  });

  it("prefills actual seconds from an explicitly declared uniform OME cadence", () => {
    renderPanel(vi.fn(), {
      ...snapshot,
      sources: [{ ...snapshot.sources[0], metadata: {
        timing: { source: "ome-time-increment", elapsed_times: [], uniform_interval: 5, interval_unit: "s" },
      } }],
    });
    screen.getAllByText("Add frame").forEach((button) => fireEvent.click(button));
    expect(screen.getByLabelText("Frame 1 elapsed seconds")).toHaveValue(0);
    expect(screen.getByLabelText("Frame 2 elapsed seconds")).toHaveValue(5);
    expect(screen.queryByLabelText("Confirm actual elapsed seconds")).not.toBeInTheDocument();
  });

  it.each([
    { source: "ome-plane-delta-t", uniform_interval: 5, interval_unit: "s" },
    { source: "ome-time-increment", uniform_interval: 5, interval_unit: "min" },
    { source: "ome-time-increment", uniform_interval: -1, interval_unit: "s" },
    { source: "ome-time-increment", uniform_interval: Number.POSITIVE_INFINITY, interval_unit: "s" },
  ])("does not infer missing acquisition times from invalid or unrelated cadence metadata: %j", (timing) => {
    renderPanel(vi.fn(), {
      ...snapshot,
      sources: [{ ...snapshot.sources[0], metadata: { timing } }],
    });
    screen.getAllByText("Add frame").forEach((button) => fireEvent.click(button));
    expect(screen.getByLabelText("Frame 1 elapsed seconds")).toHaveValue(null);
    expect(screen.getByLabelText("Frame 2 elapsed seconds")).toHaveValue(null);
    expect(screen.getByText("Track using elapsed seconds")).toBeDisabled();
  });

  it("submits exact ordered frames with verified elapsed seconds and physical tracking settings", async () => {
    const temporal: ResearchResult = {
      ...results[0],
      id: ids[2],
      revision_hash: "6".repeat(64),
      kind: "temporal-tracking",
      parent_id: results[0].id,
    };
    const execute = vi.fn().mockResolvedValue({
      result: temporal,
      tracking: graph,
      units: { position: "um", time: "s", speed: "um/s" },
    });
    const onPublished = renderPanel(execute);
    screen.getAllByText("Add frame").forEach((button) => fireEvent.click(button));
    expect(screen.getByLabelText("Frame 1 elapsed seconds")).toHaveValue(0);
    expect(screen.getByLabelText("Frame 2 elapsed seconds")).toHaveValue(7);
    fireEvent.change(screen.getByLabelText("Tracking drift adjustment"), {
      target: { value: "translation" },
    });
    fireEvent.click(screen.getByText("Track using elapsed seconds"));
    await waitFor(() =>
      expect(execute).toHaveBeenCalledWith("track_results", {
        frames: [
          { result_id: results[0].id, revision_hash: results[0].revision_hash, time_s: 0 },
          { result_id: results[1].id, revision_hash: results[1].revision_hash, time_s: 7 },
        ],
        time_declaration:
          "Elapsed seconds from source metadata or manual entries.",
        max_distance: 10,
        max_gap_frames: 0,
        ambiguity_distance: 1e-9,
        registration: {
          method: "translation",
          upsample_factor: 20,
          min_normalized_correlation: 0.25,
        },
        working_bytes: 512 * 1024 ** 2,
      }),
    );
    expect(onPublished).toHaveBeenCalledWith(temporal);
    expect(screen.getByText("Unresolved automatic hypotheses")).toBeVisible();
    expect(screen.getByText(/Review candidates before publishing an association edit/)).toBeVisible();
    expect(within(screen.getByRole("region", { name: "Ambiguous association rows" })).getAllByRole("listitem")).toHaveLength(3);
    expect(screen.getByText(/one source has multiple plausible targets/)).toHaveTextContent(
      "Possible split or merge: Frame 1, 0 s, object 1 → Frame 2, 7 s candidates 2, 3",
    );
    expect(screen.getByText(/one target has multiple plausible sources/)).toHaveTextContent(
      "Possible split or merge: Frame 2, 7 s, object 2 → Frame 1, 0 s candidates 1, 4",
    );
    const method = screen.getByText(/Associations describe observations, not biological lineage or identity/);
    expect(method).not.toBeVisible();
    fireEvent.click(screen.getByText("Tracking method"));
    expect(method).toBeVisible();
  });

  it("requires every missing observation to carry an ID, reason, and increasing time", () => {
    renderPanel(vi.fn());
    fireEvent.click(screen.getByText("Add missing observation"));
    expect(screen.getByText(/Every frame needs a finite time/)).toBeVisible();
    expect(screen.getByText(/needs a unique ID and explicit reason/)).toBeVisible();
    expect(screen.getByText("Track using elapsed seconds")).toBeDisabled();
  });

  it("replaces an acquisition with its chosen correction revision instead of duplicating a frame", async () => {
    const corrected: ResearchResult = {
      ...results[0],
      id: "c".repeat(32),
      revision_hash: "d".repeat(64),
      kind: "corrected-labels",
      parent_id: results[0].id,
    };
    const custom = { ...snapshot, results: [results[0], corrected, results[1]] };
    const temporal: ResearchResult = {
      ...corrected,
      id: ids[2],
      revision_hash: "6".repeat(64),
      kind: "temporal-tracking",
      parent_id: corrected.id,
    };
    const execute = vi.fn().mockResolvedValue({ result: temporal, tracking: graph });
    renderPanel(execute, custom);
    const add = screen.getAllByText("Add frame");
    fireEvent.click(add[0]);
    fireEvent.click(add[1]);
    fireEvent.click(add[2]);
    expect(screen.getAllByLabelText(/Frame \d elapsed seconds/)).toHaveLength(2);
    fireEvent.click(screen.getByText("Track using elapsed seconds"));
    await waitFor(() =>
      expect(execute).toHaveBeenCalledWith(
        "track_results",
        expect.objectContaining({
          frames: [
            { result_id: corrected.id, revision_hash: corrected.revision_hash, time_s: 0 },
            { result_id: results[1].id, revision_hash: results[1].revision_hash, time_s: 7 },
          ],
        }),
      ),
    );
  });

  it("publishes an exact edge removal as a new immutable child revision", async () => {
    const temporal: ResearchResult = {
      ...results[0],
      id: ids[2],
      revision_hash: "6".repeat(64),
      kind: "temporal-tracking",
      parent_id: results[0].id,
    };
    const corrected: ResearchResult = {
      ...temporal,
      id: "7".repeat(32),
      revision_hash: "8".repeat(64),
      parent_id: temporal.id,
    };
    const withTemporal = { ...snapshot, results: [...results, temporal] };
    const execute = vi.fn((operation: string) =>
      operation === "tracking_result"
        ? Promise.resolve({ result: temporal, tracking: graph, units: { position: "um" } })
        : Promise.resolve({ result: corrected, tracking: { ...graph, edges: [] } }),
    );
    const onPublished = renderPanel(execute, withTemporal);
    fireEvent.change(screen.getByLabelText("Tracking result revision"), {
      target: { value: temporal.id },
    });
    fireEvent.click(screen.getByText("Inspect graph"));
    await screen.findByText("Observed associations");
    fireEvent.change(screen.getByLabelText("Association to remove"), {
      target: { value: "0" },
    });
    fireEvent.click(screen.getByText("Publish corrected graph revision"));
    await waitFor(() =>
      expect(execute).toHaveBeenCalledWith("correct_tracks", {
        result_id: temporal.id,
        revision_hash: temporal.revision_hash,
        changes: [
          {
            op: "remove",
            source_frame_id: ids[0],
            source_label: "1",
            target_frame_id: ids[1],
            target_label: "2",
          },
        ],
      }),
    );
    expect(onPublished).toHaveBeenLastCalledWith(corrected);
  });
});

it("labels stored graph times independently of the currently open source or result list", () => {
  const ordered = { ...graph, frames: [...graph.frames].reverse() };
  const labels = trackingFrameLabels(ordered);
  expect(labels.get(ids[1])).toBe("Frame 1, 7 s");
  expect(trackingFrameLabels(ordered, false).get(ids[1])).toBe("Frame 1");
  expect(labels.get(ids[0])).toBe("Frame 2, 0 s");
  expect(ordered.frames[0].frame_id).toBe(ids[1]);
  expect(ordered.frames[0].time_s).toBe(7);
});

it("keeps unknown exact references distinct and retains every ambiguous duplicate occurrence", () => {
  const first = "sameprefix" + "a".repeat(22);
  const second = "sameprefix" + "b".repeat(22);
  const partial: TrackingGraph = {
    ...graph,
    frames: [graph.frames[0], { ...graph.frames[0], time_s: 7 }],
    edges: [{ ...graph.edges[0], source_frame_id: first, target_frame_id: second }],
    hypotheses: [],
    trajectories: [],
  };
  const labels = trackingFrameLabels(partial);
  expect(labels.get(first)).toBe("Unlisted frame 1");
  expect(labels.get(second)).toBe("Unlisted frame 2");
  expect(labels.get(ids[0])).toBe("Frame 1, 0 s / Frame 2, 7 s");
  expect(partial.edges[0].source_frame_id).toBe(first);
  expect(partial.edges[0].target_frame_id).toBe(second);
  const unknownTime = trackingFrameLabels({ ...partial, frames: [{ ...graph.frames[0], time_s: Number.NaN }] });
  expect(unknownTime.get(ids[0])).toBe("Frame 1, time unavailable");
});

it("submits opt-in time-aware speed gating and gap duration and displays adjacent-only interop notice", async () => {
  const temporal: ResearchResult = {
    ...results[0],
    id: ids[2],
    revision_hash: "6".repeat(64),
    kind: "temporal-tracking",
    parent_id: results[0].id,
  };
  const execute = vi.fn().mockResolvedValue({
    result: temporal,
    tracking: graph,
    units: { position: "um", time: "s", speed: "um/s" },
    gap_summary: {
      gap_edge_count: 1,
      max_observed_gap_frames: 1,
      missing_frame_count: 1,
      uncertain_gap_edge_count: 1,
      adjacent_only_interop: {
        adjacent_frames_only: false,
        exports_aut: false,
        note: "Contains multi-frame gap links; adjacent-only OrganoidTracker .aut interoperability does not preserve gap links and .aut export is not claimed.",
      },
    },
  });
  renderPanel(execute);
  screen.getAllByText("Add frame").forEach((button) => fireEvent.click(button));
  fireEvent.change(screen.getByLabelText("Tracking distance gate mode"), { target: { value: "time-aware" } });
  fireEvent.change(screen.getByLabelText(/Tracking maximum speed/i), { target: { value: "2.5" } });
  fireEvent.change(screen.getByLabelText("Tracking maximum gap frames"), { target: { value: "1" } });
  fireEvent.change(screen.getByLabelText("Tracking maximum gap seconds"), { target: { value: "20" } });
  fireEvent.click(screen.getByText("Track using elapsed seconds"));
  await waitFor(() =>
    expect(execute).toHaveBeenCalledWith(
      "track_results",
      expect.objectContaining({
        distance_mode: "time-aware",
        max_speed: 2.5,
        max_gap_frames: 1,
        max_gap_seconds: 20,
      }),
    ),
  );
  expect(screen.getByText(/adjacent-only OrganoidTracker \.aut/i)).toBeVisible();
});

// Optional, offline only. scripts/qa/temporal-event-yeast.py reopens a real study
// and derives expected areas independently from the Cell-ACDC masks and table.
const yeast = process.env.LOCI_TEMPORAL_EVENT_QA;
it.skipIf(!yeast)("aligns the reopened Cell-ACDC trajectory to a manual QA frame and revisits its exact masks", async () => {
  const data: {
    record: TrackingRecord; pages: Array<{ offset: number }>; results: ResearchResult[];
    sources: ResearchSnapshot["sources"]; track: number; event: number;
    expected: Array<{ frame: number; t: number; time: number; area: number }>;
  } = JSON.parse(readFileSync(yeast!, "utf8"));
  const { record, pages, results, sources, track, event, expected } = data;
  const before = JSON.stringify(record);
  const execute = vi.fn(async (operation: string, request: Record<string, unknown>) => {
    expect(operation).toBe("tracking_result");
    expect(request).toMatchObject({ result_id: record.result.id, revision_hash: record.result.revision_hash });
    if (!request.table) return record;
    expect(request).toMatchObject({ table: "tracks", limit: 12 });
    return pages.find(page => page.offset === request.offset);
  });
  const open = vi.fn().mockResolvedValue(undefined);
  const publish = vi.fn();
  render(<ResearchTemporalPanel api={api(execute)} snapshot={{ ...snapshot, results, sources }} busy={false}
    activeResult={record.result} onBusyChange={vi.fn()} report={async work => work()}
    onOpenResult={open} onPublished={publish} />);
  for (const page of pages.slice(1)) {
    fireEvent.click(await screen.findByText("Next measurements"));
    await screen.findByText(`Track ${page.offset + 1}`);
  }
  fireEvent.click(await screen.findByText(`Track ${track}`));
  const picker = screen.getByLabelText(`Time zero for track ${track}`);
  expect(picker).toHaveValue("");
  expect(within(picker).queryByText(/^Frame 4,/)).toBeNull();
  const anchor = expected.find(item => item.frame === event)!;
  expect(anchor.t).toBe(232);
  expect(anchor.time).toBe(41859.76);
  fireEvent.change(picker, { target: { value: record.tracking.frames[event - 1].frame_id } });
  const table = screen.getByRole("table", { name: "Measured area by event time" }) as HTMLTableElement;
  expect(table).toHaveTextContent("Area (µm²)");
  expect(table.rows).toHaveLength(10);
  expect(table.rows[4]).toHaveTextContent("Mask withheld for QA");
  expect(table.rows[4].querySelector("button")).toBeNull();
  for (const item of expected) {
    const row = table.rows[item.frame];
    const elapsed = row.cells[1].querySelector("data")!;
    expect(elapsed.value).toBe(String(item.time));
    expect(elapsed.title).toBe(String(item.time));
    expect(row.cells[1].textContent).toBe(String(Number(item.time.toPrecision(10))));
    if (item === anchor) expect(row.cells[2]).toHaveTextContent("0 (event)");
    else expect(Number(row.cells[2].querySelector("data")!.value)).toBe(item.time - anchor.time);
    expect(Number(row.cells[3].querySelector("data")!.value)).toBeCloseTo(item.area, 10);
    const button = within(row).getByRole("button", { name: `Open frame ${item.frame}, T ${item.t + 1}, object 1` });
    fireEvent.click(button);
    const binding = record.inputs![item.frame - 1];
    expect(open).toHaveBeenLastCalledWith(expect.objectContaining({
      id: binding.result_id, revision_hash: binding.revision_hash, selection: expect.objectContaining({ t: item.t }),
    }));
  }
  expect(open).toHaveBeenCalledTimes(8);
  expect(execute).toHaveBeenCalledTimes(pages.length + 1);
  expect(publish).not.toHaveBeenCalled();
  expect(JSON.stringify(record)).toBe(before);
});
