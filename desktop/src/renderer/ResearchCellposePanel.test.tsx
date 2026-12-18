// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useLayoutEffect, useState } from "react";
import { createHash, webcrypto } from "node:crypto";
import { CELLPOSE_SAM_SHA256, CELLPOSE_SAM_V2_SHA256 } from "../shared/model-registry";
import { recipeResources } from "../shared/recipe-resources";
import type {
  CellposeProfileId,
  CellposeSettings,
  CellposeStatus,
  LociDesktopApi,
  SegmentationProfile,
} from "../shared/contracts";
import type {
  ResearchDesktopApi,
  ResearchResult,
  ResearchSelection,
  ResearchSource,
} from "../shared/research-contracts";
import { WINDOWS_CUDA_ID, WINDOWS_CUDA_SITE_SHA256 } from "../shared/windows-cuda";
import { ResearchCellposePanel, Setting } from "./ResearchCellposePanel";

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(window, "loci");
});

const recommended: CellposeSettings = {
  max_edge_px: 1000,
  diameter_px: 30,
  flow_threshold: 0.4,
  cellprob_threshold: 0,
  min_size_px: 15,
  max_size_fraction: 0.4,
  niter: 250,
  batch_size: 8,
  resample: true,
  augment: false,
  tile_overlap: 0.1,
  normalize: true,
  percentile_low: 1,
  percentile_high: 99,
  tile_norm_blocksize: 0,
  sharpen_radius: 0,
  smooth_radius: 0,
  invert: false,
  device: "auto",
};

const numericSetting = (
  key: keyof CellposeSettings,
  label: string,
  valueType: "integer" | "number" = "number",
  minimum = 0,
  maximum = 10_000,
) => ({ key, label, section: "Input", valueType, help: `${label} help`, minimum, maximum, step: 1, choices: [] });

it("keeps an invalid first edit visible when it arrives before passive setting synchronisation", async () => {
  const onChange = vi.fn();
  const onValidity = vi.fn();
  function EarlyEdit() {
    useLayoutEffect(() => { fireEvent.change(screen.getByLabelText("Diameter"), { target: { value: "not-a-number" } }); }, []);
    return <Setting definition={numericSetting("diameter_px", "Diameter", "number", 1, 1000)} value={30}
      disabled={false} onChange={onChange} onValidity={onValidity} />;
  }
  await act(async () => { render(<EarlyEdit />); });
  expect(screen.getByLabelText("Diameter")).toHaveValue("not-a-number");
  expect(screen.getByLabelText("Diameter")).toHaveAttribute("aria-invalid", "true");
  expect(onValidity).toHaveBeenLastCalledWith(false);
  expect(onChange).not.toHaveBeenCalled();
});

it("names the device choice exactly and forwards the explicit CPU selection", () => {
  const onChange = vi.fn();
  render(<Setting definition={{ key: "device", label: "Compute device", section: "Performance",
    valueType: "choice", help: "Select the requested backend", minimum: null, maximum: null, step: null,
    choices: ["auto", "cpu", "mps", "cuda"] }} value="auto" disabled={false}
    onChange={onChange} onValidity={vi.fn()} />);
  const device = screen.getByRole("combobox", { name: "Compute device" });
  expect(device).toHaveAccessibleName("Compute device");
  fireEvent.change(device, { target: { value: "cpu" } });
  expect(onChange).toHaveBeenLastCalledWith("cpu");
});

const profile: SegmentationProfile = {
  schemaVersion: "1",
  id: "cellpose-sam-v2",
  name: "Cellpose-SAM v2",
  version: "4.2.1.1",
  status: "ready",
  availability: { code: "ready", summary: "The exact runtime and checkpoint are ready." },
  backendKind: "cellpose",
  model: { format: "cellpose-native", artifactId: "cpsam_v2", sha256: "2".repeat(64) },
  preprocessing: {
    channelConversion: "rgb-or-replicated-grayscale",
    intensityNormalization: "cellpose-configurable-percentile",
    resizePolicy: "downsample-only",
    maxEdgePx: 1000,
    outputGrid: "source-resolution",
  },
  rights: {
    codeLicense: "BSD-3-Clause",
    modelLicense: "BSD-3-Clause",
    redistribution: "not_permitted",
    commercialUse: "unknown",
    trainingDataLineage: "Upstream-declared training data",
  },
  recommendedSettings: recommended,
  settingsContract: [
    numericSetting("diameter_px", "Diameter", "number", 1, 1000),
    numericSetting("flow_threshold", "Flow threshold", "number", 0, 1),
    numericSetting("cellprob_threshold", "Cell probability", "number", -10, 10),
    numericSetting("min_size_px", "Minimum size", "integer", 1, 1_000_000),
    numericSetting("max_edge_px", "Maximum inference edge", "integer", 64, 10_000),
  ],
  validation: {
    status: "limited",
    summary: "Review every result against the source image.",
    failureModes: [{ code: "domain-shift", summary: "Unvalidated image domains may fail." }],
  },
};

const source: ResearchSource = {
  id: "a".repeat(32),
  name: "Bound source",
  sha256: "b".repeat(64),
  metadata: {
    format: "OME-TIFF",
    dimensions: { t: 1, c: 2, z: 3, y: 32, x: 40 },
    channel_names: ["Nuclei", "Cytoplasm"],
    sample_semantics: "intensity",
  },
};
const selection: ResearchSelection = {
  x: 1, y: 2, width: 20, height: 16, t: 0, c: 1, z: 2, level: 0,
};
const result: ResearchResult = {
  id: "c".repeat(32), source_id: source.id, kind: "segmentation",
  created_at: "2026-09-08T00:00:00Z", revision_hash: "d".repeat(64), object_count: 2,
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function status(ready: boolean): CellposeStatus {
  return {
    profileId: "cellpose-sam-v2",
    ready,
    code: ready ? "ready" : "package-missing",
    summary: ready ? "Cellpose is ready." : "Import the exact local checkpoint.",
    package: { requiredVersion: "4.2.1.1", installedVersion: ready ? "4.2.1.1" : null, exact: ready },
    model: {
      artifactId: "cpsam_v2", expectedSha256: "2".repeat(64), expectedSizeBytes: 1_233_586_851,
      present: ready, verified: ready,
    },
    devices: { cpu: ready, mps: ready, cuda: false },
  };
}

function installNative(overrides: Partial<LociDesktopApi> = {}) {
  const native = {
    listProfiles: vi.fn().mockResolvedValue([profile]),
    getCellposeStatus: vi.fn().mockResolvedValue(status(true)),
    importCellposeModel: vi.fn().mockResolvedValue(status(true)),
    downloadCellposeModel: vi.fn().mockResolvedValue(status(true)),
    cancelCellposeDownload: vi.fn().mockResolvedValue(true),
    ...overrides,
  } as unknown as LociDesktopApi;
  Object.defineProperty(window, "loci", { configurable: true, value: native });
  return native;
}

function researchApi(execute = vi.fn().mockResolvedValue({ result })): ResearchDesktopApi {
  return {
    createStudy: vi.fn(), openStudy: vi.fn(), getSnapshot: vi.fn(), addSources: vi.fn(),
    execute, reviewResult: vi.fn(), exportResult: vi.fn(), cancelJob: vi.fn(),
  };
}

function estimateFor(request: Record<string, unknown>, bytes: number, available: number | null) {
  const settings = request.settings as CellposeSettings;
  return {
    schema: "loci.cellpose-preflight/v1", source_id: request.source_id, source_sha256: request.source_sha256,
    profile_id: request.profile_id, selection: request.selection, measurement_channels: request.measurement_channels,
    device: settings.device, batch_size: settings.batch_size, max_edge_px: settings.max_edge_px,
    working_bytes: request.working_bytes, required_working_bytes: bytes, host_available_bytes: available,
    within_budget: bytes <= Number(request.working_bytes), checkpoint_bytes: 1_233_586_851,
    accelerator_preflight_bytes: 3 * 1024 ** 3,
  };
}

function renderPanel({
  api = researchApi(),
  profileId = "cellpose-sam-v2",
  activeSource = source,
  activeSelection = selection,
  onBusy = vi.fn(),
  onError = vi.fn(),
  onResult = vi.fn().mockResolvedValue(undefined),
  onBatchConfiguration = vi.fn(),
}: {
  api?: ResearchDesktopApi;
  profileId?: CellposeProfileId;
  activeSource?: ResearchSource;
  activeSelection?: ResearchSelection;
  onBusy?: (value: string | null) => void;
  onError?: (value: string) => void;
  onResult?: (value: ResearchResult) => Promise<void>;
  onBatchConfiguration?: Parameters<typeof ResearchCellposePanel>[0]["onBatchConfiguration"];
} = {}) {
  render(<ResearchCellposePanel api={api} source={activeSource} selection={activeSelection}
    profileId={profileId} busy={false} onBusy={onBusy} onError={onError} onResult={onResult}
    onBatchConfiguration={onBatchConfiguration} />);
  return { api, onBusy, onError, onResult, onBatchConfiguration };
}

const gpu = { model_id: WINDOWS_CUDA_ID, site_sha256: WINDOWS_CUDA_SITE_SHA256, platform_supported: true,
  driver_supported: true, runtime_ready: false } as const;

function windowsSetup() {
  const device = { key: "device", label: "Compute device", section: "Performance",
    valueType: "choice", help: "Select the requested backend", minimum: null, maximum: null, step: null,
    choices: ["auto", "cpu", "mps", "cuda"] };
  installNative({ platform: "win32", listProfiles: vi.fn().mockResolvedValue([{
    ...profile, settingsContract: [...profile.settingsContract, device],
  }]) });
  return {
    ...researchApi(), windowsCudaStatus: vi.fn().mockResolvedValue(gpu),
    windowsCudaPlan: vi.fn().mockResolvedValue({ platform_supported: true, download_bytes: 2281907144,
      required_free_bytes: 12 * 2 ** 30, available_bytes: 25 * 2 ** 30 }),
    windowsCudaProgress: vi.fn().mockResolvedValue(null),
    installWindowsCuda: vi.fn().mockResolvedValue({ ...gpu, runtime_ready: true }),
    cancelWindowsCuda: vi.fn().mockResolvedValue(true),
  };
}

describe("ResearchCellposePanel", () => {
  it("allows explicit repair after a registration check, without claiming the files were verified", async () => {
    const api = windowsSetup();
    api.windowsCudaStatus.mockResolvedValue({ ...gpu, runtime_ready: true });
    renderPanel({ api });
    fireEvent.change(await screen.findByLabelText("Compute device"), { target: { value: "cuda" } });
    expect(await screen.findByText(/NVIDIA CUDA installed/)).toBeVisible();
    expect(screen.queryByText(/NVIDIA CUDA ready/)).toBeNull();
    expect(api.windowsCudaPlan).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Check or repair setup…" }));
    expect(await screen.findByText(/may fetch up to 2.28 GB/)).toBeVisible();
    expect(api.installWindowsCuda).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Segment image" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByRole("button", { name: "Segment image" })).toBeEnabled();
    expect(api.installWindowsCuda).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Check or repair setup…" }));
    fireEvent.click(await screen.findByRole("button", { name: "Verify and repair NVIDIA runtime" }));
    expect(await screen.findByText(/NVIDIA CUDA ready/)).toBeVisible();
    expect(api.installWindowsCuda).toHaveBeenCalledTimes(1);
  });

  it("offers local NVIDIA setup only after selection and gates batch and direct execution, leaving CPU preview available", async () => {
    const api = windowsSetup();
    const { onBatchConfiguration } = renderPanel({ api });
    const device = await screen.findByLabelText("Compute device");
    expect(api.windowsCudaStatus).not.toHaveBeenCalled();
    fireEvent.change(device, { target: { value: "cuda" } });
    const install = await screen.findByRole("button", { name: "Install NVIDIA runtime" });
    expect(screen.getByText(/Download 2.28 GB/)).toBeVisible();
    expect(screen.getByText(/12 GiB free space/)).toBeVisible();
    expect(api.installWindowsCuda).not.toHaveBeenCalled();
    expect(onBatchConfiguration).toHaveBeenLastCalledWith(null);
    const start = screen.getByRole("button", { name: "Segment image" });
    expect(start).toBeDisabled();
    expect(screen.getByRole("button", { name: "Preview on CPU" })).toBeEnabled();
    fireEvent.click(install);
    await screen.findByText(/NVIDIA CUDA ready/);
    expect(api.installWindowsCuda).toHaveBeenCalledTimes(1);
    expect(start).toBeEnabled();
    await waitFor(() => expect(onBatchConfiguration).toHaveBeenLastCalledWith(expect.objectContaining({
      settings: expect.objectContaining({device:"cuda"}),
    })));
    fireEvent.click(start);
    expect(api.execute).toHaveBeenCalledWith("cellpose_run", expect.objectContaining({
      settings: expect.objectContaining({device:"cuda"}),
    }));
  });

  it("keeps incomplete and incompatible CUDA setups out of local jobs and recovers on CPU", async () => {
    const api = windowsSetup();
    api.windowsCudaStatus.mockResolvedValueOnce({ ...gpu, driver_supported: false });
    api.windowsCudaPlan.mockResolvedValueOnce({platform_supported:true, download_bytes:2281907144,
      required_free_bytes:12*2**30, available_bytes:1});
    renderPanel({api});
    const device = await screen.findByLabelText("Compute device");
    fireEvent.change(device, {target:{value:"cuda"}});
    await screen.findByText(/compute capability/);
    expect(api.windowsCudaPlan).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", {name:"Check again"}));
    await screen.findByText(/Free up space/);
    expect(screen.queryByRole("button", {name:"Install NVIDIA runtime"})).toBeNull();
    expect(screen.getByRole("button", {name:"Segment image"})).toBeDisabled();
    fireEvent.change(device, {target:{value:"cpu"}});
    expect(screen.queryByRole("group", {name:"NVIDIA CUDA setup"})).toBeNull();
    expect(screen.getByRole("button", {name:"Segment image"})).toBeEnabled();
  });

  it("reattaches to an existing install and cancels without starting a second operation", async () => {
    const api = windowsSetup();
    api.windowsCudaProgress.mockResolvedValue({state:"running",phase:"download",completed_bytes:100,total_bytes:400});
    renderPanel({api});
    fireEvent.change(await screen.findByLabelText("Compute device"), { target: { value: "cuda" } });
    const cancel = await screen.findByRole("button", {name:"Cancel NVIDIA setup"});
    expect(screen.getByRole("progressbar")).toHaveAttribute("value", "100");
    expect(api.installWindowsCuda).not.toHaveBeenCalled();
    expect(api.windowsCudaPlan).not.toHaveBeenCalled();
    await act(async () => {fireEvent.click(cancel);});
    expect(api.cancelWindowsCuda).toHaveBeenCalledTimes(1);
    expect(cancel).toBeDisabled();
    expect(screen.getByRole("button", {name:"Segment image"})).toBeDisabled();
  });

  it("drops a late installer success after switching devices and checks the new selection again", async () => {
    const api = windowsSetup();
    let finish!: (result: unknown) => void;
    api.installWindowsCuda.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    renderPanel({api});
    const device = await screen.findByLabelText("Compute device");
    fireEvent.change(device, {target:{value:"cuda"}});
    fireEvent.click(await screen.findByRole("button", {name:"Install NVIDIA runtime"}));
    fireEvent.change(device, {target:{value:"cpu"}});
    await act(async () => {finish({...gpu, runtime_ready:true});});
    fireEvent.change(device, {target:{value:"cuda"}});
    await screen.findByRole("button", {name:"Install NVIDIA runtime"});
    expect(api.windowsCudaStatus).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("button", {name:"Segment image"})).toBeDisabled();
  });
  it.each([8193, 8500, 10000])("asks for a smaller crop instead of offering more RAM for a %i square", async size => {
    installNative();
    const api = researchApi();
    api.recipeResources = vi.fn().mockResolvedValue(recipeResources(32 * 1024 ** 3));
    const { onBatchConfiguration } = renderPanel({
      api, activeSelection: { ...selection, x: 0, y: 0, width: size, height: size },
    });
    expect(await screen.findByText(/Choose a smaller crop in Analysis region/)).toBeVisible();
    expect(screen.queryByLabelText("Cellpose memory allowance")).toBeNull();
    expect(screen.getByRole("button", { name: "Segment image" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Preview on CPU" })).toBeDisabled();
    expect(onBatchConfiguration).toHaveBeenLastCalledWith(null);
    expect(api.execute).not.toHaveBeenCalled();
  });
  it("allows a normalized image exactly at the 512 MiB storage boundary", async () => {
    installNative();
    renderPanel({ activeSelection: { ...selection, x: 0, y: 0, width: 8192, height: 8192 } });
    expect(await screen.findByLabelText("Cellpose memory allowance")).toBeEnabled();
    expect(screen.queryByText(/Choose a smaller crop/)).toBeNull();
  });
  it("explains local Windows precision and omits Apple-only acceleration", async () => {
    const device = { key: "device", label: "Compute device", section: "Performance",
      valueType: "choice", help: "Select the requested backend", minimum: null, maximum: null, step: null,
      choices: ["auto", "cpu", "mps", "cuda"] };
    installNative({ platform: "win32", listProfiles: vi.fn().mockResolvedValue([{
      ...profile, settingsContract: [...profile.settingsContract, device],
    }]) });
    renderPanel();
    const selector = await screen.findByLabelText("Compute device");
    expect(Array.from(selector.querySelectorAll("option"), option => option.value)).toEqual(["auto", "cpu", "cuda"]);
    expect(screen.getByText(/Windows CPU previews use Float32/)).toBeTruthy();
  });

  it("uses an extended local Cellpose allowance without changing a shared recipe", async () => {
    installNative();
    const gib = 1024 ** 3;
    const execute = vi.fn(async (_op, request) => estimateFor(request, 10 * gib, 20 * gib));
    const api = researchApi(execute);
    api.recipeResources = async () => recipeResources(32 * gib, 20 * gib);
    const onWorkingBytesChange = vi.fn(), onBatchConfiguration = vi.fn();
    render(<ResearchCellposePanel api={api} source={source} selection={selection}
      profileId="cellpose-sam-v2" busy={false} onBusy={vi.fn()} onError={vi.fn()} onResult={vi.fn()}
      onBatchConfiguration={onBatchConfiguration} workingBytes={4 * gib} onWorkingBytesChange={onWorkingBytesChange} />);
    fireEvent.click(await screen.findByRole("button", { name: "Use 12 GiB" }));
    await waitFor(() => expect(execute).toHaveBeenCalledWith("cellpose_preflight",
      expect.objectContaining({ working_bytes: 12 * gib })));
    expect(onBatchConfiguration).toHaveBeenCalledWith(expect.objectContaining({ workingBytes: 12 * gib }));
    expect(onWorkingBytesChange).not.toHaveBeenCalled();
    const select = screen.getByLabelText("Cellpose memory allowance");
    expect(select).toHaveValue(String(12 * gib));
    fireEvent.change(select, { target: { value: String(2 * gib) } });
    expect(onWorkingBytesChange).toHaveBeenCalledWith(2 * gib);
  });

  it("separates the selected image allowance from changing host RAM and accelerator requirements", async () => {
    installNative();
    const gib = 1024 ** 3;
    const execute = vi.fn(async (_op, request) => estimateFor(request, 1.5 * gib, gib));
    const api = researchApi(execute);
    api.recipeResources = vi.fn().mockResolvedValue({
      total_memory_bytes: 4 * gib, recommended_working_bytes: gib, maximum_working_bytes: 8 * gib,
      recommendation_basis: "quarter-installed-memory/v1",
    });
    renderPanel({ api });
    const increase = await screen.findByRole("button", { name: "Use 2 GiB" });
    expect(execute).toHaveBeenCalledWith("cellpose_preflight", {
      source_id: source.id, source_sha256: source.sha256, selection, profile_id: profile.id,
      measurement_channels: [1], settings: recommended, working_bytes: gib / 2,
    });
    expect(screen.queryByRole("button", { name: "Use recommended" })).toBeNull();
    expect(screen.getByLabelText("Cellpose memory allowance")).toHaveValue(String(gib / 2));
    fireEvent.click(screen.getByText("Estimated workspace"));
    expect(screen.getByText(/1 GiB RAM available at last check/)).toBeVisible();
    expect(screen.getByText(/Estimated GPU requirement 3 GiB/)).toBeVisible();
    fireEvent.click(increase);
    expect(screen.getByLabelText("Cellpose memory allowance")).toHaveValue(String(2 * gib));
    expect(await screen.findByText(/exceeds available RAM/)).toBeVisible();
    expect(screen.queryByText(/Increase the allowance/)).toBeNull();
    expect(screen.getByRole("button", { name: "Segment image" })).toBeEnabled();
    expect(execute.mock.calls.every(([op]) => op === "cellpose_preflight")).toBe(true);
  });

  it("keeps a CPU estimate advisory when RAM is low and skips local estimates for a remote run", async () => {
    installNative({ listProfiles: vi.fn().mockResolvedValue([
      { ...profile, recommendedSettings: { ...recommended, device: "cpu" } },
    ]) });
    const execute = vi.fn(async (_op, request) => estimateFor(request, 1024 ** 2, 32 * 1024 ** 2));
    const api = researchApi(execute);
    const props = { api, source, selection, profileId: "cellpose-sam-v2" as const, busy: false,
      onBusy: vi.fn(), onError: vi.fn(), onResult: vi.fn() };
    const view = render(<ResearchCellposePanel {...props} />);
    expect(await screen.findByText(/smaller than the model file/)).toBeVisible();
    fireEvent.click(screen.getByText("Estimated workspace"));
    expect(screen.queryByText(/Estimated GPU requirement/)).toBeNull();
    expect(screen.getByRole("button", { name: "Segment image" })).toBeEnabled();
    view.rerender(<ResearchCellposePanel {...props}
      remoteTarget={{ alias: "cluster", device: "cuda", start: vi.fn() }} />);
    expect(screen.queryByText(/smaller than the model file|Estimated workspace|Estimating workspace/)).toBeNull();
    expect(screen.getByLabelText("Cellpose memory allowance")).toBeEnabled();
    expect(execute).toHaveBeenCalledOnce();
  });

  it("ignores late or mismatched estimates and keeps manual controls available without a RAM reading", async () => {
    installNative();
    const prior = deferred<ReturnType<typeof estimateFor>>();
    const execute = vi.fn(async (_op, request) => estimateFor(request, 1024 ** 2, null))
      .mockReturnValueOnce(prior.promise)
      .mockImplementationOnce(async (_op, request) => ({
        ...estimateFor(request, 1024 ** 2, null), source_sha256: "f".repeat(64),
      }));
    const { onError } = renderPanel({ api: researchApi(execute) });
    await waitFor(() => expect(execute).toHaveBeenCalledOnce());
    fireEvent.change(screen.getByLabelText("Cellpose measurement channel"), { target: { value: "0" } });
    const retry = await screen.findByRole("button", { name: "Retry estimate" });
    await act(async () => prior.resolve(estimateFor(execute.mock.calls[0][1], 9 * 1024 ** 3, 0)));
    expect(screen.queryByText(/exceeds the 8 GiB/)).toBeNull();
    expect(screen.getByLabelText("Cellpose memory allowance")).toBeEnabled();
    fireEvent.click(retry);
    fireEvent.click(await screen.findByText("Estimated workspace"));
    expect(screen.getByText(/Available RAM unknown/)).toBeVisible();
    expect(execute).toHaveBeenLastCalledWith("cellpose_preflight", expect.objectContaining({ measurement_channels: [0] }));
    expect(onError).not.toHaveBeenCalled();
  });

  it.each(["cellpose-sam", "cellpose-sam-v2"] as const)("keeps the %s CPU preview unpublished and saves only the inspected receipt", async profileId => {
    const original = profileId === "cellpose-sam";
    const artifactId = original ? "cpsam" : "cpsam_v2";
    const digest = original ? CELLPOSE_SAM_SHA256 : CELLPOSE_SAM_V2_SHA256;
    const ready = status(true);
    installNative({
      listProfiles: vi.fn().mockResolvedValue([{ ...profile, id: profileId, model: { ...profile.model, artifactId } }]),
      getCellposeStatus: vi.fn().mockResolvedValue({ ...ready, profileId, model: { ...ready.model, artifactId, expectedSha256: digest } }),
    });
    vi.stubGlobal("crypto", webcrypto);
    try {
      const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aO1sAAAAASUVORK5CYII=";
      const pngHash = createHash("sha256").update(Buffer.from(png.split(",")[1], "base64")).digest("hex");
      const binding = { preview_id: "c".repeat(32), preview_sha256: "d".repeat(64) };
      const job = { id: binding.preview_id, operation: "cellpose_preview", request_hash: "e".repeat(64),
        state: "succeeded", result_ids: [] };
      const preview = { schema: "loci.task-preview/v1", adopted: false, operation: job.operation, job_id: job.id,
        request_sha256: job.request_hash, output_sha256: "f".repeat(64), source_id: source.id, source_sha256: source.sha256,
        output: { adopted: false, overlay_png: png, preview: {
          schema: "loci.cellpose-preview/v1", id: binding.preview_id, preview_sha256: binding.preview_sha256,
          profile_id: profileId, preview_job_id: job.id, package: { package_sha256: digest }, output: { object_count: 6 },
          source: { id: source.id, sha256: source.sha256, selection, display: { png_sha256: pngHash },
            input_mapping: { mode: "source-channel", channel: selection.c }, measurement_channels: [selection.c] },
        } } };
      const execute = vi.fn()
        .mockResolvedValueOnce({ job })
        .mockResolvedValueOnce({ preview })
        .mockResolvedValueOnce({ result: { ...result, source_sha256: source.sha256 } });
      const { onResult } = renderPanel({ api: researchApi(execute), profileId });

      fireEvent.click(await screen.findByRole("button", { name: "Preview on CPU" }));
      const image = await screen.findByRole("img", { name: "Source with predicted model labels" });
      expect(execute).toHaveBeenNthCalledWith(1, "cellpose_preview", {
        source_id: source.id, selection, profile_id: profileId, settings: { ...recommended, device: "cpu" },
        measurement_channels: [selection.c], working_bytes: 512 * 1024 ** 2,
      });
      expect(execute).toHaveBeenNthCalledWith(2, "task_preview_get", { job_id: job.id });
      expect(onResult).not.toHaveBeenCalled();
      const save = screen.getByRole("button", { name: "Save inspected prediction" });
      expect(save).toBeDisabled();
      Object.defineProperties(image, { complete: { value: true }, naturalWidth: { value: 1 }, naturalHeight: { value: 1 } });
      vi.spyOn(image, "getBoundingClientRect").mockReturnValue({ width: 48, height: 48 } as DOMRect);
      fireEvent.load(image);
      await waitFor(() => expect(save).toBeEnabled());
      fireEvent.click(save);
      await waitFor(() => expect(onResult).toHaveBeenCalledOnce());
      expect(execute).toHaveBeenNthCalledWith(3, "cellpose_adopt", binding);
      expect(screen.queryByRole("region", { name: "Cellpose inspection" })).not.toBeInTheDocument();
    } finally { vi.unstubAllGlobals(); }
  });

  it("discards a pending preview after a raw measurement channel change", async () => {
    installNative();
    const pending = deferred<{ job: { id: string; operation: string; state: string; result_ids: string[] } }>();
    const execute = vi.fn().mockReturnValue(pending.promise);
    const { onResult } = renderPanel({ api: researchApi(execute) });
    fireEvent.click(await screen.findByRole("button", { name: "Preview on CPU" }));
    fireEvent.change(screen.getByLabelText("Cellpose measurement channel"), { target: { value: "0" } });
    await act(async () => pending.resolve({
      job: { id: "d".repeat(32), operation: "cellpose_preview", state: "succeeded", result_ids: [] },
    }));
    expect(execute).toHaveBeenCalledOnce();
    expect(onResult).not.toHaveBeenCalled();
    expect(screen.queryByRole("region", { name: "Cellpose inspection" })).not.toBeInTheDocument();
  });

  it("labels an in-progress remote start as preparation rather than running inference", async () => {
    installNative();
    let finish!: () => void;
    const start = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
    const onResult = vi.fn();
    const api = researchApi();
    function Harness() {
      const [busy, setBusy] = useState(false);
      return <ResearchCellposePanel api={api} source={source} selection={selection} profileId="cellpose-sam-v2"
        busy={busy} onBusy={value => setBusy(value !== null)} onError={vi.fn()} onResult={onResult}
        remoteTarget={{ alias: "vanda", device: "cuda", start }} />;
    }
    render(<Harness />);
    fireEvent.click(await screen.findByRole("button", { name: "Segment on vanda" }));
    expect(await screen.findByRole("button", { name: "Preparing remote run…" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Running…" })).not.toBeInTheDocument();
    await act(async () => { finish(); });
    expect(screen.getByRole("button", { name: "Segment on vanda" })).toBeEnabled();
    expect(onResult).not.toHaveBeenCalled();
  });

  it("runs the same settings on a remote GPU without requiring a local checkpoint", async () => {
    installNative({ getCellposeStatus: vi.fn().mockResolvedValue(status(false)) });
    const start = vi.fn().mockResolvedValue(undefined), onResult = vi.fn(), onBatchConfiguration = vi.fn();
    const api = researchApi();
    render(<ResearchCellposePanel api={api} source={source} selection={selection} profileId="cellpose-sam-v2"
      busy={false} onBusy={vi.fn()} onError={vi.fn()} onResult={onResult} onBatchConfiguration={onBatchConfiguration}
      remoteTarget={{ alias: "vanda", device: "cuda", start }} />);
    const button = await screen.findByRole("button", { name: "Segment on vanda" });
    await waitFor(() => expect(button).toBeEnabled());
    expect(screen.queryByRole("button", { name: "Import checkpoint…" })).not.toBeInTheDocument();
    fireEvent.click(button);
    await waitFor(() => expect(start).toHaveBeenCalledWith([{ operation: "cellpose_run",
      source: { id: source.id, sha256: source.sha256 }, request: { source_id: source.id, selection,
        profile_id: "cellpose-sam-v2", settings: { ...recommended, device: "cuda" }, measurement_channels: [1], working_bytes: 512 * 1024 ** 2 } }]));
    expect(api.execute).not.toHaveBeenCalledWith("cellpose_run", expect.anything());
    expect(onResult).not.toHaveBeenCalled();
    expect(onBatchConfiguration).toHaveBeenLastCalledWith(expect.objectContaining({ settings: { ...recommended, device: "cuda" } }));
  });

  it("loads the exact profile and readiness without silently importing a model", async () => {
    const native = installNative({ getCellposeStatus: vi.fn().mockResolvedValue(status(false)) });
    renderPanel();

    expect(await screen.findByText("Import the exact local checkpoint.")).toBeVisible();
    expect(native.listProfiles).toHaveBeenCalledOnce();
    expect(native.getCellposeStatus).toHaveBeenCalledWith("cellpose-sam-v2");
    expect(native.importCellposeModel).not.toHaveBeenCalled();
    expect(native.downloadCellposeModel).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Segment image" })).toBeDisabled();
    expect(screen.getByText("Model, licence & validation")).toBeVisible();
    expect(screen.queryByText(/Opening an image never downloads a model/)).not.toBeInTheDocument();
  });

  it("imports only after the explicit readiness action and enables the verified profile", async () => {
    const native = installNative({ getCellposeStatus: vi.fn().mockResolvedValue(status(false)) });
    renderPanel();

    fireEvent.click(await screen.findByRole("button", { name: "Import checkpoint…" }));
    await waitFor(() => expect(native.importCellposeModel).toHaveBeenCalledWith("cellpose-sam-v2"));
    expect(await screen.findByText("Ready locally")).toBeVisible();
    expect(screen.getByRole("button", { name: "Segment image" })).toBeEnabled();
  });

  it("downloads only the explicitly selected checkpoint and keeps execution disabled until verified", async () => {
    let finish!: (value: CellposeStatus) => void;
    const downloadCellposeModel = vi.fn(() => new Promise<CellposeStatus>((resolve) => { finish = resolve; }));
    const native = installNative({ getCellposeStatus: vi.fn().mockResolvedValue(status(false)), downloadCellposeModel });
    renderPanel();
    fireEvent.click(await screen.findByRole("button", { name: "Download verified checkpoint" }));
    expect(downloadCellposeModel).toHaveBeenCalledWith("cellpose-sam-v2");
    expect(screen.getByRole("button", { name: "Segment image" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Downloading and verifying…" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Cancel download" }));
    await waitFor(() => expect(native.cancelCellposeDownload).toHaveBeenCalledWith("cellpose-sam-v2"));
    await act(async () => { finish(status(true)); });
    expect(screen.getByRole("button", { name: "Segment image" })).toBeEnabled();
    expect(native.importCellposeModel).not.toHaveBeenCalled();
  });

  it("ends cancellation feedback when the download actually settles", async () => {
    const download = deferred<CellposeStatus>(), cancel = deferred<boolean>();
    const native = installNative({ getCellposeStatus: vi.fn().mockResolvedValue(status(false)),
      downloadCellposeModel: vi.fn(() => download.promise), cancelCellposeDownload: vi.fn(() => cancel.promise) });
    const { onError } = renderPanel();
    fireEvent.click(await screen.findByRole("button", { name: "Download verified checkpoint" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel download" }));
    expect(screen.getByText("Requesting cancellation…")).toBeVisible();
    expect(screen.getByRole("button", { name: "Cancel download" })).toBeDisabled();
    await act(async () => { cancel.resolve(true); });
    expect(screen.getByText("Cancelling download…")).toBeVisible();
    expect(screen.getByRole("button", { name: "Downloading and verifying…" })).toBeDisabled();
    await act(async () => { download.reject(new Error("Model download cancelled. No checkpoint was imported.")); });
    expect(screen.queryByText(/Requesting cancellation|Cancelling download|Verification is finishing/u)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Download verified checkpoint" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Import checkpoint…" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Segment image" })).toBeDisabled();
    expect(onError).toHaveBeenCalledWith("Model download cancelled. No checkpoint was imported.");
    expect(native.cancelCellposeDownload).toHaveBeenCalledTimes(1);
  });

  it.each([true, false])("ignores a late cancellation acknowledgement (%s) after setup completion", async (accepted) => {
    const download = deferred<CellposeStatus>(), cancel = deferred<boolean>();
    const verifiedWithoutRuntime = { ...status(false), model: { ...status(false).model, present: true, verified: true } };
    installNative({ getCellposeStatus: vi.fn().mockResolvedValue(status(false)),
      downloadCellposeModel: vi.fn(() => download.promise), cancelCellposeDownload: vi.fn(() => cancel.promise) });
    const { onError } = renderPanel();
    fireEvent.click(await screen.findByRole("button", { name: "Download verified checkpoint" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel download" }));
    await act(async () => { download.resolve(verifiedWithoutRuntime); });
    expect(screen.getByRole("button", { name: "Import checkpoint…" })).toBeEnabled();
    await act(async () => { cancel.resolve(accepted); });
    expect(screen.queryByText(/Requesting cancellation|Cancelling download|Verification is finishing/u)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Segment image" })).toBeDisabled();
    expect(onError).not.toHaveBeenCalled();
  });

  it.each(["acknowledgement", "error"])("ignores a previous attempt's late cancel %s during a new download", async (reply) => {
    const first = deferred<CellposeStatus>(), second = deferred<CellposeStatus>(), cancel = deferred<boolean>();
    const downloadCellposeModel = vi.fn().mockImplementationOnce(() => first.promise).mockImplementationOnce(() => second.promise);
    installNative({ getCellposeStatus: vi.fn().mockResolvedValue(status(false)), downloadCellposeModel,
      cancelCellposeDownload: vi.fn(() => cancel.promise) });
    const { onError } = renderPanel();
    fireEvent.click(await screen.findByRole("button", { name: "Download verified checkpoint" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel download" }));
    await act(async () => { first.reject(new Error("Model download cancelled.")); });
    expect(screen.getByRole("button", { name: "Download verified checkpoint" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "Download verified checkpoint" }));
    expect(downloadCellposeModel).toHaveBeenCalledTimes(2);
    await act(async () => { if (reply === "error") cancel.reject(new Error("Late old cancellation error")); else cancel.resolve(true); });
    expect(screen.queryByText(/Requesting cancellation|Cancelling download|Verification is finishing/u)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Cancel download" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Downloading and verifying…" })).toBeDisabled();
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenLastCalledWith("Model download cancelled.");
    await act(async () => { second.resolve(status(true)); });
    expect(screen.getByText("Ready locally")).toBeVisible();
  });

  it.each(["acknowledgement", "error"])("discards late download failure and cancel %s after a profile change", async (reply) => {
    const download = deferred<CellposeStatus>(), cancel = deferred<boolean>();
    const originalProfile = { ...profile, id: "cellpose-sam" as const, name: "Cellpose-SAM", model: { ...profile.model, artifactId: "cpsam" } };
    const originalStatus = { ...status(false), profileId: "cellpose-sam" as const, model: { ...status(false).model, artifactId: "cpsam" } };
    const native = installNative({ listProfiles: vi.fn().mockResolvedValue([originalProfile, profile]),
      getCellposeStatus: vi.fn((id) => Promise.resolve(id === "cellpose-sam" ? originalStatus : status(false))),
      downloadCellposeModel: vi.fn(() => download.promise), cancelCellposeDownload: vi.fn(() => cancel.promise) });
    const props = { api: researchApi(), source, selection, busy: false, onBusy: vi.fn(), onError: vi.fn(), onResult: vi.fn() };
    const { rerender } = render(<ResearchCellposePanel {...props} profileId="cellpose-sam-v2" />);
    fireEvent.click(await screen.findByRole("button", { name: "Download verified checkpoint" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel download" }));
    rerender(<ResearchCellposePanel {...props} profileId="cellpose-sam" />);
    await waitFor(() => expect(native.getCellposeStatus).toHaveBeenLastCalledWith("cellpose-sam"));
    await act(async () => {
      download.reject(new Error("Old profile download failed"));
      if (reply === "error") cancel.reject(new Error("Old profile cancellation failed")); else cancel.resolve(false);
    });
    expect(screen.queryByText(/Requesting cancellation|Cancelling download|Verification is finishing/u)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Download verified checkpoint" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Segment image" })).toBeDisabled();
    expect(props.onError).not.toHaveBeenCalled();
  });

  it("allows retrying a failed live cancel request without ending the active download", async () => {
    const download = deferred<CellposeStatus>(), firstCancel = deferred<boolean>();
    const cancelCellposeDownload = vi.fn().mockImplementationOnce(() => firstCancel.promise).mockResolvedValueOnce(true);
    installNative({ getCellposeStatus: vi.fn().mockResolvedValue(status(false)),
      downloadCellposeModel: vi.fn(() => download.promise), cancelCellposeDownload });
    const { onError } = renderPanel();
    fireEvent.click(await screen.findByRole("button", { name: "Download verified checkpoint" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel download" }));
    await act(async () => { firstCancel.reject(new Error("Cancellation request failed")); });
    expect(onError).toHaveBeenCalledWith("Cancellation request failed");
    expect(screen.getByRole("button", { name: "Cancel download" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Downloading and verifying…" })).toBeDisabled();
    expect(screen.queryByText("Requesting cancellation…")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Cancel download" }));
    await screen.findByText("Cancelling download…"); expect(cancelCellposeDownload).toHaveBeenCalledTimes(2);
    await act(async () => { download.reject(new Error("Model download cancelled.")); });
    expect(screen.queryByText("Cancelling download…")).not.toBeInTheDocument();
  });

  it("does not treat a downloaded checkpoint as runtime readiness", async () => {
    const missingRuntime = { ...status(false), model: { ...status(false).model, present: true, verified: true } };
    installNative({ getCellposeStatus: vi.fn().mockResolvedValue(status(false)), downloadCellposeModel: vi.fn().mockResolvedValue(missingRuntime) });
    renderPanel();
    fireEvent.click(await screen.findByRole("button", { name: "Download verified checkpoint" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Download verified checkpoint" })).not.toBeInTheDocument());
    expect(screen.getByRole("button", { name: "Segment image" })).toBeDisabled();
  });

  it("ignores a completed download after switching to a different model profile", async () => {
    let finish!: (value: CellposeStatus) => void;
    const originalProfile = { ...profile, id: "cellpose-sam" as const, name: "Cellpose-SAM", model: { ...profile.model, artifactId: "cpsam" } };
    const originalStatus = { ...status(false), profileId: "cellpose-sam" as const, model: { ...status(false).model, artifactId: "cpsam" } };
    const native = installNative({
      listProfiles: vi.fn().mockResolvedValue([originalProfile, profile]),
      getCellposeStatus: vi.fn((id) => Promise.resolve(id === "cellpose-sam" ? originalStatus : status(false))),
      downloadCellposeModel: vi.fn(() => new Promise<CellposeStatus>(resolve => { finish = resolve; })),
    });
    const props = { api: researchApi(), source, selection, busy: false, onBusy: vi.fn(), onError: vi.fn(), onResult: vi.fn() };
    const { rerender } = render(<ResearchCellposePanel {...props} profileId="cellpose-sam-v2" />);
    fireEvent.click(await screen.findByRole("button", { name: "Download verified checkpoint" }));
    rerender(<ResearchCellposePanel {...props} profileId="cellpose-sam" />);
    await waitFor(() => expect(native.getCellposeStatus).toHaveBeenLastCalledWith("cellpose-sam"));
    await act(async () => { finish(status(true)); });
    expect(screen.getByRole("button", { name: "Segment image" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Download verified checkpoint" })).toBeEnabled();
    expect(screen.queryByText("Ready locally")).not.toBeInTheDocument();
    expect(props.onError).not.toHaveBeenCalled();
  });

  it("refuses a completed download for the wrong checkpoint identity", async () => {
    const mismatch = { ...status(true), model: { ...status(true).model, artifactId: "cpsam" } };
    installNative({ getCellposeStatus: vi.fn().mockResolvedValue(status(false)), downloadCellposeModel: vi.fn().mockResolvedValue(mismatch) });
    const { onError } = renderPanel();
    fireEvent.click(await screen.findByRole("button", { name: "Download verified checkpoint" }));
    await waitFor(() => expect(onError).toHaveBeenCalledWith(expect.stringContaining("does not match the selected model")));
    expect(screen.getByRole("button", { name: "Segment image" })).toBeDisabled();
  });

  it("blocks invalid numeric drafts, then executes corrected settings bound to the source", async () => {
    installNative();
    const execute = vi.fn().mockResolvedValue({ result });
    const onResult = vi.fn().mockResolvedValue(undefined);
    renderPanel({ api: researchApi(execute), onResult });

    const diameter = await screen.findByLabelText("Diameter");
    fireEvent.change(diameter, { target: { value: "not-a-number" } });
    fireEvent.blur(diameter);
    expect(diameter).toHaveAttribute("aria-invalid", "true");
    fireEvent.click(screen.getByRole("button", { name: "Segment image" }));

    expect(execute).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Segment image" })).toBeDisabled();
    fireEvent.change(diameter, { target: { value: "42" } });
    expect(screen.getByRole("button", { name: "Segment image" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "Segment image" }));
    await waitFor(() => expect(execute).toHaveBeenCalledWith("cellpose_run", {
      source_id: source.id,
      selection,
      profile_id: "cellpose-sam-v2",
      settings: expect.objectContaining({ diameter_px: 42 }),
      measurement_channels: [selection.c],
      working_bytes: 512 * 1024 ** 2,
    }));
    expect(onResult).toHaveBeenCalledWith(result);
  });

  it("lifts the exact profile, requested device, settings, channels, and budget for batching", async () => {
    installNative();
    const onBatchConfiguration = vi.fn();
    renderPanel({ onBatchConfiguration });

    await waitFor(() => expect(onBatchConfiguration).toHaveBeenLastCalledWith({
      configuredSourceId: source.id,
      profileId: "cellpose-sam-v2",
      settings: recommended,
      measurementChannels: [selection.c],
      workingBytes: 512 * 1024 ** 2,
    }));
    fireEvent.change(screen.getByLabelText("Diameter"), { target: { value: "invalid" } });
    expect(onBatchConfiguration).toHaveBeenLastCalledWith(null);
  });

  it("rejects a result whose source binding differs from the requested source", async () => {
    installNative();
    const onError = vi.fn();
    const onResult = vi.fn().mockResolvedValue(undefined);
    const execute = vi.fn().mockResolvedValue({
      result: { ...result, source_id: "e".repeat(32) },
    });
    renderPanel({ api: researchApi(execute), onError, onResult });

    fireEvent.click(await screen.findByRole("button", { name: "Segment image" }));
    await waitFor(() => expect(onError).toHaveBeenCalledWith("The Cellpose result does not match its source."));
    expect(onResult).not.toHaveBeenCalled();
  });

  it("blocks volumetric selections until a single plane is chosen", async () => {
    installNative();
    const execute = vi.fn();
    renderPanel({
      api: researchApi(execute),
      activeSelection: { ...selection, z_stop: 3 },
    });

    expect(await screen.findByText(/Choose a single Z plane to run/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Segment image" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Segment image" }));
    expect(execute).not.toHaveBeenCalled();
  });

  it("allows selecting 2 GiB memory allowance and includes it in batch configuration and execution", async () => {
    installNative();
    const execute = vi.fn().mockResolvedValue({ result });
    const onBatchConfiguration = vi.fn();
    renderPanel({ api: researchApi(execute), onBatchConfiguration });

    expect(await screen.findByRole("button", { name: "Segment image" })).toBeEnabled();
    const select = screen.getByLabelText("Cellpose memory allowance");
    expect(select).toHaveValue(String(512 * 1024 ** 2));

    fireEvent.change(select, { target: { value: String(2 * 1024 ** 3) } });
    expect(select).toHaveValue(String(2 * 1024 ** 3));

    await waitFor(() =>
      expect(onBatchConfiguration).toHaveBeenLastCalledWith(
        expect.objectContaining({
          workingBytes: 2 * 1024 ** 3,
        }),
      ),
    );

    fireEvent.click(screen.getByRole("button", { name: "Segment image" }));
    await waitFor(() =>
      expect(execute).toHaveBeenCalledWith(
        "cellpose_run",
        expect.objectContaining({
          working_bytes: 2 * 1024 ** 3,
        }),
      ),
    );
  });

  it("supports both cellpose-sam and cellpose-sam-v2 profile IDs", async () => {
    const native = installNative();
    const execute = vi.fn().mockResolvedValue({ result });
    const { rerender } = render(
      <ResearchCellposePanel
        api={researchApi(execute)}
        source={source}
        selection={selection}
        profileId="cellpose-sam"
        busy={false}
        onBusy={vi.fn()}
        onError={vi.fn()}
        onResult={vi.fn()}
      />,
    );

    await waitFor(() => expect(native.getCellposeStatus).toHaveBeenCalledWith("cellpose-sam"));

    rerender(
      <ResearchCellposePanel
        api={researchApi(execute)}
        source={source}
        selection={selection}
        profileId="cellpose-sam-v2"
        busy={false}
        onBusy={vi.fn()}
        onError={vi.fn()}
        onResult={vi.fn()}
      />,
    );

    await waitFor(() => expect(native.getCellposeStatus).toHaveBeenCalledWith("cellpose-sam-v2"));
  });

  it("allows selecting 4 GiB or 8 GiB allowance even when 2 GiB is recommended", async () => {
    installNative();
    const api = researchApi();
    api.recipeResources = vi.fn().mockResolvedValue({
      total_memory_bytes: 16 * 1024 ** 3,
      recommended_working_bytes: 2 * 1024 ** 3,
      limits: { min_bytes: 512 * 1024 ** 2, max_bytes: 8 * 1024 ** 3 },
    });
    const onBatchConfiguration = vi.fn();
    renderPanel({ api, onBatchConfiguration });

    expect(await screen.findByText(/16 GiB installed, 2 GiB recommended/i)).toBeVisible();
    const select = screen.getByLabelText("Cellpose memory allowance");

    // Select 4 GiB
    fireEvent.change(select, { target: { value: String(4 * 1024 ** 3) } });
    expect(select).toHaveValue(String(4 * 1024 ** 3));
    expect(await screen.findByText(/Above the 2 GiB recommendation/i)).toBeVisible();
    expect(onBatchConfiguration).toHaveBeenLastCalledWith(
      expect.objectContaining({
        workingBytes: 4 * 1024 ** 3,
      }),
    );

    // Select 8 GiB
    fireEvent.change(select, { target: { value: String(8 * 1024 ** 3) } });
    expect(select).toHaveValue(String(8 * 1024 ** 3));
    expect(onBatchConfiguration).toHaveBeenLastCalledWith(
      expect.objectContaining({
        workingBytes: 8 * 1024 ** 3,
      }),
    );

    // Click "Use recommended"
    const useRecommendedButton = screen.getByRole("button", { name: "Use recommended" });
    fireEvent.click(useRecommendedButton);
    expect(select).toHaveValue(String(2 * 1024 ** 3));
    expect(onBatchConfiguration).toHaveBeenLastCalledWith(
      expect.objectContaining({
        workingBytes: 2 * 1024 ** 3,
      }),
    );
  });

  it("disables memory allowance selection when busy", async () => {
    installNative();
    render(
      <ResearchCellposePanel
        api={researchApi()}
        source={source}
        selection={selection}
        profileId="cellpose-sam-v2"
        busy={true}
        onBusy={vi.fn()}
        onError={vi.fn()}
        onResult={vi.fn()}
      />,
    );

    const select = await screen.findByLabelText("Cellpose memory allowance");
    expect(select).toBeDisabled();
  });
});
