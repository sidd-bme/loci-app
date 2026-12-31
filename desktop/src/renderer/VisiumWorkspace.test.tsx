// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { HdArea, MolecularWindowApi, VisiumMeasurement, VisiumQuery, VisiumSection } from "../shared/molecular";
import { binAt, centered, contributions, decodeGrid, levelInterpretation, traceGrid } from "./visium-grid";
import { VisiumWorkspace } from "./VisiumWorkspace";

const source = { width: 16, height: 8, pitch_um: 2 as const, sha256: "a".repeat(64), panel: "Panel",
  version: "spaceranger-3.0.0", to_microscope: [[1,0,0],[0,1,0],[0,0,1]] };
const features = [{ id: "A", label: "Muc2" }, { id: "B", label: "Lyz1" }];
const section: VisiumSection = {
  kind: "visium", token: "doc", name: "section.h5", overview: "iVBORw==", sha256: source.sha256, source, features,
};
const full = { x: 0, y: 0, width: 16, height: 8 };
const blank = (length: number) => Buffer.alloc(length).toString("base64url");
function measurement(query: VisiumQuery): VisiumMeasurement {
  const { region, feature } = query;
  const area: HdArea = {
    schema: "loci.hd-region/v1", method: "native-grid/sum-then-mask/half-open-clipped-center/v1",
    software: { kind: "source-modules-sha256", engine_version: "p", python_version: "3", sha256: section.sha256 },
    content_sha256: feature.toLowerCase().repeat(64), feature: features.find(f => f.id === feature)!,
    frame: full, region, source, image: blank(128),
    levels: ([2, 8, 16] as const).map(bin_um => {
      const n = 128 / (bin_um / 2) ** 2;
      return { bin_um, bins: n, positive: 0, umi: 0, gained: 0, off_mask: 0, lost: 0, excluded: 0,
        counts: blank(n * 4), tissue: Buffer.alloc(n, (bin_um/2)**2).toString("base64url") };
    }),
  };
  return { area, ...(query.overview ? { overview: blank(8) } : {}) };
}
function start(measureRegion = vi.fn().mockImplementation(async query => measurement(query))) {
  const api = { measureRegion, regionAction: vi.fn().mockResolvedValue(true) };
  render(<VisiumWorkspace api={api as unknown as MolecularWindowApi} data={section} paused={false}
    catalog={null} onBusy={vi.fn()} onRetained={vi.fn()}/>);
  return api;
}
function gene(label: string) {
  const input = screen.getByRole("combobox", { name: "Gene" });
  fireEvent.change(input, { target: { value: label } });
  fireEvent.keyDown(input, { key: "Enter" });
}
beforeEach(() => { vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it("keeps the same pointer location while bin size changes and makes a measured zero explicit", async () => {
  const api = start();
  gene("Muc2");
  fireEvent.click(await screen.findByRole("button", { name: "Inspect region" }));
  const picture = screen.getByLabelText(/Inspect a bin/);
  fireEvent.keyDown(picture, { key: "ArrowLeft" });
  expect(screen.getByText("0 UMIs")).toBeVisible();
  expect(screen.getByText("Column 1, row 1")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: /^2 µm/ }));
  expect(screen.getByText("Column 4, row 4")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: /^16 µm/ }));
  expect(screen.getByText("Column 0, row 0")).toBeVisible();
  expect(api.measureRegion).toHaveBeenCalledTimes(1);
  fireEvent.keyDown(picture, { key: "Escape" });
  expect(screen.getByText(/Click a bin/)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Edit bounds" }));
  expect(screen.queryByRole("button", { name: /SpatialData/ })).toBeNull();
  fireEvent.change(screen.getByLabelText("Width"), { target: { value: "17" } });
  expect(screen.getByRole("button", { name: "Apply region" })).toBeDisabled();
});

it("compares one gene, swaps measured regions and drops the pin when the gene changes", async () => {
  const api = start();
  gene("Muc2");
  fireEvent.click(await screen.findByRole("button", { name: "Pin region" }));
  fireEvent.click(screen.getByRole("button", { name: "Edit bounds" }));
  fireEvent.change(screen.getByLabelText("Width"), { target: { value: "15" } });
  fireEvent.change(screen.getByLabelText("X"), { target: { value: "1" } });
  fireEvent.click(screen.getByRole("button", { name: "Apply region" }));
  const swap = await screen.findByRole("button", { name: "Swap" });
  expect(screen.getByText(/A at 0, 0 \(32 × 16 µm\)/)).toBeVisible();
  expect(screen.getByText("B − A")).toBeVisible();
  fireEvent.click(swap);
  expect(await screen.findByText(/A at 1, 0 \(30 × 16 µm\)/)).toBeVisible();
  expect(api.measureRegion).toHaveBeenLastCalledWith(expect.objectContaining({ feature: "A", region: full }));
  gene("Lyz1");
  await screen.findByRole("button", { name: "Pin region" });
  expect(screen.queryByText("B − A")).toBeNull();
  expect(screen.queryByRole("button", { name: "Swap" })).toBeNull();
});

it("remeasures A after requesting B even when a late B response reaches the view", async () => {
  let resolve!: (r: VisiumMeasurement) => void;
  const api = start(vi.fn().mockImplementation(query => query.feature === "A" ? Promise.resolve(measurement(query)) :
    new Promise<VisiumMeasurement>(done => { resolve = done; })));
  gene("Muc2");
  await screen.findByRole("button", { name: /Counts CSV/ });
  gene("Lyz1");
  await waitFor(() => expect(api.measureRegion).toHaveBeenCalledTimes(2));
  gene("Muc2");
  await act(async () => resolve(measurement(api.measureRegion.mock.calls[1][0])));
  fireEvent.click(await screen.findByRole("button", { name: /Counts CSV/ }));
  expect(api.measureRegion).toHaveBeenCalledTimes(3);
  expect(api.regionAction).toHaveBeenCalledWith("doc", "csv", "a".repeat(64));
  await screen.findByText("Counts exported");
});

it("anchors the last partial bin at the original grid and excludes the lower edge", () => {
  const region = { x: 8, y: 0, width: 5, height: 8 };
  const a = measurement({ token: "doc", feature: "A", region, overview: false }).area;
  a.frame = region;
  const grid = decodeGrid(a, { ...a.levels[2], counts: "AAAAAA==", tissue: "AQ==" });
  expect(binAt(grid, { x: 12, y: 7 })).toMatchObject({ col: 1, row: 0, included: true, width: 5, tissue: 1 });
  a.region = { ...region, height: 4 };
  expect(decodeGrid(a, a.levels[2]).included[0]).toBe(0);
  expect(centered({ x: 32, y: 4 }, region, source).x).toBe(11);
});

it("uses exact native evidence to link included, off-mask and omitted squares and refuses mismatched totals", () => {
  const region = { x: 1, y: 0, width: 10, height: 8 };
  const a = measurement({ token: "doc", feature: "A", region, overview: false }).area;
  const raw = Buffer.alloc(16 * 8 * 4), support = Buffer.alloc(16 * 8, 1);
  raw.writeUInt32LE(7, 0); // Included across the left edge.
  raw.writeUInt32LE(3, 4); // Off tissue but in a retained parent.
  raw.writeUInt32LE(5, 4 * 9); // Inside, but the 16 µm parent center is outside.
  support[1] = 0;
  a.levels[0].counts = raw.toString("base64url");
  a.levels[0].tissue = support.toString("base64url");
  const parent = { ...a.levels[2], gained: 7, off_mask: 3, lost: 5 };
  const grid = decodeGrid(a, parent);
  const linked = contributions(a, parent, grid)!;
  expect(linked.sets).toEqual({ gained: [0], off_mask: [1], lost: [9] });
  expect(traceGrid(linked.native, linked.sets.lost).maximum).toBe(5);
  expect(contributions(a, { ...parent, lost: 6 }, grid)).toBeNull();
});

it("computes exact calibrated occupied tissue area density on clipped edge bins and leaves off-tissue denominators null", () => {
  const region = { x: 8, y: 0, width: 5, height: 8 };
  const a = measurement({ token: "doc", feature: "A", region, overview: false }).area;
  a.frame = region;
  const countsBuf = Buffer.alloc(4);
  countsBuf.writeUInt32LE(40, 0);
  // Clipped 16 um bin contains 10 occupied 2 um squares (40 um^2) out of nominal 64.
  const level = { ...a.levels[2], bins: 1, umi: 40, counts: countsBuf.toString("base64url"), tissue: Buffer.from([10]).toString("base64url") };
  const interp = levelInterpretation(decodeGrid(a, level), level);
  expect(interp.coveredBins).toBe(1);
  expect(interp.occupiedBins).toBe(1);
  expect(interp.occupiedSquares).toBe(10);
  expect(interp.occupiedAreaUm2).toBe(40);
  expect(interp.umiPerBin).toBe(40);
  expect(interp.umiPerUm2Tissue).toBeCloseTo(1.0, 10);

  const emptyLevel = { ...level, bins: 0, excluded: 1, umi: 0, counts: Buffer.alloc(4).toString("base64url"), tissue: Buffer.from([0]).toString("base64url") };
  const emptyInterp = levelInterpretation(decodeGrid(a, emptyLevel), emptyLevel);
  expect(emptyInterp.occupiedBins).toBe(0);
  expect(emptyInterp.umiPerBin).toBeNull();
  expect(emptyInterp.umiPerUm2Tissue).toBeNull();
});
