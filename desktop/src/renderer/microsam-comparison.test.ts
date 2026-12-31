import { createHash, webcrypto } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { MICROSAM_ID, MICROSAM_VARIANTS, type MicrosamId, type MicrosamRequest } from "../shared/microsam";
import { checkBoxMask, compareBoxMasks, paintBoxMask, maskColors } from "./microsam-comparison";

const tiny = "micro-sam-vit-t-lm";
const request: MicrosamRequest = {
  source_id: "3".repeat(32), source_sha256: "a".repeat(64),
  selection: { x: 0, y: 0, width: 5, height: 3, level: 0, c: 0, t: 2, z: 3 },
  box_xyxy: [1, 0, 3, 2],
};
const mask = [1, 0, 0, 0, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 0];
const second = [0, 0, 0, 0, 1, 0, 1, 1, 0, 0, 0, 1, 1, 0, 1];
function reply(values = mask, model: MicrosamId = MICROSAM_ID) {
  const bits = Buffer.alloc(2);
  for (const [i, v] of values.entries()) bits[i >> 3] |= v << (i % 8);
  return {
    mask_yx_lsb: bits.toString("base64"),
    receipt: {
      model, weights_sha256: MICROSAM_VARIANTS[model].sha256, axes: "YX", shape_yx: [3, 5],
      prompt: { kind: "box", xyxy: request.box_xyxy, frame: "zero-based native pixel centres" },
      foreground_pixels: values.reduce((a, b) => a + b, 0), source_sha256: "9".repeat(64),
      mask_sha256: createHash("sha256").update(Uint8Array.from(values)).digest("hex"),
    },
  };
}

beforeAll(() => { vi.stubGlobal("crypto", webcrypto); });
afterAll(() => vi.unstubAllGlobals());

describe("a µSAM reference stays on the original plane", () => {
  it("counts overlap and both exclusive areas on the full YX grid including outside the prompt", async () => {
    const base = await checkBoxMask(request, reply());
    const next = await checkBoxMask({ ...request, model_id: tiny }, reply(second, tiny));
    expect([...base.pixels]).toEqual(mask);
    expect(compareBoxMasks(base, next)).toEqual({ shared: 2, reference: 2, current: 4 });
    const rgba = new Uint8ClampedArray(15 * 4);
    paintBoxMask(rgba, next, base);
    for (let i = 0; i < 15; ++i) {
      const type = mask[i] ? (second[i] ? "shared" : "reference") : (second[i] ? "current" : null);
      expect(Array.from(rgba.subarray(4 * i, 4 * i + 4))).toEqual(type ? maskColors[type] : [0, 0, 0, 0]);
    }
    paintBoxMask(rgba, base, null);
    expect(Array.from(rgba.slice(0, 4))).toEqual([...maskColors.current.slice(0, 3), 106]);
    expect(Array.from(rgba.slice(16, 20))).toEqual([0, 0, 0, 0]);
    paintBoxMask(rgba, base, null, "reference");
    expect(Array.from(rgba.slice(0, 3))).toEqual(maskColors.reference.slice(0, 3));
  });
  it("compares EM sizes on one box and drops a pinned light microscopy mask", async () => {
    const base = "micro-sam-vit-b-em-organelles", large = "micro-sam-vit-l-em-organelles";
    const a = await checkBoxMask({ ...request, model_id: base }, reply(mask, base));
    const b = await checkBoxMask({ ...request, model_id: large }, reply(second, large));
    expect(compareBoxMasks(a, b)).toEqual({ shared: 2, reference: 2, current: 4 });
    expect(compareBoxMasks(await checkBoxMask(request, reply()), b)).toBeNull();
  });
  it("keeps an empty prediction distinct from a missing one", async () => {
    const empty = mask.map(() => 0);
    const a = await checkBoxMask(request, reply(empty));
    const b = await checkBoxMask({ ...request, model_id: tiny }, reply(empty, tiny));
    expect(compareBoxMasks(a, b)).toEqual({ shared: 0, reference: 0, current: 0 });
    expect(compareBoxMasks(a, a)).toBeNull();
  });
  it("rejects corrupted bits, extra padding, a mismatched digest, box, channel or checkpoint", async () => {
    const ok = reply();
    for (const mask_yx_lsb of [undefined, "!", "wQA=", "wYQ=", "wQQA", "wQQ= "]) {
      await expect(checkBoxMask(request, { ...ok, mask_yx_lsb })).rejects.toThrow();
    }
    for (const bad of [{ axes: "XY" }, { shape_yx: [5, 3] }, { foreground_pixels: 5 },
      { source_sha256: "path" }, { mask_sha256: "0".repeat(64) }, { model: tiny },
      { weights_sha256: MICROSAM_VARIANTS[tiny].sha256 }, { prompt: { ...ok.receipt.prompt, xyxy: [1, 1, 3, 2] } }]) {
      await expect(checkBoxMask(request, { ...ok, receipt: { ...ok.receipt, ...bad } })).rejects.toThrow();
    }
    const base = await checkBoxMask(request, ok);
    const next = await checkBoxMask({ ...request, model_id: tiny }, reply(second, tiny));
    for (const difference of [
      { source_id: "4".repeat(32) }, { source_sha256: "f".repeat(64) }, { box_xyxy: [0, 0, 3, 2] },
      ...["c", "z", "t", "height"].map(k => ({ selection: { ...request.selection, [k]: 1 } })),
    ]) {
      expect(compareBoxMasks(base, { ...next, request: { ...next.request, ...difference } as MicrosamRequest })).toBeNull();
    }
    expect(compareBoxMasks(base, { ...next, raw: "5".repeat(64) })).toBeNull();
  });
});
