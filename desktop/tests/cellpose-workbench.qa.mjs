import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, promises as fs } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

import {
  applyBackgroundQaWindow,
  isDirectExecution,
  qaPlatformLabel,
} from "../../scripts/packaged-qa-platform.mjs";
import {
  buildIsolatedQaEnv,
  buildNumericVerificationScript,
  planIsolatedQaDirectories,
  resolveCellposeQaConfig,
  resolveInstalledAppLayout,
  validateBundledWorkerCellposeStatus,
  validateCellposeResultRecord,
  validateExportedBundleMetadata,
  validateIsolatedOutputRoot,
  verifyWindowsCudaReceipt,
} from "./cellpose-workbench-qa-helpers.mjs";
import {
  fileMenuAction,
  savedStudyLabel,
  selectResultSection,
  selectWorkbenchTool,
  setSelectionField,
} from "./workbench-qa-helpers.mjs";

// A bounded learned-model journey uses the source receipt or explicit pins and device.
// Each device has its own pinned label reference; this is not CPU/MPS/CUDA equality.
const run = promisify(execFile);
const desktopRoot = path.resolve(import.meta.dirname, "..");
const projectRoot = path.resolve(desktopRoot, "..");

async function sha(file) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

async function assertPlainFile(file, label) {
  const stat = await fs.lstat(file);
  assert.equal(stat.isSymbolicLink(), false, `${label} must not be a symlink: ${file}`);
  assert.equal(stat.isFile(), true, `${label} must be a regular file: ${file}`);
  return stat;
}

async function workerRpc(workerPath, method, params, env) {
  const pending = run(workerPath, [], {
    windowsHide: true,
    timeout: 60_000,
    maxBuffer: 4 * 1024 * 1024,
    env,
  });
  pending.child.stdin.on("error", () => {});
  pending.child.stdin.end(`${JSON.stringify({ id: method, method, params })}\n`);
  const { stdout } = await pending;
  const line = stdout.trim().split(/\r?\n/u).filter(Boolean).at(-1);
  assert.ok(line, `Bundled worker returned empty output for ${method}`);
  const response = JSON.parse(line);
  assert.equal(response.id, method, `Unexpected worker RPC id for ${method}`);
  assert.ok(response.result && !response.error, `Bundled worker ${method} failed: ${JSON.stringify(response.error)}`);
  return response.result;
}

async function probeBundledWorker(layout, dirs, config, baseEnv, profile, expectReady) {
  const workerEnv = buildIsolatedQaEnv(baseEnv, dirs, {
    platform: config.platform,
    target: "worker",
    profile,
  });
  const health = await workerRpc(layout.worker, "health", {}, workerEnv);
  assert.equal(health.status, "ready", "Bundled packaged worker health check failed");
  const status = await workerRpc(
    layout.worker,
    "cellpose_status",
    { profile_id: config.expectedProfile },
    workerEnv,
  );
  // A new Windows profile must start with neither weights nor a CUDA install.
  const beforeGpuSetup = config.platform === "win32" && config.expectedDevice === "cuda" && !expectReady;
  if (beforeGpuSetup) assert.equal(status.devices?.cuda, false);
  const modelHome = profile === "cold" ? dirs.coldModelHome : dirs.modelHome;
  return {
    engine_version: health.engine_version ?? null,
    ...validateBundledWorkerCellposeStatus(status, {
      pin: config.pin,
      expectedDevice: beforeGpuSetup ? "cpu" : config.expectedDevice,
      modelHome,
      expectReady,
      platform: config.platform,
    }),
  };
}

export async function runCellposeWorkbenchQa(options = {}) {
  const env = options.env ?? process.env;
  const publicationReceipt = env.LOCI_QA_LEARNED_RECEIPT
    ? JSON.parse(await fs.readFile(env.LOCI_QA_LEARNED_RECEIPT, "utf8"))
    : null;
  const config = resolveCellposeQaConfig({
    env,
    projectRoot,
    platform: options.platform ?? process.platform,
    arch: options.arch ?? process.arch,
    publicationReceipt,
  });
  const layout = await resolveInstalledAppLayout(config.appBundle, {
    platform: config.platform,
    arch: config.arch,
    label: "The packaged Cellpose GUI journey",
  });
  const output = validateIsolatedOutputRoot(config.outputRoot, {
    projectRoot,
    appRoot: layout.appPath,
    installRoot: layout.installRoot,
    platform: config.platform,
  });
  const dirs = planIsolatedQaDirectories(output, { platform: config.platform });

  await fs.mkdir(dirs.output); // Fail rather than reuse evidence from another run.
  await Promise.all([
    fs.mkdir(dirs.home, { mode: 0o700 }),
    fs.mkdir(dirs.temp, { mode: 0o700 }),
    fs.mkdir(dirs.cache, { mode: 0o700 }),
    fs.mkdir(dirs.config, { mode: 0o700 }),
    fs.mkdir(dirs.xdgData, { mode: 0o700 }),
    fs.mkdir(dirs.xdgState, { mode: 0o700 }),
    fs.mkdir(dirs.appData, { mode: 0o700 }),
    fs.mkdir(dirs.localAppData, { mode: 0o700 }),
    fs.mkdir(dirs.userData, { mode: 0o700 }),
    fs.mkdir(dirs.coldUserData, { mode: 0o700 }),
  ]);

  await assertPlainFile(config.source, "LOCI_QA_IMAGE");
  const checkpointStat = await assertPlainFile(config.checkpoint, "LOCI_QA_CELLPOSE_CHECKPOINT");
  assert.equal(
    checkpointStat.size,
    config.pin.sizeBytes,
    `Checkpoint size mismatch for ${config.pin.profileId} (${config.pin.artifactId})`,
  );
  const sourceHash = await sha(config.source);
  assert.equal(sourceHash, config.expectedSourceSha256);
  const checkpointHash = await sha(config.checkpoint);
  assert.equal(checkpointHash, config.pin.sha256);

  let labelReferenceHash = null;
  if (config.labelReference) {
    await assertPlainFile(config.labelReference, config.referenceVariable);
    labelReferenceHash = await sha(config.labelReference);
    assert.equal(labelReferenceHash, config.expectedLabelReferenceSha256);
  }

  const [applicationSha, workerSha, asarSha] = await Promise.all([
    sha(layout.executable),
    sha(layout.worker),
    sha(layout.asar),
  ]);

  const bundledWorkerPreflight = await probeBundledWorker(layout, dirs, config, env, "active", false);
  let cudaInstallation;
  if (config.platform === "win32" && config.expectedDevice === "cuda") {
    const cache = env.LOCI_QA_WINDOWS_WHEELS;
    assert.ok(cache && path.isAbsolute(cache), "Set LOCI_QA_WINDOWS_WHEELS to the verified GPU download cache");
    const { stdout } = await run(config.referencePython, ["-I", "-B", path.join(projectRoot, "scripts/qa/seed_windows_runtime.py"),
      "cuda", cache, dirs.modelHome], {windowsHide:true, env:buildIsolatedQaEnv(env, dirs, {platform:"win32", target:"reference-python"})});
    cudaInstallation = JSON.parse(stdout);
    assert.deepEqual(cudaInstallation, {profile:"cuda", files:36, bytes:2281907144});
  }

  const playwrightModule = options.electron ? null : await import("playwright");
  const electron = options.electron ?? playwrightModule._electron ?? playwrightModule.default?._electron;
  assert.ok(typeof electron?.launch === "function", "Playwright _electron launcher is unavailable");

  const errors = [];
  const requests = [];
  const timings = {};
  let app;
  let page;

  async function launch(profile = "active") {
    const start = performance.now();
    const profileUserData = profile === "cold" ? dirs.coldUserData : dirs.userData;
    const launchEnv = buildIsolatedQaEnv(env, dirs, {
      platform: config.platform,
      target: "electron",
      profile,
    });
    app = await electron.launch({
      executablePath: layout.executable,
      args: [`--user-data-dir=${profileUserData}`],
      cwd: desktopRoot,
      env: launchEnv,
      timeout: 120_000,
    });
    page = await app.firstWindow();
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("request", (request) => {
      if (/^https?:/i.test(request.url())) requests.push(request.url());
    });
    await page.locator("main.image-first-empty, main.image-first-workbench").waitFor({ timeout: 60_000 });
    await applyBackgroundQaWindow(app, launchEnv);
    await app.evaluate(({ BrowserWindow }, background) => {
      const window = BrowserWindow.getAllWindows()[0];
      window.setSize(1100, 760);
      if (!background) {
        window.show();
        window.focus();
      }
    }, launchEnv.LOCI_QA_BACKGROUND === "1");
    if (profile === "active") {
      timings.launch_seconds ??= (performance.now() - start) / 1000;
    }
    const expectedCheckpointTitle = `Import verified ${config.pin.dialogLabel} checkpoint`;
    await app.evaluate(
      ({ dialog }, values) => {
        dialog.showOpenDialog = async (...args) => {
          const options = args.at(-1);
          if (options?.title === "Add microscopy or medical images") {
            return { canceled: false, filePaths: [values.source] };
          }
          if (options?.title === values.expectedCheckpointTitle) {
            if (!values.allowCheckpointImport) {
              throw new Error(`Checkpoint import must not be requested during offline readback: ${options.title}`);
            }
            return { canceled: false, filePaths: [values.checkpoint] };
          }
          if (options?.title === "Open research study") {
            return { canceled: false, filePaths: [values.project] };
          }
          throw new Error(`Unexpected qualification picker: ${options?.title}`);
        };
        dialog.showSaveDialog = async (...args) => {
          const options = args.at(-1);
          if (options?.title === "Save research study as") {
            return { canceled: false, filePath: values.project };
          }
          if (options?.title === "Export reviewed result bundle") {
            return { canceled: false, filePath: values.exportDirectory };
          }
          throw new Error(`Unexpected qualification save picker: ${options?.title}`);
        };
        dialog.showMessageBox = async () => ({
          response: 0,
          checkboxChecked: false,
        });
      },
      {
        source: config.source,
        checkpoint: config.checkpoint,
        exportDirectory: dirs.exportDirectory,
        project: dirs.project,
        expectedCheckpointTitle,
        allowCheckpointImport: profile === "active",
      },
    );
  }

  async function close() {
    if (!app) return;
    const closed = app.waitForEvent("close", { timeout: 30_000 });
    await app.evaluate(({ app: electronApp }) => {
      setTimeout(() => electronApp.quit(), 0);
    }).catch(() => undefined);
    await closed;
    app = undefined;
    page = undefined;
  }

  async function waitFor(read, accept, description, timeout = 60_000) {
    const start = performance.now();
    let last;
    while (performance.now() - start < timeout) {
      last = await read();
      if (accept(last)) return last;
      const alert = page.locator('.research-alert[role="alert"]');
      if (await alert.isVisible()) throw new Error(`${description}: ${await alert.textContent()}`);
      await page.waitForTimeout(150);
    }
    throw new Error(`${description}: timed out; last value ${JSON.stringify(last)}`);
  }

  const snapshot = () => page.evaluate(() => window.lociResearch.getSnapshot());
  const resultRecord = (result_id) =>
    page.evaluate((id) => window.lociResearch.execute("result", { result_id: id }), result_id);

  async function screenshot(name) {
    await page.screenshot({ path: path.join(dirs.output, name), fullPage: false });
  }

  try {
    await launch("active");
    // Every mutation is initiated through ordinary UI controls. Read-only bridge
    // snapshots establish exact scientific identities independently of UI labels.
    await page.getByRole("button", { name: "Open images", exact: true }).click();
    const opened = await waitFor(snapshot, (value) => value?.sources.length === 1, "direct image opening");
    assert.equal(opened.results.length, 0, "Opening a source unexpectedly ran analysis");
    assert.equal(opened.sources[0].sha256, sourceHash);
    const sourceDims = opened.sources[0].metadata.dimensions;
    if (config.expectedDimensions) {
      assert.deepEqual(sourceDims, config.expectedDimensions);
    }
    const isRgb = ["RGB", "RGBA"].includes(opened.sources[0].metadata.sample_semantics ?? "");
    const effectiveMeasurementChannel = config.measurementChannel ?? config.inferenceChannel;
    if (!isRgb) {
      assert.ok(
        sourceDims.c > Math.max(config.inferenceChannel, effectiveMeasurementChannel),
        `Source has ${sourceDims.c} channel(s), insufficient for inference C=${config.inferenceChannel} and measurement C=${effectiveMeasurementChannel}`,
      );
    }
    assert.equal(opened.sources[0].name, path.basename(config.source));
    const sourceButton = page.locator(`.research-sources button[data-source-id="${opened.sources[0].id}"]`);
    await sourceButton.waitFor({ state: "visible" });
    assert.equal(await sourceButton.locator(".research-source-name").textContent(), opened.sources[0].name);
    assert.equal(await sourceButton.getAttribute("aria-current"), "true");
    await page.waitForFunction(
      () => Number(document.querySelector(".image-viewport")?.getAttribute("data-cache-bytes")) > 0 &&
        !document.querySelector(".image-view-loading"),
      null,
      { timeout: 60_000 },
    );

    if (config.selection || config.inferenceChannel > 0) {
      await selectWorkbenchTool(page, "Display");
      if (config.selection) {
        // Set Width and Height before X and Y so SourceDisplayPanel upper bounds accept non-zero offsets.
        await setSelectionField(page, "Width", config.selection.width);
        await setSelectionField(page, "Height", config.selection.height);
        await setSelectionField(page, "X", config.selection.x);
        await setSelectionField(page, "Y", config.selection.y);
        await setSelectionField(page, "C", config.selection.c);
        await setSelectionField(page, "Z", config.selection.z);
        await setSelectionField(page, "T", config.selection.t);
      } else {
        await setSelectionField(page, "C", config.inferenceChannel);
      }
      await page.waitForFunction(
        () => Number(document.querySelector(".image-viewport")?.getAttribute("data-cache-bytes")) > 0 &&
          !document.querySelector(".image-view-loading"),
        null,
        { timeout: 60_000 },
      );
    }

    await selectWorkbenchTool(page, "Analyze");
    await page.getByLabel("Segmentation model", { exact: true }).selectOption(config.expectedProfile);
    const checkpointImport = page.getByRole("button", { name: "Import checkpoint…", exact: true });
    const ready = page.getByText("Ready locally", { exact: true });
    const availability = await waitFor(
      async () => ({
        ready: await ready.isVisible(),
        needsImport: await checkpointImport.isVisible(),
      }),
      (value) => value.ready || value.needsImport,
      "selected profile availability",
      120_000,
    );
    assert.equal(
      availability.needsImport,
      true,
      "Isolated fresh QA profile must require importing the verified checkpoint",
    );
    assert.equal(availability.ready, false);
    await checkpointImport.click();
    await ready.waitFor({ timeout: 120_000 });

    const identityDetails = page.locator(".cellpose-panel .cellpose-identity");
    if (await identityDetails.getAttribute("open") === null) {
      await identityDetails.locator(":scope > summary").click();
    }
    const identityText = await identityDetails.textContent();
    assert.ok(
      identityText?.includes(config.pin.sha256),
      `Cellpose identity disclosure did not display pinned checkpoint SHA-256 ${config.pin.sha256}`,
    );

    if (config.measurementChannel !== null) {
      assert.equal(isRgb, false, "Second raw measurement channel requires a scalar non-RGB source");
      const measureSelect = page.getByLabel("Cellpose measurement channel", { exact: true });
      await measureSelect.selectOption(String(config.measurementChannel));
      assert.equal(await measureSelect.inputValue(), String(config.measurementChannel));
    }

    if (config.workingBytes !== null) {
      const allowance = page.getByLabel("Cellpose memory allowance", { exact: true });
      await allowance.selectOption(String(config.workingBytes));
      assert.equal(await allowance.inputValue(), String(config.workingBytes));
    }

    const advanced = page.locator(".cellpose-panel .cellpose-advanced");
    if (await advanced.getAttribute("open") === null) {
      await advanced.locator(":scope > summary").click();
    }
    const device = advanced.getByLabel("Compute device", { exact: true });
    await device.selectOption(config.expectedDevice);
    assert.equal(await device.inputValue(), config.expectedDevice);

    if (config.batchSize !== null) {
      const batchInput = advanced.getByLabel("Tile batch size", { exact: true });
      await batchInput.fill(String(config.batchSize));
      await batchInput.press("Enter");
    }

    if (cudaInstallation) {
      const setup = page.getByRole("group", { name: "NVIDIA CUDA setup" });
      await setup.getByText(/Download 2.28 GB/).waitFor();
      assert.equal(await page.getByRole("button", { name: "Segment image", exact: true }).isDisabled(), true);
      const startedSetup = performance.now();
      await setup.getByRole("button", { name: "Install NVIDIA runtime", exact: true }).click();
      await setup.getByRole("progressbar").waitFor();
      await setup.getByText(/NVIDIA CUDA ready/).or(setup.getByRole("alert")).first().waitFor({timeout: 1800_000});
      assert.equal(await setup.getByRole("alert").count(), 0, await setup.innerText());
      cudaInstallation.seconds = (performance.now() - startedSetup) / 1000;
      cudaInstallation.ready = await probeBundledWorker(layout, dirs, config, env, "active", true);
    }
    await screenshot(`01-provisioned-${config.expectedDevice}.png`);

    let previewAdoptionEvidence = null;
    const started = performance.now();
    if (config.workflowMode === "preview-adopt") {
      assert.equal(isRgb, false, "Real UI Cellpose preview/adoption requires a scalar non-RGB source");
      await page.getByRole("button", { name: "Preview on CPU", exact: true }).click();
      const inspection = page.getByRole("region", { name: "Cellpose inspection", exact: true });
      await waitFor(
        () => inspection.isVisible().catch(() => false),
        Boolean,
        "Cellpose CPU preview inspection",
        420_000,
      );
      timings.preview_seconds = (performance.now() - started) / 1000;

      const preAdoption = await snapshot();
      assert.equal(preAdoption.results.length, 0, "Unadopted Cellpose preview must not publish a saved result");

      const previewImg = inspection.getByRole("img", { name: "Source with predicted model labels", exact: true });
      await previewImg.waitFor({ state: "visible", timeout: 30_000 });
      const previewMetrics = await previewImg.evaluate((element) => ({
        complete: element.complete,
        naturalWidth: element.naturalWidth,
        naturalHeight: element.naturalHeight,
        previewJobId: element.getAttribute("data-preview-job"),
      }));
      assert.equal(previewMetrics.complete, true);
      assert.ok(previewMetrics.naturalWidth > 0 && previewMetrics.naturalHeight > 0);
      assert.ok(previewMetrics.previewJobId, "Model preview image missing data-preview-job attribute");

      await inspection
        .getByText(`${config.expectedCount} predicted objects, teal boundaries`, { exact: true })
        .waitFor({ state: "visible", timeout: 30_000 });
      await inspection
        .getByText(`Raw measurements: C ${effectiveMeasurementChannel + 1} (one-based)`, { exact: true })
        .waitFor({ state: "visible", timeout: 30_000 });

      await screenshot("01b-preview-inspection.png");

      const savePrediction = inspection.getByRole("button", { name: "Save inspected prediction", exact: true });
      await waitFor(
        () => savePrediction.isEnabled().catch(() => false),
        Boolean,
        "Cellpose preview verified and ready for adoption",
        30_000,
      );
      const adoptStarted = performance.now();
      await savePrediction.click();
      await waitFor(
        snapshot,
        (value) => value?.results.length === 1,
        "Cellpose preview adoption publication",
        120_000,
      );
      await inspection.waitFor({ state: "detached", timeout: 30_000 });
      timings.adopt_seconds = (performance.now() - adoptStarted) / 1000;
      timings.inference_seconds = (performance.now() - started) / 1000;
      previewAdoptionEvidence = {
        preview_job_id: previewMetrics.previewJobId,
        preview_natural_size: [previewMetrics.naturalWidth, previewMetrics.naturalHeight],
        measured_channel_displayed: effectiveMeasurementChannel + 1,
      };
    } else {
      await page.getByRole("button", { name: "Segment image", exact: true }).click();
      await waitFor(
        snapshot,
        (value) => value?.results.length === 1,
        `pinned ${config.expectedDevice.toUpperCase()} inference`,
        420_000,
      );
      timings.inference_seconds = (performance.now() - started) / 1000;
    }

    const analyzed = await snapshot();
    const summary = analyzed.results[0];
    assert.equal(summary.kind, "cellpose-segmentation");
    assert.equal(summary.object_count, config.expectedCount, "Pinned Cellpose regression object count changed");
    assert.equal(summary.source_id, opened.sources[0].id);

    const computed = await resultRecord(summary.id);
    const runtime = validateCellposeResultRecord(computed, {
      pin: config.pin,
      expectedProfile: config.expectedProfile,
      expectedDevice: config.expectedDevice,
      sourceHash,
      expectedLabelsShape: config.expectedLabelsShape ?? [sourceDims.y, sourceDims.x],
      workflowMode: config.workflowMode,
      inferenceChannel: config.inferenceChannel,
      measurementChannel: config.measurementChannel,
      expectedLabelsDigest: config.expectedLabelsDigest,
      isRgb,
    });
    if (cudaInstallation) verifyWindowsCudaReceipt(computed.provenance);
    if (config.platform === "win32" && config.expectedDevice === "cpu") {
      assert.equal(runtime.use_bfloat16, false);
      assert.equal(runtime.cpu_threads, 4);
      assert.equal(computed.provenance.runtime.torch_version, "2.13.0+cpu");
    }
    if (previewAdoptionEvidence) {
      previewAdoptionEvidence.preview_id = computed.provenance.cellpose_preview.id;
      previewAdoptionEvidence.preview_sha256 = computed.provenance.cellpose_preview.sha256;
      previewAdoptionEvidence.labels_sha256 = computed.provenance.cellpose_preview.labels_sha256;
    }

    await page.locator(`.research-sources [data-result-id="${summary.id}"][aria-pressed="true"]`).waitFor();
    await page.locator(".image-viewport[data-result-overlay]").waitFor();
    await screenshot("02-learned-result.png");

    await selectWorkbenchTool(page, "Info");
    await selectResultSection(page, "Details");
    await page.getByRole("button", { name: "Mark reviewed", exact: true }).click();
    await waitFor(snapshot, (value) => value.results[0]?.review?.disposition === "reviewed", "review exact result");

    await fileMenuAction(page, "Save as study…");
    await waitFor(() => fs.stat(dirs.project).catch(() => null), (value) => value?.isDirectory(), "save managed session as a study");
    await page.locator('main.image-first-workbench:not([inert]):not([aria-busy="true"])')
      .getByText(savedStudyLabel, { exact: true }).waitFor();
    await waitFor(
      () => page.evaluate(() => window.lociResearch.sessionState()),
      (session) => session.status === "ready" && session.storage === "saved",
      "saved study active",
    );
    const saved = await snapshot();
    assert.equal(saved.sources.length, 1);
    assert.equal(saved.results.length, 1);
    assert.equal(saved.results[0].id, summary.id);
    assert.equal(saved.results[0].review.disposition, "reviewed");
    const savedRecord = await resultRecord(summary.id);
    assert.deepEqual(savedRecord.result.arrays, computed.result.arrays);
    assert.deepEqual(savedRecord.provenance, computed.provenance);

    // The clone makes a new document. Explicitly select its retained result.
    await page.locator(`.research-sources [data-result-id="${summary.id}"]`).click();
    await selectWorkbenchTool(page, "Info");
    await selectResultSection(page, "Export");
    await page.getByRole("button", { name: "Export result", exact: true }).click();
    await waitFor(
      () => fs.stat(path.join(dirs.exportDirectory, "manifest.json")).catch(() => null),
      (value) => value?.isFile(),
      "atomic reviewed export",
    );
    const exported = JSON.parse(await fs.readFile(path.join(dirs.exportDirectory, "result.json"), "utf8"));
    const manifest = JSON.parse(await fs.readFile(path.join(dirs.exportDirectory, "manifest.json"), "utf8"));
    validateExportedBundleMetadata(exported, manifest, {
      summary,
      savedRecord,
      sourceHash,
      expectedCount: config.expectedCount,
      inferenceChannel: config.inferenceChannel,
      measurementChannel: config.measurementChannel,
      isRgb,
    });
    for (const artifact of manifest.files) {
      assert.equal(await sha(path.join(dirs.exportDirectory, artifact.name)), artifact.sha256);
    }

    const verificationPayload = {
      source: config.source,
      labels_npy: path.join(dirs.exportDirectory, "labels.npy"),
      labels_ome_tif: path.join(dirs.exportDirectory, "labels.ome.tif"),
      result_json: path.join(dirs.exportDirectory, "result.json"),
      label_reference: config.labelReference,
      expected_shape: config.expectedLabelsShape ?? [sourceDims.y, sourceDims.x],
      expected_count: config.expectedCount,
      expected_labels_digest: config.expectedLabelsDigest ??
        computed.provenance.cellpose_preview?.labels_sha256 ??
        null,
      verify_raw_channel: isRgb ? null : effectiveMeasurementChannel,
    };
    const verification = await run(
      config.referencePython,
      ["-c", buildNumericVerificationScript(), JSON.stringify(verificationPayload)],
      {
        windowsHide: true,
        env: buildIsolatedQaEnv(env, dirs, {
          platform: config.platform,
          target: "reference-python",
          profile: "active",
        }),
      },
    );
    const numerical = JSON.parse(verification.stdout);
    assert.equal(numerical.objects, config.expectedCount);
    if (!isRgb) {
      assert.equal(numerical.raw_channel_verified, true);
      assert.equal(numerical.measured_channel, effectiveMeasurementChannel);
    }
    await screenshot("03-reviewed-export.png");
    await close();

    // Stage A: Cold restart on the active isolated profile (preserves historical recovery semantics).
    await launch("active");
    if (await page.locator("main.image-first-empty").count()) {
      await page.getByRole("button", { name: "Open study", exact: true }).click();
    }
    const reopened = await waitFor(snapshot, (value) => value?.results.length === 1, "saved study reopening");
    assert.deepEqual(reopened.sources, saved.sources);
    assert.deepEqual(reopened.results, saved.results);
    const restored = await resultRecord(summary.id);
    assert.deepEqual(restored.result, savedRecord.result);
    assert.deepEqual(restored.provenance, savedRecord.provenance);
    assert.equal(restored.result.review.disposition, "reviewed");
    await page.locator(`.research-sources [data-result-id="${summary.id}"]`).click();
    await page.locator(".image-viewport[data-result-overlay]").waitFor();
    await selectWorkbenchTool(page, "Info");
    await screenshot("04-reopened.png");
    await close();

    // Stage B: Cold offline readback on a second fresh profile with no checkpoint installed.
    const bundledWorkerColdPreflight = await probeBundledWorker(layout, dirs, config, env, "cold", false);
    await launch("cold");
    await page.locator("main.image-first-empty").waitFor({ state: "visible", timeout: 30_000 });
    await page.getByRole("button", { name: "Open study", exact: true }).click();
    const offlineReopened = await waitFor(
      snapshot,
      (value) => value?.results.length === 1,
      "cold offline saved study reopening without installed model",
    );
    assert.deepEqual(offlineReopened.sources, saved.sources);
    assert.deepEqual(offlineReopened.results, saved.results);
    const offlineRestored = await resultRecord(summary.id);
    assert.deepEqual(offlineRestored.result, savedRecord.result);
    assert.deepEqual(offlineRestored.provenance, savedRecord.provenance);
    assert.equal(offlineRestored.result.review.disposition, "reviewed");
    await page.locator(`.research-sources [data-result-id="${summary.id}"]`).click();
    await page.locator(".image-viewport[data-result-overlay]").waitFor();
    await selectWorkbenchTool(page, "Info");
    await screenshot("05-offline-reopened.png");
    await close();
    const bundledWorkerColdPostflight = await probeBundledWorker(layout, dirs, config, env, "cold", false);

    assert.equal(await sha(config.source), sourceHash);
    assert.deepEqual(errors, []);
    assert.deepEqual(requests, []);

    const report = {
      schema: "loci.cellpose-packaged-qualification/v1",
      status: "passed",
      platform: config.platform,
      arch: config.arch,
      platform_label: qaPlatformLabel(config.platform, config.arch),
      app_layout: layout.layoutKind,
      profile_id: config.expectedProfile,
      artifact_id: config.pin.artifactId,
      workflow_mode: config.workflowMode,
      inference_channel: config.inferenceChannel,
      measurement_channel: isRgb ? null : effectiveMeasurementChannel,
      has_second_raw_channel: config.hasSecondRawChannel,
      selection: config.selection,
      publication_source_receipt: config.publicationReceiptPath,
      review: "SIMULATED automated gate exercise; no human scientific approval",
      source_sha256: sourceHash,
      checkpoint_sha256: checkpointHash,
      requested_device: config.expectedDevice,
      resolved_device: runtime.resolved_device,
      use_bfloat16: runtime.use_bfloat16 ?? true,
      cpu_threads: runtime.cpu_threads ?? null,
      label_reference_path: config.labelReference,
      label_reference_sha256: labelReferenceHash,
      ...(config.expectedDevice === "cpu" && labelReferenceHash
        ? { cpu_reference_sha256: labelReferenceHash }
        : {}),
      application_sha256: applicationSha,
      worker_sha256: workerSha,
      asar_sha256: asarSha,
      bundled_worker_preflight: bundledWorkerPreflight,
      bundled_worker_cold_preflight: bundledWorkerColdPreflight,
      bundled_worker_cold_postflight: bundledWorkerColdPostflight,
      preview_adoption: previewAdoptionEvidence,
      timings,
      ...(cudaInstallation ? { cuda_installation: cudaInstallation } : {}),
      numerical,
      runtime,
      result_id: summary.id,
      revision_hash: summary.revision_hash,
      result_arrays: savedRecord.result.arrays,
      exact_reopen: true,
      offline_reopen_without_model: true,
      isolation: {
        output_root: dirs.output,
        active_profile: dirs.userData,
        active_model_home: dirs.modelHome,
        cold_profile: dirs.coldUserData,
        cold_model_home: dirs.coldModelHome,
        temp_dir: dirs.temp,
        credentials_stripped: true,
        offline_hub_env: true,
      },
      renderer_http_requests: requests,
      renderer_errors: errors,
      meaning:
        "Technical reproducibility against a predeclared reference; no biological accuracy or model-rights claim.",
    };
    await fs.writeFile(
      path.join(dirs.output, "qa-report.json"),
      `${JSON.stringify(report, null, 2)}\n`,
    );
    console.log(JSON.stringify(report));
    return report;
  } catch (error) {
    if (page && !page.isClosed()) {
      await screenshot("failure.png").catch(() => undefined);
      await fs
        .writeFile(
          path.join(dirs.output, "failure-ui.txt"),
          await page.locator("body").innerText(),
        )
        .catch(() => undefined);
    }
    await fs.writeFile(
      path.join(dirs.output, "qa-failure.json"),
      JSON.stringify(
        { error: String(error), errors, requests, timings },
        null,
        2,
      ),
    );
    await close().catch(() => app?.close());
    throw error;
  }
}

if (isDirectExecution(process.argv[1], import.meta.url)) {
  await runCellposeWorkbenchQa();
}
