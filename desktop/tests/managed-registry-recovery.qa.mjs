// Run from the private checkout. Requires LOCI_PACKAGED_APP, LOCI_QA_SOURCE_COMMIT
// and a new LOCI_QA_OUTPUT_ROOT. A single visible app uses the main display.
// --check-driver validates the test's dependencies and scope helpers without opening an app.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
const repo = git("rev-parse", "--show-toplevel");
const desktop = path.join(repo, "desktop");
const { _electron: electron } = createRequire(path.join(desktop, "package.json"))("playwright");
const { createEmptyStudy, fileMenuAction, waitForSnapshot } =
  await import(pathToFileURL(path.join(desktop, "tests", "workbench-qa-helpers.mjs")).href);
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const required = key => { const v = process.env[key]; assert(v && path.isAbsolute(v), key + " must be an absolute path"); return v; };
const readJson = async file => JSON.parse(await fs.readFile(file, "utf8"));
const contained = (root, file) => {
  const rel = path.relative(root, file);
  assert(rel && !rel.startsWith(".." + path.sep) && rel !== ".." && !path.isAbsolute(rel), "QA edit escaped its fresh root");
};
if (process.argv.includes("--check-driver")) {
  contained("/qa/root", "/qa/root/profile/research-study.json");
  assert.throws(() => contained("/qa/root", "/qa/root-adjacent/alien"));
  assert.throws(() => contained("/qa/root", "/qa/root/../alien"));
  for (const fn of [electron.launch, createEmptyStudy, fileMenuAction, waitForSnapshot]) assert.equal(typeof fn, "function");
  console.log("Driver dependencies and scope guards passed. No application launched.");
  process.exit(0);
}

assert.equal(process.platform, "darwin");
assert.notEqual(process.getuid(), 0, "The filesystem permission fault requires a non-root account.");
const pin = process.env.LOCI_QA_SOURCE_COMMIT;
assert.match(pin ?? "", /^[0-9a-f]{40}$/);
assert.equal(git("rev-parse", "HEAD"), pin, "Check out the package's source revision to run this driver.");
const appBundle = await fs.realpath(required("LOCI_PACKAGED_APP"));
const contents = path.join(appBundle, "Contents");
const identity = await readJson(path.join(contents, "Resources/loci-build-identity.json"));
assert.equal(identity.sourceDirty, false);
assert.equal(identity.sourceRevision, pin);
assert.equal(identity.sourceTree, git("rev-parse", pin + "^{tree}"));
execFileSync("/usr/bin/codesign", ["--verify", "--deep", "--strict", appBundle]);
const requestedRoot = required("LOCI_QA_OUTPUT_ROOT");
const root = path.join(await fs.realpath(path.dirname(requestedRoot)), path.basename(requestedRoot));
await fs.mkdir(root, { mode: 0o700 }); // Existence is a failure. Never reuse another run or a user's profile.
const profile = path.join(root, "profile"), registry = path.join(profile, "research-study.json");
const verifiedPath = path.join(root, "Verified study.loci-study");
const savedCopy = path.join(root, "Named example.loci-study");
await fs.mkdir(profile, { mode: 0o700 });
const receipt = { build: identity, harnessSha256: hash(await fs.readFile(import.meta.filename)), stages: [], displays: [],
  snapshots: {}, assertions: {}, started: new Date().toISOString(), status: "running" };
const checkpoint = async stage => { receipt.stages.push(stage); await fs.writeFile(path.join(root, "receipt.json"), JSON.stringify(receipt, null, 2)); };
const mark = async (name, page) => { await page.screenshot({ path: path.join(root, name + ".png") }); await checkpoint(name); };
const bytes = f => fs.readFile(f);
async function ownedFile(file) {
  contained(root, file);
  assert.equal(await fs.realpath(file), file, "Refusing a redirected test artifact");
  const stat = await fs.lstat(file);
  assert(stat.isFile() && stat.nlink === 1 && stat.uid === process.getuid(), "Test artifact must be a single-link owned regular file");
  return stat;
}
function locatorFor(page, title) { return page.locator(".recent-sessions").getByRole("button", { name: title, exact: true }); }
const statusOf = page => page.evaluate(() => window.lociResearch.sessionState());
let app, page, registryMode, movedDatabase;
let forbiddenPickers = [];
const executable = path.join(contents, "MacOS", "Loci");
async function launch() {
  app = await electron.launch({ executablePath: executable, cwd: desktop,
    args: ["--user-data-dir=" + profile], timeout: 120_000 });
  page = await app.firstWindow();
  const main = await app.browserWindow(page);
  await main.evaluate(win => new Promise((resolve, reject) => {
    const stop = () => {
      clearTimeout(timeout);
      win.removeListener("show", shown);
      win.removeListener("closed", closed);
    };
    const shown = () => { stop(); resolve(); };
    const closed = () => { stop(); reject(new Error("The test window closed before it appeared.")); };
    const timeout = setTimeout(() => { stop(); reject(new Error("The test window did not appear.")); }, 30_000);
    win.once("show", shown);
    win.once("closed", closed);
    if (win.isVisible()) shown();
  }));
  const placement = await app.evaluate(({ app, BrowserWindow, screen, session }) => {
    session.defaultSession.enableNetworkEmulation({ offline: true });
    const w = BrowserWindow.getAllWindows().find(w => w.isVisible());
    if (!w) throw new Error("The test needs the new app's visible main window.");
    const d = screen.getPrimaryDisplay();
    const area = d.workArea, width = Math.min(1320, area.width), height = Math.min(900, area.height);
    w.setBounds({ x: area.x + Math.floor((area.width-width)/2), y: area.y + Math.floor((area.height-height)/2), width, height });
    return { profile: app.getPath("userData"), display: screen.getDisplayMatching(w.getBounds()).id, primary: d.id };
  });
  assert.equal(await fs.realpath(placement.profile), profile, "App attempted to use a profile outside this run");
  assert.equal(placement.display, placement.primary);
  receipt.displays.push({ display: placement.display, primary: placement.primary });
  await page.locator("main.image-first-empty, main.image-first-workbench").first().waitFor();
  await app.evaluate(({ dialog }, savedCopy) => {
    globalThis.lociRecoveryTest = { open: null, save: null, unexpected: [] };
    for (const [method, kind, title] of [
      ["showOpenDialog", "open", "Open research study"], ["showSaveDialog", "save", "Create research study"],
    ]) {
      dialog[method] = async (...args) => {
        const allowed = globalThis.lociRecoveryTest;
        const displayed = args.at(-1)?.title;
        const file = allowed[kind];
        const expectedTitle = file === savedCopy && kind === "save" ? "Save research study as" : title;
        if (!file || expectedTitle !== displayed) {
          allowed.unexpected.push({ kind, displayed });
          throw new Error("Unexpected native picker in recovery test");
        }
        allowed[kind] = null;
        return kind === "open" ? { canceled: false, filePaths: [file] } : { canceled: false, filePath: file };
      };
    }
  }, savedCopy);
}
async function pick(kind, file) {
  contained(root, file);
  await app.evaluate((_, [k, candidate]) => { globalThis.lociRecoveryTest[k] = candidate; }, [kind, file]);
}
async function stop() {
  if (!app) return;
  forbiddenPickers.push(...await app.evaluate(() => globalThis.lociRecoveryTest?.unexpected ?? []));
  const closed = app.waitForEvent("close", { timeout: 30_000 });
  await app.evaluate(({ app }) => app.quit());
  await closed;
  app = null;
}
async function denyRegistry() {
  const attr = await ownedFile(registry);
  registryMode = attr.mode & 0o777;
  await fs.chmod(registry, 0);
  await assert.rejects(fs.readFile(registry), { code: "EACCES" });
}
async function restoreRegistry() {
  if (registryMode === undefined) return;
  await ownedFile(registry);
  await fs.chmod(registry, registryMode);
  registryMode = undefined;
}
async function restoreDatabase() {
  if (!movedDatabase) return;
  const [original, preserved] = movedDatabase;
  await ownedFile(preserved);
  await assert.rejects(fs.lstat(original), { code: "ENOENT" });
  await fs.rename(preserved, original);
  movedDatabase = undefined;
}
try {
  await launch();
  await page.getByRole("button", { name: "Try a synthetic example", exact: true }).click();
  const synthetic = await waitForSnapshot(page, s => s?.sources?.length > 0, "generated synthetic study");
  const a = await statusOf(page);
  assert.equal(a.storage, "managed");
  assert.match(a.sessionId, /^[a-f0-9-]{36}$/);
  const practice = path.join(profile, "sessions", a.sessionId + ".loci-study");
  const database = path.join(practice, "study.sqlite3");
  await ownedFile(database);
  receipt.snapshots.synthetic = { id: synthetic.project.project_id, source: synthetic.sources[0].sha256, session: a.sessionId };
  await fileMenuAction(page, "Recent work");
  await page.locator("main.image-first-empty").waitFor();
  await pick("save", verifiedPath); await createEmptyStudy(page);
  const verified = await waitForSnapshot(page, s => s?.project?.title === "Verified study", "verified distinct study");
  const b = await statusOf(page);
  assert.equal(b.storage, "saved"); assert.notEqual(a.sessionId, b.sessionId);
  assert.notEqual(synthetic.project.project_id, verified.project.project_id);
  receipt.snapshots.verified = { id: verified.project.project_id, session: b.sessionId };
  const baseline = await bytes(registry);
  const ledger = JSON.parse(baseline.toString());
  assert.equal(ledger.activeSessionId, b.sessionId);
  assert.deepEqual(ledger.sessions.map(row => row.sessionId), [b.sessionId, a.sessionId]);
  await checkpoint("both study identities and baseline registry verified");

  await denyRegistry();
  await pick("open", practice);
  await fileMenuAction(page, "Open study");
  await page.getByRole("alert").filter({ hasText: /recent|registry|session storage/i }).first().waitFor();
  await page.locator("main.image-first-workbench").waitFor();
  assert.equal((await page.evaluate(() => window.lociResearch.getSnapshot())).project.project_id, verified.project.project_id);
  await restoreRegistry();
  assert((await bytes(registry)).equals(baseline), "An unreadable registry was overwritten by Open");
  assert.equal((await statusOf(page)).sessionId, b.sessionId);
  receipt.assertions.failedOpenKeptVerifiedStudyAndRegistry = true;
  await mark("unavailable-registry-preserves-open-study", page);
  await stop();

  await denyRegistry(); await launch();
  const recent = page.locator(".recent-sessions");
  const retry = recent.getByRole("button", { name: "Retry Recent work", exact: true });
  await retry.waitFor();
  assert.equal(await recent.getByText("No recent work yet", { exact: true }).count(), 0);
  await mark("unavailable-recent-work-has-inline-retry", page);
  await restoreRegistry(); await retry.click();
  await locatorFor(page, a.title).waitFor(); await locatorFor(page, b.title).waitFor();
  await page.getByRole("alert").filter({ hasText: /recent work could not|recent work is unavailable/i }).waitFor({ state: "hidden" });
  assert((await bytes(registry)).equals(baseline), "Reading the restored index changed its bytes");
  assert.equal((await statusOf(page)).sessionId, b.sessionId);
  receipt.assertions.retryRecoveredBothRows = true;

  const backup = path.join(practice, "study.sqlite3.qa-preserved");
  const head = await ownedFile(database);
  await assert.rejects(fs.lstat(backup), { code: "ENOENT" });
  await fs.rename(database, backup);
  movedDatabase = [database, backup];
  await locatorFor(page, a.title).click();
  await page.getByRole("alert").filter({ hasText: /database|could not reopen|unavailable/i }).first().waitFor();
  assert((await bytes(registry)).equals(baseline), "Failed recent-open changed durable ordering or the active identity");
  assert.equal((await statusOf(page)).sessionId, b.sessionId);
  await page.locator("main.image-first-empty").waitFor();
  await mark("failed-recent-candidate-preserves-verified-registry", page);
  await restoreDatabase();
  assert.equal((await ownedFile(database)).ino, head.ino);
  await locatorFor(page, a.title).click();
  const recovered = await waitForSnapshot(page, s => s?.project?.project_id === synthetic.project.project_id, "restored candidate");
  assert.equal(recovered.sources[0].sha256, synthetic.sources[0].sha256);
  assert.equal((await statusOf(page)).sessionId, a.sessionId);
  await page.locator("main.image-first-workbench").waitFor();
  await mark("restored-synthetic-study-opened", page);

  // Save an independent copy, quit, then simulate a disconnected volume.
  await pick("save", savedCopy);
  await page.getByRole("button", { name: "Save study", exact: true }).click();
  await page.waitForFunction(async () => (await window.lociResearch.sessionState()).storage === "saved");
  await stop();
  const disconnected = path.join(root, "Moved example.loci-study");
  const savedDb = path.join(savedCopy, "study.sqlite3");
  await ownedFile(savedDb);
  const fingerprint = hash(await bytes(savedDb));
  assert.equal(await fs.realpath(savedCopy), savedCopy);
  await assert.rejects(fs.lstat(disconnected), { code: "ENOENT" });
  await fs.rename(savedCopy, disconnected);
  await launch();
  assert.equal((await statusOf(page)).canKeep, true);
  const recovery = page.locator(".session-recovery");
  await recovery.getByRole("button", { name: "Locate study" }).waitFor();
  const copy = recovery.getByRole("button", { name: "Open earlier local copy", exact: true });
  await copy.waitFor();
  await mark("choose-location-or-earlier-copy", page);
  await copy.press("Enter");
  const earlier = await waitForSnapshot(page, s => s?.project?.project_id === synthetic.project.project_id, "earlier managed study");
  assert.equal(earlier.sources[0].sha256, synthetic.sources[0].sha256);
  assert.equal((await statusOf(page)).storage, "managed");
  assert.equal(hash(await bytes(path.join(disconnected, "study.sqlite3"))), fingerprint);
  await assert.rejects(fs.lstat(savedCopy), { code: "ENOENT" });
  receipt.assertions.earlierCopyExplicitAndSavedDatabaseUnchanged = true;
  await pick("open", verifiedPath); await fileMenuAction(page, "Open study");
  const final = await waitForSnapshot(page, s => s?.project?.project_id === verified.project.project_id, "original verified study reopens");
  assert.equal(final.sources.length, 0);
  receipt.assertions.failedRecentRetainedRegistryAndRecoveryRestoredBothStudies = true;
  await stop();
  assert.deepEqual(forbiddenPickers, []);
  receipt.status = "passed";
} catch (error) {
  receipt.status = "failed"; receipt.error = String(error);
  throw error;
} finally {
  try { await restoreRegistry(); await restoreDatabase(); }
  finally {
    try { await stop(); }
    finally { receipt.completed = new Date().toISOString(); await checkpoint(receipt.status); }
  }
}
