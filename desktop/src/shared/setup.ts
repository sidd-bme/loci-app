import type { CellposeProfileId } from "./contracts";
export const workspaceTools = ["cell-analysis", "pathology-large-2d", "scientific-volumes", "remote-compute", "spatial"] as const;
export type ToolGroup = typeof workspaceTools[number];
export type WorkProfile = "cells" | "histology" | "neuroscience" | "facility" | "spatial";
export type SetupChoice = {
  schema: "loci.setup/v1";
  mode: "guided" | "custom" | "skip";
  profiles: WorkProfile[];
  tools: ToolGroup[];
  execution: "local" | "remote" | "both";
};
export type LocalModel = {
  package_sha256: string;
  model_sha256: string | null;
  id: string | null;
  version: string | null;
  source_format: string | null;
  status: "compatible" | "awaiting-validation" | "needs-attention";
  description: string;
  creator: string;
  rights: string;
  license: string;
  thumbnail_data_url: string | null;
};
export type ModelNotes = Pick<LocalModel, "description" | "creator" | "rights"> & { chooseThumbnail: boolean };
export type ActiveInventory = {
  schema: "loci.capability-inventory/v1";
  variant: "core" | "full" | "incomplete";
  engine_version: string;
  capabilities: { id: string; name: string; installed: boolean; execution: string }[];
};
export type RuntimeInfo = {
  version: number | null;
  installed: boolean;
  enabled: boolean;
  running: boolean;
  bundled: boolean;
  downloadBytes: number | null;
  installedBytes: number | null;
  requiredBytes: number | null;
  availableBytes: number | null;
  cached: boolean;
  online: boolean;
  licenses: string[];
  issue: string | null;
  pinned: boolean;
  retained?: number;
};
export type SetupPreferences = {
  entry: "installer" | "first" | "existing" | "configured";
  saved: SetupChoice | null;
};
export type SetupSnapshot = SetupPreferences & {
  runtime: RuntimeInfo;
  inventory: ActiveInventory | null;
  device: string;
  modelBytes: Record<CellposeProfileId, number>;
};
export type SetupProgress = { phase: "reading" | "downloading" | "installing" | "checking"; received: number; total: number };
export type RuntimeAction = "download" | "offline" | "repair" | "enable" | "disable" | "pin" | "unpin" | "remove" | "clear-cache";
export type StorageKey = import("./model-library").ModelLibrarySelectionId |
  "compute" | "library" | "stardist" | "plantseg" | "spotiflow" | "cuda";
export type ModelStorage = {
  freeBytes: number;
  items: { id: StorageKey; bytes: number }[];
  incomplete: boolean;
};
export interface SetupApi {
  preferences(): Promise<SetupPreferences>;
  storage?(): Promise<ModelStorage>;
  downloads?(): Promise<{ sha256: string; received: number; total: number }[]>;
  read(): Promise<SetupSnapshot>;
  save(choice: SetupChoice): Promise<SetupChoice>;
  runtime(action: RuntimeAction): Promise<RuntimeInfo | null>;
  cancel(): Promise<void>;
  onProgress(callback: (progress: SetupProgress) => void): () => void;
  models(): Promise<LocalModel[]>;
  importModel(notes: ModelNotes): Promise<LocalModel | null>;
  checkModel(digest: string): Promise<LocalModel>;
  useModel(digest: string): Promise<void>;
}
declare global { interface Window { lociSetup?: SetupApi } }
