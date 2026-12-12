import { describe, expect, it } from "vitest";
import {
  assertNativeZooRequest,
  checkedNativeZooStatus,
  nativeZooModels,
  readNativeZooJob,
  type NativeZooModel,
  type NativeZooRequest,
} from "./native-zoo";

describe.each<NativeZooModel>(["livecell", "embryo"])("%s native profile", (kind) => {
  const volume = kind === "embryo";
  const profile = nativeZooModels[kind];
  const target: NativeZooRequest = {
    source_id: "c".repeat(32),
    source_sha256: "a".repeat(64),
    series: 1,
    selection: {
      t: 0,
      c: 1,
      level: 0,
      z: 4,
      x: 12,
      y: 20,
      width: 128,
      height: 128,
      ...(volume ? { z_stop: 36 } : {}),
    },
    ...(volume ? { embryo_membrane_confirmed: true } : {}),
  };
  const key = profile.previewKey + ":job";
  const job = {
    id: "e".repeat(32),
    operation: profile.preview,
    request_key: key,
    state: "succeeded",
    result_ids: [],
    request: { source_id: target.source_id, task_request: target },
  };
  const png = "data:image/png;base64,aGVsbG8=";
  const receipt = {
    model_id: profile.modelId,
    [volume ? "checkpoint_sha256" : "weights_sha256"]: profile.artifact.sha256,
  };
  const receiptField = volume ? "embryo_boundary" : "livecell";
  const view = {
    ...target,
    job,
    [receiptField]: receipt,
    ...(volume
      ? { image: png, raw_image: png, index: 16, adopted: false }
      : { preview_overlay: png, object_count: 7 }),
  };
  const read = (value: unknown) => readNativeZooJob(kind, "preview", value, target, key);

  it("uses a fixed native request and rejects arbitrary paths or an incompatible crop", () => {
    assertNativeZooRequest(kind, target);
    expect(() => assertNativeZooRequest(kind, { ...target, path: "local-file" })).toThrow();
    expect(() =>
      assertNativeZooRequest(kind, { ...target, selection: { ...target.selection, width: 16 } }),
    ).toThrow();
    expect(() =>
      assertNativeZooRequest(kind, { ...target, selection: { ...target.selection, level: 1 } }),
    ).toThrow();
    if (volume)
      expect(() =>
        assertNativeZooRequest(kind, { ...target, embryo_membrane_confirmed: false }),
      ).toThrow();
  });
  it("binds the pilot to its job, model and source before displaying it", () => {
    expect(read(view)).toMatchObject({ predicted: png });
    expect(() => read({ ...view, [receiptField]: { ...receipt, model_id: "another-model" } })).toThrow();
    expect(() => read({ ...view, selection: { ...target.selection, c: 0 } })).toThrow();
    expect(() => read({ ...view, job: { ...job, request_key: "other-request" } })).toThrow();
    expect(() => read({ ...view, job: { ...job, result_ids: ["f".repeat(32)] } })).toThrow();
    expect(read({ job: { ...job, state: "cancelled", cancel_requested: true } })).toBeNull();
  });
  it("opens only a committed revision with all native layers registered to the chosen grid", () => {
    const { height, width } = target.selection;
    const shape = volume ? [32, height, width] : [height, width];
    const artifact = { shape, sha256: "f".repeat(64) };
    const arrays = volume
      ? { image: artifact, raw: artifact }
      : { image: artifact, labels: artifact, foreground: artifact, boundary: artifact };
    const result = {
      ...target,
      kind: profile.resultKind,
      id: "b".repeat(32),
      revision_hash: "a".repeat(64),
      schema: "loci.research-result/v1",
      arrays,
      [receiptField]: { ...receipt, series: target.series },
    };
    const saved = { job: { ...job, operation: profile.run, result_ids: [result.id] }, result };
    const open = (reply: unknown) => readNativeZooJob(kind, "run", reply, target, key);
    expect(open(saved)).toBe(result);
    expect(() => open({ ...saved, result: { ...result, arrays: { image: artifact } } })).toThrow();
    expect(() =>
      open({
        ...saved,
        result: { ...result, arrays: { ...arrays, image: { ...artifact, shape: [1] } } },
      }),
    ).toThrow();
    expect(() => open({ ...saved, job: { ...saved.job, result_ids: ["c".repeat(32)] } })).toThrow();
  });
  it("requires a verified platform, runtime and checkpoint to report ready", () => {
    const status = {
      model_id: profile.modelId,
      platform_supported: true,
      runtime_ready: true,
      model_ready: true,
      ready: true,
    };
    expect(checkedNativeZooStatus(kind, status)).toEqual(status);
    expect(() => checkedNativeZooStatus(kind, { ...status, ready: false })).toThrow();
    expect(() => checkedNativeZooStatus(kind, { ...status, model_id: "other" })).toThrow();
  });
});
