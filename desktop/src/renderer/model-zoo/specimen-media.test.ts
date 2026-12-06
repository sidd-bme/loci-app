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
