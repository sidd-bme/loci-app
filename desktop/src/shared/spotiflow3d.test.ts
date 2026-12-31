import { describe, expect, it } from "vitest";
import { assertSpotiflow3DRequest, checkedSpotiflow3DStatus, readSpotiflow3DJob, SPOTIFLOW_3D, SPOTIFLOW_3D_RUN,
  STACK_BYTES, stackBlockIssue, type Spotiflow3DRequest } from "./spotiflow3d";

const key = "spotiflow3d-run:12345678-1234-1234-1234-123456789abc";
const id = "spotiflow-synth-3d", model = SPOTIFLOW_3D[id];
const selection = { level: 0, t: 0, c: 1, z: 2, z_stop: 34, x: 10, y: 12, width: 256, height: 256 };
const request: Spotiflow3DRequest = { model_id: id, source_id: "1".repeat(32), source_sha256: "2".repeat(64),
  series: 0, working_bytes: STACK_BYTES, selection };
const result = { kind: "puncta-centers-3d", schema: "loci.research-result/v1", id: "3".repeat(32), object_count: 0,
  selection, source_id: request.source_id, source_sha256: request.source_sha256, series: 0,
  revision_hash: "4".repeat(64), arrays: { image: { sha256: "5".repeat(64), shape: [32, 256, 256] } },
  spotiflow3d: { model_id: id, archive_sha256: model.sha256, binding_sha256: "6".repeat(64) } };
const job = { id: "7".repeat(32), operation: SPOTIFLOW_3D_RUN, request_key: key, state: "succeeded",
  result_ids: [result.id], cancel_requested: false, request: { source_id: request.source_id, task_request: request } };

describe("pinned Spotiflow 3D boundary", () => {
  it("bounds the padded field and rejects extra inputs", () => {
    assertSpotiflow3DRequest(request);
    expect(stackBlockIssue({ ...selection, z_stop: 35, height: 250, width: 250 })).toMatch(/Padding/);
    for (const patch of [{ z_stop: 3 }, { z_stop: 131 }, { width: 31 }, { t: -1 }, { level: 1 }, { c: .5 }])
      expect(() => assertSpotiflow3DRequest({ ...request, selection: { ...selection, ...patch } })).toThrow();
    expect(() => assertSpotiflow3DRequest({ ...request, path: "arbitrary" })).toThrow();
  });

  it("binds readiness to the selected release and strips extraneous fields", () => {
    const status = { model_id: id, sha256: model.sha256, size_bytes: model.sizeBytes, runtime_ready: true,
      platform_supported: true, model_ready: true, ready: true };
    expect(checkedSpotiflow3DStatus(id, { ...status, path: "private" })).toEqual(status);
    expect(() => checkedSpotiflow3DStatus(id, { ...status, runtime_ready: false })).toThrow();
    expect(() => checkedSpotiflow3DStatus("spotiflow-smfish-3d", status)).toThrow();
  });

  it("accepts a bound empty finding or cancellation and refuses stale or mismatched receipts", () => {
    expect(readSpotiflow3DJob({ job, result }, request, key)).toEqual(result);
    const cancelled = { ...job, state: "cancelled", cancel_requested: true, result_ids: [] };
    expect(readSpotiflow3DJob({ job: cancelled }, request, key)).toBeNull();
    for (const patch of [cancelled, { request_key: "other" }, { owner: {} }, { result_ids: [] },
      { request: { ...job.request, task_request: { ...request, model_id: "spotiflow-smfish-3d" } } }])
      expect(() => readSpotiflow3DJob({ job: { ...job, ...patch }, result }, request, key)).toThrow();
    for (const patch of [{ series: 1 }, { selection: { ...selection, x: 11 } }, { object_count: -1 },
      { spotiflow3d: { ...result.spotiflow3d, archive_sha256: "a".repeat(64) } },
      { arrays: { image: { ...result.arrays.image, shape: [256, 256, 32] } } }])
      expect(() => readSpotiflow3DJob({ job, result: { ...result, ...patch } }, request, key)).toThrow();
  });
});
