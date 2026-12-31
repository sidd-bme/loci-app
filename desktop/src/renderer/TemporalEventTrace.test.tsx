// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ResearchDesktopApi, ResearchResult, ResearchSnapshot } from "../shared/research-contracts";
import { ResearchTemporalPanel, type TrackingGraph, type TrackingRecord } from "./ResearchTemporalPanel";
import { eventSeries } from "./TemporalEventSeries";
import { TemporalEventTrace } from "./TemporalEventTrace";

afterEach(cleanup);

function fixture(times = [20, 20.125, 21, 25.25, 27.5, 33, 51]) {
  const geometry = { axes: "YX", unit: "pixel" };
  const source = { id: "source", sha256: "b".repeat(64), name: "Movie", metadata: {} };
  const result: ResearchResult = {
    id: "graph", revision_hash: "a".repeat(64), source_id: source.id, source_sha256: source.sha256,
    kind: "temporal-tracking", created_at: "now", object_count: 0, geometry,
  };
  const originals = times.map((_, i) => ({
    ...result, kind: "segmentation", id: "frame-" + i, revision_hash: String(i).padStart(64, "0"),
    selection: { t: i + 12, x: 0, y: 0, width: 10, height: 8, c: 0, z: 0, level: 0 },
  }));
  const frames = times.map((time_s, i) => {
    const other = { label: "4000000000", measure: 200, centroid_world_xyz: [8, 8, 0] };
    const chosen = { label: String(i + 1), measure: i === 5 ? null : i * 1.5, centroid_world_xyz: [1, 2, 0] };
    return { frame_id: originals[i].id, time_s, detections: i === 2 ? [] : i === 3 ? [other] : [other, chosen] };
  });
  const inputs = frames.map(({ time_s, detections, frame_id }, i) => i === 2 ?
    { frame_id, time_s, missing_reason: "Out of focus" } : {
      time_s, result_id: frame_id, revision_hash: originals[i].revision_hash, source_id: source.id,
      source_sha256: source.sha256, selection: { ...originals[i].selection },
      raw_object_measurements: detections.map(({ label, measure }) => ({
        label: Number(label), measure, index_axes: "YX", measure_kind: "area", measure_unit: "pixel^2",
      })).reverse(),
    });
  const edges: TrackingGraph["edges"] = [];
  const trajectories = [1, 0].map(column => {
    let last = -1;
    return frames.flatMap(({ frame_id, time_s, detections }, i) => {
      const detection = detections[column];
      if (!detection) return [];
      const gap = i - last - 1;
      if (last >= 0) edges.push({ source_frame_id: frames[last].frame_id, source_label: frames[last].detections[column].label,
        target_frame_id: frame_id, target_label: detection.label, gap, cost: 0, provenance: "automatic",
        identity_uncertain: column === 1 && i === 4 });
      const point = { ...detection, frame_id, time_s, gap_before: last < 0 ? null : gap,
        speed: last < 0 ? null : 0, displacement: 0, path_length: 0 };
      last = i;
      return [point];
    });
  });
  const tracking: TrackingGraph = { frames, edges, trajectories, hypotheses: [{
    frame_id: "frame-0", label: "4000000000", candidate_frame_id: "frame-1", candidate_labels: ["2", "4000000000"],
    kind: "split_or_merge", reason: "Competing detections",
  }] };
  const record: TrackingRecord = { result, tracking, inputs, units: { time: "s", position: "pixel" } };
  const snapshot: ResearchSnapshot = { project: { title: "Test" }, results: [...originals.filter((_, i) => i !== 2), result],
    sources: [source], displays: [], selections: [], jobs: [], samples: [], recipes: [], operations: {} };
  const points = trajectories[0];
  return { record, snapshot, points, inputs, tracking, originals, result };
}

it("keeps exact times and long source labels accessible without widening the event table", () => {
  const time = 43303.200000000004;
  const { record, snapshot, tracking } = fixture([time, 43483.63]);
  render(<TemporalEventTrace {...{ record, snapshot }} points={tracking.trajectories[1]} trackNumber={2}
    onOpenFrame={vi.fn()} busy={false} />);
  const picker = screen.getByLabelText("Time zero for track 2");
  expect(within(picker).getByText("Frame 1, T 13, 43303.2 s")).toHaveValue("frame-0");
  fireEvent.change(picker, { target: { value: "frame-0" } });
  const value = screen.getByText("43303.2");
  expect(value).toHaveAttribute("value", String(time));
  expect(value).toHaveAttribute("title", String(time));
  const frame = screen.getByRole("button", { name: "Open frame 1, T 13, object 4000000000" });
  expect(frame).toHaveAttribute("title", "Object 4000000000");
  expect(frame.closest("td")).not.toHaveTextContent("4000000000");
});

it("keeps the recorded clock, missing slots, unobserved objects, zero and null distinct on one track", () => {
  const { record, snapshot, points } = fixture();
  const before = structuredClone(record);
  const open = vi.fn();
  const props = { record, snapshot, points, trackNumber: 1, onOpenFrame: open, busy: false };
  const view = render(<TemporalEventTrace {...props} />);
  const picker = screen.getByLabelText("Time zero for track 1");
  expect(picker).toHaveValue("");
  expect(screen.queryByRole("table")).toBeNull();
  expect(within(picker).getAllByRole("option")).toHaveLength(6);
  expect(within(picker).queryByText(/^Frame [34],/)).toBeNull();
  fireEvent.change(picker, { target: { value: "frame-4" } });
  const table = screen.getByRole("table") as HTMLTableElement;
  expect(table).toHaveTextContent("Area (px²)");
  expect(table.rows[1].cells[3]).toHaveTextContent(/^0$/);
  expect(table.rows[2].cells[1]).toHaveTextContent("20.125");
  expect(table.rows[2].cells[2]).toHaveTextContent("-7.375");
  expect(table.rows[2]).toHaveTextContent("Association flagged");
  expect(table.rows[3]).toHaveTextContent("Missing frame");
  expect(table.rows[3]).toHaveTextContent("Out of focus");
  expect(table.rows[3].querySelector("button")).toBeNull();
  expect(table.rows[4]).toHaveTextContent("No observation on this track");
  expect(table.rows[4]).not.toHaveTextContent("200");
  expect(table.rows[5]).toHaveTextContent("0 (event)");
  expect(table.rows[5]).toHaveTextContent("Uncertain link");
  expect(table.rows[5]).toHaveTextContent("Link skips 2 frames");
  expect(table.rows[6]).toHaveTextContent("Area unavailable");
  expect(table.rows[7].cells[2]).toHaveTextContent("+23.5");
  expect(screen.getByRole("status")).toHaveTextContent("2 area measurements before, 1 after");
  const button = within(table).getByRole("button", { name: "Open frame 5, T 17, object 5" });
  fireEvent.click(button);
  expect(open).toHaveBeenCalledWith("frame-4");
  view.rerender(<TemporalEventTrace {...props} busy />);
  expect(button).toBeDisabled();
  expect(picker).toBeDisabled();
  view.rerender(<TemporalEventTrace {...props} />);
  fireEvent.change(picker, { target: { value: "frame-0" } });
  expect(screen.getByRole("status")).toHaveTextContent("0 area measurements before, 3 after");
  fireEvent.click(screen.getByText("Clear time zero"));
  expect(picker).toHaveFocus();
  expect(picker).toHaveValue("");
  expect(screen.queryByRole("table")).toBeNull();
  expect(record).toEqual(before);
});

it.each([
  "time missing", "time unordered", "frame repeated", "clock disagreement", "unsupported units", "stale revision",
  "other source", "source changed", "other timepoint", "3D labels", "wrong area unit", "mixed kind",
  "ambiguous label", "other detection", "point mismatch", "negative", "nonfinite", "missing link", "branch", "wrong gap",
])("declines an unverified trace with %s", change => {
  const { record, snapshot, points, tracking, inputs, originals } = fixture();
  const rows = inputs[0].raw_object_measurements!;
  switch (change) {
    case "time missing": inputs[0].time_s = tracking.frames[0].time_s = points[0].time_s = NaN; break;
    case "time unordered": inputs[2].time_s = tracking.frames[2].time_s = 20.1; break;
    case "frame repeated": tracking.frames[1].frame_id = tracking.frames[0].frame_id; break;
    case "clock disagreement": inputs[0].time_s = 99; break;
    case "unsupported units": record.units!.time = "min"; break;
    case "stale revision": originals[0].revision_hash = "f".repeat(64); break;
    case "other source": inputs[0].source_id = "other"; break;
    case "source changed": snapshot.sources[0].sha256 = "c".repeat(64); break;
    case "other timepoint": inputs[0].selection!.t++; break;
    case "3D labels": rows[0].index_axes = "ZYX"; break;
    case "wrong area unit": rows[0].measure_unit = "um^2"; break;
    case "mixed kind": rows[0].measure_kind = "volume"; break;
    case "ambiguous label": rows.push(rows[0]); break;
    case "other detection": tracking.frames[0].detections[1].label = "3"; break;
    case "point mismatch": points[0].measure = 999; break;
    case "negative": rows[0].measure = points[0].measure = tracking.frames[0].detections[1].measure = -1; break;
    case "nonfinite": rows[0].measure = points[0].measure = tracking.frames[0].detections[1].measure = Infinity; break;
    case "missing link": tracking.edges.shift(); break;
    case "branch": tracking.edges.push({ ...tracking.edges[0], target_label: "4000000000" }); break;
    case "wrong gap": points[2].gap_before = 0; break;
  }
  expect(eventSeries(record, points, snapshot)).toHaveProperty("error");
});

it("opens the page containing time zero on a long track and keeps real frame numbers", () => {
  const { record, snapshot, points } = fixture(Array.from({ length: 121 }, (_, i) => 950 + i / 4));
  render(<TemporalEventTrace record={record} snapshot={snapshot} points={points} trackNumber={1}
    busy={false} onOpenFrame={vi.fn()} />);
  fireEvent.change(screen.getByLabelText("Time zero for track 1"), { target: { value: "frame-113" } });
  expect(screen.getByText("0 (event)").closest("tr")).toHaveTextContent("978.25");
  expect(screen.getByRole("button", { name: "Open frame 114, T 126, object 114" })).toBeVisible();
  expect(screen.getAllByRole("row")).toHaveLength(22);
  fireEvent.click(screen.getByRole("button", { name: "Previous" }));
  expect(screen.getAllByRole("row")).toHaveLength(101);
  expect(screen.queryByText("0 (event)")).toBeNull();
});

it("follows the existing track choice, survives frame navigation and clears on track or graph revision change", async () => {
  const { record, snapshot, originals, tracking, result } = fixture();
  const summary = {
    schema: "loci.trajectory-summary/v1", metrics_schema: "loci.trajectory-metrics/v1", graph_sha256: "0".repeat(64),
    units: { position: "pixel", time: "s", velocity: "pixel/s", directionality: "dimensionless" },
    track_count: 2, interval_count: tracking.edges.length, observation_count: tracking.edges.length + 2,
    storage: "persisted", rules: {}, numerical_policy: "Float64",
  };
  const rows = tracking.trajectories.map(points => ({
    track_key: JSON.stringify([points[0].frame_id, points[0].label]),
    start_frame_id: points[0].frame_id, start_label: points[0].label,
    end_frame_id: points.at(-1)!.frame_id, end_label: points.at(-1)!.label,
    observation_count: points.length, interval_count: points.length - 1, elapsed_s: 31, observed_path_length: 0,
    net_displacement: 0, net_displacement_xyz: [0, 0, 0], mean_velocity_xyz: [0, 0, 0], mean_speed: 0,
    directionality_ratio: null, directionality_status: "stationary", gap_frames: 7 - points.length,
    uncertain_edge_count: Number(points[0].label === "1"), hypothesis_indices: [0],
  }));
  const execute = vi.fn(async (_operation: string, args: Record<string, unknown>) => args.table ? {
    ...args, schema: "loci.trajectory-page/v1", summary, rows, total: 2, next_offset: null,
  } : { ...record, result: { ...result, revision_hash: args.revision_hash }, trajectory_metrics: summary });
  const props = { api: { execute } as unknown as ResearchDesktopApi, busy: false, onBusyChange: vi.fn(),
    onOpenResult: vi.fn(), onPublished: vi.fn(), report: async <T,>(work: () => Promise<T>) => work() };
  const view = render(<ResearchTemporalPanel {...props} snapshot={snapshot} activeResult={result} />);
  fireEvent.click(await screen.findByText("Track 1"));
  const picker = screen.getByLabelText("Time zero for track 1");
  fireEvent.change(picker, { target: { value: "frame-4" } });
  view.rerender(<ResearchTemporalPanel {...props} snapshot={{ ...snapshot }} activeResult={originals[4]} />);
  expect(picker).toHaveValue("frame-4");
  expect(execute).toHaveBeenCalledTimes(2);
  fireEvent.click(screen.getByText("Track 2"));
  expect(screen.getByLabelText("Time zero for track 2")).toHaveValue("");
  expect(screen.queryByText("0 (event)")).toBeNull();
  fireEvent.change(screen.getByLabelText("Time zero for track 2"), { target: { value: "frame-4" } });
  const revised = { ...result, revision_hash: "d".repeat(64) };
  const updated = { ...snapshot, results: snapshot.results.map(item => item.id === result.id ? revised : item) };
  view.rerender(<ResearchTemporalPanel {...props} snapshot={updated} activeResult={revised} />);
  expect(screen.queryByText("0 (event)")).toBeNull();
  fireEvent.click(await screen.findByText("Track 2"));
  expect(screen.getByLabelText("Time zero for track 2")).toHaveValue("");
  expect(props.onPublished).not.toHaveBeenCalled();
});
