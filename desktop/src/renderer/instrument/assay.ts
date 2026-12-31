import { address, type InstrumentPage, type PlateValue } from "../../shared/instrument";
import { checkAssay, sameAssignment, type AssayResult, type AssayWell } from "../../shared/plate-assay";

export function validAssay(page: InstrumentPage, grid: PlateValue[][]) {
  const a = page.view.assay, result = page.plate?.assay;
  if (!a) return result === undefined;
  const plate = page.plate!;
  if (!result || result.signal !== a.signal || result.unit !== a.unit || result.weighting !== a.weighting ||
      result.background !== a.background || plate.times.length || !page.readings ||
      !["spark-endpoint/1", "kaleido-endpoint/1"].includes(page.reader)) return false;
  checkAssay(a, page.view.signal ?? 1, grid[0].length);
  const kept = a.wells.filter(w => !w.omit), standards = kept.filter(w => w.role === "standard");
  const blanks = kept.filter(w => w.role === "blank");
  const levels = standards.map(w => Number(w.level));
  const numeric = (x: number | null) => x === null || Number.isFinite(x);
  const validFit = (fit: AssayResult["fit"]) => fit === null ? !!result.problem :
    !result.problem && Number.isFinite(fit.slope) && fit.slope > 0 && Number.isFinite(fit.intercept) &&
    Number.isFinite(fit.rmse) && fit.rmse >= 0 && fit.low === Math.min(...levels) && fit.high === Math.max(...levels) &&
    Number.isFinite(fit.low_response) && Number.isFinite(fit.high_response) && fit.high_response > fit.low_response;
  const validEstimate = (x: number | null) => x === null ||
    (!!result.fit && Number.isFinite(x) && x >= result.fit.low && x <= result.fit.high);
  if (result.standards !== standards.length || result.levels !== new Set(levels).size || result.blanks !== blanks.length ||
      !numeric(result.blank_mean) || !numeric(result.blank_sd) || !validFit(result.fit) || !validFit(result.alternate) ||
      (!!result.all !== (kept.length < a.wells.length)) ||
      (result.fit && (result.levels < 3 || standards.some(w => !Number.isFinite(grid[0][w.index])) ||
        (a.background === "mean" && (result.blank_mean === null || !blanks.length))))) return false;
  const names = new Set(a.wells.filter(w => w.role === "specimen").map(w => w.name));
  if (result.specimens.length !== names.size || !result.specimens.every(s => {
    const members = a.wells.filter(w => w.role === "specimen" && w.name === s.name);
    return names.delete(s.name) && s.wells.join() === members.map(w => address(w.index, plate.columns)).join() &&
      s.kept === members.filter(w => !w.omit).length && s.in_range === result.rows.filter(w =>
        w.role === "specimen" && w.name === s.name && w.status === "in range").length &&
      numeric(s.mean_response) && numeric(s.sd_response) && numeric(s.sample_sd) && validEstimate(s.mean) &&
      (s.mean !== null) === (s.kept > 0 && s.kept === s.in_range) && (s.sample_sd !== null) === (s.mean !== null && s.kept > 1);
  })) return false;
  return result.rows.length === a.wells.length && result.rows.every((r, i) => {
    const source = page.readings![r.index]?.endpoint;
    const reading = grid[0][r.index];
    const eligible = !r.omit && r.state === "value" && r.role !== "blank" && !!result.fit;
    const status = r.omit ? "excluded" : r.state !== "value" ? r.state : r.role === "blank" ? "blank" : "no fit";
    return sameAssignment(r, a.wells[i]) && r.well === address(r.index, plate.columns) && source &&
      source.row === r.source_line && source.column === r.source_column && source.raw === r.raw && source.state === r.state &&
      (source.time_ms ?? null) === r.time_ms && reading === (r.state === "overflow" ? "overflow" : source.value) &&
      numeric(r.response) && numeric(r.predicted) && numeric(r.residual) && validEstimate(r.estimate) &&
      validEstimate(r.alternative) && (r.status === "in range") === (r.estimate !== null) &&
      (eligible ? ["in range", "below range", "above range"].includes(r.status) :
        r.status === status && r.alternative === null && r.predicted === null && r.residual === null) &&
      (r.response !== null) === (r.state === "value" && (a.background === "none" || result.blank_mean !== null)) &&
      (r.residual !== null) === (r.predicted !== null) &&
      (!eligible || r.role !== "standard" || r.residual !== null);
  });
}

function indexOf(label: string, columns: number, count: number) {
  if (!/^[a-p][1-9][0-9]?$/i.test(label)) return -1;
  const col = Number(label.slice(1)), i = (label.toUpperCase().charCodeAt(0) - 65) * columns + col - 1;
  return col <= columns && i < count ? i : -1;
}

export function block(start: number, end: number, columns: number) {
  const [r0, r1] = [start, end].map(i => Math.floor(i / columns)).sort((a,b) => a-b);
  const [c0, c1] = [start % columns, end % columns].sort((a,b) => a-b);
  const wells: number[] = [];
  for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) wells.push(r * columns + c);
  return wells;
}

export function pastedAssignments(text: string, columns: number, count: number): AssayWell[] {
  const lines = text.replace(/\r\n?/g, "\n").replace(/\n+$/, "").split("\n");
  if (text.length > 65536 || lines.length > count + 1) throw new Error("Paste one line per recorded well.");
  const fields = lines.map(line => line.split(line.includes("\t") ? "\t" : ","));
  if (fields[0].join(",") === "well,role,name,level,omit") fields.shift();
  if (!fields.length) throw new Error("Paste at least one assignment.");
  return fields.map(([well,role,name,level,omit,...extra], i) => {
    const index = indexOf(well, columns, count);
    if (index < 0 || extra.length || !name || !["0", "1"].includes(omit))
      throw new Error("Check assignment " + (i + 1) + ". Enter well, role, code, level and 0 or 1.");
    return { index, role: role as AssayWell["role"], name, level: level || null, omit: omit === "1" };
  }).sort((a, b) => a.index - b.index);
}
