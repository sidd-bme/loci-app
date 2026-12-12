// Packaged Apple silicon journey using the licensed, public TemplateFlow MNI152NLin2009cAsym 2 mm
// population template and BrainChop Core 1.1.3. Set LOCI_PACKAGED_APP, LOCI_QA_SOURCE_COMMIT,
// LOCI_QA_OUTPUT_ROOT (fresh), LOCI_QA_MINDGRAB_INPUTS (directory) and LOCI_QA_PYTHON (SimpleITK, NumPy).
import { inspectNativePreview, compareNativePreview } from "./native-model-preview-qa.mjs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import {
  close, fileIdentity, launch, plainFile, projectRoot, waitForSavedStudyCopy, requiredPath, run, sha256, visible, waitFor,
} from "./research-model-workbench.qa.mjs";
import { createEmptyStudy, fileMenuAction, sourceRowByName, waitForSnapshot } from "./workbench-qa-helpers.mjs";

assert.equal(process.platform, "darwin");
assert.equal(process.arch, "arm64");
const appBundle = requiredPath("LOCI_PACKAGED_APP");
const root = requiredPath("LOCI_QA_OUTPUT_ROOT");
const inputs = requiredPath("LOCI_QA_MINDGRAB_INPUTS");
const python = requiredPath("LOCI_QA_PYTHON");
const pin = process.env.LOCI_QA_SOURCE_COMMIT;
assert.match(pin ?? "", /^[0-9a-f]{40}$/);
const source = path.join(inputs, "tpl-MNI152NLin2009cAsym_res-02_T1w.nii.gz");
const reference = path.join(inputs, "tpl-MNI152NLin2009cAsym_res-02_desc-brain_mask.nii.gz");
const runtime = path.join(inputs, "brainchop-1.1.3-macos-arm64.tar.gz");
const maskName = "brain-mask.nii.gz", strippedName = "brain-stripped.nii.gz";
const exported = path.join(root, "brain-extraction");
const initial = path.join(root, "initial.loci-study"), saved = path.join(root, "saved.loci-study");
const fixtureHashes = {
  source: "7c4e551ae8150ac1f468595bd62074aa15aed747cd334fce6d177182972b6220",
  reference: "7a71e9ce99d2af7b68bb5c163908c8e25f4c7a198806fb0893a5c1759b480ecd",
  archive: "8eaa48ae5db22215dd26fd5a75ede993a5b5f678ee7fa48b07cbf48f3a79a69d",
  executable: "e089402bc1559235d74df886ee62762ee0a41254fe00fcfbe92c7dc0bf9a163a",
};
const resources = path.join(appBundle, "Contents", "Resources");
const executable = path.join(appBundle, "Contents", "MacOS", "Loci");
const report = { schema: "loci.mindgrab-packaged-qa/v1", started_at: new Date().toISOString(), status: "running",
  stage: "preflight", dialogs: [], displays: [], refusals: [], fixture: fixtureHashes };
const names = {
  create: "Create research study", add: "Add microscopy or medical images", save: "Save research study as",
  reopen: "Open research study", archive: "Choose the BrainChop Core 1.1.3 Apple silicon archive",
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
  const isolated = await launch(path.join(root, profile), [], { executablePath: executable });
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
  }, Boolean(process.env.LOCI_QA_SECONDARY_DISPLAY));
  report.displays.push(displays);
  if (process.env.LOCI_QA_SECONDARY_DISPLAY) {
    assert.ok(displays.length && displays.every(d => d.visible && d.display !== d.primary && !d.focused),
      "The inactive Sidecar policy must be armed before launching this QA.");
  }
  return isolated;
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

// Read every voxel independently of the Loci loader and compute physical transforms through ITK.
const verifyVolumes = String.raw`
import gzip,hashlib,json,struct,sys
import numpy as np, SimpleITK as sitk
def nifti_frames(path):
    with gzip.open(path, "rb") as f:
        h=f.read(348)
    assert len(h)==348 and h[344:348]==b"n+1\0"
    endian="<" if struct.unpack_from("<i",h)[0]==348 else ">"
    assert struct.unpack_from(endian+"i",h)[0]==348
    # NIfTI-1: qform is fully defined by qfac, the three pixdims, quaternion and offset.
    return dict(spatial_unit=h[123]&7, qform_code=struct.unpack_from(endian+"h",h,252)[0],
        sform_code=struct.unpack_from(endian+"h",h,254)[0],
        qfac_pixdims=list(struct.unpack_from(endian+"4f",h,76)),
        quaternion_xyz=list(struct.unpack_from(endian+"3f",h,256)),
        qoffset_xyz=list(struct.unpack_from(endian+"3f",h,268)),
        srow_xyz=np.asarray(struct.unpack_from(endian+"12f",h,280)).reshape(3,4).tolist())
paths=sys.argv[1:]
native_frame=nifti_frames(paths[0])
assert (native_frame["spatial_unit"],native_frame["qform_code"],native_frame["sform_code"])==(2,4,4)
for output_path in paths[2:]:
    output_frame=nifti_frames(output_path)
    for field, expected in native_frame.items():
        assert output_frame[field]==expected,(output_path,field,output_frame[field],expected)
source, reference, mask, stripped = [sitk.ReadImage(p) for p in paths]
def affine(image):
    a=np.eye(4)
    a[:3,:3]=np.asarray(image.GetDirection()).reshape(3,3) @ np.diag(image.GetSpacing())
    a[:3,3]=image.GetOrigin()
    return a
assert source.GetSize()==(97,115,97)
for image in [reference,mask,stripped]:
    assert image.GetSize()==source.GetSize() and np.array_equal(affine(image),affine(source))
original, ref, labels, output = [sitk.GetArrayFromImage(im) for im in (source,reference,mask,stripped)]
assert original.dtype==output.dtype==np.int16 and labels.dtype==np.uint8
assert set(np.unique(labels))=={0,1}
assert hashlib.sha256(output.tobytes()).hexdigest()=="8523af04fe3fe8dbf4144406f6f0610c76985b4d54627ea84352f428c7c9c4d8"
keep=labels.astype(bool)
assert int(keep.sum())==253784
assert np.array_equal(output[keep],original[keep]) and (output[~keep]==0).all()
assert hashlib.sha256(labels.tobytes()).hexdigest()=="25e970919c711a06abf546f662ce23736c66dbc6c8cbb5453c89e0b488127a4c"
ref=ref!=0
overlap=int(np.count_nonzero(keep & ref))
dice=2*overlap/(int(keep.sum())+int(ref.sum()))
assert abs(dice-.9533397055699884)<1e-14
print(json.dumps(dict(shape_zyx=list(original.shape),affine_lps=affine(source).tolist(),nifti1_frames=native_frame,source_dtype=str(original.dtype),
    voxel_count=original.size,brain_voxels=int(keep.sum()),reference_voxels=int(ref.sum()),intersection_voxels=overlap,
    dice=dice,volume_mm3=int(keep.sum())*np.prod(source.GetSpacing()),all_voxels_equal_inside=True,all_voxels_zero_outside=True)))
`;
const exportedFiles = [maskName, strippedName].map(name => path.join(exported, name));
const sourceStamp = record => ({ id: record.id, name: record.name, sha256: record.sha256, size_bytes: record.size_bytes, metadata: record.metadata });
const readJson = async file => JSON.parse(await fs.readFile(file, "utf8"));
await fs.mkdir(root, { mode: 0o700 });
let app;
try {
  const identity = await readJson(path.join(resources, "loci-build-identity.json"));
  assert.equal(identity.sourceDirty, false);
  assert.equal(identity.sourceRevision, pin);
  assert.equal(identity.sourceTree, (await run("git", ["rev-parse", pin + "^{tree}"], { cwd: projectRoot })).stdout.trim());
  report.build = { ...identity, shell_sha256: await sha256(executable), asar_sha256: await sha256(path.join(resources, "app.asar")),
    worker_sha256: await sha256(path.join(resources, "loci-engine", "loci-engine")), qa_sha256: await sha256(import.meta.filename) };
  for (const [key, file] of [["source", source], ["reference", reference], ["archive", runtime]]) {
    await plainFile(file, key);
    assert.equal(await sha256(file), fixtureHashes[key], "Unexpected " + key + " identity");
  }
  const originalSource = await fileIdentity(source);
  const originalMode = (await fs.stat(source)).mode & 0o777;
  const stagedSource = path.join(root, path.basename(source));
  await fs.copyFile(source, stagedSource, fs.constants.COPYFILE_EXCL);
  await fs.chmod(stagedSource, 0o600);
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
    await panel.getByRole("button", { name: "Download BrainChop (2.8 MB)" }).click();
    await panel.getByText("BrainChop Core 1.1.3 installed.").waitFor({timeout:90_000});
  }
  report.runtime_setup = downloadRuntime ? "verified publisher download" : "offline archive";
  const runtimePicker = downloadRuntime ? {} : { [names.archive]: [runtime] };
  await setPickers(app, runtimePicker, {});
  report.preview = await inspectNativePreview(page,panel,"mindgrab",root);
  report.stage = "extract";
  await setPickers(app, runtimePicker, { [names.destination]: exported });
  await runButton.click();
  const receipt = panel.getByTestId("mindgrab-receipt");
  await visible(page, receipt, "committed brain extraction", 240_000);
  assert.match(await receipt.innerText(), /253[,.\s]?784/);
  await panel.screenshot({ path: path.join(root, "mindgrab-receipt.png") });
  const science = JSON.parse((await run(python, ["-c", verifyVolumes, source, reference, ...exportedFiles])).stdout);
  report.preview.comparison = await compareNativePreview(python,"mindgrab",exportedFiles[0],root,report.preview);
  report.science = science;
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
  assert.equal(provenance.brain_voxels, science.brain_voxels);
  assert.equal(provenance.voxel_count, science.voxel_count);
  assert.ok(Math.abs(provenance.volume_mm3 - science.volume_mm3) < 1e-7);
  assert.equal(provenance.mask_sha256, maskHash);
  assert.equal(provenance.stripped_sha256, strippedHash);
  for (const [file, hash] of [[exportedFiles[0], maskHash], [exportedFiles[1], strippedHash]]) {
    assert.deepEqual(provenance.files[path.basename(file)], { sha256: hash, size_bytes: (await fs.stat(file)).size });
  }
  assert.deepEqual(provenance.runtime, {
    archive_sha256: fixtureHashes.archive, executable_sha256: fixtureHashes.executable, upstream: "neuroneural/brainchop-core",
    tag: "v1.1.3", member: "brainchop-1.1.3-macos-arm64/brainchop-mindgrab", platform: "macos-arm64",
    backend: "cpu", threads: 2, turbo: false, border_mm: 0,
  });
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
