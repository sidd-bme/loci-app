// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type {
  ResearchDesktopApi,
  ResearchResult,
  ResearchSource,
} from "../shared/research-contracts";
import {
  STARDIST2D_DEFAULT_NMS_THRESH,
  STARDIST2D_DEFAULT_PROB_THRESH,
  assertStarDist2DRequest,
  boundedPilotSelection,
  checkedStarDist2DPreview,
  checkedStarDist2DResult,
  stardist2DTarget,
  type StarDist2DPreviewResult,
} from "../shared/stardist2d";
import { StarDist2DPanel } from "./StarDist2DPanel";

afterEach(cleanup);

const source: ResearchSource = {
  id: "a".repeat(32),
  sha256: "b".repeat(64),
  name: "DSB nuclei plane",
  source_kind: "native",
  metadata: {
    selected_series: 0,
    axes: "TCZYX",
    dimensions: { t: 2, c: 2, z: 3, y: 512, x: 640, s: 1 },
    sample_semantics: "none",
    channel_dtypes: ["uint8", "uint16"],
    channel_names: ["DAPI", "GFP"],
  },
};

const selection = { level: 0, t: 0, c: 0, z: 0, x: 0, y: 0, width: 640, height: 512 };
const fullTarget = {
  source_id: source.id,
  source_sha256: source.sha256,
  series: 0,
  selection,
  prob_thresh: STARDIST2D_DEFAULT_PROB_THRESH,
  nms_thresh: STARDIST2D_DEFAULT_NMS_THRESH,
};
const pilotTarget = {
  ...fullTarget,
  selection: boundedPilotSelection(selection),
};
const previewOutput: StarDist2DPreviewResult = {
  source_id: source.id,
  source_sha256: source.sha256,
  series: 0,
  preview_overlay: "data:image/png;base64,iVBORw0KGgo=",
  object_count: 14,
  foreground_pixels: 8120,
  selection: pilotTarget.selection,
  stardist2d: {
    model_id: "stardist-2d-versatile-fluo",
    model_version: "2D_versatile_fluo · stardist-models v0.1",
    output_sha256: "e".repeat(64),
    parameters: {
      prob_thresh: STARDIST2D_DEFAULT_PROB_THRESH,
      nms_thresh: STARDIST2D_DEFAULT_NMS_THRESH,
      percentile_window: [3, 57],
      n_tiles: [1, 1],
    },
  },
};
const savedResult: ResearchResult = {
  schema: "loci.research-result/v1",
  id: "c".repeat(32),
  source_id: source.id,
  source_sha256: source.sha256,
  kind: "stardist-nuclei-2d",
  created_at: "now",
  revision_hash: "d".repeat(64),
  object_count: 48,
  selection,
  arrays: { labels: { shape: [512, 640] } },
};

it("validates native 2D plane requests, pilot crops, previews and saved results", () => {
  expect(stardist2DTarget(source, selection)).toEqual(fullTarget);
  expect(stardist2DTarget(source, selection, { pilot: true })).toEqual(pilotTarget);
  expect(pilotTarget.selection).toEqual({
    level: 0,
    t: 0,
    c: 0,
    z: 0,
    x: 192,
    y: 128,
    width: 256,
    height: 256,
  });
  expect(typeof stardist2DTarget({ ...source, derivation: {} }, selection)).toBe("string");
  expect(typeof stardist2DTarget(source, { ...selection, z_stop: 2 })).toBe("string");
  expect(typeof stardist2DTarget(source, { ...selection, width: 31 })).toBe("string");
  expect(typeof stardist2DTarget(source, selection, { prob_thresh: 0 })).toBe("string");
  expect(() => assertStarDist2DRequest({ ...fullTarget, path: "/forged.zip" })).toThrow();
  expect(() => assertStarDist2DRequest({ ...fullTarget, nms_thresh: 1 })).toThrow();
  expect(checkedStarDist2DPreview(previewOutput, pilotTarget)).toEqual(previewOutput);
  expect(() => checkedStarDist2DPreview(previewOutput, { ...pilotTarget, source_sha256: "1".repeat(64) })).toThrow();
  expect(() => checkedStarDist2DPreview(previewOutput, { ...pilotTarget, nms_thresh: 0.5 })).toThrow();
  expect(() =>
    checkedStarDist2DPreview({ ...previewOutput, preview_overlay: "http://evil" }, pilotTarget),
  ).toThrow();
  expect(checkedStarDist2DResult(savedResult, fullTarget)).toEqual(savedResult);
  expect(() =>
    checkedStarDist2DResult({ ...savedResult, arrays: { labels: { shape: [640, 512] } } }, fullTarget),
  ).toThrow();
});

it("supports shared runtime detection, explicit checkpoint download, pilot preview, run, review and edit", async () => {
  const initial = {
    platform_supported: true,
    runtime_ready: true,
    runtime_shared: true,
    model_ready: false,
    ready: false,
  };
  const api = {
    stardist2dStatus: vi.fn().mockResolvedValue(initial),
    setupStarDist2D: vi.fn().mockResolvedValue({ ...initial, model_ready: true, ready: true }),
    cancelStarDist2DDownload: vi.fn().mockResolvedValue(true),
    getSnapshot: vi.fn().mockResolvedValue({ jobs: [] }),
    cancelJob: vi.fn().mockResolvedValue({}),
  } as unknown as ResearchDesktopApi;
  const onPreview = vi.fn().mockResolvedValue(previewOutput);
  const onRun = vi.fn().mockResolvedValue(savedResult);
  const onInspect = vi.fn().mockResolvedValue(undefined);
  const onEdit = vi.fn().mockResolvedValue(undefined);

  render(
    <StarDist2DPanel
      api={api}
      source={source}
      selection={selection}
      busy={false}
      selected={null}
      onChannel={vi.fn()}
      onPlane={vi.fn()}
      onPreview={onPreview}
      onRun={onRun}
      onInspect={onInspect}
      onEdit={onEdit}
    />,
  );

  await screen.findByText("Shared StarDist CPU environment registered");
  const runBtn = screen.getByRole("button", { name: "Run and save nuclear labels" });
  expect(runBtn).toBeDisabled();

  fireEvent.click(screen.getByRole("button", { name: "Download checkpoint (5.1 MiB)" }));
  await screen.findByText("Shared StarDist CPU environment registered. Checkpoint verified.");
  expect(api.setupStarDist2D).toHaveBeenCalledWith("download");
  expect(runBtn).toBeDisabled();

  fireEvent.click(screen.getByRole("checkbox", { name: /contains 2D nuclear fluorescence/i }));
  fireEvent.click(screen.getByRole("button", { name: "Preview pilot crop" }));
  await screen.findByText(/14 candidate nuclei/);
  expect(onPreview).toHaveBeenCalledWith(pilotTarget, expect.stringMatching(/^stardist2d-preview:/));
  expect(screen.getByRole("img", { name: /14 candidate nuclei/i })).toHaveAttribute(
    "src",
    previewOutput.preview_overlay,
  );
  const threshold = screen.getByLabelText("Probability threshold");
  fireEvent.change(threshold, { target: { value: "" } });
  expect(screen.getByLabelText("Probability threshold")).toBe(threshold);
  expect(screen.queryByRole("region", { name: "StarDist 2D preview" })).toBeNull();
  expect(runBtn).toBeDisabled();
  fireEvent.change(threshold, { target: { value: String(STARDIST2D_DEFAULT_PROB_THRESH) } });
  const preview = screen.getByRole("button", { name: "Preview pilot crop" });
  fireEvent.click(preview);
  await screen.findByRole("img", { name: /14 candidate nuclei/i });
  onPreview.mockRejectedValueOnce(new Error("Preview interrupted."));
  fireEvent.click(preview);
  await screen.findByRole("alert");
  expect(screen.queryByRole("region", { name: "StarDist 2D preview" })).toBeNull();

  fireEvent.click(runBtn);
  await screen.findByText(/48 nuclear instances/);
  expect(onRun).toHaveBeenCalledWith(fullTarget, expect.stringMatching(/^stardist2d-run:/));

  fireEvent.click(screen.getByRole("button", { name: "Review & inspect labels" }));
  await waitFor(() => expect(onInspect).toHaveBeenCalledExactlyOnceWith(savedResult));
  fireEvent.click(screen.getByRole("button", { name: "Edit labels" }));
  await waitFor(() => expect(onEdit).toHaveBeenCalledExactlyOnceWith(savedResult));
});

it("cancels an active StarDist 2D inference job through cancelJob", async () => {
  let rejectRun!: (reason?: unknown) => void;
  let capturedKey = "";
  const api = {
    stardist2dStatus: vi.fn().mockResolvedValue({
      platform_supported: true,
      runtime_ready: true,
      runtime_shared: false,
      model_ready: true,
      ready: true,
    }),
    getSnapshot: vi.fn(async () => ({
      jobs: [{ id: "job-2d", operation: "stardist2d_segment", request_key: capturedKey, state: "running" }],
    })),
    cancelJob: vi.fn().mockResolvedValue({}),
  } as unknown as ResearchDesktopApi;
  const onRun = vi.fn(
    (_request, key: string) =>
      new Promise<ResearchResult | null>((_resolve, reject) => {
        capturedKey = key;
        rejectRun = reject;
      }),
  );

  render(
    <StarDist2DPanel
      api={api}
      source={source}
      selection={selection}
      busy={false}
      selected={null}
      onChannel={vi.fn()}
      onPlane={vi.fn()}
      onPreview={vi.fn()}
      onRun={onRun}
      onInspect={vi.fn()}
      onEdit={vi.fn()}
    />,
  );

  await screen.findByText("StarDist CPU environment registered. Checkpoint verified.");
  fireEvent.click(screen.getByRole("checkbox", { name: /contains 2D nuclear fluorescence/i }));
  fireEvent.click(screen.getByRole("button", { name: "Run and save nuclear labels" }));
  fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(api.cancelJob).toHaveBeenCalledExactlyOnceWith("job-2d"));
  rejectRun(new Error("StarDist 2D inference was cancelled"));
  await screen.findByText(/cancelled/i);
});
