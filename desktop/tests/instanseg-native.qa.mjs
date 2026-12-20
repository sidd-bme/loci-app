/**
 * Set LOCI_QA_INSTANSEG_PYTHON to Python with NumPy and tifffile.
 * Set LOCI_QA_INSTANSEG_ARCHIVE to the pinned ZIP for the local-picker journey.
 * --download instead uses the ordinary in-app GitHub download.
 * --cancel-first exercises cancellation against a fresh, uncached native run.
 * --fixture-preflight verifies only local input files, without launching Loci.
 * Packaged runs require LOCI_PACKAGED_APP, LOCI_QA_SOURCE_COMMIT and a new LOCI_QA_OUTPUT_ROOT.
 */
import { inspectNativePreview, compareNativePreview } from "./native-model-preview-qa.mjs";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { downloadFromZoo, installAtlasPickers, openAtlasAction } from "./model-atlas-qa-helpers.mjs";
import {
  close, dialogCalls, executableFile, fileIdentity, inside, launch, plainFile, waitForSavedStudyCopy, projectRoot,
  requiredPath, run, sha256,
} from "./research-model-workbench.qa.mjs";
import { fileMenuAction, waitForSnapshot } from "./workbench-qa-helpers.mjs";
import { resolvePackagedAppLayout } from "../../scripts/packaged-qa-platform.mjs";

const fixtureDir = path.resolve(import.meta.dirname, "../src/renderer/model-zoo/examples/instanseg-fluorescence");
const source = path.join(fixtureDir, "source-crop.tif");
const sourceHash = "b8f6449b0ead621eac704493ad4bb1f3e7406df5726cde1868867ba228a0d610";
const archiveHash = "d5289ce1c74bc33e72b60551782210a3842d23c820dee86103c9a4fae5f0526e";
const weightsHash = "636833d26b5afcc03bde1357b3e669cf015e91dd1edda863aa51c19eee986562";
const layers = ["nuclei", "cells"];
const selection = { t: 0, c: 0, z: 0, level: 0, x: 0, y: 0, width: 256, height: 256 };
const channels = [0, 1];
const download = process.argv.includes("--download");
const cancelFirst = process.argv.includes("--cancel-first");
const preflight = process.argv.includes("--fixture-preflight");
const archive = !download && (!preflight || process.env.LOCI_QA_INSTANSEG_ARCHIVE)
  ? requiredPath("LOCI_QA_INSTANSEG_ARCHIVE")
  : null;
const python = requiredPath("LOCI_QA_INSTANSEG_PYTHON");

await executableFile(python, "Independent fixture decoder");
await plainFile(source, "Published fluorescence crop");
assert.equal(await sha256(source), sourceHash);
if (archive) {
  await plainFile(archive, "Official InstanSeg model ZIP");
  const identity = await fileIdentity(archive);
  assert.equal(identity.sha256, archiveHash);
  assert.equal(identity.size_bytes, 19_173_946);
}
const oracle = await readOracle();
assert.equal(oracle.input_sha256, "508b050a873eb5a20bcd69e7a9e600c389494e845c8bb41826029fdd2dd64831");
assert.equal(oracle.nuclei.array_sha256, "0a9cbfac6cffd95cbd7773c393f6c3175b12b73853796bcc45cfdd19b24a4e8b");
assert.equal(oracle.cells.array_sha256, "ac24914fabd2ae3f42e3377d4cba3ede8df1eb5b4925dd443ff0d564959c670b");
assert.equal(oracle.nuclei.rows.length, 25);
assert.equal(oracle.cells.rows.length, 30);

if (preflight) {
  console.log(JSON.stringify({
    source_sha256: sourceHash,
    archive_verified: Boolean(archive),
    layer_array_sha256: Object.fromEntries(layers.map((layer) => [layer, oracle[layer].array_sha256])),
    objects: Object.fromEntries(layers.map((layer) => [layer, oracle[layer].rows.length])),
  }));
} else {
  await journey();
}

async function readOracle(savedLabels = []) {
  const { stdout } = await run(python, [
    "-B", path.join(import.meta.dirname, "instanseg-native-oracle.py"), fixtureDir, ...savedLabels,
  ], { timeout: 30_000 });
  return JSON.parse(stdout);
}

async function openResultRow(page, result) {
  const toggle = page.getByRole("button", { name: "Layers & results", exact: true });
  if (await toggle.getAttribute("aria-expanded") !== "true") await toggle.click();
  const resultRow = page.locator(`button[data-result-id="${result.id}"]`);
  await resultRow.click();
  await resultRow.and(page.locator('[aria-pressed="true"]')).waitFor();
}

async function verifyResult(page, result, sourceId, layer, pair) {
  assert.equal(result.kind, `instanseg-${layer}-2d`);
  assert.equal(result.instanseg_layer, layer);
  assert.deepEqual(result.instanseg_pair, pair);
  assert.equal(result.source_id, sourceId);
  assert.equal(result.source_sha256, sourceHash);
  assert.equal(result.object_count, oracle[layer].rows.length);
  assert.equal(result.schema, "loci.research-result/v1");
  assert.deepEqual(result.selection, selection);
  assert.deepEqual(result.arrays.labels.shape, [256, 256]);
  assert.equal(result.arrays.labels.dtype, "uint32");
  assert.match(result.arrays.labels.sha256, /^[a-f0-9]{64}$/);

  const record = await page.evaluate((result_id) =>
    window.lociResearch.execute("result", { result_id, offset: 0, limit: 100 }), result.id);
  assert.equal(record.result.revision_hash, result.revision_hash);
  assert.equal(record.total_rows, result.object_count);
  assert.deepEqual(record.provenance.selection, selection);
  assert.deepEqual(record.provenance.measurement_channels, channels);
  const receipt = record.provenance.instanseg;
  assert.equal(receipt.archive_sha256, archiveHash);
  assert.equal(receipt.weights_sha256, weightsHash);
  assert.equal(receipt.input_planes_sha256, oracle.input_sha256);
  assert.deepEqual(receipt.shape_cyx, [2, 256, 256]);
  assert.equal(receipt.runtime.device, "cpu");
  const cpuSuffix = process.platform === "win32" ? "+cpu" : "";
  assert.equal(receipt.runtime.versions.torch, "2.13.0" + cpuSuffix);
  assert.equal(receipt.runtime.versions.torchvision, "0.28.0" + cpuSuffix);
  assert.deepEqual(receipt.parameters.channel_percentile_windows, [[2, 124], [1, 137]]);
  assert.equal(receipt.parameters.acquisition_pixel_size_um, null);
  assert.equal(receipt.parameters.resampled_for_inference, false);
  assert.equal(receipt.cross_layer_id_equivalence, false);
  assert.equal(receipt.compartments[layer].sha256, oracle[layer].array_sha256);

  const rows = record.measurements.map((item) => {
    assert.equal(item.measure_unit, "pixel^2");
    assert.equal(item.measure, item.voxel_count);
    const sums = channels.map((channel) => {
      const matches = Object.keys(item.intensity).filter((name) => name.startsWith(`${channel + 1}: `));
      assert.equal(matches.length, 1);
      const values = item.intensity[matches[0]];
      assert.equal(values.mean, values.sum / item.voxel_count);
      return values.sum;
    });
    assert.equal(Object.keys(item.intensity).length, channels.length);
    return [item.label, item.voxel_count, ...sums];
  }).sort((a, b) => a[0] - b[0]);
  assert.deepEqual(rows, oracle[layer].rows);

  // Exercise label artifact loading in the worker after both the run and the restart.
  const view = await page.evaluate(async (result_id) => {
    const loaded = await window.lociResearch.execute("result_view", {
      result_id, axis: "z", index: 0, labels: true,
    });
    return {
      revision: loaded.revision_hash,
      shape: loaded.shape,
      has_labels: loaded.label_image?.startsWith("data:image/png;base64,"),
    };
  }, result.id);
  assert.deepEqual(view, { revision: result.revision_hash, shape: [256, 256], has_labels: true });
  return {
    id: result.id,
    revision_hash: result.revision_hash,
    kind: result.kind,
    pair,
    object_ids: rows.map((row) => row[0]),
    foreground_pixels: rows.reduce((sum, row) => sum + row[1], 0),
    raw_channel_sums: channels.map((channel) => rows.reduce((sum, row) => sum + row[channel + 2], 0)),
    labels_sha256: oracle[layer].array_sha256,
    labels_artifact_sha256: result.arrays.labels.sha256,
    receipt,
  };
}

async function journey() {
  const bundle = await fs.realpath(requiredPath("LOCI_PACKAGED_APP"));
  const requested = requiredPath("LOCI_QA_OUTPUT_ROOT");
  const output = path.join(await fs.realpath(path.dirname(requested)), path.basename(requested));
  assert.ok(!inside(bundle, output) && (
    !inside(projectRoot, output) || inside(path.join(projectRoot, ".loci/evidence"), output)
  ));
  const { executable: executablePath, resourcesDir: resources, worker, asar } =
    resolvePackagedAppLayout(bundle, { label: "InstanSeg packaged QA" });
  await plainFile(executablePath, "Packaged Loci", true);
  await plainFile(worker, "Packaged worker", true);
  await plainFile(asar, "Packaged app.asar");
  const build = JSON.parse(await fs.readFile(path.join(resources, "loci-build-identity.json"), "utf8"));
  assert.match(process.env.LOCI_QA_SOURCE_COMMIT ?? "", /^[a-f0-9]{7,40}$/);
  assert.equal(build.sourceRevision, process.env.LOCI_QA_SOURCE_COMMIT);
  assert.equal(build.sourceDirty, false);
  await fs.mkdir(output, { mode: 0o700 });
  const saved = path.join(output, "InstanSeg native.loci-study");
  const report = {
    status: "running",
    stage: "fresh app",
    build,
    model_setup: download ? "download" : "local ZIP",
    source_sha256: sourceHash,
    archive_sha256: archiveHash,
    asar_sha256: await sha256(asar),
    worker_sha256: await sha256(worker),
  };
  let app;

  async function start(profile, opens, savePath) {
    const launched = await launch(path.join(output, profile), [], { executablePath });
    app = launched.app;
    launched.page.setDefaultTimeout(60_000);
    await installAtlasPickers(app, opens, savePath);
    return launched.page;
  }

  try {
    const imageChooser = "Add microscopy or medical images";
    const modelChooser = "Choose InstanSeg fluorescence model archive";
    const openStudy = "Open research study";
    const page = await start("first-profile", [
      { title: imageChooser, file: source },
      ...(archive ? [{ title: modelChooser, file: archive }] : []),
    ], saved);
    await page.getByRole("button", { name: "Open images", exact: true }).click();
    const before = await waitForSnapshot(page, (state) => state?.sources.length === 1, "InstanSeg source");
    assert.equal(before.results.length, 0);
    const imported = before.sources[0];
    assert.equal(imported.sha256, sourceHash);
    assert.equal(imported.source_kind, "native");
    await page.locator(`[data-viewer-source="${imported.id}"][data-prepared="true"]`).waitFor();

    report.stage = "Install official model";
    const fromZoo = download && process.env.LOCI_QA_ZOO_DOWNLOAD === "1";
    await openAtlasAction(page, "instanseg-fluorescence", "Segment nuclei and cells", fromZoo ? async zoo => {
      report.catalog = await downloadFromZoo(page, zoo, output, { storage: /InstanSeg/ });
    } : undefined);
    const panel = page.getByRole("region", { name: "InstanSeg nuclei and cells", exact: true });
    await panel.getByText(/Acquisition pixel size is unknown|No physical XY pixel size/).waitFor();
    const predict = panel.getByRole("button", { name: "Run and save both label layers", exact: true });
    if (!fromZoo) {
      assert.equal(await predict.isEnabled(), false);
      await panel.getByRole("button", { name: download ? "Download model" : "Choose model ZIP…", exact: true }).click();
    }
    await panel.getByText("CPU runtime ready. InstanSeg model verified.", { exact: true }).waitFor({ timeout: 180_000 });
    const secondChannel = panel.getByRole("checkbox", { name: /^Channel 2(?:, .+)?$/ });
    assert.equal(await secondChannel.isChecked(), false);
    await secondChannel.check();

    report.preview = await inspectNativePreview(page,panel,"instanseg",output);
    report.stage = "Run paired native segmentation";
    if (cancelFirst) {
      await predict.click();
      const active = await waitForSnapshot(page, (state) =>
        state.jobs.some((job) => job.operation === "instanseg_segment" && job.state === "running"),
      "running InstanSeg job");
      const running = active.jobs.find((job) => job.operation === "instanseg_segment");
      assert.equal(running.request.source_id, imported.id);
      await panel.getByRole("button", { name: "Cancel segmentation", exact: true }).click();
      const stopped = await waitForSnapshot(page, (state) =>
        state.jobs.some((job) => job.id === running.id && job.state === "cancelled"),
      "cancelled InstanSeg job", 180_000);
      assert.equal(stopped.results.length, 0);
      report.cancelled_job = stopped.jobs.find((job) => job.id === running.id);
      assert.equal(report.cancelled_job.cancel_requested, true);
      assert.deepEqual(report.cancelled_job.result_ids, []);
    }

    await predict.click();
    const ready = await waitForSnapshot(page, (state) =>
      state.results.length === 2 && state.jobs.some((job) =>
        job.operation === "instanseg_segment" && job.state === "succeeded"),
    "completed InstanSeg pair", 300_000);
    const job = ready.jobs.find((item) => item.operation === "instanseg_segment" && item.state === "succeeded");
    assert.deepEqual(job.request.task_request.input_channels, channels);
    assert.deepEqual(job.request.task_request.selection, selection);
    assert.equal(job.request.source_id, imported.id);
    assert.equal(job.request.task_request.source_sha256, sourceHash);
    if (cancelFirst) assert.equal(job.request_hash, report.cancelled_job.request_hash);
    const results = layers.map((layer) => {
      const result = ready.results.find((item) => item.kind === `instanseg-${layer}-2d`);
      assert.ok(result);
      return result;
    });
    const pair = Object.fromEntries(layers.map((layer, index) => [layer, results[index].id]));
    assert.notEqual(pair.nuclei, pair.cells);
    assert.deepEqual(job.result_ids, [pair.nuclei, pair.cells]);
    report.results = [];
    for (const [index, result] of results.entries()) {
      report.results.push(await verifyResult(page, result, imported.id, layers[index], pair));
    }

    report.stage = "Inspect both label layers and save";
    const resultPanel = panel.getByRole("region", { name: "Saved InstanSeg pair", exact: true });
    await resultPanel.getByText("Saved 25 nuclear and 30 whole-cell instances.", { exact: true }).waitFor();
    const openCells = resultPanel.getByRole("button", { name: "Open whole-cell labels", exact: true });
    await resultPanel.getByRole("button", { name: "Open nuclear labels", exact: true }).waitFor();
    await openCells.click();
    await page.locator(`button[data-result-id="${pair.cells}"][aria-pressed="true"]`).waitFor({ state: "attached" });
    await page.screenshot({ path: path.join(output, "01-whole-cell-labels.png") });
    await openResultRow(page, results[0]);
    await page.screenshot({ path: path.join(output, "02-nuclear-labels.png") });
    const beforeSave = await page.evaluate(() => window.lociResearch.sessionState());
    await fileMenuAction(page, "Save study");
    await waitForSavedStudyCopy(page, saved, beforeSave);
    const artifacts = report.results.map((item) =>
      path.join(saved, "artifacts", item.labels_artifact_sha256 + ".npy"));
    for (const artifact of artifacts) await plainFile(artifact, "Saved InstanSeg label array");
    assert.deepEqual(await readOracle(artifacts), oracle);
    assert.deepEqual((await dialogCalls(app)).map(({ title }) => title),
      [imageChooser, ...(archive ? [modelChooser] : []), "Save research study as"]);
    report.preview.comparison = await compareNativePreview(python,"instanseg",saved,output,report.preview);
    await close(app);
    app = undefined;

    report.stage = "Cold reopen and verify both linked layers";
    const cold = await start("cold-profile", [{ title: openStudy, property: "openDirectory", file: saved }]);
    await cold.getByRole("button", { name: "Open study", exact: true }).click();
    const reopened = await waitForSnapshot(cold, (state) =>
      state?.project.project_id === before.project.project_id && state.results.length === 2,
    "cold-reopened InstanSeg pair");
    for (const [index, previous] of report.results.entries()) {
      const result = reopened.results.find((item) => item.id === previous.id);
      assert.ok(result);
      await openResultRow(cold, result);
      assert.deepEqual(await verifyResult(cold, result, imported.id, layers[index], pair), previous);
    }
    assert.deepEqual(reopened.jobs.find((item) => item.id === job.id), job);
    assert.deepEqual((await dialogCalls(app)).map(({ title }) => title), [openStudy]);
    assert.equal(await sha256(source), sourceHash);
    report.cold_reopened = true;
    report.status = "passed";
  } catch (failure) {
    report.status = "failed";
    report.error = String(failure);
    throw failure;
  } finally {
    await fs.writeFile(path.join(output, "report.json"), JSON.stringify(report, null, 2));
    if (app) await close(app);
  }
}
