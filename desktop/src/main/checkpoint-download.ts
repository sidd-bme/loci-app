import { promises as fs } from "node:fs";
import path from "node:path";
import { downloadModelArtifact, type PinnedModelArtifact } from "./model-download";

/** Downloads one registered checkpoint and lets its engine importer verify and publish it. */
export class CheckpointDownload<Status extends { model_ready: boolean }> {
  private active: { abort: AbortController; importing: boolean } | null = null;

  constructor(
    private readonly name: string,
    private readonly checkpoint: PinnedModelArtifact,
    private readonly directory: () => Promise<string>,
    private readonly adopt: (filename: string) => Promise<Status>,
    private readonly download = downloadModelArtifact,
  ) {}

  cancel(): boolean {
    if (!this.active || this.active.importing) return false;
    this.active.abort.abort();
    return true;
  }

  async install(): Promise<Status> {
    if (this.active) throw new Error(`Finish or cancel the active ${this.name} download first.`);
    const active = { abort: new AbortController(), importing: false };
    this.active = active;
    let directory: string | undefined;
    let directoryIdentity: Awaited<ReturnType<typeof fs.lstat>> | undefined;
    let artifact: { path: string; dev: number; ino: number } | undefined;
    try {
      const root = await fs.realpath(await this.directory());
      directory = await fs.mkdtemp(path.join(root, ".model-download-"));
      await fs.chmod(directory, 0o700);
      directoryIdentity = await fs.lstat(directory);
      const downloaded = await this.download(
        this.checkpoint.id,
        [this.checkpoint],
        path.join(directory, this.checkpoint.id),
        { signal: active.abort.signal },
      );
      const stat = await fs.lstat(downloaded.path);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) throw new Error();
      artifact = { path: downloaded.path, dev: stat.dev, ino: stat.ino };
      if (active.abort.signal.aborted) throw new Error();
      active.importing = true;
      const status = await this.adopt(downloaded.path);
      if (!status.model_ready) throw new Error();
      return status;
    } catch {
      throw new Error(
        active.abort.signal.aborted
          ? `${this.name} checkpoint download cancelled. No checkpoint was imported.`
          : `The ${this.name} checkpoint could not be downloaded and verified. Retry, or choose the verified local checkpoint.`,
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
