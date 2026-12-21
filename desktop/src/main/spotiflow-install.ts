import {
  checkedSpotiflowStatus,
  SPOTIFLOW_DEFAULT_ID,
  SPOTIFLOW_MODELS,
  spotiflowArchive,
  type SpotiflowId,
  type SpotiflowInstallPlan,
  type SpotiflowInstallProgress,
  type SpotiflowStatus,
} from "../shared/spotiflow";
import { ManagedRuntimeInstaller } from "./managed-runtime-install";
import { downloadModelArtifact } from "./model-download";
import { EngineWorkerClient } from "./worker-client";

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
        modelId: SPOTIFLOW_DEFAULT_ID,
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

  install(part: "runtime" | "weights", modelId?: SpotiflowId): Promise<SpotiflowStatus> {
    if (part === "runtime") {
      if (modelId !== undefined) throw new Error("Spotiflow runtime setup is shared.");
      return this.managed.installRuntime();
    }
    const artifact = spotiflowArchive(modelId);
    return this.managed.installWeights({
      label: "Spotiflow",
      tempPrefix: "loci-spotiflow-",
      fileName: SPOTIFLOW_MODELS[artifact.id].filename,
      artifact,
      modelId,
      installRpc: "research_spotiflow_install",
      checkStatus: value => checkedSpotiflowStatus(value, modelId),
    });
  }

  dispose(): Promise<void> {
    return this.managed.dispose();
  }

  forceDispose(): void {
    this.managed.forceDispose();
  }
}
