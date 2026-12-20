// @vitest-environment node
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  STARDIST2D_ARCHIVE,
  STARDIST2D_ARCHIVE_BYTES,
  STARDIST2D_ARCHIVE_SHA256,
  STARDIST2D_DEFAULT_ID,
  starDist2DIdentity,
  type StarDist2DStatus,
} from "../shared/stardist2d";
import {
  TAPENADE_ARCHIVE_BYTES,
  TAPENADE_ARCHIVE_SHA256,
  TAPENADE_ARCHIVE_URL,
  TAPENADE_MODEL_ID,
  type TapenadeStatus,
} from "../shared/tapenade";
import type { downloadModelArtifact } from "./model-download";
import { StarDistInstaller } from "./stardist-install";
import type { EngineWorkerClient } from "./worker-client";

let tempRoot: string;

beforeEach(async () => {
  tempRoot = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "loci-stardist-inst-")));
});

afterEach(async () => {
  await fs.rm(tempRoot, { recursive: true, force: true });
});

function createHarness() {
  const control = {
    request: vi.fn(),
    dispose: vi.fn().mockResolvedValue(undefined),
    forceDispose: vi.fn(),
  } as unknown as EngineWorkerClient & {
    request: ReturnType<typeof vi.fn>;
    dispose: ReturnType<typeof vi.fn>;
    forceDispose: ReturnType<typeof vi.fn>;
  };
  const worker = {
    request: vi.fn(),
    dispose: vi.fn().mockResolvedValue(undefined),
    forceDispose: vi.fn(),
  } as unknown as EngineWorkerClient & {
    request: ReturnType<typeof vi.fn>;
    dispose: ReturnType<typeof vi.fn>;
    forceDispose: ReturnType<typeof vi.fn>;
  };
  const download = vi.fn<typeof downloadModelArtifact>(
    async (id, registry, target, { signal, onProgress } = {}) => {
      if (signal?.aborted) throw new Error("Model download cancelled.");
      onProgress?.(Math.floor(registry[0].sizeBytes / 2));
      await fs.writeFile(target, "zip-bytes", { mode: 0o600 });
      onProgress?.(registry[0].sizeBytes);
      return {
        artifactId: id,
        path: target,
        sha256: registry[0].sha256,
        sizeBytes: registry[0].sizeBytes,
      };
    },
  );
  const installer = new StarDistInstaller(
    control,
    () => tempRoot,
    download,
    () => worker,
  );
  return { installer, control, worker, download };
}

describe("StarDistInstaller", () => {
  it("validates the StarDist provision plan including model_id and exact byte counts", async () => {
    const { installer, control } = createHarness();
    control.request.mockResolvedValueOnce({
      model_id: TAPENADE_MODEL_ID,
      platform_supported: true,
      download_bytes: 432_214_228,
      required_free_bytes: 4_294_967_296,
      available_bytes: 20_000_000_000,
    });
    await expect(installer.plan()).resolves.toEqual({
      platform_supported: true,
      download_bytes: 432_214_228,
      required_free_bytes: 4_294_967_296,
      available_bytes: 20_000_000_000,
    });
    expect(control.request).toHaveBeenCalledWith("research_stardist_provision_plan", {});

    control.request.mockResolvedValueOnce({
      model_id: "wrong-model",
      platform_supported: true,
      download_bytes: 432_214_228,
      required_free_bytes: 4_294_967_296,
      available_bytes: 20_000_000_000,
    });
    await expect(installer.plan()).rejects.toThrow(/estimate space/i);
  });

  it("provisions the shared CPU runtime on a dedicated worker, tracks progress/cancel, and blocks concurrent 2D/3D installs", async () => {
    const { installer, control, worker } = createHarness();
    let finishProvision!: (value: TapenadeStatus & { model_id: string }) => void;
    worker.request.mockImplementationOnce(
      () => new Promise((resolve) => { finishProvision = resolve; }),
    );
    control.request.mockImplementation(async (method: string) => {
      if (method === "research_stardist_provision_progress") {
        return {
          state: "running",
          phase: "download",
          completed_bytes: 120_000_000,
          total_bytes: 432_214_228,
        };
      }
      if (method === "research_stardist_provision_cancel") {
        return { cancel_requested: true };
      }
      throw new Error(`Unexpected RPC ${method}`);
    });

    expect(installer.isActive()).toBe(false);
    expect(await installer.progress()).toBeNull();
    expect(await installer.cancel()).toBe(false);

    const pending = installer.install("runtime");
    expect(installer.isActive()).toBe(true);

    // Concurrent clicks from either profile are rejected immediately before any worker work finishes.
    await expect(installer.install("runtime")).rejects.toThrow(/already running/);
    await expect(installer.install("tapenade-weights")).rejects.toThrow(/already running/);
    await expect(installer.install("stardist2d-weights")).rejects.toThrow(/already running/);

    await vi.waitFor(() => expect(finishProvision).toBeTypeOf("function"));
    const [rpc, params, timeout] = worker.request.mock.calls[0];
    expect(rpc).toBe("research_stardist_provision");
    expect(params).toEqual({ install_id: expect.stringMatching(/^[a-f0-9]{32}$/) });
    expect(timeout).toBe(0);

    await expect(installer.progress()).resolves.toEqual({
      state: "running",
      phase: "download",
      completed_bytes: 120_000_000,
      total_bytes: 432_214_228,
    });
    expect(control.request).toHaveBeenCalledWith("research_stardist_provision_progress", params);

    await expect(installer.cancel()).resolves.toBe(true);
    expect(control.request).toHaveBeenCalledWith("research_stardist_provision_cancel", params);

    finishProvision({
      model_id: TAPENADE_MODEL_ID,
      platform_supported: true,
      runtime_ready: true,
      model_ready: false,
      ready: false,
    });

    await expect(pending).resolves.toEqual({
      platform_supported: true,
      runtime_ready: true,
      model_ready: false,
      ready: false,
    });
    expect(installer.isActive()).toBe(false);
    expect(await installer.progress()).toBeNull();
  });

  it("rejects incomplete runtime provisioning results where runtime_ready is false", async () => {
    const { installer, worker } = createHarness();
    worker.request.mockResolvedValueOnce({
      model_id: TAPENADE_MODEL_ID,
      platform_supported: true,
      runtime_ready: false,
      model_ready: false,
      ready: false,
    });
    await expect(installer.install("runtime")).rejects.toThrow(/did not finish/);
  });

  it("downloads the pinned Tapenade Zenodo 14748083 ZIP with exact size/checksum and cleans up temp storage", async () => {
    const { installer, worker, download } = createHarness();
    const ready: TapenadeStatus = {
      platform_supported: true,
      runtime_ready: true,
      model_ready: true,
      ready: true,
    };
    worker.request.mockResolvedValueOnce({ model_id: TAPENADE_MODEL_ID, ...ready });

    await expect(installer.install("tapenade-weights")).resolves.toEqual(ready);
    expect(download).toHaveBeenCalledWith(
      TAPENADE_MODEL_ID,
      [
        {
          id: TAPENADE_MODEL_ID,
          url: TAPENADE_ARCHIVE_URL,
          sha256: TAPENADE_ARCHIVE_SHA256,
          sizeBytes: TAPENADE_ARCHIVE_BYTES,
        },
      ],
      expect.stringMatching(/stardist_tapenade_model\.zip$/),
      { signal: expect.any(AbortSignal), onProgress: expect.any(Function) },
    );
    expect(worker.request).toHaveBeenCalledWith(
      "research_tapenade_install",
      { path: expect.stringMatching(/stardist_tapenade_model\.zip$/) },
      0,
    );
    expect(await fs.readdir(tempRoot)).toEqual([]);
  });

  it("downloads the pinned StarDist 2D ZIP, reports progress, supports cancellation during download, and refuses cancel during verify", async () => {
    const { installer, worker, download } = createHarness();
    let finishDownload!: () => void;
    let finishAdopt!: (status: StarDist2DStatus) => void;
    download.mockImplementationOnce(async (id, registry, target, { signal, onProgress } = {}) => {
      onProgress?.(2_000_000);
      await new Promise<void>((resolve, reject) => {
        finishDownload = resolve;
        signal?.addEventListener("abort", () => reject(new Error("Model download cancelled.")), {
          once: true,
        });
      });
      await fs.writeFile(target, "zip-bytes", { mode: 0o600 });
      onProgress?.(registry[0].sizeBytes);
      return {
        artifactId: id,
        path: target,
        sha256: registry[0].sha256,
        sizeBytes: registry[0].sizeBytes,
      };
    });
    worker.request.mockImplementationOnce(
      () => new Promise((resolve) => { finishAdopt = resolve; }),
    );

    const pending = installer.install("stardist2d-weights");
    await vi.waitFor(() => expect(finishDownload).toBeTypeOf("function"));
    await expect(installer.progress()).resolves.toEqual({
      state: "running",
      phase: "download",
      completed_bytes: 2_000_000,
      total_bytes: STARDIST2D_ARCHIVE_BYTES,
    });

    finishDownload();
    await vi.waitFor(() => expect(finishAdopt).toBeTypeOf("function"));
    await expect(installer.progress()).resolves.toEqual({
      state: "running",
      phase: "verify",
      completed_bytes: STARDIST2D_ARCHIVE_BYTES,
      total_bytes: STARDIST2D_ARCHIVE_BYTES,
    });
    // Cannot cancel once verification/adoption has started.
    await expect(installer.cancel()).resolves.toBe(false);

    const ready: StarDist2DStatus = {
      platform_supported: true,
      runtime_ready: true,
      runtime_shared: true,
      model_ready: true,
      ready: true,
    };
    finishAdopt({ ...ready, ...starDist2DIdentity(STARDIST2D_DEFAULT_ID) });
    await expect(pending).resolves.toEqual(ready);
    expect(worker.request).toHaveBeenCalledWith("research_stardist2d_install", {
      path: expect.stringMatching(/python_2D_versatile_fluo\.zip$/),
    }, 0);
    expect(download).toHaveBeenCalledWith(
      STARDIST2D_ARCHIVE,
      [
        expect.objectContaining({
          id: STARDIST2D_ARCHIVE,
          sha256: STARDIST2D_ARCHIVE_SHA256,
          sizeBytes: STARDIST2D_ARCHIVE_BYTES,
        }),
      ],
      expect.stringMatching(/python_2D_versatile_fluo\.zip$/),
      { signal: expect.any(AbortSignal), onProgress: expect.any(Function) },
    );
    expect(await fs.readdir(tempRoot)).toEqual([]);
  });

  it("binds managed download, progress, adoption and verified worker identity to DSB2018", async () => {
    const { installer, worker, download } = createHarness();
    const modelId = "stardist-2d-paper-dsb2018";
    const ready = {
      ...starDist2DIdentity(modelId),
      platform_supported: true, runtime_ready: true, runtime_shared: true, model_ready: true, ready: true,
    };
    worker.request.mockResolvedValueOnce(ready);
    const pending = installer.install("stardist2d-weights", modelId);
    await expect(installer.progress()).resolves.toMatchObject({ phase: "download", total_bytes: 5_231_396 });
    await expect(pending).resolves.toEqual(ready);
    expect(download).toHaveBeenCalledWith(
      "python_2D_paper_dsb2018.zip",
      [expect.objectContaining({ id: ready.archive_name, sizeBytes: 5_231_396, sha256: ready.archive_sha256 })],
      expect.any(String),
      { signal: expect.any(AbortSignal), onProgress: expect.any(Function) },
    );
    expect(worker.request).toHaveBeenCalledWith("research_stardist2d_install", {
      model_id: modelId,
      path: expect.stringMatching(/python_2D_paper_dsb2018\.zip$/),
    }, 0);
    worker.request.mockResolvedValueOnce({ ...ready, archive_sha256: STARDIST2D_ARCHIVE_SHA256 });
    await expect(installer.install("stardist2d-weights", modelId)).rejects.toThrow(/setup status/);
    expect(await fs.readdir(tempRoot)).toEqual([]);
  });

  it("cancels an active install and disposes the dedicated worker on dispose()", async () => {
    const { installer, control, worker } = createHarness();
    let rejectProvision!: (error: Error) => void;
    worker.request.mockImplementationOnce(
      () => new Promise((_resolve, reject) => { rejectProvision = reject; }),
    );
    control.request.mockImplementationOnce(async () => {
      rejectProvision(new Error("StarDist setup cancelled."));
      return { cancel_requested: true };
    });

    const pending = installer.install("runtime");
    const settled = pending.catch((error: Error) => error.message);
    await vi.waitFor(() => expect(rejectProvision).toBeTypeOf("function"));

    await installer.dispose();
    await expect(settled).resolves.toBe("StarDist setup cancelled.");
    expect(control.request).toHaveBeenCalledWith("research_stardist_provision_cancel", {
      install_id: expect.stringMatching(/^[a-f0-9]{32}$/),
    });
    expect(worker.dispose).toHaveBeenCalledTimes(1);
    expect(installer.isActive()).toBe(false);
  });
});
