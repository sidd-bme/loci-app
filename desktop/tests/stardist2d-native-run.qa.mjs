/** Supply LOCI_QA_STARDIST2D_SOURCE (checked-in source.png), LOCI_QA_STARDIST2D_ARCHIVE
 * (python_2D_versatile_fluo.zip) and LOCI_QA_STARDIST2D_RUNTIME (verified StarDist CPU env).
 * --managed-install downloads and verifies the optional runtime and weights from the normal
 * Model Zoo panel. It requires only the source fixture. --fixture-preflight never launches the app.
 * The native run also requires LOCI_PACKAGED_APP, LOCI_QA_SOURCE_COMMIT and a new LOCI_QA_OUTPUT_ROOT.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import {
  close,
  dialogCalls,
  fileIdentity,
  inside,
  launch,
  plainFile,
  waitForSavedStudyCopy,
  projectRoot,
  requiredPath,
  sha256,
} from "./research-model-workbench.qa.mjs";
import { installAtlasPickers, openAtlasAction } from "./model-atlas-qa-helpers.mjs";
import { fileMenuAction, waitForSnapshot } from "./workbench-qa-helpers.mjs";

const source = requiredPath("LOCI_QA_STARDIST2D_SOURCE");
const managedInstall = process.argv.includes("--managed-install");
const archive = managedInstall ? null : requiredPath("LOCI_QA_STARDIST2D_ARCHIVE");
const runtime = managedInstall ? null : requiredPath("LOCI_QA_STARDIST2D_RUNTIME");
const sourceHash = "d9f5b2b19eeb6648374eafbbb686289bb05c70110d311765ecdabb859463b194";
const archiveHash = "4ad678d0758eed6e55625f1b5ae30771e59adb79f1239e09b9772eac8846c3dd";
const cancelFirst = process.argv.includes("--cancel-first");

await plainFile(source, "StarDist 2D fluorescence source plane");
assert.equal((await fileIdentity(source)).sha256, sourceHash);
if (!managedInstall) {
  await plainFile(archive, "Published StarDist 2D checkpoint archive");
  assert.equal((await fileIdentity(archive)).sha256, archiveHash);
  assert.ok((await fs.stat(runtime)).isDirectory());
  assert.ok((await fs.stat(path.join(runtime, "bin/python"))).isFile());
}

if (process.argv.includes("--fixture-preflight")) {
  console.log(JSON.stringify({ sourceHash, archiveHash, runtime: runtime ? path.basename(runtime) : "managed" }));
} else {
  await journey();
}

async function verifyResult(page, result, sourceId, expectedDisposition) {
  assert.equal(result.source_id, sourceId);
  assert.equal(result.source_sha256, sourceHash);
  assert.equal(result.schema, "loci.research-result/v1");
  assert.equal(result.kind, "stardist-nuclei-2d");
  assert.equal(result.object_count, 48);
  assert.equal(result.review?.disposition ?? null, expectedDisposition);
  assert.deepEqual(result.arrays.labels.shape, [512, 640]);

  const record = await page.evaluate(
    (id) => window.lociResearch.execute("result", { result_id: id, offset: 0, limit: 1000 }),
    result.id,
  );
  assert.equal(record.total_rows, 48);
  assert.equal(record.measurements.length, 48);
  const model = record.provenance.stardist2d;
  assert.deepEqual(record.provenance.selection, {
    t: 0,
    c: 0,
    z: 0,
    x: 0,
    y: 0,
    width: 640,
    height: 512,
    level: 0,
  });
  assert.deepEqual(record.provenance.measurement_channels, [0]);
  assert.equal(model.model_id, "stardist-2d-versatile-fluo");
  assert.equal(model.archive_sha256, archiveHash);
  assert.equal(
    model.weights_sha256,
    "42202bd269c8106782316f1a2c75afb3f5ffa65e525c2e155ee0ced3a95da349",
  );
  assert.equal(model.parameters.device, "CPU");
  assert.deepEqual(model.parameters.percentile_window, [3, 57]);
  assert.deepEqual(model.parameters.n_tiles, [1, 1]);
  // UINT32 little-endian IDs from the publisher's decoded prediction.png.
  assert.equal(model.output_sha256, "467c0cad2cc9988c1f090fa181edd9c6daea96c0be5380eebdf85ce6f198376e");
  assert.equal(
    model.input_pixel_sha256,
    "f94d0d602cba1abf3625be847ccd667b4df9ec8d3800438a5845c457cfb19c68",
  );

  const rows = record.measurements.map((row) => {
    assert.equal(row.measure_unit, "pixel^2");
    assert.equal(row.measure, row.voxel_count);
    const indexSums = row.centroid_index.map((centroid) => {
      const sum = centroid * row.voxel_count;
      assert.ok(Math.abs(sum - Math.round(sum)) < 1e-6);
      return Math.round(sum);
    });
    return [row.label, row.voxel_count, Object.values(row.intensity)[0].sum, ...indexSums];
  });
  assert.deepEqual(
    rows.map((r) => r[0]),
    Array.from({ length: 48 }, (_, i) => i + 1),
  );
  assert.equal(
    rows.reduce((sum, r) => sum + r[1], 0),
    46_727,
  );
  assert.equal(rows.reduce((sum, r) => sum + r[2], 0), 1_288_383);
  const rowsSha256 = createHash("sha256").update(JSON.stringify(rows)).digest("hex");
  // Computed independently from source.png and prediction.png in numeric label order.
  assert.equal(rowsSha256, "00be271b0a3dd2b97dad5707c59ab4d692ad1818fb0087b9a284a9236a2355ae");
  return {
    id: result.id,
    revision_hash: result.revision_hash,
    kind: result.kind,
    object_count: result.object_count,
    source_id: sourceId,
    source_sha256: sourceHash,
    provenance: model,
    labels_artifact_sha256: result.arrays.labels.sha256,
    raw_artifact_sha256: result.arrays.image.sha256,
    rows_sha256: rowsSha256,
  };
}

async function journey() {
  const bundle = await fs.realpath(requiredPath("LOCI_PACKAGED_APP"));
  const requested = requiredPath("LOCI_QA_OUTPUT_ROOT");
  const output = path.join(await fs.realpath(path.dirname(requested)), path.basename(requested));
  assert.ok(
    !inside(bundle, output) &&
      (!inside(projectRoot, output) || inside(path.join(projectRoot, ".loci/evidence"), output)),
  );
  const executablePath = path.join(bundle, "Contents/MacOS/Loci");
  const resources = path.join(bundle, "Contents/Resources");
  const build = JSON.parse(
    await fs.readFile(path.join(resources, "loci-build-identity.json"), "utf8"),
  );
  assert.equal(build.sourceRevision, process.env.LOCI_QA_SOURCE_COMMIT);
  assert.equal(build.sourceDirty, false);
  await fs.mkdir(output, { mode: 0o700 });
  const saved = path.join(output, "Native StarDist2D.loci-study");
  const report = {
    status: "running",
    stage: "launch",
    build,
    study_directory: saved,
    source_sha256: sourceHash,
    archive_sha256: archiveHash,
    asarSha256: await sha256(path.join(resources, "app.asar")),
    workerSha256: await sha256(path.join(resources, "loci-engine", "loci-engine")),
  };
  let app;

  async function start(profile, pickers, savePath) {
    const run = await launch(path.join(output, profile), [], { executablePath });
    app = run.app;
    run.page.setDefaultTimeout(60_000);
    await installAtlasPickers(app, pickers, savePath);
    return run.page;
  }

  try {
    const add = "Add microscopy or medical images";
    const chooseRuntime = "Choose StarDist CPU environment";
    const chooseArchive = "Choose StarDist 2D model archive";
    const page = await start(
      "first-profile",
      managedInstall ? [{ title: add, file: source }] : [
        { title: add, file: source },
        { title: chooseRuntime, property: "openDirectory", file: runtime },
        { title: chooseArchive, file: archive },
      ],
      saved,
    );
    await page.getByRole("button", { name: "Open images", exact: true }).click();
    const before = await waitForSnapshot(page, (s) => s?.sources.length === 1, "StarDist 2D source");
    const sourceId = before.sources[0].id;
    assert.equal(before.sources[0].sha256, sourceHash);
    await page.locator(`[data-viewer-source="${sourceId}"][data-prepared="true"]`).waitFor();

    report.stage = "Verify missing setup";
    await openAtlasAction(page, "stardist-2d-versatile-fluo", "Run on this plane");
    const panel = page.getByRole("region", { name: "StarDist 2D nuclei", exact: true });
    const predict = panel.getByRole("button", { name: "Run and save nuclear labels", exact: true });
    const status = () => page.evaluate(() => window.lociResearch.stardist2dStatus());
    assert.deepEqual(await status(), {
      platform_supported: true,
      ready: false,
      model_ready: false,
      runtime_ready: false,
      runtime_shared: false,
    });
    assert.equal(await predict.isEnabled(), false);
    await page.screenshot({ path: path.join(output, "01-missing-setup.png") });

    if (managedInstall) {
      report.stage = "Review and install shared StarDist CPU environment and 2D checkpoint";
      const approve = panel.getByRole("button", { name: "Download and install", exact: true });
      const failure = panel.getByRole("alert");
      assert.equal(await approve.count(), 0);
      await panel.getByRole("button", { name: "Install StarDist setup", exact: true }).click();
      await approve.or(failure).first().waitFor();
      assert.deepEqual(await failure.allTextContents(), []);
      const planText = await panel.getByText(/download \(.+shared CPU environment \+ .+checkpoint\)/u).innerText();
      const total = 432_214_228 + 5_320_433;
      const size = await page.evaluate(bytes => (bytes / 1_000_000).toLocaleString(undefined, { maximumFractionDigits: 1 }), total);
      assert.ok(planText.includes(`${size} MB`), planText);
      assert.ok(await approve.isEnabled(), await panel.innerText());
      assert.equal((await status()).ready, false);
      assert.equal(await page.evaluate(() => window.lociResearch.stardistInstallProgress()), null);
      await approve.click();
      const ready = panel.getByText("Shared StarDist CPU environment registered. Checkpoint verified.", { exact: true });
      await ready.or(failure).first().waitFor({ timeout: 600_000 });
      assert.deepEqual(await failure.allTextContents(), []);
      await ready.waitFor();
      const installed = await status();
      const peer = await page.evaluate(() => window.lociResearch.tapenadeStatus());
      assert.ok(installed.ready && installed.runtime_shared);
      assert.ok(peer.runtime_ready && !peer.model_ready && !peer.ready);
      report.installation = { mode: "managed", bytes: total, displayed: planText, installed, peer };
    } else {
      report.stage = "Register CPU runtime and checkpoint";
      await panel.getByRole("button", { name: "Choose CPU environment…", exact: true }).click();
      await panel.getByText("CPU environment registered", { exact: true }).waitFor({ timeout: 120_000 });
      await panel.getByRole("button", { name: "Choose checkpoint ZIP…", exact: true }).click();
      await panel.getByText("StarDist CPU environment registered. Checkpoint verified.", { exact: true }).waitFor();
    }
    assert.equal(await predict.isEnabled(), false);

    await panel.getByRole("checkbox", { name: /contains 2D nuclear fluorescence/ }).check();
    report.stage = "Run bounded pilot preview";
    await panel.getByRole("button", { name: "Preview pilot crop", exact: true }).click();
    await panel.getByRole("region", { name: "StarDist 2D preview", exact: true }).waitFor({ timeout: 120_000 });
    await page.screenshot({ path: path.join(output, "02-pilot-preview.png") });

    report.stage = "Run native full-plane CPU inference";
    if (cancelFirst) {
      await predict.click();
      const active = await waitForSnapshot(page,
        s => s.jobs.some(j => j.operation === "stardist2d_segment" && j.state === "running"),
        "running StarDist 2D job");
      const running = active.jobs.find(j => j.operation === "stardist2d_segment");
      assert.equal(running.request.source_id, sourceId);
      await panel.getByRole("button", { name: "Cancel", exact: true }).click();
      const cancelled = await waitForSnapshot(page,
        s => s.jobs.some(j => j.id === running.id && j.state === "cancelled"),
        "cancelled StarDist 2D job");
      assert.equal(cancelled.results.length, 0);
      const job = cancelled.jobs.find(j => j.id === running.id);
      assert.equal(job.cancel_requested, true);
      assert.deepEqual(job.result_ids, []);
      report.cancelled_job = job;
    }
    await predict.click();
    const after = await waitForSnapshot(
      page,
      (s) =>
        s.results.length === 1 &&
        s.jobs.some((j) => j.operation === "stardist2d_segment" && j.state === "succeeded"),
      "completed native StarDist 2D segmentation",
      180_000,
    );
    const result = after.results[0];
    report.result = await verifyResult(page, result, sourceId, null);

    report.stage = "Human review and save";
    await panel.getByRole("button", { name: "Review & inspect labels", exact: true }).click();
    await page.getByRole("button", { name: "Mark reviewed", exact: true }).click();
    await waitForSnapshot(
      page,
      (s) => s.results[0]?.review?.disposition === "reviewed",
      "human review receipt",
    );
    await page.screenshot({ path: path.join(output, "03-reviewed-2d-labels.png") });

    const beforeSave = await page.evaluate(() => window.lociResearch.sessionState());
    await fileMenuAction(page, "Save study");
    await waitForSavedStudyCopy(page, saved, beforeSave);
    assert.deepEqual(
      (await dialogCalls(app)).map((c) => c.title),
      managedInstall ? [add, "Save research study as"] : [add, chooseRuntime, chooseArchive, "Save research study as"],
    );
    await close(app);
    app = undefined;

    report.stage = "Cold reopen";
    const cold = await start("cold-profile", [
      { title: "Open research study", property: "openDirectory", file: saved },
    ]);
    await cold.getByRole("button", { name: "Open study", exact: true }).click();
    const reopened = await waitForSnapshot(
      cold,
      (s) => s?.sources.length === 1 && s.results.length === 1,
      "saved native StarDist 2D prediction",
    );
    assert.equal(reopened.project.project_id, before.project.project_id);
    assert.deepEqual(await verifyResult(cold, reopened.results[0], sourceId, "reviewed"), report.result);
    const runs = reopened.jobs.filter((j) => j.operation === "stardist2d_segment");
    assert.equal(runs.length, cancelFirst ? 2 : 1);
    if (cancelFirst) {
      assert.deepEqual(runs.find(j => j.id === report.cancelled_job.id), report.cancelled_job);
      assert.equal(runs.find(j => j.state === "succeeded").request_hash, report.cancelled_job.request_hash);
    }
    assert.deepEqual(
      (await dialogCalls(app)).map((c) => c.title),
      ["Open research study"],
    );
    report.cold_reopened = true;
    report.status = "passed";
  } catch (e) {
    report.status = "failed";
    report.error = String(e);
    throw e;
  } finally {
    await fs.writeFile(path.join(output, "report.json"), JSON.stringify(report, null, 2));
    if (app) await close(app);
  }
}
