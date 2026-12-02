/** Packaged native channel assignment, immutable retry and reviewed export on generated OME fields. */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, promises as fs } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { _electron as electron } from "playwright";
import { selectWorkbenchTool } from "./workbench-qa-helpers.mjs";

const run = promisify(execFile);
const root = path.resolve(import.meta.dirname, "../..");
const { LOCI_PACKAGED_APP: bundle, LOCI_QA_OUTPUT_ROOT: evidenceRoot } = process.env;
assert.ok(bundle && path.isAbsolute(bundle) && evidenceRoot && path.isAbsolute(evidenceRoot),
  "Set LOCI_PACKAGED_APP and LOCI_QA_OUTPUT_ROOT to absolute paths.");
await fs.mkdir(evidenceRoot, { recursive: true });
const output = await fs.mkdtemp(path.join(evidenceRoot, "plate-channel-roles-"));
const python = process.env.LOCI_QA_PYTHON ?? path.join(root, "engine/.venv/bin/python");
const executablePath = path.join(bundle, "Contents/MacOS/Loci");
const fixture = JSON.parse((await run(python, [path.join(root, "scripts/qa/plate_channel_fixture.py"), output],
  { env: { ...process.env, PYTHONPATH: path.join(root, "engine/src") } })).stdout);
const hash = async file => {
  const digest = createHash("sha256");
  for await (const block of createReadStream(file)) digest.update(block);
  return digest.digest("hex");
};
const files = [executablePath, path.join(bundle, "Contents/Resources/app.asar"),
  path.join(bundle, "Contents/Resources/loci-engine/loci-engine")];
const identity = () => Promise.all(files.map(hash));
const report = { runtime_sha256: await identity(), workflow: fixture.workflow.id, fields: [], status: "running" };
const errors = [];
let app, page;
async function openStudy(launch) {
  app = await electron.launch({ executablePath, args: [`--user-data-dir=${path.join(output, "user-data-" + launch)}`], timeout: 120000 });
  page = await app.firstWindow();
  page.on("pageerror", error => errors.push(error.message));
  await app.evaluate(({ dialog, BrowserWindow }, study) => {
    BrowserWindow.getAllWindows()[0].setBounds({ width: 1440, height: 960 });
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [study] });
    dialog.showMessageBox = async () => ({ response: 0, checkboxChecked: false });
  }, fixture.study);
  await page.getByRole("button", { name: "Open study", exact: true }).click();
  await page.locator(`button[data-source-id="${fixture.fields[0].id}"]`).first().waitFor();
}
const snapshot = () => page.evaluate(() => window.lociResearch.getSnapshot());
try {
  await openStudy(1);
  await page.locator(`button[data-source-id="${fixture.fields[0].id}"]`).first().click();
  await selectWorkbenchTool(page, "Workflow");
  const panel = page.getByRole("region", { name: "Visual workflow builder" });
  await panel.getByLabel("Saved workflow").selectOption(fixture.workflow.id);
  await panel.getByRole("button", { name: "Open", exact: true }).click();
  await panel.getByText("Opened revision 1.", { exact: true }).waitFor();
  await panel.locator(".workflow-batch summary").click();
  for (const field of fixture.fields) await panel.getByRole("checkbox", { name: field.name, exact: true }).check();
  await panel.getByLabel("Map channels per field").check();
  const [a, b] = fixture.fields;
  const choose = (role, field) => panel.getByLabel((role === "measurement" ? "Raw measurement" : "Segmentation input") + " for " + field.name)
    .selectOption(String(field[role]));
  await choose("segmentation", a);
  await choose("measurement", a);
  await choose("segmentation", b);
  assert.equal(await panel.getByRole("button", { name: "Preview channel mapping" }).isDisabled(), true);
  assert.equal(await panel.getByRole("button", { name: "Run mapped batch" }).isDisabled(), true);
  assert.equal((await snapshot()).jobs.length, 0);
  await choose("measurement", b);
  await panel.getByRole("button", { name: "Preview channel mapping" }).click();
  await panel.getByText("Verified assignments for 2 selected fields.").waitFor();
  assert.equal((await snapshot()).jobs.length, 0);
  await panel.locator(".workflow-role-fields").screenshot({ path: path.join(output, "channel-assignments.png") });
  await panel.getByRole("button", { name: "Run mapped batch" }).click();
  await panel.getByText("Batch requests retained. Follow Jobs for exact status and recovery.").waitFor({ timeout: 120000 });
  const jobs = (await snapshot()).jobs;
  assert.equal(jobs.length, 2);
  assert.ok(jobs.every(job => job.state === "succeeded"));
  const tasks = fixture.fields.map(field => ({
    operation: "workflow_run", source: { id: field.id, sha256: field.sha256 },
    request: jobs.find(job => job.request.source_id === field.id).request.task_request,
  }));
  const incomplete = structuredClone(tasks);
  delete incomplete[1].request.channel_roles.measurement;
  await assert.rejects(page.evaluate(value => window.lociResearch.submitBatch(value), incomplete), /measurement|channel assignment/i);
  assert.equal((await snapshot()).jobs.length, 2);

  const later = await page.evaluate(async task => {
    const batch = await window.lociResearch.submitBatch([task]);
    await window.lociResearch.cancelJob(batch.jobs[0].id);
    return batch;
  }, tasks[1]);
  await app.close(); app = null;
  await openStudy(2);
  const reopened = await snapshot();
  assert.equal(reopened.jobs.find(job => job.id === later.jobs[0].id).state, "cancelled");
  const retry = await page.evaluate(async id => {
    const batch = await window.lociResearch.retryBatch(id);
    const job = batch.jobs.find(item => item.state === "queued");
    if (!job) throw new Error("Retry did not queue the cancelled field.");
    await window.lociResearch.runBatchJob(id, job.id);
    return job;
  }, later.batch_id);
  assert.deepEqual(retry.request, later.jobs[0].request);
  assert.equal(retry.request_hash, later.jobs[0].request_hash);
  report.retry = { original: later.jobs[0].id, retry: retry.id, request_hash: retry.request_hash };
  for (const [i, field] of fixture.fields.entries()) {
    const job = jobs.find(item => item.request.source_id === field.id);
    const inspect = async id => page.evaluate(async run_id => {
      const status = await window.lociResearch.execute("workflow_status", { run_id });
      const result = await window.lociResearch.execute("result", { result_id: status.run.data.result_id, offset: 0, limit: 4 });
      return { status, result };
    }, id);
    const { status, result } = await inspect(job.id);
    const context = status.run.data;
    const metric = `${field.measurement + 1}: Reporter`;
    assert.equal(status.state, "waiting_review");
    assert.equal(context.workflow_id, fixture.workflow.id);
    assert.equal(context.definition_sha256, fixture.workflow.data.definition_sha256);
    assert.deepEqual(context.definition, fixture.workflow.data.definition);
    assert.deepEqual(context.channel_roles, tasks[i].request.channel_roles);
    assert.equal(context.selection.c, field.segmentation);
    assert.equal(context.source_sha256, await hash(path.join(output, field.name)));
    assert.deepEqual(result.measurements.map(row => row.intensity[metric].mean), field.means);
    if (i === 1) assert.deepEqual((await inspect(retry.id)).result.measurements, result.measurements);
    const destination = path.join(output, "export-" + i);
    await app.evaluate(({ dialog }, dest) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: dest }); }, destination);
    await page.locator(`button[data-source-id="${field.id}"]`).first().click();
    await selectWorkbenchTool(page, "Workflow");
    const reopenedPanel = page.getByRole("region", { name: "Visual workflow builder" });
    await reopenedPanel.getByLabel("Saved workflow").selectOption(fixture.workflow.id);
    await reopenedPanel.getByRole("button", { name: "Open", exact: true }).click();
    await reopenedPanel.getByText("Opened revision 1.", { exact: true }).waitFor();
    const details = reopenedPanel.locator(".workflow-batch");
    if (!(await details.evaluate(node => node.open))) await details.locator("summary").click();
    await details.getByLabel("Batch history").selectOption(job.request_key.split(":")[1]);
    await details.getByRole("button", { name: "Inspect mapped result", exact: true }).click();
    await reopenedPanel.getByRole("button", { name: "Mark reviewed", exact: true }).click();
    await reopenedPanel.getByRole("button", { name: "Export reviewed result", exact: true }).click();
    await reopenedPanel.getByText("2 objects · exported", { exact: true }).waitFor({ timeout: 120000 });
    const exported = JSON.parse(await fs.readFile(path.join(destination, "workflow.json"), "utf8"));
    assert.deepEqual(exported.workflow.channel_roles, context.channel_roles);
    assert.equal(exported.revision_hash, context.revision_hash);
    await run(python, ["-c", "import numpy as n,sys;a=n.load(sys.argv[1],allow_pickle=False);e=n.zeros((24,32),dtype=a.dtype);e[3:6,4:7]=1;e[11:14,14:18]=2;n.testing.assert_array_equal(a,e)", path.join(destination, "labels.npy")]);
    const manifest = JSON.parse(await fs.readFile(path.join(destination, "manifest.json"), "utf8"));
    for (const file of manifest.files) assert.equal(await hash(path.join(destination, file.name)), file.sha256);
    report.fields.push({ source_sha256: context.source_sha256, request_hash: job.request_hash, result_revision: context.revision_hash,
      channel_roles: context.channel_roles, raw_means: field.means, export_manifest_sha256: await hash(path.join(destination, "manifest.json")) });
  }
  assert.deepEqual(await identity(), report.runtime_sha256);
  assert.deepEqual(errors, []);
  report.status = "passed";
} catch (error) {
  report.status = "failed"; report.error = String(error.stack ?? error);
  if (page && !page.isClosed()) await page.screenshot({ path: path.join(output, "failure.png") }).catch(() => {});
  throw error;
} finally {
  await fs.writeFile(path.join(output, "receipt.json"), JSON.stringify(report, null, 2));
  await app?.close();
  console.log(JSON.stringify({ output, status: report.status }));
}
