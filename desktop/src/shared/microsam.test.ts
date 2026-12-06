import { describe, expect, it } from "vitest";
import {
  assertMicrosamRequest, checkedMicrosamResult, checkedMicrosamStatus, MICROSAM_ID, MICROSAM_KIND,
  microsamBoxFromRegion, microsamPlane, microsamRegionFromBox, type MicrosamRequest,
} from "./microsam";
import type { ResearchResult, ResearchSource } from "./research-contracts";

const source: ResearchSource = {
  id: "1".repeat(32), sha256: "2".repeat(64), name: "Specimen", source_kind: "native",
  metadata: {
    axes: "TCZYX", sample_semantics: "none", channel_dtypes: ["uint16", "float32"],
    dimensions: { x: 85, y: 73, t: 3, c: 2, z: 4 },
  },
};
const selection = { t: 2, c: 1, z: 3, x: 0, y: 0, width: 85, height: 73, level: 0 };
const request: MicrosamRequest = {
  source_id: source.id, source_sha256: source.sha256, selection, box_xyxy: [8, 12, 23, 30],
};
const result: ResearchResult = {
  schema: "loci.research-result/v1", id: "3".repeat(32), revision_hash: "4".repeat(64),
  source_id: source.id, source_sha256: source.sha256, kind: MICROSAM_KIND,
  created_at: "2026-12-06T00:00:00Z", object_count: 1, selection,
  arrays: { labels: { dtype: "uint32", shape: [73, 85], sha256: "5".repeat(64) } },
  microsam: { model: MICROSAM_ID, prompt: { xyxy: request.box_xyxy }, mask_sha256: "6".repeat(64) },
};

describe("native µSAM bindings", () => {
  it("uses inclusive native pixel centres and a complete plane for nonzero rectangles", () => {
    const drawn = { x: 8, y: 12, width: 16, height: 19 };
    expect(microsamBoxFromRegion(drawn)).toEqual(request.box_xyxy);
    expect(microsamRegionFromBox(request.box_xyxy)).toEqual(drawn);
    expect(microsamPlane(source, { ...selection, ...drawn, z_stop: 4 })).toEqual(selection);
    expect(() => assertMicrosamRequest(request)).not.toThrow();
    expect(() => assertMicrosamRequest({ ...request, box_xyxy: [8, 12, 85, 30] })).toThrow();
    expect(() => assertMicrosamRequest({ ...request, selection: { ...selection, ...drawn } })).toThrow();
    expect(() => assertMicrosamRequest({ ...request, selection: { ...selection, width: 4096, height: 1025 } })).toThrow();
    expect(() => assertMicrosamRequest({ ...request, source_path: "/untrusted.tif" })).toThrow();
    expect(microsamPlane({ ...source, source_kind: "whole_slide" }, selection)).toMatch(/scalar/);
    expect(microsamPlane(source, { ...selection, c: 2 })).toMatch(/source plane/);
  });

  it("checks file, plane, prompt and immutable result while allowing an empty mask", () => {
    expect(checkedMicrosamResult(result, request)).toBe(result);
    expect(checkedMicrosamResult({ ...result, object_count: 0 }, request).object_count).toBe(0);
    const wrong = [
      { revision_hash: "invalid" },
      { source_sha256: "7".repeat(64) },
      { selection: { ...selection, c: 0 } },
      { selection: { ...selection, z: 1 } },
      { selection: { ...selection, t: 0 } },
      { microsam: { ...result.microsam!, prompt: { xyxy: [0, 0, 23, 30] as MicrosamRequest["box_xyxy"] } } },
      { arrays: { labels: { ...result.arrays!.labels, shape: [85, 73] } } },
    ];
    for (const override of wrong) {
      expect(() => checkedMicrosamResult({ ...result, ...override }, request)).toThrow(/saved µSAM mask/);
    }
  });

  it("keeps setup metadata path-free and rejects contradictory readiness", () => {
    const status = { model_id: MICROSAM_ID, runtime_ready: true, model_ready: false, ready: false };
    expect(checkedMicrosamStatus(status)).toEqual(status);
    expect(() => checkedMicrosamStatus({ ...status, ready: true })).toThrow();
    expect(() => checkedMicrosamStatus({ ...status, checkpoint_path: "/private/vit_b.pt" })).toThrow();
  });
});
