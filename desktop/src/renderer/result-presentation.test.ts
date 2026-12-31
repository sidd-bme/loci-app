import { describe, expect, it } from "vitest";
import type { ResearchResult } from "../shared/research-contracts";
import { centroidOnView, editHistory, hasObjectMeasurements, resultParentRelation, resultSummary } from "./result-presentation";

function result(kind: string, object_count = 0): ResearchResult {
  return { id: "result", source_id: "source", revision_hash: "revision", created_at: "2026-11-06", kind, object_count };
}

describe("result presentation", () => {
  it("places YX centers only in the source plane and rejects invalid overlays", () => {
    const plane = { axis: "z" as const, index: 0 };
    expect(centroidOnView([11.25, 22.75], plane)).toEqual({ u: 22.75, v: 11.25 });
    for (const center of [null, [], [NaN, 0], [0, Infinity], ["0", 1], [1, 2, 3, 4]]) {
      expect(centroidOnView(center, plane)).toBeNull();
    }
    expect(centroidOnView([11, 22], null)).toBeNull();
    expect(centroidOnView([11, 22], { ...plane, index: 1 })).toBeNull();
    expect(centroidOnView([11, 22], { ...plane, axis: "x" })).toBeNull();
  });
  it.each([
    ["z", 2, 18.4, 13.6], ["y", 14, 18.4, 1.8], ["x", 18, 13.6, 1.8],
  ] as const)("projects ZYX centers onto the matching %s slice", (axis, index, u, v) => {
    const center = [1.8, 13.6, 18.4];
    expect(centroidOnView(center, { axis, index })).toEqual({ u, v });
    expect(centroidOnView(center, { axis, index: index + 1 })).toBeNull();
  });
  it("never treats an agreement or measurements from another image as a redo", () => {
    const mask = { ...result("external-labels"), source_sha256: "a".repeat(64) };
    const report = { ...mask, id: "report", kind: "annotation-agreement", parent_id: mask.id };
    const edit = { ...report, id: "edit", kind: "corrected-labels" };
    const unrelated = { ...edit, id: "other", source_sha256: "b".repeat(64) };
    const history = [mask, report, unrelated];
    expect(editHistory(history, mask)).toEqual({ undo: null, redo: null });
    expect(editHistory(history, report).undo).toBeNull();
    expect(editHistory(history, unrelated).undo).toBeNull();
    expect(editHistory([...history, edit], mask).redo).toBe(edit);
    expect(editHistory([...history, edit], edit).undo).toBe(mask);
    const branch = [...history, edit, { ...edit, id: "roi", kind: "annotated-result" }];
    expect(editHistory(branch, mask).redo).toBeNull();
    expect(editHistory(branch, mask, edit.id).redo).toBe(edit);
    expect(editHistory(branch, mask, report.id).redo).toBeNull();
  });

  it("leads with statistics only for label-bearing objects on this exact source within the query limit", () => {
    const source = { id: "source", sha256: "a".repeat(64) };
    const measured = { ...result("segmentation", 434), source_sha256: source.sha256,
      arrays: { labels: { shape: [512, 512], dtype: "uint32" } } };
    expect(hasObjectMeasurements(measured, source)).toBe(true);
    expect(hasObjectMeasurements({ ...measured, object_count: 100_000, arrays: { labels: { shape: [4, 512, 512], dtype: "int64" } } }, source)).toBe(true);
    for (const mismatch of [{ source_sha256: "b".repeat(64) }, { source_id: "other" }, { kind: "annotation-reference" },
      { object_count: 0 }, { object_count: 100_001 }, { arrays: undefined },
      { arrays: { labels: { shape: [512, 512], dtype: "float64" } } }, { arrays: { labels: { shape: [0, 512], dtype: "uint32" } } }]) {
      expect(hasObjectMeasurements({ ...measured, ...mismatch }, source)).toBe(false);
    }
  });

  it("uses report identity regardless of measured-row count or absent optional report metadata", () => {
    for (const count of [0, 1, 20]) {
      expect(resultSummary(result("annotation-reference", count))).toBe("Frozen reference");
      expect(resultSummary(result("annotation-agreement", count), false)).toBe("Agreement report");
    }
  });

  it("describes tracking from graph dimensions without treating an empty object table as a negative count", () => {
    const tracking = result("temporal-tracking");
    expect(resultSummary(tracking)).toBe("Tracking graph");
    expect(resultSummary({ ...tracking, tracking_summary: {
      frame_count: 3, track_count: 1, association_count: 2, edited: false,
    } })).toBe("1 track, 3 frames");
  });

  it("distinguishes peak counts from label counts in the results list", () => {
    expect(resultSummary(result("puncta-centers-3d", 1))).toBe("1 spot");
    expect(resultSummary(result("puncta-centers-3d"))).toBe("0 spots");
    expect(resultSummary(result("external-labels", 1))).toBe("1 object");
  });

  it("distinguishes image processing without segmentation from a measured zero", () => {
    expect(resultSummary(result("processed"))).toBe("Image processed");
    expect(resultSummary(result("processed"), false)).toBe("Image processed");
    const image = { ...result("processed"), arrays: { image: { shape: [520, 696], dtype: "float64" } } };
    expect(resultSummary(image)).toBe("696 × 520 px, float64");
    expect(resultSummary(result("segmentation"))).toBe("0 objects");
  });

  it("keeps zero counts, singular/plural and unformatted accessible counts for measured results", () => {
    for (const kind of ["segmentation", "corrected-labels", "large-corrected-labels", "controlled-method"]) {
      expect(resultSummary(result(kind))).toBe("0 objects");
      expect(resultSummary(result(kind, 1))).toBe("1 object");
      expect(resultSummary(result(kind, 2000))).toBe(`${(2000).toLocaleString()} objects`);
      expect(resultSummary(result(kind, 2000), false)).toBe("2000 objects");
    }
  });

  it.each([
    ["care-planaria-restoration-3d", "Restored intensity volume"],
    ["embryo-boundary-probability-3d", "Boundary probability volume"],
  ])("uses native ZYX array dimensions for %s and the volume type when dimensions are unavailable", (kind, fallback) => {
    const saved = result(kind);
    expect(resultSummary({ ...saved, arrays: { image: { shape: [16, 72, 104] } } })).toBe("104 × 72 px, 16 Z planes");
    expect(resultSummary({ ...saved, arrays: { image: { shape: [1, 72, 104] } } }, false)).toBe("104 × 72 px, 1 Z plane");
    expect(resultSummary({ ...saved, arrays: { image: { shape: [72, 104] } } })).toBe(fallback);
    expect(resultSummary(saved)).toBe(fallback);
  });

  it("does not invent a count when legacy summary metadata omits it", () => {
    const incomplete = { ...result("segmentation"), object_count: undefined } as unknown as ResearchResult;
    expect(resultSummary(incomplete)).toBe("Object count unavailable");
  });

  it("reserves Edited from for explicit correction provenance", () => {
    for (const kind of ["annotation-reference", "annotation-agreement", "controlled-method", "perinuclear-enrichment"])
      expect(resultParentRelation(result(kind))).toBe("Derived from");
    for (const kind of ["corrected-labels", "large-corrected-labels"])
      expect(resultParentRelation(result(kind))).toBe("Edited from");
    expect(resultParentRelation({ ...result("tissue-region-mask"), tissue_model: {
      schema: "loci.puma-tissue-result/v1", label_semantics: "edited_selected_compartment",
      preview: { preview_id: "preview", preview_hash: "hash" },
    } })).toBe("Edited from");
  });
});
