import type { ModelLibraryEntry } from "./model-library";
import { CELLPOSE_SAM_SHA256, CELLPOSE_SAM_SIZE_BYTES, CELLPOSE_SAM_V2_SHA256, CELLPOSE_SAM_V2_SIZE_BYTES } from "./model-registry";

export const CELLPOSE_ZOO_FAMILY = {
  "cellpose-sam-v2": {
    title: "Cellpose-SAM v2", option: "v2 (June 2026)", checkpoint: "cpsam_v2", architecture: "SAM ViT-L",
    sha256: CELLPOSE_SAM_V2_SHA256, bytes: CELLPOSE_SAM_V2_SIZE_BYTES, linkId: "cellpose-sam-v2-checkpoint",
    route: "segment-cellpose-v2",
  },
  "cellpose-sam": {
    title: "Cellpose-SAM original", option: "Original (April 2025)", checkpoint: "cpsam", architecture: "SAM ViT-L",
    sha256: CELLPOSE_SAM_SHA256, bytes: CELLPOSE_SAM_SIZE_BYTES, linkId: "cellpose-sam-v1-checkpoint",
    route: "segment-cellpose-original",
  },
} as const;

export type CellposeZooVariant = keyof typeof CELLPOSE_ZOO_FAMILY;

/** Both checkpoints occupy the same catalog family. Links, files and native actions follow the selected variant. */
export function cellposeZooEntry(base: Readonly<ModelLibraryEntry>, id: CellposeZooVariant): Readonly<ModelLibraryEntry> {
  if (id === "cellpose-sam-v2") return base;
  const variant = CELLPOSE_ZOO_FAMILY[id];
  const primaryLink = base.secondaryLinks.find(link => link.id === variant.linkId);
  if (!primaryLink) throw new Error("The original Cellpose-SAM checkpoint link is unavailable.");
  return {
    ...base, title: variant.title, primaryLink, publisherBadge: "MouseLand, cpsam",
    lociPathway: "Open the Cellpose-SAM tool, install the original checkpoint or select a local copy, then choose the source plane.",
    verificationBadge: "Website-compatible profile",
    verificationDetail: "On the audited uint8 field, the original local profile produced 4,994 objects and the website reference produced 4,990. Foreground intersection-over-union was 0.986. These are model-to-model comparisons.",
    workbenchRoute: {kind: variant.route, actionLabel: "Open original Cellpose-SAM in Analyze", inspectorLocation: "Analyze → Segment & measure → Cellpose-SAM"},
    secondaryLinks: base.secondaryLinks.filter(link => link.id !== variant.linkId),
    artifact: {...base.artifact, artifactId: variant.checkpoint, fileName: variant.checkpoint,
      sha256: variant.sha256, sizeBytes: variant.bytes, companionNote: undefined},
  };
}
