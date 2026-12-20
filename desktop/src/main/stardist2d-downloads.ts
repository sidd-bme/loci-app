import { CheckpointDownload } from "./checkpoint-download";
import {
  STARDIST2D_DEFAULT_ID,
  STARDIST2D_MODELS,
  checkedStarDist2DWorkerStatus,
  isStarDist2DId,
  type StarDist2DId,
  type StarDist2DStatus,
} from "../shared/stardist2d";
import { downloadModelArtifact, type PinnedModelArtifact } from "./model-download";

export function starDist2DArtifact(modelId: StarDist2DId = STARDIST2D_DEFAULT_ID): PinnedModelArtifact {
  if (!isStarDist2DId(modelId)) throw new Error("Invalid StarDist 2D model.");
  const { archive, sha256, sizeBytes } = STARDIST2D_MODELS[modelId];
  return {
    id: archive,
    url: `https://github.com/stardist/stardist-models/releases/download/v0.1/${archive}`,
    sha256,
    sizeBytes,
    redirectOrigins: [
      "https://release-assets.githubusercontent.com",
      "https://objects.githubusercontent.com",
    ],
  };
}

export class StarDist2DDownloads {
  private active: CheckpointDownload<StarDist2DStatus> | null = null;

  constructor(
    private readonly directory: () => Promise<string>,
    private readonly adopt: (filename: string, modelId?: StarDist2DId) => Promise<unknown>,
    private readonly download = downloadModelArtifact,
  ) {}

  async install(modelId?: StarDist2DId): Promise<StarDist2DStatus> {
    if (this.active) throw new Error("Finish or cancel the active StarDist 2D download first.");
    this.active = new CheckpointDownload(
      "StarDist 2D",
      starDist2DArtifact(modelId),
      this.directory,
      async file => checkedStarDist2DWorkerStatus(await this.adopt(file, modelId), modelId),
      this.download,
    );
    try {
      return await this.active.install();
    } finally {
      this.active = null;
    }
  }

  cancel(): boolean {
    return this.active?.cancel() ?? false;
  }
}
