import { volumeLevelZeroGeometry, worldAtVolumeIndex } from "../shared/volume-coordinate-mapping";
import { decodeVolumeBytes, volumeByteDigest } from "./volume-bytes";
import type { RawVolumePayload } from "./RawVolumeViewport";
import { indexToWorld, planePoint, worldToIndex, type MprGrid, type MprPlane, type Vec3 } from "./mpr-reslice";

export type VolumeLabelBinding = { result_id: string; revision_hash: string; label_sha256: string };
export type VolumeLabelPayload = {
  schema: "loci.volume-labels/v1" | "loci.volume-label-region/v1";
  region?: VolumeLabelRegion; source_id: string; source_sha256: string; t: number;
  result: VolumeLabelBinding; dimensions_xyz: Vec3; source_offset_xyz: Vec3;
  origin_xyz: Vec3; spacing_xyz: Vec3; direction_3x3: number[]; affine_4x4: number[][];
  unit: RawVolumePayload["unit"]; frame: RawVolumePayload["frame"];
  scalar_type: "uint32"; interpolation: "nearest"; sampling: "exact-native-grid";
  data_base64: string; data_sha256: string; byte_length: number;
};
export type VolumeLabelRegion = {
  level: 0; source_extent_xyzxyz: number[]; artifact_sha256: string; result_offset_xyz: number[];
  result_dimensions_xyz?: Vec3;
};
export type VerifiedVolumeLabels = { payload: VolumeLabelPayload; values: Uint32Array };
export type VolumeLabelStyle = { visible: boolean; opacity: number; selected_only: boolean };
export function mprCanvasSignature(payload: RawVolumePayload, plane: MprPlane, crosshair: Vec3, transfers: unknown,
  labels: VerifiedVolumeLabels | null | undefined, style: VolumeLabelStyle | undefined, selected: number | null) {
  return JSON.stringify([payload.data_sha256, plane.id, crosshair, transfers, labels?.payload.data_sha256 ?? null, style ?? null, selected]);
}
const finite = (v: unknown, size: number): v is number[] => Array.isArray(v) && v.length === size && v.every(Number.isFinite);
const hash = (v: unknown) => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
// Coordinate helpers only read these geometry fields.
export const labelGeometry = (payload: VolumeLabelPayload) => payload as unknown as RawVolumePayload;

/** Recover the whole retained result geometry for region inspection; never use a detail crop. */
export function wholeResultLabelPayload(payload: VolumeLabelPayload, source: RawVolumePayload): VolumeLabelPayload | null {
  if (!payload.region) return payload;
  const dims = payload.region.result_dimensions_xyz;
  if (!finite(dims, 3) || dims.some((n, i) => !Number.isSafeInteger(n) || n < (i === 2 ? 2 : 1))) return null;
  const offset = payload.source_offset_xyz.map((n, i) => n - payload.region!.result_offset_xyz[i]) as Vec3;
  if (offset.some((n, i) => !Number.isSafeInteger(n) || n < 0 || n + dims[i] > source.source_dimensions_xyz[i] ||
      payload.region!.result_offset_xyz[i] + payload.dimensions_xyz[i] > dims[i])) return null;
  const levelZero = volumeLevelZeroGeometry(source);
  const spacing = levelZero.spacing;
  const origin = worldAtVolumeIndex(levelZero.origin, spacing, source.direction_3x3, offset);
  const affine = [0, 1, 2].map(r => [
    source.direction_3x3[r] * spacing[0],
    source.direction_3x3[3 + r] * spacing[1],
    source.direction_3x3[6 + r] * spacing[2],
    origin[r],
  ]).concat([[0, 0, 0, 1]]);
  return {
    ...payload,
    dimensions_xyz: [...dims] as Vec3,
    source_offset_xyz: offset,
    origin_xyz: origin,
    spacing_xyz: [...spacing] as Vec3,
    direction_3x3: [...source.direction_3x3],
    affine_4x4: affine,
  };
}

export async function verifyVolumeLabels(payload: VolumeLabelPayload, source: RawVolumePayload, expected: { result_id: string; revision_hash: string; region?: VolumeLabelRegion }): Promise<VerifiedVolumeLabels> {
  const region = expected.region;
  if (region && (!payload.region || !hash(region.artifact_sha256) || payload.region.artifact_sha256 !== region.artifact_sha256 ||
      payload.region.level !== 0 || !finite(region.source_extent_xyzxyz, 6) || !finite(region.result_offset_xyz, 3) ||
      !finite(payload.region.source_extent_xyzxyz, 6) || !finite(payload.region.result_offset_xyz, 3) ||
      !finite(payload.source_offset_xyz, 3) || !finite(payload.dimensions_xyz, 3) ||
      region.source_extent_xyzxyz.some((n, i) => payload.region!.source_extent_xyzxyz[i] !== n ||
        n !== payload.source_offset_xyz[i >> 1] + (i % 2 ? payload.dimensions_xyz[i >> 1] - 1 : 0)) ||
      region.result_offset_xyz.some((n, i) => !Number.isSafeInteger(n) || n < 0 || payload.region!.result_offset_xyz[i] !== n) ||
      ((region.result_dimensions_xyz !== undefined || payload.region.result_dimensions_xyz !== undefined) && (
        !finite(payload.region.result_dimensions_xyz, 3) ||
        (region.result_dimensions_xyz !== undefined && (!finite(region.result_dimensions_xyz, 3) ||
          region.result_dimensions_xyz.some((n, i) => payload.region!.result_dimensions_xyz![i] !== n))) ||
        payload.region.result_dimensions_xyz.some((n, i) => !Number.isSafeInteger(n) || n < (i === 2 ? 2 : 1) ||
          payload.region!.result_offset_xyz[i] + payload.dimensions_xyz[i] > n ||
          payload.source_offset_xyz[i] - payload.region!.result_offset_xyz[i] < 0 ||
          payload.source_offset_xyz[i] - payload.region!.result_offset_xyz[i] + n > source.source_dimensions_xyz[i]))))) {
    throw new Error("Label region differs from the requested native result extent.");
  }
  if (payload.schema !== (region ? "loci.volume-label-region/v1" : "loci.volume-labels/v1") || Boolean(payload.region) !== Boolean(region) || payload.scalar_type !== "uint32" || payload.sampling !== "exact-native-grid" ||
      payload.interpolation !== "nearest" || payload.source_id !== source.source_id || payload.source_sha256 !== source.source_sha256 || payload.t !== source.t ||
      payload.result?.result_id !== expected.result_id || payload.result?.revision_hash !== expected.revision_hash || !hash(payload.result?.label_sha256) ||
      !hash(payload.data_sha256) || !finite(payload.dimensions_xyz, 3) || payload.dimensions_xyz.some(n => !Number.isSafeInteger(n) || n < 1) || (!region && payload.dimensions_xyz[2] < 2) ||
      !finite(payload.source_offset_xyz, 3) || payload.source_offset_xyz.some((n, i) => !Number.isSafeInteger(n) || n < 0 || n + payload.dimensions_xyz[i] > source.source_dimensions_xyz[i]) ||
      !finite(payload.origin_xyz, 3) || !finite(payload.spacing_xyz, 3) || payload.spacing_xyz.some(n => n <= 0) || !finite(payload.direction_3x3, 9) ||
      payload.unit !== source.unit || payload.frame !== source.frame) throw new Error("The label grid does not match the exact source, time, geometry and result.");
  const bytes = payload.dimensions_xyz.reduce((a, b) => a * b, 4);
  if (bytes !== payload.byte_length || bytes > 32 * 1024 ** 2 || payload.data_base64.length !== 4 * Math.ceil(bytes / 3)) throw new Error("The label grid exceeds its exact bounded byte size.");
  const levelZero = volumeLevelZeroGeometry(source);
  const spacing = levelZero.spacing;
  const origin = worldAtVolumeIndex(levelZero.origin, spacing, source.direction_3x3, payload.source_offset_xyz);
  // For a native crop, express coordinate tolerance in voxel units even for
  // tiny spacings or large world-coordinate translations.
  const coordinateTolerance = Math.min(...spacing) * 1e-6;
  if (payload.direction_3x3.some((n, i) => Math.abs(n - source.direction_3x3[i]) > 1e-7) ||
      payload.spacing_xyz.some((n, i) => Math.abs(n - spacing[i]) > 1e-6 * (region ? spacing[i] : Math.max(1, n))) ||
      payload.origin_xyz.some((n, i) => Math.abs(n - origin[i]) > (region ? coordinateTolerance : 1e-6 * Math.max(1, Math.abs(n))))) throw new Error("The label calibration is inconsistent with the raw volume.");
  if (!Array.isArray(payload.affine_4x4) || payload.affine_4x4.length !== 4 || payload.affine_4x4.some(row => !finite(row, 4)) ||
      payload.affine_4x4.some((row, r) => row.some((n, c) => Math.abs(n - (r === 3 ? (c === 3 ? 1 : 0) : c === 3 ? payload.origin_xyz[r] : payload.direction_3x3[c * 3 + r] * payload.spacing_xyz[c])) > (region && r < 3 ? coordinateTolerance : 1e-7))))
    throw new Error("The label affine disagrees with its calibrated grid.");
  const data = decodeVolumeBytes(payload.data_base64, bytes);
  if (await volumeByteDigest(data) !== payload.data_sha256) throw new Error("Label bytes failed their SHA-256 check.");
  // For regions the worker hashes the full retained NPY and numerical label sequence.
  // The renderer verifies the requested extent, retained artifact binding and crop bytes.
  if (region) return { payload, values: new Uint32Array(data.buffer) };
  // Validate the canonical numerical label hash, independently of file bytes.
  const prefix = new TextEncoder().encode(`loci-label-array-v1\0${JSON.stringify({ dtype: "<u4", shape: [...payload.dimensions_xyz].reverse() })}\0`);
  // canonical_json uses sorted compact keys, which are dtype then shape.
  const canonical = new Uint8Array(prefix.length + data.length); canonical.set(prefix); canonical.set(data, prefix.length);
  if (await volumeByteDigest(canonical) !== payload.result.label_sha256) throw new Error("The numerical label identity is inconsistent.");
  return { payload, values: new Uint32Array(data.buffer) };
}

export function labelAtWorld(labels: VerifiedVolumeLabels, world: Vec3): number {
  return nearestLabel(labels, worldToIndex(labelGeometry(labels.payload), world));
}

function nearestLabel(labels: VerifiedVolumeLabels, index: Vec3): number {
  const x = Math.round(index[0]), y = Math.round(index[1]), z = Math.round(index[2]);
  const [nx, ny, nz] = labels.payload.dimensions_xyz;
  if (x >= 0 && x < nx && y >= 0 && y < ny && z >= 0 && z < nz) return labels.values[(z * ny + y) * nx + x];
  return 0;
}

export function labelColor(id: number, selected: boolean): Vec3 {
  return selected ? [255, 238, 132] : [id * 67 % 223 + 32, id * 97 % 223 + 32, id * 137 % 223 + 32];
}

export function compositeLabelPlane(pixels: Uint8ClampedArray, labels: VerifiedVolumeLabels, plane: MprPlane, grid: MprGrid, style: VolumeLabelStyle, selected: number | null): void {
  if (!style.visible || style.opacity <= 0) return;
  const { width, height } = grid;
  const geometry = labelGeometry(labels.payload);
  const world: Vec3 = [0, 0, 0], index: Vec3 = [0, 0, 0];
  // Reuse coordinates while evaluating each world point in the same order as
  // picking. Affine stepping can choose another label at a half-voxel boundary.
  for (let y = 0; y < height; y++) {
    const v = height > 1 ? y / (height - 1) : 0.5;
    for (let x = 0; x < width; x++) {
      const u = width > 1 ? x / (width - 1) : 0.5;
      planePoint(plane, grid, u, v, world);
      worldToIndex(geometry, world, index);
      const id = nearestLabel(labels, index);
      if (!id || style.selected_only && id !== selected) continue;
      const rgb = labelColor(id, id === selected), alpha = id === selected ? Math.max(0.65, style.opacity) : style.opacity;
      const offset = (y * width + x) * 4;
      for (let c = 0; c < 3; c++) pixels[offset + c] = Math.round(pixels[offset + c] * (1 - alpha) + rgb[c] * alpha);
    }
  }
}

/** A nearest-sampled categorical boundary surface. All selection/measurement uses native labels. */
export function labelBoundaryMesh(labels: VerifiedVolumeLabels, selected: number | null, selectedOnly: boolean, maxEdge = 96) {
  const payload = labels.payload;
  const values = labels.values;
  const dims = payload.dimensions_xyz;
  const dimX = dims[0];
  const dimY = dims[1];
  const dimZ = dims[2];
  const sliceStride = dimY * dimX;
  const maxX = dimX - 1;
  const maxY = dimY - 1;
  const maxZ = dimZ - 1;
  const step = Math.max(1, Math.ceil(Math.max(dimX, dimY, dimZ) / maxEdge));
  const halfStep = step / 2;
  const countX = Math.ceil(dimX / step);
  const countY = Math.ceil(dimY / step);
  const countZ = Math.ceil(dimZ / step);

  const ox = payload.origin_xyz[0];
  const oy = payload.origin_xyz[1];
  const oz = payload.origin_xyz[2];
  const sx = payload.spacing_xyz[0];
  const sy = payload.spacing_xyz[1];
  const sz = payload.spacing_xyz[2];
  const d = payload.direction_3x3;
  const m00 = d[0] * sx; const m01 = d[3] * sy; const m02 = d[6] * sz;
  const m10 = d[1] * sx; const m11 = d[4] * sy; const m12 = d[7] * sz;
  const m20 = d[2] * sx; const m21 = d[5] * sy; const m22 = d[8] * sz;

  const sampled = new Uint32Array(countX * countY * countZ);
  const countXY = countX * countY;
  for (let z = 0; z < countZ; z++) {
    const zBase = (z * step < maxZ ? z * step : maxZ) * sliceStride;
    const zDst = z * countXY;
    for (let y = 0; y < countY; y++) {
      const yBase = zBase + (y * step < maxY ? y * step : maxY) * dimX;
      const yDst = zDst + y * countX;
      for (let x = 0; x < countX; x++) {
        sampled[yDst + x] = values[yBase + (x * step < maxX ? x * step : maxX)];
      }
    }
  }

  const points: number[] = [];
  const polys: number[] = [];
  const colors: number[] = [];
  let pointOffset = 0;
  let quadCount = 0;

  const emitQuad = (
    id: number,
    px: number, py: number, pz: number,
    axis: number, sign: number,
  ) => {
    if (quadCount >= 180000) {
      throw new Error("The 3D label surface is too dense. Select an object and enable Selected only; exact slice labels remain available.");
    }
    const u = (axis + 1) % 3;
    const v = (axis + 2) % 3;
    for (let corner = 0; corner < 4; corner++) {
      const du = corner === 0 || corner === 3 ? -halfStep : halfStep;
      const dv = corner < 2 ? -halfStep : halfStep;
      let cx = px;
      let cy = py;
      let cz = pz;
      if (axis === 0) cx += sign * halfStep;
      else if (axis === 1) cy += sign * halfStep;
      else cz += sign * halfStep;
      if (u === 0) cx += du;
      else if (u === 1) cy += du;
      else cz += du;
      if (v === 0) cx += dv;
      else if (v === 1) cy += dv;
      else cz += dv;
      cx = Math.max(-0.5, Math.min(dimX - 0.5, cx));
      cy = Math.max(-0.5, Math.min(dimY - 0.5, cy));
      cz = Math.max(-0.5, Math.min(dimZ - 0.5, cz));
      points.push(
        ox + m00 * cx + m01 * cy + m02 * cz,
        oy + m10 * cx + m11 * cy + m12 * cz,
        oz + m20 * cx + m21 * cy + m22 * cz,
      );
    }
    polys.push(4, pointOffset, pointOffset + 1, pointOffset + 2, pointOffset + 3);
    pointOffset += 4;
    quadCount += 1;
    if (id === selected) {
      colors.push(255, 238, 132);
    } else {
      colors.push((id * 67) % 223 + 32, (id * 97) % 223 + 32, (id * 137) % 223 + 32);
    }
  };

  for (let z = 0; z < countZ; z++) {
    const zSrc = z * countXY;
    const pz = z * step < maxZ ? z * step : maxZ;
    for (let y = 0; y < countY; y++) {
      const rowIdx = zSrc + y * countX;
      const py = y * step < maxY ? y * step : maxY;
      for (let x = 0; x < countX; x++) {
        const idx = rowIdx + x;
        const id = sampled[idx];
        if (!id || (selectedOnly && id !== selected)) continue;
        const px = x * step < maxX ? x * step : maxX;

        const xm = x > 0 ? sampled[idx - 1] : 0;
        if (xm !== id && (selectedOnly || !(xm > 0 && xm < id))) emitQuad(id, px, py, pz, 0, -1);
        const xp = x + 1 < countX ? sampled[idx + 1] : 0;
        if (xp !== id && (selectedOnly || !(xp > 0 && xp < id))) emitQuad(id, px, py, pz, 0, 1);

        const ym = y > 0 ? sampled[idx - countX] : 0;
        if (ym !== id && (selectedOnly || !(ym > 0 && ym < id))) emitQuad(id, px, py, pz, 1, -1);
        const yp = y + 1 < countY ? sampled[idx + countX] : 0;
        if (yp !== id && (selectedOnly || !(yp > 0 && yp < id))) emitQuad(id, px, py, pz, 1, 1);

        const zm = z > 0 ? sampled[idx - countXY] : 0;
        if (zm !== id && (selectedOnly || !(zm > 0 && zm < id))) emitQuad(id, px, py, pz, 2, -1);
        const zp = z + 1 < countZ ? sampled[idx + countXY] : 0;
        if (zp !== id && (selectedOnly || !(zp > 0 && zp < id))) emitQuad(id, px, py, pz, 2, 1);
      }
    }
  }
  return { points: new Float32Array(points), polys: new Uint32Array(polys), colors: new Uint8Array(colors), stride: step };
}

/** Exact native-voxel ray traversal, independent of the sampled display surface. */
export function pickLabelRay(labels: VerifiedVolumeLabels, startWorld: Vec3, endWorld: Vec3, selectedOnly: number | null = null, accept?: (world: Vec3) => boolean): number {
  const geometry = labelGeometry(labels.payload), dims = labels.payload.dimensions_xyz;
  const start = worldToIndex(geometry, startWorld), end = worldToIndex(geometry, endWorld);
  const delta = end.map((n, i) => n - start[i]);
  if (![...start, ...delta].every(Number.isFinite) || delta.every(n => Math.abs(n) < 1e-12)) return 0;
  let lo = 0, hi = 1;
  for (let i = 0; i < 3; i++) {
    if (Math.abs(delta[i]) < 1e-12) { if (start[i] < -0.5 || start[i] > dims[i] - 0.5) return 0; continue; }
    const a = (-0.5 - start[i]) / delta[i], b = (dims[i] - 0.5 - start[i]) / delta[i]; lo = Math.max(lo, Math.min(a, b)); hi = Math.min(hi, Math.max(a, b));
  }
  if (lo > hi) return 0;
  const cell = start.map((n, i) => Math.max(0, Math.min(dims[i] - 1, Math.floor(n + (lo + 1e-10) * delta[i] + 0.5))));
  const step = delta.map(Math.sign);
  const next = cell.map((n, i) => delta[i] === 0 ? Infinity : (n + step[i] * 0.5 - start[i]) / delta[i]);
  const interval = delta.map(n => n === 0 ? Infinity : Math.abs(1 / n));
  for (let count = 0; count < dims.reduce((a, b) => a + b, 3); count++) {
    const id = labels.values[(cell[2] * dims[1] + cell[1]) * dims[0] + cell[0]];
    if (id && (selectedOnly === null || id === selectedOnly) && (!accept || accept(indexToWorld(geometry, cell as Vec3)))) return id;
    const crossing = Math.min(...next); if (crossing > hi) return 0;
    for (let axis = 0; axis < 3; axis++) if (Math.abs(next[axis] - crossing) <= 1e-12) {
      cell[axis] += step[axis]; if (cell[axis] < 0 || cell[axis] >= dims[axis]) return 0; next[axis] += interval[axis];
    }
  }
  return 0;
}
