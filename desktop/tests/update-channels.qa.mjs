// Packaged macOS only. Exercise real update IPC and hashing with offline release and picker doubles.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createReadStream, promises as fs } from "node:fs";
import path from "node:path";
import { _electron as electron } from "playwright";
import { resolveSettings } from "./settings-qa-helpers.mjs";

const { LOCI_PACKAGED_APP: bundle, LOCI_QA_OUTPUT_ROOT: output, LOCI_QA_SOURCE_COMMIT: commit } = process.env;
assert.ok(bundle && path.isAbsolute(bundle) && output && path.isAbsolute(output),
  "Set LOCI_PACKAGED_APP and LOCI_QA_OUTPUT_ROOT to absolute paths.");
assert.equal(process.platform + "-" + process.arch, "darwin-arm64");
const desktop = path.resolve(import.meta.dirname, "..");
const resources = path.join(bundle, "Contents/Resources");
const executablePath = path.join(bundle, "Contents/MacOS/Loci");
const feedURL = "https://raw.githubusercontent.com/sidd-bme/loci-app/main/desktop/update-channels.json";
const github = "https://github.com/sidd-bme/loci-app/releases";
await fs.mkdir(output, { recursive: true });
const root = await fs.mkdtemp(path.join(output, "update-channels-"));
const profile = path.join(root, "user-data");
const picked = path.join(root, "Loci (1).zip");
const receipt = {
  started: new Date().toISOString(), status: "failed", captures: {}, checks: [], errors: [],
  scope: "Packaged Mac. Mocked feed, browser and native file selection. No live download or installation.",
};
let app, page;
const digest = data => createHash("sha256").update(data).digest("hex");
async function hash(file) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}
async function capture(name) {
  const data = await page.screenshot({ path: path.join(root, name + ".png"), animations: "disabled", scale: "css" });
  receipt.captures[name] = digest(data);
}
const state = () => page.evaluate(() => window.lociUpdates.getState());
const calls = () => app.evaluate(() => globalThis.__updateChecks.calls);

async function launch(feed) {
  const env = { ...process.env };
  for (const key of ["ELECTRON_RUN_AS_NODE", "LOCI_ENGINE_RESOURCE", "PYTHONPATH", "VIRTUAL_ENV"]) delete env[key];
  app = await electron.launch({ executablePath, env, cwd: desktop,
    args: ["--user-data-dir=" + profile, "--disable-background-networking", "--host-resolver-rules=MAP * ~NOTFOUND"] });
  const actual = await app.evaluate(({ app: runtime, dialog, shell }, values) => {
    const calls = { requests: 0, opened: [], pickers: [] };
    const qa = globalThis.__updateChecks = { calls, feed: values.feed };
    globalThis.fetch = async (url, options) => {
      calls.requests++;
      if (url !== values.url || options?.credentials !== "omit" || options.redirect !== "error" ||
          options.body || options.headers || options.referrerPolicy !== "no-referrer") throw new Error("Unexpected request.");
      return new Response(JSON.stringify(qa.feed), { status: 200 });
    };
    shell.openExternal = async url => { calls.opened.push(url); };
    dialog.showOpenDialog = async (...args) => {
      const options = args.at(-1);
      calls.pickers.push(options.title);
      return { canceled: false, filePaths: [values.picked] };
    };
    return runtime.getPath("userData");
  }, { url: feedURL, picked, feed });
  assert.equal(await fs.realpath(actual), await fs.realpath(profile));
  await app.context().route(/^https?:/i, route => {
    receipt.errors.push("Unexpected web request from renderer");
    return route.abort();
  });
  page = await app.firstWindow();
  page.setDefaultTimeout(15_000);
  page.on("pageerror", error => receipt.errors.push(error.message));
  await page.getByRole("button", { name: "Open settings", exact: true }).waitFor();
  const initial = await state();
  assert.equal(initial.installedBuild, receipt.build.identity.buildNumber);
  assert.equal(initial.automatic, false);
  assert.equal(initial.status, "idle");
  assert.deepEqual(await calls(), { requests: 0, opened: [], pickers: [] });
  return initial.channel;
}
async function close() {
  if (!app) return;
  await app.close();
  app = page = undefined;
}

try {
  await fs.mkdir(profile);
  receipt.harness = await hash(import.meta.filename);
  receipt.build = {
    identity: JSON.parse(await fs.readFile(path.join(resources, "loci-build-identity.json"), "utf8")),
    executable: await hash(executablePath), asar: await hash(path.join(resources, "app.asar")),
    worker: await hash(path.join(resources, "loci-engine/loci-engine")),
  };
  const identity = receipt.build.identity;
  if (commit) assert.equal(identity.sourceRevision, commit);
  assert.equal(identity.sourceDirty, false);
  const source = await fs.readFile(path.join(desktop, "update-channels.json"));
  const feed = JSON.parse(source.toString("utf8"));
  receipt.feed = digest(source);
  const preview = feed.releases.find(item => item.platform === "darwin-arm64" && item.channel === "preview");
  assert.ok(preview && preview.build < identity.buildNumber, "Use a build newer than the published Mac Preview.");
  // Keep this scenario independent of a future Stable or Nightly publication.
  feed.releases = [preview];
  assert.equal(await launch(feed), "stable");
  await app.evaluate(({ app: runtime, BrowserWindow, Menu }) => {
    const menu = Menu.getApplicationMenu().items.find(item => item.label === runtime.name);
    const item = menu?.submenu.items.find(entry => entry.label === "Check for Updates…");
    if (!item?.enabled) throw new Error("Missing native update command.");
    item.click(item, BrowserWindow.getAllWindows()[0], {});
  });
  const { dialog } = await resolveSettings(app, page);
  const button = name => dialog.getByRole("button", { name, exact: true });
  const channel = dialog.getByRole("combobox", { name: "Update channel" });
  const check = async value => {
    await channel.selectOption(value);
    await dialog.getByText(new RegExp("Check GitHub for a " + value + " release", "i")).waitFor();
    await button("Check for updates").click();
  };
  await dialog.getByText(/No Stable release/).waitFor();
  assert.equal((await state()).status, "empty");
  assert.equal(await channel.inputValue(), "stable");
  await capture("01-empty-stable");
  await check("preview");
  await dialog.getByText(/newer than the latest Preview/).waitFor();
  const current = await state();
  assert.equal(current.status, "ahead");
  assert.equal(current.release.tag, preview.tag);
  assert.equal(await button("Download in browser").count(), 0);
  await button("Release notes").click();
  await capture("02-preview");
  receipt.checks.push("Native menu, empty Stable, published Preview and downgrade prevention");

  const build = identity.buildNumber + 1;
  const tag = "v0.2.0-nightly." + build;
  const payload = Buffer.alloc(100_000, "Synthetic update fixture. Never install.");
  const next = { tag, build, bytes: payload.length, sha256: digest(payload), file: "Loci-" + tag.slice(1) + "-darwin-arm64.zip" };
  receipt.synthetic = next;
  await app.evaluate((_electron, release) => {
    globalThis.__updateChecks.feed.releases.push({ ...release, channel: "nightly", platform: "darwin-arm64" });
  }, next);
  await check("nightly");
  await dialog.getByText(/newer Nightly build is available/).waitFor();
  assert.deepEqual((await state()).release, next);
  await button("Download in browser").click();
  await capture("03-synthetic-nightly");
  await fs.writeFile(picked, payload, { flag: "wx" });
  await button("Verify download…").click();
  await dialog.getByText(/matches the published size and SHA-256/).waitFor();
  assert.equal((await state()).verification, "verified");
  assert.equal(await hash(picked), next.sha256);
  await capture("04-verified");
  payload[0] ^= 1;
  await fs.writeFile(picked, payload);
  await button("Verify download…").click();
  await dialog.getByText(/Do not install it/).waitFor();
  assert.equal((await state()).verification, "mismatch");
  await capture("05-mismatch");
  receipt.requests = await calls();
  assert.deepEqual(receipt.requests, { requests: 3,
    opened: [github + "/tag/" + preview.tag, github + "/download/" + tag + "/" + next.file],
    pickers: ["Verify Loci download", "Verify Loci download"] });
  receipt.checks.push("Newer synthetic Nightly, exact browser links, local digest match and same-size mismatch");
  const automatic = dialog.getByRole("switch", { name: "Check automatically" });
  await automatic.focus();
  await automatic.press("Space");
  await page.waitForFunction(async () => {
    const state = await window.lociUpdates.getState();
    return state.automatic && state.status === "available" && state.verification === "idle";
  });
  assert.equal((await calls()).requests, 4);
  await automatic.press("Space");
  await page.waitForFunction(async () => !(await window.lociUpdates.getState()).automatic);
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "Update available", exact: true }).click();
  await (await resolveSettings(app, page)).dialog.getByText(/newer Nightly build is available/).waitFor();
  receipt.checks.push("Automatic opt-in, opt-out and non-modal available update shortcut");
  await close();

  assert.deepEqual(JSON.parse(await fs.readFile(path.join(profile, "update-settings-v1.json"), "utf8")),
    { channel: "nightly", automatic: false });
  assert.equal(await launch(feed), "nightly");
  await page.getByRole("button", { name: "Open settings", exact: true }).click();
  const reopened = (await resolveSettings(app, page)).dialog;
  await reopened.getByRole("tab", { name: "Updates", exact: true }).click();
  assert.equal(await reopened.getByRole("combobox", { name: "Update channel" }).inputValue(), "nightly");
  assert.equal(await reopened.getByRole("switch", { name: "Check automatically" }).isChecked(), false);
  assert.equal((await calls()).requests, 0);
  await capture("06-reopened");
  await close();
  receipt.checks.push("Cold reopen without an automatic check");
  assert.deepEqual(receipt.errors, []);
  receipt.status = "passed";
} catch (error) {
  receipt.errors.push(String(error?.stack ?? error));
  if (page) await capture("failure").catch(() => {});
  throw error;
} finally {
  await close().catch(error => { receipt.errors.push(String(error)); });
  receipt.completed = new Date().toISOString();
  await fs.writeFile(path.join(root, "receipt.json"), JSON.stringify(receipt, null, 2) + "\n");
  console.log(JSON.stringify({ root, status: receipt.status, checks: receipt.checks.length }));
}
