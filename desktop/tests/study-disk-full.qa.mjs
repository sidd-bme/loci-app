/**
 * Native macOS Save As on a private, size-limited disk image.
 * Set LOCI_PACKAGED_APP, LOCI_QA_SOURCE_COMMIT, LOCI_QA_PAIRED_ORACLE (authored five-field control)
 * and LOCI_QA_OUTPUT_ROOT. Only the native picker's chosen path is supplied by the harness.
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";
import { _electron } from "playwright";
import { placeQaWindow } from "../../scripts/qa/display-placement.mjs";
import { fileMenuAction, waitForSnapshot } from "./workbench-qa-helpers.mjs";

const exec = promisify(execFile);
const requiredPath = (key) => {
  const value = process.env[key];
  assert.ok(value && path.isAbsolute(value), key + " requires an absolute path");
  return value;
};
const repo = path.resolve(import.meta.dirname, "../..");
const py = process.env.LOCI_QA_REFERENCE_PYTHON ?? "python3";
const bundle = requiredPath("LOCI_PACKAGED_APP");
const oraclePath = requiredPath("LOCI_QA_PAIRED_ORACLE");
const oracle = JSON.parse(await fs.readFile(oraclePath, "utf8"));
const pin = process.env.LOCI_QA_SOURCE_COMMIT;
const root = requiredPath("LOCI_QA_OUTPUT_ROOT");
assert.equal(process.platform, "darwin");
assert.match(pin ?? "", /^[a-f0-9]{40}$/u);
assert.equal(path.basename(oracle.study), "Paired engineering control.loci-study");
assert.deepEqual(oracle.fields.map(f => f.object_means), [[73], [0], [3,5], [6,12,18], [91]]);
await fs.mkdir(root, { recursive: true });
const output = await fs.mkdtemp(path.join(root, "study-disk-full-"));
const profile = path.join(output, "profile");
const media = path.join(output, "media");
const contents = path.join(bundle, "Contents");
const executable = path.join(contents, "MacOS/Loci");
const worker = path.join(contents, "Resources/loci-engine/loci-engine");
const json = async file => JSON.parse(await fs.readFile(file, "utf8"));
async function sha(file) {
  const digest = createHash("sha256");
  for await (const bytes of createReadStream(file)) digest.update(bytes);
  return digest.digest("hex");
}
async function helper(name, ...args) {
  return JSON.parse((await exec(py, ["-B", path.join(repo, "scripts/qa", name), ...args],
    { maxBuffer: 32 * 1024 ** 2 })).stdout);
}
const disk = action => helper("study_disk_image.py", action, media);
const fixture = (...args) => helper("study_recovery_fixture.py", ...args);
async function activeStudy() {
  const registry = await json(path.join(profile, "research-study.json"));
  return registry.sessions.find(record => record.sessionId === registry.activeSessionId)?.savedPath;
}
function cells(study) {
  const db = new DatabaseSync(path.join(study, "study.sqlite3"), { readOnly: true });
  try {
    const row = db.prepare("SELECT record FROM documents WHERE kind='observation_table' AND id=?").get(oracle.table_id);
    const items = JSON.parse(row.record).data.report.observations;
    for (const field of oracle.fields) {
      const values = items.filter(i => i.result_id === field.result_id).sort((a,b) => a.label-b.label).map(i => i.value);
      assert.deepEqual(values, field.object_means);
    }
    assert.equal(items.length, 8);
    return items;
  } finally { db.close(); }
}
async function waitForActive(expected) {
  const timeout = Date.now() + 30_000;
  while (Date.now() < timeout) {
    if (await activeStudy() === expected) return;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw Error("The expected saved study did not become active");
}

let app, mounted = false, failure;
const report = { schema: "loci.qa.study-disk-full/v1", status: "running", output, pageErrors: [] };
try {
  const identity = await json(path.join(contents, "Resources/loci-build-identity.json"));
  assert.equal(identity.sourceRevision, pin);
  assert.equal(identity.sourceDirty, false);
  await exec("codesign", ["--verify", "--deep", "--strict", bundle]);
  report.package = { identity, signed: true, executable: await sha(executable), worker: await sha(worker),
    asar: await sha(path.join(contents, "Resources/app.asar")) };
  const prepared = await fixture("prepare", oraclePath, path.join(output, "working"), worker);
  const study = prepared.study;
  const prior = await fixture("state", study);
  report.originalStudy = study;
  report.before = { results: prior.result_records.map(r => [r.id,r.revision_hash]), cells: cells(study),
    raw: Object.fromEntries(await Promise.all(prior.source_bindings.map(async s => [s.name,await sha(s.private_path)]))) };
  assert.equal(prior.result_records.length, 5);
  report.media = await disk("create");
  mounted = true;
  const destinations = path.join(report.media.mount, "destinations");
  const destination = path.join(destinations, "Recovered paired cells.loci-study");
  report.destination = destination;

  const env = { ...process.env };
  for (const key of ["NODE_OPTIONS","ELECTRON_RUN_AS_NODE","PYTHONPATH","LOCI_QA_SECONDARY_DISPLAY"]) delete env[key];
  app = await _electron.launch({ executablePath: executable, args: [`--user-data-dir=${profile}`], cwd: output, env });
  const page = await app.firstWindow();
  page.on("pageerror", e => report.pageErrors.push(e.message));
  const native = await app.evaluate(({ app, screen }) => ({ primary: screen.getPrimaryDisplay().id, profile: app.getPath("userData") }));
  assert.equal(await fs.realpath(native.profile), await fs.realpath(profile));
  await placeQaWindow(app, {requestedDisplay: String(native.primary), launch:"disk-full"}, report);
  await app.evaluate(({ dialog }, selection) => {
    globalThis.diskLabPickerCalls = [];
    dialog.showOpenDialog = async (...args) => {
      assertTitle(args, "Open research study");
      return { canceled: false, filePaths: [selection.study] };
    };
    dialog.showSaveDialog = async (...args) => {
      assertTitle(args, "Save research study as");
      globalThis.diskLabPickerCalls.push(selection.destination);
      return { canceled: false, filePath: selection.destination };
    };
    function assertTitle(args, expected) { if (args.at(-1)?.title !== expected) throw Error("Unexpected native picker title"); }
  }, {study, destination});
  await fileMenuAction(page, "Open study");
  const readSnapshot = () => waitForSnapshot(page, x => x?.results?.length === 5, "authored study");
  const versions = s => s.results.map(r => [r.id,r.revision_hash]).sort((a,b) => a[0].localeCompare(b[0]));
  const before = versions(await readSnapshot());
  assert.deepEqual(before, prior.result_records.map(r => [r.id,r.revision_hash]).sort((a,b) => a[0].localeCompare(b[0])));
  await waitForActive(study);
  report.filled = await disk("fill");
  assert.equal(report.filled.after.available, 0);
  const save = page.getByRole("button", { name: "Save study", exact: true });
  await save.click();
  const alert = page.getByRole("alert").filter({hasText: /disk space/i});
  await alert.waitFor();
  report.refusal = await alert.innerText();
  assert.match(report.refusal, /free space|free up space/i);
  assert.match(report.refusal, /try again|retry/i);
  assert.doesNotMatch(report.refusal, /\/Volumes\/|\.loci-save-/);
  assert.equal(await activeStudy(), study);
  assert.deepEqual(versions(await readSnapshot()), before);
  assert.deepEqual(await fs.readdir(destinations), []);
  assert.deepEqual(await fixture("state", study), prior);
  await page.screenshot({path:path.join(output,"refusal.png")});
  await alert.getByRole("button", {name:"Dismiss"}).click();
  report.released = await disk("release");
  await save.click();
  await waitForActive(destination);
  assert.deepEqual(versions(await readSnapshot()), before);
  assert.deepEqual(await app.evaluate(() => globalThis.diskLabPickerCalls), [destination, destination]);
  assert.deepEqual((await fs.readdir(destinations)).sort(), [path.basename(destination)]);
  assert.deepEqual(await fixture("state", destination), prior);
  assert.deepEqual(await fixture("state", study), prior);
  assert.deepEqual(cells(destination), report.before.cells);
  for (const src of prior.source_bindings) assert.equal(await sha(src.private_path), report.before.raw[src.name]);
  assert.deepEqual(await fixture("fingerprint", path.dirname(oraclePath)), prepared.original_manifest);
  assert.deepEqual(report.pageErrors, []);
  await page.screenshot({path:path.join(output,"saved.png")});
  report.retry = { active: destination, picker_calls: 2, same_destination: true, cells: 8, result_revisions: 5,
    source_raw_bytes_preserved: true, original_study_science_preserved: true };
} catch(error) {
  failure = error;
} finally {
  try { if (app) await app.close(); }
  catch(error) { failure ??= error; }
  try { if (mounted) report.detached = await disk("detach"); }
  catch(error) { failure ??= error; }
  report.status = failure ? "failed" : "passed";
  if (failure) report.error = failure.stack ?? String(failure);
  await fs.writeFile(path.join(output, "receipt.json"), JSON.stringify(report,null,2)+"\n");
}
console.log(output);
if (failure) throw failure;
