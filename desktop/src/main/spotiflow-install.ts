import {
  checkedSpotiflowStatus,
  SPOTIFLOW_ARCHIVE,
  type SpotiflowInstallPlan,
  type SpotiflowInstallProgress,
  type SpotiflowStatus,
} from "../shared/spotiflow";
import { ManagedRuntimeInstaller } from "./managed-runtime-install";
import { downloadModelArtifact } from "./model-download";
import { EngineWorkerClient } from "./worker-client";

const SPOTIFLOW_WEIGHTS = {
  label: "Spotiflow",
  tempPrefix: "loci-spotiflow-",
  fileName: "fluo_live.zip",
  artifact: SPOTIFLOW_ARCHIVE,
  installRpc: "research_spotiflow_install",
  checkStatus: checkedSpotiflowStatus,
} as const;

/** Only explicit desktop setup starts a transfer. The control worker stays available for cancellation. */
export class SpotiflowInstaller {
  private readonly managed: ManagedRuntimeInstaller<SpotiflowStatus>;

  constructor(
    control: EngineWorkerClient,
    tempRoot: () => string,
    download = downloadModelArtifact,
    createWorker = () => new EngineWorkerClient(),
  ) {
    this.managed = new ManagedRuntimeInstaller(
      control,
      tempRoot,
      {
        label: "Spotiflow",
        modelId: SPOTIFLOW_ARCHIVE.id,
        planRpc: "research_spotiflow_provision_plan",
        provisionRpc: "research_spotiflow_provision",
        progressRpc: "research_spotiflow_provision_progress",
        cancelRpc: "research_spotiflow_provision_cancel",
        checkRuntimeStatus: checkedSpotiflowStatus,
      },
      download,
      createWorker,
    );
  }

  isActive(): boolean {
    return this.managed.isActive();
  }

  plan(): Promise<SpotiflowInstallPlan> {
    return this.managed.plan();
  }

  progress(): Promise<SpotiflowInstallProgress | null> {
    return this.managed.progress();
  }

  cancel(): Promise<boolean> {
    return this.managed.cancel();
  }

  install(part: "runtime" | "weights"): Promise<SpotiflowStatus> {
    return part === "runtime"
      ? this.managed.installRuntime()
      : this.managed.installWeights(SPOTIFLOW_WEIGHTS);
  }

  dispose(): Promise<void> {
    return this.managed.dispose();
  }

  forceDispose(): void {
    this.managed.forceDispose();
  }
}
