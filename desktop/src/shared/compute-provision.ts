/** Path-free projections of the desktop-owned setup record. */
export type ProvisionOperation = "worker_offer" | "worker_download" | "worker_clear" | "plan_downloaded" |
  "inspect_host" | "plan_setup" | "apply_setup" | "setup_status" | "cancel_setup" | "setup_grant" | "setup_pause" | "setup_resume" | "setup_revoke" | "copy_setup_command";
export type ComputeHost = {
  guided_download?: boolean;
  alias: string; arch: string; python: string; glibc: string; python_sha256: string;
  schedulers: ("pbspro" | "slurm")[]; has_venv: boolean; has_apptainer: boolean;
  workspaces: { id: "home" | "scratch"; available_bytes: number }[];
};
export type ProvisionPlan = {
  id: string; alias: string; plan_sha256: string; bundle_sha256: string; workspace: "home" | "scratch";
  host_key_sha256: string; expected_revision: number; python_sha256: string;
  scheduler: "pbs" | "pbspro" | "slurm" | "direct"; queue: string | null; account: string | null;
  resources: { cpus: number; memory_mb: number; wall_minutes: number; gpus: 0 | 1 };
  training?: "cpu" | "cu126";
  download_glibc?: "2.28" | "2.34";
  python: string; arch: string; engine_version: string; wheel_count: number;
  total_bytes: number; transfer_bytes: number; required_bytes: number; available_bytes: number;
  uploaded_bytes: number; state: "planned" | "uploading" | "queued" | "running" | "unknown" | "verified" | "failed" | "cancelled";
  expires_at: string; job_id: string | null; message: string;
  verified_at: string | null; runtime_sha256: string | null; installed_bytes: number | null;
  reused: boolean; profile_revision: number | null;
};
export type SetupGrant = {
  id: string; plan_sha256: string; grant_id: string;
  state: "active" | "paused" | "expired" | "revoked";
  expires_at: string; applied: boolean;
};
