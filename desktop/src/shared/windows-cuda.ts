export const WINDOWS_CUDA_ID = "windows-cuda-13";
export const WINDOWS_CUDA_SITE_SHA256 = "edb810e740b7b9a5e9a27634a3be82d446eb1bfdecafd496ac34c557724b4aa2";

export interface WindowsCudaStatus {
  model_id: typeof WINDOWS_CUDA_ID;
  platform_supported: boolean;
  driver_supported: boolean;
  runtime_ready: boolean;
  site_sha256: typeof WINDOWS_CUDA_SITE_SHA256;
}

export function checkedWindowsCudaStatus(value: unknown): WindowsCudaStatus {
  const status = value as Partial<WindowsCudaStatus> | null;
  if (!status || typeof status !== "object" ||
      Object.keys(status).sort().join(",") !== "driver_supported,model_id,platform_supported,runtime_ready,site_sha256" ||
      status.model_id !== WINDOWS_CUDA_ID || status.site_sha256 !== WINDOWS_CUDA_SITE_SHA256 ||
      typeof status.platform_supported !== "boolean" || typeof status.driver_supported !== "boolean" ||
      typeof status.runtime_ready !== "boolean" ||
      (status.runtime_ready && !(status.platform_supported && status.driver_supported))) {
    throw new Error("Invalid Windows CUDA setup status.");
  }
  return status as WindowsCudaStatus;
}
