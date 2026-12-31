// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type {
  ResearchDesktopApi,
  ResearchResult,
  ResearchSource,
} from "../shared/research-contracts";
import {
  STARDIST2D_DEFAULT_ID, STARDIST2D_MODELS, starDist2DIdentity,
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
    archive_sha256: STARDIST2D_MODELS[STARDIST2D_DEFAULT_ID].sha256,
    weights_sha256: STARDIST2D_MODELS[STARDIST2D_DEFAULT_ID].weightsSha256,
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
  stardist2d: previewOutput.stardist2d,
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
  expect(runBtn).toBeEnabled();
  expect(runBtn).toHaveAccessibleDescription(/plane from the nuclear fluorescence channel/);
  expect(screen.getByRole("checkbox", { name: "Preview the central 256 × 256 px crop" })).toBeChecked();
  expect(onRun).not.toHaveBeenCalled();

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

async function runningInference() {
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
  fireEvent.click(screen.getByRole("button", { name: "Run and save nuclear labels" }));
  expect(await screen.findByText(/first CPU run can take several minutes/)).toBeVisible();
  return { api, rejectRun, capturedKey };
}

it("cancels an active StarDist 2D inference job through cancelJob", async () => {
  const { api, rejectRun } = await runningInference();
  fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(api.cancelJob).toHaveBeenCalledExactlyOnceWith("job-2d"));
  rejectRun(new Error("StarDist 2D inference was cancelled"));
  await screen.findByText(/cancelled/i);
  expect(screen.queryByText(/first CPU run can take several minutes/)).toBeNull();
});

it("allows a retry if the job is not visible yet or cancellation fails", async () => {
  const { api, rejectRun } = await runningInference();
  const cancel = screen.getByRole("button", { name: "Cancel" });
  const getSnapshot = vi.mocked(api.getSnapshot);
  for (let i = 0; i < 10; i++) getSnapshot.mockResolvedValueOnce(null);
  vi.useFakeTimers();
  try {
    fireEvent.click(cancel);
    await act(async () => { await vi.advanceTimersByTimeAsync(1100); });
  } finally {
    vi.useRealTimers();
  }
  expect(cancel).toBeEnabled();
  expect(screen.getByRole("alert")).toHaveTextContent("Try Cancel again");
  expect(api.cancelJob).not.toHaveBeenCalled();
  vi.mocked(api.cancelJob).mockRejectedValueOnce(new Error("Job manager unavailable."));
  fireEvent.click(cancel);
  expect(await screen.findByText("Job manager unavailable.")).toBeVisible();
  expect(cancel).toBeEnabled();
  fireEvent.click(cancel);
  await waitFor(() => expect(api.cancelJob).toHaveBeenCalledTimes(2));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(cancel).toBeDisabled();
  rejectRun(new Error("StarDist 2D inference was cancelled"));
  await screen.findByText(/cancelled/i);
});

it("ignores a snapshot that arrives after a different inference has started", async () => {
  const { api, rejectRun, capturedKey } = await runningInference();
  let finish!: (value: Awaited<ReturnType<typeof api.getSnapshot>>) => void;
  const current = await api.getSnapshot();
  expect(current?.jobs[0].request_key).toBe(capturedKey);
  vi.mocked(api.getSnapshot).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await act(async () => { rejectRun(new Error("Run finished.")); });
  fireEvent.click(screen.getByRole("button", { name: "Run and save nuclear labels" }));
  await act(async () => { finish(current); });
  expect(api.cancelJob).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Cancel" })).toBeEnabled();
  expect(screen.queryByRole("alert")).toBeNull();
});

function managed2DApi() {
  const needsSetup = {
    platform_supported: true,
    runtime_ready: false,
    runtime_shared: false,
    model_ready: false,
    ready: false,
  };
  const runtimeReady = { ...needsSetup, runtime_ready: true, runtime_shared: true };
  const ready = { ...runtimeReady, model_ready: true, ready: true };
  return {
    needsSetup,
    runtimeReady,
    ready,
    api: {
      stardist2dStatus: vi.fn().mockResolvedValue(needsSetup),
      setupStarDist2D: vi.fn().mockResolvedValue(null),
      cancelStarDist2DDownload: vi.fn().mockResolvedValue(true),
      stardistInstallPlan: vi.fn().mockResolvedValue({
        platform_supported: true,
        download_bytes: 432_214_228,
        required_free_bytes: 4_294_967_296,
        available_bytes: 20_000_000_000,
      }),
      installStarDistRuntime: vi.fn().mockResolvedValue({
        platform_supported: true,
        runtime_ready: true,
        model_ready: false,
        ready: false,
      }),
      installStarDist2DModel: vi.fn().mockResolvedValue(ready),
      stardistInstallProgress: vi.fn().mockResolvedValue(null),
      cancelStarDistInstall: vi.fn().mockResolvedValue(true),
      getSnapshot: vi.fn().mockResolvedValue({ jobs: [] }),
      cancelJob: vi.fn().mockResolvedValue({}),
    },
  };
}

it("installs the shared StarDist CPU environment from 2D, refreshes 2D status, then installs the 2D checkpoint", async () => {
  const { api, needsSetup, runtimeReady } = managed2DApi();
  api.stardist2dStatus
    .mockResolvedValueOnce(needsSetup)
    .mockResolvedValueOnce(runtimeReady);

  render(
    <StarDist2DPanel
      api={api as unknown as ResearchDesktopApi}
      source={source}
      selection={selection}
      busy={false}
      selected={null}
      onChannel={vi.fn()}
      onPlane={vi.fn()}
      onPreview={vi.fn()}
      onRun={vi.fn()}
      onInspect={vi.fn()}
      onEdit={vi.fn()}
    />,
  );

  await waitFor(() => expect(api.stardistInstallPlan).toHaveBeenCalledOnce());
  expect(api.installStarDistRuntime).not.toHaveBeenCalled();
  expect(api.installStarDist2DModel).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Choose CPU environment…" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Choose checkpoint ZIP…" })).toBeVisible();

  expect(await screen.findByText(/437\.5 MB download.*432\.2 MB shared CPU environment \+ 5\.3 MB checkpoint/)).toBeVisible();
  expect(screen.getByText(/CPU runtime needs 4\.29 GB free\. 20 GB available\./)).toBeVisible();
  expect(screen.getByText(/4ad678d0758e…c3dd/)).toBeVisible();
  expect(screen.getByText(/Runs on local CPU\. StarDist code and weights are BSD-3-Clause; DSB 2018 training data requires separate review/)).toBeVisible();

  fireEvent.click(screen.getByRole("button", { name: "Download and install" }));
  await screen.findByText("Shared StarDist CPU environment registered. Checkpoint verified.");
  expect(api.installStarDistRuntime).toHaveBeenCalledTimes(1);
  // Initial mount status read + explicit 2D status refresh after shared runtime provision.
  expect(api.stardist2dStatus).toHaveBeenCalledTimes(2);
  expect(api.installStarDistRuntime).toHaveBeenCalledBefore(api.installStarDist2DModel);
  expect(api.installStarDist2DModel).toHaveBeenCalledTimes(1);
});

it("recovers from cancellation and handles unmount and reattachment from 3D in StarDist 2D", async () => {
  const { api, needsSetup, runtimeReady } = managed2DApi();
  let finishRuntime!: (value: { platform_supported: boolean; runtime_ready: boolean; model_ready: boolean; ready: boolean }) => void;
  api.installStarDistRuntime.mockReturnValueOnce(new Promise(resolve => { finishRuntime = resolve; }));
  api.stardist2dStatus
    .mockResolvedValueOnce(needsSetup)
    .mockResolvedValueOnce(runtimeReady);

  const mounted = render(
    <StarDist2DPanel
      api={api as unknown as ResearchDesktopApi}
      source={source}
      selection={selection}
      busy={false}
      selected={null}
      onChannel={vi.fn()}
      onPlane={vi.fn()}
      onPreview={vi.fn()}
      onRun={vi.fn()}
      onInspect={vi.fn()}
      onEdit={vi.fn()}
    />,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Download and install" }));
  fireEvent.click(await screen.findByRole("button", { name: "Cancel installation" }));
  expect(api.cancelStarDistInstall).toHaveBeenCalledTimes(1);
  await act(async () => finishRuntime({ platform_supported: true, runtime_ready: true, model_ready: false, ready: false }));
  expect(await screen.findByText("Shared StarDist CPU environment registered")).toBeVisible();
  expect(screen.getByText("Installation stopped. You can resume setup at any time.")).toBeVisible();
  expect(api.installStarDist2DModel).not.toHaveBeenCalled();
  mounted.unmount();

  // Switching to 2D while 3D's shared runtime install is active reattaches and refreshes 2D status when done.
  let activeProgress: { state: "running"; phase: "download"; completed_bytes: number; total_bytes: number } | null = {
    state: "running",
    phase: "download",
    completed_bytes: 200_000_000,
    total_bytes: 432_214_228,
  };
  api.stardistInstallProgress.mockImplementation(async () => activeProgress);
  api.stardist2dStatus
    .mockResolvedValueOnce(needsSetup)
    .mockResolvedValueOnce(runtimeReady);

  render(
    <StarDist2DPanel
      api={api as unknown as ResearchDesktopApi}
      source={source}
      selection={selection}
      busy={false}
      selected={null}
      onChannel={vi.fn()}
      onPlane={vi.fn()}
      onPreview={vi.fn()}
      onRun={vi.fn()}
      onInspect={vi.fn()}
      onEdit={vi.fn()}
    />,
  );
  expect(await screen.findByText("200 MB of 432.2 MB")).toBeVisible();
  activeProgress = null;
  expect(await screen.findByText("Shared StarDist CPU environment registered", {}, { timeout: 2000 })).toBeVisible();
});

it("uses the DSB 2018 publisher thresholds for both pilot and full plane", async () => {
  const model_id = "stardist-2d-paper-dsb2018";
  const spec = STARDIST2D_MODELS[model_id];
  const status = { ...starDist2DIdentity(model_id), platform_supported: true,
    ready: true, runtime_ready: true, model_ready: true, runtime_shared: true };
  const api = { stardist2dStatus: vi.fn(async () => status) } as unknown as ResearchDesktopApi;
  const onRun = vi.fn().mockResolvedValue(null);
  const onPreview = vi.fn().mockResolvedValue(null);
  render(<StarDist2DPanel modelId={model_id} onModelChange={vi.fn()} api={api}
    source={source} selection={selection} busy={false} selected={null}
    onChannel={vi.fn()} onPlane={vi.fn()} onPreview={onPreview} onRun={onRun}
    onInspect={vi.fn()} onEdit={vi.fn()} />);
  const run = screen.getByRole("button", { name: "Run and save nuclear labels" });
  await waitFor(() => expect(run).toBeEnabled());
  expect(api.stardist2dStatus).toHaveBeenCalledExactlyOnceWith(model_id);
  const expected = { model_id, prob_thresh: spec.prob_thresh, nms_thresh: spec.nms_thresh };
  fireEvent.click(screen.getByRole("button", { name: "Preview pilot crop" }));
  await waitFor(() => expect(run).toBeEnabled());
  expect(onPreview).toHaveBeenCalledWith({ ...pilotTarget, ...expected }, expect.any(String));
  await act(async () => fireEvent.click(run));
  expect(onRun).toHaveBeenCalledWith({ ...fullTarget, ...expected }, expect.any(String));
});
