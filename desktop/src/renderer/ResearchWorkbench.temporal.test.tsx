// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ResearchDesktopApi, ResearchResult, ResearchSelection, ResearchSnapshot, ResearchSource } from "../shared/research-contracts";
import ResearchWorkbench from "./ResearchWorkbench";
import { viewerPlaneKey, type Camera } from "./viewer-camera";
import type { TrackingGraph, TrackingRecord } from "./ResearchTemporalPanel";

// Control the source/label paint acknowledgement separately from the two worker reads.
let paint = true;
let acknowledge: () => void;
let zoomIn: () => void;
vi.mock("./ImageViewport", () => ({
  ImageViewport: (props: {
    source: ResearchSource; selection: ResearchSelection;
    resultOverlay: { key: string; image: string } | null;
    resultCentroid: { u: number; v: number } | null;
    controlledCamera: Camera | null;
    onCamera: (camera: Camera) => void; onViewportSize: (size: { width: number; height: number }) => void;
    onViewReady: (key: string) => void; onResultRendered: (key: string | null) => void;
  }) => {
    const { source, selection, resultOverlay: overlay, resultCentroid: point } = props;
    zoomIn = () => {
      props.onViewportSize({ width: 100, height: 80 });
      props.onCamera({ x: 3.5, y: 6.5, scale: 20 });
    };
    acknowledge = () => props.onResultRendered(overlay?.key ?? null);
    queueMicrotask(() => {
      props.onViewReady(viewerPlaneKey(source, selection));
      props.onResultRendered(paint ? overlay?.key ?? null : null);
    });
    return <div data-testid="viewport" data-source={source.id} data-frame={selection.t}
      data-overlay={overlay?.key} data-mask={overlay?.image} data-marker={point && [point.u, point.v].join(",")}
      data-camera={props.controlledCamera && JSON.stringify(props.controlledCamera)} />;
  },
}));

beforeEach(() => {
  paint = true;
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} });
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

function fixture() {
  const dimensions = { x: 32, y: 24, t: 241, c: 1, z: 1 };
  const source: ResearchSource = { id: "a".repeat(32), sha256: "a".repeat(64), name: "Movie", source_kind: "native",
    metadata: { dimensions, levels: [{ index: 0, dimensions }], channel_names: ["Channel 1"] } };
  const other = { ...source, id: "b".repeat(32), sha256: "b".repeat(64), name: "Another field" };
  const geometry = { axes: "YX", unit: "pixel", affine: [[1, 0, 0, 2], [0, 1, 0, 4], [0, 0, 1, 0], [0, 0, 0, 1]] };
  const times = [12, 12.125, 14, 21, 25.5, 39];
  const originals: ResearchResult[] = [225, 226, 227, 228, 230, 231].map((t, i) => ({
    id: String(i + 1).repeat(32), revision_hash: String(i + 1).repeat(64), source_id: source.id,
    source_sha256: source.sha256, kind: "external-labels", schema: "loci.research-result/v1", object_count: 1,
    created_at: "now", geometry, selection: { x: 2, y: 4, width: 10, height: 8, c: 0, z: 0, t, level: 0 },
    arrays: { image: { shape: [8, 10], dtype: "uint16" }, labels: { shape: [8, 10], dtype: "uint32" } },
  }));
  const result = { ...originals[0], id: "f".repeat(32), revision_hash: "f".repeat(64), kind: "temporal-tracking",
    tracking_summary: { track_count: 2, frame_count: 6, association_count: 3, edited: false } };
  const frames = originals.map(({ id }, i) => ({
    frame_id: id, time_s: times[i],
    detections: i === 2 ? [] : [{ label: String(4_000_000_000 + i), measure: 3, centroid_world_xyz: [9 + i, 6, 0] }],
  }));
  const inputs = frames.map(({ frame_id, time_s, detections }, i) => i === 2 ? {
    frame_id, time_s, missing_reason: "Plane unavailable",
  } : {
    result_id: frame_id, time_s, revision_hash: originals[i].revision_hash, source_id: source.id, source_sha256: source.sha256,
    selection: { ...originals[i].selection! }, raw_object_measurements: [{ label: Number(detections[0].label),
      measure: 3, measure_kind: "area", measure_unit: "pixel^2", index_axes: "YX", centroid_index: [1.7, 3.2] }],
  });
  const edges: TrackingGraph["edges"] = [];
  const trajectories = [[0, 1, 4, 5], [3]].map(indices => indices.map((i, j) => {
    const { frame_id, time_s, detections } = frames[i];
    const prev = indices[j - 1];
    const gap = j ? i - prev - 1 : null;
    if (gap !== null) edges.push({ source_frame_id: frames[prev].frame_id, source_label: frames[prev].detections[0].label,
      target_frame_id: frame_id, target_label: detections[0].label, cost: i - prev, gap, identity_uncertain: i === 4, provenance: "manual" });
    return { ...detections[0], frame_id, time_s, speed: j ? (i - prev) / (time_s - times[prev]) : null,
      gap_before: gap, path_length: i - indices[0], displacement: i - indices[0] };
  }));
  const summary = { schema: "loci.trajectory-summary/v1", metrics_schema: "loci.trajectory-metrics/v1", graph_sha256: "d".repeat(64),
    units: { position: "pixel", time: "s", velocity: "pixel/s", directionality: "dimensionless" },
    track_count: 2, interval_count: 3, observation_count: 5, storage: "persisted", rules: {}, numerical_policy: "Float64" };
  const rows = trajectories.map(points => {
    const start = points[0], end = points.at(-1)!, duration = end.time_s - start.time_s;
    return { track_key: JSON.stringify([start.frame_id, start.label]), start_frame_id: start.frame_id, start_label: start.label,
      end_frame_id: end.frame_id, end_label: end.label, observation_count: points.length, interval_count: points.length - 1,
      elapsed_s: duration, observed_path_length: end.path_length, net_displacement: end.displacement,
      net_displacement_xyz: [end.displacement, 0, 0], mean_velocity_xyz: duration ? [end.displacement / duration, 0, 0] : null,
      mean_speed: duration ? end.displacement / duration : null, directionality_ratio: duration ? 1 : null,
      directionality_status: duration ? "defined" : "single-observation", gap_frames: duration ? 2 : 0,
      uncertain_edge_count: duration ? 1 : 0, hypothesis_indices: [] };
  });
  const record: TrackingRecord = { result, tracking: { frames, edges, trajectories, hypotheses: [] }, inputs,
    units: summary.units, trajectory_metrics: summary };
  const snapshot: ResearchSnapshot = {
    project: { title: "Time series", project_id: "0".repeat(32) }, sources: [source, other],
    results: [result, ...originals.filter((_, i) => i !== 2).reverse()], jobs: [], displays: [], selections: [], recipes: [],
    samples: [], operations: {},
  };
  const override = vi.fn<(op: string, input: Record<string, unknown>) => unknown>();
  const execute = vi.fn(async (op: string, input: Record<string, unknown>) => {
    const replacement = override(op, input);
    if (replacement !== undefined) return replacement;
    const src = snapshot.sources.find(s => s.id === input.source_id);
    const binding = { source_id: src?.id, source_sha256: src?.sha256 };
    if (op === "viewer_defaults") return { ...binding, basis: "Original",
      channels: [{ channel: 0, low: 0, high: 255, color: "#ffffff", opacity: 1, visible: true, gamma: 1 }] };
    if (op === "source_view") return { ...binding, state: null, revision: 0 };
    if (op === "source_annotations") return { ...binding, annotations: [], revision: 0 };
    if (op === "save_source_view") return { ...binding, revision: Number(input.expected_revision) + 1, state: input.state };
    if (op === "tracking_result") return input.table ? { ...input, summary, schema: "loci.trajectory-page/v1",
      total: rows.length, rows, next_offset: null } : record;
    const target = snapshot.results.find(r => r.id === input.result_id)!;
    if (op === "result") return { result: target, measurements: [] };
    if (op === "result_view") return { result_id: target.id, revision_hash: target.revision_hash,
      shape: [8, 10], axis: "z", index: 0, geometry, image: "data:image/png;base64,raw",
      label_image: "data:image/png;base64," + target.id };
    if (op === "population_locate") return { ...input, point_index: [2, originals.indexOf(target) + 1] };
    return {};
  });
  const api: ResearchDesktopApi = { getSnapshot: vi.fn(async () => snapshot), execute, createStudy: vi.fn(),
    openStudy: vi.fn(), addSources: vi.fn(), reviewResult: vi.fn(), exportResult: vi.fn(), cancelJob: vi.fn() };
  const show = async () => {
    const { container, rerender } = render(<ResearchWorkbench api={api} onBack={vi.fn()} />);
    const viewport = await screen.findByTestId("viewport");
    const layer = (r: ResearchResult) => container.querySelector<HTMLButtonElement>(`button[data-result-id="${r.id}"]`)!;
    fireEvent.click(layer(result));
    const rows = await screen.findByRole("region", { name: "Trajectory measurement rows" });
    fireEvent.click(within(rows).getByRole("button", { name: "Track 1" }));
    return { viewport, layer, rerender };
  };
  return { originals, execute, show, api, override, snapshot, inputs, record, other };
}

const button = (name: string) => screen.getByRole("button", { name });
const slider = () => screen.getByRole("slider", { name: "Track observation" });

it("keeps the track, event reference and camera while the image follows actual mask pixels and source T", async () => {
  const { originals, execute, show, record } = fixture();
  const before = structuredClone(record);
  const { viewport, layer } = await show();
  const group = screen.getByRole("group", { name: "Track 1 observations" });
  const controls = within(group);
  const rows = within(screen.getByRole("region", { name: "Trajectory measurement rows" }));
  const scrubber = controls.getByRole("slider", { name: "Track observation" });
  expect(scrubber).toHaveFocus();
  expect(scrubber).toHaveAttribute("max", "4");
  expect(scrubber).toHaveAttribute("aria-valuetext", "1 of 4, T 226, 12 s, object 4000000000");
  await waitFor(() => expect(viewport).toHaveAttribute("data-marker", "1,2"));
  expect(layer(originals[0])).toHaveAttribute("aria-pressed", "true");
  expect(controls.getByRole("button", { name: "Previous observation" })).toBeDisabled();
  const anchor = screen.getByLabelText("Time zero for track 1");
  fireEvent.change(anchor, { target: { value: originals[1].id } });
  fireEvent.click(controls.getByRole("button", { name: "Next observation" }));
  await waitFor(() => expect(viewport).toHaveAttribute("data-frame", "226"));
  expect(viewport).toHaveAttribute("data-marker", "2,2");
  fireEvent.click(controls.getByRole("button", { name: "Next observation" }));
  await waitFor(() => expect(viewport).toHaveAttribute("data-frame", "230"));
  expect(viewport).toHaveAttribute("data-mask", "data:image/png;base64," + originals[4].id);
  expect(viewport).toHaveAttribute("data-marker", "5,2");
  expect(viewport).not.toHaveAttribute("data-camera");
  expect(group).toHaveTextContent("1 frame marked missing");
  expect(group).toHaveTextContent("1 frame without a track observation");
  expect(group).toHaveTextContent("Uncertain link");
  expect(group).toHaveTextContent("Previous observation at T 227");
  expect(anchor).toHaveValue(originals[1].id);
  expect(rows.getByRole("button", { name: "Track 1" })).toHaveAttribute("aria-pressed", "true");
  expect(execute).toHaveBeenCalledWith("population_locate", { result_id: originals[4].id,
    revision_hash: originals[4].revision_hash, label: 4_000_000_004 });
  const plot = screen.getByRole("group", { name: "Selected trajectory in world XY coordinates" });
  fireEvent.keyDown(within(plot).getAllByRole("button")[1], { key: "Enter" });
  await waitFor(() => expect(viewport).toHaveAttribute("data-frame", "226"));
  expect(slider()).toHaveValue("2");
  expect(within(plot).getAllByRole("button")[1]).toHaveAttribute("aria-pressed", "true");
  expect(record).toEqual(before);
  expect(execute.mock.calls.filter(([op]) => op === "tracking_result")).toHaveLength(2);
  expect(execute.mock.calls.some(([op]) => ["correct_tracks", "track_results"].includes(op))).toBe(false);
  fireEvent.click(rows.getByRole("button", { name: "Track 2" }));
  await waitFor(() => expect(viewport).toHaveAttribute("data-frame", "228"));
  const second = screen.getByRole("group", { name: "Track 2 observations" });
  expect(second).toHaveTextContent("1 of 1");
  expect(screen.queryByRole("slider", { name: "Track observation" })).toBeNull();
  fireEvent.click(within(second).getByRole("button", { name: "Open result" }));
  await waitFor(() => expect(execute).toHaveBeenCalledWith("result", { result_id: originals[3].id, offset: 0, limit: 200 }));
  expect(screen.queryByRole("group", { name: "Track 2 observations" })).toBeNull();
});

it("keeps zoom and shifts a cropped view only when the owned pixel leaves the viewport", async () => {
  const { viewport } = await fixture().show();
  await waitFor(() => expect(viewport).toHaveAttribute("data-marker", "1,2"));
  await act(async () => { zoomIn(); });
  fireEvent.click(button("Next observation"));
  await waitFor(() => expect(viewport).toHaveAttribute("data-marker", "2,2"));
  expect(viewport).not.toHaveAttribute("data-camera");
  fireEvent.click(button("Next observation"));
  await waitFor(() => expect(viewport).toHaveAttribute("data-marker", "5,2"));
  expect(JSON.parse(viewport.dataset.camera!)).toEqual({ x: 7.5, y: 6.5, scale: 20 });
});

it("waits for matching labels, pauses on demand and stops at the last observation without looping", async () => {
  const { execute, show } = fixture();
  const { viewport } = await show();
  await waitFor(() => expect(viewport).toHaveAttribute("data-marker", "1,2"));
  const play = button("Play observations");
  expect(play).toBeEnabled();
  vi.useFakeTimers();
  const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  fireEvent.click(play);
  paint = false;
  await advance(650);
  expect(viewport).toHaveAttribute("data-frame", "226");
  await advance(5_000);
  expect(viewport).toHaveAttribute("data-frame", "226");
  expect(play).toHaveAccessibleName("Pause observations");
  paint = true;
  await act(async () => { acknowledge(); });
  await advance(649);
  expect(viewport).toHaveAttribute("data-frame", "226");
  fireEvent.click(play);
  await advance(5_000);
  expect(viewport).toHaveAttribute("data-frame", "226");
  fireEvent.click(play);
  await advance(650);
  expect(viewport).toHaveAttribute("data-frame", "230");
  fireEvent(window, new Event("blur"));
  await advance(1_000);
  expect(play).toHaveAccessibleName("Play observations");
  fireEvent.click(play);
  await advance(650);
  expect(viewport).toHaveAttribute("data-frame", "231");
  await advance(5_000);
  expect(play).toHaveAccessibleName("Play observations");
  expect(play).toBeDisabled();
  expect(button("Next observation")).toBeDisabled();
  expect(execute.mock.calls.filter(([op]) => op === "population_locate")).toHaveLength(4);
});

function delayedRead(h: ReturnType<typeof fixture>, operation = "population_locate") {
  let finish!: () => void;
  const barrier = new Promise<void>(resolve => { finish = resolve; });
  h.override.mockImplementation((op, input) => {
    if (op !== operation || input.result_id !== h.originals[1].id) return;
    return barrier.then(() => operation === "population_locate" ? { ...input, point_index: [5, 1] } : {
      ...input, revision_hash: h.originals[1].revision_hash, shape: [8, 10], geometry: h.originals[1].geometry,
      image: "data:image/png;base64,previous", label_image: "data:image/png;base64,previous-mask",
    });
  });
  return () => act(async () => { finish(); });
}

it("coalesces scrubbing to the latest request and never replaces the displayed plane with an intermediate one", async () => {
  const h = fixture();
  const release = delayedRead(h);
  const { viewport } = await h.show();
  await waitFor(() => expect(viewport).toHaveAttribute("data-marker", "1,2"));
  const control = slider();
  control.focus();
  for (const value of ["2", "3", "4"]) fireEvent.change(control, { target: { value } });
  expect(control).toHaveValue("4");
  expect(viewport).toHaveAttribute("data-frame", "225");
  expect(h.execute.mock.calls.filter(([op]) => op === "population_locate")).toHaveLength(2);
  await release();
  await waitFor(() => expect(viewport).toHaveAttribute("data-marker", "6,2"));
  expect(control).toHaveFocus();
  expect(h.execute.mock.calls.filter(([op]) => op === "population_locate").map(([, req]) => req.label))
    .toEqual([4_000_000_000, 4_000_000_001, 4_000_000_005]);
  expect(h.execute).not.toHaveBeenCalledWith("result_view", expect.objectContaining({ result_id: h.originals[1].id }));
  fireEvent.click(button("Previous observation"));
  await waitFor(() => expect(viewport).toHaveAttribute("data-frame", "230"));
});

it.each(["source", "track", "original", "study"])("retires outstanding reads when changing %s", async change => {
  const h = fixture();
  const release = delayedRead(h, change === "study" ? "result_view" : "population_locate");
  const { viewport, rerender } = await h.show();
  await waitFor(() => expect(viewport).toHaveAttribute("data-marker", "1,2"));
  fireEvent.click(button("Next observation"));
  if (change === "source") {
    fireEvent.click(screen.getByRole("button", { name: /Another field/ }));
    await waitFor(() => expect(screen.getByTestId("viewport")).toHaveAttribute("data-source", h.other.id));
  } else if (change === "track") {
    fireEvent.click(button("Track 2"));
    await waitFor(() => expect(viewport).toHaveAttribute("data-frame", "228"));
  } else if (change === "original") {
    fireEvent.change(slider(), { target: { value: "4" } });
    fireEvent.click(button("Original image"));
  } else {
    await waitFor(() => expect(h.execute).toHaveBeenCalledWith("result_view", expect.objectContaining({ result_id: h.originals[1].id })));
    const copy = structuredClone(h.snapshot);
    copy.project = { title: "Study copy", project_id: "9".repeat(32) };
    vi.mocked(h.api.getSnapshot).mockResolvedValue(copy);
    rerender(<ResearchWorkbench api={h.api} onBack={vi.fn()} returnRequest={{ target: null }} />);
    await waitFor(() => expect(screen.queryByRole("slider", { name: "Track observation" })).toBeNull());
  }
  await release();
  const active = screen.getByTestId("viewport");
  if (change === "track") expect(active).toHaveAttribute("data-marker", "4,2");
  else expect(active).not.toHaveAttribute("data-overlay");
  if (change !== "study") expect(h.execute).not.toHaveBeenCalledWith("result_view", expect.objectContaining({ result_id: h.originals[1].id }));
  expect(h.execute).not.toHaveBeenCalledWith("population_locate", expect.objectContaining({ result_id: h.originals[5].id }));
  if (change === "original") {
    fireEvent.click(button("Track 1"));
    await waitFor(() => expect(active).toHaveAttribute("data-frame", "231"));
    expect(active).toHaveAttribute("data-marker", "6,2");
  }
});

it.each(["source", "time", "crop", "revision"])("does not follow or open a stale %s binding", async change => {
  const h = fixture();
  const input = h.inputs[1];
  if (change === "source") input.source_sha256 = h.other.sha256;
  if (change === "time") input.selection!.t++;
  if (change === "crop") input.selection!.x++;
  if (change === "revision") input.revision_hash = "e".repeat(64);
  const { viewport } = await h.show();
  expect(screen.queryByRole("slider", { name: "Track observation" })).toBeNull();
  fireEvent.click(button("Open frame at 12.125 seconds, object 4000000001"));
  expect(await screen.findByText(/exact observed frame is unavailable/)).toBeVisible();
  expect(h.execute).not.toHaveBeenCalledWith("population_locate", expect.anything());
  expect(viewport).toHaveAttribute("data-frame", "225");
  expect(viewport).not.toHaveAttribute("data-marker");
});

it.each(["label", "bounds", "revision", "plane"])("keeps the prior exact image on a mismatched %s and lets the user retry", async change => {
  const h = fixture();
  const { viewport } = await h.show();
  await waitFor(() => expect(viewport).toHaveAttribute("data-marker", "1,2"));
  h.override.mockImplementation((op, input) => {
    if (change === "plane") {
      if (op === "result_view") return { ...input, revision_hash: h.originals[0].revision_hash, shape: [8, 10],
        geometry: h.originals[1].geometry, image: "data:image/png;base64,stale", label_image: "data:image/png;base64,stale" };
    } else if (op === "population_locate") {
      return { ...input, point_index: change === "bounds" ? [8, 1] : [2, 1],
        ...(change === "label" ? { label: 1 } : change === "revision" ? { revision_hash: "f".repeat(64) } : {}) };
    }
  });
  const controls = within(screen.getByRole("group", { name: "Track 1 observations" }));
  fireEvent.click(controls.getByRole("button", { name: "Next observation" }));
  expect(await controls.findByRole("alert")).toBeVisible();
  expect(viewport).toHaveAttribute("data-marker", "1,2");
  expect(viewport).toHaveAttribute("data-frame", "225");
  expect(controls.getByRole("button", { name: "Play observations" })).toBeDisabled();
  h.override.mockReset();
  const plot = within(screen.getByRole("group", { name: "Selected trajectory in world XY coordinates" }));
  fireEvent.click(plot.getByRole("button", { name: "Open frame at 12.125 seconds, object 4000000001" }));
  await waitFor(() => expect(viewport).toHaveAttribute("data-frame", "226"));
  expect(controls.queryByRole("alert")).toBeNull();
});
