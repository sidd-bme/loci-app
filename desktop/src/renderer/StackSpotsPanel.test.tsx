// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ResearchDesktopApi, ResearchResult, ResearchSource } from "../shared/research-contracts";
import { SPOTIFLOW_3D } from "../shared/spotiflow3d";
import type { StackActions } from "./Spotiflow3DControls";
import { resolveSpotPair } from "./spot-comparison";
import { StackSpotsPanel } from "./StackSpotsPanel";
import { countAbove, loadStack, stackHit, stackPlane, surveyStack, STACK_BYTES, STACK_RESULT, type StackPoint,
  type StackPointOverlay, type StackSettings } from "./stack-spots";

const dimensions = { x: 300, y: 150, z: 16, t: 2, c: 2, s: 1 };
const source: ResearchSource = {
  id: "a".repeat(32), sha256: "b".repeat(64), name: "spots.ome.tif", source_kind: "native",
  metadata: {
    axes: "TCZYX", format: "OME-TIFF", selected_series: 0, dimensions,
    levels: [{ index: 0, dimensions, calibration: { axes: "ZYX", spacing: [.24, .08, .08], unit: "µm" } }],
    channel_names: ["A", "B"], channel_dtypes: ["uint16", "uint16"], sample_semantics: "none",
  },
};
const view = { level: 0, t: 1, c: 0, z: 2, x: 60, y: 30, width: 160, height: 100 };
const selection = { ...view, z: 0, z_stop: dimensions.z };
const input: StackSettings = {
  source_id: source.id, selection, output: "centers", sigma: .12, raw_threshold: 0, minimum_distance: 0,
  aperture_radius: .12, exclude_border: false, working_bytes: STACK_BYTES,
};
const makePoints = (n: number): StackPoint[] => Array.from({ length: n }, (_, i) => ({
  label: i + 1, x_px: 60 + Math.floor(i / 2) % 150, y_px: 37 + Math.floor(i / 300), z_index: i % 2 ? 12 : 2, raw: 100 + i,
  world_xyz: [4.8, 2.96, .48], response: n - i,
}));
const points = makePoints(24);
const preview = {
  preview: true, adopted: false, source_id: source.id, source_sha256: source.sha256, selection,
  response_floor: 0, preview_sha256: "d".repeat(64), peaks: points, total_peaks: points.length,
};
const result: ResearchResult = {
  source_id: source.id, source_sha256: source.sha256, selection, id: "e".repeat(32), revision_hash: "c".repeat(64),
  kind: STACK_RESULT, object_count: 2, created_at: "2026-12-24T00:00:00Z",
};
const plane = { source_id: source.id, source_sha256: source.sha256, series: 0, t: 1, c: 0, z: 2, width: 300, height: 150 };
const exec = (f: ReturnType<typeof vi.fn>) => ({ execute: f } as unknown as ResearchDesktopApi);

function setup() {
  const execute = vi.fn().mockResolvedValueOnce(preview);
  const props = { api: exec(execute), source, selection: view, depth: dimensions.z, plane, results: [], locked: false,
    onBusy: vi.fn(), onOverlay: vi.fn<(x: StackPointOverlay | null) => void>(), onLocate: vi.fn(), onSaved: vi.fn(), onResult: vi.fn() };
  const mounted = render(<StackSpotsPanel {...props} />);
  fireEvent.change(screen.getByLabelText("Spot sigma (µm)"), { target: { value: ".12" } });
  fireEvent.click(screen.getByRole("button", { name: "Preview spots" }));
  return { ...mounted, props, execute, overlay: () => props.onOverlay.mock.lastCall?.[0] };
}

afterEach(cleanup);

describe("native stack review", () => {
  it("keeps crop coordinates absolute and links to another Z without repeating detection", async () => {
    const { props, rerender, overlay, execute } = setup();
    const button = await screen.findByRole("button", { name: "Show spot 2 on Z 13" });
    expect(execute).toHaveBeenCalledWith("puncta_preview", input);
    expect(overlay()?.rows.map(p => p.point_id)).toEqual([1, 3, 5, 7, 9, 11, 13, 15, 17, 19, 21, 23]);
    expect(stackHit(overlay()!.rows, { x: 60.5, y: 37.5 }, 20)).toBe(1);
    expect(stackHit(overlay()!.rows, { x: 60, y: 37 }, 20)).toBeNull();
    fireEvent.click(button);
    expect(props.onLocate).toHaveBeenCalledWith(points[1]);
    rerender(<StackSpotsPanel {...props} plane={{ ...plane, z: 12 }} selection={{ ...view, z: 12 }} />);
    expect(overlay()?.rows[0]).toEqual({ x: 60, y: 37, point_id: 2 });
    expect(overlay()?.selected).toBe(2);
    act(() => overlay()!.onPick(24));
    expect(screen.getByRole("button", { name: "Show spot 24 on Z 13" })).toHaveAttribute("aria-pressed", "true");
    expect(execute).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Change settings" }));
    expect(overlay()).toBeNull();
  });

  it("moves across pages with the keyboard and waits for the next plane before moving again", async () => {
    const { props, rerender, execute } = setup();
    const sixth = await screen.findByRole("button", { name: "Show spot 6 on Z 13" });
    fireEvent.keyDown(sixth, { key: "ArrowDown" });
    const seventh = screen.getByRole("button", { name: "Show spot 7 on Z 3" });
    expect(seventh).toHaveFocus();
    expect(props.onLocate).toHaveBeenLastCalledWith(points[6]);
    rerender(<StackSpotsPanel {...props} locked />);
    fireEvent.keyDown(seventh, { key: "ArrowUp" });
    fireEvent.click(seventh);
    expect(props.onLocate).toHaveBeenCalledTimes(1);
    rerender(<StackSpotsPanel {...props} />);
    fireEvent.keyDown(seventh, { key: "ArrowUp" });
    expect(screen.getByRole("button", { name: "Show spot 6 on Z 13" })).toHaveFocus();
    expect(props.onLocate).toHaveBeenLastCalledWith(points[5]);
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it("flags a spot scale too small for the Z spacing before queuing a scan", async () => {
    const { execute } = setup();
    fireEvent.click(await screen.findByRole("button", { name: "Change settings" }));
    fireEvent.change(screen.getByLabelText("Spot sigma (µm)"), { target: { value: ".11" } });
    expect(screen.getByRole("status")).toHaveTextContent("at least 0.12 µm");
    expect(screen.getByRole("button", { name: "Preview spots" })).toBeDisabled();
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it("reads the original column on demand and rejects a mismatched intensity", async () => {
    const { execute, props } = setup();
    fireEvent.click(await screen.findByRole("button", { name: "Show spot 1 on Z 3" }));
    expect(execute).toHaveBeenCalledTimes(1);
    const column = { source_id: source.id, source_sha256: source.sha256, series: 0,
      selection: { ...selection, x: 60, y: 37, width: 1, height: 1 } };
    const values = Array(16).fill(35);
    values[2] = 100; values[12] = 101;
    execute.mockResolvedValueOnce({ ...column, values });
    fireEvent.click(screen.getByText("2 peaks at this XY"));
    fireEvent.change(await screen.findByLabelText("Inspect raw intensity by Z"), { target: { value: "12" } });
    expect(execute).toHaveBeenLastCalledWith("viewer_stack_profile", column, { viewer_lane: "spot-profile" });
    expect(props.onLocate).toHaveBeenLastCalledWith(points[0], 11);
    fireEvent.click(screen.getByRole("button", { name: "Show spot 2 on Z 13" }));
    execute.mockResolvedValueOnce({ ...column, values: Array(16).fill(100) });
    fireEvent.click(screen.getByText("2 peaks at this XY"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not verify");
    expect(screen.queryByLabelText("Inspect raw intensity by Z")).toBeNull();
  });

  it("binds the selected cutoff and assumption to the exact preview, then opens its revision", async () => {
    const { props, execute, overlay } = setup();
    const cutoff = await screen.findByLabelText("Response above");
    expect(screen.getByRole("button", { name: "Save 24 spots" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Adjust response cutoff"), { target: { value: "24" } });
    expect(cutoff).toHaveValue(24);
    expect(screen.getByRole("heading", { name: "0 spots" })).toBeVisible();
    expect(overlay()).toBeNull();
    fireEvent.change(cutoff, { target: { value: "22" } });
    fireEvent.change(screen.getByLabelText("Control or assumption"), { target: { value: "Unstained control" } });
    execute.mockResolvedValueOnce({ adopted: true, result });
    fireEvent.click(screen.getByRole("button", { name: "Save 2 spots" }));
    await waitFor(() => expect(props.onSaved).toHaveBeenCalledWith(result));
    expect(execute).toHaveBeenLastCalledWith("puncta_run", { ...input, response_threshold: 22,
      expected_preview_sha256: preview.preview_sha256, control: "Unstained control" });
    fireEvent.click(await screen.findByRole("button", { name: "Review and export" }));
    expect(props.onResult).toHaveBeenCalledWith(result);
  });

  it("honors strict thresholds and refuses stale or off-crop responses", async () => {
    expect(countAbove([{ ...points[0], response: 10 }, { ...points[1], response: 10 }], 10)).toBe(0);
    expect(stackPlane(source, view, "plane")).toEqual(plane);
    expect(typeof stackPlane(source, view, "max")).toBe("string");
    for (const changed of [
      { source_sha256: "f".repeat(64) }, { selection: { ...selection, c: 1 } }, { total_peaks: 2 },
      { peaks: points.map(p => ({ ...p, z_index: 16 })) }, { peaks: points.map(p => ({ ...p, y_px: 29 })) },
    ]) await expect(surveyStack(exec(vi.fn().mockResolvedValue({ ...preview, ...changed })), source, input)).rejects.toThrow();
  });

  it("loads more than one page while requiring the same revision throughout", async () => {
    const expected = { ...result, object_count: 1200 };
    const many = makePoints(1200);
    const page = { result: expected, total_rows: many.length, measurements: many.slice(0, 1000),
      provenance: { puncta: { ...input, response_threshold: 0, control: "Control" } } };
    const last = { ...page, measurements: many.slice(1000) };
    const read = vi.fn().mockResolvedValueOnce(page).mockResolvedValueOnce(last);
    expect((await loadStack(exec(read), expected)).points).toEqual(many);
    read.mockResolvedValueOnce(page).mockResolvedValueOnce({ ...last, result: { ...expected, revision_hash: "a".repeat(64) } });
    await expect(loadStack(exec(read), expected)).rejects.toThrow(/changed/);
  });
});

const alt = { ...result, id: "8".repeat(32), revision_hash: "9".repeat(64) };
const sha = "6".repeat(64);
const pinned = {
  a: { result_id: result.id, revision_hash: result.revision_hash },
  b: { result_id: alt.id, revision_hash: alt.revision_hash }, radius: .24, unit: "um",
};
function pairReceipt() {
  const settings = { ...input, response_threshold: 10 };
  return {
    schema: "loci.stack-spot-comparison/v1", comparison_sha256: sha, image_sha256: sha, series: 0,
    source_id: source.id, source_sha256: source.sha256, selection, spacing_zyx: [.24,.08,.08],
    integer_max: 65535, radius: .24, unit: "um",
    a: { ...pinned.a, points: points.slice(0, 2), settings, review: "reviewed", review_sha256: sha },
    b: { ...pinned.b, points: [points[0], { ...points[1], z_index: 11, raw: 65535 }], settings: { ...settings, sigma: .18 },
      review: "reviewed", review_sha256: sha },
    rows: [{ state: "same", a: 1, b: 1, distance: 0, candidates: 1 },
      { state: "near", a: 2, b: 2, distance: .24, candidates: 1 }],
  };
}

async function openComparison(data = pairReceipt()) {
  const execute = vi.fn().mockResolvedValueOnce({ result, total_rows: 2, measurements: points.slice(0, 2),
    provenance: { puncta: { ...input, response_threshold: 10, control: "QA" } } }).mockResolvedValueOnce(data);
  const props = { api: exec(execute), source, selection: view, depth: dimensions.z, plane, locked: false,
    results: [{ ...result, review: { disposition: "reviewed" } }, { ...alt, review: { disposition: data.b.review } },
      { ...alt, id: "7".repeat(32), selection: { ...selection, z_stop: 15 } }], openSaved: result,
    onBusy: vi.fn(), onLocate: vi.fn(), onOverlay: vi.fn(), onSaved: vi.fn(), onResult: vi.fn() };
  const host = render(<StackSpotsPanel {...props}/>);
  fireEvent.click(await screen.findByRole("button", { name: "Compare detections…" }));
  expect(screen.getAllByRole("option")).toHaveLength(1);
  fireEvent.change(screen.getByLabelText("Radius (µm)"), { target: { value: "0.24" } });
  fireEvent.click(screen.getByRole("button", { name: "Compare" }));
  await waitFor(() => expect(execute).toHaveBeenCalledWith("stack_spots_compare", pinned));
  return { props, execute, host };
}

describe("3D spot comparisons", () => {
  it("navigates each saved peak on its original Z plane, filters and exports the bound pair", async () => {
    const { props, execute } = await openComparison();
    expect(await screen.findByText("Nearby", { selector: "th" })).toBeVisible();
    const show = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
    show("Show A spot 2 on Z 13");
    expect(props.onLocate).toHaveBeenLastCalledWith(points[1]);
    show("Show B spot 2 on Z 12");
    expect(props.onLocate).toHaveBeenLastCalledWith(pairReceipt().b.points[1]);
    expect(screen.getByText(/maximum for the stored/)).toBeVisible();
    fireEvent.change(screen.getByLabelText("Filter spot comparison"), { target: { value: "same" } });
    expect(screen.queryByText(/maximum for the stored/)).toBeNull();
    expect(screen.getByRole("button", { name: "Show A spot 1 on Z 3" })).toBeVisible();
    const overlay = props.onOverlay.mock.lastCall![0] as StackPointOverlay;
    expect(overlay.rows).toEqual([{ x: 60, y: 37, point_id: 1 }]);
    act(() => overlay.onPick(1));
    expect(props.onLocate).toHaveBeenLastCalledWith(points[0]);
    execute.mockResolvedValueOnce({ comparison_sha256: sha, rows: 2 });
    show("Export comparison…");
    expect(await screen.findByText("Spot comparison exported.")).toBeVisible();
    expect(execute).toHaveBeenLastCalledWith("stack_spots_export", { ...pinned, comparison_sha256: sha });
    fireEvent.change(screen.getByLabelText("Radius (µm)"), { target: { value: "" } });
    expect(screen.getByRole("button", { name: "Compare" })).toBeDisabled();
    expect(props.onOverlay).toHaveBeenLastCalledWith(null);
    expect(screen.queryByRole("button", { name: "Export comparison…" })).toBeNull();
    show("Back to spots");
    expect(screen.getByRole("button", { name: "Show spot 1 on Z 3" })).toBeVisible();
    show("New detection");
    expect(screen.getByLabelText("Spot sigma (µm)")).toHaveValue(.12);
  });
  it("follows arrow keys between both viewpoints and rows while retaining keyboard focus", async () => {
    const { props, host } = await openComparison();
    fireEvent.change(await screen.findByLabelText("Filter spot comparison"), { target: { value: "all" } });
    const point = (label: string) => screen.getByRole("button", { name: "Show " + label });
    fireEvent.keyDown(point("A spot 2 on Z 13"), { key: "ArrowRight" });
    expect(point("B spot 2 on Z 12")).toHaveFocus();
    expect(props.onLocate).toHaveBeenLastCalledWith(pairReceipt().b.points[1]);
    host.rerender(<StackSpotsPanel {...props} locked />);
    fireEvent.keyDown(point("B spot 2 on Z 12"), { key: "ArrowUp" });
    expect(props.onLocate).toHaveBeenCalledTimes(1);
    host.rerender(<StackSpotsPanel {...props} />);
    fireEvent.keyDown(point("B spot 2 on Z 12"), { key: "ArrowUp" });
    expect(point("B spot 1 on Z 3")).toHaveFocus();
    expect(props.onLocate).toHaveBeenLastCalledWith(points[0]);
  });
  it("restores settings only for the same pair, source, field and ordered revisions", () => {
    const draft = { a: pinned.a, b: pinned.b, radius: ".240" };
    expect(resolveSpotPair(draft, [alt, result])).toEqual({ a: result, b: alt });
    for (const mismatch of [{ revision_hash: sha }, { source_id: sha }, { source_sha256: sha },
      { selection: { ...selection, z_stop: 15 } }, { id: result.id }]) {
      expect(resolveSpotPair(draft, [result, { ...alt, ...mismatch }])).toBeNull();
    }
  });
  it("withdraws a comparison and its export on a new review event, even for the same revision", async () => {
    const { props, host } = await openComparison();
    expect(await screen.findByRole("button", { name: "Export comparison…" })).toBeVisible();
    const changed = { ...alt, review: { disposition: "excluded", event_id: "c".repeat(32) } };
    host.rerender(<StackSpotsPanel {...props} results={[result,changed]}/>);
    expect(screen.queryByRole("button", { name: "Export comparison…" })).toBeNull();
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.getByText(/review changed/i)).toBeVisible();
    expect(props.onOverlay).toHaveBeenLastCalledWith(null);
  });
  it("preserves a separately recorded edge distance when reusing a saved detection", async () => {
    const method = { ...input, response_threshold: 10, control: "QA", exclude_border: true, aperture_radius: .36 };
    const execute = vi.fn().mockResolvedValueOnce({ result, total_rows: 2, measurements: points.slice(0, 2),
      provenance: { puncta: method } }).mockResolvedValueOnce(preview);
    render(<StackSpotsPanel {...{ api: exec(execute), source, selection: view, depth: dimensions.z, plane, locked: false,
      results: [result], openSaved: result, onBusy: vi.fn(), onLocate: vi.fn(), onOverlay: vi.fn(),
      onSaved: vi.fn(), onResult: vi.fn() }}/>);
    fireEvent.click(await screen.findByRole("button", { name: "New detection" }));
    fireEvent.click(screen.getByText("Intensity, spacing and edges"));
    expect(screen.getByLabelText("Edge margin (µm)")).toHaveValue(.36);
    fireEvent.change(screen.getByLabelText("Spot sigma (µm)"), { target: { value: .18 } });
    fireEvent.click(screen.getByRole("button", { name: "Preview spots" }));
    await screen.findByText("Change settings");
    expect(execute).toHaveBeenLastCalledWith("puncta_preview", { ...input, sigma: .18, exclude_border: true, aperture_radius: .36 });
  });
  it("does not silently authorize a pending or excluded detection", async () => {
    const data = pairReceipt();
    data.b.review = "excluded";
    const { props } = await openComparison(data);
    fireEvent.click(await screen.findByRole("button", { name: "Review B" }));
    expect(props.onResult).toHaveBeenCalledWith({ ...alt, review: { disposition: "excluded" } },
      { a: pinned.a, b: pinned.b, radius: "0.24" });
    expect(screen.getByText(/B excluded/)).toBeVisible();
    expect(screen.queryByRole("button", { name: "Export comparison…" })).toBeNull();
  });
  it.each(["reused rank", "source", "distance", "series", "deleted row", "calibration", "review state"])("rejects a stale or invalid %s", async reason => {
    const data = pairReceipt();
    if (reason === "reused rank") data.rows[1].a = 1;
    if (reason === "review state") data.a.review = "pending";
    if (reason === "source") data.source_sha256 = "0".repeat(64);
    if (reason === "distance") data.rows[1].distance = .241;
    if (reason === "series") data.series = 1;
    if (reason === "deleted row") data.rows.pop();
    if (reason === "calibration") data.spacing_zyx[2] = NaN;
    const { props } = await openComparison(data);
    expect(await screen.findByRole("alert")).toHaveTextContent("does not match");
    expect(props.onOverlay).toHaveBeenLastCalledWith(null);
    expect(screen.queryByRole("table")).toBeNull();
  });
});

const countsPins = { spots: pinned.a, labels: pinned.b };
const savedDetection: ResearchResult = { ...result, schema: "loci.research-result/v1",
  review: { disposition: "reviewed" }, arrays: { image: { sha256: sha } } };
const savedObjects: ResearchResult = { ...alt, schema: "loci.research-result/v1", kind: "external-labels", selection: view,
  method_label: "Imported labels", review: { disposition: "reviewed" },
  arrays: { labels: { sha256: sha, shape: [100,160], dtype: "uint32" } } };

function countReceipt() {
  return { schema: "loci.stack-spot-counts/v1", mode: "footprint", counts_sha256: sha,
    source_id: source.id, source_sha256: source.sha256, image_sha256: sha, series: 0, selection, spots: pairReceipt().a,
    labels: { ...pinned.b, review: "reviewed", review_sha256: sha as string | null, selection: view,
      label_sha256: sha, artifact_sha256: sha },
    objects: [{ label: 7, count: 2 }, { label: 55, count: 0 }], assignments: [7,7], outside: 0 };
}
const countsButton = (name: string) => screen.getByRole("button", { name });
function countSetup(receipt = countReceipt(), labels = savedObjects, resume?: "import" | "review") {
  const saved = { ...savedDetection, selection: receipt.selection };
  const execute = vi.fn(async (operation: string, request: Record<string, unknown>): Promise<unknown> => {
    if (operation === "result") return { result: saved, total_rows: 2, measurements: points.slice(0,2),
      provenance: { puncta: { ...input, response_threshold: 10, control: "QA" } } };
    if (operation === "stack_spots_count") return receipt;
    if (operation === "stack_spots_outline") return { ...request, source_id: source.id, source_sha256: source.sha256,
      pixels: 1, z_index: view.z, anchor_xy: [60,37], edges: [[60,37,61,37],[61,37,61,38],[60,38,61,38],[60,37,60,38]] };
    if (operation === "stack_spots_counts_export") return { counts_sha256: sha, peaks: 2, objects: 2 };
    throw new Error(operation);
  });
  const props = { api: exec(execute), source, selection: view, depth: dimensions.z, plane, locked: false,
    results: [saved, labels, { ...savedObjects, id: "7".repeat(32), selection: { ...view, c: 1 } }],
    openSaved: saved, openPair: resume ? { ...countsPins, awaitChoice: resume === "import" } : undefined,
    onBusy: vi.fn(), onLocate: vi.fn(), onOverlay: vi.fn<(x: StackPointOverlay | null) => void>(),
    onSaved: vi.fn(), onResult: vi.fn(), onLabels: vi.fn(), onRemember: vi.fn() };
  const host = render(<StackSpotsPanel {...props} />);
  return { props, host, execute };
}
async function countNow() {
  fireEvent.click(await screen.findByRole("button", { name: "Count by object…" }));
  expect(screen.getAllByRole("option")).toHaveLength(1);
  fireEvent.click(countsButton("Count by footprint"));
}

describe("Spot counts on a saved grid", () => {
  it("traces sparse IDs, same-XY peaks at different depths and zero-spot objects", async () => {
    const { props, execute } = countSetup();
    await countNow();
    fireEvent.click(await screen.findByRole("button", { name: "Object 7, 2 spots" }));
    expect(execute).toHaveBeenCalledWith("stack_spots_count", { ...countsPins, mode: "footprint" });
    await waitFor(() => expect(props.onOverlay.mock.lastCall?.[0]?.outline?.label).toBe(7));
    expect(props.onOverlay.mock.lastCall?.[0]?.rows).toHaveLength(1);
    expect(props.onLocate).toHaveBeenCalledWith(points[0]);
    fireEvent.keyDown(countsButton("Show spot 1 on Z 3"), { key: "ArrowDown" });
    expect(props.onLocate).toHaveBeenLastCalledWith(points[1]);
    expect(countsButton("Show spot 2 on Z 13")).toHaveFocus();
    fireEvent.click(screen.getByLabelText("XY outline from Z 3"));
    expect(props.onOverlay.mock.lastCall?.[0]?.outline).toBeUndefined();
    fireEvent.keyDown(countsButton("Show spot 2 on Z 13"), { key: "Escape" });
    expect(countsButton("Object 7, 2 spots")).toHaveFocus();
    fireEvent.change(screen.getByLabelText("Show objects"), { target: { value: "empty" } });
    fireEvent.click(countsButton("Object 55, 0 spots"));
    await waitFor(() => expect(props.onLocate).toHaveBeenLastCalledWith({ x_px: 60, y_px: 37, z_index: 2 }));
    expect(props.onOverlay.mock.lastCall?.[0]?.rows).toHaveLength(0);
    expect(props.onOverlay.mock.lastCall?.[0]?.outline?.label).toBe(55);
    fireEvent.click(countsButton("All counts"));
    fireEvent.change(screen.getByLabelText("Find object ID"), { target: { value: "7" } });
    expect(countsButton("Object 7, 2 spots")).toBeVisible();
    fireEvent.click(countsButton("Export counts…"));
    expect(await screen.findByText("Spot counts exported.")).toBeVisible();
    expect(execute).toHaveBeenCalledWith("stack_spots_counts_export", { ...countsPins, mode: "footprint", counts_sha256: sha });
  });
  it("waits for the first count after adding labels and keeps unassigned peaks separate", async () => {
    const receipt = countReceipt();
    receipt.labels.review = "pending"; receipt.labels.review_sha256 = null;
    receipt.assignments[0] = 0; receipt.objects[0].count = 1; receipt.outside = 1;
    const labels = { ...savedObjects, review: null };
    const { props, execute } = countSetup(receipt, labels, "import");
    const count = await screen.findByRole("button", { name: "Count by footprint" });
    expect(execute).toHaveBeenCalledTimes(1);
    fireEvent.click(count);
    fireEvent.click(await screen.findByRole("button", { name: "1 outside" }));
    expect(props.onLocate).toHaveBeenLastCalledWith(points[0]);
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByRole("button", { name: "Export counts…" })).toBeNull();
    fireEvent.click(countsButton("Review labels"));
    expect(props.onResult).toHaveBeenCalledWith(labels, countsPins);
  });
  it("consumes the automatic recount and remembers a changed grid on remount", async () => {
    const { props, host, execute } = countSetup(countReceipt(), savedObjects, "review");
    await screen.findByRole("button", { name: "Export counts…" });
    expect(props.onRemember).toHaveBeenLastCalledWith(savedDetection, { ...countsPins, awaitChoice: true });
    const other = { ...savedObjects, id: "2".repeat(32), revision_hash: "3".repeat(64) };
    const next = { ...props, results: [...props.results, other] };
    host.rerender(<StackSpotsPanel {...next}/>);
    fireEvent.change(screen.getByLabelText("Object labels"), { target: { value: other.id } });
    const remembered = props.onRemember.mock.lastCall![1];
    expect(remembered).toEqual({ ...countsPins, labels: { result_id: other.id, revision_hash: other.revision_hash }, awaitChoice: true });
    host.unmount();
    render(<StackSpotsPanel {...next} openPair={remembered}/>);
    await screen.findByRole("button", { name: "Count by footprint" });
    expect(screen.getByLabelText("Object labels")).toHaveValue(other.id);
    expect(execute.mock.calls.filter(([op]) => op === "stack_spots_count")).toHaveLength(1);
    fireEvent.click(countsButton("Back to spots"));
    fireEvent.click(countsButton("New detection"));
    expect(props.onRemember).toHaveBeenLastCalledWith(undefined, undefined);
  });
  it("rechecks on return from review and withdraws counts when the review event changes", async () => {
    const { props, host } = countSetup(countReceipt(), savedObjects, "review");
    expect(await screen.findByRole("button", { name: "Export counts…" })).toBeEnabled();
    host.rerender(<StackSpotsPanel {...props} results={[savedDetection,
      { ...savedObjects, review: { disposition: "reviewed", event_id: "new" } }]} />);
    expect(screen.getByRole("status")).toHaveTextContent("A result or review changed");
    expect(screen.queryByRole("table")).toBeNull();
    expect(props.onOverlay.mock.lastCall?.[0]).toBeNull();
  });
  it.each(["rank","missing object","duplicate object","grid","revision","outside"])("rejects mismatched %s in the count reply", async what => {
    const r = countReceipt();
    if (what === "rank") r.spots.points = r.spots.points.slice().reverse();
    if (what === "missing object") r.objects = r.objects.slice(0,1);
    if (what === "duplicate object") r.objects[1].label = 7;
    if (what === "grid") r.labels.selection = { ...view, z: 4 };
    if (what === "revision") r.labels.revision_hash = sha;
    if (what === "outside") r.outside = 1;
    countSetup(r); await countNow();
    expect(await screen.findByRole("alert")).toHaveTextContent("do not match");
    expect(screen.queryByRole("table")).toBeNull();
  });
  it("closes the old trace when another peak takes focus and returns to its true Z", async () => {
    const { props, execute } = countSetup();
    await countNow();
    fireEvent.click(await screen.findByRole("button", { name: "Object 7, 2 spots" }));
    await waitFor(() => expect(props.onOverlay.mock.lastCall?.[0]?.outline?.label).toBe(7));
    const values = Array(16).fill(35);
    values[2] = 100; values[12] = 101;
    execute.mockResolvedValueOnce({ source_id: source.id, source_sha256: source.sha256, series: 0, values,
      selection: { ...selection, x: 60, y: 37, width: 1, height: 1 } });
    fireEvent.click(screen.getByText("2 peaks at this XY"));
    expect(await screen.findByLabelText("Inspect raw intensity by Z")).toBeVisible();
    fireEvent.click(countsButton("Show spot 2 on Z 13"));
    expect(screen.queryByLabelText("Inspect raw intensity by Z")).toBeNull();
    fireEvent.click(countsButton("Return to spot 2 on Z 13"));
    expect(props.onLocate).toHaveBeenLastCalledWith(points[1]);
  });
  it("removes XY boundaries and markers outside the counted slab", async () => {
    const receipt = countReceipt();
    receipt.selection = { ...selection, z: 1, z_stop: 15 };
    const { props, host } = countSetup(receipt);
    await countNow();
    fireEvent.click(await screen.findByRole("button", { name: "Object 7, 2 spots" }));
    await waitFor(() => expect(props.onOverlay.mock.lastCall?.[0]?.outline?.label).toBe(7));
    host.rerender(<StackSpotsPanel {...props} plane={{ ...plane, z: 0 }} selection={{ ...view, z: 0 }}/>);
    expect(props.onOverlay.mock.lastCall?.[0]).toBeNull();
    expect(screen.getByText(/outside the counted range/)).toHaveTextContent("Choose Z 2–15");
    expect(screen.queryByRole("checkbox")).toBeNull();
    host.rerender(<StackSpotsPanel {...props}/>);
    expect(props.onOverlay.mock.lastCall?.[0]?.outline?.label).toBe(7);
  });
  it("does not draw a malformed outline or hide the verified spots", async () => {
    const { props, execute } = countSetup();
    await countNow();
    const row = await screen.findByRole("button", { name: "Object 7, 2 spots" });
    execute.mockResolvedValueOnce({ ...countReceipt(), labels: pinned.b, object_id: 7, label_sha256: sha,
      z_index: 2, pixels: 1, anchor_xy: [60,37], edges: [[60,37,61,38]] });
    fireEvent.click(row);
    expect(await screen.findByRole("alert")).toHaveTextContent("outline");
    expect(props.onOverlay.mock.lastCall?.[0]?.outline).toBeUndefined();
    expect(props.onOverlay.mock.lastCall?.[0]?.rows).toHaveLength(1);
  });
  it("supports opt-in cross-channel spot counting on the shared native grid with explicit channel identities", async () => {
    const crossLabels: ResearchResult = {
      ...savedObjects,
      id: "7".repeat(32),
      revision_hash: "5".repeat(64),
      selection: { ...view, c: 1 },
      method_label: "Ch 2 Nuclei",
    };
    const crossReceipt = {
      ...countReceipt(),
      cross_channel: true,
      spots_channel: { index: 0, name: "A" },
      labels_channel: { index: 1, name: "B" },
      labels: {
        ...countReceipt().labels,
        result_id: crossLabels.id,
        revision_hash: crossLabels.revision_hash,
        selection: { ...view, c: 1 },
      },
    };
    const execute = vi.fn(async (operation: string): Promise<unknown> => {
      if (operation === "result") {
        return {
          result: savedDetection,
          total_rows: 2,
          measurements: points.slice(0, 2),
          provenance: { puncta: { ...input, response_threshold: 10, control: "QA" } },
        };
      }
      if (operation === "stack_spots_count") return crossReceipt;
      throw new Error(operation);
    });
    render(
      <StackSpotsPanel
        api={exec(execute)}
        source={source}
        selection={view}
        depth={dimensions.z}
        plane={plane}
        locked={false}
        results={[savedDetection, savedObjects, crossLabels]}
        openSaved={savedDetection}
        onBusy={vi.fn()}
        onLocate={vi.fn()}
        onOverlay={vi.fn()}
        onSaved={vi.fn()}
        onResult={vi.fn()}
      />,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Count by object…" }));
    // Same-channel default shows only the same-channel candidate.
    expect(screen.getAllByRole("option")).toHaveLength(1);
    fireEvent.click(screen.getByLabelText(/Include labels from other channels/i));
    expect(screen.getAllByRole("option")).toHaveLength(2);
    fireEvent.change(screen.getByLabelText("Object labels"), { target: { value: crossLabels.id } });
    expect(screen.getByText(/Cross-channel on shared native grid/i)).toBeVisible();
    expect(screen.getByText(/does not establish biological co-registration/i)).toBeVisible();
    fireEvent.click(countsButton("Count by footprint"));
    await waitFor(() =>
      expect(execute).toHaveBeenCalledWith("stack_spots_count", {
        spots: pinned.a,
        labels: { result_id: crossLabels.id, revision_hash: crossLabels.revision_hash },
        mode: "footprint",
        allow_cross_channel: true,
      }),
    );
    expect(await screen.findByRole("button", { name: "Object 7, 2 spots" })).toBeVisible();
  });
});

describe("Spotiflow on the measured stack", () => {
  const id = "spotiflow-smfish-3d", model = SPOTIFLOW_3D[id];
  const binding = { model_id: id as typeof id, archive_sha256: model.sha256, binding_sha256: "2".repeat(64) };
  const saved = { ...result, object_count: 1, spotiflow3d: binding };
  const center = { ...points[0], raw: 0, z: 2.25, y: 37.1, x: 60.25, probability: .9, response: .9,
    world_xyz: [4.82, 2.968, .54] };
  const method = { ...binding, schema: "loci.stack-spotiflow/v1", version: "0.6.0", output: "centers",
    control: "Fixed release cutoff.", response_threshold: model.prob_thresh, shape_zyx: [16, 100, 160],
    raw_sha256: "3".repeat(64), detections_sha256: "4".repeat(64), registration: { resampled: false,
      threshold: model.prob_thresh, best_sha256: model.weightsSha256, spacing_zyx_um: [.24, .08, .08],
      reference_spacing_zyx_um: model.spacing } };
  const page = { result: saved, measurements: [center], total_rows: 1, provenance: { puncta: method } };

  function mount() {
    const execute = vi.fn().mockResolvedValue(page);
    const api = { ...exec(execute), spotiflow3DStatus: vi.fn(async () => ({ model_id: binding.model_id,
      size_bytes: model.sizeBytes, sha256: model.sha256, runtime_ready: true, model_ready: true,
      platform_supported: true, ready: true })) };
    const actions = { detector: binding.model_id, choose: vi.fn(), draw: vi.fn(), drawing: false, whole: vi.fn(),
      details: vi.fn(), run: vi.fn<StackActions["run"]>().mockResolvedValue(saved),
      cancel: vi.fn().mockResolvedValue(true), transfer: { busy: false } as StackActions["transfer"] };
    const onOverlay = vi.fn<(overlay: StackPointOverlay | null) => void>(), onLocate = vi.fn();
    render(<StackSpotsPanel {...{ api, actions, source, selection: view, depth: dimensions.z, plane, results: [saved],
      locked: false, onBusy: vi.fn(), onOverlay, onLocate, onSaved: vi.fn(), onResult: vi.fn() }} />);
    return { actions, onOverlay, onLocate, execute };
  }

  it("uses the cropped native field and places the ring at the fractional center on its nearest Z", async () => {
    const { actions, onOverlay, onLocate } = mount();
    const submit = await screen.findByText("Run and save spots");
    fireEvent.change(screen.getByLabelText("Last Z"), { target: { value: 17 } });
    expect(submit).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Last Z"), { target: { value: 16 } });
    fireEvent.click(submit);
    expect(actions.run).toHaveBeenCalledWith({ model_id: id, selection, working_bytes: STACK_BYTES, series: 0,
      source_id: source.id, source_sha256: source.sha256 }, expect.stringMatching(/^spotiflow3d-run:/));
    fireEvent.click(await screen.findByRole("button", { name: "Show spot 1 on Z 3" }));
    expect(onLocate).toHaveBeenCalledWith(center);
    expect(onOverlay.mock.lastCall?.[0]?.rows).toEqual([{ x: 60.25, y: 37.1, point_id: 1 }]);
    expect(screen.getByText(/Center ZYX 2.25, 37.1, 60.25/)).toBeVisible();
    expect(screen.getByText("Raw 0, score 0.9")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "New detection" }));
    expect(actions.choose).toHaveBeenCalledWith(id);
  });

  it("cancels only the current keyed job and returns to the same field without adopting a result", async () => {
    const { actions, execute } = mount();
    let finish!: (v: null) => void;
    actions.run.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    fireEvent.click(await screen.findByText("Run and save spots"));
    fireEvent.click(screen.getByText("Cancel detection"));
    expect(actions.cancel).toHaveBeenCalledWith(actions.run.mock.calls[0][1]);
    expect(screen.getByText("Cancelling…")).toBeDisabled();
    await act(async () => { finish(null); });
    expect(screen.getByText("Run and save spots")).toBeEnabled();
    expect(execute).not.toHaveBeenCalled();
  });

  it("refuses a changed method, binding, shape, threshold, or raw index on readback", async () => {
    const read = vi.fn();
    for (const patch of [{ model_id: "spotiflow-synth-3d" }, { binding_sha256: "f".repeat(64) },
      { shape_zyx: [16, 160, 100] }, { response_threshold: .39 }]) {
      read.mockResolvedValueOnce({ ...page, provenance: { puncta: { ...method, ...patch } } });
      await expect(loadStack(exec(read), saved)).rejects.toThrow();
    }
    read.mockResolvedValueOnce({ ...page, measurements: [{ ...center, z_index: 3 }] });
    await expect(loadStack(exec(read), saved)).rejects.toThrow();
    const empty = { ...saved, object_count: 0 };
    read.mockResolvedValueOnce({ ...page, result: empty, measurements: [], total_rows: 0 });
    expect((await loadStack(exec(read), empty)).points).toEqual([]);
  });
});
