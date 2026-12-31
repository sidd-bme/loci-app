import { app } from "electron";
import { ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer?: NodeJS.Timeout;
  generation: number;
  method: string;
  durable: boolean;
  binary: boolean;
  sequence: number;
}

interface DurableDrainWaiter {
  generation: number;
  resolve: () => void;
}

interface WorkerBinaryPart {
  path: string[];
  offset: number;
  length: number;
}

interface WorkerResponse {
  id: string | null;
  result?: unknown;
  error?: { type?: string; message?: string };
  _binary_parts?: WorkerBinaryPart[];
}

interface PendingBinaryFrame {
  headerBytes: number;
  binaryBytes: number;
  totalBytes: number;
  chunks: Buffer[];
  receivedBytes: number;
}

interface WorkerInstance {
  child: ChildProcessWithoutNullStreams;
  generation: number;
  stdoutChunks: Buffer[];
  stdoutBytes: number;
  binaryFrame: PendingBinaryFrame | null;
  invalidated: boolean;
  stoppingReason?: Error;
  idleSinceMs: number | null;
  idleHoldUntilMs: number | null;
}

const MAX_BINARY_HEADER_BYTES = 4 * 1024 * 1024;
const BINARY_FRAME_SECTIONS = ["context", "focus"] as const;

export interface WorkerInvalidationEvent {
  generation: number;
  reason: Error;
}

export type WorkerInvalidationListener = (event: WorkerInvalidationEvent) => void;

export interface EngineWorkerOptions {
  /** Retire the idle child process after this many milliseconds with zero pending requests. */
  idleTimeoutMs?: number;
}

// Cancellation is implemented by terminating the isolated engine process. Keep
// this allowlist deliberately narrow: methods that publish durable output must
// be allowed to finish so they cannot leave an unrecorded or incomplete batch.
const CANCELLABLE_METHODS = new Set(["segment", "research_run", "research_data_export_plan",
  "research_cytometry_inspect", "research_cytometry_analyze", "research_cytometry_strategy",
  "research_xenium_inspect", "research_xenium_field"]);
// Top-level worker RPCs that write durable study, export, grant, model, or
// runtime state. Pinned to actual mutating engine handlers (never naming patterns).
export const DURABLE_METHODS = new Set([
  // Instruments, boundary comparisons, Visium HD, and CytAssist writes/exports
  "research_instrument_create", "research_instrument_add", "research_instrument_pin",
  "research_instrument_relink", "research_instrument_export",
  "research_cytometry_export",
  "research_share_instrument", "research_share_plate_groups", "research_share_plate_assay",
  "research_xenium_save", "research_boundary_save", "research_boundary_export", "research_boundary_access",
  "research_visium_save", "research_visium_csv", "research_visium_export",
  "research_cytassist_import", "research_cytassist_save_view",
  "research_cytassist_region_export", "research_cytassist_relink_apply",
  // Lineage, OrganoidTracker, Spotiflow, and controlled-method writes/exports
  "research_organoidtracker_import", "research_organoid_positions_adopt", "research_organoid_positions_install",
  "research_lineage_append", "research_lineage_export",
  "research_spotiflow_adopt", "research_spotiflow_import",
  "research_method_import", "research_method_rights_review",
  "research_method_output_grant", "research_method_input_export",
  // Model/runtime installs, registrations, and training archive interchange
  "research_cuda_provision", "research_spotiflow_provision",
  "research_stardist_provision", "research_plantseg_provision",
  "research_plantseg_install", "research_plantseg_register",
  "research_spotiflow3d_install", "research_spotiflow_install", "research_spotiflow_register",
  "research_tapenade_install", "research_tapenade_register",
  "research_stardist2d_install", "research_stardist2d_register",
  "research_care_planaria_install", "research_embryo_install",
  "research_microsam_install", "research_livecell_install", "research_specialist_install", "research_instanseg_install",
  "research_training_export", "research_training_import",
  // Study lifecycle, interchange, exports, grants, handoffs, and conversions
  "research_virtual_stain", "research_volume_model_preview", "research_mindgrab_extract",
  "research_vendor_convert", "research_image_convert", "research_lif_unmix_export",
  "research_agent_access", "research_agent_session_control",
  "research_project_export", "research_project_import",
  "research_project_clone", "research_project_upgrade_copy",
  "research_recipe_export", "research_recipe_import",
  "research_source_annotations_export", "research_source_annotations_import",
  "research_source_rendered_export", "research_volume_region_export", "research_volume_contacts_export",
  "research_review_package_export", "research_statistics_figure_export",
  "research_export_correction_effect", "research_stack_spots_export", "research_stack_spots_counts_export",
  "research_radial_profile_export", "research_particle_motion_export",
  "research_observation_contrast_export", "research_observation_population_export",
  "research_data_export_grant", "research_intensity_export_grant",
  "research_spatial_density_export_grant", "research_wound_closure_export_grant",
  "research_large_export_grant", "research_large_exchange_grant", "research_labels_import_grant",
  "research_usam_handoff_export", "research_vision_handoff",
  "research_import_legacy_project", "research_relink", "research_export", "research_workflow_export",
  "research_create", "research_create_example", "research_import", "research_import_model",
  "research_review", "research_submit", "research_submit_batch", "research_cancel",
  "research_workspace_visibility", "research_source_order",
  // Core/legacy worker durable writes & setup imports
  "export", "export_view", "import_cellpose_model", "setup_model_import", "tissue_model_import",
  "publish_batch_metadata", "publish_working_result", "publish_volume_figure", "restore_working_result",
]);

// Nested `research_execute` operations (`params.operation`) that persist study,
// export, review, annotation, result, or remote-lifecycle mutations.
// Note: `batch_channel_colors` supports `request.preview_only: true`, which is
// excluded as an ephemeral read in `isDurableWorkerRequest`.
export const DURABLE_RESEARCH_EXECUTE_OPERATIONS = new Set([
  // Exports, imports, and grants
  "scientific_data_export", "intensity_export", "spatial_density_export", "wound_closure_export",
  "large_result_export", "large_result_adopt", "large_result_delete",
  "labels_import", "tissue_model_import", "roi_import",
  // Document, metadata, annotation, view, region, workflow, and report saves
  "sample", "display", "recipe", "channels", "sample_sheet_apply", "select_result",
  "save_source_view", "save_volume_view", "annotate_source", "roi_add", "batch_channel_colors",
  "volume_region_save", "volume_sphere_save",
  "volume_view_presence", "volume_view_request_apply", "volume_view_request_complete", "volume_view_request_fail",
  "workflow_save", "workflow_run", "workflow_graph_save", "workflow_graph_save_from_run",
  "workflow_graph_continue", "workflow_graph_start", "workflow_graph_advance", "workflow_graph_cancel",
  "study_compare", "study_correction_effect",
  "population_group_save", "population_group_combine", "population_gate_apply",
  "spatial_density_save", "wound_closure_save", "intensity_save",
  "experiment_observations_create",
  "experiment_observations_pca_save", "experiment_observations_polygon_save",
  "experiment_observations_contrast_save", "experiment_observations_population_save",
  // Training durable mutations & submitted task operations
  "training_freeze", "training_adopt", "training_remote", "training_share", "training_unshare",
  "training_start", "training_resume", "training_compare", "training_save",
  "training_evaluate", "training_calibrate",
  // Result-publishing analyses and label/track edits
  "correct_result", "remeasure_labels", "volume_relabel", "annotation_evaluation_run", "annotation_reference_run",
  "run_recipe", "classical_run", "histology_run", "tissue_run", "tissue_model_run", "model_run",
  "cellpose_run", "cellpose_adopt", "stardist2d_segment", "instanseg_segment", "livecell_segment", "specialist_predict",
  "microsam_segment", "plantseg_segment", "tapenade_segment",
  "care_planaria_restore", "embryo_boundary_predict",
  "perinuclear_run", "morphometrics_run", "spatial_distance_run", "puncta_run", "spotiflow3d_run",
  "associate_results", "colocalisation_run", "field_assay_run", "registration_run", "resample_grid",
  "track_results", "correct_tracks", "large_components_run", "method_run", "exploration_run",
  // Remote compute mutations dispatched via research_execute
  "remote_profile_save", "remote_profile_test", "remote_readiness",
  "remote_stage", "remote_submit", "remote_status", "remote_cancel",
  "remote_retrieve", "remote_attach", "remote_remove_owned",
  "remote_analysis_start", "remote_analysis_advance", "remote_analysis_cancel",
]);

// Nested `research_compute_targets` operations (`params.operation`) that persist
// profiles, SSH pins/drafts, setup plans/state, grants, or managed worker downloads.
export const DURABLE_COMPUTE_TARGET_OPERATIONS = new Set([
  "import_ssh", "save", "test", "resources", "remember", "use", "forget",
  "plan_setup", "plan_downloaded", "apply_setup", "setup_status", "cancel_setup",
  "setup_grant", "setup_pause", "setup_resume", "setup_revoke",
  "worker_download", "worker_clear",
]);

export function isDurableWorkerRequest(
  method: string,
  params?: Record<string, unknown>,
): boolean {
  if (DURABLE_METHODS.has(method)) return true;
  if (method === "research_execute") {
    const operation = params?.operation;
    if (typeof operation !== "string") return false;
    if (operation === "batch_channel_colors") {
      const request = params?.request;
      if (
        request &&
        typeof request === "object" &&
        !Array.isArray(request) &&
        (request as Record<string, unknown>).preview_only === true
      ) {
        return false;
      }
      return true;
    }
    return DURABLE_RESEARCH_EXECUTE_OPERATIONS.has(operation);
  }
  if (method === "research_compute_targets") {
    const operation = params?.operation;
    return typeof operation === "string" && DURABLE_COMPUTE_TARGET_OPERATIONS.has(operation);
  }
  return false;
}
const DEFAULT_REQUEST_TIMEOUT_MS = 180_000;
const STUDY_DESTINATION_METHODS = new Set([
  "research_create", "research_project_clone", "research_project_upgrade_copy",
  "research_project_export", "research_project_import",
]);
// A maximum 2048-square RGB display can approach 17 MiB once PNG bytes are
// base64 encoded. Linked planes and bounded volume display can approach 48 MiB
// in one JSON result. This cap leaves envelope headroom while bounding every
// worker method, including malformed output, before a complete line is built.
const MAX_RESPONSE_LINE_BYTES = 64 * 1024 * 1024;

export function sanitizedWorkerErrorMessage(value: unknown): string {
  const message = typeof value === "string" && value.trim()
    ? value.replace(/[\r\n\t\0-\x1f\x7f]+/g, " ").trim()
    : "Analysis failed.";
  return message
    .replace(/(["'])(?:(?:[A-Za-z]:[\\/])|(?:\\\\)|\/)[^"'\r\n]*\1/g, "$1<local path>$1")
    .replace(/((?:^|[\s:=(]))(?:(?:[A-Za-z]:[\\/])|(?:\\\\)|\/(?!\/)).*/g, "$1<local path>")
    .slice(0, 1_000);
}

/** A request was outstanding when its worker transport stopped without a reply. */
export class EngineWorkerInterruptedError extends Error {}

// Chosen once by the main process, before startup recovery or any worker request.
let verifiedWorker: string | null = null;
export function selectPackagedWorker(executable: string) {
  if (!app.isPackaged || verifiedWorker || !path.isAbsolute(executable)) throw new Error("Invalid worker selection.");
  verifiedWorker = executable;
}

export class EngineWorkerClient {
  private instance: WorkerInstance | null = null;
  private pending = new Map<string, PendingRequest>();
  private nextId = 0;
  private nextGeneration = 0;
  private invalidationListeners = new Set<WorkerInvalidationListener>();
  private durableDrainWaiters = new Set<DurableDrainWaiter>();
  private readonly idleTimeoutMs: number | null;
  private idleTimer: NodeJS.Timeout | null = null;
  private disposing = false;
  private disposePromise: Promise<void> | null = null;

  constructor(
    private readonly maxResponseLineBytes = MAX_RESPONSE_LINE_BYTES,
    options?: EngineWorkerOptions,
  ) {
    if (!Number.isSafeInteger(maxResponseLineBytes) || maxResponseLineBytes < 1) {
      throw new Error("Engine response bound must be a positive integer.");
    }
    const idleTimeoutMs = options?.idleTimeoutMs;
    if (idleTimeoutMs !== undefined) {
      if (typeof idleTimeoutMs !== "number" || !Number.isFinite(idleTimeoutMs) || idleTimeoutMs < 1) {
        throw new Error("Engine idle timeout must be a positive finite number.");
      }
      this.idleTimeoutMs = Math.floor(idleTimeoutMs);
    } else {
      this.idleTimeoutMs = null;
    }
  }

  activeGeneration(): number | null {
    const instance = this.instance;
    if (!instance || instance.invalidated || instance.child.killed) return null;
    return instance.generation;
  }

  holdIdleUntil(deadlineMs: number, generation?: number): boolean {
    if (typeof deadlineMs !== "number" || !Number.isFinite(deadlineMs)) {
      throw new Error("Engine idle hold deadline must be a finite timestamp.");
    }
    const instance = this.instance;
    if (
      this.disposing ||
      !instance ||
      instance.invalidated ||
      instance.child.killed ||
      (generation !== undefined && instance.generation !== generation)
    ) {
      return false;
    }
    instance.idleHoldUntilMs = deadlineMs;
    if (this.pending.size === 0) {
      this.scheduleIdleRetire(instance);
    }
    return true;
  }

  clearIdleHold(generation?: number): void {
    const instance = this.instance;
    if (
      !instance ||
      instance.invalidated ||
      (generation !== undefined && instance.generation !== generation)
    ) {
      return;
    }
    instance.idleHoldUntilMs = null;
    if (!this.disposing && this.pending.size === 0) {
      this.scheduleIdleRetire(instance);
    }
  }

  retireIfIdle(generation?: number): boolean {
    const instance = this.instance;
    if (
      this.disposing ||
      !instance ||
      instance.invalidated ||
      this.pending.size > 0 ||
      (generation !== undefined && instance.generation !== generation)
    ) {
      return false;
    }
    this.clearIdleTimer();
    this.retireIdleInstance(instance);
    return true;
  }

  private clearIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  private scheduleIdleRetire(instance: WorkerInstance): void {
    if (
      this.idleTimeoutMs === null ||
      this.disposing ||
      instance.invalidated ||
      this.instance !== instance ||
      this.pending.size > 0
    ) {
      return;
    }
    const now = Date.now();
    if (instance.idleSinceMs === null) instance.idleSinceMs = now;
    const idleDeadline = instance.idleSinceMs + this.idleTimeoutMs;
    const effectiveDeadline =
      instance.idleHoldUntilMs !== null && instance.idleHoldUntilMs > idleDeadline
        ? instance.idleHoldUntilMs
        : idleDeadline;
    const delay = Math.max(0, effectiveDeadline - now);
    this.clearIdleTimer();
    if (delay === 0) {
      this.retireIdleInstance(instance);
      return;
    }
    const timer = setTimeout(() => {
      if (this.idleTimer === timer) this.idleTimer = null;
      this.retireIdleInstance(instance);
    }, delay);
    timer.unref?.();
    this.idleTimer = timer;
  }

  private retireIdleInstance(instance: WorkerInstance): void {
    if (
      this.disposing ||
      instance.invalidated ||
      this.instance !== instance ||
      this.pending.size > 0
    ) {
      return;
    }
    instance.invalidated = true;
    instance.idleSinceMs = null;
    instance.idleHoldUntilMs = null;
    this.instance = null;
    instance.stdoutChunks = [];
    instance.stdoutBytes = 0;
    instance.binaryFrame = null;
    try {
      instance.child.stdin.end();
    } catch {
      // Ignore already-closed stdin during idle teardown.
    }
    if (!instance.child.killed) instance.child.kill();
  }

  private clearRequestTimer(pending: PendingRequest): void {
    if (pending.timer) clearTimeout(pending.timer);
  }

  private isHeadRequest(generation: number, sequence: number): boolean {
    for (const pending of this.pending.values()) {
      if (pending.generation === generation && pending.sequence < sequence) {
        return false;
      }
    }
    return true;
  }

  private hasActiveDurableRequest(generation: number): boolean {
    let first: PendingRequest | undefined;
    for (const pending of this.pending.values()) {
      if (
        pending.generation === generation &&
        (!first || pending.sequence < first.sequence)
      ) {
        first = pending;
      }
    }
    return Boolean(first?.durable);
  }

  private hasQueuedDurableRequest(generation: number): boolean {
    for (const pending of this.pending.values()) {
      if (pending.generation === generation && pending.durable) return true;
    }
    return false;
  }

  private notifyDurableDrained(generation: number): void {
    if (this.hasQueuedDurableRequest(generation)) return;
    for (const waiter of this.durableDrainWaiters) {
      if (waiter.generation !== generation) continue;
      this.durableDrainWaiters.delete(waiter);
      waiter.resolve();
    }
  }

  private waitForDurableRequests(generation: number): Promise<void> {
    if (!this.hasQueuedDurableRequest(generation)) return Promise.resolve();
    return new Promise((resolve) => {
      this.durableDrainWaiters.add({ generation, resolve });
    });
  }

  private command(): { executable: string; args: string[]; cwd?: string } {
    if (app.isPackaged) {
      const executableName = process.platform === "win32" ? "loci-engine.exe" : "loci-engine";
      const executable = verifiedWorker ?? path.join(process.resourcesPath, "loci-engine", executableName);
      if (!existsSync(executable)) {
        throw new Error(
          "The packaged Loci analysis engine is missing. Reinstall Loci or contact support.",
        );
      }
      return { executable, args: [] };
    }

    const projectRoot = path.resolve(app.getAppPath(), "..");
    const engineRoot = path.join(projectRoot, "engine");
    const executable =
      process.platform === "win32"
        ? path.join(engineRoot, ".venv", "Scripts", "python.exe")
        : path.join(engineRoot, ".venv", "bin", "python");
    if (!existsSync(executable)) {
      throw new Error(
        "The Loci engine environment is not installed. Run `uv sync --extra dev` in engine/.",
      );
    }
    return { executable, args: ["-m", "loci_engine.worker"], cwd: engineRoot };
  }

  computeSetupServer(configPath: string): string[] {
    const { executable, args } = this.command();
    return [executable, ...args, "--compute-setup-mcp", configPath];
  }

  private ensureStarted(): WorkerInstance {
    if (this.instance && !this.instance.child.killed) return this.instance;

    const command = this.command();
    const child = spawn(command.executable, command.args, {
      cwd: command.cwd,
      env: {
        ...process.env,
        PYTHONUNBUFFERED: "1",
        ORT_DISABLE_TELEMETRY: "1",
        LOCI_MODEL_HOME: path.join(app.getPath("userData"), "models"),
      },
      stdio: ["pipe", "pipe", "pipe"],
    });
    const instance: WorkerInstance = {
      child,
      generation: ++this.nextGeneration,
      stdoutChunks: [],
      stdoutBytes: 0,
      binaryFrame: null,
      invalidated: false,
      idleSinceMs: null,
      idleHoldUntilMs: null,
    };
    this.instance = instance;

    child.stdout.on("data", (chunk: Buffer | string) =>
      this.handleStdout(instance, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
    child.stderr.on("data", (chunk) => {
      console.error(`[loci-engine] ${String(chunk).trimEnd()}`);
    });
    child.once("error", (error) => this.handleExit(instance, error));
    child.once("exit", (code, signal) => {
      const reason =
        instance.stoppingReason ??
        new Error(`The analysis engine stopped unexpectedly (${signal ?? code ?? "unknown"}).`);
      this.handleExit(instance, reason);
    });
    return instance;
  }

  private handleStdout(instance: WorkerInstance, chunk: Buffer): void {
    if (instance.invalidated) return;
    let offset = 0;
    while (offset < chunk.byteLength && !instance.invalidated) {
      if (instance.binaryFrame) {
        const frame = instance.binaryFrame;
        const need = frame.totalBytes - frame.receivedBytes;
        const take = Math.min(need, chunk.byteLength - offset);
        if (take > 0) {
          frame.chunks.push(Buffer.from(chunk.subarray(offset, offset + take)));
          frame.receivedBytes += take;
          offset += take;
        }
        if (frame.receivedBytes === frame.totalBytes) {
          instance.binaryFrame = null;
          const body = Buffer.concat(frame.chunks, frame.totalBytes);
          const headerText = body.subarray(0, frame.headerBytes).toString("utf8");
          const binaryBuf = body.subarray(frame.headerBytes);
          this.handleBinaryFrame(instance, headerText, binaryBuf);
        }
        continue;
      }
      const newline = chunk.indexOf(0x0a, offset);
      const end = newline === -1 ? chunk.byteLength : newline;
      const length = end - offset;
      if (instance.stdoutBytes + length > this.maxResponseLineBytes) {
        this.stopInstance(
          instance,
          new Error("Loci engine response exceeded its bounded message size."),
        );
        return;
      }
      if (length > 0) {
        // Copy the partial segment so a tiny remainder cannot retain an
        // arbitrarily larger stream chunk while waiting for the next newline.
        instance.stdoutChunks.push(Buffer.from(chunk.subarray(offset, end)));
        instance.stdoutBytes += length;
      }
      if (newline === -1) return;
      const line = Buffer.concat(instance.stdoutChunks, instance.stdoutBytes).toString("utf8");
      instance.stdoutChunks = [];
      instance.stdoutBytes = 0;
      offset = newline + 1;
      if (line.startsWith("LOCIBIN1 ")) {
        const match = /^LOCIBIN1 ([1-9][0-9]*) (0|[1-9][0-9]*)$/u.exec(line);
        if (!match) {
          this.stopInstance(instance, new Error("Loci engine returned malformed binary frame."));
          return;
        }
        const headerBytes = Number(match[1]);
        const binaryBytes = Number(match[2]);
        const totalBytes = headerBytes + binaryBytes;
        if (
          !Number.isSafeInteger(headerBytes) ||
          !Number.isSafeInteger(binaryBytes) ||
          !Number.isSafeInteger(totalBytes) ||
          headerBytes > MAX_BINARY_HEADER_BYTES ||
          totalBytes > this.maxResponseLineBytes
        ) {
          this.stopInstance(
            instance,
            new Error("Loci engine binary response exceeded its bounded message size."),
          );
          return;
        }
        instance.binaryFrame = {
          headerBytes,
          binaryBytes,
          totalBytes,
          chunks: [],
          receivedBytes: 0,
        };
        continue;
      }
      this.handleLine(instance, line);
    }
  }

  private handleBinaryFrame(instance: WorkerInstance, headerText: string, binaryBuf: Buffer): void {
    const fail = () => {
      this.stopInstance(instance, new Error("Loci engine returned malformed binary frame."));
    };
    let parsed: unknown;
    try {
      parsed = JSON.parse(headerText);
    } catch {
      fail();
      return;
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      fail();
      return;
    }
    const response = parsed as WorkerResponse;
    if (
      typeof response.id !== "string" ||
      response.error !== undefined ||
      !response.result ||
      typeof response.result !== "object" ||
      Array.isArray(response.result)
    ) {
      fail();
      return;
    }
    const pending = this.pending.get(response.id);
    if (pending && pending.generation === instance.generation && !pending.binary) {
      fail();
      return;
    }
    const parts = response._binary_parts;
    if (!Array.isArray(parts) || (parts.length !== 1 && parts.length !== 2)) {
      fail();
      return;
    }
    const result = response.result as Record<string, unknown>;
    if (parts.length === 1 && Object.hasOwn(result, "focus") && result.focus !== null) {
      fail();
      return;
    }
    // Enforce the exact worker.py LOCIBIN1 contract: `context.data_bytes`
    // followed by optional `focus.data_bytes`, contiguous from offset 0 with
    // matching `byte_length` and zero surplus payload bytes.
    const validated: Array<{
      sectionObj: Record<string, unknown>;
      offset: number;
      length: number;
    }> = [];
    let expectedOffset = 0;
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      const expectedSection = BINARY_FRAME_SECTIONS[i];
      if (
        !part ||
        typeof part !== "object" ||
        Array.isArray(part) ||
        Object.keys(part).length !== 3 ||
        !Object.hasOwn(part, "path") ||
        !Object.hasOwn(part, "offset") ||
        !Object.hasOwn(part, "length") ||
        !Array.isArray(part.path) ||
        part.path.length !== 2 ||
        part.path[0] !== expectedSection ||
        part.path[1] !== "data_bytes" ||
        typeof part.offset !== "number" ||
        !Number.isSafeInteger(part.offset) ||
        part.offset !== expectedOffset ||
        typeof part.length !== "number" ||
        !Number.isSafeInteger(part.length) ||
        part.length < 1 ||
        part.offset + part.length > binaryBuf.byteLength
      ) {
        fail();
        return;
      }
      const sectionValue = result[expectedSection];
      if (
        !sectionValue ||
        typeof sectionValue !== "object" ||
        Array.isArray(sectionValue)
      ) {
        fail();
        return;
      }
      const sectionObj = sectionValue as Record<string, unknown>;
      if (
        Object.hasOwn(sectionObj, "data_bytes") ||
        Object.hasOwn(sectionObj, "data_base64") ||
        typeof sectionObj.byte_length !== "number" ||
        !Number.isSafeInteger(sectionObj.byte_length) ||
        sectionObj.byte_length !== part.length
      ) {
        fail();
        return;
      }
      validated.push({ sectionObj, offset: part.offset, length: part.length });
      expectedOffset += part.length;
    }
    if (expectedOffset !== binaryBuf.byteLength) {
      fail();
      return;
    }
    delete response._binary_parts;
    for (const { sectionObj, offset, length } of validated) {
      const exactBytes = new Uint8Array(length);
      exactBytes.set(binaryBuf.subarray(offset, offset + length));
      sectionObj.data_bytes = exactBytes;
    }
    this.deliverResponse(instance, response);
  }

  private handleLine(instance: WorkerInstance, line: string): void {
    let response: WorkerResponse;
    try {
      response = JSON.parse(line) as WorkerResponse;
    } catch {
      this.stopInstance(instance, new Error("Loci engine returned malformed JSON."));
      return;
    }
    this.deliverResponse(instance, response);
  }

  private deliverResponse(instance: WorkerInstance, response: WorkerResponse): void {
    if (response.id === null) return;
    const pending = this.pending.get(response.id);
    if (!pending || pending.generation !== instance.generation) return;
    this.clearRequestTimer(pending);
    this.pending.delete(response.id);
    if (response.error) {
      const { type, message } = response.error;
      const diskFull = (type === "OSError" && /^\[Errno 28\](?: |$)/u.test(message ?? "")) ||
        (type === "OperationalError" && message === "database or disk is full");
      pending.reject(new Error(diskFull && STUDY_DESTINATION_METHODS.has(pending.method)
        ? "There is not enough disk space to finish writing the study. Free space or choose another drive and try again."
        : sanitizedWorkerErrorMessage(message)));
    } else {
      pending.resolve(response.result);
    }
    this.notifyDurableDrained(instance.generation);
    this.scheduleIdleRetire(instance);
  }

  private handleExit(instance: WorkerInstance, error: Error): void {
    if (instance.invalidated) return;
    instance.invalidated = true;
    instance.idleSinceMs = null;
    instance.idleHoldUntilMs = null;
    if (this.instance === instance) {
      this.clearIdleTimer();
      this.instance = null;
    }
    instance.stdoutChunks = [];
    instance.stdoutBytes = 0;
    instance.binaryFrame = null;
    const publicError = new EngineWorkerInterruptedError(sanitizedWorkerErrorMessage(error.message));
    if (publicError.message !== error.message) {
      console.error("Loci analysis engine stopped with a private diagnostic.", error);
    }
    for (const [id, pending] of this.pending) {
      if (pending.generation !== instance.generation) continue;
      this.clearRequestTimer(pending);
      pending.reject(publicError);
      this.pending.delete(id);
    }
    this.notifyDurableDrained(instance.generation);
    const event = { generation: instance.generation, reason: publicError };
    for (const listener of this.invalidationListeners) {
      try {
        listener(event);
      } catch (listenerError) {
        console.error("Loci engine invalidation listener failed.", listenerError);
      }
    }
  }

  private stopInstance(instance: WorkerInstance, reason: Error): void {
    instance.stoppingReason = reason;
    this.handleExit(instance, reason);
    if (!instance.child.killed) instance.child.kill();
  }

  onInvalidated(listener: WorkerInvalidationListener): () => void {
    this.invalidationListeners.add(listener);
    return () => this.invalidationListeners.delete(listener);
  }

  request<T>(
    method: string,
    params: Record<string, unknown>,
    timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
    signal?: AbortSignal,
  ): Promise<T> {
    if (this.disposing) {
      return Promise.reject(new Error("The Loci analysis engine is shutting down."));
    }
    // Close the cancellation-registration race. Once this synchronous check
    // passes, the request is inserted into `pending` before control can return
    // to the event loop, so cancelCurrent() can reliably terminate it.
    if (signal?.aborted) {
      return Promise.reject(new Error("Analysis cancelled."));
    }
    this.clearIdleTimer();
    const instance = this.ensureStarted();
    instance.idleSinceMs = null;
    const durable = isDurableWorkerRequest(method, params);
    const wantsBinary =
      method === "research_execute" &&
      params?.operation === "viewer_volume";
    const sequence = ++this.nextId;
    const id = `desktop-${sequence}`;
    return new Promise<T>((resolve, reject) => {
      // Durable publication is allowed to finish. A generic request timeout must
      // never terminate the worker in the middle of an atomic export or write.
      // An explicitly unbounded task is supervised by its durable job/cancel
      // lifecycle. Zero is never an immediate timeout.
      const timer = durable || timeoutMs === 0
        ? undefined
        : setTimeout(() => {
            const pending = this.pending.get(id);
            if (!pending || pending.generation !== instance.generation) return;
            const isHead = this.isHeadRequest(instance.generation, pending.sequence);
            const activeDurable = this.hasActiveDurableRequest(instance.generation);
            const protectQueuedDurable =
              !isHead && this.hasQueuedDurableRequest(instance.generation);
            this.pending.delete(id);
            const error = new Error(`The ${method} operation timed out.`);
            reject(error);
            // The worker is serial. A later request may time out while an
            // earlier export is publishing or while a durable write is queued
            // behind a healthy head request; reject that later request without
            // killing the worker. A hung head read ahead of a queued durable
            // write still times out and stops the wedged worker.
            if (!activeDurable && !protectQueuedDurable) {
              this.stopInstance(instance, error);
            } else {
              this.scheduleIdleRetire(instance);
            }
          }, timeoutMs);
      this.pending.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject,
        timer,
        generation: instance.generation,
        method,
        durable,
        binary: wantsBinary,
        sequence,
      });
      try {
        const envelope = wantsBinary
          ? { id, method, params, binary: true }
          : { id, method, params };
        instance.child.stdin.write(`${JSON.stringify(envelope)}\n`, (error) => {
          if (!error) return;
          const pending = this.pending.get(id);
          if (!pending || pending.generation !== instance.generation) return;
          if (timer) clearTimeout(timer);
          this.pending.delete(id);
          reject(new EngineWorkerInterruptedError(sanitizedWorkerErrorMessage(error.message)));
          this.stopInstance(instance, error);
        });
      } catch (error) {
        if (timer) clearTimeout(timer);
        this.pending.delete(id);
        const writeError = error instanceof Error ? error : new Error(String(error));
        reject(new EngineWorkerInterruptedError(sanitizedWorkerErrorMessage(writeError.message)));
        this.stopInstance(instance, writeError);
      }
    });
  }

  cancelCurrent(): boolean {
    const instance = this.instance;
    if (!instance) return false;
    const currentRequests = [...this.pending.values()].filter(
      (pending) => pending.generation === instance.generation,
    );
    // Preview inspection and segmentation may be queued on the same serial
    // worker. If any segmentation is pending, terminating that generation is
    // the only reliable cancellation mechanism. Never do this once a head-of-
    // queue export is in flight because it may already be publishing an atomic
    // bundle; an export queued behind cancellable work has not started yet.
    if (
      currentRequests.length === 0 ||
      !currentRequests.some((pending) => CANCELLABLE_METHODS.has(pending.method)) ||
      this.hasActiveDurableRequest(instance.generation) ||
      (this.disposing && this.hasQueuedDurableRequest(instance.generation))
    ) {
      return false;
    }
    this.stopInstance(instance, new Error("Analysis cancelled."));
    return true;
  }

  dispose(): Promise<void> {
    if (this.disposePromise) return this.disposePromise;
    this.disposing = true;
    this.clearIdleTimer();
    const instance = this.instance;
    const finish = () => {
      if (this.instance) {
        this.stopInstance(this.instance, new Error("Analysis cancelled."));
      }
      this.invalidationListeners.clear();
    };
    if (!instance || !this.hasQueuedDurableRequest(instance.generation)) {
      finish();
      this.disposePromise = Promise.resolve();
      return this.disposePromise;
    }
    this.disposePromise = this.waitForDurableRequests(instance.generation).then(finish);
    return this.disposePromise;
  }

  forceDispose(reason = new Error("Loci was force-quit before a durable operation finished.")): void {
    this.disposing = true;
    this.clearIdleTimer();
    const instance = this.instance;
    if (instance) this.stopInstance(instance, reason);
    this.invalidationListeners.clear();
  }
}
