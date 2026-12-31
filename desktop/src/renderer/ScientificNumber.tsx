import { createContext, useContext, useId, type ReactNode } from "react";
import "./ScientificNumber.css";

const NumberDisclosureGroup = createContext<string | undefined>(undefined);

// Share a full-width line between exact values within one row. Other rows
// remain open for comparison. Native details keep keyboard and focus behavior.
export function ScientificNumberRow({ children }: { children: ReactNode }) {
  const row = useId();
  return <NumberDisclosureGroup.Provider value={row}>
    <tr className="scientific-number-row">{children}</tr>
  </NumberDisclosureGroup.Provider>;
}

/** Display only. Never use the compact spelling for storage, calculations or export. */
export function scientificNumber(value: number | null): { exact: string; display: string } {
  if (value === null) return { exact: "Not estimable", display: "Not estimable" };
  if (!Number.isFinite(value)) throw new Error("Scientific values must be finite or null.");
  const exact = Object.is(value, -0) ? "-0" : String(value);
  if (Number.isInteger(value)) return { exact, display: exact };
  const compact = String(Number(value.toPrecision(6)));
  return { exact, display: compact.length < exact.length ? compact : exact };
}

export function ScientificNumber({ value, signed = false, unit }: {
  value: number | null; signed?: boolean; unit?: string;
}) {
  const group = useContext(NumberDisclosureGroup);
  const { exact, display } = scientificNumber(value);
  const sign = signed && value !== null && value > 0 ? "+" : "";
  const suffix = unit && value !== null ? "\u00a0" + unit : "";
  const compact = sign + display + suffix;
  return exact === display ? <>{compact}</> : <details className="scientific-number" name={group}>
    <summary aria-label={`Approximately ${compact}; show exact value`}>≈ {compact}</summary>
    <code aria-label="Exact value">{sign + exact + suffix}</code>
  </details>;
}
