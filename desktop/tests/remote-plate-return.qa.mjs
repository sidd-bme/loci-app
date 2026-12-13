/** Reopen the completed CC0 case from scripts/qa/remote_plate.py on a copy.
 * No scheduler actions. Keep both package identities when testing a renderer fix. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createReadStream, promises as fs } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { _electron as electron } from "playwright";

assert.equal(process.platform, "darwin");
const { LOCI_PACKAGED_APP: bundle, LOCI_QA_REMOTE_PLATE: plate,
  LOCI_QA_SOURCE_COMMIT: commit, LOCI_QA_OUTPUT_ROOT: output } = process.env;
for (const folder of [bundle, plate, output]) assert.ok(folder && path.isAbsolute(folder));
assert.match(commit, /^[a-f0-9]{40}$/);
const hash = async file => {
  const digest = createHash("sha256");
  for await (const chunk of createReadStream(file)) digest.update(chunk);
  return digest.digest("hex");
};
const resources = path.join(bundle, "Contents/Resources");
const identity = JSON.parse(await fs.readFile(path.join(resources, "loci-build-identity.json")));
assert.equal(identity.sourceRevision, commit);
assert.equal(identity.sourceDirty, false);
const file = path.join(plate, "receipt.json");
const proof = JSON.parse(await fs.readFile(file));
assert.equal(proof.status, "passed");
assert.equal(proof.binding.schema, "loci.qa.remote-plate/v1");
assert.equal(proof.binding.source_sha256, "c118bfba48188ad76d17c36135384f7658bf98c4399d97a037b3cd0623ce78ff");
assert.equal(proof.binding.worker_sha256, await hash(path.join(resources, "loci-engine/loci-engine")));
assert.deepEqual(Object.keys(proof.fields), ["0", "1"]);
const executablePath = path.join(bundle, "Contents/MacOS/Loci");
const evidence = { renderer_commit: commit, submission_package_commit: proof.binding.source_commit,
  worker_sha256: proof.binding.worker_sha256, receipt_sha256: await hash(file),
  executable_sha256: await hash(executablePath), asar_sha256: await hash(path.join(resources, "app.asar")),
  driver_sha256: await hash(import.meta.filename), simulated_picker: true, checked: [] };

await fs.mkdir(output, { recursive: true });
const root = await fs.mkdtemp(path.join(output, "returned-plate-"));
const study = path.join(root, "Reopened.loci-study");
await fs.cp(path.join(plate, "Fields.loci-study"), study, {
  recursive: true, force: false, errorOnExist: true,
  filter: async source => {
    assert.ok(!(await fs.lstat(source)).isSymbolicLink(), "Unexpected link in the QA study");
    return true;
  },
});
// Do not open a case with active remote jobs. The desktop can advance them on open.
const db = new DatabaseSync(path.join(study, "study.sqlite3"), { readOnly: true });
try {
  const rows = db.prepare(`SELECT json_extract(record, '$.data.state') AS state,
    json_extract(record, '$.data.request_key') AS request FROM documents
    WHERE json_extract(record, '$.data.schema') = 'loci.remote-run-state/v1'`).all();
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.map(row => row.state).sort(), ["attached", "attached", "cancelled"]);
  assert.equal(rows.find(row => row.state === "cancelled").request, proof.cancelled_before_transfer);
  assert.deepEqual(rows.map(row => row.request).sort(), proof.requests.map(([request]) => request).sort());
} finally { db.close(); }

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const session = await electron.launch({ executablePath, env, args: ["--user-data-dir=" + path.join(root, "session")] });
const errors = [];
try {
  const page = await session.firstWindow();
  page.on("pageerror", error => errors.push(error.message));
  await session.evaluate(({ dialog, BrowserWindow }, study) => {
    BrowserWindow.getAllWindows()[0].setBounds({ width: 1280, height: 840 });
    dialog.showOpenDialog = async options => {
      if (options.title !== "Open research study") throw new Error("Unexpected picker");
      return { canceled: false, filePaths: [study] };
    };
  }, study);
  await page.getByRole("button", { name: "Open study", exact: true }).click();
  await page.getByRole("main", { name: "Research workspace" }).waitFor();
  await page.getByRole("button", { name: /^Jobs\s*\d*$/ }).click();
  const list = page.getByRole("list", { name: "Remote analysis jobs" });
  await list.getByText("3 of 3 finished", { exact: true }).waitFor();
  await list.getByText("2 completed · 0 failed · 1 cancelled", { exact: true }).waitFor();
  const fields = list.locator("ol > li");
  assert.equal(await fields.count(), 3);
  await page.screenshot({ path: path.join(root, "returned-fields.png") });
  for (const index of [0, 1, 2]) {
    const field = fields.nth(index), name = "A18_s1_" + (index + 1) + ".tif";
    await field.getByText("Field " + (index + 1) + " of 3 · " + name, { exact: true }).waitFor();
    const view = field.getByRole("button", { name: /View result for field/ });
    if (index === 2) { assert.equal(await view.count(), 0); continue; }
    const expected = proof.fields[index];
    assert.match(expected.result_id, /^[a-f0-9]{32}$/);
    await view.press("Enter");
    await page.getByRole("button", { name, exact: true }).and(page.locator("[aria-current=true]")).waitFor();
    await page.locator('.research-sources [data-result-id="' + expected.result_id + '"][aria-pressed=true]').waitFor();
    await page.screenshot({ path: path.join(root, "result-" + (index + 1) + ".png") });
    evidence.checked.push(expected.result_id);
  }
  const saved = await page.evaluate(() => window.lociResearch.getSnapshot());
  assert.equal(saved.results.length, 2);
  for (const field of Object.values(proof.fields)) {
    const result = saved.results.find(row => row.id === field.result_id);
    assert.equal(result.revision_hash, field.revision_hash);
    assert.equal(result.source_sha256, field.source_sha256);
    assert.equal(result.review, null);
  }
  assert.deepEqual(errors, []);
  await fs.writeFile(path.join(root, "receipt.json"), JSON.stringify({ ...evidence, status: "passed" }, null, 2));
  console.log(JSON.stringify({ status: "passed", output: root }));
} finally { await session.close(); }
