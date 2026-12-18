import { MICROSAM_ID, MICROSAM_VARIANTS, type MicrosamId } from "./microsam";
import { linkDescriptor, type ModelLibraryEntry } from "./model-library";

export const MICROSAM_FAMILY = {
  "micro-sam-vit-t-lm": { label: "Tiny", size: "40.7 MB", artifact: "faithful-chicken", manifest: "1.1", card: "micro-sam-tiny-card" },
  "micro-sam-vit-b-lm": { label: "Base", size: "375 MB", artifact: "diplomatic-bug", manifest: "1.2", card: "micro-sam-bioimageio-card" },
  "micro-sam-vit-l-lm": { label: "Large", size: "1.25 GB", artifact: "idealistic-rat", manifest: "1.2", card: "micro-sam-large-card" },
} as const satisfies Record<MicrosamId, unknown>;

export const MICROSAM_OPTIONS = Object.values(MICROSAM_VARIANTS).map(item => ({
  ...item, ...MICROSAM_FAMILY[item.id],
}));

export const LARGE_REPLAY_NOTE = "On one publisher example, Loci and the upstream model agreed with each other. Both differed from the deposited mask by one boundary pixel.";

export function microsamZooEntry(base: Readonly<ModelLibraryEntry>, id: MicrosamId): Readonly<ModelLibraryEntry> {
  if (base.id !== MICROSAM_ID) throw new Error("Expected the µSAM family.");
  if (id === MICROSAM_ID) return base;
  const item = MICROSAM_VARIANTS[id];
  const { label, size, artifact, manifest, card } = MICROSAM_FAMILY[id];
  const version = `BioImage.IO ${artifact} ${manifest} (v3)`;
  const artifactId = item.file.replace(".pt", "_lm");
  return {
    ...base, title: `µSAM ${label} (${item.name})`,
    publisherBadge: `BioImage.IO, ${artifact}`,
    primaryLink: linkDescriptor(card, version, "catalog", "bioimage.io"),
    secondaryLinks: [
      linkDescriptor("micro-sam-v202-registry", "SAM1 registry for micro-sam v2.0.2", "repository", "github.com"),
      ...base.secondaryLinks.filter(link => link.id === "micro-sam-paper"),
    ],
    verificationDetail: "The DAPI example used the same box for all three sizes. All 1,387,200 pixels matched an independent local replay of this checkpoint. This checks reproducibility on one example.",
    limitations: id === "micro-sam-vit-l-lm" ? [LARGE_REPLAY_NOTE, ...base.limitations] : base.limitations,
    artifact: {
      ...base.artifact, artifactId, fileName: item.file, sha256: item.sha256, sizeBytes: item.sizeBytes,
      version: `SAM1 ${artifactId}, ${version}`,
      runtimeRequirement: `Local PyTorch CPU runtime. Choose the original ${item.file} or download ${size}. File size excludes working memory.`,
      companionNote: "Interactive box prompts use the selected checkpoint alone. The upstream automatic segmentation decoder is a separate model.",
    },
    rights: {
      ...base.rights,
      weightsLicense: `CC-BY-4.0 in the ${version} descriptor.`,
      codeLicense: id === "micro-sam-vit-t-lm" ? "MIT (micro-sam, TinyViT) and Apache-2.0 (MobileSAM, Meta SAM)" : "MIT (micro-sam) and Apache-2.0 (Meta SAM)",
      trainingDataLineage: "See the selected light microscopy model card and its cited datasets. Check their terms before reuse.",
    },
  };
}
