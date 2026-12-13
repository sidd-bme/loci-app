export const storageCategories = {
  originals: "Managed CytAssist originals",
  arrays: "Derived arrays and tiles",
  result_indices: "Result object indices",
  database: "Study database and journals",
  models: "Study model packages",
  training: "Cell model training",
  remote_cache: "Remote result cache",
  staging: "Temporary job and publication files",
  other: "Other study files",
} as const;

export const trainingSubcategories = {
  weights: "Retained model weights",
  checkpoints: "Checkpoints",
  other: "Working and other files",
} as const;

export type TrainingStorageBreakdown = Record<keyof typeof trainingSubcategories, number>;
type BaseStorageCategory = Exclude<keyof typeof storageCategories, "training">;

type InputReference = { id: string; label: string; role: string | null };
type FileTotal = { files: number; bytes: number };

export interface ResultFileComparison {
  status: "compared";
  declared: FileTotal;
  shared_files: number;
  matched: FileTotal;
  missing: FileTotal;
  size_mismatch: { files: number; declared_bytes: number; observed_bytes: number };
  outside_results: FileTotal;
}

export interface StudyStorageInventory {
  schema: "loci.study-storage/v1";
  project_id: string;
  study_bytes: number;
  categories: Record<BaseStorageCategory, number> & { training?: number };
  training_breakdown?: TrainingStorageBreakdown;
  scan_incomplete: boolean;
  skipped_entries: number;
  metadata_incomplete: boolean;
  artifact_reconciliation: ResultFileComparison | {
    status: "unavailable";
    reason: "scan_incomplete" | "metadata_limit" | "invalid_metadata" | "conflicting_sizes";
  };
  linked_inputs: {
    registrations: number;
    known_bytes: number;
    unknown_sizes: number;
    largest: Array<InputReference & { bytes: number }>;
  };
  largest_results: Array<{
    id: string; source_id: string; source_label: string; bytes: number; files: number;
  }>;
  largest_managed_originals: Array<{ bytes: number; sections: InputReference[]; references: number }>;
  job_records: number;
}

function count(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

function validTotal(total: FileTotal, allowEmptyFiles = false): boolean {
  return count(total?.files) && count(total?.bytes)
    && (total.files === 0 ? total.bytes === 0 : allowEmptyFiles || total.bytes >= total.files);
}

// Never turn a missing, partial or inconsistent worker response into an all-clear.
export function comparedResultFiles(inventory: StudyStorageInventory): ResultFileComparison | null {
  const report = inventory.artifact_reconciliation;
  if (inventory.schema !== "loci.study-storage/v1" || inventory.scan_incomplete !== false
      || inventory.metadata_incomplete !== false || inventory.skipped_entries !== 0
      || report?.status !== "compared") return null;
  const { declared, matched, missing, size_mismatch: different, outside_results: outside } = report;
  const { arrays, result_indices: indexes } = inventory.categories;
  if (!validTotal(declared) || !validTotal(matched) || !validTotal(missing)
      || !validTotal(outside, true) || !count(report.shared_files) || report.shared_files > declared.files
      || !validTotal({ files: different?.files, bytes: different?.declared_bytes })
      || !validTotal({ files: different.files, bytes: different.observed_bytes }, true)
      || (different.files === 1 && different.declared_bytes === different.observed_bytes)
      || !count(arrays) || !count(indexes) || !count(arrays + indexes)
      || matched.files + missing.files + different.files !== declared.files
      || matched.bytes + missing.bytes + different.declared_bytes !== declared.bytes
      || matched.bytes + different.observed_bytes + outside.bytes !== arrays + indexes) return null;
  return report;
}

export function trainingBreakdown(inventory: StudyStorageInventory): TrainingStorageBreakdown | null {
  if (inventory.schema !== "loci.study-storage/v1") return null;
  const total = inventory.categories?.training;
  const breakdown = inventory.training_breakdown;
  if (total === undefined || !count(total) || !breakdown || typeof breakdown !== "object") return null;
  const { weights, checkpoints, other } = breakdown;
  if (!count(weights) || !count(checkpoints) || !count(other)
      || !count(weights + checkpoints) || weights + checkpoints + other !== total) return null;
  return { weights, checkpoints, other };
}
