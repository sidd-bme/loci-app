/** Qualify the packaged desktop against the original BioImage.IO reference files.
 * LOCI_QA_EMBRYO_REFERENCE contains the original TIFFs, NPYs and state dictionary.
 * LOCI_QA_EMBRYO_PYTHON supplies independent NumPy, tifffile and Pillow readers.
 * The GUI journey also needs LOCI_PACKAGED_APP, LOCI_QA_SOURCE_COMMIT, LOCI_QA_OUTPUT_ROOT.
 * Only native picker responses are substituted. --fixture-preflight never opens the GUI.
 * --download reviews and confirms the managed Zenodo download in the installed app.
 */
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { installAtlasPickers, openAtlasAction } from "./model-atlas-qa-helpers.mjs";
import {
  close, dialogCalls, executableFile, fileIdentity, inside, launch, plainFile, projectRoot, requiredPath, run,
  sha256, waitForSavedStudyCopy,
} from "./research-model-workbench.qa.mjs";
import { fileMenuAction, waitForSnapshot } from "./workbench-qa-helpers.mjs";
import { resolvePackagedAppLayout } from "../../scripts/packaged-qa-platform.mjs";

const download = process.argv.includes("--download");
const preflight = process.argv.includes("--fixture-preflight");
const reference = requiredPath("LOCI_QA_EMBRYO_REFERENCE");
const python = requiredPath("LOCI_QA_EMBRYO_PYTHON");
const source = path.join(reference, "sample_input_0.tif");
const weights = path.join(reference, "unet-bce-dice-cell-boundary-311021.pytorch");
const checkpoint = "dc267bebbd34da4a66ae55c15a4e056ae883f0bcc30176e5548625491690baf7";
const model = "mouse-embryo-live-3d";
const predict = "embryo_boundary_predict", preview = "embryo_boundary_preview";
const add = "Add microscopy or medical images", choose = "Choose mouse embryo checkpoint";
const openStudy = "Open research study";
if (!download || preflight) {
  await plainFile(weights, "Original embryo checkpoint");
  const identity = await fileIdentity(weights);
  assert.equal(identity.size_bytes, 65_906_813);
  assert.equal(identity.sha256, checkpoint);
}

async function oracle(study, views) {
  const {stdout} = await run(python, ["-I", "-B", path.join(projectRoot, "scripts/qa/verify_embryo_native.py"),
    "--reference", reference, ...(study ? ["--study", study] : []), ...(views ? ["--views", views] : [])]);
  return JSON.parse(stdout);
}

await executableFile(python, "Independent fixture decoder");
const fixture = await oracle();
if (preflight) {
  console.log(JSON.stringify({checkpoint, ...fixture}));
} else {
  await journey();
}

async function inspectViews(page, result, folder) {
  await fs.mkdir(folder, {mode:0o700});
  const grid = "128 × 128 px, 32 Z planes";
  await page.getByRole("group", {name:"Image view", exact:true}).getByText(grid, {exact:true}).waitFor();
  assert.ok((await page.locator(`button[data-result-id="${result.id}"]`).innerText()).includes(grid));
  await page.getByLabel("Saved volume layers", {exact:true}).waitFor();
  assert.equal(await page.getByRole("button", {name:"Explore in Statistics & objects", exact:true}).count(), 0);
  const layer = page.getByLabel("Boundary volume layer", {exact:true});
  const plane = page.getByLabel("Source Z plane", {exact:true});
  await layer.waitFor({state:"visible"});
  assert.equal(await plane.locator("option").count(), 32);
  for (const field of ["image","raw"]) {
    await layer.selectOption(field);
    await page.locator(`img[data-intensity-field="${field}"]`).waitFor({state:"visible"});
    for (const index of [0,16,31]) {
      await plane.selectOption({index});
      const view = await page.evaluate(args => window.lociResearch.execute("result_view", args),
        {result_id:result.id, revision_hash:result.revision_hash, field, axis:"z", index});
      assert.equal(view.source_sha256, fixture.files["sample_input_0.tif"]);
      assert.equal(view.source_id, result.source_id);
      assert.equal(view.result_id, result.id);
      assert.equal(view.revision_hash, result.revision_hash);
      assert.equal(view.native_z_index, index);
      assert.equal(view.series, 0);
      assert.equal(view.field, field);
      assert.equal(view.measured, field === "raw");
      assert.deepEqual(view.selection, fixture.selection);
      assert.deepEqual(view.geometry, fixture.geometry);
      assert.deepEqual(view.shape, fixture.shape_zyx);
      assert.match(view.image, /^data:image\/png;base64,/);
      // Require that the matching result image visibly rendered at the requested plane.
      const visible = await page.waitForFunction(expected => [...document.images].some(img => {
        const bounds = img.getBoundingClientRect();
        return img.complete && img.naturalWidth === 128 && img.naturalHeight === 128 &&
          bounds.width > 0 && bounds.height > 0 && img.currentSrc === expected &&
          !img.closest('figure[aria-label="Model preview"]');
      }), view.image, {timeout:30_000});
      await visible.dispose();
      await page.getByRole("group", {name:"Image view",exact:true})
        .getByText(`XY, Z ${view.native_z_index + 1}, T ${result.selection.t + 1}`, {exact:true}).waitFor();
      await fs.writeFile(path.join(folder, field+"-z"+index+".png"),
        Buffer.from(view.image.split(",")[1],"base64"), {flag:"wx"});
    }
  }
}

async function journey() {
  const bundle = await fs.realpath(requiredPath("LOCI_PACKAGED_APP"));
  const requested = requiredPath("LOCI_QA_OUTPUT_ROOT");
  const output = path.join(await fs.realpath(path.dirname(requested)),path.basename(requested));
  assert.ok(!inside(bundle,output) && !inside(await fs.realpath(reference),output));
  assert.ok(!inside(projectRoot,output) || inside(path.join(projectRoot,".loci/evidence"),output));
  const { executable: executablePath, resourcesDir: resources, worker, asar } =
    resolvePackagedAppLayout(bundle, { label: "Embryo packaged QA" });
  await plainFile(executablePath, "Packaged Loci", true);
  await plainFile(worker, "Packaged worker", true);
  await plainFile(asar, "Packaged app.asar");
  const build = JSON.parse(await fs.readFile(path.join(resources,"loci-build-identity.json"),"utf8"));
  assert.match(process.env.LOCI_QA_SOURCE_COMMIT ?? "", /^[0-9a-f]{7,40}$/);
  assert.equal(build.sourceRevision,process.env.LOCI_QA_SOURCE_COMMIT);
  assert.equal(build.sourceDirty,false);
  await fs.mkdir(output,{mode:0o700});
  const saved = path.join(output,"Embryo boundaries.loci-study");
  const report = {stage:"open source",status:"running",build,checkpoint,fixture,
    worker_sha256:await sha256(worker),
    asar_sha256:await sha256(asar)};
  report.checkpoint_route = download ? "managed Zenodo download" : "local checkpoint";
  let app;
  async function start(profile, picks, savePath) {
    const launched = await launch(path.join(output,profile),[],{executablePath});
    app = launched.app;
    launched.page.setDefaultTimeout(60_000);
    await installAtlasPickers(app,picks,savePath);
    return launched.page;
  }
  const status = page => page.evaluate(() => window.lociResearch.nativeZooStatus("embryo"));
  const initial = {model_id:model,platform_supported:true,runtime_ready:true,model_ready:false,ready:false};
  try {
    const picks = [{title:add,file:source}];
    if (!download) picks.push({title:choose,file:weights});
    const page = await start("profile",picks,saved);
    await page.getByRole("button",{name:"Open images",exact:true}).click();
    const before = await waitForSnapshot(page,s=>s?.sources.length===1,"native mouse embryo volume");
    const [src] = before.sources;
    assert.equal(src.sha256,fixture.files["sample_input_0.tif"]);
    assert.equal(src.metadata.selected_series,0);
    assert.deepEqual(src.metadata.levels[0].dimensions,{t:1,c:1,z:32,y:128,x:128,s:1});
    assert.equal(src.metadata.levels[0].calibration,null);
    assert.deepEqual(src.metadata.channel_dtypes,["float32"]);
    assert.deepEqual(before.results,[]);
    await page.locator(`[data-viewer-source="${src.id}"][data-prepared="true"]`).waitFor();
    await openAtlasAction(page,model,"Predict boundaries in this volume");
    const panel = page.getByRole("region",{name:"Mouse embryo boundaries",exact:true});
    assert.deepEqual(await status(page),initial);
    report.stage="install code-owned checkpoint";
    if (download) {
      const confirm = panel.getByRole("button",{name:"Download and verify checkpoint",exact:true});
      await panel.getByText("Zenodo, 62.9 MiB, MIT.",{exact:true}).waitFor();
      assert.ok(await confirm.isEnabled());
      assert.equal((await status(page)).model_ready,false);
      assert.deepEqual((await dialogCalls(app)).map(c=>c.title),[add]);
      await confirm.click();
    } else {
      await panel.getByRole("button",{name:"Choose local checkpoint…",exact:true}).click();
    }
    const ready = panel.getByText("Checkpoint verified. CPU ready.",{exact:true});
    const error = panel.getByRole("alert");
    await ready.or(error).first().waitFor({timeout:download ? 600_000 : 60_000});
    if (await error.isVisible()) throw new Error(await error.innerText());
    await ready.waitFor();
    assert.deepEqual(await status(page),{...initial,model_ready:true,ready:true});
    await panel.getByText("X 1–128, Y 1–128, Z 1–32 (1-based)",{exact:true}).waitFor();
    const pilotButton=panel.getByRole("button",{name:"Preview region",exact:true});
    const predictButton=panel.getByRole("button",{name:"Run and save boundary volume",exact:true});
    await pilotButton.and(panel.locator("button:enabled")).waitFor();
    assert.equal(await predictButton.isEnabled(),true);
    report.stage="cancel active prediction";
    await predictButton.click();
    await waitForSnapshot(page,s=>s?.jobs.some(j=>j.operation===predict && j.state==="running"),"running boundary prediction",120_000);
    await panel.getByRole("button",{name:"Cancel job",exact:true}).click();
    const cancelled=await waitForSnapshot(page,s=>s?.jobs.some(j=>j.operation===predict && j.state==="cancelled"),"cancelled boundary prediction",120_000);
    assert.deepEqual(cancelled.results,[]);
    assert.deepEqual(cancelled.jobs.find(j=>j.operation===predict).result_ids,[]);
    report.stage="preview original and probability";
    await pilotButton.click();
    const pilot=await waitForSnapshot(page,s=>{
      const j=s?.jobs.find(j=>j.operation===preview);
      if (j?.state==="failed") throw new Error(j.error);
      return j?.state==="succeeded";
    },"completed nonpublishing boundary preview",300_000);
    assert.deepEqual(pilot.results,[]);
    const previewJob=pilot.jobs.find(j=>j.operation===preview);
    const cache=await page.evaluate(job_id=>window.lociResearch.execute("task_preview_get",{job_id}),previewJob.id);
    const target=cache.preview.output;
    assert.equal(target.source_id,src.id);
    assert.equal(target.source_sha256,src.sha256);
    assert.equal(target.checkpoint_sha256,checkpoint);
    assert.equal(target.model_id,model);
    assert.equal(target.adopted,false);
    assert.equal(target.index,16);
    assert.deepEqual(target.selection,fixture.selection);
    for (const [alt,expected] of [["Acquired signal",target.raw_image],["Predicted boundary probability",target.image]]) {
      const image=panel.getByRole("img",{name:alt,exact:true});
      await image.waitFor();
      assert.equal(await image.getAttribute("src"),expected);
    }
    await page.screenshot({path:path.join(output,"01-native-preview.png")});
    report.stage="retry and save native result";
    await predictButton.click();
    const after=await waitForSnapshot(page,s=>{
      const failed=s?.jobs.find(j=>j.operation===predict && j.state==="failed");
      if (failed) throw new Error(failed.error);
      return s?.results.length===1 && s.jobs.some(j=>j.operation===predict && j.state==="succeeded");
    },"completed boundary prediction",300_000);
    const [result]=after.results;
    assert.equal(result.source_id,src.id);
    assert.equal(result.source_sha256,src.sha256);
    assert.equal(result.kind,"embryo-boundary-probability-3d");
    assert.equal(result.object_count,0);
    const cpuSuffix = process.platform === "win32" ? "+cpu" : "";
    assert.equal(result.embryo_boundary.runtime.versions.torch, "2.13.0" + cpuSuffix);
    assert.equal(result.embryo_boundary.runtime.versions.torchvision, "0.28.0" + cpuSuffix);
    assert.equal(result.embryo_boundary.probability_zyx_sha256,target.embryo_boundary.probability_zyx_sha256);
    assert.deepEqual(result.geometry,fixture.geometry);
    assert.deepEqual(result.selection,fixture.selection);
    report.jobs=after.jobs;
    await panel.getByRole("button",{name:"Open saved boundary volume",exact:true}).click();
    await inspectViews(page,result,path.join(output,"live-planes"));
    await page.screenshot({path:path.join(output,"02-result-raw-plane.png")});
    report.stage="save and independently read both voxel arrays";
    const session=await page.evaluate(()=>window.lociResearch.sessionState());
    await fileMenuAction(page,"Save study");
    await waitForSavedStudyCopy(page,saved,session);
    report.dialogs = (await dialogCalls(app)).map(c=>c.title);
    assert.deepEqual(report.dialogs,download ? [add,"Save research study as"] : [add,choose,"Save research study as"]);
    await close(app); app=undefined;
    const live=await oracle(saved,path.join(output,"live-planes"));
    report.study=live.study;
    report.display_rgb_sha256=live.display_rgb_sha256;
    assert.equal(live.study.id,result.id);
    assert.equal(live.study.revision_hash,result.revision_hash);
    report.stage="cold reopen without weights";
    const cold=await start("fresh-profile",[{title:openStudy,property:"openDirectory",file:saved}]);
    await cold.getByRole("button",{name:"Open study",exact:true}).click();
    const reopened=await waitForSnapshot(cold,s=>s?.project.project_id===before.project.project_id && s.results.length===1,"cold reopened embryo volume");
    assert.deepEqual(await status(cold),initial);
    assert.equal(reopened.sources[0].id,src.id);
    assert.deepEqual(reopened.results[0],result);
    const toggle=cold.getByRole("button",{name:"Layers & results",exact:true});
    if (await toggle.getAttribute("aria-expanded")!=="true") await toggle.click();
    await cold.locator(`button[data-result-id="${result.id}"]`).click();
    await inspectViews(cold,result,path.join(output,"reopened-planes"));
    assert.deepEqual(await oracle(saved,path.join(output,"reopened-planes")),live);
    await cold.screenshot({path:path.join(output,"03-cold-result.png")});
    assert.deepEqual((await dialogCalls(app)).map(c=>c.title),[openStudy]);
    assert.equal(await sha256(source),src.sha256);
    if (!download) assert.equal(await sha256(weights),checkpoint);
    report.cold_reopened=true;
    report.status="passed";
  } catch (error) {
    report.status="failed"; report.error=String(error); throw error;
  } finally {
    try { await fs.writeFile(path.join(output,"report.json"),JSON.stringify(report,null,2)); }
    finally { if (app) await close(app); }
  }
}
