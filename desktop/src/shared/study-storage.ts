export const storageCategories = {
  originals: "Managed CytAssist originals",
  arrays: "Derived arrays and tiles",
  result_indices: "Result object indices",
  database: "Study database and journals",
  models: "Study model packages",
  remote_cache: "Remote result cache",
  staging: "Temporary job and publication files",
  other: "Other study files",
} as const;

type InputReference = { id: string; label: string; role: string | null };

export interface StudyStorageInventory {
  schema: "loci.study-storage/v1";
  project_id: string;
  study_bytes: number;
  categories: Record<keyof typeof storageCategories, number>;
  scan_incomplete: boolean;
  skipped_entries: number;
  metadata_incomplete: boolean;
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
