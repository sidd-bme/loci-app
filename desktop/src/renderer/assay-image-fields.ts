import type { AssayImageLookup } from "../shared/assay-image-lookup";
import type { ResearchSample, ResearchSnapshot, ResearchSource } from "../shared/research-contracts";
import { plateLocation } from "./StudyPlateMap";
import { resolveStudySource } from "./study-sample-navigation";

type Field = Pick<ResearchSource, "id" | "sha256" | "name"> & {
  sample: ResearchSample;
  closed: boolean;
  relink: boolean;
};
type Plate = { fields: Field[]; outside: boolean };
export type AssayImageField = Field & { conflict: string };
export const staleFields = "The study images or sample records changed. Find images again from the assay.";

/** Plate labels are scoped to the declared study. Inspect the entire well before enabling any one field. */
export function imageFields(snapshot: ResearchSnapshot, lookup: AssayImageLookup) {
  if (snapshot.project.project_id !== lookup.projectId) throw new Error(staleFields);
  const samples = new Map<string, ResearchSample>();
  for (const sample of snapshot.samples) {
    if (samples.has(sample.id)) throw new Error(staleFields);
    samples.set(sample.id, sample);
  }
  const plates = new Map<string, Plate>();
  const ids = new Set<string>();
  let unmapped = 0;
  function add(source: ResearchSource, closed: boolean) {
    if (ids.has(source.id)) throw new Error(staleFields);
    ids.add(source.id);
    const sample = samples.get(source.id);
    const location = plateLocation(sample?.data);
    if (!sample || !location?.well) { unmapped++; return; }
    const { key, well } = location;
    const plate = plates.get(key) ?? { fields: [], outside: false };
    plates.set(key, plate);
    if (well.row > lookup.rows || well.column > lookup.columns) plate.outside = true;
    if (well.address !== lookup.well) return;
    if (!/^[0-9a-f]{32}$/.test(source.id) || !/^[0-9a-f]{64}$/.test(source.sha256) ||
        !Number.isSafeInteger(sample.revision) || sample.revision < 1) throw new Error(staleFields);
    const { study, plate: label, well: declared, sample: code, condition, biological_replicate } = sample.data;
    plate.fields.push({ id: source.id, sha256: source.sha256, name: source.name,
      sample: { id: sample.id, revision: sample.revision,
        data: { study, plate: label, well: declared, sample: code, condition, biological_replicate } },
      closed, relink: source.locator_state === "relink-required" });
  }
  for (const source of snapshot.sources) add(source, false);
  for (const source of snapshot.workspace?.closed_sources ?? []) add(source, true);

  const fields: AssayImageField[] = [];
  for (const { fields: group, outside } of plates.values()) {
    const conflict = outside ? "A well on this plate falls outside the assay grid."
      : group.some(f => f.sample.data.sample !== lookup.specimen) ? "Sample and specimen codes disagree at this well."
      : new Set(group.map(f => f.sample.data.condition)).size > 1 ||
        new Set(group.map(f => f.sample.data.biological_replicate).filter(Boolean)).size > 1
        ? "Fields at this well disagree on condition or biological replicate." : "";
    for (const field of group) fields.push({ ...field, conflict });
  }
  return { fields, unmapped };
}

/** Recheck all choices, including siblings and conflicts, on both sides of the asynchronous handoff. */
export function resolveImageField(snapshot: ResearchSnapshot | null, lookup: AssayImageLookup,
  expected: AssayImageField[], field: AssayImageField) {
  if (!snapshot || !expected.includes(field) || field.closed || field.relink || field.conflict ||
      JSON.stringify(imageFields(snapshot, lookup).fields) !== JSON.stringify(expected))
    throw new Error(staleFields);
  return resolveStudySource(snapshot, field);
}
