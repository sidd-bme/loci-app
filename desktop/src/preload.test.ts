// @vitest-environment node

import { beforeEach, describe, expect, it, vi } from "vitest";

import type { UpdateApi } from "./shared/update-api";
import type { LociDesktopApi } from "./shared/contracts";
import type { ResearchDesktopApi } from "./shared/research-contracts";

const electronMocks = vi.hoisted(() => ({
  exposeInMainWorld: vi.fn(),
  invoke: vi.fn(),
  on: vi.fn(),
  removeListener: vi.fn(),
  send: vi.fn(),
  getPathForFile: vi.fn(),
}));

vi.mock("electron", () => ({
  contextBridge: { exposeInMainWorld: electronMocks.exposeInMainWorld },
  ipcRenderer: {
    invoke: electronMocks.invoke,
    on: electronMocks.on,
    removeListener: electronMocks.removeListener,
    send: electronMocks.send,
  },
  webUtils: { getPathForFile: electronMocks.getPathForFile },
}));

await import("./preload");

const api = electronMocks.exposeInMainWorld.mock.calls[0]?.[1] as LociDesktopApi;
const researchApi = electronMocks.exposeInMainWorld.mock.calls[1]?.[1] as ResearchDesktopApi;

describe("preload Cellpose bridge", () => {
  beforeEach(() => {
    electronMocks.invoke.mockReset();
  });

  it("exposes the desktop API in the isolated renderer world", () => {
    expect(electronMocks.exposeInMainWorld).toHaveBeenCalledWith("loci", expect.any(Object));
  });

  it("exposes the argument-free Windows CUDA setup methods", async () => {
    for (const [method, channel] of [
      ["windowsCudaStatus", "status"], ["windowsCudaPlan", "plan"], ["installWindowsCuda", "install"],
      ["windowsCudaProgress", "progress"], ["cancelWindowsCuda", "cancel"],
    ] as const) {
      await researchApi[method]!();
      expect(electronMocks.invoke).toHaveBeenLastCalledWith("loci-research:windows-cuda-" + channel);
    }
  });

  it("limits update commands to the main workspace without exposing native events or local paths", async () => {
    const argv = process.argv;
    try {
      for (const main of [false, true]) {
        process.argv = main ? [...argv, "--loci-main-workspace"] : argv;
        vi.resetModules();
        const before = electronMocks.exposeInMainWorld.mock.calls.length;
        await import("./preload");
        const updates = electronMocks.exposeInMainWorld.mock.calls.slice(before)
          .find(([name]) => name === "lociUpdates")?.[1] as UpdateApi;
        if (!main) { expect(updates).toBeUndefined(); continue; }
        await updates.configure("nightly", true);
        await updates.check();
        await updates.download("tag");
        await updates.verify("tag");
        expect(electronMocks.invoke.mock.calls).toEqual([
          ["loci:updates:configure", "nightly", true], ["loci:updates:check"],
          ["loci:updates:download", "tag"], ["loci:updates:verify", "tag"],
        ]);
        const listener = vi.fn();
        const unsubscribe = updates.onChange(listener);
        const [topic, native] = electronMocks.on.mock.calls.at(-1)!;
        native({ private: true }, { status: "checking" }, "extra");
        expect(listener).toHaveBeenCalledExactlyOnceWith({ status: "checking" });
        unsubscribe();
        expect(electronMocks.removeListener).toHaveBeenLastCalledWith(topic, native);
      }
    } finally { process.argv = argv; }
  });

  it("keeps system readings and compute notifications in the main workspace preload", async () => {
    expect(api.onComputeStudyChanged).toBeUndefined();
    expect(api.readSystemUsage).toBeUndefined();
    const argv = process.argv;
    try {
      process.argv = [...argv, "--loci-main-workspace"];
      vi.resetModules();
      const before = electronMocks.exposeInMainWorld.mock.calls.length;
      await import("./preload");
      const main = electronMocks.exposeInMainWorld.mock.calls.slice(before).find(([name]) => name === "loci")![1] as LociDesktopApi;
      await main.readSystemUsage!();
      expect(electronMocks.invoke).toHaveBeenLastCalledWith("loci:system-usage");
      const callback = vi.fn(), unsubscribe = main.onComputeStudyChanged!(callback);
      const [channel, listener] = electronMocks.on.mock.calls.at(-1)!;
      expect(channel).toBe("loci:compute-study-changed");
      listener({ sender: "native event" }, "ignored");
      expect(callback).toHaveBeenCalledExactlyOnceWith();
      unsubscribe(); expect(electronMocks.removeListener).toHaveBeenLastCalledWith(channel, listener);
    } finally { process.argv = argv; }
  });

  it("forwards only an optional opening ID to the native 3D picker", async () => {
    const requestId = "11111111-1111-4111-8111-111111111111";
    await researchApi.openVolumeImage?.();
    await researchApi.openVolumeImage?.(requestId);
    expect(electronMocks.invoke.mock.calls).toEqual([
      ["loci-research:open-volume-image"], ["loci-research:open-volume-image", requestId],
    ]);
  });

  it("delivers the opening preview event only through the main workspace preload", async () => {
    expect(researchApi.onVolumeOpeningPreview).toBeUndefined();
    const argv = process.argv;
    try {
      process.argv = [...argv, "--loci-main-workspace"];
      vi.resetModules();
      const before = electronMocks.exposeInMainWorld.mock.calls.length;
      await import("./preload");
      const exposed = electronMocks.exposeInMainWorld.mock.calls.slice(before);
      const main = exposed.find(([name]) => name === "lociResearch")![1] as ResearchDesktopApi;
      const callback = vi.fn();
      const unsubscribe = main.onVolumeOpeningPreview!(callback);
      const [channel, listener] = electronMocks.on.mock.calls.at(-1)!;
      const payload = { request_id: "11111111-1111-4111-8111-111111111111", preview: null };
      expect(channel).toBe("loci-research:volume-opening-preview");
      listener({ sender: "native event" }, payload);
      expect(callback).toHaveBeenCalledExactlyOnceWith(payload);
      unsubscribe();
      expect(electronMocks.removeListener).toHaveBeenLastCalledWith(channel, listener);
      const agent = exposed.find(([name]) => name === "lociAgentWorkspace")![1];
      expect(agent).not.toHaveProperty("onVolumeOpeningPreview");
    } finally { process.argv = argv; }
  });

  it.each([
    ["onSettingsRequested", "loci:settings-requested"],
    ["onGuideRequested", "loci:guide-requested"],
    ["onWorkspaceRequested", "loci:workspace-requested"],
  ] as const)("subscribes %s to its bounded native event without forwarding payloads", (method, channel) => {
    const callback = vi.fn();
    const stop = api[method]!(callback);
    const listener = electronMocks.on.mock.calls.filter(([name]) => name === channel).at(-1)?.[1];
    listener({}, { arbitrary: "not renderer data" });
    expect(callback).toHaveBeenCalledExactlyOnceWith();
    stop();
    expect(electronMocks.removeListener).toHaveBeenCalledWith(channel, listener);
  });

  it("requests recipe hardware guidance through the isolated bridge", async () => {
    await researchApi.recipeResources?.();
    expect(electronMocks.invoke).toHaveBeenCalledWith("loci-research:recipe-resources");
  });

  it("forwards only a study identity and the activity cursor", async () => {
    await researchApi.getActivity!("a".repeat(32), null);
    expect(electronMocks.invoke).toHaveBeenCalledExactlyOnceWith("loci-research:activity", "a".repeat(32), null);
  });

  it("forwards bounded compute settings through its dedicated main-process channel", async () => {
    await researchApi.computeTargets?.("use", { id: "a".repeat(32), revision: 3 });
    expect(electronMocks.invoke).toHaveBeenCalledWith("loci-research:compute-targets", "use", { id: "a".repeat(32), revision: 3 });
  });

  it("forwards density report identities to dedicated native export channels without a renderer destination", async () => {
    const reportId = "a".repeat(32), planHash = "b".repeat(64), key = "scientific-export:11111111-1111-4111-8111-111111111111";
    await researchApi.planSpatialDensityExport?.(reportId, key);
    expect(electronMocks.invoke).toHaveBeenCalledWith("loci-research:spatial-density-export-plan", reportId, key);
    await researchApi.exportSpatialDensityReport?.(reportId, planHash, key);
    expect(electronMocks.invoke).toHaveBeenCalledWith("loci-research:spatial-density-export-package", reportId, planHash, key);
  });

  it("forwards only a correction-effect receipt hash to the native export picker", async () => {
    await researchApi.exportCorrectionEffect?.("a".repeat(64));
    expect(electronMocks.invoke).toHaveBeenCalledWith("loci-research:export-correction-effect", "a".repeat(64));
  });

  it("forwards statistics identity/options through the isolated bridge", async () => {
    const request = { schema_version: "loci.statistics-figure-request/v1" } as Parameters<NonNullable<ResearchDesktopApi["exportStatisticsFigure"]>>[0];
    electronMocks.invoke.mockResolvedValueOnce(null);
    await researchApi.exportStatisticsFigure?.(request);
    expect(electronMocks.invoke).toHaveBeenCalledWith("loci-research:export-statistics-figure", request);
  });

  it("forwards a volume figure through the isolated research bridge", async () => {
    const request = { schema_version: "loci.volume-figure-request/v1" } as Parameters<
      NonNullable<ResearchDesktopApi["exportVolumeFigure"]>
    >[0];
    electronMocks.invoke.mockResolvedValueOnce(null);

    await researchApi.exportVolumeFigure?.(request);

    expect(electronMocks.invoke).toHaveBeenCalledWith(
      "loci-research:export-volume-figure",
      request,
    );
  });

  it("forwards an exact source order through the isolated research bridge", async () => {
    const request = {
      expected_revision: 4,
      sources: [{ id: "b".repeat(32), sha256: "c".repeat(64) }],
    };
    electronMocks.invoke.mockResolvedValueOnce({ project: { title: "Study" } });

    await researchApi.reorderSources?.(request);

    expect(electronMocks.invoke).toHaveBeenCalledWith(
      "loci-research:source-order",
      request,
    );
  });

  it("forwards a viewer scheduling lane separately from the engine request", async () => {
    const request = { source_id: "a".repeat(32), overview: true };
    const options = { viewer_lane: "comparison-a" };
    electronMocks.invoke.mockResolvedValueOnce({ image: "data:image/png;base64," });

    await researchApi.execute("viewer_tile", request, options);

    expect(electronMocks.invoke).toHaveBeenCalledWith(
      "loci-research:execute",
      "viewer_tile",
      request,
      options,
    );
  });

  it("correlates the bounded quit-save request and reports a successful save", async () => {
    const callback = vi.fn().mockResolvedValue(true);
    const unsubscribe = api.onQuitProjectSaveRequested(callback);
    const registration = electronMocks.on.mock.calls.find(
      ([channel]) => channel === "loci:quit-project-save-requested",
    );
    const listener = registration?.[1] as (
      event: unknown,
      request: { requestId: string },
    ) => void;
    const requestId = "11111111-1111-4111-8111-111111111111";

    listener({}, { requestId });
    await vi.waitFor(() => expect(electronMocks.send).toHaveBeenCalledWith(
      "loci:quit-project-save-completed",
      { requestId, status: "saved" },
    ));
    expect(callback).toHaveBeenCalledWith({ requestId });

    unsubscribe();
    expect(electronMocks.removeListener).toHaveBeenCalledWith(
      "loci:quit-project-save-requested",
      listener,
    );
  });

  it("reports quit-save rejection as failed without exposing the error", async () => {
    const callback = vi.fn().mockRejectedValue(new Error("/private/source/project.loci"));
    api.onQuitProjectSaveRequested(callback);
    const registrations = electronMocks.on.mock.calls.filter(
      ([channel]) => channel === "loci:quit-project-save-requested",
    );
    const listener = registrations.at(-1)?.[1] as (
      event: unknown,
      request: { requestId: string },
    ) => void;
    const requestId = "22222222-2222-4222-8222-222222222222";

    listener({}, { requestId });
    await vi.waitFor(() => expect(electronMocks.send).toHaveBeenCalledWith(
      "loci:quit-project-save-completed",
      { requestId, status: "failed" },
    ));
    expect(JSON.stringify(electronMocks.send.mock.calls)).not.toContain("/private/source");
  });

  it("ignores malformed quit-save requests", async () => {
    const callback = vi.fn().mockResolvedValue(true);
    api.onQuitProjectSaveRequested(callback);
    const registrations = electronMocks.on.mock.calls.filter(
      ([channel]) => channel === "loci:quit-project-save-requested",
    );
    const listener = registrations.at(-1)?.[1] as (
      event: unknown,
      request: { requestId: string; extra?: boolean },
    ) => void;

    listener({}, { requestId: "../escape", extra: true });
    await Promise.resolve();
    expect(callback).not.toHaveBeenCalled();
  });

  it("forwards only an exact correlated quit-save cancellation", () => {
    const callback = vi.fn();
    const unsubscribe = api.onQuitProjectSaveCancelled(callback);
    const registrations = electronMocks.on.mock.calls.filter(
      ([channel]) => channel === "loci:quit-project-save-cancelled",
    );
    const listener = registrations.at(-1)?.[1] as (
      event: unknown,
      request: { requestId: string; extra?: boolean },
    ) => void;
    const requestId = "33333333-3333-4333-8333-333333333333";

    listener({}, { requestId });
    listener({}, { requestId: "../escape", extra: true });

    expect(callback).toHaveBeenCalledOnce();
    expect(callback).toHaveBeenCalledWith({ requestId });
    unsubscribe();
    expect(electronMocks.removeListener).toHaveBeenCalledWith(
      "loci:quit-project-save-cancelled",
      listener,
    );
  });

  it("binds a quit-save request id to the project-save IPC transaction", async () => {
    electronMocks.invoke.mockResolvedValue(undefined);
    const requestId = "44444444-4444-4444-8444-444444444444";
    const manifest = { schemaVersion: "loci.project/v1" } as never;

    await api.saveProject(manifest, requestId);

    expect(electronMocks.invoke).toHaveBeenCalledWith(
      "loci:save-project",
      manifest,
      requestId,
    );
  });

  it.each([
    ["getCellposeStatus", "loci:cellpose-status"],
    ["importCellposeModel", "loci:import-cellpose-model"],
    ["downloadCellposeModel", "loci:download-cellpose-model"],
    ["cancelCellposeDownload", "loci:cancel-cellpose-download"],
    ["openCellposeModelPage", "loci:open-cellpose-model-page"],
    ["openCellposeModelFolder", "loci:open-cellpose-model-folder"],
  ] as const)("forwards the selected profile through %s", async (method, channel) => {
    electronMocks.invoke.mockResolvedValue(undefined);

    await api[method]("cellpose-sam-v2");

    expect(electronMocks.invoke).toHaveBeenCalledWith(channel, "cellpose-sam-v2");
  });

  it("uses one IPC transaction to durably discard all active results", async () => {
    electronMocks.invoke.mockResolvedValue({ discarded: [] });

    await api.discardAllResults();

    expect(electronMocks.invoke).toHaveBeenCalledWith("loci:discard-all-results");
  });

  it("forwards a source-only rendered-view export", async () => {
    const options = {
      format: "png" as const,
      settings: {
        blackPoint: 0,
        whitePoint: 1,
        brightness: 0,
        contrast: 100,
        gamma: 1,
        saturation: 100,
        red: true,
        green: true,
        blue: true,
      },
    };

    await api.exportView("source-1", options);

    expect(electronMocks.invoke).toHaveBeenCalledWith(
      "loci:export-view",
      "source-1",
      options,
    );
  });

  it("forwards lazy project-result restoration without exposing a local path", async () => {
    await api.restoreProjectResult("source-1");

    expect(electronMocks.invoke).toHaveBeenCalledWith(
      "loci:restore-project-result",
      "source-1",
    );
  });

  it("forwards durable batch lifecycle requests without adding filesystem data", async () => {
    const request = {
      sourceIds: ["source-1", "source-2"],
      settings: {
        image_mode: "auto" as const,
        polarity: "auto" as const,
        expected_diameter_px: 34,
        min_area_px: 80,
        sensitivity: 0,
        smoothing_px: 1.2,
        split_touching: true,
        exclude_border: false,
      },
      profileId: "loci-classical",
    };

    await api.createBatchRun(request);
    expect(electronMocks.invoke).toHaveBeenLastCalledWith("loci:create-batch-run", request);
    await api.listRecoverableBatchRuns();
    expect(electronMocks.invoke).toHaveBeenLastCalledWith("loci:list-recoverable-batch-runs");
    await api.resumeBatchRun("batch-1");
    expect(electronMocks.invoke).toHaveBeenLastCalledWith("loci:resume-batch-run", "batch-1");
    await api.beginBatchRunItem("batch-1", "source-1");
    expect(electronMocks.invoke).toHaveBeenLastCalledWith(
      "loci:begin-batch-run-item", "batch-1", "source-1",
    );
    await api.completeBatchRunItem("batch-1", "source-1", "result-1");
    expect(electronMocks.invoke).toHaveBeenLastCalledWith(
      "loci:complete-batch-run-item", "batch-1", "source-1", "result-1",
    );
    await api.failBatchRunItem("batch-1", "source-2", "Decoder failed.");
    expect(electronMocks.invoke).toHaveBeenLastCalledWith(
      "loci:fail-batch-run-item", "batch-1", "source-2", "Decoder failed.",
    );
    await api.finishBatchRun("batch-1", false);
    expect(electronMocks.invoke).toHaveBeenLastCalledWith(
      "loci:finish-batch-run", "batch-1", false,
    );
  });

  it("forwards transactional topology, brush, eraser, and vertex inputs", async () => {
    const first = { x: 10, y: 11 };
    const second = { x: 20, y: 21 };
    const stroke = [first, { x: 15, y: 16 }, second];

    await api.splitInstance("source-1", "result-1", first, stroke);
    expect(electronMocks.invoke).toHaveBeenLastCalledWith(
      "loci:split-instance", "source-1", "result-1", first, stroke,
    );
    await api.mergeInstances("source-1", "result-1", first, second);
    expect(electronMocks.invoke).toHaveBeenLastCalledWith(
      "loci:merge-instances", "source-1", "result-1", first, second,
    );
    await api.replaceInstanceBoundary("source-1", "result-1", first, stroke);
    expect(electronMocks.invoke).toHaveBeenLastCalledWith(
      "loci:replace-instance-boundary", "source-1", "result-1", first, stroke,
    );
    await api.getInstanceBoundary("source-1", "result-1", first);
    expect(electronMocks.invoke).toHaveBeenLastCalledWith(
      "loci:get-instance-boundary", "source-1", "result-1", first,
    );
    await api.paintMask("source-1", "result-1", stroke, 8);
    expect(electronMocks.invoke).toHaveBeenLastCalledWith(
      "loci:paint-mask", "source-1", "result-1", stroke, 8,
    );
    await api.eraseMask("source-1", "result-1", stroke, 6);
    expect(electronMocks.invoke).toHaveBeenLastCalledWith(
      "loci:erase-mask", "source-1", "result-1", stroke, 6,
    );
    await api.moveBoundaryVertex("source-1", "result-1", first, stroke);
    expect(electronMocks.invoke).toHaveBeenLastCalledWith(
      "loci:move-boundary-vertex", "source-1", "result-1", first, stroke,
    );
  });
});

describe("preload research batch bridge", () => {
  beforeEach(() => {
    electronMocks.invoke.mockReset();
  });

  it("forwards optional workflow run binding without changing ordinary export calls", async () => {
    await researchApi.exportWorkingLayers!("result", "revision");
    expect(electronMocks.invoke).toHaveBeenLastCalledWith("loci-research:export-working-layers", "result", "revision");
    await researchApi.exportResult("result", "revision");
    expect(electronMocks.invoke).toHaveBeenLastCalledWith("loci-research:export", "result", "revision");
    await researchApi.exportResult("result", "revision", "run");
    expect(electronMocks.invoke).toHaveBeenLastCalledWith("loci-research:export", "result", "revision", "run");
  });

  it("forwards durable submit, run, resume, and retry requests without paths", async () => {
    const batchId = "a".repeat(32);
    const jobId = "b".repeat(32);
    const tasks = [{
      operation: "run_recipe" as const,
      source: { id: "c".repeat(32), sha256: "d".repeat(64) },
      request: { source_id: "c".repeat(32), selection: {}, recipe: {} },
    }];

    await researchApi.submitBatch!(tasks);
    expect(electronMocks.invoke).toHaveBeenLastCalledWith(
      "loci-research:batch-submit", tasks,
    );
    await researchApi.runBatchJob!(batchId, jobId);
    expect(electronMocks.invoke).toHaveBeenLastCalledWith(
      "loci-research:batch-run", batchId, jobId,
    );
    await researchApi.resumeBatch!(batchId);
    expect(electronMocks.invoke).toHaveBeenLastCalledWith(
      "loci-research:batch-resume", batchId,
    );
    await researchApi.retryBatch!(batchId);
    expect(electronMocks.invoke).toHaveBeenLastCalledWith(
      "loci-research:batch-retry", batchId,
    );
    const bindings = [{
      source_id: "c".repeat(32), source_sha256: "d".repeat(64),
      result_id: "e".repeat(32), revision_hash: "f".repeat(64),
    }];
    await researchApi.exportBatch!(bindings, { mode: "summary-only" });
    expect(electronMocks.invoke).toHaveBeenLastCalledWith(
      "loci-research:batch-export", bindings, { mode: "summary-only" },
    );
    await researchApi.exportReviewPackage!(bindings, { rootLabel: "Synthetic RGB collection" });
    expect(electronMocks.invoke).toHaveBeenLastCalledWith(
      "loci-research:review-package-export", bindings, { rootLabel: "Synthetic RGB collection" },
    );
    await researchApi.controlAgentSession!({
      action: "approve_request",
      approval_id: "1".repeat(32),
    });
    expect(electronMocks.invoke).toHaveBeenLastCalledWith(
      "loci-research:agent-session-control",
      { action: "approve_request", approval_id: "1".repeat(32) },
    );
    const usamBinding = {
      source_id: "c".repeat(32),
      source_sha256: "d".repeat(64),
      selection: { x: 0, y: 0, width: 16, height: 12, t: 0, c: 0, z: 0, level: 0 },
      working_bytes: 64 * 1024 ** 2,
    };
    await researchApi.exportUsamHandoff!(usamBinding);
    expect(electronMocks.invoke).toHaveBeenLastCalledWith(
      "loci-research:usam-handoff-export",
      usamBinding,
    );
    await researchApi.listUsamHandoffs!();
    expect(electronMocks.invoke).toHaveBeenLastCalledWith(
      "loci-research:usam-handoffs",
    );
    await researchApi.openModelLibraryLink!("cellpose-sam-v2-checkpoint");
    expect(electronMocks.invoke).toHaveBeenLastCalledWith(
      "loci-research:model-library-link",
      "cellpose-sam-v2-checkpoint",
    );
    await researchApi.listCytAssistSections!();
    expect(electronMocks.invoke).toHaveBeenLastCalledWith("loci-research:cytassist-list");
    const cytAssistImport = {
      source_id: "a".repeat(32),
      source_sha256: "b".repeat(64),
      library_id: "CytAssist_FFPE_Mouse_Brain_Rep1",
      section_id: "A1",
      sample_id: "Mouse_Brain_1",
      space_ranger_version: "2.0.0",
    };
    await researchApi.importCytAssistSection!(cytAssistImport);
    expect(electronMocks.invoke).toHaveBeenLastCalledWith(
      "loci-research:cytassist-import",
      cytAssistImport,
    );
    await researchApi.cancelCytAssistImport!();
    expect(electronMocks.invoke).toHaveBeenLastCalledWith("loci-research:cytassist-cancel-import");
    await researchApi.searchCytAssistFeatures!({ id: "sec-1", query: "Hpca", limit: 25 });
    expect(electronMocks.invoke).toHaveBeenLastCalledWith(
      "loci-research:cytassist-search",
      { id: "sec-1", query: "Hpca", limit: 25 },
    );
    await researchApi.getCytAssistGene!({ id: "sec-1", feature_id: "ENSMUSG00000070570", offset: 0, limit: 1000 });
    expect(electronMocks.invoke).toHaveBeenLastCalledWith(
      "loci-research:cytassist-gene",
      { id: "sec-1", feature_id: "ENSMUSG00000070570", offset: 0, limit: 1000 },
    );
    const scope = { lane: "active", id: "b".repeat(36) } as const;
    await researchApi.cancelCytAssistGene!(scope);
    expect(electronMocks.invoke).toHaveBeenLastCalledWith("loci-research:cytassist-cancel-gene", scope);
    await researchApi.lookupCytAssistSpot!({ id: "sec-1", feature_id: "ENSMUSG00000070570", barcode: "AAACAAGTATCTCCCA-1" });
    expect(electronMocks.invoke).toHaveBeenLastCalledWith(
      "loci-research:cytassist-lookup",
      { id: "sec-1", feature_id: "ENSMUSG00000070570", barcode: "AAACAAGTATCTCCCA-1" },
    );
    for (const [api, channel] of [
      ["microsamStatus", "microsam-status"], ["cancelMicrosamDownload", "microsam-cancel-download"],
      ["plantsegStatus", "plantseg-status"], ["plantsegInstallPlan", "plantseg-install-plan"],
      ["installPlantSegRuntime", "plantseg-install-runtime"], ["installPlantSegModel", "plantseg-install-weights"],
      ["plantsegInstallProgress", "plantseg-install-progress"], ["cancelPlantSegInstall", "plantseg-install-cancel"],
    ] as const) {
      await researchApi[api]!();
      expect(electronMocks.invoke).toHaveBeenLastCalledWith("loci-research:" + channel);
    }
    await researchApi.setupMicrosam!("weights");
    expect(electronMocks.invoke).toHaveBeenLastCalledWith("loci-research:microsam-setup", "weights");
    await researchApi.microsamStatus!(undefined);
    expect(electronMocks.invoke).toHaveBeenLastCalledWith("loci-research:microsam-status");
    await researchApi.microsamStatus!("micro-sam-vit-t-lm");
    expect(electronMocks.invoke).toHaveBeenLastCalledWith("loci-research:microsam-status", "micro-sam-vit-t-lm");
    await researchApi.setupMicrosam!("download", "micro-sam-vit-l-lm");
    expect(electronMocks.invoke).toHaveBeenLastCalledWith("loci-research:microsam-setup", "download", "micro-sam-vit-l-lm");
    await researchApi.setupMicrosam!("weights", undefined);
    expect(electronMocks.invoke).toHaveBeenLastCalledWith("loci-research:microsam-setup", "weights");
    await researchApi.cancelMicrosamDownload!("micro-sam-vit-l-lm");
    expect(electronMocks.invoke).toHaveBeenLastCalledWith("loci-research:microsam-cancel-download", "micro-sam-vit-l-lm");
    await researchApi.cancelMicrosamDownload!(undefined);
    expect(electronMocks.invoke).toHaveBeenLastCalledWith("loci-research:microsam-cancel-download");
    await researchApi.setupPlantSeg!("weights");
    expect(electronMocks.invoke).toHaveBeenLastCalledWith("loci-research:plantseg-setup", "weights");
    await researchApi.stardistInstallPlan!();
    expect(electronMocks.invoke).toHaveBeenLastCalledWith("loci-research:stardist-install-plan");
    await researchApi.installStarDistRuntime!();
    expect(electronMocks.invoke).toHaveBeenLastCalledWith("loci-research:stardist-install-runtime");
    await researchApi.installTapenadeModel!();
    expect(electronMocks.invoke).toHaveBeenLastCalledWith("loci-research:stardist-install-tapenade-weights");
    await researchApi.installStarDist2DModel!();
    expect(electronMocks.invoke).toHaveBeenLastCalledWith("loci-research:stardist-install-stardist2d-weights");
    await researchApi.stardist2dStatus!(undefined);
    expect(electronMocks.invoke).toHaveBeenLastCalledWith("loci-research:stardist2d-status");
    await researchApi.setupStarDist2D!("weights", undefined);
    expect(electronMocks.invoke).toHaveBeenLastCalledWith("loci-research:stardist2d-setup", "weights");
    const dsb = "stardist-2d-paper-dsb2018";
    await researchApi.stardist2dStatus!(dsb);
    expect(electronMocks.invoke).toHaveBeenLastCalledWith("loci-research:stardist2d-status", dsb);
    await researchApi.setupStarDist2D!("weights", dsb);
    expect(electronMocks.invoke).toHaveBeenLastCalledWith("loci-research:stardist2d-setup", "weights", dsb);
    await researchApi.installStarDist2DModel!(dsb);
    expect(electronMocks.invoke).toHaveBeenLastCalledWith("loci-research:stardist-install-stardist2d-weights", dsb);
    await researchApi.stardistInstallProgress!();
    expect(electronMocks.invoke).toHaveBeenLastCalledWith("loci-research:stardist-install-progress");
    await researchApi.cancelStarDistInstall!();
    expect(electronMocks.invoke).toHaveBeenLastCalledWith("loci-research:stardist-install-cancel");
    const plane = { source_id: "a".repeat(32), source_sha256: "b".repeat(64), series: 0, t: 0, c: 1, z: 0, width: 64, height: 128 };
    const previewId = "c".repeat(32), previewSha = "d".repeat(64);
    for (const id of ["spotiflow-synth-3d", "spotiflow-smfish-3d"] as const) {
      await researchApi.spotiflow3DStatus!(id);
      expect(electronMocks.invoke).toHaveBeenLastCalledWith("loci-research:spotiflow3d-status", id);
      await researchApi.installSpotiflow3D!(id);
      expect(electronMocks.invoke).toHaveBeenLastCalledWith("loci-research:spotiflow3d-install", id);
      await researchApi.cancelSpotiflow3DDownload!(id);
      expect(electronMocks.invoke).toHaveBeenLastCalledWith("loci-research:spotiflow3d-cancel-download", id);
    }
    expect(() => researchApi.installSpotiflow3D!("/tmp/other.zip" as never)).toThrow(/registered/);
    for (const modelId of [undefined, "spotiflow-general", "spotiflow-synth-complex", "spotiflow-hybiss"] as const) {
      const selector = modelId === undefined ? [] : [modelId];
      await researchApi.spotiflowStatus!(modelId);
      expect(electronMocks.invoke).toHaveBeenLastCalledWith("loci-research:spotiflow-status", ...selector);
      await researchApi.setupSpotiflow!("weights", modelId);
      expect(electronMocks.invoke).toHaveBeenLastCalledWith("loci-research:spotiflow-setup", "weights", ...selector);
      await researchApi.installSpotiflowModel!(modelId);
      expect(electronMocks.invoke).toHaveBeenLastCalledWith("loci-research:spotiflow-install-weights", ...selector);
      await researchApi.previewSpotiflow!(plane, modelId);
      expect(electronMocks.invoke).toHaveBeenLastCalledWith("loci-research:execute", "spotiflow_preview",
        modelId === undefined ? plane : { ...plane, model_id: modelId });
      await researchApi.saveSpotiflow!(plane, previewId, previewSha, modelId);
      expect(electronMocks.invoke).toHaveBeenLastCalledWith("loci-research:spotiflow-adopt", plane, previewId, previewSha, ...selector);
    }
  });
});
