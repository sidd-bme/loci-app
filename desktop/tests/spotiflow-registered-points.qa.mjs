/** LOCI_QA_SPOTIFLOW_ORACLE names scripts/fixtures/spotiflow_return.py's oracle.json.
 * Use --fixture-preflight without an app. For the journey, set LOCI_PACKAGED_APP,
 * LOCI_QA_SOURCE_COMMIT and LOCI_QA_OUTPUT_ROOT (a new directory).
 * Pass --cross-channel with an oracle prepared using the same flag to review
 * labels on an authored marker while keeping the detections on the original plane.
 */
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { close, dialogCalls, fileIdentity, inside, launch, plainFile, projectRoot, requiredPath, sha256 } from "./research-model-workbench.qa.mjs";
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
const fixtureIdentity = crossChannel ? { ...pinned, cross_channel: crossChannelIdentity } : pinned;
if (process.argv.includes("--fixture-preflight")) console.log(JSON.stringify(fixtureIdentity));
else await journey();

function spotBinding(sourceId, channel = pointChannel) {
  return { source_id: sourceId, source_sha256: studyImageHash, series: 0, t: 0, c: channel, z: 0, width: 1024, height: 1024 };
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
  const tables = await page.evaluate(b => window.lociResearch.listSpotiflow(b), b);
  assert.equal(tables.tables.length, 1);
  const table = tables.tables[0];
  for (const [key, value] of Object.entries(b)) assert.equal(table[key], value);
  assert.equal(table.model, "fluo_live");
  assert.equal(table.file_sha256, pinned.points);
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
    await info.getByText(`Detector probability ${sample.probability} · Upstream intensity ${sample.detector_intensity}`, { exact: true }).waitFor();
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
  await page.getByText(`Detection C ${pointChannel + 1} · Mask C ${labelChannel + 1}`, { exact: true }).waitFor();
  await page.getByText("Background: 631 · Assigned: 290", { exact: true }).waitFor();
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
  const executablePath = path.join(bundle, "Contents/MacOS/Loci");
  const resources = path.join(bundle, "Contents/Resources");
  const build = JSON.parse(await fs.readFile(path.join(resources, "loci-build-identity.json"), "utf8"));
  assert.equal(build.sourceRevision, process.env.LOCI_QA_SOURCE_COMMIT); assert.equal(build.sourceDirty, false);
  await fs.mkdir(output, { mode: 0o700 });
  const saved = path.join(output, "Registered points.loci-study");
  const report = { status: "running", stage: "launch", build, fixtures: fixtureIdentity,
    asarSha256: await sha256(path.join(resources, "app.asar")), workerSha256: await sha256(path.join(resources, "loci-engine", "loci-engine")) };
  let app;
  async function start(name, picks, savePath) {
    const session = await launch(path.join(output, name), [], { executablePath });
    app = session.app; session.page.setDefaultTimeout(45_000); await installAtlasPickers(app, picks, savePath); return session.page;
  }
  try {
    const add = "Add microscopy or medical images", points = "Import Spotiflow detections", labels = "Import labels on this plane";
    const page = await start("first-profile", [{ title: add, file: studyImage }, { title: points, file: oracle.points },
      { title: labels, file: oracle.labels }, { title: add, file: oracle.labels }], saved);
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
    await openAtlasAction(page, "spotiflow-fluo-live", "Import spot detections");
    if (crossChannel) await selectDetectionChannel(page, pointChannel);
    const button = page.getByRole("button", { name: "Import Spotiflow CSV…" }); assert.equal(await button.isEnabled(), false);
    await page.getByLabel("Spotiflow model").fill("fluo_live");
    await page.getByRole("checkbox", { name: /confirm the CSV/ }).check(); await button.click();
    await page.getByRole("heading", { name: "921 detected points" }).waitFor();
    report.stage = "Locate real detections";
    const table = await inspectRows(page, source.id, [1,2,500,501,921]);
    report.table = table;
    await page.screenshot({ path: path.join(output, "01-located-real-point.png") });
    report.stage = "Review authored test regions";
    if (crossChannel) {
      await selectDetectionChannel(page, labelChannel);
      await sourceView.waitFor();
      const markerBinding = spotBinding(source.id, labelChannel);
      assert.deepEqual(await page.evaluate(b => window.lociResearch.listSpotiflow(b), markerBinding), { tables: [] });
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
    await selectWorkbenchTool(page, "Info"); await selectResultSection(page, "Review");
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
    await fileMenuAction(page, "Save study");
    await page.getByText("Saved locally", { exact: true }).waitFor();
    await plainFile(path.join(saved, "study.sqlite3"), "Saved registered points study");
    assert.deepEqual((await dialogCalls(app)).map(d => d.title), [add, points, labels, add, "Save research study as"]);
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
    assert.deepEqual(await inspectRows(cold, source.id, [1,921]), table);
    assert.deepEqual(await inspectCounts(cold, table, loaded.results[0]), report.counts);
    assert.deepEqual((await dialogCalls(app)).map(d => d.title), ["Open research study"]);
    report.status = "passed";
  } catch (e) { report.status = "failed"; report.error = String(e); throw e; }
  finally {
    await fs.writeFile(path.join(output, "report.json"), JSON.stringify(report, null, 2));
    if (app) await close(app);
  }
}
