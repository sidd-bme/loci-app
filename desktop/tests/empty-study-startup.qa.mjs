import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { expect } from "playwright/test";
import { close, fileIdentity, launch, requiredPath } from "./research-model-workbench.qa.mjs";

const bundle = requiredPath("LOCI_PACKAGED_APP");
const resources = path.join(bundle, "Contents", "Resources");
const identity = JSON.parse(await fs.readFile(path.join(resources, "loci-build-identity.json"), "utf8"));
assert.match(process.env.LOCI_QA_SOURCE_COMMIT ?? "", /^[0-9a-f]{40}$/);
assert.equal(identity.sourceRevision, process.env.LOCI_QA_SOURCE_COMMIT);
assert.equal(identity.sourceDirty, false);
const parent = requiredPath("LOCI_QA_OUTPUT_ROOT");
await fs.mkdir(parent, { recursive: true });
const output = await fs.mkdtemp(path.join(parent, "empty-study-"));
const profile = path.join(output, "profile");
const occupied = path.join(output, "Existing work.loci-study");
await fs.mkdir(occupied);
await fs.writeFile(path.join(occupied, "original.txt"), "preserve me\n", { flag: "wx" });

const started = performance.now();
const receipt = {
  identity,
  asar: await fileIdentity(path.join(resources, "app.asar")),
  worker: await fileIdentity(path.join(resources, "loci-engine", "loci-engine")),
  stages: [],
  studies: [],
  passed: false,
};
const mark = (stage, fields = {}) => receipt.stages.push({ stage, elapsed_ms: Math.round(performance.now() - started), ...fields });

async function visitWelcome(check) {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const { app, page } = await launch(profile, [], { executablePath: path.join(bundle, "Contents", "MacOS", "Loci"), env });
  try {
    page.setDefaultTimeout(15_000);
    await page.locator("main.image-first-empty").waitFor();
    const create = page.getByRole("button", { name: "New empty study", exact: true });
    await create.waitFor();
    assert.equal(await page.getByRole("button", { name: "More opening options" }).getAttribute("aria-expanded"), "false");
    // Hold only the macOS picker response. IPC, storage and the frozen worker run normally.
    await app.evaluate(({ dialog }) => {
      const state = globalThis.studyQa = { titles: [], resolve: null };
      dialog.showSaveDialog = (...args) => {
        if (state.resolve) throw new Error("Second picker while a creation is pending");
        state.titles.push(args.at(-1).title);
        return new Promise((resolve) => { state.resolve = resolve; });
      };
    });
    await check({ app, page, create });
  } finally {
    await close(app);
  }
}

async function answerPicker({ app, page, create }, selectedPath, useKeyboard = false) {
  if (useKeyboard) {
    await create.focus();
    await page.keyboard.press("Enter");
  } else {
    await create.click();
  }
  await page.getByText("Creating study…", { exact: true }).waitFor();
  assert.equal(await create.isDisabled(), true);
  await expect.poll(() => app.evaluate(() => typeof globalThis.studyQa.resolve), { timeout: 15_000 }).toBe("function");
  const titles = await app.evaluate((_, target) => {
    const state = globalThis.studyQa;
    const finish = state.resolve;
    state.resolve = null;
    finish(target === null ? { canceled: true } : { canceled: false, filePath: target });
    return [...state.titles];
  }, selectedPath);
  assert.ok(titles.every((title) => title === "Create research study"));
  return titles.length;
}

async function readStudy(page, title) {
  await page.locator("main.image-first-workbench").waitFor();
  const snapshot = await page.evaluate(() => window.lociResearch.getSnapshot());
  assert.equal(snapshot.project.title, title);
  assert.equal(snapshot.project.schema, "loci.study/v2");
  assert.match(snapshot.project.project_id, /^[0-9a-f]{32}$/);
  assert.equal(snapshot.sources.length, 0);
  assert.equal(snapshot.results.length, 0);
  return snapshot.project.project_id;
}

try {
  await visitWelcome(async (scope) => {
    mark("fresh Welcome");
    assert.equal(await answerPicker(scope, null), 1);
    await scope.page.getByText("Creating study…").waitFor({ state: "hidden" });
    assert.equal(await scope.create.isEnabled(), true);
    assert.equal(await scope.page.getByRole("alert").count(), 0);
    mark("cancel restored Welcome");

    assert.equal(await answerPicker(scope, occupied), 2);
    const alert = scope.page.getByRole("alert");
    await alert.waitFor();
    assert.match(await alert.textContent(), /already exists|absent study destination|existing work/i);
    assert.deepEqual(await fs.readdir(occupied), ["original.txt"]);
    assert.equal(await fs.readFile(path.join(occupied, "original.txt"), "utf8"), "preserve me\n");
    mark("occupied destination refused and preserved");

    assert.equal(await answerPicker(scope, path.join(output, "First.loci-study")), 3);
    receipt.studies.push(await readStudy(scope.page, "First"));
    assert.equal(await alert.count(), 0);
    mark("retry created first schema 2 study");
  });
  await visitWelcome(async (scope) => {
    await scope.page.getByRole("button", { name: "First", exact: true }).waitFor();
    assert.equal(await answerPicker(scope, path.join(output, "Second.loci-study"), true), 1);
    receipt.studies.push(await readStudy(scope.page, "Second"));
    assert.notEqual(receipt.studies[1], receipt.studies[0]);
    mark("existing profile created a second study by keyboard");
  });
  await visitWelcome(async ({ page }) => {
    await page.getByRole("button", { name: "First", exact: true }).click();
    assert.equal(await readStudy(page, "First"), receipt.studies[0]);
    mark("first study reopened with original identity");
  });
  receipt.passed = true;
} catch (error) {
  receipt.failure = String(error);
  throw error;
} finally {
  await fs.writeFile(path.join(output, "receipt.json"), JSON.stringify(receipt, null, 2) + "\n");
  process.stdout.write(output + "\n");
}
