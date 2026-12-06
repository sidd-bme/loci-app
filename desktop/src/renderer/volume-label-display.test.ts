import { describe, expect, it } from "vitest";
import { webcrypto } from "node:crypto";
import type { RawVolumePayload } from "./RawVolumeViewport";
import { compositeLabelPlane, labelAtWorld, labelBoundaryMesh, pickLabelRay, verifyVolumeLabels, wholeResultLabelPayload, type VolumeLabelPayload, type VerifiedVolumeLabels } from "./volume-label-display";
import { dot, indexToWorld, mprPlanes, planeGrid, type Vec3 } from "./mpr-reslice";

const hash = async (bytes: Uint8Array) => Array.from(new Uint8Array(await webcrypto.subtle.digest("SHA-256", Uint8Array.from(bytes).buffer))).map(n => n.toString(16).padStart(2, "0")).join("");
async function fixture() {
  const dimensions: Vec3 = [4, 3, 2], values = new Uint32Array(24);
  values[0] = 7; values[1] = 7; values[23] = 4294967295;
  const bytes = new Uint8Array(values.buffer);
  const prefix = new TextEncoder().encode('loci-label-array-v1\0{"dtype":"<u4","shape":[2,3,4]}\0');
  const canonical = new Uint8Array(prefix.length + bytes.length); canonical.set(prefix); canonical.set(bytes, prefix.length);
  const payload: VolumeLabelPayload = { schema: "loci.volume-labels/v1", source_id: "a".repeat(32), source_sha256: "b".repeat(64), t: 2,
    result: { result_id: "c".repeat(32), revision_hash: "d".repeat(64), label_sha256: await hash(canonical) },
    dimensions_xyz: dimensions, source_offset_xyz: [0, 0, 0], origin_xyz: [12, -3, 8], spacing_xyz: [2, 3, 5],
    direction_3x3: [0, 1, 0, -1, 0, 0, 0, 0, 1], affine_4x4: [[0, -3, 0, 12], [2, 0, 0, -3], [0, 0, 5, 8], [0, 0, 0, 1]],
    unit: "um", frame: "image", scalar_type: "uint32", interpolation: "nearest", sampling: "exact-native-grid", data_base64: Buffer.from(bytes).toString("base64"), data_sha256: await hash(bytes), byte_length: bytes.length };
  const source = {
    ...payload, source_dimensions_xyz: dimensions, dimensions_xyz: dimensions,
    source_extent_xyzxyz: [0, 3, 0, 2, 0, 1],
    sampling: { level_zero_indices_xyz: [[0, 1, 2, 3], [0, 1, 2], [0, 1]] },
  } as unknown as RawVolumePayload;
  return { payload, source, labels: { payload, values } satisfies VerifiedVolumeLabels };
}

describe("exact label geometry and categorical display", () => {
  it("verifies both data and canonical numerical hashes, retaining sparse uint32 IDs", async () => {
    const { payload, source } = await fixture();
    const checked = await verifyVolumeLabels(payload, source, payload.result);
    expect(checked.values[23]).toBe(4294967295);
    expect(labelAtWorld(checked, [6, 3, 13])).toBe(4294967295);
    expect(labelAtWorld(checked, [100, 100, 100])).toBe(0);
  });
  it("binds labels in the full native frame of a translated NGFF level", async () => {
    const { payload, source } = await fixture();
    payload.direction_3x3 = source.direction_3x3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];
    payload.affine_4x4 = [[2, 0, 0, 12], [0, 3, 0, -3], [0, 0, 5, 8], [0, 0, 0, 1]];
    source.origin_xyz = [13, -3, 8];
    source.spacing_xyz = [4, 3, 5];
    source.dimensions_xyz = [2, 3, 2];
    source.source_extent_xyzxyz = [0, 1, 0, 2, 0, 1];
    source.sampling.level_zero_indices_xyz[0] = [1, 3];
    source.sampling.level_zero_index_transform = { scale_xyz: [2, 1, 1], translation_xyz: [0.5, 0, 0] };
    const checked = await verifyVolumeLabels(payload, source, payload.result);
    expect(labelAtWorld(checked, [18, 3, 13])).toBe(4294967295);
  });
  it("refuses changed source, time, revision, geometry, bytes and numerical identity", async () => {
    const { payload, source } = await fixture();
    for (const patch of [ { source_id: "e".repeat(32) }, { t: 1 }, { source_sha256: "e".repeat(64) },
      { result: { ...payload.result, revision_hash: "e".repeat(64) } }, { spacing_xyz: [1, 3, 5] }, { origin_xyz: [12, -3, 9] },
      { data_sha256: "e".repeat(64) }, { result: { ...payload.result, label_sha256: "e".repeat(64) } }, { byte_length: 1 } ]) {
      await expect(verifyVolumeLabels({ ...payload, ...patch } as VolumeLabelPayload, source, payload.result)).rejects.toThrow();
    }
  });
  it("rejects a shifted crop, stale artifact, rescaled axes, or crop served for a whole-grid request", async () => {
    const { payload, source } = await fixture();
    const region = { level: 0 as const, source_extent_xyzxyz: [0, 3, 0, 2, 0, 1],
      artifact_sha256: "f".repeat(64), result_offset_xyz: [0, 0, 0] };
    const crop = { ...payload, schema: "loci.volume-label-region/v1" as const, region };
    const wanted = { ...payload.result, region };
    await expect(verifyVolumeLabels(crop, source, payload.result)).rejects.toThrow();
    for (const changed of [
      { ...crop, region: { ...region, artifact_sha256: "9".repeat(64) } },
      { ...crop, region: { ...region, result_offset_xyz: [0, 0, 1] } },
      { ...crop, region: { ...region, source_extent_xyzxyz: [1, 4, 0, 2, 0, 1] } },
      { ...crop, origin_xyz: [12, -3, 13] as Vec3 },
      { ...crop, spacing_xyz: [2, 3, 10] as Vec3 },
    ]) await expect(verifyVolumeLabels(changed, source, wanted)).rejects.toThrow();
    expect(wholeResultLabelPayload(crop, source)).toBeNull();
    const cropWithDims = { ...crop, region: { ...region, result_dimensions_xyz: [4, 3, 2] as Vec3 } };
    const checked = await verifyVolumeLabels(cropWithDims, source, { ...payload.result, region: cropWithDims.region });
    const whole = wholeResultLabelPayload(checked.payload, source)!;
    expect(whole.dimensions_xyz).toEqual([4, 3, 2]);
    expect(whole.source_offset_xyz).toEqual([0, 0, 0]);
    expect(whole.affine_4x4).toEqual(payload.affine_4x4);
    for (const badDims of [[4, 3, 1], [5, 3, 2], [3, 3, 2]] as Vec3[]) {
      await expect(verifyVolumeLabels({ ...crop, region: { ...region, result_dimensions_xyz: badDims } }, source, {
        ...payload.result, region: { ...region, result_dimensions_xyz: badDims },
      })).rejects.toThrow();
    }
  });
  it("does not blend IDs across a categorical boundary", async () => {
    const { labels, source } = await fixture();
    expect(labelAtWorld(labels, indexToWorld(source, [1.49, 0, 0]))).toBe(7);
    expect(labelAtWorld(labels, indexToWorld(source, [1.51, 0, 0]))).toBe(0);
    const plane = mprPlanes(source)[0], grid = planeGrid(source, plane, source.origin_xyz);
    const pixels = new Uint8ClampedArray(grid.width * grid.height * 4);
    compositeLabelPlane(pixels, labels, plane, grid, { visible: true, opacity: 1, selected_only: true }, 7);
    expect([...pixels].filter(n => n > 0).length).toBeGreaterThan(0);
    const hidden = new Uint8ClampedArray(pixels.length);
    compositeLabelPlane(hidden, labels, plane, grid, { visible: false, opacity: 1, selected_only: false }, null);
    expect(hidden.every(n => n === 0)).toBe(true);
  });
  it("preserves RGBA at exact half-voxel boundaries of a translated crop in all three planes", async () => {
    const { labels, source } = await fixture();
    const selected = 0xffffffff;
    labels.values[0] = selected;
    labels.values[4] = 7;
    labels.payload.source_offset_xyz = [1, 1, 1];
    source.origin_xyz = [15, -5, 3];
    source.dimensions_xyz = source.source_dimensions_xyz = [6, 5, 4];
    const cropOrigin = indexToWorld(source, labels.payload.source_offset_xyz);
    expect(cropOrigin).toEqual(labels.payload.origin_xyz);
    const input = Uint8ClampedArray.from([91, 92, 93, 94, 95].flatMap(alpha => [17, 79, 141, alpha]));
    const style = { visible: true, opacity: 0.3, selected_only: false };
    for (const plane of mprPlanes(source)) {
      const u = dot(cropOrigin, plane.u), v = dot(cropOrigin, plane.v);
      const step = source.spacing_xyz[plane.id === "sagittal" ? 1 : 0];
      const grid = { width: 5, height: 1, uMin: u - step, uMax: u + step, vMin: v - 1, vMax: v + 1,
        normalPosition: dot(cropOrigin, plane.normal) };
      const pixels = input.slice();
      compositeLabelPlane(pixels, labels, plane, grid, style, selected);
      expect([...pixels]).toEqual([17, 79, 141, 91, 172, 182, 135, 92, 172, 182, 135, 93, 28, 68, 128, 94, 28, 68, 128, 95]);
      const isolated = input.slice();
      compositeLabelPlane(isolated, labels, plane, grid, { ...style, selected_only: true }, selected);
      expect([...isolated]).toEqual([17, 79, 141, 91, 172, 182, 135, 92, 172, 182, 135, 93, 17, 79, 141, 94, 17, 79, 141, 95]);
      const single = input.slice(0, 4);
      compositeLabelPlane(single, labels, plane, { ...grid, width: 1 }, style, selected);
      expect([...single]).toEqual([172, 182, 135, 91]);
    }
  });
  it("picks native labels along calibrated rays and honors selection and clipping", async () => {
    const { labels, source } = await fixture();
    const a = indexToWorld(source, [-10, 0, 0]), b = indexToWorld(source, [10, 0, 0]);
    expect(pickLabelRay(labels, a, b)).toBe(7);
    expect(pickLabelRay(labels, a, b, 4294967295)).toBe(0);
    expect(pickLabelRay(labels, a, b, null, world => world[1] > 0)).toBe(0);
    expect(pickLabelRay(labels, a, a)).toBe(0);
    expect(pickLabelRay(labels, indexToWorld(source, [3, 2, -2]), indexToWorld(source, [3, 2, 4]))).toBe(4294967295);
  });
  it("constructs bounded surfaces in world coordinates, isolating the exact selected ID", async () => {
    const { labels } = await fixture();
    const mesh = labelBoundaryMesh(labels, 4294967295, true);
    expect(mesh.stride).toBe(1); expect(mesh.polys.length / 5).toBe(6);
    expect(new Set(Array.from(mesh.colors).filter((_, i) => i % 3 === 0))).toEqual(new Set([255]));
    const xyz = Array.from(mesh.points);
    expect(Math.min(...xyz.filter((_, i) => i % 3 === 0))).toBe(4.5);
    expect(Math.max(...xyz.filter((_, i) => i % 3 === 2))).toBe(15.5);
    expect(labelBoundaryMesh(labels, 9, true).polys.length).toBe(0);
  });
});
