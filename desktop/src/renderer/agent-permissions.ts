import type { ResearchAgentPermissionMode } from "../shared/research-contracts";

export const PERMISSION_LABELS: Record<ResearchAgentPermissionMode, string> = {
  inspect_only: "Read-only",
  ask_approval: "Ask for approval",
  full_access: "Full access within grant",
};

/** Use known local reasons only. A study copy cannot speak for the original grant. */
export function endedAccessLabel(reason: string | null): string {
  if (reason === "Access expired") return "Expired";
  if (reason === "Saved instrument view changed") return "View changed";
  if (reason === "Access stays with the original study. Create a new grant for this copy.") return "Original study only";
  return "Revoked";
}
