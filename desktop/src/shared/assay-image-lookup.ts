import type { RunKey } from "./instrument";
import type { AssayRow } from "./plate-assay";

/** One local navigation request. The data window receives no image inventory or source grants. */
export type AssayImageLookup = RunKey & {
  id: string;
  projectId: string;
  view_sha256: string;
  signal: number;
  rows: number;
  columns: number;
  warnings: string[];
  well: string;
  specimen: string;
  status: AssayRow["status"];
  state: AssayRow["state"];
};
