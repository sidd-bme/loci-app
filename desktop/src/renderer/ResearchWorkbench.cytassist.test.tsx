// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CytAssistGenePage, CytAssistSection, CytAssistSpotLookup } from "../shared/cytassist";
import type { ResearchDesktopApi, ResearchSnapshot, ResearchSource } from "../shared/research-contracts";
import ResearchWorkbench from "./ResearchWorkbench";

let canvasContext: Record<string, ReturnType<typeof vi.fn>>;

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    callback(0);
    return 1;
  });
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  canvasContext = Object.fromEntries(
    [
      "setTransform", "fillRect", "drawImage", "beginPath", "moveTo", "lineTo",
      "closePath", "arc", "stroke", "fillText", "setLineDash", "save", "restore", "ellipse", "fill",
    ].map((name) => [name, vi.fn()]),
  );
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
    canvasContext as unknown as CanvasRenderingContext2D,
  );
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    if (this.matches(".image-viewport > canvas") || this.classList?.contains("image-viewport")) {
      return {
        left: 0, top: 0, right: 400, bottom: 300, width: 400, height: 300,
        x: 0, y: 0, toJSON: () => ({}),
      } as DOMRect;
    }
    return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
  });
  Object.defineProperty(HTMLElement.prototype, "setPointerCapture", { configurable: true, value: vi.fn() });
  Object.defineProperty(HTMLElement.prototype, "releasePointerCapture", { configurable: true, value: vi.fn() });
  vi.stubGlobal("Image", class {
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    naturalWidth = 400;
    naturalHeight = 300;
    private value = "";
    set src(value: string) {
      this.value = value;
      queueMicrotask(() => this.onload?.());
    }
    get src() { return this.value; }
  });
});

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(HTMLElement.prototype, "setPointerCapture");
  Reflect.deleteProperty(HTMLElement.prototype, "releasePointerCapture");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const png1: ResearchSource = {
  id: "1".repeat(32),
  name: "section1_hires.png",
  sha256: "a".repeat(64),
  source_kind: "native",
  metadata: {
    format: "PNG",
    sample_semantics: "RGB",
    dimensions: { x: 400, y: 300, z: 1, t: 1, c: 3 },
    levels: [{ index: 0, dimensions: { x: 400, y: 300, z: 1, t: 1, c: 3 } }],
  },
};

const png2: ResearchSource = {
  id: "2".repeat(32),
  name: "section2_hires.png",
  sha256: "b".repeat(64),
  source_kind: "native",
  metadata: {
    format: "PNG",
    sample_semantics: "RGB",
    dimensions: { x: 400, y: 300, z: 1, t: 1, c: 3 },
    levels: [{ index: 0, dimensions: { x: 400, y: 300, z: 1, t: 1, c: 3 } }],
  },
};

const sec1: CytAssistSection = {
  id: "sec-1",
  library_id: "CytAssist_FFPE_Mouse_Brain_Rep1",
  section_id: "A1",
  sample_id: "Mouse_Brain_1",
  space_ranger_version: "2.0.0",
  source_id: png1.id,
  source_sha256: png1.sha256,
  in_tissue_count: 1,
  position_count: 1,
  feature_count: 1,
  hires_scale: 0.1,
  spot_diameter_hires_px: 20,
  width: 400,
  height: 300,
};

const sec2: CytAssistSection = {
  ...sec1,
  id: "sec-2",
  library_id: "CytAssist_FFPE_Mouse_Brain_Rep2",
  section_id: "D1",
  sample_id: "Mouse_Brain_2",
  source_id: png2.id,
  source_sha256: png2.sha256,
};

function makeWorkbenchApi(): ResearchDesktopApi {
  const snapshot: ResearchSnapshot = {
    project: { title: "CytAssist Brain Study", project_id: "cytassist-study-1" },
    sources: [png1, png2],
    results: [],
    samples: [],
    recipes: [],
    displays: [],
    selections: [],
    jobs: [],
    operations: {},
  };
  return {
    createStudy: vi.fn(async () => snapshot),
    openStudy: vi.fn(async () => snapshot),
    getSnapshot: vi.fn(async () => snapshot),
    addSources: vi.fn(async () => snapshot),
    reviewResult: vi.fn(),
    exportResult: vi.fn(),
    cancelJob: vi.fn(),
    execute: vi.fn(async (operation: string, request: Record<string, unknown>) => {
      const source = request.source_id === png2.id ? png2 : png1;
      if (operation === "viewer_defaults") {
        return {
          source_id: source.id,
          source_sha256: source.sha256,
          channels: [{ channel: 0, low: 0, high: 255, gamma: 1, opacity: 1, visible: true, color: "#ffffff" }],
          basis: "native-rgb",
        };
      }
      if (operation === "source_view") {
        return { source_id: source.id, source_sha256: source.sha256, revision: 0, state: null };
      }
      if (operation === "save_source_view") {
        return {
          source_id: source.id,
          source_sha256: source.sha256,
          revision: Number(request.expected_revision ?? 0) + 1,
          state: request.state,
        };
      }
      if (operation === "source_annotations") {
        return { source_id: source.id, source_sha256: source.sha256, revision: 0, annotations: [], can_undo: false, can_redo: false };
      }
      if (operation === "viewer_tile") {
        return {
          image: "data:image/png;base64,overview",
          source_sha256: source.sha256,
          source_extent: [400, 300],
          selection: { t: 0, z: 0, c: 0, level: 0, x: 0, y: 0, width: 400, height: 300 },
          projection: null,
        };
      }
      return {};
    }),
    listCytAssistSections: vi.fn(async () => [sec1, sec2]),
    importCytAssistSection: vi.fn(async () => sec1),
    searchCytAssistFeatures: vi.fn(async () => [{ feature_id: "ENSMUSG00000070570", symbol: "Hpca" }]),
    getCytAssistGene: vi.fn(async ({ id, feature_id }): Promise<CytAssistGenePage> => ({
      state: "measured",
      feature_id,
      symbol: "Hpca",
      rows: [
        {
          barcode: "AAACAAGTATCTCCCA-1",
          in_tissue: true,
          fullres_col: 2000,
          fullres_row: 1500,
          x: 200,
          y: 150,
          state: "measured",
          umi: id === "sec-1" ? 88 : 13,
        },
      ],
      total: 1,
      next_offset: null,
      summary: { positive_spots: 1, zero_spots: 0, total_umi: id === "sec-1" ? 88 : 13 },
    })),
    lookupCytAssistSpot: vi.fn(async ({ id, feature_id, barcode }): Promise<CytAssistSpotLookup> => ({
      state: "measured",
      umi: id === "sec-1" ? 88 : 13,
      barcode,
      in_tissue: true,
      fullres_col: 2000,
      fullres_row: 1500,
      x: 200,
      y: 150,
      feature_id,
      symbol: "Hpca",
    })),
  };
}

describe("ResearchWorkbench CytAssist spatial expression end-to-end", () => {
  it("opens Spatial expression from normal desktop, overlays registered spots on hires H&E PNG, inspects clicked spot, and switches sections retaining feature ID", async () => {
    const api = makeWorkbenchApi();
    render(<ResearchWorkbench api={api} onBack={vi.fn()} />);

    // Wait for the native H&E PNG viewport to become ready.
    const viewport = await screen.findByLabelText("Image viewer: section1_hires.png");
    await waitFor(() => expect(viewport).toHaveAttribute("data-prepared", "true"));

    // Navigate from normal research desktop: Analyze -> Spatial expression.
    fireEvent.click(screen.getByRole("button", { name: "Analyze" }));
    fireEvent.click(screen.getByRole("combobox", { name: "Analyze tool" }));
    fireEvent.click(screen.getByRole("option", { name: "Spatial expression" }));

    await waitFor(() => expect(screen.getByLabelText("CytAssist active section")).toHaveValue("sec-1"));

    // Query and load ENSMUSG00000070570.
    const search = screen.getByLabelText("Search gene by feature ID or symbol");
    fireEvent.change(search, { target: { value: "ENSMUSG00000070570" } });
    fireEvent.click(screen.getByRole("button", { name: "Load ID" }));

    await waitFor(() => expect(viewport).toHaveAttribute("data-spot-count", "1"));
    expect(viewport).toHaveAttribute("data-spot-diameter-px", "20");

    // Click the centered spot at (200, 150) on the actual ImageViewport canvas.
    const canvas = screen.getByLabelText("Source image and bound annotations");
    fireEvent.pointerDown(canvas, { pointerId: 1, button: 0, clientX: 200, clientY: 150 });
    fireEvent.pointerUp(canvas, { pointerId: 1, button: 0, clientX: 200, clientY: 150 });

    await waitFor(() =>
      expect(document.querySelector('[data-cytassist-inspected-barcode="AAACAAGTATCTCCCA-1"]')).toHaveAttribute("data-cytassist-inspected-umi", "88"),
    );

    // Switch to Section 2 (D1): opens section2_hires.png and retains shared feature_id ENSMUSG00000070570.
    fireEvent.click(screen.getByRole("button", { name: "View D1 on image" }));
    const viewport2 = await screen.findByLabelText("Image viewer: section2_hires.png");
    await waitFor(() => expect(viewport2).toHaveAttribute("data-prepared", "true"));
    await waitFor(() => expect(viewport2).toHaveAttribute("data-spot-count", "1"));
    expect(document.querySelector("[data-cytassist-panel]")).toHaveAttribute("data-cytassist-feature-id", "ENSMUSG00000070570");
  });
});
