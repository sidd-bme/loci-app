import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  STARDIST2D_ARCHIVE,
  STARDIST2D_ARCHIVE_BYTES,
  STARDIST2D_ARCHIVE_SHA256,
  type StarDist2DStatus,
} from "../shared/stardist2d";
import type { downloadModelArtifact } from "./model-download";
import { STARDIST2D_DOWNLOADS, StarDist2DDownloads } from "./stardist2d-downloads";

let root: string;
beforeEach(async () => {
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "loci-stardist2d-dl-")));
});
afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

function fixture() {
  const ready: StarDist2DStatus = {
    platform_supported: true,
    runtime_ready: true,
    runtime_shared: true,
    model_ready: true,
    ready: true,
  };
  const adopt = vi.fn(async () => ready);
  const download = vi.fn<typeof downloadModelArtifact>(
    async (id, registry, target, { signal } = {}) => {
      if (signal?.aborted) throw new Error("cancelled");
      await fs.writeFile(target, "zip-bytes", { mode: 0o600 });
      return {
        artifactId: id,
        path: target,
        sha256: registry[0].sha256,
        sizeBytes: registry[0].sizeBytes,
      };
    },
  );
  const installer = new StarDist2DDownloads(async () => root, adopt, download);
  return { installer, download, adopt, ready };
}

describe("explicit managed StarDist 2D checkpoint download", () => {
  it("pins exact GitHub release metadata and cleans up its private download staging directory", async () => {
    expect(STARDIST2D_DOWNLOADS).toHaveLength(1);
    expect(STARDIST2D_DOWNLOADS[0]).toMatchObject({
      id: STARDIST2D_ARCHIVE,
      url: "https://github.com/stardist/stardist-models/releases/download/v0.1/python_2D_versatile_fluo.zip",
      sha256: STARDIST2D_ARCHIVE_SHA256,
      sizeBytes: STARDIST2D_ARCHIVE_BYTES,
      redirectOrigins: [
        "https://release-assets.githubusercontent.com",
        "https://objects.githubusercontent.com",
      ],
    });
    const { installer, download, adopt, ready } = fixture();
    await expect(installer.install()).resolves.toEqual(ready);
    expect(download).toHaveBeenCalledWith(
      STARDIST2D_ARCHIVE,
      STARDIST2D_DOWNLOADS,
      expect.any(String),
      { signal: expect.any(AbortSignal) },
    );
    expect(adopt).toHaveBeenCalledTimes(1);
    expect(await fs.readdir(root)).toEqual([]);
  });

  it("refuses concurrent downloads and supports cancellation without importing", async () => {
    const { installer, download, adopt } = fixture();
    let started!: () => void;
    const downloadStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    download.mockImplementationOnce(
      (_id, _registry, _file, { signal } = {}) =>
        new Promise((_resolve, reject) => {
          started();
          if (signal?.aborted) {
            reject(new Error("aborted"));
            return;
          }
          signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
        }),
    );
    const pending = installer.install();
    const pendingError = pending.then(() => null, (error: Error) => error);
    await downloadStarted;
    await expect(installer.install()).rejects.toThrow("active StarDist 2D download");
    expect(installer.cancel()).toBe(true);
    expect((await pendingError)?.message).toContain("cancelled");
    expect(adopt).not.toHaveBeenCalled();
    expect(await fs.readdir(root)).toEqual([]);
  });

  it("returns path-free errors when download or verification fails", async () => {
    const { installer, download, adopt } = fixture();
    download.mockRejectedValueOnce(new Error("/private/secret?token=abc"));
    await expect(installer.install()).rejects.toThrow(
      "could not be downloaded and verified",
    );
    expect(adopt).not.toHaveBeenCalled();
    expect(await fs.readdir(root)).toEqual([]);
  });
});
