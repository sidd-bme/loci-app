import { describe, expect, it } from "vitest";
import { type MaskPair, validMaskPair } from "./AgreementMaskPair";

const match = { prediction_label: 5, reference_label: 12, intersection_pixels: 3, union_pixels: 5, iou: 0.6 };
const pair: MaskPair = { ...match, iou_threshold: 0.5, bbox_start: [1, 3], shape: [2, 3], membership: "330123" };
const check = (update: Partial<MaskPair> = {}) =>
  validMaskPair({ ...pair, ...update }, match, 0.5, [8, 20], "prediction", [2, 3], 4);

describe("Pair map binding", () => {
  it("keeps the map in YX and interprets ownership according to the selected side", () => {
    expect(check()).toBe(true);
    expect(validMaskPair(pair, match, 0.5, [8, 20], "reference", [2, 4], 4)).toBe(true);
    expect(validMaskPair(pair, match, 0.5, [8, 20], "reference", [2, 3], 4)).toBe(false);
  });
  it("refuses a different pair, threshold, grid, pixel count or membership encoding", () => {
    for (const invalid of [
      { reference_label: 13 }, { prediction_label: 12 }, { iou_threshold: 0.75 }, { iou: 0.7 },
      { union_pixels: 6 }, { intersection_pixels: 4 }, { bbox_start: [-1, 3] }, { shape: [3, 2] },
      { shape: [10, 2] }, { membership: "33012" }, { membership: "331123" },
      { membership: "33012x" }, { membership: null }, { membership: "330113" },
    ] as Partial<MaskPair>[]) expect(check(invalid)).toBe(false);
  });
  it("accepts omission only for large native footprints and never accepts an oversized payload", () => {
    const validate = (membership: string | null) => validMaskPair(
      { ...pair, shape: [2, 257], membership }, match, 0.5, [3, 260], "prediction", [2, 3], 4);
    expect(validate(null)).toBe(true);
    expect(validate("3".repeat(514))).toBe(false);
    expect(check({ membership: null })).toBe(false);
  });
});
