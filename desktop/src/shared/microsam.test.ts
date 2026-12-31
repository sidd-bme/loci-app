import { describe, expect, it } from "vitest";
import {
  assertMicrosamRequest, checkedMicrosamResult, checkedMicrosamStatus, isMicrosamId,
  MICROSAM_FILE, MICROSAM_ID, MICROSAM_KIND, MICROSAM_VARIANTS, MICROSAM_WEIGHTS,
  microsamBoxFromRegion, microsamPlane, microsamRegionFromBox,
  type MicrosamId, type MicrosamRequest,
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
  microsam: { model: MICROSAM_ID, weights_sha256: MICROSAM_WEIGHTS.sha256, prompt: { xyxy: request.box_xyxy }, mask_sha256: "6".repeat(64) },
};

describe("native µSAM bindings", () => {
  it("exports frozen pinned variants, preserves B defaults and validates model ids", () => {
    expect(MICROSAM_ID).toBe("micro-sam-vit-b-lm");
    expect(MICROSAM_FILE).toBe("vit_b.pt");
    expect(Object.isFrozen(MICROSAM_VARIANTS)).toBe(true);
    expect(Object.keys(MICROSAM_VARIANTS).sort()).toEqual([
      "micro-sam-vit-b-em-organelles", "micro-sam-vit-b-lm",
      "micro-sam-vit-l-em-organelles", "micro-sam-vit-l-lm",
      "micro-sam-vit-t-em-organelles", "micro-sam-vit-t-lm",
    ]);
    for (const id of Object.keys(MICROSAM_VARIANTS) as MicrosamId[]) {
      expect(Object.isFrozen(MICROSAM_VARIANTS[id])).toBe(true);
      expect(isMicrosamId(id)).toBe(true);
    }
    expect(MICROSAM_VARIANTS["micro-sam-vit-t-lm"]).toEqual({
      id: "micro-sam-vit-t-lm",
      file: "vit_t.pt",
      name: "ViT-T",
      url: "https://hypha.aicell.io/bioimage-io/artifacts/faithful-chicken/files/vit_t.pt?version=v3",
      sizeBytes: 40_677_198,
      sha256: "32b92ab64959088878a1cc3e52b9b64aaa0ba4b24c98e9959746d7390bec7b7a",
    });
    expect(MICROSAM_VARIANTS["micro-sam-vit-b-lm"]).toEqual({
      id: MICROSAM_ID,
      file: MICROSAM_FILE,
      name: "ViT-B",
      url: "https://hypha.aicell.io/bioimage-io/artifacts/diplomatic-bug/files/vit_b.pt?version=v3",
      sizeBytes: 375_023_499,
      sha256: "ffe862fa5b58d78375506041faf0eb3927ced5b5391e8be383e6d7ac07aed924",
    });
    expect(MICROSAM_VARIANTS["micro-sam-vit-l-lm"]).toEqual({
      id: "micro-sam-vit-l-lm",
      file: "vit_l.pt",
      name: "ViT-L",
      url: "https://hypha.aicell.io/bioimage-io/artifacts/idealistic-rat/files/vit_l.pt?version=v3",
      sizeBytes: 1_249_494_635,
      sha256: "cf8dfed81398808d2463e40f1520e8f285a1822bff1fe2f5517a0c35aedbe9e0",
    });
    expect(MICROSAM_WEIGHTS).toEqual({
      id: MICROSAM_VARIANTS[MICROSAM_ID].id,
      url: MICROSAM_VARIANTS[MICROSAM_ID].url,
      sizeBytes: MICROSAM_VARIANTS[MICROSAM_ID].sizeBytes,
      sha256: MICROSAM_VARIANTS[MICROSAM_ID].sha256,
    });
    for (const bad of ["", "micro-sam-vit-h-lm", "vit_t.pt", "toString", "__proto__", null, undefined, 42, {}]) {
      expect(isMicrosamId(bad)).toBe(false);
    }
  });

  it("uses inclusive native pixel centres and a complete plane for nonzero rectangles", () => {
    const drawn = { x: 8, y: 12, width: 16, height: 19 };
    expect(microsamBoxFromRegion(drawn)).toEqual(request.box_xyxy);
    expect(microsamRegionFromBox(request.box_xyxy)).toEqual(drawn);
    expect(microsamPlane(source, { ...selection, ...drawn, z_stop: 4 })).toEqual(selection);
    expect(microsamPlane(source, { ...selection, z: 0, z_stop: 4 })).toMatch(/single Z plane/);
    const guarded = { ...request, expected_mask_sha256: "f".repeat(64) };
    expect(() => assertMicrosamRequest(guarded)).toThrow(/when saving/);
    expect(() => assertMicrosamRequest(guarded, true)).not.toThrow();
    for (const digest of ["f".repeat(63), null, 1, "X".repeat(64), undefined]) {
      expect(() => assertMicrosamRequest({ ...guarded, expected_mask_sha256: digest }, true)).toThrow();
    }
    expect(() => assertMicrosamRequest(request)).not.toThrow();
    for (const model_id of Object.keys(MICROSAM_VARIANTS) as MicrosamId[]) {
      expect(() => assertMicrosamRequest({ ...request, model_id })).not.toThrow();
    }
    expect(() => assertMicrosamRequest({ ...request, model_id: undefined })).toThrow(/supported µSAM model/);
    expect(() => assertMicrosamRequest({ ...request, model_id: "micro-sam-vit-h-lm" })).toThrow(/supported µSAM model/);
    expect(() => assertMicrosamRequest({ ...request, model_id: "__proto__" })).toThrow(/supported µSAM model/);
    expect(() => assertMicrosamRequest({ ...request, model_id: "micro-sam-vit-t-lm", checkpoint_path: "/tmp/vit_t.pt" })).toThrow();
    expect(() => assertMicrosamRequest(null)).toThrow();
    expect(() => assertMicrosamRequest([])).toThrow();
    expect(() => assertMicrosamRequest({ ...request, selection: [] })).toThrow();
    expect(() => assertMicrosamRequest({ ...request, box_xyxy: [8, 12, 85, 30] })).toThrow();
    expect(() => assertMicrosamRequest({ ...request, selection: { ...selection, ...drawn } })).toThrow();
    expect(() => assertMicrosamRequest({ ...request, selection: { ...selection, width: 4096, height: 1025 } })).toThrow();
    expect(() => assertMicrosamRequest({ ...request, source_path: "/untrusted.tif" })).toThrow();
    expect(microsamPlane({ ...source, source_kind: "whole_slide" }, selection)).toMatch(/scalar/);
    expect(microsamPlane(source, { ...selection, c: 2 })).toMatch(/source plane/);
  });

  it("checks file, plane, prompt, variant identity and immutable result while allowing an empty mask", () => {
    expect(checkedMicrosamResult(result, request)).toBe(result);
    expect(checkedMicrosamResult({ ...result, object_count: 0 }, request).object_count).toBe(0);
    for (const model_id of Object.keys(MICROSAM_VARIANTS) as MicrosamId[]) {
      const variantRequest: MicrosamRequest = { ...request, model_id };
      const variantResult: ResearchResult = { ...result, microsam: { ...result.microsam!, model: model_id, weights_sha256: MICROSAM_VARIANTS[model_id].sha256 } };
      expect(checkedMicrosamResult(variantResult, variantRequest)).toBe(variantResult);
      for (const other of Object.keys(MICROSAM_VARIANTS) as MicrosamId[]) {
        if (other === model_id) continue;
        const crossover: ResearchResult = { ...result, microsam: { ...result.microsam!, model: other } };
        expect(() => checkedMicrosamResult(crossover, variantRequest)).toThrow(/saved µSAM mask/);
      }
    }
    expect(() => checkedMicrosamResult(
      { ...result, microsam: { ...result.microsam!, model: "micro-sam-vit-t-lm" } },
      request,
    )).toThrow(/saved µSAM mask/);
    expect(() => checkedMicrosamResult(
      { ...result, microsam: { ...result.microsam!, model: "micro-sam-vit-h-lm" as MicrosamId } },
      { ...request, model_id: "micro-sam-vit-h-lm" as MicrosamId },
    )).toThrow(/saved µSAM mask/);
    const wrong = [
      { revision_hash: "invalid" },
      { source_sha256: "7".repeat(64) },
      { selection: { ...selection, c: 0 } },
      { selection: { ...selection, z: 1 } },
      { selection: { ...selection, t: 0 } },
      { microsam: { ...result.microsam!, weights_sha256: "0".repeat(64) } },
      { microsam: { ...result.microsam!, prompt: { xyxy: [0, 0, 23, 30] as MicrosamRequest["box_xyxy"] } } },
      { arrays: { labels: { ...result.arrays!.labels, shape: [85, 73] } } },
    ];
    for (const override of wrong) {
      expect(() => checkedMicrosamResult({ ...result, ...override }, request)).toThrow(/saved µSAM mask/);
    }
  });

  it("keeps setup metadata path-free, enforces expected variant and rejects contradictory readiness", () => {
    const status = { model_id: MICROSAM_ID, runtime_ready: true, model_ready: false, ready: false };
    const statusT = { model_id: "micro-sam-vit-t-lm" as const, runtime_ready: true, model_ready: true, ready: true };
    const statusL = { model_id: "micro-sam-vit-l-lm" as const, runtime_ready: true, model_ready: false, ready: false };
    expect(checkedMicrosamStatus(status)).toEqual(status);
    expect(checkedMicrosamStatus(status, MICROSAM_ID)).toEqual(status);
    expect(checkedMicrosamStatus(statusT, "micro-sam-vit-t-lm")).toEqual(statusT);
    expect(checkedMicrosamStatus(statusL, "micro-sam-vit-l-lm")).toEqual(statusL);
    expect(() => checkedMicrosamStatus(statusT)).toThrow();
    expect(() => checkedMicrosamStatus(statusL)).toThrow();
    expect(() => checkedMicrosamStatus(status, "micro-sam-vit-t-lm")).toThrow();
    expect(() => checkedMicrosamStatus(statusT, "micro-sam-vit-l-lm")).toThrow();
    expect(() => checkedMicrosamStatus(status, "micro-sam-vit-h-lm" as MicrosamId)).toThrow();
    expect(() => checkedMicrosamStatus({ ...status, ready: true })).toThrow();
    expect(() => checkedMicrosamStatus({ ...status, checkpoint_path: "/private/vit_b.pt" })).toThrow();
  });
});
