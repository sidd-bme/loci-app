// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ResearchDesktopApi, ResearchSource } from "../shared/research-contracts";
import type { CytAssistSection } from "../shared/cytassist";
import { checkedMeasuredRegionRequest, checkedMeasuredRegionSearch,
  type MeasuredRegionSearch } from "../shared/cytassist-measured-regions";
import { CytAssistComparison } from "./CytAssistComparison";
import type { LoadedCytAssistGene } from "./cytassist-overlay";

vi.mock("./ImageViewport", async () => {
  const { useEffect } = await import("react");
  return {
    ImageViewport: ({ source, spotOverlay, onSpotClick, controlledCamera, onViewportSize, onCameraGesture }:
      Parameters<typeof import("./ImageViewport").ImageViewport>[0]) => {
      useEffect(() => onViewportSize?.({ width: 400, height: 300 }), [onViewportSize]);
      return <div data-testid={source.id} data-camera={JSON.stringify(controlledCamera)}
        data-highlight={spotOverlay?.spots.filter(spot => spot.inRegion).map(spot => spot.barcode).join(",")}
        data-selection={spotOverlay?.selectedBarcode}>
        <button type="button" onClick={() => onCameraGesture?.({ x: 1, y: 3, scale: 1 })}>Pan</button>
        {spotOverlay?.spots.slice(0, 2).map(spot => <button key={spot.barcode} type="button"
          onClick={() => onSpotClick?.(spot, spot)}>Spot {spot.barcode}</button>)}
      </div>;
    },
  };
});
afterEach(cleanup);

function input(side: 1 | 2) {
  const id = String(side).repeat(32);
  const source: ResearchSource = {
    id, name: "tissue_hires_image.png", sha256: id.repeat(2), source_kind: "native",
    metadata: { format: "PNG", dimensions: { x: 500, y: 400, c: 3, t: 1, z: 1 } },
  };
  const input_sha256 = { histology: source.sha256, matrix: String(side + 2).repeat(64),
    positions: "5".repeat(64), scalefactors: "6".repeat(64) };
  const binding = { id: String(side + 6).repeat(32), source_id: id, input_sha256 };
  const section: CytAssistSection = {
    ...binding, source_sha256: source.sha256, library_id: `L${side}`, section_id: `S${side}`,
    space_ranger_version: "2.0.0", sample_id: "Mouse", in_tissue_count: side * 7,
    position_count: side * 7, feature_count: 4, hires_scale: 0.5, spot_diameter_hires_px: 8, width: 500, height: 400,
  };
  // Both sections use the same barcodes but different image frames and raw counts.
  const rows = Array.from({ length: side }, (_, ring) =>
    [[0, 0], [0, -2], [-1, -1], [-1, 1], [0, 2], [1, 1], [1, -1]].map(([dr, dc], index) => {
      const x = 120 * side + 100 * ring + 8 * dc;
      const y = 80 * side + 13 * dr;
      return { barcode: `${ring}-${index}`, array_row: 10 + dr, array_col: 10 + ring * 12 + dc,
        x, y, fullres_col: 2 * x, fullres_row: 2 * y, in_tissue: true, state: "measured" as const,
        umi: side - ring, library_umi: side * 6 };
    })).flat();
  const gene: LoadedCytAssistGene = {
    studyScope: "study", sectionRecordId: section.id, sourceId: id, sourceSha256: source.sha256,
    inputSha256: input_sha256, feature_id: "g1", symbol: "alpha", state: "measured",
    rows, total: rows.length, maxUmi: side,
    summary: { positive_spots: rows.length, zero_spots: 0, total_umi: rows.reduce((acc, row) => acc + row.umi, 0) },
  };
  return { source, section, gene, geneError: null, binding };
}

const first = input(1);
const second = input(2);
const request = { reference: first.binding, comparison: second.binding, barcode: "0-0" };
const center = first.gene.rows.map(row => row.barcode);
const alternate = second.gene.rows.slice(7).map(row => row.barcode);
const response: MeasuredRegionSearch = {
  ...request, schema: "loci.cytassist-measured-regions/v1", genome: "mm10", panel: "Test panel",
  features: [["g1", "alpha"], ["g2", "same"], ["g3", "same"], ["g4", "four"]],
  query: { barcodes: center, counts: [7, 14, 21, 0] },
  complete: 2, nonempty: 2, eligible: 2,
  matches: [
    { barcodes: center, counts: [14, 28, 42, 0], distance: 0 },
    { barcodes: alternate, counts: [7, 14, 21, 42], distance: 0.5579230452841438 },
  ],
};

function comparison(overrides: Partial<ResearchDesktopApi> = {}) {
  const api = {
    execute: vi.fn(async (_: string, { source_id }: { source_id: string }) => ({
      source_id, source_sha256: source_id.repeat(2),
      channels: [{ channel: 0, low: 0, high: 255, gamma: 1, visible: true, color: "#ffffff" }],
    })),
    findCytAssistRegions: vi.fn(async () => checkedMeasuredRegionSearch(response, request)),
    cancelCytAssistRegionSearch: vi.fn(async () => undefined), ...overrides,
  } as unknown as ResearchDesktopApi;
  const props = {
    api, studyScope: "study", featureId: "g1", activeInput: first, comparisonInput: second,
    initialDisplay: { color_transform: "linear" as const, scale_scope: "section" as const, show_overlay: true,
      show_excluded: false, opacity: 0.8 }, selectionControls: null, onRetryCounts: vi.fn(), onClose: vi.fn(),
  };
  return { api, props };
}

it("centers the selected profiles in their own images and reconciles pooled UMI and per-10k values", async () => {
  const { api, props } = comparison();
  render(<CytAssistComparison {...props} />);
  const find = screen.getByRole("button", { name: "Find regions by expression" });
  expect(find).toBeDisabled();
  const a = await screen.findByTestId(first.source.id);
  const b = await screen.findByTestId(second.source.id);
  fireEvent.click(within(a).getByText("Spot 0-0"));
  fireEvent.click(find);
  const next = await screen.findByRole("button", { name: /Show region 2/ });
  expect(api.findCytAssistRegions).toHaveBeenCalledWith(request, expect.any(String));
  expect(a).toHaveAttribute("data-highlight", center.join(","));
  expect(b).toHaveAttribute("data-highlight", center.join(","));
  const camera = (el: HTMLElement) => JSON.parse(el.dataset.camera!);
  expect(camera(a)).toMatchObject({ x: 120, y: 80 });
  expect(camera(b)).toMatchObject({ x: 240, y: 160 });
  expect(b).toHaveAttribute("data-selection", "0-0");
  expect(screen.getByText("alpha 14 raw UMI")).toBeVisible();
  fireEvent.click(next);
  expect(b).toHaveAttribute("data-selection", "1-0");
  expect(b).toHaveAttribute("data-highlight", alternate.join(","));
  expect(camera(a)).toMatchObject({ x: 120, y: 80 });
  expect(camera(b)).toMatchObject({ x: 340, y: 160 });
  expect(next).toHaveAttribute("aria-pressed", "true");
  fireEvent.click(within(b).getByText("Pan"));
  expect(camera(b)).toBeNull();
  expect(camera(a)).toMatchObject({ x: 120, y: 80 });
  fireEvent.click(next);
  expect(camera(b)).toMatchObject({ x: 340, y: 160 });
  fireEvent.click(screen.getByRole("button", { name: "Inspect counts" }));
  const table = screen.getByRole("region", { name: "Region measurements" });
  expect(table).toHaveFocus();
  const row = (id: string) => Array.from(table.querySelectorAll(`[data-region-feature="${id}"] td`), cell => cell.textContent);
  expect(row("g1").slice(0, 4)).toEqual(["7", "1,666.67", "7", "833.333"]);
  expect(row("g4")).toEqual(["0", "0", "42", "5,000", "0.25"]);
  fireEvent.change(screen.getByLabelText("Filter by gene symbol or ID"), { target: { value: "SAME" } });
  expect(row("g1")).toHaveLength(0);
  expect(row("g2")).toHaveLength(5);
  expect(row("g3")).toHaveLength(5);
  fireEvent.change(screen.getByLabelText("Comparison color transform"), { target: { value: "log1p" } });
  expect(api.findCytAssistRegions).toHaveBeenCalledTimes(1);
  expect(row("g3").slice(0, 4)).toEqual(["21", "5,000", "21", "2,500"]);
  fireEvent.click(screen.getByText("Back to images"));
  expect(next).toHaveFocus();
  fireEvent.click(within(a).getByText("Spot 0-1"));
  expect(table).not.toBeInTheDocument();
  expect(b).toHaveAttribute("data-highlight", "");
  expect(a).toHaveAttribute("data-selection", "0-1");
});

it("cancels stale searches when the target is replaced and ignores a late result", async () => {
  let finish!: (data: MeasuredRegionSearch) => void;
  const pending = new Promise<MeasuredRegionSearch>(resolve => { finish = resolve; });
  const findCytAssistRegions = vi.fn<NonNullable<ResearchDesktopApi["findCytAssistRegions"]>>(() => pending);
  const { api, props } = comparison({ findCytAssistRegions });
  const view = render(<CytAssistComparison {...props} initialBarcode="0-0" />);
  const find = screen.getByRole("button", { name: "Find regions by expression" });
  fireEvent.click(find);
  fireEvent.click(await screen.findByRole("button", { name: "Cancel search" }));
  expect(api.cancelCytAssistRegionSearch).toHaveBeenCalledWith(findCytAssistRegions.mock.calls[0][1]);
  fireEvent.click(screen.getByRole("button", { name: "Find regions by expression" }));
  view.rerender(<CytAssistComparison {...props} comparisonInput={{ ...second, gene: null }} />);
  expect(api.cancelCytAssistRegionSearch).toHaveBeenCalledWith(findCytAssistRegions.mock.calls[1][1]);
  await act(async () => { finish(response); });
  view.rerender(<CytAssistComparison {...props} />);
  await waitFor(() => expect(screen.queryByLabelText("Measured region search")).toBeInTheDocument());
  expect(screen.queryByText("Inspect counts")).toBeNull();
});

it("refuses to navigate if measurements disagree with the displayed feature", async () => {
  const { props } = comparison();
  const rows = [...second.gene.rows];
  rows[0] = { ...rows[0], umi: 0 };
  render(<CytAssistComparison {...props} initialBarcode="0-0"
    comparisonInput={{ ...second, gene: { ...second.gene, rows } }} />);
  fireEvent.click(screen.getByRole("button", { name: "Find regions by expression" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(/differ from the displayed spots/);
  expect(screen.queryByText("Inspect counts")).toBeNull();
});

it("validates section revisions, feature identity, membership and distance before forwarding results", () => {
  expect(() => checkedMeasuredRegionRequest({ ...request, path: "/private" })).toThrow();
  expect(() => checkedMeasuredRegionRequest({ ...request, comparison: first.binding })).toThrow();
  expect(() => checkedMeasuredRegionRequest({ ...request, reference: { ...first.binding, input_sha256: {} } })).toThrow();
  const other = { ...first.binding, input_sha256: { ...first.binding.input_sha256, positions: "8".repeat(64) } };
  const [a, b] = response.matches;
  for (const delta of [
    { reference: other }, { barcode: "1-2" }, { query: { ...response.query, barcodes: alternate } },
    { features: [["g1", "alpha"], ...response.features.slice(0, 3)] },
    { matches: [b, a] }, { matches: [a, a] }, { eligible: 0 }, { matches: [] },
    { matches: [{ ...b, distance: 0.1 }] }, { matches: [{ ...a, distance: NaN }] },
    { matches: [{ ...a, counts: [NaN, 1, 1, 1] }] }, { matches: [{ ...a, counts: [null, 1, 1, 1] }] },
    { matches: [{ ...a, counts: [10, 0, 0, 0] }] }, { genome: "/private/genome" },
  ]) expect(() => checkedMeasuredRegionSearch({ ...response, ...delta }, request)).toThrow();
  expect(checkedMeasuredRegionSearch({ ...response, untrusted: "/private" }, request)).toEqual(response);
});
