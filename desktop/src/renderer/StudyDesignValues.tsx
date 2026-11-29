import type { StudyDesign } from "../shared/intensity-contracts";

const labels = {
  field: "Field", tissue_section: "Tissue section",
  biological_unit_id: "Biological unit ID", biological_unit_type: "Biological unit type",
  treatment: "Treatment", dose: "Dose", dose_unit: "Dose unit",
  time: "Experimental time", time_unit: "Time unit", technical_replicate_id: "Technical replicate ID",
} satisfies Record<Exclude<keyof StudyDesign, "schema">, string>;

export function isStudyDesign(value: unknown): value is StudyDesign {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return record.schema === "loci.study-design/v1" && Object.keys(record).length === Object.keys(labels).length + 1
    && Object.keys(labels).every(key => {
      const field = record[key];
      if (field === null) return true;
      return key === "dose" || key === "time" ? typeof field === "number" && Number.isFinite(field) : typeof field === "string";
    });
}

export function StudyDesignValues({ value }: { value?: StudyDesign | null }) {
  if (value === undefined) return null;
  if (value === null) return <p>No design declarations</p>;
  return <dl className="sample-sheet-values">{(Object.keys(labels) as Array<keyof typeof labels>).map(key =>
    <div key={key}><dt>{labels[key]}</dt><dd>{value[key] ?? "Unassigned"}</dd></div>
  )}</dl>;
}
