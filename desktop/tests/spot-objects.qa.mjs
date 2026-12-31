/** Public SUT509 engineering check. All reviews here are simulated. */
import assert from "node:assert/strict";
import path from "node:path";
import fs from "node:fs/promises";
import { plainFile, requiredPath, sha256 } from "./research-model-workbench.qa.mjs";
import { closeSettings, openSettings, selectSettingsTheme } from "./settings-qa-helpers.mjs";
import { selectResultSection, selectWorkbenchTool, waitForSnapshot } from "./workbench-qa-helpers.mjs";

const pin = r => ({ result_id: r.id, revision_hash: r.revision_hash });
const countRegion = page => page.getByRole("region", { name: "Spots by object" });

async function readReference(oracle) {
  const root = requiredPath("LOCI_QA_SPOT_OBJECTS");
  const file = path.join(root, "expected.json");
  await plainFile(file, "Spot object reference");
  const expected = JSON.parse(await fs.readFile(file, "utf8"));
  assert.equal(expected.stack_image_sha256, oracle.image_sha256);
  assert.equal(expected.segm_npz_sha256, "b3ac0349c8031253f5573a966132c35eba6742b7a5f2af2119ba28bbaa964423");
  assert.equal(expected.manual_csv_sha256, "0275ec4c3ede24d8696320d4af9b91e4e8866958569a8026782b525b56d7c063");
  for (const name of ["footprints","volumes"]) {
    const mask = path.join(root, name + ".tif");
    await plainFile(mask, name);
    assert.equal(await sha256(mask), expected[name].sha256);
  }
  return { root, expected };
}

async function chooseObject({ page, button, oracle }, id, reference) {
  const panel = countRegion(page);
  const n = reference.counts[id];
  await button(`Object ${id}, ${n} spot${n === 1 ? "" : "s"}`, panel).click();
  const overlay = page.locator(`.image-viewport[data-prepared=true] canvas[data-counted-object="${id}"]`);
  await overlay.waitFor();
  if (!n) {
    assert.equal(await panel.getByRole("table").count(), 0);
    return;
  }
  const rows = panel.locator("tbody tr");
  const ids = reference.assignments.flatMap((value, i) => value === id ? [i + 1] : []);
  assert.equal(await rows.count(), ids.length);
  for (const [i, rank] of ids.entries()) {
    const [z,y,x] = oracle.points[rank-1].zyx;
    const row = rows.nth(i);
    assert.deepEqual(await row.locator("td").allTextContents(), [z+1,x,y,oracle.points[rank-1].raw].map(String));
    if (i) await rows.nth(i-1).getByRole("button").press("ArrowDown");
    await page.waitForFunction(({x,y,z,rank,id}) => {
      const el = document.querySelector(".image-viewport[data-prepared=true]");
      if (!el?.dataset.camera) return false;
      const cam = JSON.parse(el.dataset.camera);
      return cam.x === x+.5 && cam.y === y+.5 &&
        Number(document.querySelector('[aria-label="Detection Z"]').value) === z+1 &&
        Number(el.querySelector('canvas[data-counted-object="'+id+'"]')?.dataset.detectedSelected) === rank;
    }, {x,y,z,rank,id});
    if (id === 8 && reference.axes === "YX") {
      const trace = panel.getByLabel("Inspect raw intensity by Z");
      assert.equal(await trace.count(), 0);
      if (i < 2) {
        await panel.getByText("Intensity through Z", { exact: true }).click();
        await trace.waitFor();
        assert.equal(await trace.getAttribute("aria-valuetext"), `Z ${z+1}, intensity ${oracle.points[rank-1].raw}`);
      }
    }
  }
}

async function checkVisible(panel) {
  const clipped = await panel.evaluate(p => [...p.querySelectorAll("button, table, h2, th, td, input, label")]
    .filter(el => el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 2).map(el => el.textContent));
  assert.deepEqual(clipped, []);
  assert.equal(await panel.evaluate(p => p.scrollWidth > p.clientWidth + 2), false);
}

export async function countObjects(ctx) {
  const { app, page, button, panel, captured, output, report, oracle, result } = ctx;
  const { root, expected } = await readReference(oracle);
  const counts = countRegion(page);
  report.objects = {};
  await button("Back to spots").click();
  await panel().getByRole("heading", { name: "11 spots", exact: true }).waitFor();
  for (const [name, mode] of [["footprints","footprint"],["volumes","volume"]]) {
    const volume = mode === "volume", mask = path.join(root, name + ".tif");
    const reference = expected[name], index = volume ? 3 : 2;
    const axis = volume ? "volume" : "plane";
    const label = volume ? "3D" : "XY";
    report.stage = "Add " + label + " from the saved detection";
    await button("Count by object…", panel()).click();
    if (volume) await counts.getByText("Add different labels", { exact: true }).click();
    await button("Add " + label + " labels…", counts).click();
    const importer = page.getByRole("region", { name: "Import external labels" });
    await importer.getByLabel("Label import memory allowance").selectOption(String(2 * 1024 ** 3));
    await app.evaluate(({ dialog }, { mask, axis }) => {
      dialog.showOpenDialog = async (...args) => {
        if (args.at(-1)?.title !== "Import labels on this " + axis) throw new Error("Unexpected label input");
        return { canceled: false, filePaths: [mask] };
      };
    }, { mask, axis });
    await importer.getByText(volume ? "3D volume on Z 1–15, 700 × 700 px" : /^XY plane at Z \d+, 700 × 700 px$/).waitFor();
    await captured("labels-" + axis);
    await button("Import labels", importer).click();
    await importer.getByLabel("Producer name (optional)").or(importer.getByRole("alert")).first().waitFor();
    if (await importer.getByRole("alert").count()) throw new Error(await importer.getByRole("alert").first().innerText());
    await importer.getByLabel("Producer name (optional)").fill(volume ? "Threshold components QA" : "S-BIAD3750 Position 1");
    await button("Import on this " + axis, importer).click();
    const snapshot = await waitForSnapshot(page, s => s.results.length === index + 1, label + " import");
    const labels = snapshot.results.find(r => r.kind === "external-labels" && r.arrays.labels.shape.length === index);
    assert.equal(labels.object_count, Object.keys(reference.counts).length);
    report.stage = "Check and review " + label;
    await selectResultSection(page, "Details");
    if (!volume) {
      await button("Mark reviewed").click();
      await waitForSnapshot(page, s => s.results.find(r => r.id === labels.id)?.review?.disposition === "reviewed", "XY review");
    }
    await button("Return to counts").click();
    const field = counts.getByRole("combobox", { name: "Object labels", exact: true });
    await field.waitFor();
    assert.equal(await field.inputValue(), labels.id);
    assert.ok((await field.locator("option:checked").innerText()).includes(name + ".tif"));
    assert.equal(await counts.getByRole("table").count(), 0);
    const count = volume ? "Count in 3D" : "Count by footprint";
    await counts.getByText(volume ? /exact X, Y and Z/ : /Overlap cannot establish 3D containment/).waitFor();
    await button(count, counts).click();
    const outside = button(reference.outside_count + " outside", counts);
    await outside.waitFor();
    if (volume) {
      assert.equal(await button("Export counts…", counts).count(), 0);
      await button("Review labels", counts).click();
      await selectResultSection(page, "Details");
      await button("Mark reviewed").click();
      await waitForSnapshot(page, s => s.results.every(r => r.review?.disposition === "reviewed"), "ZYX review");
      await button("Return to counts").click();
      await outside.waitFor();
    }
    report.stage = "Trace assigned, outside and empty " + label + " counts";
    await checkVisible(counts);
    await captured(volume ? "16-volume" : "12-footprints");
    await chooseObject(ctx, volume ? 1 : 8, reference);
    await captured(volume ? "17-volumetric-peaks" : "13-projected-peaks");
    await checkVisible(counts);
    const outline = counts.getByRole("checkbox", { name: /outline/i });
    await outline.uncheck();
    await page.locator("canvas[data-counted-object]").waitFor({ state: "detached" });
    await button("All counts", counts).click();
    await outside.click();
    assert.equal(await counts.locator("tbody tr").count(), reference.outside_count);
    assert.equal(await page.locator("canvas[data-counted-object]").count(), 0);
    if (!volume) await captured("14-outside");
    await button("All counts", counts).click();
    await counts.getByLabel("Show objects").selectOption("empty");
    const zeros = Object.keys(reference.counts).filter(k => reference.counts[k] === 0);
    assert.equal(await counts.getByRole("option", { name: "No spots (" + zeros.length + ")" }).count(), 1);
    await chooseObject(ctx, Number(zeros[0]), reference);
    await captured(volume ? "18-empty-volume" : "15-empty-footprint");
    await button("All counts", counts).click();
    await counts.getByLabel("Find object ID").fill(zeros.at(-1));
    assert.equal(await counts.locator("tbody tr").count(), 1);
    assert.ok(await button("Object " + zeros.at(-1) + ", 0 spots", counts).isVisible());
    report.stage = "Export reviewed " + label + " counts";
    const dest = path.join(output, mode + ".zip");
    await app.evaluate(({ dialog }, destination) => {
      dialog.showSaveDialog = async (...args) => {
        if (args.at(-1)?.title !== "Export reviewed spot counts") throw new Error("Unexpected export destination");
        return { canceled: false, filePath: destination };
      };
    }, dest);
    await button("Export counts…", counts).click();
    await counts.getByText("Spot counts exported.", { exact: true }).waitFor();
    assert.equal(await page.getByText("Wait for the study to finish opening.", { exact: true }).count(), 0);
    report.objects[mode] = { sha256: await sha256(dest), spots: pin(result), labels: pin(labels),
      object_count: labels.object_count, zero: zeros.length, outside: reference.outside_count };
    assert.equal(await sha256(mask), reference.sha256);
    if (volume) {
      report.stage = "Revisit a changed grid after Display without counting automatically";
      const other = report.objects.footprint.labels.result_id;
      await field.selectOption(other);
      await selectWorkbenchTool(page, "Display");
      await selectWorkbenchTool(page, "Detected points");
      await button("Count by footprint", counts).waitFor();
      assert.equal(await field.inputValue(), other);
      assert.equal(await counts.getByRole("table").count(), 0);
      report.objects.restoredChoice = true;
    }
    await button("Back to spots", counts).click();
  }
}

export async function reopenCounts(ctx) {
  const { page, app, button, panel, report, oracle, captured } = ctx;
  const { expected } = await readReference(oracle);
  const settings = await openSettings(app,page);
  await settings.dialog.getByRole("tab", { name: "Appearance", exact: true }).click();
  await selectSettingsTheme(settings, "paper");
  await settings.dialog.getByRole("radio", { name: "Large", exact: true }).click();
  await closeSettings(settings, "Close settings");
  await page.waitForFunction(() => document.documentElement.dataset.theme === "paper" &&
    document.documentElement.dataset.textSize === "large");
  await panel().getByLabel("Saved detections").selectOption(report.result);
  await button("Count by object…", panel()).click();
  const counts = countRegion(page);
  for (const [mode, name, id] of [["footprint","footprints",8],["volume","volumes",4]]) {
    const target = report.objects[mode];
    await counts.getByRole("combobox", { name: "Object labels", exact: true }).selectOption(target.labels.result_id);
    await button(mode === "volume" ? "Count in 3D" : "Count by footprint", counts).click();
    await button(target.outside + " outside", counts).waitFor();
    await checkVisible(counts);
    await captured("19-" + mode + "-paper");
    await chooseObject(ctx,id,expected[name]);
    await checkVisible(counts);
    await captured("20-" + mode + "-paper");
    await button("All counts", counts).click();
  }
  report.objects.reopened = true;
}
