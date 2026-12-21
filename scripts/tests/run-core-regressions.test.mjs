import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  computeReceiptSha256,
  fileSha256,
  parseArgs,
  verifyAppBundle,
  verifyBuildIdentities,
  runCoreRegressions as runWithConsole,
} from "../run-core-regressions.mjs";
import {
  applyBackgroundQaWindow,
  isDirectExecution,
  isIsolatedEvidencePath,
  isPathInside,
  optionalRuntimeBytes,
  prepareElectronLaunchEnv,
  primaryModifierKey,
  qaPlatformLabel,
  resolveDevPython,
  resolvePackagedAppLayout,
  resolveQaRuntimeLayout,
  resolveSpawnInvocation,
} from "../packaged-qa-platform.mjs";

// Simulated failures belong in the report under test, outside node:test's
// multiplexed stdout/stderr channel.
function runCoreRegressions(options, dependencies) {
  return runWithConsole(options, { ...dependencies, logger: { log() {}, error() {} } });
}

const macFixtureOptions = { platform: "darwin", arch: "arm64", env: {} };

async function createTempDir(prefix = "loci-regressions-test-") {
  return await mkdtemp(path.join(os.tmpdir(), prefix));
}

test("parseArgs parses modes and flags correctly", () => {
  assert.deepEqual(parseArgs(["--mode=source"], {}), {
    mode: "source",
    app: null,
    outputRoot: null,
    continueOnError: false,
    help: false,
  });

  assert.deepEqual(parseArgs(["--mode", "packaged", "--app", "/path/to/Loci.app", "--continue-on-error"], {}), {
    mode: "packaged",
    app: "/path/to/Loci.app",
    outputRoot: null,
    continueOnError: true,
    help: false,
  });

  assert.equal(parseArgs(["--help"]).help, true);
  assert.equal(parseArgs(["-h"]).help, true);
});

test("packaged QA reads environment defaults and prefers explicit paths", () => {
  const env = { LOCI_PACKAGED_APP: "/candidate.app", LOCI_QA_OUTPUT_ROOT: "/checks" };
  const inherited = parseArgs(["--mode=packaged"], env);
  assert.equal(inherited.app, env.LOCI_PACKAGED_APP);
  assert.equal(inherited.outputRoot, env.LOCI_QA_OUTPUT_ROOT);
  const explicit = parseArgs(["--mode=packaged", "--app=/alternate.app", "--output-root", "/other"], env);
  assert.equal(explicit.app, "/alternate.app");
  assert.equal(explicit.outputRoot, "/other");
});

test("parseArgs accepts explicit source checks and rejects invalid selections and typos", () => {
  assert.deepEqual(parseArgs(["--mode=source", "--checks=desktop-checks"]).checks, ["desktop-checks"]);
  assert.deepEqual(parseArgs(["--checks", "engine-checks,desktop-checks", "--mode", "source"]).checks,
    ["engine-checks", "desktop-checks"]);
  for (const args of [
    ["--checks="], ["--checks"], ["--checks=desktop-checks,"],
    ["--checks=desktop-check"], ["--checks=desktop-checks,desktop-checks"],
    ["--checks=desktop-checks", "--checks=engine-checks"],
    ["--cheks=engine-checks"], ["--output-root"],
  ]) {
    assert.throws(() => parseArgs(["--mode=source", ...args]));
  }
  assert.throws(() => parseArgs(["--mode=packaged", "--checks=desktop-checks"]), /only supported/);
});

test("runCoreRegressions rejects invalid selections even when called without the parser", async (t) => {
  const tmp = await createTempDir();
  t.after(() => rm(tmp, { recursive: true, force: true }));
  for (const options of [
    { mode: "source", checks: [] },
    { mode: "source", checks: ["unknown"] },
    { mode: "source", checks: ["engine-checks", "engine-checks"] },
    { mode: "source", checks: "engine-checks" },
    { mode: "packaged", checks: ["desktop-checks"] },
  ]) {
    const report = await runCoreRegressions({ ...options, outputRoot: tmp }, {
      executor: async () => { assert.fail("Invalid selections must not execute commands"); },
    });
    assert.equal(report.overall_status, "failed");
    assert.equal(report.prerequisites.checks.status, "missing");
  }
});

for (const selected of ["desktop-checks", "engine-checks"]) {
  test(`source subset ${selected} records omissions and partial success in the persisted receipt`, async (t) => {
    const tmp = await createTempDir();
    t.after(() => rm(tmp, { recursive: true, force: true }));
    const executed = [];
    const report = await runCoreRegressions({ mode: "source", checks: [selected], outputRoot: tmp }, {
      env: { PATH: "/test/path", CUSTOM_SETTING: "preserved" },
      executor: async (command, args, options) => {
        executed.push({ command, args, ...options });
        return { code: 0, stdout: "Passed", stderr: "", durationMs: 7 };
      },
    });
    assert.equal(report.overall_status, "partial-passed");
    assert.equal(report.scope, "partial");
    assert.deepEqual(report.requested_checks, [selected]);
    assert.deepEqual(report.summary, { total: 2, passed: 1, failed: 0, skipped: 0, not_run: 1 });
    assert.deepEqual(report.checks.find(check => check.id !== selected).reason, "not-requested");
    assert.equal(report.checks.find(check => check.id !== selected).status, "not-run");
    assert.equal(executed.length, selected === "desktop-checks" ? 1 : 2);
    assert.ok(executed.every(call => path.basename(call.cwd) === (selected === "desktop-checks" ? "desktop" : "engine")));
    assert.ok(executed.every(call => call.env.PATH === "/test/path" && call.env.CUSTOM_SETTING === "preserved"));
    assert.ok(executed.every(call => call.env.VITEST_MAX_WORKERS === "1"));
    const result = report.checks.find(check => check.id === selected);
    assert.equal(result.duration_ms, executed.length * 7);
    assert.equal(result.commands.length, executed.length);
    if (selected === "desktop-checks") assert.equal(result.vitest_max_workers, "1");
    else {
      assert.deepEqual(executed.map(call => call.args), [
        ["run", "--frozen", "--no-sync", "ruff", "check", "."],
        ["run", "--frozen", "--no-sync", "python", "-m", "pytest", "--durations=15"],
      ]);
      assert.deepEqual(result.commands.map(command => command.phase), ["pre-command", "command"]);
      assert.deepEqual(result.commands.map(command => command.duration_ms), [7, 7]);
    }
    const receipt = JSON.parse(await readFile(report.receipt_path, "utf8"));
    assert.equal(receipt.overall_status, "partial-passed");
    assert.equal(receipt.summary.not_run, 1);
  });
}

test("source runner preserves explicit worker override and reports the effective value", async (t) => {
  const tmp = await createTempDir();
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const env = { VITEST_MAX_WORKERS: "3", CUSTOM_SETTING: "keep" };
  const report = await runCoreRegressions({ mode: "source", checks: ["desktop-checks"], outputRoot: tmp }, {
    env,
    executor: async (command, args, options) => {
      assert.deepEqual(options.env, env);
      return { code: 0, stdout: "", stderr: "", durationMs: 3 };
    },
  });
  assert.equal(report.checks[0].vitest_max_workers, "3");
  assert.deepEqual(env, { VITEST_MAX_WORKERS: "3", CUSTOM_SETTING: "keep" });
});

for (const failPrecommand of [true, false]) {
  test(`partial engine failure records ${failPrecommand ? "pre-command" : "pytest"} timing and fails closed`, async (t) => {
    const tmp = await createTempDir();
    t.after(() => rm(tmp, { recursive: true, force: true }));
    let calls = 0;
    const report = await runCoreRegressions({ mode: "source", checks: ["engine-checks"], outputRoot: tmp }, {
      executor: async () => {
        calls++;
        return { code: failPrecommand || calls === 2 ? 1 : 0, stdout: "", stderr: "failure", durationMs: calls * 5 };
      },
    });
    assert.equal(report.overall_status, "failed");
    assert.equal(report.checks[1].status, "failed");
    assert.equal(report.checks[1].duration_ms, failPrecommand ? 5 : 15);
    assert.equal(report.checks[1].commands.length, failPrecommand ? 1 : 2);
    assert.equal(calls, failPrecommand ? 1 : 2);
    assert.equal(report.summary.failed, 1);
    assert.equal(report.summary.not_run, 1);
  });
}

test("runCoreRegressions rejects invalid or missing mode", async (t) => {
  const tmp = await createTempDir();
  t.after(() => rm(tmp, { recursive: true, force: true }));

  const res1 = await runCoreRegressions({ mode: "invalid", outputRoot: tmp });
  assert.equal(res1.overall_status, "failed");
  assert.match(res1.error, /Invalid or missing --mode/);

  const res2 = await runCoreRegressions({ mode: null, outputRoot: tmp });
  assert.equal(res2.overall_status, "failed");
  assert.match(res2.error, /Invalid or missing --mode/);
});

test("runCoreRegressions in packaged mode rejects missing or invalid --app", async (t) => {
  const tmp = await createTempDir();
  t.after(() => rm(tmp, { recursive: true, force: true }));

  // Missing app
  const res1 = await runCoreRegressions({ mode: "packaged", app: null, outputRoot: tmp });
  assert.equal(res1.overall_status, "failed");
  assert.match(res1.error, /Missing required --app/);

  // Non-existent directory
  const res2 = await runCoreRegressions({ mode: "packaged", app: path.join(tmp, "NonExistent.app"), outputRoot: tmp });
  assert.equal(res2.overall_status, "failed");
  assert.match(res2.error, /missing or inaccessible/);
});

test("verifyBuildIdentities verifies matching and detects mismatching hashes", () => {
  const expected = {
    executableSha256: "aaa",
    workerSha256: "bbb",
    asarSha256: "ccc",
  };

  // Match with executable/worker/application_artifact
  assert.deepEqual(verifyBuildIdentities({
    executable: "aaa",
    worker: "bbb",
    application_artifact: "ccc",
  }, expected), { valid: true });

  // Match with _sha256 suffixes
  assert.deepEqual(verifyBuildIdentities({
    executable_sha256: "aaa",
    worker_sha256: "bbb",
    main_artifact_sha256: "ccc",
  }, expected), { valid: true });

  // Mismatch executable
  const badExe = verifyBuildIdentities({
    executable: "wrong",
    worker: "bbb",
    application_artifact: "ccc",
  }, expected);
  assert.equal(badExe.valid, false);
  assert.match(badExe.reason, /Executable hash mismatch/);

  // Mismatch worker
  const badWorker = verifyBuildIdentities({
    executable: "aaa",
    worker: "wrong",
    application_artifact: "ccc",
  }, expected);
  assert.equal(badWorker.valid, false);
  assert.match(badWorker.reason, /Worker hash mismatch/);

  // Mismatch asar
  const badAsar = verifyBuildIdentities({
    executable: "aaa",
    worker: "bbb",
    application_artifact: "wrong",
  }, expected);
  assert.equal(badAsar.valid, false);
  assert.match(badAsar.reason, /app.asar hash mismatch/);
});

test("runCoreRegressions in source mode handles nonzero command exit gracefully", async (t) => {
  const tmp = await createTempDir();
  t.after(() => rm(tmp, { recursive: true, force: true }));

  // Mock executor that fails on desktop check
  const mockExecutor = async (command, args) => {
    return {
      code: 1,
      stdout: "Mock compile error",
      stderr: "Type error: variable x is undefined",
      durationMs: 42,
    };
  };

  const report = await runCoreRegressions({
    mode: "source",
    outputRoot: tmp,
  }, { executor: mockExecutor });

  assert.equal(report.overall_status, "failed");
  assert.equal(report.summary.failed, 1);
  assert.equal(report.summary.not_run, 1);
  assert.equal(report.checks[0].status, "failed");
  assert.equal(report.checks[1].status, "not-run");
});

test("runCoreRegressions in packaged mode handles nonzero subprocess exit", async (t) => {
  const tmp = await createTempDir();
  t.after(() => rm(tmp, { recursive: true, force: true }));

  // Create fake app structure
  const fakeApp = path.join(tmp, "Fake.app");
  await mkdir(path.join(fakeApp, "Contents", "MacOS"), { recursive: true });
  await mkdir(path.join(fakeApp, "Contents", "Resources", "loci-engine"), { recursive: true });
  await writeFile(path.join(fakeApp, "Contents", "MacOS", "Loci"), "fake-exe");
  await writeFile(path.join(fakeApp, "Contents", "Resources", "loci-engine", "loci-engine"), "fake-worker");
  await writeFile(path.join(fakeApp, "Contents", "Resources", "app.asar"), "fake-asar");

  const mockExecutor = async () => ({
    code: 1,
    stdout: "App crashed on startup",
    stderr: "Error: segmentation fault",
    durationMs: 120,
  });

  const report1 = await runCoreRegressions({
    mode: "packaged",
    app: fakeApp,
    outputRoot: tmp,
  }, { ...macFixtureOptions, executor: mockExecutor, generateFixtures: async () => {} });

  assert.equal(report1.overall_status, "failed");
  assert.equal(report1.summary.failed, 1);
  assert.equal(report1.summary.not_run, 4);
  assert.equal(report1.checks[0].status, "failed");
  assert.match(report1.checks[0].error, /nonzero exit code 1/);
});

test("runCoreRegressions in packaged mode detects missing receipt file", async (t) => {
  const tmp = await createTempDir();
  t.after(() => rm(tmp, { recursive: true, force: true }));

  // Create fake app structure
  const fakeApp = path.join(tmp, "Fake.app");
  await mkdir(path.join(fakeApp, "Contents", "MacOS"), { recursive: true });
  await mkdir(path.join(fakeApp, "Contents", "Resources", "loci-engine"), { recursive: true });
  await writeFile(path.join(fakeApp, "Contents", "MacOS", "Loci"), "fake-exe");
  await writeFile(path.join(fakeApp, "Contents", "Resources", "loci-engine", "loci-engine"), "fake-worker");
  await writeFile(path.join(fakeApp, "Contents", "Resources", "app.asar"), "fake-asar");

  // Exit 0 but write no receipt file
  const mockExecutor = async () => ({
    code: 0,
    stdout: "Finished with zero exit code but no receipt",
    stderr: "",
    durationMs: 100,
  });

  const report = await runCoreRegressions({
    mode: "packaged",
    app: fakeApp,
    outputRoot: tmp,
  }, { ...macFixtureOptions, executor: mockExecutor, generateFixtures: async () => {} });

  assert.equal(report.overall_status, "failed");
  assert.equal(report.summary.failed, 1);
  assert.equal(report.checks[0].status, "failed");
  assert.match(report.checks[0].error, /Receipt qa-report\.json was not found/);
});

test("runCoreRegressions in packaged mode detects mismatched build identities in receipt", async (t) => {
  const tmp = await createTempDir();
  t.after(() => rm(tmp, { recursive: true, force: true }));

  // Create fake app structure
  const fakeApp = path.join(tmp, "Fake.app");
  await mkdir(path.join(fakeApp, "Contents", "MacOS"), { recursive: true });
  await mkdir(path.join(fakeApp, "Contents", "Resources", "loci-engine"), { recursive: true });
  await writeFile(path.join(fakeApp, "Contents", "MacOS", "Loci"), "fake-exe");
  await writeFile(path.join(fakeApp, "Contents", "Resources", "loci-engine", "loci-engine"), "fake-worker");
  await writeFile(path.join(fakeApp, "Contents", "Resources", "app.asar"), "fake-asar");

  // Exit 0 and write a receipt with mismatched hashes
  const mockExecutor = async (cmd, args, opts) => {
    const checkDir = opts.env.LOCI_QA_OUTPUT_ROOT;
    const runDir = path.join(checkDir, "run-1");
    await mkdir(runDir, { recursive: true });
    await writeFile(path.join(runDir, "qa-report.json"), JSON.stringify({
      status: "passed",
      started_at: new Date().toISOString(),
      build: {
        executable: "wrong-executable-hash",
        worker: "wrong-worker-hash",
        application_artifact: "wrong-asar-hash",
      },
    }));
    return { code: 0, stdout: "Success", stderr: "", durationMs: 100 };
  };

  const report = await runCoreRegressions({
    mode: "packaged",
    app: fakeApp,
    outputRoot: tmp,
  }, { ...macFixtureOptions, executor: mockExecutor, generateFixtures: async () => {} });

  assert.equal(report.overall_status, "failed");
  assert.equal(report.summary.failed, 1);
  assert.equal(report.checks[0].status, "failed");
  assert.match(report.checks[0].error, /Build identity mismatch in receipt/);
});

test("runCoreRegressions in source mode passes when all commands exit 0", async (t) => {
  const tmp = await createTempDir();
  t.after(() => rm(tmp, { recursive: true, force: true }));

  const executed = [];
  const mockExecutor = async (command, args) => {
    executed.push(`${command} ${args.join(" ")}`);
    return { code: 0, stdout: "Passed", stderr: "", durationMs: 15 };
  };

  const report = await runCoreRegressions({
    mode: "source",
    outputRoot: tmp,
  }, { executor: mockExecutor });

  assert.equal(report.overall_status, "passed");
  assert.equal(report.summary.passed, 2);
  assert.equal(report.summary.failed, 0);
  assert.equal(report.summary.not_run, 0);
  assert.equal(executed.length, 3); // 1 desktop check + 1 precommand + 1 engine test
  assert.equal(report.scope, "full");
  assert.deepEqual(report.requested_checks, ["desktop-checks", "engine-checks"]);
  assert.equal(report.checks[1].duration_ms, 30); // Ruff and Pytest both count
});

test("runCoreRegressions in packaged mode passes when all journeys generate matching receipts", async (t) => {
  const tmp = await createTempDir();
  t.after(() => rm(tmp, { recursive: true, force: true }));

  // Create fake app structure
  const fakeApp = path.join(tmp, "Fake.app");
  await mkdir(path.join(fakeApp, "Contents", "MacOS"), { recursive: true });
  await mkdir(path.join(fakeApp, "Contents", "Resources", "loci-engine"), { recursive: true });
  await writeFile(path.join(fakeApp, "Contents", "MacOS", "Loci"), "fake-exe");
  await writeFile(path.join(fakeApp, "Contents", "Resources", "loci-engine", "loci-engine"), "fake-worker");
  await writeFile(path.join(fakeApp, "Contents", "Resources", "app.asar"), "fake-asar");

  const appVerification = await verifyAppBundle(fakeApp, macFixtureOptions);
  assert.equal(appVerification.valid, true);

  const mockExecutor = async (cmd, args, opts) => {
    const checkDir = opts.env.LOCI_QA_OUTPUT_ROOT;
    const runDir = path.join(checkDir, "run-1");
    await mkdir(runDir, { recursive: true });

    let filename = "qa-report.json";
    if (args[0].includes("workbench-refresh")) filename = "workbench-refresh-receipt.json";
    if (args[0].includes("field-assay")) filename = "qa-receipt.json";
    if (args[0].includes("external-label-adoption")) filename = "external-label-adoption-receipt.json";
    if (args[0].includes("correction-effect")) filename = "correction-effect-receipt.json";

    await writeFile(path.join(runDir, filename), JSON.stringify({
      status: "passed",
      started_at: new Date().toISOString(),
      build: {
        executable: appVerification.identities.executableSha256,
        worker: appVerification.identities.workerSha256,
        application_artifact: appVerification.identities.asarSha256,
        executable_sha256: appVerification.identities.executableSha256,
        worker_sha256: appVerification.identities.workerSha256,
        main_artifact_sha256: appVerification.identities.asarSha256,
      },
      identities: {
        executable_sha256: appVerification.identities.executableSha256,
        worker_sha256: appVerification.identities.workerSha256,
        main_artifact_sha256: appVerification.identities.asarSha256,
      },
      assertions: { ok: true },
    }));

    return { code: 0, stdout: "Journey passed", stderr: "", durationMs: 200 };
  };

  const report = await runCoreRegressions({
    mode: "packaged",
    app: fakeApp,
    outputRoot: tmp,
  }, { ...macFixtureOptions, executor: mockExecutor, generateFixtures: async () => {} });

  assert.equal(report.overall_status, "passed");
  assert.equal(report.summary.passed, 5);
  assert.equal(report.summary.failed, 0);
  assert.equal(report.summary.not_run, 0);
  assert.deepEqual(report.checks.map(check => check.id), [
    "journey-1-workbench", "journey-2-refresh", "journey-3-field-assay", "journey-4-external-labels",
    "journey-5-correction-effect",
  ]);
  assert.match(report.checks[3].receipt_path, /external-label-adoption-receipt\.json$/);
  assert.match(report.checks[4].receipt_path, /correction-effect-receipt\.json$/);
});

for (const failure of ["missing", "identity-mismatched"]) {
  test(`fourth external-label journey fails closed for a ${failure} receipt after three passing journeys`, async (t) => {
    const tmp = await createTempDir();
    t.after(() => rm(tmp, { recursive: true, force: true }));
    const fakeApp = path.join(tmp, "Fake.app");
    await mkdir(path.join(fakeApp, "Contents/MacOS"), { recursive: true });
    await mkdir(path.join(fakeApp, "Contents/Resources/loci-engine"), { recursive: true });
    await writeFile(path.join(fakeApp, "Contents/MacOS/Loci"), "fake-exe");
    await writeFile(path.join(fakeApp, "Contents/Resources/loci-engine/loci-engine"), "fake-worker");
    await writeFile(path.join(fakeApp, "Contents/Resources/app.asar"), "fake-asar");
    const appVerification = await verifyAppBundle(fakeApp, macFixtureOptions);
    const invoked = [];
    const mockExecutor = async (command, args, options) => {
      assert.equal(command, "node");
      const script = path.basename(args[0]);
      invoked.push(script);
      const external = script === "external-label-adoption.qa.mjs";
      if (!(external && failure === "missing")) {
        const filename = {
          "research-workbench.qa.mjs": "qa-report.json",
          "workbench-refresh.qa.mjs": "workbench-refresh-receipt.json",
          "field-assay-workflow.qa.mjs": "qa-receipt.json",
          "external-label-adoption.qa.mjs": "external-label-adoption-receipt.json",
        }[script];
        assert.ok(filename, "Unexpected packaged journey");
        await writeFile(path.join(options.env.LOCI_QA_OUTPUT_ROOT, filename), JSON.stringify({
          status: "passed", started_at: new Date().toISOString(),
          build: {
            executable_sha256: appVerification.identities.executableSha256,
            worker_sha256: external ? "another-worker" : appVerification.identities.workerSha256,
            asar_sha256: appVerification.identities.asarSha256,
          },
          assertions: { synthetic_numerical_and_privacy_checks: true },
        }));
      }
      return { code: 0, stdout: "Mock journey", stderr: "", durationMs: 1 };
    };
    const report = await runCoreRegressions({ mode: "packaged", app: fakeApp, outputRoot: tmp },
      { ...macFixtureOptions, executor: mockExecutor, generateFixtures: async () => {} });
    assert.equal(invoked.length, 4);
    assert.equal(invoked[3], "external-label-adoption.qa.mjs");
    assert.equal(report.overall_status, "failed");
    assert.equal(report.summary.total, 5);
    assert.equal(report.summary.passed, 3);
    assert.equal(report.summary.failed, 1);
    assert.deepEqual(report.checks.map(check => check.status), ["passed", "passed", "passed", "failed", "not-run"]);
    assert.equal(report.checks[3].id, "journey-4-external-labels");
    assert.match(report.checks[3].error, failure === "missing"
      ? /Receipt external-label-adoption-receipt\.json was not found/
      : /Build identity mismatch in receipt: Worker hash mismatch/);
  });
}

for (const failure of ["missing", "identity-mismatched", "assertion-failed", "stale"]) {
  test(`fifth correction-effect journey fails closed for a ${failure} receipt after four passing journeys`, async (t) => {
    const tmp = await createTempDir();
    t.after(() => rm(tmp, { recursive: true, force: true }));
    const fakeApp = path.join(tmp, "Fake.app");
    await mkdir(path.join(fakeApp, "Contents/MacOS"), { recursive: true });
    await mkdir(path.join(fakeApp, "Contents/Resources/loci-engine"), { recursive: true });
    await writeFile(path.join(fakeApp, "Contents/MacOS/Loci"), "fake-exe");
    await writeFile(path.join(fakeApp, "Contents/Resources/loci-engine/loci-engine"), "fake-worker");
    await writeFile(path.join(fakeApp, "Contents/Resources/app.asar"), "fake-asar");
    const verification = await verifyAppBundle(fakeApp, macFixtureOptions);
    const invoked = [];
    const mockExecutor = async (command, args, options) => {
      assert.equal(command, "node");
      const script = path.basename(args[0]);
      invoked.push(script);
      const correction = script === "correction-effect.qa.mjs";
      if (!(correction && failure === "missing")) {
        const filename = {
          "research-workbench.qa.mjs": "qa-report.json",
          "workbench-refresh.qa.mjs": "workbench-refresh-receipt.json",
          "field-assay-workflow.qa.mjs": "qa-receipt.json",
          "external-label-adoption.qa.mjs": "external-label-adoption-receipt.json",
          "correction-effect.qa.mjs": "correction-effect-receipt.json",
        }[script];
        assert.ok(filename, "Unexpected packaged journey");
        await writeFile(path.join(options.env.LOCI_QA_OUTPUT_ROOT, filename), JSON.stringify({
          status: "passed", started_at: correction && failure === "stale" ? "2000-01-01T00:00:00Z" : new Date().toISOString(),
          build: {
            executable_sha256: verification.identities.executableSha256,
            worker_sha256: correction && failure === "identity-mismatched" ? "another-worker" : verification.identities.workerSha256,
            asar_sha256: verification.identities.asarSha256,
          },
          assertions: { independent_paired_oracle: !(correction && failure === "assertion-failed") },
        }));
      }
      return { code: 0, stdout: "Mock journey", stderr: "", durationMs: 1 };
    };
    const report = await runCoreRegressions({ mode: "packaged", app: fakeApp, outputRoot: tmp },
      { ...macFixtureOptions, executor: mockExecutor, generateFixtures: async () => {} });
    assert.equal(invoked.length, 5);
    assert.equal(invoked[4], "correction-effect.qa.mjs");
    assert.equal(report.overall_status, "failed");
    assert.equal(report.summary.total, 5);
    assert.equal(report.summary.passed, 4);
    assert.equal(report.summary.failed, 1);
    assert.deepEqual(report.checks.map(check => check.status), ["passed", "passed", "passed", "passed", "failed"]);
    assert.equal(report.checks[4].id, "journey-5-correction-effect");
    assert.match(report.checks[4].error, {
      missing: /Receipt correction-effect-receipt\.json was not found/,
      "identity-mismatched": /Build identity mismatch in receipt: Worker hash mismatch/,
      "assertion-failed": /Receipt explicitly recorded failure/,
      stale: /Stale or invalid receipt timestamp/,
    }[failure]);
  });
}

test("packaged runner fails closed on malformed JSON, invalid started_at, and non-passed status while allowing omitted field-assay status", async (t) => {
  const tmp = await createTempDir();
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const fakeApp = path.join(tmp, "Fake.app");
  await mkdir(path.join(fakeApp, "Contents/MacOS"), { recursive: true });
  await mkdir(path.join(fakeApp, "Contents/Resources/loci-engine"), { recursive: true });
  await writeFile(path.join(fakeApp, "Contents/MacOS/Loci"), "fake-exe");
  await writeFile(path.join(fakeApp, "Contents/Resources/loci-engine/loci-engine"), "fake-worker");
  await writeFile(path.join(fakeApp, "Contents/Resources/app.asar"), "fake-asar");
  const v = await verifyAppBundle(fakeApp, macFixtureOptions);
  const validBuild = {
    executable_sha256: v.identities.executableSha256,
    worker_sha256: v.identities.workerSha256,
    asar_sha256: v.identities.asarSha256,
  };

  for (const mode of ["malformed", "bad-date", "running-status", "missing-status"]) {
    const outDir = path.join(tmp, `out-${mode}`);
    const report = await runCoreRegressions({ mode: "packaged", app: fakeApp, outputRoot: outDir }, {
      ...macFixtureOptions,
      generateFixtures: async () => {},
      executor: async (_cmd, _args, opts) => {
        const dest = path.join(opts.env.LOCI_QA_OUTPUT_ROOT, "qa-report.json");
        if (mode === "malformed") {
          await writeFile(dest, "{not valid json");
        } else if (mode === "bad-date") {
          await writeFile(dest, JSON.stringify({ status: "passed", started_at: "not-a-date", build: validBuild }));
        } else if (mode === "running-status") {
          await writeFile(dest, JSON.stringify({ status: "running", started_at: new Date().toISOString(), build: validBuild }));
        } else {
          await writeFile(dest, JSON.stringify({ started_at: new Date().toISOString(), build: validBuild }));
        }
        return { code: 0, stdout: "", stderr: "", durationMs: 1 };
      },
    });
    assert.equal(report.overall_status, "failed");
    assert.equal(report.checks[0].status, "failed");
    if (mode === "malformed") assert.match(report.checks[0].error, /Malformed JSON/);
    else if (mode === "bad-date") assert.match(report.checks[0].error, /Stale or invalid receipt timestamp/);
    else if (mode === "running-status") assert.match(report.checks[0].error, /status=running/);
    else assert.match(report.checks[0].error, /status=undefined/);
  }

  // Field-assay without status AND without required assertion evidence must fail closed.
  const incompleteFieldOut = path.join(tmp, "out-incomplete-field");
  const incompleteFieldReport = await runCoreRegressions(
    { mode: "packaged", app: fakeApp, outputRoot: incompleteFieldOut },
    {
      ...macFixtureOptions,
      generateFixtures: async () => {},
      executor: async (_cmd, args, opts) => {
        const script = path.basename(args[0]);
        const filename = {
          "research-workbench.qa.mjs": "qa-report.json",
          "workbench-refresh.qa.mjs": "workbench-refresh-receipt.json",
          "field-assay-workflow.qa.mjs": "qa-receipt.json",
          "external-label-adoption.qa.mjs": "external-label-adoption-receipt.json",
          "correction-effect.qa.mjs": "correction-effect-receipt.json",
        }[script];
        const payload = script === "field-assay-workflow.qa.mjs"
          ? { started_at: new Date().toISOString(), build: validBuild, assertions: { manual_count: 1 } }
          : { status: "passed", started_at: new Date().toISOString(), build: validBuild, assertions: { ok: true } };
        await writeFile(path.join(opts.env.LOCI_QA_OUTPUT_ROOT, filename), JSON.stringify(payload));
        return { code: 0, stdout: "", stderr: "", durationMs: 1 };
      },
    },
  );
  assert.equal(incompleteFieldReport.overall_status, "failed");
  assert.equal(incompleteFieldReport.checks[2].status, "failed");
  assert.match(incompleteFieldReport.checks[2].error, /lacked required passing assertion evidence/);

  // Verify omitted status on a complete field-assay receipt passes.
  const okOut = path.join(tmp, "out-ok");
  const okReport = await runCoreRegressions({ mode: "packaged", app: fakeApp, outputRoot: okOut }, {
    ...macFixtureOptions,
    generateFixtures: async () => {},
    executor: async (_cmd, args, opts) => {
      const script = path.basename(args[0]);
      const filename = {
        "research-workbench.qa.mjs": "qa-report.json",
        "workbench-refresh.qa.mjs": "workbench-refresh-receipt.json",
        "field-assay-workflow.qa.mjs": "qa-receipt.json",
        "external-label-adoption.qa.mjs": "external-label-adoption-receipt.json",
        "correction-effect.qa.mjs": "correction-effect-receipt.json",
      }[script];
      const payload = script === "field-assay-workflow.qa.mjs"
        ? {
            started_at: new Date().toISOString(),
            build: validBuild,
            assertions: {
              immutable_result_second_read_equal: true,
              source_and_build_bytes_unchanged: true,
              no_visible_analysis_or_source_view_error: true,
              reviewed_adoption: { result_id: "a".repeat(32), revision_hash: "b".repeat(64) },
            },
          }
        : { status: "passed", started_at: new Date().toISOString(), build: validBuild, assertions: { ok: true } };
      await writeFile(path.join(opts.env.LOCI_QA_OUTPUT_ROOT, filename), JSON.stringify(payload));
      return { code: 0, stdout: "", stderr: "", durationMs: 1 };
    },
  });
  assert.equal(okReport.overall_status, "passed");
});

async function createSimulatedWindowsInstall(rootDir, version = "app-0.2.0") {
  const versionDir = path.join(rootDir, version);
  await mkdir(path.join(versionDir, "resources", "loci-engine"), { recursive: true });
  await writeFile(path.join(versionDir, "Loci.exe"), "simulated-windows-loci-exe");
  await writeFile(path.join(versionDir, "resources", "loci-engine", "loci-engine.exe"), "simulated-windows-worker-exe");
  await writeFile(path.join(versionDir, "resources", "app.asar"), "simulated-windows-app-asar");
  return versionDir;
}

test("verifyAppBundle validates a simulated Windows x64 installed version directory and rejects invalid layouts", async (t) => {
  const tmp = await createTempDir();
  t.after(() => rm(tmp, { recursive: true, force: true }));

  const winApp = await createSimulatedWindowsInstall(tmp);
  const valid = await verifyAppBundle(winApp, { platform: "win32", arch: "x64" });
  assert.equal(valid.valid, true);
  assert.equal(valid.platform, "win32");
  assert.equal(valid.arch, "x64");
  assert.equal(valid.paths.executable, path.join(winApp, "Loci.exe"));
  assert.equal(valid.paths.worker, path.join(winApp, "resources", "loci-engine", "loci-engine.exe"));
  assert.equal(valid.paths.asar, path.join(winApp, "resources", "app.asar"));
  assert.equal(valid.identities.executableSha256, await fileSha256(valid.paths.executable));
  assert.equal(valid.identities.workerSha256, await fileSha256(valid.paths.worker));
  assert.equal(valid.identities.asarSha256, await fileSha256(valid.paths.asar));

  // Cross-platform mismatch must fail closed.
  const wrongAsMac = await verifyAppBundle(winApp, macFixtureOptions);
  assert.equal(wrongAsMac.valid, false);
  assert.match(wrongAsMac.error, /Contents[\\/]MacOS[\\/]Loci/);

  // Squirrel top-level stub directory (without resources/app.asar and worker) must fail closed.
  const stubDir = path.join(tmp, "LocalAppData-Loci");
  await mkdir(stubDir, { recursive: true });
  await writeFile(path.join(stubDir, "Loci.exe"), "squirrel-stub");
  await writeFile(path.join(stubDir, "Update.exe"), "squirrel-updater");
  const stubResult = await verifyAppBundle(stubDir, { platform: "win32", arch: "x64" });
  assert.equal(stubResult.valid, false);
  assert.match(stubResult.error, /missing or inaccessible/);

  // Non-file component must fail closed.
  const dirComponent = path.join(tmp, "BadWinApp");
  await mkdir(path.join(dirComponent, "Loci.exe"), { recursive: true });
  await mkdir(path.join(dirComponent, "resources", "loci-engine"), { recursive: true });
  await writeFile(path.join(dirComponent, "resources", "loci-engine", "loci-engine.exe"), "worker");
  await writeFile(path.join(dirComponent, "resources", "app.asar"), "asar");
  const dirResult = await verifyAppBundle(dirComponent, { platform: "win32", arch: "x64" });
  assert.equal(dirResult.valid, false);
  assert.match(dirResult.error, /is not a file/);

  // Non-x64 Windows and unsupported platforms must fail closed.
  const armWin = await verifyAppBundle(winApp, { platform: "win32", arch: "arm64" });
  assert.equal(armWin.valid, false);
  assert.match(armWin.error, /Windows x64/);

  const linux = await verifyAppBundle(winApp, { platform: "linux", arch: "x64" });
  assert.equal(linux.valid, false);
  assert.match(linux.error, /macOS and Windows x64 only/);
});

test("runCoreRegressions runs all five packaged journeys against a simulated Windows x64 install with isolated env, dev Python, and deterministic receipt SHA-256", async (t) => {
  const tmp = await createTempDir();
  t.after(() => rm(tmp, { recursive: true, force: true }));

  const winApp = await createSimulatedWindowsInstall(tmp);
  const outRoot = path.join(tmp, "qa-out");
  const appVerification = await verifyAppBundle(winApp, { platform: "win32", arch: "x64" });
  assert.equal(appVerification.valid, true);

  const calls = [];
  const receiptFiles = {
    "research-workbench.qa.mjs": "qa-report.json",
    "workbench-refresh.qa.mjs": "workbench-refresh-receipt.json",
    "field-assay-workflow.qa.mjs": "qa-receipt.json",
    "external-label-adoption.qa.mjs": "external-label-adoption-receipt.json",
    "correction-effect.qa.mjs": "correction-effect-receipt.json",
  };

  const mockExecutor = async (command, args, opts) => {
    calls.push({ command, args, env: opts.env });
    if (args[0].endsWith("create_research_qa_fixtures.py")) {
      const rootIdx = args.indexOf("--root");
      assert.ok(rootIdx >= 0);
      await writeFile(path.join(args[rootIdx + 1], "manifest.json"), JSON.stringify({ schema: "loci.research-qa-fixtures/v1" }));
      return { code: 0, stdout: "{}", stderr: "", durationMs: 5 };
    }
    assert.equal(command, "node");
    const script = path.basename(args[0]);
    const filename = receiptFiles[script];
    assert.ok(filename, `Unexpected journey script: ${script}`);
    const checkDir = opts.env.LOCI_QA_OUTPUT_ROOT;
    const runDir = path.join(checkDir, "run-win-x64");
    await mkdir(runDir, { recursive: true });
    await writeFile(path.join(runDir, filename), JSON.stringify({
      status: "passed",
      platform: "win32",
      arch: "x64",
      started_at: new Date().toISOString(),
      build: {
        executable_sha256: appVerification.identities.executableSha256,
        worker_sha256: appVerification.identities.workerSha256,
        asar_sha256: appVerification.identities.asarSha256,
      },
      assertions: { ok: true },
    }, null, 2) + "\n");
    return { code: 0, stdout: "Windows journey passed", stderr: "", durationMs: 12 };
  };

  const report = await runCoreRegressions(
    { mode: "packaged", app: winApp, outputRoot: outRoot },
    {
      platform: "win32",
      arch: "x64",
      env: {
        PATH: "C:\\Windows\\System32",
        ELECTRON_RUN_AS_NODE: "1",
        LOCI_QA_APP: "C:\\stale\\other-app",
        AppData: "C:\\host\\Roaming",
        LOCALAPPDATA: "C:\\host\\Local",
        UserProfile: "C:\\host",
        LOCI_QA_DEV: "1",
      },
      executor: mockExecutor,
    },
  );

  assert.equal(report.overall_status, "passed");
  assert.equal(report.platform, "win32");
  assert.equal(report.arch, "x64");
  assert.equal(report.summary.passed, 5);
  assert.equal(report.summary.failed, 0);
  assert.equal(report.prerequisites.app.paths.executable, path.join(winApp, "Loci.exe"));
  assert.equal(report.prerequisites.app.paths.worker, path.join(winApp, "resources", "loci-engine", "loci-engine.exe"));
  assert.equal(report.prerequisites.app.paths.asar, path.join(winApp, "resources", "app.asar"));

  // First call generates Journey 1 fixtures with Windows dev venv Python.
  assert.equal(calls.length, 6);
  assert.match(calls[0].command, /engine[\\/]\.venv[\\/]Scripts[\\/]python\.exe$/);
  assert.equal(calls[0].env.PYTHONUTF8, "1");
  assert.equal(calls[0].env.PYTHONDONTWRITEBYTECODE, "1");

  // Every journey receives isolated Windows paths and stripped conflicting env vars.
  const journeyCalls = calls.slice(1);
  assert.equal(journeyCalls.length, 5);
  for (const call of journeyCalls) {
    assert.equal(call.env.LOCI_PACKAGED_APP, winApp);
    assert.equal(call.env.LOCI_QA_SKIP_SETUP, "1");
    assert.equal(call.env.ELECTRON_RUN_AS_NODE, undefined);
    assert.equal(call.env.LOCI_QA_APP, undefined);
    assert.equal(call.env.LOCI_QA_DEV, undefined);
    assert.equal(call.env.PYTHONUTF8, "1");
    assert.equal(call.env.PYTHONDONTWRITEBYTECODE, "1");
    assert.equal(call.env.TEMP, path.join(call.env.LOCI_QA_OUTPUT_ROOT, "tmp"));
    assert.equal(call.env.TMPDIR, call.env.TEMP);
    assert.equal(call.env.AppData, undefined);
    assert.equal(call.env.UserProfile, undefined);
    assert.equal(call.env.USERPROFILE, path.join(call.env.LOCI_QA_OUTPUT_ROOT, "home"));
    assert.equal(call.env.HOME, call.env.USERPROFILE);
    assert.equal(call.env.APPDATA, path.join(call.env.HOME, "Roaming"));
    assert.equal(call.env.LOCALAPPDATA, path.join(call.env.HOME, "Local"));
    assert.equal(call.env.TMP, path.join(call.env.LOCI_QA_OUTPUT_ROOT, "tmp"));
    assert.equal(call.env.XDG_CACHE_HOME, path.join(call.env.LOCI_QA_OUTPUT_ROOT, "cache"));
    assert.equal(call.env.LOCI_MODEL_HOME, path.join(call.env.LOCI_QA_OUTPUT_ROOT, "models"));
  }

  // Deterministic receipt SHA-256 verification on both core receipt and journey receipts.
  assert.match(report.receipt_sha256, /^[0-9a-f]{64}$/);
  const persisted = JSON.parse(await readFile(report.receipt_path, "utf8"));
  assert.equal(persisted.receipt_sha256, report.receipt_sha256);
  assert.equal(computeReceiptSha256(persisted), report.receipt_sha256);
  // Key reordering must not change deterministic receipt SHA-256.
  const reordered = Object.fromEntries(Object.entries(persisted).reverse());
  assert.equal(computeReceiptSha256(reordered), report.receipt_sha256);
  for (const check of report.checks) {
    assert.match(check.receipt_sha256, /^[0-9a-f]{64}$/);
    assert.equal(check.receipt_sha256, await fileSha256(check.receipt_path));
  }
});

test("runCoreRegressions fails closed when packaged output root is inside the installed app or tracked checkout", async (t) => {
  const tmp = await createTempDir();
  t.after(() => rm(tmp, { recursive: true, force: true }));

  const winApp = await createSimulatedWindowsInstall(tmp);
  const insideApp = path.join(winApp, "qa-output");
  const reportInsideApp = await runCoreRegressions(
    { mode: "packaged", app: winApp, outputRoot: insideApp },
    {
      platform: "win32",
      arch: "x64",
      executor: async () => assert.fail("Must not execute when outputRoot is inside app"),
    },
  );
  assert.equal(reportInsideApp.overall_status, "failed");
  assert.equal(reportInsideApp.prerequisites.output_root.status, "missing");
  assert.match(reportInsideApp.error, /isolated outside the packaged application/);

  const fakeRepo = path.join(tmp, "repo");
  await mkdir(fakeRepo, { recursive: true });
  const insideTracked = path.join(fakeRepo, "desktop", "qa-output");
  const reportTracked = await runCoreRegressions(
    { mode: "packaged", app: winApp, outputRoot: insideTracked },
    {
      platform: "win32",
      arch: "x64",
      projectRoot: fakeRepo,
      executor: async () => assert.fail("Must not execute when outputRoot is inside tracked repo"),
    },
  );
  assert.equal(reportTracked.overall_status, "failed");
  assert.equal(reportTracked.prerequisites.output_root.status, "missing");
  assert.match(reportTracked.error, /outside the repository or under \.loci/);
});

test("Windows spawn entrypoints, dev Python, runtime layouts, shortcuts, and path isolation work deterministically", async () => {
  // Windows spawn entrypoints avoid shell:true (DEP0190) and route npm/.cmd through cmd.exe /d /s /c.
  const npmWin = resolveSpawnInvocation("npm", ["run", "check"], {
    platform: "win32",
    env: { ComSpec: "C:\\Windows\\System32\\cmd.exe" },
  });
  assert.equal(npmWin.command, "C:\\Windows\\System32\\cmd.exe");
  assert.deepEqual(npmWin.args, ["/d", "/s", "/c", '"npm.cmd run check"']);
  assert.deepEqual(npmWin.spawnOptions, { windowsHide: true, windowsVerbatimArguments: true });

  const spacedCmd = resolveSpawnInvocation("C:\\Program Files\\nodejs\\npm.cmd", ["run", "check"], {
    platform: "win32",
    env: {},
  });
  assert.equal(spacedCmd.command, "cmd.exe");
  assert.deepEqual(spacedCmd.args, ["/d", "/s", "/c", '""C:\\Program Files\\nodejs\\npm.cmd" run check"']);

  assert.throws(
    () => resolveSpawnInvocation("npm", ["run", "check & calc"], { platform: "win32" }),
    /Unsafe character/,
  );

  const uvWin = resolveSpawnInvocation("uv", ["run", "pytest"], { platform: "win32" });
  assert.equal(uvWin.command, "uv.exe");
  assert.deepEqual(uvWin.spawnOptions, { windowsHide: true });

  const nodeWin = resolveSpawnInvocation("node", ["script.mjs"], {
    platform: "win32",
    execPath: "C:\\Program Files\\nodejs\\node.exe",
  });
  assert.equal(nodeWin.command, "C:\\Program Files\\nodejs\\node.exe");
  assert.deepEqual(nodeWin.spawnOptions, { windowsHide: true });

  const nodeWinFallback = resolveSpawnInvocation("node", ["script.mjs"], {
    platform: "win32",
    execPath: "/usr/local/bin/node",
  });
  assert.equal(nodeWinFallback.command, "node.exe");

  const macNpm = resolveSpawnInvocation("npm", ["run", "check"], { platform: "darwin" });
  assert.deepEqual(macNpm, { command: "npm", args: ["run", "check"], spawnOptions: {} });

  // Dev Python and runtime layouts on Windows and macOS.
  assert.equal(
    resolveDevPython("C:\\Loci", { platform: "win32", env: {}, pathApi: path.win32 }),
    "C:\\Loci\\engine\\.venv\\Scripts\\python.exe",
  );
  assert.equal(
    resolveDevPython("C:\\Loci", { platform: "win32", env: { LOCI_QA_PYTHON: "D:\\py\\python.exe" }, pathApi: path.win32 }),
    "D:\\py\\python.exe",
  );
  assert.equal(
    resolveDevPython("/repo", { platform: "darwin", env: {}, pathApi: path.posix }),
    "/repo/engine/.venv/bin/python",
  );

  const winPackaged = resolvePackagedAppLayout("C:\\Users\\qa\\AppData\\Local\\Loci\\app-0.2.0", {
    platform: "win32",
    arch: "x64",
    pathApi: path.win32,
  });
  assert.equal(winPackaged.executable, "C:\\Users\\qa\\AppData\\Local\\Loci\\app-0.2.0\\Loci.exe");
  assert.equal(winPackaged.worker, "C:\\Users\\qa\\AppData\\Local\\Loci\\app-0.2.0\\resources\\loci-engine\\loci-engine.exe");
  assert.equal(winPackaged.asar, "C:\\Users\\qa\\AppData\\Local\\Loci\\app-0.2.0\\resources\\app.asar");

  const winDev = resolveQaRuntimeLayout({
    projectRoot: "C:\\Loci",
    desktopRoot: "C:\\Loci\\desktop",
    packagedApp: null,
    platform: "win32",
    arch: "x64",
    env: {},
    pathApi: path.win32,
  });
  assert.equal(winDev.executable, "C:\\Loci\\desktop\\node_modules\\electron\\dist\\electron.exe");
  assert.equal(winDev.worker, "C:\\Loci\\engine\\.venv\\Scripts\\python.exe");
  assert.equal(winDev.mainArtifact, "C:\\Loci\\desktop\\.vite\\build\\main.cjs");

  // Shortcuts, labels, env cleanup, and background window guard without app.hide on Windows.
  assert.equal(primaryModifierKey("darwin"), "Meta");
  assert.equal(primaryModifierKey("win32"), "Control");
  assert.equal(qaPlatformLabel("darwin", "arm64"), "macOS");
  assert.equal(qaPlatformLabel("win32", "x64"), "Windows x64");

  const origEnv = { ELECTRON_RUN_AS_NODE: "1", KEEP: "yes" };
  const cleanEnv = prepareElectronLaunchEnv(origEnv);
  assert.equal(cleanEnv.ELECTRON_RUN_AS_NODE, undefined);
  assert.equal(cleanEnv.KEEP, "yes");
  assert.equal(origEnv.ELECTRON_RUN_AS_NODE, "1");

  let blurCount = 0;
  let hideCount = 0;
  const fakeWinAppHandle = {
    async evaluate(fn) {
      fn({
        app: {}, // Windows Electron has no app.hide()
        BrowserWindow: { getAllWindows: () => [{ setFocusable() {}, blur() { blurCount++; } }] },
      });
    },
  };
  await applyBackgroundQaWindow(fakeWinAppHandle, { LOCI_QA_BACKGROUND: "1" });
  assert.equal(blurCount, 1);
  const fakeMacAppHandle = {
    async evaluate(fn) {
      fn({
        app: { hide() { hideCount++; } },
        BrowserWindow: { getAllWindows: () => [{ setFocusable() {}, blur() { blurCount++; } }] },
      });
    },
  };
  await applyBackgroundQaWindow(fakeMacAppHandle, { LOCI_QA_BACKGROUND: "1" });
  assert.equal(blurCount, 2);
  assert.equal(hideCount, 1);

  // Cross-drive and case-insensitive Windows path isolation + direct execution guard.
  assert.equal(isIsolatedEvidencePath("C:\\Loci", "D:\\Loci-QA\\run-01", { platform: "win32", pathApi: path.win32 }), true);
  assert.equal(isIsolatedEvidencePath("C:\\Loci", "c:\\loci\\.loci\\evidence\\run-01", { platform: "win32", pathApi: path.win32 }), true);
  assert.equal(isIsolatedEvidencePath("C:\\Loci", "c:\\loci\\desktop\\out", { platform: "win32", pathApi: path.win32 }), false);
  assert.equal(isIsolatedEvidencePath("C:\\Loci", "C:\\Loci\\.loci-other\\out", { platform: "win32", pathApi: path.win32 }), false);
  assert.equal(isPathInside("C:\\Users\\qa\\AppData\\Local\\Loci\\app-0.2.0", "c:\\users\\qa\\appdata\\local\\loci\\app-0.2.0\\out", { platform: "win32", pathApi: path.win32 }), true);
  assert.equal(
    isDirectExecution(
      "c:\\Loci\\scripts\\run-core-regressions.mjs",
      "file:///C:/Loci/scripts/run-core-regressions.mjs",
      { platform: "win32", pathApi: path.win32 },
    ),
    true,
  );
});

test("managed CPU download sizes account for every wheel on the selected host", async () => {
  for (const [platform, host, base] of [
    ["darwin", "macos-arm64", 20_839_135 + 17_757_178],
    ["win32", "windows-x64", 23_572_531 + 21_843_913],
  ]) {
    for (const profile of ["stardist", "spotiflow", "plantseg"]) {
      const file = new URL(`../../engine/src/loci_engine/${profile}-${host}.txt`, import.meta.url);
      const lock = await readFile(file, "utf8");
      const sizes = Array.from(lock.matchAll(/# (\d+) https:\/\//g), match => Number(match[1]));
      assert.ok(sizes.length > 0);
      assert.equal(optionalRuntimeBytes(profile, { platform }), sizes.reduce((a, b) => a + b, base));
    }
  }
});
