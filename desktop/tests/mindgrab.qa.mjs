// Packaged Apple silicon and Windows x64 journey using the licensed, public TemplateFlow MNI152NLin2009cAsym 2 mm
// population template and BrainChop Core 1.1.3. Set LOCI_PACKAGED_APP, LOCI_QA_SOURCE_COMMIT,
// LOCI_QA_OUTPUT_ROOT (fresh, fixed local NTFS on Windows), LOCI_QA_MINDGRAB_INPUTS (directory)
// and LOCI_QA_PYTHON (SimpleITK, NumPy, Pillow). Run node desktop/tests/mindgrab.qa.mjs.
import { inspectNativePreview, compareNativePreview } from "./native-model-preview-qa.mjs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import {
  close, fileIdentity, launch, plainDirectory, plainFile, projectRoot, waitForSavedStudyCopy, requiredPath, run, sha256, visible,
} from "./research-model-workbench.qa.mjs";
import { createEmptyStudy, fileMenuAction, sourceRowByName, waitForSnapshot } from "./workbench-qa-helpers.mjs";
import { resolvePackagedAppLayout } from "../../scripts/packaged-qa-platform.mjs";
import { mindGrabQaEnvironment, mindGrabQaRuntime } from "./mindgrab-qa-helpers.mjs";

const runtimeSpec = mindGrabQaRuntime();
const windows = process.platform === "win32";
const layout = resolvePackagedAppLayout(requiredPath("LOCI_PACKAGED_APP"));
const output = requiredPath("LOCI_QA_OUTPUT_ROOT");
const root = path.join(await fs.realpath(path.dirname(output)), path.basename(output));
const inputs = await fs.realpath(requiredPath("LOCI_QA_MINDGRAB_INPUTS"));
const python = requiredPath("LOCI_QA_PYTHON");
const pin = process.env.LOCI_QA_SOURCE_COMMIT;
assert.match(pin ?? "", /^[0-9a-f]{40}$/);
const source = path.join(inputs, "tpl-MNI152NLin2009cAsym_res-02_T1w.nii.gz");
const reference = path.join(inputs, "tpl-MNI152NLin2009cAsym_res-02_desc-brain_mask.nii.gz");
const runtime = path.join(inputs, runtimeSpec.archiveName);
const maskName = "brain-mask.nii.gz", strippedName = "brain-stripped.nii.gz";
const exported = path.join(root, "brain-extraction");
const initial = path.join(root, "initial.loci-study"), saved = path.join(root, "saved.loci-study");
const fixtureHashes = {
  source: "7c4e551ae8150ac1f468595bd62074aa15aed747cd334fce6d177182972b6220",
  reference: "7a71e9ce99d2af7b68bb5c163908c8e25f4c7a198806fb0893a5c1759b480ecd",
  archive: runtimeSpec.provenance.archive_sha256,
  executable: runtimeSpec.provenance.executable_sha256,
};
const report = { schema: "loci.mindgrab-packaged-qa/v1", started_at: new Date().toISOString(), status: "running",
  stage: "preflight", platform: runtimeSpec.provenance.platform, dialogs: [], displays: [], refusals: [], fixture: fixtureHashes };
const names = {
  create: "Create research study", add: "Add microscopy or medical images", save: "Save research study as",
  reopen: "Open research study", archive: runtimeSpec.archiveTitle,
  destination: "Choose a new folder for the brain mask and stripped MRI",
};
async function medicalIdentity(file) {
  const length = Buffer.alloc(16);
  length.writeBigUInt64BE(BigInt((await fs.stat(file)).size), 8);
  return createHash("sha256").update("Loci medical source identity v1\0").update(length)
    .update(Buffer.from(await sha256(file), "hex")).digest("hex");
}
async function setPickers(app, open, save) {
  await app.evaluate(({ dialog }, options) => {
    globalThis.mindgrabQaDialogs ??= [];
    const pick = (kind, args) => {
      const title = args.at(-1)?.title;
      globalThis.mindgrabQaDialogs.push({ kind, title });
      if (!Object.hasOwn(options[kind], title)) throw new Error(`Unexpected ${kind} picker: ${title}`);
      return options[kind][title];
    };
    dialog.showOpenDialog = async (...args) => ({ canceled: false, filePaths: pick("open", args) });
    dialog.showSaveDialog = async (...args) => ({ canceled: false, filePath: pick("save", args) });
  }, { open, save });
}
async function cleanLaunch(profile) {
  const profileRoot = path.join(root, profile);
  const userData = path.join(profileRoot, "data");
  const { env, directories } = mindGrabQaEnvironment(profileRoot, process.platform);
  await Promise.all([userData, ...directories].map(dir => fs.mkdir(dir, { recursive: true, mode: 0o700 })));
  const isolated = await launch(userData, [], { executablePath: layout.executable, env, cwd: root });
  try {
    const actual = await isolated.app.evaluate(({ app }) => app.getPath("userData"));
    assert.equal(await fs.realpath(actual), await fs.realpath(userData), "Expected an isolated Electron profile");
    const displays = await isolated.app.evaluate(({ BrowserWindow, screen, session }, inactiveSidecar) => {
      session.defaultSession.enableNetworkEmulation({ offline: true });
      return BrowserWindow.getAllWindows().map(w => {
        const display = screen.getDisplayMatching(w.getBounds()).id;
        const primary = screen.getPrimaryDisplay().id;
        if (inactiveSidecar && display !== primary) {
          w.setFocusable(false);
          w.blur();
        }
        return { display, primary, focused: w.isFocused(), visible: w.isVisible() };
      });
    }, Boolean(env.LOCI_QA_SECONDARY_DISPLAY));
    report.displays.push(displays);
    if (env.LOCI_QA_SECONDARY_DISPLAY) {
      assert.ok(displays.length && displays.every(d => d.visible && d.display !== d.primary && !d.focused),
        "The inactive Sidecar policy must be armed before launching this QA.");
    }
    return isolated;
  } catch (error) {
    await close(isolated.app);
    throw error;
  }
}
async function expectSourceCanvas(page, sourceRecord) {
  const row = await sourceRowByName(page, sourceRecord.name);
  await row.click();
  const viewport = page.locator('.image-viewport[data-prepared=true][data-viewer-source="' + sourceRecord.id + '"]');
  await visible(page, viewport.locator("canvas").first(), "rendered " + sourceRecord.name);
  assert.equal(await row.getAttribute("aria-current"), "true");
}
async function rejectExtraction(page, app, archive, destination, pattern) {
  await setPickers(app, { [names.archive]: [archive] }, { [names.destination]: destination });
  await page.getByTestId("mindgrab-extract").click();
  const alert = page.locator(".research-alert[role=alert]");
  await alert.waitFor({ state: "visible", timeout: 120_000 });
  await alert.locator("summary").click();
  const message = await alert.locator("pre").innerText();
  assert.match(message, pattern);
  assert.equal(await page.getByTestId("mindgrab-receipt").count(), 0);
  report.refusals.push({ test: report.stage, message });
  await alert.getByRole("button", { name: /dismiss/i }).click();
  await alert.waitFor({ state: "hidden" });
}

const exportedFiles = [maskName, strippedName].map(name => path.join(exported, name));
const verifier = path.join(import.meta.dirname, "verify-mindgrab-qa.py");
const sourceStamp = record => ({ id: record.id, name: record.name, sha256: record.sha256, size_bytes: record.size_bytes, metadata: record.metadata });
const readJson = async file => JSON.parse(await fs.readFile(file, "utf8"));
await fs.mkdir(root, { mode: 0o700 });
let app;
try {
  await plainDirectory(layout.appPath, "Packaged app");
  await plainFile(layout.executable, "Packaged Loci", true);
  await plainFile(layout.worker, "Packaged worker", true);
  await plainFile(layout.asar, "Packaged app.asar");
  const identity = await readJson(path.join(layout.resourcesDir, "loci-build-identity.json"));
  assert.equal(identity.sourceDirty, false);
  assert.equal(identity.sourceRevision, pin);
  assert.equal(identity.sourceTree, (await run("git", ["rev-parse", pin + "^{tree}"], { cwd: projectRoot })).stdout.trim());
  report.build = { ...identity, shell_sha256: await sha256(layout.executable), asar_sha256: await sha256(layout.asar),
    worker_sha256: await sha256(layout.worker), qa_sha256: await sha256(import.meta.filename),
    verifier_sha256: await sha256(verifier) };
  for (const [key, file] of [["source", source], ["reference", reference], ["archive", runtime]]) {
    const stat = await plainFile(file, key);
    if (key === "archive") assert.equal(stat.size, runtimeSpec.archiveBytes);
    assert.equal(await sha256(file), fixtureHashes[key], "Unexpected " + key + " identity");
  }
  await run(python, ["-I", "-B", "-c", "import numpy, SimpleITK, PIL"], { timeout: 30_000 });
  const originalSource = await fileIdentity(source);
  const originalMode = (await fs.stat(source)).mode & 0o777;
  const stagedSource = path.join(root, path.basename(source));
  await fs.copyFile(source, stagedSource, fs.constants.COPYFILE_EXCL);
  if (!windows) await fs.chmod(stagedSource, 0o600);
  const launchResult = await cleanLaunch("initial-profile");
  app = launchResult.app;
  const page = launchResult.page;
  await setPickers(app, { [names.add]: [stagedSource] }, { [names.create]: initial });
  report.stage = "registered-source";
  await createEmptyStudy(page);
  await page.locator("main.image-first-workbench").waitFor();
  await fileMenuAction(page, "Add images…");
  const start = await waitForSnapshot(page, s => s?.sources?.length === 1, "registered template", 120_000);
  const input = start.sources[0];
  assert.equal(input.sha256, await medicalIdentity(stagedSource));
  assert.equal(input.source_kind, "medical");
  assert.equal(input.metadata.format, "nifti");
  await expectSourceCanvas(page, input);
  report.stage = "native-model-zoo";
  await fileMenuAction(page, "Model Zoo…");
  const zoo = page.getByRole("dialog", { name: /Model Zoo/ });
  await zoo.locator('[data-model-id="mindgrab"] .model-zoo-card__select').click();
  await zoo.getByRole("button", { name: "Open brain extraction", exact: true }).click();
  const panel = page.getByTestId("mindgrab-panel");
  await visible(page, panel, "MindGrab controls");
  const runButton = panel.getByTestId("mindgrab-extract");
  assert.equal(await runButton.innerText(), "Choose runtime and extract brain…");
  await visible(page, panel.getByRole("button", { name: runtimeSpec.downloadLabel, exact: true }), "platform runtime setup");
  await runButton.and(panel.locator("button:enabled")).waitFor();

  report.stage = "modified-archive";
  const damagedDirectory = path.join(root, "damaged-archive");
  await fs.mkdir(damagedDirectory);
  const modified = path.join(damagedDirectory, path.basename(runtime));
  const damaged = await fs.readFile(runtime); damaged[Math.floor(damaged.length / 2)] ^= 1;
  await fs.writeFile(modified, damaged, { flag: "wx" });
  const refused = path.join(root, "not-published");
  await rejectExtraction(page, app, modified, refused, /archive fingerprint does not match/i);
  await assert.rejects(fs.stat(refused), { code: "ENOENT" });

  report.stage = "modified-registered-source";
  // Gzip mtime is metadata; this changes the registered bytes while retaining a decodable volume.
  const changedSource = await fs.readFile(stagedSource);
  changedSource[4] ^= 1;
  await fs.writeFile(stagedSource, changedSource);
  try {
    await rejectExtraction(page, app, runtime, refused, /changed|identity|fingerprint|checksum/i);
    await assert.rejects(fs.stat(refused), { code: "ENOENT" });
  } finally {
    await fs.copyFile(source, stagedSource);
  }

  report.stage = "occupied-destination";
  const occupied = path.join(root, "existing");
  await fs.mkdir(occupied);
  await fs.writeFile(path.join(occupied, "marker.txt"), "existing work", { flag: "wx" });
  await rejectExtraction(page, app, runtime, occupied, /already exists|existing|occupied|new (folder|directory)|destination/i);
  assert.deepEqual(await fs.readdir(occupied), ["marker.txt"]);
  assert.equal(await fs.readFile(path.join(occupied, "marker.txt"), "utf8"), "existing work");

  const downloadRuntime = process.argv.includes("--download");
  if (downloadRuntime) {
    report.stage = "install publisher runtime in Loci";
    const offline = value => app.evaluate(({ session }, offline) => {
      session.defaultSession.enableNetworkEmulation({ offline });
    }, value);
    await offline(false);
    try {
      await panel.getByRole("button", { name: runtimeSpec.downloadLabel, exact: true }).click();
      await panel.getByText("BrainChop Core 1.1.3 installed.", { exact: true }).waitFor({ timeout: 90_000 });
    } finally {
      await offline(true);
    }
  }
  report.runtime_setup = downloadRuntime ? "verified publisher download" : "offline archive";
  const runtimePicker = downloadRuntime ? {} : { [names.archive]: [runtime] };
  await setPickers(app, runtimePicker, {});
  report.stage = "preview";
  report.preview = await inspectNativePreview(page, panel, "mindgrab", root);
  const { preview } = await page.evaluate(job_id => window.lociResearch.execute("task_preview_get", { job_id }), report.preview.job_id);
  assert.equal(preview.output_sha256, report.preview.output_sha256);
  report.stage = "extract";
  await setPickers(app, runtimePicker, { [names.destination]: exported });
  await runButton.click();
  const receipt = panel.getByTestId("mindgrab-receipt");
  await visible(page, receipt, "committed brain extraction", 240_000);
  if (!windows) assert.match(await receipt.innerText(), /253[,.\s]?784/);
  await panel.screenshot({ path: path.join(root, "mindgrab-receipt.png") });
  report.stage = "verify-native-output";
  const science = JSON.parse((await run(python, ["-I", "-B", verifier, report.platform, source, reference,
    ...exportedFiles, path.join(root, "preview-0.png"), String(report.preview.source_z)], { timeout: 120_000 })).stdout);
  report.science = science;
  const brainVoxelsText = await page.evaluate(count => count.toLocaleString(), science.brain_voxels);
  await visible(page, receipt.getByText(`Saved a mask with ${brainVoxelsText} voxels (`, { exact: false }), "verified brain voxel count");
  report.preview.comparison = await compareNativePreview(python, "mindgrab", exportedFiles[0], root, report.preview);
  assert.deepEqual(preview.output.receipt, {
    model: "MindGrab", version: "1.1.3", platform: report.platform, archive_sha256: fixtureHashes.archive,
    executable_sha256: fixtureHashes.executable, raw_sha256: fixtureHashes.source,
    mask_pixels_sha256: science.mask_pixels_sha256, shape_zyx: science.shape_zyx, brain_voxels: science.brain_voxels,
  });
  report.preview.receipt = preview.output.receipt;
  const provenance = await readJson(path.join(exported, "provenance.json"));
  const maskHash = await sha256(exportedFiles[0]), strippedHash = await sha256(exportedFiles[1]);
  assert.deepEqual((await fs.readdir(exported)).sort(), [maskName, strippedName, "provenance.json"].sort());
  assert.equal(provenance.schema, "loci.mindgrab-extraction/v1");
  assert.equal(provenance.model, "MindGrab");
  assert.equal(provenance.version, "1.1.3");
  assert.equal(provenance.project_id, start.project.project_id);
  assert.equal(provenance.source_id, input.id);
  assert.equal(provenance.source_sha256, input.sha256);
  assert.equal(provenance.source_identity_kind, input.identity_kind);
  assert.equal(provenance.source_file_sha256, fixtureHashes.source);
  assert.equal(provenance.source_dtype, science.source_dtype);
  assert.deepEqual(provenance.shape_zyx, science.shape_zyx);
  assert.deepEqual(provenance.geometry, { axes: "ZYX", affine: science.affine_lps, unit: "mm", frame: "LPS" });
  assert.deepEqual(preview.output.geometry, provenance.geometry);
  assert.equal(provenance.brain_voxels, science.brain_voxels);
  assert.equal(provenance.voxel_count, science.voxel_count);
  assert.ok(Math.abs(provenance.volume_mm3 - science.volume_mm3) < 1e-7);
  assert.equal(provenance.mask_sha256, maskHash);
  assert.equal(provenance.stripped_sha256, strippedHash);
  for (const [file, hash] of [[exportedFiles[0], maskHash], [exportedFiles[1], strippedHash]]) {
    assert.deepEqual(provenance.files[path.basename(file)], { sha256: hash, size_bytes: (await fs.stat(file)).size });
  }
  assert.deepEqual(provenance.runtime, runtimeSpec.provenance);
  report.provenance_sha256 = await sha256(path.join(exported, "provenance.json"));
  report.exports = { mask_sha256: maskHash, stripped_sha256: strippedHash };
  report.stage = "open-exported-images";
  await setPickers(app, { [names.add]: exportedFiles }, { [names.save]: saved });
  await receipt.getByRole("button", { name: "Open exported NIfTI files…" }).click();
  const all = await waitForSnapshot(page, s => s?.sources?.length === 3, "both exported NIfTIs", 120_000);
  assert.equal(new Set(all.sources.map(s => s.id)).size, 3);
  for (const file of exportedFiles) {
    const item = all.sources.find(s => s.name === path.basename(file));
    assert.equal(item.sha256, await medicalIdentity(file));
    assert.equal(item.source_kind, "medical");
    assert.equal(item.metadata.format, "nifti");
    assert.deepEqual(item.metadata.shape, science.shape_zyx);
    assert.deepEqual(item.metadata.geometry, provenance.geometry);
    await expectSourceCanvas(page, item);
  }
  report.sources = all.sources.map(sourceStamp);
  const beforeSave = await page.evaluate(() => window.lociResearch.sessionState());
  await fileMenuAction(page, "Save study");
  await waitForSavedStudyCopy(page, saved, beforeSave);
  report.dialogs.push(...await app.evaluate(() => globalThis.mindgrabQaDialogs));
  await close(app); app = undefined;

  report.stage = "cold-reopen";
  const cold = await cleanLaunch("cold-profile"); app = cold.app;
  await setPickers(app, { [names.reopen]: [saved] }, {});
  await cold.page.getByRole("button", { name: "Open study", exact: true }).click();
  const reopened = await waitForSnapshot(cold.page, s => s?.sources?.length === 3, "reopened study", 120_000);
  for (const record of report.sources) {
    const restored = reopened.sources.find(s => s.id === record.id);
    assert.deepEqual(sourceStamp(restored), record);
    await expectSourceCanvas(cold.page, restored);
  }
  report.dialogs.push(...await app.evaluate(() => globalThis.mindgrabQaDialogs));
  const pickerSequence = [
    ["save", names.create], ["open", names.add],
    ...Array.from({ length: 3 }, () => [["open", names.archive], ["save", names.destination]]).flat(),
    ...(downloadRuntime ? [] : [["open",names.archive], ["open",names.archive]]), ["save",names.destination],
    ["open", names.add], ["save", names.save], ["open", names.reopen],
  ];
  assert.deepEqual(report.dialogs.map(d => [d.kind, d.title]), pickerSequence);
  assert.deepEqual(await fileIdentity(source), originalSource);
  assert.equal((await fs.stat(source)).mode & 0o777, originalMode);
  assert.equal(await sha256(reference), fixtureHashes.reference);
  assert.equal(await sha256(stagedSource), fixtureHashes.source);
  assert.equal(await sha256(runtime), fixtureHashes.archive);
  report.status = "passed";
} catch (error) {
  report.status = "failed"; report.failure = String(error.stack ?? error);
  throw error;
} finally {
  try { if (app) await close(app); }
  finally {
    report.finished_at = new Date().toISOString();
    await fs.writeFile(path.join(root, "mindgrab-qa.json"), JSON.stringify(report, null, 2) + "\n");
    console.log(report.status, report.stage, root);
  }
}
