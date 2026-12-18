import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { trainingLayout, verifyTrainingRuntime } from "../../desktop/tests/train-and-adapt.qa.mjs";
import { modelQaEnvironment } from "../packaged-qa-platform.mjs";

const build = {
  schema: "loci.development-build/v1", channel: "development", buildNumber: 116,
  bundleVersion: "116.0.0", compatibilityVersion: "0.2.0",
  sourceRevision: "a".repeat(40), sourceTree: "b".repeat(40), sourceDirty: false,
};

async function scratch(t) {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "training QA ")));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function fixture(t, platform, name) {
  const root = await scratch(t);
  const bundle = path.join(root, name);
  const projectRoot = path.join(root, "checkout");
  const study = path.join(root, "fields.loci-study");
  const windows = platform === "win32";
  const resources = path.join(bundle, windows ? "resources" : "Contents/Resources");
  const executable = path.join(bundle, windows ? "Loci.exe" : "Contents/MacOS/Loci");
  const worker = path.join(resources, "loci-engine", windows ? "loci-engine.exe" : "loci-engine");
  for (const dir of [projectRoot, study, path.dirname(executable), path.dirname(worker)])
    await mkdir(dir, { recursive: true });
  for (const file of [worker, executable, path.join(resources, "app.asar")]) await writeFile(file, "fixture");
  const identity = path.join(resources, "loci-build-identity.json");
  await writeFile(identity, JSON.stringify(build));
  return {
    args: { bundle, projectRoot, output: path.join(root, "new output"), studies: [study],
      platform, arch: windows ? "x64" : "arm64", commit: build.sourceRevision },
    executable, worker, identity,
  };
}

test("training resolves the installed and unpacked Windows payloads and the Mac bundle without launching", async t => {
  for (const [platform, name, kind] of [
    ["win32", "app-0.2.0", "windows-version-dir"],
    ["win32", "Loci-win32-x64", "windows-unpacked-dir"],
    ["darwin", "Loci.app", "macos-bundle"],
  ]) {
    const { args, executable, worker } = await fixture(t, platform, name);
    const { layout, root } = await trainingLayout(args);
    assert.equal(layout.layoutKind, kind);
    assert.equal(layout.executable, executable);
    assert.equal(layout.worker, worker);
    assert.equal(root, args.output);
    await assert.rejects(trainingLayout(args), { code: "EEXIST" });
  }
});

test("training refuses unsafe output, dirty or mismatched builds and non-x64 Windows", async t => {
  const { args, identity } = await fixture(t, "win32", "app-0.2.0");
  const alias = path.join(path.dirname(args.projectRoot), "alias");
  await symlink(args.projectRoot, alias, process.platform === "win32" ? "junction" : "dir");
  for (const folder of [args.projectRoot, alias, args.studies[0], args.bundle]) {
    await assert.rejects(trainingLayout({ ...args, output: path.join(folder, "evidence") }), /outside/);
  }
  await assert.rejects(trainingLayout({ ...args, arch: "arm64" }), /Windows x64/);
  await assert.rejects(trainingLayout({ ...args, commit: "c".repeat(40) }), assert.AssertionError);
  await writeFile(identity, JSON.stringify({ ...build, sourceDirty: true }));
  await assert.rejects(trainingLayout(args), assert.AssertionError);
  await assert.rejects(realpath(args.output), { code: "ENOENT" });
});

test("training requires the requested full worker and an installed local Torch capability", () => {
  const runtime = { installed: true, enabled: true, running: true, issue: null, bundled: true };
  const inventory = { variant: "full", capabilities: [{ id: "local-torch", installed: true }] };
  verifyTrainingRuntime({ runtime, inventory }, false);
  verifyTrainingRuntime({ runtime: { ...runtime, bundled: false }, inventory }, true);
  assert.throws(() => verifyTrainingRuntime({ runtime, inventory }, true));
  for (const change of [{ installed: false }, { enabled: false }, { running: false }, { issue: "expired" }])
    assert.throws(() => verifyTrainingRuntime({ runtime: { ...runtime, ...change }, inventory }, false));
  for (const change of [{ variant: "core" }, { capabilities: [{ id: "local-torch", installed: false }] }])
    assert.throws(() => verifyTrainingRuntime({ runtime, inventory: { ...inventory, ...change } }, false));
});

test("opt-in synthetic study cold-reads exactly three training and one validation teacher fields", {
  skip: !process.env.LOCI_QA_PYTHON && "Set LOCI_QA_PYTHON to the checkout's engine Python",
}, async t => {
  const root = await scratch(t);
  const python = process.env.LOCI_QA_PYTHON;
  assert.ok(path.isAbsolute(python));
  const { env, directories } = modelQaEnvironment(root, process.platform);
  await Promise.all(directories.map(dir => mkdir(dir, { recursive: true })));
  const output = path.join(root, "synthetic");
  const script = path.resolve(import.meta.dirname, "../qa/windows_training_fields.py");
  const generate = () => promisify(execFile)(python, ["-I", "-B", script, "--qa-root", output], { cwd: root, env });
  const { fields, dataset_sha256 } = JSON.parse((await generate()).stdout);
  assert.match(dataset_sha256, /^[a-f0-9]{64}$/);
  assert.equal(new Set(fields.map(row => row.source_sha256)).size, 4);
  assert.deepEqual(fields.map(row => row.split).sort(), ["train", "train", "train", "validation"]);
  for (const row of fields) assert.deepEqual([row.reference, row.width, row.height, row.objects], ["teacher", 512, 512, 36]);
  await realpath(path.join(output, "fields.loci-study", "study.sqlite3"));
  await assert.rejects(generate(), /FileExistsError/);
});
