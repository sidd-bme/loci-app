/** Use LOCI_QA_LIVECELL_{SOURCE,WEIGHTS,UPSTREAM,PYTHON}. --fixture-preflight needs no app.
 * The installed journey also needs LOCI_PACKAGED_APP, LOCI_QA_SOURCE_COMMIT and a fresh
 * LOCI_QA_OUTPUT_ROOT. Only native file pickers are substituted.
 * --download reviews and confirms the managed Zenodo download in the installed app.
 */
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { installAtlasPickers, openAtlasAction } from "./model-atlas-qa-helpers.mjs";
import { close, dialogCalls, executableFile, fileIdentity, launch, plainFile, projectRoot, requiredPath, run, sha256,
  waitForSavedStudyCopy } from "./research-model-workbench.qa.mjs";
import { fileMenuAction, waitForSnapshot } from "./workbench-qa-helpers.mjs";
import { resolvePackagedAppLayout } from "../../scripts/packaged-qa-platform.mjs";

const download = process.argv.includes("--download");
const preflight = process.argv.includes("--fixture-preflight");
const source = requiredPath("LOCI_QA_LIVECELL_SOURCE");
const weights = !download || preflight ? requiredPath("LOCI_QA_LIVECELL_WEIGHTS") : null;
const upstream = requiredPath("LOCI_QA_LIVECELL_UPSTREAM");
const python = requiredPath("LOCI_QA_LIVECELL_PYTHON");
const model = "livecell-phase-contrast";
const weightsSha = "4453051c9604d68390b1a61b24a8d947f5af380e4f90c6065d8430b89150ef5c";
const add = "Add microscopy or medical images", choose = "Choose LIVECell checkpoint";
const status = page => page.evaluate(() => window.lociResearch.nativeZooStatus("livecell"));
async function independent(study, preview) {
  const args = ["-I", "-B", path.join(projectRoot,"scripts/qa/verify_livecell_native.py"),
    "--source", source, "--upstream", upstream];
  if (study) args.push("--study", study);
  if (preview) args.push("--preview", preview);
  const {stdout} = await run(python,args,{timeout:60_000});
  return JSON.parse(stdout);
}
if (weights) {
  await plainFile(weights, "Original LIVECell checkpoint");
  const artifact = await fileIdentity(weights);
  assert.equal(artifact.sha256,weightsSha);
  assert.equal(artifact.size_bytes,115_905_637);
}
await executableFile(python, "Independent fixture decoder");
await plainFile(source, "Published LIVECell reference field");
const oracle = await independent();
if (preflight) {
  console.log(JSON.stringify({weights_sha256:weightsSha,...oracle}));
} else {
  await journey();
}

async function journey() {
  const bundle = await fs.realpath(requiredPath("LOCI_PACKAGED_APP"));
  const { executable: executablePath, resourcesDir: resources, worker, asar } =
    resolvePackagedAppLayout(bundle, { label: "LIVECell packaged QA" });
  await plainFile(executablePath, "Packaged Loci", true);
  await plainFile(worker, "Packaged worker", true);
  await plainFile(asar, "Packaged app.asar");
  const build = JSON.parse(await fs.readFile(path.join(resources,"loci-build-identity.json"),"utf8"));
  assert.match(process.env.LOCI_QA_SOURCE_COMMIT ?? "",/^[0-9a-f]{7,40}$/);
  assert.equal(build.sourceRevision,process.env.LOCI_QA_SOURCE_COMMIT);
  assert.equal(build.sourceDirty,false);
  const output = requiredPath("LOCI_QA_OUTPUT_ROOT");
  await fs.mkdir(output,{mode:0o700});
  const saved = path.join(output,"LIVECell phase contrast.loci-study");
  const report = {status:"running",stage:"launch",build,oracle,weights_sha256:weightsSha,
    asar_sha256:await sha256(asar),worker_sha256:await sha256(worker)};
  report.checkpoint_route = download ? "managed Zenodo download" : "local checkpoint";
  let app;
  async function start(profile,opens,savePath) {
    const launched = await launch(path.join(output,profile),[],{executablePath});
    app = launched.app;
    launched.page.setDefaultTimeout(60_000);
    await installAtlasPickers(app,opens,savePath);
    return launched.page;
  }
  try {
    const picks = [{title:add,file:source}];
    if (!download) picks.push({title:choose,file:weights});
    const page = await start("first",picks,saved);
    await page.getByRole("button",{name:"Open images",exact:true}).click();
    const before = await waitForSnapshot(page,s=>s?.sources.length===1,"original LIVECell field");
    const [src] = before.sources;
    assert.equal(src.sha256,oracle.source_sha256);
    assert.deepEqual(src.metadata.channel_dtypes,["uint8"]);
    assert.equal(src.metadata.levels[0].calibration,null);
    await page.locator(`[data-viewer-source="${src.id}"][data-prepared="true"]`).waitFor();
    await openAtlasAction(page,model,"Run LIVECell on this plane");
    const panel=page.getByRole("region",{name:"LIVECell phase contrast",exact:true});
    report.stage="install exact checkpoint";
    assert.equal((await status(page)).model_ready,false);
    if (download) {
      const confirm = panel.getByRole("button",{name:"Download and verify checkpoint",exact:true});
      await panel.getByText("Zenodo, 110.5 MiB, CC BY 4.0.",{exact:true}).waitFor();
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
    assert.equal((await status(page)).ready,true);
    await panel.getByText("Edit native region",{exact:true}).click();
    for(const [label,value] of Object.entries({"First X":1,"First Y":1,Width:512,Height:512})) {
      await panel.getByLabel(label,{exact:true}).fill(String(value));
    }
    await panel.getByRole("button",{name:"Apply region",exact:true}).click();
    await panel.getByText(/X 1–512, Y 1–512/).waitFor();
    const preview=panel.getByRole("button",{name:"Preview region",exact:true});
    report.stage="cancel preview";
    await preview.click();
    await panel.getByRole("button",{name:"Cancel job",exact:true}).click();
    const cancelled=await waitForSnapshot(page,s=>s?.jobs.some(j=>j.operation==="livecell_preview" && j.state==="cancelled"),"cancelled LIVECell preview");
    const cancelledJob=cancelled.jobs.find(j=>j.operation==="livecell_preview" && j.state==="cancelled");
    assert.equal(cancelledJob.cancel_requested,true);
    assert.deepEqual(cancelledJob.result_ids,[]);
    assert.deepEqual(cancelled.results,[]);
    report.cancelled_job=cancelledJob.id;
    report.stage="preview real labels";
    await preview.click();
    const img=panel.getByRole("img",{name:"Predicted cells over phase contrast",exact:true});
    await img.waitFor({timeout:180_000});
    const srcUrl=await img.getAttribute("src");
    assert.match(srcUrl,/^data:image\/png;base64,/);
    const png = Buffer.from(srcUrl.split(",")[1],"base64");
    assert.deepEqual([png.readUInt32BE(16),png.readUInt32BE(20)],[512,512]);
    await fs.writeFile(path.join(output,"native-preview.png"),png,{flag:"wx"});
    report.preview_outline_pixels=(await independent(undefined,path.join(output,"native-preview.png"))).preview_outline_pixels;
    await page.screenshot({path:path.join(output,"01-preview.png")});
    const pilot=await waitForSnapshot(page,s=>s?.jobs.some(j=>j.operation==="livecell_preview" && j.state==="succeeded"),"successful preview");
    assert.deepEqual(pilot.results,[]);
    report.stage="publish native labels and raw measurements";
    await panel.getByRole("button",{name:"Run and save cell labels",exact:true}).click();
    const after=await waitForSnapshot(page,s=>{
      const j=s?.jobs.find(j=>j.operation==="livecell_segment");
      if(j && ["failed","cancelled","interrupted"].includes(j.state)) throw new Error(j.error??j.state);
      return j?.state==="succeeded" && s.results.length===1;
    },"saved LIVECell labels",180_000);
    const [result]=after.results;
    assert.equal(result.source_id,src.id);
    assert.equal(result.kind,"livecell-cells-2d");
    assert.equal(result.object_count,oracle.objects);
    assert.deepEqual(result.selection,oracle.selection);
    assert.equal(result.livecell.weights_sha256,weightsSha);
    assert.equal(result.livecell.runtime.torch, process.platform === "win32" ? "2.13.0+cpu" : "2.13.0");
    assert.equal(result.livecell.pixel_sha256.labels,oracle.labels_sha256);
    await panel.getByRole("button",{name:"Open saved cell labels",exact:true}).click();
    await page.screenshot({path:path.join(output,"02-saved.png")});
    report.stage="save and independently read the study";
    const session=await page.evaluate(()=>window.lociResearch.sessionState());
    await fileMenuAction(page,"Save study");
    await waitForSavedStudyCopy(page,saved,session);
    report.dialogs = (await dialogCalls(app)).map(c=>c.title);
    assert.deepEqual(report.dialogs,download ? [add,"Save research study as"] : [add,choose,"Save research study as"]);
    await close(app); app=undefined;
    report.saved=(await independent(saved)).study;
    assert.equal(report.saved.id,result.id);
    assert.equal(report.saved.revision_hash,result.revision_hash);
    report.stage="cold reopen without checkpoint";
    const cold=await start("cold",[{title:"Open research study",property:"openDirectory",file:saved}]);
    await cold.getByRole("button",{name:"Open study",exact:true}).click();
    const opened=await waitForSnapshot(cold,s=>s?.project.project_id===before.project.project_id && s.results.length===1,"cold-reopened LIVECell study");
    assert.equal((await status(cold)).model_ready,false);
    assert.deepEqual(opened.results[0].arrays,result.arrays);
    assert.deepEqual(opened.results[0].livecell,result.livecell);
    assert.equal(opened.results[0].revision_hash,result.revision_hash);
    const toggle=cold.getByRole("button",{name:"Layers & results",exact:true});
    if(await toggle.getAttribute("aria-expanded")!=="true") await toggle.click();
    const row=cold.locator(`button[data-result-id="${result.id}"]`);
    await row.click(); await row.and(cold.locator('[aria-pressed="true"]')).waitFor();
    await cold.screenshot({path:path.join(output,"03-cold-reopened.png")});
    assert.deepEqual((await independent(saved)).study,report.saved);
    assert.equal(await sha256(source),oracle.source_sha256);
    assert.deepEqual((await dialogCalls(app)).map(c=>c.title),["Open research study"]);
    report.status="passed";
  } catch(error) {
    report.status="failed";report.error=String(error);throw error;
  } finally {
    try {await fs.writeFile(path.join(output,"report.json"),JSON.stringify(report,null,2));}
    finally {if(app) await close(app);}
  }
}
