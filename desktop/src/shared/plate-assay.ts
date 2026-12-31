/** The view carries assignments only. Results always come from the selected source block. */
export const assayUnits = ["layout units", "M", "mM", "µM", "nM", "pM", "mg/mL", "µg/mL", "ng/mL", "pg/mL", "U/mL"] as const;
export const assayRoles = ["specimen", "blank", "standard", "control"] as const;
export type AssayWell = {
  index: number; name: string; role: typeof assayRoles[number]; level: string | null; omit: boolean;
};
export type Assay = {
  version: 1; signal: number; unit: typeof assayUnits[number]; weighting: "well" | "level";
  background: "none" | "mean"; wells: AssayWell[];
};
export type AssayRow = AssayWell & {
  well: string; state: "value" | "missing" | "overflow"; raw: string;
  source_line: number; source_column: number; time_ms: number | null;
  status: "in range" | "below range" | "above range" | "no fit" | "blank" | "excluded" | "missing" | "overflow";
  response: number | null; predicted: number | null; residual: number | null;
  estimate: number | null; alternative: number | null;
};
type Fit = {
  slope: number; intercept: number; low: number; high: number;
  low_response: number; high_response: number; rmse: number;
};
type Summary = {
  problem: string | null; fit: Fit | null; alternate: Fit | null; blanks: number;
  blank_mean: number | null; blank_sd: number | null; standards: number; levels: number;
};
export type AssayResult = Summary & Pick<Assay, "signal" | "unit" | "background" | "weighting"> & {
  rows: AssayRow[]; all?: Summary;
  specimens: {
    name: string; wells: string[]; kept: number; in_range: number;
    mean_response: number | null; sd_response: number | null; mean: number | null; sample_sd: number | null;
  }[];
};

export function sameAssignment(a: AssayWell, b: AssayWell) {
  return a.index === b.index && a.role === b.role && a.name === b.name && a.level === b.level && a.omit === b.omit;
}

export function sameAssay(a?: Assay, b?: Assay) {
  return a === b || !!a && !!b && a.version === b.version && a.signal === b.signal && a.unit === b.unit &&
    a.background === b.background && a.weighting === b.weighting && a.wells.length === b.wells.length &&
    a.wells.every((w, i) => sameAssignment(w, b.wells[i]));
}

export function checkAssay(a: Assay, signal: number, count: number) {
  if (!a || Object.keys(a).sort().join(",") !== "background,signal,unit,version,weighting,wells" ||
      a.version !== 1 || a.signal !== signal || !assayUnits.includes(a.unit) ||
      !["none", "mean"].includes(a.background) || !["well", "level"].includes(a.weighting) ||
      !Array.isArray(a.wells) || !a.wells.length || a.wells.length > count)
    throw new Error("Check the endpoint layout and signal.");
  const levels = new Map<number, string>();
  let last = -1;
  for (const w of a.wells) {
    if (!w || Object.keys(w).sort().join(",") !== "index,level,name,omit,role" || !assayRoles.includes(w.role) ||
        !Number.isInteger(w.index) || w.index <= last || w.index >= count || typeof w.omit !== "boolean")
      throw new Error("Use each recorded well once and choose a valid role.");
    last = w.index;
    if (typeof w.name !== "string" || !/^[A-Za-z0-9][A-Za-z0-9 _.()-]{0,27}$/.test(w.name) || w.name.trim() !== w.name)
      throw new Error("Use a 1–28 character code starting with a letter or number. Spaces, _ . ( ) and - are allowed.");
    if (w.role === "standard" || w.role === "control") {
      const x = Number(w.level);
      if (typeof w.level !== "string" || w.level.length > 24 || x < 1e-18 || x > 1e18 ||
          !/^(?:[0-9]+(?:\.[0-9]+)?|\.[0-9]+)(?:[Ee][+-]?[0-9]{1,2})?$/.test(w.level))
        throw new Error("Enter a positive standard or control level from 1e-18 to 1e18.");
      const [mantissa, exponent] = w.level.toLowerCase().split("e");
      const digits = mantissa.replace(".", "").replace(/^0+/, "");
      const power = Number(exponent ?? 0) - (mantissa.split(".")[1]?.length ?? 0) + digits.length;
      const key = digits.replace(/0+$/, "") + "e" + power;
      if (levels.has(x) && levels.get(x) !== key) throw new Error("Two levels are too close to distinguish.");
      levels.set(x, key);
    } else if (w.level !== null) throw new Error("Only standards and controls take a level.");
  }
}
