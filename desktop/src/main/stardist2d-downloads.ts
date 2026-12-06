import { CheckpointDownload } from "./checkpoint-download";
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

export class StarDist2DDownloads extends CheckpointDownload<StarDist2DStatus> {
  constructor(
    directory: () => Promise<string>,
    adopt: (filename: string) => Promise<StarDist2DStatus>,
    download = downloadModelArtifact,
  ) {
    super("StarDist 2D", STARDIST2D_DOWNLOADS[0], directory,
      async file => checkedStarDist2DStatus(await adopt(file)), download);
  }
}
