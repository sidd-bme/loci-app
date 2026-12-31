// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  CytAssistGenePage, CytAssistSection, CytAssistSpotLookup, CytAssistView, CytAssistViewDocument,
} from "../shared/cytassist";
import type { ResearchDesktopApi, ResearchSnapshot, ResearchSource } from "../shared/research-contracts";
import { ResearchCytAssistPanel } from "./ResearchCytAssistPanel";
import { panelIssue } from "./workbench-discovery";
import { CytAssistCountReview, compareMembership } from "./CytAssistCountReview";
import type { ViewportSpotOverlay } from "./cytassist-overlay";

vi.mock("./ImageViewport", () => ({
  ImageViewport: ({ source, spotOverlay, onSpotClick }: Parameters<typeof import("./ImageViewport").ImageViewport>[0]) => {
    const spot = spotOverlay?.spots.find((item) => item.barcode === "SHARED-BC-1");
    return <div data-test-source={source.id} data-test-overlay={spotOverlay?.key}>
      <button type="button" disabled={!spot} onClick={() => spot && onSpotClick?.(spot, spot)}>Click landmark</button>
    </div>;
  },
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const source1: ResearchSource = {
  id: "1".repeat(32),
  name: "section1_tissue_hires_image.png",
  sha256: "a".repeat(64),
  source_kind: "native",
  metadata: { format: "PNG", dimensions: { x: 2000, y: 1920, z: 1, t: 1, c: 3 } },
};

const source2: ResearchSource = {
  id: "2".repeat(32),
  name: "section2_tissue_hires_image.png",
  sha256: "b".repeat(64),
  source_kind: "native",
  metadata: { format: "PNG", dimensions: { x: 2000, y: 1920, z: 1, t: 1, c: 3 } },
};

const section1: CytAssistSection = {
  id: "sec-1",
  library_id: "CytAssist_FFPE_Mouse_Brain_Rep1",
  section_id: "A1",
  sample_id: "Mouse_Brain_Coronal_1",
  space_ranger_version: "2.0.0",
  source_id: source1.id,
  source_sha256: source1.sha256,
  in_tissue_count: 2310,
  position_count: 4992,
  feature_count: 19465,
  hires_scale: 0.0825,
  spot_diameter_hires_px: 14.2,
  width: 2000,
  height: 1920,
};

const section2: CytAssistSection = {
  id: "sec-2",
  library_id: "CytAssist_FFPE_Mouse_Brain_Rep2",
  section_id: "D1",
  sample_id: "Mouse_Brain_Coronal_2",
  space_ranger_version: "2.0.0",
  source_id: source2.id,
  source_sha256: source2.sha256,
  in_tissue_count: 2235,
  position_count: 4992,
  feature_count: 19465,
  hires_scale: 0.0825,
  spot_diameter_hires_px: 14.2,
  width: 2000,
  height: 1920,
};

const snapshot: ResearchSnapshot = {
  project: { title: "Spatial brain study", project_id: "study-1" },
  sources: [source1, source2],
  results: [],
  samples: [],
  recipes: [],
  displays: [],
  selections: [],
  jobs: [],
  operations: {},
};

function makeGenePage(sectionId: string, featureId: string, symbol: string, umi1: number): CytAssistGenePage {
  return {
    state: "measured",
    feature_id: featureId,
    symbol,
    rows: [
      {
        barcode: "SHARED-BC-1",
        in_tissue: true,
        fullres_col: 1000,
        fullres_row: 500,
        x: 82.5,
        y: 41.25,
        state: "measured",
        umi: umi1,
        library_umi: sectionId === "sec-1" ? 200 : 1200,
      },
      {
        barcode: "ZERO-BC-1",
        in_tissue: true,
        fullres_col: 1200,
        fullres_row: 600,
        x: 99,
        y: 49.5,
        state: "measured",
        umi: 0,
        library_umi: sectionId === "sec-1" ? 0 : 200,
      },
      {
        barcode: "EXCL-BC-1",
        in_tissue: false,
        fullres_col: 200,
        fullres_row: 200,
        x: 16.5,
        y: 16.5,
        state: "excluded",
        umi: null,
      },
    ],
    total: 3,
    next_offset: null,
    summary: {
      positive_spots: sectionId === "sec-1" ? 2109 : 2000,
      zero_spots: sectionId === "sec-1" ? 201 : 235,
      total_umi: sectionId === "sec-1" ? 104724 : 98100,
    },
  };
}

function makeApi(overrides: Partial<ResearchDesktopApi> = {}): ResearchDesktopApi {
  return {
    createStudy: vi.fn(),
    openStudy: vi.fn(),
    getSnapshot: vi.fn(),
    addSources: vi.fn(),
    execute: vi.fn(),
    reviewResult: vi.fn(),
    exportResult: vi.fn(),
    cancelJob: vi.fn(),
    listCytAssistSections: vi.fn(async () => [section1, section2]),
    importCytAssistSection: vi.fn(async () => section1),
    searchCytAssistFeatures: vi.fn(async () => [
      { feature_id: "ENSMUSG00000070570", symbol: "Hpca" },
      { feature_id: "ENSMUSG00000099999", symbol: "Hpca" },
    ]),
    getCytAssistGene: vi.fn(async ({ id, feature_id }): Promise<CytAssistGenePage> => {
      if (feature_id === "MISSING-GENE") {
        return {
          state: "missing_feature",
          feature_id,
          symbol: null,
          rows: [],
          total: 0,
          next_offset: null,
          summary: null,
        };
      }
      return makeGenePage(id, feature_id, feature_id === "ENSMUSG00000070570" ? "Hpca" : "AltGene", id === "sec-1" ? 50 : 120);
    }),
    lookupCytAssistSpot: vi.fn(async ({ id, feature_id, barcode }): Promise<CytAssistSpotLookup> => {
      if (barcode === "SHARED-BC-1") {
        return {
          state: "measured",
          umi: id === "sec-1" ? 50 : 120,
          barcode,
          in_tissue: true,
          fullres_col: 1000,
          fullres_row: 500,
          x: 82.5,
          y: 41.25,
          feature_id,
          symbol: "Hpca",
        };
      }
      if (barcode === "ZERO-BC-1") {
        return {
          state: "measured",
          umi: 0,
          barcode,
          in_tissue: true,
          fullres_col: 1200,
          fullres_row: 600,
          x: 99,
          y: 49.5,
          feature_id,
          symbol: "Hpca",
        };
      }
      if (barcode === "EXCL-BC-1") {
        return {
          state: "excluded",
          umi: null,
          barcode,
          in_tissue: false,
          fullres_col: 200,
          fullres_row: 200,
          x: 16.5,
          y: 16.5,
          feature_id,
          symbol: "Hpca",
        };
      }
      return { state: "missing_observation", umi: null, barcode };
    }),
    ...overrides,
  };
}

describe("ResearchCytAssistPanel", () => {
  it("guides explicit import, refuses non-PNG sources, handles cancel cleanly, and imports on PNG", async () => {
    const api = makeApi({
      listCytAssistSections: vi.fn(async () => []),
      importCytAssistSection: vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce(section1),
    });
    const onOverlay = vi.fn();

    const tiffSource: ResearchSource = {
      ...source1,
      name: "fluorescence.ome.tif",
      metadata: { ...source1.metadata, format: "OME-TIFF" },
    };
    const view = render(
      <ResearchCytAssistPanel
        api={api}
        snapshot={{ ...snapshot, sources: [tiffSource] }}
        source={tiffSource}
        studyScope="study-1"
        active
        busy={false}
        clickedSpot={null}
        onActivateSource={vi.fn()}
        onOverlayChange={onOverlay}
      />,
    );
    await waitFor(() => expect(api.listCytAssistSections).toHaveBeenCalled());
    expect(screen.getByRole("alert")).toHaveTextContent(/native hires H&E PNG/i);

    view.rerender(
      <ResearchCytAssistPanel
        api={api}
        snapshot={snapshot}
        source={source1}
        studyScope="study-1"
        active
        busy={false}
        clickedSpot={null}
        onActivateSource={vi.fn()}
        onOverlayChange={onOverlay}
      />,
    );

    fireEvent.change(screen.getByLabelText("Space Ranger 2 version"), { target: { value: "2.0.0" } });
    fireEvent.change(screen.getByLabelText("CytAssist library ID"), { target: { value: "CytAssist_FFPE_Mouse_Brain_Rep1" } });
    fireEvent.change(screen.getByLabelText("CytAssist section ID"), { target: { value: "A1" } });
    fireEvent.change(screen.getByLabelText("CytAssist sample ID"), { target: { value: "Mouse_Brain_Coronal_1" } });

    // First click cancels at native dialog: form values remain intact.
    fireEvent.click(screen.getByRole("button", { name: "Choose spatial folder & H5 matrix…" }));
    await waitFor(() => expect(screen.getByText(/CytAssist import canceled/i)).toBeVisible());
    expect(screen.getByLabelText("CytAssist library ID")).toHaveValue("CytAssist_FFPE_Mouse_Brain_Rep1");

    // Second click succeeds and registers section 1.
    fireEvent.click(screen.getByRole("button", { name: "Choose spatial folder & H5 matrix…" }));
    await waitFor(() => expect(screen.getByLabelText("CytAssist active section")).toHaveValue("sec-1"));
    expect(api.importCytAssistSection).toHaveBeenLastCalledWith({
      source_id: source1.id,
      source_sha256: source1.sha256,
      library_id: "CytAssist_FFPE_Mouse_Brain_Rep1",
      section_id: "A1",
      sample_id: "Mouse_Brain_Coronal_1",
      space_ranger_version: "2.0.0",
    });
  });

  it("supports keyboard feature search with unique feature IDs, exact zero/excluded/unknown inspection, two-section switch, shared scale, and opacity slider", async () => {
    const api = makeApi();
    const onActivateSource = vi.fn();
    let latestOverlay: ViewportSpotOverlay | null = null;
    const onOverlayChange = vi.fn((value: ViewportSpotOverlay | null) => {
      latestOverlay = value;
    });

    const view = render(
      <ResearchCytAssistPanel
        api={api}
        snapshot={snapshot}
        source={source1}
        studyScope="study-1"
        active
        busy={false}
        clickedSpot={null}
        onActivateSource={onActivateSource}
        onOverlayChange={onOverlayChange}
      />,
    );

    await waitFor(() => expect(screen.getByLabelText("CytAssist active section")).toHaveValue("sec-1"));

    // Keyboard search: ArrowDown selects second Hpca duplicate symbol (unique feature_id), ArrowUp returns to ENSMUSG00000070570.
    const searchInput = screen.getByLabelText("Search gene by feature ID or symbol");
    fireEvent.change(searchInput, { target: { value: "Hpca" } });
    fireEvent.keyDown(searchInput, { key: "Enter" });
    await waitFor(() => expect(screen.getByRole("listbox", { name: "Matching CytAssist features" })).toBeVisible());
    const options = within(screen.getByRole("listbox")).getAllByRole("option");
    expect(options).toHaveLength(2);
    expect(options[0]).toHaveAttribute("data-feature-id", "ENSMUSG00000070570");
    expect(options[1]).toHaveAttribute("data-feature-id", "ENSMUSG00000099999");

    fireEvent.keyDown(searchInput, { key: "Enter" });
    await waitFor(() => expect(screen.getByText("104,724")).toBeVisible());
    expect(screen.getByText("2,109")).toBeVisible();
    expect(screen.getByText("201")).toBeVisible();
    expect(latestOverlay).not.toBeNull();
    expect(latestOverlay!.spots).toHaveLength(3);

    // Slider updates overlay opacity without re-fetching gene counts.
    const geneCallsBeforeSlider = vi.mocked(api.getCytAssistGene!).mock.calls.length;
    fireEvent.change(screen.getByLabelText("Spot overlay opacity"), { target: { value: "0.45" } });
    expect(latestOverlay!.opacity).toBeCloseTo(0.45);
    expect(vi.mocked(api.getCytAssistGene!).mock.calls.length).toBe(geneCallsBeforeSlider);

    // Switch color scale to shared max across A1 (50) and D1 (120).
    await waitFor(() =>
      expect(screen.getByRole("option", { name: /Shared max across both sections/i })).not.toBeDisabled(),
    );
    fireEvent.change(screen.getByLabelText("Spot color scale scope"), { target: { value: "shared" } });
    expect(screen.getByText(/Shared descriptive max \(A1 & D1\): 0–120 UMI/i)).toBeVisible();

    // Inspect measured zero, excluded, and unknown barcodes distinctly.
    const barcodeInput = screen.getByLabelText("Inspect spot barcode");
    fireEvent.change(barcodeInput, { target: { value: "ZERO-BC-1" } });
    fireEvent.click(screen.getByRole("button", { name: "Inspect" }));
    await waitFor(() =>
      expect(document.querySelector('[data-cytassist-inspected-state="measured"]')).toHaveAttribute("data-cytassist-inspected-umi", "0"),
    );

    fireEvent.change(barcodeInput, { target: { value: "EXCL-BC-1" } });
    fireEvent.click(screen.getByRole("button", { name: "Inspect" }));
    await waitFor(() =>
      expect(document.querySelector('[data-cytassist-inspected-state="excluded"]')).toHaveTextContent(/Excluded \(out-of-tissue\)/i),
    );

    fireEvent.change(barcodeInput, { target: { value: "UNKNOWN-BC" } });
    fireEvent.click(screen.getByRole("button", { name: "Inspect" }));
    await waitFor(() =>
      expect(document.querySelector('[data-cytassist-inspected-state="missing_observation"]')).toHaveTextContent(/Missing observation/i),
    );

    // Switch to Section 2: retains shared feature_id ENSMUSG00000070570 and requests source2 activation!
    fireEvent.click(screen.getByRole("button", { name: "View D1 on image" }));
    expect(onActivateSource).toHaveBeenCalledWith(source2.id);
    view.rerender(
      <ResearchCytAssistPanel
        api={api}
        snapshot={snapshot}
        source={source2}
        studyScope="study-1"
        active
        busy={false}
        clickedSpot={null}
        onActivateSource={onActivateSource}
        onOverlayChange={onOverlayChange}
      />,
    );
    await waitFor(() => expect(screen.getByText("98,100")).toBeVisible());
    expect(document.querySelector("[data-cytassist-panel]")).toHaveAttribute("data-cytassist-feature-id", "ENSMUSG00000070570");

    // Inspect repeated barcode SHARED-BC-1 on Section 2 shows Section 2's exact UMI (120, not Section 1's 50).
    fireEvent.change(screen.getByLabelText("Inspect spot barcode"), { target: { value: "SHARED-BC-1" } });
    fireEvent.click(screen.getByRole("button", { name: "Inspect" }));
    await waitFor(() =>
      expect(document.querySelector('[data-cytassist-inspected-section="D1"]')).toHaveAttribute("data-cytassist-inspected-umi", "120"),
    );
  });

  it("ignores stale responses during rapid gene switching and shows missing_feature clearly", async () => {
    let resolveSlow!: (value: CytAssistGenePage) => void;
    const api = makeApi({
      listCytAssistSections: vi.fn(async () => [section1]),
      getCytAssistGene: vi.fn(async ({ feature_id }): Promise<CytAssistGenePage> => {
        if (feature_id === "SLOW-GENE") {
          return new Promise<CytAssistGenePage>((resolve) => { resolveSlow = resolve; });
        }
        if (feature_id === "MISSING-GENE") {
          return {
            state: "missing_feature",
            feature_id,
            symbol: null,
            rows: [],
            total: 0,
            next_offset: null,
            summary: null,
          };
        }
        return makeGenePage("sec-1", feature_id, "FastGene", 77);
      }),
    });

    render(
      <ResearchCytAssistPanel
        api={api}
        snapshot={{ ...snapshot, sources: [source1] }}
        source={source1}
        studyScope="study-1"
        active
        busy={false}
        clickedSpot={null}
        onActivateSource={vi.fn()}
        onOverlayChange={vi.fn()}
      />,
    );
    await waitFor(() => expect(screen.getByLabelText("CytAssist active section")).toHaveValue("sec-1"));

    const input = screen.getByLabelText("Search gene by feature ID or symbol");
    // Request SLOW-GENE first, then rapidly switch to FAST-GENE.
    fireEvent.change(input, { target: { value: "SLOW-GENE" } });
    fireEvent.click(screen.getByRole("button", { name: "Load ID" }));
    fireEvent.change(input, { target: { value: "FAST-GENE" } });
    fireEvent.click(screen.getByRole("button", { name: "Load ID" }));
    await waitFor(() => expect(screen.getByText(/FastGene, FAST-GENE/)).toBeVisible());

    // Now resolve the stale SLOW-GENE response; FAST-GENE must stay displayed!
    await act(async () => {
      resolveSlow(makeGenePage("sec-1", "SLOW-GENE", "SlowGene", 999));
    });
    expect(screen.getByText(/FastGene, FAST-GENE/)).toBeVisible();
    expect(screen.queryByText(/SlowGene/)).not.toBeInTheDocument();

    // Missing feature renders explicit missing_feature state.
    fireEvent.change(input, { target: { value: "MISSING-GENE" } });
    fireEvent.click(screen.getByRole("button", { name: "Load ID" }));
    await waitFor(() =>
      expect(document.querySelector('[data-cytassist-gene-state="missing_feature"]')).toHaveTextContent(/not present in section/i),
    );
  });

  it("gates primary summary, comparison summary, overlay, and inspected spot synchronously across microtask gaps when switching sections on the same gene or switching studies", async () => {
    const sec2Resolvers: Array<(value: CytAssistGenePage) => void> = [];
    const api = makeApi({
      getCytAssistGene: vi.fn(({ id, feature_id }) => {
        if (id === "sec-2" && feature_id === "ENSMUSG00000070570") {
          return new Promise<CytAssistGenePage>((resolve) => {
            sec2Resolvers.push(resolve);
          });
        }
        return Promise.resolve(makeGenePage(id, feature_id, "Hpca", 50));
      }),
    });

    const overlays: Array<ViewportSpotOverlay | null> = [];
    const view = render(
      <ResearchCytAssistPanel
        api={api}
        snapshot={snapshot}
        source={source1}
        studyScope="study-1"
        active
        busy={false}
        clickedSpot={null}
        onActivateSource={vi.fn()}
        onOverlayChange={(value) => overlays.push(value)}
      />,
    );

    await waitFor(() => expect(screen.getByLabelText("CytAssist active section")).toHaveValue("sec-1"));

    // Load ENSMUSG00000070570 on sec-1 and inspect SHARED-BC-1 (UMI 50).
    fireEvent.change(screen.getByLabelText("Search gene by feature ID or symbol"), {
      target: { value: "ENSMUSG00000070570" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Load ID" }));
    await waitFor(() => expect(screen.getByText("104,724")).toBeVisible());

    fireEvent.change(screen.getByLabelText("Inspect spot barcode"), { target: { value: "SHARED-BC-1" } });
    fireEvent.click(screen.getByRole("button", { name: "Inspect" }));
    await waitFor(() =>
      expect(document.querySelector('[data-cytassist-inspected-section-record="sec-1"]')).toHaveAttribute("data-cytassist-inspected-umi", "50"),
    );

    // Track every DOM mutation during the switch from sec-1 to sec-2 on the SAME gene (sec-2 promise still pending!).
    const inconsistentFrames: string[] = [];
    const checkAtomicity = () => {
      const panel = document.querySelector("[data-cytassist-panel]");
      const activeSec = panel?.getAttribute("data-cytassist-active-section");
      const summary = document.querySelector("[data-cytassist-summary-section]");
      if (summary && summary.getAttribute("data-cytassist-summary-section") !== activeSec) {
        inconsistentFrames.push(`summary:${summary.getAttribute("data-cytassist-summary-section")}!=active:${activeSec}`);
      }
      const inspected = document.querySelector("[data-cytassist-inspected-section-record]");
      if (inspected && inspected.getAttribute("data-cytassist-inspected-section-record") !== activeSec) {
        inconsistentFrames.push(`inspected:${inspected.getAttribute("data-cytassist-inspected-section-record")}!=active:${activeSec}`);
      }
    };
    const observer = new MutationObserver(checkAtomicity);
    observer.observe(view.container, { attributes: true, childList: true, subtree: true });

    // Switch active section to sec-2 while sec-2 gene request is unresolved (microtask gap).
    fireEvent.change(screen.getByLabelText("CytAssist active section"), { target: { value: "sec-2" } });
    checkAtomicity();

    // Immediately (before sec-2 resolves): sec-1's summary (104,724), sec-1's inspected spot (UMI 50), and sec-1's overlay MUST NOT be shown!
    expect(screen.queryByText("104,724")).not.toBeInTheDocument();
    expect(document.querySelector("[data-cytassist-summary-section]")).toBeNull();
    expect(document.querySelector("[data-cytassist-inspected-section-record]")).toBeNull();
    expect(overlays.at(-1)).toBeNull();
    expect(inconsistentFrames).toEqual([]);

    // Now resolve sec-2's gene and rerender with source2: sec-2's exact summary and overlay appear atomically.
    view.rerender(
      <ResearchCytAssistPanel
        api={api}
        snapshot={snapshot}
        source={source2}
        studyScope="study-1"
        active
        busy={false}
        clickedSpot={null}
        onActivateSource={vi.fn()}
        onOverlayChange={(value) => overlays.push(value)}
      />,
    );
    await act(async () => {
      for (const resolve of sec2Resolvers.splice(0)) {
        resolve(makeGenePage("sec-2", "ENSMUSG00000070570", "Hpca", 120));
      }
    });
    await waitFor(() =>
      expect(document.querySelector('[data-cytassist-summary-section="sec-2"]')).toHaveTextContent("98,100"),
    );
    expect(overlays.at(-1)?.sectionRecordId).toBe("sec-2");
    expect(inconsistentFrames).toEqual([]);

    // Switching studyScope synchronously clears sections, summary, and overlay on the very first frame (before listCytAssistSections resolves).
    api.listCytAssistSections = vi.fn(() => new Promise<CytAssistSection[]>(() => {}));
    view.rerender(
      <ResearchCytAssistPanel
        api={api}
        snapshot={{ ...snapshot, project: { title: "Study 2", project_id: "study-2" } }}
        source={source2}
        studyScope="study-2"
        active
        busy={false}
        clickedSpot={null}
        onActivateSource={vi.fn()}
        onOverlayChange={(value) => overlays.push(value)}
      />,
    );
    expect(document.querySelector("[data-cytassist-summary-section]")).toBeNull();
    expect(overlays.at(-1)).toBeNull();
    observer.disconnect();
  });
});

const savedView: CytAssistView = {
  active: { id: section2.id, source_id: section2.source_id, source_sha256: section2.source_sha256 },
  comparison: { id: section1.id, source_id: section1.source_id, source_sha256: section1.source_sha256 },
  feature_id: "CaseSensitive-Feature",
  barcode: "SHARED-BC-1",
  color_transform: "log1p",
  scale_scope: "shared",
  opacity: 0.45,
  show_overlay: true,
  show_excluded: false,
};

function renderSpatialView(api: ResearchDesktopApi, initiallyActive = true) {
  const onOverlayChange = vi.fn();
  const onActivateSource = vi.fn();
  const props = {
    api, snapshot, studyScope: "study-1", busy: false, clickedSpot: null,
    onActivateSource, onOverlayChange,
  };
  const view = render(<ResearchCytAssistPanel {...props} source={source1} active={initiallyActive} />);
  return {
    ...view, onOverlayChange, onActivateSource,
    setSource: (source: ResearchSource, active = true) =>
      view.rerender(<ResearchCytAssistPanel {...props} source={source} active={active} />),
  };
}

function loadFeature(featureId: string) {
  fireEvent.change(screen.getByLabelText("Search gene by feature ID or symbol"), { target: { value: featureId } });
  fireEvent.click(screen.getByRole("button", { name: "Load ID" }));
}

function inspectedCard() {
  return document.querySelector("[data-cytassist-inspected-umi]");
}

describe("registered section split view", () => {
  function comparisonApi(overrides: Partial<ResearchDesktopApi> = {}) {
    return makeApi({
      execute: vi.fn(async (_operation, request) => {
        const image = snapshot.sources.find((item) => item.id === (request as { source_id: string }).source_id);
        return { source_id: image?.id, source_sha256: image?.sha256,
          channels: [{ channel: 0, low: 0, high: 255, gamma: 1, visible: true, color: "#ffffff" }] };
      }),
      ...overrides,
    });
  }

  it("scopes clicks and barcodes to each section and keeps comparison display changes local", async () => {
    const api = comparisonApi();
    const panel = renderSpatialView(api, true);
    await screen.findByLabelText("CytAssist active section");
    loadFeature("ENSMUSG00000070570");
    const opener = await screen.findByRole("button", { name: "Compare registered images" });
    opener.focus();
    fireEvent.click(opener);
    const dialog = await screen.findByRole("dialog", { name: "Compare spatial expression" });
    const first = within(dialog).getByRole("figure", { name: "A1" });
    const second = within(dialog).getByRole("figure", { name: "D1" });
    await waitFor(() => {
      expect(first).toHaveAttribute("data-scale-max", "50");
      expect(second).toHaveAttribute("data-scale-max", "120");
      expect(within(second).getByRole("button", { name: "Click landmark" })).toBeEnabled();
    });
    expect(first.querySelector("[data-test-source]")).toHaveAttribute("data-test-source", source1.id);
    expect(second.querySelector("[data-test-source]")).toHaveAttribute("data-test-source", source2.id);
    fireEvent.click(within(first).getByRole("button", { name: "Click landmark" }));
    fireEvent.click(within(second).getByRole("button", { name: "Click landmark" }));
    const firstSpot = within(first).getByRole("status", { name: "Spot in A1" });
    const secondSpot = within(second).getByRole("status", { name: "Spot in D1" });
    expect(firstSpot).toHaveTextContent("50 UMI");
    expect(secondSpot).toHaveTextContent("120 UMI");
    expect(first.querySelector("[data-spot-barcode]")).toHaveAttribute("data-spot-umi", "50");
    expect(second.querySelector("[data-spot-barcode]")).toHaveAttribute("data-spot-umi", "120");
    fireEvent.change(within(dialog).getByLabelText("Comparison color transform"), { target: { value: "per_10000" } });
    expect(first).toHaveAttribute("data-scale-max", "2500");
    expect(second).toHaveAttribute("data-scale-max", "1000");
    expect(first.querySelector("[data-spot-barcode]")).toHaveAttribute("data-normalized-value", "2500");
    expect(second.querySelector("[data-spot-barcode]")).toHaveAttribute("data-normalized-value", "1000");
    const empty = within(first).getByRole("textbox", { name: "Spot barcode for A1" });
    fireEvent.change(empty, { target: { value: "ZERO-BC-1" } });
    fireEvent.submit(empty.closest("form")!);
    expect(empty).toHaveValue("");
    expect(firstSpot).toHaveTextContent("ZERO-BC-1");
    expect(firstSpot).toHaveTextContent("0 UMI");
    expect(secondSpot).toHaveTextContent("120 UMI");
    expect(within(first).getByText("Undefined (zero spot library)")).toBeVisible();
    const field = within(second).getByRole("textbox", { name: "Spot barcode for D1" });
    for (const [barcode, state, umi] of [["ZERO-BC-1", "measured", "0"],
      ["EXCL-BC-1", "excluded", null], ["ABSENT", "missing_observation", null]] as const) {
      fireEvent.change(field, { target: { value: barcode } });
      fireEvent.submit(field.closest("form")!);
      const readout = second.querySelector("[data-spot-barcode]");
      expect(field).toHaveValue(state === "missing_observation" ? barcode : "");
      expect(secondSpot).toHaveTextContent(barcode);
      expect(readout).toHaveAttribute("data-spot-state", state);
      if (umi === null) expect(readout).not.toHaveAttribute("data-spot-umi");
      else expect(readout).toHaveAttribute("data-spot-umi", umi);
    }
    fireEvent.change(within(dialog).getByLabelText("Comparison color scale"), { target: { value: "shared" } });
    fireEvent.change(within(dialog).getByLabelText("Comparison color transform"), { target: { value: "log1p" } });
    expect(first).toHaveAttribute("data-scale-max", "120");
    expect(second).toHaveAttribute("data-scale-max", "120");
    expect(dialog).toHaveAttribute("data-transform", "log1p");
    fireEvent.click(within(dialog).getByRole("button", { name: "Close comparison" }));
    expect(dialog).not.toBeInTheDocument();
    expect(opener).toHaveFocus();
    expect(screen.getByLabelText("Spot color transform")).toHaveValue("linear");
    expect(screen.getByLabelText("Spot color scale scope")).toHaveValue("section");
    expect(panel.onActivateSource).not.toHaveBeenCalled();
    expect(api.lookupCytAssistSpot).not.toHaveBeenCalled();
  });

  it("drops old feature overlays during reload and distinguishes missing feature from an unavailable assay", async () => {
    const original = makeApi().getCytAssistGene!;
    const api = comparisonApi({
      getCytAssistGene: vi.fn(async (request) => {
        if (request.id === section2.id && request.feature_id === "MISSING-GENE") {
          throw new Error("Spatial input changed or is unavailable");
        }
        return original(request);
      }),
    });
    renderSpatialView(api, true);
    await screen.findByLabelText("CytAssist active section");
    loadFeature("ENSMUSG00000070570");
    fireEvent.click(await screen.findByRole("button", { name: "Compare registered images" }));
    const dialog = await screen.findByRole("dialog");
    const first = within(dialog).getByRole("figure", { name: "A1" });
    const second = within(dialog).getByRole("figure", { name: "D1" });
    await waitFor(() => expect(second.querySelector("[data-test-overlay]")).not.toBeNull());
    const search = dialog.querySelector("input[type=search]")!;
    fireEvent.click(within(dialog).getByText("Feature and section"));
    fireEvent.change(search, { target: { value: "MISSING-GENE" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Load ID" }));
    expect(dialog.querySelectorAll("[data-test-overlay]")).toHaveLength(0);
    await within(first).findByText(/absent from this section/);
    await within(second).findByText(/Assay read unavailable/);
    expect(within(dialog).getByRole("option", { name: "Shared maximum" })).toBeDisabled();
    expect(dialog.querySelectorAll("[data-test-source]")).toHaveLength(2);
  });

  it("cancels a replaced peer query and keeps the old image and results out of an offline slot", async () => {
    const section3 = {
      ...section2, id: "sec-3", section_id: "E1", source_id: "3".repeat(32),
      source_sha256: "c".repeat(64),
    };
    let finishSecond!: (page: CytAssistGenePage) => void;
    const deferredSecond = new Promise<CytAssistGenePage>((resolve) => { finishSecond = resolve; });
    const getCytAssistGene = vi.fn<NonNullable<ResearchDesktopApi["getCytAssistGene"]>>((request) =>
      request.id === section2.id ? deferredSecond :
        Promise.resolve(makeGenePage(request.id, request.feature_id, "Hpca", 50)));
    const cancelCytAssistGene = vi.fn(async () => undefined);
    const api = comparisonApi({
      listCytAssistSections: vi.fn(async () => [section1, section2, section3]),
      getCytAssistGene, cancelCytAssistGene,
    });
    renderSpatialView(api, true);
    await screen.findByLabelText("CytAssist active section");
    const featureId = "ENSMUSG00000070570";
    loadFeature(featureId);
    fireEvent.click(await screen.findByRole("button", { name: "Compare registered images" }));
    const dialog = await screen.findByRole("dialog");
    const previousRequest = getCytAssistGene.mock.calls.find(([request]) => request.id === section2.id);
    expect(previousRequest?.[1]?.lane).toBe("comparison");
    fireEvent.click(within(dialog).getByText("Feature and section"));
    fireEvent.change(within(dialog).getByLabelText("Section in comparison pane"), { target: { value: section3.id } });
    const offline = within(dialog).getByRole("figure", { name: section3.section_id });
    expect(offline).toHaveTextContent("Exact H&E image unavailable");
    expect(offline.querySelector("[data-test-source]")).toBeNull();
    expect(cancelCytAssistGene).toHaveBeenCalledWith(previousRequest?.[1]);
    await act(async () => { finishSecond(makeGenePage(section2.id, featureId, "Hpca", 120)); });
    expect(offline).not.toHaveAttribute("data-total-umi");
    expect(offline).toHaveAttribute("data-source-sha", section3.source_sha256);
    expect(within(dialog).queryByRole("figure", { name: "D1" })).not.toBeInTheDocument();
  });
});

describe("linked molecular navigation", () => {
  const section = { ...section1, input_sha256: { histology: source1.sha256, matrix: "b".repeat(64),
    positions: "c".repeat(64), scalefactors: "d".repeat(64) } };
  const location = { projectId: "study-1", section, feature: "ENSMUSG00000070570", barcode: "SHARED-BC-1" };
  const props = () => ({ snapshot, studyScope: "study-1", busy: false, clickedSpot: null, active: true,
    onActivateSource: vi.fn(), onOverlayChange: vi.fn(), source: source1, location });

  it("invalidates pending hits when a researcher changes the image in Sources", async () => {
    let finish!: (rows: { feature_id: string; symbol: string }[]) => void;
    const pending = new Promise<{ feature_id: string; symbol: string }[]>(resolve => { finish = resolve; });
    const api = makeApi({ searchCytAssistFeatures: vi.fn(() => pending) });
    const panel = { ...props(), location: undefined, api };
    const view = render(<ResearchCytAssistPanel {...panel} />);
    const input = await screen.findByLabelText("Search gene by feature ID or symbol");
    fireEvent.change(input, { target: { value: "Gene" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(api.searchCytAssistFeatures).toHaveBeenCalledOnce();
    view.rerender(<ResearchCytAssistPanel {...panel} source={source2} />);
    await act(async () => { finish([{ feature_id: "old", symbol: "Gene" }]); });
    view.rerender(<ResearchCytAssistPanel {...panel} />);
    expect(input).toHaveValue("Gene");
    expect(input).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("option", { name: /Gene.*old/ })).toBeNull();
  });

  it("drops the old highlighted gene on navigation and ignores late hits after typing", async () => {
    const hit = { feature_id: "ENSMUSG00000099999", symbol: "Other" };
    let finish!: (rows: typeof hit[]) => void;
    const pending = new Promise<typeof hit[]>(resolve => { finish = resolve; });
    const search = vi.fn().mockResolvedValueOnce([hit]).mockReturnValueOnce(pending).mockResolvedValue([]);
    const api = makeApi({ listCytAssistSections: vi.fn(async () => [section]), searchCytAssistFeatures: search });
    const panel = { ...props(), api };
    const view = render(<ResearchCytAssistPanel {...panel} />);
    await waitFor(() => expect(inspectedCard()).toHaveAttribute("data-cytassist-inspected-umi", "50"));
    const input = screen.getByLabelText("Search gene by feature ID or symbol");
    fireEvent.change(input, { target: { value: "Other" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await screen.findByRole("option", { name: /Other/ });
    view.rerender(<ResearchCytAssistPanel {...panel} location={{ ...location, barcode: "ZERO-BC-1" }} />);
    await waitFor(() => expect(input).toHaveValue(location.feature));
    expect(input).toHaveAttribute("aria-expanded", "false");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(search).toHaveBeenLastCalledWith(expect.objectContaining({ query: location.feature }));
    fireEvent.change(input, { target: { value: "Gad1" } });
    await act(async () => { finish([hit]); });
    expect(input).not.toHaveAttribute("aria-activedescendant");
    expect(screen.queryByRole("option", { name: /Other/ })).toBeNull();
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(search).toHaveBeenLastCalledWith(expect.objectContaining({ query: "Gad1" })));
    expect(api.getCytAssistGene).not.toHaveBeenCalledWith(expect.objectContaining({ feature_id: hit.feature_id }));
  });

  it("re-inspects another barcode on the same gene even when the saved view is offline", async () => {
    const api = makeApi({ listCytAssistSections: vi.fn(async () => [section]),
      getCytAssistView: vi.fn().mockRejectedValue(new Error("Saved view unavailable")) });
    const panel = { ...props(), api };
    const view = render(<ResearchCytAssistPanel {...panel} />);
    await waitFor(() => expect(inspectedCard()).toHaveAttribute("data-cytassist-inspected-umi", "50"));
    view.rerender(<ResearchCytAssistPanel {...panel} location={{ ...location, barcode: "ZERO-BC-1" }} />);
    await waitFor(() => expect(inspectedCard()).toHaveAttribute("data-cytassist-inspected-umi", "0"));
    expect(api.lookupCytAssistSpot).toHaveBeenCalledTimes(2);
    expect(panel.onOverlayChange).toHaveBeenLastCalledWith(expect.objectContaining({
      selectedBarcode: "ZERO-BC-1", revealSelection: expect.objectContaining({ barcode: "ZERO-BC-1" }),
    }));
  });

  it("honors the requested section when two sections use the same image", async () => {
    const sibling = { ...section, id: "sibling", section_id: "sibling" };
    const api = makeApi({ listCytAssistSections: vi.fn(async () => [sibling, section, section2]) });
    const panel = { ...props(), api };
    const view = render(<ResearchCytAssistPanel {...panel} source={source2} />);
    await waitFor(() => expect(panel.onActivateSource).toHaveBeenCalledWith(source1.id));
    view.rerender(<ResearchCytAssistPanel {...panel} />);
    await waitFor(() => expect(inspectedCard()).toHaveAttribute("data-cytassist-inspected-umi", "50"));
    expect(screen.getByLabelText("CytAssist active section")).toHaveValue(section.id);
  });

  it("refuses a changed matrix or a new edit before switching images", async () => {
    const api = makeApi({ listCytAssistSections: vi.fn(async () => [section]) });
    const panel = { ...props(), api };
    const view = render(<ResearchCytAssistPanel {...panel} location={{ ...location,
      section: { ...section, input_sha256: { ...section.input_sha256, matrix: "f".repeat(64) } } }} />);
    expect(await screen.findByText(/linked section changed/)).toBeVisible();
    view.rerender(<ResearchCytAssistPanel {...panel} canReveal={false} />);
    expect(await screen.findByText(/Finish the current edit/)).toBeVisible();
    expect(panel.onActivateSource).not.toHaveBeenCalled();
    expect(api.lookupCytAssistSpot).not.toHaveBeenCalled();
  });
});

describe("saved spatial views", () => {
  it("reads only on opening the tool and restores the exact section-local count and overlay settings", async () => {
    const api = makeApi({ getCytAssistView: vi.fn(async () => ({ revision: 3, view: savedView })), saveCytAssistView: vi.fn() });
    const panel = renderSpatialView(api, false);
    await screen.findByLabelText("CytAssist active section");
    expect(api.getCytAssistView).not.toHaveBeenCalled();

    panel.setSource(source1);
    await waitFor(() => expect(panel.onActivateSource).toHaveBeenCalledExactlyOnceWith(source2.id));
    expect(api.lookupCytAssistSpot).not.toHaveBeenCalled();
    panel.setSource(source2);
    await screen.findByText("Spatial view saved.");
    expect(screen.getByLabelText("CytAssist active section")).toHaveValue(section2.id);
    expect(screen.getByLabelText("Comparison CytAssist section")).toHaveValue(section1.id);
    expect(screen.getByLabelText("Search gene by feature ID or symbol")).toHaveValue(savedView.feature_id);
    expect(screen.getByLabelText("Inspect spot barcode")).toHaveValue(savedView.barcode);
    expect(api.getCytAssistGene).toHaveBeenCalledWith(expect.objectContaining({
      id: section2.id, feature_id: savedView.feature_id,
    }));
    expect(api.lookupCytAssistSpot).toHaveBeenCalledExactlyOnceWith({
      id: section2.id, feature_id: savedView.feature_id, barcode: savedView.barcode,
    });
    expect(inspectedCard()).toHaveAttribute("data-cytassist-inspected-umi", "120");
    expect(panel.onOverlayChange).toHaveBeenLastCalledWith(expect.objectContaining({
      sectionRecordId: section2.id, opacity: 0.45, selectedBarcode: savedView.barcode,
      key: expect.stringMatching(/:log1p:120:measured:0\.45:SHARED-BC-1$/),
    }));
    expect(api.saveCytAssistView).not.toHaveBeenCalled();
    panel.setSource(source2, false);
    panel.setSource(source2);
    expect(api.getCytAssistView).toHaveBeenCalledTimes(1);
  });

  it("keeps deliberate selection and typing while the stored view read is pending", async () => {
    let resolveView!: (value: CytAssistViewDocument) => void;
    const api = makeApi({
      getCytAssistView: vi.fn(() => new Promise<CytAssistViewDocument>(resolve => { resolveView = resolve; })),
      saveCytAssistView: vi.fn(),
    });
    const panel = renderSpatialView(api);
    await screen.findByLabelText("CytAssist active section");
    fireEvent.change(screen.getByLabelText("CytAssist active section"), { target: { value: section2.id } });
    panel.setSource(source2);
    loadFeature("Different-gene");
    fireEvent.change(screen.getByLabelText("Inspect spot barcode"), { target: { value: "typing-a-barcode" } });

    await act(async () => resolveView({
      revision: 2, view: { ...savedView, active: savedView.comparison!, comparison: null },
    }));
    expect(panel.onActivateSource).toHaveBeenCalledExactlyOnceWith(source2.id);
    expect(screen.getByLabelText("CytAssist active section")).toHaveValue(section2.id);
    expect(screen.getByLabelText("Search gene by feature ID or symbol")).toHaveValue("Different-gene");
    expect(screen.getByLabelText("Inspect spot barcode")).toHaveValue("typing-a-barcode");
    expect(api.lookupCytAssistSpot).not.toHaveBeenCalled();
    expect(api.saveCytAssistView).not.toHaveBeenCalled();
    expect(screen.getByText("Spatial view has unsaved changes.")).toBeVisible();
  });

  it.each(["active", "comparison"] as const)("rejects a stale %s binding before source activation or assay queries", async (slot) => {
    const invalid = { ...savedView, [slot]: { ...savedView[slot], source_sha256: "f".repeat(64) } };
    const api = makeApi({ getCytAssistView: vi.fn(async () => ({ revision: 3, view: invalid })), saveCytAssistView: vi.fn() });
    const panel = renderSpatialView(api);
    expect(await screen.findByText(/Saved spatial view is stale/)).toBeVisible();
    expect(panel.onActivateSource).not.toHaveBeenCalled();
    expect(api.getCytAssistGene).not.toHaveBeenCalled();
    expect(api.lookupCytAssistSpot).not.toHaveBeenCalled();
  });

  it("reports an offline saved view without showing stale assay results", async () => {
    const api = makeApi({
      getCytAssistView: vi.fn(async () => ({ revision: 3, view: savedView })),
      saveCytAssistView: vi.fn(),
      getCytAssistGene: vi.fn().mockRejectedValue(new Error("Assay originals unavailable")),
      lookupCytAssistSpot: vi.fn().mockRejectedValue(new Error("Assay originals unavailable")),
    });
    const panel = renderSpatialView(api);
    await waitFor(() => expect(panel.onActivateSource).toHaveBeenCalledWith(source2.id));
    panel.setSource(source2);
    expect(await screen.findByText(/Saved spatial view is offline/)).toBeVisible();
    expect(inspectedCard()).toBeNull();
    expect(panel.onOverlayChange).toHaveBeenLastCalledWith(null);
    expect(screen.getByRole("button", { name: "Save spatial view" })).toBeDisabled();
  });

  it("rereads a revisited gene from originals and suppresses prior counts when the assay is offline", async () => {
    const getCytAssistGene = vi.fn()
      .mockResolvedValueOnce(makeGenePage(section1.id, "First-gene", "First", 50))
      .mockResolvedValueOnce(makeGenePage(section1.id, "Second-gene", "Second", 99))
      .mockResolvedValueOnce(makeGenePage(section1.id, "First-gene", "Reread", 51))
      .mockRejectedValueOnce(new Error("Assay originals unavailable"));
    const api = makeApi({ listCytAssistSections: vi.fn(async () => [section1]), getCytAssistGene });
    const panel = renderSpatialView(api);
    await screen.findByLabelText("CytAssist active section");
    loadFeature("First-gene");
    await screen.findByText("First, First-gene");
    loadFeature("Second-gene");
    await screen.findByText("Second, Second-gene");
    loadFeature("First-gene");
    await screen.findByText("Reread, First-gene");
    fireEvent.click(screen.getByRole("button", { name: "Load ID" }));
    await screen.findByText("Assay originals unavailable");
    expect(getCytAssistGene).toHaveBeenCalledTimes(4);
    expect(screen.queryByLabelText("Active section gene summary")).not.toBeInTheDocument();
    expect(panel.onOverlayChange).toHaveBeenLastCalledWith(null);
  });

  it("shows the range in use when the peer lacks a feature and requires a section choice before saving", async () => {
    let resolvePeer!: (value: CytAssistGenePage) => void;
    const pending = new Promise<CytAssistGenePage>(resolve => { resolvePeer = resolve; });
    const saveCytAssistView = vi.fn().mockRejectedValue(new Error("Test stopped at save"));
    const api = makeApi({
      getCytAssistView: vi.fn().mockResolvedValue({ revision: 0, view: null }),
      saveCytAssistView,
      getCytAssistGene: vi.fn(async ({ id, feature_id }) => id === section2.id && feature_id === "Single"
        ? pending : makeGenePage(id, feature_id, feature_id, id === section1.id ? 50 : 120)),
    });
    renderSpatialView(api);
    await screen.findByLabelText("CytAssist active section");
    loadFeature("Pair");
    await waitFor(() => expect(screen.getByRole("option", { name: /Shared max across/ })).toBeEnabled());
    fireEvent.change(screen.getByLabelText("Spot color scale scope"), { target: { value: "shared" } });
    expect(screen.getByText(/Shared descriptive max .*0–120/)).toBeVisible();
    loadFeature("Single");
    await screen.findByText(/while the comparison loads/);
    const scope = screen.getByLabelText("Spot color scale scope");
    expect(scope).toHaveValue("section");
    expect(screen.getByText(/Section A1 max: 0–50/)).toBeVisible();
    const save = screen.getByRole("button", { name: "Save spatial view" });
    expect(save).toBeDisabled();
    await act(async () => resolvePeer({ state: "missing_feature", feature_id: "Single", symbol: null,
      rows: [], total: 0, next_offset: null, summary: null }));
    expect(scope).toHaveValue("section");
    expect(screen.getByText(/This feature is missing from D1/)).toBeVisible();
    expect(screen.getByRole("option", { name: /Shared max across/ })).toBeDisabled();
    expect(save).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: /Keep this section/ }));
    expect(save).toBeEnabled();
    expect(saveCytAssistView).not.toHaveBeenCalled();
    expect(screen.queryByText(/This feature is missing from D1/)).toBeNull();
  });

  it("saves only by explicit click and keeps edits through a revision conflict and a delayed save", async () => {
    let rejectSave!: (error: Error) => void;
    let resolveSave!: (value: CytAssistViewDocument) => void;
    const getCytAssistView = vi.fn()
      .mockResolvedValueOnce({ revision: 0, view: null })
      .mockResolvedValueOnce({ revision: 1, view: savedView });
    const saveCytAssistView = vi.fn()
      .mockImplementationOnce(() => new Promise((_, reject) => { rejectSave = reject; }))
      .mockImplementationOnce(() => new Promise(resolve => { resolveSave = resolve; }));
    const api = makeApi({ getCytAssistView, saveCytAssistView });
    renderSpatialView(api);
    await screen.findByLabelText("CytAssist active section");
    fireEvent.change(screen.getByLabelText("Comparison CytAssist section"), { target: { value: "" } });
    loadFeature("Selected-feature");
    const save = screen.getByRole("button", { name: "Save spatial view" });
    await waitFor(() => expect(save).toBeEnabled());
    expect(saveCytAssistView).not.toHaveBeenCalled();

    const firstDraft = {
      ...savedView, active: savedView.comparison!, comparison: null, feature_id: "Selected-feature", barcode: null,
      show_excluded: true, color_transform: "linear", scale_scope: "section", opacity: 0.75,
    } satisfies CytAssistView;
    fireEvent.click(save);
    expect(save).toBeDisabled();
    expect(saveCytAssistView).toHaveBeenCalledExactlyOnceWith({ expected_revision: 0, view: firstDraft });
    fireEvent.change(screen.getByLabelText("Spot overlay opacity"), { target: { value: "0.45" } });
    await act(async () => rejectSave(new Error("Revision conflict")));

    await screen.findByText(/Save conflict/);
    expect(screen.getByLabelText("CytAssist active section")).toHaveValue(section1.id);
    expect(screen.getByLabelText("Comparison CytAssist section")).toHaveValue("");
    expect(screen.getByLabelText("Spot overlay opacity")).toHaveValue("0.45");
    expect(saveCytAssistView).toHaveBeenCalledTimes(1);
    fireEvent.click(save);
    const secondDraft = { ...firstDraft, opacity: 0.45 };
    expect(saveCytAssistView).toHaveBeenLastCalledWith({ expected_revision: 1, view: secondDraft });
    fireEvent.change(screen.getByLabelText("Spot overlay opacity"), { target: { value: "0.60" } });
    await act(async () => resolveSave({ revision: 2, view: secondDraft }));
    expect(screen.getByLabelText("Spot overlay opacity")).toHaveValue("0.6");
    expect(screen.getByText("Spatial view has unsaved changes.")).toBeVisible();
    expect(save).toBeEnabled();
  });
});

function regionFixture() {
  const feature = "ENSMUSG00000070570";
  const annotation = {
    annotation_id: "9".repeat(32),
    region_sha256: "c".repeat(64),
    annotation_revision: 1,
    kind: "rectangle",
    label: "Tissue corner",
    coordinate_space: "level0-pixel-edges",
    z: 0, t: 0, area: 150, length: 50, unit: "px", point_count: 4,
    points: [{ x: 80, y: 40 }, { x: 90, y: 40 }, { x: 90, y: 55 }, { x: 80, y: 55 }],
  } as const;
  const region: import("../shared/cytassist-region").CytAssistRegionDescriptor = {
    ...annotation, points: [...annotation.points],
  };
  const data: import("../shared/cytassist-region").CytAssistRegionEvaluation = {
    id: section1.id, library_id: section1.library_id, section_id: section1.section_id,
    sample_id: section1.sample_id, source_id: source1.id, source_sha256: source1.sha256,
    feature_id: feature, symbol: "Hpca", state: "measured",
    inclusion_rule: "spot_center_inside_or_on_boundary",
    coordinate_mapping: "fullres (column,row) * hires_scale -> hires (x,y)",
    region,
    summary: { position_count: 3, selected_position_count: 1, selected_in_tissue_count: 1,
      positive_spots: 1, zero_spots: 0, selected_excluded_count: 0, not_selected_count: 2,
      not_selected_in_tissue_count: 1, not_selected_excluded_count: 1, total_umi: 50 },
    rows: [{ barcode: "SHARED-BC-1", x: 82.5, y: 41.25, fullres_col: 1000, fullres_row: 500,
      array_row: 0, array_col: 0, in_tissue: true, in_region: true, on_boundary: false,
      umi: 50, state: "measured", selection_state: "selected_measured" }],
  };
  return { data, region, feature };
}

it("identifies the required registered PNG before an image is open", () => {
  expect(panelIssue("Spatial expression", false, false, 1)).toContain("tissue_hires_image.png");
  expect(panelIssue("Spatial expression", true, false, 1)).toBeNull();
});

it.each([1, 2])("selects only the returned drawing at its exact revision (%s)", async revision => {
  const { data, region, feature } = regionFixture();
  const api = makeApi({
    listCytAssistRegions: vi.fn(async () => ({
      id: section1.id, source_id: source1.id, source_sha256: source1.sha256,
      coordinate_space: "level0-pixel-edges" as const, annotation_revision: 1,
      regions: [region], saved_counts: [],
    })),
    getCytAssistRegion: vi.fn(async () => data),
    exportCytAssistRegion: vi.fn(async () => null),
  });
  render(<ResearchCytAssistPanel api={api} snapshot={snapshot} studyScope="study-1" busy={false}
    source={source1} clickedSpot={null} active onActivateSource={vi.fn()} onOverlayChange={vi.fn()}
    drawnRegion={{ id: region.annotation_id, revision }} />);
  await screen.findByRole("option", { name: "Tissue corner, rectangle" });
  const select = screen.getByLabelText("CytAssist tissue region");
  expect(select).toHaveValue(revision === 1 ? region.annotation_id : "");
  if (revision === 1) {
    loadFeature(feature);
    await screen.findByText("Region raw UMI sum");
    fireEvent.change(select, { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Reload regions" }));
    await screen.findByRole("option", { name: "Tissue corner, rectangle" });
    expect(select).toHaveValue("");
  }
});

it("finds a spot swap even with equal totals and rejects changes in the underlying measurement", () => {
  const { data } = regionFixture();
  const replacement = { ...data.rows[0], barcode: "ANOTHER-1", x: 99, fullres_col: 1200 };
  expect(compareMembership(data, { ...data, rows: [replacement] })).toEqual({
    entered: [replacement], left: data.rows, retained: [],
  });
  expect(compareMembership(data, { ...data, feature_id: "another-feature" })).toBeNull();
  expect(compareMembership(data, { ...data, source_sha256: "b".repeat(64) })).toBeNull();
  expect(compareMembership(data, { ...data, rows: [{ ...data.rows[0], umi: 51 }] })).toBeNull();
});

it("ignores a pending region after the frame changes and clears counts on annotation reload", async () => {
  const { data, region, feature } = regionFixture();
  const evaluation = { promise: null as Promise<import("../shared/cytassist-region").CytAssistRegionEvaluation> | null };
  const list = vi.fn(async () => ({
    id: section1.id, source_id: source1.id, source_sha256: source1.sha256,
    coordinate_space: "level0-pixel-edges" as const, annotation_revision: 1, regions: [region],
  }));
  const api = makeApi({
    listCytAssistRegions: list,
    getCytAssistRegion: vi.fn(async () => evaluation.promise ?? data),
    exportCytAssistRegion: vi.fn(async () => null),
  });
  const view = renderSpatialView(api);
  const chooseRegion = async () => {
    const option = await screen.findByRole("option", { name: "Tissue corner, rectangle" });
    fireEvent.change(option.closest("select")!, { target: { value: region.annotation_id } });
  };
  await screen.findByLabelText("Search gene by feature ID or symbol");
  loadFeature(feature);
  let resolve!: (value: typeof data) => void;
  evaluation.promise = new Promise((done) => { resolve = done; });
  await chooseRegion();
  await waitFor(() => expect(api.getCytAssistRegion).toHaveBeenCalledOnce());

  view.setSource(source2);
  await act(async () => resolve(data));
  expect(screen.queryByText("Region raw UMI sum")).toBeNull();
  expect(view.onOverlayChange.mock.calls.flat().some((overlay) => overlay?.regionAnnotationId)).toBe(false);

  evaluation.promise = null;
  view.setSource(source1);
  await chooseRegion();
  expect(await screen.findByText("Region raw UMI sum")).toBeVisible();
  await waitFor(() => expect(view.onOverlayChange).toHaveBeenLastCalledWith(expect.objectContaining({
    regionAnnotationId: region.annotation_id,
    spots: expect.arrayContaining([expect.objectContaining({ barcode: "SHARED-BC-1", inRegion: true })]),
  })));
  const current = { ...region, annotation_revision: 2, region_sha256: "d".repeat(64) };
  list.mockResolvedValueOnce({
    id: section1.id, source_id: source1.id, source_sha256: source1.sha256,
    coordinate_space: "level0-pixel-edges", annotation_revision: 2, regions: [current],
  });
  fireEvent.click(screen.getByRole("button", { name: "Reload regions" }));
  expect(screen.queryByText("Region raw UMI sum")).toBeNull();
  expect(await screen.findByText("Source annotations changed. Choose a current region to evaluate it again.")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Export region counts" })).toBeNull();
  expect(view.onOverlayChange).toHaveBeenLastCalledWith(expect.objectContaining({ regionAnnotationId: null }));
});

it.each([
  { off: true, reverse: false }, { off: false, reverse: false },
  { off: true, reverse: true }, { off: false, reverse: true },
])("withholds a change without measured coverage (excluded-only=$off, saved=$reverse)", ({ off, reverse }) => {
  const { data } = regionFixture();
  const empty = structuredClone(data);
  empty.rows = off ? [{
    ...data.rows[0], barcode: "OFF-BC-1", in_tissue: false, state: "excluded",
    selection_state: "selected_excluded", umi: null,
  }] : [];
  empty.summary = { ...data.summary!, selected_position_count: Number(off), selected_in_tissue_count: 0,
    selected_excluded_count: Number(off), positive_spots: 0, not_selected_count: 3 - Number(off),
    not_selected_in_tissue_count: 2, not_selected_excluded_count: 1 - Number(off), total_umi: 0 };
  const [saved, current] = reverse ? [empty, data] : [data, empty];
  render(<CytAssistCountReview result={saved} comparison={current} changes={compareMembership(saved, current)}
    barcode={null} onInspect={vi.fn()} disabled={false} spotList={[null, vi.fn()]} />);
  const totals = screen.getByLabelText("Raw UMI comparison");
  expect(totals).toHaveTextContent(reverse ? "Saved No measured spots" : "Current No measured spots");
  expect(totals).toHaveTextContent(`0 measured, ${Number(off)} excluded`);
  expect(totals).toHaveTextContent("Change Unavailable");
  expect(totals).toHaveTextContent("1 measured, 0 excluded");
  const summary = screen.getByText("Comparison summary").closest("details")!;
  expect(summary).toHaveTextContent("Change unavailable");
  expect(summary).not.toHaveTextContent(/Change [-+]50|\b0 raw UMIs/);
  expect(empty.summary.total_umi).toBe(0);
  if (off) expect(screen.getByRole("button", { name: /Excluded only/ })).toBeVisible();
});

it("returns from Annotate to the saved count, compares a different ID and inspects a measured zero", async () => {
  const { data, region, feature } = regionFixture();
  const ref = { annotation_id: region.annotation_id, annotation_revision: 1, region_sha256: region.region_sha256,
    count_sha256: "d".repeat(64) };
  const original = { ...data, count_sha256: ref.count_sha256 };
  const redrawn = { ...region, annotation_id: "e".repeat(32), annotation_revision: 3, region_sha256: "f".repeat(64),
    points: region.points.map(({ x, y }) => ({ x: x + 10, y })) };
  const revised = { ...data, region: redrawn, count_sha256: "9".repeat(64),
    summary: { ...data.summary!, positive_spots: 0, zero_spots: 1, total_umi: 0 },
    rows: [{ ...data.rows[0], barcode: "ZERO-BC-1", x: 99, y: 49.5, fullres_col: 1200, fullres_row: 600, umi: 0 }] };
  let document: CytAssistViewDocument = { revision: 0, view: null };
  let changed = false;
  const api = makeApi({
    getCytAssistView: vi.fn(async () => document),
    saveCytAssistView: vi.fn(async ({ view, expected_revision }) =>
      (document = { revision: expected_revision + 1, view })),
    listCytAssistRegions: vi.fn(async () => ({
      id: section1.id, source_id: source1.id, source_sha256: source1.sha256,
      coordinate_space: "level0-pixel-edges" as const, annotation_revision: changed ? 3 : 1,
      regions: [changed ? redrawn : region],
      saved_counts: document.view ? [{ ...ref, feature_id: feature, label: region.label, symbol: "Hpca" }] : [],
    })),
    getCytAssistRegion: vi.fn(async (req) => req.annotation_id === redrawn.annotation_id ? revised : original),
    exportCytAssistRegion: vi.fn(async () => null),
  });
  const view = renderSpatialView(api);
  await screen.findByRole("option", { name: "Tissue corner, rectangle" });
  loadFeature(feature);
  const picker = () => screen.getByLabelText("CytAssist tissue region");
  fireEvent.change(picker(), { target: { value: region.annotation_id } });
  const save = await screen.findByRole("button", { name: "Save count & view" });
  await waitFor(() => expect(save).toBeEnabled());
  fireEvent.click(save);
  fireEvent.click(screen.getByText("Inspect 1 position"));
  await waitFor(() => expect(screen.getByLabelText("Saved count")).toHaveValue(ref.count_sha256));
  const members = await screen.findByText("Inspect 1 position");
  expect(members.closest("details")).toHaveAttribute("open");
  expect(screen.getByRole("button",{name:"Inspect spot SHARED-BC-1"})).toBeEnabled();
  expect(document.view?.region).toEqual(ref);
  expect(screen.getByRole("button", { name: "Review saved count" })).toBeEnabled();
  expect((screen.getByLabelText("Saved count") as HTMLSelectElement).selectedOptions?.[0]?.textContent).toContain(feature);
  view.setSource(source1, false);
  changed = true;
  view.setSource(source1, true);
  await screen.findByRole("option", { name: "Tissue corner, rectangle" });
  expect(picker()).toHaveValue("");
  expect(screen.getByLabelText("Saved count")).toHaveValue(ref.count_sha256);
  fireEvent.change(picker(), { target: { value: redrawn.annotation_id } });
  const zero = await screen.findByRole("button", { name: "Inspect spot ZERO-BC-1" });
  expect(screen.getByRole("button", { name: "Entered 1 0 UMIs" })).toHaveAttribute("aria-pressed", "true");
  expect(zero).toHaveTextContent("0 UMI");
  fireEvent.click(zero);
  await waitFor(() => expect(inspectedCard()).toHaveAttribute("data-cytassist-inspected-umi", "0"));
  expect(view.onOverlayChange).toHaveBeenLastCalledWith(expect.objectContaining({
    selectedBarcode: "ZERO-BC-1", regionBoundary: region.points, comparisonBoundary: redrawn.points,
    spots: expect.arrayContaining([expect.objectContaining({ barcode: "ZERO-BC-1", change: "entered" }),
      expect.objectContaining({ barcode: "SHARED-BC-1", change: "left" })]),
  }));
  fireEvent.click(screen.getByRole("button", { name: "Left 1 −50 UMIs" }));
  expect(screen.getByRole("button", { name: "Inspect spot SHARED-BC-1" })).toHaveTextContent("50 UMI");
  const totals = screen.getByLabelText("Raw UMI comparison");
  expect(totals).toHaveTextContent("Current 0 1 measured, 0 excluded");
  expect(totals).toHaveTextContent("Change -50");
  expect(screen.getByText("Comparison summary").closest("details")).toHaveTextContent("Change -50 raw UMIs");
  fireEvent.click(screen.getByRole("button", { name: "Export current region" }));
  expect(api.exportCytAssistRegion).toHaveBeenCalledWith({
    id: section1.id, source_id: source1.id, source_sha256: source1.sha256, feature_id: feature,
    annotation_id: redrawn.annotation_id, annotation_revision: redrawn.annotation_revision, region_sha256: redrawn.region_sha256,
  });
  await waitFor(() => expect(screen.getByRole("button", { name: "Export saved count" })).toBeEnabled());
  expect(screen.getByLabelText("Saved count")).toHaveValue(ref.count_sha256);
  fireEvent.click(screen.getByRole("button", { name: "Export saved count" }));
  expect(api.exportCytAssistRegion).toHaveBeenCalledWith(expect.objectContaining(ref));
  view.unmount();
  renderSpatialView(api);
  await waitFor(() => expect(screen.getByLabelText("Saved count")).toHaveValue(ref.count_sha256));
  expect(await screen.findByText("Region raw UMI sum")).toBeVisible();
  expect(screen.getByText("Inspect 1 position").closest("details")).not.toHaveAttribute("open");
  expect(api.getCytAssistRegion).toHaveBeenLastCalledWith({ id: section1.id, feature_id: feature, ...ref });
  loadFeature("Other-gene");
  expect(screen.queryByText("Region raw UMI sum")).toBeNull();
});
