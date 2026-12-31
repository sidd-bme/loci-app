// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ResearchDesktopApi, ResearchResult, ResearchSnapshot } from "../shared/research-contracts";
import { ResearchTemporalPanel, type TrackingRecord } from "./ResearchTemporalPanel";
import { RadialProfilePanel } from "./RadialProfile";
import { radialFootprint } from "./radial-footprint";
import { radialScope, checkedProfile, type RadialProfile, type Ring } from "./radial-profile";

afterEach(cleanup);

function fixture(unit = "um") {
  const geometry = { axes: "YX", unit, affine: [[.5,0,0,0],[0,1,0,0],[0,0,1,0],[0,0,0,1]] };
  const source = { id: "a".repeat(32), sha256: "a".repeat(64), source_kind: "native" as const, name: "Film",
    metadata: { dimensions: { x: 40, y: 20, z: 1, t: 12, c: 2 }, sample_semantics: "none", selected_series: 0,
      channel_names: ["Mask", "Reporter"] } };
  const graph: ResearchResult = { id: "b".repeat(32), revision_hash: "b".repeat(64),
    source_id: source.id, source_sha256: source.sha256, kind: "temporal-tracking", object_count: 0, geometry,
    created_at: "now", review: { actor: "human", disposition: "reviewed", event_id: "review" } };
  const region = { x: 4, y: 3, width: 10, height: 8, c: 1, z: 0, level: 0 };
  const originals = [1,2,4,10].map((t,i) => ({ ...graph, selection: { ...region, t, c: 0 }, kind: "segmentation",
    id: String(i).repeat(32), revision_hash: String(i).repeat(64),
    arrays: { labels: { sha256: String(i).repeat(64) }, image: {} } }));
  const object = { label: "1", measure: 2, centroid_world_xyz: [2,3,0] };
  const frames = [2, 2.125, 10, 25].map((time_s, i) => ({
    frame_id: i === 1 ? "gap" : originals[i].id, time_s, detections: i === 0 || i === 3 ? [object] : [],
  }));
  const points = [0,3].map(i => ({ ...object, ...frames[i], speed: null, path_length: 0,
    displacement: 0, gap_before: i === 0 ? null : 2 }));
  const graphHash = "e".repeat(64);
  const record: TrackingRecord = { result: graph, units: { position: unit, time: "s" },
    trajectory_metrics: { graph_sha256: graphHash },
    tracking: { frames, hypotheses: [], trajectories: [points], edges: [{
      source_frame_id: frames[0].frame_id, target_frame_id: frames[3].frame_id, source_label: "1",
      target_label: "1", identity_uncertain: true, gap: 2, cost: 0, provenance: "manual" }] },
    inputs: frames.map((f,i) => i === 1 ? { time_s: f.time_s, frame_id: "gap", missing_reason: "Not acquired" }
      : { time_s: f.time_s, result_id: f.frame_id, source_id: source.id, source_sha256: source.sha256,
        revision_hash: originals[i].revision_hash, selection: originals[i].selection,
        raw_object_measurements: f.detections.map(() => ({ label: 1, measure: 2, measure_kind: "area",
          measure_unit: unit + "^2", index_axes: "YX", centroid_index: [1.5, .5] })) }) };
  const snapshot: ResearchSnapshot = { project: { title: "Test" }, results: [...originals, graph], sources: [source],
    displays: [], selections: [], jobs: [], samples: [], recipes: [], operations: {} };
  const settings = { start_frame_id: frames[0].frame_id, start_label: 1, channel: 1, width: 1, rings: 3, unit: "um" };
  const view: RadialProfile = { schema: "loci.radial-profile/v1", result_id: graph.id, revision_hash: graph.revision_hash,
    graph_sha256: graphHash, source_id: source.id, source_sha256: source.sha256, series: 0,
    region, geometry, spacing_yx: [1,.5], settings, edges: [0,1,2,3], signal_unit: "source-intensity",
    time_unit: "s", reviewed: true, review_sha256: "f".repeat(64), profile_sha256: "4".repeat(64),
    frames: frames.map((f,i) => ({
      frame: i+1, elapsed_s: f.time_s, result_id: i === 1 ? null : f.frame_id,
      t: i === 1 ? null : originals[i].selection.t, revision_hash: i === 1 ? null : originals[i].revision_hash,
      ...(i === 1 ? { status: "missing", label: null, rings: null, missing_reason: "Not acquired" } :
        i === 2 ? { status: "unlinked", label: null, rings: null } :
        { status: "observed", label: 1, label_sha256: originals[i].arrays.labels.sha256,
          mask_channel: 0, centre_yx: [1.5, .5], mask_touches_edge: true, gap_before: i ? 2 : null,
          uncertain_link: i ? true : null, association: i ? "manual" : null,
          rings: [{ count: 4, mean: i ? -3 : 0, clipped: true },
            { count: 0, mean: null, clipped: true }, { count: 6, mean: 5, clipped: true }] }),
    })) };
  const execute = vi.fn().mockResolvedValueOnce(view).mockResolvedValueOnce(null)
    .mockResolvedValueOnce({ profile_sha256: view.profile_sha256, rows: 12 });
  const props = { record, snapshot, points, api: { execute } as unknown as ResearchDesktopApi,
    busy: false, onBusy: vi.fn(), onOpenFrame: vi.fn() };
  return { props, graph, originals, view, settings, execute };
}

it("matches individual pixel centres on clipped, transposed and non-square grids", () => {
  const { view } = fixture();
  for (const [height, width, cy, cx] of [[9, 4, 2.5, 0], [4, 9, 3, 8], [5, 5, 2, 2], [1, 17, 0, 0.25]]) {
    const row = view.frames[0];
    view.region = { ...view.region, width, height };
    row.centre_yx = [cy, cx];
    const expected = [new Set<number>(), new Set<number>(), new Set<number>()];
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const d = Math.sqrt((y - cy) ** 2 + ((x - cx) * .5) ** 2);
      expected[Math.floor(d)]?.add(y * width + x);
    }
    row.rings!.forEach((ring, i) => { ring.count = expected[i].size; });
    for (const compare of [1, 2]) {
      const guide = radialFootprint(view, row, compare)!;
      for (const [runs, index] of [[guide.centre, 0], [guide.ring, compare]] as const) {
        const actual = new Set<number>();
        for (const [x, y, w, h] of runs) for (let i = 0; i < h; i++) for (let j = 0; j < w; j++)
          actual.add((y + i) * width + x + j);
        expect(actual).toEqual(expected[index]);
      }
    }
    row.rings![0].count++;
    expect(radialFootprint(view, row, 1)).toBeNull();
    expect(radialFootprint(view, view.frames[1], 1)).toBeNull();
  }
});

it("follows only the painted observation and clears the guide when measurements change", async () => {
  const { props, view, originals } = fixture();
  const onFootprint = vi.fn();
  const first = originals[0];
  // Fractional centroid near the crop edge. Anisotropic reporter pixels.
  const counts = [0, 0, 0];
  for (let y = 0; y < 8; y++) for (let x = 0; x < 10; x++) {
    const band = Math.floor(Math.hypot(y - 1.5, (x - .5) / 2));
    if (band < 3) counts[band]++;
  }
  view.frames[0].rings = counts.map(count => ({ count, mean: 1, clipped: true }));
  const selected = { id: first.id, label: 1, revision: first.revision_hash, painted: true };
  const panel = (changes = {}) => <RadialProfilePanel {...props} viewer={{ onFootprint, selected: { ...selected, ...changes } }} />;
  const { rerender } = render(panel({ painted: false }));
  measure();
  await screen.findByRole("table", { name: "Raw means by elapsed time" });
  expect(onFootprint).not.toHaveBeenCalled();
  rerender(panel());
  await waitFor(() => expect(onFootprint).toHaveBeenLastCalledWith(expect.objectContaining({ resultId: first.id })));
  expect(screen.getByText(/Signal from Ch 2/)).toHaveTextContent("Frame 1 on Ch 1");
  const firstButton = screen.getByRole("button", { name: /^Inspect frame 1,/ });
  fireEvent.click(firstButton);
  expect(firstButton).toHaveAttribute("aria-current", "true");
  expect(screen.getByRole("table", { name: "All rings for frame 1" })).toBeVisible();
  for (const change of [{ revision: "other" }, { label: 2 }, { id: "other" }, { painted: false }]) {
    rerender(panel(change));
    expect(onFootprint).toHaveBeenLastCalledWith(null);
    expect(firstButton).not.toHaveAttribute("aria-current");
    expect(screen.queryByRole("table", { name: /All rings/ })).toBeNull();
    rerender(panel());
  }
  rerender(panel({ id: originals[3].id, revision: originals[3].revision_hash }));
  expect(screen.getByRole("table", { name: "All rings for frame 4" })).toHaveTextContent("Frame 4, object 1 at 25 s");
  expect(firstButton).not.toHaveAttribute("aria-current");
  fireEvent.change(screen.getByLabelText("Rings"), { target: { value: "4" } });
  expect(onFootprint).toHaveBeenLastCalledWith(null);
});

function measure() {
  fireEvent.click(screen.getByText("Radial intensity over time"));
  fireEvent.change(screen.getByLabelText("Raw signal"), { target: { value: "1" } });
  fireEvent.change(screen.getByLabelText("Rings"), { target: { value: "3" } });
  fireEvent.click(screen.getByText("Measure rings"));
}

it("keeps true elapsed times, missing and unlinked frames, empty, zero and clipped readings distinct", async () => {
  const { props, view, settings, execute } = fixture();
  render(<RadialProfilePanel {...props} />);
  measure();
  const table = await screen.findByRole("table", { name: "Raw means by elapsed time" }) as HTMLTableElement;
  const request = { result_id: view.result_id, revision_hash: view.revision_hash, radial_profile: settings };
  expect(execute).toHaveBeenCalledWith("tracking_result", request);
  expect(table.rows[1].cells[2].querySelector("data")).toHaveAttribute("value", "0");
  expect(table.rows[1].cells[2]).toHaveTextContent("4 px, clipped");
  expect(table.rows[2]).toHaveTextContent("Not acquired");
  expect(table.rows[2]).toHaveTextContent("2.125");
  expect(table.rows[2].querySelector("button")).toBeNull();
  expect(table.rows[3]).toHaveTextContent("No observation on this track");
  expect(table.rows[4]).toHaveTextContent("Uncertain link");
  expect(table.rows[4]).toHaveTextContent("-3");
  fireEvent.change(screen.getByLabelText(/Compare centre/), { target: { value: "1" } });
  expect(table.rows[1].cells[3]).toHaveTextContent("Empty");
  fireEvent.click(screen.getByRole("button", { name: "Inspect frame 4, T 11" }));
  expect(props.onOpenFrame).toHaveBeenCalledWith(view.frames[3].result_id);
  const detail = screen.getByRole("table", { name: "All rings for frame 4" });
  expect(detail).toHaveTextContent("6 px");
  expect(table.rows).toHaveLength(view.frames.length + 1);
  expect(screen.getByRole("region", { name: "Radial measurement rows" })).not.toContainElement(detail);
  fireEvent.click(screen.getByText("Export profile"));
  await waitFor(() => expect(screen.getByText("Export profile")).toBeEnabled());
  expect(screen.queryByText(/^Exported/)).toBeNull();
  expect(execute).toHaveBeenLastCalledWith("radial_profile_export", { ...request, profile_sha256: view.profile_sha256 });
  fireEvent.click(screen.getByText("Export profile"));
  expect(await screen.findByText(/^Exported 12 rows/)).toBeVisible();
  const width = screen.getByLabelText("Ring width (µm)");
  fireEvent.focus(width);
  fireEvent.change(width, { target: { value: "1e-" } });
  expect(width).toHaveValue("1e-");
  expect(screen.getByText("Measure rings")).toBeDisabled();
  expect(screen.queryByText("Export profile")).toBeNull();
  fireEvent.keyDown(width, { key: "Escape" });
  expect(width).toHaveValue("1");
});

it("supports uncalibrated original grids in pixels only and refuses scaled pixel grids", () => {
  const { props, graph } = fixture("pixel");
  const geometry = graph.geometry!;
  const ineligible = radialScope(props.record, props.points, props.snapshot);
  expect(ineligible).toMatch(/original pixel grid/);
  geometry.affine![0][0] = 1;
  render(<RadialProfilePanel {...props} />);
  fireEvent.click(screen.getByText("Radial intensity over time"));
  expect(screen.getByLabelText("Ring width (px)")).toBeVisible();
  expect(screen.getByText(/Pixel distances only/)).toBeVisible();
  expect(screen.queryByLabelText("Ring width (µm)")).toBeNull();
});

it("drops pending profiles on a new review and hides measurement for missing geometry and RGB tracks", async () => {
  const { props, execute, graph, view } = fixture();
  let finish!: (value: unknown) => void;
  execute.mockReset().mockReturnValue(new Promise(resolve => { finish = resolve; }));
  const ui = render(<RadialProfilePanel {...props} />);
  measure();
  expect(screen.getByText("Measure rings")).toBeDisabled();
  const snapshot = { ...props.snapshot, results: [...props.snapshot.results.slice(0,-1), { ...graph, review: null }] };
  ui.rerender(<RadialProfilePanel {...props} snapshot={snapshot} />);
  finish(view);
  await waitFor(() => expect(props.onBusy).toHaveBeenLastCalledWith(false));
  expect(screen.queryByText("Export profile")).toBeNull();
  const source = snapshot.sources[0];
  ui.rerender(<RadialProfilePanel {...props} snapshot={{ ...snapshot, sources: [
    { ...source, metadata: { ...source.metadata, sample_semantics: "RGB" } }] }} />);
  expect(screen.queryByText("Measure rings")).toBeNull();
  ui.rerender(<RadialProfilePanel {...props} record={{ ...props.record, result: { ...graph, geometry: { unit: "pixel" } } }} />);
  expect(screen.getByText(/saved X and Y grid/)).toBeVisible();
});

it("rejects mismatched graph, frame identity, calibration, status, coverage, numbers and review", () => {
  const { props, view, settings } = fixture();
  const scope = radialScope(props.record, props.points, props.snapshot);
  if (typeof scope === "string") throw new Error(scope);
  expect(checkedProfile(view, scope, settings)).toBe(view);
  const corruptions: ((candidate: RadialProfile) => void)[] = [
    v => v.source_sha256 = "0".repeat(64), v => v.graph_sha256 = "0".repeat(64), v => v.series++,
    v => v.settings.channel = 0, v => v.region.c = 0, v => v.geometry!.unit = "mm", v => v.spacing_yx.reverse(),
    v => v.frames[0].centre_yx!.reverse(), v => v.frames[0].elapsed_s++, v => v.frames[0].t = 4,
    v => v.frames[0].label_sha256 = "c".repeat(64), v => v.frames[1].rings = [],
    v => v.frames[0].rings![1].mean = 0, v => v.frames[0].rings![0].mean = NaN,
    v => v.frames[0].rings![0].count = 99, v => v.frames[0].rings![0].clipped = false,
    v => v.frames[0].label = 3, v => v.reviewed = false, v => v.frames.pop(),
  ];
  for (const corrupt of corruptions) {
    const candidate = structuredClone(view);
    corrupt(candidate);
    expect(() => checkedProfile(candidate, scope, settings)).toThrow("profile differs");
  }
});

const publicFixture = process.env.LOCI_RADIAL_QA;
it.skipIf(!publicFixture)("opens the public yeast track, exposes every frame and returns to each exact mask", async () => {
  const read = (name: string) => JSON.parse(readFileSync(join(publicFixture!, name), "utf8"));
  const { record, results, sources, track, pages } = read("panel.json");
  const view = read("profile.json") as RadialProfile;
  const { expected } = read("radial.json");
  const execute = vi.fn(async (_op: string, request: Record<string, unknown>) => {
    if (request.radial_profile) return view;
    return request.table ? pages.find((p: { offset: number }) => p.offset === request.offset) : record;
  });
  const show = vi.fn(async () => true);
  render(<ResearchTemporalPanel api={{ execute } as unknown as ResearchDesktopApi}
    snapshot={{ ...fixture().props.snapshot, results, sources }} activeResult={record.result}
    trackViewer={{ sourceId: record.result.source_id, selected: null, locked: false, begin: () => () => true,
      show, open: vi.fn() }}
    onBusyChange={vi.fn()} busy={false} onOpenResult={vi.fn()} onPublished={vi.fn()} report={async work => work()} />);
  for (const page of pages.slice(1)) {
    fireEvent.click(await screen.findByText("Next measurements"));
    await screen.findByText(`Track ${page.offset + 1}`);
  }
  fireEvent.click(await screen.findByText(`Track ${track}`));
  fireEvent.click(screen.getByText("Radial intensity over time"));
  fireEvent.change(screen.getByLabelText("Ring width (µm)"), { target: { value: ".75" } });
  fireEvent.click(screen.getByText("Measure rings"));
  const table = await screen.findByRole("table", { name: "Raw means by elapsed time" });
  expect(table).toHaveTextContent("Mask withheld for QA");
  expect(screen.queryByText("Export profile")).toBeNull();
  show.mockClear();
  let observed = 0;
  for (const [index, row] of view.frames.entries()) {
    if (!row.rings) continue;
    fireEvent.click(within(table).getByRole("button", { name: `Inspect frame ${row.frame}, T ${row.t! + 1}` }));
    await waitFor(() => expect(show).toHaveBeenLastCalledWith(expect.objectContaining({
      label: row.label, result: expect.objectContaining({ id: row.result_id, revision_hash: row.revision_hash }),
    }), expect.any(Function)));
    expect(screen.getByRole("slider", { name: "Track observation" })).toHaveValue(String(++observed));
    const details = screen.getByRole("table", { name: `All rings for frame ${row.frame}` });
    expect([...details.querySelectorAll("td data")].map(n => Number(n.getAttribute("value"))))
      .toEqual(expected[index].map((ring: Ring) => ring.mean));
  }
  expect(show).toHaveBeenCalledTimes(8);
});
