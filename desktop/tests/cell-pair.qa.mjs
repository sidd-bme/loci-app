/** Run from the repository root with the inputs in docs/EXPERIMENT_INTENSITY.md. */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { promisify } from "node:util";
import { fileMenuAction, selectWorkbenchTool, waitForSnapshot } from "./workbench-qa-helpers.mjs";

const { env } = process;
const exec = promisify(execFile);
const root = path.resolve(import.meta.dirname, "../..");
for (const key of ["LOCI_PACKAGED_APP", "LOCI_QA_PYTHON", "LOCI_QA_BBBC034_FIELDS", "LOCI_QA_OUTPUT_ROOT"]) {
  assert.ok(path.isAbsolute(env[key] ?? ""), `Set ${key} to an absolute path`);
}
if (env.LOCI_QA_SECONDARY_DISPLAY && !env.NODE_OPTIONS) {
  throw new Error("Configure the secondary-display launch helper before starting the packaged journey.");
}
const contents = path.join(env.LOCI_PACKAGED_APP, "Contents");
const identity = JSON.parse(await fs.readFile(path.join(contents, "Resources/loci-build-identity.json"), "utf8"));
assert.match(env.LOCI_QA_SOURCE_COMMIT ?? "", /^[0-9a-f]{40}$/);
assert.equal(identity.sourceRevision, env.LOCI_QA_SOURCE_COMMIT);
assert.equal(identity.sourceDirty, false);
assert.equal(identity.sourceTree, (await exec("git", ["rev-parse", identity.sourceRevision + "^{tree}"], { cwd: root })).stdout.trim());
const output = await fs.mkdtemp(path.join(env.LOCI_QA_OUTPUT_ROOT, "cell-pair-"));
const fixture = path.join(output, "fixture");
const childEnv = { ...env };
delete childEnv.PYTHONPATH;
delete childEnv.ELECTRON_RUN_AS_NODE;
await exec(env.LOCI_QA_PYTHON, [path.join(root, "scripts/qa/cell_pair_oracle.py"), env.LOCI_QA_BBBC034_FIELDS,
  fixture, "--cli", path.join(contents, "Resources/bin/loci"), ...["--polygon", "--pca"].filter(flag => process.argv.includes(flag))], { env: childEnv, timeout: 300000 });
const oracle = JSON.parse(await fs.readFile(path.join(fixture, "oracle.json"), "utf8"));
const { _electron } = createRequire(import.meta.url)("playwright");
let app;
async function openStudy(profile) {
  app = await _electron.launch({ executablePath: path.join(contents, "MacOS/Loci"),
    args: ["--user-data-dir=" + path.join(output, profile)], env: childEnv });
  await app.evaluate(({ dialog, BrowserWindow, screen }, { study, displayName }) => {
    if (displayName) {
      const display = screen.getDisplayMatching(BrowserWindow.getAllWindows()[0].getBounds());
      const guarded = globalThis.lociQASidecarState?.();
      const named = display.label === displayName || String(display.id) === displayName;
      const checkedByLauncher = guarded?.length && guarded.every(win => win.display === display.id);
      if (display.id === screen.getPrimaryDisplay().id || (!named && !checkedByLauncher)) {
        throw new Error("The paired measurement journey is outside the requested secondary display.");
      }
    }
    dialog.showOpenDialog = async (...args) => {
      if (args.at(-1).title !== "Open research study") throw new Error("Unexpected file picker.");
      return { canceled: false, filePaths: [study] };
    };
  }, { study: oracle.study, displayName: env.LOCI_QA_SECONDARY_DISPLAY });
  const page = await app.firstWindow();
  await fileMenuAction(page, "Open study");
  await waitForSnapshot(page, snapshot => oracle.fields.every(f => snapshot?.sources.some(
    s => s.id === f.source_id && s.sha256 === f.source_sha256)), "both verified source fields");
  await selectWorkbenchTool(page, "Study", "Cells");
  await page.getByRole("combobox", { name: "Saved cell table", exact: true }).selectOption(oracle.x);
  await page.locator(`[data-cells-table-id="${oracle.x}"]`).waitFor({ state: "visible" });
  return page;
}
async function openPca(page) {
  const table = page.locator(`[data-cells-table-id="${oracle.x}"]`);
  const panel = table.getByRole("region", { name: "Exploratory PCA", exact: true });
  const details = panel.locator(":scope > details");
  if (!(await details.evaluate(el => el.open))) await details.locator(":scope > summary").click();
  await panel.getByRole("combobox", { name: "Saved PCA", exact: true }).waitFor({ state: "visible" });
  return panel;
}
try {
  const page = await openStudy("profile");
  const section = page.getByRole("region", { name: "Paired cell features" });
  await section.getByLabel("Y feature table").selectOption(oracle.y);
  const points = section.locator("circle[data-source-id]");
  await points.first().waitFor();
  assert.equal(await points.count(), oracle.paired_objects);
  const traces = [];
  for (const [i, field] of oracle.fields.entries()) {
    const row = field.rows.find(r => r.label === 1);
    if (i === 0) {
      await points.and(page.locator(`[data-source-id="${field.source_id}"][data-label="1"]`)).press("Enter");
    } else {
      await section.getByText("Inspect numeric rows", { exact: true }).click();
      const numeric = section.locator(`tr[data-source-id="${field.source_id}"]`)
        .filter({ has: page.getByRole("button", { name: "Locate #1", exact: true }) });
      const values = await numeric.getByRole("cell").allTextContents();
      assert.equal(Number(values[2]), row.x);
      assert.equal(Number(values[3]), row.y);
      await numeric.getByRole("button").click();
    }
    const mark = page.locator(`[data-located-source-id="${field.source_id}"][data-located-result-id="${field.result_id}"][data-located-label="1"]`);
    await mark.waitFor({ state: "visible" });
    const trace = await mark.evaluate(el => ({ ...el.dataset }));
    assert.equal(trace.locatedRevisionHash, field.revision_hash);
    assert.equal(trace.locatedPointIndex, row.point_index.join(","));
    assert.equal(trace.locatedChannel, "0");
    traces.push(trace);
  }
  if (oracle.polygon) {
    const gate = section.getByRole("region", {name:"Polygon gate"});
    await gate.getByLabel("Raw X, Y vertices").fill(oracle.polygon.vertices.map(v => v.join(", ")).join("\n"));
    await gate.getByRole("button",{name:"Preview polygon"}).click();
    await gate.getByText(/50 members of 54 finite pairs/).waitFor();
    await gate.getByLabel("Polygon name").fill("Sidecar triangle");
    await gate.getByRole("button",{name:"Save polygon"}).click();
    await gate.getByRole("button",{name:"Export polygon members"}).waitFor();
    await gate.getByLabel("Saved polygon").selectOption(oracle.polygon.population_id);
    // A saved page is identified by its exact digest; waiting for it also prevents
    // reading stale rows while the second local worker query is pending.
    const members = gate.getByRole("table",{name:"Polygon members"});
    await members.and(page.locator(`[data-population-id="${oracle.polygon.population_id}"]`)).waitFor();
    const ids = [];
    for (let offset=0; offset<50; offset+=25) {
      if (offset) await gate.getByRole("button",{name:"Next members"}).click();
      const rows = members.and(page.locator(`[data-offset="${offset}"]`)).locator("tbody tr");
      await rows.first().waitFor();
      for (const r of await rows.all()) ids.push([await r.getAttribute("data-source-id"),Number(await r.getAttribute("data-label"))]);
    }
    const expected = oracle.fields.flatMap(f => oracle.polygon.members_by_field[f.sample].map(label => [f.source_id,label]));
    assert.deepEqual(ids.toSorted(),expected.toSorted());
    const row = members.locator("tbody tr").last();
    const field = oracle.fields.find(f => f.source_id === ids.at(-1)[0]);
    const label = ids.at(-1)[1];
    await row.getByRole("button").click();
    const mark = page.locator(`[data-located-source-id="${field.source_id}"][data-located-result-id="${field.result_id}"][data-located-revision-hash="${field.revision_hash}"][data-located-label="${label}"]`);
    await mark.waitFor({state:"visible"});
    assert.equal(await mark.getAttribute("data-located-point-index"),field.rows.find(r => r.label===label).point_index.join(","));
    traces.push(await mark.evaluate(el => ({...el.dataset})));
  }
  if (oracle.pca) {
    const ref = oracle.pca["sample-sd"];
    const pca = await openPca(page);
    for (const input of ref.inputs.slice(1)) {
      await pca.getByLabel("Add PCA feature").selectOption(input.table_id);
    }
    await pca.getByLabel("PCA preprocessing").selectOption("sample-sd");
    await pca.getByLabel("PCA name").fill("Sidecar cell PCA");
    await pca.getByRole("button", { name: "Fit and save PCA" }).click();
    await pca.getByRole("heading", { name: "Sidecar cell PCA" }).waitFor();
    const savedId = await pca.getByRole("region", { name: "Saved PCA scores" }).getAttribute("data-analysis-id");
    assert.match(savedId, /^[0-9a-f]{32}$/);
    const referenceId = ref.sha256.slice(0, 32);
    assert.notEqual(savedId, referenceId);
    await pca.getByRole("combobox", { name: "Saved PCA", exact: true }).selectOption(referenceId);
    await pca.locator(`[data-analysis-id="${referenceId}"]`).getByRole("heading", { name: "BBBC034 sample-sd", exact: true }).waitFor();

    await app.close();
    app = undefined;
    const reopenedPage = await openStudy("reopened");
    const reopened = await openPca(reopenedPage);
    await reopened.getByRole("combobox", { name: "Saved PCA", exact: true }).selectOption(savedId);
    const result = reopened.locator(`[data-analysis-id="${savedId}"]`);
    await result.getByRole("heading", { name: "Sidecar cell PCA", exact: true }).waitFor();
    await result.getByText(`${ref.complete} of ${ref.complete} objects scored`, { exact: false }).waitFor();
    const chart = result.getByRole("group", { name: "PCA score plot" });
    assert.equal(await chart.locator("circle").count(), ref.complete);
    const traceScore = async expected => {
      const field = oracle.fields.find(f => f.source_id === expected.source_id && f.source_sha256 === expected.source_sha256);
      const row = field.rows.find(r => r.label === expected.label);
      const mark = reopenedPage.locator(`[data-located-result-id="${expected.result_id}"][data-located-source-id="${expected.source_id}"][data-located-revision-hash="${expected.revision_hash}"][data-located-label="${expected.label}"]`);
      await mark.waitFor({ state: "visible" });
      assert.equal(await mark.getAttribute("data-located-point-index"), row.point_index.join(","));
      traces.push({ savedPcaId: savedId, referencePcaSha256: ref.sha256, ...await mark.evaluate(el => ({ ...el.dataset })) });
    };
    const first = ref.scores[0];
    await chart.locator(`circle[data-source-id="${first.source_id}"][data-label="${first.label}"]`).press("Enter");
    await traceScore(first);
    await result.getByText("Inspect PCA score rows", { exact: true }).click();
    for (let offset = 0; offset < ref.complete; offset += 25) {
      if (offset) await result.getByRole("button", { name: "Next scores" }).click();
      const rows = result.locator(`table[data-offset="${offset}"] tbody tr`);
      await rows.first().waitFor();
      assert.equal(await rows.count(), Math.min(25, ref.complete - offset));
      for (const [i, row] of (await rows.all()).entries()) {
        const expected = ref.scores[offset + i];
        assert.equal(await row.getAttribute("data-source-id"), expected.source_id);
        assert.equal(Number(await row.getAttribute("data-label")), expected.label);
        const cells = await row.getByRole("cell").allTextContents();
        assert.ok(Math.abs(Number(cells[2]) - expected.pc1) < 1e-10);
        assert.ok(Math.abs(Number(cells[3]) - expected.pc2) < 1e-10);
      }
      if (offset + 25 >= ref.complete) {
        await rows.last().getByRole("button").click();
        await traceScore(ref.scores.at(-1));
      }
    }
  }
  await fs.writeFile(path.join(output, "selection.json"), JSON.stringify({ identity, paired: oracle.paired_objects, traces }, null, 2));
  console.log(output);
} finally {
  await app?.close();
}
