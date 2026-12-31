import { stableMean } from "./stable-mean";

export function formatStatValue(v: number): string {
  if (!Number.isFinite(v)) return "–";
  if (v === 0) return "0";
  if (Number.isInteger(v)) return v.toString();
  const abs = Math.abs(v);
  if (abs < 0.01 || abs >= 1e21) return v.toExponential(2);
  return v.toFixed(2);
}

export interface ResultStats {
  metric: string | null;
  min: string | null;
  max: string | null;
  mean: string | null;
  unit: string;
  hasMixedUnits: boolean;
  hasMixedKinds: boolean;
  validCount: number;
  totalCount: number;
  incompatibleReason: string | null;
  excludedCount: number;
  exclusionReason: string | null;
}

export function computeResultStats(rows: Array<Record<string, unknown>>): ResultStats | null {
  const totalCount = rows.length;
  if (!totalCount) return null;

  const fieldSet = new Set<string>();
  const kindSet = new Set<string>();
  const unitSet = new Set<string>();

  for (let i = 0; i < totalCount; i++) {
    const row = rows[i];
    let rowField: "measure" | "area" | "volume" | null = null;
    if ("measure" in row) {
      rowField = "measure";
    } else if ("area" in row) {
      rowField = "area";
    } else if ("volume" in row) {
      rowField = "volume";
    }
    if (rowField !== null) {
      fieldSet.add(rowField);
    }

    let rowKind: string | null = null;
    if (typeof row.measure_kind === "string" && row.measure_kind.trim().length > 0) {
      const rawKind = row.measure_kind.trim();
      const lower = rawKind.toLowerCase();
      if (lower === "area") rowKind = "Area";
      else if (lower === "volume") rowKind = "Volume";
      else rowKind = rawKind;
    } else if (rowField === "area") {
      rowKind = "Area";
    } else if (rowField === "volume") {
      rowKind = "Volume";
    }
    if (rowKind !== null) {
      kindSet.add(rowKind);
    }

    if (typeof row.measure_unit === "string" && row.measure_unit.trim().length > 0) {
      const normalizedUnit = row.measure_unit
        .trim()
        .replace(/^pixel(\^2|²|2)$/i, "px²")
        .replace(/^pixel(\^3|³|3)$/i, "px³");
      unitSet.add(normalizedUnit);
    }
  }

  if (fieldSet.size === 0) {
    return {
      metric: null,
      min: null,
      max: null,
      mean: null,
      unit: "",
      hasMixedUnits: false,
      hasMixedKinds: false,
      validCount: 0,
      totalCount,
      incompatibleReason: "No summary metric available (measure, area or volume).",
      excludedCount: totalCount,
      exclusionReason: "missing measurement field",
    };
  }

  let incompatibleReason: string | null = null;
  let hasMixedUnits = false;
  let hasMixedKinds = false;

  if (fieldSet.size > 1) {
    incompatibleReason = `Cannot pool measurements: incompatible metric fields (${Array.from(fieldSet).sort().join(", ")}).`;
    hasMixedKinds = true;
  } else if (kindSet.size > 1) {
    incompatibleReason = `Cannot pool measurements: mixed measurement kinds (${Array.from(kindSet).sort().join(", ")}).`;
    hasMixedKinds = true;
  } else if (unitSet.size > 1) {
    incompatibleReason = `Cannot pool measurements: mixed units (${Array.from(unitSet).sort().join(", ")}).`;
    hasMixedUnits = true;
  }

  const primaryField = Array.from(fieldSet)[0];
  let metricLabel: string = primaryField;
  if (kindSet.size === 1) {
    metricLabel = Array.from(kindSet)[0];
  } else if (kindSet.size > 1) {
    metricLabel = "mixed";
  }

  let finalUnit = "";
  if (hasMixedUnits) {
    finalUnit = "mixed";
  } else if (unitSet.size === 1) {
    finalUnit = Array.from(unitSet)[0];
  } else {
    finalUnit = "unspecified";
  }

  const values: number[] = [];
  let measurementRows = 0;
  let declaredUnits = 0;
  let declaredKinds = 0;

  for (const row of rows) {
    // Count each row's own metric, even when the result cannot be pooled.
    const field = "measure" in row ? "measure" : "area" in row ? "area" : "volume" in row ? "volume" : null;
    if (field === null) continue;
    measurementRows++;
    const value = row[field];
    if (typeof value === "number" && Number.isFinite(value)) values.push(value);
    if (typeof row.measure_unit === "string" && row.measure_unit.trim()) declaredUnits++;
    if ((typeof row.measure_kind === "string" && row.measure_kind.trim()) || field === "area" || field === "volume") declaredKinds++;
  }

  if (!incompatibleReason) {
    if (declaredUnits > 0 && declaredUnits < measurementRows) {
      incompatibleReason = "Cannot pool measurements: some records declare units while others are unspecified.";
      hasMixedUnits = true;
      finalUnit = "mixed";
    } else if (declaredKinds > 0 && declaredKinds < measurementRows) {
      incompatibleReason = "Cannot pool measurements: some records declare a measurement kind while others are unspecified.";
      hasMixedKinds = true;
    }
  }

  const validCount = values.length;
  const excludedCount = totalCount - validCount;
  const exclusionReason = excludedCount > 0 ? "non-finite or missing values" : null;

  if (incompatibleReason) {
    return {
      metric: metricLabel,
      min: null,
      max: null,
      mean: null,
      unit: finalUnit,
      hasMixedUnits,
      hasMixedKinds,
      validCount,
      totalCount,
      incompatibleReason,
      excludedCount,
      exclusionReason,
    };
  }

  if (validCount === 0) {
    return {
      metric: metricLabel,
      min: null,
      max: null,
      mean: null,
      unit: finalUnit,
      hasMixedUnits: false,
      hasMixedKinds: false,
      validCount: 0,
      totalCount,
      incompatibleReason: `All ${totalCount} records excluded: no usable finite numeric values.`,
      excludedCount: totalCount,
      exclusionReason: "non-finite or missing values",
    };
  }

  let min = Infinity;
  let max = -Infinity;
  for (const value of values) {
    min = Math.min(min, value);
    max = Math.max(max, value);
  }
  const mean = stableMean(values);

  let formattedMean: string | null = null;
  let meanIncompatibleReason: string | null = null;
  if (mean !== null) {
    formattedMean = formatStatValue(mean);
  } else {
    meanIncompatibleReason = "Mean calculation exceeded finite numerical bounds.";
  }

  return {
    metric: metricLabel,
    min: formatStatValue(min),
    max: formatStatValue(max),
    mean: formattedMean,
    unit: finalUnit,
    hasMixedUnits: false,
    hasMixedKinds: false,
    validCount,
    totalCount,
    incompatibleReason: meanIncompatibleReason,
    excludedCount,
    exclusionReason,
  };
}
