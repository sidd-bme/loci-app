import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import type {
  ManagedRuntimeInstallPlan,
  ManagedRuntimeInstallProgress,
} from "../shared/managed-runtime-install";
import { downloadModelArtifact, type PinnedModelArtifact } from "./model-download";
import { EngineWorkerClient } from "./worker-client";

export interface ManagedRuntimeConfig<TRuntimeStatus extends { runtime_ready: boolean }> {
  label: string;
  modelId: string;
  planRpc: string;
  provisionRpc: string;
  progressRpc: string;
  cancelRpc: string;
  checkRuntimeStatus: (value: unknown) => TRuntimeStatus;
}

export interface ManagedWeightSpec<TStatus extends { model_ready: boolean }> {
  label: string;
  tempPrefix: string;
  fileName: string;
  artifact: PinnedModelArtifact;
  installRpc: string;
  modelId?: string;
  checkStatus: (value: unknown) => TStatus;
}

type ActiveInstall = {
  id: string;
  kind: "runtime" | "weights";
  abort: AbortController;
  progress: ManagedRuntimeInstallProgress;
  finished: Promise<unknown>;
};

const bytes = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

/** Only explicit desktop setup starts a transfer. The control worker stays available for cancellation. */
export class ManagedRuntimeInstaller<TRuntimeStatus extends { runtime_ready: boolean }> {
  private active: ActiveInstall | null = null;
  private installer: EngineWorkerClient | null = null;

  constructor(
    private readonly control: EngineWorkerClient,
    private readonly tempRoot: () => string,
    private readonly config: ManagedRuntimeConfig<TRuntimeStatus>,
    private readonly download: typeof downloadModelArtifact = downloadModelArtifact,
    private readonly createWorker: () => EngineWorkerClient = () => new EngineWorkerClient(),
  ) {}

  isActive(): boolean {
    return this.active !== null;
  }

  async plan(): Promise<ManagedRuntimeInstallPlan> {
    const p = await this.control.request<ManagedRuntimeInstallPlan & { model_id?: unknown }>(
      this.config.planRpc,
      {},
    );
    if (
      !p ||
      p.model_id !== this.config.modelId ||
      typeof p.platform_supported !== "boolean" ||
      !bytes(p.download_bytes) ||
      !bytes(p.available_bytes) ||
      !bytes(p.required_free_bytes)
    ) {
      throw new Error(`Could not estimate space for the ${this.config.label} installation.`);
    }
    return {
      platform_supported: p.platform_supported,
      download_bytes: p.download_bytes,
      available_bytes: p.available_bytes,
      required_free_bytes: p.required_free_bytes,
    };
  }

  async progress(): Promise<ManagedRuntimeInstallProgress | null> {
    const active = this.active;
    if (!active) return null;
    if (active.kind === "weights") return { ...active.progress };
    const p = await this.control.request<ManagedRuntimeInstallProgress>(
      this.config.progressRpc,
      { install_id: active.id },
    );
    if (this.active !== active) return null;
    if (
      !p ||
      !["pending", "running", "succeeded", "cancelled", "failed"].includes(p.state) ||
      !["pending", "download", "unpack", "install", "verify", "ready"].includes(p.phase) ||
      !bytes(p.completed_bytes) ||
      !bytes(p.total_bytes) ||
      p.completed_bytes > p.total_bytes
    ) {
      throw new Error("Invalid installation progress.");
    }
    return {
      state: p.state,
      phase: p.phase,
      completed_bytes: p.completed_bytes,
      total_bytes: p.total_bytes,
    };
  }

  async cancel(): Promise<boolean> {
    const active = this.active;
    if (!active) return false;
    if (active.kind === "runtime") {
      const r = await this.control.request<{ cancel_requested: boolean }>(
        this.config.cancelRpc,
        { install_id: active.id },
      );
      return r?.cancel_requested === true;
    }
    if (active.progress.phase !== "download") return false;
    active.abort.abort();
    return true;
  }

  async installRuntime(): Promise<TRuntimeStatus> {
    if (this.active) {
      throw new Error(`A ${this.config.label} installation is already running.`);
    }
    // Work begins in a microtask so even an immediate second click observes this reservation.
    const active: ActiveInstall = {
      id: randomUUID().replaceAll("-", ""),
      kind: "runtime",
      abort: new AbortController(),
      progress: { state: "pending", phase: "pending", completed_bytes: 0, total_bytes: 0 },
      finished: Promise.resolve().then(async () => {
        this.installer ??= this.createWorker();
        const result = await this.installer.request(
          this.config.provisionRpc,
          { install_id: active.id },
          0,
        );
        const status = this.config.checkRuntimeStatus(result);
        if (!status.runtime_ready) {
          throw new Error(`${this.config.label} setup did not finish.`);
        }
        return status;
      }),
    };
    this.active = active;
    try {
      return (await active.finished) as TRuntimeStatus;
    } finally {
      if (this.active === active) this.active = null;
    }
  }

  async installWeights<TStatus extends { model_ready: boolean }>(
    spec: ManagedWeightSpec<TStatus>,
  ): Promise<TStatus> {
    if (this.active) {
      throw new Error(`A ${this.config.label} installation is already running.`);
    }
    const active: ActiveInstall = {
      id: randomUUID().replaceAll("-", ""),
      kind: "weights",
      abort: new AbortController(),
      progress: {
        state: "running",
        phase: "download",
        completed_bytes: 0,
        total_bytes: spec.artifact.sizeBytes,
      },
      finished: Promise.resolve().then(async () => {
        this.installer ??= this.createWorker();
        const result = await this.downloadWeights(active, this.installer, spec);
        const status = spec.checkStatus(result);
        if (!status.model_ready) {
          throw new Error(`${spec.label} setup did not finish.`);
        }
        return status;
      }),
    };
    this.active = active;
    try {
      return (await active.finished) as TStatus;
    } finally {
      if (this.active === active) this.active = null;
    }
  }

  private async downloadWeights<TStatus extends { model_ready: boolean }>(
    active: ActiveInstall,
    worker: EngineWorkerClient,
    spec: ManagedWeightSpec<TStatus>,
  ): Promise<unknown> {
    let directory: string | undefined;
    let initial: Awaited<ReturnType<typeof fs.lstat>> | undefined;
    let file: string | undefined;
    let owned: Awaited<ReturnType<typeof fs.lstat>> | undefined;
    try {
      try {
        const parent = await fs.realpath(this.tempRoot());
        directory = await fs.mkdtemp(path.join(parent, spec.tempPrefix));
        await fs.chmod(directory, 0o700);
        initial = await fs.lstat(directory);
        file = path.join(directory, spec.fileName);
      } catch {
        throw new Error(`Could not prepare private storage for the ${spec.label} checkpoint download.`);
      }
      await this.download(spec.artifact.id, [spec.artifact], file, {
        signal: active.abort.signal,
        onProgress: (n) => {
          active.progress.completed_bytes = n;
        },
      });
      owned = await fs.lstat(file);
      if (!owned.isFile() || owned.isSymbolicLink() || owned.nlink !== 1) {
        throw new Error("The downloaded checkpoint changed.");
      }
      active.abort.signal.throwIfAborted();
      active.progress.phase = "verify";
      const params = spec.modelId === undefined ? { path: file } : { path: file, model_id: spec.modelId };
      return await worker.request(spec.installRpc, params, 0);
    } finally {
      try {
        if (directory && initial) {
          const current = await fs.lstat(directory);
          if (
            current.isDirectory() &&
            !current.isSymbolicLink() &&
            current.dev === initial.dev &&
            current.ino === initial.ino
          ) {
            if (file && owned) {
              const actual = await fs.lstat(file).catch(() => undefined);
              if (
                actual?.isFile() &&
                !actual.isSymbolicLink() &&
                actual.dev === owned.dev &&
                actual.ino === owned.ino
              ) {
                await fs.unlink(file);
              }
            }
            await fs.rmdir(directory);
          }
        }
      } catch {
        /* A substituted or non-empty directory remains intact for recovery. */
      }
    }
  }

  async dispose(): Promise<void> {
    const active = this.active;
    if (active) {
      await this.cancel().catch(() => false);
      await active.finished.catch(() => undefined);
    }
    await this.installer?.dispose();
  }

  forceDispose(): void {
    this.active?.abort.abort();
    if (this.active?.kind === "runtime") void this.cancel().catch(() => false);
    this.installer?.forceDispose();
  }
}
