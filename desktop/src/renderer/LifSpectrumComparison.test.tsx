// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { createHash, webcrypto } from "node:crypto";
import { useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LifPreview, LifRegion, LifRegionRequest, LifValues } from "../shared/lif-emission";
import type { ResearchDesktopApi } from "../shared/research-contracts";
import { LifMeasurement } from "./LifSpectrum";
import { comparisonTable, matchRegion, maxTableBytes, regionIssue, restoreComparison, signal, spacing } from "./lif-comparison";

beforeEach(() => vi.stubGlobal("crypto", webcrypto));
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function region(roi: LifRegion, sums: number[]): LifValues {
  const n = roi[2] * roi[3];
  return {
    schema: "loci.lif-emission/v1", source_sha256: "a".repeat(64), width: 12, height: 10,
    bit_depth: 8, display_max: 255, roi,
    bands: sums.map((sum, i) => ({
      start_nm: 420 + i * 10, end_nm: 440 + i * 10, sum,
      minimum: Math.floor(sum / n), maximum: Math.ceil(sum / n), at_ceiling: Math.max(0, sum - 254 * n),
    })),
  };
}

const field = region([0, 0, 12, 10], [310, 550, 440]);
const initial: LifPreview = {
  preview_id: "opaque-grant", source_name: "private-name.lif",
  scan: { ...field, bands: field.bands.map((b, i) => ({
    ...b, minimum: 0, maximum: 255, at_ceiling: 1,
    preview: "data:image/png;base64,iVBORw0KGgo" + btoa(String(i)),
  })) },
};
const A = region([1, 2, 3, 2], [25, 61, 0]);
const B = region([7, 3, 1, 2], [2, 12, 2]);
const Background = region([4, 2, 3, 1], [3, 21, 6]);
const trio = { A, B, Background };
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const slider = () => screen.getByRole("slider", { name: "Emission band" });
const preview = () => screen.getByRole("img", { name: "Emission preview" });
function read(roi: LifRegion) {
  const value = [A, B, Background, field].find(area => String(area.roi) === String(roi));
  if (!value) throw new Error("Unexpected request");
  return value;
}

function mount(extra: Partial<ResearchDesktopApi> = {}) {
  const measure = vi.fn(async (request: LifRegionRequest) => read(request.roi));
  const close = vi.fn().mockResolvedValue(undefined);
  const api = { measureLifRegion: measure, closeLifPreview: close, ...extra } as unknown as ResearchDesktopApi;
  function Session({ source }: { source: LifPreview }) {
    const [busy, setBusy] = useState(false);
    return <LifMeasurement initial={source} api={api} busy={busy} onBusyChange={setBusy} />;
  }
  const view = render(<Session source={initial} />);
  return { measure, close, replace: (source: LifPreview) => view.rerender(<Session key={source.preview_id} source={source} />) };
}

function submit(role: string, roi: LifRegion) {
  const summary = screen.getByText(role + " coordinates");
  if (!summary.closest("details")?.open) fireEvent.click(summary);
  ["X", "Y", "Width", "Height"].forEach((axis, i) =>
    fireEvent.change(screen.getByLabelText(role + " " + axis), { target: { value: String(roi[i]) } }));
  fireEvent.click(button("Measure " + (role === "Area" ? "area" : role)));
}

async function measure(role: string, area: LifValues) {
  await act(async () => submit(role, area.roi));
}
function open(text: string) {
  fireEvent.change(screen.getByLabelText("Open comparison TSV"), { target: {
    files: [{ size: text.length, text: async () => text }],
  } });
}
function records(text: string) {
  const [header, ...lines] = text.split("\n");
  return lines.map(line => {
    const parts = line.split("\t");
    return Object.fromEntries(header.split("\t").map((key, i) => [key, parts[i]]));
  });
}

describe("Measured Leica intervals", () => {
  it("uses the recorded edges to distinguish touching fractional bands from genuine overlap", () => {
    const first = { ...A.bands[0], start_nm: 420, end_nm: 420.2 };
    const next = { ...A.bands[1], start_nm: 420.2, end_nm: 420.4 };
    expect(spacing([first, next]).overlap).toBe(0);
    expect(spacing([first, { ...next, start_nm: 420.19 }]).overlap).toBeCloseTo(0.01, 10);
    expect(spacing([first, { ...next, start_nm: 420.21 }]).overlap).toBe(0);
  });

  it("ranks exact differences of unequal native areas without averaging bands or clipping negatives", () => {
    expect(signal(A, Background)).toMatchObject({ rawBest: [1], netBest: [0, 1], net: [19/6, 19/6, -2] });
    expect(signal(B, Background)).toMatchObject({ rawBest: [1], netBest: [], net: [0, -1, -1] });
    expect(signal(region(B.roi, [0, 0, 0]))).toMatchObject({ rawBest: [], net: null, netBest: null });
    const n = 3000 * 3000, m = 3001 * 3000;
    const high = (roi: LifRegion, count: number) => {
      const r = region(roi, [60000 * count + 1, 60000 * count]);
      return { ...r, width: 6001, height: 3000, bit_depth: 16, display_max: 60001,
        bands: r.bands.map(b => ({ ...b, at_ceiling: 0 })) };
    };
    const sample = high([0, 0, 3000, 3000], n);
    const blank = high([3000, 0, 3001, 3000], m);
    expect(signal(sample, blank)).toMatchObject({ netBest: [0], net: [(m - n) / (m * n), 0] });
  });

  it("keeps adjacent half-open regions valid and rejects duplicate samples or shared background pixels", () => {
    expect(regionIssue({ A: A.roi, B: B.roi, Background: Background.roi })).toBeNull();
    expect(regionIssue({ A: A.roi, B: A.roi })).toMatch(/different/);
    expect(regionIssue({ B: B.roi, Background: [6, 3, 2, 1] })).toMatch(/outside/);
    expect(regionIssue({ A: A.roi, Background: [1, 3, 2, 1] })).toMatch(/outside/);
  });

  it("rejects lost, shifted or nonfinite bands and any change to source, pixel bounds or display scale", () => {
    for (const change of [
      { source_sha256: "d".repeat(64) }, { roi: B.roi }, { width: 11 }, { height: 11 }, { bit_depth: 16 },
      { display_max: 254 }, { bands: A.bands.slice(1) },
      { bands: A.bands.map(b => ({ ...b, end_nm: b.end_nm + 1 })) },
      { bands: A.bands.map(b => ({ ...b, sum: NaN })) },
      { bands: A.bands.map(b => ({ ...b, sum: null })) },
    ]) expect(() => matchRegion(field, A.roi, { ...A, ...change })).toThrow();
    expect(() => signal(A, { ...Background, source_sha256: "c".repeat(64) })).toThrow();
    expect(() => signal(A, { ...Background, bands: Background.bands.slice(1) })).toThrow();
  });

  it("writes each original band and background, exact sums, signed differences, ties and source binding", async () => {
    const text = await comparisonTable(trio, 2, "net");
    const rows = records(text);
    expect(rows).toHaveLength(9);
    expect(rows[0]).toMatchObject({
      schema: "loci.lif-comparison/v1", source_sha256: field.source_sha256, plot: "net", selected_band_1based: "3",
      region: "A", roi_x: "1", roi_y: "2", roi_width: "3", roi_height: "2", n: "6", band_1based: "1",
      start_nm: "420", end_nm: "440", center_nm: "430", step_nm: "10", adjacent_overlap_nm: "10",
      sum: "25", raw_mean: String(25 / 6), minimum: "4", maximum: "5", at_ceiling: "0",
      net_mean: String(19 / 6), raw_rank: "other", net_rank: "tied",
    });
    expect(rows[2]).toMatchObject({ raw_mean: "0", net_mean: "-2" });
    expect(rows[3]).toMatchObject({ raw_mean: "1", net_mean: "0", net_rank: "no_positive" });
    expect(rows[7]).toMatchObject({ region: "Background", n: "3", sum: "21", raw_mean: "7", net_mean: "", net_rank: "" });
    const canonical = text.split("\n").map(line => line.slice(0, line.lastIndexOf("\t"))).join("\n");
    expect(rows[0].table_sha256).toBe(createHash("sha256").update(canonical).digest("hex"));
    expect(new Set(rows.map(row => row.table_sha256)).size).toBe(1);
    const raw = await comparisonTable({ A, B }, 0, "raw");
    expect(records(raw)).toHaveLength(6);
    expect(records(raw).every(row => row.net_mean === "" && row.net_input_ceiling_any_band === "")).toBe(true);
    await expect(restoreComparison(raw, field, async roi => read(roi))).resolves.toEqual({ regions: { A, B }, selected: 0, plot: "raw" });
  });

  it("requires a fresh exact replay even when the file checksum is internally consistent", async () => {
    await expect(comparisonTable({ A, B: { ...B, width: 13 } }, 1, "raw")).rejects.toThrow();
    await expect(comparisonTable({ A, B }, 1, "net")).rejects.toThrow();
    const valid = await comparisonTable(trio, 1, "net");
    const fresh = vi.fn(async (roi: LifRegion) => read(roi));
    for (const text of [valid.replace("420", "421"), valid.slice(0, -1), valid + "\nextra", "x".repeat(maxTableBytes + 1)]) {
      await expect(restoreComparison(text, field, fresh)).rejects.toThrow();
    }
    await expect(restoreComparison(valid, { ...field, source_sha256: "b".repeat(64) }, fresh)).rejects.toThrow();
    expect(fresh).not.toHaveBeenCalled();
    const inconsistent = await comparisonTable({ ...trio, B: region(B.roi, [3, 12, 2]) }, 1, "net");
    await expect(restoreComparison(inconsistent, field, fresh)).rejects.toThrow();
    expect(fresh.mock.calls).toEqual([[A.roi], [B.roi], [Background.roi]]);
  });
});

describe("Leica comparison workflow", () => {
  it("returns keyboard entry to the next region and flags overlapping pixels and adjacent maxima", async () => {
    const session = mount();
    fireEvent.click(button("Compare regions"));
    fireEvent.click(screen.getByText("A coordinates"));
    screen.getByLabelText("A X").focus();
    await measure("A", A);
    expect(screen.getByLabelText("B X")).toHaveFocus();
    const other = region([2, 3, 2, 1], [10, 7, 2]);
    session.measure.mockResolvedValueOnce(other);
    await measure("B", other);
    expect(screen.getByText(/share pixels/)).toBeVisible();
    expect(screen.getByText(/strongest intervals overlap/)).toBeVisible();
    expect(screen.getByText(/edge of the scan/)).toBeVisible();
    fireEvent.click(button(/B strongest measured band/));
    expect(preview()).toHaveAttribute("src", initial.scan.bands[0].preview);
  });

  it("compares a local fit against its raw band and exports only the current sample", async () => {
    const areas = { A: A.roi, B: B.roi, background: Background.roi, sample: field.roi };
    const preview_id = initial.preview_id;
    const result_sha256 = "b".repeat(64);
    const png = initial.scan.bands[0].preview;
    const fit = { areas, source_sha256: field.source_sha256, result_sha256,
      condition: 2, omitted: 1, sample_pixels: 119, mean_peaks: [1, 3],
      peak_max: 5, rms: 2, rms_max: 8, band_rms: [0, 1, 3], observed: [-1, 3, 0],
      fitted: [0, 2, 3], maps: { mix: png, A: png, B: png, error: png } };
    const unmixLif = vi.fn().mockResolvedValueOnce({ unresolved: "Choose more distinct references." })
      .mockResolvedValueOnce(fit);
    const exportLifMaps = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce({ archive_sha256: "1".repeat(64) });
    mount({ unmixLif, exportLifMaps });
    fireEvent.click(button("Compare regions"));
    await measure("A", A);
    await measure("B", B);
    expect(screen.getByText(/Choose a background to unmix/)).toBeVisible();
    fireEvent.click(button("Background"));
    await measure("Background", Background);
    await act(async () => fireEvent.click(button("Unmix field")));
    expect(screen.getByRole("alert")).toHaveTextContent("Choose more distinct");
    expect(screen.queryByText("Export maps")).toBeNull();
    await act(async () => fireEvent.click(button("Unmix field")));
    expect(unmixLif).toHaveBeenCalledWith({ preview_id, areas });
    expect(screen.getByRole("img", { name: "A + B map" })).toBeVisible();
    fireEvent.click(button("RMS error"));
    expect(screen.getByRole("img", { name: "RMS error map" })).toBeVisible();
    fireEvent.click(button("Inspect largest error in raw band 3"));
    expect(preview()).toHaveAttribute("src", initial.scan.bands[2].preview);
    fireEvent.keyDown(slider(), { key: "Home" });
    expect(slider()).toHaveAttribute("aria-valuetext", "420–440 nm, net -1, fit 0, RMS 0");
    const sample = { ...areas, sample: B.roi };
    unmixLif.mockResolvedValueOnce({ ...fit, areas: sample, sample_pixels: 2, result_sha256: "c".repeat(64) });
    await measure("Sample", B);
    expect(unmixLif).toHaveBeenLastCalledWith({ preview_id, areas: sample });
    await act(async () => fireEvent.click(button("Export maps")));
    expect(exportLifMaps).toHaveBeenCalledWith({ preview_id, areas: sample, result_sha256: "c".repeat(64) });
    expect(screen.queryByText(/Saved four TIFFs/)).toBeNull();
    await act(async () => fireEvent.click(button("Export maps")));
    expect(screen.getByText(/Saved four TIFFs/)).toBeVisible();
    fireEvent.click(button("Edit references"));
    expect(screen.queryByText("Export maps")).toBeNull();
    expect(button("Minus background")).toHaveAttribute("aria-pressed", "true");
    expect(button("Unmix field")).toBeEnabled();
  });

  it("keeps the single-area workflow and links two raw traces and the original plane to one band cursor", async () => {
    const session = mount();
    await measure("Area", A);
    fireEvent.click(button("Compare regions"));
    expect(button("Region B")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("Not measured")).toBeVisible();
    expect(button("Copy table")).toBeDisabled();
    expect(button("Download TSV")).toBeDisabled();
    expect(screen.getByText(/20 nm wide, 10 nm step, 10 nm overlap/)).toBeVisible();
    const image = preview();
    vi.spyOn(image, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 120, 100));
    const pointer = { isPrimary: true, button: 0, pointerId: 7 };
    fireEvent.pointerDown(image, { ...pointer, clientX: 80, clientY: 50 });
    await act(async () => fireEvent.pointerUp(image, { ...pointer, clientX: 70, clientY: 30 }));
    expect(session.measure.mock.calls).toEqual([[{ preview_id: initial.preview_id, roi: A.roi }], [{ preview_id: initial.preview_id, roi: B.roi }]]);
    expect(slider().querySelectorAll("polyline")).toHaveLength(2);
    expect(slider().querySelector('[data-role="B"]')).toHaveAttribute("stroke-dasharray");
    expect(slider()).toHaveAttribute("aria-valuetext", "430–450 nm, A raw mean 10.1667, B raw mean 6");
    fireEvent.keyDown(slider(), { key: "End" });
    expect(preview()).toHaveAttribute("src", initial.scan.bands[2].preview);
    for (const [role, area] of Object.entries({ A, B })) {
      const rect = preview().parentElement!.querySelector(`svg[data-role="${role}"] rect`)!;
      expect(["x", "y", "width", "height"].map(attr => Number(rect.getAttribute(attr)))).toEqual(area.roi);
    }
    fireEvent.click(button(/A strongest measured band/));
    expect(slider()).toHaveAttribute("aria-valuenow", "2");
    fireEvent.click(button("Single area"));
    expect(screen.getByText("Area 3 × 2")).toBeVisible();
    expect(slider().querySelectorAll("polyline")).toHaveLength(1);
    fireEvent.click(button("Compare regions"));
    expect(slider().querySelectorAll("polyline")).toHaveLength(2);
  });

  it("shows signed per-band net values and cycles tied intervals without inventing a positive maximum", async () => {
    const session = mount();
    fireEvent.click(button("Compare regions"));
    expect(screen.getAllByText("Not measured")).toHaveLength(2);
    await measure("A", A);
    submit("B", A.roi);
    expect(screen.getByRole("alert")).toHaveTextContent("different");
    await measure("B", B);
    fireEvent.click(button("Background"));
    submit("Background", B.roi);
    expect(screen.getByRole("alert")).toHaveTextContent("outside");
    expect(session.measure).toHaveBeenCalledTimes(2);
    await measure("Background", Background);
    expect(slider()).toHaveAttribute("aria-valuetext", "430–450 nm, A net mean 3.16667, B net mean -1");
    expect(screen.getByText("10.1667")).toBeVisible();
    expect(screen.getByText("None above background")).toBeVisible();
    expect(preview().parentElement!.querySelectorAll("svg")).toHaveLength(3);
    expect(slider().querySelector("polyline")?.getAttribute("points")).toMatch(/100,98$/);
    fireEvent.click(button(/A strongest measured band, 2 tied/));
    expect(slider()).toHaveAttribute("aria-valuenow", "1");
    fireEvent.click(button(/A strongest measured band, 2 tied/));
    expect(slider()).toHaveAttribute("aria-valuenow", "2");
    fireEvent.click(button("Raw"));
    expect(slider()).toHaveAttribute("aria-valuetext", "430–450 nm, A raw mean 10.1667, B raw mean 6");
    expect(screen.getByText("3.16667")).toBeVisible();
    fireEvent.click(button("Remove background"));
    expect(screen.queryByText("Net")).toBeNull();
    expect(preview().parentElement!.querySelectorAll("svg")).toHaveLength(2);
  });

  it("keeps digital ceiling warnings across intervals and distinguishes absent, zero and negative data", async () => {
    const session = mount();
    fireEvent.click(button("Compare regions"));
    session.measure.mockResolvedValueOnce(region(A.roi, [0, 0, 0]));
    await measure("A", A);
    expect(screen.getByText("All zero")).toBeVisible();
    fireEvent.click(button("Background"));
    session.measure.mockResolvedValueOnce(region(Background.roi, [765, 21, 6]));
    await measure("Background", Background);
    expect(screen.getByText(/Digital ceiling/)).toHaveTextContent("Background in 1 band");
    expect(screen.getByText("Not measured")).toBeVisible();
    expect(screen.getByText("None above background")).toBeVisible();
    fireEvent.keyDown(slider(), { key: "Home" });
    expect(screen.getByText(/Digital ceiling/)).toHaveTextContent("3 px here");
    expect(slider()).toHaveAttribute("aria-valuetext", "420–440 nm, A net mean -255");
    expect(slider().querySelector("polyline")?.getAttribute("points")).not.toMatch(/NaN|Infinity/);
  });

  it("reopens in a new grant, verifies every value and preserves the current result when a table is damaged", async () => {
    const writeText = vi.fn(async (_text: string) => {});
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const session = mount();
    fireEvent.click(button("Compare regions"));
    await measure("A", A);
    await measure("B", B);
    fireEvent.click(button("Background"));
    await measure("Background", Background);
    fireEvent.keyDown(slider(), { key: "End" });
    fireEvent.click(button("Copy table"));
    await screen.findByText("Comparison copied as TSV.");
    expect(session.measure).toHaveBeenCalledTimes(6);
    const text = writeText.mock.calls[0][0];
    expect(text).not.toMatch(/private|grant|preview|data:image/);
    session.replace({ ...initial, preview_id: "new-grant" });
    fireEvent.click(button("Compare regions"));
    open(text.replaceAll("\n", "\r\n") + "\r\n");
    await screen.findByText("Comparison reopened and verified.");
    expect(session.measure.mock.calls.slice(-3)).toEqual([A, B, Background].map(area => [{ preview_id: "new-grant", roi: area.roi }]));
    expect(slider()).toHaveAttribute("aria-valuetext", "440–460 nm, A net mean -2, B net mean -1");
    expect(preview()).toHaveAttribute("src", initial.scan.bands[2].preview);
    open(text.replace("420", "421"));
    expect(await screen.findByRole("alert")).toHaveTextContent("unchanged");
    expect(slider()).toHaveAttribute("aria-valuenow", "3");
    expect(session.close).not.toHaveBeenCalled();
    expect(session.measure).toHaveBeenCalledTimes(9);
  });

  it("downloads the verified table from an existing area and reports local export failures without leaking paths", async () => {
    const createObjectURL = vi.fn((_blob: Blob) => "blob:comparison");
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", { createObjectURL, revokeObjectURL });
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const session = mount();
    await measure("Area", A);
    fireEvent.click(button("Compare regions"));
    await measure("B", B);
    fireEvent.click(button("Download TSV"));
    await screen.findByText("TSV download requested.");
    expect(session.measure).toHaveBeenCalledTimes(4);
    expect(click).toHaveBeenCalledTimes(1);
    expect(click.mock.instances[0]).toHaveAttribute("download", "Loci-emission-aaaaaaaaaaaa.tsv");
    const reader = new FileReader();
    const loaded = new Promise(resolve => { reader.onload = () => resolve(reader.result); });
    reader.readAsText(createObjectURL.mock.calls[0][0]);
    expect(await loaded).toEqual(await comparisonTable({ A, B }, 1, "raw"));
    await waitFor(() => expect(revokeObjectURL).toHaveBeenCalledWith("blob:comparison"));
    createObjectURL.mockImplementationOnce(() => { throw new Error("/private/example.lif"); });
    fireEvent.click(button("Download TSV"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn’t verify or download");
    expect(document.body).not.toHaveTextContent("/private/");
    expect(button("Download TSV")).toBeEnabled();
  });

  it("protects a pending multi-region replay from replacement and stale publication", async () => {
    const writeText = vi.fn();
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const session = mount();
    fireEvent.click(button("Compare regions"));
    await measure("A", A);
    await measure("B", B);
    let finish!: (value: LifValues) => void;
    session.measure.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    fireEvent.click(button("Copy table"));
    await waitFor(() => expect(session.measure).toHaveBeenCalledTimes(3));
    expect(button("Region B")).toBeDisabled();
    expect(button("Download TSV")).toBeDisabled();
    expect(screen.queryByRole("slider")).toBeNull();
    session.replace({ ...initial, preview_id: "new-grant" });
    await act(async () => finish(A));
    expect(writeText).not.toHaveBeenCalled();
    expect(session.measure).toHaveBeenCalledTimes(3);
    expect(screen.getByText("Whole field")).toBeVisible();
  });

  it("revokes a mismatched measurement and never copies a partial result", async () => {
    const writeText = vi.fn();
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const session = mount();
    fireEvent.click(button("Compare regions"));
    await measure("A", A);
    await measure("B", B);
    session.measure.mockResolvedValueOnce(A).mockResolvedValueOnce({ ...B, bands: B.bands.slice(1) });
    fireEvent.click(button("Copy table"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Reopen the original Leica file");
    expect(session.close).toHaveBeenCalledExactlyOnceWith(initial.preview_id);
    expect(writeText).not.toHaveBeenCalled();
    expect(screen.queryByRole("slider")).toBeNull();
  });
});
