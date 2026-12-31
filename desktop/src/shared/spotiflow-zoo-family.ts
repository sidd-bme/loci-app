import { linkDescriptor, type ModelLibraryEntry } from "./model-library";
import { SPOTIFLOW_DEFAULT_ID, SPOTIFLOW_MODELS, type SpotiflowId } from "./spotiflow";
import { SPOTIFLOW_3D, isSpotiflow3D, type Spotiflow3DId } from "./spotiflow3d";
import { stackSpotEntry } from "./spotiflow3d-catalog";

export const SPOTIFLOW_FAMILY = { ...SPOTIFLOW_MODELS, ...SPOTIFLOW_3D };
export type SpotiflowVariant = SpotiflowId | Spotiflow3DId;
export const isSpotiflowVariant = (id: unknown): id is SpotiflowVariant =>
  typeof id === "string" && Object.hasOwn(SPOTIFLOW_FAMILY, id);

const profiles = {
  "spotiflow-general": {
    intent: "Find fluorescent spots with a detector trained across imaging techniques and microscopes.",
    training: "Multiple modalities and microscopes, with training pixel sizes from 0.04 to 0.34 µm.",
    count: 968, matched: 885,
  },
  "spotiflow-hybiss": {
    intent: "Inspect candidate spots in a single plane of a hybridization-based in situ sequencing image.",
    training: "HybISS images from three microscopes at 0.15, 0.32 and 0.34 µm per pixel.",
    count: 742, matched: 732,
  },
  "spotiflow-synth-complex": {
    intent: "Explore how a detector trained on simulated spots handles fluorescence background and optical aberrations.",
    training: "Synthetic spots with simulated aberrations and fluorescence backgrounds at 0.1 µm per pixel.",
    count: 989, matched: 867,
  },
} as const;

export function spotiflowZooEntry(base: Readonly<ModelLibraryEntry>, id: SpotiflowVariant): Readonly<ModelLibraryEntry> {
  if (isSpotiflow3D(id)) return stackSpotEntry(base, id);
  if (id === SPOTIFLOW_DEFAULT_ID) return base;
  const model = SPOTIFLOW_MODELS[id];
  const profile = profiles[id];
  const artifactId = model.filename.slice(0, -4);
  return {
    ...base,
    title: "Spotiflow · " + model.label,
    target: "Fluorescent spots in one native plane",
    cardSummary: profile.intent,
    summary: profile.intent + " " + profile.training,
    verificationDetail: `On the same public telomere field, ${profile.matched} of ${profile.count} predicted centers matched one of 914 annotations within 3 pixels. This single example cannot establish accuracy on other images.`,
    modalityTags: ["Fluorescence", "2D spots", model.label],
    artifact: {
      ...base.artifact, artifactId, fileName: model.filename, version: model.version,
      sha256: model.sha256, sizeBytes: model.sizeBytes,
      digestBasisLabel: "Loci verifies the release archive, best checkpoint, configuration and detector threshold.",
      companionNote: "best.pt SHA-256 " + model.weightsSha256,
      runtimeRequirement: `Spotiflow 0.6.5 on CPU with ${model.filename}. The published probability threshold is ${Number(model.prob_thresh.toFixed(3))}.`,
    },
    rights: { ...base.rights, trainingDataLineage: profile.training },
    limitations: [
      "The example uses the same telomere image for all four checkpoints. Check the centers on your own acquisition before counting spots.",
      "The output contains candidate centers in one channel. It does not decode transcripts or assign molecular identities.",
      base.limitations[1],
    ],
    primaryLink: linkDescriptor("spotiflow-release", "Released models · 0.6.0", "download", "github.com"),
  };
}
