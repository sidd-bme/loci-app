import { MICROSAM_ID, MICROSAM_VARIANTS, microsamIsEM, type MicrosamId } from "./microsam";
import { linkDescriptor, type ModelLibraryEntry } from "./model-library";

export const MICROSAM_FAMILY = {
  "micro-sam-vit-t-lm": { label: "Tiny", size: "40.7 MB", artifact: "faithful-chicken", manifest: "1.1", card: "micro-sam-tiny-card" },
  "micro-sam-vit-b-lm": { label: "Base", size: "375 MB", artifact: "diplomatic-bug", manifest: "1.2", card: "micro-sam-bioimageio-card" },
  "micro-sam-vit-l-lm": { label: "Large", size: "1.25 GB", artifact: "idealistic-rat", manifest: "1.2", card: "micro-sam-large-card" },
  "micro-sam-vit-t-em-organelles": { label: "Tiny", size: "40.7 MB", artifact: "greedy-whale", manifest: "1", card: "micro-sam-em-tiny-card" },
  "micro-sam-vit-b-em-organelles": { label: "Base", size: "375 MB", artifact: "noisy-ox", manifest: "1.2", card: "micro-sam-em-base-card" },
  "micro-sam-vit-l-em-organelles": { label: "Large", size: "1.25 GB", artifact: "humorous-crab", manifest: "1.2", card: "micro-sam-em-large-card" },
} as const satisfies Record<MicrosamId, unknown>;

const EM_TRAINING = "The authors list MitoEM and MitoLab for mitochondria and Platynereis for nuclei. Review the underlying dataset terms separately.";
const EM_USE = "Draw a box around one mitochondrion or nucleus in an electron microscopy section.";
const LM_USE = "Outline one object using a box drawn on a light microscopy image.";

export const MICROSAM_OPTIONS = Object.values(MICROSAM_VARIANTS).map(item => {
  const em = microsamIsEM(item.id);
  return {
    ...item, ...MICROSAM_FAMILY[item.id], em,
    artifactId: item.file.replace(".pt", em ? "_em_organelles" : "_lm"),
    intendedUse: em ? EM_USE : LM_USE,
  };
});

export function microsamQueryChoice(query: string): MicrosamId | undefined {
  const q = query.toLowerCase().replaceAll("_", "-");
  const exact = MICROSAM_OPTIONS.find(item => q.includes(item.artifact) || q.includes(item.artifactId.replaceAll("_", "-")));
  if (exact) return exact.id;
  const em = /\bem\b|electron|organelle|mitochondri|fib-sem|\btem\b|u2-os/u.test(q);
  const size = MICROSAM_OPTIONS.find(item => item.em === em &&
    (q.includes(item.name.toLowerCase()) || q.split(/\s+/u).includes(item.label.toLowerCase())));
  if (size) return size.id;
  if (em) return "micro-sam-vit-b-em-organelles";
  if (/\blm\b|light microscopy|dapi|handoff/u.test(q)) return MICROSAM_ID;
}

export const LARGE_REPLAY_NOTE = "On one publisher example, Loci and the upstream model agreed with each other. Both differed from the deposited mask by one boundary pixel.";

export function microsamZooEntry(base: Readonly<ModelLibraryEntry>, id: MicrosamId): Readonly<ModelLibraryEntry> {
  if (base.id !== MICROSAM_ID) throw new Error("Expected the µSAM family.");
  const item = MICROSAM_OPTIONS.find(option => option.id === id)!;
  const { label, size, artifact, manifest, card, em, artifactId } = item;
  const entry = {
    ...base,
    cardSummary: item.intendedUse,
    searchTerms: [artifactId, artifact, item.name, item.intendedUse],
    subtitle: em ? "Box-prompted masks for electron microscopy" : "Box-prompted masks for light microscopy",
    modalitySummary: em ? "One native scalar electron microscopy plane" : "One native scalar light microscopy plane",
    modalityTags: [em ? "2D electron microscopy" : "2D light microscopy", "Box prompt"],
  };
  if (id === MICROSAM_ID) return entry;
  const version = `BioImage.IO ${artifact} ${manifest} (v3)`;
  return {
    ...entry, title: `µSAM ${em ? "EM organelles · " : ""}${label} (${item.name})`,
    target: em ? "One mitochondrion or nucleus selected by a box" : base.target,
    importRoute: em ? undefined : base.importRoute,
    publisherBadge: `BioImage.IO, ${artifact}`,
    primaryLink: linkDescriptor(card, version, "catalog", "bioimage.io"),
    secondaryLinks: [
      linkDescriptor("micro-sam-v202-registry", "SAM1 registry for micro-sam v2.0.2", "repository", "github.com"),
      ...(em ? [linkDescriptor("micro-sam-em-training", "EM training datasets", "repository", "github.com")] : []),
      ...base.secondaryLinks.filter(link => link.id === "micro-sam-paper"),
    ],
    verificationDetail: em
      ? "On one U2-OS FIB-SEM section, all 1,555,200 mask pixels matched an independent CPU replay of this checkpoint. The saved mask reopened without weights. The box came from a published annotation. Check boundaries on your own data."
      : "The DAPI example used the same box for all three sizes. All 1,387,200 pixels matched an independent local replay of this checkpoint. This checks reproducibility on one example.",
    limitations: em ? [
      "Use one box on one section. The mask can be empty or follow a neighbouring structure.",
      "The authors report limited or worse performance on neurites and endoplasmic reticulum. Check scale and prompt placement on your own data.",
      "Different checkpoints share the same filename and byte count. Use the exact publisher record for the selected size and microscopy type.",
    ] : id === "micro-sam-vit-l-lm" ? [LARGE_REPLAY_NOTE, ...base.limitations] : base.limitations,
    artifact: {
      ...base.artifact, artifactId, fileName: item.file, sha256: item.sha256, sizeBytes: item.sizeBytes,
      version: `SAM1 ${artifactId}, ${version}`,
      runtimeRequirement: `Local PyTorch CPU runtime. Choose the original ${item.file} or download ${size}. File size excludes working memory.`,
      companionNote: "Interactive box prompts use the selected checkpoint alone. The upstream automatic segmentation decoder is a separate model.",
    },
    rights: {
      ...base.rights,
      weightsLicense: `CC-BY-4.0 in the ${version} descriptor.`,
      codeLicense: item.name === "ViT-T" ? "MIT (micro-sam, TinyViT) and Apache-2.0 (MobileSAM, Meta SAM)" : "MIT (micro-sam) and Apache-2.0 (Meta SAM)",
      trainingDataLineage: em ? EM_TRAINING : "See the selected light microscopy model card and its cited datasets. Check their terms before reuse.",
      redistribution: em ? "The U2-OS FIB-SEM example is adapted from Belevich and Jokitalo under CC BY 4.0. Obtain weights separately from BioImage.IO." : base.rights.redistribution,
    },
  };
}
