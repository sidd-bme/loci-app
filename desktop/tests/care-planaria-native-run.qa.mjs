/**
 * Set LOCI_QA_CARE_SOURCE, LOCI_QA_CARE_ZIP, LOCI_QA_CARE_REFERENCE and LOCI_QA_CARE_PYTHON
 * to the original TIFF, authorized publisher ZIP, independent replay folder and QA Python
 * with NumPy, tifffile and Pillow. The folder holds upstream_bzyx2.npy from the C replay
 * and, on Windows, windows_bzyx2.npy from the TF2 serving_default signature.
 * --fixture-preflight opens no app. A packaged journey also
 * requires LOCI_QA_CARE_RUNTIME, LOCI_PACKAGED_APP, LOCI_QA_SOURCE_COMMIT and a fresh
 * LOCI_QA_OUTPUT_ROOT. Only native picker responses are substituted.
 */
import { resolvePackagedAppLayout } from "../../scripts/packaged-qa-platform.mjs";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { installAtlasPickers, openAtlasAction } from "./model-atlas-qa-helpers.mjs";
import {
  close, dialogCalls, executableFile, fileIdentity, inside, launch, plainDirectory, plainFile,
  projectRoot, requiredPath, run, sha256, waitForSavedStudyCopy,
} from "./research-model-workbench.qa.mjs";
import { fileMenuAction, waitForSnapshot } from "./workbench-qa-helpers.mjs";

const source = requiredPath("LOCI_QA_CARE_SOURCE");
const weights = requiredPath("LOCI_QA_CARE_ZIP");
const reference = requiredPath("LOCI_QA_CARE_REFERENCE");
const python = requiredPath("LOCI_QA_CARE_PYTHON");
const model = "care-planaria-3d", operation = "care_planaria_restore";
const downloadDemo = process.argv.includes("--download");
const weightsSha = "429e400ad7da95c34a1c1d636d29a18094e400f3ab5321bbb07e5a04fd488b41";
const missing = { model_id: model, platform_supported: true, runtime_ready: false, model_ready: false, ready: false };
const add = "Add microscopy or medical images", chooseEnv = "Choose Tapenade CPU environment";
const chooseZip = "Choose CARE Planaria checkpoint", openStudy = "Open research study";
const layers = {
  image: { role: "predicted Laplace location", unit: "dimensionless normalized model intensity", measured: false },
  scale: { role: "predicted Laplace scale", unit: "dimensionless normalized model intensity", measured: false },
  raw: { role: "original detector values", unit: "as supplied detector values", measured: true },
};

async function readOracle({ study, views } = {}) {
  const { stdout } = await run(python, [
    "-I", path.join(projectRoot, "scripts/qa/verify_care_planaria_native.py"), "--source", source,
    "--reference", reference, ...(study ? ["--study", study] : []), ...(views ? ["--views", views] : []),
  ], { timeout: 30_000 });
  return JSON.parse(stdout);
}

await executableFile(python, "Independent volume and PNG reader");
await plainFile(source, "Original publisher Planaria TIFF");
await plainFile(weights, "Authorized original Planaria ZIP");
const zip = await fileIdentity(weights);
assert.equal(zip.size_bytes, 3_707_769);
assert.equal(zip.sha256, weightsSha);
const oracle = await readOracle();
if (process.argv.includes("--fixture-preflight")) {
  console.log(JSON.stringify({ model_zip_sha256: zip.sha256, ...oracle }));
} else {
  await journey();
}

async function inspectRecord(page, result, src, job) {
  assert.equal(result.schema, "loci.research-result/v1");
  assert.equal(result.kind, "care-planaria-restoration-3d");
  assert.equal(result.object_count, 0);
  assert.equal(result.source_id, src.id);
  assert.equal(result.source_sha256, oracle.source_sha256);
  assert.deepEqual(result.selection, oracle.selection);
  assert.deepEqual(result.geometry, oracle.geometry);
  const record = await page.evaluate(result_id =>
    window.lociResearch.execute("result", {result_id, offset: 0, limit: 10}), result.id);
  assert.equal(record.result.id, result.id);
  assert.equal(record.result.revision_hash, result.revision_hash);
  assert.equal(record.total_rows, 0);
  assert.deepEqual(record.measurements, []);
  const p = record.provenance;
  assert.deepEqual(p.measurement_channels, []);
  assert.equal(p.planaria_nuclear_confirmed, true);
  assert.equal(p.job_id, job.id);
  assert.equal(p.series, 0);
  const receipt = p.care_planaria;
  assert.deepEqual(result.care_planaria, { ...receipt, layers, series: 0 });
  assert.equal(receipt.schema, "loci.care-planaria-region/v1");
  assert.equal(receipt.model_id, model);
  assert.equal(receipt.model_archive_sha256, weightsSha);
  assert.equal(receipt.runtime.device, "CPU");
  assert.equal(receipt.runtime.tensorflow, "2.16.2");
  assert.equal(receipt.runtime.onednn, false);
  assert.equal(receipt.runtime.tensorflow_intra_op_threads, 2);
  assert.equal(receipt.runtime.tensorflow_inter_op_threads, 1);
  if (process.platform === "win32") {
    assert.equal(receipt.runtime.runtime_files_sha256, "ac03e0189845a71eff0aaeec8fbfe1284cb452388eb7b194d6be1dcb7120a6f3");
    assert.equal(receipt.runtime.python_sha256, "0dfbe445df3da9f94456d4e91d8feda5af587fe3cfb748e4c9fb62544909d385");
  }
  assert.deepEqual(receipt.sample.output_geometry, oracle.geometry);
  assert.deepEqual(receipt.sample.source_shape_zyx, [38, 1024, 1024]);
  assert.deepEqual(receipt.sample.crop_zyx_half_open, [[5, 21], [368, 440], [529, 633]]);
  assert.deepEqual(receipt.preprocessing.window_detector_values, [431, 873]);
  assert.equal(receipt.measured.voxels_sha256, oracle.array_sha256.raw);
  assert.equal(receipt.restoration.location_zyx_sha256, oracle.array_sha256.image);
  assert.equal(receipt.restoration.scale_zyx_sha256, oracle.array_sha256.scale);
  assert.equal(receipt.restoration.valid_for_measured_intensity, false);
  return { id: result.id, revision_hash: result.revision_hash, arrays: result.arrays, receipt, job_id: job.id };
}

async function inspectPlanes(page, result, folder) {
  await fs.mkdir(folder, {mode: 0o700});
  const grid = "104 × 72 px, 16 Z planes";
  await page.getByRole("group", {name:"Image view", exact:true}).getByText(grid, {exact:true}).waitFor();
  assert.ok((await page.locator(`button[data-result-id="${result.id}"]`).innerText()).includes(grid));
  await page.getByLabel("Saved volume layers", {exact:true}).waitFor();
  assert.equal(await page.getByRole("button", {name:"Explore in Statistics & objects", exact:true}).count(), 0);
  const controls = page.getByRole("region", {name: "CARE result view", exact: true});
  await controls.waitFor({state: "visible"});
  const spacing = await controls.evaluate(group => {
    const bounds = group.getBoundingClientRect();
    const boxes = [...group.querySelectorAll("select")].map(control => control.getBoundingClientRect());
    return {
      left: Math.min(...boxes.map(box => box.left)) - bounds.left,
      right: bounds.right - Math.max(...boxes.map(box => box.right)),
      top: group.querySelector("label").getBoundingClientRect().top - bounds.top,
    };
  });
  assert.ok(spacing.left >= 12 && spacing.right >= 12 && spacing.top >= 12);
  assert.ok(Math.abs(spacing.left - spacing.right) <= 1);
  const layer = controls.getByLabel("CARE result layer", {exact: true});
  const plane = controls.getByLabel("CARE source Z plane", {exact: true});
  assert.equal(await plane.locator("option").count(), 16);
  for (const [field, semantics] of Object.entries(layers)) {
    await layer.selectOption(field);
    const liveImage = page.locator(`img[data-intensity-field="${field}"]`);
    await liveImage.waitFor({state:"visible"});
    for (const z of [6, 14, 21]) {
      const index = z - 6;
      await plane.selectOption({index});
      const view = await page.evaluate(args => window.lociResearch.execute("result_view", args),
        { result_id: result.id, revision_hash: result.revision_hash, axis: "z", index, field });
      assert.equal(view.field, field);
      assert.equal(view.measured, semantics.measured);
      assert.equal(view.unit, semantics.unit);
      assert.equal(view.basis, semantics.role);
      assert.equal(view.native_z_index, z - 1);
      assert.equal(view.index, index);
      assert.equal(view.result_id, result.id);
      assert.equal(view.revision_hash, result.revision_hash);
      assert.equal(view.source_id, result.source_id);
      assert.equal(view.source_sha256, oracle.source_sha256);
      assert.equal(view.series, 0);
      assert.equal(view.label_image, null);
      assert.deepEqual(view.selection, oracle.selection);
      assert.deepEqual(view.geometry, oracle.geometry);
      assert.deepEqual(view.origin_zyx, [5,368,529]);
      assert.deepEqual(view.shape, [16,72,104]);
      assert.match(view.image, /^data:image\/png;base64,/);
      // Wait for the displayed image, not merely the select element or a background IPC response.
      const src = await page.waitForFunction(({field, expected}) => {
        const img = document.querySelector(`img[data-intensity-field="${field}"]`);
        return img?.complete && img.naturalWidth === 104 && img.naturalHeight === 72 &&
          img.currentSrc === expected ? img.currentSrc : null;
      }, {field, expected:view.image}, {timeout:30_000});
      const encoded = await src.jsonValue();
      assert.equal(await plane.inputValue(), String(z));
      await page.getByRole("group", {name:"Image view",exact:true})
        .getByText(`XY, Z ${view.native_z_index + 1}, T ${result.selection.t + 1}`, {exact:true}).waitFor();
      await src.dispose();
      await fs.writeFile(path.join(folder, `${field}-z${z}.png`),
        Buffer.from(encoded.slice("data:image/png;base64,".length), "base64"), {flag:"wx"});
    }
  }
  // Independently decode each actual displayed PNG and compare every RGB pixel with the
  // min/max projection of the original raw TIFF plane or the independent platform tensor.
  assert.deepEqual((await readOracle({views:folder})).plane_rgb_sha256, oracle.plane_rgb_sha256);
}

async function journey() {
  const runtime = requiredPath("LOCI_QA_CARE_RUNTIME");
  await plainDirectory(runtime, "Local shared StarDist CPU environment");
  const bundle = await fs.realpath(requiredPath("LOCI_PACKAGED_APP"));
  const requested = requiredPath("LOCI_QA_OUTPUT_ROOT");
  const output = path.join(await fs.realpath(path.dirname(requested)), path.basename(requested));
  for (const asset of [bundle, runtime, reference, path.dirname(source), path.dirname(weights)])
    assert.ok(!inside(await fs.realpath(asset), output), "Use a separate new evidence directory");
  assert.ok(!inside(projectRoot, output) || inside(path.join(projectRoot,".loci/evidence"), output));
  const { executable: executablePath, resourcesDir: resources, worker } = resolvePackagedAppLayout(bundle);
  const build = JSON.parse(await fs.readFile(path.join(resources, "loci-build-identity.json"), "utf8"));
  assert.match(process.env.LOCI_QA_SOURCE_COMMIT ?? "", /^[0-9a-f]{7,40}$/);
  assert.equal(build.sourceRevision, process.env.LOCI_QA_SOURCE_COMMIT);
  assert.equal(build.sourceDirty, false);
  await fs.mkdir(output,{mode:0o700});
  const saved = path.join(output,"Restored Planaria.loci-study");
  const report = {status:"running",stage:"launch",build,source_sha256:oracle.source_sha256,
    reference_comparison:oracle.reference_comparison,
    weights_sha256:weightsSha, selection:oracle.selection, expected_plane_rgb_sha256:oracle.plane_rgb_sha256,
    asar_sha256:await sha256(path.join(resources,"app.asar")),
    worker_sha256:await sha256(worker)};
  let app;
  async function start(profile, opens, savePath) {
    const launched = await launch(path.join(output,profile),[],{executablePath});
    app = launched.app;
    launched.page.setDefaultTimeout(60_000);
    await installAtlasPickers(app,opens,savePath);
    return launched.page;
  }
  const status = page => page.evaluate(() => window.lociResearch.carePlanariaStatus());
  try {
    const page = await start("first-profile", [{title:add,file:source},{title:chooseEnv,property:"openDirectory",file:runtime},
      ...(downloadDemo ? [] : [{title:chooseZip,file:weights}])],saved);
    report.stage = "open original series";
    await page.getByRole("button",{name:"Open images",exact:true}).click();
    const before = await waitForSnapshot(page,s=>s?.sources.length === 1,"published Planaria stack");
    const [src] = before.sources;
    assert.equal(src.name,path.basename(source));
    assert.equal(src.sha256,oracle.source_sha256);
    assert.equal(src.source_kind,"native");
    assert.equal(src.metadata.selected_series,0);
    assert.deepEqual(src.metadata.channel_dtypes,["uint16"]);
    assert.deepEqual(src.metadata.levels[0].dimensions,{t:1,c:1,z:38,y:1024,x:1024,s:1});
    assert.equal(src.metadata.levels[0].calibration,null);
    assert.deepEqual(before.results,[]);
    await page.locator(`[data-viewer-source="${src.id}"][data-prepared="true"]`).waitFor();
    report.stage = "set up shared runtime and publisher checkpoint";
    report.checkpoint_setup = downloadDemo ? "publisher HTTPS download" : "verified offline ZIP";
    await openAtlasAction(page,model,"Restore a 3D region");
    const panel = page.getByRole("region",{name:"CARE Planaria restoration",exact:true});
    assert.deepEqual(await status(page),missing);
    await panel.getByRole("button",{name:"Choose installed CPU environment…",exact:true}).click();
    await panel.getByText("Shared StarDist CPU runtime registered.",{exact:true}).waitFor({timeout:180_000});
    await panel.getByRole("button",{name:downloadDemo ? "Download demo checkpoint (3.7 MB)" : "Choose local checkpoint ZIP…",exact:true}).click();
    await panel.getByText("CARE checkpoint verified.",{exact:true}).waitFor({timeout:120_000});
    assert.deepEqual(await status(page),{...missing,model_ready:true,runtime_ready:true,ready:true});
    report.stage = "apply exact native crop";
    await panel.getByText("Edit native region",{exact:true}).click();
    for (const [name,value] of Object.entries({"First X":530,"First Y":369,"First Z":6,Width:104,Height:72,Depth:16}))
      await panel.getByLabel(name,{exact:true}).fill(String(value));
    await panel.getByRole("button",{name:"Apply region",exact:true}).click();
    await panel.getByText("X 530–633, Y 369–440, Z 6–21 (1-based)",{exact:true}).waitFor();
    const predict = panel.getByRole("button",{name:"Run and save restoration",exact:true});
    await predict.and(panel.locator("button:enabled")).waitFor();
    await page.screenshot({path:path.join(output,"01-native-crop-ready.png")});
    report.stage = "preview restored signal against the original plane";
    await panel.getByRole("button",{name:"Preview restoration",exact:true}).click();
    const preview = panel.getByRole("figure",{name:"CARE restoration preview"});
    await preview.getByAltText("Predicted CARE intensity").waitFor({timeout:180_000});
    const initial = await page.evaluate(() => window.lociResearch.getSnapshot());
    assert.equal(initial.results.length,0);
    const previewJob = initial.jobs.find(j => j.operation === "care_planaria_preview");
    assert.equal(previewJob?.state,"succeeded");
    report.preview_job = previewJob.id;
    report.stage = "restore one selected native block";
    await predict.click();
    const after = await waitForSnapshot(page,s=>{
      const job = s?.jobs.find(j=>j.operation===operation);
      if (job && ["failed","cancelled","interrupted"].includes(job.state))
        throw new Error(`CARE job ${job.state}: ${job.error ?? ""}`);
      return job?.state==="succeeded" && s.results.length===1;
    },"completed CARE restoration",300_000);
    const [result] = after.results;
    const jobs = after.jobs.filter(j=>j.operation===operation);
    assert.equal(jobs.length,1);
    const [job] = jobs;
    assert.deepEqual(job.request,{source_id:src.id,task_request:{source_id:src.id,source_sha256:src.sha256,series:0,
      selection:oracle.selection,planaria_nuclear_confirmed:true}});
    assert.match(job.request_key,/^care-planaria-run:[a-f0-9-]{36}$/);
    assert.deepEqual(job.result_ids,[result.id]);
    assert.equal(job.cancel_requested,false);
    report.job = job;
    report.result = await inspectRecord(page,result,src,job);
    report.stage = "inspect registered intensity planes";
    await panel.getByRole("button",{name:"Open saved restoration",exact:true}).click();
    await inspectPlanes(page,result,path.join(output,"live-planes"));
    await page.screenshot({path:path.join(output,"02-registered-raw-plane.png")});
    report.stage = "save study and inspect retained voxel arrays";
    const session = await page.evaluate(()=>window.lociResearch.sessionState());
    await fileMenuAction(page,"Save study");
    await waitForSavedStudyCopy(page,saved,session);
    assert.deepEqual((await dialogCalls(app)).map(c=>c.title),[add,chooseEnv,...(downloadDemo ? [] : [chooseZip]),"Save research study as"]);
    await close(app); app=undefined;
    report.saved = (await readOracle({study:saved})).study;
    assert.equal(report.saved.id,result.id);
    assert.equal(report.saved.revision_hash,result.revision_hash);
    assert.equal(report.saved.source_id,src.id);
    assert.equal(report.saved.job_id,job.id);
    assert.deepEqual(report.saved.arrays,result.arrays);
    report.stage = "cold reopen by native result history without weights";
    const cold = await start("cold-profile",[{title:openStudy,property:"openDirectory",file:saved}]);
    await cold.getByRole("button",{name:"Open study",exact:true}).click();
    const reopened = await waitForSnapshot(cold,s=>s?.project.project_id===before.project.project_id &&
      s.sources.length===1 && s.results.length===1,"cold saved Planaria study");
    assert.deepEqual(await status(cold),missing);
    assert.equal(reopened.sources[0].id,src.id);
    assert.equal(reopened.sources[0].sha256,src.sha256);
    assert.deepEqual(reopened.jobs.filter(j=>j.operation===operation),jobs);
    const [restored] = reopened.results;
    assert.deepEqual(await inspectRecord(cold,restored,reopened.sources[0],job),report.result);
    const toggle = cold.getByRole("button",{name:"Layers & results",exact:true});
    if (await toggle.getAttribute("aria-expanded") !== "true") await toggle.click();
    const row = cold.locator(`button[data-result-id="${restored.id}"]`);
    await row.click();
    await row.and(cold.locator('[aria-pressed="true"]')).waitFor();
    await inspectPlanes(cold,restored,path.join(output,"reopened-planes"));
    await cold.screenshot({path:path.join(output,"03-cold-reopened-raw-plane.png")});
    assert.deepEqual(await status(cold),missing);
    assert.deepEqual((await dialogCalls(app)).map(c=>c.title),[openStudy]);
    assert.equal(await sha256(source),oracle.source_sha256);
    assert.equal(await sha256(weights),weightsSha);
    report.status="passed"; report.cold_reopened=true;
  } catch (error) {
    report.status="failed"; report.error=String(error); throw error;
  } finally {
    try { await fs.writeFile(path.join(output,"report.json"),JSON.stringify(report,null,2)); }
    finally { if (app) await close(app); }
  }
}
