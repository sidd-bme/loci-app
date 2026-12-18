/**
 * With the public N590 evidence available locally, first prepare its calibrated context with
 * scripts/qa/verify_plantseg_native.py --reference DIR --context NEW.ome.tif --prepare.
 * Set LOCI_QA_PLANTSEG_REFERENCE, LOCI_QA_PLANTSEG_CONTEXT, LOCI_QA_PLANTSEG_PYTHON and
 * LOCI_QA_PLANTSEG_RUNTIME. --fixture-preflight verifies the fixtures without launching Loci.
 * A packaged journey also needs LOCI_PACKAGED_APP, LOCI_QA_SOURCE_COMMIT and a new
 * LOCI_QA_OUTPUT_ROOT. It exercises the OS pickers, active cancellation, retry, 3D inspection,
 * save and cold reopen. Public image files and prediction outputs stay outside the repo.
 */
import { optionalRuntimeBytes, optionalRuntimePython, resolvePackagedAppLayout } from "../../scripts/packaged-qa-platform.mjs";
import { inspectNativePreview, compareNativePreview } from "./native-model-preview-qa.mjs";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { installAtlasPickers, openAtlasAction } from "./model-atlas-qa-helpers.mjs";
import {
  close,
  dialogCalls,
  executableFile,
  fileIdentity,
  inside,
  launch,
  plainDirectory,
  plainFile,
  projectRoot,
  requiredPath,
  run,
  sha256,
  waitForSavedStudyCopy,
} from "./research-model-workbench.qa.mjs";
import { fileMenuAction, waitForSnapshot } from "./workbench-qa-helpers.mjs";

const reference = requiredPath("LOCI_QA_PLANTSEG_REFERENCE");
const source = requiredPath("LOCI_QA_PLANTSEG_CONTEXT");
const python = requiredPath("LOCI_QA_PLANTSEG_PYTHON");
const managedInstall = process.argv.includes("--managed-install");
const runtime = managedInstall ? null : requiredPath("LOCI_QA_PLANTSEG_RUNTIME");
const weights = path.join(reference, "ds1x.pytorch");
const weightsHash = "9fd5bdb05f01b6eb284c2aac278570a5563dab5c2356d044a95e4c2df179d308";
const sourceHash = "7c5cd5b99d126e86ed4b5ffaa6f6c42a10d1314fa4f10c78d8602f96fa75b8b6";
const operation = "plantseg_segment",
  model = "plantseg-ovules-ds1x";
const crop = { t: 0, c: 0, level: 0, z: 8, z_stop: 56, x: 8, y: 8, width: 96, height: 96 };
const context = { t: 0, c: 0, level: 0, z: 0, z_stop: 64, x: 0, y: 0, width: 112, height: 112 };

await executableFile(python, "Independent N590 reader");
if (!managedInstall) {
  await plainDirectory(runtime, "Selected decoder environment");
  await executableFile(optionalRuntimePython(runtime), "Selected decoder interpreter");
}
await plainFile(source, "N590 native context");
await plainFile(weights, "PlantSeg checkpoint");
assert.equal(await sha256(source), sourceHash);
assert.equal(await sha256(weights), weightsHash);
const oracle = await readOracle();
assert.equal(oracle.source_sha256, sourceHash);
assert.equal(oracle.label_voxels, 442368);
assert.equal(oracle.rows.length, 38);
assert.equal(oracle.crop_boundary_cells, 33);

if (process.argv.includes("--fixture-preflight")) {
  console.log(
    JSON.stringify(
      {
        source_sha256: sourceHash,
        weights_sha256: weightsHash,
        labels_sha256: oracle.labels_sha256,
        context_zyx: oracle.source_context_zyx,
        label_voxels: oracle.label_voxels,
        object_count: oracle.rows.length,
        crop_boundary_cells: oracle.crop_boundary_cells,
      },
      null,
      2,
    ),
  );
} else {
  await journey();
}

async function readOracle(study) {
  const args = [
    path.join(projectRoot, "scripts/qa/verify_plantseg_native.py"),
    "--reference",
    reference,
    "--context",
    source,
  ];
  if (study) args.push("--study", study);
  const { stdout } = await run(python, args, { maxBuffer: 1024 * 1024 });
  return JSON.parse(stdout);
}

function near(actual, expected) {
  assert.ok(
    Number.isFinite(actual) && Math.abs(actual - expected) <= 1e-9,
    `Expected ${expected}, received ${actual}`,
  );
}

async function verifyResult(page, result, sourceId) {
  assert.equal(result.kind, "plantseg-cells-3d");
  assert.equal(result.schema, "loci.research-result/v1");
  assert.equal(result.source_id, sourceId);
  assert.equal(result.source_sha256, sourceHash);
  assert.equal(result.object_count, 38);
  assert.deepEqual(result.selection, crop);
  assert.equal(result.plantseg.model_id, model);
  assert.equal(result.plantseg.crop_boundary_object_count, oracle.crop_boundary_cells);
  assert.deepEqual(result.plantseg.halo_zyx, [
    [8, 8],
    [8, 8],
    [8, 8],
  ]);
  assert.deepEqual(result.arrays.labels.shape, [48, 96, 96]);
  assert.deepEqual(result.arrays.image.shape, [48, 96, 96]);
  assert.equal(result.arrays.labels.dtype, "uint32");
  assert.equal(result.arrays.image.dtype, "uint8");
  const record = await page.evaluate(
    (result_id) => window.lociResearch.execute("result", { result_id, offset: 0, limit: 100 }),
    result.id,
  );
  assert.equal(record.result.revision_hash, result.revision_hash);
  assert.equal(record.total_rows, 38);
  assert.equal(record.measurements.length, 38);
  const p = record.provenance,
    decoder = p.plantseg.decoder;
  assert.deepEqual(p.selection, crop);
  assert.deepEqual(p.plantseg.context_selection, context);
  assert.deepEqual(p.measurement_channels, [0]);
  assert.equal(p.plantseg.measurements_scope, "analysis-crop-only");
  assert.deepEqual(decoder.crop_in_context_zyx, oracle.crop_in_context_zyx);
  assert.equal(decoder.boundary.model, "confocal_3D_unet_ovules_ds1x");
  assert.equal(decoder.boundary.weights_sha256, weightsHash);
  assert.deepEqual(decoder.boundary.grid.spacing_zyx_um, oracle.spacing_zyx_um);
  assert.deepEqual(decoder.boundary.grid.native_shape_zyx, [64, 112, 112]);
  assert.equal(decoder.boundary.raw_sha256, oracle.context_raw_sha256);
  assert.equal(decoder.raw_crop_sha256, oracle.crop_raw_sha256);
  assert.equal(decoder.labels_sha256, oracle.labels_sha256);
  assert.equal(decoder.object_count, 38);
  for (const [index, row] of record.measurements.entries()) {
    const expected = oracle.rows[index];
    assert.equal(row.label, expected.label);
    assert.equal(row.voxel_count, expected.voxel_count);
    assert.equal(row.measure_unit, "um^3");
    near(row.measure, expected.volume_um3);
    assert.deepEqual(row.bbox_start, expected.bbox_start);
    assert.deepEqual(row.bbox_stop_exclusive, expected.bbox_stop_exclusive);
    assert.equal(row.touches_crop_border, expected.touches_crop_border);
    assert.deepEqual(Object.keys(row.intensity), ["1: Cell-wall signal"]);
    const raw = row.intensity["1: Cell-wall signal"];
    for (const [key, value] of Object.entries(expected.raw)) near(raw[key], value);
    for (const key of ["centroid_index", "centroid_world_xyz", "principal_rms_radii"]) {
      assert.equal(row[key].length, 3);
      row[key].forEach((value, axis) => near(value, expected[key][axis]));
    }
    near(row.nearest_centroid_distance, expected.nearest_centroid_distance);
  }
  // Demand the immutable label overlay from the worker in both processes.
  const view = await page.evaluate(async (result_id) => {
    const field = await window.lociResearch.execute("result_view", {
      result_id,
      axis: "z",
      index: 24,
      labels: true,
    });
    return {
      revision: field.revision_hash,
      hasLabels: field.label_image?.startsWith("data:image/png;base64,"),
    };
  }, result.id);
  assert.deepEqual(view, { revision: result.revision_hash, hasLabels: true });
  return {
    id: result.id,
    revision_hash: result.revision_hash,
    labels: result.arrays.labels,
    image: result.arrays.image,
    job_id: p.job_id,
    source_id: sourceId,
    decoder,
    object_count: record.total_rows,
    crop_boundary_cells: result.plantseg.crop_boundary_object_count,
  };
}

async function terminal(page, id, expected) {
  const state = await waitForSnapshot(
    page,
    (snapshot) => {
      const job = snapshot?.jobs.find((j) => j.id === id);
      if (job && ["failed", "cancelled", "succeeded"].includes(job.state) && job.state !== expected)
        throw new Error(`PlantSeg job ${job.id} ${job.state}: ${JSON.stringify(job.error ?? "")}`);
      return job?.state === expected;
    },
    `${expected} PlantSeg job`,
    360_000,
  );
  return { snapshot: state, job: state.jobs.find((j) => j.id === id) };
}

async function running(page, previous, request) {
  const state = await waitForSnapshot(
    page,
    (snapshot) => {
      const job = snapshot?.jobs.find((j) => j.operation === operation && j.id !== previous);
      if (job?.state === "failed") throw new Error(`PlantSeg failed at launch: ${JSON.stringify(job.error)}`);
      return job?.state === "running";
    },
    "running PlantSeg job",
    60_000,
  );
  const job = state.jobs.find((j) => j.operation === operation && j.id !== previous);
  assert.deepEqual(job.request.task_request, request);
  assert.equal(job.cancel_requested, false);
  return job;
}

async function journey() {
  const bundle = await fs.realpath(requiredPath("LOCI_PACKAGED_APP"));
  const requested = requiredPath("LOCI_QA_OUTPUT_ROOT");
  const output = path.join(await fs.realpath(path.dirname(requested)), path.basename(requested));
  assert.ok(
    !inside(bundle, output) &&
      !inside(reference, output) &&
      (!inside(projectRoot, output) || inside(path.join(projectRoot, ".loci/evidence"), output)),
  );
  const { executable: executablePath, resourcesDir: resources, worker } = resolvePackagedAppLayout(bundle);
  const build = JSON.parse(await fs.readFile(path.join(resources, "loci-build-identity.json"), "utf8"));
  assert.match(process.env.LOCI_QA_SOURCE_COMMIT ?? "", /^[a-f0-9]{7,40}$/);
  assert.equal(build.sourceRevision, process.env.LOCI_QA_SOURCE_COMMIT);
  assert.equal(build.sourceDirty, false);
  await fs.mkdir(output, { mode: 0o700 });
  const saved = path.join(output, "Native PlantSeg N590.loci-study");
  const report = {
    status: "running",
    stage: "open N590",
    build,
    source_sha256: sourceHash,
    study_directory: saved,
    asar_sha256: await sha256(path.join(resources, "app.asar")),
    worker_sha256: await sha256(worker),
  };
  const add = "Add microscopy or medical images",
    chooseRuntime = "Choose PlantSeg CPU environment";
  const chooseWeights = "Choose PlantSeg checkpoint",
    openStudy = "Open research study";
  let app;
  async function start(profile, pickers, savePath) {
    const launched = await launch(path.join(output, profile), [], { executablePath });
    app = launched.app;
    launched.page.setDefaultTimeout(60_000);
    await installAtlasPickers(app, pickers, savePath);
    return launched.page;
  }
  try {
    const page = await start(
      "first-profile",
      managedInstall ? [{ title: add, file: source }] : [
        { title: add, file: source },
        { title: chooseRuntime, property: "openDirectory", file: runtime },
        { title: chooseWeights, file: weights },
      ],
      saved,
    );
    await page.getByRole("button", { name: "Open images", exact: true }).click();
    const initial = await waitForSnapshot(page, (s) => s?.sources.length === 1, "N590 source");
    const sourceId = initial.sources[0].id;
    assert.equal(initial.sources[0].sha256, sourceHash);
    const request = { source_id: sourceId, source_sha256: sourceHash, series: 0, selection: crop };
    await page.locator(`[data-viewer-source="${sourceId}"][data-prepared="true"]`).waitFor();
    report.stage = "choose PlantSeg and local setup";
    await openAtlasAction(page, model, "Segment 3D plant cells");
    const panel = page.getByRole("region", { name: "PlantSeg 3D plant cells", exact: true });
    const predict = panel.getByRole("button", { name: "Run and save cell labels", exact: true });
    const missing = {
      model_id: model,
      platform_supported: true,
      ready: false,
      runtime_ready: false,
      model_ready: false,
    };
    assert.deepEqual(await page.evaluate(() => window.lociResearch.plantsegStatus()), missing);
    await panel.getByRole("button", { name: "Use central crop", exact: true }).click();
    await panel.getByText("X 9–104, Y 9–104, Z 9–56 (1-based)", { exact: true }).waitFor();
    assert.equal(await predict.isEnabled(), false);
    const ready = panel.getByText("CPU decoder and ovule checkpoint ready.", { exact: true });
    if (managedInstall) {
      report.stage = "Install the PlantSeg decoder and weights";
      const approve = panel.getByRole("button", { name: "Download and install", exact: true });
      const failure = panel.getByRole("alert");
      await approve.or(failure).first().waitFor();
      assert.deepEqual(await failure.allTextContents(), []);
      const bytes = optionalRuntimeBytes("plantseg") + 16_345_313;
      const summary = await panel.getByText(/download \(.+ CPU decoder \+ .+ checkpoint\)/u).innerText();
      const size = await page.evaluate(n => (n / 1_000_000).toLocaleString(undefined, { maximumFractionDigits: 1 }), bytes);
      assert.ok(summary.includes(`${size} MB`), summary);
      assert.ok(await approve.isEnabled(), await panel.innerText());
      assert.deepEqual(await page.evaluate(() => window.lociResearch.plantsegStatus()), missing);
      assert.equal(await page.evaluate(() => window.lociResearch.plantsegInstallProgress()), null);
      await approve.click();
      await ready.or(failure).first().waitFor({ timeout: 600_000 });
      assert.deepEqual(await failure.allTextContents(), []);
      report.installation = { mode: "managed", bytes, displayed: summary };
    } else {
      await panel.getByRole("button", { name: "Choose CPU environment…", exact: true }).click();
      await panel.getByText("CPU decoder registered", { exact: true }).waitFor({ timeout: 120_000 });
      await panel.getByRole("button", { name: "Choose checkpoint file…", exact: true }).click();
    }
    await ready.waitFor();
    assert.deepEqual(await page.evaluate(() => window.lociResearch.plantsegStatus()),
      { ...missing, runtime_ready: true, model_ready: true, ready: true });
    await predict.and(panel.locator("button:enabled")).waitFor();
    report.stage = "cancel an active native job";
    await predict.click();
    const first = await running(page, null, request);
    await panel.getByRole("button", { name: "Cancel segmentation", exact: true }).click();
    const stopped = await terminal(page, first.id, "cancelled");
    assert.equal(stopped.job.cancel_requested, true);
    assert.deepEqual(stopped.job.result_ids, []);
    assert.equal(stopped.snapshot.project.counts.results, 0);
    assert.deepEqual(stopped.snapshot.results, []);
    report.cancelled_job = stopped.job;
    report.stage = "retry and inspect native labels";
    report.preview = await inspectNativePreview(page,panel,"plantseg",output);
    await predict.click();
    const next = await running(page, first.id, request);
    const done = await terminal(page, next.id, "succeeded");
    assert.deepEqual(
      done.snapshot.jobs
        .filter((j) => j.operation === operation)
        .map((j) => j.id)
        .sort(),
      [first.id, next.id].sort(),
    );
    assert.equal(done.snapshot.results.length, 1);
    const result = done.snapshot.results[0];
    assert.deepEqual(done.job.result_ids, [result.id]);
    assert.equal(done.job.request_hash, stopped.job.request_hash);
    report.result = await verifyResult(page, result, sourceId);
    assert.equal(report.result.job_id, next.id);
    await panel.getByRole("button", { name: "Open 3D labels", exact: true }).click();
    const controls = page.getByRole("region", { name: "Volume labels and selection", exact: true });
    const visible = controls.getByRole("checkbox", { name: "Labels", exact: true });
    await visible.waitFor();
    await page.waitForFunction(
      () => document.querySelector(".volume-workspace-toggle input")?.disabled === false,
    );
    assert.match(await controls.innerText(), new RegExp(result.revision_hash.slice(0, 8)));
    await page.screenshot({ path: path.join(output, "01-native-3d-labels.png") });
    const session = await page.evaluate(() => window.lociResearch.sessionState());
    report.stage = "save exact study";
    await fileMenuAction(page, "Save study");
    await waitForSavedStudyCopy(page, saved, session);
    assert.deepEqual(
      (await dialogCalls(app)).map((c) => c.title),
      managedInstall ? [add, "Save research study as"] : [add, chooseRuntime, chooseWeights, "Save research study as"],
    );
    report.preview.comparison = await compareNativePreview(python,"plantseg",saved,output,report.preview);
    await close(app);
    app = undefined;
    report.independent_saved = (await readOracle(saved)).saved;
    assert.equal(report.independent_saved.id, result.id);
    assert.equal(report.independent_saved.revision_hash, result.revision_hash);
    report.stage = "cold reopen the saved numerical result";
    const cold = await start("cold-profile", [{ title: openStudy, property: "openDirectory", file: saved }]);
    await cold.getByRole("button", { name: "Open study", exact: true }).click();
    const reopened = await waitForSnapshot(
      cold,
      (s) =>
        s?.project.project_id === initial.project.project_id &&
        s.sources.length === 1 &&
        s.results.length === 1,
      "saved PlantSeg study",
    );
    assert.equal(reopened.sources[0].sha256, sourceHash);
    assert.deepEqual(
      reopened.jobs.find((j) => j.id === first.id),
      stopped.job,
    );
    assert.deepEqual(
      reopened.jobs.find((j) => j.id === next.id),
      done.job,
    );
    const toggle = cold.getByRole("button", { name: "Layers & results", exact: true });
    if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
    const row = cold.locator(`button[data-result-id="${result.id}"]`);
    await row.click();
    await row.and(cold.locator('[aria-pressed="true"]')).waitFor();
    assert.deepEqual(await verifyResult(cold, reopened.results[0], sourceId), report.result);
    assert.deepEqual(await cold.evaluate(() => window.lociResearch.plantsegStatus()), missing);
    assert.deepEqual(
      (await dialogCalls(app)).map((c) => c.title),
      [openStudy],
    );
    assert.equal((await fileIdentity(source)).sha256, sourceHash);
    report.cold_reopened = true;
    report.status = "passed";
  } catch (error) {
    report.error = String(error);
    report.status = "failed";
    throw error;
  } finally {
    try {
      await fs.writeFile(path.join(output, "report.json"), JSON.stringify(report, null, 2));
    } finally {
      if (app) await close(app);
    }
  }
}
