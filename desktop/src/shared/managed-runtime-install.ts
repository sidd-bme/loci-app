export interface ManagedRuntimeInstallPlan {
  download_bytes: number;
  required_free_bytes: number;
  available_bytes: number;
  platform_supported: boolean;
}

export interface ManagedRuntimeInstallProgress {
  state: "pending" | "running" | "succeeded" | "cancelled" | "failed";
  phase: "pending" | "download" | "unpack" | "install" | "verify" | "ready";
  completed_bytes: number;
  total_bytes: number;
}
