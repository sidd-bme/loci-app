/** Guarded packaged Mac journey. See docs/design/NOTEBOOK_COLUMN.md for inputs. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createReadStream, promises as fs } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import "../../scripts/qa/secondary-display-loader.mjs";
import { fileMenuAction, selectWorkbenchTool, waitForSnapshot } from "./workbench-qa-helpers.mjs";

const { env } = process;
assert.equal(process.platform, "darwin");
assert.match(env.LOCI_QA_SECONDARY_DISPLAY ?? "", /sidecar|ipad/i);
assert.match(env.LOCI_QA_SOURCE_COMMIT ?? "", /^[0-9a-f]{40}$/);
for (const key of ["LOCI_PACKAGED_APP", "LOCI_STATISTICS_ORACLE", "LOCI_QA_OUTPUT_ROOT"])
  assert.ok(path.isAbsolute(env[key] ?? ""), `Set an absolute ${key}`);
const { _electron } = createRequire(import.meta.url)("playwright");
const contents = path.join(env.LOCI_PACKAGED_APP, "Contents");
const executablePath = path.join(contents, "MacOS/Loci");
const identity = JSON.parse(await fs.readFile(path.join(contents, "Resources/loci-build-identity.json"), "utf8"));
assert.equal(identity.sourceRevision, env.LOCI_QA_SOURCE_COMMIT);
assert.equal(identity.sourceDirty, false);
async function digest(file) {
  const hash = createHash("sha256");
  for await (const block of createReadStream(file)) hash.update(block);
  return hash.digest("hex");
}
const build = async () => ({
  revision: identity.sourceRevision, executable: await digest(executablePath),
  asar: await digest(path.join(contents, "Resources/app.asar")),
  worker: await digest(path.join(contents, "Resources/loci-engine/loci-engine")),
});
const oracle = JSON.parse(await fs.readFile(env.LOCI_STATISTICS_ORACLE, "utf8"));
assert.equal(oracle.generator_sha256, await digest(path.resolve(import.meta.dirname, "../../scripts/qa/statistics-fixtures.py")));
assert.equal(oracle.expected.length, 625);
const fixture = path.dirname(await fs.realpath(env.LOCI_STATISTICS_ORACLE));
assert.equal(oracle.study, path.join(fixture, "statistics.loci-study"));
async function checkSources() {
  for (const name of ["objects-625.ome.tif", "objects-3d.ome.tif"]) {
    const file = path.join(fixture, name);
    assert.equal(await digest(file), oracle.sources[file]);
  }
}
await checkSources();
await fs.mkdir(env.LOCI_QA_OUTPUT_ROOT, { recursive: true });
const root = await fs.mkdtemp(path.join(env.LOCI_QA_OUTPUT_ROOT, "notebook-column-"));
const study = path.join(root, "objects.loci-study");
await fs.cp(oracle.study, study, { recursive: true, force: false, errorOnExist: true });
const receipt = {
  status: "running", build: await build(), script_sha256: await digest(import.meta.filename),
  oracle_sha256: await digest(env.LOCI_STATISTICS_ORACLE), started_at: new Date().toISOString(), errors: [],
  scope: "Synthetic. Simulated study picker, CSV file selection and download targets. Real renderer, worker and image location.",
};
let app, page, panel, controls, result;
async function launch(profile) {
  app = await _electron.launch({ executablePath, args: ["--user-data-dir=" + path.join(root, profile)] });
  page = await app.firstWindow();
  page.on("pageerror", error => receipt.errors.push(error.message));
  await app.evaluate(({ dialog }, target) => {
    dialog.showOpenDialog = async (...args) => {
      if (args.at(-1).title !== "Open research study") throw new Error("Unexpected picker");
      return { canceled: false, filePaths: [target] };
    };
    dialog.showMessageBox = async () => ({ response: 0, checkboxChecked: false });
  }, study);
  await fileMenuAction(page, "Open study");
  const snapshot = await waitForSnapshot(page, state => state?.results.some(entry => entry.id === oracle.dense), "fixture result");
  result = snapshot.results.find(entry => entry.id === oracle.dense);
  assert.equal(result.source_id, oracle.source_id);
  assert.equal(result.source_sha256, oracle.sources[path.join(fixture, "objects-625.ome.tif")]);
  await page.locator(`.research-sources button[data-source-id="${result.source_id}"]`).click();
  await page.locator(`button[data-result-id="${result.id}"]`).click();
  await selectWorkbenchTool(page, "Population");
  panel = page.getByRole("region", { name: "Object population explorer" });
  controls = panel.locator(".notebook-column");
  await controls.getByText("Python or R column", { exact: true }).click();
  assert.equal(await panel.locator(".notebook-value").count(), 0);
}
async function download(name, target) {
  await app.evaluate(({ BrowserWindow }, destination) => {
    globalThis.notebookDownload = new Promise(resolve => {
      const timer = setTimeout(() => resolve("timeout"), 30000);
      BrowserWindow.getAllWindows()[0].webContents.session.once("will-download", (_event, item) => {
        item.setSavePath(destination);
        item.once("done", (_done, state) => { clearTimeout(timer); resolve(state); });
      });
    });
  }, target);
  await controls.getByRole("button", { name, exact: true }).click();
  assert.equal(await app.evaluate(() => globalThis.notebookDownload), "completed");
  return fs.readFile(target, "utf8");
}
const upload = async csv => controls.getByLabel("Notebook CSV").setInputFiles({
  name: "scores.csv", mimeType: "text/csv", buffer: Buffer.from(csv),
});
async function checkLinked() {
  await controls.getByText("624 values (157 zeros), 1 missing", { exact: true }).waitFor();
  const marks = controls.locator("svg circle");
  assert.equal(await marks.count(), 625);
  assert.equal(await marks.nth(1).getAttribute("fill"), "none");
  assert.notEqual(await marks.nth(0).getAttribute("fill"), await marks.nth(2).getAttribute("fill"));
  assert.deepEqual(await controls.locator(".notebook-scale span").allTextContents(), ["-2", "", "4"]);
  const values = await panel.locator("tr[data-label] .notebook-value").allTextContents();
  assert.deepEqual(values, oracle.expected.slice(0, 25).map(o => o.label === 2 ? "Missing" : String(o.voxels - 4)));
  assert.ok(await controls.evaluate(e => e.scrollWidth <= e.clientWidth + 1));
}
try {
  await launch("first");
  const template = await download("Download object template", path.join(root, "template.csv"));
  const [header, ...lines] = template.trimEnd().split(/\r?\n/);
  assert.equal(header, "source_id,source_sha256,result_id,revision_hash,label_sha256,label,pixel_count,score");
  assert.equal(lines.length, oracle.expected.length);
  const binding = { result_id: result.id, revision_hash: result.revision_hash };
  const mask = await page.evaluate(request => window.lociResearch.execute("correction_info", request), binding);
  const rows = lines.map((line, index) => {
    const { label, voxels } = oracle.expected[index];
    assert.deepEqual(line.split(","), [result.source_id, result.source_sha256, result.id, result.revision_hash,
      mask.label_sha256, String(label), String(voxels), ""]);
    return line + (label === 2 ? "" : String(voxels - 4));
  }).reverse();
  const csv = [header, ...rows].join("\n");
  for (const [index, replacement, expected] of [[0, "0".repeat(32), "another image"], [3, "0".repeat(64), "revision differs"],
    [4, "0".repeat(64), "masks differ"], [5, rows[0].split(",")[5], "appears twice"]]) {
    const modified = rows[1].split(",").with(index, replacement).join(",");
    await upload([header, ...rows.with(1, modified)].join("\n"));
    await controls.getByRole("alert").filter({ hasText: expected }).waitFor();
    assert.equal(await panel.locator(".notebook-value").count(), 0);
  }
  await upload(csv);
  await checkLinked();
  await controls.getByRole("button", { name: "Locate object #611, score 4", exact: true }).click();
  await panel.getByRole("heading", { name: "Object #611", exact: true }).waitFor();
  assert.equal(await panel.locator(".population-selected .notebook-value").textContent(), "4");
  const marker = page.locator('svg[aria-label="Selected object location"] circle');
  await marker.waitFor();
  // Fixture label 611 occupies x 208..211 and y 488..489. The closest
  // owned pixel uses the lower index for both centroid ties.
  const u = Number(await marker.getAttribute("cx")), v = Number(await marker.getAttribute("cy"));
  assert.deepEqual([u, v], [209, 488]);
  const picked = await page.evaluate(request => window.lociResearch.execute("result_label_at", request),
    { ...binding, axis: "z", index: 0, u, v });
  assert.equal(picked.label, 611);
  receipt.located = { ...binding, label: picked.label, u, v };
  await controls.locator("svg").scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(root, "map-and-location.png") });
  const linked = path.join(root, "linked.csv");
  assert.equal(await download("Download linked CSV", linked), csv);
  receipt.linked_sha256 = await digest(linked);
  await app.close();
  app = null;
  await launch("reopen");
  await controls.getByLabel("Notebook CSV").setInputFiles(linked);
  await checkLinked();
  await controls.getByText("CSV identity", { exact: true }).click();
  await controls.getByText("SHA-256 " + receipt.linked_sha256, { exact: true }).waitFor();
  await controls.getByRole("button", { name: "Unlink", exact: true }).click();
  assert.equal(await panel.locator(".notebook-value").count(), 0);
  assert.deepEqual(receipt.errors, []);
  await checkSources();
  assert.deepEqual(await build(), receipt.build);
  receipt.status = "passed";
} catch (error) {
  receipt.status = "failed";
  receipt.failure = error.stack;
  await page?.screenshot({ path: path.join(root, "failure.png") }).catch(() => {});
  throw error;
} finally {
  receipt.finished_at = new Date().toISOString();
  await fs.writeFile(path.join(root, "receipt.json"), JSON.stringify(receipt, null, 2));
  console.log(root);
  await app?.close();
}
