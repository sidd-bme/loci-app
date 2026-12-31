import type { ModelLibraryId } from "../../shared/model-library";
import type { SpecialistId } from "../../shared/specialists";

// Only collapse checkpoints answering the same question on the same kind of field.
// Search, the size-sorted list and installation always address the individual profile.
interface TileGroup {
  title: string;
  items: { id: SpecialistId; name: string }[];
}

const groups: TileGroup[] = [
  { title: "MorphoGraphX plant boundaries 3D", items: [
    { id: "mgx-boundaries-3d", name: "Standard, 0.5 µm" },
    { id: "mgx-boundaries-fine-3d", name: "Fine, 0.25 µm" },
    { id: "mgx-boundaries-light-3d", name: "Light, 0.5 µm" },
  ] },
  { title: "CochleaNet inner hair cells", items: [
    { id: "cochlea-ihc", name: "VGlut3, 0.38 µm" },
    { id: "cochlea-ihc-lowres", name: "Lower resolution, 3 µm Z" },
  ] },
  { title: "CochleaNet spiral ganglion neurons", items: [
    { id: "cochlea-sgn", name: "0.38 µm" },
    { id: "cochlea-sgn-lowres", name: "Lower resolution, 3 µm Z" },
  ] },
  { title: "DeepD3", items: [
    { id: "deepd3-16f-mixed", name: "16F, mixed pixel sizes" },
    { id: "deepd3-8f-mixed", name: "8F, mixed pixel sizes" },
    { id: "deepd3-32f-mixed", name: "32F, mixed pixel sizes" },
    { id: "deepd3-8f-94nm", name: "8F at 94 nm" },
    { id: "deepd3-16f-94nm", name: "16F at 94 nm" },
    { id: "deepd3-32f-94nm", name: "32F at 94 nm" },
  ] },
  { title: "GelGenie", items: [
    { id: "gelgenie-universal-v1", name: "Universal" },
    { id: "gelgenie-finetuned-v1", name: "Fine-tuned" },
  ] },
  { title: "Noise2Void for SEM", items: [
    { id: "n2v2-sem-torch", name: "N2V2" },
    { id: "n2v-sem-torch", name: "Noise2Void" },
  ] },
  ...(["cells", "nuclei", "mitochondria"] as const).map((target): TileGroup => ({
    title: "BiaPy for " + (target === "cells" ? "bacterial cells" : target),
    items: [
      { id: `biapy-multiresunet-${target}`, name: "MultiResUNet" },
      { id: `biapy-resunetpp-${target}`, name: "ResUNet++" },
    ],
  })),
];

const byProfile = new Map<ModelLibraryId, TileGroup>();
for (const group of groups) {
  for (const item of group.items) byProfile.set(item.id, group);
}

export const tileGroup = (id: ModelLibraryId) => byProfile.get(id);
export const tileLead = (id: ModelLibraryId) => tileGroup(id)?.items[0].id ?? id;
