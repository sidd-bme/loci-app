import { linkDescriptor, type ModelLibraryEntry } from "./model-library";
import { SPOTIFLOW_3D, type Spotiflow3DId } from "./spotiflow3d";

export function stackSpotEntry(base: Readonly<ModelLibraryEntry>, id: Spotiflow3DId): Readonly<ModelLibraryEntry> {
  const m = SPOTIFLOW_3D[id];
  const lineage = id === "spotiflow-synth-3d"
    ? "Simulated 3D fluorescence spots with optical aberrations."
    : "The authors report fine-tuning on Platynereis dumerilii smFISH subvolumes.";
  return {
    ...base,
    title: "Spotiflow · " + m.label,
    subtitle: "Fractional centers in a calibrated Z stack",
    verificationBadge: "CPU reference checked",
    verificationDetail: "On the same yeast fields, Synthetic 3D and smFISH 3D found 99 and 24 candidates in MDN1, then 0 and 1 in SUT509. Agreement with reference software does not establish detection accuracy.",
    target: "Fluorescent spots in one native Z stack",
    outputSummary: "Fractional ZYX centers, scores and raw intensity at the nearest voxel.",
    modalitySummary: "Single-channel 3D fluorescence",
    modalityTags: ["Fluorescence", "Z stack", m.label],
    summary: lineage + " Reference spacing Z, Y, X " + m.spacing.join(" × ") + " µm.",
    cardSummary: "Find spot candidates in a calibrated stack and compare detectors on the same voxels.",
    taskSummary: "Inspect each candidate on its nearest plane. Compare saved detections by 3D distance or count by object.",
    inputContract: "One native uint8, uint16 or float32 channel. Choose 2–128 planes and 32–256 pixels per side. The block must fit 2,097,152 voxels after padding each side to a multiple of 32.",
    lociPathway: "Choose a region and Z range in Detected points. Run and save one detector, then choose New detection to try another.",
    workbenchRoute: { kind: "spotiflow-points", actionLabel: "Detect in Z stack", inspectorLocation: "Analyze → Detected points → Z stack" },
    artifact: {
      ...base.artifact, artifactId: m.filename.slice(0, -4), fileName: m.filename, version: m.version,
      sha256: m.sha256, sizeBytes: m.sizeBytes,
      digestBasisLabel: "Loci checks the published archive and best checkpoint before inference.",
      companionNote: "best.pt SHA-256 " + m.weightsSha256,
      runtimeRequirement: "Loci’s locked CPU engine with Torch 2.13.0. Fixed score cutoff " + m.prob_thresh + ".",
    },
    rights: {
      ...base.rights, trainingDataLineage: lineage,
      redistribution: "The gallery uses a CC0 yeast field from Padovani et al. The publisher supplies weights separately.",
      commercialUse: "BSD-3-Clause notices apply. Upstream training data rights have not been independently established.",
    },
    limitations: [
      "Both yeast examples have finer XY sampling than the model reference. Check the detections on your acquisition.",
      "Scores are uncalibrated. Overlapping rings in the projection can be on different Z planes.",
    ],
    primaryLink: linkDescriptor("spotiflow-release", "Released models · 0.6.0", "download", "github.com"),
    secondaryLinks: [
      ...base.secondaryLinks.filter(link => link.id !== "spotiflow-data"),
      linkDescriptor("spotmax-yeast", "Yeast stacks and annotations", "catalog", "doi.org"),
      linkDescriptor("spotmax-paper", "SpotMAX comparison methods", "paper", "doi.org"),
    ],
  };
}
