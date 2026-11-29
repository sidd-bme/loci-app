export const CYTASSIST_RELINK_ROLES = ["histology", "positions", "scalefactors", "matrix"] as const;

type Role = typeof CYTASSIST_RELINK_ROLES[number];
type Match = "matched" | "changed" | "missing" | "unreadable";

export interface CytAssistRelinkPreview {
  id: string;
  roles: Record<Role, Match>;
  token: string | null;
}

export interface CytAssistRelinkReceipt {
  id: string;
  source_id: string;
}
