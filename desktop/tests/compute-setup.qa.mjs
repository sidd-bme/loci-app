/**
 * Opt-in macOS preflight. Either supply a vetted directory and manifest
 * digest or explicitly approve a pinned worker download on this Mac with
 * LOCI_SETUP_QA_DOWNLOAD=core|cpu|cu126. Never uploads or starts a job.
 * Must run with --import ./scripts/qa/secondary-display-loader.mjs.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { _electron as electron } from "playwright";
import { parseDevelopmentBuildIdentity } from "../src/main/build-identity.ts";
import { openSettings } from "./settings-qa-helpers.mjs";

const required = name => {
  assert.ok(process.env[name], "Set " + name);
  return process.env[name];
};
const env = process.env;
const appPath = required("LOCI_PACKAGED_APP");
const root = required("LOCI_QA_OUTPUT_ROOT");
const alias = required("LOCI_SETUP_QA_ALIAS");
const download = env.LOCI_SETUP_QA_DOWNLOAD;
assert.ok(download === undefined || ["core", "cpu", "cu126"].includes(download));
const directory = download ? null : await fs.realpath(required("LOCI_SETUP_QA_BUNDLE"));
let expected = download ? null : required("LOCI_SETUP_QA_SHA256");
const queue = required("LOCI_SETUP_QA_QUEUE");
const display = required("LOCI_QA_SECONDARY_DISPLAY");
assert.equal(process.platform, "darwin");
assert.ok(process.execArgv.some(arg => arg.endsWith("secondary-display-loader.mjs")));
assert.ok(path.isAbsolute(root) && path.isAbsolute(appPath));
const identity = parseDevelopmentBuildIdentity(JSON.parse(await fs.readFile(
  path.join(appPath, "Contents/Resources/loci-build-identity.json"), "utf8")));
assert.equal(identity.sourceDirty, false);
assert.equal(identity.sourceRevision, required("LOCI_QA_SOURCE_COMMIT"));
const hash = data => createHash("sha256").update(data).digest("hex");
if (directory) assert.equal(hash(await fs.readFile(path.join(directory,"manifest.json"))), expected);
await fs.mkdir(root, { mode: 0o700 });
const profile = path.join(root,"user-data");
await fs.mkdir(profile, { mode: 0o700 });
const receipt = { source: identity.sourceRevision, build: identity.buildNumber, manifest: expected,
  download, picker: download ? "forbidden" : "simulated", uploads: 0, submissions: 0, layouts: [], errors: [] };
let session, page, dialog;
const button = name => dialog.getByRole("button", { name, exact: true });
const field = name => dialog.getByLabel(name, { exact: true });
const combo = name => dialog.getByRole("combobox", { name, exact: true });
const list = () => page.evaluate(() => window.lociResearch.computeTargets("list", {}));
async function capture(name) {
  assert.ok(await session.evaluate(({ BrowserWindow, screen }, expectedDisplay) => {
    const windows = BrowserWindow.getAllWindows();
    return windows.length > 0 && windows.every(win => {
      const here = screen.getDisplayMatching(win.getBounds());
      return here.id !== screen.getPrimaryDisplay().id && here.label === expectedDisplay &&
        win[Symbol.for("loci.qa.sidecar")] === String(here.id);
    });
  }, display));
  const layout = await dialog.evaluate(element => ({
    width: innerWidth, height: innerHeight,
    overflow: Math.max(...[element, ...element.querySelectorAll("fieldset, .compute-settings__fields")]
      .map(item => item.scrollWidth - item.clientWidth)),
  }));
  const pixels = await page.screenshot({ path: path.join(root,name+".png"), scale: "css", animations: "disabled" });
  receipt.layouts.push({ name, ...layout, sha256: hash(pixels) });
  assert.ok(layout.overflow <= 1, "Compute controls must fit the available width");
}
async function launch() {
  const childEnv = { ...env };
  for (const name of Object.keys(childEnv))
    if (name.startsWith("LOCI_") || ["ELECTRON_RUN_AS_NODE","PYTHONPATH","VIRTUAL_ENV"].includes(name))
      delete childEnv[name];
  childEnv.LOCI_QA_SECONDARY_DISPLAY = display;
  session = await electron.launch({ executablePath: path.join(appPath,"Contents/MacOS/Loci"),
    args: ["--user-data-dir="+profile, "--disable-background-networking"], env: childEnv, timeout: 120000 });
  page = await session.firstWindow();
  page.on("pageerror", () => receipt.errors.push("renderer error"));
  page.setDefaultTimeout(45000);
  await session.evaluate(({app, dialog, clipboard}, options) => {
    if (app.getPath("userData") !== options.profile) throw new Error("Wrong profile");
    globalThis.setupQA = { picked: 0, copied: false };
    dialog.showOpenDialog = async ({title,properties}) => {
      if (!options.directory || title !== "Choose the verified Loci worker bundle" || properties.join() !== "openDirectory" ||
          globalThis.setupQA.picked++) throw new Error("Unexpected picker");
      return { canceled: false, filePaths: [options.directory] };
    };
    clipboard.writeText = value => {
      globalThis.setupQA.copied = value.includes("--compute-setup-mcp") &&
        value.includes(options.profile) && (!options.directory || !value.includes(options.directory));
    };
  }, { directory, profile });
  ({ dialog } = await openSettings(session,page));
  await dialog.getByRole("tab",{ name: "Compute", exact: true }).click();
}
try {
  await launch();
  await button("Set up a new worker").click();
  await field("SSH alias").fill(alias);
  await button("Import alias").click();
  await button("Inspect host").click();
  await dialog.getByRole("combobox", { name: "Workspace", exact: true }).selectOption("scratch");
  await dialog.getByRole("combobox", { name: "Scheduler", exact: true }).selectOption("pbspro");
  await field("Queue").fill(queue);
  if (download) {
    await combo("Worker type").selectOption(download);
    assert.equal(await combo("Worker source").inputValue(), "catalog");
    await button("Download and verify").waitFor();
    const worker = dialog.locator(".compute-settings__download");
    await worker.getByText("Worker contents and checksum").click();
    expected = await worker.locator("code").innerText();
    assert.match(expected, /^[a-f0-9]{64}$/);
    receipt.manifest = expected;
    await worker.getByText("Worker contents and checksum").click();
    await capture("01-plan-options");
    await button("Download and verify").click();
    await worker.getByRole("progressbar").waitFor();
    await button("Pause download").click();
    await worker.getByText(/Paused\. Resume/).waitFor({timeout: 90000});
    await capture("01-paused");
    await button("Resume download").click();
    await button("Review setup").waitFor({timeout: 1200000});
    // Empty plan and grant collections are intentionally absent from the list response.
    assert.deepEqual(await list(), {targets: [], study_profiles: [], study_binding: null});
    await capture("01-verified");
    await button("Review setup").click();
  } else {
    await field("CPU cores").fill("1");
    await field("Host RAM (GiB)").fill("4");
    await field("Time limit (min)").fill("5");
    if (await combo("Worker source").count()) await combo("Worker source").selectOption("folder");
    await field("Manifest SHA-256").fill(expected);
    await capture("01-plan-options");
    await button("Choose bundle folder").click();
  }
  await button("Approve and install").waitFor({ timeout: 120000 });
  const before = await list();
  const plan = before.setup_plans[0];
  assert.equal(plan.state,"planned");
  assert.equal(plan.bundle_sha256,expected);
  assert.equal(plan.alias,alias);
  assert.equal(plan.queue,queue);
  assert.equal(plan.uploaded_bytes,0);
  assert.equal(plan.job_id,null);
  assert.equal(before.targets.length,0);
  if (directory) assert.ok(!JSON.stringify(before).includes(directory));
  if (download) {
    assert.equal(plan.training ?? "core", download);
    assert.ok(["2.28", "2.34"].includes(plan.download_glibc));
    assert.ok(!JSON.stringify(before).includes(profile));
    assert.equal(plan.resources.gpus, Number(download === "cu126"));
  }
  await capture("02-review");
  await button("Allow assistant setup…").click();
  await button("Confirm assistant setup").click();
  await button("Copy assistant command").click();
  await button("Pause access").click();
  await button("Resume access").waitFor();
  assert.deepEqual(await session.evaluate(() => globalThis.setupQA), { picked: download ? 0 : 1, copied: true });
  await capture("03-paused");
  await session.close();
  session = undefined;
  await launch();
  await button("Resume setup").click();
  await button("Resume access").click();
  await button("Pause access").waitFor();
  await button("Revoke access").click();
  await button("Approve and install").waitFor();
  const after = await list();
  assert.equal(after.setup_grants[0].state,"revoked");
  assert.deepEqual(after.setup_plans,[plan]);
  await capture("04-reopened");
  await dialog.getByText("Cancel this setup",{exact:true}).click();
  await button("Cancel setup").click();
  await page.waitForFunction(async () => !(await window.lociResearch.computeTargets("list",{})).setup_plans?.length);
  assert.equal((await list()).targets.length,0);
  if (download) {
    await dialog.getByText("Manage local download",{exact:true}).click();
    await button("Clear download").click();
    await dialog.getByText("Local download cleared.",{exact:true}).waitFor();
    const folder = path.join(profile,"compute-targets-v1.loci-study","local-bundle-" + expected);
    await assert.rejects(fs.stat(folder), { code: "ENOENT" });
    receipt.cleared = true;
  }
  assert.deepEqual(receipt.errors,[]);
  receipt.status = "passed";
} finally {
  if (session) {
    if (!receipt.status && page) await capture("failure").catch(() => {});
    await session.close();
  }
  await fs.writeFile(path.join(root,"receipt.json"),JSON.stringify(receipt,null,2)+"\n");
}
