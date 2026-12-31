import type { PreprocessRow, StepParameter } from "../shared/preprocess-inspector-api";
import { UNVERIFIED_DISTANCE_UNIT } from "./puncta-distance-unit";

export const PREPROCESS_LABELS: Record<string, string> = {
  gaussian: "Gaussian blur",
  median: "Median filter",
  subtract_background: "Background subtraction",
  subtract_constant: "Subtract constant",
  opening: "Morphological opening",
  closing: "Morphological closing",
  flatfield: "Flat-field correction",
};

export function stepParameterFor(step: Record<string, unknown>): StepParameter | null {
  const op = String(step.op ?? "");
  if (op === "flatfield") return null;
  if ("sigma" in step || op === "gaussian" || op === "subtract_background") return "sigma";
  if ("radius" in step || op === "median" || op === "opening" || op === "closing") return "radius";
  return "value" in step || op === "subtract_constant" ? "value" : null;
}

export function formatProcessingStep(
  { op, parameter, value, clipNegative }: Pick<PreprocessRow, "op" | "parameter" | "value" | "clipNegative">,
  spatialUnit: string,
): string {
  const clipSuffix = clipNegative ? ", ≥0" : "";
  if (!parameter) return op === "flatfield" ? `references${clipSuffix}` : "";
  const formatted = Number.isFinite(value) ? String(value) : "—";
  if (parameter === "value") return `= ${formatted}${clipSuffix}`;
  const prefix = parameter === "sigma" ? "σ" : "r";
  const unit = spatialUnit === UNVERIFIED_DISTANCE_UNIT ? "" : ` ${spatialUnit}`;
  return `${prefix} ${formatted}${unit}${clipSuffix}`;
}
