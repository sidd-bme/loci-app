import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import path from "node:path";
import { installAtlasPickers, openAtlasAction } from "./model-atlas-qa-helpers.mjs";
import { fileMenuAction, selectWorkbenchTool, setSelectionField, sourceRowByName, waitForSnapshot } from "./workbench-qa-helpers.mjs";

const fixture = path.resolve(import.meta.dirname, "../src/renderer/model-zoo/examples/instanseg-fluorescence");
const sourceHash = "b8f6449b0ead621eac704493ad4bb1f3e7406df5726cde1868867ba228a0d610";
// The independent oracle writes the two registered TIFF planes as NPY and hashes
// each [label, pixel count, raw sum, minimum, maximum] row in increasing ID order.
const compartments = [
  { name: "nuclei", channel: 0, ids: Array.from({ length: 25 }, (_, index) => index + 1),
    foreground: 6074, signalSum: 188988,
    labelsArtifact: "e5a00f199b0a8c14b1f50c687f5af8eb8cafc9c457da563f041e6040f9ff9cca",
    imageArtifact: "744140aecd90b6518212b4003780ad97ba948dc4d16f135c2a5a9b72cd9196bf",
    rowsHash: "10384a2159b6f6c0a26ffc7cd86b746b0991831d3bd9a52f57daa0109be28020",
    canonicalHash: "0a9cbfac6cffd95cbd7773c393f6c3175b12b73853796bcc45cfdd19b24a4e8b" },
  { name: "cells", channel: 1, ids: [...Array.from({ length: 26 }, (_, index) => index + 1), 29, 36, 38, 55],
    foreground: 17419, signalSum: 408329,
    labelsArtifact: "c74a241fe4a0d404f63042b56377ac2ea2d244b2b792a28d5ae4706c51b52f56",
    imageArtifact: "83859e25727cf56e2b3d9f87aee523858ba73920068f9c267356196179a34cb8",
    rowsHash: "49ccbd3d7c37278bfa571a046553b28eabd036341ed87af4d7657684c86efd12",
    canonicalHash: "ac24914fabd2ae3f42e3377d4cba3ede8df1eb5b4925dd443ff0d564959c670b" },
];

export async function checkInstanSegReturn(app, page, runRoot) {
  const before = await page.evaluate(() => window.lociResearch.getSnapshot());
  const sourceName = "source-crop.tif";
  const add = "Add microscopy or medical images";
  const pickLabels = "Import labels on this plane";
  await installAtlasPickers(app, [
    { title: add, file: path.join(fixture, sourceName) },
    ...compartments.map(({ name }) => ({ title: pickLabels, file: path.join(fixture, name + "-labels.tif") })),
  ]);
  await fileMenuAction(page, "Add images…");
  const row = await sourceRowByName(page, sourceName);
  if (await row.getAttribute("aria-current") !== "true") await row.click();
  const sourceId = await row.getAttribute("data-source-id");
  const viewer = page.locator(`[data-viewer-source="${sourceId}"][data-prepared="true"]`);
  await viewer.waitFor();
  const results = [];
  for (const reference of compartments) {
    await selectWorkbenchTool(page, "Display");
    await setSelectionField(page, "C", reference.channel);
    await viewer.waitFor();
    await openAtlasAction(page, "instanseg-fluorescence", "Import compartment labels");
    await page.getByRole("button", { name: "Import labels", exact: true }).click();
    await page.getByAltText("Checked label overlay on the selected source plane", { exact: true }).waitFor();
    const panel = page.getByLabel("Import external labels", { exact: true });
    await panel.getByText(reference.name + "-labels.tif", { exact: true }).waitFor();
    await panel.getByText("uint16 · 256 × 256 YX", { exact: true }).waitFor();
    await panel.getByLabel("Producer name (optional)").fill("InstanSeg");
    await panel.getByLabel("Producer version (optional)").fill("0.1.1");
    const details = panel.locator("details").filter({ hasText: "External model details (optional, user-declared)" });
    if (!(await details.evaluate(element => element.open))) await details.locator(":scope > summary").click();
    await panel.getByLabel("Mode (optional)", { exact: true }).fill(reference.name);
    await panel.getByLabel("Checkpoint digest (optional)", { exact: true }).fill(
      "636833d26b5afcc03bde1357b3e669cf015e91dd1edda863aa51c19eee986562",
    );
    const resultCount = before.results.length + results.length;
    assert.equal((await page.evaluate(() => window.lociResearch.getSnapshot())).results.length, resultCount);
    await page.screenshot({ path: path.join(runRoot, "instanseg-" + reference.name + "-preview.png") });
    await panel.getByRole("button", { name: "Import on this plane", exact: true }).click();
    const snapshot = await waitForSnapshot(page, state => state.results.length === resultCount + 1,
      "published InstanSeg " + reference.name);
    const result = snapshot.results.find(item => item.source_id === sourceId && !results.some(prior => prior.id === item.id));
    assert.ok(result);
    results.push(await inspectCompartment(page, sourceId, result, reference));
  }
  const calls = await app.evaluate(() => globalThis.__lociModelQaDialogCalls);
  assert.deepEqual(calls.map(call => call.title), [add, pickLabels, pickLabels]);
  return { project_id: before.project.project_id, results, dialog_calls: calls };
}

async function inspectCompartment(page, sourceId, result, reference) {
  assert.equal(result.kind, "external-labels");
  assert.equal(result.source_id, sourceId);
  assert.equal(result.source_sha256, sourceHash);
  assert.equal(result.object_count, reference.ids.length);
  const record = await page.evaluate(id => window.lociResearch.execute("result", { result_id: id, limit: 100 }), result.id);
  const origin = record.provenance.external_labels;
  assert.equal(record.result.revision_hash, result.revision_hash);
  assert.equal(record.result.arrays.labels.sha256, reference.labelsArtifact);
  assert.equal(record.result.arrays.image.sha256, reference.imageArtifact);
  assert.equal(origin.labels_sha256, reference.canonicalHash);
  assert.equal(origin.producer.mode, reference.name);
  assert.equal(origin.producer.checkpoint_digest, "sha256:636833d26b5afcc03bde1357b3e669cf015e91dd1edda863aa51c19eee986562");
  assert.equal(origin.alignment, "same-native-yx-grid");
  assert.equal(origin.upstream_validation, "unknown");
  assert.equal(origin.source_sha256, sourceHash);
  assert.equal(origin.measurement_channel.index, reference.channel);
  assert.equal(origin.measurement_channel.basis, "raw-source-channel-values");
  assert.deepEqual(record.provenance.measurement_channels, [reference.channel]);
  const selection = origin.source_selection;
  assert.deepEqual([selection.t, selection.c, selection.z, selection.level], [0, reference.channel, 0, 0]);
  assert.deepEqual([selection.x, selection.y, selection.width, selection.height], [0, 0, 256, 256]);
  assert.deepEqual(record.measurements.map(item => item.label), reference.ids);
  const rows = record.measurements.map(item => {
    assert.equal(item.measure_unit, "pixel^2");
    assert.equal(item.measure, item.voxel_count);
    assert.deepEqual(Object.keys(item.intensity), [origin.measurement_channel.name]);
    const values = item.intensity[origin.measurement_channel.name];
    assert.equal(values.mean, values.sum / item.voxel_count);
    return [item.label, item.voxel_count, values.sum, values.min, values.max];
  });
  const rowsHash = createHash("sha256").update(JSON.stringify(rows)).digest("hex");
  assert.equal(rowsHash, reference.rowsHash);
  const pixels = rows.reduce((sum, row) => sum + row[1], 0);
  const signal = rows.reduce((sum, row) => sum + row[2], 0);
  assert.equal(pixels, reference.foreground);
  assert.equal(signal, reference.signalSum);

  // Force the worker to open and verify both NPY artifacts. Reading the stored
  // result summary alone would only compare its declared artifact fingerprints.
  const loaded = await page.evaluate(async result_id => {
    const view = await window.lociResearch.execute("result_view", { result_id, axis: "z", index: 0, labels: true });
    return { revision: view.revision_hash, shape: view.shape, hasLabels: view.label_image?.startsWith("data:image/png;base64,") };
  }, result.id);
  assert.deepEqual(loaded, { revision: result.revision_hash, shape: [256, 256], hasLabels: true });
  return { id: result.id, revision_hash: result.revision_hash, compartment: reference.name, source_id: sourceId,
    source_sha256: sourceHash, selected_channel: reference.channel, object_ids: reference.ids, foreground_pixels: pixels,
    raw_channel_sum: signal, measurement_rows_sha256: rowsHash, labels_sha256: origin.labels_sha256,
    labels_artifact_sha256: reference.labelsArtifact, image_artifact_sha256: reference.imageArtifact };
}

export async function verifySavedInstanSegReturns(page, firstRun) {
  assert.equal(firstRun.results.length, compartments.length);
  const reopened = await waitForSnapshot(page, state =>
    state?.project?.project_id === firstRun.project_id &&
    firstRun.results.every(saved => state.results.some(result => result.id === saved.id)),
  "both saved InstanSeg revisions in the reopened study");
  const source = reopened.sources.find(item => item.id === firstRun.results[0].source_id);
  assert.equal(source?.sha256, sourceHash);
  assert.equal(source.source_kind, "native");
  assert.equal(source.name, "source-crop.tif");
  const results = [];
  for (const [index, reference] of compartments.entries()) {
    const saved = firstRun.results[index];
    const result = reopened.results.find(item => item.id === saved.id);
    assert.equal(result.revision_hash, saved.revision_hash);
    const verified = await inspectCompartment(page, source.id, result, reference);
    assert.deepEqual(verified, saved);
    results.push(verified);
  }
  return { project_id: firstRun.project_id, results };
}
