/** Packaged macOS crash recovery. Run with Node 24+, LOCI_PACKAGED_APP,
 * LOCI_QA_SOURCE_COMMIT and LOCI_QA_OUTPUT_ROOT. With no LOCI_QA_PAIRED_ORACLE
 * the checked-in fixture generator prepares five small images in the new output.
 * LOCI_QA_REFERENCE_PYTHON may select a Python 3.11+ with numpy and tifffile.
 * Supplying LOCI_QA_PACKAGE_RECEIPT also checks the three prior signed-component digests.
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import fs from "node:fs/promises";
import { _electron } from "playwright";
import { fileMenuAction, selectWorkbenchTool, waitForSnapshot } from "./workbench-qa-helpers.mjs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
const exec = promisify(execFile);
const repo = path.resolve(import.meta.dirname, "../..");
const expectedPin = process.env.LOCI_QA_SOURCE_COMMIT;
const root = process.env.LOCI_QA_OUTPUT_ROOT;
const existingOracle = process.env.LOCI_QA_PAIRED_ORACLE;
const qualificationPath = process.env.LOCI_QA_PACKAGE_RECEIPT;
assert.equal(process.platform, "darwin");
assert.match(expectedPin ?? "", /^[0-9a-f]{40}$/);
for (const value of [root, process.env.LOCI_PACKAGED_APP])
  assert.ok(path.isAbsolute(value ?? ""));
for (const value of [existingOracle, qualificationPath])
  if (value)
    assert.ok(path.isAbsolute(value));
await fs.mkdir(root, { recursive: true });
const output = await fs.mkdtemp(path.join(root, "study-recovery-"));
const oraclePath = existingOracle ?? path.join(output, "seed", "oracle.json");
const appPath = await fs.realpath(process.env.LOCI_PACKAGED_APP);
const contents = path.join(appPath, "Contents");
const executable = path.join(contents, "MacOS/Loci");
const worker = path.join(contents, "Resources/loci-engine/loci-engine");
const profile = path.join(output, "profile");
const json = async (file) => JSON.parse(await fs.readFile(file, "utf8"));
const hash = async (file) => {
  const h = createHash("sha256");
  for await (const chunk of createReadStream(file))
    h.update(chunk);
  return h.digest("hex");
};
const python = process.env.LOCI_QA_REFERENCE_PYTHON ?? path.join(repo, "engine/.venv/bin/python");
const fixtureTool = new URL("../../scripts/qa/study_recovery_fixture.py", import.meta.url);
const fixture = async (...args) => JSON.parse((await exec(python, ["-B", fileURLToPath(fixtureTool), ...args], { maxBuffer: 32 * 1024 ** 2 })).stdout);
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

async function poll(read, accept, timeout, label) {
  const deadline = Date.now() + timeout;
  let value;
  do {
    value = await read();
    if (accept(value))
      return value;
    await pause(50);
  } while (Date.now() < deadline);
  throw Error("Timed out waiting for " + label);
}

async function ps(pid, field) {
  assert.ok(Number.isSafeInteger(pid) && pid > 1);
  return (await exec("/bin/ps", ["-p", String(pid), "-o", field + "="])).stdout.trim();
}

async function pidRecord(pid) {
  return { pid, ppid: Number(await ps(pid, "ppid")), executable: await ps(pid, "comm"), started: await ps(pid, "lstart") };
}
console.log(output);
const report = { schema: "loci.packaged-study-crash-recovery/v1", started_at: new Date().toISOString(), status: "running", stages: [] };
const record = async (name, details = {}) => {
  report.stages.push({ name, at: new Date().toISOString(), ...details });
  await fs.writeFile(path.join(output, "receipt.json"), JSON.stringify(report, null, 2) + "\n");
  console.log(name);
};
let app, page, panel, main, study, oracle, prepared, sqlite, baseline;
let nextHash;
const frozenMenus = { name: "Saved comparisons", exact: true };
const select = () => panel.getByRole("combobox", frozenMenus);
const button = name => panel.getByRole("button", { name, exact: true });
const statuses = () => panel.getByText("Reading paired comparison…", { exact: true });

async function verifyMain() {
  const current = await pidRecord(app.process().pid);
  assert.deepEqual(current, main);
  assert.equal(current.ppid, process.pid);
  assert.equal(await fs.realpath(current.executable), executable);
  assert.ok((await ps(current.pid, "args")).includes("--user-data-dir=" + profile));
  const verified = await app.evaluate(({ app, screen, BrowserWindow }) => ({ profile: app.getPath("userData"),
    screens: screen.getAllDisplays().length, display: screen.getDisplayMatching(BrowserWindow.getAllWindows()[0].getBounds()).id, primary: screen.getPrimaryDisplay().id }));
  assert.equal(await fs.realpath(verified.profile), await fs.realpath(profile));
  assert.ok(verified.screens >= 1);
  assert.equal(verified.display, verified.primary);
  return { ...current, profile, display: verified.display };
}

async function launch() {
  const env = { ...process.env };
  for (const key of ["NODE_OPTIONS", "ELECTRON_RUN_AS_NODE", "PYTHONPATH", "LOCI_QA_SECONDARY_DISPLAY"])
    delete env[key];
  app = await _electron.launch({ executablePath: executable, args: ["--user-data-dir=" + profile], cwd: output, env });
  page = await app.firstWindow();
  main = await pidRecord(app.process().pid);
  await verifyMain();
  await app.evaluate(({ dialog }, study) => {
    dialog.showOpenDialog = async (...args) => {
      if (args.at(-1)?.title !== "Open research study")
        throw Error("Unexpected native open dialog");
      return { canceled: false, filePaths: [study] };
    };
  }, study);
  await page.locator("main.image-first-empty, main.image-first-workbench").waitFor();
}

async function studyReady() {
  const s = await page.evaluate(() => window.lociResearch.getSnapshot()).catch(() => null);
  const automatic = s?.results?.some(r => r.id === oracle.reference_field.result_id) === true;
  const home = page.locator("main.image-first-empty");
  const initialActions = await home.isVisible() ? await home.getByRole("button").allTextContents() : [];
  const session = await page.evaluate(() => window.lociResearch.sessionState());
  if (!automatic)
    await fileMenuAction(page, "Open study");
  const snapshot = await waitForSnapshot(page, s => s?.results?.some(r => r.id === oracle.reference_field.result_id), "paired study");
  for (const field of [oracle.reference_field, oracle.comparison_field]) {
    assert.ok(snapshot.results.some(r => r.id === field.result_id && r.revision_hash === field.revision_hash));
  }
  await selectWorkbenchTool(page, "Study", "Cells");
  await page.getByRole("combobox", { name: "Saved cell table", exact: true }).selectOption(oracle.table_id);
  panel = page.locator('[data-cells-table-id="' + oracle.table_id + '"]').getByRole("region", { name: "Paired replicate comparison" });
  await panel.waitFor();
  const disclosure = button("Paired conditions");
  if (await disclosure.getAttribute("aria-expanded") !== "true")
    await disclosure.click();
  await select().waitFor();
  return { opened: automatic ? "automatic" : "Open study", initial_actions: initialActions, initial_session: session, sources: snapshot.sources.length, results: snapshot.results.length };
}

async function options() {
  return await select().locator("option").evaluateAll(xs => xs.map(o => o.value).filter(Boolean).sort());
}

async function showSaved(value) {
  await select().selectOption(value);
  const region = panel.locator('[data-comparison-sha256="' + value + '"]');
  await region.waitFor();
  assert.equal(Number(await region.locator("[data-mean-difference]").getAttribute("data-mean-difference")), oracle.difference);
  const stored = await page.evaluate(request => window.lociResearch.execute("experiment_observations_contrast_get", request), { table_id: oracle.table_id, report_hash: oracle.report_hash, comparison_sha256: value });
  assert.deepEqual([stored.pairs[0].reference_mean, stored.pairs[0].comparison_mean, stored.pairs[0].difference], [oracle.reference_mean, oracle.comparison_mean, oracle.difference]);
  return stored;
}

async function previewName(name) {
  await panel.getByLabel("Comparison name").fill(name);
  await button("Preview comparison").click();
  const view = panel.getByRole("region", { name: "Comparison results" });
  await view.getByRole("heading", { name, exact: true }).waitFor();
  const id = await view.getAttribute("data-comparison-sha256");
  assert.match(id, /^[0-9a-f]{64}$/);
  return id;
}

function lock(mode) {
  assert.equal(sqlite, undefined);
  const database = path.join(study, "study.sqlite3");
  sqlite = new DatabaseSync(database);
  assert.equal(sqlite.prepare("pragma journal_mode").get().journal_mode, "delete");
  sqlite.exec(mode === "read" ? "BEGIN" : "BEGIN EXCLUSIVE");
  sqlite.prepare("SELECT count(*) FROM documents").get();
}

function unlock() {
  if (sqlite) {
    try {
      sqlite.exec("ROLLBACK");
    }
    finally {
      sqlite.close();
      sqlite = undefined;
    }
  }
}

async function ownedWorkers() {
  const rows = (await exec("/bin/ps", ["-axo", "pid=,ppid="])).stdout.trim().split("\n");
  const pids = rows.map(row => row.trim().split(/\s+/).map(Number)).filter(([, ppid]) => ppid === main.pid);
  const records = [];
  for (const [pid] of pids) {
    const current = await pidRecord(pid).catch(() => null);
    if (current?.ppid === main.pid && current.executable === worker)
      records.push(current);
  }
  return records;
}

async function remaining(records) {
  const live = [];
  for (const prior of records) {
    const current = await pidRecord(prior.pid).catch(() => null);
    const status = await ps(prior.pid, "stat").catch(error => {
      if (error.code === 1 && !error.stderr) return "";
      throw error;
    });
    if (current?.started === prior.started && current.executable === prior.executable && status && !status.startsWith("Z")) {
      live.push(current);
    }
  }
  return live;
}

async function journalWriter() {
  const journal = path.join(study, "study.sqlite3-journal");
  const journalBytes = await poll(() => fs.stat(journal).then(s => s.size).catch(() => 0), n => n > 512, 7000, "actual SQLite rollback journal");
  // The interrupted writer may leave an unowned rollback journal until the next
  // writer opens it. Wait for an actual descriptor, even when the file exists.
  const pids = await poll(async () => {
    const ids = await exec("/usr/sbin/lsof", ["-t", journal]).then(r => r.stdout.trim()).catch(error => {
      if (error.code === 1 && !error.stderr)
        return "";
      throw error;
    });
    return ids ? ids.split(/\s+/).map(Number) : [];
  }, ids => ids.length > 0, 6000, "open worker journal descriptor");
  assert.equal(pids.length, 1, "Refuse ambiguous SQLite writer");
  const writer = await pidRecord(pids[0]);
  assert.equal(writer.ppid, main.pid);
  assert.equal(await fs.realpath(writer.executable), worker);
  const open = await exec("/usr/sbin/lsof", ["-a", "-p", String(writer.pid), "-Fn", journal]);
  assert.ok(open.stdout.split("\n").includes("n" + journal));
  return { writer, journalBytes };
}

async function state() { return await fixture("state", study); }

async function assertDurable(expected) {
  const s = await state();
  assert.deepEqual(s.result_records, prepared.state.result_records);
  assert.deepEqual(s.source_bindings, prepared.state.source_bindings);
  assert.deepEqual(s.other_documents, prepared.state.other_documents);
  assert.deepEqual(s.artifacts, prepared.state.artifacts);
  assert.deepEqual(s.comparisons.map(x => x.comparison_sha256).sort(), [...expected].sort());
  assert.deepEqual(s.comparisons.find(x => x.comparison_sha256 === baseline.comparison_sha256), baseline);
}
try {
  const identity = await json(path.join(contents, "Resources/loci-build-identity.json"));
  assert.equal(identity.sourceDirty, false);
  assert.equal(identity.sourceRevision, expectedPin);
  const tree = await exec("git", ["-C", repo, "rev-parse", expectedPin + "^{tree}"]);
  assert.equal(identity.sourceTree, tree.stdout.trim());
  await exec("/usr/bin/codesign", ["--verify", "--deep", "--strict", appPath], { timeout: 120000 });
  const digests = { executable: await hash(executable), app_asar: await hash(path.join(contents, "Resources/app.asar")), worker: await hash(worker) };
  if (qualificationPath) {
    const prior = await json(qualificationPath);
    assert.equal(prior.status, "passed");
    assert.deepEqual(identity, prior.build);
    assert.deepEqual(digests, prior.signed_components_sha256);
  }
  report.build = { identity, app: appPath, hashes: digests, driver_sha256: await hash(fileURLToPath(import.meta.url)), fixture_helper_sha256: await hash(fileURLToPath(fixtureTool)) };
  if (!existingOracle) {
    await exec(python, [path.join(repo, "scripts/qa/paired_replicate_fixture.py"), "--cli", path.join(contents, "Resources/bin/loci"), "--output", path.dirname(oraclePath)], { timeout: 120000 });
  }
  prepared = await fixture("prepare", oraclePath, path.join(output, "fixture"), worker);
  study = prepared.study;
  oracle = prepared.oracle;
  const originals = prepared.state.comparisons;
  assert.ok(originals.length <= 1, "Use a paired fixture with at most one saved comparison.");
  await record("fixture prepared", { table_id: oracle.table_id, report_hash: oracle.report_hash, generated: !existingOracle });
  await launch();
  await studyReady();
  if (originals.length) {
    baseline = originals[0];
  }
  else {
    await panel.getByRole("combobox", { name: "Reference condition", exact: true }).selectOption(oracle.reference_condition);
    await panel.getByRole("combobox", { name: "Comparison condition", exact: true }).selectOption(oracle.comparison_condition);
    await panel.getByRole("combobox", { name: "Pair " + oracle.reference_replicate, exact: true }).selectOption(oracle.comparison_replicate);
    await panel.getByLabel("Pairing rationale").fill("The fixture declares this pair before interruption.");
    const id = await previewName("Original saved paired comparison");
    await button("Save comparison").click();
    await poll(() => select().inputValue(), value => value === id, 10000, "original saved comparison");
    baseline = await showSaved(id);
    assert.deepEqual((await state()).comparisons, [baseline]);
  }
  assert.deepEqual(await showSaved(baseline.comparison_sha256), baseline);
  await record("original recovered from normal UI", { main: await verifyMain(), pair: baseline.pairs[0] });
  nextHash = await previewName("Recovery writer retry");
  await assert.rejects(fs.stat(path.join(study, "study.sqlite3-journal")), { code: "ENOENT" });
  lock("read"); // Retains a real reader so the actual writer cannot finish its commit.
  await button("Save comparison").click();
  await statuses().waitFor();
  const { writer, journalBytes } = await journalWriter();
  await verifyMain();
  assert.deepEqual(await pidRecord(writer.pid), writer);
  await record("worker interruption armed", { writer, journalBytes, preview_sha256: nextHash });
  assert.deepEqual(await pidRecord(writer.pid), writer);
  process.kill(writer.pid, "SIGKILL");
  await poll(() => ps(writer.pid, "stat").catch(() => ""), s => !s || s.startsWith("Z"), 4000, "owned writer exit");
  unlock();
  const alert = panel.getByRole("alert");
  await alert.waitFor();
  await record("worker failure visible", { message: await alert.innerText() });
  await assertDurable([baseline.comparison_sha256]);
  assert.deepEqual(await options(), [baseline.comparison_sha256]);
  lock("read");
  await button("Save comparison").click();
  await statuses().waitFor();
  const replacement = await journalWriter();
  assert.notEqual(replacement.writer.pid, writer.pid);
  unlock();
  await poll(() => select().inputValue(), x => x === nextHash, 10000, "retried publication");
  const saved = await showSaved(nextHash);
  await assertDurable([baseline.comparison_sha256, nextHash]);
  await record("one successful retry", { comparison_sha256: nextHash, pairs: saved.pairs.length, replacement_worker: replacement.writer });
  await panel.getByLabel("Comparison name").fill("Unsaved interruption draft");
  lock("exclusive"); // A bounded external transaction stalls this read-only preview; it never saves the draft.
  await button("Preview comparison").click();
  await statuses().waitFor();
  assert.equal(await button("Save comparison").isDisabled(), true);
  assert.equal(await panel.getByLabel("Comparison name").inputValue(), "Unsaved interruption draft");
  // The renderer is busy and the worker has opened this exact database while
  // the test holds the exclusive lock. No UI save request was issued.
  await poll(async () => {
    const held = await exec("/usr/sbin/lsof", ["-a", "-p", String(replacement.writer.pid), "-Fn", path.join(study, "study.sqlite3")]).catch(() => null);
    return held?.stdout.split("\n").includes("n" + path.join(study, "study.sqlite3"));
  }, Boolean, 6000, "owned worker waiting on the preview database");
  const ownedMain = await verifyMain();
  const previousWorkers = await ownedWorkers();
  assert.ok(previousWorkers.length);
  const closed = new Promise(resolve => app.process().once("exit", (code, signal) => resolve({ code, signal })));
  await record("application interruption armed", { main: ownedMain, active: "Reading paired comparison", preview_worker_pid: replacement.writer.pid, unsaved: "Unsaved interruption draft" });
  assert.deepEqual(await pidRecord(ownedMain.pid), main);
  assert.equal(app.process().kill("SIGKILL"), true);
  const exit = await closed;
  assert.equal(exit.signal, "SIGKILL");
  app = undefined;
  unlock();
  const survivors = await poll(() => remaining(previousWorkers), live => live.length === 0, 15000, "workers relinquished after parent exit");
  await record("owned app exited", { exit, owned_worker_pids: previousWorkers.map(w => w.pid), surviving_workers: survivors });
  await launch();
  const restart = await studyReady();
  await assertDurable([baseline.comparison_sha256, nextHash]);
  assert.deepEqual(await options(), [baseline.comparison_sha256, nextHash].sort());
  assert.equal(await select().inputValue(), "");
  assert.equal(await panel.getByRole("combobox", { name: "Reference condition", exact: true }).inputValue(), "");
  assert.equal(await panel.getByLabel("Comparison name").count(), 0);
  await record("reopened draft was empty", { restart, restored_saved_comparisons: await options() });
  assert.deepEqual(await showSaved(baseline.comparison_sha256), baseline);
  assert.deepEqual(await showSaved(nextHash), saved);
  const final = await previewName("Fresh work after forced restart");
  await button("Save comparison").click();
  await poll(() => select().inputValue(), x => x === final, 10000, "fresh saved comparison");
  await showSaved(final);
  await assertDurable([baseline.comparison_sha256, nextHash, final]);
  await record("ordinary restart and fresh work verified", { restart, main: await verifyMain(), fresh_comparison_sha256: final });
  await app.close();
  app = undefined;
  report.status = "passed";
}
catch (error) {
  report.failure = String(error.stack ?? error);
  report.status = "failed";
  throw error;
}
finally {
  unlock();
  if (app)
    await app.close().catch(() => { });
  if (prepared)
    assert.deepEqual(await fixture("fingerprint", path.dirname(oraclePath)), prepared.original_manifest);
  report.finished_at = new Date().toISOString();
  await fs.writeFile(path.join(output, "receipt.json"), JSON.stringify(report, null, 2) + "\n");
}
