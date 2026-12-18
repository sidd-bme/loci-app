/**
 * Installed OrganoidTracker position-only journey with an independent Keras reference.
 * LOCI_QA_ORGANOID_POSITIONS_REFERENCE must contain organoid-roi.ome.tif,
 * organoid-roi-reference.json, and the original publisher models_all.zip
 * for local installation. --download requests the publisher ZIP through the
 * installed panel and does not need a local ZIP.
 * --fixture-preflight checks that evidence without launching an app.
 * The installed journey also needs LOCI_PACKAGED_APP, LOCI_QA_SOURCE_COMMIT and
 * a new path in LOCI_QA_OUTPUT_ROOT. Only native picker responses are substituted.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { installAtlasPickers } from "./model-atlas-qa-helpers.mjs";
import {
  close, dialogCalls, fileIdentity, inside, launch, plainFile, projectRoot, requiredPath, sha256,
  waitFor, waitForSavedStudyCopy,
} from "./research-model-workbench.qa.mjs";
import { fileMenuAction, waitForSnapshot } from "./workbench-qa-helpers.mjs";
import { resolvePackagedAppLayout } from "../../scripts/packaged-qa-platform.mjs";

const archiveSha256 = "000604534e8b987c2cb64170f653494061536e307f440c1817425f7a238ff1fd";
const checkpointSha256 = "4f9848c2d34b8dc699ab26f2262ffc5140caae71e4053133bbcaeba056245c4f";
const modelId = "organoidtracker-v3-nuclear-positions";
const operation = "organoid_positions_preview";
const add = "Add microscopy or medical images";
const choose = "Choose the OrganoidTracker v3 archive or checkpoint";
const open = "Open research study";
const selection = { t: 0, c: 0, z: 0, z_stop: 30, level: 0, y: 0, x: 0, height: 64, width: 96 };
const option = process.argv[2];
assert.ok(process.argv.length === 2 || (process.argv.length === 3 && ["--fixture-preflight", "--download"].includes(option)));
const download = option === "--download";
const reference = await fs.realpath(requiredPath("LOCI_QA_ORGANOID_POSITIONS_REFERENCE"));
const sourcePath = path.join(reference, "organoid-roi.ome.tif");
const archivePath = path.join(reference, "models_all.zip");
const oraclePath = path.join(reference, "organoid-roi-reference.json");
await plainFile(sourcePath, "Pinned OrganoidTracker movie crop");
await plainFile(oraclePath, "Pinned OrganoidTracker numerical reference");
const [sourceFile, oracleFile] = await Promise.all([sourcePath, oraclePath].map(fileIdentity));
if (!download) {
  await plainFile(archivePath, "Original OrganoidTracker models ZIP");
  const archive = await fileIdentity(archivePath);
  assert.equal(archive.sha256, archiveSha256);
  assert.equal(archive.size_bytes, 296_341_241);
}
assert.equal(sourceFile.sha256, "f37d782e61c9adf5334ab77208fe8351b41eb002b4642e30c40418c8124de965");
assert.equal(oracleFile.sha256, "f7076a36671f84d8293354d5ceefd75bdfec8cb126ecfddb9eefeeba9bb23363");
const oracle = JSON.parse(await fs.readFile(oraclePath, "utf8"));
assert.equal(oracle.schema, "loci.organoid-positions-reference/v1");
assert.equal(oracle.source_doi, "10.5281/zenodo.13982844");
assert.equal(oracle.source_movie_sha256, "d794ae080e3262114172f20a610131a0ad4bcdc680afe05ff4c37ad84ec62216");
assert.equal(oracle.fixture_tiff_sha256, sourceFile.sha256);
assert.equal(oracle.model_sha256, checkpointSha256);
assert.deepEqual(oracle.source_frame_indices, [30, 31]);
assert.deepEqual(oracle.source_crop_zyx_half_open, [[0, 30], [224, 288], [128, 224]]);
assert.deepEqual(oracle.fixture_shape, [2, 30, 64, 96]);
assert.deepEqual(oracle.voxel_size_zyx_um, [2, 0.32, 0.32]);
assert.equal(oracle.point_frame_index, 0);
assert.ok(oracle.points_zyx.length > 0);
assert.equal(oracle.points_zyx.length, oracle.raw_at_points.length);
const expectedPoints = sorted(oracle.points_zyx.map(([z, y, x], i) => ({
  z, y, x, raw_value: oracle.raw_at_points[i],
})));
for (const { z, y, x, raw_value: value } of expectedPoints) {
  assert.ok([z, y, x, value].every(Number.isInteger));
  assert.ok(z >= 0 && z < 30 && y >= 0 && y < 64 && x >= 0 && x < 96);
  assert.ok(value >= 0 && value <= 65_535);
}
assert.equal(new Set(expectedPoints.map(({ z, y, x }) => `${z},${y},${x}`)).size, expectedPoints.length);
if (option === "--fixture-preflight") {
  console.log(JSON.stringify({ source: sourceFile, checkpoint: checkpointSha256, oracle: oracleFile,
    selection, positions: expectedPoints.length }));
} else {
  await journey();
}

function sorted(points) {
  return points.slice().sort((a, b) => a.z - b.z || a.y - b.y || a.x - b.x);
}

function checkPositions(result, binding) {
  assert.equal(result.source_id, binding.source_id);
  assert.equal(result.source_sha256, binding.source_sha256);
  assert.equal(result.model_id, modelId);
  assert.equal(result.checkpoint_sha256, checkpointSha256);
  assert.equal(result.series, 0);
  assert.deepEqual(result.selection, selection);
  assert.deepEqual(result.spacing_zyx_um, [2, 0.32, 0.32]);
  assert.equal(result.interval_s, 720);
  assert.deepEqual(result.context_frames, [0, 1]);
  assert.deepEqual(sorted(result.points), expectedPoints);
}

function status(page) {
  return page.evaluate(() => window.lociResearch.organoidPositionsStatus());
}

function list(page, binding) {
  return page.evaluate(target => window.lociResearch.listOrganoidPositions(target), binding);
}

function load(page, binding, id) {
  return page.evaluate(([target, id]) => window.lociResearch.loadOrganoidPositions(target, id), [binding, id]);
}

async function openPositions(page, inspectGallery = false) {
  await fileMenuAction(page, "Model Zoo…");
  const zoo = page.getByRole("dialog", { name: "Model Zoo", exact: true });
  await zoo.getByRole("radio", { name: /^Runs in Loci/u }).click();
  const card = zoo.locator('article[data-model-id="organoidtracker-2"]');
  await card.locator(".model-zoo-card__select").click();
  if (inspectGallery) {
    await zoo.locator('.model-zoo-detail-stage[data-aligned-geometry="96x64"]')
      .getByRole("img", { name: /^Nuclear positions for OrganoidTracker 2\.0/u }).waitFor();
  }
  const action = zoo.getByRole("button", { name: "Detect nuclear positions", exact: true });
  if (!(await action.isVisible())) await zoo.getByText("Setup & workflow", { exact: true }).click();
  await action.click();
  await zoo.waitFor({ state: "hidden" });
  const panel = page.getByRole("region", { name: "OrganoidTracker positions", exact: true });
  await panel.waitFor();
  return panel;
}

function checkDatabase(file, binding) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const rows = db.prepare("SELECT id, revision, record FROM documents WHERE kind = ?")
      .all("organoidtracker_positions");
    assert.equal(rows.length, 1);
    assert.equal(rows[0].revision, 1);
    const { data } = JSON.parse(rows[0].record);
    checkPositions(data, binding);
    assert.equal(data.schema, "loci.organoid-position-set/v1");
    assert.equal(data.point_count, expectedPoints.length);
    assert.equal(data.raw_dtype, "uint16");
    assert.equal(data.model_receipt.device, "cpu");
    assert.equal(data.model_receipt.torch_version, process.platform === "win32" ? "2.13.0+cpu" : "2.13.0");
    assert.equal(data.model_receipt.threads, 1);
    assert.equal(data.model_receipt.model_sha256, checkpointSha256);
    assert.deepEqual(data.frame_sha256, oracle.raw_frame_sha256s);
    return { id: rows[0].id, data };
  } finally {
    db.close();
  }
}

async function journey() {
  const bundle = await fs.realpath(requiredPath("LOCI_PACKAGED_APP"));
  const requested = requiredPath("LOCI_QA_OUTPUT_ROOT");
  const output = path.join(await fs.realpath(path.dirname(requested)), path.basename(requested));
  assert.ok(!inside(bundle, output) && !inside(reference, output));
  assert.ok(!inside(projectRoot, output) || inside(path.join(projectRoot, ".loci/evidence"), output));
  const { executable: executablePath, resourcesDir: resources, worker, asar } =
    resolvePackagedAppLayout(bundle, { label: "OrganoidTracker positions packaged QA" });
  await plainFile(executablePath, "Packaged Loci", true);
  await plainFile(worker, "Packaged worker", true);
  await plainFile(asar, "Packaged app.asar");
  const build = JSON.parse(await fs.readFile(path.join(resources, "loci-build-identity.json"), "utf8"));
  assert.match(process.env.LOCI_QA_SOURCE_COMMIT ?? "", /^[a-f0-9]{7,40}$/u);
  assert.equal(build.sourceRevision, process.env.LOCI_QA_SOURCE_COMMIT);
  assert.equal(build.sourceDirty, false);
  await fs.mkdir(output, { mode: 0o700 });
  const studyPath = path.join(output, "Organoid nuclear positions.loci-study");
  const report = { status: "running", stage: "launch", build, source: sourceFile, oracle: oracleFile,
    checkpoint_sha256: checkpointSha256, archive_sha256: archiveSha256,
    checkpoint_route: download ? "managed publisher download" : "local publisher archive",
    asar_sha256: await sha256(asar),
    worker_sha256: await sha256(worker) };
  const emptyStatus = { model_id: modelId, platform_supported: true, runtime_ready: true, model_ready: false, ready: false };
  let app;
  async function start(profile, routes, savePath) {
    const session = await launch(path.join(output, profile), [], { executablePath });
    app = session.app;
    session.page.setDefaultTimeout(60_000);
    await installAtlasPickers(app, routes, savePath);
    return session.page;
  }
  try {
    const picks = [{ title: add, file: sourcePath }];
    if (!download) picks.push({ title: choose, file: archivePath });
    const page = await start("first-profile", picks, studyPath);
    await page.getByRole("button", { name: "Open images", exact: true }).click();
    const before = await waitForSnapshot(page, s => s?.sources.length === 1, "native calibrated movie");
    const [src] = before.sources;
    assert.equal(src.sha256, sourceFile.sha256);
    assert.equal(src.metadata.selected_series, 0);
    assert.deepEqual(src.metadata.dimensions, { t: 2, c: 1, z: 30, y: 64, x: 96, s: 1 });
    assert.deepEqual(src.metadata.channel_dtypes, ["uint16"]);
    const binding = { source_id: src.id, source_sha256: src.sha256 };
    assert.deepEqual(before.results, []);
    await page.locator(`[data-viewer-source="${src.id}"][data-prepared="true"]`).waitFor();

    report.stage = download ? "download pinned publisher archive" : "install pinned local archive";
    const panel = await openPositions(page, true);
    assert.deepEqual(await status(page), emptyStatus);
    assert.deepEqual(await list(page, binding), []);
    if (download) {
      await panel.getByText("The publisher checkpoint is 296 MB under CC BY 4.0.", { exact: true }).waitFor();
      assert.deepEqual((await dialogCalls(app)).map(call => call.title), [add]);
    }
    const installLabel = download ? "Download checkpoint" : "Choose checkpoint…";
    await panel.getByRole("button", { name: installLabel, exact: true }).click();
    await waitFor(page, async () => {
      const alert = panel.getByRole("alert");
      if (await alert.isVisible()) throw new Error(await alert.innerText());
      return status(page);
    }, s => s?.ready === true, "verified publisher checkpoint", download ? 600_000 : 120_000);
    assert.deepEqual(await status(page), { ...emptyStatus, model_ready: true, ready: true });

    report.stage = "preview native positions";
    assert.equal(await panel.getByLabel("Detection time point", { exact: true }).inputValue(), "1");
    await panel.getByText("Region 96 × 64 px, Z 1–30", { exact: true }).waitFor();
    await panel.getByRole("button", { name: "Preview positions", exact: true }).click();
    const pilot = await waitForSnapshot(page, snapshot => {
      const job = snapshot?.jobs.find(j => j.operation === operation);
      if (job && ["failed", "cancelled", "interrupted"].includes(job.state)) throw new Error(job.error ?? job.state);
      return job?.state === "succeeded";
    }, "completed nonpublishing position preview", 300_000);
    const job = pilot.jobs.find(j => j.operation === operation);
    assert.deepEqual(job.result_ids, []);
    assert.deepEqual(pilot.results, []);
    assert.deepEqual(await list(page, binding), []);
    const cache = await page.evaluate(job_id => window.lociResearch.execute("task_preview_get", { job_id }), job.id);
    const preview = cache.preview.output;
    assert.equal(preview.adopted, false);
    assert.equal(preview.preview_id, job.id);
    assert.match(preview.preview_sha256, /^[a-f0-9]{64}$/u);
    checkPositions(preview, binding);
    const figure = panel.getByTestId("organoid-positions-preview");
    const image = figure.getByRole("img");
    await image.waitFor();
    assert.equal(await image.getAttribute("src"), preview.image);
    assert.deepEqual(await image.evaluate(async element => {
      await element.decode();
      return [element.naturalWidth, element.naturalHeight];
    }), [96, 64]);
    // Reference RGBA comes from the original TIFF section and the independent predictor's centers.
    assert.equal(preview.index, 6);
    const rgba = await image.evaluate(element => {
      const canvas = document.createElement("canvas");
      canvas.width = element.naturalWidth;
      canvas.height = element.naturalHeight;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(element, 0, 0);
      return Array.from(ctx.getImageData(0, 0, canvas.width, canvas.height).data);
    });
    assert.equal(createHash("sha256").update(Buffer.from(rgba)).digest("hex"),
      "83d94067a03edb41bf1d0534c0bfb75bfbe472942fd13cccf14dcd65fc7453e4");
    assert.equal(createHash("sha256").update(preview.image, "ascii").digest("hex"), preview.preview_image_sha256);
    await page.screenshot({ path: path.join(output, "01-native-position-preview.png") });

    report.stage = "retain exact reviewed positions";
    await panel.getByRole("button", { name: "Save positions", exact: true }).click();
    await panel.getByText("Positions saved to this study.", { exact: true }).waitFor();
    const [summary] = await waitFor(page, () => list(page, binding), entries => entries.length === 1,
      "retained position set");
    assert.equal(summary.point_count, expectedPoints.length);
    assert.equal(summary.id, summary.positions_sha256.slice(0, 32));
    const retained = await load(page, binding, summary.id);
    checkPositions(retained, binding);
    assert.equal(retained.positions_sha256, summary.positions_sha256);
    assert.deepEqual(retained.points, preview.points);
    await panel.getByTestId("organoid-position-row").first().waitFor();
    const session = await page.evaluate(() => window.lociResearch.sessionState());
    await fileMenuAction(page, "Save study");
    await waitForSavedStudyCopy(page, studyPath, session);
    assert.deepEqual((await dialogCalls(app)).map(call => call.title),
      [...picks.map(pick => pick.title), "Save research study as"]);
    await close(app);
    app = null;
    const database = path.join(studyPath, "study.sqlite3");
    const saved = checkDatabase(database, binding);
    assert.equal(saved.id, summary.id);
    assert.equal(saved.data.preview_id, job.id);
    assert.equal(saved.data.preview_sha256, preview.preview_sha256);
    assert.equal(saved.data.preview_image_sha256, preview.preview_image_sha256);
    assert.equal(saved.data.preview_index, preview.index);

    report.stage = "cold reopen without weights";
    const cold = await start("cold-profile", [{ title: open, property: "openDirectory", file: studyPath }]);
    await cold.getByRole("button", { name: "Open study", exact: true }).click();
    const reopened = await waitForSnapshot(cold, s => s?.project.project_id === before.project.project_id,
      "cold reopened position study");
    assert.equal(reopened.sources[0].id, src.id);
    assert.deepEqual(reopened.results, []);
    const coldPanel = await openPositions(cold);
    assert.deepEqual(await status(cold), emptyStatus);
    assert.deepEqual(await list(cold, binding), [summary]);
    await coldPanel.getByRole("combobox", { name: /^Saved positions\b/u }).selectOption(summary.id);
    await coldPanel.getByRole("button", { name: "Open saved positions", exact: true }).click();
    const first = coldPanel.getByTestId("organoid-position-row").first();
    await first.waitFor();
    assert.deepEqual(await load(cold, binding, summary.id), retained);
    assert.equal(reopened.jobs.filter(j => j.operation === operation).length, 1);
    const [located] = retained.points;
    assert.equal(await first.locator("data").getAttribute("value"), String(located.raw_value));
    await first.click();
    assert.equal(await first.getAttribute("aria-pressed"), "true");
    await waitForSnapshot(cold, snapshot => {
      const view = snapshot?.displays?.find(d => d.id === src.id)?.data?.state;
      return view?.selection?.z === located.z && view.selection.t === 0 && view.selection.c === 0
        && view.projection === "plane";
    }, "saved position on its raw source plane");
    await cold.screenshot({ path: path.join(output, "02-cold-position-set.png") });
    assert.deepEqual((await dialogCalls(app)).map(call => call.title), [open]);
    await close(app);
    app = null;
    assert.deepEqual(checkDatabase(database, binding), saved);
    assert.deepEqual(await fileIdentity(sourcePath), sourceFile);
    report.position_count = expectedPoints.length;
    report.preview_id = job.id;
    report.preview_sha256 = preview.preview_sha256;
    report.retained = { ...summary, native_frame_sha256: saved.data.frame_sha256 };
    report.status = "passed";
  } catch (error) {
    report.status = "failed";
    report.error = String(error);
    throw new Error(`Organoid positions QA failed during ${report.stage}: ${error.message}`, { cause: error });
  } finally {
    try {
      await fs.writeFile(path.join(output, "receipt.json"), `${JSON.stringify(report, null, 2)}\n`,
        { flag: "wx", mode: 0o600 });
    } finally {
      if (app) await close(app);
    }
  }
}
