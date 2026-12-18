import type { ResearchSource } from "./research-contracts";

const macArchive = {
  platform: "macos-arm64",
  name: "brainchop-1.1.3-macos-arm64.tar.gz",
  bytes: 2_812_019,
  sha256: "8eaa48ae5db22215dd26fd5a75ede993a5b5f678ee7fa48b07cbf48f3a79a69d",
  executableSha256: "e089402bc1559235d74df886ee62762ee0a41254fe00fcfbe92c7dc0bf9a163a",
} as const;
const windowsArchive = {
  platform: "windows-x86_64",
  name: "brainchop-1.1.3-windows-x86_64.zip",
  bytes: 12_351_657,
  sha256: "34204c4a781068ab35c7ad4045817cf3f90e4c6aa4284131350ab793cdcab131",
  executableSha256: "07ffde595db377135cce94003b492d40a8aeabd45295cd227d688d9e503b728d",
} as const;

// Presentation can use the preload's platform. The main process always passes its own.
export function mindGrabArchive(platform?: string) {
  return platform === "win32" ? windowsArchive : macArchive;
}

export function mindGrabDownload(platform: string) {
  const archive = mindGrabArchive(platform);
  return {
    id: archive.name,
    sizeBytes: archive.bytes,
    sha256: archive.sha256,
    url: "https://github.com/neuroneural/brainchop-core/releases/download/v1.1.3/" + archive.name,
    redirectOrigins: ["https://release-assets.githubusercontent.com", "https://objects.githubusercontent.com"],
  } as const;
}

export interface MindGrabSelection {
  project_id: string;
  source_id: string;
  source_sha256: string;
  confirmed_structural_head_mri: true;
}

export interface MindGrabReceipt {
  source_id: string;
  source_sha256: string;
  mask_sha256: string;
  stripped_sha256: string;
  voxel_count: number;
  brain_voxels: number;
  volume_mm3: number;
  shape_zyx: [number, number, number];
  model: "MindGrab";
  version: "1.1.3";
}

const hash = /^[a-f0-9]{64}$/;
const id = /^[a-f0-9]{32}$/;
const maxBytes = 256 * 1024 ** 2;
const maxVoxels = 32 * 1024 ** 2;

export function isMindGrabSelection(value: unknown): value is MindGrabSelection {
  if (!value || typeof value !== "object") return false;
  const r = value as Partial<MindGrabSelection>;
  return Object.keys(r).sort().join(",") === "confirmed_structural_head_mri,project_id,source_id,source_sha256" &&
    r.confirmed_structural_head_mri === true &&
    typeof r.project_id === "string" && id.test(r.project_id) &&
    typeof r.source_id === "string" && id.test(r.source_id) &&
    typeof r.source_sha256 === "string" && hash.test(r.source_sha256);
}

function mindGrabGrid(source?: ResearchSource) {
  const shape = source?.metadata.shape;
  const geometry = source?.metadata.geometry;
  const affine = geometry?.affine;
  if (geometry?.axes !== "ZYX" || geometry.frame !== "LPS" || geometry.unit !== "mm" ||
      !shape || shape.length !== 3 || !shape.every(n => Number.isSafeInteger(n) && n > 1) ||
      !Array.isArray(affine) || affine.length !== 4 ||
      !affine.every(row => Array.isArray(row) && row.length === 4 && row.every(Number.isFinite)) ||
      !affine[3].every((v, i) => v === (i === 3 ? 1 : 0))) return null;
  const [a, b, c] = affine;
  const voxelMm3 = Math.abs(a[0] * (b[1] * c[2] - b[2] * c[1]) -
    a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0]));
  if (!Number.isFinite(voxelMm3) || voxelMm3 <= 0) return null;
  // The affine maps XYZ indices to LPS millimetres. Width includes the outer half of each edge voxel.
  const [z, y, x] = shape;
  const widths = [a, b, c].map(row => Math.abs(row[0]) * x + Math.abs(row[1]) * y + Math.abs(row[2]) * z);
  return { shape, voxelMm3, widths };
}

export function mindGrabUnavailable(source?: ResearchSource): string | null {
  const grid = mindGrabGrid(source);
  if (source?.locator_state === "relink-required") return "Relink the source file to extract its brain mask.";
  if (source?.source_kind !== "medical" || source.metadata.format !== "nifti" || !grid)
    return "Open a scalar 3D NIfTI head MRI with calibrated geometry.";
  if (grid.shape.reduce((n, m) => n * m, 1) > maxVoxels || (source.size_bytes ?? 0) > maxBytes ||
      (source.metadata.estimated_decoded_bytes ?? 0) > maxBytes)
    return "This volume exceeds the 32 Mi voxel or 256 MiB input limit.";
  if (grid.widths.some(width => width > 256.001))
    return "The field of view exceeds the model’s 256 mm cube along a physical axis.";
  return null;
}

export function checkedMindGrabReceipt(value: unknown, source: ResearchSource): MindGrabReceipt {
  const receipt = value as Partial<MindGrabReceipt> | null;
  const grid = mindGrabGrid(source);
  const shape = grid?.shape;
  if (!receipt || typeof receipt !== "object" ||
      Object.keys(receipt).sort().join(",") !== "brain_voxels,mask_sha256,model,shape_zyx,source_id,source_sha256,stripped_sha256,version,volume_mm3,voxel_count" ||
      receipt.model !== "MindGrab" || receipt.version !== "1.1.3" ||
      receipt.source_id !== source.id || receipt.source_sha256 !== source.sha256 ||
      typeof receipt.mask_sha256 !== "string" || !hash.test(receipt.mask_sha256) ||
      typeof receipt.stripped_sha256 !== "string" || !hash.test(receipt.stripped_sha256) ||
      !shape || shape.length !== 3 || !Array.isArray(receipt.shape_zyx) || receipt.shape_zyx.length !== 3 ||
      !shape.every((n, i) => n === receipt.shape_zyx![i]) ||
      receipt.voxel_count !== shape.reduce((n, m) => n * m, 1) ||
      typeof receipt.brain_voxels !== "number" || !Number.isSafeInteger(receipt.brain_voxels) ||
      receipt.brain_voxels < 0 || receipt.brain_voxels > receipt.voxel_count ||
      typeof receipt.volume_mm3 !== "number" || !Number.isFinite(receipt.volume_mm3) || receipt.volume_mm3 < 0)
    throw new Error("The brain extraction receipt does not match the selected volume.");
  const expectedMm3 = receipt.brain_voxels * grid.voxelMm3;
  // The worker derives the voxel volume from the decoded native affine. Allow floating-point roundoff.
  if (!Number.isFinite(expectedMm3) || (receipt.brain_voxels === 0 ? receipt.volume_mm3 !== 0 :
      receipt.volume_mm3 === 0 || Math.abs(receipt.volume_mm3 - expectedMm3) > expectedMm3 * 1e-6))
    throw new Error("The brain extraction receipt volume disagrees with the registered calibration.");
  return receipt as MindGrabReceipt;
}
