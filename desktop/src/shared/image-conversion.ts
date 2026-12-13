export type ImageFormat = "ome-tiff" | "ome-zarr";
export type ImageConversionBinding = { source_id: string; source_sha256: string; format: ImageFormat };
export type ImageConversionRequest = ImageConversionBinding & { compression?: "fast" | "compact" };
export type ImageConversionPlan = ImageConversionBinding & {
  shape: number[]; dtype: string; raw_bytes: number; required_free_bytes: number;
  block_yx: number[]; blocks: number; planes: number; bigtiff: boolean;
};
export type ImageConversionReceipt = {
  format: ImageFormat; artifact: string; axes: "TCZYX"; shape: number[]; dtype: string;
  bytes: number; pixel_sha256: string; output_sha256: string;
};

const HASH = /^[0-9a-f]{64}$/;
export function checkedImageConversion(value: unknown, plan = false): ImageConversionRequest {
  const r = value as Partial<ImageConversionRequest> | null;
  const preset = !plan && (r?.compression === "fast" || r?.compression === "compact");
  const keys = (preset ? "compression," : "") + "format,source_id,source_sha256";
  if (!r || Object.keys(r).sort().join(",") !== keys ||
    typeof r.source_id !== "string" || !/^[0-9a-f]{32}$/.test(r.source_id) ||
    typeof r.source_sha256 !== "string" || !HASH.test(r.source_sha256) ||
    (r.format !== "ome-tiff" && r.format !== "ome-zarr"))
    throw new Error("Choose a supported output and the current study image.");
  return { source_id: r.source_id, source_sha256: r.source_sha256, format: r.format,
    ...(preset && { compression: r.compression }) };
}

export function checkedImageConversionPlan(value: unknown, input: ImageConversionBinding): ImageConversionPlan {
  const r = value as Partial<ImageConversionPlan> | null;
  const bad = () => new Error("Could not verify the conversion plan for this series.");
  if (!r || r.source_id !== input.source_id || r.source_sha256 !== input.source_sha256 || r.format !== input.format ||
    !Array.isArray(r.shape) || r.shape.length !== 5 || !r.shape.every(n => Number.isSafeInteger(n) && n > 0) ||
    typeof r.dtype !== "string" || !/^(u?int(8|16|32|64)|float(16|32|64))$/.test(r.dtype) ||
    !Array.isArray(r.block_yx) || r.block_yx.length !== 2) throw bad();
  const tiff = r.format === "ome-tiff";
  const [t, c, z, y, x] = r.shape;
  const planes = t * c * z;
  const blocks = planes * Math.ceil(y / 256) * Math.ceil(x / 256);
  const block_yx = [y, x].map(n => Math.min(256, tiff ? 16 * Math.ceil(n / 16) : n));
  const bytes = Number(r.dtype.match(/\d+$/)![0]) / 8;
  const raw_bytes = planes * y * x * bytes;
  const blockBytes = block_yx[0] * block_yx[1] * bytes + 512;
  // The worker budgets each Zarr chunk as a separate file and rechecks the selected drive.
  const allocated = tiff ? blockBytes : Math.ceil(blockBytes / 4096) * 4096;
  const required_free_bytes = blocks * allocated + planes * 512 + 1024**2;
  const bigtiff = tiff && required_free_bytes >= 2**32 - 32 * 1024**2;
  if (!Number.isSafeInteger(required_free_bytes) || raw_bytes !== r.raw_bytes || planes !== r.planes ||
    blocks !== r.blocks || required_free_bytes !== r.required_free_bytes || r.bigtiff !== bigtiff ||
    r.block_yx[0] !== block_yx[0] || r.block_yx[1] !== block_yx[1]) throw bad();
  return { source_id: input.source_id, source_sha256: input.source_sha256, format: input.format,
    shape: [...r.shape], dtype: r.dtype, raw_bytes, required_free_bytes, block_yx, blocks, planes, bigtiff };
}

export function checkedImageConversionReceipt(value: unknown, format: ImageFormat): ImageConversionReceipt {
  const r = value as Partial<ImageConversionReceipt> | null;
  const artifact = format === "ome-tiff" ? "image.ome.tif" : "image.ome.zarr";
  if (!r || r.format !== format || r.artifact !== artifact || r.axes !== "TCZYX" ||
    !Array.isArray(r.shape) || r.shape.length !== 5 || !r.shape.every(n => Number.isSafeInteger(n) && n > 0) ||
    typeof r.dtype !== "string" || !/^(u?int(8|16|32|64)|float(16|32|64))$/.test(r.dtype) ||
    typeof r.bytes !== "number" || !Number.isSafeInteger(r.bytes) || r.bytes <= 0 ||
    typeof r.pixel_sha256 !== "string" || !HASH.test(r.pixel_sha256) ||
    typeof r.output_sha256 !== "string" || !HASH.test(r.output_sha256))
    throw new Error("The converted image could not be verified.");
  return { format, artifact, axes: r.axes, shape: r.shape, dtype: r.dtype, bytes: r.bytes,
    pixel_sha256: r.pixel_sha256, output_sha256: r.output_sha256 };
}
