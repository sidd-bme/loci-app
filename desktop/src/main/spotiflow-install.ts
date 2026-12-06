import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { checkedSpotiflowStatus, SPOTIFLOW_ARCHIVE, type SpotiflowInstallPlan, type SpotiflowInstallProgress, type SpotiflowStatus } from "../shared/spotiflow";
import { downloadModelArtifact } from "./model-download";
import { EngineWorkerClient } from "./worker-client";

type ActiveInstall = {
  id: string;
  part: "runtime" | "weights";
  abort: AbortController;
  progress: SpotiflowInstallProgress;
  finished: Promise<SpotiflowStatus>;
};
const bytes = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

/** Only explicit desktop setup starts a transfer. The control worker stays available for cancellation. */
export class SpotiflowInstaller {
  private active: ActiveInstall | null = null;
  private installer: EngineWorkerClient | null = null;

  constructor(private readonly control: EngineWorkerClient, private readonly tempRoot: () => string) {}

  async plan(): Promise<SpotiflowInstallPlan> {
    const p = await this.control.request<SpotiflowInstallPlan>("research_spotiflow_provision_plan", {});
    if (!p || typeof p.platform_supported !== "boolean" || !bytes(p.download_bytes) || !bytes(p.available_bytes) || !bytes(p.required_free_bytes))
      throw new Error("Could not estimate space for the Spotiflow installation.");
    return { platform_supported: p.platform_supported, download_bytes: p.download_bytes, available_bytes: p.available_bytes, required_free_bytes: p.required_free_bytes };
  }

  async progress(): Promise<SpotiflowInstallProgress | null> {
    const active = this.active;
    if (!active) return null;
    if (active.part === "weights") return { ...active.progress };
    const p = await this.control.request<SpotiflowInstallProgress>("research_spotiflow_provision_progress", { install_id: active.id });
    if (this.active !== active) return null;
    if (!p || !["pending", "running", "succeeded", "cancelled", "failed"].includes(p.state) ||
        !["pending", "download", "unpack", "install", "verify", "ready"].includes(p.phase) ||
        !bytes(p.completed_bytes) || !bytes(p.total_bytes) || p.completed_bytes > p.total_bytes)
      throw new Error("Invalid installation progress.");
    return { state: p.state, phase: p.phase, completed_bytes: p.completed_bytes, total_bytes: p.total_bytes };
  }

  async cancel(): Promise<boolean> {
    const active = this.active;
    if (!active) return false;
    if (active.part === "runtime") {
      const r = await this.control.request<{ cancel_requested: boolean }>("research_spotiflow_provision_cancel", { install_id: active.id });
      return r?.cancel_requested === true;
    }
    if (active.progress.phase !== "download") return false;
    active.abort.abort();
    return true;
  }

  async install(part: ActiveInstall["part"]): Promise<SpotiflowStatus> {
    if (this.active) throw new Error("A Spotiflow installation is already running.");
    // Work begins in a microtask so even an immediate second click observes this reservation.
    const active: ActiveInstall = {
      id: randomUUID().replaceAll("-", ""), part, abort: new AbortController(),
      progress: { state: "running", phase: "download", completed_bytes: 0, total_bytes: SPOTIFLOW_ARCHIVE.sizeBytes },
      finished: Promise.resolve().then(async () => {
        this.installer ??= new EngineWorkerClient();
        const result = part === "runtime"
          ? await this.installer.request("research_spotiflow_provision", { install_id: active.id }, 0)
          : await this.downloadWeights(active, this.installer);
        const status = checkedSpotiflowStatus(result);
        if (!(part === "runtime" ? status.runtime_ready : status.model_ready)) throw new Error("Spotiflow setup did not finish.");
        return status;
      }),
    };
    this.active = active;
    try { return await active.finished; }
    finally { this.active = null; }
  }

  private async downloadWeights(active: ActiveInstall, worker: EngineWorkerClient) {
    const parent = await fs.realpath(this.tempRoot());
    const directory = await fs.mkdtemp(path.join(parent, "loci-spotiflow-"));
    const initial = await fs.lstat(directory);
    const file = path.join(directory, "fluo_live.zip");
    let owned: Awaited<ReturnType<typeof fs.lstat>> | undefined;
    try {
      await downloadModelArtifact(SPOTIFLOW_ARCHIVE.id, [SPOTIFLOW_ARCHIVE], file, {
        signal: active.abort.signal,
        onProgress: n => { active.progress.completed_bytes = n; },
      });
      owned = await fs.lstat(file);
      if (!owned.isFile() || owned.nlink !== 1) throw new Error("The downloaded checkpoint changed.");
      active.abort.signal.throwIfAborted();
      active.progress.phase = "verify";
      return await worker.request("research_spotiflow_install", { path: file }, 0);
    } finally {
      const current = await fs.lstat(directory);
      if (current.isDirectory() && current.dev === initial.dev && current.ino === initial.ino) {
        const actual = owned && await fs.lstat(file).catch(() => undefined);
        if (owned && actual?.isFile() && actual.dev === owned.dev && actual.ino === owned.ino) await fs.unlink(file);
        await fs.rmdir(directory);
      }
    }
  }

  async dispose() {
    const active = this.active;
    if (active) {
      await this.cancel().catch(() => false);
      await active.finished.catch(() => undefined);
    }
    await this.installer?.dispose();
  }

  forceDispose() {
    this.active?.abort.abort();
    if (this.active?.part === "runtime") void this.cancel().catch(() => false);
    this.installer?.forceDispose();
  }
}
