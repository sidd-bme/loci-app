import { MICROSAM_ID } from "./microsam";
import { MICROSAM_OPTIONS } from "./microsam-zoo-family";
import { CELLPOSE_ZOO_FAMILY } from "./cellpose-zoo-family";
import { SPOTIFLOW_DEFAULT_ID, SPOTIFLOW_MODELS, type SpotiflowId } from "./spotiflow";
import { spotiflowZooEntry } from "./spotiflow-zoo-family";
import { STARDIST2D_DEFAULT_ID, STARDIST2D_MODELS } from "./stardist2d";
import { STAR_CHOICES, starDistZooEntry } from "./stardist-zoo-family";
import type { ModelLibraryEntry } from "./model-library";

/** Exact profile artifact or published installation archive. Never a RAM estimate. */
export function modelAssetBytes(entry: Readonly<ModelLibraryEntry>): number | null {
  return entry.catalogInstall?.downloadBytes ?? entry.artifact.sizeBytes ?? null;
}

/** The picker, offline guide and search all use the installer identities.
 * An archive digest and the digest of the weights inside it are distinct. */
function variants(entry: Readonly<ModelLibraryEntry>) {
  switch (entry.id) {
    case "cellpose-sam-v2":
      return Object.entries(CELLPOSE_ZOO_FAMILY).map(([id, item]) => ({
        id, name: item.title, checkpoint: item.checkpoint, architecture: item.architecture,
        artifact_bytes: item.bytes, sha256: item.sha256,
      }));
    case MICROSAM_ID:
      return MICROSAM_OPTIONS.map(item => ({
        id: item.id, name: `µSAM ${item.label}`, checkpoint: item.file, architecture: item.name,
        artifact_bytes: item.sizeBytes, sha256: item.sha256,
      }));
    case STARDIST2D_DEFAULT_ID:
      return STAR_CHOICES.map(({ id, name }) => {
        const item = STARDIST2D_MODELS[id];
        return {
          id, name, checkpoint: item.archive, architecture: "StarDist 2D",
          intended_use: starDistZooEntry(entry, id).cardSummary,
          artifact_bytes: item.sizeBytes, sha256: item.sha256, weights_sha256: item.weightsSha256,
          defaults: { prob_thresh: item.prob_thresh, nms_thresh: item.nms_thresh },
        };
      });
    case SPOTIFLOW_DEFAULT_ID:
      return (Object.keys(SPOTIFLOW_MODELS) as SpotiflowId[]).map(id => {
        const item = SPOTIFLOW_MODELS[id];
        const profile = spotiflowZooEntry(entry, id);
        return {
          id, name: item.label, checkpoint: item.filename, architecture: "Spotiflow 2D",
          intended_use: profile.cardSummary, training_data: profile.rights.trainingDataLineage,
          artifact_bytes: item.sizeBytes, sha256: item.sha256, weights_sha256: item.weightsSha256,
          defaults: { prob_thresh: item.prob_thresh },
        };
      });
    default:
      return [];
  }
}

/** Stable terms, independent of the renderer and of the user's current study. */
export function modelSelection(entry: Readonly<ModelLibraryEntry>) {
  const cellpose = entry.id === "cellpose-sam-v2";
  const local = entry.filterGroup === "local";
  const working = cellpose ? { control: "Cellpose memory allowance", min_bytes: 256 * 1024 ** 2 }
    : entry.id === "puma-tissue-cpu" ? { control: "Tissue model memory allowance", min_bytes: 2 * 1024 ** 3 }
    : entry.id === "bioimageio-nuclei-boundary-onnx" ? { control: "Model working memory", min_bytes: 512 * 1024 ** 2 }
    : null;
  return {
    modalities: entry.modalityTags,
    artifact_bytes: modelAssetBytes(entry),
    artifact_kind: entry.catalogInstall ? "installation archive" : "model file or archive",
    setup: entry.artifact.runtimeRequirement,
    local_baseline: local ? "cpu" : null,
    working_memory: working ? { ...working, max_bytes: 8 * 1024 ** 3 } : null,
    evidence: entry.verificationKind,
    evidence_label: entry.verificationBadge,
    variants: variants(entry),
  };
}
