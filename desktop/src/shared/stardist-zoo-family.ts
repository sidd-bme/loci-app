import { linkDescriptor, type ModelLibraryEntry } from "./model-library";
import { STARDIST2D_DEFAULT_ID, STARDIST2D_MODELS, type StarDist2DId } from "./stardist2d";

export const STAR_PAPER_ID = "stardist-2d-paper-dsb2018";
export const STAR_CHOICES = [
  { id: STARDIST2D_DEFAULT_ID, name: "Versatile fluorescence" },
  { id: STAR_PAPER_ID, name: "DSB 2018 · paper" },
] as const;

export function starDistZooEntry(base: Readonly<ModelLibraryEntry>, id: StarDist2DId): Readonly<ModelLibraryEntry> {
  if (id === STARDIST2D_DEFAULT_ID) return base;
  const spec = STARDIST2D_MODELS[id];
  return {
    ...base,
    title: "StarDist 2D · DSB 2018",
    subtitle: "Fluorescent nuclei · 2D_paper_dsb2018",
    publisherBadge: "StarDist models v0.1",
    primaryLink: linkDescriptor("stardist-2d-paper-dsb2018-zip", spec.archive, "download", "github.com"),
    cardSummary: "Compare the original StarDist paper model on a nuclear fluorescence plane.",
    lociPathway: "Choose DSB 2018 in 2D nuclei. Preview a region, check overlaps and run the full plane to save measurements.",
    artifact: {
      ...base.artifact, artifactId: "2D_paper_dsb2018", fileName: spec.archive, version: spec.version,
      sha256: spec.sha256, sizeBytes: spec.sizeBytes,
      digestBasisLabel: "Loci checks the exact archive and its config.json, thresholds.json and weights_last.h5 files.",
      companionNote: "The paper and versatile checkpoints share a runtime. Each uses its own probability and overlap thresholds.",
      runtimeRequirement: "Shared StarDist CPU environment and the DSB 2018 model ZIP.",
    },
    limitations: [
      base.limitations[0],
      "The publisher defaults are 0.4178 for object probability and 0.50 for non-maximum suppression. Review both on your image.",
      base.limitations[2],
    ],
  };
}
