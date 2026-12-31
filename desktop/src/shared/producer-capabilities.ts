import type { ResearchResult } from "./research-contracts";

/**
 * Shared producer capability constants mirrored from
 * `engine/src/loci_engine/producer_capabilities.py`.
 * Keeps UI eligibility aligned with engine contracts across classical,
 * adaptive, Cellpose (local/adopted/remote), trained, Model Zoo, external
 * label imports, corrections, and remeasurements.
 */
export const INSTANCE_LABEL_KINDS = new Set<string>([
  "segmentation",
  "cell-segmentation",
  "adaptive-segmentation",
  "cellpose-segmentation",
  "model-segmentation",
  "external-labels",
  "corrected-labels",
  "remeasured-labels",
  "volume-correction",
  "controlled-method",
  "stardist-nuclei-2d",
  "instanseg-nuclei-2d",
  "instanseg-cells-2d",
  "microsam-box-2d",
  "livecell-cells-2d",
  "tapenade-nuclei-3d",
  "plantseg-cells-3d",
]);

export const REGION_LABEL_KINDS = new Set<string>(["tissue-model-regions"]);

export const COMPARE_MASK_PARENT_KINDS = new Set<string>([
  ...INSTANCE_LABEL_KINDS,
  ...REGION_LABEL_KINDS,
  "annotation-reference",
]);

export const SPOT_COUNT_LABEL_KINDS = new Set<string>([...INSTANCE_LABEL_KINDS]);

export function canRemeasureScalarLabels(result: ResearchResult | null | undefined): boolean {
  if (!result || result.schema !== "loci.research-result/v1") return false;
  if (!INSTANCE_LABEL_KINDS.has(result.kind)) return false;
  if (result.kind === "controlled-method") return false;
  if (result.arrays?.labels?.dtype !== "uint32") return false;
  const axes = result.geometry?.axes;
  if (axes !== "YX" && axes !== "ZYX") return false;
  if (result.tissue_model || result.spatial || result.perinuclear || result.morphometrics) return false;
  return Boolean(result.selection);
}
