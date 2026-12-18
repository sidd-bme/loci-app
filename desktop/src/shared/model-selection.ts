import { MICROSAM_ID } from "./microsam";
import { MICROSAM_OPTIONS } from "./microsam-zoo-family";
import { CELLPOSE_ZOO_FAMILY } from "./cellpose-zoo-family";
import type { ModelLibraryEntry } from "./model-library";

/** Exact profile artifact or published installation archive. Never a RAM estimate. */
export function modelAssetBytes(entry: Readonly<ModelLibraryEntry>): number | null {
  return entry.catalogInstall?.downloadBytes ?? entry.artifact.sizeBytes ?? null;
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
    variants: cellpose ? Object.entries(CELLPOSE_ZOO_FAMILY).map(([id, item]) => ({
      id, name: item.title, checkpoint: item.checkpoint, architecture: item.architecture,
      artifact_bytes: item.bytes, sha256: item.sha256,
    })) : entry.id === MICROSAM_ID ? MICROSAM_OPTIONS.map(item => ({
      id: item.id, name: `µSAM ${item.label}`, checkpoint: item.file, architecture: item.name,
      artifact_bytes: item.sizeBytes, sha256: item.sha256,
    })) : [],
  };
}
