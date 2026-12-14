import { mkdtempSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

// The serial worker checks this private lease at bounded checkpoints. Keep the
// worker and its response alive through SQLite commit/rollback.
export class WorkerOperation {
  constructor(private readonly prefix: "loci-cytassist-" | "loci-result-search-", private readonly message: string) {}

  private marker: string | null = null;
  private cancelled = false;

  check(): void {
    if (this.cancelled) throw new Error(this.message);
  }

  cancel(): void {
    this.cancelled = true;
    this.release();
  }

  async run<T>(request: (marker: string) => Promise<T>): Promise<T> {
    this.check();
    this.marker = mkdtempSync(path.join(tmpdir(), this.prefix));
    try {
      return await request(this.marker);
    } finally {
      this.release();
    }
  }

  private release(): void {
    if (!this.marker) return;
    try {
      rmdirSync(this.marker);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    this.marker = null;
  }
}
