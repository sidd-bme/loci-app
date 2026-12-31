import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";
import { MODEL_LIBRARY_ENTRIES } from "../../shared/model-library";
import { histologyViews, readSpecialistJob, specialist } from "../../shared/specialists";
import { checkIntensityPlane } from "../CarePlanariaControls";
import { resolveResultPlaneOverlay } from "../result-plane-overlay";
import { BUNDLED_MODEL_ZOO_EXAMPLES, matchingPredictions } from "./examples";

const pairs = [
  ["stardist-2d-versatile-he", 86, 512, "808bbc953b27386b184f15850a43f787f327042c478b1102844e384c6da2d25e"],
  ["instanseg-brightfield-nuclei", 113, 232, "677054eca6b47e989f28f41fe6dc54fb08d1c97ac37ba331ca696301f82557d2"],
] as const;

it.each(pairs)("compares the %s prediction with the same original and its peer", (id, count, n, labels) => {
  const m = specialist(id);
  const entry = MODEL_LIBRARY_ENTRIES.find(e => e.id === id)!;
  const example = BUNDLED_MODEL_ZOO_EXAMPLES[id]!;
  expect(example.kind).toBe("prediction");
  expect(matchingPredictions(entry, example).map(p => p.label)).toEqual(["StarDist", "InstanSeg"]);
  const folder = resolve("src/renderer/model-zoo/examples", id);
  const c = JSON.parse(readFileSync(resolve(folder, "credit.json"), "utf8"));
  expect(c).toMatchObject({ imageLicense: "CC0-1.0", sourceSamples: "RGBA", cropYXHW: [256,256,512,512],
    sourcePixelArraySha256: "a227f186061f0d7f36a72c2ef28d0ce0feafefeca408892e97709851d96c092a",
    predictedInstanceCount: count, predictedLabelArraySha256: labels, modelArchiveSha256: m.sha256,
    predictionReceipt: { profile_id: id, version: m.version, archive_sha256: m.sha256,
      weights_sha256: c.modelWeightsSha256, input_sha256: c.sourcePixelArraySha256,
      grid: { working_shape_yx: [n,n], native_shape_yx: [512,512], spacing_yx_um: [10000/44185,10000/44185] },
      labels_sha256: labels, count, samples: ["R","G","B"], stain_inference: "none" } });
  for (const name of ["original.webp", "overlay.webp", "thumbnail.webp"]) {
    const file = readFileSync(resolve(folder, name));
    expect(createHash("sha256").update(file).digest("hex")).toBe(c.files[name].sha256);
    expect(file.toString("ascii", 8, 16)).toBe("WEBPVP8L");
    const size = file.readUInt32LE(21);
    expect([(size & 0x3fff) + 1, ((size >>> 14) & 0x3fff) + 1]).toEqual(name === "thumbnail.webp" ? [320,320] : [512,512]);
  }
});

// Run gallery_histology.py first. No external picture, script or model is loaded by this test.
const qa = process.env.LOCI_HISTOLOGY_STUDY_QA;
it.skipIf(!qa).each(pairs)("opens %s job and cold study views from the engine", (id, count) => {
  const read = (suffix: string) => JSON.parse(readFileSync(resolve(qa!, id + suffix + ".json"), "utf8"));
  const { job, source, result } = read("");
  const verify = (r: unknown) => readSpecialistJob({ job, result: r }, job.request.task_request, job.request_key, source);
  expect(verify(result)).toMatchObject({ object_count: count, measurement_channels: [] });
  for (const change of [{ specialist: { ...result.specialist, declared_stain: undefined } },
    { specialist: { ...result.specialist, working_shape_yx: [256,256] } }, { measurement_channels: [0] },
    { arrays: { ...result.arrays, rgb: { ...result.arrays.rgb, shape: [512,512] } } }])
    expect(() => verify({ ...result, ...change })).toThrow();
  for (const field of Object.keys(histologyViews) as (keyof typeof histologyViews)[]) {
    const view = read("." + field);
    expect(checkIntensityPlane(view, result, field)).toBe(field);
    for (const change of [{ measured: true }, { source_id: "fake" }, { revision_hash: "fake" }, { geometry: {} },
      { selection: { ...view.selection, t: 1 } }, { field: "raw" }])
      expect(() => checkIntensityPlane({ ...view, ...change }, result, field)).toThrow();
    const plane = { ...view, image: view.label_image ?? view.image, resultId: result.id, revisionHash: result.revision_hash };
    expect(resolveResultPlaneOverlay(source, result, plane, 1)).toMatchObject({
      ok: true, overlay: { left: 256, top: 256, width: 512, height: 512, opacity: 1 },
    });
    const shifted = { ...result, selection: { ...result.selection, x: 257 } };
    expect(resolveResultPlaneOverlay(source, shifted, plane).ok).toBe(false);
    const wrong = { ...result, specialist: { ...result.specialist, spacing_yx_um: [0.25, 0.25] } };
    expect(resolveResultPlaneOverlay(source, wrong, plane).ok).toBe(false);
  }
});
