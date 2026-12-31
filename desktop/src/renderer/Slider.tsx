import type { ComponentProps, CSSProperties } from "react";

type SliderProps = Omit<ComponentProps<"input">, "type" | "defaultValue" | "value" | "min" | "max"> & {
  value: number;
  min: number;
  max: number;
};

export function rangeProgress(value: number, minimum: number, maximum: number): string {
  if (!Number.isFinite(value) || !Number.isFinite(minimum) || !Number.isFinite(maximum) ||
      maximum <= minimum || value <= minimum) return "0%";
  if (value >= maximum) return "100%";
  // Subtracting opposite extrema can overflow for raw floating-point intensity.
  const scale = Number.isFinite(maximum - minimum) ? 1 : 2;
  const fraction = (value / scale - minimum / scale) / (maximum / scale - minimum / scale);
  return `${fraction * 100}%`;
}

/** Native range behavior, with the track derived from the same controlled value. */
export function Slider({ value, min, max, style, ...props }: SliderProps) {
  return <input {...props} type="range" min={min} max={max} value={value}
    style={{ ...style, "--range-progress": rangeProgress(value, min, max) } as CSSProperties} />;
}
