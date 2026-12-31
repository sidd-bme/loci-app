// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ResearchWorkbench from "./ResearchWorkbench";
import type { ResearchDesktopApi, ResearchSnapshot } from "../shared/research-contracts";

let canvasContext: Record<string, ReturnType<typeof vi.fn>>;

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  window.HTMLElement.prototype.scrollIntoView = vi.fn();
  canvasContext = Object.fromEntries(
    [
      "setTransform",
      "fillRect",
      "clearRect",
      "scale",
      "drawImage",
      "beginPath",
      "moveTo",
      "lineTo",
      "closePath",
      "arc",
      "stroke",
      "fillText",
      "setLineDash",
      "save",
      "restore",
      "ellipse",
      "fill",
    ].map((name) => [name, vi.fn()]),
  );
  canvasContext.createRadialGradient = vi.fn(() => ({
    addColorStop: vi.fn(),
  }));
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
    canvasContext as unknown as CanvasRenderingContext2D,
  );
  vi.stubGlobal(
    "Image",
    class {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      naturalWidth = 64;
      naturalHeight = 48;
      private value = "";
      set src(value: string) {
        this.value = value;
        const match = value.match(/#viewer-(\d+)x(\d+)$/);
        if (match) {
          this.naturalWidth = Number(match[1]);
          this.naturalHeight = Number(match[2]);
        }
        queueMicrotask(() => this.onload?.());
      }
      get src() {
        return this.value;
      }
    },
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("ResearchWorkbench maturation workflows", () => {
  const sampleSource = {
    id: "src-1",
    name: "Specimen 1",
    path: "/images/specimen1.tif",
    sha256: "sha-1",
    metadata: {
      format: "OME-TIFF",
      geometry: { axes: "yx", unit: "um", affine: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]] },
      physical_calibration: { unit: "um" },
      dimensions: { x: 512, y: 512, c: 2, z: 1, t: 1 },
      levels: [{ index: 0, dimensions: { x: 512, y: 512, c: 2, z: 1, t: 1 } }],
      channel_names: ["DAPI", "GFP"],
    },
  };

  const sampleSource2 = {
    id: "src-2",
    name: "Specimen 2",
    path: "/images/specimen2.tif",
    sha256: "sha-2",
    metadata: {
      format: "TIFF",
      geometry: { axes: "yx", unit: "um", affine: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]] },
      physical_calibration: { unit: "um" },
      dimensions: { x: 512, y: 512, c: 1, z: 1, t: 1 },
      levels: [{ index: 0, dimensions: { x: 512, y: 512, c: 1, z: 1, t: 1 } }],
      channel_names: ["Brightfield"],
    },
  };

  const sampleResult = {
    id: "res-1",
    source_id: "src-1",
    source_sha256: "sha-1",
    kind: "cell-segmentation",
    created_at: "2026-09-14T00:00:00Z",
    revision_hash: "rev-hash-123456",
    object_count: 2,
    selection: { x: 0, y: 0, width: 512, height: 512, c: 0, z: 0, t: 0, level: 0 },
    arrays: { image: { shape: [512, 512] } },
    geometry: { axes: "yx", unit: "um", affine: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]] },
    review: { disposition: "pending" as const },
  };

  const sampleMeasurements = [
    { label: 1, measure: 124.5678, measure_unit: "um²", area: 124.5678, centroid_index: [100, 150] },
    { label: 2, measure: 248.9123, measure_unit: "um²", area: 248.9123, centroid_index: [200, 250] },
  ];

  function makeApi(initialSnapshot?: ResearchSnapshot): ResearchDesktopApi {
    const snapshot: ResearchSnapshot = initialSnapshot ?? {
      project: { title: "Maturation Study" },
      sources: [sampleSource, sampleSource2],
      results: [sampleResult],
      samples: [],
      selections: [],
      recipes: [],
      displays: [],
      jobs: [],
      operations: {},
    };
    return {
      getSnapshot: vi.fn(async () => structuredClone(snapshot)),
      execute: vi.fn(async (op, args) => {
        const req = args as Record<string, unknown>;
        const source = snapshot.sources.find((item) => item.id === req.source_id) ?? snapshot.sources[0];
        if (op === "viewer_defaults") {
          const c = source?.metadata.dimensions?.c ?? 1;
          return {
            source_id: source.id,
            source_sha256: source.sha256,
            basis: "Source acquisition range",
            channels: Array.from({ length: c }, (_, channel) => ({
              channel,
              low: 0,
              high: 255,
              gamma: 1,
              color: "#ffffff",
              opacity: 1,
              visible: true,
            })),
          };
        }
        if (op === "source_view") {
          return {
            source_id: source.id,
            source_sha256: source.sha256,
            revision: 0,
            state: null,
          };
        }
        if (op === "save_source_view") {
          return {
            source_id: source.id,
            source_sha256: source.sha256,
            revision: Number(req.expected_revision ?? 0) + 1,
            state: req.state,
          };
        }
        if (op === "source_annotations") {
          return {
            source_id: source.id,
            source_sha256: source.sha256,
            revision: 0,
            annotations: [],
            can_undo: false,
            can_redo: false,
          };
        }
        if (op === "viewer_tile") {
          return {
            image: "data:image/png;base64,viewertile#viewer-512x512",
            source_sha256: source.sha256,
            source_extent: [512, 512],
            selection: args.selection ?? { t: args.t ?? 0, z: args.z ?? 0, c: args.c ?? 0, z_stop: args.z_stop ?? null },
            projection: args.projection ?? null,
            width: 512,
            height: 512,
          };
        }
        if (op === "result") {
          const result = snapshot.results.find((item) => item.id === req.result_id);
          if (!result) throw new Error("Result page mock requires an exact fixture identity");
          return { result, measurements: sampleMeasurements };
        }
        if (op === "result_view") {
          return {
            image: "data:image/png;base64,resultview",
            measurements: sampleMeasurements,
            result_id: "res-1",
            revision_hash: "rev-hash-123456",
            axis: "z",
            index: 0,
            shape: [512, 512],
            geometry: sampleResult.geometry,
          };
        }
        if (op === "validate_recipe") {
          return { recipe: (req as { recipe: unknown }).recipe };
        }
        return {};
      }),
      reviewResult: vi.fn(async () => {}),
      exportResult: vi.fn(async () => {}),
      selectPath: vi.fn(async () => null),
      runBatchJob: vi.fn(async () => ({ batch_id: "b-1", jobs: [] })),
      cancelJob: vi.fn(async () => {}),
      exportVolumeFigure: vi.fn(async () => {}),
    } as unknown as ResearchDesktopApi;
  }

  it("marks the current image accessibly with independent active styling", async () => {
    const api = makeApi();
    render(<ResearchWorkbench api={api} onBack={vi.fn()} />);

    const specimenBtn = await screen.findByRole("button", { name: /Specimen 1/ });
    expect(specimenBtn).toHaveClass("active");
    expect(specimenBtn).toHaveAttribute("aria-current", "true");
    expect(document.querySelectorAll('button[data-source-id][aria-current="true"]')).toHaveLength(1);
  });

  it("displays quantitative summary and interactive ResultTable with keyboard navigation in Open result details tab", async () => {
    const api = makeApi();
    render(<ResearchWorkbench api={api} onBack={vi.fn()} />);

    // Switch to Info (Open result details) tab via Results group
    const resultsBtn = await screen.findByRole("button", { name: "Results" });
    fireEvent.click(resultsBtn);

    // Select the result
    const resultBtn = await screen.findByRole("button", { name: /Cell segmentation/, pressed: false });
    fireEvent.click(resultBtn);

    // Wait for the result view to load measurements
    await waitFor(() => {
      expect(screen.getByText("Quantitative summary")).toBeInTheDocument();
    });

    // Verify statistical summary card
    const objectsLabel = screen.getByText("Rows");
    expect(objectsLabel).toBeInTheDocument();
    expect(within(objectsLabel.closest(".research-stat-item")!).getByText("2")).toBeInTheDocument(); // count
    expect(screen.getByText("Mean measure")).toBeInTheDocument();
    expect(screen.getByText(/186\.74/)).toBeInTheDocument(); // (124.5678 + 248.9123) / 2
    expect(screen.getByText(/124\.57 – 248\.91/)).toBeInTheDocument(); // range

    // Preview rows are inspectable without expanding the population by default.
    fireEvent.click(screen.getByText(/^Preview rows/));
    // Verify ResultTable accessibility
    const tableRegion = screen.getByRole("region", { name: "Result measurements" });
    expect(tableRegion).toBeInTheDocument();

    const tableRows = screen.getAllByRole("row");
    expect(tableRows).toHaveLength(3);

    // Formatted numbers in cells
    expect(screen.getAllByText("124.568").length).toBeGreaterThan(0); // 3 decimals
    expect(screen.getByText("[100, 150]")).toBeInTheDocument(); // array centroid

    // Test row selection via click
    fireEvent.click(tableRows[1]);
    expect(tableRows[1]).toHaveClass("selected");
    expect(tableRows[1]).toHaveAttribute("aria-selected", "true");

    // Test keyboard navigation (ArrowDown)
    fireEvent.keyDown(tableRegion, { key: "ArrowDown" });
    await waitFor(() => {
      expect(tableRows[2]).toHaveClass("selected");
      expect(tableRows[2]).toHaveAttribute("aria-selected", "true");
    });

    // Test keyboard navigation (ArrowUp)
    fireEvent.keyDown(tableRegion, { key: "ArrowUp" });
    await waitFor(() => {
      expect(tableRows[1]).toHaveClass("selected");
      expect(tableRows[1]).toHaveAttribute("aria-selected", "true");
    });
  });

  it("gates preset recipes against channel compatibility in Analyze", async () => {
    const snapshotWithRecipe: ResearchSnapshot = {
      project: { title: "Maturation Study" },
      sources: [sampleSource2], // 1 channel
      results: [],
      samples: [],
      selections: [],
      recipes: [
        {
          id: "rec-multi-ch",
          data: {
            name: "Three-Channel Assay",
            recipe: {
              steps: [],
              measurement_channels: [0, 1, 2],
              segmentation: { method: "threshold", channel: 2, threshold: 0.5 },
              gates: [],
            },
          },
        },
      ],
      displays: [],
      jobs: [],
      operations: {},
    };
    const api = makeApi(snapshotWithRecipe);

    render(<ResearchWorkbench api={api} onBack={vi.fn()} />);

    const analyzeBtn = await screen.findByRole("button", { name: "Analyze" });
    fireEvent.click(analyzeBtn);

    // Verify preset picker is present
    const presetSelect = await screen.findByLabelText("Load saved recipe");
    expect(presetSelect).toBeInTheDocument();

    // Select the 3-channel preset on the 1-channel source
    fireEvent.change(presetSelect, { target: { value: "0" } });

    // Expect channel gating warning
    await waitFor(() => {
      expect(
        screen.getAllByText(/Preset 'Three-Channel Assay' requires channel 3, but this source only has 1 channel/i).length,
      ).toBeGreaterThan(0);
    });
  });
});
