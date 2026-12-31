/** LOCI_QA_SPOTIFLOW_ORACLE names scripts/fixtures/spotiflow_return.py's oracle.json.
 * Use --fixture-preflight without an app. For the journey, set LOCI_PACKAGED_APP,
 * LOCI_QA_SOURCE_COMMIT and LOCI_QA_OUTPUT_ROOT (a new directory).
 * Pass --native with LOCI_QA_SPOTIFLOW_RUNTIME and LOCI_QA_SPOTIFLOW_ARCHIVE
 * to preview and save detections with the packaged CPU detector.
 * Pass --native --install-detector for the managed download from a fresh
 * app profile. That route uses the app's official downloads and plan approval.
 * Pass --cancel-first with --native to cancel an active preview before retrying.
 * Pass --cross-channel with an oracle prepared using the same flag to review
 * labels on an authored marker while keeping the detections on the original plane.
 */
import { optionalRuntimeBytes, optionalRuntimePython, resolvePackagedAppLayout } from "../../scripts/packaged-qa-platform.mjs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { close, dialogCalls, fileIdentity, inside, launch, plainFile, waitForSavedStudyCopy, projectRoot, requiredPath, sha256 } from "./research-model-workbench.qa.mjs";
import { fileMenuAction, selectResultSection, selectWorkbenchTool, sourceRowByName, waitForSnapshot } from "./workbench-qa-helpers.mjs";
import { installAtlasPickers, openAtlasAction } from "./model-atlas-qa-helpers.mjs";

const oracle = JSON.parse(await fs.readFile(requiredPath("LOCI_QA_SPOTIFLOW_ORACLE"), "utf8"));
const pinned = {
  source: "ade8454962a1c4ea6cb4a34447434d66378ecf2b292fcf7e04432305dec45cef",
  points: "8bd5c6c4925c07b7215ee1eed280b675a547a4257ad5522d0cf99ee6ec17c068",
  labels: "e095128a394b8c4751f9d111f48ccc86d54b98b091e8266bb5faa60698045188",
};
for (const [key, hash] of Object.entries(pinned)) {
  assert.equal(oracle[key + "_sha256"], hash);
  await plainFile(oracle[key], key);
  assert.equal((await fileIdentity(oracle[key])).sha256, hash);
}
assert.deepEqual(oracle.counts_by_label, { 0: 631, 17: 146, 75: 144, 513: 0 });
assert.deepEqual(oracle.sample.map(r => r.point_id), [1, 2, 500, 501, 921]);
assert.equal(oracle.point_count, 921);
const crossChannel = process.argv.includes("--cross-channel");
const native = process.argv.includes("--native");
const installDetector = process.argv.includes("--install-detector");
const cancelFirst = process.argv.includes("--cancel-first");
const windowsNative = native && process.platform === "win32";
const windowsCsv = "fa3fbc05395972284b76222c9dc4ee13e4c4f5c99204c1692b3c8dcbd7a9acc5";
const expectedCsv = windowsNative ? windowsCsv : pinned.points;
assert.ok(!installDetector || native, "--install-detector requires --native");
assert.ok(!cancelFirst || native, "--cancel-first requires --native");
const nativePin = {
  archive_sha256: "4d29f6874bc6ecbcacf760e2fb34d3547c0ec899ad449415fcbfd8637f32e729",
  input_plane_sha256: "41f9adfbb4a54d76eb4174c07ff15f30c82e60dc8c6c6420a37b3dbb57ba6280",
  full_precision_sha256: windowsNative
    ? "474bd8b6d3edad642d3bb0f5effbcc7231add29a2d3e12f3fe4a3398bc2b8d6d"
    : "bb2a1bf09fc784f76668e1cde52e668cc06aaf6b2791f4caf59d04b7dfed8148",
  runtime_files_sha256: process.platform === "win32"
    ? "5b6065bca98af3605ce274bdcb853281f2b90b064f32515698507f8286d31603" : "d756ebb96003f98fab9d88b92de58a3b72a980e5fa80f2d0e1f860d43393f279",
  python_sha256: process.platform === "win32"
    ? "0dfbe445df3da9f94456d4e91d8feda5af587fe3cfb748e4c9fb62544909d385" : "36984af9f922aec72ba5b03e811ee92512268785007192e20f826cbd07cf8d04",
  // Managed setup extracts the publisher stdlib. The pinned local fixture
  // uses uv's prefix-specific relocation with the same interpreter and wheels.
  base_libraries_sha256: process.platform === "win32"
    ? "648f443e7c62abda7c6cf8c2127e0e8f4392e4818ffb9492ac5d09778b63437c" : installDetector
    ? "8d8211de37433daffa637655378d5602504a207e02ecc64dc07968ee53ecd292"
    : "f2a475f09e5cc648e0294a0d047d893367d5cc1cf023f343a478be061a87c813",
  // SHA-256 of compact JSON for all 921 uint16 samples from the pinned public
  // TIFF, independently read at the CSV's nearest pixel centres in row order.
  nearest_raw_samples_sha256: "aa0b41f24784b1194f176237ec2cb857d7105d51a1494ba8e29d24e3ebdc3f53",
};
let detectorRuntime, detectorArchive, detectorRows;
if (native && !installDetector) {
  detectorRuntime = requiredPath("LOCI_QA_SPOTIFLOW_RUNTIME");
  detectorArchive = requiredPath("LOCI_QA_SPOTIFLOW_ARCHIVE");
  assert.ok((await fs.stat(detectorRuntime)).isDirectory());
  assert.ok((await fs.stat(optionalRuntimePython(detectorRuntime))).isFile());
  await plainFile(detectorArchive, "Published Spotiflow model archive");
  assert.equal(await sha256(detectorArchive), nativePin.archive_sha256);
}
if (native) {
  const [header, ...lines] = (await fs.readFile(oracle.points, "utf8")).trimEnd().split(/\r?\n/u);
  assert.equal(header, "y,x,intensity,probability");
  // Two Windows CPU runs agreed at full precision. Exactly three coordinates
  // round differently from the Mac CLI. Reconstruct and hash the entire table
  // on both hosts, preserving every sampled pixel and the external CSV test.
  const windowsLines = [...lines];
  for (const [id, axis, before, after] of [
    [202, 0, "48.2288", "48.2289"],
    [672, 0, "925.736", "925.7359"],
    [828, 1, "622.2388", "622.2389"],
  ]) {
    const values = windowsLines[id - 1].split(",");
    assert.equal(values[axis], before);
    assert.equal(Math.round(Number(before)), Math.round(Number(after)));
    values[axis] = after;
    windowsLines[id - 1] = values.join(",");
  }
  assert.equal(createHash("sha256").update([header, ...windowsLines, ""].join("\n")).digest("hex"), windowsCsv);
  detectorRows = (windowsNative ? windowsLines : lines).map((line, index) => {
    const fields = line.split(",");
    assert.equal(fields.length, 4);
    assert.ok(fields.every(field => field.length > 0 && Number.isFinite(Number(field))));
    const [yText, xText] = fields;
    const [y, x, intensity, probability] = fields.map(Number);
    return {
      point_id: index + 1, y, x, y_text: yText, x_text: xText,
      pixel_y: Math.floor(y + 0.5), pixel_x: Math.floor(x + 0.5),
      upstream_intensity: intensity, detector_probability: probability,
    };
  });
  assert.equal(detectorRows.length, 921);
}
let studyImage = oracle.source, studyImageHash = pinned.source, crossChannelIdentity;
const pointChannel = 0, labelChannel = crossChannel ? 1 : 0;
if (crossChannel) {
  assert.ok(oracle.cross_channel, "Prepare this oracle with --cross-channel");
  const { source, ...identity } = oracle.cross_channel;
  assert.equal(identity.input_source_sha256, pinned.source);
  assert.equal(identity.axes, "CYX");
  assert.deepEqual(identity.channel_names, ["Spotiflow input (original pixels)", "Authored marker (not acquired)"]);
  assert.equal(identity.point_channel, pointChannel);
  assert.equal(identity.label_channel, labelChannel);
  await plainFile(source, "Authored two-channel fixture");
  assert.equal((await fileIdentity(source)).sha256, identity.source_sha256);
  assert.notEqual(identity.source_sha256, pinned.source);
  studyImage = source;
  studyImageHash = identity.source_sha256;
  crossChannelIdentity = identity;
}
const fixtureIdentity = { ...pinned, ...(crossChannel ? { cross_channel: crossChannelIdentity } : {}),
  ...(native ? { native: nativePin } : {}) };
const unconfiguredDetector = { platform_supported: true, ready: false, model_ready: false, runtime_ready: false };
const verifiedDetector = { platform_supported: true, ready: true, model_ready: true, runtime_ready: true };
if (process.argv.includes("--fixture-preflight")) console.log(JSON.stringify(fixtureIdentity));
else await journey();

function spotBinding(sourceId, channel = pointChannel) {
  return { source_id: sourceId, source_sha256: studyImageHash, series: 0, t: 0, c: channel, z: 0, width: 1024, height: 1024 };
}

async function listDetections(page, binding) {
  return page.evaluate(b => window.lociResearch.listSpotiflow(b), binding);
}

function verifyPreviewJob(snapshot, id, binding, state) {
  const job = snapshot.jobs.find(entry => entry.id === id);
  assert.equal(job?.operation, "spotiflow_preview");
  assert.equal(job.state, state);
  assert.equal(job.cancel_requested, state === "cancelled");
  assert.deepEqual(job.request.task_request, binding);
  assert.deepEqual(job.result_ids, []);
  return job;
}

async function cancelDetection(page, panel, view, binding, report, output) {
  await panel.getByRole("button", { name: "Preview detections", exact: true }).click();
  await page.getByRole("button", { name: /^Jobs(?:\s*\d+)?$/u }).click();
  const center = page.getByRole("region", { name: "Job center", exact: true });
  const snapshot = await waitForSnapshot(page, s => s.jobs.some(job =>
    job.operation === "spotiflow_preview" && job.state === "running"), "active Spotiflow preview job");
  const jobs = snapshot.jobs.filter(job => job.operation === "spotiflow_preview");
  assert.equal(jobs.length, 1);
  verifyPreviewJob(snapshot, jobs[0].id, binding, "running");
  report.cancellation = { running_job_id: jobs[0].id };
  const row = center.getByRole("listitem").filter({ hasText: "spotiflow preview" });
  await row.getByText("Running", { exact: true }).waitFor();
  await row.getByRole("button", { name: "Cancel", exact: true }).click();
  await row.getByText("Cancelled", { exact: true }).waitFor();
  const cancelled = await waitForSnapshot(page, s => s.jobs.some(job =>
    job.id === jobs[0].id && job.state === "cancelled"), "cancelled exact Spotiflow preview job");
  report.cancellation.job = verifyPreviewJob(cancelled, jobs[0].id, binding, "cancelled");
  assert.equal(cancelled.project.counts.results, 0);
  assert.deepEqual(await listDetections(page, binding), { tables: [] });
  assert.equal(await view.locator("canvas[data-detected-preview], canvas[data-detected-table]").count(), 0);
  assert.equal(await panel.getByRole("button", { name: "Save detections to study", exact: true }).count(), 0);
  await page.screenshot({ path: path.join(output, "00-cancelled-native-preview.png") });
  await center.getByRole("button", { name: "Close Job Center", exact: true }).click();
}

async function setupLocalDetector(panel, previewButton, status) {
  const chooseRuntime = panel.getByRole("button", { name: "Choose CPU runtime…", exact: true });
  const localFiles = panel.locator("summary").filter({ hasText: /^Use local files$/u });
  await localFiles.or(chooseRuntime).first().waitFor({ state: "attached" });
  if (await localFiles.count() && !(await localFiles.evaluate(summary => summary.parentElement.open)))
    await localFiles.click();
  assert.equal(await previewButton.count(), 0);
  await chooseRuntime.click();
  const alert = panel.getByRole("alert");
  const registered = panel.getByText("CPU runtime registered", { exact: true });
  await registered.or(alert).first().waitFor({ timeout: 120_000 });
  assert.deepEqual(await alert.allTextContents(), []);
  assert.ok(await registered.isVisible());
  assert.deepEqual(await status(), { ...unconfiguredDetector, runtime_ready: true });
  await panel.getByRole("button", { name: "Choose model archive…", exact: true }).click();
  await previewButton.or(alert).first().waitFor({ timeout: 120_000 });
  assert.deepEqual(await alert.allTextContents(), []);
  assert.ok(await previewButton.isVisible());
}

async function installManagedDetector(page, panel, previewButton, status, modelHome, report, output) {
  const approve = panel.getByRole("button", { name: "Download and install", exact: true });
  const failure = panel.getByRole("alert");
  const progress = panel.getByRole("progressbar", { name: "Spotiflow installation", exact: true });
  const progressStatus = () => page.evaluate(() => window.lociResearch.spotiflowInstallProgress());
  const verifyPendingApproval = async () => {
    assert.deepEqual(await status(), unconfiguredDetector);
    assert.equal(await progressStatus(), null);
    assert.equal(await progress.count(), 0);
    assert.equal(await previewButton.count(), 0);
    for (const directory of ["spotiflow-provision-v1", "spotiflow-fluo-live-0.6.0"])
      await assert.rejects(fs.lstat(path.join(modelHome, directory)), { code: "ENOENT" });
  };
  report.stage = "Check the Spotiflow download size";
  await verifyPendingApproval();
  await approve.or(failure).first().waitFor();
  assert.deepEqual(await failure.allTextContents(), []);
  // Engine TOTAL_BYTES plus the published fluo_live archive.
  const plannedBytes = optionalRuntimeBytes("spotiflow") + 87_866_897;
  const megabytes = await page.evaluate(bytes =>
    (bytes / 1_000_000).toLocaleString(undefined, { maximumFractionDigits: 1 }), plannedBytes);
  const summary = panel.getByText(
    `${megabytes} MB download. The detector runs on the CPU. The fluo_live model is licensed under BSD-3-Clause.`, { exact: true });
  const storage = panel.getByText(/^CPU runtime needs .+ MB free\. .+ MB available\.$/u);
  await summary.waitFor();
  await storage.waitFor();
  assert.ok(await approve.isEnabled(), await storage.innerText());
  await verifyPendingApproval();
  report.installation = { planned_bytes: plannedBytes, approval: await summary.innerText(), storage: await storage.innerText() };
  await page.screenshot({ path: path.join(output, "00-spotiflow-install-approval.png") });

  report.stage = "Install and verify Spotiflow";
  await approve.click();
  await progress.waitFor();
  await previewButton.or(failure).first().waitFor({ timeout: 600_000 });
  assert.deepEqual(await failure.allTextContents(), []);
  await previewButton.waitFor();
  await progress.waitFor({ state: "hidden" });
  assert.equal(await progressStatus(), null);
}

async function previewAndSaveDetections(page, binding, view, report, output, modelHome) {
  const panel = page.getByRole("region", { name: "Spotiflow detection", exact: true });
  const previewButton = panel.getByRole("button", { name: "Preview detections", exact: true });
  const status = () => page.evaluate(() => window.lociResearch.spotiflowStatus());
  report.stage = "Verify missing Spotiflow setup";
  await panel.waitFor();
  assert.deepEqual(await status(), unconfiguredDetector);
  if (installDetector) {
    await installManagedDetector(page, panel, previewButton, status, modelHome, report, output);
  } else {
    report.stage = "Register the Spotiflow CPU runtime and model";
    await setupLocalDetector(panel, previewButton, status);
  }
  const setup = await status();
  assert.deepEqual(setup, verifiedDetector);
  if (installDetector) report.installation.verified_status = setup;
  assert.deepEqual(await listDetections(page, binding), { tables: [] });
  if (cancelFirst) {
    report.stage = "Cancel an active Spotiflow preview";
    await cancelDetection(page, panel, view, binding, report, output);
  }

  report.stage = "Preview native Spotiflow detections";
  await previewButton.click();
  await panel.getByRole("heading", { name: "921 detections in preview", exact: true }).waitFor({ timeout: 330_000 });
  const snapshot = await waitForSnapshot(page, s => s.jobs.some(job =>
    job.operation === "spotiflow_preview" && job.state === "succeeded"), "successful native Spotiflow preview");
  const jobs = snapshot.jobs.filter(job => job.operation === "spotiflow_preview");
  assert.equal(jobs.length, cancelFirst ? 2 : 1);
  const job = jobs.find(entry => entry.state === "succeeded");
  verifyPreviewJob(snapshot, job.id, binding, "succeeded");
  if (cancelFirst) assert.notEqual(job.id, report.cancellation.running_job_id);
  assert.equal(snapshot.project.counts.results, 0);
  assert.deepEqual(await listDetections(page, binding), { tables: [] });
  const overlay = view.locator("canvas[data-detected-preview][data-detected-count='921']");
  await overlay.waitFor();
  const previewHash = await overlay.getAttribute("data-detected-preview");
  assert.match(previewHash, /^[a-f0-9]{64}$/u);
  assert.equal(await view.locator("canvas[data-detected-table]").count(), 0);
  const rows = panel.getByRole("table", { name: "Spotiflow preview coordinates", exact: true }).locator("tbody tr");
  const first = detectorRows[0], last = detectorRows.at(-1);
  const previewFields = ({ point_id, y, x, upstream_intensity, detector_probability }) =>
    [point_id, y, x, upstream_intensity, detector_probability];
  assert.deepEqual((await rows.first().getByRole("cell").allTextContents()).map(Number), previewFields(first));
  const pageNumber = panel.getByRole("spinbutton", { name: "Spotiflow preview page", exact: true });
  await pageNumber.fill(String(Math.ceil(detectorRows.length / 25)));
  await pageNumber.press("Enter");
  await rows.last().getByRole("cell", { name: String(last.point_id), exact: true }).waitFor();
  assert.deepEqual((await rows.last().getByRole("cell").allTextContents()).map(Number), previewFields(last));
  report.preview = { id: job.id, sha256: previewHash, point_count: 921 };
  await page.screenshot({ path: path.join(output, "00-native-preview.png") });

  report.stage = "Accept reviewed Spotiflow preview";
  await panel.getByRole("button", { name: "Save detections to study", exact: true }).click();
  await page.getByRole("heading", { name: "921 detected points", exact: true }).waitFor();
  await overlay.waitFor({ state: "detached" });
}

async function verifyAllNativeRows(page, table, preview) {
  assert.equal(table.preview_id, preview.id);
  assert.equal(table.preview_sha256, preview.sha256);
  assert.equal(table.native_receipt.schema, "loci.spotiflow-native/v1");
  assert.equal(table.native_receipt.model_id, "spotiflow-fluo-live");
  assert.equal(table.native_receipt.runtime_platform, process.platform === "win32" ? "Windows-x64" : "macOS-arm64");
  assert.equal(table.native_receipt.parameters.device, "cpu");
  assert.equal(table.native_receipt.output_sha256, expectedCsv);
  for (const field of ["archive_sha256", "input_plane_sha256", "full_precision_sha256",
    "runtime_files_sha256", "python_sha256", "base_libraries_sha256"])
    assert.equal(table.native_receipt[field], nativePin[field]);
  const binding = spotBinding(table.source_id);
  const result = await page.evaluate(({ binding, id }) =>
    window.lociResearch.spotiflowPoints(binding, id, 0, 1000), { binding, id: table.id });
  assert.deepEqual(result.table, table);
  assert.equal(result.total, detectorRows.length);
  assert.equal(result.offset, 0);
  assert.deepEqual(result.rows.map(({ raw_value: _sample, ...row }) => row), detectorRows);
  const raw = result.rows.map(row => row.raw_value);
  assert.ok(raw.every(Number.isSafeInteger));
  const rawSha256 = createHash("sha256").update(JSON.stringify(raw)).digest("hex");
  assert.equal(rawSha256, nativePin.nearest_raw_samples_sha256);
  return { rows: raw.length, csv_sha256: table.file_sha256, nearest_raw_samples_sha256: rawSha256 };
}

async function selectDetectionChannel(page, channel) {
  const input = page.getByRole("spinbutton", { name: "Detection C", exact: true });
  const value = String(channel + 1);
  if (await input.inputValue() !== value) await input.fill(value);
  await page.getByRole("region", { name: "Detected points", exact: true })
    .getByText(new RegExp(`series 1, T 1, C ${value}, Z 1$`)).waitFor();
}

async function inspectRows(page, sourceId, ids) {
  const b = spotBinding(sourceId);
  const tables = await listDetections(page, b);
  assert.equal(tables.tables.length, 1);
  const table = tables.tables[0];
  for (const [key, value] of Object.entries(b)) assert.equal(table[key], value);
  assert.equal(table.model, native ? "fluo_live 0.6.0 best" : "fluo_live");
  assert.equal(table.file_sha256, expectedCsv);
  assert.equal(table.point_count, 921);
  const view = page.locator(`.image-viewport[data-viewer-source="${sourceId}"][data-prepared="true"]`);
  await view.locator(`canvas[data-detected-table="${table.id}"][data-detected-count="921"]`).waitFor();
  for (const sample of oracle.sample.filter(s => ids.includes(s.point_id))) {
    const pageIndex = Math.floor((sample.point_id - 1) / 25);
    const pageInput = page.getByRole("spinbutton", { name: "Detected points page" });
    await pageInput.fill(String(pageIndex + 1)); await pageInput.press("Enter");
    const row = page.getByRole("button", { name: "Select point " + sample.point_id, exact: true });
    assert.deepEqual((await row.locator("xpath=ancestor::tr").getByRole("cell").allTextContents()).map(Number),
      [sample.point_id, sample.y, sample.x]);
    await row.click();
    const info = page.getByRole("region", { name: "Point " + sample.point_id + " measurements" });
    await info.getByText(`Raw source value ${sample.raw_pixel} at Y ${sample.pixel_y}, X ${sample.pixel_x}`, { exact: true }).waitFor();
    const intensityLabel = native ? "Interpolated intensity" : "Upstream intensity";
    await info.getByText(`Detector probability ${sample.probability}, ${intensityLabel} ${sample.detector_intensity}`, { exact: true }).waitFor();
    await info.getByRole("button", { name: "Locate point" }).click();
    await page.waitForFunction(({ sample, sourceId }) => {
      const element = document.querySelector(`[data-viewer-source="${sourceId}"]`);
      const camera = JSON.parse(element.dataset.camera);
      return camera.x === sample.x + .5 && camera.y === sample.y + .5 &&
        element.querySelector("canvas").dataset.detectedSelected === String(sample.point_id);
    }, { sample, sourceId });
    // Check the actually painted selection ring on the native canvas at the fractional centre.
    const bounds = await view.locator("canvas").evaluate(async canvas => {
      await new Promise(requestAnimationFrame); await new Promise(requestAnimationFrame);
      const box = canvas.getBoundingClientRect(), dpr = window.devicePixelRatio;
      const cx = box.width * dpr / 2, cy = box.height * dpr / 2;
      const radius = Math.ceil(10 * dpr), left = Math.floor(cx) - radius, top = Math.floor(cy) - radius;
      const w = 2 * radius + 1, rgba = canvas.getContext("2d").getImageData(left, top, w, w).data;
      const xs = [], ys = [];
      for (let at = 0; at < rgba.length; at += 4) {
        if (rgba[at] > 235 && rgba[at+1] > 185 && rgba[at+1] < 230 && rgba[at+2] < 130) {
          xs.push((left + (at/4) % w + .5 - cx)/dpr);
          ys.push((top + Math.floor(at/4/w) + .5 - cy)/dpr);
        }
      }
      return [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    });
    for (const [a, z] of [[bounds[0], bounds[1]], [bounds[2], bounds[3]]]) {
      assert.ok(a < -5 && z > 5 && Math.abs((a + z) / 2) <= .8, "The selected point ring is centered on the source coordinate");
    }
  }
  return table;
}

async function inspectCounts(page, table, result) {
  await page.getByRole("combobox", { name: "Reviewed mask" }).selectOption(result.id);
  await page.getByText(`Detection C ${pointChannel + 1}, Mask C ${labelChannel + 1}`, { exact: true }).waitFor();
  await page.getByText("Background: 631, Assigned: 290", { exact: true }).waitFor();
  const rows = await page.getByRole("table", { name: "Points per reviewed object" }).locator("tbody tr").allTextContents();
  assert.deepEqual(rows, ["17146", "75144", "5130"]);
  const binding = spotBinding(table.source_id);
  const counts = await page.evaluate(({ binding, table, result }) =>
    window.lociResearch.spotiflowCounts(binding, table.id, result.id, result.revision_hash, 0, 25), { binding, table, result });
  assert.deepEqual(counts.rows, [{ object_id: 17, spot_count: 146 }, { object_id: 75, spot_count: 144 }, { object_id: 513, spot_count: 0 }]);
  assert.equal(counts.point_channel, pointChannel); assert.equal(counts.label_channel, labelChannel);
  assert.equal(counts.result_id, result.id);
  assert.equal(counts.revision_hash, result.revision_hash);
  assert.equal(counts.review_revision, 1); assert.match(counts.review_sha256, /^[a-f0-9]{64}$/);
  return counts;
}

async function verifyMarkerMeasurements(page, result, sourceId) {
  assert.equal(result.source_id, sourceId);
  assert.equal(result.source_sha256, studyImageHash);
  assert.equal(result.selection.c, labelChannel);
  const record = await page.evaluate(id => window.lociResearch.execute("result", { result_id: id, offset: 0, limit: 25 }), result.id);
  assert.deepEqual(record.provenance.measurement_channels, [labelChannel]);
  const markerName = `${labelChannel + 1}: ${crossChannelIdentity.channel_names[labelChannel]}`;
  assert.deepEqual(record.provenance.external_labels.measurement_channel, {
    basis: "raw-source-channel-values", index: labelChannel, name: markerName,
  });
  assert.equal(record.total_rows, 3);
  const sums = record.measurements.map(row => [row.label, row.intensity[markerName].sum]);
  // Rectangular sums of the linear marker field follow from each region's area
  // and its mean X/Y coordinates, independently of the TIFF and native reader.
  assert.deepEqual(sums, [[17, 2365791840], [75, 4822187175], [513, 37296]]);
  return sums;
}

async function journey() {
  const bundle = await fs.realpath(requiredPath("LOCI_PACKAGED_APP"));
  const requested = requiredPath("LOCI_QA_OUTPUT_ROOT");
  const output = path.join(await fs.realpath(path.dirname(requested)), path.basename(requested));
  assert.ok(!inside(bundle, output) && (!inside(projectRoot, output) || inside(path.join(projectRoot, ".loci/evidence"), output)));
  const { executable: executablePath, resourcesDir: resources, worker } = resolvePackagedAppLayout(bundle);
  const build = JSON.parse(await fs.readFile(path.join(resources, "loci-build-identity.json"), "utf8"));
  assert.equal(build.sourceRevision, process.env.LOCI_QA_SOURCE_COMMIT); assert.equal(build.sourceDirty, false);
  await fs.mkdir(output, { mode: 0o700 });
  const saved = path.join(output, "Registered points.loci-study");
  const report = { status: "running", stage: "launch", build, fixtures: fixtureIdentity,
    mode: native ? "native" : "csv", cancel_first: cancelFirst,
    ...(native ? { detector_setup: installDetector ? "managed" : "local-files" } : {}),
    asarSha256: await sha256(path.join(resources, "app.asar")), workerSha256: await sha256(worker) };
  let app;
  async function start(name, picks, savePath) {
    const session = await launch(path.join(output, name), [], { executablePath });
    app = session.app; session.page.setDefaultTimeout(45_000); await installAtlasPickers(app, picks, savePath); return session.page;
  }
  try {
    const add = "Add microscopy or medical images", points = "Import Spotiflow detections", labels = "Import labels on this plane";
    const detectionPickers = installDetector ? [] : native ? [
      { title: "Choose Spotiflow CPU environment", property: "openDirectory", file: detectorRuntime },
      { title: "Choose Spotiflow model archive", file: detectorArchive },
    ] : [{ title: points, file: oracle.points }];
    const picks = [{ title: add, file: studyImage }, ...detectionPickers,
      { title: labels, file: oracle.labels }, { title: add, file: oracle.labels }];
    const page = await start("first-profile", picks, saved);
    report.stage = "Bind and import";
    await page.getByRole("button", { name: "Open images", exact: true }).click();
    const initial = await waitForSnapshot(page, s => s?.sources.length === 1, "imported fixture image");
    const source = initial.sources[0]; assert.equal(source.sha256, studyImageHash);
    if (crossChannel) {
      assert.equal(source.metadata.dimensions.c, 2);
      assert.deepEqual(source.metadata.channel_names, crossChannelIdentity.channel_names);
    }
    const sourceView = page.locator(`[data-viewer-source="${source.id}"][data-prepared="true"]`);
    await sourceView.waitFor();
    await openAtlasAction(page, "spotiflow-fluo-live", "Detect spots");
    if (crossChannel) await selectDetectionChannel(page, pointChannel);
    if (native) {
      const profile = await app.evaluate(({ app }) => app.getPath("userData"));
      assert.equal(await fs.realpath(profile), await fs.realpath(path.join(output, "first-profile")));
      await previewAndSaveDetections(page, spotBinding(source.id), sourceView, report, output, path.join(profile, "models"));
    } else {
      const csv = page.locator("details").filter({
        has: page.locator("summary", { hasText: /^Import Spotiflow CLI table$/u }),
      });
      if (!(await csv.evaluate(details => details.open))) await csv.locator(":scope > summary").click();
      const button = csv.getByRole("button", { name: "Import Spotiflow CSV…" });
      const model = csv.getByLabel("Spotiflow model");
      await model.fill("");
      assert.equal(await button.isDisabled(), true);
      await model.fill("fluo_live");
      await button.click();
    }
    await page.getByRole("heading", { name: "921 detected points" }).waitFor();
    report.stage = "Locate real detections";
    const table = await inspectRows(page, source.id, [1,2,500,501,921]);
    report.table = table;
    if (native) report.native_readback = await verifyAllNativeRows(page, table, report.preview);
    await page.screenshot({ path: path.join(output, "01-located-real-point.png") });
    report.stage = "Review authored test regions";
    if (crossChannel) {
      await selectDetectionChannel(page, labelChannel);
      await sourceView.waitFor();
      const markerBinding = spotBinding(source.id, labelChannel);
      assert.deepEqual(await listDetections(page, markerBinding), { tables: [] });
      assert.equal(await sourceView.locator("canvas[data-detected-table]").count(), 0);
      assert.equal(await page.getByRole("table", { name: "Detected point coordinates" }).count(), 0);
    }
    await selectWorkbenchTool(page, "Analyze");
    const disclosure = page.locator("details").filter({ has: page.locator("summary", { hasText: /^Import existing labels$/ }) });
    if (!(await disclosure.evaluate(e => e.open))) await disclosure.locator(":scope > summary").click();
    await page.getByRole("button", { name: "Import labels", exact: true }).click();
    await page.getByAltText("Checked label overlay on the selected source plane", { exact: true }).waitFor();
    await page.getByRole("button", { name: "Import on this plane", exact: true }).click();
    const published = await waitForSnapshot(page, s => s?.results.length === 1, "authored regions");
    const result = published.results[0]; assert.equal(result.label_import.file_sha256, pinned.labels);
    assert.equal(result.object_count, 3); assert.equal(result.review, null);
    if (crossChannel) report.marker_sums = await verifyMarkerMeasurements(page, result, source.id);
    await selectWorkbenchTool(page, "Info"); await selectResultSection(page, "Details");
    await page.getByRole("button", { name: "Mark reviewed", exact: true }).click();
    await waitForSnapshot(page, s => s.results[0]?.review?.disposition === "reviewed", "review of exact native revision");
    await selectWorkbenchTool(page, "Detected points");
    if (crossChannel) await selectDetectionChannel(page, pointChannel);
    report.counts = await inspectCounts(page, table, result);
    await page.screenshot({ path: path.join(output, "02-reviewed-region-counts.png") });
    report.stage = "Switch source";
    await fileMenuAction(page, "Add images…");
    const two = await waitForSnapshot(page, s => s?.sources.length === 2, "second native image");
    const other = two.sources.find(s => s.sha256 === pinned.labels); assert.ok(other);
    const show = page.getByRole("button", { name: "Show image list", exact: true }); if (await show.isVisible()) await show.click();
    await (await sourceRowByName(page, other.name)).click();
    await selectWorkbenchTool(page, "Detected points");
    const otherView = page.locator(`[data-viewer-source="${other.id}"][data-prepared="true"]`);
    await otherView.waitFor();
    assert.equal(await otherView.locator("canvas[data-detected-table]").count(), 0);
    assert.equal(await page.getByRole("table", { name: "Detected point coordinates" }).count(), 0);
    const beforeSave = await page.evaluate(() => window.lociResearch.sessionState());
    await fileMenuAction(page, "Save study");
    await waitForSavedStudyCopy(page, saved, beforeSave);
    assert.deepEqual((await dialogCalls(app)).map(d => d.title), [...picks.map(pick => pick.title), "Save research study as"]);
    await close(app); app = undefined;
    report.stage = "Cold reopen";
    const cold = await start("cold-profile", [{ title: "Open research study", property: "openDirectory", file: saved }]);
    await cold.getByRole("button", { name: "Open study", exact: true }).click();
    const loaded = await waitForSnapshot(cold, s => s?.sources.length === 2 && s.results.length === 1, "saved study");
    assert.equal(loaded.project.project_id, initial.project.project_id);
    assert.equal(loaded.results[0].revision_hash, result.revision_hash);
    const list = cold.getByRole("button", { name: "Show image list", exact: true }); if (await list.isVisible()) await list.click();
    await (await sourceRowByName(cold, source.name)).click();
    await selectWorkbenchTool(cold, "Detected points");
    if (crossChannel) {
      await selectDetectionChannel(cold, pointChannel);
      assert.deepEqual(await verifyMarkerMeasurements(cold, loaded.results[0], source.id), report.marker_sums);
    }
    await cold.getByRole("heading", { name: "921 detected points" }).waitFor();
    const coldTable = await inspectRows(cold, source.id, [1,921]);
    assert.deepEqual(coldTable, table);
    if (native) {
      assert.deepEqual(await cold.evaluate(() => window.lociResearch.spotiflowStatus()), unconfiguredDetector);
      const binding = spotBinding(source.id);
      const jobs = loaded.jobs.filter(job => job.operation === "spotiflow_preview");
      assert.equal(jobs.length, cancelFirst ? 2 : 1);
      verifyPreviewJob(loaded, report.preview.id, binding, "succeeded");
      if (cancelFirst) assert.deepEqual(verifyPreviewJob(loaded, report.cancellation.running_job_id, binding, "cancelled"), report.cancellation.job);
      report.cold_native_readback = await verifyAllNativeRows(cold, coldTable, report.preview);
      assert.deepEqual(report.cold_native_readback, report.native_readback);
    }
    assert.deepEqual(await inspectCounts(cold, coldTable, loaded.results[0]), report.counts);
    assert.deepEqual((await dialogCalls(app)).map(d => d.title), ["Open research study"]);
    report.status = "passed";
  } catch (e) { report.status = "failed"; report.error = String(e); throw e; }
  finally {
    await fs.writeFile(path.join(output, "report.json"), JSON.stringify(report, null, 2));
    if (app) await close(app);
  }
}
