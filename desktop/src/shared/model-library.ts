import { ORGANOID_POSITIONS_ARCHIVE, ORGANOID_POSITIONS_CHECKPOINT_SHA256, ORGANOID_POSITIONS_MODEL_ID } from "./organoid-positions";
import { nativeZooModels } from "./native-zoo";
import { MICROSAM_FAMILY_TITLE, MICROSAM_WEIGHTS, type MicrosamId } from "./microsam";
import { CARE_PLANARIA_DEMO } from "./care-planaria";
import { mindGrabArchive } from "./mindgrab";
import {
  CELLPOSE_MODEL_REVISION,
  CELLPOSE_RUNTIME_VERSION,
  CELLPOSE_SAM_SHA256,
  CELLPOSE_SAM_SIZE_BYTES,
  CELLPOSE_SAM_V2_SHA256,
  CELLPOSE_SAM_V2_SIZE_BYTES,
} from "./model-registry";
import { NUCLEI_MODEL_INSTALL } from "./nuclei-model-install";
import { DYNACELL_NUCLEUS } from "./dynacell";
import type { SpecialistId } from "./specialists";
import { specialistEntries, specialistLinks, type SpecialistLinkId } from "./specialist-catalog";

// The platform comes from isolated preload for the catalog. Installation independently
// selects the archive in the main process. The offline guide describes both runtimes.
const MINDGRAB_ARCHIVE = mindGrabArchive(typeof window === "undefined" ? undefined : window.loci?.platform);

export type ModelLibraryId =
  | SpecialistId
  | "livecell-phase-contrast"
  | "mouse-embryo-live-3d"
  | "spotiflow-fluo-live"
  | "instanseg-fluorescence"
  | "stardist-tapenade-3d"
  | "n2v2-sem"
  | "mindgrab"
  | "plantseg-ovules-ds1x"
  | "mesmer-multiplex-tissue"
  | "dynacell-ipsc-nucleus"
  | "care-planaria-3d"
  | "organoidtracker-2"
  | "cellpose-sam-v2"
  | "micro-sam-vit-b-lm"
  | "stardist-2d-versatile-fluo"
  | "bioimageio-nuclei-boundary-onnx"
  | "puma-tissue-cpu";

export type ModelLibrarySelectionId = ModelLibraryId | "cellpose-sam" | MicrosamId | import("./stardist2d").StarDist2DId | import("./spotiflow").SpotiflowId | import("./spotiflow3d").Spotiflow3DId;

export type ModelLibraryTaskCategory =
  | "detect"
  | "segment"
  | "virtual-stain"
  | "restore"
  | "score"
  | "track";

export type ModelLibraryTaskFilter = "all" | ModelLibraryTaskCategory;

export type ModelLibraryLinkId =
  | SpecialistLinkId
  | "livecell-release"
  | "incucyte-example"
  | "evican-data"
  | "evican-paper"
  | "embryo-record-doi"
  | "image-mit-terms"
  | "livecell-data-paper"
  | "embryo-live-release"
  | "embryo-live-paper"
  | "spotiflow-release"
  | "spotiflow-paper"
  | "spotiflow-data"
  | "spotiflow-code"
  | "spotmax-yeast"
  | "spotmax-paper"
  | "instanseg-release"
  | "instanseg-paper"
  | "instanseg-example"
  | "instanseg-license"
  | "instanseg-training-data"
  | "tapenade-record"
  | "tapenade-paper"
  | "tapenade-code"
  | "n2v2-record"
  | "n2v2-data"
  | "n2v2-paper"
  | "n2v-paper"
  | "n2v2-plugin"
  | "ovule-imaging-paper"
  | "scifio-images"
  | "wtc11-colony-paper"
  | "care-challenge-planaria"
  | "mni-template"
  | "mni-template-data-paper"
  | "mni-template-license"
  | "arabidopsis-ovule-imaging-data"
  | "image-bsd-3"
  | "mindgrab-release"
  | "mindgrab-paper"
  | "plantseg-record"
  | "plantseg-registry"
  | "plantseg-paper"
  | "mesmer-guide"
  | "mesmer-registry"
  | "mesmer-paper"
  | "dynacell-project"
  | "dynacell-checkpoint"
  | "dynacell-paper"
  | "allen-terms"
  | "care-planaria-scenario"
  | "care-planaria-fiji-demo"
  | "care-fiji-license"
  | "care-planaria-dataset"
  | "care-paper"
  | "organoidtracker-repo"
  | "organoidtracker-organoid-weights"
  | "organoidtracker-example-data"
  | "organoidtracker-paper"
  | "organoidtracker-pmc"
  | "cellpose-sam-v2-checkpoint"
  | "cellpose-sam-v1-checkpoint"
  | "cellpose-github-repo"
  | "cellpose-sam-paper"
  | "cellpose-2021-paper"
  | "micro-sam-tiny-card"
  | "micro-sam-large-card"
  | "micro-sam-em-tiny-card"
  | "micro-sam-em-base-card"
  | "micro-sam-em-large-card"
  | "micro-sam-em-example"
  | "micro-sam-em-training"
  | "micro-sam-v202-registry"
  | "micro-sam-bioimageio-card"
  | "micro-sam-upstream-registry"
  | "micro-sam-upstream-tag"
  | "micro-sam-paper"
  | "stardist-2d-versatile-fluo-zip"
  | "stardist-2d-paper-dsb2018-zip"
  | "stardist-github-repo"
  | "stardist-v01-release"
  | "stardist-paper"
  | "bioimageio-nuclei-boundary-zenodo"
  | "unet-2015-paper"
  | "bioimageio-models-catalog"
  | "bioimageio-preprint"
  | "puma-weights-zenodo"
  | "puma-baseline-repo"
  | "puma-dataset-zenodo"
  | "puma-paper"
  | "bbbc034-field"
  | "bbbc038-fields"
  | "bbbc-collection-paper"
  | "marzec-nuclei-data"
  | "marzec-nuclei-paper"
  | "image-cc-by-4"
  | "image-cc0";

export type ModelLibraryFilterGroup = "all" | "local" | "external";

export type ModelLibraryExecutionMode =
  | "optional-local-virtual-stain"
  | "optional-local-profile"
  | "external-native-handoff"
  | "external-label-return"
  | "external-restored-plane"
  | "external-restored-volume"
  | "external-tracking-graph"
  | "optional-local-onnx"
  | "optional-local-tissue";

export type ModelLibraryVerificationKind =
  | "native-point-reference-checked"
  | "unvalidated-checkpoint-hash-verified"
  | "external-unverified-handoff-grid-checked"
  | "external-unverified-grid-checked"
  | "external-unverified-derived-signal"
  | "external-unverified-tracking-graph"
  | "reference-tensor-verified-unvalidated"
  | "unvalidated-candidate-files-verified";

export type ModelLibraryWorkbenchRouteKind =
  | "specialist"
  | "compare-tracks"
  | "livecell-segment"
  | "embryo-boundary"
  | "care-planaria-restore"
  | "microsam-segment"
  | "plantseg-segment"
  | "tapenade-segment"
  | "stardist2d-segment"
  | "instanseg-segment"
  | "spotiflow-points"
  | "mindgrab-extract"
  | "virtual-stain"
  | "segment-cellpose-v2"
  | "segment-cellpose-original"
  | "labels-usam-handoff"
  | "labels-import-volume"
  | "labels-import"
  | "onnx-model-package"
  | "tissue-epidermis"
  | "open-restored-volume"
  | "temporal-tracking"
  | "organoid-positions";

export type ModelLibraryPublicationStatus =
  | "arXiv preprint"
  | "Peer-reviewed journal article"
  | "Peer-reviewed conference paper"
  | "bioRxiv preprint (not peer-reviewed)"
  | "Zenodo model package record";

export type ModelLibraryDigestBasis =
  | "loci-verified"
  | "publisher-reported"
  | "external-unverified";

export interface ModelLibraryLinkDescriptor {
  readonly id: ModelLibraryLinkId;
  readonly label: string;
  readonly kind: "download" | "paper" | "repository" | "catalog";
  readonly hostLabel: string;
  readonly url: string;
}

export interface ModelLibraryCitation {
  readonly authors: string;
  readonly year: number;
  readonly title: string;
  readonly venue: string;
  readonly publicationStatus: ModelLibraryPublicationStatus;
  readonly doi: string;
  readonly linkId: ModelLibraryLinkId;
  readonly secondaryNote?: string;
}

export interface ModelLibraryRightsSummary {
  readonly codeLicense: string;
  readonly weightsLicense: string;
  readonly trainingDataLineage: string;
  readonly redistribution: string;
  readonly commercialUse: string;
}

export interface ModelLibraryArtifactIdentity {
  readonly artifactId: string;
  readonly fileName: string;
  readonly version: string;
  readonly sha256: string | null;
  readonly digestBasis: ModelLibraryDigestBasis;
  readonly digestBasisLabel: string;
  readonly sizeBytes: number | null;
  readonly companionNote?: string;
  readonly runtimeRequirement: string;
}

export interface ModelLibraryCatalogInstall {
  readonly packageVersion: string;
  readonly originLabel: string;
  readonly downloadBytes: number;
  readonly packageSha256: string;
  readonly workingBytes: number;
}

export interface ModelLibraryEntry {
  readonly id: ModelLibraryId;
  readonly title: string;
  readonly subtitle: string;
  readonly taskCategory: ModelLibraryTaskCategory;
  readonly filterGroup: Exclude<ModelLibraryFilterGroup, "all">;
  readonly executionMode: ModelLibraryExecutionMode;
  readonly executionBadge: string;
  readonly executionShortLabel: string;
  readonly verificationKind: ModelLibraryVerificationKind;
  readonly verificationBadge: string;
  readonly verificationDetail: string;
  readonly target: string;
  readonly outputSummary: string;
  readonly modalitySummary: string;
  readonly taskLabel: string;
  readonly modalityTags: readonly string[];
  readonly summary: string;
  readonly cardSummary: string;
  readonly publisherBadge: string;
  readonly searchTerms: readonly string[];
  readonly taskSummary: string;
  readonly inputContract: string;
  readonly lociPathway: string;
  readonly workbenchRoute: {
    readonly kind: ModelLibraryWorkbenchRouteKind;
    readonly actionLabel: string;
    readonly inspectorLocation: string;
  };
  readonly importRoute?: ModelLibraryEntry["workbenchRoute"];
  readonly localAlternative?: ModelLibraryId;
  readonly catalogInstall?: ModelLibraryCatalogInstall;
  readonly artifact: ModelLibraryArtifactIdentity;
  readonly rights: ModelLibraryRightsSummary;
  readonly limitations: readonly string[];
  readonly citation: ModelLibraryCitation;
  readonly primaryLink: ModelLibraryLinkDescriptor;
  readonly secondaryLinks: readonly ModelLibraryLinkDescriptor[];
}

export interface ModelLibraryNativeBaseline {
  readonly id: "loci-classical" | "classical-threshold-watershed";
  readonly name: string;
  readonly executionBadge: "Built in and always offline";
  readonly verificationBadge: string;
  readonly summary: string;
  readonly license: "Apache-2.0";
  readonly inspectorLocation: string;
}

export const MICRO_SAM_VIT_B_LM_PUBLISHER_XXH128 =
  "fe9252a29f3f4ea53c15a06de471e186" as const;
export const MICRO_SAM_VIT_B_LM_DECODER_PUBLISHER_XXH128 =
  "708b15ac620e235f90bb38612c4929ba" as const;

export const STARDIST_2D_VERSATILE_FLUO_PUBLISHER_SHA256 =
  "4ad678d0758eed6e55625f1b5ae30771e59adb79f1239e09b9772eac8846c3dd" as const;

export const BIOIMAGEIO_NUCLEI_BOUNDARY_WEIGHTS_ONNX_SHA256 =
  "df913b85947f5132bcdaf81d91af0963f60d44f4caf8a4fec672d96a2f327b44" as const;
export const BIOIMAGEIO_NUCLEI_BOUNDARY_ADAPTED_PACKAGE_SHA256 =
  "94259d554d02f43c4d5fa116f0e9e647be4be5c7ed00fb7555b141a9e9f2937b" as const;

export const PUMA_CONVERTED_WEIGHTS_SHA256 =
  "f32a81e49ff3fc60e0831fcb4e6c1bce311586151ef2257c0f1ddcf7792804ad" as const;
export const PUMA_CONVERSION_RECEIPT_SHA256 =
  "9383634f6840b382e343a9bdc8b73fa92e606ce05e251508ddb904aebe31c486" as const;
export const PUMA_ORIGINAL_FOLD4_CHECKPOINT_SHA256 =
  "938fea9f4c41a798cf0d92a6a98cb4de1fcee9342cd3bbf7d56bb5c036505faa" as const;

const ALLOWED_EXTERNAL_HOSTS = new Set([
  "scif.io",
  "opensource.org",
  "deepcell.readthedocs.io",
  "biohub.github.io",
  "dynacell.s3.us-west-2.amazonaws.com",
  "www.allencell.org",
  "csbdeep.bioimagecomputing.com",
  "pmc.ncbi.nlm.nih.gov",
  "huggingface.co",
  "github.com",
  "doi.org",
  "zenodo.org",
  "bioimage.io",
  "bbbc.broadinstitute.org",
  "creativecommons.org",
]);

function deepFreeze<T>(value: T): Readonly<T> {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value as Record<string, unknown>)) {
      deepFreeze(child);
    }
  }
  return value;
}

export const MODEL_LIBRARY_TASK_LABELS: Readonly<Record<ModelLibraryTaskCategory, string>> =
  deepFreeze({
    segment: "Segment",
    detect: "Detect spots",
    "virtual-stain": "Virtual stain",
    restore: "Restore",
    track: "Track",
    score: "Profile cells",
  });

export const MODEL_LIBRARY_OFFICIAL_LINKS: Readonly<Record<ModelLibraryLinkId, string>> =
  deepFreeze({
    ...specialistLinks,
    "livecell-release": "https://zenodo.org/records/6647688",
    "incucyte-example": "https://doi.org/10.5281/zenodo.25233833",
    "evican-data": "https://doi.org/10.17617/3.AJBV1S",
    "evican-paper": "https://doi.org/10.1093/bioinformatics/btaa225",
    "embryo-record-doi": "https://doi.org/10.5281/zenodo.7774490",
    "image-mit-terms": "https://opensource.org/license/mit/",
    "livecell-data-paper": "https://doi.org/10.1038/s41592-021-01249-6",
    "embryo-live-release": "https://zenodo.org/records/7774490",
    "embryo-live-paper": "https://doi.org/10.15252/embj.2022113280",
    "spotiflow-release": "https://github.com/weigertlab/spotiflow-models/releases/tag/0.6.0",
    "spotiflow-paper": "https://doi.org/10.1038/s41592-025-02662-x",
    "spotiflow-data": "https://doi.org/10.5281/zenodo.14914082",
    "spotmax-yeast": "https://doi.org/10.6019/S-BIAD3750",
    "spotmax-paper": "https://doi.org/10.1126/sciadv.adw3811",
    "spotiflow-code": "https://github.com/weigertlab/spotiflow/tree/0.6.5",
    "instanseg-release": "https://github.com/instanseg/instanseg/releases/tag/instanseg_models_v0.1.1",
    "instanseg-paper": "https://doi.org/10.1101/2024.09.04.611150",
    "instanseg-example": "https://github.com/instanseg/instanseg/blob/414fbc9e8039c1d049cc27871d66409084ded21c/instanseg/examples/Fluorescence_example.tif",
    "instanseg-license": "https://github.com/instanseg/instanseg/blob/414fbc9e8039c1d049cc27871d66409084ded21c/LICENSE",
    "instanseg-training-data": "https://doi.org/10.1038/s41597-023-02108-z",
    "tapenade-record": "https://doi.org/10.5281/zenodo.14748083",
    "tapenade-paper": "https://doi.org/10.7554/eLife.107154.3",
    "tapenade-code": "https://github.com/GuignardLab/tapenade/tree/d5c0b3da124857f0de2dc985fb153455da2814f3",
    "n2v2-record": "https://doi.org/10.5281/zenodo.7386107",
    "n2v2-data": "https://doi.org/10.5281/zenodo.21028053",
    "n2v2-paper": "https://doi.org/10.48550/arXiv.2211.08512",
    "n2v-paper": "https://doi.org/10.1109/CVPR.2019.00223",
    "n2v2-plugin": "https://github.com/juglab/napari-n2v",
    "ovule-imaging-paper": "https://doi.org/10.7554/eLife.66031",
    "scifio-images": "https://scif.io/images/",
    "wtc11-colony-paper": "https://doi.org/10.1038/s41467-022-30756-z",
    "care-challenge-planaria": "https://doi.org/10.5281/zenodo.15615592",
    "mni-template": "https://github.com/templateflow/tpl-MNI152NLin2009cAsym",
    "mni-template-data-paper": "https://doi.org/10.1016/j.neuroimage.2010.07.033",
    "mni-template-license": "https://github.com/templateflow/tpl-MNI152NLin2009cAsym/blob/b58320ff13145bc8c9e9872075e42f00e8350684/LICENSE",
    "arabidopsis-ovule-imaging-data": "https://doi.org/10.5061/dryad.02v6wwq2c",
    "image-bsd-3": "https://opensource.org/license/bsd-3-clause",
    "plantseg-record": "https://zenodo.org/records/7772553",
    "plantseg-registry": "https://github.com/kreshuklab/plant-seg/blob/9d748063cc9de8d8025aaf691a11483b94a5894c/plantseg/resources/models_zoo.yaml",
    "plantseg-paper": "https://doi.org/10.7554/eLife.57613",
    "mesmer-guide": "https://deepcell.readthedocs.io/en/master/app-gallery/mesmer.html",
    "mesmer-registry": "https://github.com/vanvalenlab/deepcell-tf/blob/eb3d61975549f75ac52561fbaa9215134a39e3f1/deepcell/applications/mesmer.py",
    "mesmer-paper": "https://doi.org/10.1038/s41587-021-01094-0",
    "dynacell-project": "https://biohub.github.io/dynacell/",
    "mindgrab-release": "https://github.com/neuroneural/brainchop-core/releases/tag/v1.1.3",
    "mindgrab-paper": "https://doi.org/10.1016/j.neuroimage.2026.122074",
    "dynacell-checkpoint": DYNACELL_NUCLEUS.url,
    "dynacell-paper": "https://doi.org/10.48550/arXiv.2611.02324",
    "allen-terms": "https://www.allencell.org/terms-of-use.html",
    "care-planaria-scenario": "https://csbdeep.bioimagecomputing.com/scenarios/denoisingplanaria/",
    "care-planaria-fiji-demo":
      "https://github.com/CSBDeep/CSBDeep_website/wiki/Fiji-Command-%E2%80%93-3D-Denoising-(Planaria)",
    "care-fiji-license": "https://github.com/CSBDeep/CSBDeep_fiji/blob/master/LICENSE.txt",
    "care-planaria-dataset": "https://doi.org/10.17617/3.FDFZOF",
    "care-paper": "https://doi.org/10.1038/s41592-018-0216-7",
    "organoidtracker-repo": "https://github.com/jvzonlab/OrganoidTracker",
    "organoidtracker-organoid-weights": "https://doi.org/10.5281/zenodo.18479952",
    "organoidtracker-example-data": "https://doi.org/10.5281/zenodo.13982844",
    "organoidtracker-paper": "https://doi.org/10.1038/s41592-025-02845-6",
    "organoidtracker-pmc": "https://pmc.ncbi.nlm.nih.gov/articles/PMC12615265/",
    "cellpose-sam-v2-checkpoint": `https://huggingface.co/mouseland/cellpose-sam/blob/${CELLPOSE_MODEL_REVISION}/cpsam_v2`,
    "cellpose-sam-v1-checkpoint": `https://huggingface.co/mouseland/cellpose-sam/blob/${CELLPOSE_MODEL_REVISION}/cpsam`,
    "cellpose-github-repo": "https://github.com/MouseLand/cellpose",
    "cellpose-sam-paper": "https://doi.org/10.1101/2025.04.28.651001",
    "cellpose-2021-paper": "https://doi.org/10.1038/s41592-020-01018-x",
    "micro-sam-tiny-card": "https://bioimage.io/#/artifacts/faithful-chicken/v3",
    "micro-sam-large-card": "https://bioimage.io/#/artifacts/idealistic-rat/v3",
    "micro-sam-em-tiny-card": "https://bioimage.io/#/artifacts/greedy-whale/v3",
    "micro-sam-em-base-card": "https://bioimage.io/#/artifacts/noisy-ox/v3",
    "micro-sam-em-large-card": "https://bioimage.io/#/artifacts/humorous-crab/v3",
    "micro-sam-em-example": "https://doi.org/10.5281/zenodo.10043461",
    "micro-sam-em-training": "https://github.com/computational-cell-analytics/micro-sam/blob/d201e917384daeb70790886eea0a121a6a9c5b25/doc/datasets/em_organelles_v2.md",
    "micro-sam-v202-registry": "https://github.com/computational-cell-analytics/micro-sam/blob/d201e917384daeb70790886eea0a121a6a9c5b25/micro_sam/v1/util.py",
    "micro-sam-bioimageio-card": "https://bioimage.io/#/artifacts/diplomatic-bug/v3",
    "micro-sam-upstream-registry":
      "https://github.com/computational-cell-analytics/micro-sam/blob/d45ab70ece93a9eb3ca1e237b9067767b0a18263/micro_sam/v1/util.py",
    "micro-sam-upstream-tag":
      "https://github.com/computational-cell-analytics/micro-sam/tree/d45ab70ece93a9eb3ca1e237b9067767b0a18263",
    "micro-sam-paper": "https://doi.org/10.1038/s41592-024-02580-4",
    "stardist-2d-paper-dsb2018-zip":
      "https://github.com/stardist/stardist-models/releases/download/v0.1/python_2D_paper_dsb2018.zip",
    "stardist-2d-versatile-fluo-zip":
      "https://github.com/stardist/stardist-models/releases/download/v0.1/python_2D_versatile_fluo.zip",
    "stardist-github-repo": "https://github.com/stardist/stardist",
    "stardist-v01-release":
      "https://github.com/stardist/stardist-models/releases/tag/v0.1",
    "stardist-paper": "https://doi.org/10.1007/978-3-030-00934-2_30",
    "bioimageio-nuclei-boundary-zenodo": "https://doi.org/10.5281/zenodo.6647674",
    "unet-2015-paper": "https://doi.org/10.1007/978-3-319-24574-4_28",
    "bioimageio-models-catalog": "https://bioimage.io/#/models",
    "bioimageio-preprint": "https://doi.org/10.1101/2022.06.07.495102",
    "puma-weights-zenodo": "https://doi.org/10.5281/zenodo.14651631",
    "puma-baseline-repo":
      "https://github.com/tueimage/PUMA-challenge-baseline-track1/tree/211782054387f0d28e170ed565cdfb6e8b53d1a7",
    "puma-dataset-zenodo": "https://doi.org/10.5281/zenodo.15050523",
    "puma-paper": "https://doi.org/10.1093/gigascience/giaf011",
    "bbbc034-field": "https://bbbc.broadinstitute.org/BBBC034",
    "bbbc038-fields": "https://bbbc.broadinstitute.org/BBBC038",
    "bbbc-collection-paper": "https://doi.org/10.1038/nmeth.2083",
    "marzec-nuclei-data": "https://doi.org/10.5281/zenodo.4462097",
    "marzec-nuclei-paper": "https://doi.org/10.1186/s12859-022-04737-4",
    "image-cc-by-4": "https://creativecommons.org/licenses/by/4.0/",
    "image-cc0": "https://creativecommons.org/publicdomain/zero/1.0/",
  });

export function linkDescriptor(
  id: ModelLibraryLinkId,
  label: string,
  kind: ModelLibraryLinkDescriptor["kind"],
  hostLabel: string,
): ModelLibraryLinkDescriptor {
  return {
    id,
    label,
    kind,
    hostLabel,
    url: MODEL_LIBRARY_OFFICIAL_LINKS[id],
  };
}

export const MODEL_LIBRARY_NATIVE_BASELINES: readonly Readonly<ModelLibraryNativeBaseline>[] =
  deepFreeze([
    {
      id: "classical-threshold-watershed",
      name: "Classical threshold & watershed",
      executionBadge: "Built in and always offline",
      verificationBadge: "Deterministic numerical baseline",
      summary:
        "Explicit scalar threshold, connected components or watershed splitting, and raw selected-channel measurements over 2D planes or 3D Z ranges without learned weights.",
      license: "Apache-2.0",
      inspectorLocation: "Analyze → Segment & measure → Classical methods",
    },
    {
      id: "loci-classical",
      name: "Loci Adaptive Watershed",
      executionBadge: "Built in and always offline",
      verificationBadge: "Experimental technical QA without a checkpoint",
      summary:
        "Built-in 2D percentile normalization, smoothing, and touching-object watershed baseline for routine brightfield or fluorescence planes.",
      license: "Apache-2.0",
      inspectorLocation: "Analyze → Segment & measure → Loci Adaptive Watershed",
    },
  ]);

export const MODEL_LIBRARY_ENTRIES: readonly Readonly<ModelLibraryEntry>[] = deepFreeze([
  {
    id: "cellpose-sam-v2",
    title: "Cellpose-SAM v2",
    subtitle: `Generalist 2D cellular instance segmentation, cpsam_v2 (rev ${CELLPOSE_MODEL_REVISION.slice(0, 12)})`,
    taskCategory: "segment",
    filterGroup: "local",
    executionMode: "optional-local-profile",
    executionBadge: "Optional local profile",
    executionShortLabel: "Runs locally on demand",
    verificationKind: "unvalidated-checkpoint-hash-verified",
    verificationBadge: "Unvalidated. Exact SHA-256 verified on import",
    verificationDetail:
      "Loci cryptographically verifies the 1,233,586,851-byte cpsam_v2 checkpoint before atomic adoption. This v2 checkpoint is unvalidated in Loci and is not promoted as default; the companion original cpsam profile (1,233,587,898 bytes) carries one-image experimental technical parity with the audited public Cellpose Space.",
    outputSummary: "One integer label per cell and measurements from the selected raw image channels.",
    target: "Whole cells & cytoplasm (2D)",
    modalitySummary: "Brightfield, phase-contrast & 2D fluorescence",
    taskLabel: "2D cell instances",
    modalityTags: [
      "2D whole cells & cytoplasm",
      "Brightfield & phase-contrast",
      "2D fluorescence",
    ],
    summary:
      "Generalist 2D gradient-flow segmentation for whole cells across brightfield, phase-contrast, and fluorescence microscopy.",
    cardSummary:
      "Outline individual cells in a 2D brightfield, phase-contrast or fluorescence image.",
    publisherBadge: "Hugging Face, cpsam_v2",
    searchTerms: [
      "cellpose",
      "cpsam", "original Cellpose-SAM", "SAM ViT-L",
      "cpsam_v2",
      "sam",
      "brightfield",
      "phase-contrast",
      "fluorescence",
      "cytoplasm",
      "whole cells",
      "gradient flow",
      "mouseland",
    ],
    taskSummary:
      "Predicts 2D horizontal/vertical spatial gradients and cell probability, integrates 250 dynamics iterations into integer instance masks on the source grid, and measures raw selected-channel intensities.",
    inputContract:
      "One native level-0 2D plane (explicit Z and T). Accepts one scalar intensity channel or interleaved RGB; routine uint8 inputs use the audited 1,000 px max-edge OpenCV resize path while higher bit depths preserve dynamic range.",
    lociPathway:
      "Provision cpsam_v2 once via verified download or local file import in Analyze → Segment & measure → Cellpose-SAM v2, run segmentation, then inspect objects and review/correct boundaries.",
    workbenchRoute: {
      kind: "segment-cellpose-v2",
      actionLabel: "Open Cellpose-SAM v2 in Analyze",
      inspectorLocation: "Analyze → Segment & measure → Cellpose-SAM v2",
    },
    artifact: {
      artifactId: "cpsam_v2",
      fileName: "cpsam_v2",
      version: `cellpose ${CELLPOSE_RUNTIME_VERSION}, Hugging Face rev ${CELLPOSE_MODEL_REVISION.slice(0, 12)}`,
      sha256: CELLPOSE_SAM_V2_SHA256,
      digestBasis: "loci-verified",
      digestBasisLabel: "Verified by Loci before atomic checkpoint adoption",
      sizeBytes: CELLPOSE_SAM_V2_SIZE_BYTES,
      companionNote: `Companion website-compatible original cpsam (${CELLPOSE_SAM_SIZE_BYTES.toLocaleString()} bytes, Loci-verified SHA-256 ${CELLPOSE_SAM_SHA256}) is separately selectable for Space reproduction.`,
      runtimeRequirement: `Separately provisioned cellpose==${CELLPOSE_RUNTIME_VERSION} Python runtime`,
    },
    rights: {
      codeLicense: "BSD-3-Clause (MouseLand/cellpose)",
      weightsLicense: "BSD-3-Clause repository declaration; CC-BY-NC training-data lineage caveat",
      trainingDataLineage:
        "MouseLand declares the Hugging Face checkpoint repository BSD-3-Clause while noting official Cellpose models were trained on CC-BY-NC datasets.",
      redistribution: "Loci includes a rendered BBBC034 field (CC BY 4.0) and its Cellpose outlines. The checkpoint is obtained separately. Its redistribution remains under review.",
      commercialUse:
        "Restricted pending written rights-holder clarification on training-data lineage",
    },
    limitations: [
      "Morphology alone never establishes cell viability, phenotype, or live/dead status.",
      "Dense touching clusters can merge or over-split and require inspection in Annotate → Edit labels & ROIs.",
      "A higher or lower instance count than original cpsam is not evidence of superior biological accuracy.",
      "Operates on a single 2D Z plane per run; volumetric stacks require plane selection or a 3D workflow.",
    ],
    citation: {
      authors: "Pachitariu, M., Rariden, M. & Stringer, C.",
      year: 2025,
      title: "Cellpose-SAM: superhuman generalization for cellular segmentation",
      venue: "bioRxiv",
      publicationStatus: "bioRxiv preprint (not peer-reviewed)",
      doi: "10.1101/2025.04.28.651001",
      linkId: "cellpose-sam-paper",
      secondaryNote:
        "Foundational peer-reviewed method: Stringer, C., Wang, T., Michaelos, M. & Pachitariu, M. (2021). Cellpose: a generalist algorithm for cellular segmentation. Nature Methods 18, 100–106 (DOI 10.1038/s41592-020-01018-x).",
    },
    primaryLink: linkDescriptor(
      "cellpose-sam-v2-checkpoint",
      "Official cpsam_v2 file card (rev 7c61431b)",
      "download",
      "huggingface.co",
    ),
    secondaryLinks: [
      linkDescriptor(
        "cellpose-github-repo",
        "MouseLand/cellpose repository",
        "repository",
        "github.com",
      ),
      linkDescriptor(
        "cellpose-sam-v1-checkpoint",
        "Original cpsam file card (rev 7c61431b)",
        "download",
        "huggingface.co",
      ),
      linkDescriptor("cellpose-sam-paper", "Cellpose-SAM preprint (DOI)", "paper", "doi.org"),
      linkDescriptor("cellpose-2021-paper", "Nature Methods 2021 (DOI)", "paper", "doi.org"),
    ],
  },
  {
    id: "micro-sam-vit-b-lm",
    title: "μSAM Light Microscopy Generalist",
    subtitle: "Box-prompted masks on a single plane",
    taskCategory: "segment",
    filterGroup: "local",
    executionMode: "optional-local-profile",
    executionBadge: "µSAM on CPU",
    executionShortLabel: "Runs in Loci",
    verificationKind: "unvalidated-checkpoint-hash-verified",
    verificationBadge: "Pinned checkpoint verified",
    verificationDetail: "The native workflow checks the exact released checkpoint. Each saved mask records the prompt and source plane.",
    outputSummary: "One binary mask on the native image grid, with its prompt and source binding.",
    target: "One object selected by a box",
    modalitySummary: "One scalar light or electron microscopy plane",
    taskLabel: "2D box prompt",
    modalityTags: ["2D light microscopy", "2D electron microscopy", "Box prompt"],
    summary: "Draw a box around an object and save the predicted mask on the original source plane.",
    cardSummary: "Outline one object in light microscopy or a mitochondrion or nucleus in electron microscopy.",
    publisherBadge: "BioImage.IO, diplomatic-bug",
    searchTerms: [
      MICROSAM_FAMILY_TITLE, "usam", "micro-sam", "microsam", "box prompt", "2d", "tiff handoff", "bioimage.io",
      "vit_b_lm", "vit_t_lm", "vit_l_lm", "diplomatic-bug", "faithful-chicken", "idealistic-rat", "DAPI",
      "vit_t_em_organelles", "vit_b_em_organelles", "vit_l_em_organelles", "greedy-whale", "noisy-ox", "humorous-crab",
      "mitochondria", "mitochondrion", "nuclei", "FIB-SEM", "TEM", "U2-OS",
    ],
    taskSummary: "Preview the boundary on the source image. Change checkpoint size while keeping your box. Each saved mask is a separate result.",
    inputContract: "One complete level-0 native scalar uint8, uint16 or float32 plane, from 2 to 4,096 pixels per side and at most 4,194,304 pixels. A prompt is an ordered XYXY box in zero-based pixel-centre coordinates.",
    lociPathway: "Choose the microscopy type and model size. Install that checkpoint, draw a box and preview the mask. Save it to review or edit.",
    workbenchRoute: {
      kind: "microsam-segment",
      actionLabel: "Segment with a box",
      inspectorLocation: "Analyze → µSAM box prompt",
    },
    importRoute: {
      kind: "labels-usam-handoff",
      actionLabel: "Open μSAM handoff in Analyze",
      inspectorLocation: "Analyze → Segment & measure → Import existing labels → μSAM (standalone)",
    },
    artifact: {
      artifactId: "vit_b_lm",
      fileName: "vit_b.pt",
      version: "SAM1 vit_b_lm, BioImage.IO diplomatic-bug 1.2 (v3)",
      sha256: MICROSAM_WEIGHTS.sha256,
      sizeBytes: MICROSAM_WEIGHTS.sizeBytes,
      digestBasis: "loci-verified",
      digestBasisLabel: "The native runner verifies the exact SHA-256 and size before loading only the approved weights.",
      runtimeRequirement: "Local PyTorch CPU runtime for Windows x64 or Apple silicon. Download a checkpoint for the selected model size or choose the original file.",
      companionNote: `The standalone TIFF handoff still supports external YX and ZYX labels. The upstream v2.0.1 registry reports xxh128 ${MICRO_SAM_VIT_B_LM_PUBLISHER_XXH128} for vit_b.pt and ${MICRO_SAM_VIT_B_LM_DECODER_PUBLISHER_XXH128} for the separate vit_b_decoder.pt used by external automatic segmentation.`,
    },
    rights: {
      codeLicense: "MIT (computational-cell-analytics/micro-sam)",
      weightsLicense:
        "CC-BY-4.0 in the BioImage.IO diplomatic-bug 1.2 v3 descriptor (base Meta SAM: Apache-2.0)",
      trainingDataLineage:
        "Fine-tuned on seven light microscopy datasets listed in upstream doc/datasets/lm_v2.md (LIVECell, DeepBacs, TissueNet, PlantSeg Root, NeurIPS CellSeg, Cell Tracking Challenge, and DSB 2018); verify underlying dataset terms separately.",
      redistribution: "Loci includes a CC BY 4.0 DAPI section from the Marzec et al. dataset. The model checkpoint is obtained separately.",
      commercialUse:
        "Separate human review required (verify CC-BY-4.0 weights terms and underlying dataset licences)",
    },
    limitations: [
      "The native task predicts one object for each box on one plane. An empty mask is possible.",
      "Prompt placement can change the result. Inspect the prediction against the original acquisition before measuring it.",
      "Use the standalone handoff for external 2D or 3D workflows. Loci checks the returned TIFF and source grid. The method that produced the imported mask remains externally declared.",
    ],
    citation: {
      authors: "Archit, A., Freckmann, L., Nair, S. et al.",
      year: 2025,
      title: "Segment Anything for Microscopy",
      venue: "Nature Methods 22, 579–591",
      publicationStatus: "Peer-reviewed journal article",
      doi: "10.1038/s41592-024-02580-4",
      linkId: "micro-sam-paper",
    },
    primaryLink: linkDescriptor(
      "micro-sam-bioimageio-card",
      "BioImage.IO diplomatic-bug 1.2 (v3)",
      "catalog",
      "bioimage.io",
    ),
    secondaryLinks: [
      linkDescriptor(
        "micro-sam-upstream-registry",
        "SAM1 registry micro_sam/v1/util.py (d45ab70e)",
        "repository",
        "github.com",
      ),
      linkDescriptor(
        "micro-sam-upstream-tag",
        "Pinned micro-sam v2.0.1 tag (d45ab70e)",
        "repository",
        "github.com",
      ),
      linkDescriptor("micro-sam-paper", "Nature Methods 2025 (DOI)", "paper", "doi.org"),
    ],
  },
  {
    id: "stardist-2d-versatile-fluo",
    title: "StarDist Versatile Fluorescence Nuclei",
    subtitle: "Star-convex polygon nuclear instance detection, python_2D_versatile_fluo.zip (v0.1)",
    taskCategory: "segment",
    filterGroup: "local",
    executionMode: "optional-local-profile",
    executionBadge: "StarDist2D on local CPU",
    executionShortLabel: "Runs in Loci",
    verificationKind: "unvalidated-checkpoint-hash-verified",
    verificationBadge: "Checkpoint verified",
    verificationDetail:
      "Loci verifies the pinned StarDist CPU environment, archive SHA-256 and embedded checkpoint files before running StarDist 2D on the native acquisition grid. Review predictions on your specimen.",
    outputSummary: "A 2D nuclear label plane with area and raw fluorescence intensity measurements per nucleus.",
    target: "Crowded fluorescence nuclei (2D)",
    modalitySummary: "2D fluorescence (DAPI, Hoechst & nuclear stains)",
    taskLabel: "2D nuclear polygons",
    modalityTags: [
      "2D fluorescence nuclei",
      "DAPI / Hoechst / nuclear stains",
      "Dense crowded nuclei",
    ],
    summary:
      "Star-convex polygon detection for separating crowded, touching 2D fluorescence nuclei on the native plane, with pilot preview, human review and raw intensity measurements.",
    cardSummary:
      "Separate and measure crowded 2D fluorescence nuclei with star-convex polygons.",
    publisherBadge: "GitHub v0.1 ZIP",
    searchTerms: [
      "stardist",
      "2d_versatile_fluo",
      "2d_paper_dsb2018", "Data Science Bowl", "DSB 2018",
      "nuclei",
      "dapi",
      "hoechst",
      "star-convex",
      "polygon",
      "fiji",
      "imagej",
      "napari",
      "qupath",
    ],
    taskSummary:
      "Predicts per-pixel object probability and 32-ray star-convex polygon distances on a native scalar fluorescence plane, previews contours before adoption, and measures raw source intensities per nucleus.",
    inputContract:
      "One native scalar 2D fluorescence plane (uint8, uint16 or float32), 32–4,096 pixels per axis, up to 4,194,304 pixels per run.",
    lociPathway:
      "Open a native scalar fluorescence image, verify the shared StarDist CPU environment and 5.1 MiB checkpoint once in Analyze → 2D nuclei, preview a bounded pilot or full plane, then save, review and correct nuclear instances.",
    workbenchRoute: {
      kind: "stardist2d-segment",
      actionLabel: "Run on this plane",
      inspectorLocation: "Analyze → 2D nuclei",
    },
    importRoute: {
      kind: "labels-import",
      actionLabel: "Import 2D nuclear labels",
      inspectorLocation: "Analyze → Segment & measure → Import existing labels",
    },
    artifact: {
      artifactId: "2D_versatile_fluo",
      fileName: "python_2D_versatile_fluo.zip",
      version: "stardist-models v0.1 release, python_2D_versatile_fluo.zip",
      sha256: STARDIST_2D_VERSATILE_FLUO_PUBLISHER_SHA256,
      digestBasis: "loci-verified",
      digestBasisLabel:
        "Loci verifies the complete 5,320,433-byte archive SHA-256 and its config.json, thresholds.json and weights_best.h5 members on download, local import and every CPU run.",
      sizeBytes: 5_320_433,
      companionNote:
        "Explicit download fetches https://github.com/stardist/stardist-models/releases/download/v0.1/python_2D_versatile_fluo.zip (5.1 MiB) and verifies exact size and SHA-256. Offline local ZIP import and external YX label TIFF import remain available.",
      runtimeRequirement:
        "Windows x64 or Apple silicon macOS with the verified optional StarDist CPU environment (shared with Tapenade StarDist3D) and python_2D_versatile_fluo.zip.",
    },
    rights: {
      codeLicense: "BSD-3-Clause (stardist/stardist)",
      weightsLicense: "BSD-3-Clause declaration (stardist/stardist-models v0.1)",
      trainingDataLineage:
        "Trained on a subset of the 2018 Data Science Bowl (BBBC038) fluorescence nuclei dataset; verify upstream dataset terms before commercial use.",
      redistribution: "Loci includes a BBBC038 field released under CC0 and the predicted outlines. The model weights are distributed separately.",
      commercialUse: "Requires independent review of DSB 2018 training-data lineage",
    },
    limitations: [
      "Star-convex polygon geometry is tailored to roundish or moderately oval nuclei and can fragment strongly elongated, curved, or branched structures.",
      "Default thresholds (prob_thresh 0.4791, nms_thresh 0.30) and 1st–99.8th percentile normalization come from the upstream checkpoint; inspect a preview on your specimen before saving.",
      "Region selection changes percentile normalization and boundary context. Predictions require human review before quantification.",
    ],
    citation: {
      authors: "Schmidt, U., Weigert, M., Broaddus, C. & Myers, G.",
      year: 2018,
      title: "Cell Detection with Star-Convex Polygons",
      venue: "Medical Image Computing and Computer Assisted Intervention – MICCAI 2018, LNCS 11071, 265–273",
      publicationStatus: "Peer-reviewed conference paper",
      doi: "10.1007/978-3-030-00934-2_30",
      linkId: "stardist-paper",
    },
    primaryLink: linkDescriptor(
      "stardist-2d-versatile-fluo-zip",
      "python_2D_versatile_fluo.zip (v0.1)",
      "download",
      "github.com",
    ),
    secondaryLinks: [
      linkDescriptor(
        "stardist-github-repo",
        "stardist/stardist repository",
        "repository",
        "github.com",
      ),
      linkDescriptor(
        "stardist-v01-release",
        "stardist-models v0.1 release notes",
        "repository",
        "github.com",
      ),
      linkDescriptor("stardist-paper", "MICCAI 2018 paper (DOI)", "paper", "doi.org"),
    ],
  },
  {
    id: "bioimageio-nuclei-boundary-onnx",
    title: "BioImage.IO 2D Nuclei Boundary ONNX",
    subtitle: "Local CPU ONNX package adapted from Zenodo 6647674 weights.onnx",
    taskCategory: "segment",
    filterGroup: "local",
    executionMode: "optional-local-onnx",
    executionBadge: "Optional local ONNX package",
    executionShortLabel: "Local ONNX package",
    verificationKind: "reference-tensor-verified-unvalidated",
    verificationBadge: "Reference tensor verified. Biology unvalidated",
    verificationDetail:
      "Loci validates the ONNX operator subset, proves static graph memory bounds (2 GiB budget), and reproduces the embedded [1, 2, 224, 224] float32 reference tensors on CPUExecutionProvider (0 mismatches, max absolute error 3.45e-5 at rtol=1e-3, atol=1e-3) before import and before every run. Reference parity proves runtime compatibility only, not biological accuracy.",
    outputSummary: "A foreground probability preview, then an instance mask and raw measurements after adoption.",
    target: "Fluorescence nuclei & boundaries (2D)",
    modalitySummary: "2D scalar fluorescence (BCYX static tiles)",
    taskLabel: "2D nuclear boundaries",
    modalityTags: [
      "2D scalar fluorescence",
      "Foreground & boundary probabilities",
      "BioImage.IO 0.5 / loci.model-package/1",
    ],
    summary:
      "Find nuclei in a single fluorescence channel. Preview the outlines, correct touching objects and measure each nucleus against the original image.",
    cardSummary:
      "Find nuclei and their boundaries in a single fluorescence channel.",
    publisherBadge: "Zenodo 6647674, 0.4.4",
    searchTerms: [
      "bioimageio",
      "bioimage.io",
      "onnx",
      "u-net",
      "unet",
      "nuclei",
      "boundary",
      "zenodo",
      "6647674",
      "cpu",
    ],
    taskSummary:
      "Executes static BCYX float32 tiled inference with halo cropping, overlays probability and candidate label boundaries in a non-adopted preview, and requires bit-exact preview reproduction on publication.",
    inputContract:
      "One scalar fluorescence channel at the model’s declared pixel scale. Calibrated sources require an explicit scale declaration.",
    lociPathway:
      "Choose the fluorescence channel in Analyze → Use a model. Check the preview before saving the result.",
    workbenchRoute: {
      kind: "onnx-model-package",
      actionLabel: "Open Use a model in Analyze",
      inspectorLocation: "Analyze → Use a model",
    },
    catalogInstall: {
      packageVersion: "0.1.0-publication-20261015-r2",
      originLabel:
        "BioImage.IO affable-shark v0 (hypha.aicell.io, originally Zenodo 6647674)",
      downloadBytes: NUCLEI_MODEL_INSTALL.downloadBytes,
      packageSha256: NUCLEI_MODEL_INSTALL.packageSha256,
      workingBytes: NUCLEI_MODEL_INSTALL.workingBytes,
    },
    artifact: {
      artifactId: "nuclei-segmentation-boundary-model",
      fileName: "weights.onnx (Zenodo 6647674 BioImage.IO 0.4.4) → Loci ONNX-only package",
      version:
        "Upstream Zenodo 6647674 (BioImage.IO 0.4.4, v0.1.0), catalog adapter 0.1.0-publication-20261015-r2",
      sha256: BIOIMAGEIO_NUCLEI_BOUNDARY_WEIGHTS_ONNX_SHA256,
      digestBasis: "loci-verified",
      digestBasisLabel:
        "Upstream Zenodo 6647674 weights.onnx SHA-256 (verified by Loci on catalog install, local package import, and before every CPU ONNX Runtime execution)",
      sizeBytes: null,
      companionNote: `Raw Zenodo record 6647674 is a BioImage.IO 0.4.4 multi-format archive (weights.onnx, weights.pt, weights-torchscript.pt) and requires Loci-compatible ONNX-only packaging (loci.model-package/1 loci-model.json or single-weight BioImage.IO 0.5 rdf.yaml; see docs/MODEL_PACKAGE_FORMAT.md). Explicit user-click installation downloads the three pinned upstream files from the version-pinned BioImage.IO affable-shark v0 artifact (hypha.aicell.io; original Zenodo 6647674), verifies exact hashes, and installs the audited 0.1.0-publication-20261015-r2 adapted ONNX-only package wrapper (package SHA-256 ${NUCLEI_MODEL_INSTALL.packageSha256}) into the current study. Local directory import and recovery also remain available offline, including the legacy 0.1.0-zenodo-v7 adapted ONNX-only package wrapper (package SHA-256 ${BIOIMAGEIO_NUCLEI_BOUNDARY_ADAPTED_PACKAGE_SHA256}, metadata SHA-256 dfde9bd3902187e5…, reference input SHA-256 c29bd6e16e3f7856…, reference output SHA-256 510181f38930e59e…).`,
      runtimeRequirement:
        "Local engine optional ONNX extra (uv sync --extra onnx, onnxruntime CPUExecutionProvider, 2 GiB working budget)",
    },
    rights: {
      codeLicense: "Apache-2.0 (Loci bounded ONNX package adapter)",
      weightsLicense: "CC-BY-4.0 supplier declaration (Constantin Pape, Zenodo 10.5281/zenodo.6647674)",
      trainingDataLineage:
        "Supplier-declared fluorescence nuclei training set in BioImage.IO 0.4.4 RDF metadata (DSB 2018 subset); Loci records redistribution and commercial conclusions as requiring independent review.",
      redistribution: "Loci includes a display of the CC BY 4.0 package example and its predicted boundaries. The original BBBC038 pixels are CC0. Model-package redistribution requires separate review.",
      commercialUse: "Separate human review required",
    },
    limitations: [
      "Passing the embedded .npy reference tensor test establishes technical runtime compatibility only, never biological or clinical validity.",
      "Raw Zenodo 6647674 uses BioImage.IO 0.4.4 with multiple weight formats and dynamic shape steps, so Loci-compatible ONNX-only packaging or adaptation must be available before import.",
      "Loci never silently resamples pixels; if source calibration differs from the package scale, you must supply an explicit compatibility override declaration.",
      "Only the audited static-shape ONNX operator subset (Conv, InstanceNormalization, Relu, MaxPool, Resize, Concat, Sigmoid, etc.) is accepted.",
    ],
    citation: {
      authors: "Ronneberger, O., Fischer, P. & Brox, T.",
      year: 2015,
      title: "U-Net: Convolutional Networks for Biomedical Image Segmentation",
      venue: "Medical Image Computing and Computer-Assisted Intervention – MICCAI 2015, LNCS 9351, 234–241",
      publicationStatus: "Peer-reviewed conference paper",
      doi: "10.1007/978-3-319-24574-4_28",
      linkId: "unet-2015-paper",
      secondaryNote:
        "Model package deposition: Pape, C. (2022), NucleiSegmentationBoundaryModel (Zenodo record 6647674, BioImage.IO 0.4.4 multi-format archive, DOI 10.5281/zenodo.6647674). Catalog specification: Ouyang, W. et al. (2022), BioImage Model Zoo, bioRxiv preprint (DOI 10.1101/2022.06.07.495102 — catalog preprint only, not peer-reviewed and not evidence of model accuracy).",
    },
    primaryLink: linkDescriptor(
      "bioimageio-nuclei-boundary-zenodo",
      "Upstream Zenodo 6647674 (0.4.4 multi-format)",
      "download",
      "doi.org",
    ),
    secondaryLinks: [
      linkDescriptor("unet-2015-paper", "U-Net MICCAI 2015 (DOI)", "paper", "doi.org"),
      linkDescriptor(
        "bioimageio-models-catalog",
        "BioImage.IO model catalog",
        "catalog",
        "bioimage.io",
      ),
      linkDescriptor(
        "bioimageio-preprint",
        "Catalog bioRxiv preprint (DOI)",
        "paper",
        "doi.org",
      ),
    ],
  },
  {
    id: "puma-tissue-cpu",
    title: "PUMA tissue nnU-Net (fold 4)",
    subtitle:
      "Six-class PlainConvUNet histopathology candidate (fold 4, class 4 epidermis) with converted network_weights.pth + conversion-receipt.json (0.1.0)",
    taskCategory: "segment",
    filterGroup: "local",
    executionMode: "optional-local-tissue",
    executionBadge: "Optional local tissue profile",
    executionShortLabel: "Local tissue profile",
    verificationKind: "unvalidated-candidate-files-verified",
    verificationBadge: "Unvalidated research candidate. Exact converted pair verified",
    verificationDetail:
      "Code-owned loci.tissue-model-profile/v1 contract pins exact converted fold-4 PlainConvUNet network_weights.pth (185,432,060 bytes) and conversion-receipt.json SHA-256 digests (distinct from the original fold-4 checkpoint inside Zenodo 14651631 checkpoints.zip; the paper's published multi-fold ensemble differs). Catalogue discovery inspects Python 3.12 / Torch 2.13.0 / NumPy 2.4.6 / SciPy 1.18.1 metadata without importing Torch; execution re-verifies both file identities in a disposable CPU worker.",
    outputSummary: "Epidermis regions and the original six-class tissue prediction on the H&E image.",
    target: "Epidermis (class 4) within a six-class map, including background",
    modalitySummary: "2D H&E melanoma histopathology (uint8 RGB, ≤1024 px)",
    taskLabel: "Tissue compartments",
    modalityTags: [
      "2D H&E histopathology",
      "Six-class PlainConvUNet (fold 4)",
      "Class 4 epidermis extraction",
    ],
    summary:
      "Six-class PlainConvUNet (fold 4) for melanoma H&E tissue compartments on local CPU, highlighting class-4 epidermis (the paper's ensemble differs). Choose the original checkpoints.zip (2.5 GB) or the converted network_weights.pth + conversion-receipt.json pair in Loci.",
    cardSummary:
      "Map tissue compartments in melanoma H&E and highlight predicted epidermis with the fold-4 nnU-Net.",
    publisherBadge: "Zenodo 14651631, checkpoints",
    searchTerms: [
      "puma",
      "nnunet",
      "nnu-net",
      "plainconvunet",
      "fold 4",
      "class 4",
      "h&e",
      "he",
      "histology",
      "histopathology",
      "epidermis",
      "skin",
      "tissue",
      "melanoma",
      "zenodo",
      "14651631",
    ],
    taskSummary:
      "Runs fold 4 of the six-class nnU-Net PlainConvUNet (background, stroma, blood vessel, tumor, epidermis, necrosis) over the full native RGB image context (population Z-score per channel, 512 × 512 overlapping mirror-averaged CPU tiles) and extracts class-4 epidermis regions while preserving all six original predicted tissue classes. The paper's published multi-fold ensemble differs from this single fold-4 checkpoint.",
    inputContract:
      "Complete native level-0 uint8 RGB or RGBA plane (YXRGB, maximum edge 1,024 px; RGBA discards alpha without compositing via puma-first-three-samples). Requires explicit user declaration of Hematoxylin & eosin (H&E) preparation from acquisition records.",
    lociPathway:
      "In Analyze → Epidermis model, choose the original publisher archive or import its verified weights and conversion receipt. Confirm the H&E preparation, preview the tissue classes and save the candidate mask. You can review and correct the epidermis regions.",
    workbenchRoute: {
      kind: "tissue-epidermis",
      actionLabel: "Open Epidermis model",
      inspectorLocation: "Analyze → Epidermis model",
    },
    artifact: {
      artifactId: "puma-fold4-network-weights",
      fileName: "network_weights.pth + conversion-receipt.json (converted from checkpoints.zip)",
      version: "puma-tissue-cpu 0.1.0, nnU-Net PlainConvUNet fold 4 (puma-engine312-cpu-fp32-network-fp16-stitch/v1)",
      sha256: PUMA_CONVERTED_WEIGHTS_SHA256,
      digestBasis: "loci-verified",
      digestBasisLabel:
        "Exact converted network_weights.pth SHA-256 verified by Loci together with conversion-receipt.json before atomic import and CPU execution",
      sizeBytes: 185_432_060,
      companionNote: `Select the original checkpoints.zip from Zenodo 14651631 (2,515,424,261 bytes). The original fold-4 checkpoint inside it has SHA-256 ${PUMA_ORIGINAL_FOLD4_CHECKPOINT_SHA256}. Loci verifies the extracted network_weights.pth (${PUMA_CONVERTED_WEIGHTS_SHA256}) and conversion-receipt.json (${PUMA_CONVERSION_RECEIPT_SHA256}). Researchers with a verified converted pair can import those two files directly.`,
      runtimeRequirement:
        "Optional local CPU runtime: Python 3.12, torch==2.13.0, numpy==2.4.6, scipy==1.18.1 (local RAM allowance, 4 GiB default on Windows and 2 GiB on Mac)",
    },
    rights: {
      codeLicense: "MIT (upstream PUMA), Apache-2.0 (architecture reference)",
      weightsLicense: "MIT declared on Zenodo record 10.5281/zenodo.14651631",
      trainingDataLineage:
        "PUMA melanoma histopathology dataset declares CC0 on Zenodo record 10.5281/zenodo.15050523; independent derivative distribution review not completed.",
      redistribution: "Loci includes a rendered CC0 PUMA training field and its predicted epidermis overlay. Redistribution of the converted model weights remains under review.",
      commercialUse:
        "Separate human review required (upstream Zenodo record declares MIT and dataset CC0, but Loci has not completed a commercial or derivative-distribution review)",
    },
    limitations: [
      "Single fold-4 six-class PlainConvUNet checkpoint; the PUMA paper's published multi-fold ensemble differs and outputs are not equivalent to ensemble benchmarks.",
      "The original archive is approximately 2.5 GB. Local setup reads its fold-4 network weights. Other folds and training state are outside this model profile.",
      "Produces tissue regions, not cell counts; class-4 epidermis does not identify the basal boundary, define the dermis, or establish a tissue-thickness measurement (use Annotate → Epidermal thickness for manual transects).",
      "Retained epidermis scores are uncalibrated softmax values, not validated confidence estimates.",
      "Trained on melanoma histopathology ROIs; independent accuracy across skin sites, scanners, or staining labs is not established.",
    ],
    citation: {
      authors: "Schuiveling, M., Liu, H., Eek, D. et al.",
      year: 2025,
      title:
        "A novel dataset for nuclei and tissue segmentation in melanoma with baseline nuclei segmentation and tissue segmentation benchmarks",
      venue: "GigaScience 14, giaf011",
      publicationStatus: "Peer-reviewed journal article",
      doi: "10.1093/gigascience/giaf011",
      linkId: "puma-paper",
    },
    primaryLink: linkDescriptor(
      "puma-weights-zenodo",
      "Upstream Zenodo 14651631 (2.5 GB checkpoints.zip)",
      "download",
      "doi.org",
    ),
    secondaryLinks: [
      linkDescriptor(
        "puma-baseline-repo",
        "PUMA baseline code (21178205)",
        "repository",
        "github.com",
      ),
      linkDescriptor(
        "puma-dataset-zenodo",
        "PUMA dataset 15050523 (DOI)",
        "catalog",
        "doi.org",
      ),
      linkDescriptor("puma-paper", "GigaScience 2025 (DOI)", "paper", "doi.org"),
    ],
  },
  {
    id: "livecell-phase-contrast", title: "LIVECell for phase contrast", subtitle: "Label-free 2D cell instances",
    taskCategory: "segment", filterGroup: "local", executionMode: "optional-local-profile",
    executionBadge: "Local CPU inference", executionShortLabel: "Runs in Loci",
    verificationKind: "reference-tensor-verified-unvalidated", verificationBadge: "Publisher reference checked",
    verificationDetail: "On the deposited 512 × 512 phase-contrast field, the two probability maps reproduced the publisher's tensors to within 0.000002. The same decoder produced 139 instances with identical label pixels.",
    target: "Whole cells in phase contrast", outputSummary: "Cell labels, foreground and boundary probabilities, and raw per-cell measurements.",
    modalitySummary: "2D phase-contrast microscopy", taskLabel: "2D cell instances", modalityTags: ["Phase contrast", "Live cells", "2D"],
    summary: "Segment label-free cells using the boundary model trained on LIVECell. Inspect cell outlines over the acquired image before counting.",
    cardSummary: "Segment individual cells on a phase-contrast field and measure their original intensities.", publisherBadge: "BioImage.IO, hiding-tiger",
    searchTerms: ["LIVECell", "phase contrast", "label-free", "hiding-tiger", "watershed"],
    taskSummary: "Predict foreground and boundaries, then separate instances with the verified watershed decoder.",
    inputContract: "Choose one native uint8 phase-contrast channel and a region between 32 and 512 pixels on each side.",
    lociPathway: "Choose a checkpoint or download it from Zenodo, preview the selected region, then save labels and measurements to the study.",
    workbenchRoute: {kind: "livecell-segment", actionLabel: "Run LIVECell on this plane", inspectorLocation: "Analyze → Phase-contrast cells"},
    artifact: {artifactId: "hiding-tiger", fileName: nativeZooModels.livecell.artifact.id, version: "Zenodo 6647688",
      sha256: nativeZooModels.livecell.artifact.sha256, sizeBytes: nativeZooModels.livecell.artifact.sizeBytes, digestBasis: "loci-verified",
      digestBasisLabel: "Loci verifies the publisher's exact TorchScript checkpoint.", runtimeRequirement: "Loci CPU PyTorch with BioImage.CPP watershed"},
    rights: {codeLicense: "See the BioImage.IO model record and decoder notices.", weightsLicense: "CC BY 4.0 (Constantin Pape)",
      trainingDataLineage: "LIVECell phase-contrast collection (Edlund et al.). The training images have separate noncommercial terms.",
      redistribution: "Loci downloads the checkpoint on request. Paul and Wang provided the illustrated Incucyte field under CC BY 4.0.",
      commercialUse: "Review the checkpoint and underlying data terms for the intended use."},
    limitations: ["On one held-out A172 field, 43 of 97 annotated cells in the central crop matched a prediction at IoU ≥ 0.5. In a higher-magnification EVICAN crop, no predicted instance matched any of eight annotated cells at that threshold.",
      "Object measurements are clipped to the analysis region. Predictions need review on each new acquisition."],
    citation: {authors: "Edlund, C. et al.", year: 2021, title: "LIVECell—A large-scale dataset for label-free live cell segmentation",
      venue: "Nature Methods", publicationStatus: "Peer-reviewed journal article", doi: "10.1038/s41592-021-01249-6", linkId: "livecell-data-paper"},
    primaryLink: linkDescriptor("livecell-release","BioImage.IO model and reference tensors","catalog","zenodo.org"),
    secondaryLinks: [linkDescriptor("livecell-data-paper","LIVECell dataset and evaluation","paper","doi.org")],
  },
  {
    id: "mouse-embryo-live-3d", title: "Mouse Embryo Live 3D boundaries", subtitle: "Membrane-labelled light-sheet volumes",
    taskCategory: "segment", filterGroup: "local", executionMode: "optional-local-profile",
    executionBadge: "Local CPU inference", executionShortLabel: "Runs in Loci",
    verificationKind: "reference-tensor-verified-unvalidated", verificationBadge: "Publisher reference checked",
    verificationDetail: "On the publisher's 32 × 128 × 128 specimen, all 524,288 boundary probabilities were compared with the reference output. Maximum absolute difference was below 0.00005.",
    target: "Cell membranes in live mouse embryos", outputSummary: "A native 3D boundary probability volume alongside the measured source intensities.",
    modalitySummary: "3D light-sheet fluorescence", taskLabel: "3D boundary prediction", modalityTags: ["Light sheet", "Membranes", "3D", "Mouse embryo"],
    summary: "Inspect likely cell boundaries across depth in a registered membrane-labelled light-sheet acquisition.",
    cardSummary: "Predict membrane boundaries through a living mouse embryo volume.", publisherBadge: "BioImage.IO, powerful-fish",
    searchTerms: ["mouse embryo", "membrane", "light sheet", "3D U-Net", "powerful-fish", "boundary probability"],
    taskSummary: "Run the authors' 3D U-Net on a 32 × 128 × 128 native voxel block and inspect probability by depth.",
    inputContract: "A scalar uint8, uint16 or float32 ZYX block. The authors report 1 × 0.2 × 0.2 µm nominal ZYX spacing. Unknown acquisition spacing stays unknown.",
    lociPathway: "Install the verified weights, choose the channel and crop, compare a pilot plane, then save the full probability and original volume for offline inspection.",
    workbenchRoute: {kind: "embryo-boundary", actionLabel: "Predict boundaries in this volume", inspectorLocation: "Analyze → Embryo boundaries"},
    artifact: {artifactId: "powerful-fish", fileName: nativeZooModels.embryo.artifact.id, version: "Zenodo 7774490",
      sha256: nativeZooModels.embryo.artifact.sha256, sizeBytes: nativeZooModels.embryo.artifact.sizeBytes, digestBasis: "loci-verified",
      digestBasisLabel: "Loci checks the publisher's state dictionary.", runtimeRequirement: "Loci CPU PyTorch and the reviewed 3D U-Net architecture"},
    rights: {codeLicense: "MIT (BioImage.IO release)", weightsLicense: "MIT (Zenodo 7774490)",
      trainingDataLineage: "Membrane-labelled developing mouse embryos under light-sheet microscopy, documented by the model authors.",
      redistribution: "The model record supplies the illustrated reference volume. Loci downloads the separate checkpoint on request.",
      commercialUse: "The MIT model terms require preserving the copyright and permission notice."},
    limitations: ["Output values describe boundaries. Counting or measuring individual cells requires an independently reviewed instance segmentation.",
      "Changing voxel spacing or the crop around a membrane can change its prediction. Check boundary continuity in multiple planes."],
    citation: {authors: "Wolny, A. and Bondarenko, V.", year: 2022, title: "3D UNet Mouse Embryo Live",
      venue: "Zenodo and BioImage.IO", publicationStatus: "Zenodo model package record", doi: "10.5281/zenodo.7774490", linkId: "embryo-live-release"},
    primaryLink: linkDescriptor("embryo-live-release","Model, source architecture and reference tensors","catalog","zenodo.org"),
    secondaryLinks: [linkDescriptor("embryo-live-paper","Live embryo imaging and analysis","paper","doi.org")],
  },
  {
    id: "plantseg-ovules-ds1x",
    title: "PlantSeg for Arabidopsis ovules",
    subtitle: "Confocal cell-wall boundaries and 3D cell instances",
    taskCategory: "segment",
    filterGroup: "local",
    executionMode: "optional-local-profile",
    executionBadge: "PlantSeg on local CPU",
    executionShortLabel: "Runs in Loci",
    verificationKind: "unvalidated-checkpoint-hash-verified",
    verificationBadge: "Checkpoint verified",
    verificationDetail: "Loci verifies the ovule checkpoint and CPU decoder. Inspect cell boundaries at multiple depths in your specimen.",
    outputSummary: "Native 3D cell labels with raw intensity and physical volume measured inside the selected crop.",
    target: "Cells in fixed Arabidopsis ovules",
    modalitySummary: "3D confocal cell-wall fluorescence",
    taskLabel: "3D cell segmentation",
    modalityTags: ["plant tissue", "confocal", "cell wall", "ZYX"],
    summary: "The ds1x network predicts cell walls in an ovule stack. Watershed and Multicut partition these boundaries into individual cell labels.",
    cardSummary: "Separate individual plant cells in a confocal cell-wall volume.",
    publisherBadge: "Zenodo 7772553",
    searchTerms: ["plantseg", "arabidopsis", "ovule", "3D U-Net", "Multicut", "GASP", "watershed"],
    taskSummary: "Partition a 3D boundary probability volume into labeled cells.",
    inputContract: "One original scalar confocal Z stack at one T/C. Z spacing must be 0.235 µm and both XY axes 0.075 or 0.15 µm. The selected crop and up to eight source voxels per side must fit 32–64 Z and 128–224 Y and X on the model grid.",
    lociPathway: "Choose the cell-wall channel and region, review the optional setup, and confirm the specimen. Run and save uint32 cell IDs on the original crop grid. Inspect border cells when interpreting volumes.",
    workbenchRoute: { kind: "plantseg-segment", actionLabel: "Segment 3D plant cells", inspectorLocation: "Analyze → 3D plant cells" },
    importRoute: {
      kind: "labels-import-volume",
      actionLabel: "Open volume label importer",
      inspectorLocation: "Analyze → Segment & measure → Import existing labels",
    },
    artifact: {
      artifactId: "confocal_3D_unet_ovules_ds1x",
      fileName: "unet3d-arabidopsis-ovules-confocal-ds1x.pytorch",
      version: "Zenodo v2, record 7772553, ds1x",
      sha256: "9fd5bdb05f01b6eb284c2aac278570a5563dab5c2356d044a95e4c2df179d308",
      digestBasis: "loci-verified",
      digestBasisLabel: "Loci verified the checkpoint SHA-256 and Zenodo MD5 1f63b96697b968f5e8085ca454b5498c in a held-out ovule run.",
      sizeBytes: 16_345_313,
      runtimeRequirement: "Windows x64 or macOS 14 or later on Apple silicon, with the verified PlantSeg CPU decoder and ovule ds1x checkpoint",
    },
    rights: {
      codeLicense: "MIT (PlantSeg)",
      weightsLicense: "CC BY 4.0 (Zenodo record 7772553)",
      trainingDataLineage: "Arabidopsis ovule confocal stacks, BioImage Archive S-BIAD1392. The archive applies EMBL-EBI Terms of Use where an accession lists no separate licence.",
      redistribution: "Loci includes a CC0 section of an independently published Arabidopsis ovule from Dryad. The model weights and training stacks are distributed separately.",
      commercialUse: "Weight reuse requires attribution. Assess dataset rights separately.",
    },
    limitations: [
      "Different voxel spacing or faint cell walls can change split and merge errors. Check interior and peripheral cells on representative stacks.",
      "Cell volumes and raw intensities cover the analysis crop. Cells at its boundary may extend outside it.",
    ],
    citation: {
      authors: "Wolny, A., Cerrone, L. et al.", year: 2020,
      title: "Accurate and versatile 3D segmentation of plant tissues at cellular resolution",
      venue: "eLife 9, e57613", publicationStatus: "Peer-reviewed journal article",
      doi: "10.7554/eLife.57613", linkId: "plantseg-paper",
    },
    primaryLink: linkDescriptor("plantseg-record", "ds1x checkpoint and training configuration", "catalog", "zenodo.org"),
    secondaryLinks: [
      linkDescriptor("plantseg-registry", "PlantSeg model registry", "repository", "github.com"),
      linkDescriptor("plantseg-paper", "PlantSeg methods and benchmarks", "paper", "doi.org"),
    ],
  },
  {
    id: "instanseg-fluorescence",
    title: "InstanSeg for fluorescence",
    subtitle: "Nuclear and whole-cell instances from a variable number of channels",
    taskCategory: "segment",
    filterGroup: "local",
    executionMode: "optional-local-profile",
    executionBadge: "InstanSeg on CPU",
    executionShortLabel: "Runs in Loci",
    verificationKind: "reference-tensor-verified-unvalidated",
    verificationBadge: "Publisher example reproduced",
    verificationDetail: "Loci reproduced the published nuclear and whole-cell masks on a two-channel field. All 25 nuclei and 30 whole cells retained their original IDs.",
    outputSummary: "Two registered label layers, with raw intensities from each selected channel.",
    target: "Nuclei and whole cells in multiplex fluorescence images",
    modalitySummary: "2D fluorescence and multiplex tissue imaging",
    taskLabel: "2D compartment segmentation",
    modalityTags: ["Multiplex fluorescence", "Nuclei", "Whole cells"],
    summary: "ChannelNet combines registered fluorescence channels for InstanSeg to predict a nuclear instance plane and a whole-cell instance plane.",
    cardSummary: "Outline nuclei and whole cells with variable fluorescence marker panels.",
    publisherBadge: "University of Edinburgh, InstanSeg",
    searchTerms: ["InstanSeg", "ChannelNet", "QuPath", "CPDMI", "multiplex", "immunofluorescence"],
    taskSummary: "Review each compartment independently. Each result records area, centroid and fluorescence measurements on the original image.",
    inputContract: "Choose co-registered scalar fluorescence channels at one time point and Z slice. Regions can be 32 to 1,024 pixels per side. Known acquisition spacing sets the model scale. Images with unknown spacing stay on their native grid.",
    lociPathway: "Choose Nuclei and cells in Analyze, install the checkpoint and select the fluorescence channels. A single run saves both masks in the study for review and measurement.",
    workbenchRoute: {
      kind: "instanseg-segment",
      actionLabel: "Segment nuclei and cells",
      inspectorLocation: "Analyze → Nuclei and cells",
    },
    importRoute: {
      kind: "labels-import",
      actionLabel: "Import compartment labels",
      inspectorLocation: "Analyze → Segment & measure → Import existing labels",
    },
    artifact: {
      artifactId: "fluorescence_nuclei_and_cells",
      fileName: "fluorescence_nuclei_and_cells.zip",
      version: "InstanSeg model 0.1.1, 1827669",
      sha256: "d5289ce1c74bc33e72b60551782210a3842d23c820dee86103c9a4fae5f0526e",
      sizeBytes: 19173946,
      digestBasis: "loci-verified",
      digestBasisLabel: "The archive matched the publisher’s SHA-256. The model descriptor also pins the weights and both reference tensors.",
      runtimeRequirement: "The Loci CPU worker uses the pinned PyTorch and torchvision runtime. Install the 18.3 MiB checkpoint once, or choose a local copy of the release ZIP.",
      companionNote: "instanseg.pt SHA-256 636833d26b5afcc03bde1357b3e669cf015e91dd1edda863aa51c19eee986562",
    },
    rights: {
      codeLicense: "Apache-2.0",
      weightsLicense: "Apache-2.0 in the model descriptor",
      trainingDataLineage: "The publisher identifies the CPDMI 2023 cross-platform multiplex fluorescence dataset, licensed CC BY 4.0.",
      redistribution: "The gallery shows an Apache-2.0 repository image and released whole-cell contours. The source fixtures include both label planes. The authors distribute the weights separately.",
      commercialUse: "The declared Apache-2.0 and CC BY 4.0 licenses permit commercial use subject to their conditions.",
    },
    limitations: [
      "Reference agreement covers one public fluorescence field. Inspect boundaries on each new marker panel and specimen preparation.",
      "Nuclear and whole-cell labels have independent IDs. Matching numbers alone do not establish a biological association.",
    ],
    citation: {
      authors: "Goldsborough, T. et al.", year: 2024,
      title: "A novel channel invariant architecture for the segmentation of cells and nuclei in multiplexed images using InstanSeg",
      venue: "bioRxiv", publicationStatus: "bioRxiv preprint (not peer-reviewed)",
      doi: "10.1101/2024.09.04.611150", linkId: "instanseg-paper",
    },
    primaryLink: linkDescriptor("instanseg-release", "Model archive and test tensors", "download", "github.com"),
    secondaryLinks: [
      linkDescriptor("instanseg-paper", "ChannelNet and InstanSeg fluorescence methods", "paper", "doi.org"),
      linkDescriptor("instanseg-training-data", "CPDMI dataset and annotations", "paper", "doi.org"),
    ],
  },
  {
    id: "mesmer-multiplex-tissue",
    title: "Mesmer for multiplex tissue",
    subtitle: "Whole-cell or nuclear instance labels from two aligned markers",
    taskCategory: "segment",
    filterGroup: "external",
    executionMode: "external-label-return",
    executionBadge: "External YX label TIFF",
    executionShortLabel: "External plane labels",
    verificationKind: "external-unverified-grid-checked",
    verificationBadge: "External prediction with grid checks on import",
    verificationDetail: "Loci checks the returned native plane. External segmentation settings and accuracy require review.",
    outputSummary: "A nuclear or whole-cell instance mask for the selected tissue plane.",
    target: "Whole cells or nuclei in tissue sections",
    modalitySummary: "2D multiplex tissue imaging",
    taskLabel: "2D instance segmentation",
    modalityTags: ["multiplex immunofluorescence", "nuclear marker", "membrane marker"],
    summary: "Mesmer uses two aligned markers to estimate cell or nuclear boundaries in tissue sections. Choose a single compartment for each return.",
    cardSummary: "Open existing Mesmer labels for a multiplex tissue section. Mesmer requires separate DeepCell access.",
    localAlternative: "instanseg-fluorescence",
    publisherBadge: "DeepCell model 9",
    searchTerms: ["Mesmer", "TissueNet", "PanopticNet", "DAPI", "membrane", "cytoplasm"],
    taskSummary: "Predict cell interiors and centers, then use watershed to assign instance IDs.",
    inputContract: "Use one full native plane with two registered scalar channels in nuclear then membrane/cytoplasmic order. Supply the acquisition’s isotropic XY microns per pixel (training used 0.5 µm/pixel).",
    lociPathway: "In DeepCell, run Mesmer.predict with image_mpp and compartment='whole-cell' or 'nuclear'. Export one batch item and one compartment as a single-page scalar unsigned YX TIFF on the original grid (Orientation 1, zero background). In Loci select the matching T/Z and raw measurement channel, review the overlay and confirm.",
    workbenchRoute: {
      kind: "labels-import",
      actionLabel: "Open plane label importer",
      inspectorLocation: "Analyze → Segment & measure → Import existing labels",
    },
    artifact: {
      artifactId: "models/MultiplexSegmentation-9.tar.gz",
      fileName: "MultiplexSegmentation-9.tar.gz",
      version: "Model 9, deepcell-tf 0.12.10",
      sha256: null,
      digestBasis: "publisher-reported",
      digestBasisLabel: "DeepCell 0.12.10 pins archive MD5 a1dfbce2594f927b9112f23a0a1739e0. External weights were not checked by Loci.",
      sizeBytes: null,
      runtimeRequirement: "External DeepCell/TensorFlow. Initial weight acquisition requires DeepCell access in that environment.",
    },
    rights: {
      codeLicense: "Modified Apache 2.0 for non-commercial academic use",
      weightsLicense: "DeepCell modified Apache licence for non-commercial academic use",
      trainingDataLineage: "TissueNet under a modified Apache licence for non-commercial academic use",
      redistribution: "Loci includes a CC0 mouse kidney section from the SCIFIO sample collection. Mesmer weights and TissueNet training images are distributed separately under DeepCell’s academic terms.",
      commercialUse: "Separate permission from the rights holder required.",
    },
    limitations: [
      "Low signal, heterogeneous staining and defocus contributed to errors in the published evaluation. Inspect boundaries on your tissue and marker panel.",
      "Return a single compartment with uint8, uint16 or uint32 IDs that fit without truncation. A merged RGB image or a multi-compartment stack cannot be adopted as plane labels.",
    ],
    citation: {
      authors: "Greenwald, N. F. et al.", year: 2022,
      title: "Whole-cell segmentation of tissue images with human-level performance using large-scale data annotation and deep learning",
      venue: "Nature Biotechnology 40, 555–565", publicationStatus: "Peer-reviewed journal article",
      doi: "10.1038/s41587-021-01094-0", linkId: "mesmer-paper",
    },
    primaryLink: linkDescriptor("mesmer-guide", "Obtain weights and run Mesmer", "catalog", "deepcell.readthedocs.io"),
    secondaryLinks: [
      linkDescriptor("mesmer-registry", "Versioned DeepCell artifact key and digest", "repository", "github.com"),
      linkDescriptor("mesmer-paper", "Mesmer methods and tissue benchmarks", "paper", "doi.org"),
    ],
  },
  {
    id: "dynacell-ipsc-nucleus",
    title: "DynaCell iPSC nuclear virtual stain",
    subtitle: "Reconstructed Phase3D to normalized predicted nuclear signal",
    taskCategory: "virtual-stain",
    filterGroup: "local",
    executionMode: "optional-local-virtual-stain",
    executionBadge: "Optional local CPU runtime",
    executionShortLabel: "Local virtual stain",
    verificationKind: "unvalidated-checkpoint-hash-verified",
    verificationBadge: "Research prediction with a pinned checkpoint",
    verificationDetail: "Checkpoint identity is pinned. Acquisition-specific fidelity requires comparison with measured fluorescence.",
    outputSummary: "A two-channel volume with the predicted nuclear signal and the original reconstructed phase.",
    target: "Nuclei in unperturbed healthy human WTC-11 iPSCs",
    modalitySummary: "Reconstructed 3D quantitative phase",
    taskLabel: "3D virtual staining",
    modalityTags: ["label-free microscopy", "Phase3D", "WTC-11"],
    summary: "Predict a normalized nuclear signal from reconstructed Phase3D in unperturbed healthy human WTC-11 iPSCs. Compare the derived volume with measured nuclear fluorescence where available.",
    cardSummary: "Predict normalized nuclear signal from a WTC-11 iPSC phase volume.",
    publisherBadge: "DynaCell v1",
    searchTerms: ["virtual staining", "Phase3D", "nuclei", "label-free", "UNeXt2"],
    taskSummary: "Predict a continuous nuclear signal on a 3D voxel grid.",
    inputContract: "A scalar float32 OME-TIFF of reconstructed Phase3D from unperturbed WTC-11 iPSCs. Select one time point, 15–40 Z sections of 512 × 512 pixels, sampled at 0.290 µm in Z and 0.108 µm in X and Y.",
    lociPathway: "Open the virtual stain control, provision the pinned weights and select the reconstructed phase volume for local CPU prediction.",
    workbenchRoute: {
      kind: "virtual-stain",
      actionLabel: "Open virtual stain control",
      inspectorLocation: "Analyze → Virtual nuclear stain",
    },
    artifact: {
      artifactId: "ipsc/nucleus/unext2",
      fileName: "epoch=80-step=25272.ckpt",
      version: "DynaCell v1, iPSC nucleus UNeXt2, epoch 80, step 25272",
      sha256: DYNACELL_NUCLEUS.sha256,
      digestBasis: "loci-verified",
      digestBasisLabel: "SHA-256 pinned in the Loci install profile for the upstream checkpoint.",
      sizeBytes: DYNACELL_NUCLEUS.sizeBytes,
      runtimeRequirement: "Optional installed weights and local CPU runtime",
    },
    rights: {
      codeLicense: "BSD-3-Clause (upstream)",
      weightsLicense: "BSD-3-Clause (upstream DynaCell weights)",
      trainingDataLineage: "WTC-11 microscopy from the Allen Institute. Allen image and derivative terms apply.",
      redistribution: "Loci includes a CC BY 4.0 crop from Figure 6a of Burlingham et al. DynaCell weights and the Allen comparison images are obtained separately.",
      commercialUse: "Review the Allen data terms separately from the BSD model licence.",
    },
    limitations: [
      "Output is a normalized prediction. Use measured fluorescence for intensity quantitation.",
      "Interior Pearson r ranged from 0.48 to 0.77 across four publisher test fields. The median baseline had lower absolute error on one field. Bright nuclear signal was systematically underestimated in three further-field checks.",
    ],
    citation: {
      authors: "Kalinin, A. A., Zheng, D., Theodoro, T. M. et al.", year: 2026,
      title: "The DynaCell Evaluation Suite for Dynamic 3D Virtual Staining of Live Cells",
      venue: "arXiv:2611.02324, November 2026", publicationStatus: "arXiv preprint",
      doi: "10.48550/arXiv.2611.02324", linkId: "dynacell-paper",
    },
    primaryLink: linkDescriptor("dynacell-project", "DynaCell model release", "catalog", "biohub.github.io"),
    secondaryLinks: [
      linkDescriptor("dynacell-checkpoint", "iPSC nucleus checkpoint (386 MB)", "download", "dynacell.s3.us-west-2.amazonaws.com"),
      linkDescriptor("dynacell-paper", "November 2026 preprint", "paper", "doi.org"),
      linkDescriptor("allen-terms", "Allen Institute image terms", "catalog", "www.allencell.org"),
    ],
  },
  {
    id: "care-planaria-3d",
    title: "CARE for low-light 3D planaria",
    subtitle: "CSBDeep demonstration model for low-SNR 3D fluorescence",
    taskCategory: "restore",
    filterGroup: "local",
    executionMode: "optional-local-profile",
    executionBadge: "Local CARE on CPU",
    executionShortLabel: "Local CPU",
    verificationKind: "reference-tensor-verified-unvalidated",
    verificationBadge: "Reference output checked",
    verificationDetail:
      "Both predicted volumes matched an independent TensorFlow replay voxel for voxel on a 16 × 72 × 104 region of the published specimen.",
    outputSummary: "Restored intensity, Laplace scale and the original detector values on the same ZYX grid.",
    target: "Schmidtea mediterranea (planaria) nuclei",
    modalitySummary: "3D spinning-disk confocal fluorescence",
    taskLabel: "3D low-light denoising",
    modalityTags: ["3D fluorescence", "Low-SNR denoising", "Restoration"],
    summary:
      "Restore a region of low-light planarian nuclear fluorescence. Step through the estimated intensity alongside the original acquisition at the same coordinates.",
    cardSummary: "Recover nuclear structure from a low-light planarian stack.",
    publisherBadge: "CSBDeep, planaria demo",
    searchTerms: ["CARE", "CSBDeep", "restoration", "denoise", "planarian", "flatworm", "low light", "low SNR", "Fiji", "KNIME"],
    taskSummary:
      "CARE estimates two values per voxel. The Laplace location gives the restored signal. The scale describes the model's predicted spread in normalized units.",
    inputContract:
      "Choose a native uint16 nuclear fluorescence channel in a planarian Z-stack. Each region dimension must be 8 to 128 voxels in steps of eight, up to 221,184 voxels total.",
    lociPathway:
      "Install the shared CPU environment and download the CSBDeep demo checkpoint in Loci. Preview the selected region, then save the restoration with the original detector values.",
    workbenchRoute: {
      kind: "care-planaria-restore",
      actionLabel: "Restore a 3D region",
      inspectorLocation: "Analyze → 3D restoration",
    },
    importRoute: {
      kind: "open-restored-volume",
      actionLabel: "Open restored volume…",
      inspectorLocation: "the native image picker",
    },
    artifact: {
      artifactId: "csbdeep-demo-3d-denoising-planaria",
      fileName: CARE_PLANARIA_DEMO.id,
      version: "CSBDeep Fiji Planaria demo",
      sha256: CARE_PLANARIA_DEMO.sha256,
      digestBasis: "loci-verified",
      digestBasisLabel: "Loci verifies the complete publisher ZIP and its model contents before use.",
      sizeBytes: CARE_PLANARIA_DEMO.sizeBytes,
      companionNote: "Download the demonstration checkpoint directly from CSBDeep or choose a verified local copy.",
      runtimeRequirement: "Windows x64 or Apple silicon macOS with the verified shared StarDist and TensorFlow CPU environment",
    },
    rights: {
      codeLicense: "BSD-2-Clause for the Fiji plugin. BSD-3-Clause for the CSBDeep Python toolbox.",
      weightsLicense: "The scenario page offers a demonstration and gives no separate checkpoint licence. Confirm terms with the publisher before reuse beyond the demo.",
      trainingDataLineage: "Paired low- and high-signal planaria nuclei stacks. The Edmond paper data record (10.17617/3.FDFZOF) declares CC0 1.0.",
      redistribution: "Loci includes a CC BY 4.0 planarian image from AI4Life-MDC25 and a rendering of its CARE restoration. The authors offer the separate checkpoint for demonstration. Their demo page grants no explicit permission to redistribute the checkpoint.",
      commercialUse: "Confirm checkpoint reuse rights with the publisher. The code and data licences apply to their respective assets.",
    },
    limitations: [
      "Restoration can suppress real dim structures or introduce features. Use the acquired signal for intensity measurements unless paired high-SNR reference data support your quantitative use.",
      "The publisher demonstrated this checkpoint on planaria nuclei. Performance on other specimens, labels and acquisition settings is unestablished.",
    ],
    citation: {
      authors: "Weigert, M., Schmidt, U., Boothe, T. et al.",
      year: 2018,
      title: "Content-aware image restoration: pushing the limits of fluorescence microscopy",
      venue: "Nature Methods 15, 1090–1097",
      publicationStatus: "Peer-reviewed journal article",
      doi: "10.1038/s41592-018-0216-7",
      linkId: "care-paper",
    },
    primaryLink: linkDescriptor(
      "care-planaria-scenario",
      "CSBDeep Planaria demo",
      "catalog",
      "csbdeep.bioimagecomputing.com",
    ),
    secondaryLinks: [
      linkDescriptor("care-planaria-fiji-demo", "Fiji instructions", "repository", "github.com"),
      linkDescriptor("care-fiji-license", "Fiji plugin licence", "repository", "github.com"),
      linkDescriptor("care-planaria-dataset", "Edmond research data", "catalog", "doi.org"),
      linkDescriptor("care-paper", "Nature Methods 2018", "paper", "doi.org"),
    ],
  },
  {
    id: "organoidtracker-2",
    title: "OrganoidTracker 2.0",
    subtitle: "Nuclear position detection in 3D movies",
    taskCategory: "track",
    filterGroup: "local",
    executionMode: "optional-local-profile",
    executionBadge: "Local nuclear position detection",
    executionShortLabel: "Local CPU",
    verificationKind: "unvalidated-checkpoint-hash-verified",
    verificationBadge: "Pinned detector checkpoint",
    verificationDetail:
      "Loci verifies the publisher’s archive and the v3 Keras position checkpoint. All 15 detected centers matched the reference on one organoid crop.",
    outputSummary: "XYZ nuclear centers and original signal values for one time point. Import a separate lineage graph to review links, divisions and reported confidence.",
    target: "Nuclei in mouse intestinal organoids labelled with H2B-mCherry",
    modalitySummary: "Calibrated 3D time-lapse confocal nuclear fluorescence",
    taskLabel: "Nuclear positions over time",
    modalityTags: ["3D+t fluorescence", "Nuclear centers", ".aut v1 graph import"],
    summary:
      "Preview and save nuclear centers for one time point in an original fluorescence movie. Inspect an external .aut lineage graph in the same workbench.",
    cardSummary: "Detect nuclear centers in one time point of a calibrated 3D fluorescence movie.",
    publisherBadge: "Official OrganoidTracker v3 checkpoint",
    searchTerms: ["organoidtracker", "nuclear center", "positions", "tracking", "time lapse", "time-lapse", "division", "uncertainty", "confidence", "marginal probability", "D3 node-link"],
    taskSummary:
      "The native position model uses a selected nuclear channel at the chosen and following time points. The external pipeline also offers link and division detection and min-cost flow tracking.",
    inputContract:
      "Select an original scalar 3D nuclear fluorescence movie with uniform timing and 2 × 0.32 × 0.32 µm ZYX pitch. Preview 32–256 pixels across X and Y and 2–32 Z sections.",
    lociPathway:
      "In Analyze → Track over time, install the checkpoint, choose a native region and preview positions. Select any position to see its raw section and save the set to the study. For a separate lineage, use Choose .aut graph… with the corresponding calibrated OME-TIFF series and its matching frame numbering.",
    workbenchRoute: {
      kind: "organoid-positions",
      actionLabel: "Detect nuclear positions",
      inspectorLocation: "Analyze → Track over time",
    },
    importRoute: {
      kind: "temporal-tracking",
      actionLabel: "Open Track over time",
      inspectorLocation: "Analyze → Track over time → OrganoidTracker lineage",
    },
    artifact: {
      artifactId: ORGANOID_POSITIONS_MODEL_ID,
      fileName: ORGANOID_POSITIONS_ARCHIVE.id,
      version: "Intestinal organoid position weights v3, Zenodo 18479952",
      sha256: ORGANOID_POSITIONS_ARCHIVE.sha256,
      digestBasis: "loci-verified",
      digestBasisLabel: "Loci verifies the exact publisher archive and the Keras nuclear-position model inside.",
      sizeBytes: ORGANOID_POSITIONS_ARCHIVE.sizeBytes,
      companionNote: `Loci uses the v3 model_positions/model.keras member (SHA-256 ${ORGANOID_POSITIONS_CHECKPOINT_SHA256}).`,
      runtimeRequirement: "Local Keras/PyTorch CPU runtime on Windows x64 or Apple silicon macOS.",
    },
    rights: {
      codeLicense: "GPL-2.0 for the application. The repository identifies some neural network code under MIT.",
      weightsLicense: "CC BY 4.0 for Zenodo 18479952.",
      trainingDataLineage: "Mouse intestinal organoid H2B-mCherry data, acquired at 0.32 × 0.32 × 2 µm XYZ spacing. The separate Zenodo example (13982844) declares CC BY 4.0.",
      redistribution: "The full source movie, lineage graph, software and checkpoint archive are obtained separately.",
      commercialUse: "Follow the applicable software and attribution terms. Confirm access and reuse terms for separately requested training data.",
    },
    limitations: [
      "Inspect detected centers against the original nuclear channel on your specimen.",
      "The separate .aut v1 importer requires D3 nodes and consecutive links, with at most one parent and two daughters per detection. The image and graph must refer to the same native grid and time series.",
      "An imported lineage preserves link probability and marginal probability as separate optional values.",
    ],
    citation: {
      authors: "Betjes, M. A., Kok, R. N. U., Tans, S. J. & van Zon, J. S.",
      year: 2025,
      title: "Cell tracking with accurate error prediction",
      venue: "Nature Methods 22, 2400–2410",
      publicationStatus: "Peer-reviewed journal article",
      doi: "10.1038/s41592-025-02845-6",
      linkId: "organoidtracker-paper",
    },
    primaryLink: linkDescriptor(
      "organoidtracker-repo",
      "OrganoidTracker repository",
      "repository",
      "github.com",
    ),
    secondaryLinks: [
      linkDescriptor("organoidtracker-organoid-weights", "Organoid weights v3", "catalog", "doi.org"),
      linkDescriptor("organoidtracker-example-data", "Organoid example and tracking data", "catalog", "doi.org"),
      linkDescriptor("organoidtracker-paper", "Nature Methods 2025", "paper", "doi.org"),
      linkDescriptor("organoidtracker-pmc", "Open-access full text", "paper", "pmc.ncbi.nlm.nih.gov"),
    ],
  },
  {
    id: "mindgrab",
    title: "MindGrab",
    subtitle: "3D brain extraction from structural MRI",
    taskCategory: "segment",
    filterGroup: "local",
    executionMode: "optional-local-profile",
    executionBadge: "Optional local runtime",
    executionShortLabel: "Local CPU",
    verificationKind: "unvalidated-checkpoint-hash-verified",
    verificationBadge: "Release archive verified",
    verificationDetail: "Loci checks the official BrainChop Core release archive before loading its MindGrab model.",
    outputSummary: "A brain mask, a skull-stripped MRI and a brain volume in mm³.",
    target: "Brain",
    modalitySummary: "3D structural head MRI",
    taskLabel: "Brain extraction",
    modalityTags: ["MRI", "3D", "NIfTI"],
    summary: "Estimate a brain mask and export the masked structural image in its original NIfTI geometry.",
    cardSummary: "Estimate a brain mask from a structural head MRI.",
    publisherBadge: "BrainChop Core",
    searchTerms: ["mindgrab", "skull stripping", "neuroimaging", "brain segmentation"],
    taskSummary: "Review the predicted brain boundary on the source grid.",
    inputContract: "One registered scalar 3D NIfTI volume of an uncropped structural head MRI on a calibrated orthogonal grid.",
    lociPathway: "Download BrainChop in Loci or choose the original archive for your computer. Preview the mask, then save the mask and stripped MRI to a new folder.",
    workbenchRoute: { kind: "mindgrab-extract", actionLabel: "Open brain extraction", inspectorLocation: "Analyze → Brain extraction" },
    artifact: {
      artifactId: `brainchop-core-${MINDGRAB_ARCHIVE.platform}`, fileName: MINDGRAB_ARCHIVE.name, version: "1.1.3",
      sha256: MINDGRAB_ARCHIVE.sha256, digestBasis: "loci-verified",
      digestBasisLabel: "SHA-256 of the full publisher release archive",
      sizeBytes: MINDGRAB_ARCHIVE.bytes,
      companionNote: "The MindGrab weights are embedded in the publisher runtime.",
      runtimeRequirement: "Windows x64 with an x86-64-v3 CPU or macOS 13.2 or later on Apple silicon. Local CPU inference uses two threads with turbo disabled and border zero.",
    },
    rights: {
      codeLicense: "MIT (BrainChop Core)", weightsLicense: "MIT (publisher’s MindGrab model card)",
      trainingDataLineage: "See the model publication for training data and evaluations.",
      redistribution: "Loci includes an MNI152 template section and its predicted brain mask. Copies of the template must retain the MNI copyright notice. The MindGrab release archive is obtained separately.",
      commercialUse: "Consult the publisher’s MIT terms and any applicable data terms.",
    },
    limitations: [
      "The included field of view must fit the model’s 256 mm conformation.",
      "Supports up to 32 Mi voxels and 256 MiB each of encoded and decoded source data.",
      "Predictions require research review. Clinical use has not been validated in Loci.",
    ],
    citation: {
      authors: "Fani, A., Doan, M., Le, I. et al.", year: 2026,
      title: "MindGrab: A spectrally-motivated architecture for accessible deep learning in neuroimaging",
      venue: "NeuroImage", publicationStatus: "Peer-reviewed journal article",
      doi: "10.1016/j.neuroimage.2026.122074", linkId: "mindgrab-paper",
    },
    primaryLink: linkDescriptor("mindgrab-release", "Official release archives", "download", "github.com"),
    secondaryLinks: [linkDescriptor("mindgrab-paper", "MindGrab study", "paper", "doi.org")],
  },
  {
    id: "stardist-tapenade-3d",
    title: "Tapenade StarDist 3D",
    subtitle: "Nuclear instances in whole-mount gastruloids",
    taskCategory: "segment", filterGroup: "local", executionMode: "optional-local-profile",
    executionBadge: "StarDist3D on local CPU", executionShortLabel: "Runs in Loci",
    verificationKind: "unvalidated-checkpoint-hash-verified", verificationBadge: "Checkpoint verified",
    verificationDetail: "Loci verifies the selected runtime and checkpoint, runs StarDist3D on the native source grid and records the saved label fingerprint. Review predictions on your specimen.",
    outputSummary: "A nuclear label volume with voxel counts and raw intensity measurements per nucleus.",
    target: "Gastruloid nuclei", modalitySummary: "3D nuclear fluorescence from whole-mount two-photon microscopy",
    taskLabel: "3D nuclear instances", modalityTags: ["Gastruloids", "Two-photon fluorescence", "3D nuclei"],
    summary: "Separates densely packed nuclei in a nuclear fluorescence volume using star-convex polyhedra.",
    cardSummary: "Separate and count nuclei through the depth of a whole-mount gastruloid.",
    publisherBadge: "Tapenade by Gros et al.", searchTerms: ["StarDist3D", "organoid", "mouse", "Hoechst", "volumetric", "gastruloid"],
    taskSummary: "Each predicted nucleus has one instance ID across Z. Loci measures its voxels and raw source intensity.",
    inputContract: "One native scalar fluorescence channel at one time point, with 0.7 µm isotropic voxels. Select 16–64 planes and 32–512 pixels per XY axis, up to 6,500,000 voxels. The model expects nuclei about 15 pixels across.",
    lociPathway: "Choose the nuclear fluorescence volume, verify the CPU environment and checkpoint once, then run and inspect the saved nuclear instances in 3D.",
    workbenchRoute: { kind: "tapenade-segment", actionLabel: "Run on this volume", inspectorLocation: "Analyze → 3D nuclei" },
    importRoute: { kind: "labels-import-volume", actionLabel: "Import 3D nuclear labels", inspectorLocation: "Analyze → Import existing labels" },
    artifact: {
      artifactId: "tapenade_stardist", fileName: "stardist_tapenade_model.zip", version: "Zenodo 14748083",
      sha256: "c1b109a685254396838640b0f1dc48a8f5fda9a5a053ff17b23dac8703888ac8", sizeBytes: 12628555,
      digestBasis: "loci-verified", digestBasisLabel: "The local installer checks the complete archive SHA-256. The CPU backend also checks the model components before inference.",
      runtimeRequirement: "Windows x64 or Apple silicon macOS with the verified StarDist3D CPU environment and Tapenade checkpoint.",
    },
    rights: {
      codeLicense: "MIT (Tapenade), BSD-3-Clause (StarDist)", weightsLicense: "CC BY 4.0, Zenodo 14748083",
      trainingDataLineage: "Custom nuclear annotations from fixed and live gastruloid imaging. The authors provide the associated training data in the Zenodo record.",
      redistribution: "Loci includes a CC BY 4.0 gastruloid image from Zenodo 14748083 and its predicted contours. The authors distribute the weights separately.",
      commercialUse: "Permitted under the listed licenses with their applicable attribution and notice requirements.",
    },
    limitations: ["The star-convex representation can round elongated nuclei. Touching, dim and deep nuclei require review.", "Changing the sampling grid changes the coordinates. Matching dimensions alone cannot establish registration."],
    citation: { authors: "Gros, A., Vanaret, J., Dunsing-Eichenauer, V. et al.", year: 2026, title: "A quantitative pipeline for whole-mount deep imaging and analysis of multi-layered organoids across scales", venue: "eLife", publicationStatus: "Peer-reviewed journal article", doi: "10.7554/eLife.107154.3", linkId: "tapenade-paper" },
    primaryLink: linkDescriptor("tapenade-record", "Weights, annotations and analysis data", "catalog", "doi.org"),
    secondaryLinks: [linkDescriptor("tapenade-code", "Tapenade analysis code", "repository", "github.com"), linkDescriptor("tapenade-paper", "Methods and nuclear segmentation results", "paper", "doi.org")],
  },
  {
    id: "n2v2-sem", title: "Noise2Void 2 for SEM", subtitle: "Blind-spot denoising of scanning electron micrographs",
    taskCategory: "restore", filterGroup: "external", executionMode: "external-restored-plane",
    executionBadge: "Import external N2V2 output", executionShortLabel: "External restored image",
    verificationKind: "external-unverified-derived-signal", verificationBadge: "Publisher reference pair",
    verificationDetail: "The gallery uses the deposited test input and model output. Loci can open an externally restored scalar TIFF as a separate image. The file picker cannot verify its processing history.",
    outputSummary: "A separate denoised image with one continuous intensity estimate per source pixel.",
    target: "Cellular ultrastructure", modalitySummary: "2D scanning electron microscopy", taskLabel: "Blind-spot denoising",
    modalityTags: ["Electron microscopy", "2D", "Denoising"],
    summary: "Predicts the intensity of a noisy pixel from its surroundings. N2V2 changes the U-Net and pixel replacement rule to reduce checkerboard artifacts.",
    cardSummary: "Open a denoised SEM image from the older Keras model. The version in Loci uses a different checkpoint.",
    localAlternative: "n2v2-sem-torch",
    publisherBadge: "Human Technopole, N2V2", searchTerms: ["N2V", "Noise2Void", "SEM", "electron microscopy", "self-supervised", "restoration", "ultrastructure"],
    taskSummary: "Estimates a continuous single-channel intensity image on the input grid. The reference package uses the median replacement strategy and BlurPool.",
    inputContract: "One scalar SEM image. The published BioImage.IO test tensors use float32 BYXC with shape 1 × 256 × 256 × 1. Save the external estimate as a scalar TIFF with the intended source geometry.",
    lociPathway: "Run the released model in a compatible external N2V2 environment. Save the estimate as a separate scalar TIFF and open it beside the acquisition for inspection. Keep the acquired image for intensity measurement.",
    workbenchRoute: { kind: "open-restored-volume", actionLabel: "Open denoised image…", inspectorLocation: "File → Open images" },
    artifact: {
      artifactId: "n2v2-sem-demo", fileName: "weights_best.h5", version: "BioImage.IO 0.1.1, Zenodo 7386107", sizeBytes: 1403272,
      sha256: "9982979ea1ffe1b7878213468faa53a98cf0a0fc59f431eec4e3fefed581962f", digestBasis: "loci-verified",
      digestBasisLabel: "The HDF5 file matched the publisher's SHA-256 during catalog preparation. External inference is user-managed.",
      runtimeRequirement: "External N2V2-compatible runtime. The model descriptor lists Keras HDF5 and TensorFlow 2.10.0.",
    },
    rights: {
      codeLicense: "BSD-3-Clause (napari-n2v plugin)", weightsLicense: "BSD-3-Clause, BioImage.IO package declaration",
      trainingDataLineage: "The model record identifies the napari-n2v SEM example. The separate SEM dataset record credits Buchholz et al. and declares CC BY 4.0.",
      redistribution: "Loci includes display renditions of the authors’ paired reference tensors. The SEM micrograph is CC BY 4.0 and the model package is BSD-3-Clause. The weights are distributed separately.",
      commercialUse: "The declared BSD-3-Clause model and CC BY 4.0 SEM data terms allow use subject to notices and attribution.",
    },
    limitations: ["Blind-spot prediction depends on spatially predictable signal and suitable noise statistics. Correlated noise and fine structures can survive or disappear together.", "The publisher's reference prediction is an estimate. It provides no clean intensity target or evidence of denoising accuracy for a new specimen."],
    citation: { authors: "Höck, E., Buchholz, T.-O., Brachmann, A., Jug, F. & Freytag, A.", year: 2022, title: "N2V2 — Fixing Noise2Void Checkerboard Artifacts with Modified Sampling Strategies and a Tweaked Network Architecture", venue: "arXiv:2211.08512", publicationStatus: "arXiv preprint", doi: "10.48550/arXiv.2211.08512", linkId: "n2v2-paper" },
    primaryLink: linkDescriptor("n2v2-record", "Model, configuration and test pair", "catalog", "doi.org"),
    secondaryLinks: [linkDescriptor("n2v2-plugin", "napari-n2v plugin", "repository", "github.com"), linkDescriptor("n2v2-paper", "N2V2 architecture and sampling", "paper", "doi.org"), linkDescriptor("n2v-paper", "Noise2Void at CVPR 2019", "paper", "doi.org"), linkDescriptor("n2v2-data", "SEM example data", "catalog", "doi.org")],
  },
  {
    id: "spotiflow-fluo-live",
    title: "Spotiflow for live-cell fluorescence",
    subtitle: "Subpixel spot detection in a fluorescence plane",
    taskCategory: "detect",
    filterGroup: "local",
    executionMode: "optional-local-profile",
    executionBadge: "Local CPU inference",
    executionShortLabel: "Run in Loci",
    verificationKind: "native-point-reference-checked",
    verificationBadge: "Reference field checked",
    verificationDetail: "On one 1,024 × 1,024 HeLa test field, 878 pairs matched between 921 predicted centers and 914 manual annotations within 3 pixels. Median distance among matches was 0.108 px.",
    target: "Fluorescent puncta in live-cell microscopy",
    outputSummary: "A table of fractional spot centers with detector probabilities and interpolated source intensities.",
    modalitySummary: "Single-channel 2D fluorescence",
    taskLabel: "Subpixel spot detection",
    modalityTags: ["Fluorescence", "Live cells", "Telomeres"],
    summary: "Spotiflow finds spot peaks and refines their positions with a learned displacement field. The fluo_live model was trained on fluorescent telomere and TERRA datasets.",
    cardSummary: "Locate fluorescent puncta and inspect each detection on the acquired image.",
    publisherBadge: "Weigert Lab, Spotiflow",
    searchTerms: ["Spotiflow", "telomere", "TERRA", "puncta", "spots", "subpixel", "HeLa", "fluo_live", "live cells", "general", "HybISS", "synthetic", "synth_complex", "in situ sequencing", "3D stack", "smFISH", "smfish_3d", "synth_3d", "yeast", "MDN1", "SUT509"],
    taskSummary: "Inspect spot centres, detection probabilities and interpolated intensities. Save the detections to revisit individual pixels or count spots inside a reviewed mask.",
    inputContract: "Choose a full native fluorescence plane with 64 to 1,024 pixels along each axis and a uint8, uint16 or float32 channel. Coordinates are zero-based Y and X in source pixels.",
    lociPathway: "Open Detected points, set up the CPU model and preview the active channel. Save the preview to keep the complete point table. Existing Spotiflow CSV files can also be opened here.",
    workbenchRoute: {
      kind: "spotiflow-points",
      actionLabel: "Detect spots",
      inspectorLocation: "Analyze → Detected points",
    },
    artifact: {
      artifactId: "fluo_live", fileName: "fluo_live.zip", version: "Model release 0.6.0, best.pt",
      sizeBytes: 87866897, sha256: "4d29f6874bc6ecbcacf760e2fb34d3547c0ec899ad449415fcbfd8637f32e729",
      digestBasis: "loci-verified", digestBasisLabel: "The archive matched the publisher’s SHA-256. The checkpoint, model configuration and detector threshold were individually verified.",
      companionNote: "best.pt SHA-256 9ffe622630950c888514a173990cb76dad8a578946481b112d7a701ce5d16278",
      runtimeRequirement: "Windows x64 or Apple silicon macOS with the verified Spotiflow 0.6.5 CPU environment and the fluo_live model archive. The detector uses the published threshold of 0.5.",
    },
    rights: {
      codeLicense: "BSD-3-Clause", weightsLicense: "BSD-3-Clause in the model repository",
      trainingDataLineage: "The authors identify Telomeres and Terra as the two live-cell training datasets. The manuscript data record declares BSD-3-Clause.",
      redistribution: "The gallery includes attributed display renditions of the authors’ field with a new point overlay. The publisher distributes the model separately.",
      commercialUse: "The declared BSD-3-Clause terms permit commercial use subject to the notice, disclaimer and non-endorsement conditions.",
    },
    limitations: [
      "One annotated field establishes agreement for this example. Check detection and localization on independent preparations before quantitative use.",
      "A center has no measured area or boundary. Detector probability describes model confidence.",
    ],
    citation: {
      authors: "Dominguez Mantes, A. et al.", year: 2025,
      title: "Spotiflow: accurate and efficient spot detection for fluorescence microscopy with deep stereographic flow regression",
      venue: "Nature Methods 22, 1495–1504", publicationStatus: "Peer-reviewed journal article",
      doi: "10.1038/s41592-025-02662-x", linkId: "spotiflow-paper",
    },
    primaryLink: linkDescriptor("spotiflow-release", "Released live-cell model", "download", "github.com"),
    secondaryLinks: [
      linkDescriptor("spotiflow-paper", "Detection and localization methods", "paper", "doi.org"),
      linkDescriptor("spotiflow-data", "Microscopy fields and manual center annotations", "catalog", "doi.org"),
      linkDescriptor("spotiflow-code", "Spotiflow 0.6.5", "repository", "github.com"),
    ],
  },
  ...specialistEntries(),
]);

export function isModelLibraryId(value: unknown): value is ModelLibraryId {
  return (
    typeof value === "string" &&
    MODEL_LIBRARY_ENTRIES.some((entry) => entry.id === value)
  );
}

export function isModelLibraryLinkId(value: unknown): value is ModelLibraryLinkId {
  return (
    typeof value === "string" &&
    Object.hasOwn(MODEL_LIBRARY_OFFICIAL_LINKS, value)
  );
}

/**
 * Maps an exact pinned official URL back to its code-owned fixed link ID.
 * Returns null for any URL not registered in MODEL_LIBRARY_OFFICIAL_LINKS so
 * external credit addresses never become unbounded renderer-supplied shell URLs.
 */
export function findModelLibraryLinkIdByUrl(value: unknown): ModelLibraryLinkId | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  for (const [id, url] of Object.entries(MODEL_LIBRARY_OFFICIAL_LINKS)) {
    if (url === trimmed) {
      return id as ModelLibraryLinkId;
    }
  }
  return null;
}

export function requireModelLibraryLinkId(value: unknown): ModelLibraryLinkId {
  if (!isModelLibraryLinkId(value)) {
    throw new Error("Choose a registered official model-library source.");
  }
  return value;
}

export function resolveModelLibraryLinkUrl(value: unknown): string {
  const linkId = requireModelLibraryLinkId(value);
  const target = MODEL_LIBRARY_OFFICIAL_LINKS[linkId];
  let parsed: URL;
  try {
    parsed = new URL(target);
  } catch {
    throw new Error("The registered model-library URL is invalid.");
  }
  if (
    parsed.protocol !== "https:" ||
    parsed.username ||
    parsed.password ||
    parsed.port ||
    !ALLOWED_EXTERNAL_HOSTS.has(parsed.hostname)
  ) {
    throw new Error("The registered model-library URL is outside the approved origins.");
  }
  return target;
}
