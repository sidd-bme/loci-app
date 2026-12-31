// @vitest-environment node

import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const spawnedChildren = vi.hoisted(() => [] as MockChild[]);

vi.mock("electron", () => ({
  app: {
    isPackaged: false,
    getAppPath: () => process.cwd(),
    getPath: () => "/tmp/loci-test",
  },
}));

vi.mock("node:child_process", () => ({
  spawn: vi.fn(() => {
    const child = new MockChild();
    spawnedChildren.push(child);
    return child;
  }),
}));

vi.mock("node:fs", () => ({
  existsSync: vi.fn(() => true),
}));

import {
  DURABLE_COMPUTE_TARGET_OPERATIONS,
  DURABLE_METHODS,
  DURABLE_RESEARCH_EXECUTE_OPERATIONS,
  EngineWorkerClient,
  EngineWorkerInterruptedError,
  isDurableWorkerRequest,
  sanitizedWorkerErrorMessage,
} from "./worker-client";

class MockChild extends EventEmitter {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly writes: string[] = [];
  killed = false;

  constructor() {
    super();
    this.stdin.on("data", (chunk) => this.writes.push(String(chunk)));
  }

  kill(): boolean {
    this.killed = true;
    return true;
  }

  respond(result: unknown): void {
    this.respondTo(this.writes.length - 1, result);
  }

  respondTo(writeIndex: number, result: unknown): void {
    const request = JSON.parse(this.writes.at(writeIndex) ?? "{}") as { id?: string };
    this.stdout.write(`${JSON.stringify({ id: request.id, result })}\n`);
  }
}

describe("EngineWorkerClient", () => {
  it("supervises a research job without an immediate zero timeout and can cancel it", async () => {
    vi.useFakeTimers();
    const client = new EngineWorkerClient();
    vi.stubEnv("ORT_DISABLE_TELEMETRY", "0");
    const pending = client.request("research_run", { job_id: "a".repeat(32) }, 0);
    vi.unstubAllEnvs();
    expect(spawn).toHaveBeenLastCalledWith(expect.any(String), expect.any(Array),
      expect.objectContaining({ env: expect.objectContaining({ ORT_DISABLE_TELEMETRY: "1" }) }));
    const rejection = expect(pending).rejects.toThrow("Analysis cancelled.");
    await vi.advanceTimersByTimeAsync(5000);
    expect(spawnedChildren[0].killed).toBe(false);
    expect(client.cancelCurrent()).toBe(true);
    await rejection;
    await client.dispose();
  });
  beforeEach(() => {
    spawnedChildren.length = 0;
  });

  afterEach(() => {
    vi.useRealTimers();
    for (const child of spawnedChildren) {
      child.stdin.destroy();
      child.stdout.destroy();
      child.stderr.destroy();
    }
  });

  it("redacts canonical local paths before an engine error can cross IPC", () => {
    expect(sanitizedWorkerErrorMessage(
      "Image does not exist: /Volumes/lab/study/private field.tif",
    )).toBe("Image does not exist: <local path>");
    expect(sanitizedWorkerErrorMessage(
      "Could not decode '/Users/researcher/Downloads/field.tif' safely.",
    )).toBe("Could not decode '<local path>' safely.");
    expect(sanitizedWorkerErrorMessage(
      "Image does not exist: /data/study/input.tif",
    )).toBe("Image does not exist: <local path>");
    expect(sanitizedWorkerErrorMessage(
      "Decoder failed under /System/Library/Frameworks/ImageIO.framework",
    )).toBe("Decoder failed under <local path>");
  });

  it("redacts a path-bearing worker process failure for requests and listeners", async () => {
    const client = new EngineWorkerClient();
    const invalidated = vi.fn();
    client.onInvalidated(invalidated);
    const inspection = client.request("inspect", {});
    const child = spawnedChildren[0];

    child.emit("error", new Error("spawn /Users/researcher/private/loci-engine ENOENT"));

    await expect(inspection).rejects.toThrow("spawn <local path>");
    await expect(inspection).rejects.toBeInstanceOf(EngineWorkerInterruptedError);
    expect(invalidated).toHaveBeenCalledWith({
      generation: 1,
      reason: expect.objectContaining({ message: "spawn <local path>" }),
    });
    await client.dispose();
  });

  it.each([
    ["research_project_clone", "OperationalError", "database or disk is full"],
    ["research_create", "OSError", "[Errno 28] No space left on device: '/Volumes/example/Temp study'"],
    ["research_project_export", "OSError", "[Errno 28] No space left on device"],
  ])("reports a full disk during %s and accepts a retry", async (method, type, message) => {
    const client = new EngineWorkerClient();
    const attempt = client.request(method, {});
    const child = spawnedChildren[0];
    const { id } = JSON.parse(child.writes[0]);
    child.stdout.write(JSON.stringify({ id, error: { type, message } }) + "\n");
    await expect(attempt).rejects.toThrow("Free space or choose another drive and try again.");
    await expect(attempt).rejects.not.toBeInstanceOf(EngineWorkerInterruptedError);
    const retry = client.request(method, {});
    child.respond("saved");
    await expect(retry).resolves.toBe("saved");
    await client.dispose();
  });

  it("bounds an unterminated stdout message before constructing a JSON line", async () => {
    const client = new EngineWorkerClient(64);
    const request = client.request("health", {});
    const rejection = expect(request).rejects.toThrow("bounded message size");
    const first = spawnedChildren[0];

    first.stdout.write(Buffer.alloc(65, 0x78));
    await rejection;
    expect(first.killed).toBe(true);

    const replacement = client.request<string>("health", {});
    spawnedChildren[1].respond("ready");
    await expect(replacement).resolves.toBe("ready");
    await client.dispose();
  });

  it("accepts a bounded JSON response fragmented across stdout chunks", async () => {
    const client = new EngineWorkerClient(1024);
    const request = client.request<{ status: string }>("health", {});
    const child = spawnedChildren[0];
    const responseId = (JSON.parse(child.writes[0]) as { id: string }).id;
    const response = Buffer.from(JSON.stringify({ id: responseId, result: { status: "ready" } }) + "\n");

    child.stdout.write(response.subarray(0, 11));
    child.stdout.write(response.subarray(11));
    await expect(request).resolves.toEqual({ status: "ready" });
    await client.dispose();
  });

  it("keeps a replacement worker alive when the cancelled worker exits late", async () => {
    const client = new EngineWorkerClient();
    const invalidated = vi.fn();
    client.onInvalidated(invalidated);

    const first = client.request("segment", { source: "first" });
    const firstRejection = expect(first).rejects.toThrow("Analysis cancelled.");
    const firstChild = spawnedChildren[0];
    expect(client.cancelCurrent()).toBe(true);
    await firstRejection;

    const second = client.request<{ count: number }>("segment", { source: "second" });
    const secondChild = spawnedChildren[1];
    firstChild.emit("exit", null, "SIGTERM");
    firstChild.emit("error", new Error("late old-worker error"));

    secondChild.respond({ count: 42 });
    await expect(second).resolves.toEqual({ count: 42 });
    expect(invalidated).toHaveBeenCalledTimes(1);
    expect(invalidated).toHaveBeenCalledWith({
      generation: 1,
      reason: expect.objectContaining({ message: "Analysis cancelled." }),
    });

    await client.dispose();
  });

  it("rejects a pre-cancelled request before spawning or registering worker work", async () => {
    const client = new EngineWorkerClient();
    const controller = new AbortController();
    controller.abort(new Error("Cancelled before worker registration"));

    await expect(client.request("segment", { source: "late" }, 180_000, controller.signal))
      .rejects.toThrow("Analysis cancelled.");
    expect(spawnedChildren).toHaveLength(0);
    expect(client.cancelCurrent()).toBe(false);
    await client.dispose();
  });

  it.each([
    ["research_xenium_field", "research_xenium_save"],
    ["research_cytometry_analyze", "research_cytometry_export"],
  ])("can cancel %s and drains an in-progress %s", async (read, write) => {
    const client = new EngineWorkerClient();
    const reading = client.request(read, {}, 0);
    const rejection = expect(reading).rejects.toThrow("cancelled");
    expect(client.cancelCurrent()).toBe(true);
    await rejection;
    const saving = client.request(write, {}, 0);
    const child = spawnedChildren[1];
    expect(client.cancelCurrent()).toBe(false);
    const closing = client.dispose();
    expect(child.killed).toBe(false);
    child.respond({ saved: true });
    await expect(saving).resolves.toEqual({ saved: true });
    await closing;
    expect(child.killed).toBe(true);
  });

  it("allows an in-flight export to finish instead of terminating its worker", async () => {
    const client = new EngineWorkerClient();
    const invalidated = vi.fn();
    client.onInvalidated(invalidated);

    const exporting = client.request<{ bundleName: string }>("export", {
      resultId: "result-1",
    });
    const child = spawnedChildren[0];

    expect(client.cancelCurrent()).toBe(false);
    expect(child.killed).toBe(false);

    child.respond({ bundleName: "sample_loci" });
    await expect(exporting).resolves.toEqual({ bundleName: "sample_loci" });
    expect(invalidated).not.toHaveBeenCalled();

    await client.dispose();
  });

  it("does not apply the generic request timeout to a durable export", async () => {
    vi.useFakeTimers();
    const client = new EngineWorkerClient();
    const exporting = client.request<{ bundleName: string }>("export", {}, 50);
    const child = spawnedChildren[0];

    await vi.advanceTimersByTimeAsync(500);
    expect(child.killed).toBe(false);

    child.respond({ bundleName: "slow_loci" });
    await expect(exporting).resolves.toEqual({ bundleName: "slow_loci" });
    await client.dispose();
  });

  it("treats a rendered-view export as durable publication", async () => {
    vi.useFakeTimers();
    const client = new EngineWorkerClient();
    const exporting = client.request<{ path: string }>("export_view", {}, 50);
    const child = spawnedChildren[0];

    await vi.advanceTimersByTimeAsync(500);
    expect(child.killed).toBe(false);

    child.respond({ path: "/exports/view.tiff" });
    await expect(exporting).resolves.toEqual({ path: "/exports/view.tiff" });
    await client.dispose();
  });

  it.each(["publish_working_result", "restore_working_result", "research_project_clone", "research_project_upgrade_copy", "research_workflow_export", "research_review_package_export", "research_mindgrab_extract", "research_share_instrument", "research_share_plate_assay"])(
    "treats %s as durable result-state publication",
    async (method) => {
      vi.useFakeTimers();
      const client = new EngineWorkerClient();
      const operation = client.request<{ resultId: string }>(method, {}, 50);
      const child = spawnedChildren[0];

      await vi.advanceTimersByTimeAsync(500);
      expect(child.killed).toBe(false);

      child.respond({ resultId: "result-1" });
      await expect(operation).resolves.toEqual({ resultId: "result-1" });
      await client.dispose();
    },
  );

  it.each(["export", "research_workflow_export", "research_review_package_export"])("waits for an in-flight %s before disposing its worker", async (method) => {
    const client = new EngineWorkerClient();
    const exporting = client.request<{ bundleName: string }>(method, {}, 0);
    const child = spawnedChildren[0];
    let disposed = false;

    const disposal = client.dispose().then(() => {
      disposed = true;
    });
    await Promise.resolve();
    expect(disposed).toBe(false);
    expect(child.killed).toBe(false);

    child.respond({ bundleName: "drained_loci" });
    await expect(exporting).resolves.toEqual({ bundleName: "drained_loci" });
    await disposal;
    expect(disposed).toBe(true);
    expect(child.killed).toBe(true);
  });

  it("waits for in-flight batch metadata publication before disposing", async () => {
    const client = new EngineWorkerClient();
    const publishing = client.request<{ files: Record<string, string> }>(
      "publish_batch_metadata",
      {},
    );
    const child = spawnedChildren[0];
    let disposed = false;

    const disposal = client.dispose().then(() => {
      disposed = true;
    });
    await Promise.resolve();
    expect(disposed).toBe(false);
    expect(child.killed).toBe(false);

    child.respond({ files: { manifest: "/batch/manifest.json" } });
    await expect(publishing).resolves.toEqual({
      files: { manifest: "/batch/manifest.json" },
    });
    await disposal;
    expect(disposed).toBe(true);
    expect(child.killed).toBe(true);
  });

  it("can force-dispose a worker after a durable shutdown grace period", async () => {
    const client = new EngineWorkerClient();
    const exporting = client.request("export", {});
    const exportRejection = expect(exporting).rejects.toThrow("Force quit requested");
    const child = spawnedChildren[0];
    let disposed = false;
    const disposal = client.dispose().then(() => {
      disposed = true;
    });

    await Promise.resolve();
    expect(disposed).toBe(false);
    client.forceDispose(new Error("Force quit requested"));

    await exportRejection;
    await disposal;
    expect(disposed).toBe(true);
    expect(child.killed).toBe(true);
  });

  it.each(["export", "research_workflow_export"])("does not let a later request timeout kill an active %s", async (method) => {
    vi.useFakeTimers();
    const client = new EngineWorkerClient();
    const exporting = client.request<{ bundleName: string }>(method, {}, 0);
    const laterInspection = client.request("inspect", {}, 50);
    const inspectionRejection = expect(laterInspection).rejects.toThrow(
      "inspect operation timed out",
    );
    const child = spawnedChildren[0];

    await vi.advanceTimersByTimeAsync(50);
    await inspectionRejection;
    expect(child.killed).toBe(false);

    child.respondTo(0, { bundleName: "protected_loci" });
    await expect(exporting).resolves.toEqual({ bundleName: "protected_loci" });
    await client.dispose();
  });

  it("does not protect an export queued behind a timed-out request", async () => {
    vi.useFakeTimers();
    const client = new EngineWorkerClient();
    const inspection = client.request("inspect", {}, 50);
    const exporting = client.request("export", {});
    const inspectionRejection = expect(inspection).rejects.toThrow(
      "inspect operation timed out",
    );
    const exportRejection = expect(exporting).rejects.toThrow(
      "inspect operation timed out",
    );
    const child = spawnedChildren[0];

    await vi.advanceTimersByTimeAsync(50);
    await Promise.all([inspectionRejection, exportRejection]);
    expect(child.killed).toBe(true);
    await client.dispose();
  });

  it("allows cancellation before a queued export has started", async () => {
    const client = new EngineWorkerClient();
    const segmenting = client.request("segment", {});
    const exporting = client.request("export", {});
    const segmentRejection = expect(segmenting).rejects.toThrow("Analysis cancelled.");
    const exportRejection = expect(exporting).rejects.toThrow("Analysis cancelled.");
    const child = spawnedChildren[0];

    expect(client.cancelCurrent()).toBe(true);
    await Promise.all([segmentRejection, exportRejection]);
    expect(child.killed).toBe(true);
    await client.dispose();
  });

  it("cancels segmentation even when preview inspection is queued on the same worker", async () => {
    const client = new EngineWorkerClient();
    const inspect = client.request("inspect", { source: "plate-a" });
    const segment = client.request("segment", { source: "plate-a" });
    const inspectRejection = expect(inspect).rejects.toThrow("Analysis cancelled.");
    const segmentRejection = expect(segment).rejects.toThrow("Analysis cancelled.");
    const child = spawnedChildren[0];

    expect(client.cancelCurrent()).toBe(true);
    expect(child.killed).toBe(true);
    await Promise.all([inspectRejection, segmentRejection]);

    await client.dispose();
  });

  it("does not terminate a worker when no cancellable request is pending", async () => {
    const client = new EngineWorkerClient();
    const health = client.request<string>("health", {});
    const child = spawnedChildren[0];
    child.respond("ready");
    await expect(health).resolves.toBe("ready");

    expect(client.cancelCurrent()).toBe(false);
    expect(child.killed).toBe(false);

    await client.dispose();
  });

  it("invalidates a timed-out generation once and accepts work on the next generation", async () => {
    vi.useFakeTimers();
    const client = new EngineWorkerClient();
    const invalidated = vi.fn();
    client.onInvalidated(invalidated);

    const timedOut = client.request("inspect", {}, 50);
    const timedOutRejection = expect(timedOut).rejects.toThrow("inspect operation timed out");
    const firstChild = spawnedChildren[0];
    await vi.advanceTimersByTimeAsync(50);
    await timedOutRejection;

    const next = client.request<string>("inspect", {}, 50);
    const secondChild = spawnedChildren[1];
    firstChild.emit("exit", null, "SIGTERM");
    secondChild.respond("ready");

    await expect(next).resolves.toBe("ready");
    expect(invalidated).toHaveBeenCalledTimes(1);
    expect(invalidated.mock.calls[0][0].generation).toBe(1);
    expect(invalidated.mock.calls[0][0].reason.message).toContain("inspect operation timed out");

    await client.dispose();
  });

  it("classifies actual top-level and nested mutating RPCs as durable and keeps reads non-durable", () => {
    const durableMutations: Array<[string, Record<string, unknown>]> = [
      ["research_statistics_figure_export", {}],
      ["research_lif_unmix_export", {}],
      ["research_observation_contrast_export", {}],
      ["research_observation_population_export", {}],
      ["research_lineage_append", {}],
      ["research_lineage_export", {}],
      ["research_usam_handoff_export", {}],
      ["research_vision_handoff", {}],
      ["research_export_correction_effect", {}],
      ["research_stack_spots_export", {}],
      ["research_stack_spots_counts_export", {}],
      ["research_radial_profile_export", {}],
      ["research_particle_motion_export", {}],
      ["research_intensity_export_grant", {}],
      ["research_spatial_density_export_grant", {}],
      ["research_wound_closure_export_grant", {}],
      ["research_large_export_grant", {}],
      ["research_large_exchange_grant", {}],
      ["research_labels_import_grant", {}],
      ["research_method_import", {}],
      ["research_method_rights_review", {}],
      ["research_method_output_grant", {}],
      ["research_method_input_export", {}],
      ["research_spotiflow_adopt", {}],
      ["research_spotiflow_import", {}],
      ["research_stardist2d_install", {}],
      ["research_stardist2d_register", {}],
      ["research_microsam_install", {}],
      ["research_instanseg_install", {}],
      ["research_care_planaria_install", {}],
      ["research_visium_save", {}],
      ["research_visium_export", {}],
      ["research_training_export", {}],
      ["research_training_import", {}],
      ["research_workspace_visibility", {}],
      ["research_source_order", {}],
      ["research_agent_session_control", {}],
      ["research_cancel", {}],
      ["setup_model_import", {}],
      ["tissue_model_import", {}],
      ["research_execute", { operation: "save_source_view" }],
      ["research_execute", { operation: "annotate_source" }],
      ["research_execute", { operation: "sample_sheet_apply" }],
      ["research_execute", { operation: "correct_result" }],
      ["research_execute", { operation: "annotation_evaluation_run" }],
      ["research_execute", { operation: "intensity_save" }],
      ["research_execute", { operation: "spatial_density_save" }],
      ["research_execute", { operation: "experiment_observations_create" }],
      ["research_execute", { operation: "scientific_data_export" }],
      ["research_execute", { operation: "remote_submit" }],
      ["research_execute", { operation: "remote_profile_test" }],
      ["research_execute", { operation: "remote_readiness" }],
      ["research_execute", { operation: "remote_status" }],
      ["research_execute", { operation: "volume_region_save" }],
      ["research_execute", { operation: "volume_sphere_save" }],
      ["research_execute", { operation: "volume_view_presence" }],
      ["research_execute", { operation: "volume_view_request_fail" }],
      ["research_execute", { operation: "select_result" }],
      ["research_execute", { operation: "training_adopt" }],
      ["research_execute", { operation: "training_freeze" }],
      ["research_execute", { operation: "training_remote", request: { action: "refresh" } }],
      ["research_execute", { operation: "training_remote", request: { action: "retrieve" } }],
      ["research_execute", { operation: "training_share" }],
      ["research_execute", { operation: "training_unshare" }],
      ["research_execute", { operation: "batch_channel_colors", request: { source_ids: ["a".repeat(32)], preview_only: false } }],
      ["research_execute", { operation: "batch_channel_colors", request: { source_ids: ["a".repeat(32)] } }],
      ["research_compute_targets", { operation: "import_ssh" }],
      ["research_compute_targets", { operation: "save" }],
      ["research_compute_targets", { operation: "test" }],
      ["research_compute_targets", { operation: "use" }],
      ["research_compute_targets", { operation: "plan_setup" }],
      ["research_compute_targets", { operation: "plan_downloaded" }],
      ["research_compute_targets", { operation: "apply_setup" }],
      ["research_compute_targets", { operation: "setup_status" }],
      ["research_compute_targets", { operation: "setup_grant" }],
    ];
    for (const [method, params] of durableMutations) {
      expect(isDurableWorkerRequest(method, params), `${method} ${JSON.stringify(params)}`).toBe(true);
    }

    const nonDurableReads: Array<[string, Record<string, unknown>]> = [
      ["research_navigation_snapshot", {}],
      ["research_snapshot", {}],
      ["research_activity", {}],
      ["research_result_search", {}],
      ["research_batch_export_plan", {}],
      ["research_data_export_plan", {}],
      ["research_intensity_export_plan", {}],
      ["research_stardist2d_status", {}],
      ["research_visium_inspect", {}],
      ["research_execute", { operation: "viewer_tile" }],
      ["research_execute", { operation: "population_query" }],
      ["research_execute", { operation: "population_gate_export" }],
      ["research_execute", { operation: "population_group_export" }],
      ["research_execute", { operation: "batch_channel_colors", request: { source_ids: ["a".repeat(32)], preview_only: true } }],
      ["research_execute", { operation: "volume_region_list" }],
      ["research_execute", { operation: "volume_region_inspect" }],
      ["research_execute", { operation: "volume_sphere_list" }],
      ["research_execute", { operation: "volume_sphere_inspect" }],
      ["research_execute", { operation: "volume_view_requests" }],
      ["research_execute", { operation: "training_detail" }],
      ["research_execute", { operation: "training_release" }],
      ["research_execute", { operation: "training_field" }],
      ["research_execute", { operation: "training_predict" }],
      ["research_execute", { operation: "training_view" }],
      ["research_execute", { operation: "training_original" }],
      ["research_execute", { operation: "training_library" }],
      ["research_execute", { operation: "training_plan" }],
      ["research_execute", { operation: "training_status" }],
      ["research_execute", { operation: "remote_profile_list" }],
      ["research_execute", { operation: "remote_run_list" }],
      ["research_execute", { operation: "remote_logs" }],
      ["research_execute", { operation: "remote_analysis_plan" }],
      ["research_execute", { operation: "annotation_evaluation_get" }],
      ["research_execute", { operation: "result" }],
      ["research_compute_targets", { operation: "list" }],
      ["research_compute_targets", { operation: "inspect_host" }],
      ["research_compute_targets", { operation: "worker_offer" }],
    ];
    for (const [method, params] of nonDurableReads) {
      expect(isDurableWorkerRequest(method, params), `${method} ${JSON.stringify(params)}`).toBe(false);
    }
    expect(DURABLE_RESEARCH_EXECUTE_OPERATIONS.has("volume_view_request_cancel")).toBe(false);
    expect(DURABLE_METHODS.size).toBeGreaterThan(70);
    expect(DURABLE_RESEARCH_EXECUTE_OPERATIONS.size).toBeGreaterThan(50);
    expect(DURABLE_COMPUTE_TARGET_OPERATIONS.size).toBeGreaterThan(15);
  });

  it("drains a durable write queued behind an in-flight read during dispose, rejects new work, and stops trailing reads", async () => {
    const client = new EngineWorkerClient();
    const read = client.request<{ ok: boolean }>("research_navigation_snapshot", {});
    const write = client.request<{ saved: boolean }>("research_execute", {
      project: "/study",
      operation: "sample_sheet_apply",
      request: {},
    });
    const trailingRead = client.request<{ ok: boolean }>("research_activity", {});
    const trailingRejection = expect(trailingRead).rejects.toThrow("Analysis cancelled.");
    const child = spawnedChildren[0];

    let disposed = false;
    const disposal = client.dispose().then(() => {
      disposed = true;
    });
    await Promise.resolve();
    expect(disposed).toBe(false);
    expect(child.killed).toBe(false);

    // No new work may be accepted once shutdown drain has started.
    await expect(client.request("research_lineage_export", {})).rejects.toThrow(/shutting down/i);

    // Completing the leading read must keep draining while the queued write runs.
    child.respondTo(0, { ok: true });
    await expect(read).resolves.toEqual({ ok: true });
    await Promise.resolve();
    expect(disposed).toBe(false);
    expect(child.killed).toBe(false);

    // Once the queued durable write settles, disposal completes without waiting for trailing reads.
    child.respondTo(1, { saved: true });
    await expect(write).resolves.toEqual({ saved: true });
    await disposal;
    await trailingRejection;
    expect(disposed).toBe(true);
    expect(child.killed).toBe(true);
  });

  it("does not time out nested durable research_execute writes under the default timeout", async () => {
    vi.useFakeTimers();
    const client = new EngineWorkerClient();
    const saving = client.request<{ saved: boolean }>(
      "research_execute",
      { project: "/study", operation: "intensity_save", request: {} },
      50,
    );
    const child = spawnedChildren[0];

    await vi.advanceTimersByTimeAsync(500);
    expect(child.killed).toBe(false);

    child.respond({ saved: true });
    await expect(saving).resolves.toEqual({ saved: true });
    await client.dispose();
  });

  it("lets a hung read ahead of a queued durable write still time out during dispose", async () => {
    vi.useFakeTimers();
    const client = new EngineWorkerClient();
    const hungRead = client.request("research_navigation_snapshot", {}, 50);
    const queuedWrite = client.request("research_lineage_export", {}, 0);
    const hungRejection = expect(hungRead).rejects.toThrow("research_navigation_snapshot operation timed out");
    const queuedRejection = expect(queuedWrite).rejects.toThrow("research_navigation_snapshot operation timed out");
    const child = spawnedChildren[0];

    const disposal = client.dispose();
    await Promise.resolve();
    expect(child.killed).toBe(false);

    await vi.advanceTimersByTimeAsync(50);
    await Promise.all([hungRejection, queuedRejection, disposal]);
    expect(child.killed).toBe(true);
  });

  it("completes graceful disposal when a queued durable write fails or hits disk-full", async () => {
    const client = new EngineWorkerClient();
    const read = client.request("research_navigation_snapshot", {});
    const clone = client.request("research_project_clone", {});
    const child = spawnedChildren[0];
    const cloneId = (JSON.parse(child.writes[1]) as { id: string }).id;

    const disposal = client.dispose();
    child.respondTo(0, { sources: [] });
    await expect(read).resolves.toEqual({ sources: [] });
    child.stdout.write(
      JSON.stringify({
        id: cloneId,
        error: { type: "OSError", message: "[Errno 28] No space left on device" },
      }) + "\n",
    );

    await expect(clone).rejects.toThrow("Free space or choose another drive and try again.");
    await disposal;
    expect(child.killed).toBe(true);
  });

  it("parses framed LOCIBIN1 binary volume responses across fragmented chunks and rejects malformed/oversize frames (N-09)", async () => {
    const client = new EngineWorkerClient(1024);
    const pending = client.request<{ context: { data_bytes: Uint8Array; byte_length: number }; focus: { data_bytes: Uint8Array } }>(
      "research_execute",
      { project: "/study", operation: "viewer_volume", request: { source_id: "a".repeat(32) } },
    );
    const child = spawnedChildren[0];
    const req = JSON.parse(child.writes[0]) as { id: string; binary?: boolean };
    expect(req.binary).toBe(true);

    // Binary payload deliberately contains 0x0a newline bytes to prove frame parser never splits on binary newlines!
    const ctxPayload = Buffer.from([0x00, 0x0a, 0x0d, 0xff, 0x10, 0x0a]);
    const focPayload = Buffer.from([0x42, 0x0a, 0x7f, 0x80]);
    const header = Buffer.from(
      JSON.stringify({
        id: req.id,
        result: { context: { byte_length: ctxPayload.length }, focus: { byte_length: focPayload.length } },
        _binary_parts: [
          { path: ["context", "data_bytes"], offset: 0, length: ctxPayload.length },
          { path: ["focus", "data_bytes"], offset: ctxPayload.length, length: focPayload.length },
        ],
      }),
      "utf8",
    );
    const full = Buffer.concat([
      Buffer.from(`LOCIBIN1 ${header.length} ${ctxPayload.length + focPayload.length}\n`, "ascii"),
      header,
      ctxPayload,
      focPayload,
    ]);
    // Feed in fragmented 7-byte chunks!
    for (let i = 0; i < full.length; i += 7) {
      child.stdout.write(full.subarray(i, i + 7));
    }
    const result = await pending;
    expect([...result.context.data_bytes]).toEqual([...ctxPayload]);
    expect([...result.focus.data_bytes]).toEqual([...focPayload]);
    expect(result.context.data_bytes.byteOffset).toBe(0);

    // Malformed prototype-pollution binary path fails closed and kills worker.
    const badReq = client.request("research_execute", { project: "/study", operation: "viewer_volume", request: {} });
    const badId = (JSON.parse(child.writes[1]) as { id: string }).id;
    const badHeader = Buffer.from(
      JSON.stringify({
        id: badId,
        result: { context: {} },
        _binary_parts: [{ path: ["__proto__", "polluted"], offset: 0, length: 2 }],
      }),
      "utf8",
    );
    child.stdout.write(Buffer.concat([Buffer.from(`LOCIBIN1 ${badHeader.length} 2\n`, "ascii"), badHeader, Buffer.from([1, 2])]));
    await expect(badReq).rejects.toThrow(/malformed binary frame/i);
    expect(child.killed).toBe(true);

    // Oversize binary frame header fails closed BEFORE accumulating bytes!
    const bigReq = client.request("research_execute", { project: "/study", operation: "viewer_volume", request: {} });
    const child2 = spawnedChildren[1];
    child2.stdout.write("LOCIBIN1 64 4096\n");
    await expect(bigReq).rejects.toThrow(/exceeded its bounded message size/i);
    expect(child2.killed).toBe(true);
    await client.dispose();
  });

  it("retires idle auxiliary workers after idleTimeoutMs without invalidating and respawns cleanly on next request (N-11)", async () => {
    vi.useFakeTimers();
    const invalidated = vi.fn();
    const client = new EngineWorkerClient(undefined, { idleTimeoutMs: 500 });
    client.onInvalidated(invalidated);

    const first = client.request("inspect", { id: 1 });
    const child1 = spawnedChildren[0];
    child1.respondTo(0, { ok: 1 });
    await expect(first).resolves.toEqual({ ok: 1 });

    // Not retired before idleTimeoutMs; a new request cancels the timer.
    await vi.advanceTimersByTimeAsync(300);
    expect(child1.killed).toBe(false);
    const second = client.request("inspect", { id: 2 });
    await vi.advanceTimersByTimeAsync(1_000);
    // Still pending: must NOT retire while a request is in flight!
    expect(child1.killed).toBe(false);
    child1.respondTo(1, { ok: 2 });
    await expect(second).resolves.toEqual({ ok: 2 });

    // Once idle for idleTimeoutMs, retire quietly without invalidation errors.
    await vi.advanceTimersByTimeAsync(500);
    expect(child1.killed).toBe(true);
    expect(invalidated).not.toHaveBeenCalled();

    // Next request transparently spawns a fresh worker process.
    const third = client.request("inspect", { id: 3 });
    expect(spawnedChildren).toHaveLength(2);
    spawnedChildren[1].respondTo(0, { ok: 3 });
    await expect(third).resolves.toEqual({ ok: 3 });

    expect(() => new EngineWorkerClient(undefined, { idleTimeoutMs: 0 })).toThrow(/idle timeout/i);
    await client.dispose();
  });

  it("protects queued durable writes during dispose from trailing read timeouts and cancelCurrent (N-05)", async () => {
    vi.useFakeTimers();
    const client = new EngineWorkerClient();
    const headRead = client.request<{ ok: boolean }>("research_navigation_snapshot", {}, 5_000);
    const queuedWrite = client.request<{ saved: boolean }>(
      "research_execute",
      { project: "/study", operation: "volume_region_save", request: {} },
      50,
    );
    const trailingRead = client.request("research_activity", {}, 50);
    const trailingRejection = expect(trailingRead).rejects.toThrow("research_activity operation timed out");
    const child = spawnedChildren[0];

    const disposal = client.dispose();
    await vi.advanceTimersByTimeAsync(50);
    await trailingRejection;
    // Trailing non-head read timing out must NOT kill the worker while headRead and queuedWrite are pending.
    expect(child.killed).toBe(false);

    child.respondTo(0, { ok: true });
    await expect(headRead).resolves.toEqual({ ok: true });
    expect(child.killed).toBe(false);

    child.respondTo(1, { saved: true });
    await expect(queuedWrite).resolves.toEqual({ saved: true });
    await disposal;
    expect(child.killed).toBe(true);

    // During dispose, cancelCurrent must not terminate a worker with a queued durable write behind a cancellable job.
    const client2 = new EngineWorkerClient();
    const run = client2.request<{ ok: boolean }>("research_run", { job_id: "a".repeat(32) }, 0);
    const adopt = client2.request<{ adopted: boolean }>(
      "research_execute",
      { project: "/study", operation: "training_adopt", request: {} },
      0,
    );
    const child2 = spawnedChildren[1];
    const disposal2 = client2.dispose();
    expect(client2.cancelCurrent()).toBe(false);
    expect(child2.killed).toBe(false);
    child2.respondTo(0, { ok: true });
    await expect(run).resolves.toEqual({ ok: true });
    child2.respondTo(1, { adopted: true });
    await expect(adopt).resolves.toEqual({ adopted: true });
    await disposal2;
    expect(child2.killed).toBe(true);
  });

  it("honors idle holds across idleTimeoutMs and releases or retires promptly once cleared (N-11)", async () => {
    vi.useFakeTimers();
    const client = new EngineWorkerClient(undefined, { idleTimeoutMs: 1_000 });

    const first = client.request("research_execute", { operation: "training_field", request: { include_detail: true } });
    const child1 = spawnedChildren[0];
    child1.respondTo(0, { detail: { token: "a".repeat(32) } });
    await first;
    const gen1 = client.activeGeneration();
    expect(gen1).toBe(1);

    // Hold for 10 s (longer than 1 s idleTimeoutMs).
    expect(client.holdIdleUntil(Date.now() + 10_000, gen1!)).toBe(true);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(child1.killed).toBe(false);
    expect(client.activeGeneration()).toBe(1);

    // Intermediate request keeps the worker alive without extending beyond the hold unless updated.
    const second = client.request("research_execute", { operation: "training_detail", request: {} });
    child1.respondTo(1, { layers: [] });
    await second;
    await vi.advanceTimersByTimeAsync(4_999);
    expect(child1.killed).toBe(false);

    // Retires cleanly right at the hold deadline.
    await vi.advanceTimersByTimeAsync(1);
    expect(child1.killed).toBe(true);
    expect(client.activeGeneration()).toBeNull();

    // Hold on stale generation is ignored and does not leak to generation 2.
    const third = client.request("research_execute", { operation: "training_original", request: {} });
    const child2 = spawnedChildren[1];
    child2.respondTo(0, { ok: true });
    await third;
    expect(client.activeGeneration()).toBe(2);
    expect(client.holdIdleUntil(Date.now() + 60_000, 1)).toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(child2.killed).toBe(true);

    // Clearing a hold after idleTimeoutMs has elapsed retires immediately.
    const fourth = client.request("research_execute", { operation: "training_field", request: {} });
    const child3 = spawnedChildren[2];
    child3.respondTo(0, { ok: true });
    await fourth;
    expect(client.holdIdleUntil(Date.now() + 10_000, 3)).toBe(true);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(child3.killed).toBe(false);
    client.clearIdleHold(3);
    expect(child3.killed).toBe(true);

    // retireIfIdle respects pending requests and generation.
    const fifth = client.request("research_execute", { operation: "training_original", request: {} });
    const child4 = spawnedChildren[3];
    expect(client.retireIfIdle()).toBe(false);
    child4.respondTo(0, { ok: true });
    await fifth;
    expect(client.retireIfIdle(999)).toBe(false);
    expect(child4.killed).toBe(false);
    expect(client.retireIfIdle(4)).toBe(true);
    expect(child4.killed).toBe(true);

    await client.dispose();
  });

  it("enforces the exact LOCIBIN1 context/focus binary frame contract and rejects invalid frames", async () => {
    const sendFrame = (
      child: MockChild,
      headerObj: Record<string, unknown>,
      binaryBytes: Buffer,
    ) => {
      const header = Buffer.from(JSON.stringify(headerObj), "utf8");
      child.stdout.write(
        Buffer.concat([
          Buffer.from(`LOCIBIN1 ${header.length} ${binaryBytes.length}\n`, "ascii"),
          header,
          binaryBytes,
        ]),
      );
    };

    // Valid context-only frame with focus: null succeeds.
    const client = new EngineWorkerClient(1024);
    const ctxOnly = client.request<{ context: { data_bytes: Uint8Array; byte_length: number }; focus: null }>(
      "research_execute",
      { project: "/study", operation: "viewer_volume", request: {} },
    );
    const child = spawnedChildren[0];
    const reqId = (JSON.parse(child.writes[0]) as { id: string }).id;
    const ctxBytes = Buffer.from([1, 2, 3, 4]);
    sendFrame(
      child,
      {
        id: reqId,
        result: { context: { byte_length: 4 }, focus: null },
        _binary_parts: [{ path: ["context", "data_bytes"], offset: 0, length: 4 }],
      },
      ctxBytes,
    );
    const resolved = await ctxOnly;
    expect([...resolved.context.data_bytes]).toEqual([1, 2, 3, 4]);
    expect(resolved.context.data_bytes.byteOffset).toBe(0);
    expect(resolved.focus).toBeNull();

    // Every contract violation fails closed and kills the worker.
    const invalidCases: Array<{
      name: string;
      method?: string;
      params?: Record<string, unknown>;
      build: (id: string) => { header: Record<string, unknown>; payload: Buffer };
    }> = [
      {
        name: "arbitrary path",
        build: (id) => ({
          header: {
            id,
            result: { other: { byte_length: 2 } },
            _binary_parts: [{ path: ["other", "data_bytes"], offset: 0, length: 2 }],
          },
          payload: Buffer.from([1, 2]),
        }),
      },
      {
        name: "focus without context",
        build: (id) => ({
          header: {
            id,
            result: { focus: { byte_length: 2 } },
            _binary_parts: [{ path: ["focus", "data_bytes"], offset: 0, length: 2 }],
          },
          payload: Buffer.from([1, 2]),
        }),
      },
      {
        name: "reversed order (focus then context)",
        build: (id) => ({
          header: {
            id,
            result: { context: { byte_length: 2 }, focus: { byte_length: 2 } },
            _binary_parts: [
              { path: ["focus", "data_bytes"], offset: 0, length: 2 },
              { path: ["context", "data_bytes"], offset: 2, length: 2 },
            ],
          },
          payload: Buffer.from([1, 2, 3, 4]),
        }),
      },
      {
        name: "duplicate context path",
        build: (id) => ({
          header: {
            id,
            result: { context: { byte_length: 2 } },
            _binary_parts: [
              { path: ["context", "data_bytes"], offset: 0, length: 2 },
              { path: ["context", "data_bytes"], offset: 2, length: 2 },
            ],
          },
          payload: Buffer.from([1, 2, 3, 4]),
        }),
      },
      {
        name: "overlapping offsets",
        build: (id) => ({
          header: {
            id,
            result: { context: { byte_length: 3 }, focus: { byte_length: 3 } },
            _binary_parts: [
              { path: ["context", "data_bytes"], offset: 0, length: 3 },
              { path: ["focus", "data_bytes"], offset: 1, length: 3 },
            ],
          },
          payload: Buffer.from([1, 2, 3, 4]),
        }),
      },
      {
        name: "non-contiguous gap between parts",
        build: (id) => ({
          header: {
            id,
            result: { context: { byte_length: 2 }, focus: { byte_length: 2 } },
            _binary_parts: [
              { path: ["context", "data_bytes"], offset: 0, length: 2 },
              { path: ["focus", "data_bytes"], offset: 3, length: 2 },
            ],
          },
          payload: Buffer.from([1, 2, 0, 3, 4]),
        }),
      },
      {
        name: "surplus trailing binary bytes",
        build: (id) => ({
          header: {
            id,
            result: { context: { byte_length: 2 } },
            _binary_parts: [{ path: ["context", "data_bytes"], offset: 0, length: 2 }],
          },
          payload: Buffer.from([1, 2, 3]),
        }),
      },
      {
        name: "byte_length mismatch",
        build: (id) => ({
          header: {
            id,
            result: { context: { byte_length: 5 } },
            _binary_parts: [{ path: ["context", "data_bytes"], offset: 0, length: 2 }],
          },
          payload: Buffer.from([1, 2]),
        }),
      },
      {
        name: "pre-existing data_base64 on section",
        build: (id) => ({
          header: {
            id,
            result: { context: { byte_length: 2, data_base64: "AQI=" } },
            _binary_parts: [{ path: ["context", "data_bytes"], offset: 0, length: 2 }],
          },
          payload: Buffer.from([1, 2]),
        }),
      },
      {
        name: "focus object present without matching binary part",
        build: (id) => ({
          header: {
            id,
            result: { context: { byte_length: 2 }, focus: { byte_length: 2 } },
            _binary_parts: [{ path: ["context", "data_bytes"], offset: 0, length: 2 }],
          },
          payload: Buffer.from([1, 2]),
        }),
      },
      {
        name: "zero-length binary part",
        build: (id) => ({
          header: {
            id,
            result: { context: { byte_length: 0 } },
            _binary_parts: [{ path: ["context", "data_bytes"], offset: 0, length: 0 }],
          },
          payload: Buffer.alloc(0),
        }),
      },
      {
        name: "binary frame on non-binary request",
        method: "inspect",
        params: {},
        build: (id) => ({
          header: {
            id,
            result: { context: { byte_length: 2 } },
            _binary_parts: [{ path: ["context", "data_bytes"], offset: 0, length: 2 }],
          },
          payload: Buffer.from([1, 2]),
        }),
      },
    ];

    for (const testCase of invalidCases) {
      const req = client.request(
        testCase.method ?? "research_execute",
        testCase.params ?? { project: "/study", operation: "viewer_volume", request: {} },
      );
      const activeChild = spawnedChildren.at(-1)!;
      const id = (JSON.parse(activeChild.writes.at(-1)!) as { id: string }).id;
      const { header, payload } = testCase.build(id);
      sendFrame(activeChild, header, payload);
      await expect(req, testCase.name).rejects.toThrow(/malformed binary frame/i);
      expect(activeChild.killed, testCase.name).toBe(true);
    }

    await client.dispose();
  });
});
