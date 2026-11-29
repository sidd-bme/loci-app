// Use a schema 1 copy of the two reviewed public BBBC039 fields prepared by
// experiment-observations.qa.mjs --prepare-only with the build 79 CLI.
import { assignDesign, previewLegacy, verifyReopenedDesign } from "./study-design-journey.mjs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { close, fileIdentity, launch, requiredPath, sha256 } from "./research-model-workbench.qa.mjs";
import { fileMenuAction, selectWorkbenchTool } from "./workbench-qa-helpers.mjs";

const sourceHashes = [
  "502822d7b7f4a7164b6f7e1c2b35807724e1f755efba4678b60b4ea492db3ad9",
  "752e82710bb09be8c87cc7739619c74febf2653f3b475f4844ab2333baa32018",
];
const bundle = requiredPath("LOCI_PACKAGED_APP");
const resources = path.join(bundle, "Contents/Resources");
const identity = JSON.parse(await fs.readFile(path.join(resources, "loci-build-identity.json"), "utf8"));
assert.match(process.env.LOCI_QA_SOURCE_COMMIT ?? "", /^[0-9a-f]{40}$/);
assert.equal(identity.sourceRevision, process.env.LOCI_QA_SOURCE_COMMIT);
assert.equal(identity.sourceDirty, false);
const master = requiredPath("LOCI_QA_LEGACY_STUDY");
const root = requiredPath("LOCI_QA_OUTPUT_ROOT");
await fs.mkdir(root, { recursive: true });
const runDir = await fs.mkdtemp(path.join(root, "legacy-upgrade-"));
const opened = path.join(runDir, "Original.loci-study");
const target = path.join(runDir, "Upgraded.loci-study");
const occupied = path.join(runDir, "Occupied.loci-study");
const digest = (data) => createHash("sha256").update(JSON.stringify(data)).digest("hex");

async function fileTree(directory) {
  const entries = await fs.readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const file = path.join(directory, entry.name);
    assert.ok(entry.isDirectory() || entry.isFile(), "Fixture must contain plain entries");
    files.push([entry.name, entry.isDirectory() ? await fileTree(file) : await sha256(file)]);
  }
  return files;
}

// Compare scientific SQLite records independently of the app. UI view and
// workspace documents may autosave when a study is opened.
function storedScience(directory) {
  const db = new DatabaseSync(path.join(directory, "study.sqlite3"), { readOnly: true });
  const rows = (sql) => db.prepare(sql).all();
  try {
    const inputs = rows("SELECT record FROM sources ORDER BY id").map(row => JSON.parse(row.record));
    assert.deepEqual(inputs.map(input => input.sha256).sort(), sourceHashes);
    const results = rows("SELECT id,record FROM results ORDER BY id");
    const reviews = rows("SELECT key,value FROM metadata WHERE key LIKE 'review:%' OR key LIKE 'review-event:%' ORDER BY key");
    assert.equal(results.length, 2);
    assert.equal(reviews.filter(row => row.key.startsWith("review:")).length, 2);
    const samples = rows("SELECT record FROM documents WHERE kind='sample' ORDER BY id");
    assert.equal(samples.length, 2);
    const project = JSON.parse(rows("SELECT value FROM metadata WHERE key='project'")[0].value);
    return {
      schema: rows("PRAGMA user_version")[0].user_version,
      project_id: project.project_id,
      result_revisions: results.map(row => JSON.parse(row.record).revision_hash),
      scientific_records_sha256: digest([inputs, results, reviews, samples, rows("SELECT * FROM jobs ORDER BY id")]),
    };
  } finally {
    db.close();
  }
}

const original = storedScience(master);
assert.equal(original.schema, 1);
const masterHash = digest(await fileTree(master));
await fs.cp(master, opened, { recursive: true, force: false, errorOnExist: true });
await fs.mkdir(occupied);
await fs.writeFile(path.join(occupied, "existing.txt"), "original\n", { flag: "wx" });
const report = { identity, asar: await fileIdentity(path.join(resources, "app.asar")), worker: await fileIdentity(path.join(resources, "loci-engine/loci-engine")), original, checks: [], passed: false };
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;

async function visit(study, profile, check) {
  const { app, page } = await launch(path.join(runDir, profile), [], { executablePath: path.join(bundle, "Contents/MacOS/Loci"), env });
  try {
    page.setDefaultTimeout(20_000);
    await app.evaluate(({ dialog }, selected) => {
      dialog.showOpenDialog = async (...args) => {
        if (args.at(-1).title !== "Open research study") throw new Error("Unexpected chooser");
        return { canceled: false, filePaths: [selected] };
      };
    }, study);
    await fileMenuAction(page, "Open study");
    await page.locator("main.image-first-workbench").waitFor();
    const state = await page.evaluate(() => window.lociResearch.getSnapshot());
    assert.equal(state.project.project_id, original.project_id);
    assert.deepEqual(state.results.map(row => row.revision_hash).sort(), [...original.result_revisions].sort());
    assert.ok(state.results.every(row => row.review.disposition === "reviewed"));
    await selectWorkbenchTool(page, "Portability");
    await check(app, page, state);
  } finally {
    await close(app);
  }
}

try {
  await visit(opened, "legacy-profile", async (app, page, state) => {
    assert.equal(state.project.schema, "loci.study/v1");
    const upgrade = page.getByRole("button", { name: "Create upgraded copy…" });
    await upgrade.waitFor();
    await app.evaluate(({ dialog }, destinations) => {
      globalThis.upgradeQaChoices = [...destinations];
      dialog.showSaveDialog = async (...args) => {
        if (args.at(-1).title !== "Create upgraded study copy") throw new Error("Unexpected save request");
        const selected = globalThis.upgradeQaChoices.shift();
        if (selected === undefined) throw new Error("Unexpected repeat save");
        return { canceled: false, filePath: selected };
      };
    }, [occupied, target]);
    await upgrade.click();
    await page.getByRole("alert").waitFor();
    assert.deepEqual(await fs.readdir(occupied), ["existing.txt"]);
    assert.equal(await fs.readFile(path.join(occupied, "existing.txt"), "utf8"), "original\n");
    report.checks.push("occupied destination preserved");
    await upgrade.click();
    await page.getByText("Upgraded copy saved. Use Open study to work in the copy.", { exact: true }).waitFor();
    assert.equal(await page.evaluate(async () => (await window.lociResearch.getSnapshot()).project.schema), "loci.study/v1");
    assert.equal(await app.evaluate(() => globalThis.upgradeQaChoices.length), 0);
    report.checks.push("researcher stayed in original after successful retry");
  });
  const migrated = storedScience(target);
  assert.deepEqual(storedScience(opened), original);
  assert.deepEqual(migrated, { ...original, schema: 2 });
  const arrays = await fileTree(path.join(opened, "artifacts"));
  assert.ok(arrays.length > 0);
  assert.deepEqual(await fileTree(path.join(target, "artifacts")), arrays);
  report.artifact_tree_sha256 = digest(arrays);
  report.checks.push("both scientific record sets and all artifact bytes equal");
  const fixtureSource = state => {
    const source = state.sources.find(item => item.sha256 === sourceHashes[0]);
    assert.ok(source, "Explicit legacy BBBC039 fixture source");
    return source.id;
  };
  await visit(target, "fresh-profile", async (_app, page, state) => {
    assert.equal(state.project.schema, "loci.study/v2");
    assert.equal(await page.getByRole("button", { name: "Create upgraded copy…" }).count(), 0);
    await previewLegacy(page, state, fixtureSource(state));
  });
  await visit(target, "design-assignment", async (_app, page, state) => {
    await assignDesign(page, state, fixtureSource(state));
  });
  await visit(target, "design-cold-reopen", async (_app, page, state) => {
    await verifyReopenedDesign(page, fixtureSource(state));
    report.checks.push("legacy CSV preview and extended assignments on upgraded copy survived cold reopen");
  });
  assert.equal(digest(await fileTree(master)), masterHash);
  report.checks.push("schema 2 copy reopened with both original reviewed revisions; master bytes unchanged");
  report.passed = true;
} catch (error) {
  report.failure = String(error);
  throw error;
} finally {
  await fs.writeFile(path.join(runDir, "receipt.json"), JSON.stringify(report, null, 2) + "\n");
  console.log(runDir);
}
