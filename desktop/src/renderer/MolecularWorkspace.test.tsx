// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { MolecularWindowApi, MolecularStudy } from "../shared/molecular";
import type { AnnData, Observation, Xenium } from "../shared/molecular";
import type { CytAssistGeneRequest, CytAssistSection } from "../shared/cytassist";
import type { LoadedCytAssistGene } from "./cytassist-overlay";
import { AnnDataView, mapSection } from "./AnnDataView";
import { inside } from "./MolecularPlot";
import { MolecularWorkspace } from "./MolecularWorkspace";
import { XeniumView } from "./XeniumView";

vi.mock("./CytAssistComparison", () => ({
  SectionImage: ({ overlay }: Parameters<typeof import("./CytAssistComparison").SectionImage>[0]) =>
    <div data-testid="spots" data-selected={overlay?.selectedBarcode} data-barcodes={overlay?.spots.map(s => s.barcode).join(",")}/>,
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const header = { name: "test", token: "token", sha256: "a".repeat(64) };
const obs: Observation = { id: "first", sample: "A", library: "a", section: "one", barcode: "shared" };
const observations = [obs, { ...obs, id: "second", library: "b", section: "two", sample: "B" }];

it("maps reused barcodes to one measured section, retaining zeros and rejecting identity drift", () => {
  const section = { id: "s", source_id: "img", source_sha256: header.sha256, library_id: "a",
    section_id: "one", sample_id: "A" } as CytAssistSection;
  const gene = { sectionRecordId: "s", sourceId: "img", sourceSha256: header.sha256, state: "measured",
    rows: [{ barcode: "shared", state: "measured", umi: 0 }] } as LoadedCytAssistGene;
  const mapped = mapSection(observations, section, gene);
  expect([...mapped.rows]).toEqual([["shared", 0]]);
  expect(mapped.spots.get("shared")?.umi).toBe(0);
  expect(() => mapSection([{ ...obs, sample: "B" }], section, gene)).toThrow(/Sample/);
  expect(() => mapSection([{ ...obs, section: "two" }], section, gene)).toThrow(/No observations/);
  expect(() => mapSection([{ ...obs, section: null }], section, gene, [
    section, { ...section, id: "s2", section_id: "two" },
  ])).toThrow(/multiple sections/);
  expect(() => mapSection([...observations, obs], section, gene)).toThrow(/twice/);
  expect(() => mapSection([{ ...obs, barcode: "missing" }], section, gene)).toThrow(/off tissue/);
  expect(() => mapSection(observations, section, { ...gene, sourceSha256: "b" })).toThrow();
});

it("uses inclusive point centres for brushes in either direction", () => {
  expect(inside([2,3], [[5,5],[2,1]])).toBe(true);
  expect(inside([1.99,3], [[2,1],[5,5]])).toBe(false);
});

function linkedFile() {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  const rows = [...observations, ...Array.from({ length: 12 }, (_, i) =>
    ({ ...obs, id: "extra-" + i, barcode: "code-" + i }))];
  const data: AnnData = { ...header, kind: "anndata", matrices: ["X", "layers/counts"], observations: rows,
    features: [{ id: "g1", label: "First" }, { id: "g2", label: "Next gene" }], raw_features: [],
    embeddings: { X_pca: rows.map((_, i) => [Math.min(i, 2), 0]) } };
  const snapshot: MolecularStudy = {
    project: { project_id: "study", title: "Study" },
    sources: observations.map(o => ({ id: o.id, name: o.id, sha256: header.sha256, metadata: { shape: [40, 40] } })),
    sections: observations.map(o => ({ id: o.section, section_id: o.section, library_id: o.library, sample_id: o.sample,
      source_id: o.id, source_sha256: header.sha256, width: 40, height: 40, spot_diameter_hires_px: 1 } as CytAssistSection)),
  };
  const api = {
    readMarker: async ({ matrix, feature }: { matrix: string; feature: string }) =>
      rows.map((_, i) => i + (matrix === "X" ? 0 : 10) + (feature === "g1" ? 0 : 20)),
    getCytAssistGene: async ({ id, feature_id }: CytAssistGeneRequest) => {
      const spots = rows.filter(o => o.section === id).reverse().map(({ barcode }, i) => ({
        barcode, state: "measured", in_tissue: true, umi: 0, x: i, y: 1, fullres_col: i, fullres_row: 1,
      }));
      return { state: "measured", feature_id, rows: spots, total: spots.length, next_offset: null, symbol: null,
        summary: { positive_spots: 0, zero_spots: spots.length, total_umi: 0 } };
    },
  } as unknown as MolecularWindowApi;
  return { api, data, snapshot };
}

// The reused barcode is at x=16 in A and x=180 in B. All other A rows lie at x=344.
async function brushFromCenter(right: number) {
  const canvas = await screen.findByLabelText(/X_pca embedding/) as HTMLCanvasElement;
  canvas.getBoundingClientRect = () => new DOMRect(0, 0, 360, 360);
  canvas.setPointerCapture = vi.fn();
  fireEvent.pointerDown(canvas, { button: 0, isPrimary: true, clientX: 160, clientY: 150 });
  fireEvent.pointerUp(canvas, { isPrimary: true, clientX: right, clientY: 210 });
}

const change = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

it("projects the original brush onto each section and returns to the focused page across marker changes", async () => {
  const { container } = render(<AnnDataView {...linkedFile()}/>);
  await brushFromCenter(355);
  expect(screen.getByText("13 selected")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Next" }));
  change("Link tissue", "two");
  expect(await screen.findByText("1 of 13 selected mapped")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "second, X = 1, 0 raw UMIs" }));
  change("Matrix", "layers/counts");
  expect(await screen.findByText("layers/counts = 11")).toBeVisible();
  fireEvent.click(screen.getByRole("combobox", { name: "Feature" }));
  fireEvent.click(screen.getByRole("option", { name: /g2/ }));
  expect(await screen.findByText("layers/counts = 31")).toBeVisible();
  expect(screen.getByTestId("spots")).toHaveAttribute("data-selected", "shared");
  change("Link tissue", "one");
  expect(await screen.findByText("12 of 13 selected mapped")).toBeVisible();
  expect(screen.getByTestId("spots")).not.toHaveAttribute("data-selected");
  expect(screen.getByTestId("spots").dataset.barcodes?.split(",")).toEqual(
    Array.from({ length: 12 }, (_, i) => "code-" + (11 - i)));
  expect(container.querySelectorAll("[data-observation]")).toHaveLength(12);
  expect(container.querySelector("[data-selected-observation]")).toBeNull();
  expect(screen.getAllByRole("cell").map(td => td.textContent)).toEqual(["A", "12", "0", "37.5"]);
  change("Link tissue", "");
  expect(screen.getByText("13–13 of 13")).toBeVisible();
  expect(screen.getByRole("button", { name: "second, layers/counts = 31" })).toHaveAttribute("aria-pressed", "true");
});

it("keeps empty intersections empty, including a reused barcode, and clears search and selection independently", async () => {
  const { container } = render(<AnnDataView {...linkedFile()}/>);
  await brushFromCenter(200);
  change("Find observation or barcode", "second");
  fireEvent.click(screen.getByText("second"));
  change("Link tissue", "one");
  expect(await screen.findByText("0 of 1 selected mapped")).toBeVisible();
  expect(screen.getByText("No selected observations map to this section.")).toBeVisible();
  expect(screen.getByTestId("spots")).toHaveAttribute("data-barcodes", "");
  expect(screen.getByTestId("spots")).not.toHaveAttribute("data-selected");
  expect(container.querySelector("[data-observation], [data-selected-observation], tbody tr")).toBeNull();
  change("Link tissue", "two");
  expect(await screen.findByText("1 of 1 selected mapped")).toBeVisible();
  expect(screen.getByRole("searchbox")).toHaveValue("second");
  expect(screen.getByTestId("spots")).toHaveAttribute("data-selected", "shared");
  change("Link tissue", "");
  fireEvent.click(screen.getByRole("button", { name: "Clear selection" }));
  expect(screen.getByRole("searchbox")).toHaveValue("second");
  expect(container.querySelectorAll("[data-observation]")).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
  expect(screen.getByText("14 matches")).toBeVisible();
  expect(screen.getByRole("searchbox")).toHaveFocus();
  expect(screen.getByRole("button", { name: "second, X = 1" })).toHaveAttribute("aria-pressed", "true");
});

it("keeps a brush containing no points distinct from clearing the brush", async () => {
  render(<AnnDataView {...linkedFile()}/>);
  await brushFromCenter(170);
  change("Link tissue", "two");
  expect(await screen.findByText("0 of 0 selected mapped")).toBeVisible();
  expect(screen.getByText("The selection is empty.")).toBeVisible();
  expect(screen.getByTestId("spots")).toHaveAttribute("data-barcodes", "");
  fireEvent.click(screen.getByText("Clear selection"));
  expect(screen.getByTestId("spots")).toHaveAttribute("data-barcodes", "shared");
  expect(screen.getByText("second")).toBeVisible();
});

it("invalidates a link when a refresh makes even an unbrushed observation ambiguous", async () => {
  const { api, data, snapshot } = linkedFile();
  data.observations = data.observations.map(o => o.id === "first" ? { ...o, section: null } : o);
  const { rerender } = render(<AnnDataView api={api} data={data} snapshot={snapshot}/>);
  await brushFromCenter(200);
  change("Link tissue", "one");
  await screen.findByText("0 of 1 selected mapped");
  const sibling = { ...snapshot.sections[0], id: "another", section_id: "another" };
  rerender(<AnnDataView api={api} data={data} snapshot={{ ...snapshot, sections: [...snapshot.sections, sibling] }}/>);
  expect(screen.queryByText("0 of 1 selected mapped")).toBeNull();
  expect(await screen.findByRole("alert")).toHaveTextContent("multiple sections");
  fireEvent.click(screen.getByText("Continue without tissue"));
  expect(screen.getByText("1 selected")).toBeVisible();
  expect(screen.getByText("second")).toBeVisible();
});

it("retains sample context until a study find targets another sample, then isolates the next file", async () => {
  const { api, data, snapshot } = linkedFile();
  let find!: () => void;
  const workspace = { ...api, comparisons: async () => null, onSectionRead: vi.fn(), onDetached: vi.fn(),
    onFind: (listener: () => void) => { find = listener; return () => {}; },
    choose: vi.fn().mockResolvedValueOnce(data).mockResolvedValue({ ...data, token: "new", name: "New file" }),
    study: async () => ({ ...snapshot }) };
  const { container } = render(<MolecularWorkspace api={workspace}/>);
  await screen.findByText("14 matches");
  change("Sample", "B");
  change("Link tissue", "one");
  expect(await screen.findByText("0 matches")).toBeVisible();
  expect(screen.getByLabelText("Sample")).toHaveValue("B");
  expect(screen.getByTestId("spots")).toHaveAttribute("data-barcodes", "");
  change("Link tissue", "");
  expect(screen.getByLabelText("Sample")).toHaveValue("B");
  await brushFromCenter(200);
  change("Find observation or barcode", "second");
  snapshot.find = { section: "one", observation: "first", feature: "g2" };
  await act(async () => find());
  expect(await screen.findByText("X = 20")).toBeVisible();
  expect(screen.getByRole("searchbox")).toHaveValue("");
  expect(screen.queryByText("Clear selection")).toBeNull();
  expect(container.querySelector("[data-selected-observation]")).toHaveAttribute("data-selected-observation", "first");
  await brushFromCenter(355);
  expect(screen.getByText("Clear selection")).toBeVisible();
  delete snapshot.find;
  fireEvent.click(screen.getByRole("button", { name: "Open file…" }));
  await screen.findByText("New file");
  expect(await screen.findByText("14 matches")).toBeVisible();
  expect(screen.getByLabelText("Link tissue")).toHaveValue("");
  expect(screen.queryByText("Clear selection")).toBeNull();
});

it("does not display an earlier feature response for a duplicate label", async () => {
  let finish!: (values: number[]) => void;
  const readMarker = vi.fn().mockReturnValueOnce(new Promise(resolve => { finish = resolve; })).mockResolvedValueOnce([0, 9]);
  const data: AnnData = { ...header, kind: "anndata", matrices: ["X"], embeddings: {}, observations,
    features: [{ id: "id1", label: "same" }, { id: "id2", label: "same" }], raw_features: [] };
  render(<AnnDataView data={data} api={{ readMarker } as unknown as MolecularWindowApi} snapshot={null}/>);
  fireEvent.click(screen.getByRole("combobox", { name: "Feature" }));
  fireEvent.click(screen.getByRole("option", { name: /id2/ }));
  const first = await screen.findByRole("button", { name: /first, X = 0/ });
  await act(async () => finish([71, 73]));
  expect(first).toBeInTheDocument();
  fireEvent.click(first);
  expect(screen.getByText("X = 0")).toBeVisible();
  expect(screen.queryByText("71")).toBeNull();
});

it("prefers an exact feature ID over a matching label and preserves unusual IDs", async () => {
  const readMarker = vi.fn().mockResolvedValue([0, 9]);
  const data: AnnData = { ...header, kind: "anndata", matrices: ["X"], embeddings: {},
    observations: [{ ...obs, id: "spot" }, { ...obs, id: "spot " }],
    features: [{ id: "other", label: "marker" }, { id: "marker ", label: "same" },
      { id: "marker", label: "same" }], raw_features: [] };
  const { container } = render(<AnnDataView data={data} api={{ readMarker } as unknown as MolecularWindowApi} snapshot={null}/>);
  const picker = screen.getByRole("combobox", { name: "Feature" });
  for (const id of ["marker", "marker "]) {
    fireEvent.click(picker);
    fireEvent.change(picker, { target: { value: id } });
    fireEvent.keyDown(picker, { key: "Enter" });
    expect(readMarker).toHaveBeenLastCalledWith(expect.objectContaining({ feature: id }));
  }
  expect(container.querySelector(".mol-picker small")?.textContent).toBe('"marker "');
  const row = await screen.findByRole("button", { name: '"spot ", X = 9' });
  expect(row.firstElementChild?.textContent).toBe('"spot "');
  fireEvent.click(row);
  expect(container.querySelector(".mol-detail strong")?.textContent).toBe('"spot "');
  expect(container.querySelector(".mol-detail")).toHaveAttribute("data-selected-observation", "spot ");
});

it("distinguishes zero from outside, nearby and subthreshold molecules and uses the calibrated crop origin", () => {
  const cell = { x: 20, y: 30, width: 100, height: 100, clipped: false, edge: false, png: "iVBOR" };
  const data: Xenium = { ...header, kind: "xenium", version: "test", pixel_size: 0.25, pixels_per_um: 4,
    features: [{ id: "gene", label: "Mbp", kind: "Gene Expression", counts: [[0,1]] }],
    cells: [{ ...cell, id: "C1" }, { ...cell, id: "C2" }],
    molecules: [["T",0,0,9,12,0,20], ["U",0,-1,6,8,1,40], ["V",0,1,10,11,2,19]] };
  const { container } = render(<XeniumView data={data}/>);
  expect(container.querySelector("circle.counted")).toHaveAttribute("cx", "16");
  expect(container.querySelector("circle.counted")).toHaveAttribute("cy", "18");
  fireEvent.click(screen.getByRole("button", { name: "C2, 0 counted" }));
  expect(container.querySelector("circle.counted")).toBeNull();
  expect(container.querySelector("circle.low")).toBeNull();
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(container.querySelector("circle.low")!);
  expect(screen.getByRole("button", { name: "Detections" })).toHaveAttribute("aria-pressed", "true");
  fireEvent.click(screen.getByRole("button", { name: "Cells" }));
  expect(screen.getByRole("button", { name: "Cells" })).toHaveAttribute("aria-pressed", "true");
  fireEvent.click(screen.getByRole("button", { name: "Detections" }));
  expect(container.querySelector("[data-molecule]")).toHaveAttribute("data-molecule", "V");
  expect(screen.getByText("Below Q20 (excluded)")).toBeVisible();
  expect(screen.getByText("Mbp (0 counted)")).toBeVisible();
  expect(container.querySelectorAll("circle.other, circle.outside")).toHaveLength(2);
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "C2" } });
  fireEvent.click(container.querySelector("circle.outside")!);
  expect(screen.queryByRole("button", { name: /Show cell/ })).toBeNull();
  fireEvent.click(container.querySelector("circle.other")!);
  fireEvent.click(screen.getByRole("button", { name: "Show cell C1" }));
  expect(screen.getByRole("button", { name: "C1, 1 counted" })).toHaveAttribute("aria-pressed", "true");
  expect(container.querySelector("[data-molecule]")).toHaveAttribute("data-molecule", "T");
  expect(container.querySelector("circle.counted")).toHaveAttribute("data-transcript", "T");
  expect(screen.getByRole("searchbox")).toHaveValue("");
});

it("compares the same original cells, sorting without changing the active dots or losing measured zeros", () => {
  const cell = { x: 0, y: 0, width: 20, height: 20, clipped: false, edge: false, png: "iVBOR" };
  const data: Xenium = { ...header, kind: "xenium", version: "test", pixel_size: 0.25, pixels_per_um: 4,
    features: [{ id: "A", label: "First", kind: "Gene Expression", counts: [[0, 1]] },
      { id: "B", label: "Second", kind: "Gene Expression", counts: [[1, 1]] }],
    cells: [{ ...cell, id: "C1" }, { ...cell, id: "C2" }],
    molecules: [["first-dot", 0, 0, 1, 2, 0, 20], ["second-dot", 1, 1, 1, 2, 0, 24]] };
  const { container } = render(<XeniumView data={data}/>);
  fireEvent.click(screen.getByRole("button", { name: "Next" }));
  fireEvent.click(screen.getByRole("button", { name: "Compare counts" }));
  fireEvent.click(screen.getByRole("combobox", { name: "Compare with" }));
  expect(within(screen.getByRole("listbox")).getAllByRole("option")).toHaveLength(1);
  fireEvent.click(screen.getByRole("option", { name: /Second/ }));
  const secondSort = screen.getByRole("button", { name: "Sort by Second count" });
  expect(secondSort).toHaveAttribute("title", "Second (B)");
  fireEvent.click(secondSort);
  expect(secondSort).toHaveAttribute("aria-pressed", "true");
  expect(secondSort).toHaveTextContent("Second↓");
  expect(container.querySelector("[data-cell]")).toHaveAttribute("data-cell", "C2");
  expect(screen.getByRole("button", { name: "C1, First 1, Second 0" })).toHaveAttribute("aria-pressed", "true");
  expect(container.querySelector("[data-molecule]")).toHaveAttribute("data-molecule", "first-dot");
  fireEvent.click(screen.getByRole("button", { name: "View Second" }));
  expect(screen.getByRole("button", { name: "C1, Second 0, First 1" })).toHaveAttribute("aria-pressed", "true");
  expect(container.querySelector("circle.counted, [data-molecule]")).toBeNull();
  expect(container.querySelectorAll("circle.other")).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Remove comparison" }));
  expect(screen.getByRole("button", { name: "C1, 0 counted" })).toBeVisible();
});

it("hides values for an unavailable tissue link and recovers without closing the file", async () => {
  const data: AnnData = { ...header, kind: "anndata", matrices: ["X"], embeddings: {}, observations,
    features: [{ id: "gene", label: "Mbp" }], raw_features: [] };
  const section = { id: "s", source_id: "offline", section_id: "one", library_id: "a" };
  const api = { readMarker: async () => [0, 9],
    getCytAssistGene: vi.fn() };
  const snapshot = { project: { project_id: "study" }, sources: [], sections: [section] } as unknown as MolecularStudy;
  render(<AnnDataView data={data} api={api as unknown as MolecularWindowApi} snapshot={snapshot}/>);
  fireEvent.change(await screen.findByRole("combobox", { name: "Link tissue" }), { target: { value: "s" } });
  expect(await screen.findByRole("alert")).toHaveTextContent("Relink");
  expect(screen.queryByText("first")).toBeNull();
  expect(api.getCytAssistGene).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Continue without tissue" }));
  expect(await screen.findByText("first")).toBeVisible();
  expect(screen.queryByRole("alert")).toBeNull();
});

it("requires an explicit marker when the same label has a different ID on the raw axis", async () => {
  const data: AnnData = { ...header, kind: "anndata", matrices: ["X", "raw/X"], embeddings: {}, observations,
    features: [{ id: "gene-a", label: "Mbp" }], raw_features: [{ id: "gene-b", label: "Mbp" }] };
  const api = { readMarker: vi.fn().mockResolvedValueOnce([0, 9]).mockResolvedValue([4, 5]) };
  render(<AnnDataView data={data} api={api as unknown as MolecularWindowApi} snapshot={null}/>);
  fireEvent.click(await screen.findByText("first"));
  expect(screen.getByText("X = 0")).toBeVisible();
  fireEvent.change(screen.getByLabelText("Matrix"), { target: { value: "raw/X" } });
  expect(await screen.findByRole("alert")).toHaveTextContent("gene-a");
  expect(screen.queryByText("X = 0")).toBeNull();
  expect(api.readMarker).toHaveBeenCalledTimes(1);
  const picker = screen.getByRole("combobox", { name: "Feature" });
  expect(picker).toHaveValue("");
  fireEvent.click(picker);
  fireEvent.click(screen.getByRole("option", { name: /gene-b/ }));
  expect(await screen.findByText("raw/X = 4")).toBeVisible();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(api.readMarker).toHaveBeenLastCalledWith({ token: "token", matrix: "raw/X", feature: "gene-b" });
});

it("keeps the current matrix and its values when a study gene is on another axis", async () => {
  const data: AnnData = { ...header, kind: "anndata", matrices: ["X", "raw/X"], embeddings: {}, observations,
    features: [{ id: "first", label: "Mbp" }], raw_features: [{ id: "second", label: "Mbp" }] };
  const api = { readMarker: vi.fn(async () => [0, 9]), getCytAssistGene: vi.fn() };
  const snapshot = { project: { project_id: "study" }, sources: [],
    sections: [{ id: "s", section_id: "one", library_id: "a" }],
    find: { observation: "first", section: "s", feature: "second" } } as unknown as MolecularStudy;
  render(<AnnDataView data={data} api={api as unknown as MolecularWindowApi} snapshot={snapshot}/>);
  expect(await screen.findByRole("alert")).toHaveTextContent("missing from this matrix");
  expect(screen.getByRole("combobox", { name: "Matrix" })).toHaveValue("X");
  expect(api.getCytAssistGene).not.toHaveBeenCalled();
  expect(api.readMarker).toHaveBeenCalledExactlyOnceWith({ token: "token", matrix: "X", feature: "first" });
});
