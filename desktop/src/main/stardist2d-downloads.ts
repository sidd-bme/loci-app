import { promises as fs } from "node:fs";
import path from "node:path";
import {
  STARDIST2D_ARCHIVE,
  STARDIST2D_ARCHIVE_BYTES,
  STARDIST2D_ARCHIVE_SHA256,
  checkedStarDist2DStatus,
  type StarDist2DStatus,
} from "../shared/stardist2d";
import { downloadModelArtifact, type PinnedModelArtifact } from "./model-download";

export const STARDIST2D_DOWNLOADS: readonly PinnedModelArtifact[] = [
  {
    id: STARDIST2D_ARCHIVE,
    url: `https://github.com/stardist/stardist-models/releases/download/v0.1/${STARDIST2D_ARCHIVE}`,
    sha256: STARDIST2D_ARCHIVE_SHA256,
    sizeBytes: STARDIST2D_ARCHIVE_BYTES,
    redirectOrigins: [
      "https://release-assets.githubusercontent.com",
      "https://objects.githubusercontent.com",
    ],
  },
];

/** Explicit main-process download of the pinned StarDist 2D checkpoint ZIP. Never installs a Python runtime. */
export class StarDist2DDownloads {
  private active: { abort: AbortController; importing: boolean } | null = null;

  constructor(
    private readonly directory: () => Promise<string>,
    private readonly adopt: (filename: string) => Promise<StarDist2DStatus>,
    private readonly download = downloadModelArtifact,
  ) {}

  cancel(): boolean {
    if (!this.active || this.active.importing) return false;
    this.active.abort.abort();
    return true;
  }

  async install(): Promise<StarDist2DStatus> {
    if (this.active) throw new Error("Finish or cancel the active StarDist 2D download first.");
    const active = { abort: new AbortController(), importing: false };
    this.active = active;
    let directory: string | undefined;
    let directoryIdentity: Awaited<ReturnType<typeof fs.lstat>> | undefined;
    let artifact: { path: string; dev: number; ino: number } | undefined;
    try {
      const root = await fs.realpath(await this.directory());
      directory = await fs.mkdtemp(path.join(root, ".stardist2d-download-"));
      await fs.chmod(directory, 0o700);
      directoryIdentity = await fs.lstat(directory);
      const downloaded = await this.download(
        STARDIST2D_ARCHIVE,
        STARDIST2D_DOWNLOADS,
        path.join(directory, STARDIST2D_ARCHIVE),
        { signal: active.abort.signal },
      );
      const stat = await fs.lstat(downloaded.path);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) throw new Error();
      artifact = { path: downloaded.path, dev: stat.dev, ino: stat.ino };
      if (active.abort.signal.aborted) throw new Error();
      active.importing = true;
      const status = checkedStarDist2DStatus(await this.adopt(downloaded.path));
      if (!status.model_ready) throw new Error();
      return status;
    } catch {
      throw new Error(
        active.abort.signal.aborted
          ? "StarDist 2D checkpoint download cancelled. No checkpoint was imported."
          : "The StarDist 2D checkpoint could not be downloaded and verified. Retry, or choose the local ZIP archive.",
      );
    } finally {
      try {
        if (directory && directoryIdentity) {
          const current = await fs.lstat(directory);
          if (
            current.isDirectory() &&
            !current.isSymbolicLink() &&
            current.dev === directoryIdentity.dev &&
            current.ino === directoryIdentity.ino
          ) {
            if (artifact) {
              const file = await fs.lstat(artifact.path);
              if (
                file.isFile() &&
                !file.isSymbolicLink() &&
                file.dev === artifact.dev &&
                file.ino === artifact.ino
              ) {
                await fs.unlink(artifact.path);
              }
            }
            await fs.rmdir(directory);
          }
        }
      } catch {
        /* A substituted or non-empty directory remains intact for recovery. */
      }
      if (this.active === active) this.active = null;
    }
  }
}
