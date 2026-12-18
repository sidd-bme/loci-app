/**
 * Supply LOCI_PACKAGED_APP (the exact core app directory), LOCI_QA_SOURCE_COMMIT,
 * LOCI_QA_PYTHON, LOCI_QA_RUNTIME_PACK and LOCI_QA_OUTPUT_ROOT.
 * Windows x64: non-elevated, single 2880 × 1800 panel at 200%, output outside checkout.
 * node desktop/tests/modular-setup.qa.mjs
 * Mac arm64: also supply LOCI_QA_SECONDARY_DISPLAY.
 * node --import ./scripts/qa/secondary-display-loader.mjs desktop/tests/modular-setup.qa.mjs
 *
 * Simulated native file pickers. Browser and network requests fail the run.
 * Setup IPC, offline installation and the synthetic reference check are real.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { _electron as electron } from "playwright";
import {
  assertSupportedQaPlatform, isPathInside, modelQaEnvironment, resolvePackagedAppLayout,
} from "../../scripts/packaged-qa-platform.mjs";
import { parseDevelopmentBuildIdentity } from "../src/main/build-identity.ts";
import { readRuntimeRelease } from "../src/main/runtime-catalog.ts";
import {
  desktopRoot, executableFile, packageIdentity, plainDirectory, plainFile, projectRoot, requiredPath, run, sha256,
} from "./research-model-workbench.qa.mjs";
import { openSettings, skipFreshSetup } from "./settings-qa-helpers.mjs";

const generator = path.join(projectRoot, "scripts/qa/setup_model_fixture.py");
const loader = path.join(projectRoot, "scripts/qa/secondary-display-loader.mjs");
const windows = process.platform === "win32";
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const json = async file => JSON.parse(await fs.readFile(file, "utf8"));
const picker = {
  model: "Import a local model package",
  thumbnail: "Choose a model thumbnail",
  pack: "Choose a Loci runtime pack",
};
const notes = {
  description: "Synthetic 8 by 8 Identity graph",
  creator: "Loci QA",
  rights: "Synthetic fixture only",
};

export function setupEnvironment(profile, platform = process.platform, base = process.env) {
  const isolated = modelQaEnvironment(profile, platform, base);
  // Other model journeys skip setup. This one must exercise actual first launch.
  delete isolated.env.LOCI_QA_SKIP_SETUP;
  isolated.env.LOCI_QA_WITH_SETUP = "1";
  return isolated;
}

async function prepareEnvironment(profile) {
  const { env, directories } = setupEnvironment(profile);
  for (const dir of directories) {
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    assert.equal(await fs.realpath(dir), dir);
  }
  return env;
}

// Node's POSIX mode bits cannot establish a private Windows directory. Give
// only this run's new profile root an inheritable user-only ACL, then inspect
// the actual model directories on each readback. No account names in receipts.
async function checkWindowsProfile(profile, directories) {
  const env = await prepareEnvironment(directories ? path.join(profile, "qa-environment")
    : path.join(path.dirname(profile), "fixture-environment"));
  const powershell = path.join(env.SystemRoot, "System32/WindowsPowerShell/v1.0/powershell.exe");
  const script = `
    $ErrorActionPreference = 'Stop'
    $user = [Security.Principal.WindowsIdentity]::GetCurrent()
    if ([Security.Principal.WindowsPrincipal]::new($user).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
      throw 'Run setup QA without elevation.'
    }
    if ($env:CREATE_PROFILE) {
      $acl = [Security.AccessControl.DirectorySecurity]::new()
      $acl.SetAccessRuleProtection($true, $false)
      $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new(
        $user.User, 'FullControl', 'ContainerInherit, ObjectInherit', 'None', 'Allow'))
      [void][IO.Directory]::CreateDirectory($env:CREATE_PROFILE, $acl)
    }
    foreach ($dir in (ConvertFrom-Json $env:CHECK_DIRS)) {
      $acl = [IO.Directory]::GetAccessControl($dir)
      $rules = $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])
      if (!$rules.Count) { throw 'Missing profile permissions.' }
      foreach ($rule in $rules) {
        if ($rule.AccessControlType -eq 'Allow' -and $rule.IdentityReference.Value -notin @($user.User.Value, 'S-1-5-18', 'S-1-5-32-544')) {
          throw 'Profile directory grants another account access.'
        }
      }
    }
  `;
  await run(powershell, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script], {
    windowsHide: true, timeout: 15_000,
    env: {
      ...env, PSModuleAnalysisCachePath: path.join(env.TEMP, "ModuleAnalysisCache"),
      CREATE_PROFILE: directories ? "" : profile, CHECK_DIRS: JSON.stringify(directories ?? [profile]),
    },
  });
}

export async function setupFixture(python, directory) {
  await executableFile(python, "Fixture Python");
  const env = await prepareEnvironment(path.join(path.dirname(directory), "fixture-environment"));
  await run(python, ["-I", "-B", "-S", generator, directory], { timeout: 15_000, env, windowsHide: true });
  const model = path.join(directory, "onnx-package");
  const thumbnail = path.join(directory, "thumbnail.png");
  const { package_sha256, files } = await packageIdentity(model);
  const digests = Object.fromEntries(files.map(file => [file.name, file.sha256]));
  assert.deepEqual(Object.keys(digests), ["loci-model.json", "model.onnx", "reference-input.npy", "reference-output.npy"]);
  assert.equal(digests["reference-input.npy"], digests["reference-output.npy"]);
  const manifest = await json(path.join(model, "loci-model.json"));
  assert.equal(manifest.model.sha256, digests["model.onnx"]);
  assert.equal(manifest.id, "frozen-identity-fixture");
  return {
    model, thumbnail,
    identity: { package_sha256, model_sha256: manifest.model.sha256, thumbnail_sha256: await sha256(thumbnail) },
  };
}

export function verifyPrivateModel(list, identity) {
  assert.equal(list.length, 1, "The disposable profile must contain only its synthetic model");
  const { thumbnail_data_url, ...model } = list[0];
  assert.deepEqual(model, {
    package_sha256: identity.package_sha256, model_sha256: identity.model_sha256,
    id: "frozen-identity-fixture", version: "1.0.0", source_format: "loci",
    status: "compatible", license: "CC0-1.0", ...notes,
  });
  assert.match(thumbnail_data_url, /^data:image\/png;base64,iVBORw0KGgo/);
  const png = Buffer.from(thumbnail_data_url.split(",")[1], "base64");
  assert.ok(png.byteLength <= 128 * 1024);
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20), png[25]], [128, 96, 6], "Expected re-encoded RGBA PNG");
  const thumbnail_sha256 = hash(png);
  assert.notEqual(thumbnail_sha256, identity.thumbnail_sha256);
  return { ...model, thumbnail_sha256 };
}

export async function verifyPrivateCopy(profile, model) {
  const library = path.join(profile, "model-library-v1");
  const folder = path.join(library, model.package_sha256);
  const copy = path.join(folder, "package");
  assert.equal(await fs.realpath(copy), copy);
  for (const directory of [library, folder, copy]) {
    const stat = await plainDirectory(directory, "Private model directory");
    if (!windows) assert.equal(stat.mode & 0o077, 0, "Model directory must be private");
  }
  if (windows) await checkWindowsProfile(profile, [library, folder, copy]);
  assert.equal((await packageIdentity(copy)).package_sha256, model.package_sha256);
  assert.equal(await sha256(path.join(folder, "thumbnail.png")), model.thumbnail_sha256);
  const { record } = await json(path.join(folder, "entry.json"));
  assert.equal(record.package_sha256, model.package_sha256);
  assert.deepEqual(record.notes, notes);
  const { runtime, comparison } = record.reference;
  assert.equal(runtime.model_sha256, model.model_sha256);
  assert.equal(runtime.package_sha256, model.package_sha256);
  assert.deepEqual(runtime.session_providers, ["CPUExecutionProvider"]);
  assert.equal(comparison.mismatched_elements, 0);
  assert.equal(comparison.maximum_absolute_error, 0);
  return { provider: runtime.session_providers[0], mismatches: comparison.mismatched_elements };
}

export function verifyProgress(events, artifact, action = "offline") {
  assert.ok(action === "offline" || action === "repair");
  const stages = [];
  for (const { phase, received, total } of events) {
    assert.ok(Number.isSafeInteger(received) && received >= 0 && received <= total);
    if (stages.at(-1)?.phase !== phase) stages.push({ phase, received: 0, total });
    const stage = stages.at(-1);
    assert.equal(stage.total, total);
    assert.ok(received >= stage.received, "Installation progress moved backwards");
    stage.received = received;
  }
  assert.deepEqual(stages, [
    ...(action === "offline" ? [["reading", artifact.sizeBytes]] : []), ["checking", artifact.sizeBytes],
    ["installing", artifact.installedBytes], ["checking", artifact.installedBytes],
  ].map(([phase, total]) => ({ phase, received: total, total })), "Offline stages must reach their declared byte totals");
  return stages;
}

export async function identify(bundle, pack, source, target = {}) {
  const { executable: executablePath, resourcesDir: resources, asar, worker, platform, arch } =
    resolvePackagedAppLayout(bundle, target);
  await plainFile(executablePath, "Packaged app", true);
  await plainFile(worker, "Bundled worker", true);
  await plainFile(asar, "Application archive");
  for (const file of [executablePath, worker, asar]) assert.equal(await fs.realpath(file), file);
  const identity = parseDevelopmentBuildIdentity(await json(path.join(resources, "loci-build-identity.json")));
  assert.equal(identity.sourceRevision, source);
  assert.equal(identity.sourceDirty, false);
  const trust = await fs.readFile(path.join(resources, "runtime-trust.json"), "utf8");
  const catalog = await fs.readFile(path.join(resources, "runtime-catalog.json"), "utf8");
  const release = readRuntimeRelease(trust, catalog, {
    build: identity.buildNumber, platform, arch,
  });
  assert.ok(Date.parse(release.expires) > Date.now(), "Expired offline catalog");
  const stat = await plainFile(pack, "Offline runtime pack");
  assert.equal(stat.nlink, 1);
  assert.equal(stat.size, release.artifact.sizeBytes);
  assert.equal(await sha256(pack), release.artifact.sha256, "Use the matching signed catalog and offline pack");
  const build = {
    identity, executable: await sha256(executablePath), asar: await sha256(asar), worker: await sha256(worker),
    trust: hash(trust), catalog: hash(catalog), archive: release.artifact.sha256,
    archive_bytes: stat.size, installed_bytes: release.artifact.installedBytes,
  };
  return { executablePath, release, build };
}

async function inspectSlot(profile, release) {
  const folder = path.join(profile, "components-v1");
  const state = await json(path.join(folder, "selection.json"));
  assert.equal(state.schema, "loci.runtime-selection/v1");
  assert.equal(state.generation, release.generation);
  assert.equal(state.digest, release.artifact.sha256);
  assert.equal(state.enabled, true);
  assert.match(state.slot, /^[a-f0-9-]{36}$/);
  const binary = release.platform === "win32" ? "loci-engine.exe" : "loci-engine";
  const worker = path.join(folder, "worker-" + state.slot, binary);
  assert.equal((await plainFile(worker, "Installed optional worker", true)).nlink, 1);
  assert.equal(await fs.realpath(worker), worker, "Installed worker left its private slot");
  const digest = await sha256(worker);
  assert.equal(digest, release.entries.find(file => file.path === binary).sha256);
  return { digest, name: "worker-" + state.slot, worker };
}

export async function verifySlot(profile, release) {
  return (await inspectSlot(profile, release)).digest;
}

export function verifySnapshot(snapshot, release, state) {
  const { runtime, inventory } = snapshot;
  assert.ok(["core", "staged", "active", "broken", "disabling", "disabled", "removed"].includes(state));
  const active = state === "active" || state === "disabling";
  const installed = active || state === "staged" || state === "disabled";
  assert.equal(inventory?.schema, "loci.capability-inventory/v1");
  assert.equal(inventory.variant, active ? "full" : "core");
  for (const id of ["core", "cell-analysis", "pathology-large-2d", "scientific-volumes", "onnx", "remote-compute", "local-torch", "livecell"]) {
    const item = inventory.capabilities.find(capability => capability.id === id);
    const optional = id === "local-torch" || id === "livecell";
    assert.equal(item?.installed, !optional || active, id);
    if (optional) assert.equal(item.execution, active ? "model-required" : "unavailable");
  }
  assert.equal(runtime.issue, state === "broken"
    ? "The optional worker could not be verified. Core is active. Repair the installation." : null);
  assert.equal(runtime.bundled, false);
  assert.equal(runtime.version, release.generation);
  assert.equal(runtime.downloadBytes, release.artifact.sizeBytes);
  assert.equal(runtime.installedBytes, release.artifact.installedBytes);
  assert.equal(runtime.installed, installed);
  assert.equal(runtime.cached, state !== "core");
  assert.equal(runtime.enabled, state === "staged" || state === "active");
  assert.equal(runtime.running, active);
  assert.deepEqual(runtime.licenses, release.licenses);
}

// All dialog doubles are local to a newly launched, disposable application.
// Arm individual responses only at the point a user has confirmed the action.
async function intercept(session, profile, executablePath) {
  const actual = await session.evaluate(({ app, dialog, shell }) => {
    const qa = globalThis.__modularSetupQA = { queue: [], calls: [], blocked: [] };
    dialog.showOpenDialog = async (...args) => {
      const options = args.at(-1);
      const next = qa.queue.shift();
      if (!next || next.title !== options.title || !options.properties?.includes(next.kind)) {
        qa.blocked.push("unexpected picker");
        return { canceled: true, filePaths: [] };
      }
      qa.calls.push(next.title);
      return { canceled: false, filePaths: [next.path] };
    };
    for (const name of ["showOpenDialogSync", "showSaveDialog", "showSaveDialogSync", "showMessageBox",
      "showMessageBoxSync", "showErrorBox"]) {
      dialog[name] = () => { qa.blocked.push(name); throw new Error("Unexpected native dialog"); };
    }
    globalThis.fetch = shell.openExternal = async () => {
      qa.blocked.push("network or browser");
      throw new Error("Offline setup cannot use the network or browser");
    };
    return { userData: app.getPath("userData"), sessionData: app.getPath("sessionData"),
      executable: process.execPath, packaged: app.isPackaged };
  });
  assert.equal(actual.packaged, true);
  assert.equal(await fs.realpath(actual.userData), profile);
  if (windows) assert.equal(await fs.realpath(actual.sessionData), profile);
  assert.equal(await fs.realpath(actual.executable), executablePath);
}

export function verifyWindowsDisplay(display) {
  assert.deepEqual(display, {
    screens: 1, windows: 1, primary: true, width: 1440, height: 900,
    scale: 2, workWidth: 1440, workHeight: 852,
  }, "Expected one 2880 × 1800 primary panel at 200% with a 1440 × 852 work area");
  return display;
}

async function confirmDisplay(session) {
  if (windows) {
    return verifyWindowsDisplay(await session.evaluate(({ BrowserWindow, screen }) => {
      const windows = BrowserWindow.getAllWindows();
      const display = screen.getPrimaryDisplay();
      return {
        screens: screen.getAllDisplays().length, windows: windows.length,
        primary: windows.length === 1 && screen.getDisplayMatching(windows[0].getBounds()).id === display.id,
        width: display.bounds.width, height: display.bounds.height, scale: display.scaleFactor,
        workWidth: display.workArea.width, workHeight: display.workArea.height,
      };
    }));
  }
  const guarded = await session.evaluate(({ BrowserWindow, screen }) => {
    const windows = BrowserWindow.getAllWindows();
    if (windows.length !== 1) return false;
    const [win] = windows;
    const display = screen.getDisplayMatching(win.getBounds());
    return display.id !== screen.getPrimaryDisplay().id &&
      display.label === process.env.LOCI_QA_SECONDARY_DISPLAY &&
      win[Symbol.for("loci.qa.sidecar")] === String(display.id);
  });
  assert.ok(guarded, "Lost the guarded Sidecar window");
}

async function expectResult(section, result, timeout) {
  const alert = section.getByRole("alert");
  await result.or(alert).first().waitFor({ timeout });
  if (await alert.isVisible()) throw new Error(await alert.innerText());
}

async function modelLibrary(page, fixture, importing) {
  const region = page.getByRole("region", { name: "Your models", exact: true });
  const button = name => region.getByRole("button", { name, exact: true });
  if (importing) {
    assert.deepEqual(await page.evaluate(() => window.lociSetup.models()), []);
    await button("Import model…").click();
    for (const [name, value] of [["Description", notes.description], ["Creator", notes.creator], ["Rights notes", notes.rights]]) {
      await region.getByRole("textbox", { name, exact: true }).fill(value);
    }
    await region.getByRole("checkbox", { name: "Choose a thumbnail" }).check();
    await button("Choose folder and import…").click();
  }
  await expectResult(region, region.getByText("Compatible on this CPU", { exact: true }), 150_000);
  const result = verifyPrivateModel(await page.evaluate(() => window.lociSetup.models()), fixture.identity);
  assert.equal(await button("Add to study").count(), 0);
  const thumbnail = region.getByRole("img", { name: "Thumbnail for " + result.id + " " + result.version });
  await thumbnail.scrollIntoViewIfNeeded();
  await thumbnail.evaluate(image => image.decode());
  await region.locator("summary").click();
  for (const value of [notes.creator, notes.description, notes.rights, result.license, result.package_sha256, result.model_sha256]) {
    await region.getByText(value, { exact: true }).waitFor();
  }
  await region.locator("details").scrollIntoViewIfNeeded();
  return result;
}

export function checkOutput(bundle, output, checkout = projectRoot, platform = process.platform) {
  const options = { platform, pathApi: platform === "win32" ? path.win32 : path.posix };
  assert.ok(!isPathInside(bundle, output, options), "Keep QA evidence outside the packaged app");
  if (platform === "win32") {
    for (const value of [bundle, output]) {
      assert.match(value, /^[A-Za-z]:[\\/]/, "Expected a local drive path");
      // Playwright invokes Windows Electron through cmd.exe, which expands %
      // and may expand ! even in a quoted path.
      assert.doesNotMatch(value, /[%!"\r\n]/, "Use literal Windows launch paths");
    }
    assert.ok(!isPathInside(checkout, output, options), "Keep Windows QA evidence outside the checkout");
  }
}

async function main() {
  assertSupportedQaPlatform();
  assert.match(process.env.LOCI_QA_SOURCE_COMMIT ?? "", /^[a-f0-9]{40}$/);
  if (!windows) {
    assert.equal(process.arch, "arm64");
    assert.match(process.env.LOCI_QA_SECONDARY_DISPLAY ?? "", /sidecar|ipad/i);
    // The loader consults the driver process when deciding whether to bypass setup.
    process.env.LOCI_QA_WITH_SETUP = "1";
    await import(loader);
  }
  const app = requiredPath("LOCI_PACKAGED_APP");
  const python = requiredPath("LOCI_QA_PYTHON");
  const pack = requiredPath("LOCI_QA_RUNTIME_PACK");
  const output = requiredPath("LOCI_QA_OUTPUT_ROOT");
  checkOutput(app, output);
  if (windows) {
    for (const value of [python, pack]) assert.match(value, /^[A-Za-z]:\\/, "Expected a local drive path");
    assert.match(python, /\.exe$/i);
  }
  const bundle = await fs.realpath(app);
  checkOutput(bundle, output);
  await fs.mkdir(output, { recursive: true });
  const evidence = await fs.realpath(output);
  checkOutput(bundle, evidence);
  const root = await fs.mkdtemp(path.join(evidence, "modular-setup-"));
  const profiles = path.join(root, "profiles");
  const report = {
    schema: "loci.modular-setup-qa/v1", status: "failed", started: new Date().toISOString(),
    platform: process.platform, arch: process.arch,
    scope: (windows ? "Standard-user Windows." : "Guarded Sidecar.") +
      " Simulated native pickers. Offline local pack. Synthetic CPU test only.",
    phases: [], launches: [], errors: [],
  };
  let page, session, launchRecord, release, build, executablePath;
  const control = name => page.getByTestId("setup-" + name);
  const displayed = text => control("dialog").getByText(text, { exact: true }).waitFor();
  const read = () => page.evaluate(() => window.lociSetup.read());
  const watchProgress = () => page.evaluate(() => {
    const events = [];
    const off = window.lociSetup.onProgress(event => events.push(event));
    window.__finishProgressCheck = () => { off(); return events; };
  });
  const progress = async action =>
    verifyProgress(await page.evaluate(() => window.__finishProgressCheck()), release.artifact, action);
  const problems = error => {
    const message = String(error?.message ?? error).split("\n")[0]
      .replace(/(?:[A-Za-z]:[\\/]|\\\\|(?:file:)?\/).*/g, "<path>");
    report.errors.push(message.slice(0, 350));
  };
  const arm = entries => session.evaluate((_, items) => {
    const qa = globalThis.__modularSetupQA;
    if (qa.queue.length || qa.blocked.length) throw new Error("Unexpected picker state");
    qa.queue = items;
  }, entries);
  async function checkDialogs(expected) {
    const calls = await session.evaluate(() => {
      const { calls, queue, blocked } = globalThis.__modularSetupQA;
      return { calls, pending: queue.length, blocked };
    });
    launchRecord.pickers = calls.calls;
    assert.deepEqual(calls.blocked, []);
    assert.equal(calls.pending, 0);
    if (expected) assert.deepEqual(calls.calls, expected);
  }
  async function launch(name, profile, installer = false) {
    const env = await prepareEnvironment(path.join(profile, "qa-environment"));
    launchRecord = { name, installer, pickers: [] };
    report.launches.push(launchRecord);
    session = await electron.launch({
      executablePath, cwd: desktopRoot, env, artifactsDir: env.TEMP, timeout: 120_000,
      args: ["--user-data-dir=" + profile, "--disable-background-networking", "--host-resolver-rules=MAP * ~NOTFOUND",
        ...(installer ? ["--loci-setup"] : [])],
    });
    await intercept(session, profile, executablePath);
    const context = session.context();
    context.on("weberror", event => problems(event.error()));
    await context.route(/^https?:/i, route => {
      problems("Unexpected renderer network request");
      return route.abort();
    });
    page = await session.firstWindow();
    page.setDefaultTimeout(30_000);
    launchRecord.display = await confirmDisplay(session);
    await page.waitForFunction(() => typeof window.lociSetup?.read === "function");
    assert.deepEqual(await page.pageErrors(), []);
  }
  async function close() {
    if (!session) return;
    try {
      if (page) {
        await checkDialogs();
        assert.deepEqual(await page.pageErrors(), []);
      }
    } finally {
      await session.close();
      page = session = undefined;
    }
    assert.deepEqual(report.errors, []);
  }
  async function capture(name) {
    await confirmDisplay(session);
    const data = await page.screenshot({ path: path.join(root, name + ".png"), scale: "css", animations: "disabled" });
    return hash(data);
  }
  async function phase(name, state, entry) {
    const snapshot = await read();
    verifySnapshot(snapshot, release, state);
    if (entry) assert.equal(snapshot.entry, entry, name);
    await checkDialogs();
    const layout = await page.evaluate(() => {
      const shell = document.querySelector('[data-testid="setup-dialog"]');
      if (!shell) return null;
      const pane = shell.querySelector(".setup-body");
      const footer = shell.querySelector("footer").getBoundingClientRect();
      return { width: innerWidth, height: innerHeight, overflow: Math.max(pane.scrollWidth - pane.clientWidth,
        shell.scrollWidth - shell.clientWidth), footerVisible: footer.top > 0 && footer.bottom <= innerHeight };
    });
    if (layout) {
      assert.equal(layout.overflow, 0, "Wizard content must fit the available width");
      assert.ok(layout.footerVisible, "Wizard actions must stay in the viewport");
    }
    const { version, installed, cached, enabled, running, issue, retained } = snapshot.runtime;
    report.phases.push({
      name, layout, entry: snapshot.entry, choice: snapshot.saved, worker: snapshot.inventory.variant,
      runtime: { version, installed, cached, enabled, running, issue, retained }, screenshot_sha256: await capture(name),
    });
    return snapshot;
  }
  async function launcher() {
    await page.getByRole("button", { name: "Open settings", exact: true }).waitFor();
    assert.equal(await control("dialog").isVisible(), false, "Unexpected repeat of setup");
  }
  async function capabilities(light = false) {
    const { dialog } = await openSettings(session, page);
    if (light) {
      await dialog.getByRole("combobox", { name: "Application theme" }).selectOption("paper");
      for (const name of ["Large", "Comfortable", "Reduce motion"]) {
        const radio = dialog.getByRole("radio", { name, exact: true });
        await radio.click();
        assert.equal(await radio.getAttribute("aria-checked"), "true");
      }
    }
    await dialog.getByRole("tab", { name: "Capabilities", exact: true }).click();
    await dialog.getByTestId("setup-manage").waitFor();
    const local = dialog.getByRole("region", { name: "Local tools" });
    for (const name of ["Native 2D imaging", "Large microscopy & pathology", "Volumes, time & medical imaging"]) {
      const row = local.getByRole("listitem").filter({ has: page.getByText(name, { exact: true }) });
      await row.getByText("Included", { exact: true }).waitFor();
    }
    await dialog.getByText("Remote worker", { exact: true }).waitFor();
    await dialog.getByRole("searchbox", { name: "Filter models" }).waitFor();
    launchRecord.capabilities_inspected = true;
  }
  async function windowsRecovery(profile, saved, fixture) {
    const components = path.join(profile, "components-v1");
    const selection = path.join(components, "selection.json");
    const cache = build.archive + ".locipack";
    const files = async (...names) =>
      assert.deepEqual((await fs.readdir(components)).sort(), ["selection.json", ...names].sort());
    const checkpoint = async (name, state, retained) => {
      const snapshot = await phase(name, state, "configured");
      assert.deepEqual(snapshot.saved, saved);
      assert.equal(snapshot.runtime.retained, retained);
      assert.deepEqual(await json(path.join(profile, "setup-choice.json")), saved);
      await checkDialogs([]);
    };
    async function manage(name) {
      await launch(name, profile);
      await launcher();
      await capabilities();
      await control("manage").click();
      await control("tool-scientific-volumes").waitFor();
    }
    async function review(action, label) {
      await control(action).click();
      assert.equal(await control(action).getAttribute("aria-pressed"), "true");
      await control("next").click();
      await displayed(label);
      if (action === "repair") {
        assert.equal(await control("apply").isEnabled(), false);
        await displayed(release.licenses.join(". "));
        await control("terms").check();
      } else {
        assert.equal(await control("terms").count(), 0);
      }
    }
    async function apply() {
      await control("apply").click();
      await expectResult(control("dialog"), control("done"), 180_000);
    }

    // The app is closed. Simulate a missing file only in its disposable slot.
    const { name: old, worker: missing, digest } = await inspectSlot(profile, release);
    assert.equal(digest, report.installed_worker_sha256);
    const originalSelection = await sha256(selection);
    await files(old, cache);
    assert.equal(await sha256(path.join(components, cache)), build.archive);
    const held = path.join(profiles, "held-worker.exe");
    assert.equal(await fs.realpath(missing), missing);
    await fs.rename(missing, held);
    await manage("missing-worker");
    await checkpoint("13-core-fallback", "broken", 0);
    await review("repair", "Recheck and repair from cache");
    await control("apply").click();
    await control("dialog").getByRole("status").filter({ hasText: "Installing the worker" }).waitFor();
    await control("dialog").getByRole("button", { name: "Cancel installation" }).click();
    await displayed("Stopped. You can retry or return to the workbench.");
    await checkpoint("14-repair-cancelled", "broken", 0);
    await files(old, cache);
    assert.equal(await sha256(selection), originalSelection);
    assert.equal(await control("apply").isEnabled(), false);
    await control("terms").check();
    await watchProgress();
    await apply();
    report.repair_progress = await progress("repair");
    await checkpoint("15-repaired", "staged", 1);
    const replacement = await inspectSlot(profile, release);
    const repaired = replacement.name;
    assert.equal(replacement.digest, digest);
    assert.notEqual(repaired, old);
    await files(old, repaired, cache);
    await close();

    await manage("repaired-reopen");
    await checkpoint("16-repaired-active", "active", 1);
    assert.deepEqual(await inspectSlot(profile, release), replacement);
    assert.equal(await control("remove").count(), 0);
    await review("disable", "Disable");
    await apply();
    await checkpoint("17-disable-pending", "disabling", 1);
    await close();

    await manage("disabled-reopen");
    await checkpoint("18-disabled", "disabled", 1);
    await review("remove", "Remove worker");
    await displayed("Only the disabled worker will be removed. Your models, studies and results will remain.");
    await apply();
    await checkpoint("19-worker-removed", "removed", 1);
    await files(old, cache);
    assert.equal((await json(selection)).slot, null);
    await control("done").click();
    await control("manage").click();
    await review("clear-cache", "Clear cached pack");
    await apply();
    await checkpoint("20-cache-cleared", "core", 1);
    await files(old);
    await close();

    await manage("removed-reopen");
    assert.deepEqual(await modelLibrary(page, fixture, false), report.model);
    assert.deepEqual(await verifyPrivateCopy(profile, report.model), report.reference);
    assert.equal(await sha256(held), report.installed_worker_sha256);
    await checkpoint("21-core-preserved-model", "core", 1);
    await files(old);
    await close();
  }
  try {
    if (windows) await checkWindowsProfile(profiles);
    else await fs.mkdir(profiles, { mode: 0o700 });
    assert.equal(await fs.realpath(profiles), profiles);
    ({ executablePath, release, build } = await identify(bundle, pack, process.env.LOCI_QA_SOURCE_COMMIT));
    report.build = build;
    report.harness = {
      driver: await sha256(import.meta.filename), loader: windows ? null : await sha256(loader),
      platform: await sha256(path.join(projectRoot, "scripts/packaged-qa-platform.mjs")),
      generator: await sha256(generator), synthetic_source: await sha256(path.join(projectRoot, "scripts/qa-frozen-engine.py")),
    };
    const fixture = await setupFixture(python, path.join(root, "fixture"));
    report.fixture = fixture.identity;
    const standalone = path.join(profiles, "standalone");
    const guided = path.join(profiles, "installer");
    const existing = path.join(profiles, "existing");
    for (const profile of [standalone, guided, existing]) await fs.mkdir(profile, { mode: 0o700 });

    await launch("standalone", standalone);
    await control("skip").waitFor();
    assert.equal((await phase("01-first", "core", "first")).saved, null);
    await control("custom").click();
    await control("tool-scientific-volumes").waitFor();
    await displayed("Optional");
    assert.equal(await control("offline").getAttribute("aria-pressed"), "false");
    await skipFreshSetup(page, "core");
    await launcher();
    const skipped = await phase("02-skipped", "core", "configured");
    assert.deepEqual(skipped.saved, { schema: "loci.setup/v1", mode: "skip", profiles: [], tools: [], execution: "local" });
    await checkDialogs([]);
    await close();

    await launch("standalone-reopen", standalone);
    await launcher();
    assert.deepEqual((await phase("03-skip-reopen", "core", "configured")).saved, skipped.saved);
    await capabilities();
    await checkDialogs([]);
    await close();

    await launch("installer", guided, true);
    await control("guided").waitFor();
    const initial = await phase("04-installer", "core", "installer");
    assert.equal(initial.saved, null);
    assert.ok(initial.runtime.requiredBytes >= build.installed_bytes + build.archive_bytes);
    assert.ok(initial.runtime.availableBytes >= initial.runtime.requiredBytes, "Insufficient space for the QA runtime");
    report.preflight_required_bytes = initial.runtime.requiredBytes;
    await control("guided").click();
    await control("profile-cells").check();
    await phase("04b-profiles", "core");
    await control("next").click();
    assert.equal(await control("tool-cell-analysis").isChecked(), true);
    assert.equal(await control("tool-scientific-volumes").isChecked(), false);
    await control("tool-scientific-volumes").check();
    await phase("04c-shortcuts", "core");
    await control("dialog").getByRole("button", { name: "Your models", exact: true }).click();
    await arm([
      { title: picker.model, path: fixture.model, kind: "openDirectory" },
      { title: picker.thumbnail, path: fixture.thumbnail, kind: "openFile" },
    ]);
    report.model = await modelLibrary(page, fixture, true);
    report.reference = await verifyPrivateCopy(guided, report.model);
    await checkDialogs([picker.model, picker.thumbnail]);
    await phase("05-private-model", "core");
    await control("offline").click();
    assert.equal(await control("offline").getAttribute("aria-pressed"), "true");
    await control("next").click();
    await control("terms").waitFor();
    assert.equal(await control("apply").isEnabled(), false, "Runtime terms must require explicit acceptance");
    for (const text of ["Cells and plates, Volumes and registration", "This computer", "Install from file",
      "No downloads selected", "0 B", initial.runtime.licenses.join(". ")]) await displayed(text);
    assert.equal((await phase("06-review", "core")).saved, null);
    await checkDialogs([picker.model, picker.thumbnail]);
    await control("terms").check();
    await watchProgress();
    await arm([{ title: picker.pack, path: pack, kind: "openFile" }]);
    await control("apply").click();
    await expectResult(control("dialog"), control("done"), 180_000);
    report.progress = await progress("offline");
    await checkDialogs([picker.model, picker.thumbnail, picker.pack]);
    await control("dialog").getByText(/Quit and reopen Loci to activate Local Torch/).waitFor();
    const staged = await phase("07-installed", "staged", "configured");
    assert.deepEqual(staged.saved, {
      schema: "loci.setup/v1", mode: "guided", profiles: ["cells"],
      tools: ["cell-analysis", "scientific-volumes"], execution: "local",
    });
    report.installed_worker_sha256 = await verifySlot(guided, release);
    assert.notEqual(report.installed_worker_sha256, build.worker);
    await control("done").click();
    await control("dialog").waitFor({ state: "detached" });
    await launcher();
    await close();

    await launch("installer-reopen", guided);
    await launcher();
    assert.equal(await verifySlot(guided, release), report.installed_worker_sha256);
    await capabilities();
    const active = await phase("08-capabilities", "active", "configured");
    assert.deepEqual(active.saved, staged.saved);
    await control("manage").click();
    await displayed("Active");
    for (const tool of staged.saved.tools) assert.equal(await control("tool-" + tool).isChecked(), true);
    assert.deepEqual(await modelLibrary(page, fixture, false), report.model);
    assert.deepEqual(await verifyPrivateCopy(guided, report.model), report.reference);
    await phase("09-preserved-model", "active");
    await control("skip").click();
    await control("dialog").waitFor({ state: "detached" });
    await control("manage").waitFor();
    assert.deepEqual((await read()).saved, staged.saved);
    await checkDialogs([]);
    await close();

    // A disposable pre-setup marker stands in for an older installation.
    await fs.mkdir(path.join(existing, "working-results"), { mode: 0o700 });
    await launch("existing", existing);
    await launcher();
    assert.equal((await phase("10-existing", "core", "existing")).saved, null);
    await session.evaluate(({ BrowserWindow }) => {
      const current = BrowserWindow.getAllWindows()[0];
      const { x, y } = current.getBounds();
      current.setBounds({ x, y, width: 1120, height: 740 });
    });
    await confirmDisplay(session);
    await capabilities(true);
    await control("manage").click();
    await control("tool-scientific-volumes").waitFor();
    assert.deepEqual(await page.evaluate(() => window.lociSetup.models()), []);
    await control("remote").check();
    await phase("10b-light-large", "core");
    assert.equal(await control("tool-remote-compute").isChecked(), true);
    assert.equal(await control("offline").count(), 0);
    assert.equal(await control("dialog").getByRole("heading", { name: "Optional checkpoints" }).count(), 0);
    await control("next").click();
    await control("apply").waitFor();
    for (const text of ["Remote only", "No change", "No downloads selected", "0 B"]) await displayed(text);
    await phase("11-remote-review", "core");
    assert.equal(await control("terms").isVisible(), false);
    await control("apply").click();
    await control("done").waitFor();
    const remote = await phase("12-remote-saved", "core", "configured");
    assert.deepEqual(remote.saved, {
      schema: "loci.setup/v1", mode: "custom", profiles: [], tools: ["remote-compute"], execution: "remote",
    });
    await control("done").click();
    await control("dialog").waitFor({ state: "detached" });
    await checkDialogs([]);
    await close();

    if (windows) await windowsRecovery(guided, staged.saved, fixture);
    assert.equal((await packageIdentity(fixture.model)).package_sha256, fixture.identity.package_sha256);
    assert.equal(await sha256(fixture.thumbnail), fixture.identity.thumbnail_sha256);
    assert.deepEqual((await identify(bundle, pack, process.env.LOCI_QA_SOURCE_COMMIT)).build, build);
    assert.deepEqual(report.errors, []);
    // Only remove profiles created in this unique run after every app has quit.
    assert.equal(await fs.realpath(profiles), profiles);
    await fs.rm(profiles, { recursive: true });
    report.status = "passed";
  } catch (error) {
    problems(error);
    if (page) await capture("failure").catch(() => {});
    process.exitCode = 1;
  } finally {
    await close().catch(problems);
    if (report.errors.length) { report.status = "failed"; process.exitCode = 1; }
    report.finished = new Date().toISOString();
    await fs.writeFile(path.join(root, "receipt.json"), JSON.stringify(report, null, 2) + "\n", { flag: "wx" });
    console.log(JSON.stringify({ output: path.basename(root), status: report.status, phases: report.phases.length, errors: report.errors }));
  }
}

if (import.meta.main) await main();
