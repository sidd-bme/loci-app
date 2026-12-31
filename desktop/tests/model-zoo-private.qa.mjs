/** Isolated, offline packaged check of the private library → adaptive Model panel.
 * The only picker inputs are the generated nonidentity ONNX package and a synthetic image.
 */
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { resolvePackagedAppLayout } from "../../scripts/packaged-qa-platform.mjs";
import {
  close, dialogCalls, inside, launch, previewAndAdopt, projectRoot, requiredPath, sha256, syntheticBuilder,
} from "./research-model-workbench.qa.mjs";
import { installAtlasPickers } from "./model-atlas-qa-helpers.mjs";
import { fileMenuAction, selectWorkbenchTool, waitForSnapshot } from "./workbench-qa-helpers.mjs";

const direct = process.argv[2] === "--direct";
assert.deepEqual(process.argv.slice(2), direct ? ["--direct"] : []);
const run = promisify(execFile);
const requested = requiredPath("LOCI_QA_OUTPUT_ROOT");
const output = path.join(await fs.realpath(path.dirname(requested)), path.basename(requested));
const bundle = await fs.realpath(requiredPath("LOCI_PACKAGED_APP"));
assert.ok(!inside(bundle, output) &&
  (!inside(projectRoot, output) || inside(path.join(projectRoot, ".loci/evidence"), output)));
const { executable: executablePath, resourcesDir, worker, asar } = resolvePackagedAppLayout(bundle);
const build = JSON.parse(await fs.readFile(path.join(resourcesDir, "loci-build-identity.json"), "utf8"));
assert.equal(build.sourceRevision, process.env.LOCI_QA_SOURCE_COMMIT);
assert.equal(build.sourceDirty, false);
await fs.mkdir(output, { mode: 0o700 });
const source = path.join(output, "squares.tif");
const model = path.join(output, "model");
const profile = path.join(output, "fresh");
const report = { build, route: direct ? "direct" : "library", worker: await sha256(worker), asar: await sha256(asar), status: "failed" };

// Tiles cross the two foreground rectangles. The independent calculation uses
// the full image and reference coefficients rather than Loci’s tiling code.
const generate = syntheticBuilder + String.raw`
import tifffile
from scipy.ndimage import correlate, label
image = np.zeros((112, 146), dtype=np.uint8)
image[16:47, 17:83] = 195
image[54:103, 100:137] = 213
tifffile.imwrite(sys.argv[2], image, photometric="minisblack")
activation = correlate(image.astype("float64"), kernel[0,0], mode="mirror") + bias[0]
assert (np.abs(activation) > 0.0001).all()
instances, count = label(activation > 0)
assert count == 2
print(json.dumps(sorted([[int((instances == i).sum()), int(image[instances == i].sum())] for i in range(1, count+1)])))
`;
const { stdout } = await run(requiredPath("LOCI_QA_PYTHON"), ["-I", "-c", generate, model, source]);
const expected = JSON.parse(stdout);
const files = [source, ...["model.onnx", "reference-input.npy", "reference-output.npy", "loci-model.json"].map(f => path.join(model, f))];
report.inputs = await Promise.all(files.map(f => sha256(f)));
const { app, page } = await launch(profile, [], { executablePath });
try {
  assert.equal(await fs.realpath(await app.evaluate(({ app }) => app.getPath("userData"))), profile);
  page.setDefaultTimeout(60_000);
  const add = "Add microscopy or medical images";
  const pick = "Import a local model package";
  await installAtlasPickers(app, [{ title: add, file: source }, { title: pick, property: "openDirectory", file: model }]);
  await page.getByRole("button", { name: "Open images", exact: true }).click();
  const snap = await waitForSnapshot(page, s => s?.sources.length === 1, "raw synthetic input");
  assert.equal(snap.sources[0].sha256, report.inputs[0]);
  const zoo = page.getByRole("dialog", { name: "Model Zoo", exact: true });
  const button = name => zoo.getByRole("button", { name, exact: true });
  async function openLibrary() {
    await fileMenuAction(page, "Model Zoo…");
    await button("On this computer").click();
  }
  report.stage = "Import and run the package reference case";
  let digest;
  if (direct) {
    await selectWorkbenchTool(page, "Model");
    await page.getByRole("button", { name: "Import model package…", exact: true }).click();
    // A successful direct import must select its own package without a second picker.
    await page.getByLabel("Model input 1 source channel").waitFor();
  } else {
    await openLibrary();
    await button("Import model…").click();
    await button("Choose folder and import…").click();
    await zoo.getByText("Compatible on this CPU", { exact: true }).waitFor();
    const [local] = await page.evaluate(() => window.lociSetup.models());
    assert.equal(local.model_sha256, report.inputs[1]);
    digest = local.package_sha256;
    await page.screenshot({ path: path.join(output, "library.png") });
  }
  for (let attempt = 0; attempt < (direct ? 1 : 2); attempt++) {
    if (!direct) {
      report.stage = attempt ? "Reuse the exact study copy" : "Bind the package to a study";
      if (attempt) await openLibrary();
      await button("Use in study").click();
      await zoo.waitFor({ state: "hidden" });
    }
    const { models } = await page.evaluate(() => window.lociResearch.execute("model_list", {}));
    assert.equal(models.length, 1);
    assert.equal(models[0].package.model.sha256, report.inputs[1]);
    if (direct) digest = models[0].package.package_sha256;
    assert.match(digest, /^[a-f0-9]{64}$/);
    assert.equal(models[0].package.package_sha256, digest);
    assert.equal(models[0].reference_qualification.comparison.mismatched_elements, 0);
    assert.equal(await page.getByLabel("Model package", { exact: true }).inputValue(), models[0].model_id);
    assert.equal(await page.getByLabel("Model input 1 source channel").inputValue(), "0");
    assert.equal(await page.getByLabel("Model scale mode").inputValue(), "source");
    const probability = page.getByLabel("Probability channel", { exact: true });
    assert.equal(await probability.inputValue(), "0");
    assert.match(await probability.innerText(), /synthetic-probability/);
    const technical = page.locator(".research-model-records details.research-technical-record");
    const summary = technical.locator(":scope > summary");
    if (!(await technical.evaluate(node => node.open))) await summary.click();
    await technical.getByText("raw, 1 × 1 × 64 × 64 BCYX", { exact: true }).waitFor();
    await summary.click();
  }
  await page.screenshot({ path: path.join(output, "bindings.png") });
  report.stage = "Run inference and adopt only the displayed preview";
  const { record } = await previewAndAdopt(page, new Set(), "custom", output);
  assert.equal(record.provenance.model.id, "unseen-synthetic-conv3x3-model");
  assert.equal(record.provenance.runtime.backend, "onnxruntime");
  assert.deepEqual(record.result.arrays.probabilities.shape, [1, 112, 146]);
  const rows = record.measurements.map(m => [m.voxel_count, Object.values(m.intensity)[0].sum]).sort((a, b) => a[0] - b[0]);
  assert.deepEqual(rows, expected);
  assert.deepEqual(await Promise.all(files.map(f => sha256(f))), report.inputs);
  assert.deepEqual((await dialogCalls(app)).map(c => c.title), [add, pick]);
  Object.assign(report, { status: "passed", rows, package: digest, revision: record.result.revision_hash });
} catch (error) {
  report.error = String(error);
  await page.screenshot({ path: path.join(output, "failure.png") }).catch(() => {});
  throw error;
} finally {
  await close(app);
  await fs.writeFile(path.join(output, "report.json"), JSON.stringify(report, null, 2) + "\n");
}
