import { SPOTIFLOW_MODELS, type SpotiflowId } from "../../shared/spotiflow";
import { STARDIST2D_MODELS, type StarDist2DId } from "../../shared/stardist2d";
import { MICROSAM_OPTIONS } from "../../shared/microsam-zoo-family";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { CELLPOSE_ZOO_FAMILY } from "../../shared/cellpose-zoo-family";
import { BUNDLED_MODEL_ZOO_EXAMPLES } from "./examples";

const specimens = [
  ["care-planaria-3d", "prediction"],
  ["dynacell-ipsc-nucleus", "input-only"],
  ["mesmer-multiplex-tissue", "input-only"],
  ["mindgrab", "prediction"],
  ["mouse-embryo-live-3d", "prediction"],
  ["organoidtracker-2", "prediction"],
  ["plantseg-ovules-ds1x", "input-only"],
  ["spotiflow-fluo-live", "prediction"],
  ["spotiflow-synth-complex", "prediction"],
  ["spotiflow-general", "prediction"],
  ["spotiflow-synth-3d", "prediction"],
  ["spotiflow-smfish-3d", "prediction"],
  ["spotiflow-hybiss", "prediction"],
] as const;

function dimensions(bytes: Buffer): readonly [number, number] {
  expect(bytes.toString("ascii", 0, 4)).toBe("RIFF");
  expect(bytes.toString("ascii", 8, 16)).toBe("WEBPVP8L");
  expect(bytes[20]).toBe(0x2f);
  const size = bytes.readUInt32LE(21);
  return [(size & 0x3fff) + 1, ((size >>> 14) & 0x3fff) + 1];
}

describe("source-bound Model Zoo specimen media", () => {
  it("shows the same source crop and a distinct verified detection overlay per Spotiflow model", () => {
    const originals = new Set<string>(), overlays = new Set<string>(), rows = new Set<string>();
    for (const id of Object.keys(SPOTIFLOW_MODELS) as SpotiflowId[]) {
      const model = SPOTIFLOW_MODELS[id];
      const root = resolve("src/renderer/model-zoo/examples", id);
      const credit = JSON.parse(readFileSync(resolve(root, "credit.json"), "utf8"));
      expect(credit).toMatchObject({
        modelId: id, modelArchiveSha256: model.sha256, weightsSha256: model.weightsSha256,
        cropYXHW: [736, 72, 224, 224],
      });
      originals.add(credit.files["original.webp"].sha256);
      overlays.add(credit.files["overlay.webp"].sha256);
      rows.add(credit.sourceFiles["detections.csv"]);
    }
    expect([originals.size, overlays.size, rows.size]).toEqual([1, 4, 4]);
  });
  it("binds each StarDist 2D overlay to its own weights, thresholds and decoded label map", () => {
    const predictions = new Set<string>();
    for (const id of Object.keys(STARDIST2D_MODELS) as StarDist2DId[]) {
      const model = STARDIST2D_MODELS[id];
      expect(BUNDLED_MODEL_ZOO_EXAMPLES[id]?.kind).toBe("prediction");
      const root = resolve("src/renderer/model-zoo/examples", id);
      const c = JSON.parse(readFileSync(resolve(root, "credit.json"), "utf8"));
      expect(c).toMatchObject({
        modelId: id, modelVersion: model.version, modelArchiveSha256: model.sha256,
        modelWeightsSha256: model.weightsSha256,
        predictionSettings: { probThreshold: model.prob_thresh, nmsThreshold: model.nms_thresh },
      });
      for (const name of ["prediction.png", "overlay.webp", "original.webp", "thumbnail.webp", "source.png"]) {
        expect(createHash("sha256").update(readFileSync(resolve(root, name))).digest("hex")).toBe(c.files[name].sha256);
      }
      predictions.add(c.predictedLabelArraySha256);
    }
    expect(predictions.size).toBe(2);
  });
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

it("registers both Cellpose outputs on the same source with checkpoint-specific labels and contours", () => {
  const credits = (["cellpose-sam", "cellpose-sam-v2"] as const).map(id => {
    const example = BUNDLED_MODEL_ZOO_EXAMPLES[id];
    expect(example).toMatchObject({ kind: "prediction", modelId: id });
    const root = resolve("src/renderer/model-zoo/examples", id);
    const credit = JSON.parse(readFileSync(resolve(root, "credit.json"), "utf8"));
    expect(credit.modelCheckpointSha256).toBe(CELLPOSE_ZOO_FAMILY[id].sha256);
    for (const name of ["original.webp", "overlay.webp", "thumbnail.webp", "prediction.png"]) {
      const bytes = readFileSync(resolve(root, name));
      expect(createHash("sha256").update(bytes).digest("hex")).toBe(credit.files[name].sha256);
      if (name.endsWith(".webp")) expect(dimensions(bytes)).toEqual(credit.files[name].dimensionsXY);
      else expect([bytes.readUInt32BE(16), bytes.readUInt32BE(20), bytes[24]]).toEqual([924, 624, 16]);
    }
    expect(credit.files["overlay.webp"].dimensionsXY).toEqual([924, 624]);
    return credit;
  });
  const [original, v2] = credits;
  expect(original.sourceChannels).toEqual(v2.sourceChannels);
  expect(original.zeroBasedZ).toBe(v2.zeroBasedZ);
  expect(original.files["original.webp"].sha256).toBe(v2.files["original.webp"].sha256);
  expect(original.files["original.webp"].dimensionsXY).toEqual(v2.files["original.webp"].dimensionsXY);
  expect(original.files["overlay.webp"].sha256).not.toBe(v2.files["overlay.webp"].sha256);
  expect(original.predictedLabelArraySha256).not.toBe(v2.predictedLabelArraySha256);
  expect([original.predictedInstanceCount, v2.predictedInstanceCount]).toEqual([35, 38]);
});

it("shows three independently bound µSAM predictions on the same DAPI plane and box", () => {
  const masks = new Set<string>(), sources = new Set<string>();
  for (const variant of MICROSAM_OPTIONS.filter(item => !item.em)) {
    const root = resolve("src/renderer/model-zoo/examples", variant.id);
    const example = BUNDLED_MODEL_ZOO_EXAMPLES[variant.id];
    expect(example).toMatchObject({ kind: "prediction", modelId: variant.id });
    const credit = JSON.parse(readFileSync(resolve(root, "credit.json"), "utf8"));
    expect(credit.modelIdentity).toMatchObject({ encoderSha256: variant.sha256, encoderFile: variant.file,
      encoderBytes: variant.sizeBytes, bioimageioArtifact: variant.artifact });
    expect(credit.prompt.boxXYXYInclusive).toEqual([414,820,555,995]);
    expect(credit.comparison).toMatchObject({comparedNativePixels: 1_387_200, differentPixels: 0});
    for (const file of ["original.webp", "overlay.webp", "thumbnail.webp", "prediction.png"]) {
      expect(createHash("sha256").update(readFileSync(resolve(root,file))).digest("hex")).toBe(credit.files[file].sha256);
    }
    sources.add(credit.files["original.webp"].sha256);
    masks.add(credit.predictedLabelArraySha256);
  }
  expect(sources.size).toBe(1);
  expect(masks.size).toBe(3);
});

it("binds each EM organelle example to its own weights and prediction on the shared native FIB-SEM field", () => {
  const masks = new Set<string>(), overlays = new Set<string>(), sources = new Set<string>();
  const folder = resolve("src/renderer/model-zoo/examples");
  const native = readFileSync(resolve(folder, "micro-sam-vit-b-em-organelles/source.png"));
  for (const variant of MICROSAM_OPTIONS.filter(item => item.em)) {
    const root = resolve(folder, variant.id);
    const credit = JSON.parse(readFileSync(resolve(root, "credit.json"), "utf8"));
    expect(BUNDLED_MODEL_ZOO_EXAMPLES[variant.id]).toMatchObject({
      kind: "prediction", modelId: variant.id, credit: {
        imageLicense: "CC-BY-4.0", sourceUrl: "https://doi.org/10.5281/zenodo.10043461",
      },
    });
    expect(credit.modelIdentity).toMatchObject({
      encoderSha256: variant.sha256, encoderFile: variant.file, encoderBytes: variant.sizeBytes,
      bioimageioArtifact: variant.artifact, artifactId: variant.artifactId, weightsLicense: "CC-BY-4.0",
    });
    expect(credit.upstream.modelCheckpointUrl).toBe(variant.url);
    expect(credit.rawData.sharedSourcePngSha256).toBe(createHash("sha256").update(native).digest("hex"));
    expect(credit.prompt.boxXYXYInclusive).toEqual([532,493,823,995]);
    expect(credit.publisherReplay).toMatchObject({ comparedNativePixels: 4_143_404, differentMaskPixels: [0,0] });
    for (const file of ["original.webp", "overlay.webp", "thumbnail.webp", "prediction.png"]) {
      const bytes = readFileSync(resolve(root, file));
      expect(createHash("sha256").update(bytes).digest("hex")).toBe(credit.files[file].sha256);
      if (file.endsWith(".webp")) expect(dimensions(bytes)).toEqual(file === "thumbnail.webp" ? [480,300] : [1440,1080]);
    }
    sources.add(credit.files["original.webp"].sha256);
    overlays.add(credit.files["overlay.webp"].sha256);
    masks.add(credit.predictedLabelArraySha256);
  }
  expect(sources.size).toBe(1);
  expect(masks.size).toBe(3);
  expect(overlays.size).toBe(3);
});
