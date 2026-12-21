import { expect, it } from "vitest";
import type { ResearchResult, ResearchSource } from "./research-contracts";
import {
  assertStarDist2DRequest,
  checkedStarDist2DPreview,
  checkedStarDist2DResult,
  checkedStarDist2DStatus,
  checkedStarDist2DWorkerStatus,
  STARDIST2D_DEFAULT_ID,
  STARDIST2D_MODELS,
  starDist2DIdentity,
  stardist2DTarget,
  type StarDist2DPreviewResult,
} from "./stardist2d";

const dsb = "stardist-2d-paper-dsb2018";
const source: ResearchSource = {
  id: "a".repeat(32), sha256: "b".repeat(64), name: "native", source_kind: "native",
  metadata: {
    selected_series: 0, sample_semantics: "none", axes: "YX", channel_dtypes: ["uint16"],
    dimensions: { t: 1, c: 1, z: 1, y: 300, x: 400 },
  },
};
const selection = { t: 0, c: 0, z: 0, y: 0, x: 0, width: 400, height: 300, level: 0 };
const ready = {
  platform_supported: true, runtime_ready: true, runtime_shared: true, model_ready: true, ready: true,
};

it("uses each checkpoint's defaults and rejects non-registry model selectors", () => {
  const target = stardist2DTarget(source, selection, { model_id: dsb, pilot: true });
  expect(target).toMatchObject({
    model_id: dsb, prob_thresh: 0.4178193636640508, nms_thresh: 0.5,
    selection: { width: 256, height: 256, x: 72, y: 22 },
  });
  if (typeof target === "string") throw new Error(target);
  for (const id of [dsb, STARDIST2D_DEFAULT_ID]) {
    assertStarDist2DRequest({ ...target, model_id: id });
  }
  for (const value of [null, undefined, "constructor", "__proto__", { id: dsb }, [dsb], ""]) {
    expect(() => assertStarDist2DRequest({ ...target, model_id: value })).toThrow();
  }
  expect(() => assertStarDist2DRequest({ ...target, url: "file:///other.zip" })).toThrow();
});

it("requires worker pins for both models and only permits the legacy flag-only renderer shape for Versatile", () => {
  expect(checkedStarDist2DStatus(ready)).toEqual(ready);
  expect(() => checkedStarDist2DStatus(ready, dsb)).toThrow();
  for (const id of [dsb, STARDIST2D_DEFAULT_ID] as const) {
    const pins = starDist2DIdentity(id);
    const status = { ...ready, ...pins };
    const safe = checkedStarDist2DWorkerStatus(status, id);
    expect(checkedStarDist2DStatus(safe, id)).toEqual(safe);
    for (const key of Object.keys(pins)) {
      expect(() => checkedStarDist2DWorkerStatus({ ...status, [key]: undefined }, id)).toThrow();
    }
  }
});

it.each([STARDIST2D_DEFAULT_ID, dsb] as const)("pins preview and saved labels to %s and the actual thresholds", id => {
  const model = STARDIST2D_MODELS[id];
  const target = stardist2DTarget(source, selection, { model_id: id, prob_thresh: 0.66, nms_thresh: 0.41 });
  if (typeof target === "string") throw new Error(target);
  const receipt: StarDist2DPreviewResult["stardist2d"] = {
    model_id: id, model_version: model.version, archive_sha256: model.sha256,
    weights_sha256: model.weightsSha256, output_sha256: "d".repeat(64),
    parameters: { prob_thresh: 0.66, nms_thresh: 0.41, n_tiles: [1, 1], percentile_window: [2, 99] },
  };
  const preview: StarDist2DPreviewResult = {
    source_id: source.id, source_sha256: source.sha256, series: 0, selection, stardist2d: receipt,
    object_count: 2, foreground_pixels: 70, preview_overlay: "data:image/png;base64,iVBORw0KGgo=",
  };
  const saved: ResearchResult = {
    schema: "loci.research-result/v1", id: "c".repeat(32), revision_hash: "f".repeat(64),
    source_id: source.id, source_sha256: source.sha256, kind: "stardist-nuclei-2d", created_at: "now",
    object_count: 2, selection, arrays: { labels: { shape: [300, 400] } }, stardist2d: receipt,
  };
  expect(checkedStarDist2DPreview(preview, target)).toEqual(preview);
  expect(checkedStarDist2DResult(saved, target)).toEqual(saved);
  const otherId = id === dsb ? STARDIST2D_DEFAULT_ID : dsb;
  const other = STARDIST2D_MODELS[otherId];
  const changes: Partial<typeof receipt>[] = [
    { model_id: otherId }, { model_version: other.version }, { weights_sha256: other.weightsSha256 },
    { archive_sha256: other.sha256 }, { output_sha256: "" },
    { parameters: { ...receipt.parameters, prob_thresh: model.prob_thresh } },
    { parameters: { ...receipt.parameters, nms_thresh: model.nms_thresh } },
  ];
  for (const change of changes) {
    const stardist2d = { ...receipt, ...change };
    expect(() => checkedStarDist2DPreview({ ...preview, stardist2d }, target)).toThrow();
    expect(() => checkedStarDist2DResult({ ...saved, stardist2d }, target)).toThrow();
  }
});
