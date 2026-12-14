/** Lead-run macOS journey for synthetic tiled history. The first picker is simulated. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { placeQaWindow } from "./display-placement.mjs";
import { selectStudySection, selectWorkbenchTool } from "../../desktop/tests/workbench-qa-helpers.mjs";

const repo = path.resolve(import.meta.dirname, "../..");
const require = createRequire(path.join(repo, "desktop/package.json"));
const { _electron: electron } = require("playwright");
const requiredPath = (name) => {
  assert.ok(path.isAbsolute(process.env[name] ?? ""), `${name} must name an absolute path`);
  return process.env[name];
};
assert.equal(process.platform, "darwin");
assert.equal(process.versions.node.split(".")[0], "24");
const bundle = requiredPath("LOCI_PACKAGED_APP");
const fixturePath = requiredPath("LOCI_QA_HISTORY_FIXTURE");
const fixtureBytes = await fs.readFile(fixturePath);
const fixture = JSON.parse(fixtureBytes);
const count = fixture.results.length;
assert.equal(fixture.schema, "loci.synthetic-result-history/v1");
assert.ok([100, 1000].includes(count));
const identity = JSON.parse(await fs.readFile(path.join(bundle, "Contents/Resources/loci-build-identity.json"), "utf8"));
assert.match(process.env.LOCI_QA_SOURCE_COMMIT ?? "", /^[a-f0-9]{40}$/u);
assert.equal(identity.sourceRevision, process.env.LOCI_QA_SOURCE_COMMIT);
const output = await fs.mkdtemp(path.join(requiredPath("LOCI_QA_OUTPUT_ROOT"), "result-history-"));
const executablePath = path.join(bundle, "Contents/MacOS/Loci");
const report = {
  schema: "loci.packaged-result-history-qa/v1",
  status: "running",
  count,
  source_revision: identity.sourceRevision,
  fixture_sha256: createHash("sha256").update(fixtureBytes).digest("hex"),
  first_open_picker: "simulated study-folder response",
  checks: [],
  page_errors: [],
};
const initialRange = `Results ${count - 49}–${count} of ${count}`;
const previousRange = `Results ${count - 99}–${count - 50} of ${count}`;
const older = fixture.results[count - 100];

async function inspectChoices(page, entry) {
  const exportPanel = page.getByRole("region", { name: "Export scientific data", exact: true });
  await exportPanel.getByLabel("Data export result scope").selectOption("study");
  const exportPager = exportPanel.getByRole("group", { name: "Data export result pages" });
  const exportRows = exportPanel.locator("[data-export-result-id]");
  const pick = row => exportPanel.locator(
    `[data-export-result-id="${row.id}"][data-revision-hash="${row.revision_hash}"]`
  ).getByRole("checkbox");
  const newest = fixture.results.at(-1);
  await exportPager.getByText(previousRange, { exact: true }).waitFor();
  assert.equal(await exportRows.count(), 50);
  await pick(older).check();
  await exportPager.getByRole("button", { name: "Next" }).click();
  await exportPager.getByText(initialRange, { exact: true }).waitFor();
  assert.equal(await exportRows.count(), 50);
  await pick(newest).check();
  await exportPager.getByRole("button", { name: "Previous" }).click();
  assert(await pick(older).isChecked());
  await exportPager.getByRole("button", { name: "Next" }).click();
  assert(await pick(newest).isChecked());
  await selectWorkbenchTool(page, "Study", "Intensity");
  const intensity = page.getByRole("tabpanel", { name: "Intensity", exact: true });
  const pager = intensity.getByRole("group", { name: "Intensity result pages" });
  await pager.getByText(initialRange, { exact: true }).waitFor();
  await pager.getByRole("button", { name: "Previous" }).click();
  await pager.getByText(previousRange, { exact: true }).waitFor();
  assert.equal(await intensity.locator(".intensity-result-row").count(), 50);
  // These are indexed results, deliberately ineligible for this analysis.
  const blocked = intensity.locator(
    `[data-intensity-result-id="${older.id}"][data-revision-hash="${older.revision_hash}"]`
  ).getByRole("checkbox");
  assert(await blocked.isDisabled());
  await selectStudySection(page, "Storage");
  const storage = page.getByRole("tabpanel", { name: "Storage", exact: true });
  await storage.getByText("Matching names and sizes", { exact: true }).waitFor();
  const files = await fs.readdir(path.join(fixture.study, "artifacts"));
  const sizes = await Promise.all(files.map(name => fs.stat(path.join(fixture.study, "artifacts", name))));
  const observed = { files: files.length, bytes: sizes.reduce((sum, s) => sum + s.size, 0) };
  const comparison = await page.evaluate(async () => {
    const api = window.lociResearch;
    const snapshot = await api.getSnapshot();
    return (await api.getStudyStorage(snapshot.project.project_id)).artifact_reconciliation;
  });
  assert.equal(comparison.status, "compared");
  assert.deepEqual(comparison.declared, observed);
  assert.deepEqual(comparison.matched, observed);
  assert.equal(comparison.shared_files, observed.files);
  assert.equal(comparison.outside_results.files, 0);
  await page.screenshot({ path: path.join(output, entry + "-storage.png") });
  return { export_selections: [older, newest], intensity_blocked: older, comparison };
}

async function inspectSearch(page, entry) {
  const finder = page.locator("dialog.result-finder");
  const button = name => finder.getByRole("button", { name, exact: true });
  const input = finder.getByLabel("Search saved results", { exact: true });
  const results = finder.locator(".finder-row");
  if (entry === "Open study") {
    await page.getByRole("button", { name: "Find saved results" }).click();
  } else {
    await page.keyboard.press("Meta+Shift+f");
  }
  await results.nth(49).waitFor();
  assert.equal(await results.count(), 50);
  assert.match(await results.first().getAttribute("aria-label"), new RegExp(fixture.results.at(-1).revision_hash.slice(0, 12)));
  await input.press("ArrowDown");
  await page.keyboard.press("End");
  assert(await results.last().evaluate(node => node === document.activeElement));
  await page.screenshot({ path: path.join(output, entry + "-finder.png") });
  await button("Next result page").click();
  await finder.getByText("Page 2", { exact: true }).waitFor();
  await results.nth(49).waitFor();
  assert.equal(await results.count(), 50);
  assert.match(await results.last().getAttribute("aria-label"), new RegExp(older.revision_hash.slice(0, 12)));
  await button("Previous result page").click();
  await finder.getByText("Page 1", { exact: true }).waitFor();
  await results.nth(49).waitFor();
  await finder.getByLabel("Review state").selectOption("reviewed");
  await results.first().and(finder.getByRole("button", { name: /Reviewed, revision /u })).waitFor();
  assert.equal(await results.count(), 1);
  await finder.getByLabel("Working list").selectOption("hidden");
  await finder.getByText("No cleared results match these filters.").waitFor();
  await finder.getByLabel("Working list").selectOption("visible");
  await input.fill("no-result-under-this-identifier");
  await finder.getByText("No saved results match these filters.").waitFor();
  await input.fill(older.revision_hash);
  await results.first().waitFor();
  assert.equal(await results.count(), 1);
  await button("Record").click();
  const record = finder.locator(".finder-binding");
  for (const text of [fixture.source_id, older.id, older.revision_hash]) {
    await record.getByText(text, { exact: true }).waitFor();
  }
  await page.screenshot({ path: path.join(output, entry + "-revision.png") });
  await button("Open result").click();
  await finder.waitFor({ state: "hidden" });
  await page.locator(`#research-layer-stack button[data-result-id="${older.id}"][aria-pressed="true"]`).waitFor();
  return { opened: older, order: "newest first", page_size: 50, search_entry: entry === "Open study" ? "button" : "keyboard" };
}

// Changes only the working list, and only in an explicitly disposable fixture.
async function inspectRecovery(page) {
  assert.equal(process.env.LOCI_QA_DISPOSABLE, "1");
  const actions = page.locator(".workspace-record-actions");
  await actions.getByText("Manage images & results", { exact: true }).click();
  const clear = actions.getByRole("button", { name: "Clear image results", exact: true });
  await clear.click();
  const pages = actions.getByRole("group", { name: "Cleared result pages" });
  await pages.waitFor();
  const countHidden = async () => {
    const view = await page.evaluate(() => window.lociResearch.getSnapshot());
    assert.equal(view.project.counts.results, count);
    return view.workspace.hidden_results.length;
  };
  assert.equal(await countHidden(), count);
  assert.equal(await actions.locator(".workspace-restorable button[aria-label^=Restore]").count(), 50);
  await pages.getByRole("button", { name: "Previous" }).click();
  assert.equal(await actions.locator(".workspace-restorable button[aria-label^=Restore]").count(), 50);
  await page.keyboard.press("Meta+Shift+f");
  const finder = page.locator("dialog.result-finder");
  await finder.getByLabel("Working list").selectOption("hidden");
  await finder.getByLabel("Search saved results", { exact: true }).fill(older.revision_hash);
  const restore = finder.getByRole("button", { name: "Restore result", exact: true });
  await finder.getByRole("button", { name: "Record", exact: true }).click();
  await finder.locator(".finder-binding").getByText(older.revision_hash, { exact: true }).waitFor();
  assert.equal(await finder.locator(".finder-row").count(), 1);
  await page.screenshot({ path: path.join(output, "restore.png") });
  await restore.click();
  await finder.waitFor({ state: "hidden" });
  const after = await page.evaluate(() => window.lociResearch.getSnapshot());
  assert.equal(after.workspace.hidden_results.length, count - 1);
  assert.deepEqual(after.results.map(({ id, revision_hash }) => ({ id, revision_hash })), [older]);
  assert.equal(after.results[0].review.disposition, "reviewed");
  await actions.locator(".workspace-change-receipt").getByRole("button", { name: "Undo" }).click();
  await actions.locator(".workspace-change-receipt").waitFor({ state: "hidden" });
  assert.equal(await countHidden(), count);
  return { restored: older, after_undo: count };
}

async function inspect(page) {
  const layerStack = page.locator("#research-layer-stack");
  const pager = layerStack.getByRole("group", { name: "Result history pages" });
  const rows = layerStack.locator("button[data-result-id]");
  await pager.getByText(initialRange, { exact: true }).waitFor();
  assert.equal(await rows.count(), 50);
  assert.equal(await rows.first().getAttribute("data-result-id"), fixture.results[count - 50].id);
  await pager.getByRole("button", { name: "Previous", exact: true }).click();
  await pager.getByText(previousRange, { exact: true }).waitFor();
  assert.equal(await rows.count(), 50);
  assert.equal(await rows.first().getAttribute("data-result-id"), older.id);
  await pager.getByRole("button", { name: "Next", exact: true }).click();
  await pager.getByText(initialRange, { exact: true }).waitFor();
  await pager.getByRole("button", { name: "Previous", exact: true }).click();
  const target = layerStack.locator(`button[data-result-id="${older.id}"]`);
  await target.click();
  assert.equal(await target.getAttribute("aria-pressed"), "true");
  await selectWorkbenchTool(page, "Info");
  const objects = page.getByRole("region", { name: "Large result objects", exact: true });
  await objects.getByRole("button", { name: "#1", exact: true }).waitFor();
  await objects.getByRole("button", { name: "#2", exact: true }).waitFor();

  const started = performance.now();
  const refreshed = await page.evaluate(() => window.lociResearch.getSnapshot());
  const refreshMs = performance.now() - started;
  assert.equal(refreshed.project.counts.results, count);
  assert.deepEqual(refreshed.results.map(({ id, revision_hash }) => ({ id, revision_hash })), fixture.results);
  assert.equal(refreshed.sources.find((source) => source.id === fixture.source_id).sha256, fixture.source_sha256);
  const saved = refreshed.results.find((entry) => entry.id === older.id);
  assert.deepEqual(saved.arrays.labels, { shape: [64, 64], dtype: "uint32" });
  assert.equal(saved.review.disposition, "reviewed");
  const job = refreshed.jobs.find((item) => item.id === fixture.job_id);
  assert.equal(job.state, "succeeded");
  assert.deepEqual(job.result_ids, [fixture.results[0].id]);
  const detail = await page.evaluate((result_id) => window.lociResearch.execute("result", { result_id, limit: 2 }), older.id);
  assert.equal(detail.result.revision_hash, older.revision_hash);
  assert.equal(detail.result.source_sha256, fixture.source_sha256);
  assert.equal(detail.total_rows, fixture.object_count);
  assert.deepEqual(detail.measurements.map((row) => row.voxel_count), [36, 36]);
  return refreshMs;
}

try {
  for (const entry of ["Open study", "Recent work"]) {
    const app = await electron.launch({
      executablePath,
      args: ["--user-data-dir=" + path.join(output, "profile")],
      cwd: path.join(repo, "desktop"),
      timeout: 120_000,
      env: { ...process.env, LOCI_MODEL_HOME: path.join(output, "models") },
    });
    try {
      const page = await app.firstWindow();
      page.setDefaultTimeout(45_000);
      if (process.env.LOCI_QA_SECONDARY_DISPLAY) {
        await placeQaWindow(app, { requestedDisplay: process.env.LOCI_QA_SECONDARY_DISPLAY, launch: report.checks.length + 1 }, report);
      }
      page.on("pageerror", (error) => report.page_errors.push(error.message));
      await page.locator("main.image-first-empty").waitFor();
      if (entry === "Open study") {
        await app.evaluate(({ dialog }, selected) => {
          dialog.showOpenDialog = async (...args) => {
            if (args.at(-1)?.title !== "Open research study") throw new Error("Unexpected picker");
            return { canceled: false, filePaths: [selected] };
          };
        }, fixture.study);
      }
      const started = performance.now();
      if (entry === "Open study") {
        await page.getByRole("button", { name: "Open study", exact: true }).click();
      } else {
        await page.getByRole("region", { name: "Recent work", exact: true })
          .getByRole("button", { name: "History", exact: true }).click();
      }
      await page.locator("#research-layer-stack").getByText(initialRange, { exact: true }).waitFor();
      const entryMs = performance.now() - started;
      const refreshMs = await inspect(page);
      const search = await inspectSearch(page, entry);
      const choices = await inspectChoices(page, entry);
      if (entry === "Recent work" && process.env.LOCI_QA_DISPOSABLE === "1") {
        report.recovery = await inspectRecovery(page);
      }
      report.checks.push({ entry, entry_ms: entryMs, refresh_ms: refreshMs, inspected: older, search, choices });
    } catch (error) {
      const page = app.windows()[0];
      if (page) {
        await page.screenshot({ path: path.join(output, "failure.png") }).catch(() => {});
        report.last_search = await page.locator(".result-finder").allTextContents().catch(() => []);
      }
      throw error;
    } finally {
      const closed = app.waitForEvent("close", { timeout: 30_000 });
      await app.evaluate(({ app }) => { setImmediate(() => app.quit()); });
      await closed;
    }
  }
  assert.deepEqual(report.page_errors, []);
  report.status = "pass";
} catch (error) {
  report.status = "fail";
  report.error = String(error.stack ?? error);
  throw error;
} finally {
  const receipt = path.join(output, "receipt.json");
  await fs.writeFile(receipt, JSON.stringify(report, null, 2) + "\n");
  process.stdout.write(receipt + "\n");
}
