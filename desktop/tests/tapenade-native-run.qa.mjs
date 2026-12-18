/** Supply LOCI_QA_TAPENADE_SOURCE, LOCI_QA_TAPENADE_ARCHIVE and LOCI_QA_TAPENADE_RUNTIME
 * (verified local environment directory). --fixture-preflight never launches the app.
 * The native run also requires LOCI_PACKAGED_APP, LOCI_QA_SOURCE_COMMIT and a new LOCI_QA_OUTPUT_ROOT.
 * Pass --cancel-first to cancel an active CPU job from Job Center before the successful run.
 */
import { optionalRuntimePython, resolvePackagedAppLayout } from "../../scripts/packaged-qa-platform.mjs";
import { inspectNativePreview, compareNativePreview } from "./native-model-preview-qa.mjs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { close, dialogCalls, fileIdentity, inside, launch, plainFile, projectRoot, requiredPath, sha256 } from "./research-model-workbench.qa.mjs";
import { installAtlasPickers, openAtlasAction } from "./model-atlas-qa-helpers.mjs";
import { savedStudyLabel, fileMenuAction, waitForSnapshot } from "./workbench-qa-helpers.mjs";

const source = requiredPath("LOCI_QA_TAPENADE_SOURCE"), archive = requiredPath("LOCI_QA_TAPENADE_ARCHIVE");
const runtime = requiredPath("LOCI_QA_TAPENADE_RUNTIME");
const cancelFirst = process.argv.includes("--cancel-first");
const sourceHash = "a352474752cd2b563738ec3a9b73724fff895a0be71fad4adf15ed0083ca9af9";
const archiveHash = "c1b109a685254396838640b0f1dc48a8f5fda9a5a053ff17b23dac8703888ac8";
await plainFile(source, "Nuclear fluorescence volume"); await plainFile(archive, "Published Tapenade archive");
assert.equal((await fileIdentity(source)).sha256, sourceHash); assert.equal((await fileIdentity(archive)).sha256, archiveHash);
assert.ok((await fs.stat(runtime)).isDirectory()); assert.ok((await fs.stat(optionalRuntimePython(runtime))).isFile());
if (process.argv[2] === "--fixture-preflight") console.log(JSON.stringify({ sourceHash, archiveHash }));
else await journey();

async function verifyResult(page, result, sourceId) {
  assert.equal(result.source_id, sourceId); assert.equal(result.source_sha256, sourceHash);
  assert.equal(result.schema, "loci.research-result/v1"); assert.equal(result.kind, "tapenade-nuclei-3d");
  assert.equal(result.object_count, 951); assert.equal(result.review, null);
  assert.deepEqual(result.arrays.labels.shape, [40,384,416]);
  const record = await page.evaluate(id => window.lociResearch.execute("result", { result_id: id, offset: 0, limit: 1000 }), result.id);
  assert.equal(record.total_rows, 951); assert.equal(record.measurements.length, 951);
  const model = record.provenance.tapenade;
  assert.deepEqual(record.provenance.selection, { t:0, c:0, z:0, z_stop:40, x:0, y:0, width:416, height:384, level:0 });
  assert.deepEqual(record.provenance.measurement_channels, [0]);
  assert.equal(model.model_id, "stardist-tapenade-3d"); assert.equal(model.archive_sha256, archiveHash);
  assert.equal(model.weights_sha256, "f5e2baa8f771e1fc2bc49f7c599b598d0ae694f8e2f03197bf4c12c8bb4bdf50");
  assert.equal(model.parameters.device, "CPU");
  // The pinned fixture's retained source affine has a rounded Y column norm.
  // Match the original run's full precision in ZYX order.
  assert.deepEqual(model.parameters.spacing_um_zyx, [0.7, 0.6999999999999998, 0.7]);
  assert.deepEqual(model.parameters.n_tiles,[1,4,4]);
  assert.equal(model.input_voxel_sha256, "77957a4f27d8adb6c8ecadfde46c382acb39230057375f6cb2eb2f63de61abca");
  const windows = process.platform === "win32";
  assert.equal(model.runtime_files_sha256, windows
    ? "ac03e0189845a71eff0aaeec8fbfe1284cb452388eb7b194d6be1dcb7120a6f3"
    : "c018dca0e9e454d71c955334810674cdb434d4cc6433c708192375a949def31b");
  assert.equal(model.output_sha256, windows
    ? "0ed16f3dad88eb0f5c753fae258dc9ca4960ce2c5c467e444cc1860db19396ed"
    : "cf85d175a1d555139a79ca0d7f5d6a05af5a1b185170743446768e81026de1b6");
  const rows = record.measurements.map(row => {
    assert.equal(row.measure_unit, "um^3"); assert.ok(Math.abs(row.measure - row.voxel_count * .7**3) < 1e-8);
    return [row.label, row.voxel_count, Object.values(row.intensity)[0].sum, ...row.centroid_index];
  });
  assert.deepEqual(rows.map(r => r[0]), Array.from({ length: 951 }, (_, i) => i+1));
  assert.equal(rows.reduce((sum,r) => sum+r[1],0),windows ? 1389479 : 1389478);
  assert.equal(rows.reduce((sum,r) => sum+r[2],0),windows ? 249543933 : 249543767);
  const platformRows = windows
    ? [[232,1681,291151],[579,1105,179951],[580,1485,143595]]
    : [[232,1680,290985],[579,1485,143595],[580,1105,179951]];
  for (const row of platformRows) assert.deepEqual(rows[row[0]-1].slice(0,3),row);
  for (const [id,n,sum] of [[1,2317,308658],[177,1813,453906],[519,1334,390483],[951,532,41339]]) assert.deepEqual(rows[id-1].slice(0,3),[id,n,sum]);
  return { id: result.id, revision_hash: result.revision_hash, kind: result.kind, object_count: result.object_count,
    source_id: sourceId, source_sha256: sourceHash, provenance: model,
    labels_artifact_sha256: result.arrays.labels.sha256, raw_artifact_sha256: result.arrays.image.sha256,
    rows_sha256: createHash("sha256").update(JSON.stringify(rows)).digest("hex") };
}

function verifyCancelledJob(snapshot, id) {
  const job = snapshot.jobs.find(entry => entry.id === id);
  assert.equal(job?.operation, "tapenade_segment");
  assert.equal(job.state, "cancelled");
  assert.equal(job.cancel_requested, true);
  assert.deepEqual(job.result_ids, []);
  assert.equal(typeof job.finished_at, "string");
  return job;
}

async function cancelActiveRun(page, panel, predict, report, output, sourceId) {
  const center = page.getByRole("region", { name: "Job center", exact: true });
  await predict.click();
  await page.getByRole("button", { name: /^Jobs(?:\s*\d+)?$/ }).click();
  await center.waitFor();
  const active = await waitForSnapshot(page, s => s.jobs.some(j => j.operation === "tapenade_segment" &&
    j.state === "running"), "running native Tapenade job");
  const jobs = active.jobs.filter(job => job.operation === "tapenade_segment");
  assert.equal(jobs.length, 1);
  const [job] = jobs;
  assert.equal(job.cancel_requested, false);
  assert.equal(job.request.source_id, sourceId);
  assert.equal(job.request.task_request.source_sha256, sourceHash);
  report.running_job_id = job.id;
  const row = center.getByRole("listitem").filter({ hasText: "tapenade segment" });
  await row.getByText("Running", { exact: true }).waitFor();
  await row.getByRole("button", { name: "Cancel", exact: true }).click();
  await row.getByText("Cancelled", { exact: true }).waitFor();
  assert.equal(await row.getByRole("button", { name: "Cancel", exact: true }).count(), 0);
  const cancelled = await waitForSnapshot(page, s => s.jobs.some(j => j.id === job.id && j.state === "cancelled"),
    "cancelled exact Tapenade job");
  assert.equal(cancelled.project.counts.results, 0, "Cancellation published a study result");
  assert.deepEqual(cancelled.results, []);
  assert.equal(await panel.getByRole("region", { name: "Saved Tapenade result" }).count(), 0);
  report.cancelled_job = verifyCancelledJob(cancelled, job.id);
  await page.screenshot({ path: path.join(output, "03-cancelled-native-job.png") });
  await center.getByRole("button", { name: "Close Job Center", exact: true }).click();
}

async function journey() {
  const bundle = await fs.realpath(requiredPath("LOCI_PACKAGED_APP")), requested = requiredPath("LOCI_QA_OUTPUT_ROOT");
  const output = path.join(await fs.realpath(path.dirname(requested)), path.basename(requested));
  assert.ok(!inside(bundle, output) && (!inside(projectRoot, output) || inside(path.join(projectRoot, ".loci/evidence"), output)));
  const { executable: executablePath, resourcesDir: resources, worker } = resolvePackagedAppLayout(bundle);
  const build = JSON.parse(await fs.readFile(path.join(resources, "loci-build-identity.json"), "utf8"));
  assert.equal(build.sourceRevision, process.env.LOCI_QA_SOURCE_COMMIT); assert.equal(build.sourceDirty, false);
  await fs.mkdir(output, { mode: 0o700 });
  const saved = path.join(output, "Native Tapenade.loci-study");
  const report = { status: "running", stage: "launch", build, cancel_first: cancelFirst, study_directory: saved, source_sha256: sourceHash, archive_sha256: archiveHash,
    asarSha256: await sha256(path.join(resources, "app.asar")), workerSha256: await sha256(worker) };
  let app;
  async function start(profile, pickers, savePath) {
    const run = await launch(path.join(output, profile), [], { executablePath });
    app = run.app; run.page.setDefaultTimeout(60_000);
    await installAtlasPickers(app, pickers, savePath); return run.page;
  }
  try {
    const add = "Add microscopy or medical images", chooseRuntime = "Choose Tapenade CPU environment", chooseArchive = "Choose Tapenade model archive";
    const page = await start("first-profile", [{ title:add,file:source },{title:chooseRuntime,property:"openDirectory",file:runtime},{title:chooseArchive,file:archive}],saved);
    await page.getByRole("button",{name:"Open images",exact:true}).click();
    const before = await waitForSnapshot(page,s=>s?.sources.length===1,"Tapenade source");
    const sourceId = before.sources[0].id; assert.equal(before.sources[0].sha256,sourceHash);
    await page.locator(`[data-viewer-source="${sourceId}"][data-prepared="true"]`).waitFor();
    report.stage = "Verify missing setup";
    await openAtlasAction(page,"stardist-tapenade-3d","Run on this volume");
    const panel = page.getByRole("region",{name:"StarDist 3D nuclei",exact:true});
    const predict = panel.getByRole("button",{name:"Run and save nuclear labels",exact:true});
    const status = () => page.evaluate(()=>window.lociResearch.tapenadeStatus());
    assert.deepEqual(await status(), { platform_supported:true, ready:false, model_ready:false, runtime_ready:false });
    assert.equal(await predict.isEnabled(),false);
    await page.screenshot({path:path.join(output,"01-missing-setup.png")});
    report.stage = "Register CPU runtime and checkpoint";
    await panel.getByRole("button",{name:"Choose CPU environment…", exact:true}).click();
    await panel.getByText("CPU environment verified",{exact:true}).waitFor({timeout:120_000});
    await panel.getByRole("button",{name:"Choose checkpoint ZIP…", exact:true}).click();
    await panel.getByText("CPU environment registered and checkpoint verified.",{exact:true}).waitFor();
    await predict.and(panel.locator("button:enabled")).waitFor();
    report.preview = await inspectNativePreview(page,panel,"tapenade",output);
    if (cancelFirst) {
      report.stage = "Cancel active native CPU inference in Job Center";
      await cancelActiveRun(page, panel, predict, report, output, sourceId);
    }
    report.stage = "Run native CPU inference";
    await predict.click();
    const after = await waitForSnapshot(page,s=>s.results.length===1 && s.jobs.some(j=>j.operation==="tapenade_segment" && j.state==="succeeded"),"completed native Tapenade segmentation",660_000);
    const result = after.results[0];
    const jobs = after.jobs.filter(j=>j.operation==="tapenade_segment");
    assert.equal(jobs.length, cancelFirst ? 2 : 1);
    const succeeded = jobs.find(job => job.state === "succeeded");
    assert.equal(succeeded?.state, "succeeded");
    if (cancelFirst) {
      assert.deepEqual(verifyCancelledJob(after, report.cancelled_job.id), report.cancelled_job);
      assert.notEqual(succeeded.id, report.cancelled_job.id);
      assert.equal(succeeded.request_hash, report.cancelled_job.request_hash);
      assert.deepEqual(succeeded.result_ids, [result.id]);
    }
    report.result = await verifyResult(page,result,sourceId);
    report.stage = "Inspect numeric 3D labels";
    await panel.getByRole("button",{name:"Open 3D labels",exact:true}).click();
    const controls = page.getByRole("region",{name:"Volume labels and selection"});
    await controls.waitFor();
    await page.waitForFunction(() => !document.querySelector('.volume-workspace-toggle input')?.disabled &&
      Boolean(document.querySelector('.volume-workspace-toggle input')));
    assert.match(await controls.innerText(), new RegExp(result.revision_hash.slice(0,8)));
    await page.screenshot({path:path.join(output,"02-native-3d-labels.png")});
    await fileMenuAction(page,"Save study"); await page.getByText(savedStudyLabel,{exact:true}).waitFor();
    await plainFile(path.join(saved,"study.sqlite3"),"Native Tapenade study");
    assert.deepEqual((await dialogCalls(app)).map(c=>c.title),[add,chooseRuntime,chooseArchive,"Save research study as"]);
    report.preview.comparison = await compareNativePreview(process.platform === "win32" ? requiredPath("LOCI_QA_PYTHON") : optionalRuntimePython(runtime),"tapenade",saved,output,report.preview);
    await close(app); app=undefined;
    report.stage = "Cold reopen";
    const cold = await start("cold-profile",[{title:"Open research study",property:"openDirectory",file:saved}]);
    await cold.getByRole("button",{name:"Open study",exact:true}).click();
    const reopened = await waitForSnapshot(cold,s=>s?.sources.length===1 && s.results.length===1,"saved native prediction");
    assert.equal(reopened.project.project_id,before.project.project_id);
    assert.deepEqual(await verifyResult(cold,reopened.results[0],sourceId),report.result);
    assert.equal(reopened.jobs.filter(j=>j.operation==="tapenade_segment").length, cancelFirst ? 2 : 1);
    if (cancelFirst) {
      assert.equal(reopened.project.counts.results, 1);
      assert.deepEqual(verifyCancelledJob(reopened, report.cancelled_job.id), report.cancelled_job);
      assert.deepEqual(reopened.jobs.find(job => job.id === succeeded.id), succeeded);
    }
    assert.deepEqual((await dialogCalls(app)).map(c=>c.title),["Open research study"]);
    report.cold_reopened=true; report.status="passed";
  } catch(e) { report.status="failed"; report.error=String(e); throw e; }
  finally { await fs.writeFile(path.join(output,"report.json"),JSON.stringify(report,null,2)); if(app) await close(app); }
}
