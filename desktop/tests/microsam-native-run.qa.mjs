/**
 * LOCI_QA_MICROSAM_REFERENCE contains the official v3 vit_b.pt and the separate Meta
 * SAM replay's reference-dapi-mask.npy and reference-dapi-score.npy. The checked-in
 * 16-bit DAPI source.png supplies the raw pixels. LOCI_QA_MICROSAM_PYTHON must
 * resolve to an interpreter with Pillow and NumPy. --fixture-preflight opens no app.
 * A packaged run needs LOCI_PACKAGED_APP, LOCI_QA_SOURCE_COMMIT and a fresh
 * LOCI_QA_OUTPUT_ROOT. --cancel-first additionally exercises a running job.
 */
import { inspectNativePreview, compareNativePreview } from "./native-model-preview-qa.mjs";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { installAtlasPickers, openAtlasAction } from "./model-atlas-qa-helpers.mjs";
import {
  close, dialogCalls, executableFile, fileIdentity, inside, launch, plainFile, projectRoot,
  requiredPath, run, sha256, waitForSavedStudyCopy,
} from "./research-model-workbench.qa.mjs";
import { fileMenuAction, waitForSnapshot } from "./workbench-qa-helpers.mjs";

const reference = requiredPath("LOCI_QA_MICROSAM_REFERENCE");
const python = requiredPath("LOCI_QA_MICROSAM_PYTHON");
const model = "micro-sam-vit-b-lm";
const source = path.join(projectRoot, "desktop/src/renderer/model-zoo/examples", model, "source.png");
const weights = path.join(reference, "vit_b.pt");
const sourceSha = "aab4b392fb41704e30187c0a9fd64264e0a584764f5ba53760af8faeadab0381";
const weightsSha = "ffe862fa5b58d78375506041faf0eb3927ced5b5391e8be383e6d7ac07aed924";
const selection = { t: 0, c: 0, z: 0, level: 0, x: 0, y: 0, width: 1360, height: 1020 };
const box = [414, 820, 555, 995]; // Inclusive native XYXY pixel centres.
const operation = "microsam_segment";
const cancelFirst = process.argv.includes("--cancel-first");
const download = process.argv.includes("--download");

async function readOracle(study) {
  const { stdout } = await run(python, [
    "-I", path.join(projectRoot, "scripts/qa/verify_microsam_native.py"), "--source", source, "--reference", reference,
    ...(study ? ["--study", study] : []),
  ], { timeout: 30_000 });
  return JSON.parse(stdout);
}

await executableFile(python, "Independent DAPI and NPY decoder");
await plainFile(source, "Original scalar DAPI plane");
await plainFile(weights, "Official diplomatic-bug v3 checkpoint");
const identity = await fileIdentity(weights);
assert.equal(identity.size_bytes, 375_023_499);
assert.equal(identity.sha256, weightsSha);
const oracle = await readOracle();
assert.equal(oracle.source_file_sha256, sourceSha);
if (process.argv.includes("--fixture-preflight")) {
  console.log(JSON.stringify({ weights_sha256: weightsSha, ...oracle }));
} else {
  await journey();
}

async function inspectRecord(page, result, sourceId) {
  assert.equal(result.source_id, sourceId);
  assert.equal(result.source_sha256, sourceSha);
  assert.equal(result.schema, "loci.research-result/v1");
  assert.equal(result.kind, "microsam-box-2d");
  assert.equal(result.object_count, 1);
  assert.deepEqual(result.selection, selection);
  const record = await page.evaluate(id => window.lociResearch.execute("result", {
    result_id: id, offset: 0, limit: 10,
  }), result.id);
  assert.equal(record.result.revision_hash, result.revision_hash);
  const p = record.provenance;
  assert.equal(p.series, 0);
  assert.deepEqual(p.selection, selection);
  assert.deepEqual(p.measurement_channels, [0]);
  assert.equal(p.measurement_basis, "raw-selected-channel-values-on-result-grid");
  assert.deepEqual(p.box_xyxy, box);
  const receipt = p.microsam;
  assert.deepEqual(receipt, result.microsam);
  assert.equal(receipt.weights_sha256, weightsSha);
  assert.equal(receipt.model, model);
  assert.equal(receipt.bioimageio_artifact, "diplomatic-bug/v3");
  assert.equal(receipt.registry_xxh128, "fe9252a29f3f4ea53c15a06de471e186");
  assert.equal(receipt.source_sha256, oracle.raw_sha256);
  assert.equal(receipt.mask_sha256, oracle.mask_sha256);
  assert.equal(receipt.predicted_iou, oracle.score);
  assert.equal(receipt.foreground_pixels, oracle.row.voxel_count);
  assert.deepEqual(receipt.prompt, { kind: "box", frame: "zero-based native pixel centres", xyxy: box });
  assert.equal(receipt.runtime.device, "cpu");
  assert.equal(record.total_rows, 1);
  assert.equal(record.measurements.length, 1);
  const [row] = record.measurements;
  for (const key of ["label", "voxel_count", "measure", "measure_unit", "bbox_start", "bbox_stop_exclusive", "centroid_index"]) {
    assert.deepEqual(row[key], oracle.row[key]);
  }
  assert.deepEqual(Object.keys(row.intensity), ["1: Channel 1"]);
  assert.equal(row.intensity["1: Channel 1"].sum, oracle.row.intensity["1: Channel 1"].sum);
  for (const [key, dtype] of [["labels", "uint32"], ["image", "uint16"]]) {
    assert.deepEqual(result.arrays[key].shape, [1020,1360]);
    assert.equal(result.arrays[key].dtype, dtype);
    assert.match(result.arrays[key].sha256, /^[0-9a-f]{64}$/);
  }
  return { id: result.id, revision_hash: result.revision_hash, arrays: result.arrays, receipt, row };
}

async function waitForOverlay(page, result, sourceId) {
  const overlay = page.locator(`[data-viewer-source="${sourceId}"][data-result-overlay="${result.id}:${result.revision_hash}"]`);
  await overlay.waitFor({ state: "visible" });
}

async function journey() {
  const bundle = await fs.realpath(requiredPath("LOCI_PACKAGED_APP"));
  const requested = requiredPath("LOCI_QA_OUTPUT_ROOT");
  const output = path.join(await fs.realpath(path.dirname(requested)), path.basename(requested));
  assert.ok(!inside(bundle, output) && !inside(reference, output));
  assert.ok(!inside(projectRoot, output) || inside(path.join(projectRoot, ".loci/evidence"), output));
  const resources = path.join(bundle, "Contents/Resources");
  const build = JSON.parse(await fs.readFile(path.join(resources, "loci-build-identity.json"), "utf8"));
  assert.match(process.env.LOCI_QA_SOURCE_COMMIT ?? "", /^[0-9a-f]{7,40}$/);
  assert.equal(build.sourceRevision, process.env.LOCI_QA_SOURCE_COMMIT);
  assert.equal(build.sourceDirty, false);
  await fs.mkdir(output, { mode: 0o700 });
  const saved = path.join(output, "Native DAPI box.loci-study");
  const report = {
    status: "running", stage: "launch", build, source_sha256: sourceSha, weights_sha256: weightsSha, box_xyxy: box,
    checkpoint_setup: download ? "in-app download" : "local file selection",
    asar_sha256: await sha256(path.join(resources, "app.asar")), worker_sha256: await sha256(path.join(resources, "loci-engine/loci-engine")),
  };
  const add = "Add microscopy or medical images", choose = "Choose µSAM checkpoint", open = "Open research study";
  let app;
  async function start(profile, pickers, savePath) {
    const launched = await launch(path.join(output, profile), [], { executablePath: path.join(bundle, "Contents/MacOS/Loci") });
    app = launched.app;
    launched.page.setDefaultTimeout(60_000);
    await installAtlasPickers(app, pickers, savePath);
    return launched.page;
  }
  try {
    const pickers = [{ title: add, file: source }];
    if (!download) pickers.push({ title: choose, file: weights });
    const page = await start("first-profile", pickers, saved);
    await page.getByRole("button", { name: "Open images", exact: true }).click();
    const before = await waitForSnapshot(page, s => s?.sources.length === 1, "original 16-bit DAPI plane");
    const [src] = before.sources;
    assert.equal(src.source_kind, "native");
    assert.equal(src.sha256, sourceSha);
    assert.equal(src.metadata.selected_series, 0);
    assert.deepEqual(src.metadata.channel_dtypes, ["uint16"]);
    assert.deepEqual(before.results, []);
    await page.locator(`[data-viewer-source="${src.id}"][data-prepared="true"]`).waitFor();
    report.stage = "Open Model Zoo and install the official checkpoint";
    await openAtlasAction(page, model, "Segment with a box");
    const panel = page.getByRole("region", { name: "µSAM box prompt", exact: true });
    await panel.getByText(/Channel 1.*Z 1, T 1/).waitFor();
    const predict = panel.getByRole("button", { name: "Run box prompt", exact: true });
    assert.equal(await predict.isEnabled(), false);
    await panel.getByRole("button", { name: download ? "Download checkpoint (375 MB)" : "Choose checkpoint", exact: true }).click();
    await panel.getByText("Light microscopy checkpoint ready.", { exact: true }).waitFor({ timeout: download ? 300_000 : 120_000 });
    assert.equal(await predict.isEnabled(), false);

    report.stage = "Choose the frozen native XYXY box";
    await panel.getByText("Enter box coordinates", { exact: true }).click();
    for (const [i, name] of ["X start", "Y start", "X end", "Y end"].entries()) {
      await panel.getByLabel(name, { exact: true }).fill(String(box[i]));
    }
    await panel.getByRole("button", { name: "Apply box", exact: true }).click();
    await panel.getByText("XYXY [414, 820, 555, 995], zero-based pixel centres", { exact: true }).waitFor();
    await page.screenshot({ path: path.join(output, "01-box-on-source.png") });
    const taskRequest = { source_id: src.id, source_sha256: sourceSha, selection, box_xyxy: box };
    const request = { source_id: src.id, task_request: taskRequest };
    report.preview = await inspectNativePreview(page,panel,"microsam",output);
    if (cancelFirst) {
      report.stage = "Cancel the first running box prompt";
      await predict.click();
      const active = await waitForSnapshot(page, s => s?.jobs.some(j => j.operation === operation && j.state === "running"), "running µSAM box prompt");
      const job = active.jobs.find(j => j.operation === operation && j.state === "running");
      assert.deepEqual(job.request, request);
      await panel.getByRole("button", { name: "Cancel box prompt", exact: true }).click();
      const stopped = await waitForSnapshot(page, s => s?.jobs.some(j => j.id === job.id && j.state === "cancelled"), "cancelled µSAM job", 120_000);
      report.cancelled_job = stopped.jobs.find(j => j.id === job.id);
      assert.equal(report.cancelled_job.cancel_requested, true);
      assert.deepEqual(report.cancelled_job.result_ids, []);
      assert.deepEqual(stopped.results, []);
      await panel.getByText("Box prompt cancelled.", { exact: true }).waitFor();
    }
    report.stage = "Run and inspect the native mask";
    await predict.click();
    const after = await waitForSnapshot(page, s => s?.results.length === 1 && s.jobs.some(j => j.operation === operation && j.state === "succeeded"), "saved µSAM mask", 180_000);
    const [result] = after.results;
    report.job = after.jobs.find(j => j.operation === operation && j.state === "succeeded");
    assert.deepEqual(report.job.request, request);
    assert.deepEqual(report.job.result_ids, [result.id]);
    assert.match(report.job.request_key, /^microsam-run:[a-f0-9-]{36}$/);
    if (cancelFirst) {
      assert.equal(report.job.request_hash, report.cancelled_job.request_hash);
      assert.notEqual(report.job.request_key, report.cancelled_job.request_key);
    }
    await panel.getByRole("button", { name: "Open saved mask", exact: true }).click();
    await waitForOverlay(page, result, src.id);
    report.result = await inspectRecord(page, result, src.id);
    await page.screenshot({ path: path.join(output, "02-saved-mask.png") });
    report.stage = "Save study and compare every retained pixel";
    const session = await page.evaluate(() => window.lociResearch.sessionState());
    await fileMenuAction(page, "Save study");
    await waitForSavedStudyCopy(page, saved, session);
    report.preview.comparison = await compareNativePreview(python,"microsam",saved,output,report.preview);
    report.saved = (await readOracle(saved)).study;
    assert.equal(report.saved.id, result.id);
    assert.equal(report.saved.revision_hash, result.revision_hash);
    assert.deepEqual(report.saved.arrays, result.arrays);
    assert.deepEqual((await dialogCalls(app)).map(c => c.title), [...pickers.map(p => p.title), "Save research study as"]);
    await close(app);
    app = undefined;

    report.stage = "Cold reopen from another app profile";
    const cold = await start("cold-profile", [{ title: open, property: "openDirectory", file: saved }]);
    await cold.getByRole("button", { name: "Open study", exact: true }).click();
    const reopened = await waitForSnapshot(cold, s => s?.project.project_id === before.project.project_id && s.results.length === 1, "cold-reopened DAPI study");
    const [restored] = reopened.results;
    const savedSelection = reopened.selections.find(item => item.id === src.id);
    assert.equal(savedSelection?.data?.result_id, result.id);
    assert.equal(savedSelection?.data?.revision_hash, result.revision_hash);
    const layers = cold.getByRole("button", { name: "Layers & results", exact: true });
    if (await layers.getAttribute("aria-expanded") !== "true") await layers.click();
    await cold.locator(`button[data-result-id="${restored.id}"]`).click();
    await waitForOverlay(cold, restored, src.id);
    assert.deepEqual(await inspectRecord(cold, restored, src.id), report.result);
    assert.deepEqual(reopened.jobs.filter(j => j.operation === operation), after.jobs.filter(j => j.operation === operation));
    assert.deepEqual((await dialogCalls(app)).map(c => c.title), [open]);
    assert.equal(await sha256(source), sourceSha);
    report.cold_reopened = true;
    report.status = "passed";
  } catch (error) {
    report.status = "failed";
    report.error = String(error);
    throw error;
  } finally {
    await fs.writeFile(path.join(output, "report.json"), JSON.stringify(report, null, 2));
    if (app) await close(app);
  }
}
