import type { ResearchSource } from "../shared/research-contracts";

type Scale = { y: number; x: number; unit: string };
type Channel = { name: string; source_index: number };
export const modelOverrideUnits = ["pixel", "nm", "um", "mm", "m"] as const;

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : {};
}

function tensor(value: unknown) {
  const { id, axes, shape, channels } = record(value);
  const validChannels = Array.isArray(channels) && channels.length > 0 &&
    channels.every((item): item is Channel => {
      const { name, source_index: slot } = record(item);
      return typeof name === "string" && !!name.trim() && typeof slot === "number" &&
        Number.isInteger(slot) && slot >= 0 && slot <= 255;
    }) && new Set(channels.map(channel => channel.source_index)).size === channels.length;
  const validShape = validChannels && axes === "BCYX" && Array.isArray(shape) &&
    shape.length === 4 && shape[0] === 1 && shape[1] === channels.length &&
    shape.every(n => Number.isSafeInteger(n) && n > 0);
  return {
    channels: validChannels ? channels : [],
    description: validShape && typeof id === "string" ? `${id} · ${shape.join(" × ")} BCYX` : null,
  };
}

function readScale(y: unknown, x: unknown, unit: unknown): Scale | null {
  return typeof y === "number" && Number.isFinite(y) && y > 0 &&
    typeof x === "number" && Number.isFinite(x) && x > 0 &&
    typeof unit === "string" && unit.trim() ? { y, x, unit } : null;
}

/** Project the worker's public record. The worker still verifies every package and source. */
export function modelBindings(model: Record<string, unknown> | undefined) {
  const pkg = record(model?.package);
  const input = tensor(pkg.input);
  const output = tensor(pkg.output);
  const { scale_yx: yx, scale_unit } = record(pkg.input);
  const scale = Array.isArray(yx) && yx.length === 2 ? readScale(yx[0], yx[1], scale_unit) : null;
  // Input slots seed an editable mapping. Probability indices address the output array directly.
  const mapping = input.channels.map(({ name, source_index }, index) => ({
    model_input_index: index, model_channel: name, source_channel: source_index,
  }));
  const outputs = output.channels.filter(c => c.source_index < output.channels.length)
    .sort((a, b) => a.source_index - b.source_index);
  const qualified = record(model?.reference_qualification).compatible;
  const incomplete = !mapping.length || (pkg.output !== undefined && !outputs.length) ||
    (pkg.schema_version !== undefined && (!input.description || !output.description || !scale || qualified !== true));
  const issue = qualified === false ? "This package failed its reference check. Re-import a compatible package."
    : incomplete ? "This package has incomplete model information. Re-import the package to check its bindings."
    : null;
  return { input, output, mapping, outputs, scale, qualified, issue };
}

/** Never infer a medical affine or borrow spacing from another pyramid level. */
export function sourceModelScale(source: ResearchSource, level: number): Scale | null {
  if (source.source_kind === "medical" || source.source_kind === "whole_slide") return null;
  const { levels, physical_calibration } = source.metadata;
  const calibration = levels ? levels.find(item => item.index === level)?.calibration
    : level === 0 ? physical_calibration : undefined;
  // The native worker uses unit pixel spacing only for an explicitly uncalibrated level.
  if (calibration === null && source.source_kind === "native") return { y: 1, x: 1, unit: "pixel" };
  const { axes, spacing, unit } = calibration ?? {};
  if (!unit || (axes !== "YX" && axes !== "ZYX") || spacing?.length !== axes.length) return null;
  if (source.source_kind === "ome_zarr" && unit !== "um") return null;
  const normalized = ["µm", "μm", "micrometer", "micrometers"].includes(unit) ? "um" : unit;
  return readScale(spacing.at(-2), spacing.at(-1), normalized);
}

export function scaleText({ y, x, unit }: Scale) {
  return `${y} × ${x} ${unit}`;
}

export function modelScaleIssue(expected: Scale | null, actual: Scale | null, declaration?: string) {
  if (expected && !modelOverrideUnits.some(unit => unit === expected.unit) &&
    (declaration !== undefined || (actual && actual.unit !== expected.unit))) {
    return "This model’s scale unit cannot be used for an override. Choose a package with a matching unit.";
  }
  if (expected && actual && (expected.x !== actual.x || expected.y !== actual.y || expected.unit !== actual.unit)) {
    return declaration === undefined
      ? "The source scale differs. Choose a matching image or declare a justified override."
      : "Match the model’s Y and X values and unit exactly.";
  }
  if (declaration !== undefined && (!declaration.trim() || declaration.length > 2048)) {
    return "Explain why this scale applies to the image in 1–2,048 characters.";
  }
  return null;
}
