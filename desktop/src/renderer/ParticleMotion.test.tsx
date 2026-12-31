// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ResearchDesktopApi, ResearchResult, ResearchSnapshot } from "../shared/research-contracts";
import { ResearchTemporalPanel, type TrackingRecord } from "./ResearchTemporalPanel";
import { ParticleMotionPanel } from "./ParticleMotion";
import { checkedMotion, type MotionView } from "./particle-motion";
import { trackScope } from "./track-measurements";

afterEach(cleanup);

function fixture() {
  const geometry = { axes: "YX", unit: "um", affine: [[.5,0,0,0],[0,1,0,0],[0,0,1,0],[0,0,0,1]] };
  const source = { id: "a".repeat(32), sha256: "a".repeat(64), source_kind: "native" as const, name: "Movie",
    metadata: { dimensions: { x: 10, y: 8, z: 1, t: 8, c: 1 }, sample_semantics: "none", selected_series: 0 } };
  const graph: ResearchResult = { id: "b".repeat(32), revision_hash: "b".repeat(64), geometry,
    source_id: source.id, source_sha256: source.sha256, kind: "temporal-tracking", object_count: 0, created_at: "now",
    review: { actor: "human", disposition: "reviewed", event_id: "checked" } };
  const region = { level: 0, x: 0, y: 0, z: 0, width: 10, height: 8, c: 0 };
  const originals = [1,2,3,5,6].map((t, i) => ({ ...graph, kind: "segmentation", id: String(i).repeat(32),
    revision_hash: String(i).repeat(64), selection: { ...region, t }, arrays: { labels: { sha256: String(i).repeat(64) }, image: {} } }));
  const centres = [[1, 2], null, null, [3, 4], [3, 2]];
  const frames = [1,2,3,5,6].map((time_s, i) => ({
    time_s, frame_id: i === 1 ? "gap" : originals[i].id,
    detections: centres[i] ? [{ label: "1", measure: 2, centroid_world_xyz: [centres[i][1] / 2, centres[i][0], 0] }] : [],
  }));
  const points = [0,3,4].map(i => ({ ...frames[i], ...frames[i].detections[0], speed: null,
    path_length: 0, displacement: 0, gap_before: i === 0 ? null : i === 3 ? 2 : 0 }));
  const record: TrackingRecord = { result: graph, settings: { time_declaration: "Manual", registration: { method: "none" } },
    units: { position: "um", time: "s" }, trajectory_metrics: { graph_sha256: "e".repeat(64) },
    tracking: { frames, trajectories: [points], hypotheses: [], edges: [0,1].map(i => ({
      source_frame_id: points[i].frame_id, target_frame_id: points[i+1].frame_id, source_label: "1", target_label: "1",
      identity_uncertain: i === 0, gap: i === 0 ? 2 : 0, cost: 0, provenance: "manual" })) },
    inputs: frames.map((f, i) => i === 1 ? { frame_id: "gap", missing_reason: "Withheld", time_s: f.time_s }
      : { result_id: f.frame_id, source_id: source.id, source_sha256: source.sha256,
        time_s: f.time_s, revision_hash: originals[i].revision_hash, selection: originals[i].selection,
        raw_object_measurements: f.detections.map(() => ({ label: 1, index_axes: "YX", centroid_index: centres[i],
          measure: 2, measure_kind: "area", measure_unit: "um^2" })) }) };
  const snapshot: ResearchSnapshot = { project: { title: "Test" }, results: [...originals, graph], sources: [source],
    displays: [], selections: [], jobs: [], samples: [], recipes: [], operations: {} };
  const view: MotionView = { schema: "loci.particle-motion/v1", result_id: graph.id, revision_hash: graph.revision_hash,
    graph_sha256: "e".repeat(64), source_id: source.id, source_sha256: source.sha256, series: 0, region, geometry,
    spacing_yx: [1, .5], time_unit: "s", time_declaration: "Manual", registration: "none", msd_unit: "um^2",
    settings: { start_frame_id: frames[0].frame_id, start_label: 1, unit: "um", lag_by: "seconds" },
    reviewed: true, review_sha256: "f".repeat(64), motion_sha256: "a".repeat(64), lag_relative_tolerance: 1e-12,
    frames: frames.map((f, i) => ({ frame: i+1, elapsed_s: f.time_s,
      label: centres[i] ? 1 : null, result_id: i === 1 ? null : f.frame_id,
      revision_hash: i === 1 ? null : originals[i].revision_hash, t: i === 1 ? null : originals[i].selection.t,
      ...(i === 1 ? { status: "missing", missing_reason: "Withheld" } : i === 2 ? { status: "unlinked" }
        : { status: "observed", centre_yx: centres[i]!, mask_channel: 0, mask_touches_edge: false,
          label_sha256: originals[i].arrays.labels.sha256, shift_yx: [0,0], gap_before: i === 0 ? null : i === 3 ? 2 : 0,
          uncertain_link: i === 0 ? null : i === 3, association: i === 0 ? null : "manual",
          from_start: i === 0 ? 0 : i === 3 ? Math.sqrt(5) : 2,
          step: !i ? null : i === 3 ? { from_frame: 1, dt_s: 4, skipped_t: 3, dx: 1, dy: 2, distance: Math.sqrt(5) }
            : { from_frame: 4, dt_s: 1, skipped_t: 0, dx: -1, dy: 0, distance: 1 } }) })),
    lags: [1,4,5].map((lag, i) => ({ lag, pairs: 1, min_s: lag, max_s: lag, msd: [1,5,4][i],
      gap_pairs: Number(i > 0), skipped_t_pairs: Number(i > 0), uncertain_pairs: Number(i > 0) })) };
  const execute = vi.fn().mockResolvedValueOnce(view);
  const props = { api: { execute } as unknown as ResearchDesktopApi, points, snapshot, record,
    onBusy: vi.fn(), onOpenFrame: vi.fn(), onReview: vi.fn(), busy: false };
  return { props, view, execute };
}

function measure() {
  fireEvent.click(screen.getByText("Particle motion"));
  fireEvent.click(screen.getByText("Measure motion"));
}

it("keeps missing and unlinked slots distinct, navigates by the exact frame and clears changed lag settings", async () => {
  const { props, view, execute } = fixture();
  const frame = view.frames[3];
  render(<ParticleMotionPanel {...props} selected={{ id: frame.result_id!, revision: frame.revision_hash!, label: 1, painted: true }} />);
  measure();
  const table = await screen.findByRole("table", { name: "Mean squared displacement by lag" });
  expect(table).toHaveTextContent("MSD (µm²)");
  expect(table).toHaveTextContent("1 uncertain");
  expect(execute).toHaveBeenCalledWith("tracking_result", {
    result_id: view.result_id, revision_hash: view.revision_hash, particle_motion: view.settings,
  });
  fireEvent.click(screen.getByText("Steps by frame"));
  const steps = screen.getByRole("table", { name: "Displacements by frame" });
  expect(steps).toHaveTextContent("Missing frame. Withheld");
  expect(steps).toHaveTextContent("No observation on this track");
  expect(steps).toHaveTextContent("Uncertain link");
  expect(steps).toHaveTextContent("ΔX -1");
  const distances = within(steps).getAllByText("2.2361");
  expect(distances).toHaveLength(2);
  for (const number of distances) expect(number).toHaveAttribute("value", String(Math.sqrt(5)));
  expect(within(steps).queryByRole("button", { name: /Show motion frame 2/ })).toBeNull();
  const current = within(steps).getByRole("button", { name: "Show motion frame 4, T 6" });
  expect(current).toHaveAttribute("aria-current", "true");
  fireEvent.click(current);
  expect(props.onOpenFrame).toHaveBeenCalledWith(frame.result_id);
  fireEvent.change(screen.getByLabelText("Group displacements by"), { target: { value: "schedule" } });
  expect(screen.queryByText("Export motion")).toBeNull();
  expect(screen.getByText(/different times/)).toBeVisible();
  fireEvent.click(screen.getByText("Measure motion"));
  expect(await screen.findByRole("alert")).toHaveTextContent("Motion differs");
  expect(execute.mock.lastCall![1].particle_motion.lag_by).toBe("schedule");
});

it("retains the calculated view on dialog cancellation and rejects an inconsistent export receipt", async () => {
  const { props, view, execute } = fixture();
  execute.mockResolvedValueOnce(null).mockResolvedValueOnce({ motion_sha256: view.motion_sha256, frames: 4, lags: 3 });
  render(<ParticleMotionPanel {...props} />);
  measure();
  fireEvent.click(await screen.findByText("Export motion"));
  await waitFor(() => expect(screen.getByText("Export motion")).toBeEnabled());
  expect(execute).toHaveBeenLastCalledWith("particle_motion_export", {
    ...execute.mock.calls[0][1], motion_sha256: view.motion_sha256,
  });
  fireEvent.click(screen.getByText("Export motion"));
  expect(await screen.findByRole("alert")).toHaveTextContent("export differs");
  expect(screen.queryByText("Export motion")).toBeNull();
});

it("exports a scheduled-frame measurement with the exact settings, and declines an unknown time", async () => {
  const { props, view, execute } = fixture();
  const settings = { ...view.settings, lag_by: "schedule" };
  execute.mockReset().mockResolvedValueOnce({ ...view, settings, lag_relative_tolerance: 0,
    lags: view.lags.map((row, i) => ({ ...row, lag: [1,3,4][i] })) })
    .mockResolvedValueOnce({ motion_sha256: view.motion_sha256, frames: 5, lags: 3 });
  const ui = render(<ParticleMotionPanel {...props} />);
  fireEvent.click(screen.getByText("Particle motion"));
  fireEvent.change(screen.getByLabelText("Group displacements by"), { target: { value: "schedule" } });
  fireEvent.click(screen.getByText("Measure motion"));
  fireEvent.click(await screen.findByText("Export motion"));
  expect(await screen.findByRole("status")).toHaveTextContent("Exported 5 frames and 3 lags");
  expect(execute).toHaveBeenLastCalledWith("particle_motion_export", {
    result_id: view.result_id, revision_hash: view.revision_hash, particle_motion: settings, motion_sha256: view.motion_sha256,
  });
  const record = structuredClone(props.record);
  delete record.inputs![1].time_s;
  ui.rerender(<ParticleMotionPanel {...props} record={record} />);
  expect(screen.getByText(/increasing times in seconds/)).toBeVisible();
  expect(screen.queryByText("Measure motion")).toBeNull();
  expect(screen.queryByText("Export motion")).toBeNull();
});

it("drops a late result on review change and offers review before export", async () => {
  const { props, view, execute } = fixture();
  let finish!: (response: unknown) => void;
  execute.mockReset().mockReturnValueOnce(new Promise(resolve => { finish = resolve; }))
    .mockResolvedValueOnce({ ...view, reviewed: false, review_sha256: null });
  const ui = render(<ParticleMotionPanel {...props} />);
  measure();
  expect(screen.getByText("Measure motion")).toBeDisabled();
  const snapshot = { ...props.snapshot, results: props.snapshot.results.map(result => ({ ...result, review: null })) };
  ui.rerender(<ParticleMotionPanel {...props} snapshot={snapshot} />);
  finish(view);
  await waitFor(() => expect(props.onBusy).toHaveBeenLastCalledWith(false));
  expect(screen.queryByText("Export motion")).toBeNull();
  fireEvent.click(screen.getByText("Measure motion"));
  fireEvent.click(await screen.findByText("Open tracking result"));
  expect(props.onReview).toHaveBeenCalledOnce();
  expect(screen.queryByText("Export motion")).toBeNull();
});

it("rejects stale binding, shifts, units, altered steps, non-finite MSD and inconsistent totals", () => {
  const { props, view } = fixture();
  const scope = trackScope(props.record, props.points, props.snapshot);
  if (typeof scope === "string") throw new Error(scope);
  expect(checkedMotion(view, scope, view.settings)).toBe(view);
  const corruptions: ((candidate: MotionView) => void)[] = [
    v => v.graph_sha256 = "1".repeat(64), v => v.settings.lag_by = "schedule", v => v.time_declaration = "Assumed",
    v => v.spacing_yx.reverse(), v => v.frames[1].step = v.frames[3].step, v => v.frames[3].shift_yx![1]++,
    v => v.frames[3].step!.dt_s++, v => v.frames[4].step!.dx *= -1, v => v.frames[4].from_start = 0,
    v => v.msd_unit = "pixel^2", v => v.lags[1].msd = NaN, v => v.lags[1].msd++,
    v => v.lags[0].min_s++, v => v.lags[2].pairs++, v => v.lags[0].uncertain_pairs++,
    v => v.lags.reverse(), v => v.reviewed = false, v => v.motion_sha256 = "",
  ];
  for (const corrupt of corruptions) {
    const candidate = structuredClone(view);
    corrupt(candidate);
    expect(() => checkedMotion(candidate, scope, view.settings)).toThrow("Motion differs");
  }
});

const publicRoot = process.env.LOCI_MOTION_QA;
it.skipIf(!publicRoot).each(["beads", "yeast"])("opens a saved public %s track and sends every mask to the viewer", async folder => {
  const { record, track, view, results, sources, page } = JSON.parse(readFileSync(join(publicRoot!, folder, "motion-panel.json"), "utf8"));
  const execute = vi.fn(async (_op: string, request: Record<string, unknown>) =>
    request.particle_motion ? view : request.table ? page : record);
  const show = vi.fn(async () => true);
  render(<ResearchTemporalPanel api={{ execute } as unknown as ResearchDesktopApi}
    snapshot={{ ...fixture().props.snapshot, results, sources }} activeResult={record.result}
    trackViewer={{ sourceId: record.result.source_id, selected: null, locked: false, begin: () => () => true, show, open: vi.fn() }}
    onBusyChange={vi.fn()} busy={false} onOpenResult={vi.fn()} onPublished={vi.fn()} report={async work => work()} />);
  fireEvent.click(await screen.findByText(`Track ${track}`));
  measure();
  const lags = await screen.findByRole("table", { name: "Mean squared displacement by lag" });
  expect(lags).toHaveTextContent(folder === "beads" ? "px²" : "µm²");
  expect(lags.querySelectorAll("tbody tr")).toHaveLength(folder === "beads" ? 34 : 13);
  fireEvent.click(screen.getByText("Steps by frame"));
  show.mockClear();
  let count = 0;
  for (const row of (view as MotionView).frames) {
    if (row.status !== "observed") continue;
    fireEvent.click(screen.getByRole("button", { name: `Show motion frame ${row.frame}, T ${row.t! + 1}` }));
    await waitFor(() => expect(show).toHaveBeenLastCalledWith(expect.objectContaining({
      label: row.label, result: expect.objectContaining({ id: row.result_id, revision_hash: row.revision_hash }),
    }), expect.any(Function)));
    expect(screen.getByRole("slider", { name: "Track observation" })).toHaveValue(String(++count));
  }
  expect(show).toHaveBeenCalledTimes(folder === "beads" ? 9 : 8);
});
