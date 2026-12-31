import type { AssayImageLookup } from "../shared/assay-image-lookup";
import { address, type InstrumentPage, type SavedRun } from "../shared/instrument";
import { checkAssay, sameAssay, sameAssignment } from "../shared/plate-assay";

/** The cursor may move across a saved layout. Resolve the row from the pinned assay, never from renderer labels. */
export function assayImageLookup(projectId: string, saved: SavedRun, index: number, page: InstrumentPage): Omit<AssayImageLookup, "id"> {
  const { sha256, revision, view_sha256, count, view } = saved;
  const { plate } = page;
  const signal = view.signal ?? 1;
  const assignment = view.assay?.wells.find(w => w.index === index);
  const row = plate?.assay?.rows.find(r => r.index === index);
  const reading = page.readings?.[index];
  if (!saved.linked || !saved.members.plate || !Number.isSafeInteger(revision) || revision < 1 ||
      !/^[0-9a-f]{64}$/.test(view_sha256) || !view.assay ||
      !plate || plate.times.length || plate.rows * plate.columns !== count ||
      !(plate.rows === 8 && plate.columns === 12 || plate.rows === 16 && plate.columns === 24) ||
      page.sha256 !== sha256 || page.view_sha256 !== view_sha256 || page.view.signal !== view.signal ||
      !sameAssay(page.view.assay, view.assay) || plate.assay?.signal !== signal ||
      assignment?.role !== "specimen" || !row || !sameAssignment(row, assignment) ||
      row.well !== address(index, plate.columns) || reading?.sample !== row.well ||
      reading.endpoint?.state !== row.state || reading.endpoint.raw !== row.raw ||
      reading.endpoint.row !== row.source_line || reading.endpoint.column !== row.source_column) {
    throw new Error("The saved assay or well changed. Reopen the run and choose a specimen well.");
  }
  checkAssay(view.assay, signal, count);
  return { projectId, sha256, revision, view_sha256, signal, warnings: plate.warnings,
    rows: plate.rows, columns: plate.columns, well: row.well, specimen: row.name, status: row.status, state: row.state };
}
