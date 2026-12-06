import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { BUNDLED_MODEL_ZOO_EXAMPLES } from "./examples";

const specimens = [
  ["care-planaria-3d", "prediction"],
  ["dynacell-ipsc-nucleus", "input-only"],
  ["mesmer-multiplex-tissue", "input-only"],
  ["mindgrab", "prediction"],
  ["organoidtracker-2", "prediction"],
  ["plantseg-ovules-ds1x", "input-only"],
  ["spotiflow-fluo-live", "prediction"],
] as const;

function dimensions(bytes: Buffer): readonly [number, number] {
  expect(bytes.toString("ascii", 0, 4)).toBe("RIFF");
  expect(bytes.toString("ascii", 8, 16)).toBe("WEBPVP8L");
  expect(bytes[20]).toBe(0x2f);
  const size = bytes.readUInt32LE(21);
  return [(size & 0x3fff) + 1, ((size >>> 14) & 0x3fff) + 1];
}

describe("source-bound Model Zoo specimen media", () => {
  it.each(specimens)("%s resolves its credited images and exact geometry", (id, kind) => {
    expect(BUNDLED_MODEL_ZOO_EXAMPLES[id]?.kind).toBe(kind);
    const root = resolve("src/renderer/model-zoo/examples", id);
    const credit = JSON.parse(readFileSync(resolve(root, "credit.json"), "utf8"));
    expect(Object.keys(credit.sourceFiles).length).toBeGreaterThan(0);
    for (const digest of Object.values(credit.sourceFiles)) {
      expect(digest).toMatch(/^[a-f0-9]{64}$/);
    }
    expect(new URL(credit.licenseUrl).protocol).toBe("https:");
    expect(new URL(credit.sourceAssetUrl).protocol).toBe("https:");
    expect(Boolean(credit.predictionOrigin)).toBe(kind === "prediction");
    const names = ["original.webp", "thumbnail.webp"];
    if (kind === "prediction") names.push("overlay.webp");
    names.sort();
    expect(readdirSync(root).filter(name => name.endsWith(".webp")).sort()).toEqual(names);
    expect(Object.keys(credit.files).sort()).toEqual(names);
    for (const name of names) {
      const payload = readFileSync(resolve(root, name));
      expect(createHash("sha256").update(payload).digest("hex")).toBe(credit.files[name].sha256);
      expect(dimensions(payload)).toEqual(credit.files[name].dimensionsXY);
    }
    const original = credit.files["original.webp"];
    const thumbnail = credit.files["thumbnail.webp"];
    expect(thumbnail.dimensionsXY[0]).toBeLessThanOrEqual(original.dimensionsXY[0]);
    expect(thumbnail.dimensionsXY[1]).toBeLessThanOrEqual(original.dimensionsXY[1]);
    if (kind === "prediction") {
      expect(credit.files["overlay.webp"].dimensionsXY).toEqual(original.dimensionsXY);
      expect(credit.files["overlay.webp"].sha256).not.toBe(original.sha256);
    }
  });
});

it("pairs the native µSAM DAPI field with its verified single-box prediction", () => {
  const id = "micro-sam-vit-b-lm";
  const example = BUNDLED_MODEL_ZOO_EXAMPLES[id];
  expect(example).toMatchObject({ kind: "prediction", overlayUrl: expect.any(String) });
  const root = resolve("src/renderer/model-zoo/examples", id);
  const credit = JSON.parse(readFileSync(resolve(root, "credit.json"), "utf8"));
  expect(credit).toMatchObject({
    kind: "prediction", imageLicense: "CC-BY-4.0",
    modelIdentity: {
      bioimageioVersion: "v3 (manifest 1.2)", weightsLicense: "CC-BY-4.0", checkpointExecuted: true,
    },
    prompt: { boxXYXYInclusive: [414, 820, 555, 995] },
    predictedInstanceCount: 1,
    predictedForegroundPixels: 12759,
    predictedLabelArraySha256: "f0a33acf4e966dfb4fe43d52f585851e9a956af5416bc2911d166241b8544614",
    comparison: { comparedNativePixels: 1387200, differentPixels: 0 },
    cardDisplay: { cropBoxXYXY: [300, 620, 940, 1020] },
    files: {
      "source.png": { sha256: "aab4b392fb41704e30187c0a9fd64264e0a584764f5ba53760af8faeadab0381" },
      "original.webp": { sha256: "a1d6921fe0f607fdeb84af334637a5d441b755faab2ac50cefa45c1a48433373" },
    },
  });
  for (const [name, size] of [
    ["original.webp", [1360, 1020]], ["overlay.webp", [1360, 1020]], ["thumbnail.webp", [480, 300]],
    ["source.png", [1360, 1020]], ["prediction.png", [1360, 1020]],
  ] as const) {
    const bytes = readFileSync(resolve(root, name));
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(credit.files[name].sha256);
    expect(credit.files[name].dimensionsXY).toEqual(size);
    if (name.endsWith(".webp")) expect(dimensions(bytes)).toEqual(size);
    else {
      expect(bytes.toString("ascii", 12, 16)).toBe("IHDR");
      expect([bytes.readUInt32BE(16), bytes.readUInt32BE(20)]).toEqual(size);
      expect(bytes[24]).toBe(name === "source.png" ? 16 : 8);
      expect(bytes[25]).toBe(0);
    }
  }
});
