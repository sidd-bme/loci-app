import { describe, expect, it } from "vitest";
import type { ResearchSelection, ResearchSource } from "./research-contracts";
import { assertSpecialistRequest, fitRegion, isRGBMap, isSpecialist, readSpecialistJob, regionIssue,
  nativeSpacingUm, specialist, specialistIds, specialistSourceIssue, specialistStatus, type SpecialistRequest } from "./specialists";

const s = { c: 0, t: 0, z: 0, y: 0, x: 0, width: 512, height: 512, level: 0 };
const source = (unit = "µm", step = 0.094, sample = "none", dtype = "uint16") => ({
  source_kind: "native", metadata: { axes: "TCZYX", selected_series: 0, sample_semantics: sample,
    channel_dtypes: [dtype], levels: [{ index: 0, calibration: { unit, axes: "YX", spacing: [step, step] },
      dimensions: { s: 1, t: 1, z: 256, c: 1, y: 4096, x: 4096 } }] },
}) as unknown as ResearchSource;
it("compares spacing in the model axis order without guessing missing Z calibration", () => {
  const field = source("nm", 100);
  expect(nativeSpacingUm(field, "YX")).toEqual([0.1, 0.1]);
  expect(nativeSpacingUm(field, "ZYX")).toBeNull();
  Object.assign(field.metadata.levels![0].calibration!, { axes: "ZYX", spacing: [500, 200, 100] });
  expect(nativeSpacingUm(field, "ZYX")).toEqual([0.5, 0.2, 0.1]);
  expect(nativeSpacingUm(field, "YX")).toEqual([0.2, 0.1]);
  Object.assign(field.metadata, { plane_positions: [0, 1, 3] });
  expect(nativeSpacingUm(field, "ZYX")).toBeNull();
  expect(nativeSpacingUm(field, "YX")).toEqual([0.2, 0.1]);
  expect(nativeSpacingUm(source("pixels"), "YX")).toBeNull();
});

const request: SpecialistRequest = { selection: s, model_id: "deepd3-8f-94nm", invert: false,
  source_id: "a".repeat(32), series: 0, source_sha256: "b".repeat(64) };

function rgbSource(step = 250) {
  const field = source("nm", step, "RGB", "uint8");
  field.metadata.axes = "TCZYXS";
  field.metadata.levels![0].dimensions.s = 3;
  return field;
}

describe("Pinned desktop image models", () => {
  it.each(specialistIds)("binds %s to a supported native region and exact download", id => {
    const m = specialist(id);
    const ok = { model_id: id, sha256: m.sha256, size_bytes: m.size_bytes,
      runtime_ready: true, platform_supported: true, model_ready: true, ready: true };
    expect(specialistStatus(id, ok)).toEqual(ok);
    expect(() => specialistStatus(id, { ...ok, sha256: "0".repeat(64) })).toThrow();
    expect(() => specialistStatus(id, { ...ok, model_ready: false })).toThrow();
    if (m.family === "painting") {
      expect(() => assertSpecialistRequest({ ...request, model_id: id })).toThrow();
      const field = source();
      const dims = field.metadata.levels![0].dimensions;
      Object.assign(dims, { x: 1080, y: 1080, z: 1, c: 5, t: 1 });
      field.metadata.series_count = 1;
      field.metadata.channel_dtypes = Array(5).fill("uint16");
      expect(specialistSourceIssue(m, field, s)).toBeNull();
      field.metadata.channel_dtypes![2] = "uint8";
      expect(specialistSourceIssue(m, field, s)).toMatch(/same type/);
      dims.c = 4;
      expect(specialistSourceIssue(m, field, s)).toMatch(/five-channel/);
      return;
    }
    if (m.family === "marker") {
      expect(() => assertSpecialistRequest({ ...request, model_id: id })).toThrow();
      const input = source("nm", 100, "none", "uint8");
      const dims = input.metadata.levels![0].dimensions;
      expect(specialistSourceIssue(m, input, s)).toMatch(/full 2D/);
      Object.assign(dims, { x: 256, y: 256, z: 1 });
      expect(specialistSourceIssue(m, input, s)).toBeNull();
      dims.y = 255;
      expect(specialistSourceIssue(m, input, s)).toMatch(/multiples of 32/);
      return;
    }
    if (m.family === "tracking") {
      expect(() => assertSpecialistRequest({ ...request, model_id: id })).toThrow();
      return;
    }
    const field = m.family === "histology" || isRGBMap(m) ? rgbSource() : source("nm", m.family === "myelin" ? 100 : 94, "none", m.dtypes[0]);
    if (m.family === "myelin") {
      const unequal = source("nm", 100, "none", "uint8");
      unequal.metadata.levels![0].calibration!.spacing[1] = 101;
      for (const wrong of [unequal, source("nm", 94, "none", "uint8"), source("px", 0.1, "none", "uint8")])
        expect(specialistSourceIssue(m, wrong, s)).toMatch(/0\.1 µm/);
    }
    if (m.family === "roots") {
      expect(specialistSourceIssue(m, field, s)).toMatch(/full rhizotron/);
      Object.assign(field.metadata.levels![0].dimensions, { x: 736, y: 552 });
      expect(regionIssue(m, { ...s, x: 1 })).toMatch(/full rhizotron/);
    }
    if (isRGBMap(m)) {
      expect(regionIssue(m, { ...s, c: 1 })).toMatch(/RGB/);
      const alpha = rgbSource();
      alpha.metadata.sample_semantics = "RGBA";
      alpha.metadata.levels![0].dimensions.s = 4;
      expect(specialistSourceIssue(m, alpha, s)).toMatch(/three samples/);
      if (m.family === "collagen") expect(specialistSourceIssue(m, rgbSource(0), s)).toMatch(/calibrated/);
    }
    if (m.family === "subcell") {
      expect(specialistSourceIssue(m, field, s)).toMatch(/regular Z stack/);
      field.metadata.levels![0].calibration = { axes: "ZYX", unit: "µm", spacing: [0.3, 0.1635, 0.1635] };
    }
    if (m.family === "phase") {
      expect(specialistSourceIssue(m, field, s)).toMatch(/720 × 576/);
      Object.assign(field.metadata.levels![0].dimensions, { x: 720, y: 576 });
      expect(regionIssue(m, { ...s, width: 720, height: 576, x: 1 })).toMatch(/full phase/);
    }
    if (m.family === "nafnet") {
      expect(regionIssue(m, { ...s, width: 241 })).toMatch(/divisible by 16/);
      expect(fitRegion(m, field, { ...s, width: 241, height: 227 })).toMatchObject({ width: 240, height: 224, x: 0, y: 1 });
    }
    if (m.family === "scratch") {
      expect(specialistSourceIssue(m, field, s)).toMatch(/full 2452/);
      Object.assign(field.metadata.levels![0].dimensions, { x: 2452, y: 2056 });
      expect(regionIssue(m, { ...s, width: 2452, height: 2056, x: 1 })).toMatch(/entire/);
    }
    const region = fitRegion(m, field, { ...s, x: 4050, y: 4050, z: 255, width: 46, height: 46 });
    expect(region.x + region.width).toBeLessThanOrEqual(4096);
    expect(region.y + region.height).toBeLessThanOrEqual(4096);
    expect(region.z_stop ?? region.z + 1).toBeLessThanOrEqual(256);
    expect(specialistSourceIssue(m, field, region)).toBeNull();
    expect(regionIssue(m, region)).toBeNull();
    const task = { ...request, selection: region, model_id: id,
      ...(m.family === "histology" ? { declared_stain: "hematoxylin-eosin" } : {}),
      ...(m.family === "enteric" ? { declared_specimen: "enteric-hu" } :
        id === "axon-bf-rat" ? { declared_specimen: "rat-osmium-brightfield" } :
        id === "scsplit-htlif24" ? { declared_specimen: "hela-microtubules-centromeres" } :
        id === "scsplit-htt24" ? { declared_specimen: "ferret-grasp65-sox2" } :
        m.family === "phase" ? { declared_specimen: "pancreatic-phase-contrast" } :
        m.family === "subcell" ? { declared_specimen: "tagged-fluorescence" } :
        m.family === "roots" ? { declared_specimen: "rhizotron-roots" } :
        m.family === "collagen" ? { declared_specimen: "liver-psr-40x" } : {}) };
    expect(() => assertSpecialistRequest({ ...task, declared_specimen: "unknown" })).toThrow();
    expect(() => assertSpecialistRequest(task)).not.toThrow();
    expect(() => assertSpecialistRequest({ ...task, url: m.url })).toThrow();
    expect(regionIssue(m, { ...region, level: 1 })).toBeTruthy();
    expect(regionIssue(m, { ...region, height: 1 })).toBeTruthy();
  });

  it("requires a declared preparation, original samples and a calibrated H&E region", () => {
    const m = specialist("instanseg-brightfield-nuclei");
    const task = { ...request, model_id: m.id };
    expect(() => assertSpecialistRequest(task)).toThrow(/Declare H&E/);
    expect(() => assertSpecialistRequest({ ...request, declared_stain: "hematoxylin-eosin" })).toThrow();
    for (const change of [{ declared_stain: "H&E" }, { invert: true }, { selection: { ...s, c: 1 } }])
      expect(() => assertSpecialistRequest({ ...task, declared_stain: "hematoxylin-eosin", ...change })).toThrow();
    for (const field of [source(), rgbSource(0), rgbSource(501), rgbSource(199), { ...rgbSource(), locator_state: "offline" }])
      expect(specialistSourceIssue(m, field as ResearchSource, s)).toBeTruthy();
    const field = rgbSource(200);
    expect(fitRegion(m, field, { ...s, width: 128, height: 128 })).toMatchObject({ width: 159, height: 159 });
    field.metadata.levels![0].calibration!.spacing = [200, 211];
    expect(specialistSourceIssue(m, field, s)).toMatch(/spacing/);
  });

  it("checks calibration without assuming that RGB or projections are raw channels", () => {
    const m = specialist(request.model_id);
    for (const [units, step] of [["µm", 0.094], ["μm", 0.094], ["nm", 94], ["um", 0.094]] as const)
      expect(specialistSourceIssue(m, source(units, step), s)).toBeNull();
    expect(specialistSourceIssue(m, source("µm", 0.188), s)).toMatch(/94 nm/);
    expect(specialistSourceIssue(m, source("um", 0.094, "rgb"), s)).toBeTruthy();
    expect(specialistSourceIssue(specialist("mitosegnet"), source(), s)).toMatch(/uint8/);
    expect(specialistSourceIssue(m, { ...source(), derivation: {} } as ResearchSource, s)).toBeTruthy();
    expect(isSpecialist("toString")).toBe(false);
    expect(() => assertSpecialistRequest({ ...request, invert: true })).toThrow();
  });

  it("only accepts the exact task, revision, registered fields and detector provenance", () => {
    const m = specialist(request.model_id);
    const id = "2".repeat(32);
    const job = { id: "1".repeat(32), result_ids: [id], request_key: "key", state: "succeeded",
      request: { task_request: request, source_id: request.source_id }, operation: "specialist_predict" };
    const array = { sha256: "a".repeat(64), shape: [512,512] };
    const raw = { measured: true, role: "original", unit: "native" };
    const prediction = { measured: false, role: "prediction", unit: "score" };
    const result = { ...request, schema: "loci.research-result/v1", kind: m.kind, id, revision_hash: "5".repeat(64),
      arrays: { raw: array, image: array, spine: array },
      intensity_layers: { raw, image: prediction, spine: prediction },
      specialist: { model_id: m.id, sha256: m.sha256, invert: false } };
    expect(readSpecialistJob({ job, result }, request, "key")).toBe(result);
    for (const invalid of [{ series: 1 }, { id: "3".repeat(32) }, { arrays: { image: array } },
       { intensity_layers: { raw, image: raw, spine: prediction } }, { selection: { ...s, z: 1 } as ResearchSelection }])
      expect(() => readSpecialistJob({ job, result: { ...result, ...invalid } }, request, "key")).toThrow();
    expect(readSpecialistJob({ job: { ...job, state: "cancelled", result_ids: [], cancel_requested: true } }, request, "key")).toBeNull();
  });
});
