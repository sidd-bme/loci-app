import {
  checkedStarDist2DStatus,
  STARDIST2D_ARCHIVE,
  type StarDist2DStatus,
} from "../shared/stardist2d";
import {
  checkedTapenadeStatus,
  TAPENADE_ARCHIVE,
  TAPENADE_ARCHIVE_ARTIFACT,
  TAPENADE_MODEL_ID,
  type StarDistInstallPlan,
  type StarDistInstallProgress,
  type TapenadeStatus,
} from "../shared/tapenade";
import { ManagedRuntimeInstaller } from "./managed-runtime-install";
import { downloadModelArtifact } from "./model-download";
import { STARDIST2D_DOWNLOADS } from "./stardist2d-downloads";
import { EngineWorkerClient } from "./worker-client";

const TAPENADE_WEIGHTS = {
  label: "Tapenade 3D",
  tempPrefix: "loci-tapenade-",
  fileName: TAPENADE_ARCHIVE,
  artifact: TAPENADE_ARCHIVE_ARTIFACT,
  installRpc: "research_tapenade_install",
  checkStatus: checkedTapenadeStatus,
} as const;

const STARDIST2D_WEIGHTS = {
  label: "StarDist 2D",
  tempPrefix: "loci-stardist2d-",
  fileName: STARDIST2D_ARCHIVE,
  artifact: STARDIST2D_DOWNLOADS[0],
  installRpc: "research_stardist2d_install",
  checkStatus: checkedStarDist2DStatus,
} as const;

export type StarDistInstallPart = "runtime" | "tapenade-weights" | "stardist2d-weights";

/** Coordinates the one shared StarDist CPU runtime and both optional StarDist checkpoint downloads. */
export class StarDistInstaller {
  private readonly managed: ManagedRuntimeInstaller<TapenadeStatus>;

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
        label: "StarDist",
        modelId: TAPENADE_MODEL_ID,
        planRpc: "research_stardist_provision_plan",
        provisionRpc: "research_stardist_provision",
        progressRpc: "research_stardist_provision_progress",
        cancelRpc: "research_stardist_provision_cancel",
        checkRuntimeStatus: checkedTapenadeStatus,
      },
      download,
      createWorker,
    );
  }

  isActive(): boolean {
    return this.managed.isActive();
  }

  plan(): Promise<StarDistInstallPlan> {
    return this.managed.plan();
  }

  progress(): Promise<StarDistInstallProgress | null> {
    return this.managed.progress();
  }

  cancel(): Promise<boolean> {
    return this.managed.cancel();
  }

  install(part: "runtime"): Promise<TapenadeStatus>;
  install(part: "tapenade-weights"): Promise<TapenadeStatus>;
  install(part: "stardist2d-weights"): Promise<StarDist2DStatus>;
  install(part: StarDistInstallPart): Promise<TapenadeStatus | StarDist2DStatus>;
  install(part: StarDistInstallPart): Promise<TapenadeStatus | StarDist2DStatus> {
    if (part === "runtime") return this.managed.installRuntime();
    if (part === "tapenade-weights") return this.managed.installWeights(TAPENADE_WEIGHTS);
    return this.managed.installWeights(STARDIST2D_WEIGHTS);
  }

  dispose(): Promise<void> {
    return this.managed.dispose();
  }

  forceDispose(): void {
    this.managed.forceDispose();
  }
}
