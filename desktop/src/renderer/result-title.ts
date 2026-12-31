import type { ResearchResult } from "../shared/research-contracts";

const labels: Record<string, string> = {
  "external-labels": "Imported labels", "corrected-labels": "Corrected segmentation", "remeasured-labels": "Remeasured channels", "large-corrected-labels": "Corrected segmentation",
  "large-segmentation": "Threshold segmentation",
  "large-components": "Threshold segmentation",
  "adaptive-segmentation": "Adaptive watershed segmentation", "cellpose-segmentation": "Cellpose segmentation",
  "model-segmentation": "Model segmentation", "cell-segmentation": "Cell segmentation",
  "instanseg-nuclei-2d": "InstanSeg nuclei", "instanseg-cells-2d": "InstanSeg whole cells",
  "microsam-box-2d": "µSAM prompted mask",
  "livecell-cells-2d": "LIVECell phase-contrast cells",
  "embryo-boundary-probability-3d": "Mouse embryo boundary volume",
  "care-planaria-restoration-3d": "CARE 3D restoration",
  "plantseg-cells-3d": "PlantSeg 3D plant cells",
  "stardist-nuclei-2d": "StarDist 2D nuclei", "tapenade-nuclei-3d": "Tapenade StarDist3D nuclei",
  processed: "Image processing", "annotated-result": "Annotated result", puncta: "Puncta detection",
  "declared-stain-analysis": "Declared stain analysis", "tissue-region-mask": "Tissue region mask",
  "puncta-quantification": "Puncta detection", "nucleus-cell-association": "Nucleus-cell association",
  "field-assay": "Fluorescence field assay", "perinuclear-enrichment": "Perinuclear enrichment",
  tracking: "Object tracking", "temporal-tracking": "Object tracking",
  registration: "Image registration", "registered-derived": "Registered image", "resampled-derived": "Resampled image", colocalisation: "Colocalisation measurement",
  segmentation: "Segmentation", "annotation-agreement": "Annotation agreement",
  "annotation-reference": "Frozen annotation reference", "controlled-method": "Controlled reusable method",
};

export function resultTitle(result: ResearchResult): string {
  if (result.tracking_summary?.edited) return "Edited tracks";
  if (result.kind === "segmentation" && result.trained_model_name) return result.trained_model_name;
  return result.method_label ??
    (Object.hasOwn(labels, result.kind) ? labels[result.kind] : "Analysis result");
}

/** Show the supplied mask name in selectors that bind multiple results from the same image. */
export function maskChoiceTitle(result: ResearchResult): string {
  const name = result.label_import?.file_name;
  return name ? `${name} (${resultTitle(result)})` : resultTitle(result);
}
